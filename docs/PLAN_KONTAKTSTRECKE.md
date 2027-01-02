# Plan: Kontaktstrecke (mehrstufige Akquise je Lead mit Freigaben)

Stand 2026-12-12. Anlass: „Sollworkflow Revision 2“ für Family of Benefits (Alessandro,
Arbeitsstand vom 10.12.2026): Recherche → Opener-Mail → LinkedIn → Brief über Versendio →
Anruf, 20 qualifizierte Leads je Arbeitstag. Tenor von Joyce: Der Kunde soll von all dem
möglichst nichts merken und nur benachrichtigt werden, wenn der Ablauf ihn braucht.

Vorgabe (Joyce, `PLAN_CLOSE_MCP.md` und erneut am 2026-12-12): AVA bleibt eine allgemeine
Plattform, die diesen Ablauf abbilden kann, und wird nicht dieser Ablauf. Gebaut werden
allgemeine Bausteine; die Strecke dieses Kunden ist danach Einstellung und Vorlage, kein
Code. Abschnitt 3.1 trennt beides, Abschnitt 9 verlangt die Gegenprobe mit einem zweiten,
anderen Ablauf.

Status: **Abgenommen am 2026-12-12 (Joyce: „Bitte leg einfach los, unabhängig des
geschätzten Umfangs. Keine Abstriche, einfach machen. Empfehlungen passen auch alle für
mich.“).** Alle Empfehlungen E1–E13 gelten als entschieden, gebaut wird der volle Umfang
KS0–KS11. Stand der Umsetzung: Abschnitt 13. Der Befund ist am Code geprüft (HEAD 701fb7fa,
v0.1.1004). Was nur aus Plan-Dokumenten, Notizen oder der Website
eines Anbieters stammt, ist als solches markiert.

## 0. Ergebnis in drei Sätzen

AVA bekommt je Lead einen Datensatz mit Stand in der Strecke, nächster fälliger Aktion,
Kontaktprotokoll und Sperre; kurze tägliche Läufe arbeiten ab, was fällig ist, statt je Lead
einen Lauf über Wochen offen zu halten. Die MUSS-Kriterien werden als Trichter geprüft
(billigste Prüfung zuerst), je Kriterium dreiwertig mit Quelle, und nur vollständig belegte
Leads gehen in die Ansprache. Der Nutzer hat vier Berührungspunkte (Entwürfe im Postfach,
LinkedIn-Texte zum Kopieren, Brief-Freigabe, Anrufliste) und eine Nachricht am Morgen; alles
andere läuft still.

## 1. Was der Kunde will (Kern der Revision 2)

| Schritt | AVA | Mensch |
|---|---|---|
| 01 Recherche & ICP | Firma, geschäftsführender Gesellschafter, verifizierte Adresse, LinkedIn-Profil; jedes MUSS-Kriterium belegt, Unbekanntes in eine Prüfliste | – |
| 02 Opener-Mail | individueller Entwurf | prüft und versendet selbst, kein autonomer Erstversand |
| 03 Antwortstatus | Antwort erkennen, dem Lead zuordnen, einordnen (Interesse, Einwand, später, Absage, Widerspruch) | bearbeitet |
| 04 LinkedIn (parallel) | Profil verlinken, Annahme erkennen, Entwürfe, Kommentare der Zielperson unter fremden Beiträgen mit Antwortvorschlag | vernetzt, schreibt und kommentiert selbst |
| 05 Brief | Entwurf im Chat nach Statusprüfung | prüft, bestätigt |
| 06 Versendio | stößt Druck und Versand nach Freigabe an; Fassung, Empfänger, Vorgangskennung, Zeitpunkt, Status speichern; kein Doppelversand | – |
| 07 Call | Anrufaufgabe und Skript aus der ganzen Historie | telefoniert, erfasst Ergebnis |

Übergreifend: vor jeder Folgeaktion Status und Sperren prüfen; bei Termin, verbindlicher
Pause oder Kontaktsperre kanalübergreifend stoppen; zweiter Sitz mit Controlling-Sicht;
Dubletten organisationsweit; eindeutige Leads zählen, Kontakte als Aktivitäten.

Kennzahlen: 20 qualifizierte Leads je Arbeitstag (100 je Woche, rund 400 je Monat),
Zieltermin 07.01.2027 laut Originalbriefing, nicht erneut bestätigt.

MUSS-Kriterien: GmbH (keine UG), Firma mindestens 3 Jahre alt, Ansprechpartner ist
geschäftsführender Gesellschafter seit mindestens 3 Jahren, unter 60 Jahre. Bevorzugt:
beherrschende Beteiligung. Wirtschaft: Mindestwerte offen. Scoring 30/20/20/15/10/5 und
Mindestscore noch zu bestätigen.

## 2. Befund (Ist-Stand im Code)

Pfade: `D/` = `services/desktop/src/main/`, `G/` = `services/db-gateway/src/`.

### 2.1 Was trägt

- **Recherche und Daten:** Geburtsdatum der Geschäftsführer (`ManagingDirector.birthDay`,
  gespiegelt nach `Person.geburtsdatum`), Gesellschafterliste mit Quoten
  (`Shareholding.prozent`, Ergebnis LISTE / KEINE / UNSICHER), Geschäftsführer und
  Gesellschafter landen über Name plus Geburtsdatum auf derselben `Person` mit zwei Rollen.
  Kennzahlen strukturiert: Umsatz, Jahresergebnis, Bilanzsumme, Mitarbeiterzahl.
- **Adressprüfung:** vier Stufen (`emailStatus`), Quelle wird gespeichert, Prüfung lokal per
  SMTP ohne externen Dienst (`packages/email-muster`).
- **Erstansprache:** `ansprache_vorbereiten` und `ansprache_pruefen` (Aufhänger aus Profil,
  Abschlüssen, Personalwechseln, Meldungen; Angebot aus dem Idealkundenprofil).
- **Entwürfe ins Postfach:** `mail_entwuerfe_ablegen` legt bis zu 50 Entwürfe je Aufruf per
  IMAP in den Entwürfe-Ordner (`D/agent/tools/mail-entwurf.ts`).
- **Workflows:** 14 Knotenarten, Zeitplan mit Wochentagen, Freigabe-Knoten, Freigeben in
  App, Chat und Telegram (`/freigaben`, `/ja`, `/nein`).
- **Heute-Liste:** Anrufe mit Person, Nummer, Anlass und Rückmeldung (erreicht, nicht
  erreicht, Termin, später); Morgentext per Telegram (`D/heute/`). Stand laut
  `PLAN_DASHBOARD.md`: Kandidaten v0.1.995–999 auf Staging, noch nicht gegen echte Daten
  geprüft.
- **Dienste:** MCP-/A2A-Client mit Vorlagen Close und CompLeadly, Rückkanal
  (`DienstEreignis`, Auslöser `dienst.ereignis`), Close als CRM per Schlüssel.
- **Betrieb ohne offene App:** Server-Instanz je Nutzer, seit 22.11. buchbar, dieselbe
  Kern-AVA mit Workflows, Meldungen, Mail-Abruf, Telegram (`services/desktop/src/server/main.ts`).

### 2.2 Was fehlt, je Schritt

