// Weitere Entwurfsarten der Ansprache (docs/PLAN_KONTAKTSTRECKE.md, KS5/KS6/KS8): Notiz zur
// Kontaktanfrage, Kommentar-Antwort, Brief, Anrufleitfaden, Verlauf und der Block ```kopiertext.
// Beispieldaten sind erfunden (Muster/Beispiel), keine Kundendaten.
import assert from "node:assert/strict";
import L0 from "../src/main/agent/ansprache-logik.ts";
import K0 from "../src/shared/kopiertext.ts";
import T0 from "../src/main/agent/tools/ansprache.ts";
const L = L0.default ?? L0;
const K = K0.default ?? K0;
const T = T0.default ?? T0;
let fehler = 0;
const pruefe = async (name, fn) => { try { await fn(); console.log(`  ok   ${name}`); } catch (e) { fehler++; console.log(`  FEHL ${name}\n       ${e.message}`); } };

const heute = new Date(2026, 11, 12, 12);
const a = L.aufhaengerBilden({
  heute,
  empfaengerName: "Thomas Schwer",
  ereignisse: [{ art: "wechsel", person: "Jan Beispiel", rolleVorher: "Vertriebsingenieur Systeme", rolle: "Vertriebsleitung Systeme", zeitpunkt: "2026-11-01", zeitpunktArt: "laut_profil" }],
  meldungen: [],
  expansion: [],
  stellen: { anzahl: 4, titel: ["Servicetechniker", "Vertriebsingenieur Palettierer"] },
  fokus: [],
  finanzen: [{ jahr: 2024, umsatz: "41.500.000 EUR", mitarbeiter: 230 }, { jahr: 2023, umsatz: "36.000.000 EUR", mitarbeiter: 215 }],
  fluktuation: [],
  kunden: [],
  produkte: "Systemvertrieb für Palettierer und Mikromontage, Transportsysteme, Radmesstechnik",
  linkedin: [],
});

console.log("Arten");
await pruefe("art gewinnt, kanal linkedin bleibt die Nachricht", () => {
  assert.equal(L.entwurfsartVon(undefined, undefined), "mail");
  assert.equal(L.entwurfsartVon(undefined, "linkedin"), "linkedin_nachricht");
  assert.equal(L.entwurfsartVon("brief", "linkedin"), "brief");
  assert.equal(L.entwurfsartVon("unbekannt", "mail"), "mail");
  assert.equal(L.ART_KANAL.anruf, "telefon");
});
await pruefe("linkedin_nachricht prüft genau wie bisher kanal linkedin", () => {
  const t = "Hallo Herr Schwer,\nSie haben die Vertriebsleitung Systeme neu besetzt, und bei 230 Mitarbeitenden wächst die Vorarbeit im Vertrieb mit.\nWir nehmen Ihrem Team die Recherche zu Zielfirmen ab. Passt ein kurzer Austausch in der kommenden Woche?\nBeste Grüße\nKim Beispiel";
  assert.deepEqual(L.anspracheTextPruefen(t, a, { art: "linkedin_nachricht" }), L.anspracheTextPruefen(t, a, { kanal: "linkedin" }));
  assert.deepEqual(L.anspracheTextPruefen(t, a, { art: "mail" }), L.anspracheTextPruefen(t, a, { kanal: "mail" }));
  const lang = L.anspracheTextPruefen(`${t}\n${t}\n${t}`, a, { art: "linkedin_nachricht" });
  assert.ok(lang.maengel.some((m) => m.startsWith("Zu lang") && m.includes("110")), JSON.stringify(lang.maengel));
});

console.log("Notiz zur Kontaktanfrage");
const MAX = L.LINKEDIN_VERNETZUNG_MAX_ZEICHEN;
const notizBasis = "Guten Tag Herr Schwer, die neue Vertriebsleitung Systeme bei Ihnen ist mir aufgefallen. Ich beschäftige mich mit der Vorarbeit im technischen Vertrieb und würde mich gern mit Ihnen vernetzen.";
const aufLaenge = (n) => (notizBasis + " " + "x".repeat(n)).slice(0, n - 1) + ".";
await pruefe("Grenze ist eine benannte Konstante mit 300 Zeichen", () => assert.equal(MAX, 300));
await pruefe("genau 300 Zeichen besteht, 301 fällt hart durch", () => {
  const genau = aufLaenge(MAX);
  assert.equal(genau.length, MAX);
  const r = L.anspracheTextPruefen(genau, a, { art: "linkedin_vernetzung", empfaengerName: "Thomas Schwer" });
  assert.equal(r.bestanden, true, JSON.stringify(r.maengel));
  assert.equal(r.zeichen, MAX);
  const drueber = L.anspracheTextPruefen(aufLaenge(MAX + 1), a, { art: "linkedin_vernetzung" });
  assert.equal(drueber.bestanden, false);
  assert.equal(drueber.zeichen, MAX + 1);
  assert.ok(drueber.maengel.some((m) => m.startsWith("Zu lang: 301 Zeichen, höchstens 300")), JSON.stringify(drueber.maengel));
});
await pruefe("gezählt wird der ganze Text samt Anrede und Umbrüchen, wie die Karte zählt", () => {
  for (const t of ["Hallo\r\nFrau Muster, kurz und gut.", "  Rand weg  ", "Mit Emoji 👍 zählt doppelt", notizBasis]) {
    assert.equal(L.zeichenZahl(t), K.kopiertextZeichen(t), t);
  }
  assert.equal(L.zeichenZahl("a\r\nb"), 3);
  assert.equal(L.zeichenZahl("👍"), 2);
});
await pruefe("ohne konkreten Bezug fällt die Notiz durch; der Anlass des Nutzers zählt als Bezug", () => {
  const leer = "Guten Tag Herr Schwer, ich würde mich gern mit Ihnen vernetzen und freue mich auf den Austausch.";
  const r = L.anspracheTextPruefen(leer, a, { art: "linkedin_vernetzung" });
  assert.ok(r.maengel.some((m) => m.startsWith("Kein konkreter Bezug")), JSON.stringify(r.maengel));
  const mitAnlass = "Guten Tag Herr Schwer, Ihr Vortrag auf der Fachtagung Intralogistik hat mich beschäftigt. Ich würde mich gern mit Ihnen vernetzen.";
  const r2 = L.anspracheTextPruefen(mitAnlass, a, { art: "linkedin_vernetzung", bezug: ["Vortrag auf der Fachtagung Intralogistik"] });
  assert.equal(r2.bestanden, true, JSON.stringify(r2.maengel));
});
await pruefe("Werbung und Links sind in der Notiz ein Mangel, Fachwörter nicht", () => {
  const werbung = L.anspracheTextPruefen(`${notizBasis} Unsere Lösung gibt es jetzt kostenlos zum Testen.`, a, { art: "linkedin_vernetzung" });
  assert.ok(werbung.maengel.some((m) => m.startsWith("Klingt nach Werbung") && m.includes("kostenlos") && m.includes("unsere lösung")), JSON.stringify(werbung.maengel));
  const link = L.anspracheTextPruefen(`${notizBasis} Mehr unter https://beispiel.example`, a, { art: "linkedin_vernetzung" });
  assert.ok(link.maengel.some((m) => m.startsWith("Kein Link")), JSON.stringify(link.maengel));
  const fach = L.anspracheTextPruefen("Guten Tag Herr Schwer, Ihr Beitrag zur Demografie im Vertrieb und zur neuen Vertriebsleitung Systeme hat mich angesprochen. Ich würde mich gern vernetzen.", a, { art: "linkedin_vernetzung" });
  assert.equal(fach.bestanden, true, JSON.stringify(fach.maengel));
});

