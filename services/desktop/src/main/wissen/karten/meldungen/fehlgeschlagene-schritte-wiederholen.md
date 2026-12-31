---
id: fehlgeschlagene-schritte-wiederholen
titel: AVA wiederholt fehlgeschlagene Verarbeitungsschritte von selbst
fragen:
  - wiederholt ava fehlgeschlagene schritte
  - automatisch erneut versuchen ausschalten
  - verarbeitung ist fehlgeschlagen was nun
  - auto retry
  - ava versucht es immer wieder
schlagworte: [wiederholen, erneut versuchen, fehlgeschlagen, auto-retry, verarbeitung, schritt, automatisch, fehler, neustart]
aktionen:
  - { art: app_oeffnen, ziel: aufgaben, label: "Laufende Aufgaben öffnen" }
gilt_fuer: [desktop]
stand: 2026-12-31
---
Schlägt ein Verarbeitungsschritt einer Firma fehl, zum Beispiel weil eine Website gerade nicht erreichbar war, versuche ich es von selbst erneut. Dafür schaue ich alle 10 Minuten nach fehlgeschlagenen Schritten und starte sie neu. Aufgeben tue ich erst, wenn ein Schritt mindestens fünfmal gescheitert ist und der erste Fehler mehr als 24 Stunden zurückliegt, damit nichts endlos in einer Schleife hängt.

Das läuft immer, einen Schalter dafür gibt es nicht. Was gerade läuft oder gescheitert ist, siehst du bei den laufenden Aufgaben.

Workflows warten auf diese Wiederholungen, statt vorher Erfolg zu melden. Und meldet eine Aufgabe im Chat Firmen mit Fehler, sage ich dazu, wie viele davon nur vorläufig sind.

Einzelne Schritte einer Firma kann ich dir auch gezielt im Chat neu starten, sag mir einfach, um welche Firma es geht.
