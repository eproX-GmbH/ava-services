# Plan: Gezielte Recherche nach einer einzelnen Person

Stand 01.12.2026: erste Fassung gebaut (Joyce: „so fixen, wie du meinst“; Entscheidungen wie
empfohlen). Anlass: PM-2026-0061 (Patrick Dettlev, 28.11.2026).

Gebaut: Werkzeug `person_recherche` (immer geladen), Logik in
`services/desktop/src/main/agent/person-recherche.ts` (Abfragen, Bewertung „Name UND Firma“,
Einordnung eindeutig / mehrdeutig / nicht gefunden; ohne KI-Urteil, nach festen Regeln),
Gateway-Route `POST /v1/companies/{id}/contacts/person` (Anlage auch ohne LinkedIn-Profil, Beleg
Pflicht, Quelle `agent:person_recherche`), Prompt-Regel, Lösungskarte `person-gezielt-suchen`.
E1: Anlage mit Bestätigung. E2: höchstens vier Abfragen, kein zweiter Durchgang. E3: Fund nur von
der Firmenwebsite zählt, mit der Seite als Beleg. E4: keine Durchwahl aus Suchtreffern.
Offen: Erreichbarkeit im selben Lauf (heute weist das Werkzeug auf `email_muster_vorschau` und
`email_adresse_pruefen` hin; nur eine im Treffer veröffentlichte Adresse kommt direkt mit),
Quellenliste am Kontakt, App im Browser.

## 1. Anlass

Patrick suchte Jörg Baumann bei der Zimmer GmbH in Rheinau. Die gezielte LinkedIn-Suche fand
kein eindeutiges Profil; als Ausweg startete AVA die Ansprechpartner-Recherche der ganzen
Firma neu. Die dauerte Minuten, kostete Abrufe und scheiterte an einer Drosselung des
Suchdienstes (PM-2026-0060). Gewünscht ist ein direkter Weg: eine Person anhand von Name und
Firma finden, prüfen, als Kontakt anlegen und erreichbar machen.

## 2. Was es heute gibt

| Schritt des Wunsches | Heute | Lücke |
|---|---|---|
| Im Web und auf LinkedIn nach Name und Firma suchen | `contact_linkedin_lookup`: eine Suche `site:linkedin.com/in "Name" "Firma"` | Keine Websuche außerhalb von LinkedIn (Team-Seite, Presse, XING, Impressum); nur der Registername, nicht der Rufname oder die Domain |
| Identität und Firmenzugehörigkeit prüfen, bei Mehrdeutigkeit Auswahl | Abgleich Name gegen Profil-Kürzel; mehrere Treffer kommen als Auswahl zurück | Die Firma im Treffer wird nicht geprüft; ein Namensvetter bei einer anderen Firma gilt als plausibel |
| Fund mit Rolle, Profil und Quellen als Kontakt anlegen, ohne Dubletten | Route `contacts/linkedin-url` legt die Person an (Dubletten über das Profil); seit 30.11. mit Rolle | Nur mit LinkedIn-Profil; ein Fund von der Website ohne Profil lässt sich nicht anlegen; keine Liste der Quellen |
| E-Mail und Durchwahl recherchieren, sonst ableiten und prüfen | `email_muster_vorschau`, `email_adresse_pruefen`, `person_email_setzen`; Status „bestätigt / wahrscheinlich / ungeprüft / abgelehnt“ | Läuft nicht von selbst nach der Anlage; keine gezielte Suche nach einer veröffentlichten Adresse oder Durchwahl der Person |

Die Bausteine sind also da, aber einzeln. Das Modell muss sie in der richtigen Reihenfolge
aufrufen, und beim ersten Fehlschlag greift es zum großen Hebel.

## 3. Vorschlag

Ein Werkzeug `person_recherche` (companyId, Name, optional Rolle und Profil), das den Ablauf in
einem Aufruf erledigt und als Hintergrundaufgabe sichtbar ist:

1. **Suchen:** drei bis vier gezielte Abfragen (LinkedIn, XING, Website der Firma über deren
   Domain, freie Websuche mit Rufname der Firma). Höchstens fünf Abfragen je Person.
2. **Prüfen:** Ein Treffer zählt nur, wenn Name UND Firma belegt sind (Firmenname, Domain oder
   Firmenseite im Treffer). Ein KI-Urteil ordnet die Treffer; genau einer → weiter, mehrere →
   Auswahl im Chat, keiner → ehrlich „nicht gefunden“ mit den geprüften Stellen.
3. **Anlegen:** Person als Kontakt an der Firma, mit Rolle, Profil und allen Fundstellen;
   vorhandene Person wird ergänzt statt doppelt angelegt. Wie heute mit Bestätigung, außer der
   Nutzer hat die Anlage erlaubt.
4. **Erreichbarkeit:** veröffentlichte Adresse oder Durchwahl aus den Fundstellen übernehmen;
   sonst Adresse aus dem belegten Muster der Firma ableiten und beim Mail-Server prüfen. Die
   drei Fälle bleiben getrennt (veröffentlicht, bestätigt, abgeleitet); ein Catch-all ist
   keine Bestätigung. Kein Versand.

Dazu eine Regel im Prompt: Fragt der Nutzer nach EINER Person, nie die Recherche der ganzen
Firma starten.

## 4. Stufen

| Stufe | Inhalt | Aufwand |
|---|---|---|
| PR1 | Werkzeug mit Suchen und Prüfen (Gateway-Route, Tests mit gespeicherten Treffern), Auswahl im Chat | 1,5 Tage |
| PR2 | Anlegen auch ohne LinkedIn-Profil, Quellenliste am Kontakt | 1 Tag |
| PR3 | Erreichbarkeit im selben Lauf (Adresse, Durchwahl, Ableitung, Prüfung) | 1 Tag |
| PR4 | Prompt-Regel, Lösungskarte, Prüfsatz; App im Browser | 0,5 Tage |

## 5. Entscheidungen

- **E1 Bestätigung:** Anlage mit Rückfrage wie heute (Empfehlung) oder ohne, wenn genau ein
  belegter Treffer vorliegt?
- **E2 Umfang:** bis zu fünf Suchabfragen je Person. Reicht das, oder soll bei
  „nicht gefunden“ ein zweiter, breiterer Durchgang folgen?
- **E3 Ohne Profil:** Darf ein Fund nur von der Firmenwebsite (ohne LinkedIn oder XING) als
  Kontakt angelegt werden? Empfehlung: ja, mit der Seite als Beleg.
- **E4 Durchwahl:** nur übernehmen, wenn sie an der Person steht (Empfehlung), nie die Zentrale
  als Durchwahl ausgeben.