console.log("Antwort auf einen Kommentar");
const kommentar = "Bei uns scheitert die Angebotserstellung oft an fehlenden Stammdaten, nicht am Werkzeug.";
const beitrag = "Warum Angebote im Maschinenbau drei Wochen dauern und was Konfiguratoren daran ändern.";
await pruefe("kurze fachliche Antwort mit Bezug auf den Kommentar besteht", () => {
  const t = "Das deckt sich mit meiner Erfahrung: Ohne saubere Stammdaten rechnet auch der beste Konfigurator falsch. Woran hängt es bei Ihnen eher, an der Pflege oder an den Zuständigkeiten?";
  const r = L.anspracheTextPruefen(t, a, { art: "linkedin_kommentar", bezug: [kommentar, beitrag] });
  assert.equal(r.bestanden, true, JSON.stringify(r.maengel));
  assert.ok(r.woerter <= L.KOMMENTAR_WOERTER.max);
});
await pruefe("zu lang, ohne Bezug oder als Verkaufstext fällt die Antwort durch", () => {
  const lang = L.anspracheTextPruefen(("Stammdaten sind wichtig und oft unterschätzt. ").repeat(14), a, { art: "linkedin_kommentar", bezug: [kommentar] });
  assert.ok(lang.maengel.some((m) => m.startsWith("Zu lang") && m.includes("höchstens 60")), JSON.stringify(lang.maengel));
  const ohne = L.anspracheTextPruefen("Spannender Punkt, das sehe ich ganz ähnlich. Danke fürs Teilen!", a, { art: "linkedin_kommentar", bezug: [kommentar, beitrag] });
  assert.ok(ohne.maengel.some((m) => m.includes("greift den Kommentar nicht auf")), JSON.stringify(ohne.maengel));
  const verkauf = L.anspracheTextPruefen("Stammdaten sind genau unser Thema. Wir bieten dafür eine Plattform, gern zeige ich Ihnen eine Demo.", a, { art: "linkedin_kommentar", bezug: [kommentar] });
  assert.ok(verkauf.maengel.some((m) => m.startsWith("Klingt nach Werbung")), JSON.stringify(verkauf.maengel));
});

