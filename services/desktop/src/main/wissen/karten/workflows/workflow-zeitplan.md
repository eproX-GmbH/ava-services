---
id: workflow-zeitplan
titel: Einen Workflow regelmäßig nach Zeitplan laufen lassen
fragen:
  - workflow jeden morgen um 8 starten
  - zeitplan für workflow einstellen
  - workflow täglich ausführen lassen
  - schedule workflow every monday
  - kann der workflow automatisch laufen
  - workflow alle 60 minuten
  - workflow nachholen wenn ava später geöffnet wird
  - ich öffne ava erst um 10, läuft der 8-uhr-workflow dann noch
schlagworte: [workflow, zeitplan, schedule, cron, täglich, wöchentlich, intervall, uhrzeit, wochentage, trigger, auslöser, firmenquelle, jeden freitag, bericht, automatisieren, nachholen, versäumt, verpasst, später geöffnet]
aktionen:
  - { art: chat_vorschlag, ziel: "Lass meinen Workflow jeden Werktag um 8 Uhr laufen.", label: "Zeitplan einstellen" }
  - { art: app_oeffnen, ziel: workflows, label: "Workflows öffnen" }
stand: 2026-12-17
---
Sag mir einfach, wann der Workflow laufen soll, zum Beispiel „jeden Werktag um 8 Uhr“ oder „alle 60 Minuten“, dann stelle ich den Auslöser um. Dafür brauche ich ein Chat-Modell der höchsten Stufe. Im Editor geht es selbst über den Reiter „Trigger“: Art „Zeitplan“, dann eine Uhrzeit mit Wochentagen oder ein Intervall in Minuten.

Arbeitet der Workflow mit Firmen, legst du die Firmenquelle fest: eine feste Liste, heiße Radar-Kandidaten ab einem Mindest-Score, alle Firmen eines Vorgangs oder alle deine Firmen. Für jede Firma startet ein eigener Lauf. Bei „alle meine Firmen“ nehme ich bis zu 200 aktive Firmen, ruhende lasse ich aus, und je Termin starte ich höchstens 100 Läufe. Für größere Bestände teilst du besser auf, etwa über die Firmen eines Vorgangs oder eine feste Liste. Firmen, die im selben Zeitfenster schon dran waren, überspringe ich.

Wichtig: Ein Zeitplan greift, wenn AVA zu dieser Zeit läuft und der Workflow auf „aktiv“ steht. Öffnest du AVA erst später, etwa um 10 statt um 8 Uhr, hole ich den Termin nach, wenn am Zeitplan „Versäumten Termin am selben Tag nachholen“ an ist (oder sag mir „hol den Workflow nach, wenn ich AVA später öffne“). Das gilt bis Mitternacht, auch für eine Runde, die mittendrin abbrach; Termine von gestern hole ich nie nach. Ohne den Haken starte ich nur in den ersten 20 Minuten nach der Uhrzeit. Bei einem Intervall geht ohnehin nichts verloren. Wann der nächste Lauf ansteht, siehst du auf der Workflow-Karte unter „Nächster Lauf“; nachgeholte Läufe stehen dort als „Zeitplan (nachgeholt)“.
