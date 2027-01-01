---
id: compleadly-rueckmeldungen
titel: Rückmeldungen aus CompLeadly in AVA bekommen (Lead hat geantwortet)
fragen:
  - sagst du mir wenn ein lead in compleadly antwortet
  - compleadly webhook einrichten
  - rückkanal für compleadly
  - hat jemand auf meine linkedin nachricht geantwortet
  - compleadly antworten als notiz nach close
  - läuft meine strecke weiter wenn compleadly eine antwort meldet
  - trag die compleadly ereignisse beim lead nach
  - ereignis wurde keinem lead zugeordnet
  - compleadly konto gemeinsam im team nutzen
  - ereignis steht doppelt beim lead
  - wer bekommt die meldung wenn ein lead antwortet
schlagworte: [compleadly, rückkanal, webhook, ereignisse, lead hat geantwortet, kontaktanfrage angenommen, benachrichtigung, close, notiz, aufgabe, premium, strecke, antworttext, nachtragen, zuordnen, prüfung, team, doppelt, gemeinsames konto]
aktionen:
  - { art: chat_vorschlag, ziel: "Was hat CompLeadly zuletzt an AVA gemeldet?", label: "Letzte Ereignisse zeigen" }
  - { art: chat_vorschlag, ziel: "Richte den Rückkanal für CompLeadly ein.", label: "Rückkanal einrichten" }
gilt_fuer: [desktop]
stand: 2027-01-01
---
CompLeadly kann mir melden, was in deinen Sequenzen passiert: Kontaktanfrage gesendet oder angenommen, Nachricht gesendet, Lead hat geantwortet. Dafür richtest du einmal den Rückkanal ein.

Sag „Richte den Rückkanal für CompLeadly ein“ und bestätige einmal. Ich lege die Empfangsadresse an, trage sie direkt in CompLeadly ein und prüfe mit einer Probe, ob etwas ankommt. Webhooks gibt es bei CompLeadly ab dem Premium-Tarif.

Von Hand geht es auch: Unter Einstellungen → Verbindungen → Weitere Dienste an der Karte von CompLeadly „Adresse anlegen“ und „Kopieren“, dann in CompLeadly unter Einstellungen → Webhooks eintragen.

Danach schaue ich alle drei Minuten nach neuen Ereignissen und melde sie dir als Benachrichtigung, etwa „CompLeadly: Lead hat geantwortet“ mit Name, Firma und dem Text der Antwort, sofern CompLeadly ihn mitschickt. Ich ordne das Ereignis über Name, Firma und LinkedIn-Profil zu.

Gehört die Person zu einer deiner Kontaktstrecken, halte ich das Ereignis dort fest: Eine gesendete oder angenommene Anfrage hakt den Schritt ab, ohne dich zu stören. Eine Antwort ordne ich ein; bei Interesse hält die Strecke an und du bekommst eine Meldung mit dem Wortlaut. Das klappt auch, wenn die Person im Bestand bei einer anderen Firma steht als der Lead: Dann zählen Name und Firma aus CompLeadly. Bin ich mir bei der Person nicht sicher, ändere ich nichts und lege dir das Ereignis zur Prüfung vor. Sag dann zum Beispiel „Trag die CompLeadly-Ereignisse bei Erika Beispiel nach“: Ich zeige dir, was ich wo eintrage, und halte es nach deiner Bestätigung in der Strecke fest. Dabei wird nichts versendet, und nichts steht doppelt da. Mit der Workflow-Vorlage „CompLeadly-Rückmeldung als Notiz in Close“ schreibe ich daraus eine Notiz an den Lead in Close, bei einer Antwort zusätzlich eine Aufgabe zum Nachfassen.

Nutzt ihr im Team dasselbe CompLeadly-Konto, kann trotzdem jedes Mitglied seinen Rückkanal einrichten. Ein Ereignis zählt beim Lead nur einmal: Hat das zuständige Mitglied einen eigenen Rückkanal, hält dessen AVA es fest und benachrichtigt es. Ohne eigenen Rückkanal übernimmt das die AVA eines anderen Mitglieds, das den Lead bearbeiten darf; die zuständige Person sieht es dann in der Strecke, bekommt aber keine Benachrichtigung.

Ohne Rückkanal frage ich den Stand bei Bedarf direkt in CompLeadly ab.