| Schritt | Lücke | Beleg |
|---|---|---|
| 01 | Kein Vorfilter auf dem Register-Bestand für Rechtsform, Gründung, Status. `legalForm` ist für DE leer, GmbH und UG trennt nur der Name; Gründungsjahr gibt es nur für schon verarbeitete Firmen. | `master-data/prisma/schema.prisma:33-61`, `G/lib/companies-gruendungsjahr.ts` |
| 01 | Radar arbeitet über Websites und ohne Personendaten; Geschäftsführer, Gesellschafter und Alter sind erst nach dem Import prüfbar. | `docs/PLAN_FIRMEN_DISCOVERY.md:121-140` |
| 01 | „Geschäftsführer seit“ ist kaum belegbar: `bestelltAm` füllt nur der Parser des chronologischen Abdrucks, und den lädt AVA nur als Rückfall. `PersonRole.von` ist das Datum, an dem AVA die Rolle zuerst gesehen hat. | `structured-content/src/infrastructure/utils/cd/cd-parser.ts:338`, `G/lib/persist-bus.ts:797-808` |
| 01 | „Geschäftsführender Gesellschafter“ und „über 50 %“ sind nicht abgeleitet, obwohl die Daten vorliegen. | kein Treffer im Code |
| 01 | Eigenkapital, liquide Mittel, Pensionsrückstellungen sind nicht strukturiert; verkürzte Bilanzen ohne GuV werden nicht gesondert behandelt. | `company-publication/prisma/schema.prisma:44-51` |
| 01 | Kein Ergebnis je Kriterium (erfüllt / nicht erfüllt / unbekannt) mit Quelle; nur Score plus ein Satz. Kein eigenes gewichtetes Scoring. Kein Tagesziel. | `D/discovery/matcher.ts:93-143` |
| 02 | Microsoft 365 ist im Entwurfs-Postfach gesperrt, Graph ist nicht gebaut. | `D/mail-entwurf/postfach.ts:16-25`, `docs/PLAN_MICROSOFT.md` |
| 02/03 | Entwurf trägt keine Kennung und keinen Bezug zum Lead; das Entwurfs-Postfach liest nichts. | `D/mail-entwurf/eml.ts:56-67`, `D/mail-entwurf/postfach.ts:4` |
| 03 | Versand wird nicht erkannt (niemand liest den Gesendet-Ordner). Eingehende Mail wird keiner Firma zugeordnet; `mail.inbound` trägt keine companyId. | `D/mail/imap-client.ts:240`, `services/desktop/src/core/bootstrap.ts:2496-2508` |
| 03 | Einordnung kennt task, info, appointment, crm-relevant, spam, phishing, unclear, nicht die fünf Antwortklassen. Rückläufer nur per Muster auf Absender und Betreff. | `D/mail/classifier.ts:26-34`, `D/contacts/email-muster/rueckmeldung.ts:10-41` |
| 04 | Profilsuche für Register-Geschäftsführer prüft weder Firma noch Ort verbindlich; kein „unsicher“ am Kontakt. | `D/agent/tools/companies.ts:1384-1396`, `D/agent/person-recherche.ts:129-171` |
| 04 | Kein Vernetzungsstatus am Kontakt, keine Auswertung von LinkedIn-Benachrichtigungsmails. | kein Treffer im Code |
| 04 | Entwürfe nur als Erstnachricht (25–110 Wörter); keine Vernetzungsnotiz, keine Kommentar-Antwort, kein Kopieren-Knopf. | `D/agent/tools/ansprache.ts:194-221` |
| 04 | Watchlist meldet Kommentare unter fremden Beiträgen mit Link, aber ohne Antwortvorschlag; außerhalb der Fokus-Personen nur 10 Profile je Lauf; beruht auf Apify. | `D/linkedin/watchlist/supervisor.ts:47-52` |
| 05/06 | Keine PDF-Erzeugung, kein QR-Code, kein Briefdienst, kein allgemeiner HTTP-Schritt (bewusst, `PLAN_WORKFLOWS.md:79-81`). | `services/desktop/package.json` |
| 07 | Kein Anrufskript als eigene Art; das Ergebnis aus der Heute-Liste bleibt lokal. Kein Kalender. | `D/heute/dienst.ts`, `D/agent/tools/ansprache.ts:206-212` |
| alle | Kein Stand je Lead, kein Kontaktprotokoll, keine Kontaktsperre, kein kanalübergreifender Stopp. | – |
| alle | Warten ist ein Schlaf im Prozess und zählt gegen das Lauf-Zeitlimit; höchstens 3 Läufe je Workflow; Freigaben verfallen nach 48 h und beim Neustart. | `D/workflows/runner.ts:281`, `:992-994`, `:111-154` |
| alle | Firmenlisten und Entscheidungen gelten je Nutzer; kein Besitzer je Firma, keine Sperre gegen Doppelbearbeitung in der Organisation. Keine Controlling-Sicht. | `G/lib/discovery.ts:869-906`, `docs/PLAN_NUTZER_EINSICHT.md` |

### 2.3 Befunde mit Sicherheitsfolge

1. **Im Workflow-Modus „selbstständig“ sendet `mail_send` ohne Freigabe.** In
   `effectiveLevel` steht `if (ctx.def.settings.autonomous) return "mutating"` vor der
   Mail-Regel (`D/workflows/runner.ts:1361` vor `:1368`). **Korrektur 2026-12-12:** Das ist
   kein Fehler, sondern Joyces Entscheidung vom 2026-11-09 („läuft selbstständig“: alles
   ohne Rückfrage, auch Löschendes, ohne Deckel; steht im Kopf von `runner.ts` und in
   `PLAN_ERLAUBNISSE.md`). Die erste Fassung dieses Plans nannte es fälschlich eine
   Abweichung von der Entscheidung vom 09.09. Für alle Nutzer bleibt es, wie es ist; wer
   die Garantie „kein Versand ohne Einzelfreigabe“ braucht, bekommt sie über einen Schalter
   der Organisation (E2).
2. **Das Kundenpostfach darf nicht „Postfach für AVA“ werden.** Dieses Postfach kann senden
   und automatisch bearbeiten. Im Speicher gelten Senden und automatische Bearbeitung als
   an, solange sie nicht ausdrücklich aus sind (`D/mail/store.ts:195-196`); nur das Formular
   schickt beide als aus (`MailAccountSection.tsx:59-60`). Selbst nachgelesen.
3. **Feld „Umsatz“ im ICP-Abgleich liefert zuerst das Jahresergebnis.**
   `COALESCE(rv.value, sv.value) AS umsatz` in `G/routes/v1/companies.ts:991`;
   `RevenueVolume` ist Jahresüberschuss/-fehlbetrag (`revenueVolumeRegex`). Selbst
   nachgelesen. Kleiner Fix, unabhängig von diesem Plan.
4. **Unsicher:** Eine Abwesenheitsnotiz von einer abgeleiteten Adresse zählt vermutlich als
   Antwort und bestätigt die Adresse (`G/routes/v1/email-patterns.ts:324-372`).

### 2.4 Durchsatz (Rechnung mit Annahmen, kein Messwert)

- Registerportal: 60 Abfragen je Stunde und Worker nach Nutzungsordnung (Entscheidung
  Stammdaten-Delta). Eine Gesellschafterliste kostet 4–5 Abfragen, dazu Registerabruf und
  chronologischer Abdruck: grob 6–8 Abfragen je vollständig geprüfter Firma, also etwa
  8 Firmen je Stunde.
- Ein Gerät im Dauerbetrieb schafft damit rund 190 Firmen in 24 Stunden, ein Rechner im
  Bürobetrieb 60–80.
- Annahme: 10–20 % der Kandidaten erfüllen alle MUSS-Kriterien und haben geprüfte Adresse
  und eindeutiges LinkedIn-Profil. Für 20 Treffer wären das 100–200 Kandidaten je Tag.
  Mit der Reihenfolge aus KS3 (Alter und Firmenalter vor der Gesellschafterliste) sinkt die
  Zahl der teuren Abrufe deutlich.
- Folge: Ohne Vorfilter und Reihenfolge reicht ein Gerät nicht sicher. Die Quote je
  Kriterium muss gemessen werden, bevor wir 20 je Tag zusagen (KS0).
- Laut Notizen vom November: Registerportal liefert sporadisch kein Dokument, SI-Abrufe
  hatten zeitweise rund 40 % Fehler, die DE-Worker sind bis zum DB-Upgrade eingeschränkt.
  Vor dem Bau am aktuellen Stand prüfen.

### 2.5 Versendio (Quelle: Website des Anbieters, 2026-12-12)

- Anbieter: Novax Digital GmbH, Hannover. REST-API unter `https://app.versendio.de/api/v1`,
  Schlüssel als Bearer (`vk_live_…`), erzeugt in der App unter Einstellungen → Integrationen.
- Öffentlich belegt ist nur `POST /contacts` (Anrede, Name, Firma, Anschrift). Die
  Dokumentation liegt in der App. **Nicht belegt:** Endpunkt für den Brief (PDF oder Text),
  Statusabruf, Rückmeldung bei Statuswechsel, Testmodus, Idempotenz, Limits.
- „Flows“: Ein neuer Kontakt in einer Liste kann einen Ablauf auslösen. Kein MCP-Server.
- Preise netto: Standardbrief ab 1,10 € (s/w einseitig) bis 1,25 € (Farbe beidseitig),
  ohne Grundgebühr, Prepaid-Guthaben. 400 Briefe je Monat liegen bei rund 440–500 €.
- AVV nach Art. 28 DSGVO für Geschäftskunden „auf Anfrage bzw. im Kundenkonto“;
  Druckstandort und Unterauftragnehmer nicht veröffentlicht.

