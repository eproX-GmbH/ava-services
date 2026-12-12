// Dokument aus Vorlage: Erzeugung (DIN 5008 Form B), Rechenblatt, Vorlagen-Speicher,
// Ablage und die drei Werkzeuge.
//   ../../node_modules/.bin/tsx scripts/test-dokument.mts
//
// Geprueft wird doppelt: gegen das Protokoll der gesetzten Koordinaten (layout)
// und unabhaengig davon gegen das fertige PDF, gelesen mit pdfjs-dist.
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { PDFDocument, PDFArray, PDFRawStream, decodePDFRawStream } from "pdf-lib";
import qrcode from "qrcode-generator";

const daten = mkdtempSync(join(tmpdir(), "ava-dokument-"));
process.env.AVA_DATA_DIR = daten;
const load = async (p: string) => { const m: any = await import(p); return m.default && typeof m.default === "object" && Object.keys(m.default).length > 0 ? m.default : m; };
const { dokumentErzeugen, DIN5008_B, briefbogenTypErkennen, spaltenVerteilen } = await load("../src/main/dokument/erzeugen.ts");
const { rechenblattAuswerten, rechenblattWerte, rechenblattPruefen, RechenblattFehler, zahlDeutsch, kaufmaennischRunden } = await load("../src/main/dokument/rechenblatt.ts");
const { DokumentVorlagen, vorlagenKennung } = await load("../src/main/dokument/vorlagen.ts");
const { DokumentAblage } = await load("../src/main/dokument/ablage.ts");
const { buildDokumentTools } = await load("../src/main/agent/tools/dokument.ts");
const { AttachmentStore } = await load("../src/main/agent/attachment-store.ts");
const pdfjs: any = await import("pdfjs-dist/legacy/build/pdf.mjs");

let fails = 0;
const check = (ok: boolean, msg: string) => { if (!ok) fails++; console.log(`${ok ? "  ok" : "  FAIL"} ${msg}`); };
const wirft = async (fn: () => unknown, muster: RegExp): Promise<{ ok: boolean; fehler: any }> => {
  try { await fn(); return { ok: false, fehler: null }; } catch (err: any) { return { ok: muster.test(String(err?.message ?? err)), fehler: err }; }
};
const nahe = (a: number, b: number, tol = 0.02) => Math.abs(a - b) <= tol;

const PT = 72 / 25.4;
const GESCHUETZT = String.fromCharCode(160);
type Fund = { seite: number; text: string; xMm: number; grundlinieMm: number; breiteMm: number };
/** Liest das fertige PDF unabhaengig von der Erzeugung: Text mit Lage je Seite. */
async function lesen(pdf: Buffer): Promise<{ seiten: number; funde: Fund[]; text: string[]; info: any }> {
  const doc = await pdfjs.getDocument({ data: new Uint8Array(pdf), useSystemFonts: false, disableFontFace: true, verbosity: 0 }).promise;
  const funde: Fund[] = [];
  const text: string[] = [];
  for (let n = 1; n <= doc.numPages; n++) {
    const seite = await doc.getPage(n);
    const hoehe = seite.getViewport({ scale: 1 }).height;
    const inhalt = await seite.getTextContent();
    const teile = inhalt.items.filter((it: any) => typeof it.str === "string" && it.str.length > 0);
    // Stuecke auf derselben Grundlinie, die lueckenlos anschliessen, sind eine Zeile
    // (hinter einem Eurozeichen setzt die Erzeugung neu an).
    const zeilen: string[] = [];
    let ende = { y: NaN, x: NaN };
    for (const it of teile) {
      funde.push({ seite: n, text: it.str, xMm: it.transform[4] / PT, grundlinieMm: (hoehe - it.transform[5]) / PT, breiteMm: it.width / PT });
      const schliesstAn = Math.abs(it.transform[5] - ende.y) < 0.5 && it.transform[4] - ende.x > -0.5 && it.transform[4] - ende.x < 3;
      if (schliesstAn) zeilen[zeilen.length - 1] += it.str;
      else zeilen.push(it.str);
      ende = { y: it.transform[5], x: it.transform[4] + it.width };
    }
    text.push(zeilen.join("\n"));
  }
  const info = (await doc.getMetadata()).info;
  return { seiten: doc.numPages, funde, text, info };
}

const vorlage = {
  ruecksendeangabe: "Beispiel AG · Hauptstraße 1 · 50667 Köln",
  absenderblock: ["Beispiel AG", "Hauptstraße 1", "50667 Köln", "", "Telefon 0221 123456"],
  fusszeile: [["Beispiel AG", "Hauptstraße 1, 50667 Köln"], ["Amtsgericht Köln HRB 1", "Vorstand: Erika Muster"], ["IBAN DE00 0000 0000 0000 0000 00"]],
};
const anschrift = ["Müller & Söhne GmbH", "Herrn Jürgen Großmann", "Weißenburger Straße 12", "81667 München"];
const satz = "Die Geschäftsführung prüft „Angebote“ – gründlich, für 1.250,00 € je Monat, und äußert sich dazu. ";
const absaetze = Array.from({ length: 40 }, (_, i) => `Absatz ${i + 1}: ${satz.repeat(4).trim()}`);
const brief = (inhalt: any[], mehr: Record<string, unknown> = {}) => ({
  vorlage,
  empfaenger: anschrift,
  ortDatum: "Köln, 12. Dezember 2026",
  betreff: "Ihr Angebot – Übersicht der Größen",
  anrede: "Sehr geehrter Herr Großmann,",
  inhalt,
  grussformel: "Mit freundlichen Grüßen",
  unterschrift: ["Erika Muster", "Vorstand"],
  ...mehr,
});

