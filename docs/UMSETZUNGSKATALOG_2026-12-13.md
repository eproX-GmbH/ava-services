# Umsetzungskatalog 2026-12-13: Befunde Patrick zu v0.1.1006 (Workflows)

Quelle: vier Sprachnachrichten von Patrick (13.12., lokal transkribiert) und seine
Meldungen PM-2026-0068 / PM-2026-0069 (13.12., über den Chat). Anlass: Workflow
„GGF-Akquise: Radar bis Heute“ (wf_421c6867-7af), Trockenläufe ex_7e1b779e-6cb und
ex_04e8b774-59a. Alles unten ist am Code geprüft (Stand main b56aa340); was nur an
echten Daten zu belegen ist, steht unter „Daten prüfen“.

## Stand der Umsetzung (13.12. mittags: Kandidat v0.1.1007)

Lokal gegen die Produktivsysteme geprüft (Radar, Workflows, Einstellungen, Verflechtungen einer
GmbH und einer KG, ohne Fehler). Commits: ava-services `db76174e` (im Commit-Text sind die
Nummern vertauscht: Firmenabgleich ist hier B3, Gesellschafterliste B1) und `6a73ba3f`
(v0.1.1007), master-data `34cc82a` (auf `main`, noch nicht ausgerollt, Produktion weiter v135),
structured-content `dc3e988`.

Protokolle aus PM-2026-0068/0069 ausgewertet (Patricks letzte 16 Firmen): 4 Firmen ohne
Registereintrag, davon 3 zu Unrecht (Schomaker: Ort abgekürzt; Löseke & Marx: langer Name bei
Google; Polypack: Verwaltungs-GmbH daneben); 4 ohne Website (alle Läufe vom 3./4.12., danach
gesperrt); 8 von 12 Registerfirmen ohne Gesellschafterliste (3 KG, 5 GmbH still gescheitert).
Neu dazu **B9**: 58 von 120 Mini-Profil-Warnungen in drei Tagen waren Formfehler des Modells
(zu viele Stichworte, leere Branche); das Profil fiel ganz weg, die Firma bekam keinen Score.

| Nr. | Umgesetzt | Offen |
|---|---|---|
| B1 | HRA-Text, jeder Abbruch schreibt FEHLER mit Grund, LISTE wird nicht mehr überschrieben, Neuversuch + Portalbudget, Nachholung im Gateway (eigener Zweck `nachholung`, ohne Kontingent), „Jetzt lesen“ | Komplementär-GmbH (Punkt 2) |
| B2 | Name für die Radar-Vorgabe aus den Stammdaten, Radar-Eintrag merkt sich die Registerfirma beim Import, kein Frische-Stempel ohne Website, Modell-Fehler und „Radar kennt die Website“ laufen über die automatische Wiederholung | Begründungstext im Website-Producer (Submodul `website/` hat fremde Stände) |
| B3 | Zentrale Zuordnung `POST /v1/companies/zuordnen` (Stammdaten-Suche wie im Suchfeld + Stufen), genutzt von Radar-/Workflow-Import, Lead-Übernahme, Radar-Scan, Listenimport (`from-list`) und als Schranke vor jeder Firma ohne Register | Altbestand falscher WEB_-Firmen umhängen (schreibt in Prod) |
| B4 | Werkzeug `heute_vormerken`, Schalter „vorgemerkt“ in den Heute-Einstellungen | – |
| B5 | `stop`, `wait` (Minuten) und `subworkflow` ohne Eingabe übersprungen | – |
| B6 | `bereitsInAva` = in „Meine Firmen“, neu `registerZugeordnet`; Vorlage, Beispiele, `nurNeue`, Startliste umgestellt, Hinweis beim Speichern | – |
| B7 | Rangliste über alle offenen Kandidaten bis 5.000, Ausgabe bis 1.000 | – |
| B8 | – | Secrets im master-data-Repo (Joyce) |
| B9 | Mini-Profil-Schema tolerant (kürzen statt verwerfen) | – |

Ausrollen: master-data von Hand **vor** der Gateway-Freigabe (neue Route für die Nachholung,
Zweck `nachholung`, Schutz des LISTE-Stands); Gateway, Desktop und structured-content über
einen Kandidaten.

## Kurzfassung

Die Befunde verstärken sich gegenseitig, die Ursachen sind aber getrennt behebbar:

