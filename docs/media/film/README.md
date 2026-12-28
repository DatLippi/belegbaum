# Belegbaum-Film (README), 2026-12-21

Quelle des Films oben in der README (`docs/media/belegbaum-film.gif`, Video mit Ton `docs/media/belegbaum-film.mp4`).
Erstellt mit cinetic-studio (https://github.com/Leonxlnx/cinetic, MIT). 20 s, 1920×1080, 60 fps, Stereo-AAC,
−15 LUFS, True Peak −1,5 dBTP.

- `film.py`: Bild (Skia). Eine Rechnung wandert durch die Bereiche der App; das Kopfband nimmt jeweils die
  Bereichsfarbe an (Verkauf grün, Finanzen blau, System grau): Rechnung schreiben → als E-Rechnung senden
  (ZUGFeRD-PDF und XRechnung-XML, vom Kunden angesehen) → Bankumsatz zuordnen, offene Summe sinkt → neues Glied der
  Hash-Kette, Kette prüfen → die App wird zum Belegbaum-Zeichen, darunter der Slogan.
- `audio.py`: Musik und Geräusche, komplett synthetisch erzeugt (keine fremden Aufnahmen, keine Lizenzpflichten).
- `fonts/`: statische Schnitte (400/600/700/800) von `public/fonts/archivo-latin.woff2` (Archivo, SIL OFL 1.1).
- Die Oberfläche ist nachgestellt nach `DESIGN.md` (Farben, Schrift, Bereichsfarben) und den englischen
  Oberflächentexten; Firmen, Beträge und Hashes sind erfunden. Keine Bildschirmaufnahme.

Neu bauen (im Ordner `docs/media/film/`):

    export CINETIC_SCRIPTS=<cinetic-studio>/scripts   # https://github.com/Leonxlnx/cinetic
    PY=python   # mit numpy, scipy, skia-python, opencv-python-headless
    $PY film.py render out/picture.mp4 && $PY audio.py
    ffmpeg -i out/belegbaum-film.mp4 -vf "fps=20,scale=960:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=128:stats_mode=diff[p];[b][p]paletteuse=dither=sierra2_4a:diff_mode=rectangle" -loop 0 out/belegbaum-film.gif

Prüfung: `review.py --web` ohne Fehler.
