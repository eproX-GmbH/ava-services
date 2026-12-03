---
id: workflow-alle-abwarten
titel: Im Workflow erst weitermachen, wenn alle Firmen fertig verarbeitet sind (eine Sammelmail statt mehrerer)
fragen:
  - workflow schickt mehrere mails statt einer sammelmail
  - erst weiter wenn alle firmen verarbeitet sind
  - sammelmail nach dem import mehrerer firmen
  - workflow bricht ab weil die mail grenze erreicht ist
  - eine zusammenfassung über alle aufgenommenen firmen
  - warten schritt alle firmen abwarten
schlagworte: [workflow, warten, alle abwarten, sammelmail, sammeln, zusammenfassung, rangliste, verarbeitung, import, aufnahme, radar, mails je tag, tagesgrenze, firmen fertig]
aktionen:
  - { art: chat_vorschlag, ziel: "Stell meinen Workflow so um, dass er erst weitermacht, wenn alle aufgenommenen Firmen fertig verarbeitet sind.", label: "Alle Firmen abwarten" }
  - { art: app_oeffnen, ziel: workflows, label: "Workflows öffnen" }
stand: 2026-12-03
---
Nimmt ein Workflow mehrere Firmen auf, etwa aus dem Radar, dauert die Verarbeitung je Firma unterschiedlich lang. Der Warten-Schritt gibt deshalb normalerweise jede Firma weiter, sobald sie fertig ist, und die folgenden Schritte laufen dann für jede Firma erneut. Das passt, wenn du je Firma eine eigene Nachricht willst.

Soll am Ende ein gemeinsames Ergebnis stehen, zum Beispiel eine Sammelmail, eine Rangliste oder „höchstens zwei Chancen insgesamt“, stell den Warten-Schritt auf „Erst weiter, wenn alle Firmen fertig sind“. Dann hält der Lauf an, bis alle Firmen verarbeitet sind, und reicht sie gemeinsam weiter. Die folgenden Schritte laufen genau einmal über die ganze Liste. Ohne diese Einstellung entstehen mehrere Mails, und die Grenze „Mails je Tag höchstens“ beendet den Lauf beim zweiten Versand mit einem Fehler.

Du findest das Häkchen im Editor am Warten-Schritt, oder du sagst es mir, dann stelle ich den Workflow um. Der Lauf zeigt während des Wartens, wie viele Firmen schon fertig sind. Nach der eingestellten Frist geht es spätestens mit den Firmen weiter, die bis dahin fertig sind.