| Nr. | Befund | Ursache in einem Satz | Aufwand |
|---|---|---|---|
| B1 | Gesellschafterliste fehlt bei ~50 % | HRA-Firmen bekommen nie eine (gibt es dort nicht, Text verspricht es trotzdem); bei HRB enden Fehler still ohne Vermerk | mittel |
| B2 | Website „nicht gefunden“, obwohl Radar sie kennt | Radar-Domain erreicht den Website-Schritt nur über Registerzuordnung oder einen meist leeren Namens-Cache; ein Fehlversuch sperrt 7 Tage | mittel |
| B3 | Fälschlich „ohne Registereintrag“ | Alle Namensstufen verlangen „am Ort“, der Ort kommt aus Google Places statt vom Registersitz; danach entsteht sofort eine WEB_-Firma | mittel |
| B4 | Kandidaten nicht auf die Heute-Liste | Kein Workflow-Schritt kann Einträge anlegen (PM-2026-0068) | klein bis mittel |
| B5 | Abbruch auf inaktivem Zweig | Schritt „Abbrechen“ wirft auch ohne Eingaben | klein |
| B6 | `bereitsInAva`-Filter falsch | Feld heißt „im Register zugeordnet“, gemeint und benutzt als „in meiner Liste“ | klein |
| B7 | Radar-Abruf gekappt | Rangliste nur aus den 500 zuletzt geänderten Kandidaten, Ausgabe max. 200 | klein |
| B8 | master-data-Deploy aus GitHub rot | Secrets fehlen seit September | klein (Joyce) |

Der wichtigste Zusammenhang: Der Workflow filtert Radar-Treffer mit
`bereitsInAva === false` (B6). Damit wählt er genau die Firmen, die das Radar keiner
Registerfirma zuordnen konnte. Für diese scheitert beim Import dieselbe
Ortslogik noch einmal (B3), sie werden WEB_-Firmen, und ihre Radar-Domain erreicht
den Website-Schritt nicht (B2). Ohne Website gibt es keine Kontakte, ohne Kontakte
und Gesellschafter (B1) keine GGF für die Heute-Liste (B4). B6 und B3 zuerst zu
beheben, hebt die Ausbeute am stärksten.

## B1 „Noch keine Gesellschafterliste gelesen“ bei rund der Hälfte (Sprachnachricht 1)

**Befund:** Bei etwa 50 % der verarbeiteten Firmen steht unter Verflechtungen „Noch
keine Gesellschafterliste gelesen. Sie wird beim nächsten Registerlauf der Firma
geholt.“

**Ursache, im Code belegt:** Der Text erscheint, wenn es zur Firma gar keinen
`ShareholderListCheck` gibt (`renderer/…/VerflechtungenTab.tsx:544`). Zwei Gruppen
landen dort:
1. **Alle HRA-Firmen (KG, GmbH & Co. KG, OHG, e. K.), dauerhaft.** Der Producer liest
   die Liste nur bei `registerType` HRB (`structured-content/…/compute-worker.ts:528`
   und `:755`). Personengesellschaften haben auch keine Gesellschafterliste, sie
   bekommen aber nie einen Check. Der Reiter erscheint trotzdem für `_HR[AB]_`
   (`routes/CompanyDetail.tsx:594`), und der Text verspricht einen Lauf, der nie
   etwas holt. Im Bestand sind rund 26 % der Registerfirmen HRA; unter
   Mittelstands-Zielfirmen dürften es wegen der GmbH & Co. KG eher 25–35 % sein
   (Vermutung, an Daten prüfen).
2. **HRB-Firmen mit stillem Abbruch.** Fehler im Webdriver (Zeitgrenze, Baumknoten
   fehlt, Download blieb aus), im Lese-Modell (nicht abgefangen, z. B. Ratenlimit;
   mehrseitige Scans eventuell über der 8-MB-Grenze des LLM-Proxys) oder beim
   Speichern (master-data 400/500 wird geschluckt) schreiben keinen Check, nur eine
   Logzeile. Einen Neuversuch gibt es nur für die SI-Suche. Die Liste kostet etwa
   6 Portalabfragen und hat keine eigene Bremse, nur einen Zähler (Vermutung:
   Stapel-Importe überschreiten die Portalgrenze, dann Zeitüberschreitungen).

**„Beim nächsten Registerlauf“** stimmt für HRA nie. Für HRB ohne Check ja, aber der
nächste Lauf kommt erst mit der Auffrischung (Takt 30 Tage, gedeckelt je Stunde, nur
bei laufender App) oder per Hand.

