# Umsetzungskatalog 2026-12-13: Befunde Patrick zu v0.1.1006 (Workflows)

Quelle: vier Sprachnachrichten von Patrick (13.12., lokal transkribiert) und seine
Meldungen PM-2026-0068 / PM-2026-0069 (13.12., über den Chat). Anlass: Workflow
„GGF-Akquise: Radar bis Heute“ (wf_421c6867-7af), Trockenläufe ex_7e1b779e-6cb und
ex_04e8b774-59a. Alles unten ist am Code geprüft (Stand main b56aa340); was nur an
echten Daten zu belegen ist, steht unter „Daten prüfen“.

## Stand der Umsetzung (14.12.: Kandidat v0.1.1009 mit B13, davor v0.1.1008 mit B10–B12)

Lokal gegen die Produktivsysteme geprüft (Radar, Workflows, Einstellungen, Verflechtungen einer
GmbH und einer KG, ohne Fehler). Commits: ava-services `db76174e` (im Commit-Text sind die
Nummern vertauscht: Firmenabgleich ist hier B3, Gesellschafterliste B1) und `6a73ba3f`
(v0.1.1007), master-data `34cc82a`, structured-content `dc3e988`. Alle drei Builds des
Kandidaten grün. **master-data `34cc82a` ist seit 13.12. 16:11 in Produktion** (Fly v136, von Hand
ausgerollt, ohne Migration, Health 200). Damit kann die Freigabe von v0.1.1007 in der Konsole
folgen; vorher behandelte v135 die Nachholung als normalen Import mit Kontingent.

Protokolle aus PM-2026-0068/0069 ausgewertet (Patricks letzte 16 Firmen): 4 Firmen ohne
Registereintrag, davon 3 zu Unrecht (Schomaker: Ort abgekürzt; Löseke & Marx: langer Name bei
Google; Polypack: Verwaltungs-GmbH daneben); 4 ohne Website (alle Läufe vom 3./4.12., danach
gesperrt); 8 von 12 Registerfirmen ohne Gesellschafterliste (3 KG, 5 GmbH still gescheitert).
Neu dazu **B9**: 58 von 120 Mini-Profil-Warnungen in drei Tagen waren Formfehler des Modells
(zu viele Stichworte, leere Branche); das Profil fiel ganz weg, die Firma bekam keinen Score.

**v0.1.1008 (13.12. abends):** B10–B12, ava-services `ff56f497` und `0f01008e` (Tag),
structured-content `c6a800e`. master-data unverändert (Produktion v136, kein Deploy
nötig). Lokale Probe gegen die Produktivsysteme: sechs Seiten und der Reiter
Verflechtungen ohne Fehler. Der lokale Producer bekam dabei zwei echte Aufträge aus
der Nachholung und las beide Listen mit dem neuen Code aus dem Registerportal:
`BADOEYNHAUSEN_HRB_3739` (ein Firmen-Gesellschafter, die C. B. Holding GmbH mit
100 %) und gleich danach deren Liste `BADOEYNHAUSEN_HRB_18811` (drei
Gesellschafter), jeweils zwei übereinstimmende Lesungen. Nicht im Echtbetrieb
gesehen: die Warteschlange bei vollem Stundenfenster, die dritte Lesung, die offene
Stufe (das Produktiv-Gateway kennt das Merkmal erst nach der Freigabe). Alle drei
Builds von v0.1.1008 grün (Release mit 12 Dateien).

