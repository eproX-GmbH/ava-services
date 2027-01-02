# Plan: Heute-Liste (Dashboard als Startansicht)

Stand 2026-12-03, Anstoß Joyce: „Vielen Nutzern geht es am Ende nur darum, was sie *jetzt*
machen sollen, um vertrieblich erfolgreich zu sein. Was AVA im Hintergrund tut, interessiert
sie nicht. Theoretisch würde ein Name auf dem Bildschirm reichen, mit Telefonnummer und kurzer
Begründung, warum man jetzt dort anrufen muss.“ Dazu: Die Ansicht aktualisiert sich laufend,
ohne Neuladen. Vorlage war ein Entwurf „AVA-Tagesbericht“ mit Zähler-Kacheln und einem Block
„Deine Entscheidungen für heute“.

Status: **Abgenommen am 2026-12-03 (Joyce: „Ja, H1–H3 bauen“, mit den Empfehlungen aus
Abschnitt 5). H0 gemessen; H1 bis H3 gebaut, lokal gegen die Produktivsysteme geprüft und
als Kandidat v0.1.995 auf Staging; H4 bis H6 gebaut, ebenfalls lokal geprüft und als
Kandidat v0.1.997 auf Staging. H7: der Teil in diesem Repo (Morgentext per Telegram, Liste
über den App-Kanal) ist Kandidat v0.1.999, auf Joyces Wort ohne lokale Probe getaggt; die
Ansicht in der PWA liegt als lokaler Commit im Repo `ava-app` (Zweig `feat/heute-liste`,
nicht gepusht). Beides ist noch nicht gegen echte Daten geprüft. Stand in Abschnitt 7.**

## 0. Ergebnis in drei Sätzen

AVA zeigt beim Start eine kurze Liste mit höchstens fünf Handlungen für heute: wen anrufen,
unter welcher Nummer, mit einem Satz Begründung und der Quelle dahinter. Die Liste entsteht
ohne Modellaufruf aus vorhandenen Meldungen, der Relevanz je Firma und den Kontaktdaten,
aktualisiert sich live und lernt aus drei Knöpfen: „Erledigt“, „Später“, „Passt nicht“.
Frei baubare Kacheln und ein freier Speicher für AVA kommen bewusst später, weil der Engpass
die Güte der Empfehlung ist und nicht die Anzeige.

## 1. Befund

### 1.1 Was AVA dafür schon hat

| Baustein | Stand im Code |
|---|---|
| Meldungen | Lokaler Speicher `userData/agent/alerts.jsonl` (`main/agent/alerts-store.ts`), 15 Arten (`shared/types.ts`, `AlertKind`), gelesen/verworfen je Meldung, keine Doppelten über `sourceRef`. |
| Live-Kanal | Jede neue Meldung löst `alerts:changed` aus (`core/bootstrap.ts`, `alerts.onCreated`) und geht über den App-Kanal als Ereignis `meldungen` an die PWA. |
| Beurteilung | Der Heartbeat lässt Neuigkeiten vom Modell beurteilen, bevor sie Meldung werden (`main/agent/heartbeat.ts`), höchstens 20 je Takt, Urteile 45 Tage gemerkt. |
| Signalarten | Geschäftsführer- und Rollenwechsel, neue Kontakte, neue Kunden, Stellen, Website-Themen, Publikationen, Radar-Treffer, LinkedIn-Signale, Statuswechsel (Insolvenz, Löschung). |
| Relevanz je Firma | Gateway-Tabelle `RelevanzWert` mit Nähe, Gewicht und Rang je Nutzer und Firma; im Desktop lesbar über `relevanz.werte("firma", ids)` (`main/relevanz/index.ts`). |
| Aufhänger | `ansprache_vorbereiten` sammelt bis zu fünf Aufhänger je Firma und ordnet sie: Personalwechsel vor Neuigkeit vor Expansion vor Stellen vor Finanzen vor Referenzen. |
| Kontaktdaten | Telefon, Mobil, Mail und LinkedIn liegen als `Fact` je Person und Firma im Kontakt-Schema; die Zentrale als Firmen-`Fact` und zusätzlich aus den Suchdaten (`CompanySerp.phone`). |
| Wartende Entscheidungen | Workflow-Freigaben (zählbar, mit Ereignis), LinkedIn-Leads im Gateway (zählbar), Radar-Kandidaten ohne Entscheidung (Zähl-Endpunkt). |
| Leerer Chat | Begrüßung „Womit fangen wir heute an?“ plus bis zu vier Vorschlags-Chips über dem Eingabefeld (`routes/Chat.tsx`, `VorschlagChips`). |

### 1.2 Was fehlt

- **Kein Objekt „Handlung“.** Eine Meldung kennt keine Person, kein „später“ und keinen Grund
  fürs Ablehnen. Verwerfen setzt nur `dismissedAt`.
- **Keine Bewertung je Signal.** Meldungen tragen nur eine Dringlichkeit; die Relevanz gibt
  es je Firma, nicht je Anlass.
- **Rückmeldung erreicht die Relevanz nicht.** Die Signale `firma.alarm.geoeffnet` und
  `firma.alarm.weggewischt` stehen im Katalog (`main/relevanz/katalog.ts`), werden aber
  nirgends ausgelöst.
- **Telefon-Abdeckung unbekannt.** Es gibt keinen Code, der zählt, wie viele Kontakte eine
  Nummer haben. Gezählt werden heute nur Firmen-Nummern.
- **Keine Zielrolle.** Das Idealkundenprofil beschreibt Firmen, nicht den Ansprechpartner.
  Wen man ohne Personen-Signal anruft, ist offen (Entscheidung 10).
