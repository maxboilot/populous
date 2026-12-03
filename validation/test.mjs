// Tests de worker.js avec de FAUX serveurs Meta et GitHub (aucun appel réseau). Lancer : node --test validation/test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { gestionnaire as worker, hmacHex, traiterReponse, extraireReponses, suivre, creerProposition, jourParis, MAX_PAR_JOUR, VALIDITE_MS } from "./logique.js";

const MAX_NUM = "33611111111";   // numéro fictif : le vrai numéro de Max ne figure jamais dans le dépôt

function kvFactice() {
  const m = new Map();
  return {
    m,
    async get(k, type) { const v = m.get(k); if (v === undefined) return null; return type === "arrayBuffer" ? (typeof v === "string" ? new TextEncoder().encode(v).buffer : v) : (typeof v === "string" ? v : "[binaire]"); },
    async put(k, v) { m.set(k, v); },
    async delete(k) { m.delete(k); },
    async list({ prefix = "" } = {}) { return { keys: [...m.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name })) }; },
  };
}

function monde({ runs = [], run = null } = {}) {
  const appels = [];
  const faux = async (url, init = {}) => {
    const corps = typeof init.body === "string" ? init.body : null;
    appels.push({ url: String(url), methode: init.method || "GET", corps: corps && corps.startsWith("{") ? JSON.parse(corps) : corps, formulaire: init.body instanceof FormData });
    const u = String(url), json = (o, s = 200) => new Response(JSON.stringify(o), { status: s });
    if (u.includes("/media")) return json({ id: "MEDIA1" });
    if (u.includes("/messages")) return json({ messages: [{ id: "wamid.X" }] });
    if (u.includes("/contents/") && (init.method || "GET") === "GET") return json({}, 404);
    if (u.includes("/contents/")) return json({ content: {} }, 201);
    if (u.includes("/dispatches")) return new Response(null, { status: 204 });
    if (/\/actions\/runs\/\d+$/.test(u)) return json(run);
    if (u.includes("/runs?")) return json({ workflow_runs: runs });
    return json({}, 404);
  };
  globalThis.fetch = faux;
  const env = { PROPS: kvFactice(), WHATSAPP_TOKEN: "tok", WHATSAPP_PHONE_ID: "PID", APP_SECRET: "secret", VERIFY_TOKEN: "vt", DESTINATAIRE: "+" + MAX_NUM, CLE_API: "cle", GITHUB_TOKEN: "gh" };
  return { env, appels };
}

const meta = { titre: "Titre de test", resume: "Résumé de test.", legende: "Légende de test.", sources: "Insee · AFP", arrete_a: "30/11 15 h 20", duree: 30 };
function requeteProposition({ cle = "cle", m = meta, taille = 50_000, sansVideo = false } = {}) {
  const f = new FormData();
  f.append("meta", JSON.stringify(m));
  if (!sansVideo) f.append("video", new Blob([new Uint8Array(taille)], { type: "video/mp4" }), "v.mp4");
  return new Request("https://x/proposition", { method: "POST", headers: { authorization: `Bearer ${cle}` }, body: f });
}
async function webhookPost(env, messages, { signer = true, now = Date.now() } = {}) {
  const corps = JSON.stringify({ entry: [{ changes: [{ value: { messages } }] }] });
  const sig = signer ? "sha256=" + (await hmacHex("secret", corps)) : "sha256=faux";
  return worker.fetch(new Request("https://x/webhook", { method: "POST", headers: { "x-hub-signature-256": sig }, body: corps }), env);
}
const bouton = (id, payload, from = MAX_NUM) => ({ id, from, timestamp: String(Math.floor(Date.now() / 1000)), type: "interactive", interactive: { type: "button_reply", button_reply: { id: payload, title: "x" } } });
const modele = (id, payload, from = MAX_NUM) => ({ id, from, timestamp: String(Math.floor(Date.now() / 1000)), type: "button", button: { payload, text: "Voir la proposition" } });
const texte = (id, body, from = MAX_NUM) => ({ id, from, timestamp: String(Math.floor(Date.now() / 1000)), type: "text", text: { body } });
const envoisWa = (appels) => appels.filter((a) => a.url.includes("/messages")).map((a) => a.corps);
const prop = async (env, id) => JSON.parse(await env.PROPS.get(`prop:${id}`));

