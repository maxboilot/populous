#!/usr/bin/env python3
"""Générateur de Reels « actu politique » Populous : une description (spec.json) -> un projet HyperFrames 1080x1920 avec la charte et la musique habituelles.
Texte automatiquement renvoyé à la ligne (mesure réelle des polices), durée de chaque scène calculée sur le temps de lecture (0,5 s + 0,3 s par mot), calée sur les temps de l'instru.
Usage : python3 -I construire_actu.py spec.json SORTIE_DIR      (puis : python3 -I son.py, hyperframes check, render ; voir produire.py)

Format de spec.json (tout le texte est du texte brut ; pas de HTML) :
{
  "id": "sarkozy-appel-2026-11-30",
  "kicker": "AFFAIRE LIBYENNE", "ligne1": "Nicolas Sarkozy", "ligne2": "condamné en appel", "sous": "30 novembre 2026",
  "scenes": [
    {"type": "chiffre", "surtitre": "Cour d'appel de Paris", "titre": "La peine prononcée",
     "grand": "5 ans", "ligne_a": "de prison ferme,", "ligne_b": "sans mandat de dépôt.",
     "cartes": [{"texte": "100 000 € d'amende"}], "notes": ["Pas d'incarcération immédiate."]},
    {"type": "cartes", "surtitre": "Dans le détail", "titre": "Ce que la cour a jugé",
     "cartes": [{"etiquette": "COUPABLE", "titre": "d'association de malfaiteurs.", "accent": true},
                {"etiquette": "RELAXÉ", "titre": "de corruption passive", "texte": "couverte par l'immunité présidentielle."}],
     "notes": ["Informations du 30 novembre 2026"]}
  ],
  "finale": {"surtitre": "Justice", "sources": "franceinfo · ICI · France 24 · Reuters"}
}
Règles : 2 à 5 scènes ; 1 à 3 cartes par scène ; la vidéo ne doit pas dépasser ~36 s de contenu (limite de la musique).
"""
import html, json, math, shutil, sys
from pathlib import Path
from PIL import ImageFont

ICI = Path(__file__).resolve().parent
sys.path.insert(0, str(ICI))                # blocs.py, base.css et lib.js sont à côté
import blocs                                # noqa: E402

B = 0.5458                                  # un temps de l'instru (109,93 BPM)
N2, PAUSE, FIN_D, MAX_CONTENU = 5, 0.9, 4.3, 66
POLICES = {800: ICI / "assets" / "fonts" / "PlusJakartaSans-ExtraBold.ttf", 700: ICI / "assets" / "fonts" / "PlusJakartaSans-Bold.ttf", 500: ICI / "assets" / "fonts" / "PlusJakartaSans-Medium.ttf"}
_cache = {}

def largeur(texte, taille, poids):
    cle = (taille, poids)
    if cle not in _cache:
        _cache[cle] = ImageFont.truetype(str(POLICES[poids]), taille)
    return _cache[cle].getlength(texte) * 1.03          # marge : crénage et espacement des lettres

def envelopper(texte, taille, poids, largeur_max):
    lignes = []
    for para in str(texte).split("\n"):
        courant = ""
        for mot in para.split():
            essai = (courant + " " + mot).strip()
            if largeur(essai, taille, poids) <= largeur_max or not courant:
                courant = essai
            else:
                lignes.append(courant); courant = mot
        lignes.append(courant)
    return lignes

mots = lambda *t: sum(len(str(x).split()) for x in t if x)
lecture = lambda n: 0.5 + 0.3 * n
e = lambda s: html.escape(str(s).replace("'", "’"), quote=True)
T = lambda k: round(k * B, 4)

LARG_TITRE, LARG_CARTE, X_CARTE, W_CARTE, PAD = 900, 792, 90, 900, 54

def titre_html(sid, texte, dark, taille=76):
    lignes = envelopper(texte, taille, 800, LARG_TITRE)
    if len(lignes) > 3:
        raise SystemExit(f"STOP : titre trop long ({len(lignes)} lignes) : « {texte} »")
    out, ids = [], []
    for k, ln in enumerate(lignes):
        col = "#fff" if dark else ("var(--ink)" if k < len(lignes) - 1 or len(lignes) == 1 else "var(--accent)")
        if dark and k == len(lignes) - 1 and len(lignes) > 1: col = "#8FB1FA"
        out.append(f'<div id="{sid}t{k}" class="hl" style="top:{292 + k * round(taille * 1.22)}px;font-size:{taille}px;color:{col}">{e(ln)}</div>')
        ids.append(f"#{sid}t{k}")
    bas = 292 + len(lignes) * round(taille * 1.22)
    return "\n".join(out), ids, bas

