---
id: workflow-fehler-zeitlimit
titel: Was passiert, wenn ein Workflow-Schritt fehlschlägt oder ein Lauf zu lange dauert
fragen:
  - workflow lauf wurde abgebrochen zeitlimit
  - abgebrochen nutzer zeitlimit oder app beendet
  - was passiert wenn ein schritt im workflow fehlschlägt
  - workflow soll trotz fehler weitermachen
  - fehler workflow einrichten
  - wie lange bleiben workflow läufe gespeichert
schlagworte: [workflow, fehler, fehlschlag, zeitlimit, timeout, abgebrochen, bei fehler, fehler-ausgang, fehler-workflow, weitermachen, aufbewahrung, läufe, historie]
aktionen:
  - { art: app_oeffnen, ziel: workflow_laeufe, label: "Läufe öffnen" }
  - { art: app_oeffnen, ziel: workflows, label: "Workflows öffnen" }
gilt_fuer: [desktop]
stand: 2026-12-05
---
Jeder Lauf hat ein Zeitlimit, im Standard 60 Minuten. Ist es erreicht, endet der Lauf mit „Abgebrochen (Nutzer, Zeitlimit oder App beendet)“; dieselbe Meldung kommt, wenn du ihn selbst stoppst oder AVA beendet wird. Wartet ein Lauf auf deine Freigabe oder passiv auf frisch aufgenommene Firmen, zählt diese Zeit nicht mit. Braucht ein Workflow länger, erhöhe ich dir das Zeitlimit, bis zu 24 Stunden; dafür brauche ich ein Chat-Modell der höchsten Stufe.

Schlägt ein Schritt fehl, entscheidet seine Einstellung „Bei Fehler“ im Editor:
- „Lauf abbrechen“ (Standard): Der Lauf endet mit dem Fehler.
- „Items durchreichen“: Der Lauf geht weiter, als wäre nichts passiert.
- „auf Fehler-Ausgang“: Die betroffenen Einträge laufen über einen eigenen Ausgang weiter, etwa zu einer Benachrichtigung.

Im Reiter „Trigger“ kannst du außerdem einen Fehler-Workflow wählen, der bei jedem Fehler mit den Angaben zum Fehler startet. Welcher Schritt mit welcher Ursache gescheitert ist, sage ich dir gern. Je Workflow bewahre ich die letzten 200 Läufe auf, ältere lösche ich.