console.log("Verlauf");
const aktivitaeten = [
  { kanal: "telefon", ereignis: "ergebnis", ergebnis: "nicht_erreicht", zeitpunkt: "2026-12-10T09:15:00" },
  { kanal: "mail", ereignis: "entwurf", zeitpunkt: "2026-11-30T08:00:00" },
  { kanal: "mail", ereignis: "gesendet", zeitpunkt: "2026-12-01T10:00:00" },
  { kanal: "linkedin", ereignis: "angefragt", zeitpunkt: "2026-12-03" },
  { kanal: "mail", ereignis: "antwort", klasse: "spaeter", zeitpunkt: "2026-12-04T16:30:00", notiz: "Nach der Messe wieder melden" },
  { kanal: "brief", ereignis: "zugestellt", zeitpunkt: "2026-12-08T12:00:00" },
];
await pruefe("zeitlich geordnet mit Kanal, Ereignis, Datum, Antwortklasse und Ergebnis", () => {
  const v = L.verlaufZusammenfassen(aktivitaeten, { heute });
  assert.deepEqual(v.zeilen, [
    "01.12.2026 · Mail · gesendet",
    "03.12.2026 · LinkedIn · Kontaktanfrage gesendet",
    "04.12.2026 · Mail · Antwort: später – Nach der Messe wieder melden",
    "08.12.2026 · Brief · zugestellt",
    "10.12.2026 · Telefon · Anruf: nicht erreicht",
  ]);
  assert.equal(v.kontakte, 5, "der Entwurf ist kein Kontakt");
  assert.deepEqual(v.kanaele.sort(), ["brief", "linkedin", "mail", "telefon"]);
  assert.equal(v.letzterKontakt, "10.12.2026 · Telefon · Anruf: nicht erreicht (vor 2 Tagen)");
  assert.equal(v.achtung, null);
});
await pruefe("Angaben des Aufrufers: deutsches Datum, freier Text, Doppeltes nur einmal", () => {
  const v = L.verlaufZusammenfassen([...aktivitaeten, { kanal: "mail", ereignis: "gesendet", zeitpunkt: "01.12.2026" }, { kanal: "telefon", ereignis: "ergebnis", ergebnis: "erreicht", zeitpunkt: "11.12." }, { notiz: "Auf der Messe kurz gesprochen" }], { heute });
  assert.equal(v.zeilen.filter((z) => z === "01.12.2026 · Mail · gesendet").length, 1);
  assert.equal(v.zeilen[5], "11.12.2026 · Telefon · Anruf: erreicht");
  assert.equal(v.zeilen[6], "ohne Datum – Auf der Messe kurz gesprochen");
  assert.ok(v.letzterKontakt.startsWith("11.12.2026") && v.letzterKontakt.endsWith("(gestern)"), v.letzterKontakt);
});
await pruefe("nur die jüngsten Einträge, ältere werden gezählt", () => {
  const viele = Array.from({ length: 20 }, (_, i) => ({ kanal: "mail", ereignis: "gesendet", zeitpunkt: `2026-11-${String(i + 1).padStart(2, "0")}` }));
  const v = L.verlaufZusammenfassen(viele, { heute });
  assert.equal(v.zeilen.length, L.VERLAUF_MAX_ZEILEN);
  assert.equal(v.ausgelassen, 20 - L.VERLAUF_MAX_ZEILEN);
  assert.equal(v.zeilen.at(-1), "20.11.2026 · Mail · gesendet");
});
await pruefe("Widerspruch, Absage, beendet und pausiert setzen achtung; Stand der Strecke in Klartext", () => {
  const w = L.verlaufZusammenfassen([...aktivitaeten, { kanal: "mail", ereignis: "antwort", klasse: "widerspruch", zeitpunkt: "2026-12-11" }], { heute, stand: { status: "gestoppt", stoppGrund: "Widerspruch" } });
  assert.ok(w.achtung.startsWith("Widerspruch am 11.12.2026 (Mail)"), w.achtung);
  assert.equal(w.stand, "Kontaktstrecke: beendet (Grund: Widerspruch)");
  const ab = L.verlaufZusammenfassen([{ kanal: "telefon", ereignis: "ergebnis", ergebnis: "kein_interesse", zeitpunkt: "2026-12-09" }], { heute });
  assert.ok(ab.achtung.startsWith("Absage am 09.12.2026"), ab.achtung);
  const p = L.verlaufZusammenfassen(aktivitaeten, { heute, stand: { status: "pausiert", pausiertBis: "2027-01-10", personName: "Anna Muster" } });
  assert.ok(p.achtung.startsWith("Pausiert bis 10.01.2027"), p.achtung);
  assert.equal(p.stand, "Kontaktstrecke: pausiert bis 10.01.2027, Ansprechpartner Anna Muster");
  const leer = L.verlaufZusammenfassen([], { heute });
  assert.deepEqual([leer.zeilen.length, leer.kontakte, leer.letzterKontakt, leer.stand, leer.achtung], [0, 0, null, null, null]);
});