**Nebenbefund:** Eine spätere unsichere Lesung überschreibt einen früheren
LISTE-Stand (`master-data/…/shareholdings-repository.ts` ~362) und blendet die alte,
gültige Liste aus.

**Bezug zum Workflow:** Patricks GGF-Suche über „direkte und indirekte Beteiligungen
inkl. Holdings“ hängt an diesen Listen. Bei der GmbH & Co. KG sitzen die
geschäftsführenden Gesellschafter in der Komplementär-GmbH.

**Umsetzung:**
1. **HRA ehrlich anzeigen:** eigener Text („Personengesellschaft: Im Register gibt es
   keine Gesellschafterliste. Gesellschafter stehen im Registerauszug.“), keinen
   Check abwarten. Lösungskarte `firmen/gesellschafter` mit Prüfsatz und Vektoren.
2. **GmbH & Co. KG:** Komplementär-GmbH aus den Registerdaten erkennen, verlinken
   und deren Gesellschafterliste lesen (Verflechtungs-Lauf um eine Ebene). Damit
   findet `company_shareholders`/`company_network` die GGF auch hier.
   Kommanditisten aus dem Registerauszug übernehmen, falls dort lesbar (Vermutung,
   am XML prüfen).
3. **Jeder Abbruch schreibt einen Check** mit Ergebnis FEHLER und Grund (Modell,
   Portal, Download, LLM, Speichern). Vorher `standSetzen` so ändern, dass ein
   LISTE-Stand erhalten bleibt (neue Spalten `letzterVersuchAt`, `letzterFehler`;
   Migration in master-data).
4. **Neuversuch und Bremse:** `gesellschafterliste()` in `mitNeuversuch`, vorher Platz
   im Portal-Stundenbudget prüfen (6 Abfragen). Ohne Platz FEHLER
   „Portal-Stundenbudget“ schreiben und später nachholen.
5. **Nachholung:** Gateway-Takt stößt HRB-Firmen aus dem Bestand ohne Check oder mit
   FEHLER älter als 6 h über `kurzwegAnstossen` an, statt 30 Tage zu warten (gleiche
   Vorprüfungs-Logik wie die Kontaktstrecke, zählt nicht als aktive Firma).
6. **HRB-Text mit Grund** aus dem Check und Knopf „Jetzt lesen“ (erzwungener
   Registerneustart), dazu ein Chat-Werkzeug (Self-Service-Regel).
7. Kleinkram: doppelter Hinweis bei 404 (Zeilen 507 und 544), irreführender Grund
   „innerhalb der Sperre“ in `G/lib/verflechtungen.ts` ~370.

**Daten prüfen (nur lesend):** master-data, Firmen aus Vorgängen der letzten 30 Tage
nach `registerType` und `ShareholderListCheck.ergebnis` (inkl. „kein Check“).
Gateway, `EntityProgress` von structured-content nach Fehlertext. Das trennt
„strukturell HRA“ von „stiller HRB-Abbruch“.

## B2 „Keine Unternehmenswebseite gefunden“, obwohl das Radar sie kennt (Sprachnachricht 2)

**Befund:** Drei Firmen ohne Website. Bei zweien ist das falsch: Google mit Name und
Ort findet sie sofort, und die Firmen standen mit Miniprofil und Scoring in der
Radar-Liste, also kannte AVA die Domain. Ohne Website laufen Kontakte und alles
Weitere nicht.

**Ursache, im Code belegt:** Der Fix vom 03.12. (PM-2026-0064, `G/lib/radar-website.ts`)
reicht die Radar-Domain nur in zwei Fällen als Vorgabe an den Website-Producer
(Submodul `website/`):
1. **über die Registerzuordnung des Radar-Treffers** (`masterCompanyId = companyId`).
   Die wird nur beim Scan gesetzt, bei exaktem Namen plus Ort (siehe B3), und beim
   Import nicht nachgetragen;
2. **über den gleichen normierten Namen**. Den Namen holt das Gateway aus dem
   `CompanyNameCache` (`G/routes/v1/companies.ts` ~473). Der füllt sich nur als
   Nebeneffekt der Firmen-Matrix (`G/lib/company-names.ts`: „Kaltstart-Lücke“).
   Bei frisch importierten Firmen fehlt er meist, dann fällt der Weg aus. Umlaute
   werden dort nicht gefaltet („Jäger“ ≠ „Jaeger“).

