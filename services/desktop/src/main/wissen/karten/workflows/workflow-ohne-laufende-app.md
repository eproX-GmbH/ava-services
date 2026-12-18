---
id: workflow-ohne-laufende-app
titel: Laufen Workflows und Zeitpläne, wenn AVA geschlossen ist?
fragen:
  - läuft der workflow auch wenn der laptop zu ist
  - workflow nachts ausführen
  - muss ava dafür offen sein
  - zeitplan verpasst was passiert
  - workflow lief nicht obwohl zeitplan
schlagworte: [workflow, zeitplan, geschlossen, beendet, ruhezustand, nachts, server, server-instanz, rund um die uhr, nachholen, verpasst]
aktionen:
  - { art: chat_vorschlag, ziel: "Welche meiner AVAs läuft gerade und wo laufen meine Workflows?", label: "Meine AVAs prüfen" }
  - { art: app_oeffnen, ziel: deine_avas, label: "Deine AVAs öffnen" }
stand: 2026-12-17
---
Workflows, Zeitpläne und Ereignis-Auslöser laufen dort, wo AVA gerade läuft. Ist die Desktop-App beendet oder schläft der Rechner, passiert nichts. Einen versäumten Uhrzeit-Termin hole ich am selben Tag nach, sobald AVA wieder läuft, wenn am Zeitplan „Versäumten Termin am selben Tag nachholen“ an ist; Termine von gestern nicht. Ereignisse, die in der Zeit hätten auslösen sollen, hole ich nicht nach.

Gut zu wissen: Auf dem Mac läuft AVA weiter, wenn du nur das Fenster schließt, erst „Beenden“ stoppt sie. Unter Windows beendet das Schließen des Fensters die App.

Soll etwas rund um die Uhr laufen, ist eine AVA auf einem Server der Weg. Die arbeitet ohne Oberfläche: Workflows legst du dort im Chat an, zum Beispiel über die AVA-App im Browser oder Telegram, und Freigaben erteilst du per Telegram. Welche AVA gerade läuft, siehst du in den Einstellungen unter Konto → Deine AVAs; mit einem Umzug nimmst du deine Workflows mit.
