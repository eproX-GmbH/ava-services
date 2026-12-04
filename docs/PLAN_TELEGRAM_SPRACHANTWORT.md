# Plan: Telegram-Antworten als Sprachnachricht

Stand 2026-09-25 (v0.1.729). Der Nutzer hat diesen Plan beauftragt; die
Datei gab es vorher nicht, sie wurde mit der Umsetzung geschrieben.

## Ziel

AVA antwortet im Telegram-Chat wahlweise als Text oder als
Sprachnachricht. Der Nutzer steuert das in der Nachricht selbst:

| Anweisung (tolerant erkannt) | Wirkung |
| --- | --- |
| "gerne per Textnachricht" | diese eine Antwort als Text, auch wenn Sprache Standard ist |
| "gerne immer per Textnachricht" | Standard = Text |
| "gerne per Sprachnachricht" | diese eine Antwort gesprochen, auch wenn Text Standard ist |
| "gerne immer per Sprachnachricht" | Standard = Sprachnachricht |

Die Absicht bestimmt das Modell des Nutzers, nicht ein Wortmuster
(`antwortSteuerungErmitteln`): Auch "sag's mir lieber muendlich", "ich kann
gerade nicht lesen, bin im Auto" oder "schreib mir ab jetzt wieder" werden
verstanden. Klare Formulierungen ("gerne per Sprachnachricht") trifft ein
Muster vorweg, dann faellt kein Modellaufruf an. Das Urteil ist JSON, mit
yup geprueft; ohne Modell oder bei Fehler gilt "keine Anweisung". Das
guenstige Hintergrund-Modell wird genutzt, falls eines vorgegeben ist. Die
Anweisung wird aus der Nachricht entfernt, bevor sie an den Agenten geht. Besteht die Nachricht nur aus der
Anweisung, bestaetigt AVA kurz und startet keinen Zug.

## Umsetzung

- `main/telegram/sprachantwort.ts`: `parseAntwortSteuerung(text)` (Modus,
  dauerhaft, bereinigter Text) und `sprachantwortErzeugen(text, zugang)`
  (OpenAI `audio/speech`, Modell `gpt-4o-mini-tts`, Stimme `marin` wie im
  Sprachmodus, Ausgabe Opus, Anweisung an die Stimme: deutsch, klar,
  direkt).
- `main/telegram/client.ts`: `sendVoice` (Multipart, OGG/Opus).
- `main/telegram/inbound.ts`: Steuerung vor dem Zug auswerten; bei
  "immer" `antwortModus` in der Telegram-Konfiguration umstellen; Prompt-
  Hinweis fuer gesprochene Antworten (Gespraechsform, kurze Saetze, keine
  Links vorlesen); `antworten()` schickt Sprachnachricht oder faellt bei
  fehlendem Schluessel oder Fehler der Stimme auf Text mit Hinweis zurueck.
  Die Antwort geht nie verloren.
- Schluessel wie im Chat: eigener zuerst, Organisation ueber den Gateway-
  Proxy (`providers.openaiZugang()`); Verbrauch ueber den Proxy erfasst.
- Einstellung: Telegram-Abschnitt "Standardmaessig als Sprachnachricht
  antworten"; Chat-Werkzeug `telegram_antwortmodus` mit Rueckfrage.
- Tests: `npm run test:telegram-sprachantwort` (Parser).

## Grenzen

- Stimme nur mit OpenAI-Schluessel; lokal gibt es keine Sprachausgabe.
- Hoechstens 3.800 Zeichen je Sprachnachricht (Rest wird abgeschnitten;
  der Prompt bittet um hoechstens sechs Saetze).
- Rueckfragen (ask_user_choice) im Telegram-Chat bleiben Text, damit die
  Nummern zum Antworten sichtbar sind.

## Nachtrag 2026-12-04: Abschaltung des Sprachmodells

OpenAI schaltet `gpt-4o-mini-tts` (und `tts-1`) am 2027-01-06 ab. Auf
`/v1/audio/speech` gibt es keinen Nachfolger; OpenAI verweist auf die
Realtime API mit `gpt-realtime-2.1-mini` (Sitzung statt einzelner Anfrage,
eigene Stimmenliste). Bis zum Umbau laeuft die Sprachantwort unveraendert;
danach faellt sie ohne Umbau auf die Textantwort zurueck.

## Plan 2026-12-04: Umbau vor dem 2027-01-06 (zur Abnahme, noch nicht gebaut)

Quellen (OpenAI-Dokumentation vom 2026-12-04): Leitfaeden Text-to-Speech,
Audio, Audio mit Chat Completions, Realtime-Unterhaltungen, WebSockets,
Modellseiten `gpt-audio-1.5` und `gpt-realtime-2.1-mini`, Abkuendigungen,
Preise; Telegram Bot API 10.5 (`sendVoice`); zum Vergleich Google
(`gemini-3.8-flash-tts`) und Mistral (`voxtral-mini-tts-3-0`).

