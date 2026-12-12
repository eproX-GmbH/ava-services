// Bilanz-Kennzahlen aus gespeicherten Abschlussbloecken (docs/PLAN_KONTAKTSTRECKE.md KS3 Punkt 4).
// Laeuft ohne Datenbank. Die Beispiele sind in der Form gebaut, in der der Producer
// company-publication die Bloecke ablegt (dom-walker.ts: Markdown-Tabelle mit Kopfzeile,
// Trennzeile und einer Zeile je Tabellenzeile; Prosa als ein Absatz je Block). Die Zahlen
// sind erfunden, aber in sich stimmig (Summen gehen auf).

import assert from "node:assert/strict";
// Das Gateway uebersetzt nach CommonJS, deshalb liegen die Exporte am Standard-Export.
import B from "../src/lib/kontaktstrecke/bilanz.ts";
const { bilanzAusText, leseZahl, eigenkapitalquote, ergebnisPositiv, trendBilanzsumme, ladeBilanzKennzahlen, BILANZ_FELDER } = B;

let fehler = 0;
function pruefe(name, fn) {
  try { fn(); console.log(`  ok   ${name}`); }
  catch (e) { fehler++; console.log(`  FEHL ${name}\n       ${String(e.message).split("\n").slice(0, 6).join("\n       ")}`); }
}
async function pruefeAsync(name, fn) {
  try { await fn(); console.log(`  ok   ${name}`); }
  catch (e) { fehler++; console.log(`  FEHL ${name}\n       ${String(e.message).split("\n").slice(0, 6).join("\n       ")}`); }
}

/** Tabelle so, wie tabelleZuMarkdown im DOM-Walker sie schreibt. */
function tab(kopf, ...zeilen) {
  const z = (c) => `| ${c.join(" | ")} |`;
  return [z(kopf), z(kopf.map(() => "---")), ...zeilen.map(z)].join("\n");
}
const DOK = (j) => `Jahresabschluss zum Geschäftsjahr vom 01.01.${j} bis zum 31.12.${j}`;
let ordinal = 0;
const tabelle = (text, jahr = 2023) => ({ type: "table", text, year: jahr, docName: DOK(jahr), sourceUrl: `https://www.unternehmensregister.de/beispiel/${jahr}`, ordinal: ordinal++ });
const absatz = (text, jahr = 2023) => ({ type: "text", text, year: jahr, docName: DOK(jahr), sourceUrl: `https://www.unternehmensregister.de/beispiel/${jahr}`, ordinal: ordinal++ });
const w = (x) => (x === null ? null : x.wert);

// ── 1. Verkuerzte Bilanz einer kleinen GmbH (ohne GuV) ───────────────────────
// Kopf "31.12.2023EUR": Im Register steht ein Zeilenumbruch zwischen Datum und Einheit,
// der Walker liest textContent, der Umbruch faellt ersatzlos weg.
const KLEIN_AKTIVA = tab(
  ["", "31.12.2023EUR", "31.12.2022EUR"],
  ["A. Anlagevermögen", "12.500,00", "15.000,00"],
  ["B. Umlaufvermögen", "310.250,45", "280.100,10"],
  ["I. Vorräte", "40.000,00", "35.000,00"],
  ["II. Forderungen und sonstige Vermögensgegenstände", "120.250,45", "110.100,10"],
  ["III. Kassenbestand, Bundesbankguthaben, Guthaben bei Kreditinstituten und Schecks", "150.000,00", "135.000,00"],
  ["C. Rechnungsabgrenzungsposten", "1.249,55", "899,90"],
  ["Bilanzsumme, Summe Aktiva", "324.000,00", "296.000,00"],
);
const KLEIN_PASSIVA = tab(
  ["", "31.12.2023EUR", "31.12.2022EUR"],
  ["A. Eigenkapital", "140.000,00", "115.000,00"],
  ["I. gezeichnetes Kapital", "25.000,00", "25.000,00"],
  ["II. Gewinnvortrag", "90.000,00", "70.000,00"],
  ["III. Jahresüberschuss", "25.000,00", "20.000,00"],
  ["B. Rückstellungen", "34.000,00", "31.000,00"],
  ["C. Verbindlichkeiten", "150.000,00", "150.000,00"],
  ["davon mit einer Restlaufzeit bis zu einem Jahr", "90.000,00", "85.000,00"],
  ["Bilanzsumme, Summe Passiva", "324.000,00", "296.000,00"],
);
const kleineGmbh = () => [
  absatz("Die Gesellschaft ist eine kleine Kapitalgesellschaft im Sinne des § 267 Abs. 1 HGB. Von den Erleichterungen der §§ 274a, 288 HGB wurde Gebrauch gemacht."),
  tabelle(KLEIN_AKTIVA),
  tabelle(KLEIN_PASSIVA),
  absatz("Die Verbindlichkeiten haben in Höhe von EUR 90.000,00 eine Restlaufzeit bis zu einem Jahr."),
];

console.log("1. Verkürzte Bilanz einer kleinen GmbH");
pruefe("alle Posten des Geschäftsjahres, Herkunft je Wert", () => {
  const r = bilanzAusText(kleineGmbh());
  assert.equal(r.jahr, 2023);
  assert.deepEqual(
    Object.fromEntries(BILANZ_FELDER.map((f) => [f, w(r[f])])),
    { eigenkapital: 140000, gezeichnetesKapital: 25000, gewinnVerlustvortrag: 90000, jahresergebnis: 25000, bilanzgewinn: null, liquideMittel: 150000, rueckstellungen: 34000, pensionsrueckstellungen: null, verbindlichkeiten: 150000, bilanzsumme: 324000, umsatz: null },
  );
  assert.deepEqual(r.eigenkapital, { wert: 140000, einheit: "EUR", jahr: 2023, zeile: "A. Eigenkapital | 140.000,00 | 115.000,00", herkunft: "tabelle" });
  assert.match(r.liquideMittel.zeile, /^III\. Kassenbestand, Bundesbankguthaben/);
  assert.equal(r.guvVorhanden, false, "keine GuV: verkürzte Bilanz");
  assert.deepEqual(r.hinweise, []);
});
pruefe("Vorjahresspalte getrennt, mit eigenem Jahr", () => {
  const v = bilanzAusText(kleineGmbh()).vorjahr;
  assert.equal(v.jahr, 2022);
  assert.equal(v.eigenkapital.wert, 115000);
  assert.equal(v.eigenkapital.jahr, 2022);
  assert.equal(v.jahresergebnis.wert, 20000);
  assert.equal(v.liquideMittel.wert, 135000);
  assert.equal(v.bilanzsumme.wert, 296000);
});
pruefe("„davon“-Vermerk zählt nicht als Verbindlichkeiten", () => {
  assert.equal(bilanzAusText(kleineGmbh()).verbindlichkeiten.wert, 150000);
});

// ── 2. Mittelgrosse GmbH mit GuV, ausfuehrliches Format ──────────────────────
// Kopf aus zwei Kopfzeilen (Datum, Einheit), vom Walker je Spalte mit " / " verbunden.
// Abschnittskoepfe ohne Wert, Summen in Zeilen ohne Bezeichnung.
const KOPF_M = ["", "31.12.2023 / EUR", "31.12.2022 / EUR"];
const MITTEL_AKTIVA = tab(
  KOPF_M,
  ["A. Anlagevermögen", "", ""],
  ["I. Immaterielle Vermögensgegenstände", "85.400,00", "102.300,00"],
  ["II. Sachanlagen", "2.310.750,50", "2.150.600,00"],
  ["III. Finanzanlagen", "150.000,00", "150.000,00"],
  ["", "2.546.150,50", "2.402.900,00"],
  ["B. Umlaufvermögen", "", ""],
  ["I. Vorräte", "1.840.300,25", "1.705.100,75"],
  ["II. Forderungen und sonstige Vermögensgegenstände", "2.105.900,10", "1.930.450,30"],
  ["III. Kassenbestand, Bundesbankguthaben, Guthaben bei Kreditinstituten und Schecks", "1.234.567,89", "987.654,32"],
  ["", "5.180.768,24", "4.623.205,37"],
  ["C. Rechnungsabgrenzungsposten", "43.081,26", "38.894,63"],
  ["", "7.770.000,00", "7.065.000,00"],
);
const MITTEL_PASSIVA = tab(
  KOPF_M,
  ["A. Eigenkapital", "", ""],
  ["I. Gezeichnetes Kapital", "500.000,00", "500.000,00"],
  ["II. Kapitalrücklage", "250.000,00", "250.000,00"],
  ["III. Gewinnrücklagen", "", ""],
  ["1. gesetzliche Rücklage", "50.000,00", "50.000,00"],
  ["2. andere Gewinnrücklagen", "400.000,00", "400.000,00"],
  ["", "450.000,00", "450.000,00"],
  ["IV. Gewinnvortrag", "1.310.000,00", "1.050.000,00"],
  ["V. Jahresüberschuss", "412.345,67", "260.000,00"],
  ["", "2.922.345,67", "2.510.000,00"],
  ["B. Rückstellungen", "", ""],
  ["1. Rückstellungen für Pensionen und ähnliche Verpflichtungen", "640.000,00", "610.000,00"],
  ["2. Steuerrückstellungen", "85.000,00", "70.000,00"],
  ["3. Sonstige Rückstellungen", "395.000,00", "360.000,00"],
  ["", "1.120.000,00", "1.040.000,00"],
  ["C. Verbindlichkeiten", "", ""],
  ["1. Verbindlichkeiten gegenüber Kreditinstituten", "1.900.000,00", "2.000.000,00"],
  ["2. Verbindlichkeiten aus Lieferungen und Leistungen", "1.250.654,33", "1.100.000,00"],
  ["3. Sonstige Verbindlichkeiten", "560.000,00", "400.000,00"],
  ["- davon aus Steuern EUR 120.000,00 (Vj. EUR 95.000,00)", "", ""],
  ["", "3.710.654,33", "3.500.000,00"],
  ["D. Rechnungsabgrenzungsposten", "17.000,00", "15.000,00"],
  ["", "7.770.000,00", "7.065.000,00"],
);
const MITTEL_GUV = tab(
  ["", "01.01.2023 - 31.12.2023 / EUR", "01.01.2022 - 31.12.2022 / EUR"],
  ["1. Umsatzerlöse", "18.450.300,00", "16.980.000,00"],
  ["2. Erhöhung des Bestands an fertigen und unfertigen Erzeugnissen", "120.000,00", "80.000,00"],
  ["3. Sonstige betriebliche Erträge", "210.500,00", "190.000,00"],
  ["4. Materialaufwand", "9.800.000,00", "9.100.000,00"],
  ["5. Personalaufwand", "5.600.000,00", "5.300.000,00"],
  ["6. Abschreibungen auf immaterielle Vermögensgegenstände des Anlagevermögens und Sachanlagen", "610.000,00", "580.000,00"],
  ["7. Sonstige betriebliche Aufwendungen", "2.150.000,00", "1.890.000,00"],
  ["8. Zinsen und ähnliche Aufwendungen", "62.000,00", "70.000,00"],
  ["9. Steuern vom Einkommen und vom Ertrag", "140.454,33", "45.000,00"],
  ["10. Ergebnis nach Steuern", "418.345,67", "265.000,00"],
  ["11. Sonstige Steuern", "6.000,00", "5.000,00"],
  ["12. Jahresüberschuss", "412.345,67", "260.000,00"],
);
// Anhang: Spiegel mit denselben Bezeichnungen, aber anderer Spaltenbedeutung.
const RUECKSTELLUNGSSPIEGEL = tab(
  ["", "Stand 01.01.2023 EUR", "Verbrauch EUR", "Auflösung EUR", "Zuführung EUR", "Stand 31.12.2023 EUR"],
  ["Rückstellungen für Pensionen und ähnliche Verpflichtungen", "610.000,00", "20.000,00", "0,00", "50.000,00", "640.000,00"],
  ["Steuerrückstellungen", "70.000,00", "70.000,00", "0,00", "85.000,00", "85.000,00"],
  ["Sonstige Rückstellungen", "360.000,00", "300.000,00", "10.000,00", "345.000,00", "395.000,00"],
  ["Rückstellungen", "1.040.000,00", "390.000,00", "10.000,00", "480.000,00", "1.120.000,00"],
);
const VERBINDLICHKEITENSPIEGEL = tab(
  ["", "Gesamt 31.12.2023 EUR", "davon Restlaufzeit bis 1 Jahr EUR", "davon Restlaufzeit über 5 Jahre EUR"],
  ["Verbindlichkeiten gegenüber Kreditinstituten", "1.900.000,00", "400.000,00", "500.000,00"],
  ["Verbindlichkeiten aus Lieferungen und Leistungen", "1.250.654,33", "1.250.654,33", "0,00"],
  ["Eigenkapital", "1,00", "2,00", "3,00"],
  ["Verbindlichkeiten", "3.710.654,33", "2.210.654,33", "500.000,00"],
);
const mittlereGmbh = () => [
  tabelle(MITTEL_AKTIVA),
  tabelle(MITTEL_PASSIVA),
  tabelle(MITTEL_GUV),
  absatz("Die Rückstellungen für Pensionen wurden nach dem Anwartschaftsbarwertverfahren unter Verwendung der Richttafeln 2018 G bewertet."),
  tabelle(RUECKSTELLUNGSSPIEGEL),
  tabelle(VERBINDLICHKEITENSPIEGEL),
];

