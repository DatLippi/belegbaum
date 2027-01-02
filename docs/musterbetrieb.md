# Musterbetrieb: ein Geschäftsjahr nachgerechnet

Die Tischlerei Muster ist erfunden. Sie hat im Jahr 2026 rund 270 Vorgänge: Rechnungen, Zahlungen, Ausgaben, Bargeld. Auf dieser Seite
steht, was dabei herauskommen muss, mit Rechenweg und amtlicher Quelle. Der Test
[`http-sample-year`](../test/integration/http-sample-year.integration.test.js) gibt dieselben Vorgänge über die Schnittstelle ein, Tag für
Tag mit gestellter Uhr, und vergleicht die Berichte auf den Cent mit den Tabellen unten.

**Vorschau, nicht steuerlich geprüft.** Die Seite zeigt, dass Belegbaum so rechnet wie hier beschrieben. Ob die Regeln auf deinen Betrieb
passen, klärst du mit deiner Steuerberatung.

**Beim Ändern:** Die Zahlen sind ohne Belegbaum gerechnet, aus den Beträgen auf den Belegen. Weicht ein Bericht ab, klär zuerst, welche Seite falsch
liegt. Übernimm nie eine Zahl aus Belegbaum in die Tabellen. Der Test liest die Ergebnisse von dieser Seite und prüft auch, ob
jeder Rechenweg aufgeht.

## Der Betrieb

Währung Euro, Regelbesteuerung, Gewinn nach Einnahmenüberschussrechnung (EÜR), DATEV mit SKR 03. Kassenbuch ab 1. Januar mit 200,00 €. Alle
Rechnungen sind nach 14 Tagen fällig, die Mahnung kostet 5,00 €.

### Jeden Monat (M)

Neunzehn Vorgänge im Monat, im Januar drei weniger. Rechnungen MD und MF zahlt der Kunde erst im Folgemonat, ebenso der Betrieb das Holz. In den
Rechenwegen heißt „V“: Zahlung für eine Rechnung vom Vormonat.

| Tag | Vorgang | Netto 19 % | Steuer | Netto 7 % | Steuer | Brutto |
|---|---|---|---|---|---|---|
| 3. | Rechnung MA, Bäckerei Sommer; Bank am 17. | 420,00 | 79,80 | | | 499,80 |
| 5. | Rechnung MB, Praxis Winter: 3 × 33,33 und 2 × 12,45; bar am 6. | 99,99 | 19,00 | 24,90 | 1,74 | 145,63 |
| 12. | Rechnung MC, Atelier Nordlicht: 5 × 18,90; Bank am 26. | | | 94,50 | 6,62 | 101,12 |
| 20. | Rechnung MD, Bäckerei Sommer; Bank am 4. des Folgemonats | 80,00 | 15,20 | | | 95,20 |
| 24. | Rechnung ME, Familie Berger; bar am selben Tag | 59,66 | 11,34 | | | 71,00 |
| 28. | Rechnung MF, Praxis Winter: 200,00 und 50,00, 10 % Rabatt; Bank am 10. des Folgemonats | 180,00 | 34,20 | 45,00 | 3,15 | 262,35 |
| | **Rechnungen im Monat** | 839,65 | 159,54 | 164,40 | 11,51 | 1.175,10 |
| 1. | Miete | 650,00 | 123,50 | | | 773,50 |
| 8. | Telefon | 40,00 | 7,60 | | | 47,60 |
| 14. | Holz; bezahlt am 2. des Folgemonats | 200,00 | 38,00 | | | 238,00 |
| 18. | Papier und Fachzeitschrift, bar | | | 20,00 | 1,40 | 21,40 |
| 22. | Cloud-Dienst aus Irland, Steuer schuldet der Betrieb (§ 13b): 5,70 | 30,00 | | | | 30,00 |
| | **Ausgaben im Monat** | | | | | 1.110,50 |
| 27. | 150,00 aus der Kasse zur Bank | | | | | |

In der Kasse bleiben jeden Monat 145,63 + 71,00 − 21,40 − 150,00 = 45,23.

### Einmal im Jahr

