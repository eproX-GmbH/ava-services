---
id: workflow-altersgrenze
titel: Personen im Workflow nach Alter oder einer anderen Angabe auswählen
fragen:
  - nur geschäftsführer unter 60 im workflow
  - altersgrenze im workflow einstellen
  - der workflow hat eine person wegen des alters aussortiert
  - warum fehlt jemand obwohl er unter 60 ist
  - der workflow hat das alter nicht gefunden
  - welche angaben kann ein workflow schritt auswerten
  - warum hat der filter alle personen aussortiert
schlagworte: [workflow, alter, altersgrenze, geburtsjahr, geburtsdatum, jünger als, älter als, filter, bedingung, aussortiert, ausgelassen, angabe fehlt, feld, nachfolge, geschäftsführer]
aktionen:
  - { art: chat_vorschlag, ziel: "Nimm in meinem Workflow nur geschäftsführende Gesellschafter unter 60 und nenne mir, wen du auslässt.", label: "Altersgrenze setzen" }
  - { art: app_oeffnen, ziel: workflow_laeufe, label: "Läufe öffnen" }
gilt_fuer: [desktop]
stand: 2027-01-01
---
Sag mir die Grenze in deinen Worten, etwa „nur geschäftsführende Gesellschafter unter 60“ oder „zwischen 40 und 65“. Ich setze sie in den Schritt, der die Entscheider der Firma ermittelt.

Das Alter kommt aus dem Geburtsdatum im Handelsregister. Ist nur das Geburtsjahr bekannt, zählt es, wenn es für deine Grenze eindeutig reicht. Wer 1980 geboren ist, ist sicher unter 60. Liegt das Jahr genau an der Grenze, lasse ich die Person aus und nenne den Grund.

Niemand verschwindet still. Im Lauf steht, wie viele Einträge ein Schritt ausgelassen hat, mit Namen und Grund, zum Beispiel, dass im Register kein Geburtsdatum steht.

Das gilt auch für andere Angaben wie Anteil, Ort oder Umsatz. Beim Bauen sehe ich für jeden Schritt, welche Angaben er liefert, und verwende nur diese. Fragt ein Workflow nach etwas, das ein Schritt nicht hat, fällt mir das beim Speichern auf, und ich korrigiere es. Gibt es eine Angabe gar nicht, sage ich dir das, statt die Bedingung wegzulassen.

Ältere Workflows prüfe ich mit, wenn du mich bittest, sie anzusehen oder zu testen. Findet sich dort eine Bedingung, die ins Leere läuft, schlage ich dir die Korrektur vor.
