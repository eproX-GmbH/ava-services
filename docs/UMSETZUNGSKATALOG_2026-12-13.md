# Umsetzungskatalog 2026-12-13: Befunde Patrick zu v0.1.1006 (Workflows)

Quelle: vier Sprachnachrichten von Patrick (13.12., lokal transkribiert) und seine
Meldungen PM-2026-0068 / PM-2026-0069 (13.12., über den Chat). Anlass: Workflow
„GGF-Akquise: Radar bis Heute“ (wf_421c6867-7af), Trockenläufe ex_7e1b779e-6cb und
ex_04e8b774-59a. Alles unten ist am Code geprüft (Stand main b56aa340); was nur an
echten Daten zu belegen ist, steht unter „Daten prüfen“.

## Stand der Umsetzung (18.12., 18:31 Uhr: v0.1.1018 in Produktion mit B23, B24 und dem Nachholen versäumter Zeitplan-Termine; davor 16.12., 14:47 Uhr: v0.1.1017 mit B19–B22 und dem ChatGPT-Abo-Teil, siehe „Befunde vom 16.12.“; davor v0.1.1015 seit 01:40 Uhr mit B10–B16, G6, den Korrekturen aus der Code-Prüfung, B14 und dem Trockenlauf-Schutz; B17 und B18 im Stammdatendienst in Produktion seit 15.12.)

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
bei den Producern an (siehe B14).

**Echter Lauf 14.12. mittags (Joyce: „Ja, eine Firma“):** Schirmer Maschinen GmbH
komplett neu verarbeitet, lokale App im Stand v0.1.1009 gegen das Staging-Gateway
(`c2aa06d9`). Die neuen Producer liefen ohne Fehler durch, jeder Lauf endete mit einem
schließenden Ereignis, die Firmenliste zeigte den neuen Lauf. **Der Kern (Grün erst am
Ende) war dabei nicht zu sehen und ist im Staging grundsätzlich nicht prüfbar:** Die
Persist-Ereignisse verarbeitet nur das Prod-Gateway, und das steht bis zur Freigabe auf
v0.1.1007. Einzelheiten und Zeiten im Abschnitt B13.

**Freigabe 14.12., 13:44 Uhr (Joyce: „Ja, freigeben“):** v0.1.1009 über den Knopf in der
Konsole freigegeben, enthält v0.1.1008. Probelauf `49288854439` und Freigabe-Lauf
`49289036407` grün; Prod-Gateway meldet Commit `c2aa06d9`, Persist-Bus in Ordnung mit
zehn aktiven Bindungen, Desktop v0.1.1009 ist „Latest“. **Kontroll-Lauf am Nachmittag
(Joyce: „Ja, Schirmer“):** Das Gateway lässt die Stufe bei einem Zwischenstand jetzt
offen, direkt gesehen an den Jahresabschlüssen; für die Kontakte fehlt die direkte
Beobachtung, und der Lauf hat einen neuen Befund gebracht (B15). Einzelheiten im
Abschnitt B13. Der Gateway-Teil von B12 kam nicht zum Zug (Liste war vom Mittag frisch). Die Web-Apps
sind nicht mit ausgerollt: `WEB_FREIGABE_PAT` fehlt weiter, der Schritt endet grün mit
Warnung; ava-app liegt drei, ava-admin zwei Commits hinter ihrem Staging-Zweig, darunter
Änderungen früherer Freigaben (Heute-Liste, Ansicht „Strecken“, Kontaktstrecken in der
Konsole).

**v0.1.1010 (14.12. nachmittags, Joyce: „Ja, B15 bauen“, „Ja, taggen“):** B15, dazu
company-contact `ae054fd` (Vorprüfung nennt den eigenen Lauf) und die Leseroute im Gateway.
master-data und die übrigen Producer unverändert. Vor dem Tag: Kontakt-Producer mit
`fetch-producers` wie im Release gebaut, lokale Probe mit allen sechs Producern
(gebunden, sieben Seiten ohne Fehler, sauber beendet). In der Probe kam kein
Kontakt-Auftrag an; der neue Weg war damit zunächst nur durch Test und Typprüfung belegt.

**Freigabe v0.1.1010 (14.12., 17:49 Uhr, von Joyce über die Konsole):** Freigabe-Lauf
`49339843456` grün. Am 15.12. gegengeprüft: Prod-Gateway meldet Commit `662b52ca`,
Persist-Bus in Ordnung mit zehn aktiven Bindungen seit dem Deploy, Desktop v0.1.1010 ist
„Latest“. Die Freigabe lag vor der Probe mit Abbruch und Neustart (18:09 bis 18:18 Uhr,
Abschnitt B15); die Probe lief also schon gegen das freigegebene Prod-Gateway. Die
Web-Apps sind weiter nicht ausgerollt (`WEB_FREIGABE_PAT` fehlt; ava-app drei, ava-admin
zwei Commits hinter Staging).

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
| B10 | G1–G5: Anteil ausgerechnet, Register-Stammkapital als Prüfsumme (auch D-Mark), Kopf nur gegen das Register, dritte Lesung bei Zeilenabweichung, Register-Geschäftsführer als Anker | G6 im Kandidaten v0.1.1013: verworfene Listen einmal neu lesen |
| B11 | M1–M8: vier Fehler behoben, eine Personen-Regel, Einzelsuche mit Rufname, mittelbare Beteiligung, Werkzeug `company_entscheider` (Chat, Workflow, MCP) | M9 Stand der Kontakt-Stufe, Altbestand in master-data (schreibt in Prod) |
| B12 | Gesellschafterliste ist Teil der Registerstufe: Stufe bleibt offen bis zum Ergebnis der Liste, Warteschlange statt Abbruch bei vollem Stundenfenster | Liste der Holding gehört noch nicht zur Stufe der Zielfirma |
| B13 | Grün erst am Ende des Laufs: Merkmal „Zwischenstand“ im Gateway, Kontakte, Jahresabschlüsse, Website-Sonderfälle, Firmenliste zeigt den aktuellen Lauf, Live-Anzeige (v0.1.1009, in Produktion seit 14.12.). Echter Lauf 14.12. vor der Freigabe: Producer fehlerfrei, schließende Ereignisse kommen an, Firmenliste richtig. Kontroll-Lauf nach der Freigabe: Gateway lässt die Stufe beim Zwischenstand offen (Jahresabschlüsse am Nachmittag, Kontakte am Abend in der B15-Probe) | Firmenliste nach Organisation trennen; Gateway-Teil der Gesellschafterliste (B12) noch in keinem Lauf ausgelöst |
| B14 | – (Ursache belegt 14.12., Vorschlag im Abschnitt) | Wiederaufnahme stößt nie geplante Stufen an und läuft vor dem Binden der Warteschlangen; Gateway meldet „läuft“ ohne Empfänger. Am Broker offen: Ablauf der Warteschlangen nach 6 Stunden |
| B15 | Unterbrochener eigener Lauf wird erkannt und setzt neu an (Leseroute im Gateway, Kontakt-Producer); doppelter Auftrag nach Laufende meldet nicht mehr „übersprungen“ (v0.1.1010, in Produktion seit 14.12.). Probe mit Abbruch und Neustart bestanden (14.12.) | anderer Vorgang nach totem Lauf; Website und Handelsregister nennen ihren Lauf noch nicht |
| B16 | Das Werkzeug für geschäftsführende Gesellschafter holt fehlende Rollen und Listen (auch der Holding) selbst nach und wartet darauf; Angabe „beherrschend“ (Kandidat v0.1.1012; v0.1.1011 blieb ohne macOS-Build und hatte den Wartefehler). Probe im Staging 15.12.: ATB WATER entschieden, Schirmer scheiterte an B17, Horstmann an G6 | Probe der drei Firmen wiederholen; verworfene Listen des alten Lesers neu lesen (G6); Messung; Patricks Workflow; Antwort an Patrick |
| B17 | – (Stammdatendienst `6ef29a0`, in Produktion seit 15.12. 21:51 Uhr als v137) | Gelesene Listen mit Firmen-Gesellschafter gingen beim Speichern verloren: Die Namenssuche las die ganze Firmentabelle und lief in die Zeitgrenze. Jetzt trifft sie den Index, läuft vor der Transaktion und hat eine eigene Frist |
| B18 | – (Stammdatendienst `6ef6dd3`, in Produktion seit 15.12. 22:21 Uhr als v138; Befund aus PM-2026-0070) | Import läuft bei Nutzern mit leerer Dienste-Liste im Stammdatendienst erst über die Wiederaufnahme an (bis zu 15 Minuten, alle Stufen auf einmal); PM-2026-0071 eingeordnet |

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
„Ja, A und B“). G6 ist am 15.12. gebaut und steckt im Kandidaten v0.1.1013 (siehe Punkt 6
der Umsetzung). Die Regel „lieber keine Daten als falsche Daten“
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

   **Gebaut (15.12. abends, Joyce: „direkt weiter mit dem nächsten offenen Thema“;
   nur Gateway, Commit `482b51d7`, im Kandidaten v0.1.1013):** anders als geplant ohne
   neue Spalte, also ohne Migration und ohne Änderung am Producer. Der Stand des
   Lesers steht als `LESER_STAND` in `G/lib/gesellschafterliste-nachholung.ts`:
   erste App-Version mit dem neuen Leser (0.1.1008) und der Zeitpunkt, ab dem er für
   alle freigegeben war (15.12., 0 Uhr). Eine Verwerfung („UNSICHER: …“) mit älterem
   Prüfdatum gilt nicht mehr als dauerhaft (`istUeberholteVerwerfung`). Das neue
   Urteil trägt ein neues Prüfdatum und ist damit wieder endgültig, also genau ein
   neuer Versuch je Liste.
   - Stündliche Nachholung: nur bei Nutzern, deren App den neuen Leser hat
     (`NutzerAktivitaet.version`, `hatNeuenLeser`); ohne bekannte Version nicht.
     Es bleibt bei zwei Firmen je Nutzer und Takt.
   - Entscheider-Werkzeug (`G/lib/entscheider-nachholen.ts`): Eine so verworfene Liste
     gilt als lesbar. Das ist der Fall Horstmann aus der B16-Probe („Liste ließ sich
     zuletzt nicht lesen“).
   - Beim nächsten besseren Leser werden beide Werte angehoben.
   - Geprüft: `test:gesellschafterliste` (vier neue Fälle) und
     `test:entscheider-nachholen` (ein neuer Fall), Typprüfung ohne Fehler. Nicht
     geprüft: an echten Daten; wie viele Listen betroffen sind, ist nicht gezählt.
   - Grenzen: Verwerfungen im Stand `UNSICHER` aus der Prüfung des Stammdatendienstes
     selbst (statt „FEHLER“ mit Vermerk) wählt master-data weiterhin nicht aus. Eine
     Verwerfung vom 14.12. durch einen noch nicht aktualisierten Nutzer wird nicht
     erfasst.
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

**Umgesetzt (v0.1.1008, in Produktion mit v0.1.1009 seit 14.12.):**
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

**Umgesetzt (v0.1.1009, in Produktion seit 14.12.):** eine Regel für alle Producer: Grün nur mit dem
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
sind nicht durch eigene Tests abgedeckt; der echte Lauf unten zeigt sie.

**Was das Staging prüfen kann und was nicht (Befund 14.12.):** Das Staging-Gateway
bedient nur Anfragen. Die Ergebnisse der Producer (Persist-Ereignisse) verarbeitet
allein das Prod-Gateway (`G/index.ts`: Persist-Bus nur bei Rolle prod; `/health/persist`
im Staging meldet keine Bindung), und auch der Stufenstand wird nur dort gespeichert
(`G/lib/event-bus.ts`). Punkt 1 oben, der Gateway-Teil von B12 und jede andere Änderung
an `persist-bus.ts` laufen deshalb in keinem Kandidaten, sondern erst nach der Freigabe.
Im Staging prüfbar sind die Anfragewege (Punkte 5 und 6) und die Producer in der App
(Punkte 2 bis 4). Für Staging-Konten gilt bis zur Freigabe: neue Producer, altes
Gateway, also das alte Verhalten.

**Echter Lauf 14.12. (Schirmer Maschinen GmbH, `GUETERSLOH_HRB_4013`, Vorgang
`d8046d3b`, „Neu verarbeiten“ um 13:16:40):** lokale App im Stand v0.1.1009,
Staging-Gateway `c2aa06d9`, Prod-Gateway `6a73ba3f` (v0.1.1007). Zeiten aus den
Protokollen der Producer und aus der Abfrage der Firmenliste.

| Stufe | Producer | Grün mit dem alten Prod-Gateway | Grün mit dem neuen Gateway |
|---|---|---|---|
| Jahresabschlüsse | Start 13:16:40, Hauptereignis 13:18:52, fünf Textblock-Stapel direkt danach | 13:18:53 (Hauptereignis) | 13:18:56: der letzte Stapel trägt den Vorgang und hat die Stufe nachweislich geschlossen |
| Handelsregister | Start 13:18:55, Registerinhalt 13:19:45, Gesellschafterliste gelesen 13:20:21 | 13:19:47 (Registerinhalt) | 13:20:22 (Liste gespeichert, B12) |
| Website | Start 13:19:46, erstes Ergebnis 13:19:56 („Recherche folgt“), Recherche 13:21:19 | 13:21:19 | unverändert |
| Firmenprofil | 13:19:56 bis 13:20:04 | 13:20:04 | unverändert |
| Kontakte | Start 13:19:56, neun Zwischenstände von 13:20:00 bis 13:23:25 (darunter LinkedIn-Abruf 13:22:14 mit 49 Personen), Aufräum-Ereignis 13:23:25 | **13:20:02**, nach der ersten Seite | **13:23:53**, wenn das Aufräum-Ereignis verarbeitet ist: 3 min 51 s später |
| E-Mail-Adressen | nicht gelaufen (siehe unten) | – | – |

Belegt:
- Die neuen Producer (Kontakte, Jahresabschlüsse, Website) verarbeiten eine echte Firma
  ohne Fehlerzeile, auch gegen das alte Prod-Gateway.
- Jeder Lauf endet mit einem schließenden Ereignis: Kontakte mit dem Aufräum-Ereignis,
  Jahresabschlüsse mit dem letzten Stapel, Handelsregister mit der Liste. Im selben
  Protokoll meldet der Producer auch eine nicht lesbare Liste als Fehler, statt zu
  schweigen (`BADOEYNHAUSEN_HRB_4330`, Registerportal ohne Dokumentenbaum). Im Code hat
  der Kontakt-Lauf nur drei Ausgänge: übersprungen, Aufräum-Ereignis, Fehler.
- Der Vermerk steht am gelben Punkt („Website wird nach Ansprechpartnern durchsucht“),
  solange die Stufe offen ist; mit dem alten Gateway also nur bis zum ersten Persist.
- Die Firmenliste zeigt den neuen Lauf: „läuft“ trotz eines früheren „fertig“.

Nicht belegt: dass das Gateway die Stufe bei einem Zwischenstand offen lässt. Der Code
dafür ist eine Abfrage nach dem Speichern (`if (istZwischenstand(event)) return;`) und
derselbe Zweig im Frisch-Pfad; ein echter Lauf dazu geht erst nach der Freigabe
(erfolgt am 14.12. um 13:44 Uhr).

**Kontroll-Lauf nach der Freigabe (14.12., Schirmer Maschinen GmbH, Vorgang `7943a63c`,
„Neu verarbeiten“ um 14:26:27):** lokale App im Stand v0.1.1009, diesmal mit
E-Mail-Producer (`fetch-producers --name=company-email`), Prod-Gateway `c2aa06d9`. Der
Lauf war gestört: Netzabriss auf dem Rechner von etwa 14:27 bis 14:29 Uhr (die App
pausierte daraufhin den Publikations-Producer, die Verbindung des Struktur-Producers riss
zweimal ab), danach ein Neustart der App um 14:39 Uhr.

| Stufe | Was zu sehen war | Urteil |
|---|---|---|
| Jahresabschlüsse | Hauptereignis 14:55:36,4 (Zwischenstand, fünf Stapel folgen). Die Liste zeigt um 14:55:38 weiter „läuft“, „fertig“ erst mit dem letzten Stapel um 14:55:40. Mittags, mit dem alten Gateway: „fertig“ 0,4 s nach dem Hauptereignis. | **Belegt:** Das Gateway lässt die Stufe beim Zwischenstand offen, der letzte Stapel schließt sie. |
| Kontakte | Lauf begann 14:39:00, zwei Zwischenstände (14:39:13 und 14:39:24), dann beendete mein Neustart die App. Die neu zugestellten Aufträge wurden als „bereits verarbeitet vor 0 Tagen“ übersprungen. | Nicht direkt beobachtet. Der Weg im Gateway ist derselbe wie bei den Jahresabschlüssen; die Ereignisfolge des Producers ist vom Mittag belegt. Neuer Befund: B15. |
| Handelsregister | Gesellschafterliste wurde nicht neu gelesen (Lesung vom Mittag ergab die Liste), deshalb „fertig“ gleich mit dem Registerinhalt um 14:40:12. | Gateway-Teil von B12 nicht ausgelöst. |
| E-Mail-Adressen | 14:53:33 „läuft“, 14:53:56 „fertig“. Auch die mittags abgelaufene Stufe des Vorgangs `d8046d3b` wurde nachgeholt (14:57:18). | In Ordnung. |

Endstand in „Meine Firmen“: alle sechs Stufen „fertig“.

Am Rand des Kontroll-Laufs:
- Für die Jahresabschlüsse lagen zwei Aufträge vor (Import und Wiederaufnahme). Der
  zweite wurde als frisch übersprungen, während die Stapel des ersten noch gespeichert
  wurden; die Liste zeigte für etwa eine Sekunde den Stand des Mittagslaufs, dann
  „fertig“ (siehe B14 und B15).
- Nach dem Netzabriss bestätigte der Struktur-Producer eine Nachricht der alten
  Verbindung; der Broker schloss den Kanal (406, unknown delivery tag), der Producer
  verband sich neu. Im Kontakt-Producer dieselbe Lage als unbehandelte Ablehnung in
  `@ava/event` (`client.js:146`, „reading 'ack'“). Beide liefen weiter; nicht untersucht.

Am Rand:
- Der lokale Entwicklungs-Build startet keinen E-Mail-Producer („company-email not
  vendored“). Die E-Mail-Stufe blieb offen; die Wiederaufnahme setzte sie um 13:29:34 auf
  „läuft“, ohne dass jemand sie bearbeitet (siehe B14). Die installierte AVA hat den
  E-Mail-Producer; ob ihre Wiederaufnahme die Stufe nachholt, ist nicht geprüft.
- Stufen, die noch in der Warteschlange stehen, zeigen in der Firmenliste bis zum Start
  des Producers den Stand des vorigen Laufs („fertig“).
- Die Liste lädt alle 30 Sekunden neu, aber nur in einem sichtbaren Fenster; im
  verdeckten Fenster der Probe stand sie deshalb minutenlang.

**Folgen:** Ein Workflow, der auf „Kontakte fertig“ wartet, wartet jetzt bis zum
echten Ende des Kontakt-Laufs (bisher bis zur ersten ausgewerteten Seite). Die
Firmenliste zeigt nach einem gescheiterten Neu-Lauf rot, auch wenn ältere Daten da
sind. Offen: Die Abfrage der Firmenliste unterscheidet weiter nicht nach
Organisation.

## B14 Wiederaufnahme beim Start erreicht die Producer nicht (Befund 14.12.; der Teil „nie geplante Stufen“ ist am 15.12. gebaut, nicht committet)

Stand 14.12. nachmittags: am Code und am Protokoll der App geprüft. Nichts gebaut,
keine App gestartet. Protokoll: `~/Library/Logs/@ava/desktop/ava-main.log` mit vier
Vorgängern (ab 05.11.; enthält Starts der installierten App und des Arbeitsstands).
Kürzel: `D/` = `services/desktop/src`, `G/` = `services/db-gateway/src`. Nicht
eingesehen: der Broker und die Protokolle von Gateway und master-data; was daran
hängt, steht unter „Offen“.

**Ergebnis:**
1. Die gelben Punkte vom 14.12. erzeugt die Wiederaufnahme selbst. Sie stößt Stufen
   an, die es in dem Vorgang nie gab: `verflechtungen:BADOEYNHAUSEN_HRB_3739:mxm9f72n`
   ist ein Register-Vorgang. Publikation, Website, Profil, Kontakt und E-Mail waren
   für die Holding `BADOEYNHAUSEN_HRB_18811` nie geplant.
2. Der Gateway setzt eine Stufe auf „läuft“, sobald sein Veröffentlichen keinen
   Fehler wirft. Ob jemand das Ereignis bekommt, prüft niemand; die App zählt jede
   Antwort als „neu angestoßen“.
3. Die Wiederaufnahme wartet auf nichts. Sie veröffentlicht bei jedem Start, bevor
   die Producer ihre Warteschlangen gebunden haben, und rund 5 Sekunden nach der
   Anmeldung startet die App alle Producer ein zweites Mal.
4. Vermutung (b) trifft nicht zu: Ein vom Neustart beendeter Producer verliert
   keinen Auftrag. Vermutung (a) trifft nur zu, wenn die Warteschlange nicht mehr
   existiert; das ist für den 14.12. die einzige Erklärung im Code, am Broker aber
   nicht nachgesehen.

**Der Start vom 14.12., 08:33 UTC, Stufe für Stufe** (Arbeitsstand; die Sitzung davor
endete am 13.12. um 19:54:02, also 12 h 39 min Pause; Anmeldung 08:33:21,0;
Protokollzeilen 74518–74562):

| Stufe | „resumed“ | Warteschlange gebunden | Was geschah |
|---|---|---|---|
| Publikation | 22,925 | 23,692 | Über master-data veröffentlicht, 0,8 s vor dem Binden. Nie zugestellt. Stufe „läuft“. |
| Website | 23,260 | 23,534 | Vom Gateway veröffentlicht, 0,3 s vor dem Binden. Nie zugestellt. Stufe „läuft“. |
| Profil | 23,560 | 23,774 | Zwei Ereignisse geplant: das eine braucht eine Website-Adresse (fehlt bei der Holding), das andere hat keinen Empfänger (siehe Frage 4). Stufe „läuft“. |
| Kontakt | 23,840 | 23,502 (davor) | Warteschlange war gebunden, trotzdem kein Auftrag: Der Gateway hatte nichts zu veröffentlichen (keine Website-Adresse). Stufe bleibt „offen“, die App meldet „resumed“ und stößt beim zweiten Start (08:40:04) wieder an. |
| E-Mail | 24,137 | – | Veröffentlicht. Im Arbeitsstand gibt es den Producer nicht („company-email not vendored“, 08:33:19,2). Stufe „läuft“. |

Das ergibt die vier gelben Punkte (Publikation, Website, Profil, E-Mail). Am 14.12.
steht bis 08:41 bei keinem Producer ein „received runId“. Der Zähler der App
bestätigt das Bild: Kontakt 2 Anstöße, die anderen vier je 1 (`auto-neustarts.json`).
Bei Profil und Kontakt ist das Verhalten des Gateways aus dem Ausbleiben des Auftrags
und aus dem Code geschlossen; die Antwort des Gateways steht nicht im Protokoll.

**Die sechs Fragen:**

1. **Wann läuft die Wiederaufnahme, worauf wartet sie?** `maybeRunResumeSweep`
   (`D/core/bootstrap.ts:303`–`313`) prüft nur „angemeldet“. Aufgerufen wird sie
   direkt hinter der Schleife, die die Producer startet, ohne auf deren Start zu
   warten: beim Anmelde-Ereignis (`:400`, `:412`) und nach dem Datenbankstart
   (`:4865`, `:4881`); die stille Anmeldung (`:4822`) gewinnt. Der Satz im Dateikopf
   („after the producer supervisors are healthy“, `D/main/producer-resume.ts:9`) ist
   nicht umgesetzt. Ihr Vorsprung ist nur die Dauer ihrer eigenen Leseanfragen
   (Vorgangsliste, dann je Vorgang die Stufenmatrix, `producer-resume.ts:204`, `:247`),
   im Protokoll 1,5 bis 5 Sekunden. Auch „ready“ des Supervisors hieße nicht
   „gebunden“: Er prüft nur, ob der HTTP-Port antwortet
   (`D/main/producer-supervisor.ts:646`, `:896`–`:922`). Die Producer melden HTTP
   rund 0,5 s vor dem Binden (08:33:22,995 gegen 23,502); auch ihre
   Bereitschaftsprobe steht schon beim HTTP-Start (`website/src/web/api/server.ts:29`).