**v0.1.1009 (14.12. vormittags):** B13, company-contact `5b2623b`, company-publication
`e397f1a`, website `adc94bd`, dazu Gateway, Lösungskarte und dieser Katalog in
ava-services. master-data unverändert. Lokale Probe gegen das Staging-Gateway
(v0.1.1008): alle drei Producer neu gebaut, sauber gestartet und an ihre
Warteschlangen gebunden, sieben Seiten ohne Fehler, App zweimal sauber beendet.
**Kein echter Lauf durch den neuen Producer-Code:** In beiden Starts kam kein Auftrag
bei den Producern an (siehe B14). Das Zusammenspiel mit dem neuen Gateway ist erst im
Staging mit v0.1.1009 zu sehen.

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
| B10 | G1–G5: Anteil ausgerechnet, Register-Stammkapital als Prüfsumme (auch D-Mark), Kopf nur gegen das Register, dritte Lesung bei Zeilenabweichung, Register-Geschäftsführer als Anker | G6 verworfene Listen einmal neu lesen |
| B11 | M1–M8: vier Fehler behoben, eine Personen-Regel, Einzelsuche mit Rufname, mittelbare Beteiligung, Werkzeug `company_entscheider` (Chat, Workflow, MCP) | M9 Stand der Kontakt-Stufe, Altbestand in master-data (schreibt in Prod) |
| B12 | Gesellschafterliste ist Teil der Registerstufe: Stufe bleibt offen bis zum Ergebnis der Liste, Warteschlange statt Abbruch bei vollem Stundenfenster | Liste der Holding gehört noch nicht zur Stufe der Zielfirma |
| B13 | Grün erst am Ende des Laufs: Merkmal „Zwischenstand“ im Gateway, Kontakte, Jahresabschlüsse, Website-Sonderfälle, Firmenliste zeigt den aktuellen Lauf, Live-Anzeige (Kandidat v0.1.1009) | Firmenliste nach Organisation trennen; echter Lauf im Staging |
| B14 | – | Wiederaufnahme beim Start erreicht die Producer nicht (Befund 14.12., Ursache nicht belegt) |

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

## B10 Gesellschafterliste: richtig gelesene Personen fallen weg (Sprachnachrichten 13.12. mittags)

Stand 13.12. abends: **G1–G5 gebaut und getestet, im Kandidaten v0.1.1008** (Freigabe Joyce
„Ja, A und B“). G6 ist offen. Die Regel „lieber keine Daten als falsche Daten“
bleibt. Jede Maßnahme prüft strenger oder gleich streng wie vorher, nur an einer
besseren Stelle.

Wo: G1 `G/lib/gesellschafter-anteil.ts` (in `/shareholders`, also Reiter, Chat,
MCP; der Reiter zeigt „gerechnet“). G2–G5 `SC/application/verflechtungen/
{liste-pruefung,auswertung}.ts` (`entscheideLesungen`, `kopfPasstZuFirma`,
`nameLautRegister`); der Producer reicht Stammkapital und Geschäftsführer des
Registerblatts durch. Strenger als geplant: Gehen die Nennbeträge nicht im
Register-Kapital auf, ist das auch bei vollständigen Prozentangaben ein Grund (so
fällt eine fehlende Zeile auf, deren Quoten das Modell selbst errechnet hat). Die
dritte Lesung muss den Streitpunkt ausdrücklich bestätigen. Prüfung: 118 Tests im
Producer, `test:personen` im Gateway.

**Belege** (die acht HRB-Firmen aus Patricks Liste, am 13.12. über die Firmenansicht
gelesen; drei davon stehen nicht in der gelesenen Firmenliste und zeigen keinen Stand):

| Firma | Stand | Was auffällt |
|---|---|---|
| NEUERO Farm- und Fördertechnik (`OSNABRUECK_HRB_16167`) | Liste gelesen, 3 Personen | Die Liste nennt nur Nennbeträge (363.500 + 16.000 + 157.500 = 537.000 €, genau das Stammkapital im Register). Das Feld Prozent ist leer: Der Reiter zeigt „–“, Chat und Workflow bekommen `prozent: null`. |
| Abacus Maschinenbau (`OSNABRUECK_HRB_16854`) | verworfen | „weder Stammkapital noch vollständige Prozentangaben“. Das Register nennt das Stammkapital (26.000 €), die Prüfung benutzt es nicht. |
| Kohlstädt (`BADOEYNHAUSEN_HRB_940`) | verworfen | Die zwei Lesungen lasen den Firmennamen im Kopf verschieden („Kohlstadt“ / „Konstadt“). Die Gesellschafter selbst waren nicht strittig. |
| exacta Präzisionstechnik (`LEMGO_HRB_4466`, laut Protokoll) | verworfen | Eine Zeile wich zwischen den zwei Lesungen ab. |
| MB Anlagenbau (`LEMGO_HRB_5131`) | Liste gelesen | in Ordnung, Prozent vorhanden |
| huw Roboter (`LEMGO_HRB_6079`) | keine Liste im Registerordner | in Ordnung |

