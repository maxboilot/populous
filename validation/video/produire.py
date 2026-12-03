#!/usr/bin/env python3
"""Produit un Reel d'actu de bout en bout : spec.json -> projet HyperFrames -> bande son -> contrôle -> rendu MP4 -> miniature.
Usage : python3 -I produire.py spec.json            (écrit dans validation/video/_rendus/<id>/, ou $ACTUS_DIR/<id>/ ; imprime un compte rendu JSON)
ffmpeg et ffprobe : ceux du PATH (sur le Mac de Max : Hyperframes-test/outils/bin, ajouté s'il existe). Musique : carrousels/moteur/reel du dépôt
(instru2.mp3 déchiffré, voir publier_reseaux.yml).
Code de sortie 0 seulement si le contrôle HyperFrames n'a AUCUNE erreur ; les avertissements sont listés (à lire avant d'envoyer).
Les transitions entre scènes provoquent des « content_overlap » attendus : ils sont signalés à part (ignorables)."""
import json, os, subprocess, sys
from pathlib import Path

ICI = Path(__file__).resolve().parent
DEPOT = ICI.parent.parent
BIN_MAC = Path.home() / "Desktop" / "Populous" / "reseaux" / "Hyperframes-test" / "outils" / "bin"
ENV = {**os.environ, "POPULOUS_REEL": str(DEPOT / "carrousels" / "moteur" / "reel"),
       "PATH": (f"{BIN_MAC}:" if BIN_MAC.is_dir() else "") + os.environ.get("PATH", "")}
HF = "hyperframes@0.8.222"

def lancer(cmd, cwd, **kw):
    return subprocess.run(cmd, cwd=cwd, env=ENV, capture_output=True, text=True, **kw)

def main(spec_path):
    spec_path = str(Path(spec_path).resolve())      # construire_actu.py tourne dans un autre dossier : chemin absolu
    spec = json.loads(Path(spec_path).read_text(encoding="utf-8"))
    sortie = Path(os.environ.get("ACTUS_DIR") or ICI / "_rendus") / spec["id"]
    r = lancer([sys.executable, "-I", str(ICI / "construire_actu.py"), str(spec_path), str(sortie)], ICI)
    if r.returncode: print(json.dumps({"ok": False, "etape": "construire", "message": (r.stdout + r.stderr).strip()[-800:]}, ensure_ascii=False)); return 1
    r = lancer([sys.executable, "-I", "son.py"], sortie)
    if r.returncode: print(json.dumps({"ok": False, "etape": "son", "message": (r.stdout + r.stderr).strip()[-800:]}, ensure_ascii=False)); return 1
    r = lancer(["npx", HF, "check", "--json"], sortie, timeout=600)
    try: chk = json.loads(r.stdout)
    except ValueError: print(json.dumps({"ok": False, "etape": "check", "message": (r.stdout + r.stderr).strip()[-800:]}, ensure_ascii=False)); return 1
    erreurs, avert, attendus = [], [], []
    for k in ("lint", "runtime", "layout", "contrast", "craft", "audio"):
        for f in chk.get(k, {}).get("findings", []):
            if f["code"] == "nested_structure_needs_subcomposition": continue
            ligne = f"{k}/{f['code']} @{f.get('time')} {f.get('selector', '')} : {f['message'][:160]}"
            if f["severity"] == "error": erreurs.append(ligne)
            elif f["code"] == "content_overlap": attendus.append(ligne)
            else: avert.append(ligne)
    if erreurs: print(json.dumps({"ok": False, "etape": "check", "erreurs": erreurs, "avertissements": avert}, ensure_ascii=False)); return 1
    mp4 = sortie / "renders" / "reel.mp4"; mp4.parent.mkdir(exist_ok=True)
    r = lancer(["npx", HF, "render", "-w", "2", "-o", str(mp4)], sortie, timeout=900)
    if r.returncode or not mp4.exists(): print(json.dumps({"ok": False, "etape": "rendu", "message": (r.stdout + r.stderr).strip()[-800:]}, ensure_ascii=False)); return 1
    miniature = sortie / "renders" / "miniature.png"
    lancer(["ffmpeg", "-v", "error", "-y", "-ss", "1.3", "-i", str(mp4), "-frames:v", "1", str(miniature)], sortie)
    planche = sortie / "renders" / "planche.jpg"      # 6 images régulières, à regarder avant d'envoyer
    lancer(["ffmpeg", "-v", "error", "-y", "-i", str(mp4), "-vf", "fps=1/5,scale=270:-1,tile=6x2", "-frames:v", "1", str(planche)], sortie)
    duree = lancer(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(mp4)], sortie).stdout.strip()
    print(json.dumps({"ok": True, "mp4": str(mp4), "miniature": str(miniature), "planche": str(planche), "duree_s": float(duree or 0), "taille_mo": round(mp4.stat().st_size / 1e6, 1),
                      "avertissements": avert, "chevauchements_de_transition": len(attendus)}, ensure_ascii=False))
    return 0

if __name__ == "__main__":
    if len(sys.argv) != 2: raise SystemExit(__doc__)
    sys.exit(main(sys.argv[1]))