2. **Was löst „credentials changed (betreiber-spuren)“ aus?** Nach der Anmeldung
   wartet `organisation.ts` 4 Sekunden (`D/main/organisation.ts:256`–`:262`), fragt
   dann `whoami` und `/v1/tenants/me` ab (`:98`, `:211`) und ruft `onOrgProviders`
   (`:218`). Dort lädt die App die Betreiber-Spuren und vergleicht sie mit dem Stand
   im Speicher (`bootstrap.ts:578`–`:588`, `:4114`). Der Stand beginnt bei jedem
   Start mit `null` (`:576`), das erste Laden gilt also immer als Änderung. Folge:
   0,5 s später werden alle Producer beendet und neu gestartet (`:3557`–`:3594`).
   Im Protokoll bei 172 von 172 Starts seit 05.11., im Median 4,7 s nach der
   Anmeldung (höchstens 9,2 s). In der installierten App gilt derselbe Ablauf: Der
   Weg hat keine Abzweigung für die verpackte App, und die installierten Starts im
   Protokoll zeigen ihn genauso (siehe Gegenproben).
3. **Warteschlangen und Bestätigung.** Alle fünf Producer legen ihre Warteschlange
   über dieselbe Datei an (`…/infrastructure/utils/per-user-routing.ts:58`–`:61`,
   `:87`; in allen fünf Submodulen gleich): Name `upsert-<producer>-<Nutzer>`, ohne
   weitere Angaben, also dauerhaft, nicht exklusiv, kein Löschen beim Trennen. Dazu
   `x-expires` und `x-message-ttl` von je 6 Stunden: Die Warteschlange verschwindet,
   wenn sie 6 Stunden niemand nutzt, mit ihr die Bindung. Aufrufe:
   `company-publication/…/compute-worker.ts:155`, `website/…:182`,
   `company-contact/…:206`, `structured-content/…:387`, `company-profile/…:105`.
   Der Austausch ist vom Typ „topic“, je Kanal ein Auftrag gleichzeitig
   (`packages/events/src/amqp/client.ts:44`, `:123`), Abholen ohne automatische
   Bestätigung (`:182`). Bestätigt wird erst nach der Arbeit, im `finally` des
   Handlers: `company-publication/…:575`, `website/…:762`, `company-contact/…:1199`,
   `structured-content/…:981`, `company-profile/…:275`. Endet der Prozess vorher,
   stellt der Broker den Auftrag wieder zu. Die Producer laufen mit einer etwas
   neueren gebauten Fassung der Bibliothek (`node_modules/@ava/event/dist`); in den
   genannten Punkten ist sie gleich.
4. **Veröffentlichen beim `/retry`.** Die Route (`G/routes/v1/transactions.ts:1575`)
   schickt Register und Publikation an master-data (`:1508`, `:1509`, `:1697`;
   dort `master-data/…/retry-stage/retry-stage-command.ts:116`–`:131`) und
   veröffentlicht die übrigen selbst (`G/lib/retry-publish.ts:159`, `:178`, `:230`,
   `:257`, `:338`), jeweils mit dem Nutzer am Schlüssel
   (`G/lib/per-user-routing.ts:13`). Veröffentlicht wird ohne „mandatory“, ohne
   Bestätigung des Brokers (`packages/events/src/amqp/client.ts:142`–`:163`). Ist
   keine Warteschlange gebunden, verwirft der Broker das Ereignis ohne Meldung.
   Danach setzt die Route „läuft“, wenn mindestens ein Ziel keinen Fehler warf
   (`transactions.ts:1793`–`:1829`), und antwortet immer mit 202, das Ergebnis steht
   nur im Feld `ok` (`:1900`). Die App liest das Feld nicht
   (`producer-resume.ts:331`–`:345`). Zwei Ziele können nie ankommen: Für das Profil
   veröffentlicht der Gateway zusätzlich `structuredContent.createCompanyProfile`
   (`transactions.ts:1525`–`:1528`, `retry-publish.ts:163`–`:179`); diesen Schlüssel
   bindet kein Producer (company-profile bindet nur `website.createCompanyProfile`,
   `company-profile/…:108`). Und alle Retry-Ereignisse tragen die volle Dienstliste
   (`retry-publish.ts:45`–`:51`, `retry-stage-command.ts:37`–`:43`); der Marker
   „verflechtungen“ (`master-data/…/companies-internal-controller.ts:195`) geht
   dabei verloren.
5. **Welche Ursache?** Eine dritte, davor und darüber: Die Wiederaufnahme hält
   Stufen für hängend, die nie begonnen haben. Für einen Register-Vorgang gibt es
   nur beim Register eine Zeile; die Matrix meldet die anderen Stufen als „offen“
   ohne Zeitstempel (`transactions.ts:1227`–`:1230`), und genau das gilt der App als
   hängend (`producer-resume.ts:40`, `:263`–`:267`). Ein normaler Import legt dagegen
   für jede Stufe eine Zeile an (`G/lib/entity-progress-seed.ts`, aufgerufen aus
   `G/routes/v1/imports.ts:238`, `:435`, `:671`, `:827`). Seit 03.12. waren 71 von 85
   Wiederaufnahmen solche nie geplanten Stufen (51 aus Verflechtungen, 20 aus der
   Nachholung `gesellschafterlisten:…`). (a) gilt am 14.12. für Publikation und Website:
   veröffentlicht vor dem Binden, nie zugestellt. (b) ist widerlegt, siehe
   Gegenproben.
6. **Was fängt es heute auf?** Zwei Dinge, beide nach rund 30 Minuten. Der Lauf alle
   15 Minuten (`bootstrap.ts:326`, `:334`–`:357`) startet den Producer neu und stößt
   erneut an, wenn „läuft“ älter als 15 Minuten ist (`producer-resume.ts:66`,
   `:270`–`:289`, `:308`). Beim ersten Lauf nach dem Start fehlen dafür ein bis zwei
   Sekunden (gleiche 15 Minuten für Takt und Schwelle), er greift also erst beim
   zweiten. Höchstens zwei Anstöße je Stufe, der Anstoß beim Start zählt schon mit
   (`:76`, `:275`, `:342`). Unabhängig davon setzt der Gateway alles, was 30 Minuten
   ohne Lebenszeichen „läuft“, auf „fehlgeschlagen“ („Zeitüberschreitung …“,
   `G/lib/stuck-progress-reaper.ts:62`–`:74`, alle 5 Minuten). Aus dem falschen Gelb
   wird so ein falsches Rot. Nicht beobachtet (die App lief am 14.12. nur gut 6 Minuten
   und gut 1 Minute), aus dem Code abgeleitet.

**Gegenproben aus dem Protokoll:**

| Start (UTC) | Pause davor | Was es zeigt |
|---|---|---|
| 13.12. 19:48, Arbeitsstand | 2 h 31 min | Website für `…BIELEFELD_HRB_39145` angestoßen 19:48:38,87, gebunden 39,30, „received“ 39,37: Das Ereignis lag in der Warteschlange. Neustart 39,51, zweite Instanz gebunden 41,87, „received“ desselben Auftrags 41,94: Der Broker stellt nach dem Beenden neu zu. |
| 13.12. 17:11, installiert (v0.1.1007) | 28 min | Anmeldung 17:12:00,26, Anstöße 02,38–03,94, Bindung 03,25–04,09, Neustart 04,91, danach nehmen Kontakt, Website und Profil ihre Aufträge ein zweites Mal an (06,93–07,22). Gleiche Reihenfolge wie im Arbeitsstand. |
| 13.12. 08:26, installiert (v0.1.1006) | 11 h 23 min | Wiederaufnahme fertig 08:26:46,85 (nichts anzustoßen), Neustart 47,20, erste Bindung überhaupt 49,66 bis 54,95. Ein Anstoß wäre hier 3 bis 8 Sekunden vor dem Binden gekommen. |
| 16.11. 07:30, installiert (v0.1.969) | 44 h 47 min | Spricht gegen das Ablaufen: Register und Publikation angestoßen 07:30:28,3/28,6, gebunden erst 33,6/33,9, beide Aufträge kamen 0,05 s nach dem Binden an. |

Über alle 14 Starts seit 10.11., bei denen etwas angestoßen wurde (8 installiert,
6 Arbeitsstand): Jedes Mal ging mindestens ein Anstoß vor dem ersten Binden raus.
Bei 10 nahmen die Producer in den ersten zwei Minuten trotzdem Aufträge an. Leer
blieben vier Starts, alle im Arbeitsstand: 19.11., 01.12. und zweimal 14.12.

**Nachtrag 14.12. mittags, echter Lauf der Hauptsitzung** (Arbeitsstand v0.1.1009,
Start 12:14:26 UTC, Protokollzeilen 74968 ff.). Er bestätigt drei Punkte direkt:
- **Reihenfolge:** Wiederaufnahme fertig 12:14:31,92 („no stuck stages“), erste
  Bindung 32,39, Neustart 33,91.
- **„Läuft“ ohne Empfänger, ganz ohne Frage der Reihenfolge:** Der 15-Minuten-Lauf
  stieß um 12:29:31–39 16 Stufen an (Zeilen 75568–75621), 15 davon nie geplant: fünf
  für die Holding `GUETERSLOH_HRB_4020` aus `verflechtungen:GUETERSLOH_HRB_4013:mxn8qhbd`,
  zehn für zwei Firmen aus der Nachholung. Alle Warteschlangen waren gebunden. Für
  die Holding kamen Publikation und Website an (beide „übersprungen: bereits
  verarbeitet“, Website ohne Adresse). Profil und Kontakt kamen nicht an. Laut
  Hauptsitzung zeigt die Liste Profil und E-Mail danach gelb, ohne dass jemand
  arbeitet. Das deckt sich mit dem Schluss vom Morgen zu Profil und Kontakt.
- **Echte Arbeit für nie geplante Stufen:** Für die beiden Firmen der Nachholung hat
  der Kontakt-Producer die Website neu durchsucht, `BADOEYNHAUSEN_HRB_7986` mit
  6 Seiten und 7 Personen in 66 s, `BADOEYNHAUSEN_HRB_4330` mit 10 Seiten und
  38 Personen in 3 min 19 s (Zeilen 75764, 76014). Der Vorgang sollte nur die
  Gesellschafterliste nachholen.

Die 16. Stufe war eine E-Mail-Stufe eines normalen Imports; sie hängt im Arbeitsstand
nur, weil er keinen E-Mail-Producer startet.

**Betrifft das die installierte App?** Ja, in drei von vier Punkten sicher: die
Reihenfolge (Wiederaufnahme vor dem Binden), der zweite Producer-Start bei jedem
Start und das Anstoßen nie geplanter Stufen samt „läuft“ ohne Empfänger. Nicht
gezeigt ist für die installierte App der Verlust eines Ereignisses. Das hängt an der
Frage, ob die Warteschlange nach 6 Stunden wirklich weg ist (14.12. spricht dafür,
16.11. dagegen). Nur der Arbeitsstand hat zusätzlich keinen E-Mail-Producer.

**Schlimmer als das Gelb:** Kommen die Ereignisse an, verarbeiten die Producer die
nie geplanten Stufen wirklich. Am 13.12. um 19:48 nahmen Website- und
Publikations-Producer die Holding `BIELEFELD_HRB_39145` aus einem
Verflechtungs-Vorgang an, am 13.12. um 17:12 liefen für `ARNSBERG_HRB_12408` aus
der Nachholung alle fünf Folgestufen. Der Plan sagt für Firmen-Gesellschafter das
Gegenteil (nur Register, kein Modellverbrauch;
`structured-content/…/compute-worker.ts:428`–`:431`). Am 14.12. um 12:29 lief so für
zwei Firmen der Nachholung ein voller Kontaktlauf (siehe Nachtrag). Was das an
Modell- und Suchkosten ausmacht, ist nicht gemessen.

**Vorschlag, in dieser Reihenfolge:**

1. **Nur anstoßen, was zum Vorgang gehört (zuerst).** Gateway: Vorgänge, die er
   selbst als Register-Vorgang anlegt (Verflechtungen, Nachholung, Vorprüfung, alle
   über `kurzwegAnstossen`, `G/lib/verflechtungen.ts:95`, `:132`,
   `G/lib/gesellschafterliste-nachholung.ts:112`), lassen in `/retry` nur das
   Register zu; die Route ist die gemeinsame Stelle aller Auslöser
   (`transactions.ts:1594`). Die Matrix meldet die übrigen Stufen dort als
   „übersprungen“ statt „offen“. App: Stufen ohne eigene Zeile (offen ohne
   Zeitstempel) nicht anstoßen; das wirkt auch gegen ein älteres Gateway. Aufwand:
   Gateway ein halber bis ein Tag, App ein halber Tag mit Test.
2. **„Läuft“ nur, wenn jemand zuhören kann; Antwort ehrlich auswerten.** Das
   Profil-Ziel ohne Empfänger streichen oder nicht als Erfolg zählen. Die App zählt
   nur `ok: true` als angestoßen, erhöht nur dann den Zähler und schreibt den Grund
   ins Protokoll. Aufwand: ein halber Tag. Gründlicher, getrennt zu entscheiden: Der
   Gateway veröffentlicht mit „mandatory“ und Rückmeldung des Brokers und setzt
   „läuft“ nur bei Zustellung. Das deckt auch Anstöße ab, während die App zu ist.
   Aufwand: etwa ein Tag, weil die Ereignis-Bibliothek das nicht anbietet; der Weg
   über master-data (Register, Publikation) bliebe zunächst ohne.
3. **Reihenfolge im Start.** (a) Betreiber-Spuren vor dem ersten Producer-Start
   laden, mit kurzer Frist als Rückfall. Dann entfällt der zweite Start bei jedem
   App-Start; heute startet jeder Producer zweimal und verwirft die ersten Sekunden
   Arbeit. (b) Wiederaufnahme erst, wenn kein Zugangsdaten-Neustart aussteht und
   jeder betroffene Producer „gebunden“ gemeldet hat. Signal: die Zeile „Bound queue
   + listener for …“, die der Supervisor schon mitliest
   (`producer-supervisor.ts:614`–`:624`), oder sauberer die Bereitschaftsprobe erst
   nach dem Binden setzen. Stufen, deren Producer lokal nicht läuft (nicht
   installiert, pausiert, Register nicht erreichbar, Worker-Modus), nicht anstoßen.
   Höchstens etwa 60 Sekunden warten. Dieselbe Bedingung für den Neustart im
   15-Minuten-Lauf. Aufwand: ein bis anderthalb Tage.
4. **Bestätigung erst nach der Arbeit:** ist in allen fünf Producern schon so,
   nichts zu tun.
5. **Auffangregel schärfen (klein):** Schwelle knapp unter den Takt legen (14 statt
   15 Minuten), damit der erste Lauf greift. Ein bis zwei Stunden.

Zusammen drei bis vier Tage, Gateway und Desktop über einen Kandidaten; master-data
und die Producer bleiben unberührt, solange „mandatory“ und die Bereitschaftsprobe
nicht gewählt werden.

**Risiken:**
- Schritt 3 ohne Schritt 1 vergrößert den Schaden: Dann kommen die Aufträge für nie
  geplante Stufen zuverlässig an, und jede Holding aus den Verflechtungen wird nach
  dem nächsten Start voll verarbeitet. Deshalb Schritt 1 zuerst oder im selben
  Kandidaten.
- Schritt 1 in der App verlässt sich darauf, dass ein Import für jede Stufe eine
  Zeile anlegt. Das Anlegen läuft nach bestem Bemühen (`entity-progress-seed.ts`,
  Fehler werden nur protokolliert). Scheitert es, nähme die App die Stufen dieses
  Imports nicht mehr auf; dann zeigt die Matrix sie weiter als „offen“.
- `/retry` antwortet künftig öfter mit „nicht Teil des Vorgangs“ oder „kein
  Empfänger“. Das trifft alle Auslöser (Chat-Werkzeug, Auffrischung, Heartbeat,
  MCP); Lösungskarte und Prüfsatz mitziehen.
- Schritt 3a macht den ersten Producer-Start von einem weiteren Gateway-Aufruf
  abhängig; mit Frist bleibt es beim heutigen Verhalten, wenn der Gateway nicht
  antwortet.
- Altbestand: Stufen, die heute schon fälschlich „läuft“ oder „fehlgeschlagen“
  zeigen, verschwinden nicht von selbst. Bereinigen hieße in Prod schreiben, nur
  nach Freigabe.

**Offen, nur am laufenden System zu belegen:**
- Existieren die Warteschlangen eines Nutzers nach mehr als 6 Stunden noch? In der
  Broker-Verwaltung nachsehen (Liste `upsert-*-<Nutzer>` morgens vor dem ersten
  Start). Das entscheidet, ob am 14.12. Publikation und Website daran verloren
  gingen, und klärt den 16.11. (bis 23.11. gab es noch `headless-ava` auf Fly; ob
  sie lief und mit welchem Konto, ist nicht geprüft).
- Antworten des Gateways vom 14.12., 08:33:22–24 und 08:40:04 (Feld `dispatched`):
  bestätigt oder widerlegt die Schlüsse zu Profil und Kontakt für den Morgen. Für
  eine andere Holding ist dasselbe Verhalten mittags direkt beobachtet (Nachtrag).
- Hat die Holding `BADOEYNHAUSEN_HRB_18811` eine Zeile in `Website`? (Lesende
  Abfrage; angenommen ist „nein“.)
- Stand der vier Stufen nach 30 Minuten: Erwartet ist „fehlgeschlagen“ mit
  „Zeitüberschreitung“.
- Vorprüfung der Kontaktstrecke: gleicher Mechanismus laut Code, im Protokoll kein
  Fall.

## B14, Teil „nie geplante Stufen“: gebaut am 15.12. nachts (Joyce: „Ja, B14 beheben“; nicht committet)

**Ursache am Code:** Die Pipeline-Ansicht eines Vorgangs
(`G/routes/v1/transactions.ts`, `/v1/transactions/:id/pipeline`) bildet je Firma eine
Zeile, sobald irgendeine Stufe einen Stand hat, und zeigt jede Stufe ohne eigene Zeile
als „wartet“. In einem Kurzweg-Vorgang (nur Handelsregister) gilt das für fünf von sechs
Stufen. Die Wiederaufnahme der App (`D/main/producer-resume.ts`) liest diese Ansicht,
hält „wartet“ für hängengeblieben und stößt jede Stufe über die Retry-Route an. Die
veröffentlicht den vollen Auslöser.

**Umgesetzt:**
1. Gateway, neues Modul `G/lib/kurzweg-vorgang.ts`: erkennt Kurzweg-Vorgänge an ihrer
   Kennung (`gesellschafterlisten:`, `entscheider-kette:`, `verflechtungen:`,
   `vorpruefung:`, `register-kurzabruf:`). In der Pipeline-Ansicht eines solchen
   Vorgangs gilt eine Stufe außer dem Register, die nur „wartet“, als übersprungen. Das
   wirkt für jede App-Version, sobald das Gateway freigegeben ist.
2. Desktop: Die Wiederaufnahme nimmt Kurzweg-Vorgänge gar nicht mehr auf
   (`istKurzwegVorgang`). Das wirkt mit der neuen App auch gegen ein älteres Gateway.

**Bewusst nicht geändert: die Retry-Route.** Eine Sperre dort (zuerst gebaut, wieder
entfernt) hätte gewollte Läufe abgewiesen: Auffrischung, „Website festlegen“ und das
Werkzeug `retry_stage` nehmen den jüngsten Vorgang einer Firma nur als Träger, und das
kann ein Kurzweg-Vorgang sein. Die Registerstufe einer Firma wäre nach einer Nachholung
nie mehr aufgefrischt worden. Die Schutzmechanismen der Route (Erzwingen nur für AVA
und Admins, Frische, Kontingent, pausierte Firmen) bleiben, wie sie sind.

**Geprüft:** neuer Test `test:kurzweg-vorgang` (sechs Fälle), Kennungen der Nachholung
gegen die Regel in `test:entscheider-nachholen`, `test:neustart-grenze` um den Fall
erweitert (nur der gewöhnliche Import wird gelesen und wiederaufgenommen).
Gateway-Typprüfung, 36 von 38 Testskripten grün; Desktop-Typprüfung, Build, 67 von 70
Testskripten grün. Die roten (Gateway: `test-personen-abgleich`, `test-quota-resume`;
Desktop: `test-auffrischung`, `test-hintergrundaufgaben`, `test-suggestions`) berühren
keine geänderte Datei; Tests und Quellen dort sind seit Oktober und November auseinander.
**Im Echtlauf belegt (15.12., 23:30 Uhr, Kandidat v0.1.1014, Staging-Gateway
`2133ccb0`):** Start der lokalen App mit demselben Nachhol-Vorgang wie in der Probe.
Wiederaufnahme: „scanned 5 transaction(s); no stuck stages to resume“ (mit v0.1.1013:
11 Vorgänge gelesen, 10 Stufen angestoßen). In zweieinhalb Minuten bekam kein Producer
einen Auftrag. Die Pipeline-Ansicht des Nachhol-Vorgangs zeigt über das Staging-Gateway
keine wartende Stufe mehr; bei Horstmann und NEURON steht nur das Register als fertig,
der Rest als übersprungen. Die Ansicht zeigt auch das Ausmaß vorher: 17 Firmen im
Vorgang, bei den meisten sind Website, Kontakte, E-Mail und Jahresabschlüsse als
gelaufen vermerkt, obwohl nur die Gesellschafterliste nachzuholen war.

**Rest (nicht gebaut):** Hängt die Registerstufe selbst in einem Kurzweg-Vorgang, stößt
eine ältere App sie weiter über die Retry-Route an, samt Folgestufen. Ebenso wiederholt
der Heartbeat eine gescheiterte Registerstufe dort als vollen Lauf.

## B15 Ein abgebrochener Lauf gilt als verarbeitet (Befund 14.12., umgesetzt, v0.1.1010 in Produktion seit 14.12.)

**Beobachtet im Kontroll-Lauf (Schirmer Maschinen GmbH, Vorgang `7943a63c`):** Der
Kontakt-Lauf begann um 14:39:00 und sendete zwei Zwischenstände (Datenschutz 14:39:13,
Referenzen 14:39:24, beide ohne Personen). Dann wurde die App beendet. Nach dem Neustart
kam der Auftrag zweimal neu an (14:39:50 und 14:40:12) und wurde beide Male übersprungen:
„bereits verarbeitet vor 0 Tag(en) (Frist 7 Tage)“. Die Schritte nach den beiden
Zwischenständen (LinkedIn-Abruf, Websuche, Profil-Prüfung, Aufräumen) liefen in diesem
Lauf nicht. Bei Schirmer ohne Schaden, weil der Mittagslauf vollständig war.

**Zweiter Fall im Protokoll des Kontakt-Producers (13./14.12. durchsucht):**
`AUGSBURG_HRB_37716` aus der Nachholung der Gesellschafterlisten. Der Lauf begann am
13.12. um 20:53 Uhr, sendete fünf Zwischenstände und endete ohne Aufräum-Ereignis; ein
neuer Kontakt-Auftrag für die Firma kam seitdem nicht an. Ob dort Kontakte fehlen, ist
nicht geprüft. Weitere Fälle gibt es in den beiden Tagen nicht.

**Ursache:** Der Gateway stempelt die Frische einer Stufe nach JEDEM gespeicherten
Persist-Ereignis (`G/lib/persist-bus.ts`, `recordFreshness` im Rahmen um jeden Konsumenten),
auch nach einem Zwischenstand. Die Vorprüfung der Producer liest genau diesen Stempel
(`/v1/companies/:id/state`, `company-contact/…/fresh-skip.ts`). Ein Lauf, der nach dem
ersten Zwischenstand endet (App geschlossen, Rechner zugeklappt, Absturz, Netz weg), gilt
deshalb sieben Tage lang als verarbeitet.