### Befund

- Nach dem 2027-01-06 bedient `/v1/audio/speech` kein Modell mehr. OpenAI
  nennt als Ersatz `gpt-realtime-2.1-mini` ueber die Realtime API, liefert
  dazu aber weder Schritte noch ein Beispiel fuer "festen Text vorlesen".
- Es gibt einen zweiten, einfachen Weg, den der TTS-Leitfaden nicht nennt:
  `gpt-audio-1.5` ueber `POST /v1/chat/completions` mit
  `modalities: ["text","audio"]` und `audio: { voice, format }`. Antwort ist
  JSON mit Base64-Audio (`choices[0].message.audio.data`) und dem
  gesprochenen Wortlaut (`message.audio.transcript`). Das Modell ist aktuell
  (Nachfolger der abgekuendigten `gpt-audio` / `gpt-audio-mini`).
- Beide Ersatzmodelle sind Gespraechsmodelle, keine Vorlesemodelle. Sie
  koennen einen Text beantworten, kuerzen oder umformulieren, statt ihn
  vorzulesen. Das ist das eigentliche Risiko des Umbaus.
- Telegram nimmt fuer Sprachnachrichten OGG/Opus, MP3 und M4A.

### Wege im Vergleich

| | A: Realtime (`gpt-realtime-2.1-mini`) | B: Chat Completions (`gpt-audio-1.5`) |
| --- | --- | --- |
| Aufruf | WebSocket-Sitzung: `session.update`, `conversation.item.create`, `response.create`, Audio in `response.output_audio.delta` | eine HTTP-Anfrage wie heute |
| Ausgabe | rohes PCM 24 kHz, kein Opus → eigener Encoder noetig (Desktop: verstecktes Fenster mit WebCodecs plus Ogg-Verpackung; Server: ffmpeg) | Datei direkt; Beispiel zeigt `wav`, ob `opus` / `mp3` gehen, steht nicht in der Doku |
| Organisationsschluessel | Gateway-Proxy reicht keine WebSockets durch → ephemerer Schluessel ueber `realtime/client_secrets` (wie der Realtime-Rueckfall des Sprachmodus), Verbindung direkt zu OpenAI, Verbrauch von Hand an `POST /v1/llm-usage` | laeuft unveraendert ueber den Proxy, Verbrauch wird dort erfasst |
| Azure | nicht moeglich (wie der Sprachmodus) | moeglich mit passendem Deployment |
| Stimme | `marin` vorhanden | Liste nicht dokumentiert, Beispiel nutzt `alloy`; `marin` ungeklaert |
| Preis Audio-Ausgabe je 1 M Token | 20 $ | 64 $ |
| Geschaetzt je 30 s Antwort | rund 1,2 Cent | rund 4 Cent (heute rund 0,7 Cent) |
| Neue Laufzeit-Abhaengigkeit | evtl. `ws` (heute nur mittelbar im Baum) | keine |
| Umfang | gross: Sitzung, Encoder fuer zwei Laufzeiten, Abrechnung | klein: Anfrage und Antwort umstellen |

Die Cent-Angaben rechnen mit etwa 20 Audio-Token je Sekunde; OpenAI nennt
die Zahl in der gelesenen Doku nicht, sie ist also eine Schaetzung.

Nicht weiterverfolgt: Google `gemini-3.8-flash-tts` (echtes Vorlesemodell,
Deutsch, rund 1,4 Cent je Minute, ab 2027-01-01 doppelt; liefert WAV/PCM,
braucht also denselben Encoder wie A und einen Google-Schluessel), Mistral
`voxtral-mini-tts-3-0` (13 $ je 1 M Zeichen, oeffentliche Vorschau,
Endpunkt und Formate nicht dokumentiert gefunden), lokale Sprachausgabe
(neues Programm plus Stimmmodell fuer drei Plattformen, Qualitaet unter den
Cloud-Stimmen). Alle drei waeren spaeter als zusaetzliche Quelle denkbar,
loesen aber die Frist nicht einfacher.

### Empfehlung

Weg B, abgesichert durch einen kurzen Echtlauf vor dem Bau. B ist die
kleinste Aenderung, laeuft ueber eigenen Schluessel, Organisation und
Azure-Bruecke ohne Sonderweg und braucht keinen Encoder, wenn `opus` oder
`mp3` angenommen wird. Die Mehrkosten liegen bei wenigen Cent je Antwort.
Faellt der Echtlauf durch (kein brauchbares Format, Stimme unpassend oder
Text wird nicht verlaesslich vorgelesen), ist Weg A der Ausweichplan.

