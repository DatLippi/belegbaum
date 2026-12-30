# Belegbaum-Film (README)

Quelle des Films oben in der README (`docs/media/belegbaum-film.gif`, Video mit Ton `docs/media/belegbaum-film.mp4`).
Erstellt mit cinetic-studio (https://github.com/Leonxlnx/cinetic, MIT), neu gezeichnet am 29.12.2026 im Aussehen
„Nachtblau“. 20 s, 1920×1080, 60 fps, Stereo-AAC, −15 LUFS, True Peak −1,5 dBTP.

- `film.py`: Bild (Skia). Eine Rechnung wandert durch die App auf nachtblauem Grund; die Markierung im Menü gleitet von
  Seite zu Seite: Rechnung schreiben → als E-Rechnung senden (ZUGFeRD-PDF und XRechnung-XML, vom Kunden angesehen) →
  Bankumsatz zuordnen, offene Summe sinkt → neues Glied der Hash-Kette, Kette prüfen → das Fenster wird zum Blatt des
  Belegbaum-Zeichens, darunter der Slogan.
- `audio.py`: Musik und Geräusche, komplett synthetisch erzeugt (keine fremden Aufnahmen, keine Lizenzpflichten). Die
  Zeiten gehören zu `film.py`: Wer dort eine Szene verschiebt, verschiebt auch ihr Geräusch.
- `palette.py`: Farbtabelle des GIF aus den Farben von `film.py`; ohne sie werden die kleinen Statusfarben grau.
- `fonts/`: statische Schnitte (400/600/700/800) von `public/fonts/archivo-latin.woff2` (Archivo, SIL OFL 1.1).
- Die Oberfläche ist nachgestellt nach `DESIGN.md` und den englischen Oberflächentexten, für die Lesbarkeit vereinfacht;
  Firmen, Beträge und Hashes sind erfunden. Keine Bildschirmaufnahme.

Neu bauen (im Ordner `docs/media/film/`):

    export CINETIC_SCRIPTS=<cinetic-studio>/scripts   # https://github.com/Leonxlnx/cinetic
    PY=python   # mit numpy, scipy, skia-python, opencv-python-headless; dazu ffmpeg und ffprobe im PATH
    $PY film.py still 2.8 9.5 14.6                    # einzelne Bilder zum Prüfen, Zeiten in Sekunden
    $PY film.py render out/picture.mp4 && $PY audio.py
    $PY palette.py out/palette.png
    ffmpeg -i out/belegbaum-film.mp4 -c:v libx264 -preset slow -crf 18 -c:a copy -movflags +faststart out/web.mp4
    ffmpeg -i out/web.mp4 -i out/palette.png -lavfi "[0:v]fps=20,scale=960:-1:flags=lanczos[v];[v][1:v]paletteuse=dither=none:diff_mode=rectangle" -loop 0 out/web.gif

`out/` gehört nicht ins Repository. Zum Schluss `out/web.mp4` mit `review.py out/web.mp4 --web` prüfen
und beide Dateien als `belegbaum-film.mp4` und `belegbaum-film.gif` nach `docs/media/` kopieren.
