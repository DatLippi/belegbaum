# ADR-0016: Anmeldung per Passkey

- **Status:** Angenommen
- **Datum:** 2026-12-29

## Kontext

Die Verwaltung kennt Passwort und Zwei-Faktor-Anmeldung per App-Code. Beides lässt sich auf einer nachgebauten Seite abfischen und
kostet bei jeder Anmeldung Zeit. Passkeys (WebAuthn) sind an die Adresse gebunden und brauchen nur die Gerätesperre.

## Entscheidung

- Der Passkey ist ein weiterer Weg, das Passwort bleibt. Er ist damit auch der Rückweg bei verlorenem Gerät.
- Die Adresse kommt nur aus `BELEGBAUM_PUBLIC_URL` (HTTPS mit Hostname), nie aus dem Host-Header. Außerhalb der Produktion geht
  auch `http://localhost`. Ohne passende Adresse ist die Funktion aus.
- Das Gerät muss bei jeder Anmeldung entsperrt werden (`userVerification: required`). Besitz und PIN oder Fingerabdruck sind zwei
  Faktoren, deshalb fragt die Anmeldung keinen App-Code ab.
- Hinzufügen verlangt das Passwort und, falls aktiv, den App-Code. Sonst könnte eine gekaperte Sitzung einen dauerhaften Zugang
  hinterlassen. Entfernen geht ohne Passwort, weil es nur einen Zugang wegnimmt. Beides beendet die anderen Sitzungen und steht im
  Protokoll; über einen neuen Passkey informiert zusätzlich eine Systemmail.
- Jede Anfrage gilt fünf Minuten und einmal (`passkey_challenges`, nur als Hash). Die Anmeldung nennt keine Konten, und Fehler
  bekommen eine einheitliche Antwort.
- Fehlversuche sperren den Weg per Passkey je IP. Die Sperren für Passwort und Passkey sind getrennt.
- Keine neue Abhängigkeit: Belegbaum verlangt keinen Herkunftsnachweis des Geräts (`attestation: none`) und bekommt den öffentlichen
  Schlüssel vom Browser im Format SPKI. Damit reicht `node:crypto`; ein CBOR-Parser entfällt.

## Konsequenzen

- Nach einem Wechsel der Adresse müssen Passkeys neu angelegt werden. Die alten stehen mit Hinweis in der Liste.
- Ein neues Passwort entfernt keine Passkeys. Wer einen fremden Zugriff vermutet, prüft auch die Liste der Passkeys.
- Die Begleit-App und das Kundenportal melden sich weiter ohne Passkey an.
