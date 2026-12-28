// Kopfzahlen aus Abschluss-Kennzahlen (lib/abschluss-kennzahlen.ts). Laeuft ohne Datenbank.
// Die Schreibweisen von Name, Wert und Periode stammen aus echten Abschluessen.
import assert from "node:assert/strict";
import A from "../src/lib/abschluss-kennzahlen.ts";
const { betragAus, prozentAus, koepfeAus, istBelegschaft, periodeVon, mitarbeiterJeAbschluss, kopfzahlen, konzernzahlen, kopfzahlenJeAbschluss, ladeKopfzahlen } = A;

let fehler = 0;
async function pruefe(name, fn) {
  try { await fn(); console.log(`  ok   ${name}`); }
  catch (e) { fehler++; console.log(`  FEHL ${name}\n       ${String(e.message).split("\n").slice(0, 8).join("\n       ")}`); }
}
const k = (name, value, period = null) => ({ name, value, period });
const ab = (year, kpis, mehr = {}) => ({ year, end: `${year}-12-31T00:00:00.000Z`, art: "einzel", employeeCount: null, kpis, ...mehr });

const GROSS = ab(2025, [
  k("Umsatzerlöse", "146.800.000 EUR; +3,5 % gegenüber Vorjahr", "2025"),
  k("Umsatzerlöse", "141.784.835,01 EUR", "2024"),
  k("Jahresüberschuss", "10.900.000 EUR; Veränderung gegenüber Vorjahr: -13,9 %", "2025"),
  k("Jahresüberschuss", "12.627.285,31 EUR", "2024"),
  k("Innovationsmitarbeiter durchschnittlich", "37 Mitarbeiter", "2025"),
  k("Durchschnittliche Mitarbeiterzahl", "486 (Vorjahr: 464)", "2025"),
  k("Mitarbeitende zum Jahresende", "488 (Vorjahr: 472)", "31.12.2025"),
  k("Eigenkapitalquote", "78,1 % (Vorjahr: 73,7 %)", "2025"),
  k("Erwartetes operatives Betriebsergebnis", "auf Vorjahresniveau", "2026"),
], { employeeCount: 37 });