test("webhook GET : vérification Meta", async () => {
  const { env } = monde();
  const ok = await worker.fetch(new Request("https://x/webhook?hub.mode=subscribe&hub.verify_token=vt&hub.challenge=123"), env);
  assert.equal(await ok.text(), "123");
  const non = await worker.fetch(new Request("https://x/webhook?hub.mode=subscribe&hub.verify_token=mauvais&hub.challenge=123"), env);
  assert.equal(non.status, 403);
});

test("webhook POST : signature invalide refusée, autre numéro ignoré", async () => {
  const { env, appels } = monde();
  assert.equal((await webhookPost(env, [texte("a", "oui")], { signer: false })).status, 401);
  assert.equal((await webhookPost(env, [texte("b", "oui", "33699999999")])).status, 200);
  assert.equal(appels.length, 0, "aucun appel sortant pour un inconnu");
  assert.equal(await env.PROPS.get("fenetre"), null, "la fenêtre ne s'ouvre pas pour un inconnu");
});

test("création : clé obligatoire, champs vérifiés, taille vérifiée", async () => {
  const { env } = monde();
  assert.equal((await creerProposition(env, requeteProposition({ cle: "mauvaise" }))).status, 401);
  assert.equal((await creerProposition(env, requeteProposition({ sansVideo: true }))).status, 400);
  assert.equal((await creerProposition(env, requeteProposition({ m: { ...meta, legende: "" } }))).status, 400);
  assert.equal((await creerProposition(env, requeteProposition({ taille: 100 }))).status, 400);
  assert.equal((await creerProposition(env, requeteProposition({ taille: 17 * 1024 * 1024 }))).status, 400);
});

test("fenêtre fermée : modèle de message avec bouton VOIR ; plafond de 3 par jour", async () => {
  const { env, appels } = monde();
  const r = await creerProposition(env, requeteProposition());
  const j = await r.json();
  assert.equal(j.mode, "modele"); assert.equal(j.id, "1"); assert.equal(j.restantes_aujourdhui, 2);
  const [msg] = envoisWa(appels);
  assert.equal(msg.type, "template"); assert.equal(msg.to, MAX_NUM);
  assert.equal(msg.template.components[0].parameters[0].payload, "VOIR:1");
  await creerProposition(env, requeteProposition()); await creerProposition(env, requeteProposition());
  const quatrieme = await creerProposition(env, requeteProposition());
  assert.equal(quatrieme.status, 429);
  assert.equal(MAX_PAR_JOUR, 3);
});

test("VOIR : envoie légende + vidéo + 3 boutons ; ouvre la fenêtre", async () => {
  const { env, appels } = monde();
  await creerProposition(env, requeteProposition());
  await webhookPost(env, [modele("m1", "VOIR:1")]);
  const envois = envoisWa(appels);
  assert.ok(appels.some((a) => a.url.includes("/media") && a.formulaire), "vidéo téléversée");
  const texteMsg = envois.find((e) => e.type === "text"), inter = envois.find((e) => e.type === "interactive");
  assert.match(texteMsg.text.body, /Proposition n°1/); assert.match(texteMsg.text.body, /Légende de test\./);
  assert.equal(inter.interactive.header.video.id, "MEDIA1");
  assert.deepEqual(inter.interactive.action.buttons.map((b) => b.reply.id), ["PUB:1", "STO:1", "NON:1"]);
  assert.ok(inter.interactive.action.buttons.every((b) => b.reply.title.length <= 20));
  assert.ok(Number(await env.PROPS.get("fenetre")) > 0);
});

test("fenêtre ouverte : proposition envoyée directement", async () => {
  const { env, appels } = monde();
  await env.PROPS.put("fenetre", String(Date.now() - 3600_000));
  const j = await (await creerProposition(env, requeteProposition())).json();
  assert.equal(j.mode, "direct");
  assert.ok(envoisWa(appels).some((e) => e.type === "interactive"));
});