console.log("2. Mittelgroße GmbH mit GuV (ausführliches Format)");
pruefe("Summen aus Zeilen ohne Bezeichnung, nur wenn sie rechnerisch aufgehen", () => {
  const r = bilanzAusText(mittlereGmbh());
  assert.equal(r.eigenkapital.wert, 2922345.67);
  assert.match(r.eigenkapital.zeile, /^A\. Eigenkapital … 2\.922\.345,67/);
  assert.equal(r.rueckstellungen.wert, 1120000);
  assert.equal(r.verbindlichkeiten.wert, 3710654.33);
  assert.equal(r.vorjahr.eigenkapital.wert, 2510000);
  assert.equal(r.vorjahr.rueckstellungen.wert, 1040000);
  assert.equal(r.vorjahr.verbindlichkeiten.wert, 3500000);
});
pruefe("Einzelposten, Pensionsrückstellungen, Tausenderpunkte", () => {
  const r = bilanzAusText(mittlereGmbh());
  assert.equal(r.gezeichnetesKapital.wert, 500000);
  assert.equal(r.gewinnVerlustvortrag.wert, 1310000);
  assert.equal(r.pensionsrueckstellungen.wert, 640000);
  assert.equal(r.liquideMittel.wert, 1234567.89);
  assert.equal(r.vorjahr.pensionsrueckstellungen.wert, 610000);
  assert.equal(r.vorjahr.liquideMittel.wert, 987654.32);
});
pruefe("Bilanzsumme ohne Bezeichnung: Aktiv- und Passivseite stimmen überein", () => {
  const r = bilanzAusText(mittlereGmbh());
  assert.equal(r.bilanzsumme.wert, 7770000);
  assert.equal(r.vorjahr.bilanzsumme.wert, 7065000);
  // Nur eine Seite: keine Gegenprobe, also offen.
  const nurPassiva = bilanzAusText([tabelle(MITTEL_PASSIVA)]);
  assert.equal(nurPassiva.bilanzsumme, null);
  assert.equal(nurPassiva.eigenkapital.wert, 2922345.67);
});
pruefe("GuV erkannt: Umsatz und Jahresüberschuss, Bilanz und GuV einig", () => {
  const r = bilanzAusText(mittlereGmbh());
  assert.equal(r.guvVorhanden, true);
  assert.equal(r.umsatz.wert, 18450300);
  assert.equal(r.jahresergebnis.wert, 412345.67);
  assert.equal(r.vorjahr.umsatz.wert, 16980000);
  assert.equal(r.vorjahr.jahresergebnis.wert, 260000);
});
pruefe("Spiegel im Anhang (Zuführung, Restlaufzeit) werden nicht als Bilanz gelesen", () => {
  const nurSpiegel = bilanzAusText([tabelle(RUECKSTELLUNGSSPIEGEL), tabelle(VERBINDLICHKEITENSPIEGEL)]);
  for (const f of BILANZ_FELDER) assert.equal(nurSpiegel[f], null, f);
  assert.equal(nurSpiegel.vorjahr, null);
});

// ── 3. Angaben in TEUR ───────────────────────────────────────────────────────
const TEUR_AKTIVA = tab(
  ["TEUR", "Anhang", "31.12.2023", "31.12.2022"],
  ["A. Anlagevermögen", "(1)", "6.100", "6.300"],
  ["B. Umlaufvermögen", "", "5.360", "5.170"],
  ["I. Vorräte", "(2)", "2.200", "2.100"],
  ["II. Forderungen und sonstige Vermögensgegenstände", "(3)", "2.250", "2.270"],
  ["III. Flüssige Mittel", "", "910", "800"],
  ["C. Rechnungsabgrenzungsposten", "", "40", "30"],
  ["Summe Aktiva", "", "11.500", "11.500"],
);
const TEUR_PASSIVA = tab(
  ["TEUR", "Anhang", "31.12.2023", "31.12.2022"],
  ["A. Eigenkapital", "(5)", "4.210", "3.980"],
  ["I. Gezeichnetes Kapital", "", "1.000", "1.000"],
  ["II. Gewinnrücklagen", "", "2.500", "2.500"],
  ["III. Bilanzgewinn", "", "710", "480"],
  ["B. Rückstellungen", "(6)", "1.350", "1.290"],
  ["1. Rückstellungen für Pensionen und ähnliche Verpflichtungen", "", "820", "790"],
  ["2. Übrige Rückstellungen", "", "530", "500"],
  ["C. Verbindlichkeiten", "(7)", "5.940", "6.230"],
  ["Summe Passiva", "", "11.500", "11.500"],
);

console.log("3. Angaben in TEUR");
pruefe("TEUR in der Kopfecke, Anhang-Spalte bleibt außen vor", () => {
  const r = bilanzAusText([tabelle(TEUR_AKTIVA), tabelle(TEUR_PASSIVA)]);
  assert.equal(r.eigenkapital.wert, 4210000);
  assert.equal(r.eigenkapital.einheit, "EUR");
  assert.equal(r.rueckstellungen.wert, 1350000);
  assert.equal(r.pensionsrueckstellungen.wert, 820000);
  assert.equal(r.verbindlichkeiten.wert, 5940000);
  assert.equal(r.liquideMittel.wert, 910000);
  assert.equal(r.bilanzsumme.wert, 11500000);
  assert.equal(r.vorjahr.eigenkapital.wert, 3980000);
});
pruefe("T€ je Spalte im Kopf", () => {
  const p = tab(["", "31.12.2023 / T€", "31.12.2022 / T€"], ["A. Eigenkapital", "4.210", "3.980"], ["B. Rückstellungen", "1.350", "1.290"], ["C. Verbindlichkeiten", "5.940", "6.230"], ["Bilanzsumme", "11.500", "11.500"]);
  const r = bilanzAusText([tabelle(p)]);
  assert.equal(r.eigenkapital.wert, 4210000);
  assert.equal(r.bilanzsumme.wert, 11500000);
});
pruefe("Mio. € mit Nachkommastelle, nackte Jahreszahlen als Kopf", () => {
  const p = tab(["Mio. €", "2023", "2022"], ["Eigenkapital", "12,3", "11,8"], ["Rückstellungen", "8,1", "7,2"], ["Verbindlichkeiten", "20,1", "19,0"], ["Bilanzsumme", "40,5", "38,0"]);
  const r = bilanzAusText([tabelle(p)]);
  assert.equal(r.eigenkapital.wert, 12300000);
  assert.equal(r.vorjahr.verbindlichkeiten.wert, 19000000);
});
pruefe("Nur Bilanzgewinn (nach Ergebnisverwendung): Jahresergebnis bleibt offen", () => {
  const r = bilanzAusText([tabelle(TEUR_AKTIVA), tabelle(TEUR_PASSIVA)]);
  assert.equal(r.bilanzgewinn.wert, 710000);
  assert.equal(r.vorjahr.bilanzgewinn.wert, 480000);
  assert.equal(r.jahresergebnis, null, "Veränderung des Bilanzgewinns ist kein Jahresergebnis");
  assert.equal(r.vorjahr.jahresergebnis, null);
});