Zahlen über den ganzen Bestand fehlen: Der lesende Zugriff auf die Datenbank von
master-data war in dieser Sitzung nicht erlaubt. Abfrage dafür:
`ShareholderListCheck` nach `ergebnis` und nach Art des Grundes in `fehler`/`gruende`.

**Ursachen am Code:**
1. **Prozent wird nie ausgerechnet.** `/v1/companies/:id/shareholders` reicht die
   Zeilen von master-data durch (`G/routes/v1/companies-verflechtungen.ts:34`). Nennt
   die Liste nur Nennbeträge, bleibt `prozent` leer. Nur die Kontaktstrecke rechnet
   selbst (`G/lib/kontaktstrecke/felder-lader.ts:928`). Reiter, `company_shareholders`,
   MCP und damit jeder Workflow sehen keinen Anteil.
2. **Das Stammkapital aus dem Register bleibt ungenutzt.** `pruefeListe`
   (`SC/application/verflechtungen/liste-pruefung.ts:260–274`) kennt nur das
   Stammkapital, das das Modell in der Liste gelesen hat. Ältere Listen nennen es
   oft nicht. Der Producer hat das Register-Stammkapital an beiden Aufrufstellen
   zur Hand (`compute-worker.ts`, `canonical`/`scraped`).
3. **Der Kopf wird Lesung gegen Lesung verglichen** (`auswertung.ts:113`,
   Ähnlichkeit unter 0,85 verwirft). Der Kopf wird nicht gespeichert, er soll nur
   das falsche Dokument erkennen. Dafür gibt es schon die Registernummer und den
   Abgleich mit dem Registernamen (`liste-pruefung.ts:246–255`).
4. **Die dritte Lesung entscheidet nur über Namens-Verleser** (`auswertung.ts:261`).
   Weicht eine Zeile anders ab (Geburtsdatum, Betrag, fehlende Zeile), ist die Liste
   sofort verworfen.
5. **Verworfene Listen liest niemand neu.** Die Nachholung lässt `UNSICHER` aus
   (`G/lib/gesellschafterliste-nachholung.ts:39`, „gleiche Liste, gleiches Urteil“).
   Nach den Änderungen unten stimmt das nicht mehr.

**Umsetzung:**
1. **G1 Anteil ausrechnen** (Gateway, wirkt in Reiter, Chat, Workflow, MCP): fehlt
   `prozent` und gibt es einen Nennbetrag, dann `Nennbetrag / Stammkapital`, markiert
   als `prozentGerechnet`. Basis ist das Stammkapital des Stands, sonst die Summe
   der Nennbeträge, wenn jede Zeile einen hat. Der Reiter zeigt den Wert mit dem
   Zusatz „gerechnet“. Reine Rechnung auf geprüften Zahlen.
2. **G2 Stammkapital aus dem Register als Prüfsumme** (Producer): Nennt die Liste
   keines, nimmt der Leser das Stammkapital aus dem Registerblatt und vermerkt das
   als Hinweis. Die Liste gilt nur, wenn die Nennbeträge darauf aufgehen (±1 %).
   Das ist eine zweite amtliche Quelle, also strenger als heute. Listen in D-Mark
   (Summe = Stammkapital × 1,95583) werden erkannt und umgerechnet, mit Hinweis.
3. **G3 Kopf nur gegen das Register prüfen:** Der Firmenname im Kopf muss zum
   Registernamen passen (mindestens eine Lesung), die Registernummer in beiden
   Lesungen. Zwei verschiedene Verleser im Kopf verwerfen die Liste nicht mehr.
4. **G4 Dritte Lesung auch bei Zeilenabweichungen:** Die Liste gilt, wenn zwei von
   drei unabhängigen Lesungen vollständig übereinstimmen. Sonst bleibt sie
   verworfen. Kostet einen Modellaufruf mehr, nur im Streitfall.
