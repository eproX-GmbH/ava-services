---
id: workflow-laeufe-pruefen
titel: Sehen, was ein Workflow-Lauf gemacht hat und warum er fehlschlug
fragen:
  - ist mein workflow gelaufen
  - warum ist der workflow fehlgeschlagen
  - workflow historie ansehen
  - alle läufe der letzten 7 tage
  - welche personen hat der workflow diese woche übergeben
  - lauf wiederholen
  - welche firmen hat der workflow nicht geschafft
  - was heißt firmen nicht vollständig
  - laufenden workflow abbrechen
  - workflow runs log
schlagworte: [workflow, lauf, läufe, historie, protokoll, fehler, fehlgeschlagen, wiederholen, abbrechen, status, ergebnis, runs, nicht vollständig, offene firmen, gescheitert]
aktionen:
  - { art: chat_vorschlag, ziel: "Wie sind meine Workflows zuletzt gelaufen?", label: "Letzte Läufe zeigen" }
  - { art: app_oeffnen, ziel: workflows, label: "Workflows öffnen" }
  - { art: app_oeffnen, ziel: workflow_laeufe, label: "Läufe öffnen" }
stand: 2027-01-01
---
Ich kann dir sagen, wann ein Workflow zuletzt lief, wie es ausging und an welchem Schritt es gehakt hat. Frag einfach. Ist ein Lauf ohne Fehler durchgelaufen, aber es kam zum Beispiel keine Mail, liegt das meist an einem Schritt, der alle Einträge aussortiert hat. Die Zusammenfassung des Laufs nennt diesen Schritt. Sollte ein Lauf eine feste Zahl Firmen übernehmen und es wurden weniger, steht statt „erfolgreich“ zum Beispiel „2 von 20 übernommen“ und dahinter, woran es lag.

Sind am Ende nicht alle Firmen fertig aufbereitet, steht das vorn im Ergebnis und in der Meldung, zum Beispiel „2 Firmen nicht vollständig“, mit Namen und fehlendem Schritt. Im Lauf siehst du zu jeder dieser Firmen den Grund und ob ich es von selbst noch einmal versuche; ein Klick auf den Namen öffnet die Firma.

Auch einen ganzen Zeitraum gehe ich mit dir durch, zum Beispiel „Zeig mir alle Läufe der letzten 7 Tage“ oder „Wen haben meine Workflows vom 1. bis 5. Dezember auf die Heute-Liste gesetzt?“. Zu jeder Person nenne ich Firma, Zeitpunkt und Lauf, ob sie neu, aufgefrischt oder übersprungen war, und wie es heute um sie steht. Aufbewahrt werden je Workflow die letzten 200 Läufe.

Selbst nachsehen: Unter Vorgänge → Workflows → „Alle Läufe“ filterst du nach Status (erfolgreich, Fehler, läuft, wartet auf Vorgang, wartet auf Freigabe, abgebrochen), nach Workflow und Zeitraum. Im Editor zeigt der Reiter „Läufe“ jeden Lauf mit Firma, Dauer und dem Ergebnis je Schritt, inklusive Eingabe, Ausgabe und befüllter Platzhalter. Solange ein Lauf läuft, steht oben im Editor „Abbrechen“; einen Lauf abbrechen kann ich dir auch im Chat. Bei einem beendeten Lauf startet „Lauf wiederholen“ denselben Lauf mit denselben Eingaben neu. Wurde der Workflow inzwischen geändert, siehst du beim alten Lauf den damaligen Stand.

Nach jedem beendeten Lauf bekommst du eine Meldung, Fehler ebenfalls. Wird dir das zu viel, schalte ich die Meldung je Lauf für diesen Workflow ab; dafür brauche ich ein Chat-Modell der höchsten Stufe.