- **AVA öffnet die letzte Unterhaltung**, nicht einen leeren Chat (`Chat.tsx`, Laden von
  `list[0]` beim Start). Die Liste im leeren Chat wäre beim Start also unsichtbar.
- **Knöpfe in Chat-Bausteinen können nur öffnen, einen Auftrag schicken oder verlinken**
  (`shared/gen-ui/bausteine.ts`, `AKTIONEN`). Ein direkter Werkzeug-Aufruf ist geplant, aber
  nicht gebaut.
- **Mail-Entwürfe haben keine Warteschlange.** Sie stehen im Chat oder im Entwurfs-Ordner
  des Postfachs; „Entwurf freigeben“ lässt sich deshalb vorerst nicht auf die Liste setzen.
- **Lücken bei Live-Ereignissen:** Für LinkedIn-Leads und die Zahl offener Radar-Kandidaten
  gibt es kein eigenes Ereignis an die Oberfläche; eine nach 48 Stunden verfallene Freigabe
  meldet sich nicht ab.
- **Die PWA kann die Startansicht nicht abfragen.** Der App-Kanal kennt weder Vorschläge
  noch etwas Vergleichbares.

## 2. Zielbild

### 2.1 Ein Eintrag

- **Wer:** Person mit Rolle und Firma (Logo, Ort). Ohne passende Person die Firma allein.
- **Wie:** die beste Nummer, in dieser Reihenfolge: Durchwahl der Person, sonst die
  Zentrale mit dem Zusatz, nach wem zu fragen ist („Zentrale, nach Frau … fragen“). Ohne
  jede Nummer der nächstbeste Kanal (Mail, LinkedIn); solche Einträge rangieren tiefer.
  Laut Messung (Abschnitt 7) ist die Zentrale der Normalfall, die Durchwahl die Ausnahme.
- **Warum:** ein Satz, dahinter die Quelle (Regel: Quellen immer verlinken).
- **Mehr dazu:** ein Klick schickt den Auftrag an den Chat, das Gespräch vorzubereiten
  (Aufhänger, Einstieg, letzter Kontakt). Das läuft über den vorhandenen Weg der Erstansprache.
- **Knöpfe:** „Erledigt“, „Später“ (morgen, nächste Woche, Datum), „Passt nicht“ (mit
  optionalem Grund: falsche Person, Firma passt nicht, Anlass uninteressant, schon in Kontakt).

### 2.2 Die Liste

- **Höchstens fünf Einträge, höchstens einer je Firma.** Lieber drei starke als zehn
  mittelmäßige; es wird nie mit schwachen Anlässen aufgefüllt.
- **Einträge bleiben, bis sie bearbeitet sind.** „Heute“ heißt „heute dran“, nicht „heute
  entstanden“: Ein Anlass bleibt bis zu 14 Tage auf der Liste und sinkt mit dem Alter im
  Rang. Die Messung in H0 zeigt, warum (Abschnitt 7): Nur mit den Signalen des jeweiligen
  Tages wäre die Liste an 18 von 30 Werktagen leer.
- **Zwei Arten:** Anrufe (Signal plus Person) und Entscheidungen, die schon auf den Nutzer
  warten (Workflow-Freigabe, LinkedIn-Lead, heißer Radar-Treffer). Anrufe stehen zuerst.
- **Kein Modellaufruf beim Anzeigen.** Die Liste lädt sofort und kostet nichts.
- **Meldungen bleiben vollständig.** Die Liste ist eine Auswahl; die Glocke zeigt weiter
  alles. Das hält die Regel aus dem Relevanz-Plan ein, dass der Wert Meldungen nur hervorhebt
  und nie unterdrückt.

### 2.3 Wo und wann sie erscheint

- **Ort:** der leere Zustand eines neuen Chats, direkt über dem Eingabefeld. Die Liste
  ersetzt dort Begrüßung und Chips. Es gibt keine zweite Startseite; nachfragen geht sofort
  („erzähl mir mehr zum zweiten“).
- **Wartet nichts:** der leere Chat sieht aus wie heute, mit den Vorschlags-Chips.
  Seit 2027-01-02 bleibt „Das ist heute dran“ trotzdem erreichbar (siehe „Jederzeit erreichbar“).
- **Neuer Nutzer:** landet in der Einrichtung wie heute. Für ihn kann noch nichts warten,
  ein Sonderfall ist nicht nötig.
- **Jederzeit erreichbar:** „Heute“ steht fest ganz oben in der Chat-Seitenleiste, mit Anzahl,
  solange etwas offen ist (Wunsch aus der Nutzung, 2027-01-02). Ohne offene Einträge zeigt die
  Seite die Bilanz des Tages und holt den letzten Eintrag zurück; sie bleibt stehen, bis man
  etwas anderes öffnet, und steht nach einem Seitenwechsel wieder da. In der Web-App steht der
  Bereich immer auf der Startseite. Nur wer die Liste abschaltet, sieht ihn nicht.
- **Start der App:** siehe Entscheidung 2 in Abschnitt 5.

### 2.4 Laufende Aktualisierung

- **Nichts springt unter dem Mauszeiger weg.** Ein neuer Eintrag erscheint oben mit kurzer
  Hervorhebung; die Reihenfolge der übrigen bleibt stehen, bis sie abgearbeitet sind.
- **Die Fünfer-Grenze gilt auch live.** Ein neuer, stärkerer Anlass verdrängt den
  schwächsten, die Liste wird nicht länger.
