---
id: linkedin-bildanalyse
titel: Bilder in LinkedIn-Beiträgen auswerten lassen (Bildanalyse lokal oder Cloud)
fragen:
  - liest ava auch bilder in linkedin posts
  - linkedin bildanalyse einschalten
  - gehen meine linkedin bilder in die cloud
  - bildanalyse cloud erlauben
  - image analysis linkedin
schlagworte: [linkedin, bildanalyse, bilder, fotos, lokal, cloud, ki-anbieter, datenschutz, vision, modell]
aktionen:
  - { art: app_oeffnen, ziel: linkedin_verbinden, label: "Bildanalyse einstellen" }
  - { art: app_oeffnen, ziel: modell, label: "Modell wählen" }
  - { art: app_oeffnen, ziel: linkedin_bildanalyse, label: "Bildanalyse öffnen" }
gilt_fuer: [desktop]
stand: 2026-12-23
---
Viele LinkedIn-Beiträge stecken die eigentliche Information im Bild, etwa ein Messestand oder ein Teamfoto mit neuer Rolle. Die Bildanalyse wertet solche Bilder mit aus.

Ist der Beobachter an, stellst du sie unter Einstellungen → Verbindungen → LinkedIn im Bereich „Bildanalyse“ ein: „Aus“, „Nur lokales Modell (Standard)“ oder „Lokal + Cloud-Anbieter erlauben“. Bei Cloud frage ich vorher ausdrücklich nach, denn die Bilder gehen dann an deinen KI-Anbieter und verlassen deinen Rechner. „Cloud-Bildanalyse zurücknehmen“ stellt wieder auf lokal.

Wichtig: Das gewählte Modell muss Bilder verstehen. Steht unter „Letzte Läufe und erfasste Daten“, dass Bilder übersprungen wurden, wähle ein Modell mit Bildverständnis oder erlaube die Cloud-Analyse. Falls deine Organisation die Bildanalyse abgeschaltet hat, fehlt der Bereich.