// ---- 1. Langer Text: Zeilen- und Seitenumbruch, Seitenzahl -------------------
console.log("Umbruch und Seitenzahl");
const lang = await dokumentErzeugen(brief(absaetze.map((text) => ({ art: "absatz", text }))));
const langGelesen = await lesen(lang.pdf);
check(lang.seiten >= 3 && lang.seiten === langGelesen.seiten, `langer Text ergibt mehrere Seiten: ${lang.seiten} (im PDF ${langGelesen.seiten})`);
const zahlen = lang.layout.elemente.filter((e: any) => e.bereich === "seitenzahl");
check(zahlen.length === lang.seiten && zahlen[0].text === `Seite 1 von ${lang.seiten}` && zahlen.every((e: any) => nahe(e.xMm + e.breiteMm, 190)), `Seitenzahl auf jeder Seite, rechtsbündig am Rand: „${zahlen[0]?.text}“`);
check(langGelesen.text.every((t, i) => t.includes(`Seite ${i + 1} von ${lang.seiten}`)), "Seitenzahl steht auch im fertigen PDF auf jeder Seite");
const fliess = lang.layout.elemente.filter((e: any) => e.bereich === "text");
check(fliess.map((e: any) => e.text).join(" ") === absaetze.join(" "), "kein Wort verloren oder vertauscht: umbrochener Text ergibt wieder den Ausgangstext");
check(fliess.every((e: any) => e.xMm >= 25 - 0.001 && e.xMm + e.breiteMm <= 190 + 0.001) && fliess.some((e: any) => e.xMm + e.breiteMm > 170), "Zeilen halten die Ränder (links 25 mm, rechts 20 mm) und nutzen die Breite");
check(fliess.filter((e: any) => e.seite > 1).every((e: any) => e.yMm >= 25 - 0.001) && fliess.every((e: any) => e.yMm + e.hoeheMm <= lang.layout.raender.textUntenMm + 0.001), "Folgeseiten beginnen am oberen Rand, nichts läuft unter den unteren Textrand");
const jeSeite = (n: number) => fliess.filter((e: any) => e.seite === n);
check(Array.from({ length: lang.seiten - 1 }, (_, i) => i + 1).every((n) => jeSeite(n).length >= 2 && jeSeite(n + 1).length >= 2), "keine einzelne Zeile am Seitenende oder Seitenanfang");
// Der Schluss steht nie allein auf einer Seite, egal wo der Text endet.
let schlussAllein = 0;
let umbrueche = 0;
for (let n = 1; n <= 30; n++) {
  const d = await dokumentErzeugen(brief(Array.from({ length: n }, (_, i) => ({ art: "absatz", text: `Absatz ${i + 1}: ${satz.repeat(1 + ((i * 7 + n) % 4)).trim()}` }))));
  const gruss = d.layout.elemente.find((e: any) => e.bereich === "gruss");
  const namen = d.layout.elemente.filter((e: any) => e.bereich === "unterschrift");
  const textDort = d.layout.elemente.filter((e: any) => e.bereich === "text" && e.seite === gruss.seite).length;
  const textGesamt = d.layout.elemente.filter((e: any) => e.bereich === "text").length;
  if (namen.some((e: any) => e.seite !== gruss.seite) || (gruss.seite > 1 && textDort < Math.min(2, textGesamt))) schlussAllein++;
  if (gruss.seite > 1) umbrueche++;
}
check(schlussAllein === 0 && umbrueche > 5, `Gruß und Unterschrift bleiben zusammen und nehmen mindestens zwei Textzeilen mit auf die neue Seite (30 Längen, ${umbrueche} mit Umbruch)`);
const kurz = await dokumentErzeugen(brief([{ art: "absatz", text: "Kurzer Brief." }]));
check(kurz.seiten === 1 && !kurz.layout.elemente.some((e: any) => e.bereich === "seitenzahl"), "eine Seite: keine Seitenzahl");
check(langGelesen.funde.every((f) => f.xMm >= 25 - 0.05 && f.xMm + f.breiteMm <= 190 + 0.3 && f.grundlinieMm > 0 && f.grundlinieMm < 297), "unabhängig gemessen (pdfjs): kein Text außerhalb der Ränder oder des Blatts");

// ---- 2. Anschriftfeld --------------------------------------------------------
console.log("Anschriftfeld, Marken");
const feld = lang.layout.anschriftfeld;
check(feld.xMm === 25 && feld.yMm === 45 && feld.breiteMm === 85 && feld.hoeheMm === 45 && feld.ruecksendeHoeheMm === 5, `Anschriftfeld gesetzt: links ${feld.xMm}, oben ${feld.yMm}, ${feld.breiteMm} × ${feld.hoeheMm} mm`);
const adr = lang.layout.elemente.filter((e: any) => e.bereich === "anschrift");
check(adr.length === 4 && adr.every((e: any) => e.xMm === 25 && e.yMm >= 50 - 0.001 && e.yMm + e.hoeheMm <= 90 + 0.001 && e.xMm + e.breiteMm <= 105 + 0.001), "Anschrift beginnt bei 25 mm und bleibt zwischen 50 und 90 mm");
check(nahe(adr[0].yMm, 50 + (40 / 9) * 3, 0.01), `Anschrift beginnt in der vierten Zeile des Felds: ${adr[0].yMm} mm`);
const rueck = lang.layout.elemente.find((e: any) => e.bereich === "ruecksendeangabe");
check(rueck && rueck.yMm === 45 && rueck.hoeheMm === 5 && rueck.groesse <= 8, "Rücksendeangabe in den ersten 5 mm, klein gesetzt");
const adrFund = langGelesen.funde.filter((f) => f.seite === 1 && anschrift.includes(f.text));
check(adrFund.length === 4 && adrFund.every((f) => nahe(f.xMm, 25, 0.05) && f.grundlinieMm > 50 && f.grundlinieMm < 90), `im PDF: Anschrift bei x = ${adrFund[0]?.xMm.toFixed(2)} mm, Grundlinien ${adrFund.map((f) => f.grundlinieMm.toFixed(1)).join(" / ")} mm`);
const rueckFund = langGelesen.funde.find((f) => f.text.startsWith("Beispiel AG ·"));
check(!!rueckFund && rueckFund.grundlinieMm > 45 && rueckFund.grundlinieMm < 50, "im PDF: Rücksendeangabe zwischen 45 und 50 mm");
const imFeld = (e: any) => e.xMm < 25 + 85 && e.xMm + e.breiteMm > 25 && e.yMm < 90 && e.yMm + e.hoeheMm > 45;
const fremd = lang.layout.elemente.filter((e: any) => e.seite === 1 && !["anschrift", "vermerk", "ruecksendeangabe"].includes(e.bereich) && imFeld(e));
check(fremd.length === 0, "kein anderer Text im Anschriftfeld");
check(lang.layout.elemente.every((e: any) => e.xMm >= 0 && e.xMm + e.breiteMm <= 210 && e.yMm >= 0 && e.yMm + e.hoeheMm <= 297), "alles liegt auf dem Blatt");
const marken = lang.layout.marken.filter((m: any) => m.seite === 1).map((m: any) => `${m.art}:${m.yMm}`).sort().join(",");
check(marken === "falz:105,falz:210,loch:148.5", `Falzmarken bei 105 und 210 mm, Lochmarke bei 148,5 mm: ${marken}`);
check(DIN5008_B.rand.linksMm === 25 && DIN5008_B.rand.rechtsMm === 20, "Ränder links 25 mm, rechts 20 mm");

