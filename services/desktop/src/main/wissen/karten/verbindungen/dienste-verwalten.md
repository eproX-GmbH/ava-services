---
id: dienste-verwalten
titel: Verbundene Dienste ansehen, umbenennen oder ersetzen
fragen:
  - welche dienste sind gerade verbunden
  - dienst umbenennen
  - ich habe zweimal compleadly verbunden
  - welches compleadly konto nutzt du
  - dienst auf eine andere adresse umstellen
  - denselben dienst zweimal verbinden
schlagworte: [dienst, dienste, liste, umbenennen, name, adresse, ersetzen, daneben, doppelt, testkonto, gleichnamig, kurzname]
aktionen:
  - { art: chat_vorschlag, ziel: "Zeig mir meine verbundenen Dienste mit Adresse.", label: "Dienste zeigen" }
  - { art: app_oeffnen, ziel: dienst_verbinden, label: "Weitere Dienste öffnen" }
gilt_fuer: [desktop]
stand: 2027-01-01
---
Frag mich einfach „Welche Dienste sind verbunden?“. Ich zeige dir jeden Dienst mit Name und Adresse, ob er erreichbar ist und ob er mir etwas zurückmeldet. So siehst du auch, welches Konto hinter einem Namen steht.

Umbenennen mache ich auf Zuruf: „Nenn CompLeadly 2 in Testkonto um“. Workflows und Rückkanal laufen dabei weiter.

Verbindest du einen Dienst, dessen Name schon vergeben ist, fragt dich die Eingabekarte, was mit dem bisherigen passieren soll:
- Ersetzen: Ich nutze nur noch die neue Adresse. Deine Workflows laufen mit dem neuen Zugang weiter.
- Daneben behalten: Beide bleiben verbunden, der neue bekommt einen eigenen Namen, zum Beispiel „CompLeadly 2“.

Ist es dieselbe Adresse, erneuere ich nur den Zugang. Entfernen geht auch im Chat, da frage ich dich jedes Mal vorher.