### Schritte

1. Echtlauf (wenige Cent, braucht Joyces Okay und einen OpenAI-Zugang):
   ein Skript unter `services/desktop/scripts/` schickt drei deutsche
   Probetexte (kurze Antwort, Antwort mit Zahlen und Firmennamen, Text mit
   einer Frage darin) an `gpt-audio-1.5` und klaert: Welche Formate gehen
   (`opus`, `mp3`)? Geht `marin`, sonst welche Stimme klingt passend? Wie
   nah ist `transcript` am Eingabetext? Spielt Telegram das Ergebnis als
   Sprachnachricht ab?
2. `main/telegram/sprachantwort.ts`: `sprachantwortErzeugen` auf Chat
   Completions umstellen. Systemanweisung: den Text des Nutzers Wort fuer
   Wort auf Deutsch vorlesen, nichts beantworten, nichts weglassen, nichts
   hinzufuegen; Sprechweise wie heute (klar, direkt, normales Tempo).
   Rueckgabe wie bisher ein Buffer plus Dateityp fuer `sendVoice`.
3. Wortlautpruefung: `transcript` mit dem Eingabetext vergleichen
   (Kleinschreibung, ohne Satzzeichen, Wortueberdeckung). Unter der Schwelle
   einmal neu versuchen, danach Textantwort mit dem bisherigen Hinweis. Die
   Antwort geht weiterhin nie verloren.
4. `main/telegram/client.ts`: `sendVoice` nimmt Dateityp und Dateinamen
   entgegen (heute fest `audio/ogg`, `antwort.ogg`).
5. Preise: Eintrag `gpt-audio-1.5` in `services/db-gateway/src/lib/llm-pricing.ts`
   und `packages/ai-provider/src/pricing.ts` (Ausgabe mit dem Audio-Satz
   gerechnet, im Zweifel zu hoch); Gateway nur ueber einen Kandidaten.
6. Tests: `test:telegram-sprachantwort` um Anfrageaufbau, Antwortauswertung
   und Wortlautpruefung erweitern (ohne Netz); danach Echtlauf Ende-zu-Ende
   ueber Telegram.
7. Doku und Karten: dieser Plan, `docs/AZURE_OPENAI.md` (Deployment-Name),
   `docs/PLAN_CHATGPT_ABO_UEBERALL.md` (Modellname in der Tabelle), Karte
   `telegram/telegram-sprachantwort.md` pruefen (nennt kein Modell).

Grenzen bleiben: hoechstens 3.800 Zeichen, Stimme nur mit OpenAI-Zugang,
Rueckfragen als Text. Der Sprachmodus selbst ist nicht betroffen.

### Offene Entscheidungen

1. Weg B wie empfohlen, oder gleich Weg A (guenstiger je Antwort, Stimme
   sicher `marin`, dafuer deutlich mehr Umbau und kein Azure)?
2. Okay fuer den Echtlauf, und ueber welchen OpenAI-Zugang er laufen soll.
3. Falls `marin` bei B nicht geht: andere Stimme annehmen oder deshalb A?
4. Bei abweichendem Wortlaut: Textantwort mit Hinweis (Vorschlag) oder die
   Sprachnachricht trotzdem schicken?

## Entscheidung und Umsetzung 2026-12-04: Weg A (Realtime)

Joyce hat sich fuer Weg A entschieden (guenstiger je Antwort, Stimme sicher
`marin`). Gebaut am 2026-12-04, noch ohne Echtlauf gegen OpenAI.

- `main/telegram/vorlesen.ts` (ohne Electron): praegt ueber
  `<Basis>/realtime/client_secrets` einen kurzlebigen Client-Schluessel
  (eigener Schluessel direkt, Organisation ueber den Gateway-Proxy, wie der
  Realtime-Rueckfall des Sprachmodus) und oeffnet damit
  `wss://api.openai.com/v1/realtime?model=gpt-realtime-2.1-mini`. Ablauf:
  `session.created` → `session.update` (nur Ton, PCM 24 kHz, Sprecherkennung
  aus) → `session.updated` → `conversation.item.create` mit dem Text →
  `response.create` → Ton aus `response.output_audio.delta`, Mitschrift aus
  `response.output_audio_transcript.done`, Ende und Verbrauch aus
  `response.done`. Lehnt OpenAI das Mini beim Anlegen ab (HTTP 400/404),
  einmal `gpt-realtime-2.1`. Zeitgrenze zwei Minuten. Der WebSocket ist der
  eingebaute von Node/Electron (Kopfzeilen im zweiten Argument); keine neue
  Laufzeit-Abhaengigkeit.