console.log("Brief");
const brief = {
  betreff: "Ihre neue Vertriebsleitung Systeme und 41,5 Mio. EUR Umsatz",
  anrede: "Sehr geehrter Herr Schwer,",
  absaetze: [
    "Sie haben die Vertriebsleitung Systeme zum 1. November neu besetzt, und Ihr Haus ist 2024 auf 41,5 Mio. EUR Umsatz gewachsen. Beides zusammen ist ein guter Moment, die Vorarbeit im Vertrieb neu zu ordnen.",
    "Mit 230 Mitarbeitenden und Produktbereichen von Palettierer bis Radmesstechnik verbringen Ihre Vertriebsingenieure viel Zeit mit Recherche statt mit Kunden. Bei einem Wachstum von 15 % zum Vorjahr wächst dieser Aufwand mit.",
    "Wir nehmen Ihrem Team diese Vorarbeit ab: passende Zielfirmen, Entscheider und aktuelle Anlässe, fertig für das Gespräch.",
    "Gern zeige ich Ihnen das an einem Ihrer Zielkunden aus dem Systemgeschäft. Ich rufe Sie dazu in der kommenden Woche an.",
  ],
  grussformel: "Mit freundlichen Grüßen\nKim Beispiel",
};
await pruefe("Brief mit Struktur, persönlicher Anrede und belegten Zahlen besteht", () => {
  const r = L.briefPruefen(brief, a, { empfaengerName: "Thomas Schwer" });
  assert.equal(r.bestanden, true, JSON.stringify(r.maengel));
  assert.ok(r.genutzteAufhaenger.length >= 2);
  assert.ok(r.zeilenGeschaetzt <= L.BRIEF.zeilenMax);
  assert.ok(!r.hinweise.some((h) => h.startsWith("Zahlen, die nicht")), JSON.stringify(r.hinweise));
});
await pruefe("Ausgabe ist strukturiert: Betreff, Anrede, Absätze, Grußformel (Name getrennt)", () => {
  const r = L.briefPruefen(JSON.stringify(brief), a, { empfaengerName: "Thomas Schwer" });
  assert.deepEqual(Object.keys(r.brief), ["betreff", "anrede", "absaetze", "grussformel", "unterzeichner"]);
  assert.equal(r.brief.absaetze.length, 4);
  assert.equal(r.brief.grussformel, "Mit freundlichen Grüßen");
  assert.equal(r.brief.unterzeichner, "Kim Beispiel");
  const teile = r.text.split("\n\n");
  assert.equal(teile[0], `Betreff: ${brief.betreff}`);
  assert.equal(teile[1], brief.anrede);
  assert.equal(teile.at(-1), "Mit freundlichen Grüßen\nKim Beispiel");
  // Absätze als ein Text mit Leerzeilen werden getrennt.
  assert.equal(L.briefLesen({ ...brief, absaetze: brief.absaetze.join("\n\n") }).absaetze.length, 4);
});
await pruefe("fehlende Teile, unpersönliche Anrede und Formatierung sind Mängel", () => {
  const ohne = L.briefPruefen({ absaetze: [brief.absaetze[0]] }, a, {});
  assert.ok(ohne.maengel.some((m) => m.startsWith("Dem Brief fehlt: Betreff, Anrede, mindestens 2 Absätze, Grußformel")), JSON.stringify(ohne.maengel));
  const unpers = L.briefPruefen({ ...brief, anrede: "Sehr geehrte Damen und Herren," }, a, { empfaengerName: "Thomas Schwer" });
  assert.ok(unpers.maengel.some((m) => m.startsWith("Die Anrede ist nicht persönlich")), JSON.stringify(unpers.maengel));
  const fett = L.briefPruefen({ ...brief, absaetze: [brief.absaetze[0], "- **Punkt eins** zur Vertriebsleitung\n- Punkt zwei"] }, a, { empfaengerName: "Thomas Schwer" });
  assert.ok(fett.maengel.some((m) => m.includes("ohne Formatierungszeichen")), JSON.stringify(fett.maengel));
  const alsText = L.anspracheTextPruefen(L.briefAlsText(L.briefLesen(brief)), a, { art: "brief" });
  assert.ok(alsText.maengel.some((m) => m.includes("als Struktur geprüft") && m.includes("absaetze")), JSON.stringify(alsText.maengel));
});
await pruefe("zu lang für eine A4-Seite mit Briefkopf fällt durch", () => {
  const lang = { ...brief, absaetze: [...brief.absaetze, ...brief.absaetze, ...brief.absaetze] };
  const r = L.briefPruefen(lang, a, { empfaengerName: "Thomas Schwer" });
  assert.ok(r.zeilenGeschaetzt > L.BRIEF.zeilenMax);
  assert.ok(r.maengel.some((m) => m.startsWith("Zu lang für eine Seite")), JSON.stringify(r.maengel));
  // Schätzung: Zeilen je Absatz aufgerundet, plus eine Leerzeile zwischen den Absätzen.
  assert.equal(L.briefZeilen(["x".repeat(78), "x".repeat(79)]), 1 + 2 + 1);
});
await pruefe("Zahlen außerhalb der Vorbereitung werden genannt, Terminangaben nicht", () => {
  const erfunden = { ...brief, absaetze: [brief.absaetze[0], "Firmen Ihrer Größe sparen damit 37 % der Vorarbeit, das zeigen 120 Projekte. Dafür reichen 20 Minuten.", brief.absaetze[3]] };
  const r = L.briefPruefen(erfunden, a, { empfaengerName: "Thomas Schwer" });
  const h = r.hinweise.find((x) => x.startsWith("Zahlen, die nicht"));
  assert.ok(h && h.includes("37") && h.includes("120") && !h.includes("20,") && !/\b20\b/.test(h.split(":")[1]), JSON.stringify(r.hinweise));
  assert.deepEqual(L.unbelegteZahlen("41,5 Mio. EUR, 41.500.000 EUR, 30-minütig, 14 Tage, 99", ["41,5 Mio. EUR und 41.500.000 EUR"]), ["99"]);
});
await pruefe("mit Verlauf darf der erste Absatz an den letzten Kontakt anknüpfen", () => {
  const v = L.verlaufZusammenfassen(aktivitaeten, { heute });
  const anknuepfen = { ...brief, absaetze: ["vor einigen Tagen habe ich Ihnen geschrieben und Sie telefonisch nicht erreicht; deshalb heute auf diesem Weg.", ...brief.absaetze.slice(1)] };
  assert.equal(L.briefPruefen(anknuepfen, a, { empfaengerName: "Thomas Schwer", verlauf: v }).bestanden, true);
  const beliebig = { ...brief, absaetze: ["wir sind ein Unternehmen mit langer Erfahrung und stellen uns Ihnen heute vor.", ...brief.absaetze.slice(1)] };
  const r = L.briefPruefen(beliebig, a, { empfaengerName: "Thomas Schwer", verlauf: v });
  assert.ok(r.maengel.some((m) => m.startsWith("Der erste Absatz hat keinen konkreten Bezug zur Firma oder zum bisherigen Kontakt")), JSON.stringify(r.maengel));
});