Die Radar-Übernahme und der Workflow-Import (`main/discovery/decide.ts`) kennen in
den Stufen „Kernname“/„ähnlich“ die Registerfirma bereits, geben an `from-list` aber
nur Name und Ort weiter und speichern die Entscheidung ohne companyId. Genau diese
Firmen haben laut Definition einen abweichenden Namen, also greift keiner der beiden
Wege. Die Lead-Übernahme kennt die Domain auch und gibt sie nicht weiter.

Verstärkend:
- **Frische-Sperre ohne Ergebnis:** Auch ein Lauf ohne gefundene Website schreibt den
  Frische-Stempel (`G/lib/persist-bus.ts` ~537). Die Firma ist dann 7 Tage gesperrt,
  `retry_stage`, Heartbeat und Auffrischung halten sich daran. Der Producer
  überspringt in der Zeit auch eine inzwischen gesetzte Vorgabe
  (`website/…/compute-worker.ts` ~324).
- **KI-Fehler als „keine Website“:** Ist das lokale Modell nicht erreichbar oder
  ausgelastet, speichert das Urteil „keine Zuordnung“ (`website/…/website-judge.ts`
  ~206), mit derselben 7-Tage-Sperre.
- **Strenges Urteil:** „anderer Ort → keine Zuordnung“. Der Ort kommt aus dem
  Register und weicht oft vom Ort auf der Website ab (Vermutung, an Urteilen prüfen).
- **Verschluckte Fehler:** Die zweite Suche ohne Rechtsform schluckt Fehler, z. B. 429
  (`website/…/valueserp-utils.ts` ~175). Ein Fehler beim Lesen der Gateway-Vorgabe
  wird still zu „keine Vorgabe“ (`compute-worker.ts` ~372).

**Umsetzung:**
1. **Zuordnung beim Import mitgeben:** `discoveryId` je Zeile an `from-list` und
   `by-ids` (Muster wie beim CRM-Import, `G/routes/v1/imports.ts` ~620). Das
   Gateway setzt dann `DiscoveredCompany.masterCompanyId`, wenn leer. Dateien:
   `decide.ts`, `leads-uebernahme.ts`, `imports.ts`. Das schließt auch B3/5.
2. **Namen nicht aus dem Cache:** Der Producer gibt den Registernamen als `?name=`
   mit, oder das Gateway liest master-data. Normierung wie `kernWoerter`
   (Umlautfaltung). Unsichere Namenstreffer gehen nur als zusätzlicher Kandidat an
   das KI-Urteil, nicht als Vorgabe.
3. **Kein Frische-Stempel ohne URL** für die Website-Stufe. KI-Fehler werfen
   (Neuversuch), statt „keine Zuordnung“ zu speichern. Liegt eine Vorgabe vor, die
   Frische-Sperre nicht anwenden.
4. **Sichtbarkeit:** Begründung „Website aus dem Firmenradar“ statt „Vom Nutzer
   festgelegte Website“. Fehler beim Lesen der Vorgabe protokollieren.
5. **Altbestand:** Website-Stufe für Firmen mit „Keine Unternehmenswebseite gefunden“
   in den letzten 30 Tagen, für die das Radar eine Domain kennt, nach dem Fix
   einmal neu anstoßen (auf Nutzerrechnern; vorher mit Patrick abstimmen, er wollte
   am 03.12. keinen Neustart von uns).

**Daten prüfen (nur lesend):** Gateway, `EntityProgress` mit
`errorMessage = 'Keine Unternehmenswebseite gefunden'` (14 Tage) gegen
`WebsiteJudgment.reasoning`, `CompanyNameCache`, `DiscoveredCompany.masterCompanyId`
und `ContentFreshness`. Das zeigt je Fall, welcher Weg fehlte und ob ein KI-Fehler
dahintersteckt.

## B3 Firmen fälschlich „ohne Registereintrag“ (Sprachnachricht 3)

**Befund:** Firmen werden als „ohne Registereintrag“ gekennzeichnet, obwohl die
Stammdaten-Suche den exakt gleichen Namen als ersten Treffer zeigt (bei einer von
mehreren Firmen stimmte es). Patrick schätzt 20–30 % verschenkte Ausbeute.