**Einordnung:** Das Verhalten ist älter als B13 (vorher stand zusätzlich der Punkt nach
dem ersten Persist auf Grün). Mit B13 bleibt der Punkt richtig gelb, der Stempel aber
behauptet weiter „verarbeitet“. Betroffen sind alle Stufen mit Zwischenständen: Kontakte
(Minuten zwischen erstem und letztem Ereignis, also das größte Fenster),
Jahresabschlüsse (Sekunden). „Neu verarbeiten“ löscht die Stempel und hilft im
Einzelfall; ein neu zugestellter oder wieder aufgenommener Auftrag wird dagegen von der
Vorprüfung übersprungen (so beobachtet).

**Erster Vorschlag, geprüft und verworfen:** den Stempel nur mit dem schließenden Ereignis
setzen. Der frühe Stempel ist heute der einzige Schutz gegen doppelte Arbeit: Kommt
derselbe Auftrag zweimal an (Import und Wiederaufnahme, siehe B14; am 14.12. bei fast
jedem Lauf), überspringt die Vorprüfung den zweiten nur, weil der erste schon gestempelt
hat. Ohne frühen Stempel liefe der zweite Auftrag vollständig, samt LinkedIn-Abruf. Dazu
kommt: Die Schranke des Gateways lässt die weiteren Ereignisse eines Laufs nur durch,
weil der Stempel dessen Lauf-ID trägt (`gatePersist`, „same run“).

**Umgesetzt (v0.1.1010): der unterbrochene eigene Lauf wird erkannt.**
Der Stempel bleibt, wie er ist.
1. **Gateway, Leseroute** `G/routes/v1/company-state.ts` mit `?runId=`: Nennt der
   Producer seinen Lauf und hat genau dieser Lauf den Stempel gesetzt, ohne dass seine
   Stufe im Vorgang abgeschlossen wurde, meldet die Route `eigenerLauf`. „unterbrochen“:
   Stufe gescheitert oder seit mehr als 6,5 Minuten ohne Lebenszeichen (Producer melden
   sich alle 5 Minuten). „unklar“: das letzte Zeichen ist jünger. Regel in
   `G/lib/eigener-lauf.ts`. Der Stempel eines fremden Laufs zählt wie bisher; ohne
   `?runId=` ändert sich nichts.
2. **Kontakt-Producer** (`company-contact`): Die Vorprüfung läuft jetzt vor dem ersten
   „läuft“ und nennt den eigenen Lauf. „unterbrochen“: Der Lauf setzt neu an. „unklar“:
   Er fragt bis zu 8 Minuten lang alle 30 Sekunden nach; meldet sich der Lauf weiter,
   lebt er an anderer Stelle (zweite Instanz desselben Kontos), und der Auftrag wird
   ohne Meldung verworfen.
3. **Doppelter Auftrag nach dem Ende eines Laufs:** Der Prozess merkt sich 30 Minuten
   lang, welche Läufe er selbst abgeschlossen hat, und verwirft einen zweiten Auftrag
   dafür ohne Meldung. Bisher meldete der zweite „übersprungen“, bevor der Gateway die
   letzten Ergebnisse gespeichert hatte. Am 14.12. stand die Kontakt-Stufe von
   `BERLINCHARLOTTENBURG_HRB_53230` deshalb 66 Sekunden lang auf „übersprungen“, während
   50 LinkedIn-Personen noch in der Warteschlange lagen. „Übersprungen“ zählt für
   Workflows als fertig (`D/main/transaction-pipeline.ts`); ein wartender Schritt wäre
   in dieser Zeit weitergelaufen. Ein erzwungener Neustart der Stufe läuft weiter durch,
   weil er den Stempel löscht.

**Deckt ab:** Neuzustellung nach dem Schließen oder Absturz der App, Wiederaufnahme
desselben Vorgangs, neuer Versuch nach einem gescheiterten Lauf. Nach einem Neustart
dauert es bis zu 6,5 Minuten ab dem letzten Lebenszeichen, bis der Lauf neu ansetzt.

**Deckt nicht ab:**
- Ein unterbrochener Lauf, dessen Vorgang nie wieder aufgenommen wird, und danach ein
  ANDERER Vorgang für dieselbe Firma innerhalb von sieben Tagen: weiter „frisch“.
  Dafür müsste auch die Schranke im Persist-Bus den toten Stempel erkennen.
- Website (Recherche folgt) und Handelsregister (Gesellschafterliste folgt): dieselbe
  Lage, andere Mechanik (Recherche und Liste führen eigenen Stand). Die Gateway-Regel
  ist allgemein, die Producer müssten nur ihren Lauf nennen.
- Jahresabschlüsse: Das Fenster zwischen Hauptereignis und letztem Stapel sind
  Millisekunden; der doppelte Auftrag meldet dort weiter kurz „übersprungen“.
- Läuft dieselbe Firma gleichzeitig in zwei Vorgängen, meldet der zweite weiter
  „übersprungen“, während der erste noch arbeitet.

**Prüfung:** `test:eigener-lauf` im Gateway (zwölf Fälle, darunter die beiden Befunde),
Typprüfung in Gateway und Kontakt-Producer. Anders als Änderungen am Persist-Bus ist
die Leseroute **im Staging prüfbar**: Kontakt-Lauf anstoßen, App nach dem ersten
Zwischenstand beenden, neu starten; der Lauf muss nach der Wartezeit neu ansetzen und
bis zum Ende durchlaufen.

**Probe im Staging, 14.12. abends (Joyce: „Ja, Schirmer“; Vorgang `afe05a37`, lokale App
als „Staging · v0.1.1010“, Staging- und Prod-Gateway `662b52ca`; die Freigabe war um
17:49 Uhr gelaufen, was ich während der Probe nicht geprüft hatte):
bestanden.**

| Zeit | Was geschah |
|---|---|
| 18:09:55 | Kontakt-Lauf beginnt; Punkt „läuft · Website wird nach Ansprechpartnern durchsucht“ |
| 18:10:01, 18:10:08 | zwei Zwischenstände (1 und 9 Personen); der Punkt bleibt „läuft“ |
| 18:10:14 | App mitten im Lauf beendet |
| 18:10:51 | App neu gestartet, Auftrag kommt erneut an: „eigener Lauf ohne Abschluss, letztes Lebenszeichen noch jung — warte, ob er noch lebt“ |
| 18:16:56 | „eigener Lauf wurde nicht abgeschlossen — setze neu an“ (6,5 Minuten nach dem letzten Zeichen) |
| 18:17:02 bis 18:18:24 | acht Zwischenstände; der Punkt bleibt „läuft“, der Vermerk wechselt viermal (Website, LinkedIn-Firmenseite, Profile suchen, Profile prüfen) |
| 18:18:24 | Aufräum-Ereignis, Lauf zu Ende (6 Seiten, 80 Personen) |
| 18:18:25 | Punkt „fertig“ |
| 18:18:24,9 und 18:18:25,0 | zwei doppelte Aufträge: „eben abgeschlossen — Duplikat verworfen“, kein „übersprungen“ |

Damit ist auch der Kern von B13 für die Kontakte direkt gesehen: Grün erst mit dem
Aufräum-Ereignis. Vor dieser Änderung wäre der Auftrag um 18:10:51 übersprungen worden
(so am Nachmittag bei Vorgang `7943a63c`).

Daneben beobachtet, nicht Teil von B15:
- Die Wiederaufnahme hat um 18:09:54 alle Stufen des Vorgangs auf einmal angestoßen
  (B14). Die E-Mail-Stufe war deshalb um 18:09:56 „fertig“, bevor die Kontakte liefen;
  nach dem Kontakt-Lauf lief sie noch einmal (18:18:25).
- Der Website-Lauf (begonnen 18:09:54, mit dem Abbruch beendet) wurde nach dem Neustart
  als frisch übersprungen: die oben genannte Lücke für die Website.
- Die Registerstufe von Schirmer lief in diesem Vorgang nicht: Der Struktur-Producer
  hing bis zum Ende der Probe an einer Firma der Nachholung
  (`BERLINCHARLOTTENBURG_HRB_89069`, Registerportal ohne Download-Knopf, je Versuch
  knapp vier Minuten). Der Auftrag liegt in der Warteschlange.
- Beim Beenden der installierten AVA 0.1.1009 knapp zwei Minuten nach ihrem Start blieb
  ein Struktur-Producer als verwaister Prozess zurück (von Hand beendet).
Die Karte „AVA richtig beenden“ sagt schon zu, dass begonnene Schritte nach dem Start
fortgesetzt werden; für die Kontakte stimmt das erst mit dieser Änderung.

## B16 Geschäftsführender Gesellschafter: da, aber meist „nicht entscheidbar“ (Sprachnachrichten Patrick, 15.12., zu v0.1.1010; umgesetzt im Kandidaten v0.1.1011)

**Was Patrick sagt (zwei Sprachnachrichten, 14:25 und 14:26 Uhr):**
- Die Gesellschafterliste ist nach den ersten Versuchen besser geworden; für ein Urteil
  sind es zu wenige Versuche.
- Ob AVA feststellt, wer geschäftsführender Gesellschafter ist, oder ob das der Workflow
  tun muss, scheint noch nicht bearbeitet. Sein Wunsch: AVA stellt es fest und liefert
  es als Datenpunkt; dann kann der Workflow es einfach abfragen. Ohne das hält er
  weiteres Testen des Workflows für sinnlos und rechnet mit keinem erfolgreichen
  Durchlauf.
- Der Abgleich sei einfach: derselbe Mensch mit demselben Geburtsdatum ist
  Geschäftsführer und steht als Gesellschafter in der Liste. Anteil und „beherrschend“
  wären gut, sind aber nachrangig: Im Zweifel soll die Person trotzdem als
  geschäftsführender Gesellschafter gelten.
- Zeitdruck: Alessandro erwartet am 7.1. Ergebnisse, bis dahin muss der Workflow in
  seiner Grundfunktion stabil laufen.

**Geprüft am Code:** Den Datenpunkt gibt es seit v0.1.1008 (B11 M8), in Produktion seit
14.12.: `G/lib/entscheider.ts`, Route `GET /v1/companies/:id/entscheider`, Werkzeug
`company_entscheider` mit `nur: 'ggf'` (`D/main/agent/tools/companies.ts`), MCP-Bereich
`entscheider`, Bauanleitung für Workflows (`D/main/agent/tools/workflows.ts`) und
Lösungskarte. Je Person: `geschaeftsfuehrenderGesellschafter` (Organ UND beteiligt),
`anteilProzent`, `anteilGesamtProzent`, mittelbare Beteiligung über Holdings. Patricks
Regel (Name und Geburtsdatum in Register und Liste) ist der unmittelbare Fall davon.
Ein Merkmal „beherrschend“ gibt es nicht. Ein vor dem 13.12. gespeicherter Workflow
ruft das Werkzeug nicht von selbst auf; seine Schritte bleiben, wie sie gebaut wurden.

**Geprüft an sieben Firmen aus dem Bestand (15.12., Leseabruf über den Bereich
`entscheider`):** Nur eine liefert einen geschäftsführenden Gesellschafter.

| Firma | Ergebnis | Grund laut Hinweis |
|---|---|---|
| betzemeier automotive software Verwaltungs-GmbH | **ja**: Clemens Betzemeier, 52 % über C. B. Holding, LinkedIn-Profil da | – |
| Schirmer Maschinen GmbH | nicht entscheidbar | Liste der Holding (AFS Holding GmbH) nicht gelesen |
| Horstmann Anlagentechnik GmbH | nicht entscheidbar | Gesellschafterliste nicht gelesen, obwohl die Firma als vollständig verarbeitet gilt |
| betzemeier GmbH | nicht entscheidbar | Gesellschafterliste nicht gelesen (Leseversuch am 14.12. am Registerportal gescheitert) |
| BAKE Immobilien GmbH | nicht entscheidbar | Gesellschafterliste nicht gelesen |
| ATB WATER GmbH | nicht entscheidbar für die mittelbar zu 100 % Beteiligte | gespeicherter Registerabruf (03.12.) enthält die Rolle nicht |
| QUIKK Software GmbH | nicht entscheidbar für die Alleingesellschafterin | gespeicherter Registerabruf enthält die Rolle nicht |

Patricks Eindruck stimmt also in der Wirkung: Die Regel ist da, aber ihr fehlen die
Eingaben. Drei Lücken:
1. **Gesellschafterliste fehlt** bei Firmen, deren Registerstufe vor v0.1.1008 lief. Sie
   kommt nur über die Nachholung (Registerportal: rund zehn Listen je Stunde, am 14.12.
   mehrere Fehlversuche „Baumknoten fehlt: Dokumente zur Registernummer“).
2. **Rolle fehlt** in Registerabrufen von vor dem 12.12. Der Hinweis sagt „kommt mit dem
   nächsten regulären Abruf“, also erst nach Ablauf der Frische.
3. **Liste der Holding fehlt** (B12, offener Punkt): Sie gehört nicht zur Stufe der
   Zielfirma.

**Ursache im Aufbau:** Die Route liest nur (`ladeFelder` ohne `rolleNachholen`, ohne
Anstoßen). Nachholen kann bisher allein die Lead-Prüfung der Kontaktstrecke
(`pruefeLead`, `anstossen`, Rolle einmal in 30 Tagen). Der Workflow-Schritt wartet auf
die Stufen Handelsregister und Kontakte; bei Altbestand sind beide „fertig“, also
wartet er nicht und bekommt „nicht entscheidbar“.

**Umgesetzt (15.12., Joyce: „Ja, B16 bauen“; Kandidat v0.1.1011):**
1. **Die Leseroute nennt, was fehlt.** `GET /v1/companies/:id/entscheider` liefert
   `luecken`: Registerblatt fehlt oder nennt die Rollen nicht, Gesellschafterliste der
   Firma fehlt, Firmen der Beteiligungskette ohne gelesene Liste (`kette`), ein Abruf
   läuft. Ein „läuft“ zählt nur, wenn sich der Lauf in den letzten 45 Minuten gemeldet
   hat (`G/lib/entscheider.ts`, `lueckenNachLaufStand`); der Felder-Lader nennt einen
   offenen Lauf sonst bis zu sieben Tage so, und ein abgebrochener Lauf hätte das
   Nachholen tagelang blockiert. Je Person kommt `beherrschend` dazu (Gesamtanteil über
   50 %), als Zusatzangabe.
2. **Nachholen** über `POST /v1/companies/:id/entscheider/nachholen`
   (`G/lib/entscheider-nachholen.ts`, Recht wie ein Import): Die Firma selbst wird nur
   aus dem Bestand des Nutzers nachgeholt, als „Nachholung“ ohne Kontingent im
   Monats-Vorgang der Gesellschafterlisten. Bis zu drei Firmen der Kette je Aufruf: im
   Bestand ebenso, sonst als Vorprüfung (eigener Zähler der Organisation, kein Eintrag
   in der Firmenliste). Der Weg ist der Register-Kurzabruf der Kontaktstrecke, samt
   neuem Registerabruf bei fehlenden Rollen (einmal in 30 Tagen je Firma).
3. **Bremsen:** dieselbe Firma frühestens nach sechs Stunden erneut, nach drei
   Anstößen einmal am Tag; eine Liste, deren Lesung eben erst gescheitert ist oder
   dauerhaft scheitert, wird nicht erneut verlangt. Was ausgelassen wird, steht mit
   Grund in der Antwort. Das Stundenfenster des Registerportals verwaltet weiter der
   Producer (Warteschlange aus B12).
4. **Das Werkzeug** `company_entscheider` stößt das Nachholen selbst an und fragt alle
   15 Sekunden nach: im Chat bis 90 Sekunden, im Workflow bis 15 Minuten je Firma
   (`warteMinuten` ändert das, `nachholen: false` liest nur). Es wartet nicht bis zur
   Frist, wenn der Lauf zu Ende ist und die Lücke bleibt
   (`D/main/agent/entscheider-warten.ts`). Das Ergebnis nennt `nachgeholt` und, falls
   der Abruf noch läuft, `wartet`.
5. **Bauanleitung für Workflows und Lösungskarte** sagen, dass der Schritt Fehlendes
   selbst holt; kein eigener Schritt zum Nachladen nötig.

Gegenüber einem älteren Gateway liest das Werkzeug wie bisher (keine `luecken`, die
Nachhol-Route fehlt); ein älteres Werkzeug übergeht die neuen Angaben.

**Nicht gebaut:** die Messung an 50 bis 200 GmbHs, eine Antwort an Patrick und der
Umbau seines gespeicherten Workflows. Kontakte ohne gefundene Website holt der Schritt
nicht nach (dafür braucht es die volle Verarbeitung). Über die Fernanbindung (MCP) wird
nur gelesen.

**Prüfung:** `test:entscheider-nachholen` im Gateway (18 Fälle, darunter Horstmann,
ATB WATER und Schirmer), `test:entscheider-warten` im Desktop (10 Fälle),
Gesamtprüfung des Desktops, Kartensuche (389 von 394 im Volltext, 384 von 394 mit
Vektoren; die beiden neuen Fragen treffen). Dabei drei vorhandene Tests berichtigt:
`test:personen` (neues Feld), `test:felder-lader` (hing seit v0.1.1008 am alten
Wortlaut eines Hinweises) und `test:kontaktstrecke` (hing am Tagesdatum und kippte seit
dem 14.12. von selbst).

**Probe im Staging, 15.12., 16:25 bis 16:40 Uhr (Joyce: „Ja, die drei Firmen im Staging
prüfen“; lokale App als „Staging · v0.1.1011“, Staging-Gateway `c22b8c95`, Aufruf der
beiden Routen über die Sitzung der App):**

| Firma | Lücke laut Leseroute | Was das Nachholen tat | Ergebnis |
|---|---|---|---|
| ATB WATER GmbH | Registerabruf ohne Rollen | angestoßen 16:38:02, Stand „läuft“ 16:38:19, neuer Abruf 16:38:59 | **Entschieden nach 62 Sekunden:** Petra Baumann ist Geschäftsführerin und zu 100 % mittelbar beteiligt, also geschäftsführende Gesellschafterin und beherrschend; Murat Ceylan Geschäftsführer ohne Anteil; Melanie Zurheide Prokuristin |
| Schirmer Maschinen GmbH | Liste der AFS Holding GmbH fehlt | Holding angestoßen 16:25:40, Liste 16:27:14 gelesen (2 Gesellschafter) | **Nicht entschieden:** Das Speichern der gelesenen Liste scheitert im Stammdatendienst mit Fehler 500 (B17) |
| Horstmann Anlagentechnik GmbH | Liste fehlt | nicht angestoßen: „Liste ließ sich zuletzt nicht lesen“ | **Nicht entschieden:** Die Liste wurde am 13.12. gelesen und vom alten Leser verworfen („weder Stammkapital noch vollständige Prozentangaben“). Verworfene Listen liest niemand neu (G6 aus B10, offen) |

Belegt: Leseroute, Nachhol-Route, Bestandsprüfung, Zweck „Nachholung“ im
Monats-Vorgang und der neue Registerabruf bei fehlenden Rollen arbeiten. Zwei der drei
Fälle scheitern an Ursachen außerhalb von B16.

**Fehler im eigenen Warten (gefunden an ATB WATER, behoben im Kandidaten v0.1.1012):**
Direkt nach dem Anstoß eines Abrufs wegen fehlender Rollen meldet die Leseroute für
einige Sekunden weder eine Lücke noch „läuft“ (der Anstoß setzt den Merker „Rolle
angefordert“, der Lauf ist noch nicht sichtbar; `felder-lader.ts` zeigt dann denselben
Stand wie nach einem Abruf, der keine Rolle brachte). `nochOffen` wartete in diesem
Fenster nicht; das Werkzeug gab „nicht entscheidbar“ zurück, obwohl der Abruf gerade
startete. Jetzt gilt: Wurde die Firma selbst angestoßen und steht noch eine Person ohne
Urteil da, wartet das Werkzeug den Anlauf von 75 Sekunden ab, auch ohne gemeldete
Lücke. Sind alle entschieden, endet es sofort. Sechs neue Prüfungen in
`D/scripts/test-entscheider-warten.mts` (11 Fälle, grün).

**Kandidat v0.1.1011 nicht freigebbar:** GitHub brach den macOS-Build ab („The job was
not acquired by Runner of type hosted“), das Release blieb ein Entwurf mit 3 von 12
Dateien. Nicht neu gestartet; v0.1.1012 ersetzt ihn.

**Nicht geprüft:** das Werkzeug selbst im Chat oder Workflow. Der Chat der App steht
auf „Voll-auto“, dort hätte das Sprachmodell weitere Werkzeuge ohne Rückfrage
ausgeführt. Das Warten ist damit nur durch den Test belegt.

## Code-Prüfung der ganzen Kette (15.12. nachts, Joyce: „Im Zweifel den Code nochmal prüfen“)

Zwei unabhängige Prüfungen haben den Code gelesen, ohne meine Schlüsse zu kennen: eine
vom Import bis zu den Producern und zum Speicherweg (B17, B18), eine vom
Entscheider-Werkzeug über die Nachholung bis zum Warten im Workflow (B16, G6).
B17 und B18 hielten stand. In der Entscheider-Kette fanden sich Stellen, an denen das
Werkzeug zu früh „nicht entscheidbar“ lieferte. Behoben im Kandidaten v0.1.1013:

| Befund | Wirkung vorher | Jetzt |
|---|---|---|
| Ein zweiter Abruf derselben Firma im selben Monats-Vorgang blieb unsichtbar (ein Endzustand wird nicht auf „läuft“ zurückgesetzt, `G/lib/event-bus.ts`), und ein beschäftigter Producer meldet „läuft“ erst spät | Das Werkzeug wartete nur 75 Sekunden und gab auf; die Liste kam danach | Ein Anstoß des Nutzers gilt 20 Minuten als laufender Abruf, bis danach ein Lauf der Firma endet (`angestossenOffen` in `G/lib/entscheider.ts`, verdrahtet in `mitLaufStand`). Kein Schreibzugriff auf den Stufenstand |
| Nennt erst die frisch gelesene Liste die Holding, stieß das Werkzeug nicht noch einmal an und wartete nicht auf Läufe, die das Gateway selbst gestartet hatte | Firma mit Holding in einem Aufruf nie entscheidbar | Bis zu drei weitere Anstöße je Aufruf bei neuer Lücke (`neueLuecke`); gewartet wird auf jeden offenen Lauf der Kette (`D/main/agent/entscheider-warten.ts`) |
| Ein Fehler der Abfrage in der Warteschleife brach das Werkzeug ab, im Workflow den ganzen Lauf | Abbruch bei jedem Gateway-Neustart | Fehler werden übergangen, nach drei in Folge endet das Warten mit dem letzten Stand |
| Die lange Frist galt für alles „Autonome“ (Telegram, Aufgaben, Fernbedienung) | Zeitüberschreitung ohne Antwort | Lange Frist nur im echten Workflow-Lauf (`workflowLauf`), sonst 90 Sekunden |
| 15 Minuten je Firma sprengten das Zeitlimit eines Laufs (60 Minuten) | Abbruch ab etwa vier Firmen mit Holding | Standard im Workflow 5 Minuten je Firma |
| Im Trockenlauf galt das Werkzeug als lesend, stieß aber echte Registerabrufe an | Portalabrufe durch eine Vorschau | Im Trockenlauf wird nichts angestoßen |
| Mit `nur: 'ggf'` und ohne Treffer fiel die Firma im Workflow still heraus | „Noch nicht entscheidbar“ sah aus wie „kein Treffer“ (PM-2026-0071) | Feld `hinweis` nennt den Grund; der Workflow schreibt ihn ins Protokoll des Schritts. Die Bauanleitung beschreibt den zweiten Zweig „noch zu prüfen“ |
| Der Merker „Rolle angefordert“ wurde vor dem Anstoß gesetzt und blieb auch ohne Lauf stehen | 30 Tage „wurde neu geholt und nennt keine Rolle“, obwohl nie geholt | Ohne Lauf wird der Merker zurückgenommen (`rolleMerkerLoeschen`); kam ein angeforderter Abruf nach 45 Minuten nicht an, gilt das Registerblatt wieder als offen (`G/lib/kontaktstrecke/felder-lader.ts`) |
| Eine KG als Gesellschafterin (HRA) stand bei jeder Abfrage als nachholbare Lücke da | Dauernde Anstöße ohne Ergebnis, falsche Zusage „AVA versucht es später“, ein Kettenplatz belegt | Nachholbar ist nur HRB (`G/lib/kontaktstrecke/mittelbar.ts`); die KG bleibt als Grund genannt |
| Die Kette wurde vor der Prüfung auf drei Firmen gekürzt; laufende Firmen wurden erneut angestoßen | Die vierte Firma kam nie an die Reihe; Listen doppelt gelesen | Erst prüfen, dann begrenzen; laufende auslassen (`G/lib/entscheider-nachholen.ts`) |
| Holding mit Stand LISTE, aber ohne Zeilen | „Nicht beteiligt“ statt „nicht entscheidbar“ | Gilt als offen |
| Test der aktiven Nutzer kannte die Spalte `version` nicht (G6) | `test:gesellschafterliste` rot, im G6-Commit übersehen | Test nachgezogen |