console.log("Anrufleitfaden");
const anruf = {
  einstieg: "Guten Tag Herr Schwer, mein Name ist Kim Beispiel von der Beispiel GmbH. Ich hatte Ihnen Anfang Dezember einen Brief geschickt, es ging um Ihre offenen Stellen für Servicetechniker.",
  fragen: ["Wie besetzen Sie die Stellen für Servicetechniker bisher?", "Was kostet es Sie, wenn eine Stelle drei Monate offen bleibt?"],
  nutzen: "Wir verkürzen die Suche nach Servicetechnikern, damit Ihre 230 Mitarbeitenden keine Lücken auffangen müssen.",
  einwaende: [
    { einwand: "Kein Bedarf", antwort: "Verstehe ich; darf ich fragen, wie lange die Stellen schon offen sind?" },
    { einwand: "Keine Zeit", antwort: "Dann schlage ich 15 Minuten in der kommenden Woche vor." },
  ],
  ziel: "Termin für ein Gespräch von 20 Minuten in der kommenden Woche",
  mailbox: "Guten Tag Herr Schwer, Kim Beispiel von der Beispiel GmbH. Ich melde mich wegen meines Briefs zu Ihren offenen Stellen im Service und versuche es morgen Vormittag noch einmal.",
};
const verlauf = L.verlaufZusammenfassen(aktivitaeten, { heute });
await pruefe("Leitfaden mit Bezug auf bisherige Kontakte besteht; die Vorstellung am Telefon ist keine Floskel", () => {
  const r = L.anrufPruefen(anruf, a, { empfaengerName: "Thomas Schwer", verlauf });
  assert.equal(r.bestanden, true, JSON.stringify(r.maengel));
  assert.deepEqual(Object.keys(r.anruf), ["einstieg", "fragen", "nutzen", "einwaende", "ziel", "mailbox"]);
});
await pruefe("Ausgabe in Stichpunkten: sechs Teile, jede Zeile Überschrift oder Punkt", () => {
  const r = L.anrufPruefen(anruf, a, { verlauf });
  const teile = r.text.split("\n\n");
  assert.deepEqual(teile.map((t) => t.split("\n")[0]), ["Einstieg", "Fragen", "Nutzen", "Einwände", "Ziel", "Mailbox"]);
  for (const t of teile) for (const z of t.split("\n").slice(1)) assert.ok(z.startsWith("- "), z);
  assert.ok(r.text.includes("- „Kein Bedarf“ → Verstehe ich"));
  assert.equal(teile[1].split("\n").length, 3, "zwei Fragen");
});
await pruefe("ohne Bezug auf den Verlauf fällt der Einstieg durch; ohne Verlauf zählt der Anlass", () => {
  const kalt = { ...anruf, einstieg: "Guten Tag Herr Schwer, Kim Beispiel von der Beispiel GmbH. Es geht um Ihre offenen Stellen für Servicetechniker." };
  const r = L.anrufPruefen(kalt, a, { verlauf });
  assert.ok(r.maengel.some((m) => m.startsWith("Der Einstieg nimmt keinen Bezug auf die bisherigen Kontakte (zuletzt: 10.12.2026 · Telefon")), JSON.stringify(r.maengel));
  assert.equal(L.anrufPruefen(kalt, a, {}).bestanden, true, "ohne Verlauf reicht der Anlass");
  const leer = { ...anruf, einstieg: "Guten Tag Herr Schwer, hier ist Kim Vogel, haben Sie kurz Zeit?" };
  assert.ok(L.anrufPruefen(leer, a, {}).maengel.some((m) => m.startsWith("Der Einstieg hat keinen konkreten Bezug zur Firma")));
});
await pruefe("Zahl der Fragen, Nutzen in einem Satz, Einwände mit Antwort", () => {
  const eine = L.anrufPruefen({ ...anruf, fragen: [anruf.fragen[0]] }, a, { verlauf });
  assert.ok(eine.maengel.some((m) => m === "Der Leitfaden braucht 2 bis 3 Fragen, es sind 1."), JSON.stringify(eine.maengel));
  const vier = L.anrufPruefen({ ...anruf, fragen: [...anruf.fragen, ...anruf.fragen] }, a, { verlauf });
  assert.ok(vier.maengel.some((m) => m.includes("es sind 4")));
  const zwei = L.anrufPruefen({ ...anruf, nutzen: `${anruf.nutzen} Außerdem sparen Sie Zeit.` }, a, { verlauf });
  assert.ok(zwei.maengel.some((m) => m.startsWith("Nutzen in EINEM Satz") && m.includes("2 Sätze")), JSON.stringify(zwei.maengel));
  const abk = L.anrufPruefen({ ...anruf, nutzen: "Bei 41,5 Mio. EUR Umsatz und 230 Mitarbeitenden verkürzen wir z. B. die Suche nach Servicetechnikern." }, a, { verlauf });
  assert.equal(abk.bestanden, true, JSON.stringify(abk.maengel));
  assert.equal(L.saetzeZahl("Am 1. November ging es los. Seitdem läuft es!"), 2);
  const ohneAntwort = L.anrufPruefen({ ...anruf, einwaende: [anruf.einwaende[0], { einwand: "Zu teuer" }] }, a, { verlauf });
  assert.ok(ohneAntwort.maengel.some((m) => m.startsWith("Mindestens 2 typische Einwände, jeder mit Antwort; vollständig sind 1")), JSON.stringify(ohneAntwort.maengel));
});
await pruefe("Fließtext, lange Mailbox und fehlende Teile sind Mängel; Einwände als Zeilen werden gelesen", () => {
  const roman = { ...anruf, einstieg: `${anruf.einstieg} ${"Und dann wollte ich noch ausführlich erzählen, was wir alles machen. ".repeat(5)}` };
  assert.ok(L.anrufPruefen(roman, a, { verlauf }).maengel.some((m) => m.startsWith("Stichpunkte statt Fließtext: kürzen bei Einstieg")));
  const mb = L.anrufPruefen({ ...anruf, mailbox: `${anruf.mailbox} ${anruf.mailbox} ${anruf.mailbox}` }, a, { verlauf });
  assert.ok(mb.maengel.some((m) => m.startsWith("Mailbox-Text zu lang")), JSON.stringify(mb.maengel));
  const ohne = L.anrufPruefen({ einstieg: anruf.einstieg, fragen: anruf.fragen }, a, { verlauf });
  assert.ok(ohne.maengel.some((m) => m.startsWith("Dem Leitfaden fehlt: Nutzen, Ziel, Mailbox-Text")), JSON.stringify(ohne.maengel));
  const zeilen = L.anrufLesen({ ...anruf, fragen: "- Erste Frage?\n- Zweite Frage?", einwaende: ["„Kein Bedarf“ → Wie lange sind die Stellen offen?", "Keine Zeit: Dann 15 Minuten nächste Woche."] });
  assert.deepEqual(zeilen.fragen, ["Erste Frage?", "Zweite Frage?"]);
  assert.deepEqual(zeilen.einwaende, [{ einwand: "Kein Bedarf", antwort: "Wie lange sind die Stellen offen?" }, { einwand: "Keine Zeit", antwort: "Dann 15 Minuten nächste Woche." }]);
});