**Ursache, im Code belegt:**
- Das Etikett hängt allein an `registerType === "WEB"`
  (`renderer/…/RegisterStatusBadge.tsx:91`); solche Firmen legt
  `POST /v1/companies/web` an (`G/routes/v1/companies.ts` ~852).
- Radar-, Workflow- und Startlisten-Importe laufen über `main/discovery/decide.ts`:
  1. exakter Abgleich Name **und** Ort, nur ohne Groß-/Kleinschreibung (Trockenlauf
     `from-list`, `isFuzzy: false`);
  2. danach `registerTreffer` (`main/discovery/namensabgleich.ts:84`), das **nur
     Kandidaten am Ort** betrachtet (`ortPasst`: gleich oder Präfix);
  3. sonst sofort eine WEB_-Firma über die Domain (`decide.ts` ~157), mit dem
     Hinweis „nicht im Register gefunden“.
- Der Ort stammt aus Google Places bzw. OpenStreetMap (Betriebsstätte, Postort,
  Ortsteil), nicht vom Registersitz. Liegt der Sitz im Nachbarort oder heißt der Ort
  anders geschrieben („Frankfurt a. M.“), scheitern alle Stufen.
- Die Stammdaten-Suche im UI hat dagegen keinen Ortsbezug (`fuzzySearch`, nur Name,
  `match_phrase^8`). Daher steht dort der exakte Name oben.
- Die Radar-Zuordnung beim Scan (`masterCompanyId`, `G/routes/v1/discovery.ts`
  `resolveMasterIds`) kennt ebenfalls nur exakten Namen plus exakten Ort. Sie läuft
  ohne Land und wird danach nie nachgetragen. `decide.ts` wertet eine vorhandene
  `masterCompanyId` gar nicht aus.
- Mit dem Filter aus B6 wählt der Workflow genau diese gescheiterten Fälle aus.
- Gleiches Muster bei der Lead-Übernahme (`main/linkedin/…/leads-uebernahme.ts`
  ~89–118: Ort-Pflicht; ein Suchfehler zählt als „nicht gefunden“, dann WEB_).
- `firma_finden` im Chat: Die Registersuche davor steht nur im Prompt, der Code
  erzwingt sie nicht.

**Umsetzung:**
1. Neue Stufe „exakter Name, anderer Ort“ hinter den Stufen am Ort, in
   `namensabgleich.ts` (Desktop **und** master-data-Kopie). Automatisch nur, wenn
   - der volle Name inklusive Rechtsform gleich ist,
   - es im Land genau **eine** aktive Registerfirma dieses Namens gibt (eigene
     Zählabfrage, nicht die Top 5),
   - und ein Beleg dazukommt: gleiche PLZ-Leitregion bzw. Places-Koordinate unter
     ca. 50 km vom Sitz, oder Website-Treffer, oder Registernummer im Impressum.

   Mehrere Namensgleiche: zur Auswahl stellen (`auswahlNoetig`), keine WEB_-Firma.
2. `ortPasst` toleranter: „a.“/„am“, „St.“/„Sankt“, Klammerzusätze, Ortsteile.
3. `decide.ts`: vorhandene `masterCompanyId` direkt per `/v1/imports/by-ids`
   übernehmen. Vor dem Anlegen einer WEB_-Firma
   `/v1/companies/search?q=…&website=…` fragen.
4. Zentrale Schranke in `POST /v1/companies/web`: Website-Konflikt über
   `firmenMitWebsite` (nicht nur `CompanyProfile.url`) und Namensprüfung. Hat eine
   registerpflichtige Rechtsform (GmbH, AG, KG, UG, e. K.) keinen Registertreffer,
   gibt es eine Rückfrage statt einer WEB_-Firma. Das deckt alle Wege ab (Radar,
   Lead, Chat).
5. Radar-Scan: `resolveMasterIds` mit Land und derselben Stufenlogik.
   `masterCompanyId` nach einem erfolgreichen Import nachtragen.
6. Lead-Übernahme: Suchfehler nicht als „nicht gefunden“ werten.
7. Altbestand: falsch angelegte WEB_-Firmen auf die Registerfirma umhängen
   (Trockenlauf-Liste → Registerfirma je Nutzer per by-ids aufnehmen → Domain als
   Website-Vorgabe → Verweise auf Leads, Kontakte, Notizen, CRM, Strecke, Buying
   Center umschreiben → WEB_-Firma schließen). **Schreibt in Prod, nur nach
   Freigabe.**

