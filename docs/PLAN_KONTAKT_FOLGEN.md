# Plan: Dem Kontakt zur neuen Firma folgen

Stand: 2026-12-04, Entwurf zur Abnahme. Nichts davon ist gebaut.

## 0. Kurzfassung

Wechselt ein bekannter Ansprechpartner den Arbeitgeber, zeigt AVA heute auf die alte Firma.
Vertrieblich zählt meist die neue: Dort sitzt jetzt jemand, den man kennt. Der Plan hat drei
Teile, in dieser Reihenfolge:

1. **Erst sicher sein, dass es ein Abgang ist.** Heute reicht eine abweichende erste Position
   im LinkedIn-Profil. Nebenrollen und eigene Beratungen werden so zu Scheinwechseln.
2. **Den neuen Arbeitgeber greifbar machen.** Gespeichert wird heute nur ein Freitext-Name.
   Für eine Zuordnung braucht es die LinkedIn-Firmenseite, den neuen Titel und daraus Website
   und Ort.
3. **Dem Nutzer genau eine Handlung zeigen:** Anruf bei der neuen Firma, wenn sie schon in
   seiner Liste ist; sonst ein Vorschlag zur Aufnahme, wenn sie zum Idealkundenprofil passt;
   sonst nichts.

## 1. Ausgangslage

Befund Joyce, 2026-12-04, an der Heute-Liste: Der Eintrag „… wechselt von KP2 zu Vistage
Worldwide“ zeigte die alte Firma und als „Firmennummer“ das Handy der gegangenen Person.

Was die Daten zu diesem Fall sagen (KP2 GmbH, zwei Personen: Geschäftsführer und Partner):

- Bei beiden wurde die Zugehörigkeit am 1. Dezember deaktiviert, Grund
  `linkedin_profil_anderer_arbeitgeber`.
- Die Website der Firma führt beide am selben Tag weiter, mit Funktion, Nummer und einem an
  diesem Tag neu gelesenen Beschreibungstext.
- Die genannten neuen Arbeitgeber sind ein Unternehmer-Netzwerk und eine eigene Beratung mit
  dem Nachnamen der Person. Beides sind typische zusätzliche Rollen.

Der Fall ist also sehr wahrscheinlich kein Wechsel. Das ist der wichtigere Fehler: Eine
Liste, die der neuen Firma folgt, wäre hier zweimal falsch abgebogen.

Am 4. Dezember in der Heute-Liste umgesetzt (im Arbeitsbaum, noch nicht ausgeliefert): Ein
reiner Abgang ohne verbleibenden Ansprechpartner ist kein Anruf, und die Nummer der gegangenen
Person gilt nicht als Zentrale (`services/desktop/src/main/heute/auswahl.ts`, `dienst.ts`).
Das verhindert den unsinnigen Eintrag, löst aber weder den Scheinwechsel noch den Weg zur
neuen Firma.

## 2. Was es gibt und was fehlt

### 2.1 Wie das Signal entsteht

- **Einziger Weg, der als Meldung ankommt:** die LinkedIn-Profilprüfung im Producer
  `company-contact` (`src/infrastructure/contact-extraction/linkedin-profil.ts`). Sie liest
  je Kontakt das Profil lokal im Hintergrund-Chrome, bei Anmeldewänden über Apify.
- **Urteil:** `urteil()` (Zeile 187 ff.) meldet „gewechselt“, sobald der Name passt und der
  gelesene Arbeitgeber nicht zur Firma passt. Gelesen wird nur der **erste** Eintrag aus
  `worksFor` (Zeile 106) bzw. die erste aktuelle Apify-Position (Zeile 220).
- **Verbuchen:** `wechselVerbuchen()` im Gateway
  (`services/db-gateway/src/lib/contact-extraction/profil-pruefung.ts`, Zeile 91 ff.) beendet
  die Beschäftigung, deaktiviert den Fakt `employmentCompanyId` und schreibt ein
  `SignalEvent` vom Typ `PERSON_EMPLOYER_CHANGED` an die **alte** Firma.
