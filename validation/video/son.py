#!/usr/bin/env python3
"""Bande son du post « Lisnard passe devant Philippe » : l'instru de Max (extrait de 52,6 s, voir populous-app/carrousels/moteur/reel/musique.py)
calée sur ses temps (109,93 BPM = 0,5458 s). 1er visuel = partie calme ; dès le 2e = groove (filtre qui s'ouvre) ; baisse de volume sur la fin ;
silence de 0,9 s ; reprise du groove sur la carte Populous.
Usage : export PATH=~/Desktop/Populous/reseaux/Hyperframes-test/outils/bin:$PATH && python3 -I son.py   -> assets/audio/bande_son.wav
Les temps (N2, NE) DOIVENT être ceux de construire.py : ils sont importés de là."""
import os, subprocess, sys, wave
from pathlib import Path
import numpy as np
ICI = Path(__file__).resolve().parent
REEL = Path(os.environ.get("POPULOUS_REEL") or Path.home() / "populous-app" / "carrousels" / "moteur" / "reel")
sys.path.insert(0, str(REEL)); sys.path.insert(0, str(ICI))
import musique
from rythme import N2, NE, DUREE, FIN_D

y = musique.piste(musique.charger(), N2, NE, DUREE + 0.1, FIN_D)
brut, sortie = ICI / "assets" / "audio" / "_brut.wav", ICI / "assets" / "audio" / "bande_son.wav"
with wave.open(str(brut), "wb") as w:
    w.setnchannels(2); w.setsampwidth(2); w.setframerate(musique.SR); w.writeframes((np.clip(y, -1, 1) * 32767).astype(np.int16).tobytes())
subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", str(brut), "-af",
                f"acompressor=threshold=0.16:ratio=2:attack=25:release=300,loudnorm=I=-17:TP=-2.5:LRA=14,afade=t=out:st={DUREE - 0.8:.2f}:d=0.8,atrim=0:{DUREE:.2f},alimiter=limit=0.66:level=disabled",
                "-ar", "44100", "-ac", "2", str(sortie)], check=True)
brut.unlink()
print("bande_son.wav :", round(DUREE, 2), "s")