**Daten prüfen (nur lesend):** WEB_-Firmen mit gleichnamiger Registerfirma im selben
Land (master-data, `GermanCompany` `registerType = 'WEB'` gegen Registerzeilen per
`lower(name)`, Sequenzscan, **kein Index bauen**). Dazu importierte Radar-Kandidaten
ohne `masterCompanyId` (Gateway, `DiscoveredCompany` + `DiscoveryDecision`). Daraus
ergibt sich die echte Quote statt der Schätzung.

## B4 Workflow-Ergebnis als einzelne Einträge auf die Heute-Liste (PM-2026-0068)

**Befund:** AVA sagte beim Bau des Workflows, sie könne qualifizierte Personen nicht
auf die Heute-Liste stellen, und bot nur eine Sammelfreigabe an. Gewünscht: je
Person ein eigener, einzeln abhakbarer Eintrag mit Firma und LinkedIn-Profil, ohne
Freigabe dazwischen, auch mehrere Personen je Firma.

**Geprüft, stimmt:** Kein Workflow-Schritt kann etwas auf die Heute-Liste legen.
- Die Liste entsteht nur aus Meldungen (Art `anruf`, `main/heute/dienst.ts`) und
  aus wartenden Entscheidungen (`freigabe`, `lead`, `radar`); die Kontaktstrecke
  hängt sich als `freigabe` an (`main/kontaktstrecke/heute.ts`).
- Workflow-Schritte sind Werkzeuge plus Logik-Schritte (`main/workflows/catalog.ts`).
  Das einzige Heute-Werkzeug mit Wirkung, `heute_rueckmeldung`, hakt nur ab.
- Die Sammelfreigabe (`human`) erscheint gebündelt als ein `freigabe`-Eintrag; das
  ist die Zwischenlösung, die Patrick bekommen hat.

**Umsetzung (allgemein, nicht nur für diesen Workflow):**
1. Neues Werkzeug `heute_vormerken` (Wirkungsklasse additiv, in Workflows erlaubt,
   im Chat mit Bestätigung): je Item ein Eintrag der Art `anruf` mit Firma
   (companyId Pflicht), Person (personId oder Name + Rolle), Kanal (LinkedIn-URL,
   Telefon, Mail, sonst Zentrale aus den Firmendaten), Anlass als ein Satz,
   Quelle = Name des Workflows mit Link auf den Lauf, optional `faelligAb` und
   Ablauf (Standard 14 Tage).
2. Speicher: dieselben `GespeicherterEintrag`-Zeilen wie heute, mit neuer
   `signalArt` „vorgemerkt“ und einem künstlichen `sourceRef`
   (`workflow:<workflowId>:<companyId>:<personId|name>`). Damit entfällt jede
   Änderung an der Web-App, die die Liste ebenfalls zeigt; Abhaken, Später und
   „Passt nicht“ funktionieren wie bei jedem Anruf.
3. Doppelte vermeiden: ein offener Eintrag je Person und Firma; ein erneuter Lauf
   frischt ihn auf, statt einen zweiten anzulegen. Erledigte bzw. abgelehnte
   Einträge legt derselbe Workflow 90 Tage nicht neu an (wie „Firma passt nicht“).
4. Rang: eigene Stärke für „vorgemerkt“, standardmäßig unter frischen Signalen,
   über Radar-Treffern; abschaltbar über `HeuteEinstellungen.arten`.
5. Beschreibung für AVA (`workflow_draft`, Seele) und Lösungskarte: „Auf die
   Heute-Liste“ heißt `heute_vormerken`, nicht Sammelfreigabe.
6. Test: Workflow mit zwei Personen je Firma, Trockenlauf zeigt die Einträge nur
   in der Vorschau, Echtlauf legt sie an, Abhaken einer Person lässt die andere
   stehen.

## B5 „Abbrechen“ auf einem inaktiven Zweig bricht den Lauf ab (PM-2026-0069, Punkt 3)

**Befund:** Trockenlauf ex_7e1b779e-6cb scheiterte nach 23 Schritten am Schritt
„Kein Teilimport“ mit 0 Eingaben, obwohl der Zweig nicht dran war. Patrick hat den
Schritt deshalb in Version 2 abgeschaltet; die Meldung bei echter Unterdeckung fehlt
jetzt.