**Geprüft:** Gateway-Typprüfung, 35 von 37 Testskripten grün (die zwei roten,
`test-personen-abgleich` und `test-quota-resume`, berühren die geänderten Dateien
nicht: veraltete Testtabelle und fehlendes Geheimnis). Desktop: Typprüfung, Build,
`test:entscheider-warten` (14 Fälle), Workflows, Ablaufsteuerung, Heute, Wissen.
**Nicht geprüft:** das Zusammenspiel im Echtlauf; dafür braucht es die Probe im Staging.

**Aus der Prüfung offen (nicht gebaut):**
1. Scheitert im Stammdatendienst die Namenssuche eines Firmen-Gesellschafters, bleibt die
   Zeile ohne Zuordnung und die Liste gilt 30 Tage als gelesen; einen Nachzug gibt es
   nicht. Gleiches gilt für Listen von vor B17. Vorschlag: solche Listen einmal neu lesen
   (wie G6, über das Prüfdatum) und bei gescheiterter Suche einmal wiederholen.
2. Der Namens-Rückfall überstimmt eine Registerangabe, die nicht im Bestand ist; die
   Historien-Abfrage filtert nicht nach Land.
3. Die Wiederaufnahme der App stößt hängende Stufen mit voller Dienste-Liste an, auch in
   Kurzweg-Vorgängen (B14).
4. Vom Stammdatendienst selbst verworfene Listen (Stand UNSICHER) liest G6 nicht neu.
5. Die Rollen-Lücke gibt es nur, wenn allen Personen die Rolle fehlt.
6. Das Gedächtnis der Anstöße lebt im Prozess des Gateways; nach einem Neustart gilt
   wieder nur der sichtbare Stand der Läufe.
7. Die Freigabe geparkter Firmen spielt seit B18 jede Zeile als vollen Import nach. In
   Produktion entstehen keine geparkten Firmen mehr (Pricing stellt sie ruhend); seit
   dem Ausrollen gab es keinen solchen Aufruf.

## Probe im Staging mit v0.1.1013 (15.12., 23:02 bis 23:14 Uhr, Joyce: „Ja, prüfen“)

Aufbau: lokale App als „Staging · v0.1.1013“ (die installierte AVA lief nicht),
Staging-Gateway `0f832885`. Ein Probe-Workflow mit genau einem Schritt
`company_entscheider` (`nur: 'ggf'`), je Firma ein Lauf, also der Weg, den Patricks
Workflow nimmt. Kein Chat, kein Sprachmodell. Der Workflow ist wieder gelöscht.

| Firma | Vorher | Lauf | Ergebnis |
|---|---|---|---|
| ATB WATER GmbH | entschieden | 1 s | Petra Baumann, geschäftsführende Gesellschafterin, 100 % über die Holding, beherrschend |
| Schirmer Maschinen GmbH | nicht entscheidbar (Liste der AFS Holding fehlt, B17) | 168 s | **Entschieden: kein geschäftsführender Gesellschafter.** Liste der AFS Holding gelesen und gespeichert; sie nennt als Gesellschafterin die NEURON Consultants GmbH, deren Liste das Werkzeug im selben Aufruf nachgeholt und abgewartet hat. Der Geschäftsführer steht in keiner der drei Listen. Hinweis im Protokoll des Schritts: „Keine der Personen des Registerblatts ist geschäftsführender Gesellschafter.“ |
| Horstmann Anlagentechnik GmbH | nicht entscheidbar (am 13.12. verworfen, G6) | 76 s | **Weiter nicht entscheidbar, jetzt mit Grund.** Der neue Leser hat die Liste gelesen und verworfen: „Nennbeträge (25.000) ergeben nicht das Stammkapital laut Registerblatt (100.000)“. Hinweis im Protokoll: „Noch kein Urteil …“ |

**Belegt:**
- **B17 in Produktion:** Protokoll des Stammdatendienstes, 23:03:09 Uhr:
  „GUETERSLOH_HRB_4020 Liste 2007-07-05: 2 Zeilen, 1 Personen neu, 1 Firmenkanten,
  1 Namenssuche(n) in 32 ms“. Dieselbe Liste war am Nachmittag zweimal an der
  68-Sekunden-Suche gescheitert. Der Index greift in Produktion; die Firmenkante entstand
  über den Namen („NEURON Consultants GmbH“, mit kleinem „s“, das der alte Ausdruck nie
  getroffen hätte).
- **Nachstoßen und Warten über zwei Ebenen** (Korrektur aus der Code-Prüfung): Die
  zweite Holding wurde erst durch die frisch gelesene Liste sichtbar, das Werkzeug hat
  auf ihren Lauf gewartet und danach entschieden.
- **G6:** Die am 13.12. verworfene Liste wurde einmal neu gelesen.
- **Kein stilles Herausfallen:** Beide Firmen ohne Treffer tragen ihren Grund im Protokoll.

**Befunde aus der Probe (nicht behoben):**
1. **B14 kostet echte Läufe.** Beim Start der App hat die Wiederaufnahme für zwei Firmen
   aus dem Nachhol-Vorgang (BIELEFELD_HRB_40234, BIELEFELD_HRB_35642) je fünf nie
   geplante Stufen angestoßen: Jahresabschlüsse, Website, Profil, Kontakte (zehn Seiten
   gelesen, Apify-Abruf), E-Mail. Ursache: Für jede Firma eines Vorgangs legt das Gateway
   wartende Zeilen für alle Producer an, auch im Kurzweg, der nur das Register braucht;
   die Wiederaufnahme hält sie für hängengeblieben. Das trifft jede Firma, die die
   stündliche Nachholung anfasst, bei jedem Nutzer, beim nächsten App-Start oder
   15-Minuten-Durchlauf. Die lokale App wurde um 23:14 Uhr vor dem nächsten Durchlauf
   beendet; beim nächsten Start träfe es auch Horstmann, AFS Holding und NEURON.
2. **Verworfene Liste ohne Grund im Ergebnis:** Der Stand zeigt „noch nicht gelesen. AVA
   holt sie nach, sobald danach gefragt wird“, obwohl die Liste eben gelesen und
   verworfen wurde. Der Grund steht nur im Producer-Protokoll. Auch „AVA versucht es
   später von selbst erneut“ stimmt für eine verworfene Liste nicht.
3. **Liste der zweiten Holding zweimal gelesen** (23:05:09 und 23:05:54 Uhr): Die
   Rekursion der Verflechtungen und das Werkzeug haben sie beide angestoßen, weil der
   erste Lauf noch nicht als laufend sichtbar war.
4. **Horstmann inhaltlich offen:** Ob die Liste im Registerordner veraltet ist
   (Kapitalerhöhung ohne neue Liste) oder der Leser Zeilen übersieht, ist nicht geklärt.

## Probe: Entwirft AVA den Workflow selbst? (15.12., 23:40 Uhr, Joyce: „Ja, prüfen“)

Vorgabe von Joyce am selben Abend: keine fertige Vorlage für Patricks Ablauf. AVAs KI
soll einen solchen Workflow aus der Beschreibung des Nutzers selbst entwerfen und
betreiben können.

**Aufbau:** lokale App (v0.1.1014, Staging), neue Unterhaltung, Auftrag in Alltagssprache
ohne Nennung eines Werkzeugs: bis zu 10 neue Firmen aus dem Radar aufnehmen, auf die
Verarbeitung warten, je Firma den geschäftsführenden Gesellschafter finden,
LinkedIn-Profil nehmen oder suchen, Personen einzeln auf die Heute-Liste; Firmen ohne
Urteil sollen nicht wegfallen. Ausdrücklich: neuer Workflow, nur entwerfen und
speichern, kein Start, kein Probelauf.

**Ergebnis:** AVA hat im Katalog nach `company_entscheider` und `person_recherche`
gesucht und einen Workflow mit 14 Schritten gespeichert („GGF-Akquise: Radar bis Heute
(Probe)“, `wf_998f117c-4ed`, in Joyces App belassen):
Radar lesen → Filter auf neue Firmen, höchstens zehn → `discovery_decide` → Warten auf
Profil, Register und Kontakte je Firma → `company_entscheider` mit `nur: 'ggf'` →
LinkedIn vorhanden? → sonst `person_recherche`, danach erneut lesen und die Person
behalten → `heute_vormerken`. Daneben ein zweiter Zweig: `company_entscheider` mit
`nur: 'alle'`, Filter auf „nicht entscheidbar“, eigener Heute-Eintrag „GGF noch zu
prüfen“. Vor dem Speichern hat AVA nachgefragt (Antwort: „Speichern, vorher fragen“),
nichts gestartet und keinen vorhandenen Workflow geändert.

**Bewertung:** Aufbau, Werkzeugwahl, Argumente und Verbindungen passen zur Bauanleitung;
jede Person trägt die Firmenkennung, auf die die Folgeschritte zugreifen. Der Zweig
für unklare Fälle stammt aus der Ergänzung der Bauanleitung von diesem Abend.
**Nicht geprüft:** der Lauf dieses Workflows (er nähme bis zu zehn Firmen auf). Ein
Trockenlauf wurde bewusst nicht gestartet: `person_recherche` gilt dort als lesend und
liefe echt (Suche, Kontakt anlegen).

**Befund und Korrektur (15.12. nachts, Joyce: „Das dann bitte beheben“; Kandidat
v0.1.1015):** `person_recherche` galt im Workflow-Katalog als lesend
(`D/main/workflows/catalog.ts` stuft nach Namensmustern ein) und wäre im Trockenlauf
echt gelaufen. Die Suche über alle Werkzeuge ergab 57, die selbst eine
Schreib-Bestätigung verlangen und dort trotzdem als lesend gelten (etwa
`firma_neu_verarbeiten`, `company_website_festlegen`, `firma_ruhen_lassen`); mit
Vollmacht oder „Immer erlauben“ hätten sie im Trockenlauf geschrieben.
- **Regel an der Wurzel:** Im Trockenlauf bestätigt die Brücke, durch die jede
  Schreib-Bestätigung geht, nichts mehr: weder über die Vollmacht noch über „Immer
  erlauben“ noch durch eine Rückfrage (`D/main/agent/ui-bridge.ts`,
  `trockenlaufAntwort`; im Lauf verdrahtet in `D/main/workflows/runner.ts`). Das gilt für
  jedes Werkzeug, gleich wie der Katalog es einstuft.
- **Personensuche ausdrücklich schreibend:** Sie wird im Trockenlauf gar nicht
  ausgeführt, nur als Vorschau des Schritts gezeigt, und steht beim Speichern eines
  Workflows unter den schreibenden Schritten.
- **Geprüft:** `test:erlaubnisse` (21 Fälle, neun neu) und der Engine-Test in
  `test:workflows` (186 Fälle, fünf neu): Trockenlauf mit Voll-auto schreibt nicht, die
  Personensuche läuft nicht, der echte Lauf bleibt wie vorher.
- **Rest:** Die Einstufung der übrigen 56 Werkzeuge im Katalog bleibt nach Namen. Sie
  sind im Trockenlauf jetzt sicher; beim Speichern eines Workflows fehlen sie aber in
  der Liste „Diese Schritte schreiben etwas“, und ihre lesenden Teile (Suchen, Abrufe)
  laufen im Trockenlauf echt.

**Freigabe (16.12., 01:37 Uhr):** v0.1.1015 über die Konsole für Produktion freigegeben
(Joyce: „den finalen Stand ausrollen“). Vorher alle drei Builds grün; der Desktop-Lauf
brauchte zwei Neustarts, weil GitHub den macOS-Teilen zweimal keinen Runner zuteilte
(„not acquired by Runner“). Danach geprüft: Prod-Gateway meldet Commit `87e0c93c`, das
Desktop-Release steht auf „Latest“ mit zwölf Dateien (macOS arm64 und x64, Windows), die
Update-Dateien nennen 0.1.1015. Die Kandidaten 0.1.1011 bis 0.1.1014 sind damit überholt
und stehen in der Konsole noch als Kandidat. Die Web-Jobs der Freigabe liefen leer
(`WEB_FREIGABE_PAT` fehlt); ava-app lag drei, ava-admin zwei Commits hinter ihrem
Staging-Zweig, ava-website war gleich.

**Nachzug (16.12., 07:30 Uhr, Joyce: „Ja, vorspulen. Bitte alles auf den aktuellsten Stand
deployen in prod“):** ava-app (`b952836`) und ava-admin (`defea05`) von Hand auf ihren
Staging-Stand vorgespult, Vercel meldet beide Produktions-Deploys als erfolgreich. Bei der
Bestandsaufnahme fiel der Register-Worker auf Fly auf: Er lief noch mit dem Stand vom
25.11. und las Registerinhalte damit ohne die Parser-Änderungen vom 12.12. (Rolle je
Beteiligung, kein Platzhalter 1970-01-01 als Geburtsdatum, Bestelldatum mit Amt und
Untergrenze). Ausgerollt wurde nur die deutsche Maschine (`fly deploy --process-groups
worker --update-only`, Release 34, 68 Tests grün); sie arbeitet wieder Aufträge ab. Die
zehn Länder-Maschinen blieben gestoppt und auf Release 32. Stammdatendienst, Gateway und
Desktop waren schon aktuell; Router, Keycloak und pgbouncer haben keinen offenen Code.

## Firmen-Radar vereinfacht (B25, Patrick per Sprachnachricht 22.12., Joyce 23.12.) – in Produktion seit 23.12. (v0.1.1019)

**Wunsch:** Der Radar ist mit Einstellungen überladen. Patrick: Idealkundenprofil bearbeiten, an
oder aus, und eine Angabe, bis wann gesucht wird („30 oder 50 Firmen über einem bestimmten
Score“ oder endlos). Joyce: Mini-Profile und alles andere laufen immer, das ist keine Einstellung.

**Befund dabei:** Der Deckel „Offene Kandidaten höchstens“ (Standard 300) zählte alle offenen Firmen
des gemeinsamen Bestands statt der passenden. Bei Joyce standen am 22.12. 3.228 gegen 300; der
Radar suchte nicht mehr („Kein Radar-Scan …“). Das trifft jeden bezahlten Plan mit größerem Bestand.

**Umgesetzt (Desktop):**
- Seite: Schalter „Radar an/aus“, Auswahl „bis 30 / 50 / 100 passende Firmen offen sind“ oder „ohne
  Ende“ (Standard 50), ein Satz zum Stand. Weg: Intervall, sofortige Mini-Profil-Verarbeitung,
  Deckel, „Mini-Profile erstellen“, „ICP-Match aktualisieren“, „Aktualisieren“, „Jetzt komplett
  laufen lassen“, technische Lauf-Details. Die Liste frischt sich nach Suche und Bewertung selbst
  auf. Kostenloser Plan: statt des Schalters der Knopf „Jetzt suchen“ (eine Suche pro Woche).
- Regel in `src/shared/radar-ziel.ts`: passend = ab 70 Punkten, offen, nicht in „Meine Firmen“
  (fest). Ziel erreicht → Pause; nach Entscheidungen geht es von selbst weiter. Suchabstand sechs
  Stunden, solange das Ziel offen ist und die letzte Suche Neues brachte, sonst ein Tag.
- Einschalten sucht sofort los. Neues Idealkundenprofil → sofort neu bewerten.
- Mini-Profile immer mit sechs Firmen gleichzeitig (lokales Modell: drei). Gleich viele KI-Aufrufe,
  nur schneller; der Chat behält Vorrang.
- Alte Dateien: an/aus bleibt; Deckel 0 → ohne Ende, sonst Ziel 50; die Deckel-Meldung zählt nicht
  als Suche.
- Chat: `radar_config` kennt nur `enabled` und `ziel`; alte Angaben aus Workflows stören nicht. Eine
  Suche auf Ansage (`discovery_scan`) hält das Ziel nicht auf.
- Lösungskarten `radar-automatik`, `radar-startet-nicht`, `radar-kandidaten-verstehen`, `icp-*`,
  `start-analyse`; Prüfsatz 409: 404 Volltext, 399 mit Vektoren (Fehlgriffe unverändert).

**Geprüft:** `test:radar-ziel` (echter Supervisor, u. a. mit Joyces Stand vom 22.12.), Typprüfung,
Darstellung hell und dunkel in einer Vorschau der echten Seite mit erfundenen Daten.

**In der lokalen App geprüft (23.12., Joyces Daten):** Aus dem alten Stand wird Ziel 50; 174 passende
von 3.028 offenen Firmen, der Radar macht Pause und startet beim ersten Takt keine Suche. Ziel
umstellen wird gespeichert. Sechs Websites gleichzeitig in Arbeit; die sechs Fehlschläge dabei
sind tote Websites, die seit Tagen auch mit dem alten Stand scheitern (Gegenprobe ohne AVA).

**Offen:** Kosten: Bis das Ziel erreicht ist, sind es bis zu
vier Suchen am Tag statt einer (je bis zu rund 20 Google-Abfragen). Die Einstellungen-Seite folgt
als B26.

**Freigabe (23.12.):** Um 12:06 lehnte die Konsole zweimal ab („GitHub antwortet mit 401“), weil das
GitHub-Token des Freigabe-Knopfs (`GH_FREIGABE_TOKEN`) abgelaufen war; ausgeliefert wurde dabei
nichts. Joyce hat es erneuert, Freigabe um 14:58: Gateway `ff2bdf1c`, Desktop 0.1.1019 (Apple
Silicon, Intel, Windows) und die drei Web-Apps. Geprüft: `/health`, Update-Dateien beider Kanäle,
keine Fehler im Gateway-Protokoll. **Offen:** Die Konsole könnte ein abgelaufenes Token beim Namen
nennen statt „gleich noch einmal versuchen“, und „Im Test“ zeigt nach einer Freigabe den höchsten
offenen Kandidaten (jetzt 0.1.1016), obwohl der Staging-Kanal 0.1.1019 liefert.

## Einstellungen vereinfacht (B26, Joyce 23.12.) – in Produktion seit 23.12. (v0.1.1020)

**Wunsch:** Die ganze Einstellungen-Seite nach der Radar-Regel durchgehen. Was selbstverständlich
ist, läuft immer; keine Schwellwerte, Intervalle und Einzelschritt-Knöpfe. Was wegfällt, bleibt
entweder fest oder lässt sich im Chat ändern; gespeicherte Werte wirken dort weiter.

**Weggefallen und fest:**
- Meldungen: „Wie oft prüft AVA?“ (jetzt immer alle 15 Minuten), „Fehlgeschlagene Schritte
  automatisch erneut versuchen“ (läuft immer), „Jetzt prüfen“. **Folge:** Wer die Prüfung auf „Aus“
  gestellt hatte, bekommt sie zurück.
- LinkedIn: „Auswertung jetzt ausführen“ und „Jetzt aus Feedback lernen“ (beides läuft von selbst).
- CRM: die Karten „Demnächst verfügbar“ für Salesforce und Dynamics (jetzt ein Satz).
- Banner „Hintergrund-Verarbeitung läuft auf einem starken Modell“ und die Warnung zu den
  Verflechtungen: Die Aussage stimmte nicht mehr, die Firmenverarbeitung läuft über AVAs Modell.

**Von der Seite in den Chat:** E-Mail-Ableitung (`email_muster_config`), Vorschläge im Chat
(`vorschlaege_config`), Startansicht und Arten der Heute-Liste, Sprachmodus (Stimme, Ruhezeit,
Signalton, „Hey AVA“), LinkedIn-Abstand und Vorsichtsmodus (`linkedin_beobachter`, neu:
`einstellen`), Sprachantwort auf Telegram, „Nur Handelsregister verarbeiten“ (auf der Seite nur
noch der Hinweis mit „Beenden“), freie Minutenangabe der Link-Überwachung.

**Vereinfacht:** Beobachtungen mit einem Feld statt vier; Hintergrund-Modell, Tages-Obergrenze,
letzte Prüfläufe, LinkedIn-Läufe und Beitragstabelle eingeklappt; Lokale KI unter „Erweitert“;
Felder erscheinen erst, wenn der Schalter darüber an ist. Rückfrage vor Trennen und Löschen.

**Dabei gefundene Fehler, behoben:**
- **Postfach verlor das Passwort:** Bearbeiten ohne neue Eingabe überschrieb es mit einem leeren.
- Telegram „immer per Sprachnachricht“ wurde bestätigt, aber nie gespeichert.
- Ein eigener Anthropic-Schlüssel ließ sich nicht speichern; mit Organisationsschlüssel kam man gar
  nicht an das Feld für einen eigenen Schlüssel.
- „Nur Handelsregister verarbeiten“ blieb aktiv, wenn man das Mithelfen im Chat ausschaltete, und
  auch dann, wenn die Organisation das Mithelfen abgeschaltet hatte.
- Entwurfs-Postfach entfernt, „Öffnen in“ zeigte weiter darauf.
- Ordner- und Dateiknöpfe wirkten unter Windows nicht; einzelne SKILL.md ließen sich nicht importieren.
- Veraltete Wegbeschreibungen („Einstellungen → Modelle“, „Datenquellen → Mail“) in Meldungen.
- Links auf einen eingeklappten Bereich klappen ihn jetzt auf; Textlinks waren im dunklen Design
  kaum lesbar.

**Geprüft:** `test:einstellungen` (neu), volle Desktop-Reihe (rot nur die drei bekannten),
Prüfsatz 409: 404 Volltext, 399 mit Vektoren (unverändert), 33 Lösungskarten nachgezogen.
In der lokalen App mit Joyces Daten (23.12.): alle sechs Reiter, hell geprüft, Meldungen und
Recherche auch dunkel; gespeicherte Werte unverändert; „Verbindung testen“ beim Postfach mit leerem
Passwortfeld ergibt IMAP ✓ und SMTP ✓; 39 von 40 Sprungzielen aus dem Chat gefunden
(`lokale_modelle` fehlt bei Joyce wie zuvor, weil die Organisation den Anbieter vorgibt und die
Liste dann ausgeblendet ist).

**Offen (Frage an Joyce, kostet KI-Aufrufe):** Wöchentliche und monatliche Beobachtungen bewerten
nur die Funde eines einzigen 15-Minuten-Laufs und gelten danach als geprüft; was in der Woche davor
kam, sehen sie nicht.

**Freigabe (23.12., 16:31):** über die Konsole, Lauf 51369694019 ohne Fehler: Gateway `e2a94831`,
Desktop 0.1.1020 (Apple Silicon und Windows, Intel seit 16:48) und die drei Web-Apps. Geprüft:
`/health`, Update-Dateien beider Kanäle, Gateway-Protokoll.

**Dabei gefunden, behoben, nicht ausgeliefert:** `updates-feed.ts` merkte sich `latest-mac.yml` je
Version dauerhaft. Wurde die Datei abgerufen, bevor der Intel-Build seine Teile anhängte, fehlte
Intel bis zum nächsten Neustart des Gateways. Am 23.12. betraf das nur die Kopie im
Produktions-Gateway; Kunden (GitHub) und Testkonten (Staging-Gateway) bekamen alle vier Dateien.
Jetzt zählt der Stand der Datei auf GitHub mit (Test in `test:staging`).

## Firmenseite neu geordnet (B27, Joyce 23.12.) – in Produktion seit 24.12. (v0.1.1021)

**Wunsch:** „Der ‚Erkenntnisse‘-Tab ist ja eigentlich mittlerweile völliger Quatsch“, dazu die ganze
Firmenseite umfassend verbessern. Plan: docs/PLAN_FIRMENSEITE.md.

