---
id: radar-kandidaten-verstehen
titel: Radar-Kandidaten verstehen (Mini-Profil, Score, Begründung)
fragen:
  - was bedeutet der score im radar
  - warum passt diese firma laut radar
  - was ist ein mini profil
  - welche kandidaten sind heiß
  - warum hat die firma keinen score
  - was heißt die sanduhr im radar
  - zeig mir im radar nur gmbhs
  - radar nach rechtsform filtern
  - workflow soll nur gmbhs aufnehmen
schlagworte: [radar, kandidaten, mini-profil, score, match, icp-match, begründung, heiß, warum passt sie, bewertung, sanduhr, rechtsform, gmbh, gmbh & co. kg, ag, se, kg, nur gmbhs, filter]
aktionen:
  - { art: chat_vorschlag, ziel: "Zeig mir die heißesten Radar-Kandidaten mit Begründung.", label: "Heiße Kandidaten zeigen" }
  - { art: app_oeffnen, ziel: radar, label: "Radar öffnen" }
gilt_fuer: [alle]
stand: 2026-12-23
---
Jeder Kandidat im Radar bekommt ein Mini-Profil: Ich lese die Startseite und bis zu vier Unterseiten wie Impressum und Leistungen und fasse zusammen, was die Firma macht. Danach bewerte ich das Profil gegen dein Idealkundenprofil mit einem Score von 0 bis 100 und einem Satz unter „Warum passt sie?“. Ab 70 gilt ein Kandidat als passend (heiß).

Beides läuft von selbst im Hintergrund, einstellen musst du dafür nichts. Die Sanduhr heißt: Die Website wird noch gelesen. Ein Strich heißt: Die Bewertung kommt noch. Änderst du dein Idealkundenprofil, bewerte ich alle Kandidaten neu. Lädt eine Website nicht, versuche ich es bei einem späteren Lauf erneut; einen Bot-Schutz umgehe ich nicht. Verbietet der Betreiber das Auslesen oder ist die Adresse keine Firmen-Website (Hochschule, Behörde, Linkliste), lasse ich den Kandidaten 30 Tage ruhen. Ein Mini-Profil wird höchstens alle sechs Monate neu erstellt, und alle Nutzer profitieren davon. Kleine Formfehler der KI, etwa zu viele Stichworte oder eine leere Branche, verwerfen das Mini-Profil nicht; dann bleibt höchstens die Branche leer. Nur ein Profil ganz ohne Inhalt fehlt.

Firmen, die schon in „Meine Firmen“ stehen, auch über Kollegen aufgenommen, sind in der Liste mit „bekannt“ markiert. Die Rangliste umfasst alle offenen Kandidaten, bis 5.000.

Nach Rechtsform filtern: Sag „Zeig mir im Radar nur GmbHs“ oder lass einen Workflow nur bestimmte Rechtsformen aufnehmen, etwa nur GmbH, nur GmbH & Co. KG oder nur AG und SE. Die Rechtsform lese ich aus dem Namen der Firma im Handelsregister. „GmbH“ meint die reine GmbH; GmbH & Co. KG, UG und gGmbH zählen eigens. Kandidaten, deren Rechtsform nicht erkennbar ist, bleiben bei einem Filter außen vor, und ich nenne ihre Zahl.