// Geschaeftsjahr in EUR mit Vorspalte und Hauptspalte, Vorjahr in TEUR. Im Register spannt
// "31.12.2023" zwei Spalten; colspan geht beim Speichern verloren, das Vorjahresdatum rutscht
// ueber die Hauptspalte, die letzte Spalte behaelt nur ihre Einheit.
const KOPF_GEMISCHT = ["", "31.12.2023 / EUR", "31.12.2022 / EUR", "TEUR"];
const GEMISCHT_AKTIVA = tab(
  KOPF_GEMISCHT,
  ["A. Anlagevermögen", "", "600.000,00", "580"],
  ["B. Umlaufvermögen", "", "", ""],
  ["I. Vorräte", "500.000,00", "", "450"],
  ["II. Forderungen und sonstige Vermögensgegenstände", "550.000,00", "", "520"],
  ["III. Kassenbestand und Guthaben bei Kreditinstituten", "350.000,00", "1.400.000,00", "250"],
  ["", "", "2.000.000,00", "1.800"],
);
const GEMISCHT_PASSIVA = tab(
  KOPF_GEMISCHT,
  ["A. Eigenkapital", "", "", ""],
  ["I. Gezeichnetes Kapital", "100.000,00", "", "100"],
  ["II. Gewinnvortrag", "820.000,00", "", "700"],
  ["III. Jahresüberschuss", "180.000,00", "1.100.000,00", "120"],
  ["B. Rückstellungen", "", "", ""],
  ["1. Steuerrückstellungen", "40.000,00", "", "35"],
  ["2. Sonstige Rückstellungen", "160.000,00", "200.000,00", "185"],
  ["C. Verbindlichkeiten", "", "700.000,00", "660"],
  ["", "", "2.000.000,00", "1.800"],
);
pruefe("Vorspalte/Hauptspalte in EUR, Vorjahr in TEUR (verlorenes colspan)", () => {
  const r = bilanzAusText([tabelle(GEMISCHT_AKTIVA), tabelle(GEMISCHT_PASSIVA)]);
  assert.equal(r.jahr, 2023);
  assert.equal(r.eigenkapital.wert, 1100000, "Summe = zweiter Wert der letzten Unterposition");
  assert.equal(r.jahresergebnis.wert, 180000, "erster Wert der Zeile ist der Posten");
  assert.equal(r.rueckstellungen.wert, 200000);
  assert.equal(r.verbindlichkeiten.wert, 700000);
  assert.equal(r.liquideMittel.wert, 350000);
  assert.equal(r.bilanzsumme.wert, 2000000);
  assert.equal(r.vorjahr.jahr, 2022);
  assert.equal(r.vorjahr.jahresergebnis.wert, 120000, "Vorjahr in TEUR umgerechnet");
  assert.equal(r.vorjahr.verbindlichkeiten.wert, 660000);
  assert.equal(r.vorjahr.liquideMittel.wert, 250000);
  assert.equal(r.vorjahr.bilanzsumme.wert, 1800000);
  assert.equal(r.vorjahr.eigenkapital, null, "Vorjahressumme steht nirgends, also offen");
  assert.ok(r.hinweise.some((h) => /Summe für „A\. Eigenkapital“ \(2022\) nicht bestätigt/.test(h)));
});
pruefe("rowspan verschiebt die Einheitenzeile: EUR gehört zum Geschäftsjahr, TEUR zum Vorjahr", () => {
  // Erste Kopfzelle über zwei Zeilen: Die Einheiten rutschen eine Spalte nach links.
  const p = tab(["EUR", "31.12.2023 / TEUR", "31.12.2022"], ["A. Eigenkapital", "140.000,00", "115"], ["B. Rückstellungen", "34.000,00", "31"], ["C. Verbindlichkeiten", "150.000,00", "150"], ["Bilanzsumme", "324.000,00", "296"]);
  const r = bilanzAusText([tabelle(p)]);
  assert.equal(r.eigenkapital.wert, 140000);
  assert.equal(r.vorjahr.eigenkapital.wert, 115000);
});

// ── 4. Jahresfehlbetrag ──────────────────────────────────────────────────────
const fehlbetragPassiva = (zeile) =>
  tab(
    ["", "31.12.2023 EUR", "31.12.2022 EUR"],
    ["A. Eigenkapital", "18.654,33", "31.000,00"],
    ["I. Gezeichnetes Kapital", "25.000,00", "25.000,00"],
    ["II. Gewinnvortrag", "6.000,00", "2.500,00"],
    zeile,
    ["B. Rückstellungen", "4.000,00", "3.800,00"],
    ["C. Verbindlichkeiten", "41.345,67", "30.200,00"],
    ["Bilanzsumme, Summe Passiva", "64.000,00", "65.000,00"],
  );

console.log("4. Jahresfehlbetrag");
pruefe("ohne Minuszeichen gedruckt: die Bezeichnung trägt das Vorzeichen", () => {
  const r = bilanzAusText([tabelle(fehlbetragPassiva(["III. Jahresfehlbetrag", "12.345,67", "-3.500,00"]))]);
  assert.equal(r.jahresergebnis.wert, -12345.67);
  // Vorjahr: 25.000 + 2.500 + x = 31.000, also ein Überschuss von 3.500 („negativer Fehlbetrag“).
  assert.equal(r.vorjahr.jahresergebnis.wert, 3500);
});
pruefe("mit Minuszeichen gedruckt: derselbe Verlust, Vorjahresgewinn positiv", () => {
  const r = bilanzAusText([tabelle(fehlbetragPassiva(["III. Jahresfehlbetrag", "-12.345,67", "3.500,00"]))]);
  assert.equal(r.jahresergebnis.wert, -12345.67);
  assert.equal(r.vorjahr.jahresergebnis.wert, 3500);
});
pruefe("in Klammern, mit nachgestelltem Minus, als „./.“", () => {
  for (const druck of ["(12.345,67)", "12.345,67-", "./. 12.345,67", "– 12.345,67"]) {
    const r = bilanzAusText([tabelle(fehlbetragPassiva(["III. Jahresüberschuss/Jahresfehlbetrag", druck, "3.500,00"]))]);
    assert.equal(r.jahresergebnis.wert, -12345.67, druck);
    assert.equal(r.vorjahr.jahresergebnis.wert, 3500, druck);
  }
});
pruefe("Vorjahresspalte ohne Rechenprobe: Vorzeichen bleibt offen", () => {
  // Keine Eigenkapitalsumme, gegen die gerechnet werden koennte.
  const p = tab(["", "31.12.2023 EUR", "31.12.2022 EUR"], ["I. Gezeichnetes Kapital", "25.000,00", "25.000,00"], ["II. Gewinnvortrag", "6.000,00", "2.500,00"], ["III. Jahresfehlbetrag", "12.345,67", "3.500,00"], ["B. Rückstellungen", "4.000,00", "3.800,00"]);
  const r = bilanzAusText([tabelle(p)]);
  assert.equal(r.jahresergebnis.wert, -12345.67, "im Geschäftsjahr gilt die Bezeichnung");
  assert.equal(r.vorjahr.jahresergebnis, null, "3.500 unter „Jahresfehlbetrag“ kann Verlust oder Gewinn sein");
  assert.ok(r.hinweise.some((h) => /Vorzeichen in der Vorjahresspalte nicht bestimmbar \(2022\)/.test(h)));
});
pruefe("GuV endet mit Jahresfehlbetrag", () => {
  const guv = tab(["", "2023 / EUR", "2022 / EUR"], ["1. Umsatzerlöse", "810.000,00", "905.000,00"], ["2. Materialaufwand", "400.000,00", "410.000,00"], ["3. Personalaufwand", "390.000,00", "380.000,00"], ["4. Sonstige betriebliche Aufwendungen", "32.345,67", "111.500,00"], ["5. Jahresfehlbetrag", "12.345,67", "-3.500,00"]);
  const r = bilanzAusText([tabelle(fehlbetragPassiva(["III. Jahresfehlbetrag", "12.345,67", "-3.500,00"])), tabelle(guv)]);
  assert.equal(r.guvVorhanden, true);
  assert.equal(r.umsatz.wert, 810000);
  assert.equal(r.jahresergebnis.wert, -12345.67);
  assert.equal(r.vorjahr.jahresergebnis.wert, 3500, "Vorjahr aus der Bilanz bestätigt, die GuV-Zeile allein zählt dort nicht");
});

// ── 5. Nicht durch Eigenkapital gedeckter Fehlbetrag ─────────────────────────
const NGF_AKTIVA = tab(
  ["", "31.12.2023 EUR", "31.12.2022 EUR"],
  ["A. Anlagevermögen", "8.000,00", "10.000,00"],
  ["B. Umlaufvermögen", "52.000,00", "70.000,00"],
  ["I. Forderungen und sonstige Vermögensgegenstände", "40.000,00", "45.000,00"],
  ["II. Guthaben bei Kreditinstituten", "12.000,00", "25.000,00"],
  ["C. Nicht durch Eigenkapital gedeckter Fehlbetrag", "17.500,00", "0,00"],
  ["Bilanzsumme, Summe Aktiva", "77.500,00", "80.000,00"],
);
const NGF_PASSIVA = tab(
  ["", "31.12.2023 EUR", "31.12.2022 EUR"],
  ["A. Eigenkapital", "0,00", "4.500,00"],
  ["I. Gezeichnetes Kapital", "25.000,00", "25.000,00"],
  ["II. Verlustvortrag", "20.500,00", "12.000,00"],
  ["III. Jahresfehlbetrag", "22.000,00", "8.500,00"],
  ["IV. Nicht durch Eigenkapital gedeckter Fehlbetrag", "17.500,00", "0,00"],
  ["B. Rückstellungen", "5.500,00", "5.000,00"],
  ["C. Verbindlichkeiten", "72.000,00", "70.500,00"],
  ["Bilanzsumme, Summe Passiva", "77.500,00", "80.000,00"],
);