const mitVermerk = await dokumentErzeugen(brief([{ art: "absatz", text: "x" }], { vermerke: ["Einschreiben"], empfaenger: ["Firma mit einem sehr langen Namen, der unmöglich in eine einzige Zeile des Fensterfelds passt, Gesellschaft mit beschränkter Haftung", "Frau Beispiel", "Weg 1", "12345 Ort"] }));
const adr2 = mitVermerk.layout.elemente.filter((e: any) => e.bereich === "anschrift");
const verm = mitVermerk.layout.elemente.filter((e: any) => e.bereich === "vermerk");
check(adr2.length > 4 && adr2.every((e: any) => e.xMm + e.breiteMm <= 105 + 0.001 && e.yMm + e.hoeheMm <= 90 + 0.001), `lange Anschriftzeile bricht im Feld um (${adr2.length} Zeilen), nichts ragt heraus`);
check(verm.length === 1 && nahe(verm[0].yMm + verm[0].hoeheMm, adr2[0].yMm, 0.01), "Vermerk steht direkt über der Anschrift");
const zuLang = await wirft(() => dokumentErzeugen(brief([], { empfaenger: Array.from({ length: 11 }, (_, i) => `Zeile ${i + 1}`) })), /Anschrift passt nicht ins Fensterfeld/);
check(zuLang.ok, "zu viele Anschriftzeilen: klarer Fehler statt Überlauf");
const ohne = await dokumentErzeugen({ inhalt: [{ art: "absatz", text: "Auswertung ohne Anschrift." }], betreff: "Auswertung" });
check(ohne.layout.anschriftfeld === null && ohne.layout.elemente.find((e: any) => e.bereich === "betreff").yMm === 45, "ohne Anschrift entfällt das Feld, der Text beginnt unter dem Kopf");

// ---- 3. Sonderzeichen --------------------------------------------------------
console.log("Sonderzeichen");
const alles = langGelesen.text.join("\n");
check(["Müller & Söhne GmbH", "Großmann", "Weißenburger Straße", "München", "Größen", "Grüßen", "„Angebote“", "1.250,00 € je Monat", "– gründlich", "äußert"].every((t) => alles.includes(t)), "Umlaute, ß, €, „ “ und – stehen richtig im PDF");
check(langGelesen.info.Title === "Ihr Angebot – Übersicht der Größen", `Titel in den Eigenschaften: ${langGelesen.info.Title}`);
// Hinter dem Eurozeichen etwas Luft (macOS-Vorschau zeichnet es breiter als seine Laufweite).
const euroProbe = await dokumentErzeugen({ inhalt: ["5 € je", "5 €", "5 je", "5"].map((text) => ({ art: "absatz", text })) });
const zeilenBreite = (await lesen(euroProbe.pdf)).funde.reduce((m: Map<number, number>, f) => m.set(Math.round(f.grundlinieMm * 10), Math.max(m.get(Math.round(f.grundlinieMm * 10)) ?? 0, f.xMm + f.breiteMm)), new Map<number, number>());
const [mitEuroUndText, nurEuro, nurText, nurZahl] = [...zeilenBreite.entries()].sort((a, b) => a[0] - b[0]).map((e) => e[1] - 25) as [number, number, number, number];
const lueckeMm = mitEuroUndText - nurEuro - (nurText - nurZahl);
check(zeilenBreite.size === 4 && nahe(lueckeMm, (0.11 * 11) / PT, 0.03), `hinter dem Eurozeichen steht ein kleiner Nachlauf, am Zeilenende keiner: ${lueckeMm.toFixed(2)} mm`);
const festbreit = await dokumentErzeugen({ vorlage: { schrift: { art: "courier", groesse: 10 } }, inhalt: [{ art: "absatz", text: "Preis 5 € je Monat" }] });
check((await lesen(festbreit.pdf)).funde.some((f) => f.text === "Preis 5 € je Monat"), "Schrift mit fester Breite bleibt ohne Nachlauf");
const schmal = String.fromCodePoint(0x202f);
const fremdText = `Pfeil → Ziel, Łódź, Ωmega, ﬁnden, 😀 Daumen, Preis 5${schmal}€, nicht${String.fromCodePoint(0x2011)}trennbar, ½ Liter, Zeile\tmit Tab`;
const sonder = await dokumentErzeugen(brief([{ art: "absatz", text: fremdText }]));
const sonderText = (await lesen(sonder.pdf)).text.join("\n");
check(sonderText.includes("Pfeil -> Ziel, Lódz, ?mega, finden,  Daumen") || sonderText.includes("Pfeil -> Ziel, Lódz, ?mega, finden, Daumen"), "Zeichen außerhalb des Zeichensatzes werden ersetzt, kein Abbruch");
check(sonderText.includes(`Preis 5${GESCHUETZT}€`) || sonderText.includes("Preis 5 €"), "schmales Leerzeichen wird zum geschützten Leerzeichen");
check(sonderText.includes("nicht-trennbar") && sonderText.includes("½ Liter"), "geschützter Bindestrich wird zum Bindestrich, ½ bleibt");
check(["→", "Ł", "ź", "Ω", "ﬁ", "😀"].every((z) => sonder.ersetzteZeichen.includes(z)) && !sonder.ersetzteZeichen.includes("€") && !sonder.ersetzteZeichen.includes("ß"), `Ersetzungen werden genannt: ${sonder.ersetzteZeichen.join(" ")}`);
check(lang.ersetzteZeichen.length === 0, "ohne fremde Zeichen keine Ersetzung");

