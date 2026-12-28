---
id: workflow-neue-firmen-aufraeumen
titel: Neu importierte Firmen am Ende eines Workflows ruhen lassen oder entfernen
fragen:
  - workflow soll importierte firmen danach wieder entfernen
  - firmen nach dem workflow ruhen lassen
  - ich will nur die kandidaten und nicht die firmen behalten
  - verarbeitung der neuen firmen am ende aussetzen
  - bleiben die heute einträge wenn ich die firma entferne
  - wie verhindere ich dass der workflow meine firmenliste füllt
schlagworte: [workflow, aufräumen, abschluss, ruhen, ruhen lassen, entfernen, aussetzen, neu importiert, meine firmen, kontingent, import, radar]
aktionen:
  - { art: chat_vorschlag, ziel: "Ergänze meinen Workflow so, dass die neu importierten Firmen am Ende ruhen und nur die Kandidaten auf meiner Heute-Liste bleiben.", label: "Aufräumen ergänzen" }
  - { art: app_oeffnen, ziel: workflows, label: "Workflows öffnen" }
gilt_fuer: [desktop]
stand: 2026-12-28
---
Ein Workflow, der Firmen importiert, kann am Ende selbst aufräumen. Sag mir, was mit den neuen Firmen passieren soll, dann baue ich den Schritt ein:

- Ruhen lassen: Die Firma bleibt mit ihren Grunddaten in „Meine Firmen“, ich bereite sie nicht mehr auf und melde nichts mehr zu ihr. Bis zum Monatsende zählt sie noch in dein Kontingent.
- Entfernen: Die Firma verschwindet aus „Meine Firmen“.
- Aussetzen: Nur die weitere Verarbeitung hält an, sonst bleibt alles.

Betroffen sind ausschließlich Firmen, die genau dieser Lauf neu in deine Liste gebracht hat. Was vorher schon dort stand, fasse ich nie an. Kann ich nicht sicher feststellen, ob eine Firma schon da war, bleibt sie.

Aufgeräumt wird erst, wenn alle Schritte durch sind und alle importierten Firmen fertig verarbeitet sind. So lange steht der Lauf auf „wartet“, höchstens 7 Tage; danach räume ich nur die fertigen Firmen auf. Endet der Lauf mit einem Fehler, bleiben alle Firmen, wie sie sind.

Einträge auf deiner Heute-Liste bleiben stehen. Ich sichere vorher Person, Nummer, E-Mail, LinkedIn und Anlass. Gelingt das bei einer Firma nicht, lasse ich sie, wie sie ist, und nenne den Grund im Lauf.

Auf Wunsch gilt das Aufräumen nur für einen Teil der neuen Firmen, zum Beispiel für die, die einen Filter nicht bestanden haben. Der Trockenlauf räumt nicht auf.