**Ursache, im Code belegt:** Schritte ohne Eingaben „laufen“ leer, damit Merges
nicht hängen (`main/workflows/runner.ts` ~547). Werkzeug- und KI-Schritte springen
dann über `ohneEingabe()` heraus, Freigaben über `items.length === 0`. Der Schritt
`stop` wirft dagegen immer (`runner.ts` ~997). Jeder `stop` hinter einem
`if`/`switch`/`filter` bricht damit auch dann ab, wenn kein Item dort ankommt.

**Umsetzung:**
1. `stop` nur mit mindestens einem Eingabe-Item auslösen, sonst „übersprungen“ mit
   Hinweis (wie `ohneEingabe`). Gleiches für die übrigen Logik-Schritte prüfen
   (`wait` mit Minuten, `subworkflow`).
2. Regressionstest: `if` mit leerem Falsch-Zweig auf `stop`, Lauf endet „Erfolg“;
   echter Unterdeckungsfall bricht mit der Meldung ab.
3. Danach Patrick: „Kein Teilimport“ in seinem Workflow wieder einschalten und
   beide Nachsuch-Pfade im Trockenlauf testen (seine offene Liste, Punkt 5).

## B6 `bereitsInAva` bedeutet etwas anderes, als alle annehmen (PM-2026-0069, Punkt 5)

**Befund:** Der Filter `bereitsInAva === false` schließt auch zentrale Treffer aus,
die nicht in Patricks Firmenliste stehen.

**Ursache, im Code belegt:** `bereitsInAva = masterCompanyId !== null`
(`main/discovery/list.ts:105`), also „das Radar hat den Treffer einer Registerfirma
zugeordnet“. Gemeint ist er überall als „schon in meiner Liste“:
- Vorlage „Radar-Firmen importieren …“ (`main/workflows/templates.ts:73`),
- Beispiel in der Beschreibung von `workflow_draft`
  (`main/agent/tools/workflows.ts:180`) und der Hinweis bei den Vorlagen (`:735`),
- Zeitplan-Quelle `radarHot` mit `nurNeue` (`main/workflows/index.ts:665`),
- Startliste beim Onboarding (`main/onboarding/startliste.ts:37`).

Folge: Jeder so gebaute Ablauf importiert nur die Radar-Treffer **ohne**
Registerzuordnung, also die schwächsten. Das trifft auch die zehn „besten“ Treffer
für neue Konten beim Onboarding. Siehe B3, warum diese Firmen dann als „ohne
Registereintrag“ enden.

**Umsetzung:**
1. Neues Feld `inMeinerListe` (Firma steht in „Meine Firmen“: `masterCompanyId`
   gegen `firmenDesNutzers(actorId)` aus `G/lib/neuigkeiten-cron.ts`, das schon
   Kollegen-Importe, gelöschte und ruhende Firmen berücksichtigt; im Gateway beim
   Abruf der Kandidaten mitliefern) und `registerZugeordnet` (bisheriges
   `bereitsInAva`).
2. `bereitsInAva` auf die erwartete Bedeutung umstellen (= `inMeinerListe`). Damit
   werden gespeicherte Workflows wie Patricks ohne Änderung richtig. Beschreibung
   von `discovery_candidates` entsprechend.
3. Vorlage, Beispiel, `nurNeue` und Startliste auf `inMeinerListe` umstellen.
4. Prüfung beim Speichern: eine Bedingung auf `registerZugeordnet` bekommt einen
   Hinweis, was sie bedeutet.
5. Lösungskarte „Radar-Workflow“ und Prüfsatz ergänzen.

## B7 Radar-Abruf ist gekappt (PM-2026-0069, Punkt 5)

**Befund:** „Radarabruf auf 200 begrenzt.“

**Geprüft:** `discovery_candidates` liefert höchstens 200 (`limit` max 200), und die
Rangliste wird aus den 500 zuletzt geänderten offenen Kandidaten gebildet
(`RANGLISTE_ABRUF_MAX = 500`, Gateway-Route max 500). Bei Patricks 165 Kandidaten
griff die Grenze nicht. Bei Konten mit mehr als 500 offenen Kandidaten fehlen aber
ältere Treffer ganz in der Rangliste, und das sieht niemand.

**Umsetzung:**
1. Rangliste im Gateway nach Score ordnen statt nach Änderungsdatum zu kappen
   (Score liegt lokal im Match-Speicher, deshalb: alle offenen Kandidaten seitenweise
   holen, bis zu einer festen Obergrenze, z. B. 5.000).
