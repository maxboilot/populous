// Validation des propositions de posts par WhatsApp (Cloudflare Worker).
//
// Flux : une tâche de rédaction (Claude, sur le Mac de Max) prépare un Reel sur une actu politique, puis l'envoie ici (POST /proposition).
// Le Worker prévient Max sur WhatsApp (modèle de message si la fenêtre de 24 h est fermée, message complet sinon). Max touche un bouton :
//   - « Publier le Reel » / « Reel + Story » : le Worker dépose la vidéo dans data/reels_prets/ (API GitHub) puis déclenche publier_reseaux.yml ;
//   - « Ignorer », ou rien pendant 3 h : la proposition est oubliée et jamais publiée.
// Aucune vidéo n'est écrite dans le dépôt (public) avant la validation : elles attendent dans Cloudflare KV, 3 jours au plus.
//
// Garde-fous : signature Meta vérifiée (X-Hub-Signature-256), seules les réponses venant du numéro de Max comptent, 3 propositions par
// jour (heure de Paris), validité de 3 h, une proposition ne peut être publiée qu'une fois.
//
// Ce fichier contient toute la logique (testée par test.mjs). worker.js n'est que le point d'entrée : Cloudflare refuse qu'un Worker exporte autre chose que des gestionnaires.
//
// Secrets (wrangler secret put) : WHATSAPP_TOKEN, APP_SECRET, VERIFY_TOKEN, DESTINATAIRE (chiffres, ex. 336XXXXXXXX), CLE_API, GITHUB_TOKEN.
// Variables (wrangler.toml) : WHATSAPP_PHONE_ID, TEMPLATE_NAME, TEMPLATE_LANG, GRAPH_VERSION.

export const DEPOT = "maxboilot/populous";
export const BRANCHE = "main";
export const MAX_PAR_JOUR = 3;
export const VALIDITE_MS = 3 * 3600 * 1000;
export const FENETRE_MS = 23 * 3600 * 1000;          // fenêtre de réponse libre de WhatsApp : 24 h, 1 h de marge
export const TAILLE_VIDEO_MAX = 16 * 1024 * 1024;    // limite WhatsApp pour une vidéo
const TTL_KV = 3 * 24 * 3600;

// ---------- utilitaires ----------
export const jourParis = (ms) => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Paris", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms));
export const heureParis = (ms) => new Intl.DateTimeFormat("fr-FR", { timeZone: "Europe/Paris", hour: "2-digit", minute: "2-digit" }).format(new Date(ms)).replace(":", " h ");
const jourUTC = (ms) => new Date(ms).toISOString().slice(0, 10);

const enc = new TextEncoder();
export async function hmacHex(secret, texte) {
  const cle = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", cle, enc.encode(texte));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
export function egalConstant(a, b) {
  a = String(a ?? ""); b = String(b ?? "");
  let d = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) d |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return d === 0;
}
export function base64(buf) {
  const u = new Uint8Array(buf); let s = "";
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(s);
}
const rep = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json" } });
const coupe = (t, n) => { t = String(t ?? ""); return t.length <= n ? t : t.slice(0, n - 1).trimEnd() + "…"; };
const chiffres = (t) => String(t ?? "").replace(/\D/g, "");

async function kvJson(env, cle) { const v = await env.PROPS.get(cle); return v ? JSON.parse(v) : null; }
async function kvEcrire(env, cle, obj, ttl = TTL_KV) { await env.PROPS.put(cle, JSON.stringify(obj), { expirationTtl: ttl }); }

// ---------- WhatsApp (API Cloud) ----------
const urlGraph = (env, chemin) => `https://graph.facebook.com/${env.GRAPH_VERSION || "v23.0"}/${chemin}`;