- **Zum Desktop:** `routes/v1/alerts-neuheiten.ts` macht daraus `employer-changed`;
  `services/desktop/src/main/agent/real-candidate-source.ts` (Zeile 346 ff.) baut den
  Kandidaten, `main/heute/bezug.ts` den Personenbezug mit Richtung „weg“.

### 2.2 Was über den neuen Arbeitgeber bekannt ist

| Angabe | Stand heute |
|---|---|
| Name | Freitext aus dem Profil (`after`) |
| LinkedIn-Firmenseite | wird nicht gelesen (`worksFor.url`) bzw. verworfen (Apify `companyLinkedinUrl`) |
| Neuer Titel | wird gelesen (`titel`), aber nirgends gespeichert |
| Ort, Website, Firmen-ID | nicht vorhanden |

### 2.3 Was über die Person bleibt

- **Firmenübergreifend:** `linkedinUrl`, `fullName`, `identityKey`. Die LinkedIn-Adresse ist
  die Identität über Firmen hinweg (`employee-contact.ts`, `personIdentityKey`).
- **An der alten Firma, weiter aktiv:** `email`, `phone`, `jobTitle`. Nach einem echten
  Wechsel sind das die alte Geschäftsadresse und die alte Nummer. Niemand markiert sie als
  veraltet.

### 2.4 Bausteine, die sich wiederverwenden lassen

| Aufgabe | Baustein | Fundstelle |
|---|---|---|
| Person → Firma über die LinkedIn-Firmenseite | `resolveEngagerCompanies`, `fetchCompanyWebsite`, `fetchCurrentPositions` | `main/linkedin/personen-radar/matching.ts`, `engagement.ts` |
| Name und Ort → Registerfirma in Stufen | `registerTreffer`, `namensVerwandt` | `main/discovery/namensabgleich.ts` |
| Firma bestimmen, notfalls über die Website anlegen, Kontakt anlegen | `leadUebernehmen`, `kontaktAnlegen` | `main/linkedin/leads-uebernahme.ts` |
| Ort aus dem Impressum | `ortAusImpressum` | `main/discovery/ort-impressum.ts` |
| Miniprofil und Urteil gegen das Idealkundenprofil | `crawlSite`, `buildProfile`, `icpUrteil` | `main/discovery/profiler.ts`, `matcher.ts` |
| Firma als Radar-Kandidat einstellen | `POST /v1/discovery/candidates/direct` | `db-gateway/src/routes/v1/discovery.ts` |
| Einzelne Firma aufnehmen | `POST /v1/imports/by-ids` | `db-gateway/src/routes/v1/imports.ts` |
| Entscheidung auf der Heute-Liste | `HeuteEntscheidung` | `main/heute/dienst.ts` |

### 2.5 Was fehlt

- Unterscheidung Wechsel oder zusätzliche Rolle. `rollenwechsel-beleg.ts` prüft nur
  Funktionswechsel (`job-changed`), nicht den Arbeitgeberwechsel.
- Jede Verbindung vom Signal zur neuen Firma. Die Kaskade des Personen-Radars ist nicht
  angebunden.
- Ein Urteil gegen das Idealkundenprofil für eine einzelne Firma, die noch nicht aufgenommen
  ist. Die drei Bausteine existieren, sind aber nirgends so kombiniert.
- Eine Art von Eintrag auf der Heute-Liste, die auf eine andere Firma zeigt als die der
  Meldung.

## 3. Vorschlag

### 3.1 Abgang oder zusätzliche Rolle

Die Profilprüfung liest künftig **alle** aktuellen Positionen und urteilt in drei Klassen:

- **Bestätigt:** Die Firma steht unter den aktuellen Positionen, an welcher Stelle auch
  immer. Stehen weitere daneben, wird das als zusätzliche Rolle festgehalten, nicht als
  Wechsel.
