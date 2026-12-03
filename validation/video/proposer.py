#!/usr/bin/env python3
"""Envoie une proposition de post au Worker de validation (qui prévient Max sur WhatsApp), ou lit le quota du jour.
Configuration : tâche cloud (ni CLE_API ni fichier) : aucune clé ici, le proxy de l'environnement ajoute l'en-tête Authorization (« secret réseau »).
Sinon : variables d'environnement CLE_API (et URL_VALIDATION, facultative) — c'est le cas de la tâche cloud —,
sinon ~/.populous/validation.env (Mac de Max, droits 600), deux lignes :  URL=https://populous-validation.<compte>.workers.dev   et   CLE_API=<clé>
La clé n'est jamais affichée ni passée en argument de commande (curl la lit sur son entrée standard).
Usage : python3 -I proposer.py quota
        python3 -I proposer.py historique          (propositions des 3 derniers jours : titre, statut)
        python3 -I proposer.py envoyer --video reel.mp4 --meta meta.json
meta.json : {"titre": "...", "resume": "...", "legende": "...", "sources": "...", "arrete_a": "30/11 15 h 20", "duree": 33.6}   (limites : titre 140, resume 800, legende 2000, sources 300)"""
import json, os, subprocess, sys
from pathlib import Path

CONF = Path.home() / ".populous" / "validation.env"

URL_DEFAUT = "https://populous-validation.maxboilotpopulous.workers.dev"

def config():
    if os.environ.get("CLE_API"): return (os.environ.get("URL_VALIDATION") or URL_DEFAUT).rstrip("/"), os.environ["CLE_API"].strip()
    if not CONF.exists():    # tâche cloud : la clé est ajoutée par le proxy (« secret réseau » de l'environnement)
        return (os.environ.get("URL_VALIDATION") or URL_DEFAUT).rstrip("/"), None
    d = dict(l.strip().split("=", 1) for l in CONF.read_text().splitlines() if "=" in l and not l.startswith("#"))
    if not d.get("URL") or not d.get("CLE_API"): raise SystemExit("STOP : URL ou CLE_API manquant dans " + str(CONF))
    return d["URL"].rstrip("/"), d["CLE_API"]

def appeler(methode, chemin, formulaire=None):
    url, cle = config()
    cmd = ["curl", "-sS", "-m", "120", "-X", methode, "-w", "\n%{http_code}", "-K", "-", url + chemin]
    for k, v in (formulaire or {}).items(): cmd += ["-F", f"{k}={v}"]
    r = subprocess.run(cmd, input=f'header = "Authorization: Bearer {cle}"\n' if cle else "", capture_output=True, text=True)
    corps, _, code = r.stdout.rpartition("\n")
    try: j = json.loads(corps)
    except ValueError: j = {"brut": corps[:300]}
    return int(code or 0), j, r.stderr.strip()[-200:]

if __name__ == "__main__":
    a = sys.argv[1:]
    if a[:1] == ["quota"]:
        code, j, err = appeler("GET", "/quota"); print(json.dumps({"http": code, **j}, ensure_ascii=False)); sys.exit(0 if code == 200 else 1)
    if a[:1] == ["historique"]:
        code, j, err = appeler("GET", "/historique"); print(json.dumps({"http": code, **j}, ensure_ascii=False)); sys.exit(0 if code == 200 else 1)
    if a[:1] == ["envoyer"] and "--video" in a and "--meta" in a:
        video, meta = Path(a[a.index("--video") + 1]), Path(a[a.index("--meta") + 1])
        m = json.loads(meta.read_text(encoding="utf-8"))
        for k in ("titre", "resume", "legende", "sources", "arrete_a"):
            if not m.get(k): raise SystemExit(f"STOP : meta.{k} manquant")
        code, j, err = appeler("POST", "/proposition", {"meta": "<" + str(meta), "video": f"@{video};type=video/mp4"})
        print(json.dumps({"http": code, **j, **({"curl": err} if err else {})}, ensure_ascii=False)); sys.exit(0 if code == 200 else 1)
    raise SystemExit(__doc__)