// ---- 4. Tabelle --------------------------------------------------------------
console.log("Tabelle");
const tabelle = { art: "tabelle", titel: "Übersicht", kopf: ["Position", "Menge", "Betrag"], zeilen: [["Grundbetrag", "12", "1.250,00 €"], ["Zuschlag für Sonderfälle mit einer sehr langen Beschreibung, die umbrechen muss, weil sie nicht in eine Zeile passt und immer weiter geht", "3", "75,50 €"], ["Summe", "", "1.325,50 €"]] };
const mitTabelle = await dokumentErzeugen(brief([{ art: "absatz", text: "Vorab." }, tabelle, { art: "trennlinie" }, { art: "absatz", text: "Danach." }]));
const tab = mitTabelle.layout.tabellen[0];
check(tab && tab.spalten.length === 3 && nahe(tab.spalten.reduce((a: number, s: any) => a + s.breiteMm, 0), 165, 0.01), "Tabelle über die Textbreite (165 mm), drei Spalten");
check(tab.spalten.map((s: any) => s.rechts).join() === "false,true,true", "Zahlenspalten werden erkannt und rechtsbündig gesetzt");
const zellen = mitTabelle.layout.elemente.filter((e: any) => e.bereich === "tabelle");
const betraege = zellen.filter((e: any) => /€$/.test(e.text) || e.text === "Betrag");
const kante = tab.spalten[2].xMm + tab.spalten[2].breiteMm - 1.5;
check(betraege.length === 4 && betraege.every((e: any) => nahe(e.xMm + e.breiteMm, kante, 0.01)), "Beträge und ihr Kopf enden an derselben rechten Kante");
check(zellen.filter((e: any) => e.text.startsWith("Zuschlag") || e.text.startsWith("nicht in") || e.text.includes("immer weiter")).length >= 2 && zellen.every((e: any) => e.xMm >= 25 && e.xMm + e.breiteMm <= 190 + 0.001), "lange Zelle bricht in ihrer Spalte um, nichts ragt über den Rand");
const tabText = (await lesen(mitTabelle.pdf)).text.join("\n");
check(["Übersicht", "Position", "Grundbetrag", "1.325,50 €"].every((t) => tabText.includes(t)), "Titel, Kopf und Zellen stehen im PDF");
const vieleZeilen = { art: "tabelle", kopf: ["Nr.", "Bezeichnung", "Wert"], zeilen: Array.from({ length: 90 }, (_, i) => [String(i + 1), `Posten ${i + 1}`, `${i + 1},00 €`]) };
const langeTabelle = await dokumentErzeugen(brief([vieleZeilen]));
const koepfe = langeTabelle.layout.elemente.filter((e: any) => e.bereich === "tabelle" && e.text === "Bezeichnung");
check(langeTabelle.seiten >= 2 && koepfe.length === langeTabelle.seiten && langeTabelle.layout.elemente.filter((e: any) => /^Posten \d+$/.test(e.text)).length === 90, `Tabelle über ${langeTabelle.seiten} Seiten: Kopf auf jeder Seite, alle 90 Zeilen da`);
const breit = await dokumentErzeugen(brief([{ art: "tabelle", kopf: Array.from({ length: 8 }, (_, i) => `Spalte ${i + 1}`), zeilen: [Array.from({ length: 8 }, () => "Ein längerer Text, der in jeder Spalte mehrfach umbrechen muss")] }]));
check(breit.layout.elemente.every((e: any) => e.xMm + e.breiteMm <= 190 + 0.001), "acht breite Spalten: alles bleibt innerhalb der Ränder");
const verteilt = spaltenVerteilen([120, 30, 90], [false, true, false], 165);
check(nahe(verteilt.reduce((a: number, c: number) => a + c, 0), 165, 0.001) && verteilt[1] === 30 && verteilt.every((w: number) => w >= 14), `zu breite Tabelle: Zahlenspalte behält ihre Breite (${verteilt.map((w: number) => w.toFixed(1)).join(" / ")})`);

// ---- 5. QR-Code --------------------------------------------------------------
console.log("QR-Code");
const qrInhalt = "https://beispiel.example/termin?id=äöü-4711";
const mitQr = await dokumentErzeugen({ inhalt: [{ art: "qr", inhalt: qrInhalt, beschriftung: "Termin direkt buchen: Code mit dem Telefon lesen." }] });
const qr = mitQr.layout.qrCodes[0];
// Gegenprobe mit der Bibliothek selbst (hier in ihrer anderen Bauform geladen).
const merk = qrcode.stringToBytes;
qrcode.stringToBytes = (s: string) => Array.from(new TextEncoder().encode(s));
const soll = qrcode(0, "M");
soll.addData(qrInhalt, "Byte");
soll.make();
qrcode.stringToBytes = merk;
let laeufe = 0;
for (let r = 0; r < soll.getModuleCount(); r++) for (let c = 0; c < soll.getModuleCount(); c++) if (soll.isDark(r, c) && (c === 0 || !soll.isDark(r, c - 1))) laeufe++;
check(qr && qr.module === soll.getModuleCount() && qr.groesseMm === 30 && qr.xMm === 25, `QR-Code gesetzt: ${qr?.module} Module, ${qr?.groesseMm} mm`);
const geladen = await PDFDocument.load(new Uint8Array(mitQr.pdf), { updateMetadata: false });
const strom = geladen.getPage(0).node.Contents();
const stroeme = strom instanceof PDFArray ? strom.asArray().map((s) => geladen.context.lookup(s)) : [strom];
const befehle = stroeme.map((s) => (s instanceof PDFRawStream ? Buffer.from(decodePDFRawStream(s).decode()).toString("latin1") : "")).join("\n");
const fuellungen = (befehle.match(/^f$/gm) ?? []).length;
check(fuellungen === laeufe + 1, `im PDF gezeichnet: ${fuellungen} Flächen = ${laeufe} dunkle Läufe + heller Grund`);
check(mitQr.layout.elemente.some((e: any) => e.bereich === "qr" && e.text.startsWith("Termin direkt buchen") && e.xMm > 25 + 30), "Beschriftung steht rechts neben dem Code");
const qrZuLang = await wirft(() => dokumentErzeugen({ inhalt: [{ art: "qr", inhalt: "x".repeat(4000) }] }), /zu lang für einen QR-Code/);
check(qrZuLang.ok, "zu langer Inhalt: klarer Fehler");