console.log("5. Nicht durch Eigenkapital gedeckter Fehlbetrag");
pruefe("wird negatives Eigenkapital, im Vorjahr (Fehlbetrag 0,00) das ausgewiesene", () => {
  const r = bilanzAusText([tabelle(NGF_AKTIVA), tabelle(NGF_PASSIVA)]);
  assert.equal(r.eigenkapital.wert, -17500);
  assert.equal(r.eigenkapital.ausFehlbetrag, true);
  assert.match(r.eigenkapital.zeile, /Nicht durch Eigenkapital gedeckter Fehlbetrag/);
  assert.equal(r.vorjahr.eigenkapital.wert, 4500);
  assert.equal(r.vorjahr.eigenkapital.ausFehlbetrag, undefined);
});
pruefe("Verlustvortrag und Jahresfehlbetrag negativ, in beiden Jahren rechnerisch bestätigt", () => {
  const r = bilanzAusText([tabelle(NGF_AKTIVA), tabelle(NGF_PASSIVA)]);
  assert.equal(r.gewinnVerlustvortrag.wert, -20500);
  assert.equal(r.jahresergebnis.wert, -22000);
  assert.equal(r.vorjahr.gewinnVerlustvortrag.wert, -12000);
  assert.equal(r.vorjahr.jahresergebnis.wert, -8500);
  assert.equal(r.liquideMittel.wert, 12000);
  assert.equal(r.bilanzsumme.wert, 77500);
});
pruefe("Eigenkapitalquote negativ, Bilanzsumme um den Fehlbetrag bereinigt", () => {
  const r = bilanzAusText([tabelle(NGF_AKTIVA), tabelle(NGF_PASSIVA)]);
  assert.equal(eigenkapitalquote(r), -0.2917); // -17.500 / (77.500 - 17.500)
  assert.equal(eigenkapitalquote(r.vorjahr), 0.0563); // 4.500 / 80.000
});

// ── 6. Vorjahresspalten ──────────────────────────────────────────────────────
const VJ_PASSIVA = tab(
  ["", "31.12.2023 EUR", "31.12.2022 EUR"],
  ["A. Eigenkapital", "40.000,00", "31.000,00"],
  ["I. Gezeichnetes Kapital", "25.000,00", "25.000,00"],
  ["II. Gewinnvortrag", "6.000,00", ""],
  ["III. Verlustvortrag", "–", "4.000,00"],
  ["IV. Jahresüberschuss", "9.000,00", "10.000,00"],
  ["B. Rückstellungen", "3.000,00", "-"],
  ["C. Verbindlichkeiten", "17.000,00", "19.000,00"],
  ["Bilanzsumme, Summe Passiva", "60.000,00", "50.000,00"],
);

console.log("6. Vorjahresspalten");
pruefe("Posten nur in einem Jahr: leere Zelle ist kein Wert, Strich ist null Euro", () => {
  const r = bilanzAusText([tabelle(VJ_PASSIVA)]);
  assert.equal(r.gewinnVerlustvortrag.wert, 6000, "Strich beim Verlustvortrag verdrängt den Gewinnvortrag nicht");
  assert.match(r.gewinnVerlustvortrag.zeile, /Gewinnvortrag/);
  assert.equal(r.vorjahr.gewinnVerlustvortrag.wert, -4000);
  assert.match(r.vorjahr.gewinnVerlustvortrag.zeile, /Verlustvortrag/);
  assert.equal(r.rueckstellungen.wert, 3000);
  assert.equal(r.vorjahr.rueckstellungen.wert, 0);
});
pruefe("Geschäftsjahr und Vorjahr werden nie vertauscht", () => {
  const r = bilanzAusText([tabelle(VJ_PASSIVA)]);
  for (const f of BILANZ_FELDER) {
    if (r[f]) assert.equal(r[f].jahr, 2023, f);
    if (r.vorjahr[f]) assert.equal(r.vorjahr[f].jahr, 2022, f);
  }
  assert.equal(r.eigenkapital.wert, 40000);
  assert.equal(r.vorjahr.eigenkapital.wert, 31000);
});
pruefe("abweichendes Geschäftsjahr: das Jahr des Stichtags zählt", () => {
  const p = tab(["", "30.06.2024 EUR", "30.06.2023 EUR"], ["A. Eigenkapital", "40.000,00", "31.000,00"], ["B. Rückstellungen", "3.000,00", "2.000,00"], ["C. Verbindlichkeiten", "17.000,00", "17.000,00"]);
  const r = bilanzAusText([{ type: "table", text: p, year: 2024, docName: "Jahresabschluss zum Geschäftsjahr vom 01.07.2023 bis zum 30.06.2024", ordinal: 1 }]);
  assert.equal(r.jahr, 2024);
  assert.equal(r.vorjahr.jahr, 2023);
});

// ── 7. Ableitung des Jahresergebnisses ───────────────────────────────────────
console.log("7. Jahresergebnis ableiten: nur wenn eindeutig");
pruefe("Bilanzgewinn mit gleichem Vortrag: nicht eindeutig, bleibt null", () => {
  const p = tab(
    ["", "31.12.2023 EUR", "31.12.2022 EUR"],
    ["A. Eigenkapital", "155.000,00", "135.000,00"],
    ["I. Gezeichnetes Kapital", "25.000,00", "25.000,00"],
    ["II. Bilanzgewinn - davon Gewinnvortrag EUR 110.000,00 (Vj. EUR 110.000,00)", "130.000,00", "110.000,00"],
    ["B. Rückstellungen", "5.000,00", "5.000,00"],
    ["C. Verbindlichkeiten", "40.000,00", "40.000,00"],
  );
  const r = bilanzAusText([tabelle(p)]);
  assert.equal(r.bilanzgewinn.wert, 130000);
  assert.equal(r.vorjahr.bilanzgewinn.wert, 110000);
  assert.equal(r.jahresergebnis, null);
  assert.equal(r.vorjahr.jahresergebnis, null);
});
pruefe("Nur Eigenkapitalsumme in zwei Jahren (Kleinstgesellschaft): Veränderung ist kein Ergebnis", () => {
  const p = tab(["", "31.12.2023 EUR", "31.12.2022 EUR"], ["A. Eigenkapital", "155.000,00", "135.000,00"], ["B. Rückstellungen", "5.000,00", "5.000,00"], ["C. Verbindlichkeiten", "40.000,00", "40.000,00"], ["Bilanzsumme, Summe Passiva", "200.000,00", "180.000,00"]);
  const r = bilanzAusText([tabelle(p)]);
  assert.equal(r.eigenkapital.wert, 155000);
  assert.equal(r.jahresergebnis, null);
});
const ABLEITUNG = tab(
  ["", "31.12.2023 EUR", "31.12.2022 EUR"],
  ["A. Eigenkapital", "131.200,00", "110.000,00"],
  ["I. Gezeichnetes Kapital", "25.000,00", "25.000,00"],
  ["II. Kapitalrücklage", "10.000,00", "10.000,00"],
  ["III. Gewinnvortrag", "75.000,00", "60.000,00"],
  ["B. Rückstellungen", "8.800,00", "9.000,00"],
  ["C. Verbindlichkeiten", "60.000,00", "61.000,00"],
  ["Bilanzsumme, Summe Passiva", "200.000,00", "180.000,00"],
);
pruefe("Gliederung vor Ergebnisverwendung vollständig, nur die Ergebniszeile fehlt: Rest, gekennzeichnet", () => {
  const r = bilanzAusText([tabelle(ABLEITUNG)]);
  assert.equal(r.jahresergebnis.wert, 21200);
  assert.equal(r.jahresergebnis.abgeleitet, true);
  assert.equal(r.jahresergebnis.herkunft, "abgeleitet");
  assert.match(r.jahresergebnis.ableitung, /Eigenkapital abzüglich/);
  assert.match(r.jahresergebnis.zeile, /^A\. Eigenkapital/);
  assert.equal(r.vorjahr.jahresergebnis.wert, 15000);
  assert.equal(r.vorjahr.jahresergebnis.abgeleitet, true);
  assert.equal(r.eigenkapital.abgeleitet, undefined, "abgelesene Werte tragen das Kennzeichen nicht");
});
pruefe("unbekannte Zeile im Eigenkapital: keine Ableitung", () => {
  const p = ABLEITUNG.replace("| III. Gewinnvortrag | 75.000,00 | 60.000,00 |", "| III. Gewinnvortrag | 75.000,00 | 60.000,00 |\n| IV. Ausgleichsposten für eigene Anteile | 1.200,00 | 0,00 |");
  assert.equal(bilanzAusText([tabelle(p)]).jahresergebnis, null);
});
pruefe("Satz im Anhang nennt das Jahresergebnis ausdrücklich (Herkunft: text)", () => {
  const bilanz = tab(["", "31.12.2023 EUR", "31.12.2022 EUR"], ["A. Eigenkapital", "155.000,00", "135.000,00"], ["I. Gezeichnetes Kapital", "25.000,00", "25.000,00"], ["II. Bilanzgewinn", "130.000,00", "110.000,00"], ["B. Rückstellungen", "5.000,00", "5.000,00"]);
  const r = bilanzAusText([tabelle(bilanz), absatz("Der Jahresüberschuss des Geschäftsjahres 2023 beträgt 20.000,00 EUR und wird auf neue Rechnung vorgetragen.")]);
  assert.equal(r.jahresergebnis.wert, 20000);
  assert.equal(r.jahresergebnis.herkunft, "text");
  assert.match(r.jahresergebnis.zeile, /Jahresüberschuss des Geschäftsjahres 2023 beträgt 20\.000,00 EUR/);
  assert.equal(r.vorjahr.jahresergebnis, null, "der Satz gilt nur für das Geschäftsjahr");
  const fehl = bilanzAusText([tabelle(bilanz), absatz("Die Geschäftsführung schlägt vor, den Jahresfehlbetrag in Höhe von EUR 7.250,50 auf neue Rechnung vorzutragen.")]);
  assert.equal(fehl.jahresergebnis.wert, -7250.5);
});
pruefe("Sätze mit Vorjahresbezug, anderem Jahr oder Rundung zählen nicht", () => {
  const bilanz = tab(["", "31.12.2023 EUR", "31.12.2022 EUR"], ["A. Eigenkapital", "155.000,00", "135.000,00"], ["I. Gezeichnetes Kapital", "25.000,00", "25.000,00"], ["II. Bilanzgewinn", "130.000,00", "110.000,00"], ["B. Rückstellungen", "5.000,00", "5.000,00"]);
  for (const satz of [
    "Der Jahresüberschuss des Vorjahres in Höhe von EUR 15.000,00 wurde an die Gesellschafter ausgeschüttet.",
    "Der Jahresüberschuss des Geschäftsjahres 2022 beträgt 15.000,00 EUR.",
    "Wir erzielten einen Jahresüberschuss von rund 1,2 Mio. € und liegen damit über Plan.",
    "Der Jahresüberschuss von 20.000,00 EUR und der Jahresüberschuss von 21.000,00 EUR stehen im Widerspruch.",
  ]) {
    assert.equal(bilanzAusText([tabelle(bilanz), absatz(satz)]).jahresergebnis, null, satz);
  }
});