def carte_html(sid, k, y, c, dark, taille_texte):
    """Une carte : étiquette, titre, texte. Renvoie (html, hauteur)."""
    accent = bool(c.get("accent"))
    if dark:
        fond = "background:#fff" if accent else "background:rgba(255,255,255,.09);border:2px solid rgba(190,202,255,.34)"
        c_et, c_ti, c_tx = ("var(--accent)", "var(--ink)", "var(--corps)") if accent else ("#8FB1FA", "#fff", "#BECAFF")
    else:
        fond = "background:var(--ink);box-shadow:0 22px 54px rgba(16,25,63,.26)" if accent else "background:#fff;box-shadow:0 22px 54px rgba(16,25,63,.14)"
        c_et, c_ti, c_tx = ("#FFCB6E", "#fff", "#BECAFF") if accent else ("var(--accent)", "var(--ink)", "var(--corps)")
    y_rel, out = 46, []
    if c.get("etiquette"):
        out.append(f'<div class="t" style="left:{PAD}px;top:{y_rel}px;font-size:32px;letter-spacing:.08em;color:{c_et}">{e(str(c["etiquette"]).upper())}</div>'); y_rel += 74
    if c.get("titre"):
        ts = 56 if mots(c["titre"]) <= 8 else 48
        for ln in envelopper(c["titre"], ts, 800, LARG_CARTE):
            out.append(f'<div class="t" style="left:{PAD}px;top:{y_rel}px;font-size:{ts}px;color:{c_ti}">{e(ln)}</div>'); y_rel += round(ts * 1.2)
        y_rel += 8
    if c.get("texte"):
        for ln in envelopper(c["texte"], taille_texte, 500, LARG_CARTE):
            out.append(f'<div class="t" style="left:{PAD}px;top:{y_rel}px;font-size:{taille_texte}px;font-weight:500;color:{c_tx}">{e(ln)}</div>'); y_rel += round(taille_texte * 1.32)
    h = y_rel + 40 - (8 if not c.get("texte") and c.get("titre") else 0)
    return f'<div id="{sid}c{k}" class="carte" data-hold style="top:{y}px;height:{h}px;{fond}">' + "".join(out) + "</div>", h

def scene(i, spec, debut_temps):
    """Construit la scène i (i >= 1). Renvoie (html, js, duree_en_temps, theme)."""
    sid = f"s{i}"
    dark = (i % 2 == 0)
    t0 = T(debut_temps)
    kicker = spec.get("surtitre", "")
    titre, ids_titre, y = titre_html(sid, spec["titre"], dark)
    html_ = [f'<div id="{sid}e" class="eb2" style="top:230px;color:{"#BECAFF" if dark else "var(--accent)"};font-weight:800">{e(kicker)}</div>', titre]
    js = [f'blurIn("#{sid}e", {t0 + 0.2:.3f}, 0.28);'] + [f'blurIn("{idt}", {t0 + 0.3 + 0.08 * k:.3f}, 0.3, 14);' for k, idt in enumerate(ids_titre)]
    y += 56
    cartes = list(spec.get("cartes", []))
    ts_texte = 38
    t, ids_anim = t0 + 0.9, []
    if spec["type"] == "chiffre":
        grand = spec["grand"]
        fond = "background:#fff" if dark else "background:var(--ink);box-shadow:0 26px 60px rgba(16,25,63,.28)"
        c1, c2, c3 = ("var(--ink)", "var(--accent)", "var(--ink)") if dark else ("#fff", "#8FB1FA", "#fff")
        h = 440 if spec.get("ligne_b") else 360
        html_.append(f'<div id="{sid}g" class="carte" data-hold style="top:{y}px;height:{h}px;{fond}"><div class="t" style="left:60px;top:56px;font-size:150px;color:{c1}">{e(grand)}</div>'
                     f'<div class="t" style="left:60px;top:256px;font-size:62px;color:{c2}">{e(spec.get("ligne_a", ""))}</div>'
                     + (f'<div class="t" style="left:60px;top:342px;font-size:46px;font-weight:500;color:{c3}">{e(spec["ligne_b"])}</div>' if spec.get("ligne_b") else "") + "</div>")
        js.append(f'pop("#{sid}g", {t:.3f});')
        t += max(1.3, lecture(mots(grand, spec.get("ligne_a"), spec.get("ligne_b"))) * 0.6); y += h + 36
    for k, c in enumerate(cartes):
        while True:
            ch, h = carte_html(sid, k, y, c, dark, ts_texte)
            if y + h <= 1560 or ts_texte <= 32: break
            ts_texte -= 2
        html_.append(ch); js.append(f'pop("#{sid}c{k}", {t:.3f});')
        t += max(1.2, lecture(mots(c.get("etiquette"), c.get("titre"), c.get("texte"))) * 0.62); y += h + 34
    for k, n in enumerate(spec.get("notes", [])):
        for j, ln in enumerate(envelopper(n, 34, 500, W_CARTE)):
            html_.append(f'<div id="{sid}n{k}_{j}" class="t" style="left:{X_CARTE}px;top:{y}px;font-size:34px;font-weight:{"700" if k == 0 and not dark else "500"};color:{"#BECAFF" if dark else "var(--corps)"}">{e(ln)}</div>')
            js.append(f'blurIn("#{sid}n{k}_{j}", {t:.3f}, 0.3, 12);'); y += 46
        t += lecture(mots(n)) * 0.45
    if y > 1700:
        raise SystemExit(f"STOP : la scène {i} (« {spec['titre']} ») dépasse l'écran (y = {y}) : raccourcir le texte ou retirer une carte.")
    fin = t + 0.8
    temps = max(8, math.ceil((fin - t0) / B))
    return "\n          ".join(html_), "\n      ".join(js), temps, dark

