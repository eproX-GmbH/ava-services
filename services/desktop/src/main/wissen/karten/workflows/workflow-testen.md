---
id: workflow-testen
titel: Einen Workflow gefahrlos testen (Trockenlauf)
fragen:
  - workflow testen ohne dass etwas passiert
  - was ist ein trockenlauf
  - dry run workflow
  - nur bis zu einem schritt testen
  - workflow ausprobieren mit einer firma
  - workflow bricht am abbrechen schritt ab obwohl der zweig nicht dran ist
schlagworte: [workflow, test, testen, trockenlauf, dry run, vorschau, pin, ausgabe pinnen, bis hierhin testen, kosten]
aktionen:
  - { art: chat_vorschlag, ziel: "Mach einen Trockenlauf meines Workflows mit einer meiner Firmen.", label: "Trockenlauf starten" }
  - { art: app_oeffnen, ziel: workflows, label: "Workflows öffnen" }
stand: 2026-12-13
---
Beim Trockenlauf laufen alle lesenden Schritte echt, schreibende Schritte wie CRM-Einträge, Mails oder Importe zeige ich nur als Vorschau. Es wird also nichts verändert. Sag mir einfach „mach einen Trockenlauf mit Firma X“, dann zeige ich dir das Ergebnis je Schritt und welche Platzhalter ich wie gefüllt habe.

Nimmt ein Workflow Firmen auf und wartet dann auf ihre Verarbeitung, testet der Trockenlauf auch den Teil danach: Weil die Aufnahme nur vorgeschaut wird, laufen die folgenden Schritte mit bis zu zwei schon verarbeiteten Firmen aus deiner Liste als Stellvertreter. So siehst du vorab, was der Workflow aus einer fertigen Firma macht, bis hin zur Vorschau der Mail. Der echte Lauf arbeitet mit den Firmen, die er selbst aufnimmt. Hast du noch keine fertig verarbeitete Firma, endet der Test am Warten-Schritt, und ich sage dir, dass der Rest ungetestet ist.

In der App geht es über den Knopf „Trockenlauf“ auf der Workflow-Karte. Im Editor klickst du einen Schritt an und wählst „Bis hierhin testen“, dann läuft der Test nur bis einschließlich dieses Schritts. Mit „Ausgabe pinnen“ merkst du dir das Ergebnis eines Schritts, und spätere Tests nutzen es, statt den Schritt erneut auszuführen. Das spart Zeit und Kosten.

Schritte auf einem Zweig, auf dem nichts ankommt, etwa „Abbrechen“ hinter einer Bedingung, ein langes Warten oder ein Unter-Workflow, werden übersprungen; der Lauf geht normal zu Ende. Setzt ein Workflow Personen auf deine Heute-Liste, zeigt der Trockenlauf je Eintrag, ob er neu wäre, aufgefrischt oder übersprungen würde, und legt nichts an.

Oben im Editor steht eine grobe Kostenübersicht je Lauf. Passt alles, startest du mit „Jetzt ausführen“ den echten Lauf; vorher frage ich noch einmal nach.