5. **G5 Register-Geschäftsführer als Anker:** Liest eine Lesung einen Gesellschafter
   mit Namen und Geburtsdatum eines eingetragenen Geschäftsführers, ist diese
   Schreibweise belegt und entscheidet einen Namensstreit ohne dritte Lesung.
6. **G6 Verworfene Listen einmal neu lesen:** Der Stand bekommt die Version des
   Lesers. Die Nachholung greift verworfene Listen einer älteren Version einmal
   wieder auf (Portalabrufe und Modellaufrufe beim Nutzer, mit dem bestehenden
   Stundenbudget).
7. **Nicht empfohlen: Teilübernahme einzelner Zeilen.** Eine Liste mit fehlenden
   Gesellschaftern sieht aus wie eine vollständige und führt zu falschen Schlüssen
   („beherrschend“, Anteile). Erst G1–G6 ausrollen und messen, was dann noch
   wegfällt.

## B11 Geschäftsführer × Gesellschafter × LinkedIn-Kontakt

Stand 13.12. abends: **M1–M8 gebaut und getestet, im Kandidaten v0.1.1008.** M9 und die
Korrektur des Altbestands sind offen.

Wo: gemeinsame Regel `G/lib/personen-regel.ts` (Buying Center, Meldungen,
Kontaktstrecke; Platzhalter-Geburtsdatum; Spiegel der Registerrollen mit Prokuristen
als eigene Rolle). M1 `G/lib/buying-center-register.ts`. M6
`D/agent/person-recherche.ts` und `contact_linkedin_lookup` (Rufname plus Nachname;
heißt die Firma wie die Person, zählt nur der ganze Firmenname als Beleg). M7
`G/lib/kontaktstrecke/mittelbar.ts` und vier neue Felder (`person.mittelbarBeteiligt`,
`person.anteilMittelbarProzent`, `person.beteiligt`, `person.anteilGesamtProzent`);
die bisherigen Felder meinen weiter die unmittelbare Beteiligung. M8
`G/lib/entscheider.ts`, Route `GET /v1/companies/:id/entscheider`, Werkzeug
`company_entscheider` (Parameter `nur`: alle, organe, ggf), MCP-Bereich
`entscheider`. Ein Tool-Schritt im Workflow wartet jetzt auf seine Stufen
(`shared/workflow-dependencies.ts`). Lösungskarten `geschaeftsfuehrende-gesellschafter`
und `gesellschafterliste-wartet`. master-data ist unverändert, es braucht keinen
Deploy von Hand.

Bewusst nicht gebaut: master-data vergleicht den Wohnort weiter als ganzen Text
(„Fontanestraße 16, 32257 Bünde“ gegen „Bünde“) und liefert das Stammkapital des
Stands nicht aus. Beides wäre ein eigener Deploy von Hand.

**Befunde:**
1. **Fehler: Das Buying Center liest das falsche Feld.**
   `G/lib/buying-center-register.ts:37–38` liest `beteiligungen` (Firmen, an denen
   die Firma beteiligt ist) statt `gesellschafter`. Natürliche Gesellschafter
   kommen dort nie an, „Geschäftsführer ist auch Gesellschafter“ wird nie erkannt.
2. **Fehler: Der Namensvergleich des Buying Centers schneidet Namensanfänge ab.**
   `falteName` (`G/lib/buying-center-vorschlag.ts:126`) entfernt Titel ohne
   Wortende: „Markus“ wird „rkus“, „Ingrid“ wird „rid“, „Maria Hemmen“ und
   „Ria Hemmen“ gelten als dieselbe Person. Betrifft auch die Meldungen zu
   Geschäftsführerwechseln (`G/routes/v1/alerts-neuheiten.ts:465`).
3. **Fehler: Platzhalter-Geburtsdatum 1970-01-01.** Ältere Registerabrufe tragen es
   (Beispiel Abacus: beide Geschäftsführer). Nur die Kontaktstrecke filtert es
   (`felder-lader.ts:788`). Der Spiegel nach master-data
   (`G/lib/persist-bus.ts:1411–1420`, `G/lib/gf-rollen-nachtrag.ts:95`) schickt es
   als echtes Datum. Folge: Geschäftsführer und Gesellschafter derselben Person
   werden zwei Personen (verpasst), gleichnamige Geschäftsführer ohne Datum eine
   Person (falsch).