// ---- 6. Rechenblatt ----------------------------------------------------------
console.log("Rechenblatt");
const blatt = [
  { id: "jahresbeitrag", bezeichnung: "Beitrag im Jahr", formel: "monatsbeitrag * 12", format: "eur" },
  { id: "nachlassBetrag", bezeichnung: "Nachlass", formel: "jahresbeitrag * nachlass", format: "eur" },
  { id: "nachlassSatz", bezeichnung: "Nachlass in Prozent", formel: "nachlass", format: "prozent" },
  { id: "zwischen", bezeichnung: "Zwischenwert", formel: "jahresbeitrag - nachlassBetrag", format: "zahl", ausblenden: true },
  { id: "netto", bezeichnung: "Zu zahlen", formel: "Math.round(zwischen * 100) / 100", format: "eur" },
  { id: "jahre", bezeichnung: "Laufzeit in Jahren", formel: "$json.laufzeitMonate / 12", format: "zahl" },
  { id: "stufe", bezeichnung: "Einstufung", formel: "netto > 1000 ? 'groß' : 'klein'", format: "text" },
];
const eingaben = { monatsbeitrag: 104.17, nachlass: 0.035, laufzeitMonate: "30" };
const baustein = rechenblattAuswerten(blatt, eingaben, { titel: "Modellrechnung" });
const erwartet = [["Beitrag im Jahr", `1.250,04${GESCHUETZT}€`], ["Nachlass", `43,75${GESCHUETZT}€`], ["Nachlass in Prozent", `3,5${GESCHUETZT}%`], ["Zu zahlen", `1.206,29${GESCHUETZT}€`], ["Laufzeit in Jahren", "2,5"], ["Einstufung", "groß"]];
check(baustein.art === "tabelle" && baustein.titel === "Modellrechnung" && JSON.stringify(baustein.zeilen) === JSON.stringify(erwartet) && baustein.rechtsbuendig.join() === "1", `richtige Werte als Tabellen-Baustein: ${baustein.zeilen.map((z: string[]) => z[1]).join(" | ")}`);
check(JSON.stringify(rechenblattAuswerten(blatt, eingaben)) === JSON.stringify(rechenblattAuswerten(blatt, { ...eingaben })), "gleiche Eingaben, gleiches Ergebnis");
const werte = rechenblattWerte(blatt, eingaben);
check(werte.find((w: any) => w.id === "zwischen").ausgeblendet === true && nahe(werte.find((w: any) => w.id === "zwischen").wert, 1206.2886, 0.0001), "Zwischenwert wird gerechnet, aber nicht gezeigt; spätere Zeilen verwenden frühere");
const f1 = await wirft(() => rechenblattAuswerten(blatt, { monatsbeitrag: 104.17, laufzeitMonate: 30 }), /fehlt die Angabe „nachlass“/);
check(f1.ok && f1.fehler instanceof RechenblattFehler && f1.fehler.art === "fehlende-groesse" && f1.fehler.fehlend.join() === "nachlass", "fehlende Größe: Fehler nennt „nachlass“");
const f2 = await wirft(() => rechenblattAuswerten(blatt, { nachlass: 0.035 }), /fehlen diese Angaben/);
check(f2.ok && f2.fehler.fehlend.includes("monatsbeitrag") && f2.fehler.fehlend.includes("laufzeitMonate"), `mehrere fehlende Größen in einem Fehler: ${f2.fehler?.fehlend?.join(", ")}`);
const f3 = await wirft(() => rechenblattAuswerten(blatt, { monatsbeitrag: 104.17, nachlass: null, laufzeitMonate: 30 }), /„nachlass“/);
check(f3.ok, "leere Angabe (null) gilt als fehlend, nicht als 0");
const f4 = await wirft(() => rechenblattAuswerten([{ id: "s", bezeichnung: "Summe", formel: "[a, b].reduce((x, y) => x + y * faktor, 0)", format: "zahl" }], { a: 1, b: 2 }), /„faktor“/);
check(f4.ok && f4.fehler.art === "fehlende-groesse", "fehlende Größe auch innerhalb einer Pfeilfunktion");
const f5 = await wirft(() => rechenblattAuswerten([{ id: "a", bezeichnung: "A", formel: "b + 1", format: "zahl" }, { id: "b", bezeichnung: "B", formel: "2", format: "zahl" }], {}), /erst weiter unten berechnet/);
check(f5.ok && f5.fehler.art === "aufbau", "Zeile verwendet eine spätere Zeile: Fehler statt Annahme");
const f6 = await wirft(() => rechenblattAuswerten([{ id: "q", bezeichnung: "Quote", formel: "a / b", format: "zahl" }], { a: 1, b: 0 }), /ergibt keine Zahl \(geteilt durch null\)/);
const f7 = await wirft(() => rechenblattAuswerten([{ id: "q", bezeichnung: "Summe", formel: "a + 1", format: "eur" }], { a: "1.250,00" }), /ergibt keine Zahl/);
check(f6.ok && f7.ok, "Teilen durch null und Text statt Zahl: Fehler, kein Wert");
check(rechenblattPruefen([{ id: "a", bezeichnung: "A", formel: "$now", format: "text" }]).length === 1 && rechenblattPruefen([{ id: "a", bezeichnung: "A", formel: "x +", format: "zahl" }]).length === 1 && rechenblattPruefen([{ id: "a", bezeichnung: "A", formel: "1", format: "zahl" }, { id: "a", bezeichnung: "B", formel: "2", format: "zahl" }]).length === 1 && rechenblattPruefen(blatt).length === 0, "Prüfung beim Speichern: Uhrzeit, Schreibfehler und doppelte Namen fallen auf");
check(zahlDeutsch(1234567.891, 2, 2) === "1.234.567,89" && zahlDeutsch(1.005, 2, 2) === "1,01" && zahlDeutsch(-1.005, 2, 2) === "-1,01" && zahlDeutsch(-0.001, 2, 2) === "0,00" && zahlDeutsch(12, 0, 2) === "12" && kaufmaennischRunden(2.675, 2) === 2.68, "deutsche Schreibweise, kaufmännisch gerundet");
const mitRechnung = await dokumentErzeugen(brief([{ art: "absatz", text: "Ihre Rechnung:" }, baustein]));
check((await lesen(mitRechnung.pdf)).text.join("\n").replaceAll(GESCHUETZT, " ").includes("1.206,29 €"), "Rechenblatt steht als Tabelle im PDF");

// ---- 7. Gleiche Eingabe, gleiche Pruefsumme ---------------------------------
console.log("Prüfsumme");
const eins = await dokumentErzeugen(brief([{ art: "absatz", text: "Gleicher Inhalt." }, tabelle, { art: "qr", inhalt: qrInhalt }]));
const zwei = await dokumentErzeugen(brief([{ art: "absatz", text: "Gleicher Inhalt." }, tabelle, { art: "qr", inhalt: qrInhalt }]));
const drei = await dokumentErzeugen(brief([{ art: "absatz", text: "Anderer Inhalt." }, tabelle, { art: "qr", inhalt: qrInhalt }]));
check(/^[0-9a-f]{64}$/.test(eins.pruefsumme) && eins.pruefsumme === zwei.pruefsumme && eins.pdf.equals(zwei.pdf), `gleiche Eingabe ergibt dieselben Bytes: ${eins.pruefsumme.slice(0, 16)}…`);
check(eins.pruefsumme !== drei.pruefsumme, "anderer Inhalt, andere Prüfsumme");
const info = (await lesen(eins.pdf)).info;
check(info.CreationDate === "D:20000101000000Z" && info.ModDate === "D:20000101000000Z" && info.Producer === "AVA", `Datum und Angaben in den Eigenschaften stehen fest: ${info.CreationDate}`);
const datiert = await dokumentErzeugen(brief([{ art: "absatz", text: "Gleicher Inhalt." }, tabelle, { art: "qr", inhalt: qrInhalt }], { erstelltAm: "2026-12-12T09:00:00Z" }));
check((await lesen(datiert.pdf)).info.CreationDate === "D:20261212090000Z" && datiert.pruefsumme !== eins.pruefsumme, "ein mitgegebenes Datum wird übernommen");