await pruefe("Teilgruppe als Belegschaft gespeichert: die Gesamtzahl des Abschlusses gilt, auch fuers Vorjahr", () => {
  assert.deepEqual(mitarbeiterJeAbschluss([GROSS, ab(2024, [], { employeeCount: 37 }), ab(2023, [], { employeeCount: 479 })]), [486, 464, 479]);
});
await pruefe("Kopfzahlen mit Vorjahr; der Prozentzusatz stoert den Umsatz nicht", () => {
  const z = kopfzahlen(GROSS, 486);
  assert.deepEqual(z.umsatz, { wert: 146_800_000, vorjahr: 141_784_835.01 });
  assert.deepEqual(z.jahresergebnis, { wert: 10_900_000, vorjahr: 12_627_285.31 });
  assert.deepEqual(z.eigenkapitalquote, { wert: 78.1, vorjahr: 73.7 });
  assert.deepEqual(z.mitarbeiter, { wert: 486, vorjahr: 464 });
  assert.equal(z.betriebsergebnis, null);
});
await pruefe("Belegschaft: nur Namen, bei denen jedes Wort zur Gesamtzahl passt", () => {
  for (const n of ["Durchschnittliche Mitarbeiterzahl", "Beschäftigte", "Mitarbeitende gesamt", "Durchschnittliche Zahl der beschäftigten Arbeitnehmer", "Arbeitnehmer (Jahresdurchschnitt)", "Gesamtbelegschaft", "Mitarbeitende zum Jahresende", "Durchschnittlich beschäftigte Arbeitnehmer (ohne Geschäftsführer)", "Mitarbeiter ohne Auszubildende", "Aktive Mitarbeiter zum Jahresende"]) assert.equal(istBelegschaft(n), true, n);
  for (const n of ["Innovationsmitarbeiter durchschnittlich", "Gewerbliche Arbeitnehmer", "Vollzeitbeschäftigte", "Beschäftigte dt. Maschinenbau", "Mitarbeiter im Bereich R&D", "Konzern: Beschäftigte weltweit", "Leistung pro Mitarbeiter (ohne Auszubildende)", "Mitarbeiterveränderung", "Mitarbeiter Nexus d.o.o.", "Beschäftigte in der Ernährungsindustrie"]) assert.equal(istBelegschaft(n), false, n);
});
await pruefe("Branchenzahl „1.018 Tsd.“ und fremde Periode zaehlen nicht", () => {
  assert.equal(koepfeAus("1.018 Tsd."), null);
  assert.deepEqual(mitarbeiterJeAbschluss([ab(2023, [k("Beschäftigte", "1.018 Tsd.", "Dezember 2022")], { employeeCount: 729 })]), [729]);
  assert.deepEqual(mitarbeiterJeAbschluss([ab(2024, [k("Beschäftigte", "90", "1. Halbjahr 2024")], { employeeCount: 120 })]), [120]);
});
await pruefe("Stichtagswert ersetzt die gespeicherte Zahl nur bei grober Abweichung", () => {
  const stich = [k("Mitarbeitende", "186", "31.12.2024"), k("Mitarbeitende", "159", "31.12.2023")];
  assert.deepEqual(mitarbeiterJeAbschluss([ab(2024, stich, { employeeCount: 174 })]), [174]);
  assert.deepEqual(mitarbeiterJeAbschluss([ab(2023, [k("Mitarbeitende gesamt", "741", "2023"), k("Mitarbeitende gesamt", "694", "2022")], { employeeCount: 60 })]), [741]);
  assert.deepEqual(mitarbeiterJeAbschluss([ab(2024, stich)]), [186]);
});
await pruefe("Konzernabschluss: keine Konzernsumme als Zahl der Gesellschaft, gespeicherte Mutterwerte bleiben", () => {
  const a = ab(2024, [k("Mitarbeiter", "rund 13.000", "nicht angegeben"), k("Umsatzerlöse", "900 Mio. EUR", "2024")], { art: "konzern", umsatz: 226_200_000, jahresergebnis: -6_400_000 });
  assert.deepEqual(mitarbeiterJeAbschluss([a]), [null]);
  const z = kopfzahlen(a, null);
  assert.equal(z.umsatz.wert, 226_200_000);
  assert.equal(z.jahresergebnis.wert, -6_400_000);
  assert.equal(z.bilanzsumme, null);
  assert.equal(kopfzahlen({ ...a, umsatz: 0, jahresergebnis: -16 }, null).umsatz, null);
  assert.equal(kopfzahlen({ ...a, umsatz: 0, jahresergebnis: -16 }, null).jahresergebnis, null);
});
await pruefe("Einzelabschluss: eine gespeicherte 0 wird nie Umsatz", () => {
  assert.equal(kopfzahlen(ab(2021, [], { umsatz: 0 }), null).umsatz, null);
  assert.equal(kopfzahlen(ab(2024, [k("Umsatzerlöse", "76.940.451,02 EUR", "2024")], { umsatz: 0 }), null).umsatz.wert, 76_940_451.02);
});
await pruefe("Betraege", () => {
  assert.equal(betragAus("256,1 Mio. EUR (2023: 248,5 Mio. EUR; +3,0 %)"), 256_100_000);
  assert.equal(betragAus("TEUR 1.234"), 1_234_000);
  assert.equal(betragAus("-12.345 €"), -12_345);
  assert.equal(betragAus("(3.400)"), -3_400);
  assert.equal(betragAus("2,9422 Mrd. EUR"), 2_942_200_000);
  for (const w of ["-58,2 %", "229.000 EUR/MA", "12 Mio. USD", "zwischen 10 und 12 Mio. EUR", "auf Vorjahresniveau", ""]) assert.equal(betragAus(w), null, w);
});
await pruefe("Vorjahr aus dem Zusatz mit Jahreszahl", () => {
  assert.deepEqual(kopfzahlen(ab(2024, [k("Umsatz", "256,1 Mio. EUR (2023: 248,5 Mio. EUR; +3,0 %)", "2024")]), null).umsatz, { wert: 256_100_000, vorjahr: 248_500_000 });
  assert.deepEqual(kopfzahlen(ab(2024, [k("Umsatz", "-58,2 %", "im Vergleich zum Vorjahr")]), null).umsatz, null);
});
await pruefe("Prozente", () => {
  assert.equal(prozentAus("78,1 % (Vorjahr: 73,7 %)"), 78.1);
  assert.equal(prozentAus("-3,2 %"), -3.2);
  assert.equal(prozentAus("rund 40 Prozent"), 40);
  assert.equal(prozentAus("+3,5 % gegenüber Vorjahr"), null);
});
await pruefe("Eigenkapitalquote aus Eigenkapital und Bilanzsumme; Fehlbetrag ist negativ", () => {
  const z = kopfzahlen(ab(2024, [k("Eigenkapital", "250.000 EUR", "31.12.2024"), k("Eigenkapital", "200.000 EUR", "31.12.2023"), k("Bilanzsumme", "1.000.000 EUR", "31.12.2024"), k("Bilanzsumme", "800.000 EUR", "31.12.2023"), k("Jahresfehlbetrag", "12.000 EUR", "2024")]), null);
  assert.deepEqual(z.eigenkapitalquote, { wert: 25, vorjahr: 25 });
  assert.deepEqual(z.jahresergebnis, { wert: -12_000, vorjahr: null });
});
await pruefe("Perioden: Vergleichsteil, Zeitraum und abweichendes Geschaeftsjahr", () => {
  const a = { year: 2024, end: "2024-12-31T00:00:00.000Z" };
  assert.equal(periodeVon("2024 (Vorjahr: 2023)", a), "jahr");
  assert.equal(periodeVon("31.12.2024 gegenüber 31.12.2023", a), "jahr");
  assert.equal(periodeVon("01.01.2024 - 31.12.2024", a), "jahr");
  assert.equal(periodeVon("31.12.2023", a), "vorjahr");
  assert.equal(periodeVon("Vorjahr (Jahr nicht genannt)", a), "vorjahr");
  assert.equal(periodeVon("Geschäftsjahr / Vorjahr", a), "jahr");
  assert.equal(periodeVon("<UNKNOWN>", a), "jahr");
  assert.equal(periodeVon("2025", a), "andere");
  assert.equal(periodeVon("31.12.2024 / 31.12.2023", a), "jahr", "die 31 ist ein Tag, nicht 2031");
  assert.equal(periodeVon("31.12.2024/31.12.2023", a), "jahr");
  const schief = { year: 2024, end: "2025-06-30T00:00:00.000Z" };
  assert.equal(periodeVon("2024/2025", schief), "jahr");
  assert.equal(periodeVon("2024/25", schief), "jahr");
  assert.equal(periodeVon("2023/2024", schief), "vorjahr");
  assert.equal(periodeVon("2024", schief), "jahr");
});
await pruefe("Bilanzposten: Bestand statt Veraenderung, zwei Stichtage in einer Zeile", () => {
  const p = "31.12.2024 / 31.12.2023";
  const z = kopfzahlen(ab(2024, [k("Anlagevermögen", "441.062,81 EUR; Vorjahr 91.655,81 EUR", p), k("Kassenbestand, Bundesbankguthaben, Guthaben bei Kreditinstituten und Schecks", "20.408,70 EUR; Vorjahr 16.426,72 EUR", p)]), null);
  assert.deepEqual(z.anlagevermoegen, { wert: 441_062.81, vorjahr: 91_655.81 });
  assert.deepEqual(z.liquideMittel, { wert: 20_408.7, vorjahr: 16_426.72 });
  const v = kopfzahlen(ab(2025, [k("Kassenbestand und Guthaben bei Kreditinstituten, Veränderung", "-6.000.000 EUR", "2025"), k("Liquide Mittel", "-6.000.000 EUR", "2025"), k("Rückstellungen", "+300.000 EUR", "2025"), k("Eigenkapital", "-1.000.000 EUR", "2025")]), null);
  assert.equal(v.liquideMittel, null);
  assert.equal(v.rueckstellungen, null);
  assert.deepEqual(v.eigenkapital, { wert: -1_000_000, vorjahr: null }, "ueberschuldet bleibt sichtbar");
});
await pruefe("Mitarbeiter-Vorjahr kommt sonst aus dem Abschluss davor", () => {
  const z = kopfzahlenJeAbschluss([ab(2024, [], { employeeCount: 120 }), ab(2023, [], { employeeCount: 110 })]);
  assert.deepEqual(z.map((x) => x.mitarbeiter), [{ wert: 120, vorjahr: 110 }, { wert: 110, vorjahr: null }]);
});
await pruefe("Laden: je Firma getrennt, Zeilen ohne Kennzahlen bleiben lesbar", async () => {
  const zeile = (id, companyId, year, employeeCount, kpis) => ({ id, companyId, name: `Jahresabschluss ${year}`, year, end: new Date(`${year}-12-31T00:00:00Z`), employeeCount, umsatz: null, ergebnis: null, kpis });
  let aufrufe = 0;
  const m = await ladeKopfzahlen(["A", "B", "A"], async (_sql, werte) => {
    aufrufe++;
    assert.deepEqual(werte, [["A", "B"]]);
    return { rows: [zeile(1, "A", 2025, 37, GROSS.kpis), zeile(2, "B", 2024, 12, null)] };
  });
  assert.equal(aufrufe, 1);
  assert.equal(m.get(1).zahlen.mitarbeiter.wert, 486);
  assert.equal(m.get(2).zahlen.mitarbeiter.wert, 12, "der Vorjahreswert der Firma A gilt nicht fuer Firma B");
  assert.equal((await ladeKopfzahlen([], async () => { throw new Error("keine Abfrage erwartet"); })).size, 0);
});