// ── 8. Randfaelle ────────────────────────────────────────────────────────────
console.log("8. Randfälle");
pruefe("Fußnotenziffern an der Bezeichnung und Anhang-Spalte ohne Kopf", () => {
  const p = tab(
    ["", "", "31.12.2023 EUR", "31.12.2022 EUR"],
    ["A. Eigenkapital 1)", "4", "210.000,00", "190.000,00"],
    ["B. Rückstellungen ²", "5", "45.000,00", "40.000,00"],
    ["C. Verbindlichkeiten (3)", "6", "245.000,00", "270.000,00"],
    ["Summe Passiva", "", "500.000,00", "500.000,00"],
  );
  const r = bilanzAusText([tabelle(p)]);
  assert.equal(r.eigenkapital.wert, 210000);
  assert.equal(r.rueckstellungen.wert, 45000);
  assert.equal(r.verbindlichkeiten.wert, 245000);
  assert.equal(r.vorjahr.verbindlichkeiten.wert, 270000);
  assert.equal(r.bilanzsumme.wert, 500000);
});
pruefe("Anhang-Ziffer in einer Zeile ohne Betrag wird nie zum Betrag", () => {
  // Kopf kuerzer als die Zeilen: Das Datum des Geschaeftsjahres steht ueber der Ziffernspalte.
  const p = tab(
    ["", "31.12.2023 / EUR", "31.12.2022 / EUR", ""],
    ["A. Eigenkapital", "(5)", "", ""],
    ["I. Gezeichnetes Kapital", "", "100.000,00", "100.000,00"],
    ["II. Gewinnvortrag", "", "820.000,00", "700.000,00"],
    ["III. Jahresüberschuss", "", "180.000,00", "120.000,00"],
    ["", "", "1.100.000,00", "920.000,00"],
    ["B. Rückstellungen", "(6)", "200.000,00", "185.000,00"],
    ["C. Verbindlichkeiten", "(7)", "700.000,00", "695.000,00"],
    ["", "", "2.000.000,00", "1.800.000,00"],
  );
  const r = bilanzAusText([tabelle(p)]);
  assert.equal(r.eigenkapital.wert, 1100000, "nicht minus 5");
  assert.equal(r.rueckstellungen.wert, 200000);
  assert.equal(r.vorjahr.eigenkapital.wert, 920000);
  assert.equal(r.vorjahr.verbindlichkeiten.wert, 695000);
});
pruefe("Schreibvarianten der Posten; ähnlich klingende Zeilen zählen nicht", () => {
  const aktiva = tab(["", "31.12.2023 EUR", "31.12.2022 EUR"], ["A. Anlagevermögen", "400.000,00", "410.000,00"], ["B. Umlaufvermögen", "600.000,00", "540.000,00"], ["IV. Schecks, Kassenbestand, Bundesbank- und Postgiroguthaben, Guthaben bei Kreditinstituten", "80.000,00", "60.000,00"], ["Bilanzsumme Aktiva", "1.000.000,00", "950.000,00"]);
  const passiva = tab(
    ["", "31.12.2023 EUR", "31.12.2022 EUR"],
    ["A. Eigenkapital:", "300.000,00", "290.000,00"],
    ["I. Gezeichnetes Kapital (Stammkapital)", "50.000,00", "50.000,00"],
    ["II. Gewinn-/Verlustvortrag", "240.000,00", "-10.000,00"],
    ["III. Jahresüberschuss / -fehlbetrag", "10.000,00", "250.000,00"],
    ["Eigenkapitalquote in %", "30,00", "30,53"],
    ["B. Rückstellungen", "200.000,00", "190.000,00"],
    ["1. Rückstellungen für Pensionen u. ähnliche Verpflichtungen", "150.000,00", "140.000,00"],
    ["2. Sonstige Rückstellungen", "50.000,00", "50.000,00"],
    ["C. Verbindlichkeiten", "500.000,00", "470.000,00"],
    ["1. Verbindlichkeiten gegenüber Kreditinstituten", "350.000,00", "340.000,00"],
    ["2. Sonstige Verbindlichkeiten", "150.000,00", "130.000,00"],
    ["Bilanzsumme Passiva", "1.000.000,00", "950.000,00"],
  );
  const r = bilanzAusText([tabelle(aktiva), tabelle(passiva)]);
  assert.equal(r.eigenkapital.wert, 300000);
  assert.equal(r.gezeichnetesKapital.wert, 50000);
  assert.equal(r.gewinnVerlustvortrag.wert, 240000);
  assert.equal(r.vorjahr.gewinnVerlustvortrag.wert, -10000, "Doppelbezeichnung: Vorzeichen wie gedruckt");
  assert.equal(r.jahresergebnis.wert, 10000);
  assert.equal(r.pensionsrueckstellungen.wert, 150000);
  assert.equal(r.rueckstellungen.wert, 200000, "„Sonstige Rückstellungen“ ist nicht die Summe");
  assert.equal(r.verbindlichkeiten.wert, 500000, "„Verbindlichkeiten gegenüber …“ ist nicht die Summe");
  assert.equal(r.liquideMittel.wert, 80000);
  assert.equal(r.bilanzsumme.wert, 1000000);
});
pruefe("Gliederungsziffer in eigener Spalte", () => {
  const p = tab(["", "", "31.12.2023 EUR", "31.12.2022 EUR"], ["A.", "Eigenkapital", "140.000,00", "115.000,00"], ["I.", "Gezeichnetes Kapital", "25.000,00", "25.000,00"], ["B.", "Rückstellungen", "34.000,00", "31.000,00"], ["C.", "Verbindlichkeiten", "150.000,00", "150.000,00"]);
  const r = bilanzAusText([tabelle(p)]);
  assert.equal(r.eigenkapital.wert, 140000);
  assert.equal(r.gezeichnetesKapital.wert, 25000);
  assert.equal(r.vorjahr.rueckstellungen.wert, 31000);
});
pruefe("Bilanz als Textzeilen: zwei Zahlen je Zeile, Fußnoten davor", () => {
  const text = [
    "Bilanz zum 31. Dezember 2023",
    "AKTIVA 31.12.2023 EUR 31.12.2022 EUR",
    "A. Anlagevermögen 12.500,00 15.000,00",
    "B. Umlaufvermögen 310.250,45 280.100,10",
    "Kassenbestand, Guthaben bei Kreditinstituten 150.000,00 135.000,00",
    "Bilanzsumme 322.750,45 295.100,10",
    "PASSIVA 31.12.2023 EUR 31.12.2022 EUR",
    "A. Eigenkapital 1) 140.000,00 115.000,00",
    "B. Rückstellungen 3 32.750,45 30.100,10",
    "C. Verbindlichkeiten 150.000,00 150.000,00",
    "Bilanzsumme 322.750,45 295.100,10",
  ].join("\n");
  const r = bilanzAusText(text);
  assert.equal(r.jahr, 2023);
  assert.equal(r.eigenkapital.wert, 140000);
  assert.equal(r.eigenkapital.zeile, "A. Eigenkapital 1) 140.000,00 115.000,00");
  assert.equal(r.rueckstellungen.wert, 32750.45, "die 3 ist eine Fußnote, kein Betrag");
  assert.equal(r.liquideMittel.wert, 150000);
  assert.equal(r.bilanzsumme.wert, 322750.45);
  assert.equal(r.vorjahr.eigenkapital.wert, 115000);
  assert.equal(r.vorjahr.rueckstellungen.wert, 30100.1);
});
pruefe("Textzeile mit nur einer Zahl bei zwei Spalten: Lage unbekannt, kein Wert", () => {
  const text = ["PASSIVA 31.12.2023 EUR 31.12.2022 EUR", "A. Eigenkapital 140.000,00 115.000,00", "B. Rückstellungen 32.750,45", "C. Verbindlichkeiten 150.000,00 150.000,00"].join("\n");
  const r = bilanzAusText(text);
  assert.equal(r.eigenkapital.wert, 140000);
  assert.equal(r.rueckstellungen, null);
  assert.equal(r.vorjahr.rueckstellungen, null);
});
pruefe("Einheit nirgends genannt: Beträge mit Cent sind Euro, ganze Zahlen bleiben offen", () => {
  const cent = tab(["", "31.12.2023", "31.12.2022"], ["A. Eigenkapital", "140.000,00", "115.000,00"], ["B. Rückstellungen", "34.000,00", "31.000,00"], ["C. Verbindlichkeiten", "150.000,00", "150.000,00"]);
  assert.equal(bilanzAusText([tabelle(cent)]).eigenkapital.wert, 140000);
  const ganz = tab(["", "31.12.2023", "31.12.2022"], ["A. Eigenkapital", "140", "115"], ["B. Rückstellungen", "34", "31"], ["C. Verbindlichkeiten", "150", "150"]);
  const r = bilanzAusText([tabelle(ganz)]);
  assert.equal(r.eigenkapital, null, "140 könnte 140 Euro oder 140 TEUR sein");
  assert.ok(r.hinweise.some((h) => /Einheit der Spalte 2023 nicht erkennbar/.test(h)));
});
pruefe("Einheit im Satz vor der Tabelle („Angaben in TEUR“)", () => {
  const ganz = tab(["", "31.12.2023", "31.12.2022"], ["A. Eigenkapital", "140", "115"], ["B. Rückstellungen", "34", "31"], ["C. Verbindlichkeiten", "150", "150"]);
  const r = bilanzAusText([absatz("Bilanz zum 31. Dezember 2023, alle Angaben in TEUR"), tabelle(ganz)]);
  assert.equal(r.eigenkapital.wert, 140000);
});
pruefe("Passivseite ohne eigenen Kopf erbt die Spalten der Aktivseite", () => {
  const passivaOhneKopf = tab(["", "", ""], ["A. Eigenkapital", "140.000,00", "115.000,00"], ["B. Rückstellungen", "34.000,00", "31.000,00"], ["C. Verbindlichkeiten", "150.000,00", "150.000,00"], ["Bilanzsumme, Summe Passiva", "324.000,00", "296.000,00"]);
  const r = bilanzAusText([tabelle(KLEIN_AKTIVA), tabelle(passivaOhneKopf)]);
  assert.equal(r.eigenkapital.wert, 140000);
  assert.equal(r.vorjahr.eigenkapital.wert, 115000);
  // Ohne vorangehende Bilanztabelle gibt es nichts zu erben.
  assert.equal(bilanzAusText([tabelle(passivaOhneKopf)]).eigenkapital, null);
  // Geerbt wird nur von der Tabelle unmittelbar davor, nicht ueber eine fremde hinweg.
  assert.equal(bilanzAusText([tabelle(KLEIN_AKTIVA), tabelle(RUECKSTELLUNGSSPIEGEL), tabelle(passivaOhneKopf)]).eigenkapital, null);
});
pruefe("beide Seiten in einer Tabelle, Kopf wiederholt (altes Speicherformat)", () => {
  const p = tab(
    ["", "31.12.2021 €", "31.12.2020 €"],
    ["A. Anlagevermögen", "200.000,00", "210.000,00"],
    ["B. Umlaufvermögen", "300.000,00", "270.000,00"],
    ["", "500.000,00", "480.000,00"],
    ["Passiva", "", ""],
    ["", "31.12.2021 €", "31.12.2020 €"],
    ["A. Eigenkapital", "180.000,00", "170.000,00"],
    ["B. Rückstellungen", "20.000,00", "20.000,00"],
    ["C. Verbindlichkeiten", "300.000,00", "290.000,00"],
    ["", "500.000,00", "480.000,00"],
  );
  const r = bilanzAusText([tabelle(p, 2021)]);
  assert.equal(r.jahr, 2021);
  assert.equal(r.eigenkapital.wert, 180000);
  assert.equal(r.bilanzsumme.wert, 500000);
  assert.equal(r.vorjahr.bilanzsumme.wert, 480000);
});
pruefe("Testtabelle des Producers (total-assets/test-data.ts): gleiche Bilanzsumme wie dort", () => {
  const producer = `| Aktiva                                                                            | Aktiva 31.12.2020 EUR | Aktiva 31.12.2019 EUR |
| --------------------------------------------------------------------------------- | --------------------- | -------------------- |
| A. Umlaufvermögen                                                                 | 934.123,21            | 4,26                 |
| I. Vorräte            | 148.956,68           | 138,69                  |
| II. Forderungen und sonstige Vermögensgegenstände | 60.077,29           | 1.508.394,25           |
| 1. eingeforderte noch ausstehende Kapitaleinlagen | 49,52 | 4.331,86 |
| III. Kassenbestand, Bundesbankguthaben, Guthaben bei Kreditinstituten und Schecks | 173,39 | 25,75 |
| B. Rechnungsabgrenzungsposten | 81.662,64 | 895.718,74 |
| C. nicht durch Eigenkapital gedeckter Fehlbetrag | 5,29 | 525.412,06 |
| Bilanzsumme, Summe Aktiva | 647,98 | 609.746.435,16 |`;
  const r = bilanzAusText([tabelle(producer, 2020)]);
  assert.equal(r.jahr, 2020);
  assert.equal(r.bilanzsumme.wert, 647.98);
  assert.equal(r.vorjahr.bilanzsumme.wert, 609746435.16);
  assert.equal(r.liquideMittel.wert, 173.39);
  assert.equal(r.eigenkapital.wert, -5.29);
});
pruefe("zwei Bilanzen mit verschiedenen Werten im selben Dokument: Widerspruch bleibt offen", () => {
  const andere = KLEIN_PASSIVA.replace("| A. Eigenkapital | 140.000,00 | 115.000,00 |", "| A. Eigenkapital | 141.000,00 | 115.000,00 |");
  const r = bilanzAusText([tabelle(KLEIN_PASSIVA), tabelle(andere)]);
  assert.equal(r.eigenkapital, null);
  assert.equal(r.vorjahr.eigenkapital.wert, 115000, "das Vorjahr ist einig");
  assert.ok(r.hinweise.some((h) => /Widersprüchliche Werte für eigenkapital 2023/.test(h)));
});
pruefe("gerundete Mehrjahresübersicht (TEUR) widerspricht der genauen Bilanz nicht", () => {
  const uebersicht = tab(["TEUR", "2023", "2022", "2021"], ["Eigenkapital", "140", "115", "95"], ["Bilanzsumme", "324", "296", "250"], ["Jahresüberschuss", "25", "20", "12"]);
  const r = bilanzAusText([tabelle(KLEIN_AKTIVA), tabelle(KLEIN_PASSIVA), tabelle(uebersicht)]);
  assert.equal(r.eigenkapital.wert, 140000);
  assert.equal(r.eigenkapital.zeile, "A. Eigenkapital | 140.000,00 | 115.000,00", "die genauere Fundstelle gewinnt");
  assert.equal(r.bilanzsumme.wert, 324000);
});
pruefe("andere Währung: nichts gelesen", () => {
  const usd = tab(["", "31.12.2023 USD", "31.12.2022 USD"], ["A. Eigenkapital", "140.000,00", "115.000,00"], ["B. Rückstellungen", "34.000,00", "31.000,00"], ["C. Verbindlichkeiten", "150.000,00", "150.000,00"]);
  const r = bilanzAusText([tabelle(usd)]);
  assert.equal(r.eigenkapital, null);
  assert.ok(r.hinweise.some((h) => /anderer Währung/.test(h)));
});
pruefe("Posten größer als die Bilanzsumme werden verworfen", () => {
  const p = KLEIN_PASSIVA.replace("| C. Verbindlichkeiten | 150.000,00 | 150.000,00 |", "| C. Verbindlichkeiten | 1.500.000,00 | 150.000,00 |");
  const r = bilanzAusText([tabelle(KLEIN_AKTIVA), tabelle(p)]);
  assert.equal(r.verbindlichkeiten, null);
  assert.equal(r.eigenkapital, null);
  assert.equal(r.bilanzsumme.wert, 324000);
  assert.equal(r.vorjahr.verbindlichkeiten.wert, 150000);
});
pruefe("beim Speichern abgeschnittene Tabelle (12.000 Zeichen): offene Summe bleibt offen", () => {
  const zeilen = [["A. Eigenkapital", "", ""], ["I. Gezeichnetes Kapital", "500.000,00", "500.000,00"], ["II. Gewinnvortrag", "1.310.000,00", "1.050.000,00"]];
  for (let i = 0; i < 120; i++) zeilen.push([`${i + 1}. Verbindlichkeiten gegenüber verbundenen Unternehmen aus der Finanzierung der Betriebsstätte Nummer ${i + 1}`, "1.000,00", "1.000,00"]);
  const voll = tab(KOPF_M, ...zeilen, ["", "9.999.999,00", "9.999.999,00"]);
  const abgeschnitten = voll.slice(0, 12000);
  assert.equal(abgeschnitten.length, 12000);
  const r = bilanzAusText([tabelle(abgeschnitten)]);
  assert.equal(r.eigenkapital, null);
  assert.equal(r.gezeichnetesKapital.wert, 500000, "vollständige Zeilen vor dem Schnitt gelten");
  assert.ok(r.hinweise.some((h) => /abgeschnitten/.test(h)));
});
pruefe("Spalten ohne Kopf neben den Jahresspalten (Prozent, Veränderung): keine geratene Zuordnung", () => {
  // Vermoegenslage aus dem Lagebericht; die Prozentspalten haben keinen Kopf.
  const prozent = tab(
    ["", "31.12.2023 TEUR", "", "31.12.2022 TEUR", "", "Veränderung TEUR"],
    ["Anlagevermögen", "2.546", "32,8", "2.403", "34,0", "143"],
    ["Umlaufvermögen", "5.224", "67,2", "4.662", "66,0", "562"],
    ["Eigenkapital", "2.922", "37,6", "2.510", "35,5", "412"],
    ["Rückstellungen", "1.120", "14,4", "1.040", "14,7", "80"],
    ["Verbindlichkeiten", "3.728", "48,0", "3.515", "49,8", "213"],
    ["Bilanzsumme", "7.770", "100,0", "7.065", "100,0", "705"],
  );
  const r = bilanzAusText([tabelle(prozent)]);
  for (const f of BILANZ_FELDER) assert.equal(r[f], null, f);
  assert.equal(r.vorjahr, null, "35,5 % ist kein Eigenkapital des Vorjahres");
  const delta = tab(["", "31.12.2023 EUR", "31.12.2022 EUR", ""], ["A. Eigenkapital", "140.000,00", "115.000,00", "25.000,00"], ["B. Rückstellungen", "34.000,00", "31.000,00", "3.000,00"], ["C. Verbindlichkeiten", "150.000,00", "150.000,00", "0,00"], ["Bilanzsumme", "324.000,00", "296.000,00", "28.000,00"]);
  const d = bilanzAusText([tabelle(delta)]);
  assert.equal(d.eigenkapital, null);
  assert.equal(d.vorjahr, null, "die Veränderung ist kein Vorjahreswert");
});
pruefe("dieselbe Tabelle mit Kopf für Prozent und Veränderung: Jahresspalten gelesen", () => {
  const p = tab(
    ["", "31.12.2023 / TEUR", "%", "31.12.2022 / TEUR", "%", "Veränderung / TEUR"],
    ["Anlagevermögen", "2.546", "32,8", "2.403", "34,0", "143"],
    ["Umlaufvermögen", "5.224", "67,2", "4.662", "66,0", "562"],
    ["Eigenkapital", "2.922", "37,6", "2.510", "35,5", "412"],
    ["Rückstellungen", "1.120", "14,4", "1.040", "14,7", "80"],
    ["Verbindlichkeiten", "3.728", "48,0", "3.515", "49,8", "213"],
    ["Bilanzsumme", "7.770", "100,0", "7.065", "100,0", "705"],
  );
  const r = bilanzAusText([tabelle(p)]);
  assert.equal(r.eigenkapital.wert, 2922000);
  assert.equal(r.vorjahr.eigenkapital.wert, 2510000);
  assert.equal(r.vorjahr.bilanzsumme.wert, 7065000);
});
pruefe("Vor- und Hauptspalte in beiden Jahren (vier Wertspalten, colspan verloren)", () => {
  const p = tab(
    ["", "31.12.2023 / EUR", "31.12.2022 / EUR", "EUR", "EUR"],
    ["A. Eigenkapital", "", "", "", ""],
    ["I. Gezeichnetes Kapital", "100.000,00", "", "100.000,00", ""],
    ["II. Gewinnvortrag", "820.000,00", "", "700.000,00", ""],
    ["III. Verlustvortrag aus Altjahren", "", "", "5.000,00", ""],
    ["IV. Jahresüberschuss", "180.000,00", "1.100.000,00", "120.000,00", "915.000,00"],
    ["B. Rückstellungen", "", "200.000,00", "", "185.000,00"],
    ["C. Verbindlichkeiten", "", "700.000,00", "", "700.000,00"],
    ["", "", "2.000.000,00", "", "1.800.000,00"],
  );
  const r = bilanzAusText([tabelle(p)]);
  assert.equal(r.eigenkapital.wert, 1100000);
  assert.equal(r.jahresergebnis.wert, 180000);
  assert.equal(r.vorjahr.eigenkapital.wert, 915000, "100.000 + 700.000 - 5.000 + 120.000");
  assert.equal(r.vorjahr.jahresergebnis.wert, 120000, "915.000 ist die Summe, nicht das Ergebnis");
  assert.equal(r.vorjahr.rueckstellungen.wert, 185000);
});
pruefe("Kopf „Geschäftsjahr“ / „Vorjahr“ ohne Datum: Jahr aus dem Dokument", () => {
  const p = tab(["", "Geschäftsjahr / EUR", "Vorjahr / EUR"], ["A. Eigenkapital", "40.000,00", "31.000,00"], ["B. Rückstellungen", "3.000,00", "2.000,00"], ["C. Verbindlichkeiten", "17.000,00", "17.000,00"], ["Bilanzsumme, Summe Passiva", "60.000,00", "50.000,00"]);
  const r = bilanzAusText([tabelle(p)]);
  assert.equal(r.jahr, 2023);
  assert.equal(r.eigenkapital.wert, 40000);
  assert.equal(r.vorjahr.jahr, 2022);
  assert.equal(r.vorjahr.eigenkapital.wert, 31000);
  // Ohne Dokumentjahr und ohne Datum im Kopf gibt es kein Jahr, also keine Werte.
  const ohne = bilanzAusText(p);
  assert.equal(ohne.jahr, null);
  assert.equal(ohne.eigenkapital, null);
});
pruefe("Einheitenzeile nach „Passiva“ mitten in der Tabelle: Jahre bleiben, Einheit gilt neu", () => {
  const p = tab(
    ["", "31.12.2023 / EUR", "31.12.2022 / EUR"],
    ["A. Anlagevermögen", "200.000,00", "210.000,00"],
    ["B. Umlaufvermögen", "300.000,00", "270.000,00"],
    ["Bilanzsumme", "500.000,00", "480.000,00"],
    ["Passiva", "", ""],
    ["", "EUR", "TEUR"],
    ["A. Eigenkapital", "180.000,00", "170"],
    ["B. Rückstellungen", "20.000,00", "20"],
    ["C. Verbindlichkeiten", "300.000,00", "290"],
    ["Bilanzsumme", "500.000,00", "480"],
  );
  const r = bilanzAusText([tabelle(p)]);
  assert.equal(r.eigenkapital.wert, 180000);
  assert.equal(r.vorjahr.eigenkapital.wert, 170000);
  assert.equal(r.vorjahr.bilanzsumme.wert, 480000);
});
pruefe("Kapitalflussrechnung und Personengesellschaft", () => {
  const kfr = tab(["", "2023 / TEUR", "2022 / TEUR"], ["Jahresüberschuss", "412", "260"], ["Abschreibungen auf Gegenstände des Anlagevermögens", "610", "580"], ["Zunahme der Rückstellungen", "80", "40"], ["Finanzmittelfonds am Ende der Periode", "1.235", "988"]);
  assert.equal(bilanzAusText([tabelle(kfr)]).jahresergebnis, null, "eine Kapitalflussrechnung ist weder Bilanz noch GuV");
  const kg = tab(["", "31.12.2023 EUR", "31.12.2022 EUR"], ["A. Eigenkapital", "", ""], ["I. Kapitalanteile der Kommanditisten", "500.000,00", "500.000,00"], ["II. Rücklagen", "120.000,00", "100.000,00"], ["", "620.000,00", "600.000,00"], ["B. Rückstellungen", "80.000,00", "70.000,00"], ["C. Verbindlichkeiten", "300.000,00", "330.000,00"], ["", "1.000.000,00", "1.000.000,00"]);
  const r = bilanzAusText([tabelle(kg)]);
  assert.equal(r.eigenkapital.wert, 620000);
  assert.equal(r.gezeichnetesKapital, null, "Kapitalanteile sind kein gezeichnetes Kapital");
  assert.equal(r.jahresergebnis, null);
});
pruefe("liquide Mittel aufgegliedert: der Oberposten gilt; zwei Teilposten ohne Summe bleiben offen", () => {
  const mit = tab(["", "31.12.2023 EUR", "31.12.2022 EUR"], ["A. Anlagevermögen", "10.000,00", "10.000,00"], ["B. Umlaufvermögen", "150.000,00", "135.000,00"], ["I. Flüssige Mittel", "150.000,00", "135.000,00"], ["1. Kassenbestand", "500,00", "400,00"], ["2. Guthaben bei Kreditinstituten", "149.500,00", "134.600,00"], ["Bilanzsumme", "160.000,00", "145.000,00"]);
  assert.equal(bilanzAusText([tabelle(mit)]).liquideMittel.wert, 150000);
  const ohne = mit.replace("| I. Flüssige Mittel | 150.000,00 | 135.000,00 |\n", "");
  const r = bilanzAusText([tabelle(ohne)]);
  assert.equal(r.liquideMittel, null);
  assert.ok(r.hinweise.some((h) => /Widersprüchliche Werte für liquideMittel/.test(h)));
});
pruefe("Einheiten-Hinweis gilt nur für die Tabelle direkt danach", () => {
  const ganz = tab(["", "31.12.2023", "31.12.2022"], ["A. Eigenkapital", "140", "115"], ["B. Rückstellungen", "34", "31"], ["C. Verbindlichkeiten", "150", "150"]);
  const hinweis = { type: "text", text: "Im Lagebericht erfolgen alle Angaben in TEUR.", year: 2023, ordinal: 10 };
  const weitWeg = bilanzAusText([hinweis, { type: "table", text: ganz, year: 2023, ordinal: 57 }]);
  assert.equal(weitWeg.eigenkapital, null, "Block 10 sagt nichts über die Tabelle in Block 57");
  const direkt = bilanzAusText([hinweis, { type: "table", text: ganz, year: 2023, ordinal: 11 }]);
  assert.equal(direkt.eigenkapital.wert, 140000);
});
pruefe("kein Text, nur Prosa, leere Eingabe", () => {
  for (const e of ["", [], [absatz("Die Gesellschaft hat im Geschäftsjahr keine Mitarbeiter beschäftigt.")]]) {
    const r = bilanzAusText(e);
    for (const f of BILANZ_FELDER) assert.equal(r[f], null, f);
    assert.equal(r.vorjahr, null);
  }
});
pruefe("Zahlen lesen: deutsche Schreibweise, Vorzeichen, Einheit an der Zahl", () => {
  const z = (s) => { const x = leseZahl(s); return x === null ? null : x.wert * (x.faktor ?? 1); };
  assert.equal(z("1.234.567,89"), 1234567.89);
  assert.equal(z("25000"), 25000);
  assert.equal(z("1 234 567,89"), 1234567.89);
  assert.equal(z("-1.234,56"), -1234.56);
  assert.equal(z("(1.234,56)"), -1234.56);
  assert.equal(z("1.234,56-"), -1234.56);
  assert.equal(z("./. 500"), -500);
  assert.equal(z("−12"), -12);
  assert.equal(z("12 TEUR"), 12000);
  assert.equal(z("T€ 12"), 12000);
  assert.equal(z("1.234,56 €"), 1234.56);
  assert.equal(z("1.234,56 *)"), 1234.56);
  assert.equal(z("-"), 0);
  assert.equal(z("–"), 0);
  assert.equal(z("0,00"), 0);
  for (const keine of ["", "12,5 %", "1,234.56", "1.5", "1.234,00 5.678,00", "n/a", "III.2", "(4.1)", "31.12.2023"]) assert.equal(z(keine), null, keine);
});