console.log("Block kopiertext");
const lesen = (raw) => { const r = K.kopiertextLesen(raw); assert.ok("kopiertext" in r, JSON.stringify(r)); return r.kopiertext; };
await pruefe("Kopfzeile mit Titel, Kanal, Link und Grenze; danach der Text unverändert", () => {
  const k = lesen('{"titel": "Notiz zur Kontaktanfrage", "kanal": "linkedin", "link": "https://www.linkedin.com/in/anna-muster", "maxZeichen": 300}\nGuten Tag Frau Muster,\n\nIhr Beitrag zu „Stammdaten“ {kein Kopf} hat mich beschäftigt.\n');
  assert.deepEqual(k, { titel: "Notiz zur Kontaktanfrage", kanal: "linkedin", link: "https://www.linkedin.com/in/anna-muster", maxZeichen: 300, text: "Guten Tag Frau Muster,\n\nIhr Beitrag zu „Stammdaten“ {kein Kopf} hat mich beschäftigt." });
});
await pruefe("ohne Kopfzeile ist alles Text", () => {
  const k = lesen("Einstieg\n- Guten Tag …\n\nFragen\n- Erste Frage?");
  assert.deepEqual([k.titel, k.kanal, k.link, k.maxZeichen], [null, null, null, null]);
  assert.ok(k.text.startsWith("Einstieg\n- Guten Tag"));
  assert.equal(K.kopiertextTitel(k), "Text zum Kopieren");
  assert.equal(lesen("{Vorname}, danke für den Hinweis.").text, "{Vorname}, danke für den Hinweis.", "Klammer im Satz ist kein Kopf");
});
await pruefe("geduldet: Kopf über mehrere Zeilen, Leerzeile, Zeilenenden von Windows, Form wie mail-entwurf", () => {
  const mehr = lesen('{\n  "titel": "Antwort auf den Kommentar",\n  "kanal": "LinkedIn"\n}\r\n\r\nGuter Punkt.\r\nZweite Zeile.');
  assert.deepEqual([mehr.titel, mehr.kanal, mehr.text], ["Antwort auf den Kommentar", "linkedin", "Guter Punkt.\nZweite Zeile."]);
  const json = lesen('{"titel": "Leitfaden", "kanal": "anruf", "text": "Einstieg\n- Punkt mit \\"Zitat\\""}');
  assert.deepEqual([json.kanal, json.text], ["telefon", 'Einstieg\n- Punkt mit "Zitat"']);
  assert.equal(K.kopiertextTitel({ titel: null, kanal: "telefon" }), "Leitfaden für den Anruf");
});
await pruefe("eingerückter Block: Einrückung wird nicht mitkopiert, der Zaun schließt trotzdem", () => {
  const antwort = 'Vorschlag:\n  ```kopiertext\n  {"kanal": "linkedin"}\n  Guten Tag Frau Muster,\n\n  danke für den Hinweis.\n  ```\nDanach.';
  const m = [...antwort.matchAll(new RegExp(K.KOPIERTEXT_FENCE_RE.source, "g"))];
  assert.equal(m.length, 1);
  const k = lesen(m[0][1]);
  assert.deepEqual([k.kanal, k.text], ["linkedin", "Guten Tag Frau Muster,\n\ndanke für den Hinweis."]);
  // Eigene Einrückung einzelner Zeilen (Stichpunkte) bleibt erhalten.
  assert.equal(lesen("Einstieg\n  - eingerückt\n- nicht").text, "Einstieg\n  - eingerückt\n- nicht");
});
await pruefe("kaputte Kopfzeile wird verworfen statt mitkopiert; fremde Linkarten fallen weg", () => {
  assert.equal(lesen('{"titel": "Notiz", kanal: linkedin}\nNur der Text.').text, "Nur der Text.");
  assert.equal(lesen('{"link": "javascript:alert(1)", "maxZeichen": "viele", "titel": 7}\nText.').link, null);
  const k = lesen('{"link": "file:///etc/passwd", "maxZeichen": "300"}\nText.');
  assert.deepEqual([k.link, k.maxZeichen], [null, 300]);
  assert.ok("fehler" in K.kopiertextLesen('{"titel": "leer"}'));
  assert.ok("fehler" in K.kopiertextLesen("   \n"));
});
await pruefe("Link führt zum Profil, zum Beitrag oder irgendwohin", () => {
  assert.equal(K.kopiertextLinkArt("https://www.linkedin.com/in/anna-muster/"), "profil");
  assert.equal(K.kopiertextLinkArt("https://de.linkedin.com/company/muster-gmbh"), "profil");
  assert.equal(K.kopiertextLinkArt("https://www.linkedin.com/posts/max-beispiel_stammdaten-activity-123"), "beitrag");
  assert.equal(K.kopiertextLinkArt("https://www.linkedin.com/feed/update/urn:li:activity:123/"), "beitrag");
  assert.equal(K.kopiertextLinkArt("https://linkedin.com.boese.example/in/x"), "link");
  assert.equal(K.KOPIERTEXT_LINK_TEXT.beitrag, "Beitrag öffnen");
});
await pruefe("Block bauen und wieder lesen; Ersetzen für Kanäle ohne Karte", () => {
  const block = K.kopiertextBlock({ titel: "Leitfaden für den Anruf bei Thomas Schwer", kanal: "telefon", text: L.anrufAlsText(L.anrufLesen(anruf)) });
  const antwort = `Hier ist der Leitfaden:\n\n${block}\n\nSag mir danach, wie es lief.`;
  const m = [...antwort.matchAll(new RegExp(K.KOPIERTEXT_FENCE_RE.source, "g"))];
  assert.equal(m.length, 1);
  const k = lesen(m[0][1]);
  assert.deepEqual([k.titel, k.kanal, k.link], ["Leitfaden für den Anruf bei Thomas Schwer", "telefon", null]);
  assert.equal(k.text, L.anrufAlsText(L.anrufLesen(anruf)));
  assert.ok(K.KOPIERTEXT_OPEN_RE.test("Text\n```kopiertext\n{\"kanal\""), "offener Zaun beim Schreiben");
  const text = K.kopiertexteErsetzen(antwort, (x) => (x ? K.kopiertextAlsText(x) : "?"));
  assert.ok(!text.includes("```") && text.includes("Leitfaden für den Anruf bei Thomas Schwer\n\nEinstieg\n- Guten Tag"), text);
  const mitLink = K.kopiertextAlsText(lesen('{"kanal":"linkedin","link":"https://www.linkedin.com/in/anna-muster"}\nHallo.'));
  assert.equal(mitLink, "Text für LinkedIn\n\nHallo.\n\nProfil: https://www.linkedin.com/in/anna-muster");
});