4. **Fehler: Der Spiegel macht jede Registerperson zum Geschäftsführer**, auch
   Prokuristen (kein Filter auf die Rolle). Ein Lauf ohne Personen schließt alle
   offenen Rollen der Firma (`rollenSetzen`, `notIn []`).
5. **Vier Namensregeln nebeneinander:** master-data (`personenPassen`),
   Kontaktstrecke (`passt`/`personSchluessel`), Buying Center (`gleicherName`),
   Einzelsuche (alle Namensteile im Profil). Dieselbe Person kann je Weg zugeordnet
   sein oder nicht.
6. **Die LinkedIn-Einzelsuche verlangt jeden Vornamen** (`D/agent/person-recherche.ts:84`
   und `:150`, `contact_linkedin_lookup`). „Markus Heinrich Hemmen“ aus dem Register
   findet das Profil „markus-hemmen“ nicht.
7. **Mittelbare Beteiligung wird nirgends ausgewertet** (Patricks Holding-Fall).
   Hält der Geschäftsführer die Firma über seine Holding, gilt er als nicht
   beteiligt (`felder-lader.ts:970`: „eine mittelbare Beteiligung ist nicht
   geprüft“). Die Daten sind da: Die Holding steht mit `gesellschafterCompanyId` in
   der Liste, ihre eigene Liste liest der Verflechtungs-Lauf. Die Person ist
   Geschäftsführer der Zielfirma und arbeitet dort, also wird ihr LinkedIn-Profil
   mit der Zielfirma gesucht, nicht mit der Holding.
8. **Kein fertiges Ergebnis für Chat und Workflow.** Nur die Kontaktstrecke führt
   Register, Liste und Kontakt je Person zusammen (`bildeFirmenDaten`). Im Workflow
   verbindet das Sprachmodell drei Werkzeug-Ergebnisse über Namen und bekommt vom
   Gesellschafter nur das Geburtsjahr.
9. **„Kontakte nicht verarbeitet“ ist unsichtbar.** Ohne Website startet die
   Kontakt-Stufe nie. Eine übersprungene Stufe zählt als fertig
   (`G/lib/verarbeitungsstand.ts:64–96`). `company_contacts` meldet keinen Stand,
   „nie gelaufen“ und „niemand gefunden“ sehen gleich aus.

**Umsetzung:**
1. **M1–M4 Fehler beheben:** richtiges Feld im Buying Center; Titel nur als ganzes
   Wort entfernen; Platzhalter-Datum an beiden Spiegel-Stellen als „unbekannt“
   schicken; nur Geschäftsführung, Vorstand und Inhaber spiegeln; ein leerer Lauf
   schließt keine Rollen. Der Altbestand in master-data (Personen mit 1970-01-01,
   Prokuristen als Geschäftsführer) braucht eine Korrektur, die in Produktion
   schreibt: eigener Schritt mit Freigabe.
2. **M5 Eine Personen-Regel für alle Wege:** ein Modul im Gateway (Titel, Umlaute,
   Rufname gegen alle Vornamen, Doppelnamen, Geburtsdatum, Wohnort nur als Ort),
   mit den Stufen sicher / möglich / nein. Buying Center, Kontaktstrecke und
   Meldungen benutzen es; master-data bekommt dieselben Regeln als Kopie.
3. **M6 Einzelsuche mit Rufname:** zuerst voller Name, dann erster Vorname plus
   Nachname; im Profil müssen Nachname und ein Vorname stehen, die Firma bleibt
   Pflicht.
4. **M7 Mittelbare Beteiligung:** Kette Firma → Firmen-Gesellschafter → Person bis
   Tiefe 3 durchrechnen (Anteile multipliziert). Ergebnis je Person: unmittelbar,
   mittelbar über welche Firma, Anteil, oder „Kette nicht vollständig gelesen“.
   Fehlt die Liste der Holding, wird sie angestoßen.