- **Ein Eintrag erscheint erst fertig**, also mit Nummer und Begründung, nie als halbe Zeile.
- **Ein Ort zum Handeln.** Glocke, Systembenachrichtigung und Telegram verweisen auf die
  Liste, statt denselben Text zu wiederholen. Ist AVA im Hintergrund, öffnet der Klick auf
  die Benachrichtigung die Liste mit dem neuen Eintrag oben.

### 2.5 Bewusst nicht im ersten Wurf

- **Zähler-Kacheln** („247 Unternehmen überprüft“): Arbeitsnachweis, aus dem nichts folgt.
  Für ehrliche Zahlen fehlt zudem ein Protokoll über CRM-Schreibvorgänge und Mail-Entwürfe.
- **Frei baubares Dashboard** per Chat: sinnvoll erst, wenn die feste Liste trägt.
- **Freier Speicher für AVA** („Sammlungen“): siehe Abschnitt 3.8.

## 3. Technik

### 3.1 Objekt und Speicher

Lokaler Speicher für die Einträge der Liste: Art (Anruf, später Freigabe, Lead, Radar),
`companyId`, Person, gewählter Kanal, Satz zum Anlass, Quellen, Verweis auf das auslösende
Signal (`sourceRef` der Meldung), Stärke, Relevanz, Zustand (offen, erledigt, später,
verworfen, entfallen), Fälligkeit, Ablehngrund, Zeitstempel. Je Signal gibt es genau einen
Eintrag.

Gebaut als Datei `userData/heute/eintraege.json`, atomar geschrieben wie der
Meldungen-Speicher, nicht als PGlite-Tabelle: Es sind ein paar hundert Einträge im Jahr, und
eine weitere Datenbank hätte nur den Worker-Modus und das Beenden komplizierter gemacht.

Lokal je Nutzer, weil Meldungen und Entscheidungen des Nutzers schon lokal liegen und die PWA
ohnehin über das Relais liest. Auf einem AVA-Server gilt dasselbe, dort liegt die Tabelle in
der Instanz.

### 3.2 Auswahl und Rang

Ein Dienst im Hauptprozess bildet Kandidaten aus Meldungen der anrufwürdigen Arten
(`profile-change`, `contact-change`, `customer-change`, `job-posting`, `fokus-thema`,
`publication`, `linkedin-signal`) und aus den wartenden Entscheidungen. Der Rang ist eine
feste Rechnung, kein Modell:

- **Stärke des Anlasses** nach der Rangfolge der Erstansprache (Personalwechsel zuerst).
- **Frische:** der Wert fällt mit dem Alter des Signals; nach 14 Tagen ohne Bearbeitung
  verfällt der Eintrag still (die Meldung bleibt in der Glocke).
- **Relevanz der Firma:** `RelevanzWert.rang`, gelesen über den vorhandenen Abruf mit
  15 Minuten Zwischenspeicher.
- **Erreichbarkeit:** Person mit Nummer vor Zentrale vor nur Mail.
- **Abzüge:** Firma mit Statuswarnung (Insolvenz, Löschung) wird nie als Anruf empfohlen;
  Ruhezeit nach „Erledigt“ und „Passt nicht“; ruhende Firmen ohne Kontaktzugriff bleiben draußen.
- **Bestandsprüfung:** Steht die Firma einer Meldung nicht mehr in „Meine Firmen“, entsteht
  kein Eintrag. In der Messung traf das auf eine von 29 Firmen zu.

Die Person kommt zuerst aus dem Signal selbst (der neue Geschäftsführer, die Person mit dem
Rollenwechsel). Dafür schreibt der Heartbeat seit H1 den Personenbezug an die Meldung
(`Alert.bezug`: Name, Rolle und ob die Person neu ist, die Rolle gewechselt hat oder gegangen
ist); bei älteren Meldungen wird er aus dem Text erschlossen. Wer gegangen ist, wird nie als
Ansprechpartner gewählt. Nennt das Signal keine Person, gilt diese Reihenfolge: das Buying Center des
Nutzers zu dieser Firma, falls vorhanden; sonst die bevorzugte Rolle des Nutzers (siehe
Entscheidung 10); sonst die Geschäftsführung über `Employment.title` und `seniority`; sonst
die Zentrale. Das Idealkundenprofil selbst kennt heute keine Zielrolle (`IcpProfile` in
`main/agent/icp-store.ts`).

### 3.3 Begründungssatz

Die Meldung trägt bereits eine vom Heartbeat beurteilte Überschrift (ein Satz, höchstens
120 Zeichen) und eine Begründung, die den Bezug zum Nutzer herstellt. Gebaut ist deshalb die
einfachste Form: Der Satz auf der Liste ist die Überschrift der Meldung, die Begründung
liefert „Mehr dazu“. Ein eigener Modellaufruf entfällt; die Liste ist auch ohne Modell, bei
gesperrter KI und im Worker-Modus voll nutzbar. Das weicht von der Empfehlung in Entscheidung 4
ab, weil ein zweiter Modellaufruf denselben Inhalt nur umformuliert hätte.

### 3.4 Rückmeldung

- **Erledigt:** Zustand, optional ein Ergebnis mit einem Klick (erreicht, nicht erreicht,
  Termin). Das Ergebnis geht als Signal an die Relevanz und kann per Auftrag an den Chat als
  Protokoll bei der Firma abgelegt werden.
- **Später:** Fälligkeit; der Eintrag kommt am gewählten Tag wieder, sofern er noch trägt.
- **Passt nicht:** Grund speichern, Ruhezeit für Firma und Signalart, bei „falsche Person“
  die nächste Person vorschlagen. Dabei wird `firma.alarm.weggewischt` endlich ausgelöst.

Das Lernen bleibt einfache Regeln über Ruhezeiten und die Relevanz. Die Regeln stehen als
Grundsätze an einer Stelle, nicht als Wenn-dann-Liste je Signalart.