// ── 9. Abgeleitete Kenngroessen ──────────────────────────────────────────────
const wert = (jahr, x) => (x === null ? null : { wert: x, einheit: "EUR", jahr, zeile: "", herkunft: "tabelle" });
console.log("9. Kenngrößen");
pruefe("Eigenkapitalquote", () => {
  assert.equal(eigenkapitalquote(bilanzAusText(kleineGmbh())), 0.4321); // 140.000 / 324.000
  assert.equal(eigenkapitalquote({ eigenkapital: wert(2023, 50), bilanzsumme: null }), null);
  assert.equal(eigenkapitalquote({ eigenkapital: null, bilanzsumme: wert(2023, 50) }), null);
  assert.equal(eigenkapitalquote({ eigenkapital: wert(2023, 50), bilanzsumme: wert(2023, 0) }), null);
});
pruefe("Ergebnis positiv in n von m Jahren, Unbekanntes zählt nicht als negativ", () => {
  const jahre = [[2023, 25000], [2022, -3000], [2021, null], [2020, 12000], [2019, 0], [2018, 9000]].map(([j, x]) => ({ jahr: j, jahresergebnis: wert(j, x) }));
  const r = ergebnisPositiv(jahre);
  assert.deepEqual({ positiv: r.positiv, bekannt: r.bekannt, betrachtet: r.betrachtet }, { positiv: 2, bekannt: 4, betrachtet: 5 });
  assert.deepEqual(r.jahre, [{ jahr: 2023, positiv: true }, { jahr: 2022, positiv: false }, { jahr: 2021, positiv: null }, { jahr: 2020, positiv: true }, { jahr: 2019, positiv: false }]);
  assert.deepEqual(ergebnisPositiv(jahre, 2).jahre.map((x) => x.jahr), [2023, 2022]);
  assert.deepEqual(ergebnisPositiv([]), { positiv: 0, bekannt: 0, betrachtet: 0, jahre: [] });
});
pruefe("Trend der Bilanzsumme", () => {
  const reihe = (...paare) => paare.map(([j, x]) => ({ jahr: j, bilanzsumme: wert(j, x) }));
  const steigend = trendBilanzsumme(reihe([2023, 324000], [2022, 296000], [2021, 250000]));
  assert.equal(steigend.richtung, "steigend");
  assert.equal(steigend.veraenderung, 0.296);
  assert.deepEqual(steigend.von, { jahr: 2021, wert: 250000 });
  assert.deepEqual(steigend.bis, { jahr: 2023, wert: 324000 });
  assert.equal(steigend.punkte, 3);
  assert.equal(trendBilanzsumme(reihe([2023, 200000], [2022, 250000], [2021, 300000])).richtung, "fallend");
  assert.equal(trendBilanzsumme(reihe([2023, 101000], [2022, 99000], [2021, 100000])).richtung, "stabil");
  assert.equal(trendBilanzsumme(reihe([2023, 130000], [2022, 80000], [2021, 100000])).richtung, "uneinheitlich");
  assert.equal(trendBilanzsumme(reihe([2023, 130000], [2022, null])), null, "ein Jahr ist kein Trend");
  // Luecke von einem Jahr: mittlere Veraenderung je Jahr ueber die Spanne.
  assert.equal(trendBilanzsumme(reihe([2023, 121000], [2021, 100000])).jeJahr, 0.1);
});