- **Gewechselt:** Die Firma steht nicht mehr unter den aktuellen Positionen **und** es gibt
  keinen frischen Gegenbeleg.
- **Unklar:** Die Firma fehlt im Profil, aber ein Gegenbeleg spricht dagegen. Dann passiert
  nichts: keine Deaktivierung, keine Meldung, erneute Prüfung beim nächsten Lauf.

Gegenbelege, in dieser Reihenfolge:

1. Die Website der Firma führt die Person im selben oder einem späteren Lauf (Fakt aus
   `agent:website` oder `agent:website_people`, `lastSeen` nicht älter als die Prüfung).
2. Das Handelsregister führt die Person weiter als Geschäftsführer oder Vorstand.
3. Der neue Arbeitgeber trägt den Nachnamen der Person oder ist erkennbar ein Verband, ein
   Netzwerk, ein Beirat oder ein Lehrauftrag. Das allein kippt das Urteil nicht, senkt aber
   die Sicherheit.

Wo die öffentliche Profilseite nur eine Position zeigt, bleibt das Urteil ohne Gegenbeleg
„gewechselt“, aber mit geringerer Sicherheit; die Meldung sagt das dann dazu.

### 3.2 Den neuen Arbeitgeber festhalten

Beim Lesen zusätzlich mitnehmen und am Signal speichern:

- die LinkedIn-Firmenseite (`worksFor.url`, Apify `companyLinkedinUrl`),
- den neuen Titel,
- den Ort der Position, wo das Profil ihn nennt.

Das sind Angaben aus einer Quelle, die ohnehin schon gelesen wird; es entstehen keine
zusätzlichen Abrufe.

### 3.3 Die neue Firma zuordnen

Auf dem Rechner des Nutzers, einmal je Wechsel, beim Entstehen der Meldung:

1. **Firmenseite → Website → Domain** (sicher), mit dem Baustein des Personen-Radars. Ein
   Abruf der Firmenseite kostet eine Apify-Einheit; nur wenn 3.2 eine Firmenseite geliefert
   hat.
2. **Name → Suche → Domain** (mittel), nur wenn die Firmenseite fehlt und das beste Ergebnis,
   das kein Verzeichnis ist, auf Platz 1 oder 2 steht.
3. **Domain oder Name und Ort → Stammdaten**: Suche über die Website, dann `registerTreffer`
   mit dem Ort aus dem Impressum.

Ergebnis ist eine von vier Lagen: in „Meine Firmen“, in den Stammdaten, nur als Website
bekannt, nicht zuordenbar. Geraten wird nie; „nicht zuordenbar“ endet ohne Vorschlag.

### 3.4 Passt die neue Firma

Nur für Firmen, die noch nicht in „Meine Firmen“ sind: Miniprofil aus der Website und ein
Urteil gegen das Idealkundenprofil, ohne die Firma aufzunehmen (`crawlSite` → `buildProfile`
→ `icpUrteil`). Das sind ein Website-Abruf und zwei Modell-Aufrufe über das Modell des
Nutzers. Unter der Schwelle für heiße Radar-Treffer (70 Punkte) gibt es keinen Vorschlag.

### 3.5 Was der Nutzer sieht

Je Wechsel höchstens ein Eintrag:

| Lage | Eintrag auf der Heute-Liste |
|---|---|
| Neue Firma ist in „Meine Firmen“ | **Anruf** bei der neuen Firma: Person, neue Funktion, Zentrale der neuen Firma oder LinkedIn-Profil; Anlass „… ist von A zu B gewechselt“. Der Kontakt wird dort angelegt. |
| Neue Firma passt zum Profil, ist aber nicht aufgenommen | **Entscheidung**: „… ist jetzt bei B. B passt zu deinem Profil (… Punkte). Aufnehmen?“ Der Knopf führt zur Aufnahme mit Bestätigung. |
| Neue Firma passt nicht oder ist nicht zuordenbar | nichts; die Meldung bleibt unter Meldungen |
| Zusätzliche Rolle (3.1) | nichts |