test("PUB : dépôt des 3 fichiers, déclenchement du Reel, une seule publication possible", async () => {
  const { env, appels } = monde();
  await creerProposition(env, requeteProposition());
  await webhookPost(env, [bouton("b1", "PUB:1")]);
  const puts = appels.filter((a) => a.methode === "PUT");
  const chemins = puts.map((p) => decodeURIComponent(p.url.split("/contents/")[1]));
  const dossier = `data/reels_prets/actu-${jourParis(Date.now())}-1`;
  assert.deepEqual(chemins, [`${dossier}/video.mp4`, `${dossier}/legende.txt`, `${dossier}/meta.json`], "meta.json en dernier");
  const metaDepose = JSON.parse(Buffer.from(puts[2].corps.content, "base64").toString());
  assert.equal(metaDepose.publier_le, new Date().toISOString().slice(0, 10));
  assert.equal(metaDepose.story_le, undefined);
  assert.equal(metaDepose.id, `actu-${jourParis(Date.now())}-1`);
  const d = appels.filter((a) => a.url.includes("/dispatches"));
  assert.equal(d.length, 1); assert.deepEqual(d[0].corps.inputs, { type: "reel", publier: "true", plateformes: "facebook,instagram" });
  assert.equal((await prop(env, "1")).statut, "publication");
  await webhookPost(env, [bouton("b2", "PUB:1")]);   // second clic : rien de plus
  assert.equal(appels.filter((a) => a.url.includes("/dispatches")).length, 1);
  assert.ok(envoisWa(appels).some((e) => e.type === "text" && /déjà traitée/.test(e.text.body)));
});

test("STO : story_le dans meta ; la Story n'est déclenchée qu'après le succès du Reel ; message final", async () => {
  const w = monde();
  const { env } = w;
  await creerProposition(env, requeteProposition());
  await webhookPost(env, [bouton("s1", "STO:1")]);
  const put = w.appels.filter((a) => a.methode === "PUT")[2];
  assert.equal(JSON.parse(Buffer.from(put.corps.content, "base64").toString()).story_le, new Date().toISOString().slice(0, 10));
  assert.equal(w.appels.filter((a) => a.url.includes("/dispatches")).length, 1, "Story pas encore déclenchée");
  const maintenant = Date.now();
  // le run du Reel est en cours
  globalThis.fetch = (await (async () => { const m = monde({ runs: [{ id: 77, created_at: new Date(maintenant).toISOString(), status: "in_progress" }], run: { id: 77, status: "in_progress" } }); w.appels2 = m.appels; return globalThis.fetch; })());
  await suivre(env, maintenant + 60_000);
  assert.equal(w.appels2.filter((a) => a.url.includes("/dispatches")).length, 0);
  // le run du Reel est terminé avec succès : la Story part
  globalThis.fetch = monde({ run: { id: 77, status: "completed", conclusion: "success", html_url: "u" } }).env && globalThis.fetch;
  const m2 = monde({ run: { id: 77, status: "completed", conclusion: "success", html_url: "u" }, runs: [] });
  await suivre(env, maintenant + 120_000);
  const disp = m2.appels.filter((a) => a.url.includes("/dispatches"));
  assert.equal(disp.length, 1); assert.deepEqual(disp[0].corps.inputs, { type: "story", publier: "true", plateformes: "instagram" });
  // le run de la Story : trouvé puis terminé
  const m3 = monde({ runs: [{ id: 88, created_at: new Date(maintenant + 120_000).toISOString(), status: "completed", conclusion: "success", html_url: "u" }], run: { id: 88, status: "completed", conclusion: "success", html_url: "u" } });
  await suivre(env, maintenant + 180_000);
  await suivre(env, maintenant + 200_000);
  assert.ok(envoisWa(m3.appels).some((e) => e.type === "text" && /publiée/.test(e.text.body) && /Story/.test(e.text.body)));
  assert.deepEqual(JSON.parse(await env.PROPS.get("watch")), []);
  assert.equal(JSON.parse(await env.PROPS.get("prop:1")).statut, "publiee");
});