| Nr. | Datum | Vorgang |
|---|---|---|
| A1 | 02.01. | Altbeleg vom 08.12.2025: 1.000,00 + 190,00, offen. Bezahlt am 14.01. |
| A2 | 02.01. | Altbeleg vom 10.12.2025: 200,00 + 38,00 und 50,00 + 3,50 = 291,50, davon 91,50 schon bezahlt. Rest 200,00 bar am 20.01. |
| A3, A4 | 02.01. | Altbelege: 119,00 bezahlt; 357,00 vom 20.11.2025, fällig 04.12.2025, bleibt offen |
| S1 | 27.01. | Rechnung: 2,5 Stunden zu 84,50, 5 % Positionsrabatt = 200,69 + 38,13. Bezahlt am 09.02. |
| S2 | 03.02. | Eine stornierte Rechnung, ein Entwurf, eine Proforma-Rechnung. Zählen nirgends. |
| S3 | 20.02. | Rechnung 1.000,00 + 190,00, 2 % Skonto. Bezahlt am 01.03. mit 1.166,20; Skonto 23,80 = 20,00 + 3,80 |
| S4 | 15.03. | Rechnung 500,00 + 95,00 und 200,00 + 14,00 = 809,00. Teilzahlungen 300,00 (10.04.), 309,00 (12.05.), 200,00 (09.06.) |
| S5 | 10.03. | Rechnung 10,02 + 1,90 und 10,06 + 0,70 = 22,68. Bezahlt am 24.03. |
| S6 | 08.04. | Rechnung 300,00 + 57,00 und 100,00 + 7,00 = 464,00, 3 % Skonto. Bezahlt am 20.04. mit 450,08; Skonto 13,92 = 9,00 + 1,71 + 3,00 + 0,21 |
| S7 | 14.04. | Rechnung 250,00 + 47,50, bezahlt am 28.04. Gutschrift über alles am 11.06., Rückzahlung per Bank am 16.06. |
| S8 | 06.05. | Rechnung 120,00 + 22,80, bar bezahlt. Gutschrift über die Hälfte am 19.05., 71,40 bar zurück |
| S9 | 13.05. | Angebot 2.000,00 (19 %) und 300,00 (7 %). Anzahlung 30 %: 600,00 + 114,00 und 90,00 + 6,30 = 810,30, bezahlt am 05.06. Schlussrechnung am 25.08. über den Rest: 1.400,00 + 266,00 und 210,00 + 14,70 = 1.890,70, bezahlt am 15.09. |
| S10 | 03.06. | Leistung an ein Unternehmen in Wien, 600,00, Reverse Charge. Bezahlt am 02.07. |
| S11 | 30.06. | Lieferwagen verkauft: 2.800,00 + 532,00, am selben Tag bezahlt. Gekauft im Januar 2023 für 6.000,00, sechs Jahre Nutzung, Buchwert am 1. Januar 3.000,00 |
| S12 | 02.07. | Rechnung 500,00 + 95,00 für eine Leistung vom 1. bis 30. Juni. Bezahlt am 20.07. |
| S13 | 07.07. | Rechnung 180,00 + 34,20, nie bezahlt. Gutschrift über alles am 04.08. |
| S14 | 01.07. | Rechnung 300,00 + 57,00. Gemahnt am 03.08., bezahlt am 10.08. mit Gebühr: 362,00 |
| S15 | 12.08. | Lieferung nach Lyon, 450,50, steuerfrei. Bezahlt am 02.09. |
| S16 | 01.09. | Rechnung 100,00 + 19,00 und 100,00 + 7,00 = 226,00. Die Hälfte (113,00) kommt am 20.09., gemahnt am 01.10., Rest mit Gebühr (118,00) am 03.11. |
| S17 | 09.09. | Leistung an ein Unternehmen in der Schweiz, 800,00 CHF zum Kurs 1,0512 = 840,96. Bezahlt am 30.09. |
| S18 | 07.10. | Leistung an ein Unternehmen in den USA, 333,33 USD zum Kurs 0,9137 = 304,56. Bezahlt am 29.10. |
| S19 | 06.10. | Bauleistung an einen deutschen Betrieb, 1.200,00, Reverse Charge. Bezahlt am 20.10. |
| S20 | 02.11. | Rechnung 200,00 + 38,00. Die Hälfte (119,00) kommt am 01.12., gemahnt am 08.12., Rest 124,00 offen |
| S21 | 05.11. | Ausfuhr in die USA, 275,00. Bezahlt am 03.12. |
| X1 | 04.03. | Hobelmaschine 2.400,00 + 456,00, sechs Jahre Nutzung |
| X2 | 22.04. | Bürostuhl 500,00 + 95,00, sofort abgeschrieben |
| X3 | 20.05. | Laptop 1.150,00 + 218,50, im Kaufjahr voll abgeschrieben |
| X4 | 28.05. | Kassenbon mit beiden Sätzen: 226,00, davon 26,00 Steuer |
| X5 | 15.07. | Geschäftsessen 100,00 + 19,00 |
| X6 | 18.08. | Beschläge aus Italien 200,40, innergemeinschaftlicher Erwerb: Steuer 38,08 |
| X7 | 08.10. | Rückvergütung für Holz: −50,00 − 9,50 |
| X8 | 14.10. | Bauleistung eines Subunternehmers 1.000,00, Reverse Charge: Steuer 190,00 |
| X9 | 10.11. | Einfuhrumsatzsteuer an den Zoll, 38,00 |
| X10 | 30.11. | Rechnung der Steuerberatung 300,00 + 57,00, am Jahresende noch offen |
| X11 | 10.12. | Zeichenprogramm eines US-Anbieters, 250,00 USD, Reverse Charge. Die Bank bucht 231,45 € ab: Steuer 43,98 |
| X12 | 15.12. | Beschläge von einem Händler in Hamburg, der in Dollar abrechnet: 100,00 + 19,00 = 119,00 USD. Die Bank bucht 110,67 € ab |
| U0 bis U4 | | Umsatzsteuer ans Finanzamt, erfundene Beträge: 410,00 (08.01.), 600,00 (10.04.), Erstattung 75,50 (10.07.), 900,00 (10.10.), 500,00 (08.01.2027) |
| K1 bis K4 | | Kasse: Anfangsbestand 200,00, Einlage 50,00 (02.05.), von der Bank 80,00 (30.07.), Entnahme 100,00 (12.11.) |

## Regeln und Quellen

Gelesen am 30.12.2026, soweit nichts anderes dabeisteht.