console.log("Werkzeuge");
const firma = {
  name: "Muster Maschinenbau GmbH",
  location: "Stuttgart",
  bereiche: {
    profil: { profile: "Systemvertrieb für Palettierer und Mikromontage, Transportsysteme, Radmesstechnik" },
    kontakte: { personen: [
      { personId: "p1", name: "Thomas Schwer", rolle: "Vertriebsleiter", linkedin: "https://www.linkedin.com/in/thomas-schwer" },
      { personId: "p2", name: "Anna Muster", rolle: "Leiterin Einkauf", linkedin: "kein-link" },
    ] },
    publikationen: { items: [{ jahr: 2024, umsatz: "41.500.000 EUR", mitarbeiter: 230 }, { jahr: 2023, umsatz: "36.000.000 EUR", mitarbeiter: 215 }] },
    stellen: { anzahl: 4, stellen: [{ titel: "Servicetechniker" }] },
  },
};
const ctx = { signal: new AbortController().signal, log() {}, ui: {} };
const werkzeuge = (gateway) => {
  const aufrufe = [];
  const [vorbereiten, pruefen] = T.buildAnspracheTools({
    rufe: async (name) => (name === "company_get" ? firma : name === "firmen_ereignisse" ? { ereignisse: [] } : name === "alerts_list" ? { items: [] } : {}),
    icp: () => ({ angebot: "Personalsuche für technische Berufe", nutzen: "Stellen schneller besetzen", kundenBeispiele: [] }),
    profil: () => null,
    stil: () => [],
    ...(gateway ? { gateway: { request: async (pfad, o) => { aufrufe.push(pfad); return gateway(pfad, o); } } } : {}),
  });
  const rufe = async (w, args) => w.run(w.parseArgs(args), ctx);
  return { vorbereiten: (x) => rufe(vorbereiten, x), pruefen: (x) => rufe(pruefen, x), roh: { vorbereiten, pruefen }, aufrufe };
};
await pruefe("bisheriges Verhalten: kanal mail und linkedin, kein Verlauf ohne Gateway", async () => {
  const w = werkzeuge(null);
  const m = await w.vorbereiten({ companyId: "C1", empfaenger: "Herr Schwer" });
  assert.deepEqual([m.regeln.kanal, m.regeln.art, m.regeln.laengeWoerter], ["mail", "mail", "60–200"]);
  assert.ok(!("verlauf" in m) && !("achtung" in m) && !("kopiertextKopf" in m.regeln));
  const l = await w.vorbereiten({ companyId: "C1", empfaenger: "Herr Schwer", kanal: "linkedin" });
  assert.deepEqual([l.regeln.kanal, l.regeln.art, l.regeln.laengeWoerter], ["linkedin", "linkedin_nachricht", "25–110"]);
  assert.deepEqual(JSON.parse(l.regeln.kopiertextKopf), { titel: "Nachricht auf LinkedIn", kanal: "linkedin", link: "https://www.linkedin.com/in/thomas-schwer" });
  assert.throws(() => w.roh.pruefen.parseArgs({ companyId: "C1" }), /text fehlt/);
});
await pruefe("Verlauf kommt vom Gateway (Pfad je Firma) und vom Aufrufer, zeitlich geordnet", async () => {
  const w = werkzeuge(async () => ({ lead: { id: "L1", status: "aktiv", personId: "p2", personName: "Anna Muster", stand: {} }, aktivitaeten: [...aktivitaeten, { ereignis: "kaputt" }, "unsinn"] }));
  const r = await w.vorbereiten({ companyId: "DE/HRB 1", art: "anruf", verlauf: [{ zeitpunkt: "11.12.2026", kanal: "Telefon", ereignis: "ergebnis", ergebnis: "nicht_erreicht" }, "Auf der Messe kurz gesprochen"] });
  assert.deepEqual(w.aufrufe, ["/v1/kontaktstrecke/leads/firma/DE%2FHRB%201"]);
  assert.equal(r.verlauf.eintraege.length, 7);
  assert.equal(r.verlauf.eintraege[0], "01.12.2026 · Mail · gesendet");
  assert.equal(r.verlauf.eintraege[5], "11.12.2026 · Telefon · Anruf: nicht erreicht");
  assert.equal(r.verlauf.stand, "Kontaktstrecke: läuft, Ansprechpartner Anna Muster");
  assert.equal(r.empfaenger.name, "Anna Muster", "ohne Angabe gilt der Ansprechpartner der Strecke");
  assert.deepEqual([r.regeln.art, r.regeln.kanal, r.regeln.form], ["anruf", "telefon", "Stichpunkte statt Fließtext"]);
  assert.ok(r.regeln.aufbau.includes("Bezug auf den letzten Kontakt") && r.regeln.selbstAnrufen.startsWith("AVA ruft niemanden an"));
});
await pruefe("404 oder Fehler des Gateways heißt still: kein Verlauf", async () => {
  const w = werkzeuge(async () => { throw new Error("gateway 404 Not Found"); });
  const r = await w.vorbereiten({ companyId: "C1", art: "brief", empfaenger: "Herr Schwer" });
  assert.ok(!("verlauf" in r) && Array.isArray(r.aufhaenger) && r.aufhaenger.length > 0);
  assert.deepEqual([r.regeln.art, r.regeln.kanal, r.regeln.laengeWoerter], ["brief", "brief", L.BRIEF.laengeWoerter]);
  const leer = werkzeuge(async () => ({ lead: null, aktivitaeten: [] }));
  assert.ok(!("verlauf" in (await leer.vorbereiten({ companyId: "C1" }))));
});
await pruefe("Widerspruch im Verlauf steht als achtung vorn", async () => {
  const w = werkzeuge(async () => ({ lead: { status: "gestoppt", stoppGrund: "Widerspruch" }, aktivitaeten: [{ kanal: "mail", ereignis: "antwort", klasse: "widerspruch", zeitpunkt: "2026-12-11T09:00:00" }] }));
  const r = await w.vorbereiten({ companyId: "C1" });
  assert.deepEqual(Object.keys(r).slice(0, 2), ["companyId", "achtung"]);
  assert.ok(r.achtung.startsWith("Widerspruch am 11.12.2026 (Mail)"));
});
await pruefe("Brief und Leitfaden: Prüfung der Struktur liefert den fertigen Block", async () => {
  const w = werkzeuge(async () => ({ lead: null, aktivitaeten }));
  await w.vorbereiten({ companyId: "C1", art: "brief", empfaenger: "Thomas Schwer" });
  const b = await w.pruefen({ companyId: "C1", brief: { ...brief, absaetze: ["vor einigen Tagen habe ich Ihnen geschrieben; die offenen Stellen für Servicetechniker sind der Anlass.", brief.absaetze[1].replace("Palettierer", "Montage"), brief.absaetze[3]] } });
  assert.equal(b.bestanden, true, JSON.stringify(b.maengel));
  assert.ok(b.block.startsWith('```kopiertext\n{"titel":"Brief an Thomas Schwer","kanal":"brief"}\nBetreff: ') && b.block.endsWith("\n```"), b.block);
  assert.deepEqual(Object.keys(b.brief), ["betreff", "anrede", "absaetze", "grussformel", "unterzeichner"]);
  const ohneStruktur = await w.pruefen({ companyId: "C1", text: "Sehr geehrter Herr Schwer, ..." });
  assert.ok(ohneStruktur.maengel[0].includes("als Struktur geprüft"));
  await w.vorbereiten({ companyId: "C1", art: "anruf", empfaenger: "Thomas Schwer" });
  const l = await w.pruefen({ companyId: "C1", anruf: JSON.stringify(anruf) });
  assert.equal(l.bestanden, true, JSON.stringify(l.maengel));
  const k = lesen(l.block.replace(/^```kopiertext\n/, "").replace(/\n```$/, ""));
  assert.deepEqual([k.titel, k.kanal], ["Leitfaden für den Anruf bei Thomas Schwer", "telefon"]);
  assert.ok(k.text.startsWith("Einstieg\n- Guten Tag Herr Schwer"));
});
await pruefe("Notiz zur Kontaktanfrage: Grenze in den Regeln, Kopfzeile mit Profil, 301 Zeichen fallen durch", async () => {
  const w = werkzeuge(null);
  const r = await w.vorbereiten({ companyId: "C1", art: "linkedin_vernetzung", empfaenger: "Thomas Schwer" });
  assert.equal(r.regeln.zeichenMax, MAX);
  assert.deepEqual(JSON.parse(r.regeln.kopiertextKopf), { titel: "Notiz zur Kontaktanfrage", kanal: "linkedin", link: "https://www.linkedin.com/in/thomas-schwer", maxZeichen: MAX });
  assert.ok(r.regeln.selbstSenden.startsWith("AVA sendet nichts auf LinkedIn"));
  const notiz = "Guten Tag Herr Schwer, Ihre offenen Stellen für Servicetechniker sind mir aufgefallen. Ich würde mich gern mit Ihnen vernetzen.";
  assert.equal((await w.pruefen({ companyId: "C1", text: notiz })).bestanden, true);
  const lang = await w.pruefen({ companyId: "C1", text: (notiz + " " + "x".repeat(MAX)).slice(0, MAX + 1) });
  assert.deepEqual([lang.bestanden, lang.zeichen], [false, MAX + 1]);
  const ohneLink = await w.vorbereiten({ companyId: "C1", art: "linkedin_vernetzung", empfaenger: "Anna Muster" });
  assert.ok(!("link" in JSON.parse(ohneLink.regeln.kopiertextKopf)), "ungültige Profiladresse wird kein Link");
});
await pruefe("Kommentar-Antwort: Kommentar ist Pflicht, Kontext und Link zum Weiterreichen", async () => {
  const w = werkzeuge(null);
  assert.throws(() => w.roh.vorbereiten.parseArgs({ companyId: "C1", art: "linkedin_kommentar" }), /kommentarText fehlt/);
  const r = await w.vorbereiten({ companyId: "C1", art: "linkedin_kommentar", empfaenger: "Thomas Schwer", kommentarText: kommentar, beitragAusschnitt: beitrag, beitragVerfasser: "Max Beispiel", beitragUrl: "www.linkedin.com/posts/max-beispiel_stammdaten-activity-123" });
  assert.equal(r.kommentar.kontext, "Thomas Schwer hat unter dem Beitrag von Max Beispiel kommentiert.");
  assert.equal(r.kommentar.beitrag.link, "https://www.linkedin.com/posts/max-beispiel_stammdaten-activity-123");
  assert.equal(JSON.parse(r.regeln.kopiertextKopf).link, r.kommentar.beitrag.link);
  assert.ok(r.regeln.ausgabe.includes("weiterreichen") && r.regeln.aufbau.includes("Kein Verkaufstext"));
  const gut = await w.pruefen({ companyId: "C1", text: "Das deckt sich mit meiner Erfahrung: Ohne saubere Stammdaten rechnet auch der beste Konfigurator falsch. Woran hängt es bei Ihnen eher?" });
  assert.equal(gut.bestanden, true, JSON.stringify(gut.maengel));
  const fern = await w.pruefen({ companyId: "C1", text: "Spannender Punkt, das sehe ich ganz ähnlich. Danke fürs Teilen!" });
  assert.ok(fern.maengel.some((m) => m.includes("greift den Kommentar nicht auf")));
});
await pruefe("Werkzeugbeschreibungen sagen, dass AVA nicht auf LinkedIn handelt", () => {
  const w = werkzeuge(null);
  assert.match(w.roh.vorbereiten.description, /AVA handelt nicht auf LinkedIn/);
  assert.match(w.roh.pruefen.description, /sendet nichts: LinkedIn-Texte kopiert der Nutzer/);
});

console.log(fehler ? `\n${fehler} Fehler.` : "\nAlles gruen.");
process.exit(fehler ? 1 : 0);
