---
id: rueckkanal-einrichten
titel: Rückkanal einrichten, damit ein Dienst sich bei AVA meldet
fragen:
  - richte den rückkanal ein
  - webhook für einen dienst einrichten
  - kann sich der dienst bei dir melden wenn etwas passiert
  - kommen die rückmeldungen an
  - rückkanal prüfen
  - wo trage ich die webhook adresse ein
schlagworte: [rückkanal, webhook, empfangsadresse, ereignisse, rückmeldung, meldungen, probe, einrichten, prüfen, dienst, benachrichtigung]
aktionen:
  - { art: chat_vorschlag, ziel: "Richte den Rückkanal für meinen verbundenen Dienst ein.", label: "Rückkanal einrichten" }
  - { art: app_oeffnen, ziel: dienst_verbinden, label: "Weitere Dienste öffnen" }
gilt_fuer: [desktop]
stand: 2027-01-01
---
Sag „Richte den Rückkanal für CompLeadly ein“ und bestätige einmal. Ich lege eine eigene Empfangsadresse an, trage sie direkt beim Dienst ein und prüfe mit einer Probe, ob etwas ankommt. Danach meldet sich der Dienst bei mir, sobald dort etwas passiert.

Das geht bei jedem verbundenen Dienst, der über seine Schnittstelle Webhooks anlegen lässt. Ist der Rückkanal schon eingetragen, prüfe ich ihn nur; „Prüf den Rückkanal“ reicht dafür.

Bietet der Dienst das nicht an, geht es von Hand: Unter Einstellungen → Verbindungen → Weitere Dienste klickst du an der Karte des Dienstes bei „Rückkanal“ auf „Adresse anlegen“ und „Kopieren“ und trägst sie beim Dienst als Webhook ein. Die Adresse ist geheim, schick sie bitte nicht als Nachricht. Ich zeige sie dir deshalb auch nicht im Chat.
