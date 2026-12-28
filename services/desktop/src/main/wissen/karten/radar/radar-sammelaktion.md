---
id: radar-sammelaktion
titel: Viele Radar-Firmen auf einmal importieren oder ignorieren (nach Score, Rechtsform, bekannt)
fragen:
  - alle radar firmen unter 50 punkten ignorieren
  - alle firmen ab 80 punkten im radar importieren
  - viele radar firmen auf einmal ignorieren
  - alle passenden gmbhs aus dem radar aufnehmen
  - ignorierte radar firmen zurückholen
  - ignorieren rückgängig machen
  - radar automatisch nach score importieren oder ignorieren
schlagworte: [radar, sammelaktion, auf einmal, alle, viele, score, punkte, rechtsform, bekannt, ignorieren, importieren, zurücknehmen, rückgängig, zurückholen, aufräumen, regel]
aktionen:
  - { art: chat_vorschlag, ziel: "Ignoriere im Radar alle Firmen unter 50 Punkten.", label: "Niedrige Scores ignorieren" }
  - { art: app_oeffnen, ziel: radar, label: "Radar öffnen" }
gilt_fuer: [alle]
stand: 2026-12-28
---
Sag mir, welche Firmen es sein sollen, etwa „Ignoriere im Radar alle unter 50 Punkten“ oder „Importiere alle GmbHs ab 80 Punkten, die ich noch nicht habe“. Ich zähle erst, nenne dir Beispiele und frage, bevor etwas passiert.

In der Desktop-App geht es unter Firmen → Radar mit dem Knopf „Sammelaktion“ über der Tabelle. Du wählst Ignorieren oder Importieren und grenzt ein: Score von und bis (beide Grenzen gehören dazu), Rechtsform und ob die Firma schon in „Meine Firmen“ steht. Die Zahl der Treffer ändert sich dabei sofort, und jede Firma kannst du einzeln abwählen.

Die Auswahl gilt für alle offenen Firmen im Radar, nicht nur für die gezeigten Zeilen. Firmen ohne Score sind nie dabei, weil ich über sie noch nichts weiß.

Beim Importieren siehst du vorher, wie viele Firmen neu sind und was sie voraussichtlich vom Kontingent verbrauchen. Auf einmal gehen 300 Importe, die besten zuerst; der Rest bleibt offen.

Ignorieren lässt sich zurücknehmen: in den ersten Sekunden mit „Alle zurücknehmen“ in der Leiste unten im Fenster, danach mit „Ignorieren zurücknehmen“, oder du sagst mir „Nimm das Ignorieren zurück“. Das gilt für die zuletzt ignorierten Firmen, bis du AVA beendest. Importe nehme ich so nicht zurück.

Jede Sammelaktion ist einmalig. Eine dauerhafte Regel, die neue Firmen nach Score von selbst importiert oder ignoriert, gibt es im Radar nicht. Die Sammelaktion gibt es ab dem Plan Pro.