### 3.5 Live-Weg

Der Dienst rechnet neu bei `alerts.onCreated`, bei geänderten Workflow-Freigaben, nach einem
Lauf des Personen-Radars sowie nach Übernehmen oder Ignorieren eines Leads, nach einem
Radar-Lauf und nach einer Radar-Entscheidung. Er sendet ein Ereignis `heute:changed` an die
Fenster und ein Ereignis `heute` über den App-Kanal. Dabei werden zwei Lücken geschlossen:
Eine verfallene Freigabe meldet sich ab, und Leads sowie Radar lösen das Ereignis aus.

### 3.6 Oberfläche

Feste Komponente im AVA-Stil, kein vom Modell geschriebener Baustein: Die Knöpfe müssen
direkt wirken, und die Chat-Bausteine können das heute nicht. Sie nutzt vorhandene Teile
(`FirmenLogo`, Stile der Workflow-Karten), die Nummer ist ein `tel:`-Verweis, die Firma führt
in die Firmenansicht. Die geplante Einrichtungs-Leiste aus dem Onboarding-Plan sitzt ebenfalls
über dem Eingabefeld; sie steht über der Liste und verschwindet nach der Einrichtung.

Sichtprüfung wie üblich: echte Komponenten mit echter `styles.css` im Browser, hell und
dunkel, schmale Fenster, saubere vertikale Mitte.

### 3.7 Einstellungen, Chat, Organisation

- **Chat-Werkzeuge** (Regel: jede Einstellung auch im Chat): lesen (`heute_status`),
  einstellen (Arten, Höchstzahl, Startansicht, mit Bestätigung), Rückmeldung per Sprache oder
  Telegram („den zweiten habe ich angerufen“).
- **Organisations-Schalter** in der Funktionen-Liste. Gesperrt heißt komplett ausgeblendet,
  auch der Eintrag in der Seitenleiste. Sind Kontakte in der Organisation gesperrt, zeigt die
  Liste keine Personen, nur Firma und Zentrale.
- **Lösungskarten, Prüfsatz und vorberechnete Vektoren** im selben Commit.

### 3.8 PWA, Telegram und was später kommt

- **PWA:** Anfragen `heute` und `heute_rueckmeldung` plus Ereignis `heute` im App-Kanal;
  dieselbe Liste als Startansicht in `app.ava.bi`.
- **Telegram:** die Liste als Morgentext zur gewählten Uhrzeit, reiner Text ohne Markdown,
  nur auf Wunsch.
- **Später, je eigene Abnahme:** ein Abschnitt „Zuletzt“ auf Basis des lokalen `audit_log`
  (deckt Importe, Workflow-Läufe und Radar ab, noch nicht CRM-Schreibvorgänge und
  Mail-Entwürfe); frei baubare Kacheln mit einem Katalog benannter Datenquellen; „Sammlungen“
  als flexibler Speicher, in dem AVA zur Laufzeit Name, Beschreibung und Feldliste anlegt
  (JSONB in der lokalen Datenbank, Firmen und Personen nur als Verweis).

### 3.9 Passung zur Burggraben-Regel (D14)

Die Liste dient zwei der fünf Linien: **Push** (AVA sagt dem Nutzer von sich aus, was heute
dran ist) und **Vertriebsgedächtnis** (jede Rückmeldung und jedes Gesprächsergebnis bleibt).

## 4. Stufen

| Stufe | Inhalt | Aufwand |
|---|---|---|
| H0 | **Messung vor dem Bau:** Wie viele meiner Firmen haben eine Person mit Nummer, wie viele nur die Zentrale, wie viele nichts? Wie viele anrufwürdige Meldungen entstehen je Woche? | 0,5–1 Tag |
| H1 | Tabelle, Auswahl, Rang, Dienst im Hauptprozess; Liste per Werkzeug im Chat abrufbar | 2–3 Tage |
| H2 | Oberfläche im leeren Chat mit den drei Knöpfen; Eintrag „Heute“ in der Seitenleiste | 2 Tage |
| H3 | Live-Weg mit den Anzeige-Regeln; Lücken bei Freigaben, Leads und Radar schließen | 1 Tag |
| H4 | Wartende Entscheidungen als Einträge (Freigabe, Lead, Radar-Treffer) | 1–2 Tage |
| H5 | Rückmeldung in die Relevanz, Ruhezeiten, Ergebnis mit einem Klick | 1 Tag |
| H6 | Einstellungen, Chat-Werkzeuge, Organisations-Schalter, Lösungskarten, Prüfsatz, Vektoren | 1–2 Tage |
| H7 | PWA und Telegram-Morgentext | 2 Tage |

Reihenfolge: H0 entscheidet, ob die Fünfer-Grenze und der Rückfall auf die Zentrale so
bleiben. H1 bis H3 ergeben den ersten nutzbaren Stand und gehen zusammen als ein Kandidat auf
Staging. H4 bis H6 folgen, H7 zuletzt.

Abnahme für H1 bis H3: Bei einem Konto mit Firmenliste zeigt der Start höchstens fünf
Einträge, jeder mit Kanal, Satz und Quelle. Ein im Hintergrund erzeugtes Signal erscheint
ohne Neuladen. „Passt nicht“ lässt den Eintrag verschwinden und er kommt am nächsten Tag
nicht wieder. Ohne Modell lädt die Liste trotzdem.

## 5. Entscheidungen (Empfehlung zuerst)

1. **Was auf der Liste steht.** Empfehlung: gemischt, Anrufe zuerst, dazu wartende
   Freigaben, Leads und heiße Radar-Treffer, zusammen höchstens fünf. Alternative: nur Anrufe.