- Wortlautpruefung (`wortlautTreue`, `wortlautPasst`): Anteil der Woerter des
  Textes, die in Reihenfolge in der Mitschrift vorkommen (Zahlen bleiben
  aussen vor, das Modell spricht sie aus). Unter 80 % Deckung oder Laenge
  ausserhalb 70–140 % → ein zweiter Versuch, danach Textantwort mit dem
  bisherigen Hinweis. Ohne Mitschrift gibt es kein Urteil und die Antwort
  wird verschickt.
- `main/telegram/ogg-opus.ts` (ohne Abhaengigkeiten): OGG-Behaelter nach
  RFC 3533 / RFC 7845 und das Kodier-Skript fuer das versteckte Fenster.
  `main/telegram/audio.ts`: `pcmNachOggOpus` — auf dem Desktop kodiert
  Chromium (WebCodecs, Opus 32 kbit/s, 20-ms-Rahmen), auf dem Server ffmpeg.
  WebCodecs gibt es nur in sicherem Kontext; das Fenster laedt deshalb eine
  leere lokale Datei (`userData/hilfsseiten/leer.html`) statt einer
  `data:`-Seite.
- `main/telegram/sprachantwort.ts`: `sprachantwortErzeugen(text, deps)`
  verbindet Vorlesen, Pruefung und Kodieren. `inbound.ts` und
  `core/bootstrap.ts`: Azure → keine Stimme (Text mit Hinweis), Verbrauch
  beim Organisationsschluessel an `POST /v1/llm-usage` (auch fuer einen
  verworfenen Versuch), gehashte Nutzerkennung als
  `OpenAI-Safety-Identifier`.
- Preise: `gpt-realtime-2.1-mini` steht schon in `REALTIME_PRICING` des
  Gateways; keine Gateway-Aenderung noetig.
- Geprueft ohne Netz: `npm run test:telegram-sprachantwort` (Ereignisfolge
  mit nachgestelltem Socket, Rueckfall auf das grosse Modell, Fehlerfaelle,
  Wortlautpruefung, OGG-Seiten samt Pruefsumme). In Electron 44.4.3
  nachgemessen: WebSocket im Hauptprozess schickt die `authorization`-
  Kopfzeile; WebCodecs fehlt auf der `data:`-Seite und ist auf der lokalen
  Datei da; ein Probeton laeuft durch Kodierer und Behaelter und kommt aus
  ffmpeg mit gleicher Laenge zurueck (Korrelation 0,99).

### Echtlauf 2026-12-04 (`scripts/probe-sprachantwort.mjs`, eigener Schluessel)

Drei Probetexte (kurze Antwort; Zahlen, Datum und Firmenname; Text mit zwei
Fragen) liefen fehlerfrei durch:

- Der WebSocket nimmt den kurzlebigen Client-Schluessel an; `gpt-realtime-2.1-mini`
  wird angenommen, das grosse Modell war nicht noetig.
- Alle drei Texte wurden Wort fuer Wort gesprochen (Deckung 1,00, Laenge
  1,00); die Fragen im Text wurden vorgelesen, nicht beantwortet. Gegenprobe:
  Die drei Dateien lokal mit Whisper zurueckgeschrieben ergeben denselben
  Wortlaut, die Mitschrift des Modells stimmt also mit dem Ton ueberein.
- Dauer bis zur fertigen Antwort 3 bis 4 Sekunden (4 s, 15 s und 8 s Ton).
- Verbrauch: 20 Audio-Token je Sekunde Ton (81 / 302 / 152), dazu 75 bis 110
  Text-Token Ausgabe und 144 bis 178 Text-Token Eingabe. Das sind rund
  0,65 Cent fuer 15 Sekunden, also etwa 2,5 Cent je Minute; die Schaetzung
  aus dem Vergleich stimmt.

### Ende-zu-Ende ueber Telegram 2026-12-04 (Dev-Build gegen Produktion)

Sauberer Stand (v0.1.1001 plus nur dieser Umbau und der Katalog-
Rundumschlag) per `lokal-starten.mjs`. Joyce schickte vom Handy eine Frage
mit "Gerne per Sprachnachricht"; die Antwort kam als Sprachnachricht an.
Im Protokoll: Unterhaltung `telegram-…` um 08:31 UTC, danach
`userData/…/hilfsseiten/leer.html` angelegt (der Fenster-Kodierer lief),
keine Warnung zu Stimme, Wortlaut, Kodierung oder Verbrauchsmeldung. Joyces
OpenAI laeuft ueber den Organisationsschluessel: Damit ist auch der Weg
Client-Schluessel ueber den Gateway-Proxy plus Verbrauchsmeldung an
`POST /v1/llm-usage` einmal durchlaufen.

Noch offen: ein langer Text nahe 3.800 Zeichen und der Server-Weg (ffmpeg im
Container); beide sind nur ohne Netz bzw. mit einem Probeton geprueft.