**Richtige Zahlen (Gateway, wirkt beim Lesen, ohne Neuverarbeitung):**
- `lib/abschluss-kennzahlen.ts` liest Umsatz, Mitarbeiter, Jahresergebnis, Bilanzsumme und
  Eigenkapitalquote samt Vorjahr aus den Kennzahlen des Abschlusses. Teilgruppen wie
  „Innovationsmitarbeiter“ zählen nicht als Belegschaft. DENIOS SE: 486 statt 37 Mitarbeiter,
  Umsatz 146,8 Mio. €.
- Messung an 224 Firmen mit 498 Abschlüssen: acht Mitarbeiterzahlen berichtigt, zwei ergänzt.
- Das Feld `revenueVolume` ist das Jahresergebnis. Chat, CRM-Notiz, Meldungen, Neuigkeiten-Mail und
  Heute-Liste gaben es zum Teil als Umsatz aus; jetzt stehen beide getrennt.
- Rolle laut Register statt „Geschäftsführer:in“ für alle Personen; ohne gelesene Rolle steht
  „laut Handelsregister“. „Satzung von“ statt „Gegründet“, wenn nur die Satzung bekannt ist.
- company-publication: Prompt für die Mitarbeiterzahl neuer Abschlüsse geschärft.

**Seite (Desktop und Web-App gleich):**
- Kopf mit Umsatz, Mitarbeiter, Jahresergebnis und Eigenkapitalquote, je mit Jahr und Vorjahr.
  Jahresergebnis statt Betriebsergebnis, weil es viel häufiger veröffentlicht ist.
- Acht Reiter statt zwölf: „Erkenntnisse“ entfällt, Geschäftsführung und Kontakte stehen unter
  „Personen“ (wer in beiden Quellen steht, nur einmal), Stellen, Expansion und Mein Fokus unter
  „Recherche“ mit dem Suchknopf direkt am Abschnitt. Alte Links springen in den neuen Reiter.
- Übersicht neu: was die Firma macht, Kernpunkte aus dem Abschluss, Neuestes, wichtigste Personen,
  Steckbrief mit vollem Unternehmensgegenstand, eingesetzte Systeme, CRM.
- Finanzen: weitere Kennzahlen, Entwicklung, Bilanzstruktur, Lagebericht, Abschlüsse zum Aufklappen.
- Web-App nebenbei: Minuswerte im Balkendiagramm wachsen von der Null nach unten statt vom Rand.

**Geprüft:** Typprüfungen, `test:abschluss-kennzahlen` (Gateway) und `test:firmenseite` (Desktop),
beide neu; volle Desktop-Reihe 70 von 73 (rot nur die drei bekannten), alle 33 Gateway-Tests grün
(`test:felder-lader` hing am heutigen Datum, jetzt mit festem Zeitpunkt); Web-App: Lint und
vollständiger Bau. In einer Vorschau mit Beispieldaten: vier Firmenarten
(groß, ohne Abschluss, ohne Registereintrag, Holding), hell, dunkel und schmal. Acht Lösungskarten
nachgezogen, Prüfsatz 411: 406 Volltext, 401 mit Vektoren.

**Prüfung in der lokalen App mit echten Firmen (23.12., Joyce: „AVA ist zu, prüfen“):** DENIOS SE,
Sollich KG, MASA GmbH (ohne Registereintrag), Bode Holding, AFS Holding, M. A. T. Gefunden und behoben:
- Liquide Mittel −6,0 Mio. € bei DENIOS: „Kassenbestand …, Veränderung“ wurde als Bestand gelesen.
  Bilanzposten mit Pluszeichen oder Minus zählen jetzt nicht mehr als Bestand.
- Anlage-, Umlaufvermögen und liquide Mittel fehlten bei Bode Holding: Die Periode
  „31.12.2024 / 31.12.2023“ wurde als Jahr 2031 gelesen.
- Assistenzen („Assistentin der Geschäftsführung“, „PA to the Managing Director“) standen unter
  Geschäftsleitung; `rangFuerTitel` in Desktop und Web-App berichtigt. Der Kontakt-Dienst behält
  sein Muster, dort geht es nur um die Auswahl der Profile.
- Mail-Links in den Personenkarten im dunklen Modus kaum lesbar; „Stammkapital“ bei einer KG;
  doppelte Angaben unter „Neuestes“; Lagebericht mit 20 Punkten am Stück (jetzt sechs, dann „Alle
  anzeigen“; die Web-App schnitt nach acht still ab).
- App-weit: Kopfleiste war unter etwa 1.330 px zu breit und die Seite ließ sich seitlich schieben;
  ein zweiter Rollbalken durch unsichtbare Vorlesetexte.

**Diagramm „Entwicklung“ (Joyce 23.12.):** Liegende Balken zeigten den Vergleich schlecht. Jetzt je
Kennzahl stehende Säulen mit eigener Skala ab null (Umsatz, Jahresergebnis, Betriebsergebnis,
Bilanzsumme, Eigenkapital, Mitarbeiter), jüngstes Jahr kräftig, Veränderung unter dem Titel, Verluste
rot nach unten. Desktop und Web-App gleich (`entwicklung()`, `saeulen()` in `lib/finanzen.ts`).

**Nicht geprüft:** Rollen aus dem Register und die berichtigten Zahlen direkt aus dem Gateway (in der
lokalen App nur mit demselben Modul nachgestellt); das geht erst mit dem neuen Kandidaten in Staging.

**Kandidat v0.1.1021 (23.12.), in Staging geprüft:** Commits `8bb1a88c` und `1ca1f6b9`,
company-publication `da31305`, ava-app `dc6b38f` (Zweig staging). Staging-Gateway mit echten
Daten: DENIOS SE 486 Mitarbeiter (Vorjahr 464), vier geschäftsführende Direktor:innen und sieben
Prokurist:innen statt elf „Geschäftsführer:innen“; Sollich KG mit persönlich haftendem
Gesellschafter, Prokurist und drei Kommanditist:innen. Web-App in Staging: Übersicht, Personen
und Finanzen mit Säulen gesehen.

**Freigabe 24.12. 10:39 (Joyce „Ja, freigeben“):** Lauf 51557250133 ohne Fehler, Gateway
`1ca1f6b9`, Desktop für Apple Silicon und Windows. Die Web-App zog der Lauf nicht nach, weil das
GitHub-Secret `WEB_FREIGABE_PAT` fehlt (der Schritt warnt nur und endet grün); von Hand
nachgezogen, `main` = `dc6b38f`. Joyce hat den Schlüssel am selben Tag gesetzt, alle drei
Web-Schritte liefen damit durch. Intel-Mac kam um 12:40 nach (sechs
Neustarts, GitHub hatte keinen freien Rechner), das Release ist vollständig.

**Nachtrag 24.12. (Joyce, nach der Freigabe):** Die beiden Trennlinien über und unter der
Reiterleiste sind weg, in Desktop und Web-App. Im Desktop hat die Leiste nur noch eine eigene
Fläche, solange sie beim Scrollen oben klebt; sonst stünde sie als heller Kasten auf dem
Farbverlauf. Gebaut und in der Vorschau hell und dunkel angesehen, noch nicht ausgeliefert.

## Befunde vom 28.12. (PM-2026-0077 bis 0097, Patrick, App 0.1.1024/1025) – B34, in Produktion seit 28.12. (v0.1.1026)

21 Meldungen vom 26. und 27.12., alle mit Protokoll. Rückmeldung dazu: Der Workflow läuft stabil. Alle Punkte
sind umgesetzt (Joyce, 28.12.: „implementiere einen adäquaten fix für jeden der Punkte“) und seit dem 28.12.
in Produktion („Dann gerne direkt in prod deployen“): master-data v139, Gateway f626ec1d (15:36 Uhr), Desktop 0.1.1026.

| Meldung | Ursache | Umsetzung |
|---|---|---|
| 0077 Radar-Überschrift | „passend“ zählte nur neue Firmen, die Liste zeigte auch bekannte | „52 neu, 2 bereits bekannt“; für das Ziel zählen nur neue |
| 0078 Kopfzahlen Zimmer Group | Kopf nahm nur einen Abschluss; leere Spalte wurde als 0 gelesen | je Kennzahl der jüngste belegte Wert mit Jahr, Konzern getrennt, Schein-Null fällt weg |
| 0079 Sammelaktion | Wunsch | „Sammelaktion“ über der Liste und im Chat; Vorschau, höchstens 300 Importe, Ignorieren rücknehmbar |
| 0080 Namensvarianten | Abgleich kannte nur gleich oder ungleich (Wellerdiek/Wellendiek) | Stufe „ähnlich“: gleicher Vorname, gleiches Geburtsdatum, sehr ähnlicher Nachname → „nicht entscheidbar“ mit beiden Namen, nie 0 % |
| 0081 Liste „nicht vorhanden“ | Am Portal belegt: Die Listen liegen bei LEMGO_HRB_739 in einem Unterordner mit Datum | Unterordner werden geöffnet; ein unklarer Abruf ist ein Fehler, kein „keine Liste“ |
| 0082 Geschäftsführerkarte | eigene, schmalere Karte für Registerpersonen | eine Karte für alle |
| 0083 Social-Media-Links | mit v0.1.1021 in den Steckbrief gerutscht | unter dem Firmennamen, in jedem Reiter |
| 0084 Radar sucht nicht nach | Profiländerung erst beim nächsten Takt, alte Tagesgrenze galt weiter (nur am Code belegt) | Neustart sofort nach Änderung, Grenzen zurückgesetzt, Wartegrund sichtbar |
| 0085 „Rechtsform nicht erkennbar“ | Hinweis entstand schon aus dem Google-Namen | erst nach gelesenem Impressum; Nachlesen ohne KI-Modell; vorher „ausstehend“ |
| 0086 Registernummer im Kopf | jede abweichende Nummer verwarf die Liste | nur noch Hinweis, wenn der Firmenname im Kopf passt |
| 0087 fehlende Beteiligungswerte | Zeile ohne Betrag und Prozent verwarf die ganze Liste | Person wird übernommen, Werte bleiben leer |
| 0088 Beruf im Namen | „Bartsch, Dipl.-Ingenieur …“ zählte als anderer Name | Beruf, Titel und Geburtsname werden vor dem Vergleich abgetrennt |
| 0089 LinkedIn der Geschäftsführer | Wunsch | nach der Kontaktsuche gezielte Suche je Geschäftsführer, höchstens vier je Firma, nur eindeutige Profile |
| 0090, 0091, 0092 Alter und Dauer | Wunsch | eine Berechnung (`gesellschafter-seit.ts`, `person-dauer.ts`) für Heute-Liste, Personen und Verflechtungen; „Frühere Listen lesen“ auf Wunsch |
| 0093 Aufräumen im Workflow | Wunsch | Schritt `neue_firmen_aufraeumen`: ruhen, aussetzen oder entfernen, nur im Lauf neu importierte Firmen |
| 0094 Wiedervorlage | 9 Uhr bzw. 24 Stunden später | 0 Uhr am Kalendertag, „Nicht erreicht“ am nächsten Werktag |
| 0095, 0096 Kontaktstrecke je Person | Lead war je Organisation und Firma eindeutig | eindeutig je Firma und Person, Nachschub nur aus dem Workflow möglich |
| 0097 Verlauf der Heute-Liste | Übergaben wurden nicht festgehalten | Protokoll 120 Tage, Fragen im Chat; rückwirkend aus gespeicherten Läufen |

**Probe am echten Registerportal (28.12.2026, mit Joyces Okay, ohne Speichern in AVA):**
- Hartmann Heizungsbau (LEMGO_HRB_739): Unterordner „02.10.2024“ mit drei Listen desselben Tages. AVA nimmt die
  oberste; an den beiden anderen geprüft, dass sie die neueste ist (Teilung → Abtretung → Umstellung auf Euro).
  Ergebnis Stefan und Philipp Hartmann mit je 50 %. „Frühere Listen“ zählt je Tag nur eine Liste, hier also keine.
- wendweb GmbH (HANNOVER_HRB_203979): Stand aus dem chronologischen Abdruck gelesen. Einmal kam die PDF erst nach
  mehr als 30 s; die Wartezeit ist jetzt 120 s. Einmal lieferte das Portal die Liste gar nicht: Fehler statt „keine Liste“.
- Dabei gefunden und behoben: „Aufnahmedatum unbekannt“ (AVA nannte der KI den heutigen Tag) und Gründungslisten mit
  „HRB neu“ oder ohne Firmennamen im Kopf (galt als fremde Angabe).

**Beim Prüfen gefunden, nicht gemeldet:** Das Registerportal bietet den strukturierten Registerinhalt für
Bayern und Niedersachsen vorübergehend nicht an (Hinweis auf der Portalseite). AVA nimmt dort jetzt den
chronologischen Abdruck. Außerdem wurde bei mehreren Treffern der erste Link der Seite genommen statt der
Zeile mit der passenden Registernummer.

**Reihenfolge beim Ausliefern (so geschehen):** master-data (eigener Produktions-Deploy) → Gateway (zwei Migrationen:
`20261228_verflechtung_fruehere`, `20261228_kontaktstrecke_personen`) → App.

**An den Freigabetag gebunden:** `KEINE_GILT_AB` (31.12.2026) und `LESER_STAND.version` (0.1.1026) im Gateway.
Alte „keine Liste“ und alte Verwerfungen werden dadurch einmal neu gelesen. Freigegeben wurde am 28.12.; die drei Tage
bis zum 31.12. sind Puffer, damit Lesungen älterer App-Versionen noch als alt gelten.

**Noch nicht erprobt**
- Mehrere frühere Listen nacheinander: nur an einer nachgebauten Portalseite. Die KI-Lesung der neuen Fälle: nur mit
  nachgestellten Antworten.
- Rechtsform aus dem Impressum: an 16 echten Websites geprüft, 13 gelesen und alle richtig; WAGO, HARTING und
  Phoenix Contact „nicht gelesen“. Eine vollständige Radar-Suche mit „nur GmbH“ steht noch aus.
- LinkedIn-Suche für Geschäftsführer: nur mit nachgestellten Treffern. Im Bestand greift sie erst beim nächsten
  Kontakt-Lauf einer Firma. XING ist nicht dabei.
- Kontaktstrecke je Person: nur lokal. Die Migration ergänzt nur; die alte Regel „eine Firma, ein Lead“ entfernt das
  freigegebene Produktions-Gateway zehn Minuten nach dem Start (`kontaktstrecke/firmenschluessel.ts`). Bis dahin meldet
  AVA eine zweite Person als schon vorhanden. Ein Rückfall auf einen Stand vor 0.1.1026 braucht danach die alte Regel wieder.

**Bewusst offen**
- Töchter der Zimmer Group stehen offenbar nur im Fließtext des Abschlusses und fehlen in den Verflechtungen.
- Web-App zeigt Alter, Dauer und Konzernzahlen noch nicht.
- STUTTGART_HRB_205101: ZIP ohne PDF und TIFF, Ursache unbekannt; die Fehlermeldung nennt künftig die Dateiarten.
- Dauerhafte Regeln für die Sammelaktion (0079, Stufe 2): Vorschlag mit Tageslimit, nicht gebaut.
- Frühere Listen automatisch für alle Firmen zu lesen kostet je Liste zwei bis drei Portalabfragen und eine
  KI-Lesung; das ist eine Kostenentscheidung.

## Befunde vom 25.12. (PM-2026-0072 bis 0076 und Sprachnachricht Patrick, App 0.1.1021) – B28 bis B33 gebaut

Grundlage: die fünf Protokoll-ZIPs aus der Konsole, die Sprachnachricht (273 s) und der
Code-Stand `1ca1f6b9`. Der Radar-Bestand in Produktion wurde nicht gelesen.

### B28 Radar macht nach jeder Suche sechs Stunden Pause (PM-2026-0073)

- Patricks Lauf am 25.12.: Start 06:48:20Z, letzte Treffer-Meldung 06:59:21Z, also rund
  11 Minuten. Ergebnis „150 neue Firmen, 8 passende Treffer“. Danach Stillstand bis 12:48Z:
  `RADAR_ABSTAND_ZIEL_STUNDEN = 6` (`shared/radar-ziel.ts`). „Ohne Ende“ sucht sogar nur
  alle 24 Stunden, ist also die langsamste Stufe.
- Der Satz unter dem Schalter sagt trotzdem „Der Radar sucht von selbst weiter“; wann es
  weitergeht, steht nirgends.
- Rechnung: Bei 8 Treffern je Lauf braucht Ziel 50 sechs bis sieben Läufe. Mit Pause sind
  das rund anderthalb Tage bei offener App, am Stück gut eine Stunde.
- Kosten je Lauf für eproX: höchstens 30 Google-Suchen, nach hinterlegtem Tarif
  (2,50 USD je 1.000) rund 8 US-Cent. Mini-Profile und Bewertung laufen über das Modell des Nutzers.
- Der Register-Kanal versiegt: `findRegisterCandidates` liest immer dieselben ersten
  Zeilen (`ORDER BY "companyId" LIMIT limit*10`) und zieht erst danach die bekannten ab.
  Sind die alle bekannt, kommt je Ort nichts mehr nach. Geschlossene Registerblätter
  werden für Deutschland nicht ausgeschlossen.
- **Vorschlag:** Lauf an Lauf, bis das Ziel erreicht ist; „ohne Ende“ ebenso. Schluss für den Tag
  nach zwei Läufen ohne neue Firma oder nach zehn Läufen (fest, keine Einstellung). Der
  Satz nennt den echten Stand: sucht gerade, Pause bis Uhrzeit mit Grund, Ziel erreicht.
  Register-Kanal liest hinter den bekannten Firmen weiter.

### B29 Firmen ohne Bewertung bleiben liegen (PM-2026-0073)

Vier Wege im Code, auf denen ein offener Treffer nie einen Score bekommt:
1. **Website nicht lesbar:** Das Mini-Profil scheitert, der Treffer wird 24 Stunden bzw.
   30 Tage zurückgestellt und zählt nicht mehr als „offen“. In der Liste steht er weiter
   mit der Sanduhr „Die Website wird noch gelesen“. In Patricks Protokoll stehen 34 solche
   Fälle zwischen 06:47Z und 06:56Z. Das ist die wahrscheinlichste Erklärung für seine 19.
2. **Nur der erste Ort:** Gesucht wird reihum in allen ICP-Orten, bewertet nur im Umkreis
   von `orte[0]` (`matcher.ts`).
3. **Nur die 500 zuletzt geänderten** profilierten Treffer kommen in die Bewertung; ältere
   fallen dauerhaft heraus. In Joyces Konto: 1.505 Bewertungen, zuletzt 3.228 offene Treffer.
4. Nach jeder Suche werden die besten 120 noch einmal bewertet, auch schon bewertete. Das
   kostet KI-Aufrufe ohne neuen Ertrag.
- **Vorschlag:** alle Orte, alle offenen Treffer seitenweise, nur Unbewertetes; nicht lesbare
  Websites mit Grund ausweisen („nicht bewertbar: Website nicht erreichbar“) und aus dem
  Zähler „wartet auf Bewertung“ nehmen.
- Ungeklärt: warum Patricks Abfrage nur 47 offene Treffer nannte, kurz nach 150 neuen.
  Möglich ist ein Filter auf GmbH in der Abfrage; das Protokoll belegt es nicht.

### B30 Feste Anzahl aus dem Radar übernehmen (PM-2026-0074, PM-2026-0075)

- Belegt im Protokoll: Vorgänge am 25.12. mit 5 (07:26Z), 3 (07:51Z), 3 (08:35Z) und 2 (08:38Z) Firmen.
- Der Workflow wählt fünf **Treffer**, gezählt werden aber **Firmen**. Dazwischen liegt die
  Registerzuordnung (`decide.ts`). Weniger als fünf werden es, wenn ein Treffer keine
  eindeutige Registerfirma hat, kein Ort bekannt ist oder zwei Treffer dieselbe Firma sind.
  Steht die Firma schon in „Meine Firmen“, zeigt sich das teils auch erst hier.
- Nicht zuordenbare Treffer bleiben offen und behalten ihren hohen Score. Der nächste Lauf wählt
  sie wieder unter die besten fünf; die Plätze sind auf Dauer blockiert.
- Welcher Weg bei Patrick wie oft zutraf, steht nicht im Protokoll (keine Schrittergebnisse).
- AVA konnte es nicht selbst lösen: Die Schleife im Workflow teilt nur eine feste Liste
  auf, ein „so lange, bis fünf“ gibt es nicht.
- **Vorschlag (Plattform, kein Einzelfall):** Das Übernehmen kann eine Anzahl erfüllen. Eingabe:
  Anzahl, Mindest-Score, Rechtsformen. Erst zuordnen, dann Doppelte und vorhandene
  Firmen abziehen, aus der Rangliste nachrücken, genau N in einem Vorgang starten. Ergebnis:
  gewünscht, übernommen, je übersprungenem Treffer der Grund, und ehrlich „Vorrat erschöpft“.
  Nutzbar in Chat und Workflow. Nicht zuordenbare Treffer bekommen einen Vermerk und
  werden nicht erneut gewählt, bis der Nutzer entscheidet.

### B31 „Meine Firmen“: zu viele, fast leere Seiten (PM-2026-0072)

- Vom Nutzer gelöschte Firmen werden erst **nach** dem Blättern entfernt
  (`companies-matrix.ts`, `tombstonedSubset`), Gesamtzahl und Seiten zählen sie mit.
  Beleg: Die Protokolle fordern je 20 Firmen an und enthalten 11, 4, 4, 6 und 8.
- **Folge, größer als die Anzeige:** Auffrischung, Meldungen, ICP-Abgleich, Personenabgleich
  und Workflows „über alle Firmen“ blättern dieselbe Liste und hören auf, sobald eine Seite
  kürzer ist als verlangt. Wer Firmen gelöscht hat, bekommt im Hintergrund nur die erste
  Seite bearbeitet. Auch die 223 im Chat enthalten die gelöschten.
- **Vorschlag:** im Gateway vor dem Blättern abziehen. Damit stimmen Seiten, Zahl, Web-App,
  Connector und alle Hintergrunddienste zugleich.

### B32 Firmenstatus-Wächter prüft seit seiner Einführung keine Firma (Zufallsfund)

- `status-watcher.ts` liest `items`/`rows` und blättert mit `page`; die Route liefert
  `companies` und kennt `pageNumber`. Seit dem ersten Stand (15.09., `e56d2c96`).
- Belegt: echter Wächter gegen nachgestellte Antwort prüft 0 Firmen; mit dem Feldnamen
  `items` 1. Die Merkdatei `status-watcher.json` ist auf allen sechs Konten dieses Macs `{}`.
- Folge: Insolvenz, Löschung, Liquidation und Gesellschafterwechsel wurden über diesen Weg nie
  gemeldet. Die Anzeige an der Firma selbst ist davon nicht betroffen.
- **Beim Beheben beachten:** Der erste echte Lauf fände alle bestehenden Fälle auf einmal.
  Diese gesammelt in einer Meldung, danach nur Änderungen. Dazu ein Test gegen das echte Antwortformat.

### B33 Rechtsform als Feld im Idealkundenprofil, allein ausreichend (PM-2026-0076)

- Heute Pflicht: Ort, Branche und Beschreibung oder Angebot (`icp-store.ts`,
  `fehlendeFelder`). Rechtsform gibt es nur als Filter in Chat und Workflow (B21).
- **Vorschlag:** Auswahl per Häkchen (GmbH, GmbH & Co. KG, AG …). Gültig ist ein Profil mit
  mindestens einem Kriterium. Ohne Ort startet die Suche am eigenen Firmensitz. Wirkung: andere
  Rechtsformen fallen vor dem Mini-Profil heraus, das spart KI-Aufrufe; der Register-Kanal
  sucht direkt nach der Rechtsform. Ohne erkennbare Rechtsform: nicht verwerfen, sondern getrennt zählen.

### Reihenfolge

Erste Version: B31, B32, B28, B29, B30 und die entfernten Trennlinien. Danach B33, weil es Formular,
Suche und Register zugleich ändert.

### Umsetzungsstand 25.12. (Joyce: „Ja, so bauen“), v0.1.1022

- **B31:** Das Gateway zieht gelöschte und ruhende Firmen vor dem Blättern ab
  (`lib/meine-firmen-seite.ts`). Test `test:meine-firmen`.
