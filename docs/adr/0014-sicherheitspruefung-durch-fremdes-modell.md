# ADR-0014: Sicherheitsprüfung jedes Pull Requests durch ein Modell, das nicht von Anthropic stammt

- **Status:** Angenommen
- **Datum:** 2026-12-28

## Kontext

Der Code entsteht überwiegend mit Claude, und Claude prüft ihn auch. Was ein Modell beim Schreiben übersieht, übersieht
es leicht auch beim Prüfen. Gesucht war eine zweite Prüfung durch ein Modell eines anderen Herstellers, ohne laufende
Kosten. Das Repo ist öffentlich, die Änderungen dürfen also an einen fremden Dienst gehen.

## Entscheidung

- **Zwei kostenlose Modelle über OpenRouter** lesen jede Änderung: Particle-1 (Particle AI) und Nemotron 3.5 Super VL
  (NVIDIA). Beide werden gefragt; antwortet nur eines, genügt das. `modelsFrom()` nimmt nur Modelle mit `:free` an, damit
  auch bei aufgeladenem Konto nichts kostet.
- **Nur Hinweise, keine Sperre.** Kostenlose Modelle sind oft überlastet oder verschwinden. Ohne Antwort steht im
  Kommentar „not reviewed“. Befunde der Stufe „high“ werden vor dem Merge behoben oder im Pull Request widerlegt
  (`AGENTS.md`).
- **Ausgelassene Dateien werden nachgeholt.** Bekommt eine Datei von keinem Modell eine Antwort, fragt derselbe Lauf bis zu
  25 Minuten lang erneut: `src/` zuerst, je Anfrage eine Datei, weil kleine Anfragen schneller beantwortet werden. Erst
  danach ist die Prüfung `second-model` fertig. Bei PR #50 waren ohne Nachholen 13 von 23 Dateien offen geblieben.
- **Nach dem Merge keine Einzelheiten.** Ist der Pull Request schon gemergt, wenn die Prüfung endet, nennt der Kommentar nur
  die Zahl der Funde: Sie beschreiben dann die laufende Version (`SECURITY.md`).
- **Die Regeln kommen aus `AGENTS.md`**, damit es keine zweite Fassung gibt.
- **`pull_request_target`, ohne die Änderung auszuführen.** Workflow und Skripte laufen im Stand von `main`; die Änderung
  wird nur als Git-Objekt geholt und als Text gelesen. So sind auch Beiträge aus Forks geprüft, ohne dass sie an den
  Schlüssel kommen. `test/securityReview.test.js` hält das fest.
- **Hinweise zu Code außerhalb der Änderung werden nur gezählt**, nicht veröffentlicht: Sie könnten eine Lücke der
  laufenden Version beschreiben. Lokal zeigt sie `npm run review:security -- --all`.
- **CodeQL** (Standard-Einrichtung von GitHub) ergänzt die Prüfung um bekannte Muster. Projektregeln wie `assertOwned()`
  kennt es nicht.

### Messung

`npm run review:security:eval` baut in echte Dateien je einen Fehler ein (10 Fälle) oder ändert sie harmlos (4 Fälle).
Zwei Durchläufe am 2026-12-28, gezählt sind nur beantwortete Fälle:

| Modell | Fehler gefunden | Fehlalarme | ohne Antwort |
|---|---|---|---|
| Nemotron 3.5 Super VL | 19 von 19 | 0 von 7 | 2 von 28 |
| Particle-1 | 8 von 10 | 0 von 5 | 13 von 28 |

Particle-1 übersah beide Male die entfernte Mandantenprüfung bei Zahlungen. Die Fälle sind klein und zeigen die entfernte
Zeile; bei großen Änderungen ist mit schlechteren Werten zu rechnen.

### Verworfen

- **NVIDIAs kostenlose API direkt:** Die Bedingungen erlauben nur Test und Bewertung.
- **Copilot-Abo:** Jedes Modell verbraucht AI-Credits, das fertige Review nennt sein Modell nicht.
- **Eigener Prüfagent mit eigenem Konto:** mehr Aufwand und Kosten als die Prüfung im Workflow.

## Konsequenzen

- Die Prüfung findet Versehen. Gegen jemanden mit Schreibrechten, der sie umgehen will, schützt sie nicht.
- Fällt ein Modell weg, mit `npm run review:security:eval -- <modell:free>` ein neues messen und in `DEFAULT_MODELS`
  eintragen.
- Ändert sich Code, den ein Messfall benutzt, schlägt `npm test` fehl, bis der Fall angepasst ist.
- GitHub sperrt `pull_request_target` in öffentlichen Repos von sich aus; der Lauf endet dann sofort mit
  „startup failure“. Freigegeben ist er durch die Actions-Policy `security-review` (Settings → Actions → Policies, seit
  2026-12-28). Sie gilt nur für `security-review.yml` und erlaubt nur `pull_request_target` und `workflow_dispatch`. Wer
  die Datei umbenennt, passt den Pfad in der Policy an; ein Fork braucht eine eigene.
- Der Schlüssel liegt als Secret `OPENROUTER_API_KEY` im Repo; höchstens 20 Anfragen pro Minute und 1.000 pro Tag.