| Regel | Anwendung hier | Quelle |
|---|---|---|
| Der Steuerbetrag steht je Steuersatz auf der Rechnung. | Jeder Satz wird für sich auf den Cent gerundet, die Endsumme ist die Summe dieser Beträge. S5: 10,02 × 19 % = 1,9038 → 1,90; 10,06 × 7 % = 0,7042 → 0,70; zusammen 2,60 und nicht 2,61. | [§ 14 Abs. 4 Nr. 7 und 8 UStG](https://www.gesetze-im-internet.de/ustg_1980/__14.html); EN 16931, Regeln BR-CO-14 und BR-CO-17 |
| Soll-Versteuerung: Die Steuer entsteht mit der Leistung, bei Geld vor der Leistung mit der Zahlung. | S12 zählt im Juni. Die Anzahlung S9 zählt im Juni (Zahlung), der Rest im August. | [§ 13 Abs. 1 Nr. 1 Buchst. a UStG](https://www.gesetze-im-internet.de/ustg_1980/__13.html) |
| Ist-Versteuerung: Die Steuer entsteht mit der Zahlung. | Jede Teilzahlung zählt in ihrem Monat, aufgeteilt im Verhältnis der Rechnung. | [§ 13 Abs. 1 Nr. 1 Buchst. b](https://www.gesetze-im-internet.de/ustg_1980/__13.html), [§ 20 UStG](https://www.gesetze-im-internet.de/ustg_1980/__20.html) |
| EU-Lieferungen und EU-Leistungen gehören in den Monat der Rechnung oder Leistung, auch bei Ist-Versteuerung. | S10 im Juni, S15 im August, obwohl das Geld später kommt | [§ 18b UStG](https://www.gesetze-im-internet.de/ustg_1980/__18b.html) |
| Skonto mindert die Steuer mit der Zahlung, eine Gutschrift auf eine offene Rechnung mit ihrem Datum. | Skonto S3 im März statt im Februar, S13 im August | [§ 17 Abs. 1 UStG](https://www.gesetze-im-internet.de/ustg_1980/__17.html) |
| War die Rechnung schon bezahlt, mindert die Gutschrift die Steuer erst mit der Rückzahlung. | S7: Rückzahlung am 16.06., also im Juni. S8: am Tag der Gutschrift bar zurück, also im Mai | [UStAE 17.1 Abs. 2 Satz 3](https://www.bundesfinanzministerium.de/Content/DE/Downloads/BMF_Schreiben/Steuerarten/Umsatzsteuer/Umsatzsteuer-Anwendungserlass/Umsatzsteuer-Anwendungserlass-aktuell.pdf?__blob=publicationFile&v=61), gelesen am 02.01.2027 |
| Bei Reverse Charge und EU-Erwerb schuldet der Betrieb die Steuer und zieht sie als Vorsteuer ab. | Cloud-Dienst, X6, X8, X11 | [§ 13b](https://www.gesetze-im-internet.de/ustg_1980/__13b.html), [§ 15 Abs. 1 UStG](https://www.gesetze-im-internet.de/ustg_1980/__15.html) |
| Vorsteuer zählt mit Leistung und Rechnung, nicht erst mit der Zahlung. | X10 im November | [§ 15 Abs. 1 UStG](https://www.gesetze-im-internet.de/ustg_1980/__15.html) |
| Der Vordruck will volle Euro und rechnet 19 % und 7 % daraus. | 1.040,34 → 1.040 → 197,60. Bei 46 und 84 trägt man die Steuer selbst ein. | [Vordruck USt 1 A für 2026](https://www.bundesfinanzministerium.de/Content/DE/Downloads/BMF_Schreiben/Steuerarten/Umsatzsteuer/2025-12-29-vordruckmuster-USt-voranmeldung-2026.pdf?__blob=publicationFile&v=7), gelesen am 29.12.2026 |
| Eine Mahngebühr ist Schadensersatz, keine Leistung. Sie trägt keine Steuer und ändert nichts an Geld, das vorher kam. | S14, S16, S20 | [§ 288 BGB](https://www.gesetze-im-internet.de/bgb/__288.html), [§ 1 Abs. 1 Nr. 1 UStG](https://www.gesetze-im-internet.de/ustg_1980/__1.html) |
| EÜR: Es zählt der Tag der Zahlung. Umsatzsteuer vom Finanzamt oder ans Finanzamt bis zum 10. Januar gehört ins alte Jahr. | MD und MF vom Dezember, X10 und das Holz vom Dezember fehlen. U0 gehört zu 2025, U4 zu 2026. | [§ 4 Abs. 3](https://www.gesetze-im-internet.de/estg/__4.html), [§ 11 EStG](https://www.gesetze-im-internet.de/estg/__11.html) |
| Vereinnahmte Umsatzsteuer ist Einnahme, gezahlte Vorsteuer Ausgabe, alles andere steht netto. | Kennzahlen 140 und 185 | [§ 9b EStG](https://www.gesetze-im-internet.de/estg/__9b.html), [Anlage EÜR 2026](https://www.bundesfinanzministerium.de/Content/DE/Downloads/BMF_Schreiben/Steuerarten/Einkommensteuer/2026-09-01-anlage-EUER-2026.pdf?__blob=publicationFile&v=4), gelesen am 28.12.2026 |
| Abschreibung in gleichen Beträgen, im ersten Jahr nur ab dem Monat des Kaufs | X1: 2.400,00 ÷ 72 Monate × 10 Monate = 333,33. S11: 1.000,00 im Jahr, sechs Monate = 500,00; Restbuchwert 2.500,00 | [§ 7 Abs. 1 EStG](https://www.gesetze-im-internet.de/estg/__7.html), [R 7.4 Abs. 8 EStR](https://esth.bundesfinanzministerium.de/esth/2025/A-Einkommensteuergesetz/II-Einkommen-2-24b/3-Gewinn-4-7i/Paragraf-7/r-7-4.html), gelesen am 29.12.2026 |
| Bis 800 € netto sofort, Computer im Kaufjahr | X2: 500,00; X3: 1.150,00 | [§ 6 Abs. 2 EStG](https://www.gesetze-im-internet.de/estg/__6.html), Anleitung zur Anlage EÜR 2026 |
| Geschäftsessen: 70 % abziehbar, die Vorsteuer ganz | X5: 70,00, nicht abziehbar 30,00 | [§ 4 Abs. 5 Nr. 2 EStG](https://www.gesetze-im-internet.de/estg/__4.html), [§ 15 Abs. 1a UStG](https://www.gesetze-im-internet.de/ustg_1980/__15.html) |
| Altbelege hat das alte Programm versteuert. Hier zählt, was nach der Übernahme eingeht. | A1 und A2 fehlen in der Soll-Voranmeldung, im Umsatzsteuer-Bericht und in DATEV | [ADR-0018](adr/0018-altbelege-aus-dem-vorgaengerprogramm.md) |
| Das Kassenbuch hält jede Bewegung am Tag fest. | jede Barzahlung einzeln | [§ 146 Abs. 1 AO](https://www.gesetze-im-internet.de/ao_1977/__146.html) |

**Teilzahlungen.** Eine Zahlung wird im Verhältnis der Rechnung aufgeteilt. Gerechnet wird mit der Summe aller Zahlungen bis dahin, abzüglich der früheren
Teile. So bleibt am Ende kein Cent übrig. S4, 809,00:

| Summe bisher | Netto 19 % | Steuer | Netto 7 % | Steuer | Diese Zahlung |
|---|---|---|---|---|---|
| 300,00 | 185,41 | 35,23 | 74,17 | 5,19 | 185,41 + 35,23 + 74,17 + 5,19 |
| 609,00 | 376,39 | 71,51 | 150,56 | 10,54 | 190,98 + 36,28 + 76,39 + 5,35 |
| 809,00 | 500,00 | 95,00 | 200,00 | 14,00 | 123,61 + 23,49 + 49,44 + 3,46 |

Bei A2 waren von 291,50 schon 91,50 bezahlt: 62,78 + 11,93 + 15,69 + 1,10. Für die 200,00 danach bleiben 137,22 + 26,07 + 34,31 + 2,40.

**Fremdwährung.** Bei Rechnungen nimmt die Seite an, dass die Bank zum Kurs der Rechnung umgerechnet hat. Belegbaum kennt nur diesen Kurs. Kommt in
Wirklichkeit ein anderer Eurobetrag an, zählt für die EÜR dieser.

Bei Ausgaben zählt der Betrag, den die Bank abgebucht hat. Die Steuer wird im selben Verhältnis umgerechnet. X11: 231,45 × 19 % = 43,9755 → 43,98. X12:
19,00 × 110,67 ÷ 119,00 = 17,67, netto bleiben 93,00.

Die Umsatzsteuer richtet sich in beiden Fällen nach dem amtlichen Monatskurs, wenn das Finanzamt keinen Tageskurs erlaubt
([§ 16 Abs. 6 UStG](https://www.gesetze-im-internet.de/ustg_1980/__16.html)). Der Kurs der Bank kann davon um einige Cent abweichen.

## Ergebnisse

### Summen

Offen sind am 31. Dezember: Altbeleg A4 (357,00), S20 (124,00) und die Dezember-Rechnungen MD (95,20) und MF (262,35). Bei S13 heben sich
Rechnung und Gutschrift auf.

<!-- table: totals -->
| Größe | Rechenweg | Betrag |
|---|---|---|
| Einnahmen brutto | 28.902,85 (Summe der Monate) | 28.902,85 |
| Ausgaben brutto | 22.203,02 (Summe der Monate) | 22.203,02 |
| Offene Posten | 357,00 (A4) + 124,00 (S20) + 95,20 (MD) + 262,35 (MF) | 838,55 |
| Davon überfällig | 357,00 (A4) + 124,00 (S20) | 481,00 |
| Noch nicht fällig | 95,20 (MD) + 262,35 (MF) | 357,55 |
| 31 bis 60 Tage überfällig | 124,00 (S20) | 124,00 |
| Mehr als 90 Tage überfällig | 357,00 (A4) | 357,00 |
| Vorsteuer im Umsatzsteuer-Bericht | 2.046,00 (M) + 456,00 (X1) + 95,00 (X2) + 218,50 (X3) + 26,00 (X4) + 19,00 (X5) − 9,50 (X7) + 38,00 (X9) + 57,00 (X10) + 17,67 (X12) | 2.963,67 |
| Betriebseinnahmen | 18.663,90 (112) + 3.681,02 (103) + 3.757,93 (140) + 75,50 (141) + 2.800,00 (102) | 28.978,35 |
| Betriebsausgaben | 2.443,40 (100) + 1.000,00 (110) + 1.983,33 (130) + 500,00 (132) + 2.500,00 (135) + 7.800,00 (150) + 480,00 (280) + 591,45 (228) + 440,00 (229) + 2.868,67 (185) + 2.000,00 (186) + 70,00 (175) | 22.676,85 |
| Gewinn | 28.978,35 (Einnahmen) − 22.676,85 (Ausgaben) | 6.301,50 |
| Bewirtung, nicht abziehbar | 30,00 (X5) | 30,00 |

### Übersicht und Gewinn & Verlust

Brutto, Einnahmen am Tag der Zahlung, Ausgaben am Tag des Belegs. Die Übersicht zeigt dieselben Monate.

<!-- table: profit-loss -->
| Monat | Rechenweg Einnahmen | Einnahmen | Rechenweg Ausgaben | Ausgaben |
|---|---|---|---|---|
| 2026-01 | 817,55 (M) + 1.190,00 (A1) + 200,00 (A2) | 2.207,55 | 1.110,50 (M) + 410,00 (U0) | 1.520,50 |
| 2026-02 | 817,55 (M) + 357,55 (V) + 238,82 (S1) | 1.413,92 | 1.110,50 (M) | 1.110,50 |
| 2026-03 | 817,55 (M) + 357,55 (V) + 1.166,20 (S3) + 22,68 (S5) | 2.363,98 | 1.110,50 (M) + 2.856,00 (X1) | 3.966,50 |
| 2026-04 | 817,55 (M) + 357,55 (V) + 300,00 (S4) + 450,08 (S6) + 297,50 (S7) | 2.222,68 | 1.110,50 (M) + 595,00 (X2) + 600,00 (U1) | 2.305,50 |
| 2026-05 | 817,55 (M) + 357,55 (V) + 309,00 (S4) + 71,40 (S8) | 1.555,50 | 1.110,50 (M) + 1.368,50 (X3) + 226,00 (X4) | 2.705,00 |
| 2026-06 | 817,55 (M) + 357,55 (V) + 200,00 (S4) − 297,50 (S7) + 810,30 (S9) + 3.332,00 (S11) | 5.219,90 | 1.110,50 (M) | 1.110,50 |
| 2026-07 | 817,55 (M) + 357,55 (V) + 600,00 (S10) + 595,00 (S12) | 2.370,10 | 1.110,50 (M) + 119,00 (X5) − 75,50 (U2) | 1.154,00 |
| 2026-08 | 817,55 (M) + 357,55 (V) + 362,00 (S14) | 1.537,10 | 1.110,50 (M) + 200,40 (X6) | 1.310,90 |
| 2026-09 | 817,55 (M) + 357,55 (V) + 1.890,70 (S9) + 450,50 (S15) + 113,00 (S16) + 840,96 (S17) | 4.470,26 | 1.110,50 (M) | 1.110,50 |
| 2026-10 | 817,55 (M) + 357,55 (V) + 304,56 (S18) + 1.200,00 (S19) | 2.679,66 | 1.110,50 (M) − 59,50 (X7) + 1.000,00 (X8) + 900,00 (U3) | 2.951,00 |
| 2026-11 | 817,55 (M) + 357,55 (V) + 118,00 (S16) | 1.293,10 | 1.110,50 (M) + 38,00 (X9) + 357,00 (X10) | 1.505,50 |
| 2026-12 | 817,55 (M) + 357,55 (V) + 119,00 (S20) + 275,00 (S21) | 1.569,10 | 1.110,50 (M) + 231,45 (X11) + 110,67 (X12) | 1.452,62 |

### Umsatz je Kunde

Ausgestellte Rechnungen weniger Gutschriften, brutto, ohne Altbelege. Skonto ist nicht abgezogen.

<!-- table: clients -->
| Kunde | Rechenweg | Umsatz |
|---|---|---|
| Bäckerei Sommer | 7.140,00 (M) + 238,82 (S1) + 1.190,00 (S3) + 464,00 (S6) + 595,00 (S12) + 1.200,00 (S19) | 10.827,82 |
| Praxis Winter | 4.895,76 (M) + 809,00 (S4) + 3.332,00 (S11) + 362,00 (S14) | 9.398,76 |
| Atelier Nordlicht | 1.213,44 (M) + 22,68 (S5) + 2.701,00 (S9) + 231,00 (S16) + 243,00 (S20) | 4.411,12 |
| Familie Berger | 852,00 (M) + 71,40 (S8) | 923,40 |
| Kaffeehaus Wien GmbH | 600,00 (S10) | 600,00 |
| Café Lyon SARL | 450,50 (S15) | 450,50 |
| Alpen Design AG | 840,96 (S17) | 840,96 |
| Harbor Design Inc. | 304,56 (S18) + 275,00 (S21) | 579,56 |

### Ausgaben je Kategorie

Brutto, nach Belegdatum. U4 gehört zu 2027.

<!-- table: categories -->
| Kategorie | Rechenweg | Summe |
|---|---|---|
| Miete | 9.282,00 (M) | 9.282,00 |
| Telefon/Internet | 571,20 (M) | 571,20 |
| Material | 2.856,00 (M) + 2.856,00 (X1) + 200,40 (X6) − 59,50 (X7) + 38,00 (X9) + 110,67 (X12) | 6.001,57 |
| Bürobedarf | 256,80 (M) + 595,00 (X2) + 1.368,50 (X3) + 226,00 (X4) | 2.446,30 |
| Software/Abos | 360,00 (M) + 231,45 (X11) | 591,45 |
| Bewirtung | 119,00 (X5) | 119,00 |
| Fremdleistungen | 1.000,00 (X8) | 1.000,00 |
| Steuer- und Rechtsberatung | 357,00 (X10) | 357,00 |
| Umsatzsteuer ans Finanzamt | 410,00 (U0) + 600,00 (U1) − 75,50 (U2) + 900,00 (U3) | 1.834,50 |

### Umsatzsteuer-Bericht

Nach Rechnungsdatum, je Steuersatz, Skonto abgezogen. Mahngebühren stehen bei 0 %.

<!-- table: vat-report -->
| Satz | Rechenweg netto | Netto | Rechenweg Steuer | Steuer |
|---|---|---|---|---|
| 19 | 10.075,80 (M) + 200,69 (S1) + 980,00 (S3) + 500,00 (S4) + 10,02 (S5) + 291,00 (S6) + 60,00 (S8) + 2.000,00 (S9) + 2.800,00 (S11) + 500,00 (S12) + 300,00 (S14) + 100,00 (S16) + 200,00 (S20) | 18.017,51 | 1.914,48 (M) + 38,13 (S1) + 186,20 (S3) + 95,00 (S4) + 1,90 (S5) + 55,29 (S6) + 11,40 (S8) + 380,00 (S9) + 532,00 (S11) + 95,00 (S12) + 57,00 (S14) + 19,00 (S16) + 38,00 (S20) | 3.423,40 |
| 7 | 1.972,80 (M) + 200,00 (S4) + 10,06 (S5) + 97,00 (S6) + 300,00 (S9) + 100,00 (S16) | 2.679,86 | 138,12 (M) + 14,00 (S4) + 0,70 (S5) + 6,79 (S6) + 21,00 (S9) + 7,00 (S16) | 187,61 |
| 0 | 600,00 (S10) + 5,00 (S14) + 450,50 (S15) + 5,00 (S16) + 840,96 (S17) + 304,56 (S18) + 1.200,00 (S19) + 5,00 (S20) + 275,00 (S21) | 3.686,02 | 0,00 | 0,00 |

### Voranmeldung bei Soll-Versteuerung

„Basis“ in vollen Euro. Kennzahl 83 ist Umsatzsteuer minus Vorsteuer.

<!-- table: vat-supplies -->
| Monat | Kz | Rechenweg | Basis | Steuer |
|---|---|---|---|---|
| 2026-01 | 81 | 839,65 (M) + 200,69 (S1) | 1.040 | 197,60 |
| 2026-01 | 86 | 164,40 (M) | 164 | 11,48 |
| 2026-01 | 46 | 30,00 (M) | 30 | 5,70 |
| 2026-01 | 66 | 170,50 (M) |  | 170,50 |
| 2026-01 | 67 | 5,70 (M) |  | 5,70 |
| 2026-02 | 81 | 839,65 (M) + 1.000,00 (S3) | 1.839 | 349,41 |
| 2026-02 | 86 | 164,40 (M) | 164 | 11,48 |
| 2026-02 | 46 | 30,00 (M) | 30 | 5,70 |
| 2026-02 | 66 | 170,50 (M) |  | 170,50 |
| 2026-02 | 67 | 5,70 (M) |  | 5,70 |
| 2026-03 | 81 | 839,65 (M) − 20,00 (S3) + 500,00 (S4) + 10,02 (S5) | 1.329 | 252,51 |
| 2026-03 | 86 | 164,40 (M) + 200,00 (S4) + 10,06 (S5) | 374 | 26,18 |
| 2026-03 | 46 | 30,00 (M) | 30 | 5,70 |
| 2026-03 | 66 | 170,50 (M) + 456,00 (X1) |  | 626,50 |
| 2026-03 | 67 | 5,70 (M) |  | 5,70 |
| 2026-04 | 81 | 839,65 (M) + 291,00 (S6) + 250,00 (S7) | 1.380 | 262,20 |
| 2026-04 | 86 | 164,40 (M) + 97,00 (S6) | 261 | 18,27 |
| 2026-04 | 46 | 30,00 (M) | 30 | 5,70 |
| 2026-04 | 66 | 170,50 (M) + 95,00 (X2) |  | 265,50 |
| 2026-04 | 67 | 5,70 (M) |  | 5,70 |
| 2026-05 | 81 | 839,65 (M) + 60,00 (S8) | 899 | 170,81 |
| 2026-05 | 86 | 164,40 (M) | 164 | 11,48 |
| 2026-05 | 46 | 30,00 (M) | 30 | 5,70 |
| 2026-05 | 66 | 170,50 (M) + 218,50 (X3) + 26,00 (X4) |  | 415,00 |
| 2026-05 | 67 | 5,70 (M) |  | 5,70 |
| 2026-06 | 81 | 839,65 (M) − 250,00 (S7) + 600,00 (S9) + 2.800,00 (S11) + 500,00 (S12) | 4.489 | 852,91 |
| 2026-06 | 86 | 164,40 (M) + 90,00 (S9) | 254 | 17,78 |
| 2026-06 | 46 | 30,00 (M) | 30 | 5,70 |
| 2026-06 | 21 | 600,00 (S10) | 600 |  |
| 2026-06 | 66 | 170,50 (M) |  | 170,50 |
| 2026-06 | 67 | 5,70 (M) |  | 5,70 |
| 2026-07 | 81 | 839,65 (M) + 180,00 (S13) + 300,00 (S14) | 1.319 | 250,61 |
| 2026-07 | 86 | 164,40 (M) | 164 | 11,48 |
| 2026-07 | 46 | 30,00 (M) | 30 | 5,70 |
| 2026-07 | 66 | 170,50 (M) + 19,00 (X5) |  | 189,50 |
| 2026-07 | 67 | 5,70 (M) |  | 5,70 |
| 2026-08 | 81 | 839,65 (M) + 1.400,00 (S9) − 180,00 (S13) | 2.059 | 391,21 |
| 2026-08 | 86 | 164,40 (M) + 210,00 (S9) | 374 | 26,18 |
| 2026-08 | 41 | 450,50 (S15) | 450 |  |
| 2026-08 | 89 | 200,40 (X6) | 200 | 38,00 |
| 2026-08 | 46 | 30,00 (M) | 30 | 5,70 |
| 2026-08 | 66 | 170,50 (M) |  | 170,50 |
| 2026-08 | 61 | 38,08 (X6) |  | 38,08 |
| 2026-08 | 67 | 5,70 (M) |  | 5,70 |
| 2026-09 | 81 | 839,65 (M) + 100,00 (S16) | 939 | 178,41 |
| 2026-09 | 86 | 164,40 (M) + 100,00 (S16) | 264 | 18,48 |
| 2026-09 | 46 | 30,00 (M) | 30 | 5,70 |
| 2026-09 | 45 | 840,96 (S17) | 840 |  |
| 2026-09 | 66 | 170,50 (M) |  | 170,50 |
| 2026-09 | 67 | 5,70 (M) |  | 5,70 |
| 2026-10 | 81 | 839,65 (M) | 839 | 159,41 |
| 2026-10 | 86 | 164,40 (M) | 164 | 11,48 |
| 2026-10 | 46 | 30,00 (M) | 30 | 5,70 |
| 2026-10 | 84 | 1.000,00 (X8) | 1.000 | 190,00 |
| 2026-10 | 60 | 1.200,00 (S19) | 1.200 |  |
| 2026-10 | 45 | 304,56 (S18) | 304 |  |
| 2026-10 | 66 | 170,50 (M) − 9,50 (X7) |  | 161,00 |
| 2026-10 | 67 | 5,70 (M) + 190,00 (X8) |  | 195,70 |
| 2026-11 | 81 | 839,65 (M) + 200,00 (S20) | 1.039 | 197,41 |
| 2026-11 | 86 | 164,40 (M) | 164 | 11,48 |
| 2026-11 | 43 | 275,00 (S21) | 275 |  |
| 2026-11 | 46 | 30,00 (M) | 30 | 5,70 |
| 2026-11 | 66 | 170,50 (M) + 57,00 (X10) |  | 227,50 |
| 2026-11 | 62 | 38,00 (X9) |  | 38,00 |
| 2026-11 | 67 | 5,70 (M) |  | 5,70 |
| 2026-12 | 81 | 839,65 (M) | 839 | 159,41 |
| 2026-12 | 86 | 164,40 (M) | 164 | 11,48 |
| 2026-12 | 46 | 30,00 (M) | 30 | 5,70 |
| 2026-12 | 84 | 231,45 (X11) | 231 | 43,98 |
| 2026-12 | 66 | 170,50 (M) + 17,67 (X12) |  | 188,17 |
| 2026-12 | 67 | 5,70 (M) + 43,98 (X11) |  | 49,68 |

<!-- table: vat-supplies-payable -->
| Monat | Umsatzsteuer | Vorsteuer | Kz 83 |
|---|---|---|---|
| 2026-01 | 214,78 | 176,20 | 38,58 |
| 2026-02 | 366,59 | 176,20 | 190,39 |
| 2026-03 | 284,39 | 632,20 | −347,81 |
| 2026-04 | 286,17 | 271,20 | 14,97 |
| 2026-05 | 187,99 | 420,70 | −232,71 |
| 2026-06 | 876,39 | 176,20 | 700,19 |
| 2026-07 | 267,79 | 195,20 | 72,59 |
| 2026-08 | 461,09 | 214,28 | 246,81 |
| 2026-09 | 202,59 | 176,20 | 26,39 |
| 2026-10 | 366,59 | 356,70 | 9,89 |
| 2026-11 | 214,59 | 271,20 | −56,61 |
| 2026-12 | 220,57 | 237,85 | −17,28 |

### Voranmeldung bei Ist-Versteuerung

Dieselben Vorgänge, aber nach Zahlungseingang.

<!-- table: vat-receipts -->
| Monat | Kz | Rechenweg | Basis | Steuer |
|---|---|---|---|---|
| 2026-01 | 81 | 579,65 (M) + 1.000,00 (A1) + 137,22 (A2) | 1.716 | 326,04 |
| 2026-01 | 86 | 119,40 (M) + 34,31 (A2) | 153 | 10,71 |
| 2026-01 | 46 | 30,00 (M) | 30 | 5,70 |
| 2026-01 | 66 | 170,50 (M) |  | 170,50 |
| 2026-01 | 67 | 5,70 (M) |  | 5,70 |
| 2026-02 | 81 | 579,65 (M) + 260,00 (V) + 200,69 (S1) | 1.040 | 197,60 |
| 2026-02 | 86 | 119,40 (M) + 45,00 (V) | 164 | 11,48 |
| 2026-02 | 46 | 30,00 (M) | 30 | 5,70 |
| 2026-02 | 66 | 170,50 (M) |  | 170,50 |
| 2026-02 | 67 | 5,70 (M) |  | 5,70 |
| 2026-03 | 81 | 579,65 (M) + 260,00 (V) + 980,00 (S3) + 10,02 (S5) | 1.829 | 347,51 |
| 2026-03 | 86 | 119,40 (M) + 45,00 (V) + 10,06 (S5) | 174 | 12,18 |
| 2026-03 | 46 | 30,00 (M) | 30 | 5,70 |
| 2026-03 | 66 | 170,50 (M) + 456,00 (X1) |  | 626,50 |
| 2026-03 | 67 | 5,70 (M) |  | 5,70 |
| 2026-04 | 81 | 579,65 (M) + 260,00 (V) + 185,41 (S4) + 291,00 (S6) + 250,00 (S7) | 1.566 | 297,54 |
| 2026-04 | 86 | 119,40 (M) + 45,00 (V) + 74,17 (S4) + 97,00 (S6) | 335 | 23,45 |
| 2026-04 | 46 | 30,00 (M) | 30 | 5,70 |
| 2026-04 | 66 | 170,50 (M) + 95,00 (X2) |  | 265,50 |
| 2026-04 | 67 | 5,70 (M) |  | 5,70 |
| 2026-05 | 81 | 579,65 (M) + 260,00 (V) + 190,98 (S4) + 60,00 (S8) | 1.090 | 207,10 |
| 2026-05 | 86 | 119,40 (M) + 45,00 (V) + 76,39 (S4) | 240 | 16,80 |
| 2026-05 | 46 | 30,00 (M) | 30 | 5,70 |
| 2026-05 | 66 | 170,50 (M) + 218,50 (X3) + 26,00 (X4) |  | 415,00 |
| 2026-05 | 67 | 5,70 (M) |  | 5,70 |
| 2026-06 | 81 | 579,65 (M) + 260,00 (V) + 123,61 (S4) − 250,00 (S7) + 600,00 (S9) + 2.800,00 (S11) | 4.113 | 781,47 |
| 2026-06 | 86 | 119,40 (M) + 45,00 (V) + 49,44 (S4) + 90,00 (S9) | 303 | 21,21 |
| 2026-06 | 46 | 30,00 (M) | 30 | 5,70 |
| 2026-06 | 21 | 600,00 (S10) | 600 |  |
| 2026-06 | 66 | 170,50 (M) |  | 170,50 |
| 2026-06 | 67 | 5,70 (M) |  | 5,70 |
| 2026-07 | 81 | 579,65 (M) + 260,00 (V) + 500,00 (S12) | 1.339 | 254,41 |
| 2026-07 | 86 | 119,40 (M) + 45,00 (V) | 164 | 11,48 |
| 2026-07 | 46 | 30,00 (M) | 30 | 5,70 |
| 2026-07 | 66 | 170,50 (M) + 19,00 (X5) |  | 189,50 |
| 2026-07 | 67 | 5,70 (M) |  | 5,70 |
| 2026-08 | 81 | 579,65 (M) + 260,00 (V) + 300,00 (S14) | 1.139 | 216,41 |
| 2026-08 | 86 | 119,40 (M) + 45,00 (V) | 164 | 11,48 |
| 2026-08 | 41 | 450,50 (S15) | 450 |  |
| 2026-08 | 89 | 200,40 (X6) | 200 | 38,00 |
| 2026-08 | 46 | 30,00 (M) | 30 | 5,70 |
| 2026-08 | 66 | 170,50 (M) |  | 170,50 |
| 2026-08 | 61 | 38,08 (X6) |  | 38,08 |
| 2026-08 | 67 | 5,70 (M) |  | 5,70 |
| 2026-09 | 81 | 579,65 (M) + 260,00 (V) + 1.400,00 (S9) + 50,00 (S16) | 2.289 | 434,91 |
| 2026-09 | 86 | 119,40 (M) + 45,00 (V) + 210,00 (S9) + 50,00 (S16) | 424 | 29,68 |
| 2026-09 | 46 | 30,00 (M) | 30 | 5,70 |
| 2026-09 | 45 | 840,96 (S17) | 840 |  |
| 2026-09 | 66 | 170,50 (M) |  | 170,50 |
| 2026-09 | 67 | 5,70 (M) |  | 5,70 |
| 2026-10 | 81 | 579,65 (M) + 260,00 (V) | 839 | 159,41 |
| 2026-10 | 86 | 119,40 (M) + 45,00 (V) | 164 | 11,48 |
| 2026-10 | 46 | 30,00 (M) | 30 | 5,70 |
| 2026-10 | 84 | 1.000,00 (X8) | 1.000 | 190,00 |
| 2026-10 | 60 | 1.200,00 (S19) | 1.200 |  |
| 2026-10 | 45 | 304,56 (S18) | 304 |  |
| 2026-10 | 66 | 170,50 (M) − 9,50 (X7) |  | 161,00 |
| 2026-10 | 67 | 5,70 (M) + 190,00 (X8) |  | 195,70 |
| 2026-11 | 81 | 579,65 (M) + 260,00 (V) + 50,00 (S16) | 889 | 168,91 |
| 2026-11 | 86 | 119,40 (M) + 45,00 (V) + 50,00 (S16) | 214 | 14,98 |
| 2026-11 | 46 | 30,00 (M) | 30 | 5,70 |
| 2026-11 | 66 | 170,50 (M) + 57,00 (X10) |  | 227,50 |
| 2026-11 | 62 | 38,00 (X9) |  | 38,00 |
| 2026-11 | 67 | 5,70 (M) |  | 5,70 |
| 2026-12 | 81 | 579,65 (M) + 260,00 (V) + 100,00 (S20) | 939 | 178,41 |
| 2026-12 | 86 | 119,40 (M) + 45,00 (V) | 164 | 11,48 |
| 2026-12 | 43 | 275,00 (S21) | 275 |  |
| 2026-12 | 46 | 30,00 (M) | 30 | 5,70 |
| 2026-12 | 84 | 231,45 (X11) | 231 | 43,98 |
| 2026-12 | 66 | 170,50 (M) + 17,67 (X12) |  | 188,17 |
| 2026-12 | 67 | 5,70 (M) + 43,98 (X11) |  | 49,68 |

<!-- table: vat-receipts-payable -->
| Monat | Umsatzsteuer | Vorsteuer | Kz 83 |
|---|---|---|---|
| 2026-01 | 342,45 | 176,20 | 166,25 |
| 2026-02 | 214,78 | 176,20 | 38,58 |
| 2026-03 | 365,39 | 632,20 | −266,81 |
| 2026-04 | 326,69 | 271,20 | 55,49 |
| 2026-05 | 229,60 | 420,70 | −191,10 |
| 2026-06 | 808,38 | 176,20 | 632,18 |
| 2026-07 | 271,59 | 195,20 | 76,39 |
| 2026-08 | 271,59 | 214,28 | 57,31 |
| 2026-09 | 470,29 | 176,20 | 294,09 |
| 2026-10 | 366,59 | 356,70 | 9,89 |
| 2026-11 | 189,59 | 271,20 | −81,61 |
| 2026-12 | 239,57 | 237,85 | 1,72 |

### EÜR

Nach Kennzahlen der Anlage EÜR 2026. Im Rechenweg stehen Beträge ohne Steuer, die Steuer hat eigene Kennzahlen.

<!-- table: cash-basis-income -->
| Kz | Rechenweg | Betrag |
|---|---|---|
| 112 | 8.388,60 (M) + 3.355,00 (V) + 1.000,00 (A1) + 171,53 (A2) + 200,69 (S1) + 980,00 (S3) + 700,00 (S4) + 20,08 (S5) + 388,00 (S6) + 60,00 (S8) + 2.300,00 (S9) + 500,00 (S12) + 300,00 (S14) + 200,00 (S16) + 100,00 (S20) | 18.663,90 |
| 103 | 600,00 (S10) + 5,00 (S14) + 450,50 (S15) + 5,00 (S16) + 840,96 (S17) + 304,56 (S18) + 1.200,00 (S19) + 275,00 (S21) | 3.681,02 |
| 140 | 1.422,00 (M) + 578,05 (V) + 190,00 (A1) + 28,47 (A2) + 38,13 (S1) + 186,20 (S3) + 109,00 (S4) + 2,60 (S5) + 62,08 (S6) + 11,40 (S8) + 401,00 (S9) + 532,00 (S11) + 95,00 (S12) + 57,00 (S14) + 26,00 (S16) + 19,00 (S20) | 3.757,93 |
| 141 | 75,50 (U2) | 75,50 |
| 102 | 2.800,00 (S11) | 2.800,00 |

<!-- table: cash-basis-expenses -->
| Kz | Rechenweg | Betrag |
|---|---|---|
| 100 | 2.200,00 (M) + 200,40 (X6) − 50,00 (X7) + 93,00 (X12) | 2.443,40 |
| 110 | 1.000,00 (X8) | 1.000,00 |
| 130 | 333,33 (X1) + 1.150,00 (X3) + 500,00 (S11) | 1.983,33 |
| 132 | 500,00 (X2) | 500,00 |
| 135 | 2.500,00 (S11) | 2.500,00 |
| 150 | 7.800,00 (M) | 7.800,00 |
| 280 | 480,00 (M) | 480,00 |
| 228 | 360,00 (M) + 231,45 (X11) | 591,45 |
| 229 | 240,00 (M) + 200,00 (X4) | 440,00 |
| 185 | 2.008,00 (M) + 456,00 (X1) + 95,00 (X2) + 218,50 (X3) + 26,00 (X4) + 19,00 (X5) − 9,50 (X7) + 38,00 (X9) + 17,67 (X12) | 2.868,67 |
| 186 | 600,00 (U1) + 900,00 (U3) + 500,00 (U4) | 2.000,00 |
| 175 | 70,00 (X5) | 70,00 |

### Kassenbuch

Der Anfangsbestand (K1) ist die erste Buchung im Januar.

<!-- table: cash-book -->
| Monat | Anfang | Rechenweg | Ende |
|---|---|---|---|
| 2026-01 | 0,00 | 45,23 (M) + 200,00 (A2) + 200,00 (K1) | 445,23 |
| 2026-02 | 445,23 | 45,23 (M) | 490,46 |
| 2026-03 | 490,46 | 45,23 (M) | 535,69 |
| 2026-04 | 535,69 | 45,23 (M) | 580,92 |
| 2026-05 | 580,92 | 45,23 (M) + 71,40 (S8) + 50,00 (K2) | 747,55 |
| 2026-06 | 747,55 | 45,23 (M) | 792,78 |
| 2026-07 | 792,78 | 45,23 (M) + 80,00 (K3) | 918,01 |
| 2026-08 | 918,01 | 45,23 (M) | 963,24 |
| 2026-09 | 963,24 | 45,23 (M) | 1.008,47 |
| 2026-10 | 1.008,47 | 45,23 (M) | 1.053,70 |
| 2026-11 | 1.053,70 | 45,23 (M) − 100,00 (K4) | 998,93 |
| 2026-12 | 998,93 | 45,23 (M) | 1.044,16 |

### DATEV

Bruttobeträge, SKR 03. Rechnungen stehen im Soll auf 1410 (Forderungen), Ausgaben im Haben auf 1610 (Verbindlichkeiten); „Soll minus Haben“ meint
diese beiden Konten. BU 9 und 8 sind Vorsteuer mit 19 % und 7 %. X4 passt zu keinem Satz: 26,00 Steuer gehören zu 162,84 brutto mit 19 %, der Rest
läuft ohne Schlüssel. Nicht im Stapel, aber genannt: U0 bis U3 und X9.

<!-- table: datev-accounts -->
| Gegenkonto | BU | Rechenweg | Soll minus Haben |
|---|---|---|---|
| 4900 |  | − 360,00 (M) − 63,16 (X4) − 200,40 (X6) − 1.000,00 (X8) − 231,45 (X11) | −1.855,01 |
| 4900 | 8 | − 256,80 (M) | −256,80 |
| 4900 | 9 | − 12.709,20 (M) − 2.856,00 (X1) − 595,00 (X2) − 1.368,50 (X3) − 162,84 (X4) − 119,00 (X5) + 59,50 (X7) − 357,00 (X10) − 110,67 (X12) | −18.218,71 |
| 8120 |  | 275,00 (S21) | 275,00 |
| 8125 |  | 450,50 (S15) | 450,50 |
| 8200 |  | 5,00 (S14) + 5,00 (S16) + 5,00 (S20) | 15,00 |
| 8300 |  | 2.110,92 (M) + 214,00 (S4) + 10,76 (S5) + 107,00 (S6) + 321,00 (S9) + 107,00 (S16) | 2.870,68 |
| 8336 |  | 600,00 (S10) | 600,00 |
| 8337 |  | 1.200,00 (S19) | 1.200,00 |
| 8338 |  | 840,96 (S17) + 304,56 (S18) | 1.145,52 |
| 8400 |  | 11.990,28 (M) + 238,82 (S1) + 1.190,00 (S3) + 595,00 (S4) + 11,92 (S5) + 357,00 (S6) + 71,40 (S8) + 2.380,00 (S9) + 3.332,00 (S11) + 595,00 (S12) + 357,00 (S14) + 119,00 (S16) + 238,00 (S20) | 21.475,42 |
| 8731 |  | − 3,21 (S6) | −3,21 |
| 8736 |  | − 23,80 (S3) − 10,71 (S6) | −34,51 |

<!-- table: datev-months -->
| Monat | Rechenweg | Soll minus Haben |
|---|---|---|
| 2026-01 | 64,60 (M) + 238,82 (S1) | 303,42 |
| 2026-02 | 64,60 (M) + 1.190,00 (S3) | 1.254,60 |
| 2026-03 | 64,60 (M) − 23,80 (S3) + 809,00 (S4) + 22,68 (S5) − 2.856,00 (X1) | −1.983,52 |
| 2026-04 | 64,60 (M) + 450,08 (S6) + 297,50 (S7) − 595,00 (X2) | 217,18 |
| 2026-05 | 64,60 (M) + 71,40 (S8) + 810,30 (S9) − 1.368,50 (X3) − 226,00 (X4) | −648,20 |
| 2026-06 | 64,60 (M) − 297,50 (S7) + 600,00 (S10) + 3.332,00 (S11) | 3.699,10 |
| 2026-07 | 64,60 (M) + 595,00 (S12) + 214,20 (S13) + 362,00 (S14) − 119,00 (X5) | 1.116,80 |
| 2026-08 | 64,60 (M) + 1.890,70 (S9) − 214,20 (S13) + 450,50 (S15) − 200,40 (X6) | 1.991,20 |
| 2026-09 | 64,60 (M) + 231,00 (S16) + 840,96 (S17) | 1.136,56 |
| 2026-10 | 64,60 (M) + 304,56 (S18) + 1.200,00 (S19) + 59,50 (X7) − 1.000,00 (X8) | 628,66 |
| 2026-11 | 64,60 (M) + 243,00 (S20) + 275,00 (S21) − 357,00 (X10) | 225,60 |
| 2026-12 | 64,60 (M) − 231,45 (X11) − 110,67 (X12) | −277,52 |
