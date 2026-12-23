---
id: email-status-verstehen
titel: Was bestätigt, wahrscheinlich, ungeprüft und abgelehnt bei E-Mail-Adressen heißt
fragen:
  - was heißt verifiziert bei der email
  - ist die email adresse sicher
  - wie belastbar ist die adresse
  - was bedeutet catch all
  - warum steht oder neben der email
  - die adresse wurde abgelehnt was heißt das
  - stimmt die abgeleitete adresse
  - ist eine abgeleitete adresse nur geraten
schlagworte: [bestätigt, wahrscheinlich, ungeprüft, abgelehnt, verifiziert, unbestätigt, unverifiziert, offen, catch-all, email status, abgeleitet, belastbar, schreibweisen, baseline]
aktionen:
  - { art: chat_vorschlag, ziel: "Wie belastbar ist die E-Mail-Adresse dieses Kontakts?", label: "Adresse prüfen" }
  - { art: chat_vorschlag, ziel: "Blende ungeprüfte E-Mail-Adressen aus.", label: "Ungeprüfte ausblenden" }
gilt_fuer: [alle]
stand: 2026-12-23
---
Jede E-Mail-Adresse eines Kontakts hat bei mir einen von vier Ständen:

- bestätigt: Der Mail-Server hat bestätigt, dass es sie gibt, es kam eine Antwort von ihr, du hast sie mir genannt, oder ich habe sie gefunden, etwa auf der Website der Firma oder bei LinkedIn. Diese Adressen verwende ich ohne Vorbehalt, auch als Empfänger in Mail-Entwürfen. Abgeleitete und geprüfte Adressen tragen an der Personenkarte das grüne Zeichen „verifiziert“, mit Prüfdatum im Hinweis.
- wahrscheinlich: Die Adresse folgt dem belegten Muster der Firma, der Mail-Server nimmt aber jede Adresse an (Catch-all) und kann sie deshalb nicht einzeln bestätigen. Ich verwende sie und sage dazu, woher sie stammt.
- ungeprüft: Die Adresse folgt dem Muster der Firma, die Prüfung war in deinem Netz nicht möglich oder blieb ohne Antwort. Brauchst du sie für eine Mail, prüfe ich sie vorher noch einmal. An der Personenkarte stehen daneben mit „oder …“ weitere übliche Schreibweisen.
- abgelehnt: Der Mail-Server kennt die Adresse nicht. Ich verwende sie nicht.

„Abgeleitet“ beschreibt, wie eine Adresse entstanden ist, nicht wie sicher sie ist. Eine abgeleitete Adresse, die der Mail-Server bestätigt hat, ist belegt und nicht geraten.

Ungeprüfte und abgelehnte Adressen speichere ich, solange du sie nicht ausblendest; sag mir dafür „Blende ungeprüfte E-Mail-Adressen aus“. Was für eine Adresse genau gilt, steht im Herkunftsnachweis der Person, oder frag mich. Kennst du die richtige Adresse, sag sie mir, dann ersetze ich die abgeleitete.