// ---- 8. Vorlagen-Speicher ----------------------------------------------------
console.log("Vorlagen-Speicher");
const bogenDoc = await PDFDocument.create({ updateMetadata: false });
bogenDoc.addPage([595.28, 841.89]).drawText("BRIEFKOPF SEITE EINS", { x: 60, y: 800, size: 14 });
bogenDoc.addPage([595.28, 841.89]).drawText("FOLGESEITE", { x: 60, y: 815, size: 10 });
const bogenPfad = join(daten, "briefbogen.pdf");
writeFileSync(bogenPfad, await bogenDoc.save());
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");
check(briefbogenTypErkennen(readFileSync(bogenPfad)) === "pdf" && briefbogenTypErkennen(png) === "png" && briefbogenTypErkennen(Buffer.from([0xff, 0xd8, 0xff, 0xe0])) === "jpg" && briefbogenTypErkennen(Buffer.from("Hallo")) === null, "Dateityp des Briefbogens wird am Inhalt erkannt");

const speicher = new DokumentVorlagen();
check(speicher.liste().length === 0, "leerer Speicher");
const v1 = await speicher.speichere({ name: "Standardbrief Köln", ...vorlage, briefbogen: { pfad: bogenPfad }, rechenblaetter: [{ name: "Modellrechnung", titel: "Ihre Modellrechnung", zeilen: blatt }] });
check(v1.id === "standardbrief-koeln" && vorlagenKennung("Brief  Größe/Süd") === "brief-groesse-sued" && v1.briefbogen.typ === "pdf" && v1.briefbogen.seiten === "alle" && v1.schrift.groesse === 11, `angelegt mit Kennung ${v1.id}, Briefbogen ${v1.briefbogen.name}`);
check(existsSync(join(daten, "dokument-vorlagen", `${v1.id}.json`)) && existsSync(join(daten, "dokument-vorlagen", `${v1.id}.briefbogen`)), "liegt je Konto unter dokument-vorlagen/");
check(speicher.liste().length === 1 && speicher.lese("standardbrief köln")?.id === v1.id && speicher.lese(v1.id)?.rechenblaetter[0].zeilen.length === blatt.length && speicher.lese("gibt es nicht") === null, "liste und lese (nach Kennung und nach Name)");
const v2 = await speicher.speichere({ id: v1.id, schrift: { art: "times", groesse: 10 }, briefbogenSeiten: "erste" });
check(v2.schrift.art === "times" && v2.briefbogen.seiten === "erste" && v2.ruecksendeangabe === vorlage.ruecksendeangabe && v2.angelegt === v1.angelegt, "ändern lässt alles Übrige, wie es war");
const b1 = await wirft(() => speicher.speichere({ name: "Kaputt", schrift: { art: "comic", groesse: 11 } }), /ungültige Angaben/);
const b2 = await wirft(() => speicher.speichere({ name: "Kaputt", briefbogen: { bytes: Buffer.from("kein Bild"), name: "notiz.txt" } }), /PDF-, PNG- oder JPG-Datei/);
const b3 = await wirft(() => speicher.speichere({ name: "Standardbrief Köln" }), /gibt es schon/);
const b4 = await wirft(() => speicher.speichere({ name: "Kaputt", rechenblaetter: [{ name: "R", zeilen: [{ id: "a", bezeichnung: "A", formel: "1 +", format: "zahl" }] }] }), /Rechenblatt „R“/);
const b5 = await wirft(() => speicher.speichere({ name: "Kaputt", rechenblaetter: [{ name: "R", zeilen: [{ id: "a", bezeichnung: "A", formel: "1", format: "taler" }] }] }), /ungültige Angaben/);
check(b1.ok && b2.ok && b3.ok && b4.ok && b5.ok && speicher.liste().length === 1, "ungültige Angaben, falsche Datei, doppelter Name, kaputte Formel: abgelehnt, nichts gespeichert");
writeFileSync(join(daten, "dokument-vorlagen", "fremd.json"), JSON.stringify({ id: "fremd", name: 5 }));
const warnen = console.warn;
const warnungen: string[] = [];
console.warn = (...a: unknown[]) => { warnungen.push(a.join(" ")); };
const mitKaputter = speicher.liste().length === 1 && speicher.lese("fremd") === null && speicher.liste().length === 1;
console.warn = warnen;
check(mitKaputter && warnungen.length === 1 && /fremd\.json übersprungen/.test(warnungen[0]!), "eine kaputte Datei im Ordner blendet nur sich selbst aus und wird einmal gemeldet");
rmSync(join(daten, "dokument-vorlagen", "fremd.json"));
const v3 = await speicher.speichere({ name: "Mit Bild", briefbogen: { bytes: png, name: "kopf.png" } });
check(v3.briefbogen.typ === "png" && speicher.liste().length === 2, "Briefbogen als PNG aus Bytes (Chat-Anhang)");

await speicher.speichere({ id: v1.id, briefbogenSeiten: "alle" });
const mitBogen = await dokumentErzeugen({ ...brief(absaetze.slice(0, 14).map((text) => ({ art: "absatz", text }))), vorlage: speicher.fuerErzeugung(v1.id) });
const bogenText = (await lesen(mitBogen.pdf)).text;
check(mitBogen.seiten >= 2 && bogenText[0]!.includes("BRIEFKOPF SEITE EINS") && bogenText.slice(1).every((t) => t.includes("FOLGESEITE") && !t.includes("BRIEFKOPF")), "Briefbogen liegt hinter jeder Seite: Seite 1 des Bogens vorn, Seite 2 auf den Folgeseiten");
await speicher.speichere({ id: v1.id, briefbogenSeiten: "erste" });
const nurErste = await dokumentErzeugen({ ...brief(absaetze.slice(0, 14).map((text) => ({ art: "absatz", text }))), vorlage: speicher.fuerErzeugung(v1.id) });
const ersteText = (await lesen(nurErste.pdf)).text;
check(ersteText[0]!.includes("BRIEFKOPF SEITE EINS") && ersteText.slice(1).every((t) => !t.includes("FOLGESEITE") && !t.includes("BRIEFKOPF")), "Briefbogen nur hinter der ersten Seite");
check(nurErste.layout.elemente.find((e: any) => e.bereich === "text").groesse === 10, "Schrift der Vorlage wird verwendet");
const mitBild = await dokumentErzeugen({ ...brief([{ art: "absatz", text: "Mit Bild im Hintergrund." }]), vorlage: speicher.fuerErzeugung(v3.id) });
check(mitBild.seiten === 1 && mitBild.pdf.length > 0, "Briefbogen als Bild lässt sich setzen");
check(speicher.loesche(v3.id) && !speicher.loesche(v3.id) && speicher.liste().length === 1 && !existsSync(join(daten, "dokument-vorlagen", `${v3.id}.briefbogen`)), "lösche entfernt Vorlage und Briefbogen");