2. **Start der App.** Empfehlung: Wartet mindestens ein Eintrag, öffnet der Start einen
   leeren Chat mit der Liste; sonst die letzte Unterhaltung wie heute. Das gilt nur beim
   Start der App, nicht bei jedem Wechsel in den Chat. Alternativen: immer leerer Chat
   (berechenbar, aber man verliert das Weiterarbeiten), oder eigene Seite „Heute“.
3. **Fehlende Nummer.** Empfehlung: Zentrale zeigen, mit dem Zusatz, nach wem zu fragen
   ist; ohne jede Nummer Mail oder LinkedIn als Kanal, tiefer im Rang. Die Messung bestätigt
   das als nötig: Eine eigene Durchwahl einer Leitungsperson gab es nur bei 7 von 14 Firmen,
   die Zentrale bei 13 von 14. Alternative: nur Einträge mit Durchwahl; dann fiele rund die
   Hälfte der Firmen heraus.
4. **Begründungssatz.** Empfehlung: einmal beim Entstehen mit dem Hintergrundmodell, Rückfall
   auf die Überschrift der Meldung. Alternative: immer nur die Überschrift, ganz ohne Modell.
   **Gebaut wurde die Alternative** (siehe 3.3): Die Überschrift ist bereits ein vom Modell
   formulierter Satz.
5. **Speicherort.** Empfehlung: lokal je Nutzer. Alternative: im Gateway, dann auch für die
   serverseitige Neuigkeiten-Mail nutzbar, aber Personendaten des Nutzers lägen zentral.
6. **Ergebnis nach „Erledigt“.** Empfehlung: ein überspringbarer Klick (erreicht, nicht
   erreicht, Termin). Alternative: nur abhaken. **Gebaut wie empfohlen (H5).**
7. **Statuswarnungen.** Empfehlung: nicht auf der Liste, sie bleiben Meldung; die Firma wird
   aber nie als Anruf empfohlen. Alternative: eigener Warn-Eintrag.
8. **Name in der App.** Empfehlung: „Heute“. Alternative: „Tagesbericht“.
9. **Freies Dashboard und freier Speicher.** Empfehlung: nach H7 neu bewerten, mit den
   Erfahrungen aus der festen Liste. Alternative: parallel beginnen.
10. **Wen anrufen, wenn das Signal keine Person nennt.** Empfehlung: eine bevorzugte Rolle
    je Nutzer als Einstellung der Liste („meine Ansprechpartner sind meist Vertriebsleiter“),
    per Chat setzbar, mit Geschäftsführung als Vorgabe. Alternative: die Zielrolle als neues
    Feld ins Idealkundenprofil aufnehmen; das wäre fachlich der richtige Ort, ändert aber
    Assistent, Radar-Abgleich und Start-Analyse mit.
11. **Durchwahl nachrecherchieren.** Empfehlung: vorerst nicht; erst mit der Zentrale leben
    und nach H3 prüfen, wie oft die Durchwahl wirklich fehlt. Alternative: Für die Personen
    auf der Liste läuft im Hintergrund die gezielte Personen-Recherche und sucht die
    Durchwahl. Das träfe genau die Lücke (Nummern gibt es fast nur für Personen von der
    Firmenwebsite, nicht für die über LinkedIn gefundenen), kostet aber Suchanfragen je Eintrag.

## 6. Risiken

- **Eine schlechte Empfehlung kostet Vertrauen.** Deshalb die harte Obergrenze, kein
  Auffüllen, die Quelle hinter jedem Satz und die Messung in H0.
- **Zu wenige Signale, leere Liste.** Dann zeigt der Chat die Chips wie heute; die Liste
  drängt sich nicht auf. Ob das häufig vorkommt, zeigt H0.
- **Telefon-Abdeckung dünn (gemessen).** Die Vision „Name und Nummer“ heißt in der Praxis
  meist „Name und Zentrale“. Das ist ehrlich gekennzeichnet nutzbar, aber weniger als der
  Entwurf verspricht; Entscheidung 11 ist der Hebel, falls es nicht reicht.
- **Doppelung mit der Glocke.** Die Glocke bleibt vollständig, verweist aber auf die Liste;
  dieselbe Meldung löst nicht zwei gleichlautende Benachrichtigungen aus.
- **Verändertes Startverhalten.** Wer heute in der letzten Unterhaltung landet, sieht künftig
  manchmal die Liste. Die Regel ist einfach und in den Einstellungen umstellbar.
- **Personendaten.** Die Tabelle enthält Personenbezug und gehört in Auskunft, Zurücksetzen
  und Konto-Löschung; die Organisations-Sperre für Kontakte gilt auch hier.
- **Springende Liste.** Die Anzeige-Regeln aus 2.4 sind Teil der Abnahme, nicht Kür.

## 7. Stand

- 2026-12-03: Plan vorgelegt. Bestand gesichtet (Meldungen, Relevanz, Kontakte, Chat-Start,
  App-Kanal). Offen: Abnahme und die Entscheidungen 1 bis 11. Nichts gebaut.