test("échec du run : message d'échec, pas de Story", async () => {
  const { env } = monde();
  await creerProposition(env, requeteProposition());
  await webhookPost(env, [bouton("f1", "STO:1")]);
  const maintenant = Date.now();
  const m = monde({ runs: [{ id: 5, created_at: new Date(maintenant).toISOString(), status: "completed", conclusion: "failure", html_url: "https://run" }], run: { id: 5, status: "completed", conclusion: "failure", html_url: "https://run" } });
  await suivre(env, maintenant + 60_000);
  await suivre(env, maintenant + 90_000);
  assert.equal(m.appels.filter((a) => a.url.includes("/dispatches")).length, 0);
  assert.ok(envoisWa(m.appels).some((e) => e.type === "text" && /échoué/.test(e.text.body)));
  assert.equal(JSON.parse(await env.PROPS.get("prop:1")).statut, "echec_publication");
});

test("NON : ignorée, vidéo supprimée, jamais publiée", async () => {
  const { env, appels } = monde();
  await creerProposition(env, requeteProposition());
  await webhookPost(env, [bouton("n1", "NON:1")]);
  assert.equal((await prop(env, "1")).statut, "ignoree");
  assert.equal(await env.PROPS.get("vid:1"), null);
  assert.equal(appels.filter((a) => a.methode === "PUT" || a.url.includes("/dispatches")).length, 0);
});

test("expirée après 3 h : rien n'est publié", async () => {
  const { env, appels } = monde();
  await creerProposition(env, requeteProposition());
  const p = await prop(env, "1");
  assert.equal(p.expire - p.cree, VALIDITE_MS);
  const retour = await traiterReponse(env, { action: "PUB", propId: "1" }, p.expire + 1);
  assert.equal(retour, "expiree");
  assert.equal((await prop(env, "1")).statut, "expiree");
  assert.equal(appels.filter((a) => a.methode === "PUT" || a.url.includes("/dispatches")).length, 0);
});

test("texte libre : « oui 1 », « story 1 », « non », « oui » sans numéro", () => {
  const e = (b) => extraireReponses({ entry: [{ changes: [{ value: { messages: [texte("t", b)] } }] }] }, MAX_NUM)[0];
  assert.deepEqual([e("OUI 1").action, e("OUI 1").propId], ["PUB", "1"]);
  assert.deepEqual([e("story n°2").action, e("story n°2").propId], ["STO", "2"]);
  assert.deepEqual([e("non 3").action, e("non 3").propId], ["NON", "3"]);
  assert.deepEqual([e("ok").action, e("ok").propId], ["PUB", null]);
  assert.equal(e("bonjour").action, "TEXTE");
});

test("« oui » sans numéro : s'applique à l'unique proposition en attente", async () => {
  const { env, appels } = monde();
  await creerProposition(env, requeteProposition());
  await webhookPost(env, [texte("o1", "oui")]);
  assert.equal(appels.filter((a) => a.url.includes("/dispatches")).length, 1);
});

test("même événement reçu deux fois : traité une seule fois", async () => {
  const { env, appels } = monde();
  await creerProposition(env, requeteProposition());
  await webhookPost(env, [bouton("dup", "PUB:1")]);
  await webhookPost(env, [bouton("dup", "PUB:1")]);
  assert.equal(appels.filter((a) => a.url.includes("/dispatches")).length, 1);
});

test("échec GitHub : message clair, statut échec, pas de watch", async () => {
  const { env } = monde();
  await creerProposition(env, requeteProposition());
  const base = globalThis.fetch;
  const appels = [];
  globalThis.fetch = async (u, i = {}) => { appels.push(String(u)); if ((i.method || "GET") === "PUT") return new Response("{}", { status: 403 }); return base(u, i); };
  await webhookPost(env, [bouton("g1", "PUB:1")]);
  assert.equal((await prop(env, "1")).statut, "echec_publication");
  assert.equal(await env.PROPS.get("watch"), null);
});

test("envoi WhatsApp raté : 502 et la proposition ne compte pas dans le plafond du jour", async () => {
  const { env } = monde();
  const base = globalThis.fetch;
  globalThis.fetch = async (u, i = {}) => (String(u).includes("/messages") ? new Response(JSON.stringify({ error: { message: "jeton invalide" } }), { status: 401 }) : base(u, i));
  const r = await creerProposition(env, requeteProposition());
  assert.equal(r.status, 502);
  assert.equal(Number(await env.PROPS.get(`jour:${jourParis(Date.now())}`)), 0);
  assert.equal((await prop(env, "1")).statut, "echec_envoi");
});