Die alte Firma bleibt, wie am 4. Dezember gebaut: ein Anruf nur, wenn dort jemand aus
der Leitung erreichbar ist, mit dem Anlass „Ansprechpartner ist gegangen“.

Für die Rückmeldungen gilt: „Erledigt“ und „Später“ wie bei jedem Eintrag. „Passt nicht“
bietet bei Wechseln „Firma passt nicht“ (neue Firma ruht drei Monate) und „Person
uninteressant“ (dieser Person wird nicht mehr gefolgt).

### 3.6 Wege zur Person

- Alte Geschäftsmail und alte Nummer werden nach einem echten Wechsel als veraltet markiert
  und nirgends mehr als Weg angeboten, auch nicht in der Ansprache.
- Es bleiben das LinkedIn-Profil und die Zentrale der neuen Firma. Eine neue Geschäftsmail
  entsteht erst über die normale Verarbeitung der neuen Firma.

### 3.7 Vertrag und Kosten

- Die Aufnahme einer Firma zählt gegen das Monatskontingent. Sie passiert deshalb nie von
  selbst: Der Vorschlag wartet auf der Heute-Liste, aufgenommen wird erst auf Klick oder auf
  ausdrücklichen Auftrag im Chat. Zu beachten: Deckt die Vollmacht des Chats die Aktion
  („Voll-auto“), fragt `confirmAction` nicht nach (`main/agent/ui-bridge.ts`, Zeile 173). AVA
  darf einen solchen Vorschlag also nie von sich aus ausführen; das muss das Werkzeug
  sicherstellen, nicht der Prompt.
- Zuordnung und Urteil laufen lokal mit dem Modell des Nutzers. Zentral fallen an: höchstens
  eine Apify-Einheit je Wechsel und bei Bedarf eine Suchabfrage.
- Im Free-Plan zählt das Miniprofil gegen das Wochenbudget (30).

## 4. Nebenbefunde aus der Sichtung

Unabhängig vom Vorhaben, jeweils zu prüfen und einzeln zu entscheiden:

1. **Wechsel langjähriger Mitarbeiter werden vermutlich nie gemeldet.** `alerts-neuheiten.ts`
   nimmt den Beginn aus der Beschäftigung an der **alten** Firma (Zeile 364 ff.) und verwirft
   die Meldung, wenn er älter als 180 Tage ist (Zeile 488 f.). Bei einem Arbeitgeberwechsel
   ist der Beginn der alten Stelle aber gerade kein Maß für die Neuigkeit. Derselbe Wert
   landet als „Beginn der Position belegt“ im Text der Meldung.
2. **Ein zweiter Signalweg läuft ins Leere.** `emitEmployerChangeSignal()`
   (`employee-contact.ts`, Zeile 489 ff.) schreibt das Ereignis ohne `companyId`; die
   Neuheiten-Abfrage filtert genau darauf. Diese Wechsel, bei denen die neue Firma sogar als
   Firmen-ID bekannt ist, erreichen den Desktop nie.
3. **`import_companies` verschweigt „ruhend“.** Die Antwort von `/v1/imports/by-ids` nennt
   `ruhend` und `ruhendIds`; das Werkzeug reicht sie nicht ans Modell weiter. Der Chat
   erfährt nicht, dass eine Firma wegen des Kontingents geparkt wurde.
4. **Prüfabstand widersprüchlich beschrieben:** 7 Tage im Producer, „14-Tage-Lauf“ im
   Kommentar des Gateways.

## 5. Stufen