- 2026-12-04, **Keine Obergrenze mehr, Abgänge ohne Ansprechpartner sind kein Anruf**
  (Vorgaben Joyce). Nicht getaggt.
  - **Alle Einträge:** Die Liste zeigt alles, was dran ist, nach Rang, und scrollt. Die
    Einstellung „Höchstens so viele Einträge“ und der Parameter `hoechstens` von
    `heute_einstellen` sind entfernt (ein gespeicherter Wert bleibt ohne Wirkung). Damit
    ersetzt das die Entscheidung „höchstens fünf“ aus Abschnitt 2 und 5. Der Morgentext
    per Telegram nennt weiter die wichtigsten fünf und die Zahl der übrigen.
  - **Abgang einer Person** (Befund am Eintrag KP2): Nennt der Anlass nur Personen, die
    gegangen sind, und findet sich an der Firma niemand aus der Leitung, steht er nicht
    auf der Liste (`ohneZiel`); die Meldung bleibt unter Meldungen. Eine Firmennummer, die
    bei der gegangenen Person selbst hinterlegt ist (kleine Firmen: Handy der Person als
    Firmennummer), gilt nicht als Zentrale. Bestehende Kontaktwechsel-Einträge werden
    einmal neu beurteilt.
  - **Offen (nicht gebaut):** dem Kontakt zur NEUEN Firma folgen; der Plan dazu steht in
    `docs/PLAN_KONTAKT_FOLGEN.md` (2026-12-04, zur Abnahme). Dafür müsste AVA den
    neuen Arbeitgeber einer Firma zuordnen, gegen das Idealkundenprofil prüfen und die
    Aufnahme vorschlagen; das ist eine eigene Art von Eintrag und eine Vertragsfrage
    (Aufnahme zählt). Außerdem: Ob „jetzt bei …“ laut LinkedIn überhaupt ein Abgang ist
    (Nebenrolle, eigene Beratung), entscheidet die Meldung, nicht die Liste.
- 2026-12-03, **Abläufe an der Heute-Liste** (Wunsch Joyce), Kandidat v0.1.1000 (in der
  statischen Vorschau geprüft, nicht in der echten App).
  - **Was gezeigt wird:** ein Block „Abläufe“ zwischen Überschrift und Handlungen (im
    leeren Chat unter den Vorschlägen): Workflows, die laut Zeitplan in den nächsten
    30 Minuten starten; Läufe, die unterwegs sind, mit Schritt und Fortschritt (läuft,
    wartet auf Firmendaten mit „n von m Firmen fertig“, wartet auf Freigabe); Läufe, die
    in den letzten 30 Minuten endeten, erfolgreich oder mit Fehler (Schritt und Ursache
    als ein Satz, `lesbarerLaufFehler`). Abgebrochene Läufe und Probeläufe aus dem Editor
    erscheinen nicht. Je Workflow und Ergebnis eine Zeile, höchstens vier laufende.
  - **Technik:** reine Berechnung in `main/workflows/lage.ts`, Daten aus
    `WorkflowService.lage()` (liest nur Lauf-Dateien, die im Fenster geschrieben wurden;
    wartende Läufe hält der Dienst über die Lauf-Ereignisse nach). Der Heute-Dienst reicht
    sie über `ablaeufe()` durch (Schalter der Liste und der Organisation gelten), IPC
    `heute:ablaeufe`, Werkzeug `heute_liste` liefert sie als `ablaeufe` mit. Die Anzeige
    lädt bei jedem Lauf-Ereignis (gebündelt), beim Zurückkehren ins Fenster und alle
    30 Sekunden neu. Keine neue Einstellung.
  - **Offen:** PWA und Morgentext zeigen die Abläufe nicht.
- 2026-12-03, **H7, Teil in diesem Repo gebaut**, Kandidat v0.1.999 (nicht in der echten
  App geprüft).
  - **Morgentext per Telegram:** Nur auf Wunsch (Einstellung „Morgens aufs Handy“ oder
    `heute_einstellen` mit `telegram` und `uhrzeit`), werktags frühestens zur gewählten
    Uhrzeit (Standard 07:30) und höchstens vier Stunden danach, einmal am Tag. Reiner
    Text aus `main/heute/text.ts`: Person, Nummer oder „Zentrale … nach … fragen“, Anlass;
    Entscheidungen als eine Zeile. An Tagen ohne Eintrag und am Wochenende geht nichts
    raus. Der Abschnitt in den Einstellungen erscheint nur, wenn Telegram verbunden und
    erlaubt ist. Geprüft wird im Minutentakt; AVA muss zu der Zeit laufen.
  - **App-Kanal für die PWA:** Anfragen `heute` (Liste) und `heute_rueckmeldung`
    (`{ id, rueckmeldung }`, dieselbe Prüfung wie im Fenster über
    `main/heute/eingabe.ts`), Ereignis `{ art: "heute", wartend }` bei jeder Änderung.
    Das Gateway kennt beide Anfragen (`routes/app.ts`, Fristen 15 und 10 Sekunden).
    Eine ältere AVA antwortet auf `heute` mit „nicht verfügbar“; die PWA muss die Liste
    dann weglassen.
  - **Dazu:** Zeitfelder (`input[type="time"]`) bekommen jetzt die normalen Feldstile;
    eigene Lösungskarte `telegram-heute-liste`.
  - **Geprüft:** `test:heute` (33 Prüfungen, darunter Zeitfenster, Wochenende, leerer
    Tag), `test:app-kanal` (Liste, Rückmeldung, Ereignis), Vorschau des
    Einstellungs-Abschnitts, Typprüfung Desktop und Gateway, Desktop- und Server-Build,
    Wissenssuche (326 von 331 im Volltext, 321 von 331 mit Vektoren, dieselben
    Fehltreffer wie zuvor).
  - **PWA (`ava-app`, Commit 66976eb auf `feat/heute-liste`, Basis `origin/staging`,
    nicht gepusht):** Liste auf der Startseite „Chats“ über der Suche und im leeren Chat;
    dieselben Rückmeldungen wie am Rechner (Ergebnisfrage, Später, Passt nicht); Ereignis
    `heute` lädt neu, vorhandene Einträge behalten ihren Platz. Nummern sind antippbar.
    Leads führen auf die Leads-Seite; Freigaben und Radar-Treffer verweisen auf AVA am
    Rechner, weil die PWA dafür keine Seite hat. Kennt die AVA oder der Gateway die
    Anfrage nicht, erscheint nichts. Geprüft: `tsc`, `eslint`, `next build`, Sichtprüfung
    der echten Komponente mit erfundenen Daten (375 und 1280 Pixel, hell und dunkel,
    alle Rückmeldungen, ältere AVA). Der Dev-Server der PWA ließ sich im Browser-Bereich
    nicht starten, deshalb gab es keine Probe der ganzen Seite mit Anmeldung.
  - **Offen:** Ein echter Morgentext über Telegram wurde nicht verschickt. Die PWA ist
    nicht gegen eine echte AVA geprüft; das geht erst, wenn Staging-Gateway und AVA die
    neuen Anfragen kennen (nächster Kandidat) und der Zweig auf `staging` liegt. Push der
    PWA nur mit Freigabe, zuerst auf `staging`.