2. `discovery_candidates`: `limit` bis 1.000 und `gesamtOffen` immer mit Hinweis,
   wenn mehr offen als geliefert sind.

## B8 Betrieb: master-data-Deploy aus GitHub scheitert seit September

**Befund beim Ausrollen heute:** Der Lauf „Fly Deploy“ von master-data scheitert an
fehlendem `FLY_API_TOKEN`; vorher (seit 2026-09-05) zusätzlich am fehlenden
npm-Build-Secret. Alle Läufe seit November sind rot. master-data wird faktisch nur
von Hand ausgerollt.

**Umsetzung:**
1. Im master-data-Repo die Secrets `FLY_API_TOKEN` (Deploy-Token nur für
   ava-master-data) und `NPM_TOKEN` hinterlegen (Joyce).
2. `fly-deploy.yml` um `--build-secret npm_token=${{ secrets.NPM_TOKEN }}` ergänzen.
3. Alternativ bewusst auf „nur von Hand“ stellen und den Lauf entfernen, damit ein
   Push auf main nicht nach Ausrollen aussieht.

## Reihenfolge

**Schritt 0, messen (nur lesend, vor dem Bauen):** die Abfragen unter „Daten prüfen“
in B1–B3 gegen Gateway und master-data. Sie ersetzen die Schätzungen (50 %,
20–30 %) durch Zahlen und zeigen, welche Ursache überwiegt. Dazu die Protokolle aus
PM-2026-0068/0069 (je ein Zip in der Konsole) für Patricks Firmen.

**Paket 1, Desktop, ein Kandidat (klein, sofort spürbar):**
- B5 „Abbrechen“ ohne Eingaben überspringen.
- B6 `bereitsInAva` = „in meiner Liste“, neues `registerZugeordnet`; Vorlage,
  Beispiel, `nurNeue`, Startliste.
- B1.1 HRA-Text statt leerem Versprechen.
- B4 `heute_vormerken` als Workflow-Schritt.
- Lösungskarten, Prüfsatz, Vektoren dazu.

**Paket 2, Zuordnung (Desktop + Gateway + master-data):**
- B3.1–B3.6: Stufe „exakter Name, anderer Ort“, tolerantes `ortPasst`,
  `masterCompanyId` nutzen, Schranke in `/v1/companies/web`, Radar-Scan mit Land.
- B2.1: `discoveryId` beim Import mitgeben. Das setzt `masterCompanyId` nach und
  trägt die Radar-Domain zuverlässig zur Website-Stufe.
- B2.2: Name für die Radar-Vorgabe nicht aus dem Cache.
- master-data geht von Hand raus (B8), die namensabgleich-Kopie dort mitziehen.

**Paket 3, Producer robust (structured-content, website):**
- B1.3–B1.6: jeder Abbruch schreibt einen Check, Neuversuch, Portalbremse,
  Nachholung, Grund und „Jetzt lesen“.
- B2.3–B2.4: kein Frische-Stempel ohne URL, KI-Fehler als Fehler, Sichtbarkeit.
- Hinweis: Im Submodul `website/` (Website-Producer) liegen fremde, nicht
  committete Änderungen in `dist/` und ein lokaler Commit vor github/main; vor dem
  Bauen klären, wem sie gehören.

**Paket 4, Altbestand (schreibt in Prod, nur nach Freigabe je Schritt):**
- B3.7 falsche WEB_-Firmen auf die Registerfirma umhängen.
- B2.5 Website-Stufe für betroffene Firmen neu anstoßen (mit Patrick abstimmen).
- Gesellschafterlisten über die Nachholung aus Paket 3 nachziehen.

**Paket 5, danach:**
- B1.2 Komplementär-GmbH bei GmbH & Co. KG.
- B7 Rangliste über alle offenen Kandidaten.
- B8 Deploy-Lauf von master-data reparieren oder entfernen.

## Offene Punkte aus PM-2026-0069, die erst nach Paket 1/2 prüfbar sind

- Inhaltliche GGF- und LinkedIn-Zuordnung des Workflows (hängt an B1 und B2).
- Tatsächliche Anzeige in Heute (hängt an B4).
- „Kein Teilimport“ wieder einschalten und beide Nachsuch-Pfade testen (hängt an B5).
- Patricks gespeicherter Workflow nutzt `bereitsInAva === false`. Nach B6 wird er
  ohne Änderung richtig; vorher würde er weiter nur ungematchte Treffer importieren.