5. **M8 Ein Werkzeug „Entscheider einer Firma“** für Chat, Workflow und MCP auf der
   Logik der Kontaktstrecke: je Person Rolle laut Register, Gesellschafter
   (unmittelbar oder mittelbar, Anteil), zugeordneter Kontakt mit LinkedIn, wie
   sicher die Zuordnung ist. Mehrdeutige Fälle kommen als Auswahl zurück statt
   leer. Lösungskarte und Prüfsatz dazu.
6. **M9 Stand der Kontakt-Stufe mitliefern:** `company_contacts` und das neue
   Werkzeug sagen „Kontakte noch nicht gelaufen (keine Website)“ statt einer leeren
   Liste; „übersprungen, weil frisch“ bleibt fertig, „nie gelaufen“ nicht.

**Reihenfolge:** Paket A = G1–G5 und M1–M4 (klein, klar umrissen). Paket B = M5–M8
(der eigentliche Hebel für Patricks Workflow). Paket C = G6 und M9 sowie die
Korrektur des Altbestands (Wirkung in Produktion, je Schritt Freigabe).

## B12 Gesellschafterliste als Teil der Registerstufe (Joyce, 13.12. abends)

**Befund:** Patrick betont, dass die Gesellschafterlisten beim Workflow-Lauf nicht
vorliegen. Am Code: Der Producer las die Liste zwar im selben Lauf, aber NACH dem
Persist-Ereignis des Registerinhalts. Der Gateway meldete die Stufe „Handelsregister“
damit fertig, bevor die Liste da war, und der Warten-Schritt eines Workflows lief
weiter. Hatte das Stundenfenster des Portals (60 Abfragen, rund 6 je Liste) keinen
Platz, endete die Liste als FEHLER und kam erst mit der Nachholung nach Stunden.

**Umgesetzt (Kandidat v0.1.1008):**
1. **Vorprüfung vor dem Persist-Ereignis:** Der Producer klärt zuerst, ob die Liste
   in diesem Lauf fällig ist (`listeVorpruefen`, genau eine Abfrage). Dann trägt das
   Ereignis `gesellschafterlisteFolgt`.
2. **Stufe bleibt offen:** Der Gateway schließt die Registerstufe mit diesem Merkmal
   nicht (`G/lib/persist-bus.ts`, wie `rechercheFolgt` bei der Website), auch nicht
   im Frisch-Pfad. Geschlossen wird sie mit dem Ergebnis der Liste. Eine nicht
   gelesene oder verworfene Liste steht als Hinweis an der grünen Stufe.
3. **Warteschlange statt Abbruch:** Ohne Platz im Stundenfenster wartet die Liste
   (`SC/…/gesellschafterliste-warteschlange.ts`). Der Handler kehrt zurück, weitere
   Firmen laufen weiter; eine Pumpe liest die wartenden Listen der Reihe nach. Die
   Stufe zeigt „läuft · Gesellschafterliste wartet auf das Registerportal“.
4. **Sicher geschlossen:** Ohne Ergebnis-Ereignis schließt der Producer die Stufe
   selbst. Endet die App vorher, schließt das spätere Listenergebnis (Nachholung,
   „Jetzt lesen“) die wartenden Stufen anderer Vorgänge derselben Firma, erkennbar
   am Vermerk der Stufe.
5. **Abwärtsverträglich:** Ältere Producer senden das Merkmal nicht, ein älterer
   Gateway übergeht es. In beiden Fällen bleibt es beim alten Verhalten.

**Folge für Laufzeiten:** Ein Workflow, der auf die Verarbeitung wartet, wartet
jetzt auch auf die Listen. Bei 20 GmbHs sind das wegen der Portalgrenze rund drei
Stunden; Website, Profil und Kontakte sind früher fertig.

**Offen:** Die Liste einer Holding wird weiter eine Ebene tief automatisch
angestoßen, gehört aber nicht zur Stufe der Zielfirma. `company_entscheider` sagt
dann „mittelbare Beteiligung noch nicht geprüft“ statt Nein.

## B13 Statuspunkt wird zu früh grün (Joyce, 13.12. abends)

Stand 14.12.: Befund am Code geprüft, danach **umgesetzt und getestet, im Kandidaten v0.1.1009** (Joyce: „Ja, umsetzen“, danach „Ja, so machen“). Die Tabelle zeigt den Befund vor der Umsetzung.