// Un jeton ne contient jamais d'espace ni de saut de ligne : on retire ceux qu'un copier-coller a pu ajouter.
// S'il reste un caractère hors ASCII visible, on le signale (longueur et code du caractère, jamais le jeton lui-même).
export function jeton(valeur, nom) {
  const t = String(valeur || "").replace(/\s+/g, "");
  const mauvais = [...t].map((c, i) => [i, c.codePointAt(0)]).filter(([, n]) => n < 33 || n > 126);
  if (!t || mauvais.length) throw new Error(`${nom} invalide (longueur ${t.length}${mauvais.length ? `, caractères interdits : ${mauvais.slice(0, 5).map(([i, n]) => `position ${i} code ${n}`).join(", ")}` : ""}) : à remettre avec npx wrangler secret put ${nom}`);
  return t;
}

async function wa(env, corps) {
  const r = await fetch(urlGraph(env, `${env.WHATSAPP_PHONE_ID}/messages`), {
    method: "POST",
    headers: { Authorization: `Bearer ${jeton(env.WHATSAPP_TOKEN, "WHATSAPP_TOKEN")}`, "content-type": "application/json" },
    body: JSON.stringify({ messaging_product: "whatsapp", to: chiffres(env.DESTINATAIRE), ...corps }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`WhatsApp ${r.status} : ${JSON.stringify(j.error || j).slice(0, 300)}`);
  return j;
}
export const envoyerTexte = (env, texte) => wa(env, { type: "text", text: { body: coupe(texte, 4000), preview_url: false } });

export const envoyerModele = (env, id) => wa(env, {
  type: "template",
  template: {
    name: env.TEMPLATE_NAME || "proposition_a_valider",
    language: { code: env.TEMPLATE_LANG || "fr" },
    components: [{ type: "button", sub_type: "quick_reply", index: "0", parameters: [{ type: "payload", payload: `VOIR:${id}` }] }],
  },
});

async function televerserVideo(env, prop, video) {
  if (prop.mediaId) return prop.mediaId;
  const f = new FormData();
  f.append("messaging_product", "whatsapp");
  f.append("type", "video/mp4");
  f.append("file", new Blob([video], { type: "video/mp4" }), "proposition.mp4");
  const r = await fetch(urlGraph(env, `${env.WHATSAPP_PHONE_ID}/media`), { method: "POST", headers: { Authorization: `Bearer ${jeton(env.WHATSAPP_TOKEN, "WHATSAPP_TOKEN")}` }, body: f });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.id) throw new Error(`Téléversement vidéo ${r.status} : ${JSON.stringify(j.error || j).slice(0, 300)}`);
  return j.id;
}

export async function envoyerProposition(env, id) {
  const prop = await kvJson(env, `prop:${id}`);
  const video = await env.PROPS.get(`vid:${id}`, "arrayBuffer");
  if (!prop || !video) throw new Error(`Proposition ${id} introuvable`);
  const m = prop.meta, jusqua = heureParis(prop.expire);
  prop.mediaId = await televerserVideo(env, prop, video);
  await kvEcrire(env, `prop:${id}`, prop);
  await envoyerTexte(env, `📰 Proposition n°${id} (valable jusqu'à ${jusqua})\n\n${m.titre}\n\n${m.resume}\n\n📝 Légende proposée :\n${m.legende}`);
  await wa(env, {
    type: "interactive",
    interactive: {
      type: "button",
      header: { type: "video", video: { id: prop.mediaId } },
      body: { text: coupe(`Informations arrêtées à ${m.arrete_a}.\nSources : ${m.sources}\nValable jusqu'à ${jusqua}. Sans réponse, la proposition est oubliée.`, 1024) },
      action: { buttons: [
        { type: "reply", reply: { id: `PUB:${id}`, title: "Publier le Reel" } },
        { type: "reply", reply: { id: `STO:${id}`, title: "Reel + Story" } },
        { type: "reply", reply: { id: `NON:${id}`, title: "Ignorer" } },
      ] },
    },
  });
}

// ---------- GitHub ----------
async function gh(env, methode, chemin, corps) {
  const r = await fetch(`https://api.github.com${chemin}`, {
    method: methode,
    headers: { Authorization: `Bearer ${jeton(env.GITHUB_TOKEN, "GITHUB_TOKEN")}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "populous-validation", ...(corps ? { "content-type": "application/json" } : {}) },
    body: corps ? JSON.stringify(corps) : undefined,
  });
  const txt = await r.text();
  let j = null; try { j = txt ? JSON.parse(txt) : null; } catch { /* corps vide ou non JSON */ }
  return { ok: r.ok, status: r.status, json: j };
}

async function deposer(env, chemin, contenuBase64, message) {
  const existant = await gh(env, "GET", `/repos/${DEPOT}/contents/${chemin}?ref=${BRANCHE}`);
  const corps = { message, content: contenuBase64, branch: BRANCHE, ...(existant.ok && existant.json?.sha ? { sha: existant.json.sha } : {}) };
  const r = await gh(env, "PUT", `/repos/${DEPOT}/contents/${chemin}`, corps);
  if (!r.ok) throw new Error(`Dépôt de ${chemin} : GitHub ${r.status} ${JSON.stringify(r.json).slice(0, 200)}`);
}

export async function deposerReelPret(env, id, prop, avecStory, now) {
  const dossier = `actu-${jourParis(now)}-${id}`;
  const base = `data/reels_prets/${dossier}`;
  const video = await env.PROPS.get(`vid:${id}`, "arrayBuffer");
  if (!video) throw new Error("Vidéo introuvable (expirée du stockage)");
  const jour = jourUTC(now);   // le runner GitHub utilise la date UTC
  const meta = { id: dossier, publier_le: jour, duree: prop.meta.duree || 30, couverture_s: 1.3,
    ...(avecStory ? { story_le: jour } : {}),
    note: `Proposition n°${id} validée par Max sur WhatsApp le ${jourParis(now)} à ${heureParis(now)} (heure de Paris). ${coupe(prop.meta.titre, 120)}` };
  const msg = `Reel prêt : proposition n°${id}, validée par Max sur WhatsApp`;
  await deposer(env, `${base}/video.mp4`, base64(video), msg);
  await deposer(env, `${base}/legende.txt`, base64(enc.encode(prop.meta.legende + "\n")), msg);
  await deposer(env, `${base}/meta.json`, base64(enc.encode(JSON.stringify(meta))), msg);   // en dernier : le dossier n'est « complet » qu'ici
  return dossier;
}

export async function declencher(env, type, plateformes) {
  const r = await gh(env, "POST", `/repos/${DEPOT}/actions/workflows/publier_reseaux.yml/dispatches`,
    { ref: BRANCHE, inputs: { type, publier: "true", plateformes } });
  if (!r.ok) throw new Error(`Déclenchement ${type} : GitHub ${r.status} ${JSON.stringify(r.json).slice(0, 200)}`);
}

// ---------- création d'une proposition (appelée par la tâche de rédaction) ----------
export async function creerProposition(env, requete, now = Date.now()) {
  if (!egalConstant((requete.headers.get("authorization") || "").replace(/^Bearer /, ""), env.CLE_API) || !env.CLE_API) return rep({ erreur: "non autorisé" }, 401);
  const form = await requete.formData().catch(() => null);
  const brut = form && form.get("meta"), video = form && form.get("video");
  if (!brut || !video || typeof video === "string") return rep({ erreur: "champs meta et video requis" }, 400);
  let m; try { m = JSON.parse(brut); } catch { return rep({ erreur: "meta illisible" }, 400); }
  const lim = { titre: 140, resume: 800, legende: 2000, sources: 300, arrete_a: 40 };
  for (const [k, n] of Object.entries(lim)) if (!m[k] || String(m[k]).length > n) return rep({ erreur: `meta.${k} manquant ou trop long (max ${n})` }, 400);
  const buf = await video.arrayBuffer();
  if (buf.byteLength < 10_000 || buf.byteLength > TAILLE_VIDEO_MAX) return rep({ erreur: `vidéo : taille invalide (${buf.byteLength} octets, max ${TAILLE_VIDEO_MAX})` }, 400);

  const jour = jourParis(now), cleJour = `jour:${jour}`;
  const deja = Number(await env.PROPS.get(cleJour)) || 0;
  if (deja >= MAX_PAR_JOUR) return rep({ erreur: "plafond atteint", max: MAX_PAR_JOUR, utilisees: deja }, 429);
  const id = String((Number(await env.PROPS.get("compteur")) || 0) + 1);
  await env.PROPS.put("compteur", id);
  await env.PROPS.put(cleJour, String(deja + 1), { expirationTtl: 2 * 24 * 3600 });

  const prop = { id, statut: "en_attente", cree: now, expire: now + VALIDITE_MS, meta: { ...m, duree: Number(m.duree) || 30 } };
  await kvEcrire(env, `prop:${id}`, prop);
  await env.PROPS.put(`vid:${id}`, buf, { expirationTtl: TTL_KV });

  const fenetre = Number(await env.PROPS.get("fenetre")) || 0;
  const direct = now - fenetre < FENETRE_MS;
  try {
    if (direct) await envoyerProposition(env, id); else await envoyerModele(env, id);
  } catch (e) {
    prop.statut = "echec_envoi"; prop.erreur = String(e.message).slice(0, 300); await kvEcrire(env, `prop:${id}`, prop);
    await env.PROPS.put(cleJour, String(deja), { expirationTtl: 2 * 24 * 3600 });   // un envoi raté ne consomme pas l'une des 3 propositions du jour
    return rep({ erreur: "envoi WhatsApp impossible", detail: prop.erreur, id }, 502);
  }
  return rep({ id, expire: new Date(prop.expire).toISOString(), mode: direct ? "direct" : "modele", restantes_aujourdhui: MAX_PAR_JOUR - deja - 1 });
}

export async function quota(env, requete, now = Date.now()) {
  if (!env.CLE_API || !egalConstant((requete.headers.get("authorization") || "").replace(/^Bearer /, ""), env.CLE_API)) return rep({ erreur: "non autorisé" }, 401);
  const u = Number(await env.PROPS.get(`jour:${jourParis(now)}`)) || 0;
  return rep({ jour: jourParis(now), utilisees: u, max: MAX_PAR_JOUR, restantes: Math.max(0, MAX_PAR_JOUR - u) });
}

// Historique des propositions encore en mémoire (3 jours) : la tâche de rédaction s'en sert pour ne pas reproposer un sujet. Protégé par CLE_API.
export async function historique(env, requete) {
  if (!env.CLE_API || !egalConstant((requete.headers.get("authorization") || "").replace(/^Bearer /, ""), env.CLE_API)) return rep({ erreur: "non autorisé" }, 401);
  const liste = await env.PROPS.list({ prefix: "prop:" });
  const sorties = [];
  for (const k of liste.keys) { const p = await kvJson(env, k.name); if (p) sorties.push({ id: p.id, statut: p.statut, cree: new Date(p.cree).toISOString(), titre: p.meta?.titre, sources: p.meta?.sources }); }
  sorties.sort((a, b) => (a.cree < b.cree ? 1 : -1));
  return rep({ propositions: sorties });
}

// Relance d'une proposition (test ou échec de publication) : remise en attente pour 3 h et renvoi sur WhatsApp. Protégé par CLE_API.
// N'a d'effet que si la vidéo est encore en mémoire (3 jours) et si la proposition n'a pas été publiée ni ignorée.
export async function relancer(env, requete, now = Date.now()) {
  if (!env.CLE_API || !egalConstant((requete.headers.get("authorization") || "").replace(/^Bearer /, ""), env.CLE_API)) return rep({ erreur: "non autorisé" }, 401);
  const id = new URL(requete.url).searchParams.get("id") || "";
  const prop = await kvJson(env, `prop:${id}`);
  if (!prop) return rep({ erreur: "proposition introuvable" }, 404);
  if (!["echec_publication", "expiree", "echec_envoi"].includes(prop.statut)) return rep({ erreur: `statut ${prop.statut} : relance impossible` }, 409);
  if (!(await env.PROPS.get(`vid:${id}`, "arrayBuffer"))) return rep({ erreur: "vidéo plus en mémoire" }, 410);
  prop.statut = "en_attente"; prop.expire = now + VALIDITE_MS; delete prop.erreur; await kvEcrire(env, `prop:${id}`, prop);
  await envoyerProposition(env, id);
  return rep({ id, statut: prop.statut, expire: new Date(prop.expire).toISOString() });
}

// Abonnement du compte WhatsApp Business (WABA_ID) à l'app Meta : sans lui, Meta n'envoie aucun événement au webhook.
// GET : lit les apps abonnées ; POST : abonne l'app du jeton. Protégé par CLE_API.
export async function abonnement(env, requete) {
  if (!env.CLE_API || !egalConstant((requete.headers.get("authorization") || "").replace(/^Bearer /, ""), env.CLE_API)) return rep({ erreur: "non autorisé" }, 401);
  if (!env.WABA_ID) return rep({ erreur: "WABA_ID manquant" }, 500);
  const r = await fetch(urlGraph(env, `${env.WABA_ID}/subscribed_apps`), { method: requete.method === "POST" ? "POST" : "GET", headers: { Authorization: `Bearer ${jeton(env.WHATSAPP_TOKEN, "WHATSAPP_TOKEN")}` } });
  return rep({ http: r.status, meta: await r.json().catch(() => ({})) }, r.ok ? 200 : 502);
}

// ---------- réponses de Max ----------
// Renvoie [{ idMessage, action: VOIR|PUB|STO|NON|TEXTE, propId, texte }] pour les seuls messages venant du numéro de Max.
export function extraireReponses(corps, destinataire) {
  const sorties = [];
  for (const entree of corps?.entry || []) for (const ch of entree.changes || []) for (const msg of ch.value?.messages || []) {
    if (chiffres(msg.from) !== chiffres(destinataire)) continue;
    const base = { idMessage: msg.id, ts: Number(msg.timestamp) * 1000 || Date.now() };
    let payload = null;
    if (msg.type === "button") payload = msg.button?.payload;
    else if (msg.type === "interactive") payload = msg.interactive?.button_reply?.id;
    if (payload) {
      const [action, propId] = String(payload).split(":");
      if (["VOIR", "PUB", "STO", "NON"].includes(action)) { sorties.push({ ...base, action, propId }); continue; }
    }
    if (msg.type === "text") {
      const t = String(msg.text?.body || "").trim().toLowerCase();
      const m = t.match(/^(oui story|story|oui|ok|publier|publie|valide|non|ignorer|annuler|voir)\b\s*(?:n°|#)?\s*(\d+)?/);
      if (m) {
        const a = m[1] === "voir" ? "VOIR" : /^(oui story|story)$/.test(m[1]) ? "STO" : /^(non|ignorer|annuler)$/.test(m[1]) ? "NON" : "PUB";
        sorties.push({ ...base, action: a, propId: m[2] || null });
        continue;
      }
    }
    sorties.push({ ...base, action: "TEXTE", texte: msg.type === "text" ? msg.text?.body : `[${msg.type}]` });
  }
  return sorties;
}

async function enAttente(env, now) {
  const liste = await env.PROPS.list({ prefix: "prop:" });
  const sorties = [];
  for (const k of liste.keys) { const p = await kvJson(env, k.name); if (p && p.statut === "en_attente" && p.expire > now) sorties.push(p); }
  return sorties;
}

export async function traiterReponse(env, rep_, now = Date.now()) {
  let { action, propId } = rep_;
  if (action === "TEXTE") {
    await envoyerTexte(env, "Je ne comprends que les boutons, ou « VOIR 12 », « OUI 12 », « STORY 12 », « NON 12 » (avec le numéro de la proposition). Pour modifier un post, dis-le-moi directement dans Claude.");
    return "texte";
  }
  if (!propId) {
    const attente = await enAttente(env, now);
    if (attente.length !== 1) { await envoyerTexte(env, attente.length ? `Plusieurs propositions attendent (${attente.map((p) => "n°" + p.id).join(", ")}) : précise le numéro, par exemple « OUI ${attente[0].id} ».` : "Aucune proposition en attente."); return "ambigu"; }
    propId = attente[0].id;
  }
  const prop = await kvJson(env, `prop:${propId}`);
  if (!prop) { await envoyerTexte(env, `Proposition n°${propId} introuvable (trop ancienne ?).`); return "introuvable"; }
  if (action === "VOIR") {
    if (prop.statut !== "en_attente") { await envoyerTexte(env, `Proposition n°${propId} : déjà traitée (${prop.statut}).`); return "deja"; }
    if (now > prop.expire) { prop.statut = "expiree"; await kvEcrire(env, `prop:${propId}`, prop); await envoyerTexte(env, `⌛ Proposition n°${propId} expirée (valable 3 h). On l'oublie.`); return "expiree"; }
    await envoyerProposition(env, propId); return "envoyee";
  }
  if (prop.statut !== "en_attente") { await envoyerTexte(env, `Proposition n°${propId} : déjà traitée (${prop.statut}). Rien de plus à faire.`); return "deja"; }
  if (now > prop.expire) { prop.statut = "expiree"; await kvEcrire(env, `prop:${propId}`, prop); await envoyerTexte(env, `⌛ Proposition n°${propId} expirée (valable 3 h) : elle n'est pas publiée. L'actu a pu évoluer, on repart d'une version à jour si besoin.`); return "expiree"; }
  if (action === "NON") { prop.statut = "ignoree"; await kvEcrire(env, `prop:${propId}`, prop); await env.PROPS.delete(`vid:${propId}`); await envoyerTexte(env, `👍 Proposition n°${propId} ignorée, on l'oublie.`); return "ignoree"; }

  // PUB / STO : on verrouille avant d'agir (une seule publication possible)
  const avecStory = action === "STO";
  prop.statut = "publication"; prop.valide = now; await kvEcrire(env, `prop:${propId}`, prop);
  try {
    const dossier = await deposerReelPret(env, propId, prop, avecStory, now);
    await declencher(env, "reel", "facebook,instagram");
    const surveillance = (await kvJson(env, "watch")) || [];
    surveillance.push({ id: propId, dossier, story: avecStory, etape: "reel", depuis: now });
    await kvEcrire(env, "watch", surveillance, 24 * 3600);
    await envoyerTexte(env, `✅ Proposition n°${propId} validée : publication du Reel lancée (Instagram + Facebook)${avecStory ? ", puis la Story Instagram" : ""}. Je te confirme dès que c'est en ligne.`);
    return "publication";
  } catch (e) {
    prop.statut = "echec_publication"; prop.erreur = String(e.message).slice(0, 300); await kvEcrire(env, `prop:${propId}`, prop);
    await envoyerTexte(env, `❌ La publication de la proposition n°${propId} n'a pas pu démarrer : ${prop.erreur}\nRien n'est publié. Dis-le-moi dans Claude pour que je regarde.`);
    return "echec";
  }
}

// ---------- webhook ----------
export async function webhook(env, requete, now = Date.now()) {
  if (requete.method === "GET") {
    const u = new URL(requete.url);
    if (u.searchParams.get("hub.mode") === "subscribe" && env.VERIFY_TOKEN && egalConstant(u.searchParams.get("hub.verify_token"), env.VERIFY_TOKEN)) return new Response(u.searchParams.get("hub.challenge") || "");
    return new Response("refusé", { status: 403 });
  }
  const brut = await requete.text();
  const signature = (requete.headers.get("x-hub-signature-256") || "").replace(/^sha256=/, "");
  if (!env.APP_SECRET || !egalConstant(signature, await hmacHex(env.APP_SECRET, brut))) return new Response("signature invalide", { status: 401 });
  let corps; try { corps = JSON.parse(brut); } catch { return new Response("ok"); }
  for (const r of extraireReponses(corps, env.DESTINATAIRE)) {
    if (await env.PROPS.get(`vu:${r.idMessage}`)) continue;          // Meta renvoie parfois deux fois le même événement
    await env.PROPS.put(`vu:${r.idMessage}`, "1", { expirationTtl: 24 * 3600 });
    await env.PROPS.put("fenetre", String(Math.max(now - 1000, r.ts || 0)), { expirationTtl: 2 * 24 * 3600 });
    try { await traiterReponse(env, r, now); }
    catch (e) { console.error("traitement", e.message); try { await envoyerTexte(env, `⚠️ Erreur interne : ${String(e.message).slice(0, 200)}`); } catch { /* fenêtre fermée */ } }
  }
  return new Response("ok");   // toujours 200 : sinon Meta réessaie en boucle
}

// ---------- suivi des publications (cron) ----------
async function trouverRun(env, depuis) {
  const r = await gh(env, "GET", `/repos/${DEPOT}/actions/workflows/publier_reseaux.yml/runs?event=workflow_dispatch&per_page=10`);
  if (!r.ok) return null;
  const candidats = (r.json?.workflow_runs || []).filter((x) => Date.parse(x.created_at) >= depuis - 60_000).sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));
  return candidats[0] || null;
}

// Statut final d'une proposition après le suivi du run (publiee, echec_publication, echec_story).
async function marquer(env, id, statut, detail) {
  const prop = await kvJson(env, `prop:${id}`);
  if (!prop) return;
  prop.statut = statut;
  if (detail) prop.erreur = String(detail).slice(0, 300); else delete prop.erreur;
  await kvEcrire(env, `prop:${id}`, prop);
}

export async function suivre(env, now = Date.now()) {
  const liste = (await kvJson(env, "watch")) || [];
  if (!liste.length) return 0;
  const restants = [];
  for (const w of liste) {
    try {
      if (now - w.depuis > 3 * 3600 * 1000) { await envoyerTexte(env, `⚠️ Proposition n°${w.id} : je n'ai pas pu confirmer la fin de la publication (plus de 3 h). Vérifie sur GitHub Actions.`); continue; }
      const run = w.runId ? (await gh(env, "GET", `/repos/${DEPOT}/actions/runs/${w.runId}`)).json : await trouverRun(env, w.depuis);
      if (!run) { restants.push(w); continue; }
      w.runId = run.id;
      if (run.status !== "completed") { restants.push(w); continue; }
      if (run.conclusion !== "success") {
        await marquer(env, w.id, w.etape === "story" ? "echec_story" : "echec_publication", run.html_url);
        await envoyerTexte(env, `❌ Proposition n°${w.id} : la publication ${w.etape === "story" ? "de la Story " : ""}a échoué (${run.conclusion}). Détail : ${run.html_url}\nCe qui a pu partir sur une plateforme est enregistré, rien n'est republié automatiquement.`);
        continue;
      }
      if (w.etape === "reel" && w.story) {
        await declencher(env, "story", "instagram");
        restants.push({ ...w, etape: "story", runId: null, depuis: now });
        continue;
      }
      await marquer(env, w.id, "publiee");
      await envoyerTexte(env, `🎉 Proposition n°${w.id} publiée : Reel sur Instagram et Facebook${w.story ? ", Story sur Instagram" : ""}.`);
    } catch (e) { console.error("suivi", e.message); restants.push(w); }
  }
  await kvEcrire(env, "watch", restants, 24 * 3600);
  return liste.length;
}

export const gestionnaire = {
  async fetch(requete, env) {
    const u = new URL(requete.url);
    try {
      if (u.pathname === "/webhook") return await webhook(env, requete);
      if (u.pathname === "/proposition" && requete.method === "POST") return await creerProposition(env, requete);
      if (u.pathname === "/quota" && requete.method === "GET") return await quota(env, requete);
      if (u.pathname === "/relancer" && requete.method === "POST") return await relancer(env, requete);
      if (u.pathname === "/historique" && requete.method === "GET") return await historique(env, requete);
      if (u.pathname === "/abonnement" && (requete.method === "GET" || requete.method === "POST")) return await abonnement(env, requete);
      if (u.pathname === "/") return new Response("populous-validation", { status: 200 });
    } catch (e) { console.error(e.message); return rep({ erreur: "erreur interne" }, 500); }
    return new Response("introuvable", { status: 404 });
  },
  async scheduled(_evt, env) { await suivre(env); },
};