- **B32:** Der Wächter liest `companies` und blättert mit `pageNumber`; eine Antwort ohne
  Firmenliste steht als Fehler im Protokoll. Mehr als drei Warnungen in einem Lauf kommen als eine
  Meldung mit Liste. Test `test:status-waechter`.
- **B28:** Suche auf Suche bis zum Ziel. Schluss für den Tag nach zwei Suchen ohne neue Firma (bei
  mehreren Orten eine je Ort) oder nach zehn Suchen; nach einem Fehler eine Stunde warten. Der Satz auf der
  Radar-Seite nennt den echten Stand mit Grund. Bekannte Firmen zählen nicht mehr auf den Deckel von
  300 je Suche, die Karte wird sieben Tage gemerkt, der Register-Kanal liest dort weiter, wo er
  aufgehört hat, und nur aktive Registerblätter. Ab vier neuen Treffern eine Sammelmeldung.
  Tests `test:radar-ziel`, `test:radar-suche`.
- **B29:** Bewertet werden alle offenen Treffer in allen Orten des Profils, jeder einmal. Wer keine
  Punkte hat, zeigt den Grund (wird gelesen, wird bewertet, nicht bewertbar mit Ursache, außerhalb).
  Die Ursachen hingen bisher an einer gemeinsamen Variablen und landeten bei gleichzeitigen Abrufen
  teils bei der falschen Firma; auch das ist behoben.
- **B30:** `discovery_decide` nimmt `beste: { anzahl, mindestScore, rechtsformen }` (`discovery/beste.ts`),
  im Chat und im Workflow. Je Lauf höchstens 300 Treffer gegen das Register geprüft. Zwei Läufe
  gleichzeitig nehmen verschiedene Firmen. Die Vorlage „Radar-Firmen importieren“ nutzt es. Bestehende
  Workflows mit einzelnen Entscheidungen arbeiten wie bisher; sie müssen einmal umgestellt werden.
  Test `test:radar-beste`.
- **Freigabe 25.12.:** v0.1.1022 seit 12:47 Uhr in Produktion, Intel-Mac seit 13:43 Uhr.
- **Nebenbei gefunden:** Die Typprüfung des Desktops mit `tsc -p .` prüft nichts (`tsconfig.json` hat nur
  Verweise). Richtig sind `-p tsconfig.node.json` und `-p tsconfig.web.json`; so arbeitet auch der Release-Build.

### Echte Suche in Joyces AVA am 25.12. (Joyce: „Ja, Radar prüfen“, „und dann bitte prod veröffentlichung“), v0.1.1023

Eine Suche um Herford mit dem Stand v0.1.1022: 300 neue Firmen (vorher 65), 864 bekannte vorab
abgezogen, 120 aus dem Rückstand bewertet, 28 passend, eine Sammelmeldung. Der Firmenstatus-Wächter
(B32) meldete zum ersten Mal etwas: Warnungen bei 6 Firmen. Keine der 300 neuen war danach gelesen.
Vier Ursachen, alle behoben:

- **Plan kurz nach dem Start unbekannt** (seit 20.11.): Der Lesedienst fragte den Zwischenspeicher, der da
  noch leer ist. Unbekannt galt als kostenlos, also Schluss nach 30 Firmen, auch in bezahlten Plänen.
  Jetzt fragt er das Gateway.
- **Tote Websites zuerst:** Der Bestand ist geteilt, jeder Rechner versuchte nach jedem Start dieselben
  287 Fehlschläge, je rund zehn Sekunden in einzeln geöffneten Fenstern. Jetzt gibt das Gateway nie
  versuchte Firmen zuerst heraus und lässt gescheiterte 1, 7, dann 30 Tage ruhen; Adressen, die es im
  DNS nicht gibt, erkennt die App sofort.
- **Eine Runde nur mit Fehlschlägen beendete den Durchgang.** Jetzt hört er nur auf, wenn vom KI-Modell oder
  vom Gateway nichts zurückkommt.
- **Fachfremdes von der Karte:** Rund 60 % der Karteneinträge um Herford sind Versicherungen, Kanzleien,
  Maler. Das Modell urteilt jetzt einmal je Idealkundenprofil über die Arten (`karten-kategorien.ts`);
  ohne brauchbares Urteil wird nichts aussortiert.

Nachprüfung mit v0.1.1023 (lokal, deshalb nicht freigegeben): 251 Firmen gelesen, dann brach der Durchgang
ab, ohne eine Firma zu bewerten. Behoben in v0.1.1024:

- **Eine Firma mit der Website „47“** (gespeichert als „0.47“): Die neue DNS-Prüfung aus v0.1.1023 warf bei
  `www.47` einen Fehler, und der brach den ganzen Durchgang ab, bei jedem Lauf wieder. Jetzt werden Zahlen und
  IP-Adressen gar nicht erst als Website übernommen (Gateway und Desktop), und ein Fehler bei einer einzelnen
  Firma beendet nie den Durchgang.
- **Seite antwortet nie** (auf der Suche danach gefunden und nachgestellt, nicht die Ursache oben): Electron
  wartet mit `executeJavaScript` ohne Grenze, wenn eine Seite endlos weiterlädt oder rechnet. Jetzt mit
  Zeitgrenze (`main/fenster-skript.ts`), auch in der Link-Beobachtung.
- **Bewertung erst ganz am Schluss:** Der Durchgang liest jetzt mehrere hundert Websites und dauert eine
  halbe Stunde und mehr. Bewertet wird deshalb nach jeder Runde (100 Firmen), gemeldet weiter einmal am Ende.
  Die Treffer stehen bis dahin in `radar-vorgemerkt.json`, falls AVA vorher geschlossen wird.

Dazu zwei Kleinigkeiten auf der Radar-Seite: breitere Spalte „Warum passt sie?“, und der Satz „sucht gerade,
bis 50 … (jetzt 173)“ bei erreichtem Ziel. Tests `test:radar-lesen` (neu), `test:radar-suche`,
`test:radar-ziel`, Gateway `test-discovery-kandidaten`.

## Befunde vom 16.12. (Joyce beim Testen, Patrick per Sprachnachricht)

**Freigabe 18.12. (v0.1.1018):** Kandidat getaggt 14:23 Uhr (Commits `103e896d`, `90dcb4ae`;
Joyce: „bitte alles ausrollen“). Der macOS-Build für Apple Silicon brach um 15:11 Uhr ab
(GitHub verlor die Verbindung zum Runner); das wurde erst um 17:50 Uhr bemerkt. Um 17:50 Uhr
lief die Freigabe über die Konsole: Gateway (`90dcb4ae`, Maschine Version 435, Health-Check grün,
Warteschlangen gebunden) und Web-Apps ausgeliefert, der Desktop-Schritt scheiterte („Latest
release cannot be draft“). Den macOS-Build neu gestartet (grün 18:29 Uhr), danach den
Desktop-Schritt der Freigabe nachgeholt: 0.1.1018 ist „Latest“ für Apple Silicon und Windows.
Der Intel-Mac-Teil kam um 18:55 Uhr dazu; `latest-mac.yml` nennt seitdem beide Architekturen. Lehre: Wächter-Ergebnisse sofort
melden, auch wenn sie zwischen zwei Nachrichten von Joyce eintreffen.

Stand 16.12., 09:25 Uhr: B19, B20, B21 und der ChatGPT-Abo-Teil sind gebaut, getestet und im
Kandidaten v0.1.1016. B19, B20 und die Abo-Anzeige sind in der lokalen App am echten Fall
belegt, B21 und der Abo-Rückfall nur im Test. Die Mac-Benachrichtigungen sind nur Befund.

**Freigabe 16.12., 14:47 Uhr: v0.1.1017 in Produktion** (Kandidat v0.1.1016 plus B22; v0.1.1016
wurde nie freigegeben). Freigabe über die Konsole, Lauf 49811608610: Vorprüfung in Ordnung,
Desktop-Release 0.1.1017 ist „Latest“, Gateway-Commit `1329450c` (Maschine Version 434,
Health-Check grün, Warteschlangen gebunden), Web-Apps unverändert (main war schon gleich
staging). Server-Image gebaut; die Kunden-Server ziehen von selbst nach.
**Intel-Mac-Build nachgeladen um 16:00 Uhr.** GitHub hatte dem Teil (macOS x64) fünfmal
keinen Runner zugeteilt („not acquired by Runner“, Kapazitätsengpass bei macOS-Runnern); von
14:47 bis 16:00 Uhr lagen im Release nur arm64 und Windows, Intel-Macs fanden in der Zeit
kein Update. Der sechste Versuch lief durch: Das Release trägt jetzt auch `x64.dmg` und
`x64.zip`, `latest-mac.yml` nennt beide Architekturen.

### B19 Unter „Finanzen“ kommen keine Zahlen an (Patrick, 16.12.) – behoben, am echten Fall belegt

**Beobachtet:** „Unter Finanzen zieht er keine wirklichen Zahlen mehr raus, die
Mitarbeiterzahl aber schon. Das ist regelmäßig jetzt.“ Beispiel von Joyce: AFS Holding
GmbH (`GUETERSLOH_HRB_4020`), drei Abschlüsse, alle „noch nicht ausgewertet“.

**Ursache (company-publication):** Die Kennzahlen kommen aus der Auswertung des neuesten
Abschlusses (`processStateOfAffairs`). Seit dem Kapitel-Routing vom 08.10. sieht das
Modell nur noch Lagebericht-Blöcke und „Bilanz-Tabellen“. Als Bilanz galt eine Tabelle
nur, wenn „Bilanz“ oder „GuV“ in ihrer Überschrift stand oder ihr Text mit „Aktiva“
begann. Bei den kurzen Abschlüssen kleiner Gesellschaften (10 bis 20 Blöcke, verkürzte
Bilanz, oft ohne erkannte Überschriften) traf das nicht zu. Drei Fehler griffen ineinander:
1. Die Bilanz wurde nicht erkannt („0 Bilanz-Tabellen“).
2. Der alte Rückfall „Tabellen zuerst“ lief nie mehr, weil die semantische Nachsuche fast
   immer einen „Lagebericht“-Block findet und die geroutete Analyse dann abschließt.
3. Ein Ergebnis ohne Lage oder Ausblick (Thema „nothing“) wurde ganz verworfen, auch wenn
   es Kennzahlen trug. Eine reine Bilanz hat aber nie ein Thema.

**Beleg (Producer-Protokoll eines Kontos):** Seit dem 01.12. liefen 35 Auswertungen, 14
davon ohne eine einzige Bilanz-Tabelle, alle bei Abschlüssen mit 10 bis 20 Blöcken; der
Rückfall lief kein einziges Mal. AFS Holding am 13.12.: „1 Lagebericht-Blöcke → 1 Pakete,
0 Bilanz-Tabellen, von 11 Blöcken“. Bei großen Abschlüssen kommen Kennzahlen an (DENIOS SE
am 16.12.: 63), dort aber nur eine Bilanz-Tabelle, darum fehlt etwa das Eigenkapital als
Betrag.

**Korrektur (gebaut, 25 Tests grün, nicht committet):**
- `company-publication/src/infrastructure/utils/block-router.ts`: Bilanz und GuV zusätzlich
  am Inhalt erkennen (`bilanzPosten`, `istBilanzInhalt`: mindestens zwei verschiedene
  Posten mit Beträgen; Anlagen- und Verbindlichkeitenspiegel ausgenommen). Reihenfolge:
  an der Überschrift erkannte zuerst, dann nach Zahl der Posten. Ohne jede Tabelle zählt
  bilanzartiger Fließtext (ab drei Posten).
- `company-publication/src/infrastructure/openai/index.ts`: Bringt die geroutete Analyse
  keine Kennzahl, läuft der Rückfall über die noch nicht gesehenen Tabellen. Ein Ergebnis
  ist nur leer, wenn es weder Thema noch Kennzahlen hat (`istLeeresErgebnis`). Neue
  Protokollzeile „Analyse-Ergebnis: N Kennzahlen, Thema X“.
- Desktop `real-candidate-source.ts`: „Lage: NOTHING.“ steht nicht mehr im Alarm-Hinweis.

**Offen:** Am echten Dokument ist die Korrektur nicht geprüft (dafür muss der Producer mit
der App laufen). Schon verarbeitete Firmen bleiben leer, bis sie neu verarbeitet werden
(der Producer überspringt sieben Tage lang). Zweiter Befund aus den Daten, nicht behoben:
Die Mitarbeiterzahl ist bei DENIOS SE falsch (37 statt 486: „Innovationsmitarbeiter“ wurde
als Belegschaft gelesen).

**Die eigentliche Ursache (Probe am echten Dokument, 16.12., lokale App, von Joyce freigegeben):**
Die drei Punkte oben stimmen, greifen aber eine Stufe zu spät. Die Kennzahlen gingen schon
beim Auslesen der Seite verloren (`company-publication/src/infrastructure/utils/dom-walker.ts`).
Das Standardformat des Unternehmensregisters setzt die Überschrift der Bilanzseite in den
Tabellenkopf:

    <table class="std_table"><thead><tr><th colspan="3"><h4 class="z_titel">Aktiva</h4></th></tr>
    <tr><th></th><th>31.12.2025<br>EUR</th><th>31.12.2024<br>EUR</th></tr></thead>
    <tbody><tr><td>A. Anlagevermögen</td><td>…</td><td>…</td></tr>…

Der Ausleser hielt jede Tabelle mit einer Überschrift oder einem Absatz darin für einen
Container (Layout) und durchlief sie Zelle für Zelle. Dabei fällt Text unter 20 Zeichen weg:
sämtliche Beträge und kurze Posten wie „A. Eigenkapital“. Gespeichert wurden Textblöcke wie
„C. Verbindlichkeiten“ ohne Zahl. Betroffen ist jede Bilanz in diesem Format, also vor allem
die kurzen Abschlüsse kleiner Gesellschaften; bei großen fehlten dadurch einzelne Tabellen.

**Korrektur am Ausleser:** Nur eine Tabelle, die weitere Tabellen umschließt, ist immer ein
Container. Überschriften, Absätze und Listen in den Zellen machen eine Tabelle nur dann zum
Container, wenn sie keine Zahlentabelle ist (`istZahlentabelle`: mindestens zwei mehrspaltige
Zeilen und ein Fünftel reine Zahlenzellen). Überschriften im Tabellenkopf gehen in den Pfad
(„Bilanz > Aktiva“), Zeilenumbrüche in Zellen zählen als Leerzeichen („31.12.2025 EUR“).
Fließtext in Tabellenform bleibt Text.

**Belege (16.12.):**
- Vorher, erzwungener Lauf mit den drei ersten Korrekturen allein: „0 Bilanz-Tabellen, von 11
  Blöcken“, Rückfall „0 von 11 Blöcken ausgewählt (0 Tabellen, 0 Text)“, 0 Kennzahlen.
- Mitgeschriebenes HTML der drei Abschlüsse, Ausleser im echten Browser, dann Router: je
  zwei Bilanz-Tabellen („Bilanz > Aktiva“, „Bilanz > Passiva“) mit allen Zeilen.
- Nachher, erzwungener Lauf mit dem fertigen Producer: „Geroutete Analyse (einzel): 1
  Lagebericht-Blöcke → 1 Pakete, 2 Bilanz-Tabellen, von 7 Blöcken“, „Analyse-Ergebnis: 22
  Kennzahlen, Thema economic_state“. Gespeichert für 2025: Anlagevermögen, Finanzanlagen,
  Umlaufvermögen, Forderungen, Kassenbestand, Eigenkapital, Verbindlichkeiten mit
  Restlaufzeiten und die Bilanzsumme, je mit Vorjahreswert.

**Offen:**
- Altbestand: Schon verarbeitete Firmen bleiben leer, bis sie neu verarbeitet werden (der
  Producer überspringt sieben Tage lang; danach holt die Auffrischung es nach).
- Der Ausleser hat keinen automatischen Test, weil im Repo keine DOM-Bibliothek liegt. Geprüft
  wird er mit `scratchpad/probe-1016/dom-probe.mts` im Browser der lokalen App.
- AFS Holding stand nach der Probe mit „companyProfile läuft“ im Bestand (vorher „fehlt“),
  ohne dass der Profil-Dienst einen Auftrag bekam. Das kam nicht vom erzwungenen Lauf,
  sondern von einer Schleife im Stufen-Neustart: siehe B22.
- Mitarbeiterzahl bei DENIOS SE falsch (37 statt 486), nicht behoben.

### B20 Gesellschafterliste unter früherem Firmennamen wird verworfen (Joyce, 16.12.) – gebaut

**Beobachtet:** IMA Schelling Deutschland GmbH (`BADOEYNHAUSEN_HRB_7747`): „Firmenname im
Kopf (IMA Klessmann GmbH Holzbearbeitungssysteme) passt nicht zu IMA Schelling Deutschland
GmbH“. Die Prüfung verglich den Kopf der Liste nur mit dem heutigen Namen aus dem Register.

**Korrektur (structured-content):**
- Quelle der früheren Namen ist die Trefferzeile des Registerportals: Unter „Historie“
  stehen dort alle früheren Firmierungen. Der Producer steht für den Abruf der Liste ohnehin
  auf dieser Seite, es kostet keine weitere Portalabfrage
  (`application/verflechtungen/namenshistorie.ts`, gelesen in
  `infrastructure/webdrivers/handelsregister-webdriver.ts`).
- Ein früherer Name gilt im Kopf wie der heutige, mit Hinweis „ist ein früherer Name der
  Firma“ (`liste-pruefung.ts`, `kopfPasstZuFruehererFirma`), auch beim Vergleich zweier
  Lesungen (`auswertung.ts`). Ein früherer Name ohne tragenden Bestandteil zählt nicht; die
  übrigen Prüfungen (Registernummer, Summen) bleiben.
- Verworfene Listen neu lesen: `LESER_STAND` im Gateway auf v0.1.1016 angehoben
  (`lib/gesellschafterliste-nachholung.ts`). Listen, die vor dem 18.12. verworfen wurden,
  liest die Nachholung einmal neu, bei Nutzern mit der neuen App.
- Tests: structured-content 82 Fälle (neun neu), Gateway-Tests hängen jetzt am Stand des
  Lesers statt an festen Daten.

**Am echten Fall belegt (16.12., 08:58 Uhr, lokale App, von Joyce freigegeben):** „Jetzt
lesen“ für IMA Schelling: „frühere Namen laut Portal: IMA Maschinenfabriken Klessmann GmbH |
IMA Klessmann GmbH Holzbearbeitungssysteme“, danach „LISTE 2 Gesellschafter“ (Liste vom
02.02.2010: IMA Vermögensverwaltung GmbH 85 %, IMA Beteiligungs GmbH 15 %). Die Kette lief
weiter zur IMA Beteiligungs GmbH (`LANDAU_HRB_30517`, Liste gelesen). Die IMA
Vermögensverwaltung GmbH ist keiner Registerfirma zugeordnet.

**Nicht gebaut:** Die Namenshistorie aus den Stammdaten (`GermanCompanyHistory`) wird nicht
verwendet; die Tabelle hat keinen Index auf die Firmen-ID.

### B21 Rechtsform als Filter im Radar und im Workflow (Joyce, 16.12.) – gebaut

**Anlass:** Patrick will nur GmbHs verarbeiten. In Joyces Lauf mit vier Firmen war eine
reine GmbH, dazu eine SE, eine KG und eine GmbH & Co. KG. Radar-Kandidaten und die Filter im
Workflow kannten keine Rechtsform.

**Umsetzung:**
- Gateway: Die Ableitung der Rechtsform aus dem Namen liegt jetzt in `lib/rechtsform.ts`
  (vorher im Feld-Lader der Kontaktstrecke). `GET /v1/discovery/candidates?rechtsform=1`
  liefert je Kandidat `rechtsform`, `registerart` und den Namen der zugeordneten
  Registerfirma (`lib/discovery-kandidaten.ts`, `mitRechtsform`). Maßgeblich ist der
  Registername („DENIOS SE“), nicht der Name aus dem Web („DENIOS“); eine Abfrage der
  Stammdaten je Seite. Ist keine Rechtsform erkennbar, bleibt das Feld leer.
- Desktop: Die Rangliste reicht das Feld durch und filtert VOR dem Ordnen und Kürzen
  (`main/discovery/list.ts`, `nachRechtsform`): „die besten zehn GmbHs“, nicht „die GmbHs
  unter den besten zehn“. `discovery_candidates` hat den Parameter `rechtsformen`;
  Schreibweisen wie „gmbh & co kg“ werden erkannt (`shared/rechtsform.ts`), eine unbekannte
  Angabe ist ein Fehler. Kandidaten ohne erkennbare Rechtsform fallen bei gesetztem Filter
  heraus und werden gezählt. Die Bauanleitung für Workflows nennt den Filter.
- „GmbH“ meint die reine GmbH; GmbH & Co. KG, UG und gGmbH sind eigene Werte.
- Tests: Gateway `test:discovery-kandidaten` (fünf neu), Desktop `test:radar-rangliste`
  (fünf neu). Karte `radar-kandidaten-verstehen`, Prüfsatz, Vektoren.

**Grenzen:** Ein Treffer ohne Registerzuordnung, dessen Name keine Rechtsform nennt, hat
keine Rechtsform. Die Rechtsform steht nicht in der Radar-Tabelle der Oberfläche. Wirksam
wird der Filter erst mit dem Gateway dieses Kandidaten; ein älterer Gateway liefert das Feld
nicht, ein gesetzter Filter lässt dann nichts durch (und sagt das in `ohneRechtsform`).

### B22 Firmenprofil ohne Website pendelt zwischen „läuft“ und „fehlt“ (Joyce, 16.12.) – in Produktion seit 16.12. (v0.1.1017), im Staging am echten Fall belegt

**Beobachtet:** AFS Holding GmbH (`GUETERSLOH_HRB_4020`, eine Holding ohne Website) steht im
Vorgang `verflechtungen:GUETERSLOH_HRB_4020:mxouzim1` mit „companyProfile läuft“. Der
Profil-Dienst hat an dem Tag für die Firma nichts empfangen (`producer-logs/company-profile.log`).

**Ursache:** Der Neustart der Stufe Firmenprofil (`POST …/retry`, `stage: companyProfile`)
sendete zwei Auslöser. Der eine hängt an der Website und scheitert ohne Website mit 404.
Der andere, `structuredContent.createCompanyProfile` (Profil aus dem Unternehmensgegenstand),
hat seit dem 04.05.2026 keinen Empfänger: Der Profil-Dienst bindet nur noch
`website.createCompanyProfile`. Weil der zweite Versand „gelang“, setzte die Route die Stufe
auf „läuft“. Nach 30 Minuten macht der Zeitwächter daraus „fehlgeschlagen“
(„Zeitüberschreitung“), ohne Aufgabe-Marke. Der Heartbeat der App nimmt die Zeile beim
nächsten Takt wieder auf, und so weiter ohne Ende. Kein Dienst rechnet dabei, es entstehen
keine Kosten; die Firma steht aber abwechselnd als „in Arbeit“ und als „unvollständig“ im
Bestand, und Werkzeuge wie `neu_verarbeiten` melden „angestoßen“.

**Belegt am 16.12.:** Heartbeat der lokalen App 09:01:07 Uhr („picked 10 row(s) due for
retry“), danach „läuft“; um 09:34:43 Uhr setzt der Zeitwächter die Zeile auf
„fehlgeschlagen“ (Fortschritt des Vorgangs: `company-profile`, „Zeitüberschreitung“). Die
erste Runde stammt vermutlich vom 15.12. (B14: die Wiederaufnahme der alten App stieß an dem
Nachmittag Stufen im Kurzweg-Vorgang an; für das Profil selbst gibt es dazu keinen Beleg
mehr). Der erzwungene Jahresabschluss-Lauf hat damit nichts zu tun.

**Umgesetzt (Gateway):**
1. Neues Modul `G/lib/retry-ziele.ts` mit den Zielen je Stufe (aus der Route dorthin
   gezogen) und der Folgerung aus dem Versand (`retryAusgang`). Das Firmenprofil hat nur
   noch den Website-Auslöser; der Fall ohne Empfänger ist auch aus
   `publishStructuredContentRetry` entfernt.