// ── 10. Laden: strukturierte Werte und gespeicherter Text zusammen ───────────
console.log("10. Laden (nachgebaute Abfrage, keine Datenbank)");
const pub = (companyId, year, name, rest = {}) => ({ companyId, name, year, employeeCount: null, umsatz: null, umsatzWaehrung: null, ergebnis: null, ergebnisWaehrung: null, bilanzsumme: null, bilanzsummeWaehrung: null, ...rest });
const KONZERN = (j) => `Konzernabschluss zum Geschäftsjahr vom 01.01.${j} bis zum 31.12.${j}`;
function nachbau({ pubs, bloecke, ohneBlockTabelle = false }) {
  const aufrufe = [];
  const abfrage = async (sql, werte) => {
    aufrufe.push({ sql, werte });
    const ids = werte[0];
    if (/FROM "CompanyPublication"/.test(sql)) return { rows: pubs.filter((r) => ids.includes(r.companyId)) };
    if (/FROM "PublicationBlock"/.test(sql)) {
      if (ohneBlockTabelle) throw Object.assign(new Error('relation "PublicationBlock" does not exist'), { code: "42P01" });
      // Vorfilter wie in der Datenbank: Tabellen bzw. Saetze nach Muster, keine Konzernabschluesse.
      const tabellen = new RegExp(werte[1], "i");
      const saetze = new RegExp(werte[2], "i");
      return { rows: bloecke.filter((b) => ids.includes(b.companyId) && !/konzern/i.test(b.docName ?? "") && (b.type === "table" ? tabellen.test(b.text) : saetze.test(b.text))) };
    }
    throw new Error(`unerwartete Abfrage: ${sql}`);
  };
  return { abfrage, aufrufe };
}
const fuer = (companyId, bloecke) => bloecke.map((b) => ({ ...b, companyId }));