// PM-2026-0078 (Zimmer Group GmbH): Schreibweisen aus den echten Abschluessen 2023 und 2025.
await pruefe("0 im Vorjahr heisst nicht ausgewiesen: kein Vorjahreswert statt „0 €“", () => {
  const z = kopfzahlen(ab(2023, [k("Jahresüberschuss", "392.018,23 EUR", "31.12.2023"), k("Jahresüberschuss", "0,00 EUR", "31.12.2022"), k("Summe Aktiva", "70.180.081,75 EUR", "31.12.2023"), k("Summe Aktiva", "0,00 EUR", "31.12.2022"), k("Eigenkapital", "31.498.495,07 EUR", "31.12.2023"), k("Eigenkapital", "31.106.476,84 EUR", "31.12.2022")]), null);
  assert.deepEqual(z.jahresergebnis, { wert: 392_018.23, vorjahr: null });
  assert.deepEqual(z.bilanzsumme, { wert: 70_180_081.75, vorjahr: null });
  assert.deepEqual(z.eigenkapitalquote, { wert: 44.9, vorjahr: null });
});
await pruefe("0 im Berichtsjahr ist kein Wert, ausser der Abschluss belegt sie", () => {
  const z = kopfzahlen(ab(2024, [k("Umsatzerlöse", "0,00 EUR", "2024"), k("Umsatzerlöse", "5.000.000 EUR", "2023"), k("Jahresüberschuss", "0,00 EUR", "2024"), k("Jahresüberschuss", "80.000 EUR", "2023"), k("Bilanzsumme", "0 EUR", "2024")]), null);
  assert.deepEqual([z.umsatz, z.jahresergebnis, z.bilanzsumme], [null, null, null]);
  const ev = [k("Jahresüberschuss", "0,00 EUR", "2024"), k("Jahresüberschuss", "80.000 EUR", "2023")];
  assert.deepEqual(kopfzahlen(ab(2024, [...ev, k("Aufgrund eines Gewinnabführungsvertrags abgeführte Gewinne", "900.000 EUR", "2024")]), null).jahresergebnis, { wert: 0, vorjahr: 80_000 });
  assert.equal(kopfzahlen(ab(2024, [...ev, k("Gewinnabführung Tochter GmbH", "284.959 EUR", "2024")]), null).jahresergebnis, null, "der Gewinn einer Tochter belegt keine eigene Abfuehrung");
  assert.deepEqual(kopfzahlen(ab(2024, [k("Jahresüberschuss", "0,00 EUR", "2024"), k("Jahresüberschuss", "0,00 EUR", "2023")]), null).jahresergebnis, { wert: 0, vorjahr: 0 });
  const u = kopfzahlen(ab(2024, [k("Eigenkapital", "0,00 EUR", "2024"), k("Bilanzsumme", "100.000 EUR", "2024"), k("Nicht durch Eigenkapital gedeckter Fehlbetrag", "20.000 EUR", "2024")]), null);
  assert.deepEqual([u.eigenkapital, u.eigenkapitalquote], [{ wert: 0, vorjahr: null }, { wert: 0, vorjahr: null }]);
});
await pruefe("Leere Spalte in der Bilanz, Betrag in der GuV: der Betrag zaehlt, in beiden Jahren", () => {
  const z = kopfzahlen(ab(2024, [k("Jahresüberschuss", "0,00 EUR", "31.12.2024"), k("Jahresüberschuss", "0,00 EUR", "31.12.2023"), k("Jahresüberschuss", "7.000 EUR", "2024"), k("Jahresüberschuss", "5.000 EUR", "2023")]), null);
  assert.deepEqual(z.jahresergebnis, { wert: 7_000, vorjahr: 5_000 });
});
const KONZERN = ab(2025, [
  k("Konzern: Bilanzsumme", "223.064.935,81 EUR (Vorjahr: 218.457.803,95 EUR)", "Geschäftsjahr / Vorjahr"),
  k("Konzern: Eigenkapital", "191.313.293,67 EUR; Vorjahr: 185.098.840,80 EUR", "Geschäftsjahr / Vorjahr"),
  k("Konzern: Jahresüberschuss", "6.220.018,33 EUR (Vorjahr: 5.173.422,06 EUR)", "Geschäftsjahr / Vorjahr"),
  k("Konzern: Umsatzerlöse", "150.622.906,84 EUR (Vorjahr: 158.617.377,50 EUR)", "Geschäftsjahr / Vorjahr"),
  k("Konzern: Umsatzerlöse", "150.623.000 EUR", "2025"),
  k("Konzern: EBIT", "7.372.000 EUR", "2025"),
  k("Konzern: EBIT", "6.381.000 EUR", "2024"),
  k("Konzern: Eigenkapitalquote", "86 %", "2025"),
  k("Konzern: Aktive Mitarbeiter zum Jahresende", "1.171", "2025"),
  k("Konzern: Aktive Mitarbeiter zum Jahresende", "1.187", "2024"),
  k("Konzern: Umsatz", "> 160.000.000 EUR", "2026"),
  k("Konzern: durchschnittlich beschäftigte Arbeitnehmer (ohne Geschäftsführer)", "1.123", "2025"),
], { art: "konzern" });
await pruefe("Konzernzahlen getrennt von der Gesellschaft, Vorjahr aus demselben Konzernabschluss", () => {
  const z = konzernzahlen(KONZERN);
  assert.deepEqual(z.umsatz, { wert: 150_622_906.84, vorjahr: 158_617_377.5 });
  assert.deepEqual(z.jahresergebnis, { wert: 6_220_018.33, vorjahr: 5_173_422.06 });
  assert.deepEqual(z.betriebsergebnis, { wert: 7_372_000, vorjahr: 6_381_000 });
  assert.deepEqual(z.bilanzsumme, { wert: 223_064_935.81, vorjahr: 218_457_803.95 });
  assert.equal(z.eigenkapitalquote.wert, 86);
  assert.equal(z.mitarbeiter.wert, 1123, "der Jahresdurchschnitt geht vor");
  const g = kopfzahlen(KONZERN, null);
  assert.ok(Object.values(g).every((x) => x === null), "nichts davon wird Zahl der Gesellschaft");
});
await pruefe("Konzernzahlen: zusammengesetzte Namen ja; ohne Vorsatz, ohne Zahlen oder beim Einzelabschluss keine", () => {
  assert.equal(konzernzahlen(ab(2024, [k("Konzernjahresfehlbetrag", "1.000.000 EUR", "2024")], { art: "konzern" })).jahresergebnis.wert, -1_000_000);
  const z = konzernzahlen(ab(2024, [k("Konzernumsatz", "50 Mio. EUR", "2024"), k("Konzern-EBIT", "5 Mio. EUR", "2024")], { art: "konzern" }));
  assert.deepEqual([z.umsatz.wert, z.betriebsergebnis.wert], [50_000_000, 5_000_000]);
  assert.equal(konzernzahlen(ab(2024, [k("Umsatzerlöse", "900 Mio. EUR", "2024")], { art: "konzern" })), null);
  assert.equal(konzernzahlen(ab(2024, [], { art: "konzern" })), null);
  assert.equal(konzernzahlen({ ...KONZERN, art: "einzel" }), null);
});

console.log(fehler ? `\n${fehler} Fehler` : "\nalles ok");
process.exit(fehler ? 1 : 0);