2. Grundsatz in der Route: „läuft“ nur, wenn ein Auslöser unterwegs ist, den ein Dienst
   empfängt. Fehlt die Website (`KeineWebsiteFehler`), kann Profil oder Kontaktsuche nicht
   laufen: Eine gescheiterte oder wartende Zeile wird „übersprungen“ mit Begründung
   („Für diese Firma ist keine Website bekannt. …“) und verlässt die automatische
   Wiederholung. Das entspricht der Ableitung, die Pipeline-Ansicht, Firmenmatrix und
   Fortschritt für wartende Zeilen schon treffen.
3. Die Antwort trägt `hinweis` im Klartext, wenn nichts angestoßen wurde. Das MCP-Werkzeug
   `neu_verarbeiten` gibt ihn statt „Angestossen“ weiter, das Chat-Werkzeug `retry_stage`
   zeigt ihn in der Aktivitätszeile.

**Wirkung auf den Bestand:** Keine Korrektur von Hand nötig. Sobald dieses Gateway läuft,
wird jede betroffene Zeile beim nächsten Heartbeat-Takt einmal angefasst und steht danach
auf „übersprungen“. Legt der Nutzer später eine Website fest, laufen Profil und Kontakte wie
bisher.

**Geprüft:** neuer Test `test:retry-ziele` (9 Fälle, darunter der Befund und dass der
Auslöser ohne Empfänger nirgends mehr gesendet wird). Gateway-Typprüfung grün, 37 von 39
Testskripten grün (rot wie bisher `test-personen-abgleich`, `test-quota-resume`).
Desktop-Typprüfung grün. Lösungskarten `daten-fehlen-bei-firma` und `falsche-website`
ergänzt, Prüfsatz 402 Fälle: 397 Volltext, 392 mit Vektoren (vorher 396 und 391 von 401).

**Probe im Staging, 16.12., 09:47 bis 09:48 Uhr (Joyce: „Ja, erst prüfen“; lokale App im Stand
v0.1.1017, die installierte AVA lief nicht, Staging-Gateway `1329450c`, Prod-Gateway
`87e0c93c`):** Vorher steht `companyProfile` im Vorgang auf „fehlgeschlagen“
(„Zeitüberschreitung“, 0 Versuche). Ein Neustart des Profil-Schritts ohne Erzwingen
antwortet mit 202, `ok: false`, `grund: keine_website` und dem Hinweis „Für diese Firma ist
keine Website bekannt. Das Firmenprofil entsteht aus der Website; der Schritt ist
übersprungen.“ Danach steht der Schritt auf „übersprungen“ mit dieser Begründung, ohne
Termin für eine Wiederholung; `firma_lesen` meldet die Firma als vollständig aufbereitet.

**Ausmaß (Joyces Konto, 09:48 Uhr):** Die Liste der automatischen Wiederholung enthält
elf fällige Zeilen, alle `company-profile`, alle mit 0 Versuchen und einem Fehlerzeitpunkt
des Zeitwächters (08:54 oder 09:34 Uhr), für acht Firmen, fast alle in
Verflechtungs- und Nachhol-Vorgängen; drei davon gehören zu AFS Holding in anderen
Vorgängen. Die „10 Zeilen“ je Heartbeat-Takt der letzten Tage waren also diese Schleife.
Die Probe hat nur die eine Zeile angefasst; der Heartbeat der lokalen App lief in der
Sitzung nicht. Die übrigen Zeilen nimmt der nächste Takt einer laufenden AVA auf: ohne
Website werden sie „übersprungen“, mit Website läuft das Profil wirklich.

**Offen:** Dieselbe Frage („Versand ohne Empfänger gilt als angestoßen“) stellt sich, wenn
die Warteschlangen eines Dienstes noch nicht gebunden sind (B14, Wiederaufnahme beim Start).
Der Register-Dienst sendet das Ereignis ohne Empfänger weiter bei jedem Lauf mit
(„published 3 downstream events“); das setzt keinen Stand und stört nicht.

### B23 Heute-Liste zeigt das LinkedIn-Profil eines GGF nicht (Patrick, 17.12.) – in Produktion seit 18.12. (v0.1.1018)

**Beobachtet (Patrick, über Joyce):** Die Erkennung der geschäftsführenden Gesellschafter hat
geklappt. Auf der Heute-Liste stand der Name aber ohne LinkedIn-Profil, obwohl der Kontakt-Tab
der Firma ein Profil der Person zeigte. Welche Firma es war, ist noch nicht bekannt; Joyces
eigene Einträge (DENIOS, IMA Schelling mit Profil, Sollich ohne Profil in den Kontakten)
stimmen.

**Wege, auf denen das Profil verloren ging (am Code belegt):**
1. Beschäftigung geschlossen: Nennt das LinkedIn-Profil einen anderen Arbeitgeber (etwa die
   Betriebsfirma statt der Holding), schließt die Profil-Prüfung die Beschäftigung bei der
   Firma. Kontakt-Kurzform, Entscheider und Heute-Liste lesen nur aktuelle Personen; der
   Kontakt-Tab zeigt alle Personen mit ihrem Profil.
2. Doppelt angelegte Person (Website, LinkedIn-Firmenseite, gezielte Recherche): Die
   Heute-Liste nahm den ersten Eintrag mit passendem Namen, oft den ohne Profil.
3. Schreibweisen: Bindestrich („Hans-Peter“ / „Hans Peter“), Umlaut („Müller“ / „Mueller“),
   Akzente, „Nachname, Vorname“ und Klammerzusätze trafen nicht.
4. Zeitpunkt: Der Workflow merkt die Person vor, während die Kontaktsuche noch läuft; die Liste
   glich die Wege erst nach einem Tag neu ab.
5. Darstellung: Das Profil stand nur als kleines graues Symbol neben der Nummer, der Name selbst
   führte nirgendwohin.

**Umgesetzt (Desktop):**
- `kontakte-kompakt.ts`: auf Wunsch (`ehemalige: true`) die Personen ohne aktuelle
  Beschäftigung getrennt; ohne Wunsch unverändert (Chat und Modell sehen nur aktuelle).
- `heute/auswahl.ts`: Namensvergleich über Schreibweisen (Schlüssel auf der Platte
  unverändert); eine Person vereint alle gleichnamigen Einträge der Firma (fehlende Durchwahl,
  Mail, LinkedIn aus den anderen, wie im Entscheider-Abgleich); aus Einträgen ohne aktuelle
  Beschäftigung nur das LinkedIn-Profil, keine Nummer.
- `heute/dienst.ts`: vorgemerkte Anrufe ohne Profil gleichen stündlich neu ab.
- `HeuteListe.tsx`, `styles.css`: Mit Profil öffnet der Name das Profil (mit LinkedIn-Zeichen);
  E-Mail und LinkedIn stehen als beschriftete Knöpfe statt als graue Kreise.

**Geprüft:** `test:heute` (vier neue Fälle: doppelte Person mit Bindestrich, Umlaut und Titel;
geschlossene Beschäftigung, Nummer von dort nicht; „Nachname, Vorname“ und Klammerzusatz, andere
Person gleichen Nachnamens bleibt fremd; spät gefundenes Profil nach einer Stunde),
`test:kontakte-kompakt`, Desktop-Typprüfung grün. Darstellung hell und dunkel in einer Vorschau
mit der echten styles.css geprüft. Lösungskarten `heute-liste`, `workflow-heute-liste`,
Prüfsatz 405: 400 Volltext, 395 mit Vektoren (Fehlgriffe unverändert).

**In der lokalen App geprüft (18.12., 14:02 bis 14:10 Uhr, Joyce: „Ja, lokal prüfen“; die
installierte AVA war beendet):** Die Heute-Liste zeigt 27 Einträge; bei 17 von 26 Anrufen öffnet
der Name das LinkedIn-Profil, E-Mail und LinkedIn stehen als beschriftete Knöpfe (Bildschirmfoto
mit DENIOS, Meckelnborg). Vergleich alt gegen neu an echten Kontakten, nur lesend: 48 Firmen aus
„Meine Firmen“ mit fertigen Kontakten, 32 Organe (Geschäftsführung, Vorstand). Der Kontakt-Tab
zeigt für 18 ein Profil, die Heute-Liste fand bisher 17 und findet jetzt 18; keine Person
verliert ihr Profil. Der eine neue Fund (eproX GmbH, Joyce Marvin Rafflenbeul) ist genau Weg 1:
alle vier Beschäftigungen geschlossen, das Profil aktiv. Der Entscheider im Gateway kennt dort
kein Profil (17 von 32).

**Nebenbefund beim Start:** Ein Jahresabschluss-Dienst der installierten AVA lief seit dem
16.12., 15:15 Uhr verwaist weiter (Elternprozess beendet, keine Netzverbindung, 99 % einer CPU).
Die Stapelprobe zeigt eine Endlosschleife aus `setImmediate` und `TriggerUncaughtException`:
vermutlich wirft jede Ausgabe nach dem Ende des Elternprozesses (geschlossene Ausgabe), und die
Fehlerbehandlung schreibt erneut. TERM half nicht, beendet mit KILL; Probe unter
`scratchpad/waise-pub-32713.txt`. Nicht behoben.

**Offen:** Patricks Fall selbst ist nicht nachgestellt (Firma unbekannt). Der Entscheider im
Gateway sieht Personen mit geschlossener Beschäftigung weiter nicht; der Workflow sucht dann
mit `person_recherche` gezielt nach dem Profil. Der Kontakt-Tab zeigt ein deaktiviertes Profil
wie ein gültiges.

### B24 Verwaister Producer läuft mit 99 % CPU weiter (Befund 18.12.) – in Produktion seit 18.12. (v0.1.1018)

**Beobachtet:** Beim Start der lokalen App für B23 lief ein company-publication-Producer der
installierten AVA seit dem 16.12., 15:15 Uhr ohne Elternprozess weiter: keine Netzverbindung,
99 % einer CPU, SIGTERM wirkungslos (mit SIGKILL beendet, Stapelprobe
`scratchpad/waise-pub-32713.txt`).

**Zwei Ursachen, beide belegt:**
1. **Doppelter Start im Supervisor.** Um 15:15:26 Uhr wechselten die Zugangsdaten, während der
   Producer hochfuhr (`cycling producers`). `stop()` fand noch keinen Prozess und meldete sofort
   „gestoppt“; der laufende `start()` spawnte nach seinem `await buildEnv()` trotzdem, und der
   neue Start spawnte ein zweites Mal (im Protokoll zweimal „Application running“ um
   15:15:30 Uhr). Die App kannte nur den zweiten Prozess. Beim Update um 15:16:53 Uhr beendete
   sie nur diesen; der erste blieb.
2. **Endlosschleife im verwaisten Producer.** Alle Producer halten sich mit
   `uncaughtException` → `console.error` am Leben. Ohne App ist die Ausgabe eine geschlossene
   Pipe; jedes Schreiben wirft EPIPE, das wieder beim Handler landet. Nachgestellt mit dem
   Electron-Programm des Repos: Elternprozess endet, Kind läuft mit 99 % CPU weiter.

**Umgesetzt (Desktop, keine Producer-Änderung):**
- `producer-supervisor.ts`: `stop()` und `forceKill()` sagen einen Start ab, der noch auf
  `buildEnv()` oder die Port-Prüfung wartet (Zähler `startLauf`); ein abgesagter Start spawnt
  nicht und plant keinen Neustart. Ist beim Spawn noch ein alter Prozess bekannt, wird er vorher
  hart beendet.
- `producer-waechter.ts`: kleine Datei, die die App per `--require` vor jeden Producer lädt
  (geschrieben ins Temp-Verzeichnis, Name mit Prüfsumme): Fehler auf stdout/stderr (EPIPE)
  beenden den Prozess; alle zwei Sekunden prüft er, ob der Elternprozess noch lebt, sonst endet
  er. Offene Nachrichten stellt der Broker dem nächsten Producer zu.
- Lösungskarte `rechner-ausgelastet` (Lüfter läuft nach dem Beenden), Prüfsatz 406: 401 Volltext,
  396 mit Vektoren (Fehlgriffe unverändert).

**Geprüft:** neuer Test `test:producer-waechter` (12 Fälle): schreibendes und stilles Kind
enden nach dem Ende des Elternprozesses, Gegenprobe ohne Wächter dreht weiter, mit lebendem
Elternprozess läuft das Kind; echter `ProducerSupervisor` mit Producer-Ersatz: Neustart während
des Hochfahrens ergibt genau einen Prozess, `forceKill` beim Hochfahren sagt den Start ab und
sperrt den nächsten nicht. Gegenprobe gegen den alten Supervisor: zwei Prozesse, drei Fehler.
Desktop-Typprüfung grün.

**Offen:** Nicht in der lokalen App mit echten Producern geprüft (Absturz der App nachstellen).
Die Producer selbst behalten ihren Handler; der Wächter fängt den Fall von außen ab.

### Workflow nach WLAN-Ausfall (Joyce, 16.12.) – geprüft, kein Fehler

Ein wartender Lauf hält keinen Timer. Er steht auf „wartet“ und wird jede Minute neu
geprüft; ist das Gateway nicht erreichbar, passiert nichts und der nächste Takt versucht
es wieder (`runner.ts`, `continueWaiting`). Der Lauf vom 16.12. (`ex_8687435c-ef6`) hatte
drei von vier Firmen weitergegeben und wartete auf die Sollich KG (Kontakte liefen noch).
Grenze: Ein Schritt, der gerade selbst ins Netz ruft, scheitert ohne Wiederholung, wenn sie
am Schritt nicht eingeschaltet ist; das stünde als Fehler am Lauf.

### ChatGPT-Abo: Anzeige und Rückfall auf den Schlüssel (Joyce, 16.12.) – gebaut

- Der Knopf „Continue with ChatGPT“ blieb nach dem Verbinden stehen (so gebaut, als „neu
  verbinden“). Jetzt nur noch ohne Plan-Freigabe.
- Die Statuszeile im Chat, die Verbrauchsbuchung und AVAs eigene Auskunft nannten das
  Modell des API-Schlüssels, obwohl über das Abo mit dessen Modell gerechnet wurde. Neu:
  Status trägt Zugang und wirksames Modell (`providers/manager.ts`, `wirksamerStatus`).
- Rückfall: Ist das Kontingent des Abos aufgebraucht, läuft derselbe Aufruf sofort über den
  eigenen Schlüssel, sonst über den der Organisation; das Abo wird nach 15, 30, 60 Minuten
  wieder versucht (`providers/abo-rueckfall.ts`). Die Kontingent-Antwort wird nicht mehr
  fünfmal mit Wartezeit wiederholt.
- Test `test:abo-rueckfall` (74 Fälle, auch durch den echten Anbieter und den Manager mit
  nachgestellten Antworten von OpenAI). Karten, Prüfsatz, Vektoren nachgezogen.
- In der lokalen App belegt (16.12.): Statuszeile „bereit · GPT-6.3-Astra · ChatGPT-Abo“ bei
  verbundenem Abo und hinterlegtem Schlüssel; die Abo-Karte zeigt nur noch „Verbrauch bei
  ChatGPT ansehen“ und „Trennen“. Der Rückfall selbst ist nur im Test belegt (ein leeres
  Kontingent lässt sich nicht herbeiführen).
- Nicht umgestellt: Producer (warten weiter selbst), Mail-Einordnung (nimmt weiter den
  Schlüssel).

### Desktop-Benachrichtigungen auf dem Mac (Joyce, 16.12.) – nur Befund

Voreinstellung ist „aus“ (`alert-prefs-store.ts`, `pushEnabled: false`). Auf Joyces Mac
gibt es für kein Konto eine gespeicherte Einstellung, und AVA (`com.ava.desktop`) steht
nicht in den macOS-Mitteilungseinstellungen: Die App hat dort nie eine Benachrichtigung
ausgelöst. Dazu kommen Schwelle „Warnung“ und Ruhezeit 19 bis 7 Uhr samt Wochenende. Ob
macOS sie nach dem Einschalten zeigt, ist nicht geprüft.

## B17 Gelesene Gesellschafterlisten gehen beim Speichern verloren (Befund 15.12., in Produktion seit 15.12. abends)

**Beobachtet:** Die Liste der AFS Holding GmbH (`GUETERSLOH_HRB_4020`) wurde am 15.12.
zweimal richtig gelesen („LISTE 2 Gesellschafter“, 16:27:14 und 16:35:06) und beide Male
nicht gespeichert: „Speichern fehlgeschlagen (Stammdatendienst antwortet 500)“.
Derselbe Fehler stand schon am 13.12. hinter dem roten Registerpunkt der Holding. Im
Protokoll des Prod-Gateways steht er am 15.12. auch für Listen eines anderen Kontos
(`WIESBADEN_HRB_33791` 14:58 Uhr, `BADOEYNHAUSEN_HRB_7484` 15:57 Uhr).

**Ursache (Protokoll des Stammdatendienstes, 15.12., 16:36:15 Uhr):** „Transaction
already closed … The timeout for this transaction was 60000 ms, however 68736 ms
passed“, ausgelöst in `prisma.$queryRaw`. Im Speicherweg
(`master-data/src/infrastructure/repositories/shareholdings-repository.ts`,
`listeSpeichern`) sucht `firmaPerName` einen Firmen-Gesellschafter ohne zugeordnete
Registernummer über den Namen:

    WHERE lower(trim(regexp_replace(name, '\s+', ' ', 'g'))) = …

Der Text steht in einer JavaScript-Vorlage; dort wird aus `\s` ein `s`. An die
Datenbank geht `regexp_replace(name, 's+', ' ', 'g')` (nachgestellt mit `Prisma.sql`).
Zwei Folgen:
1. Der Ausdruck passt nicht zum Funktionsindex `GermanCompany_name_norm_idx`. Die
   Abfrage liest die ganze Firmentabelle (rund 10,5 Millionen Zeilen), danach die
   Namenshistorie. Seit dem Zuwachs durch die anderen Länder dauert das länger als die
   60 Sekunden der Transaktion; die ganze Liste wird verworfen.
2. Der Vergleich ist auch inhaltlich falsch: Er ersetzt Folgen des kleinen Buchstabens
   „s“ durch ein Leerzeichen und fasst Leerraum nicht mehr zusammen. Ein
   Firmen-Gesellschafter wird über den Namen nur gefunden, wenn sein Name kein kleines
   „s“ und keinen doppelten Leerraum enthält.

**Wirkung:** Jede Liste mit einem Firmen-Gesellschafter, den das Gateway nicht schon
über die Registernummer zuordnet, lässt sich nicht speichern. Das trifft gerade die
Fälle, um die es Patrick geht: die Holding in der Kette. Der Stand zeigt FEHLER, die
Nachholung versucht es alle sechs Stunden mit demselben Ausgang, jedes Mal mit rund
sieben Portal-Abfragen und zwei Modellaufrufen beim Nutzer. Wie viele Listen betroffen
sind, ist nicht gezählt (kein Lesezugriff auf die Datenbank).

**Umgesetzt (15.12., Stammdatendienst, Commit `6ef29a0`):**
1. Der Ausdruck steht als Konstante `NAME_NORM_SQL` in
   `shareholdings-repository.ts`, als gewöhnliche Zeichenkette mit `'\\s+'`, und wird
   mit `Prisma.raw` in beide Abfragen gesetzt. Ein Test vergleicht sie Zeichen für
   Zeichen mit den beiden Indizes der Migration `20260916160000_name_index`.
2. Die Zuordnung der Firmen-Gesellschafter läuft vor der Transaktion der Liste
   (`firmenAufloesen`): erst die Registerangabe, sonst der Name. Die Namenssuche hat
   eine eigene kurze Transaktion mit `statement_timeout` von 4 Sekunden je Abfrage
   (`NAMENSSUCHE_FRIST_MS`); die Frist setzt die Datenbank selbst durch, eine hängende
   Suche belegt keine Verbindung. Scheitert die Suche, bleibt der Gesellschafter Text
   ohne Zuordnung, eine Warnung steht im Protokoll, und die Liste wird gespeichert.
   Derselbe Name wird je Liste einmal gesucht.
3. Die Protokollzeile nennt jetzt Zahl und Dauer der Namenssuchen
   („… 4 Firmenkanten, 5 Namenssuche(n) in 48 ms“). Daran lässt sich nach dem
   Ausrollen ablesen, ob der Index in Produktion greift.

**Geprüft:**
- Sieben neue Testfälle in
  `src/infrastructure/repositories/__tests__/shareholdings-repository.test.ts`
  (Ausdruck gegen Migration, Abfragetext, Reihenfolge vor der Transaktion, Historie,
  mehrdeutig, gescheiterte Suche, Registerangabe, doppelter Name); die Datei ist mit
  16 Fällen grün. Drei andere Suiten des Dienstes sind rot, vorher wie nachher und ohne
  Bezug (`german-companies-repository`, `upsert-many-delta`,
  `get-german-companies-count-query`: veraltete Tests).
- Gegen eine Wegwerf-Datenbank (Postgres 15 im Docker-Container, Schema aus den
  Migrationen, 400.000 Firmen): alter Abfragetext „Seq Scan“, 498 ms, kein Treffer;
  neuer Text „Index Scan using GermanCompany_name_norm_idx“, 0,05 ms, Treffer auch bei
  Namen mit „s“ und mit doppeltem Leerraum. Der echte Speicherweg mit sieben Zeilen:
  Zuordnung über Name, früheren Namen und Registerangabe richtig, mehrdeutiger Name
  bleibt ohne Zuordnung, fünf Namenssuchen in 48 ms. Bei gesperrter Namenshistorie
  bricht die Suche nach 4 Sekunden ab, die Liste ist gespeichert.
- Typprüfung der Build-Konfiguration ohne Fehler.

**Gleiche Fehlerklasse:** Alle Zeichenketten und Vorlagen in Stammdatendienst, Gateway,
den Producern, der Desktop-App und den Paketen maschinell nach verschluckten
Rückstrichen durchsucht (rund 680 Dateien). Zwei Stellen im Gateway:
`lib/linkedin-leads.ts` und `routes/v1/companies.ts` schrieben `linkedin\.com` in ein
SQL-Muster; an die Datenbank ging `linkedin.com`, der Punkt stand für ein beliebiges
Zeichen. Kein Index hängt daran, die Wirkung war keine. Beide berichtigt, sie gehen
mit dem nächsten Kandidaten hinaus.

**Ausgerollt (15.12., 21:51 Uhr, Joyce: „Ja, ausrollen“):** von Hand per `fly deploy`,
Release v137 (vorher v136 vom 13.12.). Der Migrationsschritt fand 14 Migrationen und
keine ausstehende. Die Maschine läuft, `/health` antwortet mit 200. Der Push auf
`main` löste wie immer den GitHub-Lauf „Fly Deploy“ aus, der ohne Build-Secret
scheitert (B8).

**Belegt in Produktion (15.12., 23:03 Uhr):** Die Liste der AFS Holding wurde
gespeichert, „1 Namenssuche(n) in 32 ms“; der Index greift (siehe Probe mit v0.1.1013).

**Offen:**
1. Listen im Stand FEHLER liest die Nachholung nach sechs Stunden von selbst neu.
   Listen, die früher gespeichert wurden, als die Tabelle noch kleiner war, können
   Firmen-Gesellschafter ohne Zuordnung enthalten, weil der Vergleich ihren Namen nie
   traf. Die heilt erst ein neues Lesen oder ein Nachzug über die Namen (Schreibzugriff
   auf die Produktionsdatenbank, nur mit Freigabe). Die Zahl ist nicht bekannt.

## B18 Import läuft erst nach bis zu 15 Minuten an (PM-2026-0070, Befund 15.12., in Produktion seit 15.12. spät)

**Meldung (Patrick, 13.12., 17:32 Uhr, App 0.1.1007, über den Chat):** Radar-Import
`8ca105bb-…` mit 9 Firmen um 17:18:45 Uhr. Bei zwei Statusprüfungen stehen alle 9 auf
„wartet“, Stammdaten fertig, alle Folgeschritte ohne Versuch. Im Protokoll des
Register-Producers steht je Firma „not in services, skipping“.