**So entsteht der Status:** Gelb meldet der Producer selbst beim Start, dazu alle
5 Minuten ein Lebenszeichen. Grün setzt der Gateway nach JEDEM Persist-Ereignis
eines Producers (`G/lib/persist-bus.ts`, allgemeiner Konsument). Ein späteres „läuft“
überschreibt einen gespeicherten Endzustand nie (`G/lib/event-bus.ts`).

| Stufe | Befund | Belege |
|---|---|---|
| Kontakte | **Zu früh grün.** Ein Lauf sendet viele Persist-Ereignisse (je Website-Seite, Personen-Seiten, Datenschutz, Kunden, Apify, Suche, LinkedIn-Einzelsuche, Profil-Prüfung, Aufräumen). Grün steht nach dem ersten; der Rest läuft Minuten, mit Apify und Profil-Prüfung grob bis 20–30 Minuten (Dauer geschätzt). Es gibt keine Ausnahme wie bei Website und Handelsregister. | `company-contact/…/compute-worker.ts:244`, `:601`–`:1146`, Ende `:1180` |
| Website | Im normalen Lauf richtig seit 30.10. (`rechercheFolgt`). Rest: Im Frisch-Pfad steht „übersprungen“, danach läuft der Logo-Nachlauf (Sekunden). Zwei Pfade bleiben für immer gelb: Adresse auf der Sperrliste (`return` ohne Endzustand) und ein gescheitertes Senden des Recherche-Ergebnisses. | `website/…/compute-worker.ts:330`, `:442`, `:538`, `:719` |
| Jahresabschlüsse | Grün nach der Hauptarbeit. Danach noch die Block-Stapel für die Suche und ein Folgeereignis (in der Regel Sekunden). Block-Ereignisse tragen keinen Vorgang; scheitert ihr Speichern, zeigt das kein Status. | `company-publication/…/compute-worker.ts:403`, `:414`–`:443` |
| Firmenprofil | Richtig. | `company-profile/…/compute-worker.ts:198`–`:253` |
| E-Mail-Adressen | Richtig: meldet „fertig“ selbst am Ende. | `packages/company-email/src/worker.ts:160` |
| Handelsregister | War wegen der Gesellschafterliste zu früh grün; behoben mit B12 (v0.1.1008). | siehe B12 |

**Zwei Befunde in der Anzeige:**
1. **Liste „Meine Firmen“:** Je Firma und Stufe gewinnt ein früheres „fertig“ immer,
   auch gegen einen laufenden Neu-Lauf und gegen einen späteren Fehler (bewusste
   Entscheidung v0.1.279 gegen hängende gelbe Punkte). Beim Neu-Verarbeiten, bei der
   Auffrischung und bei der Nachholung bleibt der Punkt also grün. Die Abfrage
   unterscheidet auch nicht nach Organisation (`G/routes/v1/companies-matrix.ts:215`).
2. **Offene Vorgangsansicht:** Die Live-Meldung „läuft“ geht ungeprüft an die
   Oberfläche, gespeichert wird sie nicht. Während eines Kontakt-Laufs springt die
   Zelle deshalb zwischen Grün (jedes Persist) und Gelb (Lebenszeichen); nach dem
   Neuladen ist sie grün (`G/lib/event-bus.ts:188`; Verhalten in der App nicht getestet).

**Umgesetzt (Kandidat v0.1.1009):** eine Regel für alle Producer: Grün nur mit dem
letzten Ergebnis eines Laufs.
1. **Gateway:** Ein Persist-Ereignis mit `zwischenstand: true` wird gespeichert,
   schließt die Stufe aber nicht (`G/lib/persist-bus.ts`, `istZwischenstand`; gilt
   auch im Frisch-Pfad des Gateways). Ältere Producer senden das Merkmal nicht, für
   sie bleibt es beim alten Verhalten.
2. **Kontakte:** Jeder Persist außer dem letzten (Aufräum-Ereignis) ist ein
   Zwischenstand. Die offene Stufe zeigt, woran gearbeitet wird („läuft · LinkedIn-
   Profile werden geprüft“).