- 2026-12-03, **H4 bis H6 gebaut**, Kandidat v0.1.997.
  - **H4, wartende Entscheidungen:** Offene Workflow-Freigaben (je Freigabe ein Eintrag,
    ganz oben, weil sie einen Lauf aufhalten), LinkedIn-Leads ohne Entscheidung und heiße
    Radar-Treffer ohne Entscheidung (je ein gebündelter Eintrag mit Anzahl). Sie ordnen sich
    mit festem Rang zwischen die Anrufe ein und zählen zur Obergrenze. Entschieden wird auf
    der jeweiligen Seite; auf der Liste lassen sie sich nur auf morgen legen und kommen
    früher wieder, wenn es mehr geworden sind. Radar zählt die offenen Kandidaten des
    Gateways mit lokalem Treffer-Wert ab 70.
  - **H4, Live-Lücken:** Eine verfallene Freigabe meldet sich jetzt ab
    (`approvals-changed` in `main/workflows/runner.ts`). Freigabe-Ereignisse, Lead- und
    Radar-Entscheidungen sowie Radar- und Personen-Radar-Läufe stoßen die Liste an (über
    die Workflow-Ereignisse und die Protokoll-Funktion in `core/bootstrap.ts`).
  - **H5:** Nach „Erledigt“ fragt der Eintrag einmal, wie es lief (erreicht, Termin
    vereinbart, nicht erreicht, überspringen). „Nicht erreicht“ legt den Anruf auf morgen;
    ohne Antwort gilt er nach 20 Sekunden oder beim Verlassen der Seite als erledigt.
    „Erledigt“ und „Firma passt nicht“ gehen als neue Signale `firma.heute.erledigt` und
    `firma.heute.abgelehnt` an die Relevanz. „Anlass uninteressant“ lässt dieselbe Art von
    Meldung bei dieser Firma 30 Tage ruhen.
  - **H6:** Einstellung unter Einstellungen → Meldungen → „Heute-Liste“ (an/aus,
    Startansicht, Höchstzahl 1 bis 5, vier Arten von Einträgen), gespeichert in
    `userData/heute/settings.json`. Chat-Werkzeuge `heute_einstellen` und
    `heute_rueckmeldung`, beide mit Bestätigung. Organisations-Schalter „Heute-Liste“
    (`ORG_FEATURES`, Schlüssel `heute`): abgeschaltet verschwinden Liste, Eintrag in der
    Seitenleiste, Abschnitt in den Einstellungen und die Werkzeuge antworten mit einem
    Hinweis. Lösungskarten `heute-liste` (erweitert) und `heute-liste-einstellen` (neu).
  - **Kleinigkeit aus der Probe:** Ist die Firmennummer ein Handy, steht „Firmennummer“
    statt „Zentrale“ da.
  - **Geprüft:** `test:heute` (29 Prüfungen), Vorschau im Browser (gemischte Liste,
    Ergebnisfrage, Zurückstellen, Einstellungs-Abschnitt, gesperrter Fall), Typprüfung,
    Desktop- und Server-Build, Wissenssuche (Trefferquote unverändert: 324 von 329 im
    Volltext, 319 von 329 mit Vektoren).
  - **In der echten App geprüft** (`start:lokal`, Konto Joyce): Liste mit vier Anrufen
    und dem Radar-Eintrag („15 heiße Radar-Treffer warten“), der ohne Neuladen dazukam;
    Start im leeren Chat mit der Liste; Abschnitt „Heute-Liste“ in den Einstellungen;
    keine Fehler in der Konsole. Leads und Freigaben standen zu Recht nicht da (0 offene
    Leads, 0 offene Freigaben), diese beiden Eintragsarten sind also nur über Tests und
    Vorschau geprüft. Knöpfe und Chat-Werkzeuge wurden in der echten App nicht ausgelöst.
  - **Zwei Fehler, die erst die Probe gezeigt hat, behoben:** Nach einem Start mit frischem
    gespeichertem Stand lief kein Abgleich, deshalb fehlten die wartenden Entscheidungen
    bis zum nächsten Ereignis (jetzt einmal je Start, mit Test). Und die Radar-Zählung
    nutzt jetzt dieselbe Liste wie die Radar-Seite statt eines eigenen Abrufs.
  - **Offen:** Ob die Web-Konsole den Organisations-Schalter eigens anzeigen muss, ist
    nicht geprüft; im Desktop ist er bekannt.