// ---- 9. Ablage ---------------------------------------------------------------
console.log("Ablage");
const ablage = new DokumentAblage();
const a1 = ablage.ablegen({ pdf: eins.pdf, seiten: eins.seiten, titel: "Angebot", empfaenger: anschrift, erstelltAm: new Date("2026-12-12T08:00:00Z") });
check(/^dok-[0-9a-f]{10}$/.test(a1.id) && a1.fassung === 1 && a1.vorgaengerId === null && a1.pruefsumme === eins.pruefsumme && existsSync(join(daten, "dokumente", `${a1.id}.pdf`)) && existsSync(join(daten, "dokumente", `${a1.id}.json`)), `abgelegt unter dokumente/${a1.id}.pdf mit Metadatei`);
const a2 = ablage.ablegen({ pdf: drei.pdf, seiten: drei.seiten, titel: "Angebot", empfaenger: anschrift, vorgaengerId: a1.id, erstelltAm: new Date("2026-12-12T09:00:00Z") });
check(a2.id !== a1.id && a2.fassung === 2 && a2.vorgaengerId === a1.id && ablage.lese(a1.id)?.pdf.equals(eins.pdf) === true, "neue Fassung: neue Kennung, Verweis auf den Vorgänger, die alte Fassung bleibt");
check(ablage.liste().map((m: any) => m.id).join() === `${a2.id},${a1.id}` && ablage.verlauf(a2.id).map((m: any) => m.fassung).join() === "1,2", "liste (neueste zuerst) und Verlauf der Fassungen");
const gelesen = ablage.lese(a2.id);
check(gelesen.unveraendert === true && gelesen.meta.titel === "Angebot" && gelesen.meta.empfaenger[0] === anschrift[0] && gelesen.meta.erstelltAm === "2026-12-12T09:00:00.000Z", "lese liefert Bytes und Angaben; Prüfsumme passt");
writeFileSync(ablage.pfad(a2.id), Buffer.concat([drei.pdf, Buffer.from("\n")]));
check(ablage.lese(a2.id).unveraendert === false, "nachträglich veränderte Datei fällt an der Prüfsumme auf");
const a3 = await wirft(() => ablage.ablegen({ pdf: eins.pdf, seiten: 1, titel: "x", vorgaengerId: "dok-0000000000" }), /gibt es nicht/);
check(a3.ok && ablage.loesche(a2.id) && ablage.lese(a2.id) === null && ablage.liste().length === 1 && ablage.lese(a1.id) !== null, "lösche entfernt genau eine Fassung");
ablage.loesche(a1.id);

// ---- 10. Werkzeuge -----------------------------------------------------------
console.log("Werkzeuge");
const anhaenge = new AttachmentStore();
const angehaengt = anhaenge.stage({ filename: "Briefbogen Firma.pdf", bytes: new Uint8Array(readFileSync(bogenPfad)), sheets: [], conversationId: "c1" });
const tools = buildDokumentTools({ attachments: anhaenge });
const werkzeug = (name: string) => tools.find((t: any) => t.name === name);
check(tools.map((t: any) => t.name).join() === "dokument_erzeugen,dokument_vorlagen,dokumente_liste", "drei Werkzeuge");
const fragen: Array<{ kind: string; prompt: string }> = [];
let zustimmen = true;
const ctx: any = { signal: new AbortController().signal, log: () => {}, conversationId: "c1", ui: { confirmAction: async (f: any) => { fragen.push({ kind: f.kind, prompt: f.prompt }); return zustimmen ? f.confirmValue : "nein"; } } };
const ruf = async (name: string, roh: unknown): Promise<any> => { const t = werkzeug(name); return t.run(t.parseArgs(roh), ctx); };

speicher.loesche(v1.id);
zustimmen = false;
const abgelehnt = await ruf("dokument_vorlagen", { aktion: "anlegen", name: "Hausbrief", absenderblock: ["Beispiel AG", "Hauptstraße 1"] });
check(abgelehnt.userDeclined === true && fragen.at(-1)!.kind === "additive" && speicher.liste().length === 0, "anlegen fragt (Klasse additive); abgelehnt wird nichts gespeichert");
zustimmen = true;
const angelegt = await ruf("dokument_vorlagen", { aktion: "anlegen", name: "Hausbrief", ruecksendeangabe: vorlage.ruecksendeangabe, absenderblock: vorlage.absenderblock, fusszeile: vorlage.fusszeile, briefbogen: "Briefbogen Firma", rechenblaetter: [{ name: "Modellrechnung", titel: "Ihre Modellrechnung", zeilen: blatt }] });
check(angelegt.ok === true && angelegt.vorlage.id === "hausbrief" && angelegt.vorlage.briefbogen?.name === "Briefbogen Firma.pdf" && /Briefbogen: Briefbogen Firma\.pdf/.test(fragen.at(-1)!.prompt), "Vorlage mit Briefbogen aus dem Chat-Anhang angelegt; die Rückfrage nennt die Datei");
const perHandle = await ruf("dokument_vorlagen", { aktion: "aendern", vorlage: "Hausbrief", briefbogen: angehaengt.id, schrift: { groesse: 10 } });
check(perHandle.ok === true && perHandle.vorlage.schrift.groesse === 10 && perHandle.vorlage.schrift.art === "helvetica" && fragen.at(-1)!.kind === "mutating", "ändern fragt (Klasse mutating); Anhang auch über sein Handle, Teilangabe der Schrift");
const perPfad = await ruf("dokument_vorlagen", { aktion: "aendern", vorlage: "hausbrief", briefbogen: bogenPfad, briefbogenSeiten: "erste" });
check(perPfad.ok === true && perPfad.vorlage.briefbogen.seiten === "erste" && perPfad.vorlage.briefbogen.name === "briefbogen.pdf", "Briefbogen aus einem lokalen Pfad");
const unbekannt = await ruf("dokument_vorlagen", { aktion: "aendern", vorlage: "hausbrief", briefbogen: "gibt-es-nicht.pdf" });
check(unbekannt.ok === false && Array.isArray(unbekannt.kandidaten), "unbekannter Anhang: Fehler mit den vorhandenen Dateien, keine Rückfrage");
const gezeigt = await ruf("dokument_vorlagen", { aktion: "zeigen" });
const einzeln = await ruf("dokument_vorlagen", { aktion: "zeigen", vorlage: "hausbrief" });
check(gezeigt.anzahl === 1 && gezeigt.vorlagen[0].rechenblaetter.join() === "Modellrechnung" && einzeln.vorlage.rechenblaetter[0].zeilen.length === blatt.length, "zeigen: Liste und einzelne Vorlage, ohne Rückfrage");
check(einzeln.vorlage.rechenblaetter[0].eingangsgroessen.join() === "monatsbeitrag,nachlass,laufzeitMonate", `zeigen nennt, welche Angaben ein Rechenblatt braucht: ${einzeln.vorlage.rechenblaetter[0].eingangsgroessen.join(", ")}`);
const ohneBogen = await ruf("dokument_vorlagen", { aktion: "anlegen", name: "Ohne Bogen", briefbogenSeiten: "erste" });
check(ohneBogen.ok === false && /keinen Briefbogen/.test(ohneBogen.error) && speicher.liste().length === 1, "Angabe zu den Seiten des Briefbogens ohne Briefbogen: Fehler statt stiller Wirkungslosigkeit");