**Ausgewertet am 15.12. (Protokolle beider Meldungen, in der Konsole gelesen):**
- Die App lief beim Import erst seit anderthalb Minuten (Start 17:17:09 Uhr).
- 17:18:45 Uhr: `company-publication` empfängt alle 9 Firmen des Vorgangs und
  überspringt alle 9 („not in services“). 17:20:27 Uhr: `structured-content` ebenso
  (davor war er mit zwei Listen der Nachholung beschäftigt). Website, Profil und
  Kontakte bekommen nichts, weil sie erst der Register-Producer anstößt.
- 17:32:17 Uhr, genau 15 Minuten nach dem Start-Durchlauf: Die Wiederaufnahme der App
  (`D/main/producer-resume.ts`) findet die wartenden Stufen und stößt je Firma alle
  Stufen auf einmal an (B14). Bis 18:02 Uhr ist der Import durch.

**Ursache am Code:** Der Stammdatendienst gibt jedem Import die Dienste-Liste des
Nutzers mit (`transaktion-starten.ts:80` und
`emit-german-company-upsert-events-command.ts:195`: `user.tenant.services`). Ein neuer
Nutzer wird beim ersten Aufruf mit leerer Liste angelegt
(`users-repository.ts:75–86`, „the operator promotes a tenant to a paid tier
explicitly via the billing surface“). Kein Code füllt sie je. Die Producer überspringen
einen Auftrag, in dessen Liste ihr Name fehlt (`structured-content`,
`company-publication`, `website`). Zugang und Kontingent regelt längst das Gateway
(`tryReserve`); die Liste ist ein Rest aus der Zeit davor.

**Gegenprobe:** In den lokalen Protokollen von Joyces App steht bei 986 empfangenen
Register-Aufträgen kein einziges „not in services“. Ihr Konto ist alt und hat die Liste
gesetzt.

**Wirkung:** Bei jedem Nutzer mit leerer Liste (vermutlich alle, die sich selbst
registriert haben; nicht gezählt, kein Lesezugriff auf die Datenbank) startet ein
Import nicht mit dem Import, sondern mit dem nächsten Durchlauf der Wiederaufnahme: bis
zu 15 Minuten später, und nicht in der vorgesehenen Reihenfolge (Register zuerst, dann
Website, Profil, Kontakte), sondern alle Stufen zugleich. Der Status zeigt so lange
„wartet“ ohne Grund. Ob die falsche Reihenfolge Ergebnisse verschlechtert (Profil vor
Website), ist nicht untersucht.

**Umgesetzt (15.12., Joyce: „Ja, B18 beheben“; Stammdatendienst, Commit `6ef6dd3`):**
1. Neue Funktion `diensteFuerAuftrag` in `MD/application/common/utils/dienste.ts`: Eine
   leere oder fehlende Liste heißt „alle Dienste“ (`ALLE_DIENSTE`, dieselbe Liste, die
   das erneute Anstoßen einer Stufe schon benutzte). Eine gesetzte Liste bleibt, wie sie
   ist (Kurzweg der Verflechtungen mit seinen Markern, bewusst eingeschränkte Konten).
2. Sie steht an allen Stellen, die eine Liste in den Kopf eines Auftrags schreiben:
   Import-Start (`transaktion-starten.ts`), älterer Importweg
   (`emit-german-company-upsert-events-command.ts`, zwei Stellen) und die Aufträge je
   Firma (`publish-company-producer-triggers.ts`).
3. **Nebenbefund, mit behoben:** Firmen, die aus dem Parken freigegeben werden
   (`/internal/companies/republish-triggers`), bekamen gar keine Liste mit. Die Producer
   lesen das als leere Liste und überspringen den Auftrag. Das traf jeden Nutzer, auch
   alte Konten; auch dort sprang erst die Wiederaufnahme ein.
4. Kein Eingriff in die Daten, keine Migration.

**Geprüft:** elf neue Testfälle (`dienste.test.ts`, `transaktion-starten.test.ts`, zwei
weitere in `publish-company-producer-triggers.test.ts`), Typprüfung ohne Fehler; die
Unit-Tests des Dienstes: 14 Suiten grün, die drei schon vorher roten ohne Bezug.
**Nicht geprüft:** ein echter Import eines Nutzers mit leerer Liste (geht erst nach dem
Ausrollen, mit einem solchen Konto).

**Ausgerollt (15.12., 22:21 Uhr, Joyce: „Ja, ausrollen“):** von Hand per `fly deploy`,
Release v138. Der Migrationsschritt fand 14 Migrationen und keine ausstehende, die
Maschine läuft, `/health` antwortet mit 200.

**Offen:** an einem Import von Patrick prüfen: Im Protokoll des Register-Producers darf
kein „not in services“ mehr stehen, die Verarbeitung beginnt mit dem Import.

## PM-2026-0071 „GGF-Freigabe fälschlich 0 von 9“ (13.12., eingeordnet am 15.12.)

**Meldung (Patrick, 13.12., 18:18 Uhr, App 0.1.1007):** Workflow „GGF-Akquise: Radar bis
Heute“ Version 4, Lauf `ex_5e4b6bf4-981`. Nach fehlerfreiem Import liefert die Freigabe
„Heute: GGF prüfen“ 0 von 9, je Firma nur die Registerkennung und ein leeres
Personenobjekt. Gegenbeleg Witt Elektro GmbH (`BRAUNSCHWEIG_HRB_206952`): Eugen Witt
ist Geschäftsführer laut Register und hält laut Liste vom 08.07.2011 100 %; Kontakt mit
LinkedIn-Profil vorhanden; Gesellschafter und Kontakt tragen verschiedene
Personenkennungen. Zwei frühere Läufe meldeten ungültiges JSON im Schritt „GGF
ermitteln“. Außerdem 9 statt 10 Firmen.

**Einordnung:** Das ist der Anlass von B11 und B16, kein neues Thema. Der Workflow
stammt aus der Zeit vor dem Datenpunkt: Er ermittelt den geschäftsführenden
Gesellschafter selbst, in einem Schritt, der Register, Liste und Kontakte über ein
Modell verbindet. Seit v0.1.1008 (in Produktion seit 14.12.) liefert AVA das Urteil
als Datenpunkt (`company_entscheider`), mit Abgleich über Name und Geburtsdatum statt
über Personenkennungen und mit der Zahl der nicht Entscheidbaren statt „0 Treffer“.
B16 (Kandidat v0.1.1012), B17 (in Produktion) und G6 (gebaut) schließen die Fälle, in
denen dem Urteil die Eingaben fehlen.

**Nicht behoben ist damit Patricks gespeicherter Workflow:** Seine Schritte bleiben,
wie sie gebaut wurden. Er muss neu gebaut werden, sodass er den Datenpunkt abfragt.
**Nicht geprüft:** ob der Datenpunkt Eugen Witt heute als geschäftsführenden
Gesellschafter ausweist (die Firma steht nicht in Joyces Liste; das Protokoll enthält
keine Schrittdaten des Laufs) und warum der Radar 9 statt 10 Firmen lieferte.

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

### Umsetzungsstand 26.12. (Joyce: „Ja, bauen“), B33, v0.1.1025

- **Feld im Profil:** Häkchen im Formular (acht häufige, Rest unter „Weitere“), `rechtsformen` in `icp_set`,
  Übernahme aus einem Dokument, Kontext für verbundene KIs. Nichts angehakt heißt alle.
- **Ein Kriterium genügt.** Ort und Umkreis sagen nur, wo gesucht wird, Ausschlüsse allein reichen nicht.
  Ohne Ort gilt der eigene Firmensitz (`discovery/firmensitz.ts`): Website aus der Start-Analyse, sonst
  Domain der Anmelde-Adresse, daraus PLZ und Ort im Impressum. Ist er nicht zu ermitteln, fragt AVA nach
  dem Ort. `/v1/geo/places` löst dafür jetzt auch Postleitzahlen auf.
- **Feste Regel, kein KI-Urteil.** Die Rechtsform steht nicht im Text für die Bewertung. Häkchen setzen oder
  entfernen verwirft deshalb keine Punkte und kostet nichts; bestehende Profile behalten ihre Punkte.
- **Andere Rechtsform:** weder lesen noch bewerten, in der Liste mit Grund. Das Register liefert nur die
  gewählten Formen, mit eigener Leseposition je Auswahl.
- **Nicht erkennbar:** bleibt in der Liste, zählt getrennt („Rechtsform unklar“), nicht für das Ziel, keine Meldung.
  Neue Mini-Profile merken sich den vollen Namen aus dem Impressum; schon gelesene Firmen haben ihn erst
  nach dem nächsten Lesen (spätestens nach sechs Monaten) oder nach der Registerzuordnung.
- **Nur die Rechtsform:** 100 Punkte im Suchgebiet ohne KI, Google-Suche „GmbH Bielefeld“ reihum über die Orte.
- **Vorrang:** Eine ausdrückliche Rechtsform im Chat oder Workflow geht dem Profil vor.
- Tests: `test:radar-rechtsform` (neu), Gateway `test-discovery-kandidaten.mjs`. Hilfekarte `radar-rechtsform`.
- **Freigabe 26.12.** (Joyce: „auf production ausrollen“): v0.1.1025 seit 12:44 Uhr in Produktion (Gateway, Desktop
  für Apple Silicon und Windows, Web-Apps).
- **Noch nicht erprobt:** eine echte Radar-Suche mit gesetzter Rechtsform. In Joyces Radar hätten mit „nur GmbH“
  119 der 253 passenden Firmen die richtige Form, bei 79 ist sie nicht erkennbar, 55 haben eine andere.

## Befunde vom 28./29.12. (PM-2026-0098 bis 0105, Patrick, App 0.1.1026) – B35, in Produktion seit 29.12. (v0.1.1027)

Acht Meldungen („Neue Themen“, Joyce 29.12.), alle mit Protokoll. Sechs sind gebaut, zwei sind Auskünfte
(0100, 0101). Keine Migration. Betroffen: Desktop, Gateway und Web-App (ava-app).

| Meldung | Ursache | Umsetzung |
|---|---|---|
| 0098 Profil auf der Heute-Karte, nicht bei der Geschäftsführung (E. Scheurle) | Heute-Liste und Reiter „Personen“ verglichen Namen auf zwei Arten; bei zwei passenden Kontakten ordnete der Reiter gar nicht zu | eine Namensregel (`shared/personen-name.ts`, Zwilling in ava-app `lib/personen-name.ts`); doppelt Angelegte auf einer Karte; „vielleicht dieselbe Person“ nur als Hinweis, Zusammenführen auf Ansage |
| 0099 Heute-Karten einheitlich | Der Name führte zu LinkedIn, Knöpfe je nach vorhandenem Weg anders | Name → Personen der Firma, Firma → Firmenseite; Telefon, E-Mail, LinkedIn immer am selben Platz, Fehlendes deaktiviert (`KontaktWege.tsx`) |
| 0100 Profilsuche über Apify | Frage | Auskunft: nein, die Suche nach einer unbekannten Profil-Adresse läuft über die Websuche; Apify nur für Mitarbeiterlisten und Aktivität |
| 0101 Vorrang bei Registerabfragen | Frage | Einschätzung, siehe unten; nicht gebaut |
| 0102 Strecke ohne Firmennamen und Kontaktwege | Leads ohne `companyName` blieben namenlos, vorhandene wurden nie ergänzt; Kontaktwege gab es in der Ansicht nicht | Gateway trägt den Registernamen nach (auch bei vorhandenen Leads, ohne Duplikate); Spalte und Abschnitt „Kontaktwege“ aus dem Bestand, samt Prüfstand und Zentrale; neue Aufnahmen bringen Name und eindeutige Person mit |
| 0103 Sammelaktion ohne Score | Firmen ohne Punkte waren ausgeschlossen | Auswahl nach Grund (Website nicht erreichbar, zu wenig Text, Lesen untersagt, keine eigene Website, nicht lesbar, außerhalb des Gebiets, andere oder offene Rechtsform) mit Zahlen; wartende Firmen sind nie wählbar; auch im Chat |
| 0104 LinkedIn-Aktivität einmal abrufen | nur der gemeinsame Watchlist-Lauf | Werkzeug `linkedin_profil_aktivitaet`: genau ein Profil, höchstens 50 Einträge je Art, Rückfrage mit Höchstpreis und Restlimit, Watchlist bleibt unverändert |
| 0105 Kontaktdaten fehlen auf der Karte (Konzelmann) | Die Karte kannte nur die Wege der einen Kontakt-Id | alle gespeicherten Wege der Person, Firmentelefon und Anschrift getrennt; abgeleitete Adressen tragen „ungeprüft“ |

**0101, Einschätzung am Code:**
- Importe und Stammdatenpflege zählen ihre 60 Abfragen je Stunde getrennt, in zwei Prozessen. Die Pflege nimmt den
  Importen also kein Kontingent weg. Zusammen können es aber mehr als 60 je Stunde von einem Anschluss werden, und
  die Nutzungsordnung des Portals erlaubt 60.
- Die Pflege wartet auf freie Abfragen, Registerabrufe eigener Importe zählen nur mit und warten nicht. Nur die
  Gesellschafterlisten warten in einer Schlange. Einen Vorrang zwischen beiden Aufgaben gibt es nicht; pausiert wird
  die Pflege bisher nur bei aktivem Chat, im Akkubetrieb oder von Hand.
- Rund sechs Abfragen je Liste: Suche, Dokumentansicht, Ordner aufklappen, Blatt wählen, Download.
- Eine gelesene Liste gilt 30 Tage je Firma, unabhängig von der Organisation.
- Vorschlag: ein gemeinsamer Zähler für beide Prozesse; die Pflege pausiert, solange eigene Importe oder Listen
  laufen oder warten; Verbrauch je Zweck in der App. Entscheidung Joyce offen.

**Beim Prüfen gefunden und behoben:** Die Rücknahme einer Zusammenführung ließ den Vermerk „inaktiv seit“ an den
wieder aktiven Angaben stehen (`personen-abgleich.ts`). Der Test dazu war rot, weil seinem Testschema drei Spalten
fehlten; beides ist repariert.

**Geprüft:** Typprüfungen Desktop, Gateway und Web-App ohne Fehler; Desktop 83 Suites (rot nur die drei schon vorher
roten: `hintergrundaufgaben`, `auffrischung`, `suggestions`), Gateway 41 Suites (rot nur `test-quota-resume`, ebenfalls
schon vorher); Build der Web-App; Wissenskarten 344, keine kaputt. Alle geänderten Ansichten in einer Vorschau mit
Beispieldaten angesehen, hell und dunkel, in der Web-App auch in Handybreite.

**Noch nicht erprobt**
- Echte Daten: weder Scheurle, Konzelmann noch die Strecke „GGF aus Heute“ sind mit der neuen Version angesehen.
- LinkedIn-Einzelabruf: nur mit nachgestellten Antworten, kein bezahlter Apify-Lauf.
- Die Strecke bleibt angehalten, es wurde niemand angesprochen.

## Vorrang der Importe bei Registerabfragen (PM-2026-0101, Joyce 29.12.: „Ja, bauen“) – B36, mit v0.1.1028

- **Ein Abfragebuch je Rechner** (`portal-buch.ts`, zeichengleich in `packages/register-delta`, `structured-content` und
  `services/desktop`): Registerstufe, Gesellschafterlisten, Live-Suche und Stammdatenpflege zählen zusammen gegen die
  60 Abfragen je Stunde des Portals. Es stehen nur Zeitpunkte und Zwecke darin, nie Firmen.
- **Importe gehen vor:** Laufen eigene Importe oder warten Listen, pausiert die Pflege und gibt ihren Browser frei. Ein
  angefangenes Blatt darf fertig werden.
- **Anteil der Pflege:** höchstens 45 der 60 Abfragen, gemessen an allen. Aufträge an anderen Quellen laufen weiter.
- **Anzeige:** Verbrauch je Zweck und Pausengrund in den Einstellungen und im Chat (`register_delta_status`).
- Ohne Abfragebuch (Server) oder wenn es nicht beschreibbar ist, zählt jeder Prozess wie bisher für sich.
- Tests: `test:portal-buch`, `test:mithelfen`, register-delta, structured-content (`portal-takt`).
- **Noch nicht erprobt:** ein echter Import neben laufender Pflege, Windows. Importe selbst warten nicht an der Grenze.

## Kontaktstrecken mit dem Dienste-Simulator (Joyce, 29.12.) – B37, mit v0.1.1028

Der Dienste-Simulator (`ava-dienste-simulator.vercel.app`) spielt CompLeadly und Versendio. Beim ersten Durchlauf
fielen vier Lücken in AVA auf; Joyce: „Ja, beheben“. Betroffen: Desktop und ein neues Feld im Gateway
(`dienstVorlageId` an der Stufe). Keine Migration.

| Lücke | Ursache | Umsetzung |
|---|---|---|
| CompLeadly-Vorlage traf die Sperrliste statt der Zielgruppe | Das Suchmuster fand „lead“ im Dienstnamen; Pflichtfelder zählten bei der Wahl nicht | Der Dienstname zählt nicht mit, die Zielgruppe ist Bedingung, bei mehreren Treffern entscheidet, welches Werkzeug mit den Angaben vollständig belegt ist; Vor- und Nachname getrennt (`vorname()`, `nachname()` in Workflows) |
| Antworttext fehlte in der Kurzmeldung | nur oberste Ebene der Nutzlast gelesen | Text auch aus `metadata`, `data`, `payload`; dazu Wortlaut in der Benachrichtigung |
| Antwort brachte die Strecke nicht weiter | Ereignisse lösten nur eine Benachrichtigung aus | `kontaktstrecke/dienst-anbindung.ts`: Zuordnung über Bestand oder eindeutigen Namen, Einordnung wie bei Mail-Antworten, doppelte Zustellung wirkt einmal, bei Fehlern kommt das Ereignis erneut dran |
| Brief-Schritt nicht testbar | Aufrufe von Versendio waren unbekannt, nur die echte Adresse zugelassen | Aufrufe nach dem Quelltext des Anbieters; Testadresse des Simulators steht im Code, jede andere bleibt ausgeschlossen; Kennung des Briefs an der Stufe |

**Beim Prüfen gefunden und behoben:** Blieb ein früherer Versandversuch offen oder scheiterte er, hielt
`strecke_freigeben` den Brief beim zweiten Mal trotzdem als übergeben fest. Jetzt sagt AVA, dass der Ausgang offen
ist, und verweist auf `strecke_vorgaenge`. Ein Ereignis, das sich an der Strecke nicht festhalten lässt, hält die späteren nicht
auf: Es kommt als gewöhnliche Benachrichtigung (bei Störungen nach fünf Versuchen).

**Geprüft:** Typprüfungen Desktop und Gateway; `test:kontaktstrecke` (beide), `test:dienst-rest`, `test:workflows`,
`test:mail-verfolgung`, `test:heute`, `test:versand`; ganzer Durchlauf Vorlage → Zielgruppe → Rückmeldung → Strecke →
Brief gegen den Simulator auf dem Rechner, der Brief auch gegen den Simulator im Netz.

**Noch nicht erprobt:** Joyces echte AVA mit Simulator und echtem Gateway; das echte CompLeadly (Werkzeugnamen und
Aufbau der Rückmeldung sind dort nur teilweise belegt) und das echte Versendio.

## Radar-Übernahme stand still (PM-2026-0114/0115, Patrick 30.12.) – B38, mit v0.1.1030

**Befund:** Der Radar meldete „Ziel erreicht: 74 passende Firmen warten“, aber weder der Workflow („die besten 20“) noch
der Import von Hand übernahm eine davon. Der Workflow-Lauf hieß trotzdem „erfolgreich“.

**Ursache:** Drei Stellen hielten sich gegenseitig fest.

| Stelle | Vorher | Jetzt |
|---|---|---|
| Zuordnung im Gateway (`firmen-zuordnung.ts`) | Jede ähnlich geschriebene Firma irgendwo im Land machte einen Treffer „mehrdeutig“ (Areus Engineering, Herrenberg, gegen Artus GmbH, Bad Wörishofen). Solche Treffer wurden auch nie über ihre Website angelegt | Andere Orte zählen nur bei gleichem Kernnamen oder wenn mindestens zwei Wörter vollständig übereinstimmen; ohne bekannten Ort bleibt die breite Auswahl (LinkedIn-Lead). Der Name laut Impressum sucht mit („Braun“ → „Gottfried Braun GmbH“) |
| Merkliste und Ziel (`offene-zuordnungen.ts`, `radar-ziel.ts`) | Nicht Zuordenbares wurde 30 Tage übersprungen, zählte aber weiter als „passend“: Der Radar pausierte, der Workflow hatte nichts zu tun | Diese Firmen zählen getrennt und halten die Suche nicht auf. Vermerke tragen den Stand der Zuordnungsregeln; ältere gelten nach dem Update nicht mehr |
| Anzeige | Ein Sammeltext für alle Gründe („keine passende Firma im Register und keine Website“), Lauf „erfolgreich“ | Genauer Grund je Firma; mehrere Registerfirmen stehen zur Auswahl, dazu „Keine davon“ (auch im Chat über `companyId`/`ueberWebsite`). Läufe unter der bestellten Zahl zeigen „0 von 20 übernommen“ mit Grund |

Fehler beim Abgleich einer einzelnen Firma stehen jetzt im Protokoll des Gateways.

**Geprüft:** Typprüfungen; `test:firmen-zuordnung` (Areus, Braun, Konzernmutter im Impressum), Radar-Tests (beste, Ziel,
Zuordnung, Warteschlange, Rechtsform, Rangliste, Suche, Lesen), `test:workflows`; die echten Suchtreffer zu Areus, Braun, ATU
und Brösamle; die Radar-Seite mit Beispieldaten, hell und dunkel.

**Noch nicht erprobt:** Patricks eigene Liste. Offen bleibt, warum ATU und Brösamle (beide zuordenbar) dort noch standen;
wahrscheinlich kamen sie erst nach dem letzten Workflow-Lauf dazu.

## KI-Modelle auf dem Stand vom 30.12. (Joyce) – B39, mit v0.1.1030

**Anlass:** GPT-6.3 Astra fehlte in der Modellauswahl der Konsole. Der Katalog stand auf dem 04.12., Astra 6.3 kam am 11.12.
App, Konsole und Server lesen dieselbe Liste.

| Anbieter | Neu | Empfehlung |
|---|---|---|
| OpenAI | GPT-6.3 Astra; Sprachmodus auf GPT Live 1.2 (Rückfall 1.1) | bleibt GPT-6 Luna |
| Anthropic | Claude Opus 5.6, Claude Sonnet 5.6 | Sonnet 5.6 statt 5.5 (gleicher Preis) |
| Google | Gemini Helium | Helium statt Gemini 4 Hydrogen (gleicher Preis) |
| Qwen | Qwen3.7 Plus, Qwen4 35B | bleibt Qwen4 Max |

Dazu: Enddatum statt „läuft aus“ im Namen, Bilder bei Qwen3.8 Flash und DeepSeek V4 Flash, neue Preise für Gemini 3.8/3.6
Flash ab 01.01.2027, Cache-Preise für Qwen, gründliche Recherche mit GPT-6.3 Astra.

**Dabei gefunden:** Die Anbindung an Anthropic (`@ai-sdk/anthropic` 2.0.77 in der App, 2.0.79 und 2.0.102 in drei
Producern) kannte die Claude-5-Reihe nicht. Folge laut Code: Chat-Antworten endeten bei 4.096 Token (Denken zählt mit), und
strukturierte Antworten erzwangen ein Werkzeug, was Sonnet 5.5, Opus 5.5 und Fable 5.x mit Fehler 400 ablehnen. Jetzt
2.0.119 (Anthropic) und 2.0.117 (Google).

**Bewusst nicht aufgenommen:** Mistral 5 Flash und 5 Nano (nur Vorschau, kein Widerspruch gegen Datensammlung); neue lokale
Modelle (Qwen 3.8 27B, Qwen4 35B, Muse Glimmer 1.5), weil sie hier nicht erprobt sind.

**Geprüft:** abgefangene Anfragen an acht Claude- und vier Gemini-Modelle (Werkzeugwahl, Antwortlänge, Schema, Signaturen);
beide Preistabellen gegeneinander; alle Gateway-Tests; alle Desktop-Tests bis auf drei schon vorher rote
(`test:hintergrundaufgaben`, `test:auffrischung`, `test:suggestions`).

**Nicht geprüft:** echte Antworten der neuen Modelle und eine echte Sprachsitzung mit GPT Live 1.2 (kosten Geld).