| Stufe | Inhalt | Wo |
|---|---|---|
| K0 | Messen: Wie viele Arbeitgeberwechsel der letzten sechs Wochen haben einen Website-Gegenbeleg, wie viele eine lesbare Firmenseite? Lesend, mit Freigabe für den Datenbankzugriff. | Gateway (nur lesen) |
| K1 | Abgang oder zusätzliche Rolle (3.1), dazu Nebenbefund 1 | Producer `company-contact`, Gateway |
| K2 | Neuen Arbeitgeber festhalten (3.2), alte Wege als veraltet markieren (3.6) | Producer, Gateway |
| K3 | Neue Firma zuordnen (3.3) | Desktop |
| K4 | Anruf bei der neuen Firma, wenn sie in „Meine Firmen“ ist (3.5, erste Zeile) | Desktop, Heute-Liste |
| K5 | Urteil gegen das Profil und Vorschlag zur Aufnahme (3.4, 3.5 zweite Zeile) | Desktop, Heute-Liste |
| K6 | Einstellung „Wechseln folgen“ samt Chat-Werkzeug, Lösungskarten, Morgentext | Desktop |

K1 steht für sich und lohnt sich auch ohne den Rest: Es beseitigt Falschmeldungen. K4 ist
der erste sichtbare Nutzen und braucht K2 und K3.

## 6. Entscheidungen

Empfehlung jeweils zuerst.

1. **Reihenfolge:** erst K0 und K1 (Scheinwechsel abstellen), dann folgen. Alternative:
   gleich mit K2 bis K4 beginnen und Scheinwechsel in Kauf nehmen.
2. **Wem folgen:** allen Kontakten mit Leitungsfunktion. Alternative: nur Personen, mit
   denen es belegten Kontakt gab (erledigter Anruf, Mail, Buying Center, CRM); das ist
   treffsicherer, zeigt anfangs aber fast nichts.
3. **Neue Firma nicht in „Meine Firmen“:** Vorschlag nur bei mindestens 70 Punkten.
   Alternative: immer zeigen und den Nutzer entscheiden lassen.
4. **Weg der Aufnahme:** eigene Entscheidung auf der Heute-Liste mit Aufnahme per
   Bestätigung. Alternative: als Radar-Kandidat mit neuer Quelle einstellen; das nutzt den
   vorhandenen Weg, braucht aber eine Erweiterung der erlaubten Quellen und kann
   Auslandsfirmen heute nicht korrekt führen (Direkt-Kandidaten gelten als DE).
5. **Ausland:** vorerst nur Firmen in den Ländern, die die Stammdaten kennen; sonst nur über
   die Website. Alternative: Ausland zunächst ganz auslassen.
6. **Unklare Fälle (3.1):** nichts melden. Alternative: als Hinweis unter Meldungen zeigen
   („hat eine weitere Rolle bei …“).
7. **Nebenbefunde 1 bis 3:** 1 zusammen mit K1 beheben, 2 und 3 getrennt und vorab.

## 7. Risiken

- **Falsche Zuordnung der neuen Firma.** Gleichnamige Firmen sind häufig. Deshalb gilt die
  Firmenseite als sicherer Weg und der Name allein nur mit Ort.
- **Personenbezug.** Einer Person über Arbeitgeber hinweg zu folgen, ist eine eigene
  Verarbeitung personenbezogener Daten. Vor K4 gehört das in die Datenschutzhinweise und in
  den Auftragsverarbeitungsvertrag; die Einstellung aus K6 muss es abschaltbar machen.
- **Öffentliche Profilseite zeigt wenig.** Ohne Anmeldung nennt LinkedIn oft nur eine
  Position. Dann trägt allein der Gegenbeleg von der Website; ohne ihn bleibt Unsicherheit.
- **Kosten.** Je Wechsel höchstens eine Apify-Einheit und zwei Modell-Aufrufe. Bei wenigen
  Wechseln je Woche unkritisch; K0 liefert die Zahl.
- **Zu viele Einträge.** Seit die Heute-Liste keine Obergrenze mehr hat, zählt jede neue Art
  doppelt. Deshalb die Schwelle in 3.4 und die Beschränkung auf Leitungsfunktionen.

## 8. Stand