const vorher = fragen.length;
const erzeugt = await ruf("dokument_erzeugen", {
  empfaenger: anschrift,
  ortDatum: "Köln, 12. Dezember 2026",
  betreff: "Ihre Modellrechnung",
  anrede: "Sehr geehrter Herr Großmann,",
  inhalt: [{ art: "absatz", text: "anbei Ihre Rechnung.\n\nSie gilt vier Wochen." }, { art: "rechenblatt", name: "Modellrechnung", eingaben }, { art: "qr", inhalt: qrInhalt, beschriftung: "Termin buchen" }, { art: "trennlinie" }],
  grussformel: "Mit freundlichen Grüßen",
  unterschrift: "Erika Muster\nVorstand",
});
check(erzeugt.ok === true && /^dok-/.test(erzeugt.dokumentId) && erzeugt.seiten === 1 && /^[0-9a-f]{64}$/.test(erzeugt.pruefsumme) && erzeugt.fassung === 1 && erzeugt.vorlage === "hausbrief" && fragen.length === vorher, `dokument_erzeugen: ${erzeugt.dokumentId}, ${erzeugt.seiten} Seite, ohne Rückfrage`);
check(existsSync(erzeugt.pfad) && erzeugt.pfad === join(daten, "dokumente", `${erzeugt.dokumentId}.pdf`) && erzeugt.link.includes(`avafile:${erzeugt.pfad}`) && erzeugt.link.startsWith("[📄 Ihre Modellrechnung öffnen]("), `Datei liegt in der Ablage, Link zum Öffnen: ${erzeugt.link.slice(0, 48)}…`);
const erzeugtText = (await lesen(readFileSync(erzeugt.pfad))).text.join("\n").replaceAll(GESCHUETZT, " ");
check(["Ihre Modellrechnung", "Zu zahlen", "1.206,29 €", "Sie gilt vier Wochen.", "Erika Muster", "Vorstand", "BRIEFKOPF SEITE EINS", "Termin buchen"].every((t) => erzeugtText.includes(t)), "Inhalt, gerechnete Tabelle, Unterschrift und Briefbogen stehen im PDF");
const ohneAngabe = await ruf("dokument_erzeugen", { betreff: "x", inhalt: [{ art: "rechenblatt", name: "Modellrechnung", eingaben: { monatsbeitrag: 100 } }] });
check(ohneAngabe.ok === false && ohneAngabe.fehlendeAngaben.includes("nachlass") && ohneAngabe.fehlendeAngaben.includes("laufzeitMonate") && /nicht schätzen/.test(ohneAngabe.hinweis), `fehlende Angabe im Werkzeug: Fehler mit Namen (${ohneAngabe.fehlendeAngaben?.join(", ")}), kein Dokument`);
const geaendert = await ruf("dokument_erzeugen", { ersetzt: erzeugt.dokumentId, empfaenger: anschrift, betreff: "Ihre Modellrechnung", text: "Neue Fassung mit anderem Text.", inDownloads: true });
check(geaendert.ok === true && geaendert.fassung === 2 && geaendert.vorgaengerId === erzeugt.dokumentId && existsSync(erzeugt.pfad) && existsSync(geaendert.downloadPfad) && geaendert.downloadPfad.startsWith(join(daten, "downloads")), "Änderung: neue Fassung, alte bleibt; Kopie mit lesbarem Namen in Downloads");
const nochmal = await ruf("dokument_erzeugen", { ersetzt: geaendert.dokumentId, empfaenger: anschrift, betreff: "Ihre Modellrechnung", text: "Neue Fassung mit anderem Text." });
check(nochmal.ok === true && nochmal.unveraendert === true && nochmal.dokumentId === geaendert.dokumentId && nochmal.pruefsumme === geaendert.pruefsumme, "gleicher Inhalt noch einmal: dieselbe Prüfsumme, keine weitere Fassung");
const falscheVorlage = await ruf("dokument_erzeugen", { vorlage: "Unbekannt", text: "x" });
const schlicht = await ruf("dokument_erzeugen", { vorlage: "keine", betreff: "Notiz", text: "Ohne Vorlage." });
check(falscheVorlage.ok === false && falscheVorlage.vorlagen.join() === "Hausbrief" && schlicht.ok === true && schlicht.vorlage === null, "unbekannte Vorlage: Fehler mit den vorhandenen; \"keine\" erzeugt ein schlichtes Dokument");
const liste = await ruf("dokumente_liste", {});
const gesucht = await ruf("dokumente_liste", { suche: "großmann" });
const detail = await ruf("dokumente_liste", { dokumentId: geaendert.dokumentId });
check(liste.anzahl === 3 && gesucht.anzahl === 2 && gesucht.dokumente.every((d: any) => d.link.includes("avafile:")) && detail.dokument.fassung === 2 && detail.fruehereFassungen.length === 1 && detail.fruehereFassungen[0].dokumentId === erzeugt.dokumentId, "dokumente_liste: alle, Suche nach Empfänger, einzelnes Dokument mit früherer Fassung");
const geloescht = await ruf("dokument_vorlagen", { aktion: "loeschen", vorlage: "Hausbrief" });
check(geloescht.ok === true && fragen.at(-1)!.kind === "destructive" && speicher.liste().length === 0 && existsSync(erzeugt.pfad), "löschen fragt (Klasse destructive); erzeugte Dokumente bleiben");
const ungueltig = await wirft(() => ruf("dokument_vorlagen", { aktion: "sprengen" }), /invalid args/);
check(ungueltig.ok, "ungültige Argumente scheitern an der Prüfung");

if (fails > 0) { console.log(`\n${fails} Fehler`); process.exit(1); }
console.log("\nDokument ok");