def main(chemin_spec, sortie):
    spec = json.loads(Path(chemin_spec).read_text(encoding="utf-8"))
    sortie = Path(sortie); sortie.mkdir(parents=True, exist_ok=True)
    for k in ("id", "kicker", "ligne1", "ligne2", "scenes", "finale"):
        if k not in spec: raise SystemExit(f"STOP : spec incomplète, champ « {k} » manquant")
    if not 1 <= len(spec["scenes"]) <= 5: raise SystemExit("STOP : 1 à 5 scènes")
    if len(envelopper(spec["ligne1"], 112, 800, 980)) > 1 or len(envelopper(spec["ligne2"], 96, 800, 980)) > 1:
        raise SystemExit("STOP : accroche trop longue (ligne1 ≤ ~18 caractères, ligne2 ≤ ~20)")

    debuts, cur, scenes_html, scenes_js, themes = [], N2, [], [], []
    for i, sc in enumerate(spec["scenes"], start=1):
        h, j, dur, dark = scene(i, sc, cur)
        debuts.append(cur); scenes_html.append(h); scenes_js.append(j); themes.append(dark); cur += dur
    NE = cur
    if NE - N2 > MAX_CONTENU: raise SystemExit(f"STOP : contenu trop long ({NE - N2} temps, max {MAX_CONTENU} ≈ {MAX_CONTENU * B:.0f} s) : raccourcir")
    F0, DUREE = round(NE * B + PAUSE, 4), round(NE * B + PAUSE + FIN_D, 3)

    # fichiers du projet
    for f in ("assets/fonts", "assets/gsap.min.js"):
        src, dst = ICI / f, sortie / f
        if src.is_dir(): shutil.copytree(src, dst, dirs_exist_ok=True)
        else: dst.parent.mkdir(parents=True, exist_ok=True); shutil.copy2(src, dst)
    (sortie / "assets" / "audio").mkdir(parents=True, exist_ok=True)
    for f in ("hyperframes.json", "package.json", "son.py"): shutil.copy2(ICI / f, sortie / f)
    (sortie / "meta.json").write_text(json.dumps({"id": spec["id"], "name": spec["id"]}), encoding="utf-8")
    (sortie / "rythme.py").write_text(f'B = {B}\nN2 = {N2}\nNE = {NE}\nPAUSE = {PAUSE}\nFIN_D = {FIN_D}\nT = lambda k: round(k * B, 4)\nF0 = round(NE * B + PAUSE, 4)\nDUREE = round(F0 + FIN_D, 3)\n', encoding="utf-8")

    fin = spec["finale"]
    fin_html, fin_js = blocs.finale(F0, (fin.get("surtitre", "Actualité"), 470), [("Les faits,", 70, 590, "var(--ink)"), ("sourcés.", 70, 676, "var(--accent)")],
                                    (330, 1330), (176, 940, 0.7), [("L’actu politique, sur Populous.", 48, 700, "var(--corps)", 1090, 1.2)], 1480,
                                    (fin["sources"], 1640, 1.3))
    # hôtes (un par scène)
    hotes, js_hotes = [], []
    hotes.append(f'''<div id="h0" class="clip host" data-start="0" data-duration="{T(debuts[0]) + 0.45:.3f}" data-track-index="0" style="z-index:1"><div class="sc" data-layout-allow-overflow><div class="fill bg-deep"></div>
          <div id="orbs" class="abs" style="left:-160px;top:260px;width:1400px;height:1400px"><div class="orb" style="left:-60px;top:380px;background:radial-gradient(circle, rgba(62,94,245,.42) 0%, rgba(62,94,245,0) 62%)"></div><div class="orb" style="left:560px;top:-80px;background:radial-gradient(circle, rgba(143,177,250,.30) 0%, rgba(143,177,250,0) 62%)"></div></div>
          <div id="a0" class="c soft" style="top:540px;font-size:36px;letter-spacing:.08em;font-weight:800">{e(spec["kicker"].upper())}</div>
          <div id="a1" class="c" style="top:720px;font-size:112px;letter-spacing:-.025em;color:#fff">{e(spec["ligne1"])}</div>
          <div id="a2" class="c" style="top:870px;font-size:96px;letter-spacing:-.025em;color:#8FB1FA">{e(spec["ligne2"])}</div>
          <div id="a3" class="c soft" style="top:1100px;font-size:42px;font-weight:500">{e(spec.get("sous", ""))}</div></div></div>''')
    for i, (h, d0) in enumerate(zip(scenes_html, debuts), start=1):
        fin_scene = (T(debuts[i]) + 0.5) if i < len(debuts) else F0 + 0.4
        debut_h = T(d0) - (0.5 if i == 1 else 0.1)
        fond = "bg-grey" if not themes[i - 1] else "bg-deep"
        wm = '<div class="wm" style="left:853px"><span data-layout-allow-occlusion>Populous</span></div>' if not themes[i - 1] else ""
        hotes.append(f'<div id="h{i}" class="clip host" data-start="{debut_h:.3f}" data-duration="{fin_scene - debut_h:.3f}" data-track-index="{i}" style="z-index:{i + 1}"><div id="sc{i}" class="sc" data-layout-allow-overflow><div class="fill {fond}"></div>{wm}\n          {h}\n        </div></div>')
        js_hotes.append(f'tl.fromTo("#sc{i}", {{ clipPath: "circle(0px at 540px 960px)" }}, {{ clipPath: "circle(2300px at 540px 960px)", duration: 0.7, ease: "power2.inOut" }}, {T(d0) - 0.45:.3f});' if i == 1 else f'monte("#sc{i}", {T(d0) - 0.1:.3f});')

    gabarit = (ICI / "gabarit.html").read_text(encoding="utf-8")
    subs = {"%%DUREE%%": str(DUREE), "%%HOTES%%": "\n\n      ".join(hotes), "%%FINALE_HTML%%": fin_html.replace('<span>Populous</span>', '<span data-layout-allow-occlusion>Populous</span>', 1),
            "%%AF%%": f"{F0 - 0.05:.3f}", "%%DF%%": f"{DUREE - F0 + 0.05:.3f}", "%%PISTE_FIN%%": str(len(hotes) + 1),
            "%%SCENES_JS%%": "\n      ".join(js_hotes + scenes_js), "%%FINALE_JS%%": fin_js, "%%P1%%": f"{T(debuts[0]):.3f}", "%%HOOKEND%%": f"{T(debuts[0]) + 0.45:.3f}"}
    blocs.assembler_texte(gabarit, subs, sortie / "index.html")
    print(json.dumps({"id": spec["id"], "scenes": len(spec["scenes"]), "duree_s": DUREE, "contenu_temps": NE - N2, "dossier": str(sortie)}, ensure_ascii=False))

if __name__ == "__main__":
    if len(sys.argv) != 3: raise SystemExit(__doc__)
    main(sys.argv[1], sys.argv[2])
