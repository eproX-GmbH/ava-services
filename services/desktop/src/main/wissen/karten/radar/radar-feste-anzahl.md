---
id: radar-feste-anzahl
titel: Genau eine bestimmte Anzahl Firmen aus dem Radar übernehmen
fragen:
  - übernimm die besten 5 firmen aus dem radar
  - nimm jeden morgen genau zehn neue firmen aus dem radar
  - warum hat der workflow weniger firmen importiert als eingestellt
  - workflow soll genau 5 firmen verarbeiten es kommen aber nur 3
  - jeden tag 10 gmbhs aus dem radar aufnehmen
  - workflow läuft durch übernimmt aber keine firma aus dem radar
  - warum steht am lauf 0 von 20 übernommen
schlagworte: [radar, anzahl, genau, die besten, weniger firmen, zu wenige, fünf firmen, zehn firmen, täglich, workflow, import, nachrücken, vorrat]
aktionen:
  - { art: chat_vorschlag, ziel: "Übernimm die besten 5 Firmen aus dem Radar.", label: "Die besten 5 übernehmen" }
  - { art: app_oeffnen, ziel: radar, label: "Radar öffnen" }
gilt_fuer: [alle]
stand: 2026-12-30
---
Nenn mir eine Anzahl, etwa „Übernimm die besten 5 aus dem Radar“ oder „jeden Morgen 10 GmbHs ab 80 Punkten“. Dann kommen genau so viele neue Firmen dazu, im Chat wie im Workflow. Ohne Angabe nehme ich Treffer ab 70 Punkten und die Rechtsformen aus deinem Idealkundenprofil; auf einmal gehen bis zu 200 Firmen.

Ich gleiche die Treffer zuerst mit dem Handelsregister ab, die besten zuerst. Ergibt ein Treffer keine eindeutige Firma, ist er doppelt oder steht die Firma schon in „Meine Firmen“, rückt der nächstbeste nach. Danach nenne ich dir je ausgelassenem Treffer den Grund. Hat der Radar nicht genug passende, nehme ich die, die es gibt, und sage dir, woran der Rest scheiterte. Am Workflow-Lauf steht dann zum Beispiel „2 von 20 übernommen“ statt „erfolgreich“, dahinter der Grund.

Treffer ohne eindeutige Firma bleiben im Radar offen, bis du entscheidest. Bei den nächsten Läufen wähle ich sie nicht noch einmal aus, damit sie keine Plätze belegen. Sie zählen auch nicht mehr zum Ziel des Radars: Er sucht weiter, bis genug andere da sind. Willst du sie trotzdem, klick im Radar bei der Firma auf „Importieren“ und wähl die richtige aus.

Bringt ein älterer Workflow weniger Firmen als eingestellt, wählt er noch einzelne Treffer aus statt einer Anzahl. Sag mir dann: „Stell den Workflow auf eine feste Anzahl um.“ Dafür brauche ich ein Chat-Modell der höchsten Stufe.
