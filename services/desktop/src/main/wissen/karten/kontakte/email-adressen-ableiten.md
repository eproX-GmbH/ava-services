---
id: email-adressen-ableiten
titel: Wie AVA fehlende E-Mail-Adressen bildet und prüft
fragen:
  - woher kommt die email adresse
  - kannst du die email von herrn x herausfinden
  - email adressen ableiten
  - wie prüfst du ob eine mail adresse existiert
  - schickt ava dabei mails raus
  - welches email muster hat die firma
  - wie gehst du mit sonderzeichen im namen um
schlagworte: [email, e-mail-adressen, ableitung, adressmuster, muster, smtp, mail-server, verifizierung, verifizierungsrate, rcpt to, zuordnung, umschrift, sonderzeichen, akzent, ausländische namen]
aktionen:
  - { art: chat_vorschlag, ziel: "Welches E-Mail-Muster erkennst du bei dieser Firma?", label: "Muster ansehen" }
  - { art: chat_vorschlag, ziel: "Zeig mir die Einstellungen der E-Mail-Ableitung.", label: "Einstellungen zeigen" }
gilt_fuer: [alle]
stand: 2026-12-23
---
Fehlt einem Kontakt die E-Mail-Adresse, leite ich sie aus dem Muster der Firma ab, etwa vorname.nachname@firma.de. Das Muster lerne ich aus bekannten persönlichen Adressen derselben Firma. Firmenadressen mit Namen wie pdettlev@ ordne ich der passenden Person zu. Funktionsadressen wie info@ nehme ich nie als persönliche Adresse und lerne aus ihnen kein Muster. Namen mit Buchstaben wie ł, ø, é oder ñ schreibe ich so um, wie es in Adressen üblich ist: Łukasz wird lukasz, Søren wird soren oder soeren. Das Ableiten passiert direkt nach dem Kontaktlauf jeder Firma.

Jede gebildete Adresse frage ich einzeln beim Mail-Server der Firma ab, ohne eine E-Mail zu senden. Danach ist sie bestätigt, wahrscheinlich, ungeprüft oder abgelehnt. Eine bestätigte Adresse verwende ich ohne Vorbehalt, auch als Empfänger in Mail-Entwürfen. Eine eingehende Antwort bestätigt eine Adresse ebenfalls, eine Unzustellbarkeitsmeldung entfernt sie wieder. Für eine Firma zeige ich dir auf Wunsch vorab, welches Muster ich erkenne und welche Adressen ich bilden würde.

Das läuft von selbst, einzustellen gibt es dafür nichts. Brauchst du es doch anders, sag es mir hier im Chat: Ich kann die Ableitung ausschalten, Firmenadressen nicht mehr Personen zuordnen, ungeprüfte Adressen ausblenden oder die Zahl der Anfragen je Stunde ändern. Standard sind 300; mehr ist schneller, belastet aber fremde Mail-Server stärker.