await pruefeAsync("Jahre absteigend, höchstens fünf, Einzelabschluss vor Konzernabschluss", async () => {
  const { abfrage, aufrufe } = nachbau({
    pubs: [
      pub("DE_1", 2023, DOK(2023), { employeeCount: 42 }),
      pub("DE_1", 2023, KONZERN(2023), { employeeCount: 900, umsatz: "99000000", umsatzWaehrung: "EURO" }),
      pub("DE_1", 2021, DOK(2021), { employeeCount: 38, umsatz: "5200000", umsatzWaehrung: "EURO", ergebnis: "-120000.50", ergebnisWaehrung: "EURO", bilanzsumme: "210000", bilanzsummeWaehrung: "EURO" }),
      pub("DE_1", 2019, DOK(2019), { bilanzsumme: "190000", bilanzsummeWaehrung: "EURO" }),
      pub("DE_1", 2018, DOK(2018), { bilanzsumme: "180000", bilanzsummeWaehrung: "EURO" }),
      pub("DE_1", 2017, DOK(2017), { bilanzsumme: "170000", bilanzsummeWaehrung: "EURO" }),
    ],
    bloecke: fuer("DE_1", kleineGmbh()),
  });
  const m = await ladeBilanzKennzahlen(["DE_1", "DE_1", "", "DE_3"], { abfrage });
  assert.deepEqual([...m.keys()], ["DE_1"], "Firmen ohne Daten fehlen");
  const jahre = m.get("DE_1");
  assert.deepEqual(jahre.map((j) => j.jahr), [2023, 2022, 2021, 2019, 2018]);
  assert.equal(aufrufe.length, 2, "zwei Abfragen für alle Firmen");
  assert.deepEqual(aufrufe[0].werte[0], ["DE_1", "DE_3"], "doppelte und leere Kennungen entfernt");

  const j23 = jahre[0];
  assert.equal(j23.art, "einzel");
  assert.equal(j23.quelle, "Jahresabschluss 2023, Unternehmensregister");
  assert.equal(j23.quelleUrl, "https://www.unternehmensregister.de/beispiel/2023");
  assert.equal(j23.mitarbeiter, 42, "Mitarbeiter aus dem Einzelabschluss, nicht aus dem Konzernabschluss");
  assert.equal(j23.eigenkapital.wert, 140000);
  assert.equal(j23.eigenkapital.quelle, "Jahresabschluss 2023, Unternehmensregister");
  assert.equal(j23.eigenkapital.quelleUrl, "https://www.unternehmensregister.de/beispiel/2023");
  assert.equal(j23.umsatz, null, "Konzernumsatz gehört nicht in das Jahr mit Einzelabschluss");
  assert.equal(j23.guvVorhanden, false);

  const j22 = jahre[1];
  assert.equal(j22.quelle, "Jahresabschluss 2023 (Vorjahresspalte), Unternehmensregister");
  assert.equal(j22.eigenkapital.wert, 115000);
  assert.equal(j22.eigenkapital.jahr, 2022);
  assert.equal(j22.eigenkapital.quelle, "Jahresabschluss 2023 (Vorjahresspalte), Unternehmensregister");
  assert.equal(j22.mitarbeiter, null);
  assert.equal(j22.guvVorhanden, null);

  const j21 = jahre[2];
  assert.equal(j21.quelle, "Jahresabschluss 2021, Unternehmensregister");
  assert.equal(j21.quelleUrl, null);
  assert.equal(j21.umsatz.wert, 5200000);
  assert.equal(j21.umsatz.herkunft, "gespeichert");
  assert.equal(j21.jahresergebnis.wert, -120000.5);
  assert.equal(j21.bilanzsumme.wert, 210000);
  assert.equal(j21.eigenkapital, null);
  assert.equal(j21.mitarbeiter, 38);

  assert.equal(ergebnisPositiv(jahre).positiv, 2);
  assert.equal(trendBilanzsumme(jahre).richtung, "steigend");
});
await pruefeAsync("nur Konzernabschluss: Angaben zur Muttergesellschaft, keine konsolidierten Bilanzposten", async () => {
  const konzernBloecke = kleineGmbh().map((b) => ({ ...b, companyId: "DE_2", docName: KONZERN(2023) }));
  const { abfrage } = nachbau({ pubs: [pub("DE_2", 2023, KONZERN(2023), { employeeCount: 783, umsatz: "226200000", umsatzWaehrung: "EURO", ergebnis: "-6400000", ergebnisWaehrung: "EURO" })], bloecke: konzernBloecke });
  const [j] = (await ladeBilanzKennzahlen(["DE_2"], { abfrage })).get("DE_2");
  assert.equal(j.art, "konzern");
  assert.equal(j.quelle, "Konzernabschluss 2023 (Angaben zur Muttergesellschaft), Unternehmensregister");
  assert.equal(j.umsatz.wert, 226200000);
  assert.equal(j.jahresergebnis.wert, -6400000);
  assert.equal(j.eigenkapital, null);
  assert.equal(j.mitarbeiter, 783);
  assert.ok(j.hinweise.some((h) => /Nur Konzernabschluss/.test(h)));
});
await pruefeAsync("gespeicherter Wert weicht von der Bilanzzeile ab: Zeile bleibt, Abweichung gemeldet", async () => {
  const { abfrage } = nachbau({ pubs: [pub("DE_4", 2023, DOK(2023), { bilanzsumme: "999", bilanzsummeWaehrung: "EURO", ergebnis: "25000", ergebnisWaehrung: "EURO" })], bloecke: fuer("DE_4", kleineGmbh()) });
  const [j] = (await ladeBilanzKennzahlen(["DE_4"], { abfrage })).get("DE_4");
  assert.equal(j.bilanzsumme.wert, 324000);
  assert.equal(j.bilanzsumme.herkunft, "tabelle");
  assert.ok(j.hinweise.some((h) => /Bilanzsumme 2023: gespeicherter Wert 999 weicht/.test(h)));
  assert.ok(!j.hinweise.some((h) => /Jahresergebnis/.test(h)), "gleiche Werte melden nichts");
});
await pruefeAsync("Tabelle PublicationBlock fehlt noch (42P01): strukturierte Werte allein", async () => {
  const { abfrage } = nachbau({ pubs: [pub("DE_5", 2022, DOK(2022), { employeeCount: 12, bilanzsumme: "750000", bilanzsummeWaehrung: "EURO" })], bloecke: [], ohneBlockTabelle: true });
  const [j] = (await ladeBilanzKennzahlen(["DE_5"], { abfrage })).get("DE_5");
  assert.equal(j.bilanzsumme.wert, 750000);
  assert.equal(j.mitarbeiter, 12);
});
await pruefeAsync("andere Fehler der Datenbank werden nicht verschluckt; leere Eingabe fragt nichts ab", async () => {
  const kaputt = async (sql) => {
    if (/PublicationBlock/.test(sql)) throw Object.assign(new Error("connection terminated"), { code: "57P01" });
    return { rows: [] };
  };
  await assert.rejects(() => ladeBilanzKennzahlen(["DE_6"], { abfrage: kaputt }), /connection terminated/);
  const { abfrage, aufrufe } = nachbau({ pubs: [], bloecke: [] });
  assert.equal((await ladeBilanzKennzahlen([], { abfrage })).size, 0);
  assert.equal(aufrufe.length, 0);
});
await pruefeAsync("250 Firmen: drei Schübe, je zwei Abfragen nacheinander", async () => {
  const ids = Array.from({ length: 250 }, (_, i) => `DE_${1000 + i}`);
  const { abfrage, aufrufe } = nachbau({ pubs: ids.map((id) => pub(id, 2023, DOK(2023), { employeeCount: 5 })), bloecke: [] });
  const m = await ladeBilanzKennzahlen(ids, { abfrage });
  assert.equal(m.size, 250);
  assert.equal(aufrufe.length, 6);
  assert.deepEqual(aufrufe.filter((a) => /CompanyPublication/.test(a.sql)).map((a) => a.werte[0].length), [100, 100, 50]);
});

console.log(fehler ? `\n${fehler} Fehler` : "\nAlle Prüfungen grün.");
process.exit(fehler ? 1 : 0);
