---
id: rechner-ausgelastet
titel: Die Verarbeitung pausieren, wenn der Rechner ausgelastet ist oder am Akku hängt
fragen:
  - ava macht meinen rechner langsam
  - verarbeitung anhalten
  - lüfter läuft ständig wegen ava
  - akku leer durch ava
  - hintergrundverarbeitung pausieren
  - lüfter läuft obwohl ava beendet ist
  - ava prozess läuft nach dem beenden weiter
schlagworte: [pausieren, pause, anhalten, last, cpu, lüfter, langsam, akku, batterie, netzbetrieb, verarbeitung, fortsetzen, stammdaten mitpflegen, heiß, warm, laptop]
aktionen:
  - { art: app_oeffnen, ziel: aufgaben, label: "Vorgänge öffnen" }
gilt_fuer: [desktop]
stand: 2026-12-18
---
AVA bereitet deine Firmen auf deinem Rechner auf, mit einem eigenen Browser im Hintergrund und, wenn du eines nutzt, einem lokalen KI-Modell. Nach einem großen Import kann das den Rechner eine Weile fordern.

Brauchst du die volle Leistung, pausierst du die Verarbeitung: Auf den Seiten Vorgänge und Meine Firmen gibt es oben den Knopf „Verarbeitung pausieren“. Ein Schritt, der gerade läuft, wird noch fertig, danach ruht alles, auch neue Importe starten nicht. Mit demselben Knopf setzt du fort. Die Pause gilt nur für diesen Rechner und bleibt nach einem Neustart erhalten. Du kannst es mir auch im Chat sagen, zum Beispiel „pausiere die Verarbeitung“ oder „mein Rechner läuft heiß, halt das an“; ich frage kurz nach und schalte um. Läuft dabei ein Workflow, breche ich auf Wunsch auch dessen Läufe ab.

Hast du „Stammdaten mitpflegen“ eingeschaltet, kannst du dort einstellen, dass das nur im Netzbetrieb läuft und im Akkubetrieb pausiert. Läuft ein lokales Modell, entlastet ein Anbieter in der Cloud den Rechner spürbar.

Läuft der Lüfter weiter, obwohl AVA beendet ist? Ältere Versionen konnten nach dem Beenden oder einem Update einen Hintergrunddienst zurücklassen, der einen Prozessorkern voll auslastete; in der Aktivitätsanzeige oder im Task-Manager steht er als „AVA“. Heute beendet sich jeder Dienst selbst, sobald AVA nicht mehr läuft. Findest du nach dem Beenden noch einen Prozess „AVA“, beende ihn dort ruhig sofort.