**Nachtrag 2026-12-29** (Quelltext des Anbieters, https://github.com/novax-digital/versendio): Der Brief geht
über `POST /letters/send` mit `letterId` (Kennung eines in Versendio angelegten, versandbereiten Briefs, sie
steht dort in der Adresszeile), Empfänger, Optionen und `idempotencyKey` (UUID). **Ein PDF nimmt die
Schnittstelle nicht an,** einen Statusabruf und eine Liste der Briefe gibt es nicht. Ein von AVA je Lead
geschriebener Brief lässt sich darüber also nicht verschicken, nur ein dort angelegter mit Platzhaltern.

### 2.6 Was für diesen Kunden schon gebaut ist und was davon nicht mehr passt

- Close (C1), MCP-Client (C2), Rückkanal mit Zuordnung über die LinkedIn-Adresse (C4),
  Workflow-Vorlagen (C5) sind gebaut. Ob die Gateway-Migrationen `CrmType CLOSE` und
  `dienst_ereignis_zuordnung` in Produktion sind, ist ungeprüft.
- **Die Vorlage „LinkedIn-Ansprache über CompLeadly“ passt nicht mehr:** Dort versendet
  CompLeadly die Kontaktanfragen. Revision 2 verlangt, dass Alessandro sie selbst sendet.
- Die Revision nennt das „bestehende CRM von Alexander“. In `PLAN_CLOSE_MCP.md` ist Close
  das CRM von Alessandro. Klären, ob es zwei Systeme oder zwei Personen sind.
- Aus `PLAN_ONBOARDING.md` offen und hier nötig: O7 (Lead in Close anlegen,
  Dienst-Ereignisse als echte Meldung), O9 (Zweig für „nichts gefunden“), O6
  (`workflow_erklaeren`).

## 3. Leitentscheidungen (Vorschlag)

1. **Zustand statt Dauerlauf.** Der Stand je Lead liegt als Datensatz im Gateway. Läufe sind
   kurz und holen sich „heute fällig, Stufe X“. Fälligkeit hängt am Zustand, nicht an einem
   Auslöser; ein verpasster Tag (App aus) verliert nichts.
2. **Status und Sperre prüft das Werkzeug, nicht der Workflow-Entwurf.** Jedes
   Ansprache-Werkzeug (Entwurf, Brief, Anrufaufgabe) fragt selbst die Sperre ab und
   verweigert. Ein falsch gebauter Workflow kann die Sperre damit nicht umgehen.
3. **Versand ist eine eigene Wirkungsklasse, die Strenge ist Sache der Organisation.**
   Schaltet die Organisation „Versand ohne Einzelfreigabe“ ab, brauchen Mail- und
   Briefversand immer eine Freigabe je Vorgang: kein „Immer erlauben“, nicht im Modus
   „selbstständig“, nicht über Freigabeliste oder Schritt-Freigabe für mehrere Einträge.
   Ohne diese Vorgabe bleibt alles wie heute. Der Briefversand der Strecke verlangt die
   Einzelfreigabe in jedem Fall.
4. **Das Kundenpostfach bleibt Entwurfs-Postfach.** Es bekommt ein eng begrenztes Lesen
   (Opt-in), aber nie Senden oder automatische Antwort.
5. **Manuelle Schritte brauchen genau einen Tipp** dort, wo der Nutzer ohnehin ist
   (Heute-Liste, Telegram, Chat). Ohne Bestätigung zählt der Schritt nicht.
6. **Kriterien sind dreiwertig und tragen ihre Quelle.** „Unbekannt“ qualifiziert nie,
   sondern landet in der Prüfliste.
7. **Gerechnet wird ohne KI.** Scoring und Modellrechnung sind feste Formeln über
   strukturierte Felder; das Modell schreibt Text und ordnet Antworten ein.
8. **Alles Kundenspezifische ist Einstellung mit Chat-Werkzeug:** Stufen, Wartezeiten,
   Kriterien, Gewichte, Mindestscore, Tagesziel, Briefdienst, Vorlagen.
9. **Kein Scraping als Standard.** LinkedIn-Ereignisse kommen aus der Bestätigung des
   Nutzers und aus LinkedIn-Benachrichtigungsmails. Beobachtung über Apify ist eine
   ausdrücklich zugeschaltete Option.
10. **Protokoll im Gateway, Inhalte lokal.** Im Gateway liegen Art, Zeitpunkt, Kanal und
    Beleg-Kennung einer Aktivität; Mailtexte bleiben auf dem Gerät.

### 3.1 Allgemeiner Baustein und Einstellung dieses Kunden

| Allgemeiner Baustein | Nutzen für jeden Kunden | Einstellung bei Family of Benefits |
|---|---|---|
| Lead-Stand, Protokoll, Sperre (KS1) | jede Ansprache über mehrere Kontakte und Kanäle | keine |
| Strecke aus Stufen, jede Stufe ein gewöhnlicher Workflow (KS2) | beliebige Folgen mit zwei oder zehn Stufen und anderen Kanälen | Vorlage „Mail → LinkedIn → Brief → Anruf“ mit seinen Wartezeiten |
| Kriterien als Regeln über einen Feldkatalog mit Kostenstufen (KS3) | harte Kriterien für jedes ICP, Prüfliste mit Quelle | fünf Regeln: Rechtsform, Firmenalter, Rolle, Dauer der Rolle, Alter |
| Gewichtetes Scoring über denselben Katalog (KS3) | eigene Bewertung je Kunde | 30/20/20/15/10/5, Mindestscore offen |
| Tagesziel mit Vorrat (KS3) | planbare Menge je Arbeitstag | 20 |
| Antwortstatus für Entwürfe (KS4) | jede Mail-Ansprache | keine |
| Wirkungsklasse Versand (KS4, KS7) | jede Aktion, die nach außen geht | Mail und Brief |
| Manuelle Schritte mit Bestätigung (KS5, KS8) | alles, was der Mensch selbst tut | LinkedIn, Anruf |
| Dokument aus Vorlage, Formel als Einstellung (KS6) | Anschreiben, Angebote, Auswertungen | Briefbogen, Modellrechnung |
| Kuratierte Dienst-Vorlagen und Werkzeug-Rollen (KS7) | weitere Dienste ohne eigenen Code je Dienst | Versendio in der Rolle „Brief versenden“ |
| Spiegel ins CRM über Rollen (KS10) | jedes CRM mit Werkzeugschnittstelle | Close |

Prüfstein für jede Stufe: Im Code steht außerhalb von Vorlagen kein Name dieses Kunden,
keine seiner Schwellen (GmbH, 3 Jahre, 60), keine feste Stufenfolge und kein fester Dienst.

## 4. Entscheidungen (Joyce 2026-12-12: alle wie empfohlen)

| # | Frage | Entschieden wie empfohlen |
|---|---|---|
| E1 | Lead-Datensatz, Protokoll und Sperre organisationsweit im Gateway? | Ja. Nur so gibt es Dubletten-Schutz, Controlling und denselben Stand auf Desktop und Server. |
| E2 | Versand als eigene Wirkungsklasse einführen? | Ja. **Geändert 2026-12-12 nach Korrektur von Befund 2.3-1:** keine Änderung am Modus „selbstständig“ für alle (das war Joyces Entscheidung vom 09.11.). Stattdessen Schalter der Organisation „Versand ohne Einzelfreigabe“ (Standard an, also wie heute); aus = jede Mail und jeder Brief braucht eine eigene Freigabe. Joyce muss diese Abweichung von der ursprünglichen Empfehlung noch bestätigen. |
| E3 | Darf das Entwurfs-Postfach begrenzt lesen: Kopfzeilen im Gesendet-Ordner, Antworten auf eigene Entwürfe, Rückläufer, LinkedIn-Benachrichtigungen? | Ja, als Opt-in je Konto mit Chat-Werkzeug; sonst kein Antwortstatus. |
| E4 | Wie zählt die Vorprüfung (nur Register und Gesellschafterliste) gegen das Kontingent? | Nicht als aktive Firma. Für Enterprise als Posten oder Pauschale; sonst zahlt der Kunde für jeden Aussortierten. |
| E5 | Wo läuft AVA bei diesem Kunden: Server-Instanz oder Rechner im Dauerbetrieb? | Server-Instanz, wenn E6 gelöst ist und der Registerabruf dort läuft (ungeprüft, Abschnitt 12). |
| E6 | Adressprüfung von der Server-Instanz (Fly sperrt Port 25, Ergebnis immer „ungeprüft“): Prüf-Relais beim Betreiber als benannte Ausnahme zur Rechen-Lokalität? | Ja, begrenzt auf die SMTP-Prüfung, mit Takt und eigenem Absendernamen. Alternative: Prüfung bleibt beim Desktop des Kunden. |
| E7 | Dienste ohne eigene Werkzeugschnittstelle (Versendio) über kuratierte Dienst-Vorlagen mit REST-Beschreibung und eine Werkzeug-Rolle anbinden, statt eigenem Code je Dienst? | Ja. Das bleibt bei „Vorlagen statt Sonderwege“; der freie HTTP-Schritt bleibt ausgeschlossen. Rückfall, falls die Übergabe eines PDF so nicht geht: schmaler Anschluss hinter derselben Rolle. |
| E8 | Freigegebene Brieffassung: lokal plus Prüfsumme im Gateway, oder Volltext im Gateway? | Lokal plus Prüfsumme; Volltext im Gateway nur, wenn die Organisation es für das Controlling einschaltet. |
| E9 | Controlling für den zweiten Sitz: Spiegel nach Close oder eigene Sicht in der Konsole? | Im Piloten Close (braucht O7). Eigene Sicht später. |
| E10 | Kommentar-Beobachtung über Apify für Leads in laufender Strecke als Option, obwohl der Kunde „kein Scraping als Standard“ vorgibt? | Standard aus. Zuschalten nur nach schriftlicher Entscheidung des Kunden und gesetztem Monatslimit. |
| E11 | Gewichtetes Scoring als allgemeiner Baustein (ohne `company-evaluation`)? | Ja, deterministisch, je Strecke einstellbar. |
| E12 | Betreiber richtet vor: Strecke, Vorlagen und Kriterien liegen organisationsweit im Gateway und sind durch einen Admin der Organisation vorbefüllbar? | Ja. ICP und Profil bleiben lokal und werden in einer gemeinsamen Sitzung gesetzt. |
| E13 | Zieltermin 07.01. und Pilotumfang (Abschnitt 7)? | Voller Umfang ohne Abstriche, unabhängig vom geschätzten Aufwand (Joyce 2026-12-12). Die Reihenfolge aus Abschnitt 7 bleibt die Baureihenfolge. |

## 5. Vom Kunden zu klären (ein Termin, feste Liste)

1. Startregion und wirtschaftliche Mindestwerte; was „Versorgungspotenzial“ und
   „Vertriebsanlass“ konkret messen.
2. Mailanbieter des Versandpostfachs (IMAP mit App-Passwort oder Microsoft 365).
3. Kontaktgrundlage für Werbe-E-Mails (Abschnitt 10) und was bei fehlender Grundlage
   passiert: Schritt überspringen oder Lead sperren.
4. Wartezeiten zwischen den Stufen; Umgang mit Rückläufern; ob bei bestimmten Antworten
   trotzdem ein Brief folgt.
5. Umgang mit fehlender Adresse oder fehlendem LinkedIn-Profil (Lead trotzdem, nur Brief
   und Anruf?).
6. Versendio: Konto, Schlüssel, Dokumentation aus der App, AVV; Briefbogen als Vorlage.
7. Brief: Startumfang (mit oder ohne Modellrechnung und QR-Code), Ziel des QR-Codes,
   freigegebene Formel und Eingangsgrößen.
8. Freigegebenes Angebot, Tonalität, Anrede, feste Anhänge.
9. CRM: führendes System, wer „Alexander“ ist, welche Felder und Aktivitäten dorthin sollen.
10. Zweiter Sitz: eigenes oder geteiltes Volumen, Rolle (nur lesen?).
11. Benachrichtigungskanal (Telegram, App) und Uhrzeit der Morgen-Nachricht.
12. KI-Zugang: Organisationsschlüssel oder ChatGPT-Abo.
13. LinkedIn: Kommentar-Beobachtung über Drittanbieter ja oder nein (E10); CompLeadly
    weiter nutzen oder nicht.

## 6. Stufen

Aufwände sind grobe Schätzungen in Arbeitstagen.

### KS0 — Messen und klären (kein Produktcode, ≈2–3 Tage)
- **Trichter-Messung** mit 200 GmbHs der Startregion im eigenen Konto: Quote je
  MUSS-Kriterium, Füllgrad Geburtsdatum, Anteil mit Bestelldatum, Dauer und Fehlerquote je
  Abruf, Anteil geprüfter Adressen, Anteil eindeutiger LinkedIn-Profile, KI-Kosten je Lead.
  Ergebnis nach `docs/messungen/`.
- Versendio-Testkonto: Brief-Endpunkt, Status, Testmodus, Idempotenz klären; Fragen an
  info@versendio.de, falls die Dokumentation in der App es nicht hergibt.
- CompLeadly mit echtem Zugang: Werkzeugnamen, und ob manuell gesendete Anfragen gemeldet
  werden.
- Produktionsstände prüfen: Heute-Liste, `PRICING_TIERS`, Close-Migrationen, Registerabruf
  in der Server-Instanz.
- Klärungstermin mit dem Kunden (Abschnitt 5).

### KS1 — Lead-Datensatz, Protokoll, Sperre (Gateway, Desktop, ≈4–5 Tage)
- Tabellen (nur additive Migrationen, kein Index auf `GermanCompany`):
  - `KontaktLead`: tenantId, companyId, personId, zuständiges Mitglied, Strecke, Stufe,
    Status (aktiv, Prüfliste, pausiert, gestoppt, abgeschlossen), nächste Aktion,
    fälligAm, Prüfergebnis je Kriterium (JSON, mit yup geprüft), Score.
    `UNIQUE(tenantId, companyId)` ist der Dubletten-Schutz der Organisation.
  - `KontaktAktivitaet`: leadId, Kanal und Ereignis als offene Werte (Kanal: mail,
    linkedin, brief, telefon, weitere ohne Migration; Ereignis: Entwurf, gesendet,
    Antwort mit Klasse, bestätigt, freigegeben, übergeben, Status, Ergebnis, Termin,
    Notiz), Zeitpunkt, erfasst von (AVA oder Mitglied), Beleg-Kennung, Prüfsumme des
    Inhalts.
  - `KontaktSperre`: Organisation, Firma und/oder Person, Adress-Hash, Art (Widerspruch,
    Absage, Pause, Kunde), bis, Grund, Quelle. Bleibt bestehen, wenn die Person nach
    Art. 17 gelöscht wird (nur Hash).
- Routen `/v1/kontaktstrecke/*`; Fälligkeit rechnet das Gateway (letzte Aktivität plus
  Wartezeit, Wochenenden übersprungen).
- Werkzeuge: `strecke_stand`, `strecke_faellig`, `strecke_schritt_melden` (manuelle
  Bestätigungen), `kontakt_sperren` und `kontakt_freigeben` (über `confirmAction`).
- Sperr-Prüfung in jedem Ansprache-Werkzeug (Leitentscheidung 2).
- Aktivitäten erscheinen auf der Zeitachse der Firma.

### KS2 — Strecke als Einstellung, fällige Schritte (Desktop, Gateway, ≈3–4 Tage)
- Strecken-Definition je Organisation: beliebig viele Stufen mit Kanal, Wartezeit,
  Bedingung, Tagesziel; Werkzeuge `strecke_einrichten` und `strecke_erklaeren` (sagt in
  Alltagssprache, was wann passiert). Keine Stufenfolge ist fest verdrahtet.
- Jede Stufe ist ein gewöhnlicher Workflow, den der Nutzer sehen und ändern kann. Neu ist
  nur die Workflow-Quelle „fällige Leads der Stufe X“ (höchstens N je Lauf); je Lead ein
  kurzer Lauf.
- Die Folge „Mail → LinkedIn → Brief → Anruf“ kommt als Vorlage in `workflows/templates.ts`,
  daneben eine kurze zweite (Mail → Anruf). Freigaben der Strecke sind Protokoll-Zustände („Brief wartet auf Freigabe“),
  keine angehaltenen Läufe; die Grenzen aus 2.2 (3 Läufe, 48 h, Neustart) greifen damit
  nicht.
- Stopp: Ein Ereignis (Antwort mit Klasse, Termin, Sperre) setzt den Lead-Status; alle
  Stufen lesen ihn.
- O9 aus dem Onboarding-Plan (Zweig für „nichts fällig“).

### KS3 — Qualifizierung als Trichter (master-data, Gateway, Producer, Desktop, ≈6–8 Tage)
Allgemein gebaut wird ein **Feldkatalog mit Kostenstufen**: Jedes prüfbare Feld (Rechtsform,
Firmenalter, Rolle der Person, Dauer der Rolle, Alter, Anteil, Kennzahlen, Adresse, Profil)
nennt seine Quelle und deren Stufe (Suchindex, Register-Kurzabruf, Gesellschafterliste und
Abdruck, Abschluss, Kontakt). Kriterien sind Regeln über diesen Katalog. Die Prüfung läuft
von der billigsten Stufe zur teuersten und endet beim ersten verfehlten MUSS. Die Reihenfolge
unten ergibt sich daraus für die Regeln dieses Kunden; ein anderes ICP ergibt eine andere.

1. **Vorfilter im Suchindex** (Elastic, `match`, kein neuer DB-Index): Name mit „GmbH“,
   ohne „UG“, „haftungsbeschränkt“, „gGmbH“, „& Co.“; HRB; Status aktiv; Region.
2. **Kurzabruf nur Register** (Weg der Verflechtungen: nur Register und Liste, ohne
   Folge-Producer; laut Notiz vom 16.09., am Code prüfen): Geschäftsführer, Geburtsdatum,
   Eintragung. Hier fallen Firmen unter 3 Jahren und Personen ab 60 heraus.
3. **Nur für Überlebende:** Gesellschafterliste und chronologischer Abdruck (liefert
   `bestelltAm`). Abgeleitete Merkmale ohne KI: geschäftsführender Gesellschafter (eine
   `Person`, zwei Rollen), Anteil, beherrschend, Geschäftsführer seit.
4. **Wirtschaft:** Zeilen für Eigenkapital, liquide Mittel und Rückstellungen strukturiert
   ergänzen; bei verkürzter Bilanz ohne GuV bleibt das Ergebnis „unbekannt“ statt geraten.
   Fix aus Befund 2.3-3.
5. **Adresse und LinkedIn-Profil** zuletzt, nur für qualifizierte Leads. Profil mit Name
   plus Firma, Ort als Zusatzbeleg; Sicherheitsgrad am Kontakt speichern.
6. **Prüfliste:** je Kriterium Status, Wert, Quelle (Dokument oder Adresse, Geschäftsjahr),
   geprüft am. Kriterien als Regeln über einen festen Feldkatalog (Feld, Vergleich, Wert).
7. **Scoring:** gewichtete Summe aus Teilwerten je Dimension; Dimensionen, Formeln (in der
   Ausdrucks-Sprache der Workflows), Gewichte und Mindestscore sind Einstellung je Strecke.
   Interessen-Score getrennt aus den Aktivitäten.
8. **Tagesziel mit Vorrat:** Die Qualifizierung arbeitet vor (Vorrat für etwa 3 Tage),
   damit die Lieferung am Morgen nicht vom Portal am selben Tag abhängt.

### KS4 — Mail: Bezug, Versand, Antwort, Sperre (Desktop, Gateway, ≈5–7 Tage, ohne Microsoft)
- Entwurf erhält eigene `Message-ID` und eine neutrale Kennung in der Kopfzeile; die
  Aktivität „Entwurf“ speichert beides als Hash.
- Begrenztes Lesen (E3): Gesendet-Ordner nur Kopfzeilen (Versanddatum), Posteingang nur
  Mails mit Bezug auf eigene Kennungen oder von Lead-Adressen, Zustellberichte, auf Wunsch
  LinkedIn-Benachrichtigungen. Rückfall ohne Kennung: Empfänger plus Betreff.
- Einordnung in Interesse, Einwand, später, Absage, Widerspruch, Abwesenheit, unklar.
  Wirkung: Widerspruch setzt Sperre und stoppt; Absage stoppt; später setzt Wiedervorlage;
  Interesse stoppt die Strecke, meldet sofort und bereitet die Antwort vor; Abwesenheit
  verschiebt nur die Fälligkeit; unklar geht in die Prüfliste. Die Wirkungen sind Standard
  und je Strecke änderbar; nur der Widerspruch sperrt immer.
- Rückläufer aus `message/delivery-status`; Adresse wird „abgelehnt“, der Lead bekommt
  „Adresse prüfen“.
- Feld „Kontaktgrundlage E-Mail“ je Lead; ohne Grundlage erzeugt die Stufe keinen Entwurf.
- E2: Wirkungsklasse Versand und Schalter der Organisation „Versand ohne Einzelfreigabe“
  (`versand.selbststaendig`); greift in `confirmAction`, in der Dauer-Erlaubnis, in der
  Freigabeliste von `mail_send` und im Workflow-Runner.
- Microsoft 365 hängt an `PLAN_MICROSOFT.md` (MS0 Herausgeber-Verifizierung, MS6 Entwürfe
  über Graph) und braucht dort zusätzlich Leserechte. Ist das Postfach des Kunden
  Microsoft 365, ist das der kritische Pfad des Piloten.

### KS5 — LinkedIn mit Bestätigung statt Automatik (Desktop, ≈3–4 Tage)
- Aktivitäten „Anfrage gesendet“ und „angenommen“: ein Tipp in Heute-Liste, Telegram oder
  Chat; zusätzlich aus LinkedIn-Benachrichtigungsmails (KS4) und, falls CompLeadly es
  meldet, aus dem Rückkanal.
- Entwurfsarten Vernetzungsnotiz (bis 300 Zeichen), Nachricht, Kommentar-Antwort;
  Kopieren-Knopf an Textblöcken.
- Kommentar übergeben: Der Nutzer gibt Link oder Text, AVA liefert Kontext und Vorschlag.
- Option (E10): Leads in laufender Strecke treten automatisch in die Watchlist ein und beim
  Stopp wieder aus; Meldung mit Antwortvorschlag. Bei 20 neuen Leads je Tag und rund
  3 Wochen Laufzeit sind das etwa 300 Profile gleichzeitig, nicht über 1.000.
- Hinweis an den Kunden: LinkedIn begrenzt Kontaktanfragen erfahrungsgemäß auf rund
  100 je Woche; 20 je Arbeitstag liegen an dieser Grenze.

### KS6 — Dokument aus Vorlage, Brief freigeben (Desktop, Server, ≈3–4 Tage)
- Allgemein: Dokument aus Vorlage (`dokument_erzeugen`: Vorlage, Text, Bausteine wie
  Anschrift im Fensterfeld, QR-Code, Tabelle) und Formeln als Einstellung in der
  Ausdrucks-Sprache der Workflows (benannte Formel, Eingangsgrößen aus dem Feldkatalog).
- Für diese Strecke: Entwurfsart Brief in `ansprache_vorbereiten`, Briefbogen des Kunden,
  optional Modellrechnung aus seiner freigegebenen Formel.
- Vorschau im Chat, in Telegram und in der Heute-Liste; Änderungen erzeugen eine neue
  Fassung; die Freigabe gilt für genau eine Fassung (Prüfsumme).
- Neue Laufzeit-Abhängigkeiten im Desktop-Paket und im Server-Image prüfen.

### KS7 — Dienst-Vorlagen, Rolle „Brief versenden“, Versendio (Desktop, Server, ≈3–4 Tage nach KS0)
- Allgemein: kuratierte Dienst-Vorlagen für Dienste mit REST-Schnittstelle, aber ohne eigene
  Werkzeugschnittstelle. Eine Vorlage beschreibt die Aufrufe als Werkzeuge (Pfad, Felder,
  Wirkungsklasse) und liegt neben Close und CompLeadly in `shared/dienst-vorlagen.ts`; der
  Nutzer verbindet nur seinen Zugang über die sichere Eingabekarte. Das ist kein freier
  HTTP-Schritt.
- Werkzeug-Rolle „Brief versenden“ in `workflows/rollen.ts`; die Strecke nennt die Rolle,
  nicht den Dienst. Heute ist eine Rolle über ein Muster an einen Dienst gebunden
  (`WerkzeugRolle.dienst`); dafür wird das Dienst-Muster optional. Versendio ist die erste
  Vorlage, die die Rolle erfüllt.
- Allgemeiner Vorgangsschutz für die Wirkungsklasse Versand, weil Idempotenz beim Anbieter
  unbelegt ist: Zustände freigegeben → übergeben → bestätigt; bei Zeitüberschreitung erst
  Status abfragen, nie blind wiederholen; eindeutig je Lead und Fassung.
- Status-Abruf im Takt, Fehler und leeres Guthaben als Meldung.

### KS8 — Anruf: Aufgabe, Skript, Ergebnis (Desktop, ≈2–3 Tage)
- Heute-Liste nimmt fällige Anrufe der Strecke auf; Skript als Entwurfsart Anruf aus allen
  Aktivitäten des Leads.
- Ergebnis-Knöpfe schreiben ins Protokoll und wirken wie in KS4 (Termin stoppt alles,
  später setzt Wiedervorlage, Widerspruch sperrt). Erfassen auch per Sprachnachricht.
- Voraussetzung: Heute-Liste ist in Produktion.

### KS9 — Eine Nachricht am Morgen, sonst Stille (Desktop, ≈1–2 Tage)
- Morgentext um die Strecke erweitert: neue Entwürfe im Postfach, LinkedIn-Schritte,
  Briefe zur Freigabe, Anrufe.
- Sofort gemeldet werden nur: Interesse, Widerspruch (zur Kenntnis), Fehler, leeres
  Guthaben. Läufe der Strecke melden ihr Ende nicht.
- Dienst-Ereignisse als echte Meldung (O7).

### KS10 — Controlling und zweiter Sitz (Gateway, Desktop, Konsole, ≈2–3 Tage)
- Dubletten und Besitzer kommen aus KS1.
- Pilot: Lead und Aktivitäten als Notizen und Aufgaben nach Close (Rolle „Lead anlegen“
  aus O7).
- Später: Sicht in der Konsole je Mitglied (Leads, Entwürfe, Versand, Antworten nach
  Klasse, LinkedIn, Briefe, Anrufe, Termine) für Owner und Admin; Rolle „nur lesen“.

### KS11 — Betrieb beim Kunden (≈1–2 Tage)
- Enterprise-Grenzen setzen (Firmen, LinkedIn-Budget), KI-Zugang, Server-Instanz oder
  Dauer-Rechner (E5), Adressprüfung (E6).
- Lösungskarten, Prüfsatz und vorberechnete Vektoren für alle neuen Werkzeuge.

## 7. Reihenfolge und Pilotumfang

Bis zum 07.01. bleiben rund 14 Arbeitstage. Die Stufen summieren sich grob auf 35–49 Tage.
Der volle Umfang ist zum Termin nicht erreichbar.

1. **Sofort:** KS0 und der Klärungstermin. Ohne Messung und ohne Antworten aus Abschnitt 5
   ist jede Zusage Spekulation.
2. **Pilotstufe A (Ziel 07.01.):** KS1, KS2 in einfacher Form, KS3 Punkte 1–3 und 6,
   Opener-Entwürfe mit vorhandenen Werkzeugen, Bestätigung „gesendet“ und „vernetzt“ per
   Tipp, Anrufliste. Antworten meldet der Nutzer in dieser Stufe selbst. Start mit
   5 Leads je Tag.
3. **Welle B:** KS4 (Antwortstatus, Sperre aus Antworten), KS9, KS8 vollständig.
4. **Welle C:** KS6, KS7 (Brief und Versendio), sobald die Schnittstelle geklärt ist.
5. **Welle D:** KS5 Option, KS3 Punkte 4, 7 und 8, KS10.

Gestrichen wird nichts (Joyce 2026-12-12). Die Wellen sind nur noch die Reihenfolge, in der
gebaut und geprüft wird.

## 8. Onboarding des Kunden

1. **Klärungstermin (60 Minuten)** entlang Abschnitt 5; der Kunde spricht seinen Ablauf
   einmal durch, wir halten Wartezeiten und Regeln fest.
2. **Wir richten vor** (als Admin seiner Organisation): Strecke, Kriterien, Vorlagen,
   Briefbogen, Enterprise-Grenzen, Server-Instanz.
3. **Gemeinsame Sitzung (30 Minuten)** an seinem Konto: ICP und Angebot bestätigen,
   Entwurfs-Postfach verbinden und Lesen erlauben, Telegram verbinden, Versendio-Schlüssel
   über die Eingabekarte, Close prüfen.
4. **Probelauf mit 5 Leads je Tag** in der ersten Woche; wir sehen jeden Entwurf und jede
   Prüfliste mit durch.
5. **Abnahme** entlang Abschnitt 9, danach 20 je Tag.
6. **Sein Alltag:** morgens eine Nachricht; Entwürfe liegen im Postfach; LinkedIn-Texte mit
   Link und Kopieren-Knopf; Briefe gibt er einzeln frei; Anrufe mit Skript. Mehr sieht er
   nicht.

## 9. Abnahme (Prüffälle der Revision 2)

| Prüffall | Erfüllt durch |
|---|---|
| 20 eindeutige qualifizierte Leads je Arbeitstag, richtige Person, belegte Kriterien, verifizierte Adresse | KS0 (Messung), KS1, KS3 |
| Editierbarer Entwurf, kein Versand ohne Alessandro, Antwort korrekt zugeordnet | vorhanden plus KS4, E2 |
| Profil korrekt, Anfrage und Annahme dokumentiert, Testkommentar erkannt oder übergeben | KS3 Punkt 5, KS5 |
| Briefentwurf im Chat, keine Übergabe ohne Bestätigung, richtige Fassung, kein Doppelversand | KS6, KS7 |
| Skript aus Historie, Wiedervorlage, kanalübergreifende Sperren | KS1, KS2, KS8 |
| Dublettenprüfung über Konten, berechtigtes Controlling | KS1, KS10 |

**Gegenprobe Plattform:** Vor der Abnahme wird mit denselben Bausteinen und ohne
Codeänderung eine zweite, andere Strecke eingerichtet und einmal durchlaufen: zwei Stufen
(Mail → Anruf), ein anderes ICP mit anderen MUSS-Kriterien, kein Briefdienst. Scheitert das,
ist ein Baustein zu eng gebaut.

## 10. Recht und Datenschutz (kein Rechtsrat; vom Kunden prüfen lassen)

- Die Revision verlangt, Werbe-E-Mails ohne dokumentierte Zulässigkeit zu blockieren. Bei
  Kaltkontakten fehlt nach unserem Verständnis von § 7 UWG in aller Regel die Einwilligung,
  auch gegenüber Unternehmen. Die Regel würde also fast jeden Opener sperren. Der Brief ist
  der unkritische Erstkontakt. Die Reihenfolge der Kanäle gehört vor dem Bau entschieden.
- Dasselbe ist für LinkedIn-Nachrichten und Anrufe zu klären.
- Art. 14 DSGVO: Hinweis auf die Herkunft der Daten beim ersten Kontakt; AVA hat dafür
  `person_informed`.
- Art. 21 DSGVO: Widerspruch führt zur Sperre (KS1), die auch eine Löschung überdauert.
- Verträge: AVV eproX–Kunde (liegt vor), AVV Kunde–Versendio.
- LinkedIn: AVA handelt nicht auf LinkedIn; Beobachtung über Drittanbieter nur nach E10.

## 11. Risiken

- **Durchsatz und Portal:** 20 je Tag hängen an Quote und Stabilität des Registerportals.
  Gegenmittel: Messung, Reihenfolge, Vorrat, ehrliche Zahl gegenüber dem Kunden.
- **Arbeitslast beim Kunden:** Im eingeschwungenen Zustand je Tag 20 Mails prüfen,
  20 Anfragen senden, 20 Briefe freigeben, 20 Anrufe führen. Mit dem Kunden besprechen.
- **Mail-Programme ändern Kopfzeilen:** Kennung kann beim Senden verloren gehen; darum der
  Rückfall über Empfänger und Betreff.
- **Versendio ohne belegte Idempotenz:** eigener Schutz in KS7, Abnahme mit Testbriefen an
  uns selbst.
- **Falsche Person:** gleiche Namen sind häufig; unsichere Profile und Adressen gehen in
  die Prüfliste statt in die Ansprache.
- **Einzelfall-Sog:** Unter Termindruck liegt der feste Sonderweg nahe. Gegenmittel: die
  Trennung in 3.1, die Gegenprobe in Abschnitt 9 und der Prüfstein, dass im Code außerhalb
  von Vorlagen nichts von diesem Kunden steht.

## 12. Nicht geprüft

- Ob Heute-Liste, Sitz-Abrechnung (`PRICING_TIERS`) und die Close-Migrationen in Produktion
  sind.
- Ob der Registerabruf (structured-content mit Browser) in der Server-Instanz läuft.
- Füllgrad der Geburtsdaten, Anteil der Firmen mit Bestelldatum, echte Laufzeit je Firma.
- Ob structured-content den Takt von 60 Abfragen je Stunde selbst einhält.
- Ob CompLeadly manuell gesendete Anfragen meldet; echte Werkzeugnamen.
- Brief-Endpunkt, Status, Testmodus und Limits bei Versendio.
- Freigeben in der Web-App (Repo `ava-app` liegt nicht hier).
- Kosten der Kommentar-Beobachtung je Profil (bisher nur eine unsichere Schätzung).

## 13. Stand der Umsetzung

Gepflegt während des Baus. Stand 2026-12-12 (Abend): **Kandidat v0.1.1006** getaggt (v0.1.1005 scheiterte nur am Windows-Build; nur Staging,
Produktion erst mit Freigabe in der Konsole). Konsole und Web-App liegen auf ihren Zweigen `staging`.
**master-data f362fb3 ist seit 2026-12-13 in Produktion** (Fly v135, von Hand ausgerollt: Der
GitHub-Lauf „Fly Deploy“ scheitert seit September ohne Token, ein Push auf `main` rollt also
NICHT aus). Die Vorprüfung zählt damit nicht mehr als aktive Firma. Seit 13.12. 16:11 läuft
master-data `34cc82a` (Fly v136, Nachholung der Gesellschafterlisten, siehe
`docs/UMSETZUNGSKATALOG_2026-12-13.md`). „Getestet“ heißt: eigene
Prüfskripte grün und Typprüfung sauber; gegen Produktivsysteme, echte Postfächer und das echte
Registerportal ist noch nichts gelaufen. Kürzel: `G` = `services/db-gateway/src`,
`D` = `services/desktop/src/main`, `SC` = Submodul `structured-content`, `MD` = Submodul `master-data`.

### Gebaut und getestet

| Stufe | Was | Wo | Prüfung |
|---|---|---|---|
| E2 | Wirkungsklasse Versand; Schalter der Organisation `versand.selbststaendig` (Standard an = wie bisher; aus = jeder Versand einzeln, auch im Modus „selbstständig“, trotz dauerhafter Erlaubnis und Freigabeliste); `immerFragen` für Versand über Dienste; Schalter auch in der Konsole | `D/agent/versand.ts`, `ui-bridge.ts`, `tools/mail.ts`, `D/workflows/runner.ts`, `shared/types.ts`; `ava-admin/src/lib/fachlich.ts` | `test:versand` |
| 2.3-3 | Umsatz im ICP-Abgleich: Umsatzerlöse zuerst, Jahresergebnis nur als Rückfall | `G/routes/v1/companies.ts` | Typprüfung |
| KS1 | Tabellen `KontaktStrecke`, `KontaktLead`, `KontaktAktivitaet`, `KontaktSperre`, `KontaktVorgang`, `KontaktEinsicht`, `KontaktVorpruefung` (additive Migration `20261212_kontaktstrecke`); Fortschreibung des Stands; Routen `/v1/kontaktstrecke/*` | `G/lib/kontaktstrecke/{typen,logik,store}.ts`, `G/routes/v1/kontaktstrecke.ts` | `test:kontaktstrecke` (Logik, Speicher gegen echtes Postgres im Prozess mit der echten Migration) |
| KS1 | 25 Chat-Werkzeuge (`strecken`, `strecke_*`, `kontakt_*`), Sperr-Wächter um Mail-, Entwurfs- und Ansprache-Werkzeuge (eine Sperre aus der Oberfläche wirkt sofort auch im Chat), Erklärung in Alltagssprache | `D/agent/tools/kontaktstrecke.ts`, `D/kontaktstrecke/*` | `test:kontaktstrecke` (Desktop) |
| KS2 | Firmenquelle `strecke` für Zeitplan-Workflows; Abläufe je Stufe aus der Strecke erzeugt (`strecke_ablaeufe_anlegen`); Ereignis `strecke.aktivitaet`; Tagesfreigabe mit Vorrat | `shared/workflow-types.ts`, `D/workflows/{index,store}.ts`, `D/kontaktstrecke/stufen-workflows.ts` | `test:kontaktstrecke`, `test:workflows` |
| KS3 | Feldkatalog mit Kostenstufen, Formelsprache, Kriterien dreiwertig mit Quelle, Grenzwerte („mindestens 5 Jahre“ entscheidet nur, was sicher ist), Wahl des Ansprechpartners, nächste Datenquelle, gewichtete Bewertung | `G/lib/kontaktstrecke/{felder,ausdruck,kriterien}.ts` | `test:kontaktstrecke` |
| KS3 | Laden der Katalogfelder aus Stammdaten, Register, Gesellschafterliste, Abschluss und Kontakten; Bilanz-Kennzahlen aus gespeicherten Abschlussblöcken | `G/lib/kontaktstrecke/{felder-lader,bilanz}.ts` | `test:felder-lader`, `test:bilanz` |
| KS3 | Lead prüfen: Lader, Kriterien und Abruf der günstigsten fehlenden Quelle; je Stufe höchstens einmal am Tag, nach drei Versuchen Prüfliste; Bremse für das Registerportal (höchstens 40 geschätzte Abfragen je Stunde und Mitglied, Umgebung `KONTAKTSTRECKE_PORTAL_JE_STUNDE`) | `G/lib/kontaktstrecke/pruefung.ts`, Werkzeug `strecke_lead_pruefen` | `test:kontaktstrecke` (beide) |
| KS3 | **Rolle der Registerpersonen** (Geschäftsführer, Vorstand, Prokurist …) wird aus dem strukturierten Registerinhalt gelesen und gespeichert; Felder `person.rolle`, `person.istOrgan`, `firma.geschaeftsfuehrer`; Bestelldatum mit Amt (ein Prokura-Datum zählt nie für die Geschäftsführung), Untergrenze „spätestens seit“; fehlendes Geburtsdatum wird nicht mehr als 1970-01-01 gespeichert | `packages/register-delta/src/{si-parser,cd-parser}.ts`, `SC` (Webdriver, `cd/*`, compute-worker), `G/lib/{persist-bus,register-rolle,register-si,stammdaten-vergleich}.ts`, `G/lib/kontaktstrecke/register-kurzabruf.ts` | `test:bestelldatum`, `test:felder-lader`, register-delta (68 Tests), `SC` jest |
| KS3 | **Zufuhr neuer Kandidaten:** Einstellung an der Strecke (Ort, Umkreis, Land); Registerfirmen im Umkreis, vorgefiltert über alles, was sich aus den Stammdaten entscheiden lässt (Rechtsform, Status), ohne Dubletten und Gesperrte; füllt nur nach Bedarf auf (Vorrat für etwa drei Arbeitstage), merkt sich den Stand, neuer Durchgang frühestens nach 30 Tagen; eigener Ablauf „Kandidaten nachfüllen“ | `G/lib/kontaktstrecke/zufuhr.ts`, Route `…/strecken/{id}/zufuhr`, Werkzeug `strecke_kandidaten` | `test:kontaktstrecke` (beide) |
| KS3/E4 | **Vorprüfung zählt nicht als aktive Firma:** eigener Zähler je Organisation und Monat (Umgebung `VORPRUEFUNG_MONATSLIMIT`, Standard 5000); vorgeprüfte Kandidaten kommen nicht in „Meine Firmen“ (ein Vorgang je Strecke, Mitglied und Monat, ohne Firmenliste); bei Ablehnung wird nichts geparkt. Wer alle Pflichtkriterien erfüllt, wird vollständig aufbereitet und zählt erst dann | `G/routes/internal-quota.ts`, `G/lib/verflechtungen.ts`, `MD` (`companies-internal-controller`, `publish-company-producer-triggers`, `gateway-client`), `D/agent/tools/kontaktstrecke.ts` | `test:kontaktstrecke`, `MD` jest (Reservierung) |
| KS3 | Ansprechpartner wahlweise aus den Kontakten der Firma statt aus dem Register (Feld `person.position`, z. B. Einkaufsleitung) | `G/lib/kontaktstrecke/{felder-lader,kriterien,pruefung}.ts`, Einstellung `ansprechpartner` | `test:felder-lader` |
| KS4 | Kennung am Entwurf, begrenztes Lesen (Gesendet-Kopfzeilen, Antworten, Zustellberichte, LinkedIn-Benachrichtigungen), Einordnung in sieben Klassen, Anbindung an das Protokoll, Meldung nur bei Handlungsbedarf, Einschalten als hartes Opt-in | `D/mail-entwurf/verfolgung/*`, `D/kontaktstrecke/verfolgung-anbindung.ts`, `core/bootstrap.ts` | `test:mail-verfolgung`, `test:mail-entwurf` |
| KS5/KS8 | Entwurfsarten Vernetzungsnotiz, Nachricht, Kommentar-Antwort, Brief, Anrufleitfaden; Block `kopiertext` mit Karte und Kopieren-Knopf; Verlauf der Strecke fließt in die Vorbereitung; Anrufe stehen gebündelt in der Heute-Liste und führen direkt auf den richtigen Reiter | `D/agent/tools/ansprache.ts`, `D/agent/ansprache-logik.ts`, `shared/kopiertext.ts`, `renderer/.../KopiertextKarte.tsx`, `D/kontaktstrecke/heute.ts` | `test:ansprache`, `test:heute` |
| KS5/E10 | Zusatz je Strecke (Standard aus): Leads der laufenden Strecke stehen solange in der LinkedIn-Watchlist; eigene Einträge des Nutzers werden nie überschrieben oder entfernt | `D/kontaktstrecke/beobachtung.ts`, Einstellung `optionen.linkedinBeobachten` | `test:strecken-beobachtung` |
| KS6 | Dokument aus Vorlage (Brief nach DIN 5008, Briefbogen, Tabelle, QR-Code, Rechenblatt mit Formeln der Vorlage), Fassungen mit Prüfsumme | `D/dokument/*`, `D/agent/tools/dokument.ts` | `test:dokument` |
| KS7 | Dienst-Vorlagen mit REST-Beschreibung, Rollen ohne Dienst-Muster (`brief_versenden` …), Vorgangsschutz gegen Doppelversand, Freigabe genau einer Fassung (`strecke_freigeben`), Klären hängender Vorgänge (`strecke_vorgaenge`), Vorlage Versendio mit dem belegten Aufruf „Kontakt anlegen“ | `D/mcp-client/{rest,rest-werkzeuge,vorgang}.ts`, `shared/dienst-vorlagen.ts`, `D/workflows/rollen.ts` | `test:dienst-rest`, `test:kontaktstrecke` |
| KS9 | Heute-Liste: wartende Schritte je Strecke und Stufe, Prüfliste; der Morgentext nimmt sie mit | `D/kontaktstrecke/heute.ts`, `core/bootstrap.ts` | `test:heute` |
| KS10 | Seite „Strecken“ in der Desktop-App (Heute, Leads, Prüfliste, Sperren, Kennzahlen), Firmenquelle im Workflow-Editor, Aktivitäten auf der Zeitachse; vorbereitete Texte kommen in einer Abfrage mit den fälligen Schritten | `renderer/src/routes/Strecken.tsx`, `renderer/src/components/strecken/*`, `D/ipc/kontaktstrecke.ts`, `shared/kontaktstrecke-ansicht.ts` | Typprüfung, Sichtprüfung mit Beispieldaten |
| KS10 | Spiegel ins CRM als Workflow-Vorlage (`strecke-verlauf-crm`); Kennzahlen und Einsicht in der Konsole (Seite „Kontaktstrecken“) | `D/workflows/templates.ts`; `ava-admin/src/app/(konsole)/kontaktstrecken/*` | `test:workflows`; Konsole: Typprüfung, Lint, Build, Sichtprüfung gegen nachgestelltes Gateway |
| KS10 | Web-App: Block `kopiertext` im Chat (Text kopieren, Profil öffnen); Ansicht „Strecken“ mit den wartenden Schritten, Bestätigen, Anrufergebnis, Auslassen; Einträge der Heute-Liste führen dorthin. Gegenstelle in der AVA mit denselben Prüfungen wie die Desktop-Oberfläche; drei neue Anfragearten im Gateway | `ava-app` (Arbeitsbaum `ava-app-strecken-wt` auf `origin/staging`): `src/lib/{kopiertext,kopieren,strecken}.ts`, `src/app/(app)/strecken`, `src/components/{chat/kopiertext,strecken/schritt-karte}.tsx`; `D/app/strecken.ts`, `core/relais/app-kanal.ts`, `G/routes/app.ts` | `test:app-strecken`, `test:app-kanal`; Web-App: Typprüfung, Lint, Sichtprüfung bei 380 px gegen ein nachgestelltes Gateway |
| KS11 | 14 Lösungskarten, 22 Prüffragen, Vektoren mit dem Modell der App vorberechnet (Trefferquote unverändert), `docs/TOOLS.md` neu erzeugt (357 Werkzeuge), Sprungziel `strecken` | `D/wissen/karten/**`, `D/wissen/{pruefsatz,vektoren}.json` | `test-wissen` (Volltext 367/372, Vektoren 362/372; die Fehltreffer bestanden vorher schon) |
| KS0 | Fragenliste für den Kundentermin | `docs/vertrieb/Family_of_Benefits_Klaerungstermin.md` | – |

### Nachtrag 2027-01-02 (PM-2027-0137)

- **Frist in Kalendertagen:** `warteArt` je Stufe; die Frist endet immer an einem Arbeitstag der Strecke und zählt ab dem bestätigten Ereignis (auch zurückdatiert).
- **Annahme hält andere Kanäle an:** Zusatz `annahmeHaeltAn` je Strecke, Standard aus. Offene Stufen anderer Kanäle werden geschlossen (Grund „Kontaktanfrage angenommen“), der eigene Kanal läuft weiter; ist nichts mehr offen, ist der Lead abgeschlossen. Wirkung `kanaele_angehalten`.
- **Fehlende Angabe:** `ohneAngabe` je Stufe (pruefliste | auslassen | warten), geht `optional` vor. Warten = Ereignis `wartet`, `wartetSeit`/`geprueftAm` im Stand, eine Nachschau je Tag, nur ein Eintrag im Verlauf.
- **Späte Annahme:** wird auch beendeten Leads zugeordnet; war der Lead nur durchlaufen und wartet noch eine Stufe auf die Annahme, geht es weiter.
- Zusätze (`optionen`) werden beim Ändern ergänzt statt ersetzt; `{}` schaltet alle ab.

### Offen

- **Entscheidung von Joyce** (siehe unten): E2 in der geänderten Form.
- Register-Delta-Worker (Fly) neu ausrollen, damit auch er die Rolle der Personen mitliefert.
- KS0: Trichter-Messung (braucht laufende AVA und Joyces Start), Klärungstermin, Versendio-Angaben aus der App, CompLeadly mit echtem Zugang.
- KS6/KS7: Briefversand über Versendio ist seit 2026-12-29 gebaut (angelegter Brief, Kennung `dienstVorlageId` an der Stufe) und gegen den Dienste-Simulator erprobt, nicht gegen den echten Dienst. Einen Status-Abruf bietet der Anbieter nicht. Für je Lead geschriebene Briefe (PDF) braucht es einen anderen Dienst.
- Web-App: Die Änderungen liegen uncommittet in einem eigenen Arbeitsbaum (`/Users/mac/Desktop/Repos/ava-app-strecken-wt`, abgezweigt von `origin/staging`), weil der Hauptcheckout auf einem alten `main` ohne Heute-Liste steht. `next build` lief nicht; ein echtes Handy und der echte Weg Web-App → Gateway → AVA sind ungeprüft.
- KS5: Ereignisse aus CompLeadly schreiben die Strecke seit 2026-12-29 fort (`D/kontaktstrecke/dienst-anbindung.ts`, `D/dienst-ereignisse-waechter.ts`); erprobt gegen den Dienste-Simulator, nicht gegen den echten Dienst.
- KS5: Antwortvorschlag direkt an der LinkedIn-Meldung (heute: Meldung der Watchlist, Vorschlag über den Chat).
- Microsoft 365 (eigener Plan), Adressprüfung von der Server-Instanz (E6).
- Bilanz-Leser an echten gespeicherten Abschlussblöcken prüfen (bisher nur nachgebaute Beispiele).
- Paketierung der neuen Abhängigkeiten (`pdf-lib`, `qrcode-generator`) im echten Release-Build prüfen.
- **Lokale Probe gegen die Produktivsysteme**, dann Kandidat und Freigabe. Reihenfolge beim Ausrollen: master-data, Gateway (mit Migration), Register-Delta-Worker, Desktop, Konsole, Web-App. In der Probe ausdrücklich ansehen: (1) vorgeprüfte Kandidaten erscheinen nicht in „Meine Firmen“ und der Vorgang „Vorprüfung: …“ sieht in der App vernünftig aus; (2) `ladeZugang` gegen echte Stammdaten; (3) die Abfrage der Zufuhr bleibt unter ihrer Zeitgrenze; (4) echte Registerauszüge liefern die Rolle; (5) Spalten an `ManagingDirector` und `StructuredContent` entstehen ohne Störung.

### Entscheidungen und Korrekturen während des Baus

- **Befund 2.3-1 war falsch eingeordnet** (siehe dort); E2 geändert: Schalter der Organisation statt Änderung für alle. **Braucht Joyces Bestätigung.**
- **Rolle nachholen heißt Frische-Markierung löschen, und das ist seit Z10 (Joyce, 13.10.) dem Betreiber vorbehalten.** Viele Firmen haben schon einen Registerabruf ohne Rolle. **Joyce hat am 12.12. erlaubt,** dass die Lead-Prüfung ihn neu holt: nur die Registerstufe, höchstens einmal in 30 Tagen je Firma. Das ist jetzt Standard; abschalten lässt es sich im Gateway mit `KONTAKTSTRECKE_ROLLE_NACHHOLEN=0`. Die Ausnahme steht auch in `G/lib/rollen.ts`.
- **Vorgeprüfte Kandidaten dürfen nicht in die Firmenliste.** „Meine Firmen“ entsteht aus den Firmen aller Vorgänge eines Nutzers; Auffrischung und Heartbeat laufen über diese Liste. Der Vorgang der Vorprüfung trägt deshalb keine Firmenliste.
- **Qualifizierte Leads werden vollständig aufbereitet,** auch wenn kein Kriterium Abschluss oder Kontaktdaten braucht; sonst fehlt der Ansprache die Grundlage. Ruhende Firmen werden nicht still aktiviert.
- **Bestelldatum:** Der Abdruck belegt den Tag der Eintragung nur bei nachweislicher Gründung; sonst gibt es eine Untergrenze. Für Regeln „seit mindestens N Jahren“ reicht die Untergrenze, wenn sie die Regel sicher erfüllt; sonst bleibt das Kriterium unbekannt.
- **Der Producer hat keinen eigenen Takt für das Registerportal.** Nur der Register-Delta-Worker hält 60 Abfragen je Stunde ein; beide zusammen können die Grenze je IP überschreiten. Der Zusatzabruf zählt mit und lässt sich bei vollem Fenster aus.
- **Kennzahlen aus Abschlüssen (Korrektur zu 2.1):** Für neue Läufe speichert der Producer bei Einzelabschlüssen weder Umsatz noch Jahresergebnis noch Bilanzsumme strukturiert; `bilanz.ts` liest die Werte deshalb selbst aus den gespeicherten Abschlussblöcken, jeden mit Originalzeile und Quelle.
- **Nebenbefunde, nicht geändert:** Der Spiegel der Registerpersonen nach master-data meldet weiter alle als Geschäftsführer, auch Prokuristen. `KontaktEinsicht` wird beim Austritt eines Mitglieds nicht bereinigt. Über den Register-Delta-Weg kam bisher nie ein Bestelldatum an (das Schema der Route verwarf es). Der Build der Konsole bricht beim ersten Lauf mit einem Sicherheitshinweis zu Next.js 16.4.0 ab.
- **Fälligkeit je Lead statt Dauerlauf** hat sich im Bau bestätigt: Die Abläufe der Stufen sind kurze Läufe im Takt, ohne angehaltene Läufe und ohne Wartezeit im Prozess.
