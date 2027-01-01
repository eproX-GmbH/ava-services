---
id: verarbeitung-haengt
titel: Eine Firma wird nicht fertig verarbeitet
fragen:
  - firma hängt in der verarbeitung
  - import wird nicht fertig
  - warum fehlen noch daten zu der firma
  - verarbeitung steht seit stunden
  - schritt fehlgeschlagen was tun
  - firma neu verarbeiten
  - registerabruf gescheitert versucht ava es noch mal
  - wie oft versucht ava einen fehlgeschlagenen schritt
schlagworte: [verarbeitung, hängt, steht, import, vorgang, fehlgeschlagen, neu verarbeiten, wiederholen, retry, schritt, pausiert, register, fehlt, halb, halb aufbereitet, unvollständig, nicht fertig, nicht bearbeitet, bearbeitet, gefunden aber, nicht aufbereitet]
aktionen:
  - { art: chat_vorschlag, ziel: "Prüf, warum meine Firma nicht fertig verarbeitet wird, und stoß fehlende Schritte neu an.", label: "Verarbeitung prüfen" }
  - { art: app_oeffnen, ziel: aufgaben, label: "Vorgänge öffnen" }
  - { art: app_oeffnen, ziel: dienste_rechner, label: "Dienste prüfen" }
stand: 2027-01-01
---
Sag mir, um welche Firma oder welchen Import es geht. Ich sehe nach, welche Schritte fertig sind, welche fehlen oder fehlgeschlagen sind, und stoße die fehlenden direkt neu an. Du musst dafür nichts einstellen.

Häufige Gründe, die du selbst prüfen kannst:
- Die Verarbeitung ist pausiert. Auf den Seiten Vorgänge und Meine Firmen steht dann auf dem Knopf „Pausiert“; ein Klick setzt sie fort.
- AVA war beendet oder der Rechner schlief. Die Verarbeitung läuft auf deinem Rechner und macht nach dem Start weiter.
- Ein Register ist gerade nicht erreichbar. Dann steht oben in der App ein Hinweis, und die betroffenen Schritte warten, bis es wieder antwortet.
- Das Register hat bei einer einzelnen Firma nichts Lesbares geliefert. Das wiederhole ich von selbst, erst nach wenigen Minuten, dann in immer größeren Abständen und mindestens einen Tag lang. Höre ich danach auf, steht das mit Grund am Schritt, und du kannst ihn neu starten.
- Ein Dienst auf diesem Rechner hat einen Fehler, zu sehen unter Einstellungen → Erweitert → Dienste auf diesem Rechner.

Hängt es danach immer noch, melde das Problem; die Protokolle gehen automatisch mit.
