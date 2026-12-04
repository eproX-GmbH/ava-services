---
id: workflow-lauf-stoppen
titel: Einen laufenden Workflow stoppen
fragen:
  - laufenden workflow stoppen
  - workflow hängt und hört nicht auf
  - stell den workflow jetzt aus
  - workflow pausiert aber läuft trotzdem weiter
  - workflow gelöscht aber der rechner arbeitet weiter
  - welche workflow läufe sind gerade unterwegs
schlagworte: [workflow, lauf, läufe, stoppen, abbrechen, anhalten, ausschalten, hängt, dauerschleife, wartet, unterwegs, rechner heiß, lüfter, verarbeitung, pausieren]
aktionen:
  - { art: chat_vorschlag, ziel: "Welche Workflow-Läufe sind gerade unterwegs? Brich sie ab.", label: "Läufe abbrechen" }
  - { art: chat_vorschlag, ziel: "Pausiere die Verarbeitung auf diesem Rechner.", label: "Verarbeitung pausieren" }
  - { art: app_oeffnen, ziel: workflow_laeufe, label: "Alle Läufe öffnen" }
stand: 2026-12-04
---
Sag mir „stopp den Workflow“ oder „brich die Läufe ab“. Ich zeige dir, was gerade unterwegs ist, frage kurz nach und breche es ab. Das geht mit jedem Chat-Modell.

Drei Dinge werden leicht verwechselt:

- **Pausieren** (Schalter „aktiv“ oder „pausiere den Workflow“) verhindert nur neue Starts. Läufe, die schon unterwegs sind, laufen weiter, auch solche, die auf Firmendaten warten.
- **Lauf abbrechen** beendet einen Lauf sofort. Schritte, die schon ausgeführt wurden, bleiben bestehen: Eine verschickte Mail ist verschickt, aufgenommene Firmen bleiben in deiner Liste.
- **Verarbeitung pausieren** hält die Aufbereitung der Firmen auf deinem Rechner an. Sie läuft unabhängig vom Workflow: Hat ein Lauf Firmen aufgenommen, arbeitet der Rechner an ihnen weiter, auch wenn der Workflow abgebrochen oder gelöscht ist. Wird der Rechner heiß oder laut, ist das fast immer diese Verarbeitung.

Selbst nachsehen: Unter Vorgänge → Workflows → „Alle Läufe“ steht jeder Lauf mit Status, im Editor gibt es im Reiter „Läufe“ den Knopf „Lauf abbrechen“. Die Verarbeitung pausierst du oben in „Meine Firmen“ oder in den Vorgängen.