3. **Jahresabschlüsse:** Die Textblöcke werden vor dem Hauptereignis vorbereitet.
   Folgen Stapel, ist das Hauptereignis ein Zwischenstand, und der letzte Stapel
   schließt die Stufe. Scheitert das Übertragen oder Speichern der Blöcke, wird die
   Stufe grün mit Hinweis (die Abschlüsse sind gespeichert).
4. **Website:** Adresse auf der Sperrliste endet als „keine eigene
   Unternehmenswebseite gefunden“ statt für immer gelb; ein nicht gesendetes
   Recherche-Ergebnis schließt die Stufe mit Hinweis; im Frisch-Pfad kommt
   „übersprungen“ erst nach dem Logo-Nachlauf.
5. **Firmenliste:** `G/lib/stufen-stand.ts`. Ein Lauf mit Lebenszeichen der letzten
   30 Minuten zeigt gelb, sonst gilt der neueste Endzustand (ein neuerer Fehler zeigt
   rot). „Übersprungen“ nach einem früheren „fertig“ bleibt „fertig“. Ein
   abgebrochener Lauf ohne Lebenszeichen hängt nicht gelb fest.
6. **Live-Anzeige:** Ein „läuft“ nach einem gespeicherten Endzustand wird nicht mehr
   an die Oberfläche gereicht (`G/lib/event-bus.ts`).

Prüfung: `test:stufen-stand` im Gateway, Typprüfung in Gateway und allen drei
Producern. Die Abläufe in den Producern selbst (Kontakte, Jahresabschlüsse, Website)
sind nicht durch eigene Tests abgedeckt und erst im Staging mit dem neuen Gateway
ganz zu sehen.

**Folgen:** Ein Workflow, der auf „Kontakte fertig“ wartet, wartet jetzt bis zum
echten Ende des Kontakt-Laufs (bisher bis zur ersten ausgewerteten Seite). Die
Firmenliste zeigt nach einem gescheiterten Neu-Lauf rot, auch wenn ältere Daten da
sind. Offen: Die Abfrage der Firmenliste unterscheidet weiter nicht nach
Organisation.

## B14 Wiederaufnahme beim Start erreicht die Producer nicht (Befund 14.12., nicht gebaut)

Gesehen in der lokalen Probe zu v0.1.1009, zweimal hintereinander; Ursache nicht
belegt, in der installierten App nicht geprüft.

**Ablauf laut Protokoll (UTC):** Die App stößt beim Start hängende Schritte neu an
(`D/main/producer-resume.ts`, `POST …/retry`). Start 1: „resumed 5 stage(s)“ um
08:33:22–23 für `BADOEYNHAUSEN_HRB_18811` (Publikation, Website, Profil, Kontakt,
E-Mail). Die Producer melden „Bound queue + listener“ erst um 08:33:23,5–23,8 und
werden um 08:33:26 noch einmal neu gestartet („credentials changed (betreiber-spuren)
— cycling producers“). In den Producer-Protokollen steht danach sechs Minuten lang
kein Auftrag. Start 2 (08:40): ein Schritt neu angestoßen (Kontakt), wieder vor dem
Binden der Warteschlangen, wieder kein Auftrag.

**Wirkung:** Der Gateway setzt die Schritte beim Anstoßen auf „läuft“. Die Firma
zeigt in „Meine Firmen“ vier gelbe Punkte, obwohl niemand daran arbeitet. Das ist
dieselbe Klage wie in B13, nur von der anderen Seite: Gelb ohne Arbeit.

**Zwei mögliche Ursachen, beide offen:** (a) Das Ereignis wird veröffentlicht, bevor
die Warteschlange des Producers gebunden ist, und geht verloren. (b) Die erste
Producer-Instanz nimmt den Auftrag an und wird drei Sekunden später durch den
Neustart wegen geänderter Zugangsdaten beendet.

**Vorschlag:** erst belegen (Reihenfolge in der installierten App, Haltbarkeit der
Warteschlangen, Bestätigung der Nachricht erst nach der Arbeit), dann die
Wiederaufnahme erst nach dem Binden und nach dem Zugangsdaten-Neustart laufen lassen.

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
