---
id: workflow-freigaben
titel: Freigaben für Workflow-Schritte erteilen (App, Meldungen, Telegram)
fragen:
  - workflow wartet auf freigabe
  - wie gebe ich einen schritt frei
  - freigabe per telegram
  - workflow hängt bei freigabe
  - mein workflow wartet, wie geht er weiter
  - approve workflow step
  - was heißt freigabe offen
  - workflow soll ohne rückfrage selbstständig laufen
  - muss ich bei jedem kontakt einzeln freigeben
  - workflow darf auch löschen ohne nachfrage
  - workflow bricht ab item-grenze
  - immer freigeben beim workflow
  - workflow fragt jeden morgen nach freigabe
schlagworte: [workflow, freigabe, freigaben, approval, human in the loop, genehmigen, ablehnen, telegram, mail, obergrenze, vollmacht, schreibend, selbstständig, autonom, ohne rückfrage, jeder kontakt, löschen, item-grenze, läuft selbstständig]
aktionen:
  - { art: chat_vorschlag, ziel: "Zeig mir die offenen Workflow-Freigaben.", label: "Offene Freigaben zeigen" }
  - { art: app_oeffnen, ziel: workflows, label: "Workflows öffnen" }
stand: 2026-12-13
---
Schritte, die etwas verändern, etwa CRM-Einträge, Importe, Mail-Entwürfe, Mails oder Löschungen, brauchen deine Freigabe. Lege ich dir einen Workflow an, frage ich einmal, ob er selbstständig laufen soll. Dann führt er alle Schritte allein aus: ohne Rückfrage, auch Löschen und Mail-Versand, ohne Obergrenze. Im Editor ist das der Haken „Läuft selbstständig“. Umstellen kann ich es dir auch („lass den Workflow selbstständig laufen“, „frag wieder vorher“); fürs Einschalten brauche ich ein Chat-Modell der höchsten Stufe.

Sonst fragt ein verändernder Schritt in jedem Lauf einmal nach, sofern dein Modus am Eingabefeld die Aktion nicht ohnehin erlaubt: Bei „Halb-auto“ legen Workflows aus Vorlagen oder dem Editor Neues ohne Rückfrage an, bei „Voll-auto“ ändern sie auch. Mail-Versand und Löschen fragen immer. Die eine Freigabe gilt für alle Einträge des Laufs, etwa alle 50 Entwürfe. Personen auf deine Heute-Liste setzen braucht keine Freigabe; eine Sammelfreigabe davor baue ich nur ein, wenn du sie ausdrücklich willst. Einzelne Schritte gibst du im Editor mit „Für unbeaufsichtigte Läufe freigegeben“ dauerhaft frei; was du im Chat mit „Immer erlauben“ freigegeben hast, fragt auch im Workflow nicht mehr. Selbstständige Workflows siehst du unter Einstellungen → Konto → Erlaubnisse.

Offene Freigaben stehen oben auf der Seite Workflows („Freigeben“, „Immer freigeben“, „Ablehnen“), als Meldung und auf Telegram (/freigaben, dann /ja, /immer oder /nein mit der Kennung). „Immer freigeben“ merkt sich den Schritt; zurücknehmen kannst du das im Editor. Ich zeige dir offene Freigaben auch hier und entscheide auf deinen Wunsch.

Ohne Entscheidung verfällt eine Freigabe nach 48 Stunden, der Lauf bricht dann ab; solange sie wartet, zählt das Zeitlimit des Laufs nicht. Wird AVA beendet, verfallen offene Freigaben ebenfalls. Nur bei Workflows, die nicht selbstständig laufen, gibt es Obergrenzen: höchstens 500 Einträge je Lauf und 20 Mails je Tag. Ist eine erreicht, bricht der Lauf ab. Beide Grenzen ändere ich dir (mit einem Chat-Modell der höchsten Stufe, sonst im Editor im Reiter „Trigger“).