- 2026-12-03, **H1 bis H3 gebaut**, Kandidat v0.1.995.
  - **H1:** `main/heute/auswahl.ts` (Stärke, Frische, Person und Weg, Auswahl),
    `main/heute/dienst.ts` (Abgleich mit den Meldungen, Anreicherung, Rückmeldungen,
    Speicher), `main/heute/bezug.ts` und `Alert.bezug`, Werkzeug `heute_liste`,
    Fähigkeitsgruppe „heute“, Verdrahtung in `core/bootstrap.ts`.
  - **H2:** `components/chat/HeuteListe.tsx` im leeren Chat mit „Erledigt“, „Später“
    (morgen, nächste Woche), „Passt nicht“ (vier Gründe) und „Mehr dazu“; Eintrag „Heute“ mit
    Anzahl in der Chat-Seitenleiste; beim ersten Öffnen des Chats nach dem Start der App ein
    leerer Chat mit der Liste, wenn etwas wartet.
  - **H3:** Jede neue Meldung stößt den Abgleich an, Änderungen gehen als `heute:changed`
    an die Fenster. Neue Einträge erscheinen oben und sind kurz hervorgehoben, vorhandene
    behalten ihren Platz, ein Eintrag erscheint erst nach der Anreicherung.
  - **Vorgezogen aus H5:** Nach „Erledigt“ ruhen ältere Anlässe derselben Firma; „Firma
    passt nicht“ und „Schon in Kontakt“ lassen die Firma 90 Tage ruhen; „Falsche Person“
    schlägt die nächste Person vor.
  - **Bewusst noch nicht:** Ereignis über den App-Kanal (kommt mit der PWA in H7); die
    Lücken bei Freigaben, Leads und Radar (kommen mit diesen Eintragsarten in H4);
    Rückmeldung an die Relevanz und das Ergebnis nach „Erledigt“ (H5); Einstellung,
    Organisations-Schalter und Rückmeldung per Chat (H6). **Vor einer Freigabe für alle
    Nutzer sollte H6 fertig sein**, weil sich das Startverhalten sonst nicht abschalten lässt.
  - **Geprüft:** `pnpm -F @ava/desktop test:heute` (21 Prüfungen), Trockenlauf der Auswahl
    über die echten Meldungen von sechs Wochen (an allen 30 Werktagen Einträge, an 23 davon
    fünf), Sichtprüfung der echten Komponenten im Browser mit Testdaten (hell, dunkel, schmal,
    Rückmeldungen, live eintreffendes Signal), Typprüfung, Desktop- und Server-Build,
    Lösungskarte `heute-liste` mit Prüfsatz und Vektoren.
  - **In der echten App geprüft** (`start:lokal`, Konto Joyce): fünf Einträge aus echten
    Meldungen mit echten Kontakten (Durchwahl, Zentrale mit „nach … fragen“, Mail), Logos,
    Quellen; nach einem Neustart öffnet der Chat leer mit der Liste; keine Fehler in der
    Konsole. Rückmeldungen wurden in der echten App nicht geklickt, um die Liste nicht zu
    verändern.
  - **Aufgefallen:** Beim allerersten Start nach dem Update ist der Speicher noch leer, die
    Liste erscheint dann erst über „Heute“ in der Seitenleiste und ab dem zweiten Start von
    selbst. Bei kleinen Firmen ist die erste Firmennummer manchmal eine Mobilnummer; sie
    steht trotzdem als „Zentrale“ da.
- 2026-12-03, **H0 gemessen** an einem Konto (Joyce, 396 Meldungen seit Ende August).
  Nur Summen, keine Personendaten ausgewertet oder abgelegt.
  - **Signale:** 103 anrufwürdige Meldungen in 14 Wochen, fast nur Kontaktwechsel und
    Website-Themen; Geschäftsführerwechsel 4, Stellen 1. An 18 von 30 Werktagen der letzten
    sechs Wochen entstand kein anrufwürdiges Signal. Bleibt ein Anlass 7 Tage stehen, liegen
    im Mittel 5 Firmen auf der Liste (leer an 2 von 30 Tagen), bei 14 Tagen im Mittel 10.
    Folge: Einträge bleiben bis zur Bearbeitung (2.2), die Fünfer-Grenze passt.
  - **Rückmeldung:** Von 396 Meldungen wurde keine verworfen, fast alle sind als gesehen
    markiert. Verwerfen in der Glocke taugt nicht als Lernsignal; die Knöpfe der Liste
    müssen es liefern.
  - **Radar:** 203 Radar-Treffer-Meldungen, also die größte Gruppe, aber als Entscheidung
    und nicht als Anruf.
  - **Telefon** (Stichprobe: 14 der 29 Firmen mit Signal in sechs Wochen): Zentrale bei 13
    von 14. Mindestens eine Leitungsperson mit Nummer bei 9, mit eigener Durchwahl bei 7,
    Geschäftsführung mit eigener Durchwahl bei 2. Bei 4 Firmen hat keine einzige Person eine
    Nummer. Eine Mobilnummer gab es bei keiner Firma. Von 581 Personen tragen 114 eine
    Nummer, zwei Drittel davon bei zwei Firmen mit ausführlicher Team-Seite.
  - **Ursache:** Nummern stammen fast nur von der Firmenwebsite. Personen, die über LinkedIn
    gefunden wurden, haben praktisch nie eine, und genau von dort kommen die Kontaktwechsel.
  - **Grenzen der Messung:** ein Konto; die Leitungsrollen sind nach Titel gezählt
    (Projektleiter zählen mit); bei zwei Firmen zeigte das Werkzeug nur 60 von 64 und 99
    Personen. Eine Zählung über alle Nutzer bräuchte einen lesenden Zugriff auf die
    Produktionsdatenbank und steht aus.