- 2026-12-04: Plan vorgelegt nach Sichtung von Producer, Gateway und Desktop.
- 2026-12-04, **K0 gemessen** (Kontakt-Datenbank, schreibgeschützt, nur Zählungen, letzte
  sechs Wochen):
  - **17 Arbeitgeberwechsel** aus der Profilprüfung (17 Personen, 12 Firmen), alle lokal
    gelesen; 10 davon in der Woche ab dem 30. November.
  - **Gegenbeleg:** Bei 8 von 17 führte die Website der Firma die Person am selben Tag oder
    später noch. 9 standen nie auf der Website. Bei 2 ist die Zugehörigkeit inzwischen wieder
    aktiv (Hin und Her zwischen Website und Profil).
  - **Zeitregel (Nebenbefund 1) bestätigt:** Bei 10 von 17 lag der Beginn der alten Stelle
    mehr als 180 Tage zurück; diese Wechsel wurden nie gemeldet. Bei den übrigen 7 war der
    Beginn unbekannt.
  - **Nebenbefund 2 bestätigt:** 63 Ereignisse des zweiten Signalwegs (61 Personen) ohne
    Firmenbezug, also nie zugestellt.
  - **Neu aufgefallen:** Von 2.087 Profilprüfungen endeten 1.912 an der Anmeldewand
    („gesperrt“), 115 bestätigt, 43 nicht gefunden, 17 gewechselt. Die Prüfung liest also nur
    rund jedes zwölfte Profil. Unter den lesbaren galten 13 Prozent als gewechselt; das ist
    für sechs Wochen unplausibel viel und passt zum Befund der Scheinwechsel.
  - **Nicht messbar:** ob eine Firmenseite lesbar gewesen wäre (wird nicht gespeichert), und
    ob der neue Arbeitgeber den Nachnamen trägt (Nachnamen sind nicht verlässlich gefüllt).
- 2026-12-04, **K1 gebaut**, nicht committet, nicht ausgeliefert:
  - **Producer** (`company-contact`, `linkedin-profil.ts`): liest alle aktuellen Arbeitgeber
    (alle Einträge in `worksFor`, dazu Meta-Text und Seitentitel; beim Datendienst alle
    aktuellen Positionen). Steht die Firma an irgendeiner Stelle darunter, ist die Person
    bestätigt; der Titel wird nur übernommen, wenn die Firma die erste Position ist (sonst
    entstünde ein falscher Funktionswechsel). Die übrigen Arbeitgeber gehen als
    `weitereArbeitgeber` mit.
  - **Gateway** (`profil-pruefung.ts`, `contact-extraction-apply.ts`): Vor dem Verbuchen
    prüft `websiteGegenbeleg()`, ob die Website die Person in den letzten 14 Tagen an der
    Firma geführt hat. Dann wird der Wechsel als „unklar“ vermerkt: keine Deaktivierung,
    keine Meldung, erneute Prüfung beim nächsten Lauf. Die Statistik zählt „unklar“ mit.
  - **Zeitregel** (`alerts-neuheiten.ts`, `wechsel-zeitbezug.ts`): Beim Arbeitgeberwechsel
    zählt der Beginn der alten Stelle nicht mehr; es entscheidet allein der beobachtete
    Übergang. Die Meldung schreibt nicht länger „Position belegt seit …“ über die alte Stelle.
  - **Nicht gebaut aus 3.1:** der Gegenbeleg über das Handelsregister und die geringere
    Sicherheit bei verdächtigen Arbeitgebernamen.
  - **Offen, neu:** Führt eine Website eine Person weiter, obwohl sie wirklich gegangen ist
    (veraltete Team-Seite), bleibt der Wechsel dauerhaft „unklar“. Vorschlag: nach zwei
    Monaten ununterbrochen „unklar“ doch melden, mit dem Hinweis auf den Widerspruch.
  - **Bestand:** Früher zu Unrecht deaktivierte Zugehörigkeiten werden nicht nachträglich
    berichtigt; der nächste Website-Lauf aktiviert sie wieder.
- Offen: die Entscheidungen 1 bis 7 (Entscheidung 1 ist mit K0 und K1 gefallen), K2 bis K6.
