#!/usr/bin/env python3
"""README-Bereiche aus einer readme-ai-Ausgabe übernehmen.

Aufruf: readme_bereiche.py <readmeai-ausgabe.md> <README.md> [README.de.md …]

Übernimmt aus der Offline-Ausgabe von readme-ai genau zwei Bereiche und schreibt sie zwischen die Marken der README:

  <!-- readme-ai:badges:start --> … <!-- readme-ai:badges:end -->       Technik-Badges (shields.io)
  <!-- readme-ai:struktur:start --> … <!-- readme-ai:struktur:end -->   Verzeichnisbaum, aufklappbar

Alles außerhalb der Marken bleibt Zeichen für Zeichen erhalten. Mehrere README-Fassungen (README.md englisch,
README.de.md, README.es.md, README.pt-BR.md) bekommen dieselben Bereiche; die Beschriftung des aufklappbaren Baums
folgt der Sprache der Datei. Exit 0: fertig (geändert oder nicht), 1: Bereich nicht in der readme-ai-Ausgabe
gefunden, 2: keine der READMEs hat Marken.
"""
from __future__ import annotations

import re
import sys
from pathlib import Path

BEREICHE = ("badges", "struktur")
# Beschriftung des aufklappbaren Verzeichnisbaums je README-Fassung
BAUM_TITEL = {
    "README.md": "Project structure",
    "README.de.md": "Verzeichnisbaum",
    "README.es.md": "Estructura del proyecto",
    "README.pt-BR.md": "Estrutura do projeto",
}


def badges(text: str) -> str | None:
    """Die shields.io-Bilder nach „Built with the tools and technologies“."""
    zeilen = text.splitlines()
    for i, zeile in enumerate(zeilen):
        if "Built with the tools and technologies" in zeile:
            bilder = []
            for z in zeilen[i + 1 :]:
                if z.strip().startswith("<img") and "img.shields.io" in z:
                    bilder.append(z.strip())
                elif z.strip():
                    break
            return "\n".join(bilder) if bilder else None
    return None


def struktur(text: str, titel: str = "Project structure") -> str | None:
    """Der erste Codeblock unter der Überschrift „Project Structure“, eingeklappt."""
    m = re.search(r"^## .*Project Structure.*?\n(```sh\n.*?\n```)", text, re.S | re.M)
    if not m:
        return None
    return f"<details><summary>{titel}</summary>\n\n" + m.group(1) + "\n\n</details>"


def bereiche_aus_readmeai(text: str, datei: str = "README.md") -> dict[str, str | None]:
    return {"badges": badges(text), "struktur": struktur(text, BAUM_TITEL.get(datei, BAUM_TITEL["README.md"]))}


def marke(name: str, teil: str) -> str:
    return f"<!-- readme-ai:{name}:{teil} -->"


def im_codeblock(text: str, pos: int) -> bool:
    """Liegt pos innerhalb eines ```-Blocks? (Beispiele der Marken in der Doku bleiben so unberührt.)"""
    zaeune = re.findall(r"^\s*```", text[:pos], re.M)
    return len(zaeune) % 2 == 1


def finde(readme: str, name: str) -> re.Match | None:
    """Erste Marke des Bereichs, die eigenständig auf einer Zeile und außerhalb eines Codeblocks steht."""
    muster = re.compile(
        r"^" + re.escape(marke(name, "start")) + r"[ \t]*\n.*?^" + re.escape(marke(name, "end")) + r"[ \t]*$",
        re.S | re.M,
    )
    return next((m for m in muster.finditer(readme) if not im_codeblock(readme, m.start())), None)


def einsetzen(readme: str, bereiche: dict[str, str | None]) -> tuple[str, list[str]]:
    """Setzt jeden gefundenen Bereich zwischen seine Marken. Gibt neuen Text und die belegten Namen zurück."""
    belegt = []
    for name in BEREICHE:
        inhalt = bereiche.get(name)
        m = finde(readme, name)
        if inhalt is None or m is None:
            continue
        ersatz = f"{marke(name, 'start')}\n{inhalt}\n{marke(name, 'end')}"
        readme = readme[: m.start()] + ersatz + readme[m.end() :]
        belegt.append(name)
    return readme, belegt


def main(argv: list[str]) -> int:
    if len(argv) < 3:
        print(__doc__.strip().splitlines()[2], file=sys.stderr)
        return 64
    ausgabe = Path(argv[1]).read_text(encoding="utf-8")
    ergebnis = 2
    for pfad in argv[2:]:
        readme_pfad = Path(pfad)
        if not readme_pfad.is_file():
            continue
        readme = readme_pfad.read_text(encoding="utf-8")
        vorhanden = [n for n in BEREICHE if finde(readme, n)]
        if not vorhanden:
            print(f"{readme_pfad.name}: keine Marken <!-- readme-ai:…:start -->, nichts geändert")
            continue
        bereiche = bereiche_aus_readmeai(ausgabe, readme_pfad.name)
        fehlend = [n for n in vorhanden if bereiche[n] is None]
        if fehlend:
            print(f"in der readme-ai-Ausgabe nicht gefunden: {', '.join(fehlend)}", file=sys.stderr)
            return 1
        neu, belegt = einsetzen(readme, bereiche)
        if neu != readme:
            readme_pfad.write_text(neu, encoding="utf-8")
            print(f"{readme_pfad.name}: aufgefrischt: {', '.join(belegt)}")
        else:
            print(f"{readme_pfad.name}: unverändert: {', '.join(belegt)}")
        ergebnis = 0
    return ergebnis


if __name__ == "__main__":
    sys.exit(main(sys.argv))
