# Plan: Firmenseite neu ordnen (Desktop, danach Web-App)

Stand 2026-12-23, abgenommen (Joyce: „Ja, so bauen“). F0 bis F4 gebaut und in der lokalen App
mit echten Firmen geprüft; Kandidat v0.1.1021, noch nicht in Produktion; Umsetzung im Katalog, Abschnitt B27. Anlass: Joyce, 23.12.: Der Reiter „Erkenntnisse“ ist
überflüssig, und die ganze Firmenseite soll umfassend besser werden.

## 1. Befund (Code und DENIOS SE, `BADOEYNHAUSEN_HRB_18195`)

**Ordnung**
- Zwölf Reiter (`routes/CompanyDetail.tsx`, `TABS`), bei DENIOS zehn sichtbar (Bild von Joyce).
  Bei schmalem Fenster muss die Leiste waagerecht gescrollt werden.
- „Erkenntnisse“ wiederholt Branche, Gründung und Mitarbeiter. Nur dort stehen das Firmenalter
  und der volle Unternehmensgegenstand. Der muss umziehen, sonst geht er verloren.
- „Geschäftszweck“ in der Übersicht fehlt bei DENIOS: Das Feld `businessPurpose` ist leer, und die
  Verarbeitung füllt es nicht (company-profile `compute-worker.ts`, offenes TODO). Ob ältere Firmen
  noch einen Wert tragen, ist nicht geprüft.
- Doppelt: Standort, Gründung und Website stehen im Kopf und noch einmal in der Übersicht.
- Die Suchknöpfe für Stellen, Ausschreibungen und Fokus-Themen stehen in der Übersicht, die
  Ergebnisse in drei anderen Reitern. Ohne Ergebnis fehlt der Reiter Stellen bzw. Expansion ganz.
- Leitung und Kontakte sind getrennt; dieselbe Person kann in beiden Reitern stehen, ohne Verbindung.
- Finanzen zeigt zuerst Mitarbeiter-Balken und eine Tabelle mit denselben Zahlen; Umsatz und
  Ergebnis stehen erst weit unten zwischen bis zu 60 Kacheln. Die Web-App ist hier weiter.

**Falsche oder irreführende Angaben**
| Angabe | Heute | Richtig | Ursache |
|---|---|---|---|
| Mitarbeiter 2025 | 37 | 486 (Vorjahr 464) | „Innovationsmitarbeiter“ als Belegschaft gelesen; die richtige Zahl steht im selben Abschluss als Kennzahl „Durchschnittliche Mitarbeiterzahl“ |
| Umsatz | fehlt (Desktop), 142 Mio. € für 2024 (Web-App) | 146,8 Mio. € für 2025 | Desktop zeigt ihn nicht im Kopf; `betrag()` der Web-App verwirft Werte mit „%“ im Text („146.800.000 EUR; +3,5 %“) |
| „Gegründet 2021“, „5 Jahre am Markt“ | Gründungsjahr | Datum der ersten Satzung der heutigen Rechtsform | structured-content nimmt bei HRB `ersteSatzung`; nach einer Umwandlung ist das nicht die Gründung |
| „Geschäftsführer:in“ bei allen elf Personen | fester Text | Rolle laut Register (Vorstand, Prokura …) | Das Registerblatt führt alle Beteiligten. Die Rolle wird inzwischen gespeichert (`ManagingDirector.rolle`), aber nicht angezeigt |

Die Mitarbeiterzahl lesen auch Chat, Meldungen, Kontaktstrecke und Web-App. Sie wird deshalb im
Gateway berichtigt, nicht nur auf der Seite.

## 2. Zielbild

**Kopf:** Name, Status, Registerzeile, eine Aktionszeile (Mit AVA besprechen, Neu verarbeiten,
Website). Darunter vier Zahlen: Umsatz, Mitarbeiter, Ergebnis, Eigenkapitalquote, je mit Jahr und
Vorjahr. Was fehlt, fällt weg. Ohne Abschluss: Mitarbeiter oder Standort, nie leere Kacheln.

**Reiter: höchstens acht statt zwölf**
| Neu | Enthält |
|---|---|
| Übersicht | Was die Firma macht, Wichtigstes aus dem Abschluss, Neuestes aus der Zeitachse, wichtigste Ansprechpartner, Steckbrief, Standort, CRM |
| Personen | Geschäftsführung + Kontakte: Leitung mit Rolle oben, darunter alle Kontakte mit Suche |
| Finanzen | Stand der Web-App: Kennzahlen mit Vorjahr, Entwicklung, Lagebericht, Abschlüsse aufklappbar |
| Recherche | Stellenanzeigen + Expansion & Ausschreibungen + Mein Fokus, jeweils mit Suchknopf, letztem Lauf und Ergebnissen |
| Referenzen & Partner | wie heute |
| Verflechtungen | wie heute |
| Buying Center | wie heute, nur wenn ein eigenes besteht |
| Zeitachse | wie heute |

„Erkenntnisse“ entfällt. Der Unternehmensgegenstand zieht in den Steckbrief der Übersicht (gekürzt,
aufklappbar), das Firmenalter entfällt, solange die Gründung nicht sicher ist.

**Grundsätze**
- Jede Angabe steht genau einmal, mit Jahr und Quelle.
- Reiter tragen Zähler. Ein Bereich ohne Ergebnis sagt, was fehlt, und bietet den Weg dahin.
- Keine neuen Einstellungen.
- Bei der Web-App nicht mitkopieren: „Auf einen Blick“ wiederholt dort das Firmenprofil direkt darunter.

## 3. Stufen

| Stufe | Inhalt | Dienste |
|---|---|---|
| F0 Richtige Zahlen | Mitarbeiterzahl aus der passenden Kennzahl des Abschlusses, wenn vorhanden, mit Schutz gegen Teilmengen wie „Innovationsmitarbeiter“; Rolle im Register-Leser mitliefern; Umsatz trotz Prozentangabe lesen; „Satzung von“ statt „Gegründet“, wenn nur die Satzung bekannt ist. Wirkt beim Lesen, ohne Neuverarbeitung | Gateway, Desktop, company-publication für neue Abschlüsse |
| F1 Kopf und Übersicht | neuer Kopf, neue Übersicht, „Erkenntnisse“ weg, Dopplungen weg | Desktop |
| F2 Reiter | Personen und Recherche zusammengelegt, Zähler, alte Sprungziele umgeleitet | Desktop |
| F3 Finanzen | Finanzansicht der Web-App übernehmen | Desktop |
| F4 Web-App | gleiche Reiter, gleiche Zahlen, Dopplung weg | ava-app |

Je Stufe: Lösungskarten nachziehen (mindestens `firmenseite-reiter`), Prüfung in der lokalen App hell
und dunkel an vier Firmen: DENIOS SE (Großunternehmen mit Lagebericht), Sollich KG (ohne Abschluss),
eine Firma ohne Registereintrag, eine Holding ohne Website. Auslieferung nach v0.1.1020 in einem
eigenen Kandidaten.

## 4. Offen

- Tatsächliches Gründungsjahr: Es steht oft auf der Website. Ob es zuverlässig genug gelesen werden
  kann, ist nicht geprüft; F0 stellt nur die falsche Beschriftung ab.
- Wie viele Firmen eine falsche Mitarbeiterzahl tragen, ist nicht gemessen. F0 beginnt damit.
