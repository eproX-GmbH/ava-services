import { test } from "node:test";
import assert from "node:assert/strict";
import { eintraegeBilden, gruendungBelegt, parseChronologischerAbdruck, personenPosten, spaltenErkennen, type CdSeite, type CdText } from "./cd-parser";

/** Minimaler HRB-Abdruck wie vom Portal (Positionen aus einem echten Abdruck). */
function hrbSeite(): CdSeite {
  const t: CdText[] = [];
  const z = (y: number, x: number, s: string) => t.push({ x, y, s });
  z(26, 12, "Handelsregister B des Amtsgerichts Bad Oeynhausen");
  z(26, 403, "Abdruck");
  z(26, 607, "Nummer der Firma:");
  z(26, 766, "HRB 99999");
  z(59, 17, "Nummer");
  z(59, 53, "a) Firma");
  z(59, 197, "Grund- oder");
  z(59, 242, "a) Allgemeine Vertretungsregelung");
  z(59, 462, "Prokura");
  z(59, 554, "a) Rechtsform, Beginn, Satzung oder Gesellschaftsvertrag");
  z(59, 752, "a) Tag der Eintragung");
  z(70, 26, "der");
  z(70, 194, "Stammkapital");
  z(81, 14, "Eintragung");
  for (const [x, n] of [[29, "1"], [119, "2"], [214, "3"], [316, "4"], [472, "5"], [649, "6"], [789, "7"]] as const) z(122, x, n);
  // Eintragung 1
  z(141, 29, "1");
  z(141, 53, "a)");
  z(141, 193, "500,00 EUR");
  z(141, 242, "a)");
  z(141, 554, "a)");
  z(141, 752, "a)");
  z(152, 53, "Muster Software UG");
  z(152, 242, "Ist nur ein Geschäftsführer bestellt, so vertritt er");
  z(152, 554, "Gesellschaft mit beschränkter Haftung");
  z(152, 752, "13.01.2021");
  z(163, 53, "(haftungsbeschränkt)");
  z(163, 242, "die Gesellschaft allein.");
  z(163, 554, "Musterprotokoll vom 25.11.2020");
  z(185, 53, "b)");
  z(196, 53, "Minden");
  z(207, 53, "Geschäftsanschrift:");
  z(207, 242, "b)");
  z(218, 53, "Hahler Straße 285, 32427 Minden");
  z(218, 242, "Geschäftsführer:");
  z(229, 242, "Mustermann, Max, Minden, *01.02.1990");
  z(240, 53, "c)");
  z(251, 53, "Entwicklung von Software");
  // Eintragung 2: neuer Name, Kapital, zweiter GF, erster ausgeschieden
  z(300, 29, "2");
  z(300, 53, "a)");
  z(300, 193, "25.000,00 EUR");
  z(300, 242, "b)");
  z(300, 554, "a)");
  z(300, 752, "a)");
  z(311, 53, "Muster Software GmbH");
  z(311, 242, "Ausgeschieden als Geschäftsführer:");
  z(311, 554, "Die Gesellschafterversammlung vom 04.12.2023 hat die");
  z(311, 752, "04.01.2024");
  z(322, 242, "Mustermann, Max, Minden, *01.02.1990");
  z(322, 554, "Neufassung des Gesellschaftsvertrages beschlossen");
  z(333, 242, "Bestellt als Geschäftsführerin:");
  z(344, 242, "Beispiel, Erika, Bielefeld, *03.04.1985");
  return { breite: 842, hoehe: 595, texte: t };
}

test("Spalten eines HRB-Abdrucks: zentrierte Ueberschriften werden auf die Inhaltskante korrigiert", () => {
  const sp = spaltenErkennen(hrbSeite());
  assert.deepEqual(
    sp.map((s) => s.spalte),
    ["nummer", "firma", "kapital", "vertretung", "prokura", "rechtsform", "tag"],
  );
  assert.equal(sp.find((s) => s.spalte === "kapital")?.x, 193, "Kapital: Inhaltskante statt Ueberschrift");
});

test("Eintragungen: Nummern trennen Bloecke, Marken a)/b)/c) trennen Abschnitte", () => {
  const e = eintraegeBilden([hrbSeite()]);
  assert.deepEqual(e.map((x) => x.nummer), [1, 2]);
  assert.deepEqual(e[0]!.zellen.firma?.a, ["Muster Software UG", "(haftungsbeschränkt)"]);
  assert.deepEqual(e[0]!.zellen.firma?.c, ["Entwicklung von Software"]);
  assert.deepEqual(e[1]!.zellen.kapital?.["-"], ["25.000,00 EUR"]);
  assert.deepEqual(e[1]!.zellen.tag?.a, ["04.01.2024"]);
});

test("Stand: juengste Werte je Feld, Personen mit Zu- und Abgang, Rechtsform trotz Satzungstext", () => {
  const s = parseChronologischerAbdruck([hrbSeite()]);
  assert.ok(s);
  assert.equal(s.name, "Muster Software GmbH");
  assert.equal(s.legalForm, "Gesellschaft mit beschränkter Haftung");
  assert.equal(s.shareCapital, 25000);
  assert.equal(s.street, "Hahler Straße");
  assert.equal(s.houseNumber, "285");
  assert.equal(s.zipCode, "32427");
  assert.equal(s.city, "Minden");
  assert.equal(s.foundingYear, 2020);
  assert.equal(s.corporatePurpose, "Entwicklung von Software");
  assert.equal(s.lastRegisterEntry, "2024-01-04");
  assert.deepEqual(s.managingDirectors, [{ bestelltAm: "2024-01-04", bestelltSpaetestens: null, bestelltAmt: "organ", firstName: "Erika", lastName: "Beispiel", birthDay: "1985-04-03", city: "Bielefeld" }]);
});

test("erwarteter Name schuetzt gegen verwechselte Blaetter; fremde Seite ist kein Abdruck", () => {
  assert.equal(parseChronologischerAbdruck([hrbSeite()], "Andere Firma AG"), null);
  assert.ok(parseChronologischerAbdruck([hrbSeite()], "Muster Software GmbH"));
  assert.equal(parseChronologischerAbdruck([{ breite: 1, hoehe: 1, texte: [{ x: 0, y: 0, s: "Startseite" }] }]), null);
});

test("Fortsetzung auf der Folgeseite gehoert zur letzten Eintragung", () => {
  const s1 = hrbSeite();
  const s2: CdSeite = { breite: 842, hoehe: 595, texte: [] };
  const z = (y: number, x: number, s: string) => s2.texte.push({ x, y, s });
  z(26, 12, "Handelsregister B des Amtsgerichts Bad Oeynhausen");
  z(26, 403, "Abdruck");
  z(59, 17, "Nummer");
  z(59, 53, "a) Firma");
  z(59, 197, "Grund- oder");
  z(59, 242, "a) Allgemeine Vertretungsregelung");
  z(59, 462, "Prokura");
  z(59, 554, "a) Rechtsform, Beginn, Satzung oder Gesellschaftsvertrag");
  z(59, 752, "a) Tag der Eintragung");
  for (const [x, n] of [[29, "1"], [119, "2"], [214, "3"], [316, "4"], [472, "5"], [649, "6"], [789, "7"]] as const) z(122, x, n);
  z(141, 242, "Bestellt als Geschäftsführer:");
  z(152, 242, "Folgeseite, Fritz, Herford, *05.06.1970");
  const s = parseChronologischerAbdruck([s1, s2]);
  assert.ok(s);
  assert.deepEqual(
    s.managingDirectors.map((p) => p.lastName),
    ["Beispiel", "Folgeseite"],
  );
});

test("Berliner Schreibweise: Marken als eigene Textstuecke, Ort in der Folgezeile, Abgang ohne Geburtsdatum, Anschrift mit Zusatz", () => {
  const t: CdText[] = [];
  const z = (y: number, x: number, s: string) => t.push({ x, y, s });
  z(24, 20, "Amtsgericht Charlottenburg");
  z(24, 345, "Ausdruck Handelsregister B");
  z(39, 342, "Abruf vom 12.10.2026, 14:23");
  z(79, 24, "Num-");
  z(93, 28, "mer");
  z(64, 63, "a)");
  z(64, 78, "Firma");
  z(64, 207, "Grund- oder");
  z(64, 290, "a)");
  z(64, 305, "Allgemeine Vertretungsrege-");
  z(64, 448, "Prokura");
  z(64, 607, "a)");
  z(64, 622, "Rechtsform, Beginn, Sat-");
  z(64, 760, "a)");
  z(64, 775, "Tag der Ein-");
  // Eintragung 1
  z(160, 30, "1");
  z(160, 63, "a)");
  z(160, 207, "25.000,00 EUR");
  z(160, 290, "b)");
  z(160, 607, "a)");
  z(160, 760, "a)");
  z(174, 78, "Midtown Interiors GmbH");
  z(174, 305, "Geschäftsführer:");
  z(174, 622, "Gesellschaft mit beschränkter");
  z(174, 775, "05.01.2021");
  z(188, 63, "b)");
  z(188, 305, "1.");
  z(188, 622, "Haftung");
  z(202, 78, "Berlin");
  z(202, 305, "Wainstejn, Zachi, *17.07.1979,");
  z(216, 78, "Geschäftsanschrift:");
  z(216, 305, "Berlin");
  z(230, 78, "Hohenzollerndamm 111, Souterrain Seitenfl. rechts, 14199");
  z(244, 78, "Berlin");
  // Eintragung 2: Wechsel
  z(320, 30, "2");
  z(320, 290, "b)");
  z(320, 760, "a)");
  z(334, 305, "Nicht mehr Geschäftsführer:");
  z(334, 775, "02.10.2025");
  z(348, 305, "1. Wainstejn, Zachi");
  z(362, 305, "Geschäftsführer:");
  z(376, 305, "2.");
  z(390, 305, "Wainstejn, Sviatlana, *10.07.1975,");
  z(404, 305, "Berlin");
  z(420, 305, "Seite 1 von 2");
  const s = parseChronologischerAbdruck([{ breite: 842, hoehe: 595, texte: t }], "Midtown Interiors GmbH");
  assert.ok(s);
  assert.equal(s.legalForm, "Gesellschaft mit beschränkter Haftung");
  assert.equal(s.street, "Hohenzollerndamm");
  assert.equal(s.houseNumber, "111");
  assert.equal(s.zipCode, "14199");
  assert.equal(s.city, "Berlin");
  assert.equal(s.shareCapital, 25000);
  assert.equal(s.lastRegisterEntry, "2025-10-02");
  assert.deepEqual(s.managingDirectors, [{ bestelltAm: "2025-10-02", bestelltSpaetestens: null, bestelltAmt: "organ", firstName: "Sviatlana", lastName: "Wainstejn", birthDay: "1975-07-10", city: "Berlin" }]);
});


/** HRB-Seite mit frei gesetzten Eintragungen: Kopf wie hrbSeite(), Inhalt als [y, x, Text]. */
function seiteMit(zeilen: Array<[number, number, string]>): CdSeite {
  const kopf = hrbSeite().texte.filter((t) => t.y <= 122);
  return { breite: 842, hoehe: 595, texte: [...kopf, ...zeilen.map(([y, x, s]) => ({ x, y, s }))] };
}
/** Erste Eintragung: Firma, Rechtsform mit Vertragszeile, Tag, ein Geschaeftsfuehrer. */
const ersteEintragung = (vertrag: string, tag: string, gf: string): Array<[number, number, string]> => [
  [141, 29, "1"], [141, 53, "a)"], [141, 193, "25.000,00 EUR"], [141, 242, "a)"], [141, 554, "a)"], [141, 752, "a)"],
  [152, 53, "Muster Software GmbH"], [152, 242, "Ist nur ein Geschäftsführer bestellt, so vertritt er"], [152, 554, "Gesellschaft mit beschränkter Haftung"], [152, 752, tag],
  [163, 242, "die Gesellschaft allein."], [163, 554, vertrag],
  [185, 53, "b)"], [196, 53, "Minden"], [207, 242, "b)"], [218, 242, "Geschäftsführer:"], [229, 242, gf],
];
/** Weitere Eintragung mit Zeilen in der Vertretungsspalte (x 242) und der Prokuraspalte (x 462). */
const eintragung = (nr: number, y: number, tag: string, vertretung: string[], prokura: string[] = []): Array<[number, number, string]> => [
  [y, 29, String(nr)], [y, 752, "a)"], [y + 11, 752, tag],
  ...(vertretung.length ? ([[y, 242, "b)"]] as Array<[number, number, string]>) : []),
  ...vertretung.map((t, i): [number, number, string] => [y + 11 * (i + 1), 242, t]),
  ...prokura.map((t, i): [number, number, string] => [y + 11 * (i + 1), 462, t]),
];

test("Bestelldaten: Tag der ersten Eintragung ist nur bei belegter Gruendung das Bestelldatum", () => {
  // Gruendung: Vertrag kurz vor der Eintragung.
  const neu = seiteMit(ersteEintragung("Gesellschaftsvertrag vom 25.11.2020", "13.01.2021", "Mustermann, Max, Minden, *01.02.1990"));
  assert.equal(gruendungBelegt(eintraegeBilden([neu])), true);
  assert.deepEqual(
    parseChronologischerAbdruck([neu])?.managingDirectors.map((p) => [p.lastName, p.bestelltAm, p.bestelltSpaetestens, p.bestelltAmt]),
    [["Mustermann", "2021-01-13", null, "organ"]],
  );
  // Umgeschriebenes Blatt: alter Vertrag, das Blatt beginnt 2003. Der Tag ist nur die Untergrenze;
  // wer spaeter bestellt wird, behaelt sein Bestelldatum.
  const alt = seiteMit([
    ...ersteEintragung("Gesellschaftsvertrag vom 03.02.1975, zuletzt geändert am 10.10.2001", "15.05.2003", "Alt, Anton, Minden, *02.02.1950"),
    ...eintragung(2, 300, "10.03.2022", ["Bestellt als Geschäftsführer:", "Neu, Nils, Köln, *06.06.1981"]),
  ]);
  assert.equal(gruendungBelegt(eintraegeBilden([alt])), false);
  assert.deepEqual(
    parseChronologischerAbdruck([alt])?.managingDirectors.map((p) => [p.lastName, p.bestelltAm, p.bestelltSpaetestens, p.bestelltAmt]),
    [["Alt", null, "2003-05-15", "organ"], ["Neu", "2022-03-10", null, "organ"]],
  );
  // Hinweis auf Sitzverlegung in der ersten Eintragung: ebenfalls nicht belegt.
  const verlegt = seiteMit([...ersteEintragung("Gesellschaftsvertrag vom 25.11.2020", "13.01.2021", "Mustermann, Max, Minden, *01.02.1990"), [174, 554, "Sitz von Herford (bisher Amtsgericht Bad Oeynhausen HRB 1234) nach Minden verlegt."]]);
  assert.equal(gruendungBelegt(eintraegeBilden([verlegt])), false);
});

test("Bestelldaten: wer aus der Prokura ins Organ bestellt wird, zaehlt ab der Bestellung und bleibt im Stand", () => {
  // Prokura 2022, Bestellung zur Geschaeftsfuehrerin 2024 in einer spaeteren Eintragung.
  const getrennt = seiteMit([
    ...ersteEintragung("Gesellschaftsvertrag vom 25.11.2020", "13.01.2021", "Mustermann, Max, Minden, *01.02.1990"),
    ...eintragung(2, 300, "10.03.2022", [], ["Einzelprokura:", "Wechsel, Paula, Köln, *05.05.1980"]),
    ...eintragung(3, 360, "20.06.2024", ["Bestellt als Geschäftsführerin:", "Wechsel, Paula, Köln, *05.05.1980"]),
  ]);
  assert.deepEqual(
    parseChronologischerAbdruck([getrennt])?.managingDirectors.map((p) => [p.lastName, p.bestelltAm, p.bestelltAmt]),
    [["Mustermann", "2021-01-13", "organ"], ["Wechsel", "2024-06-20", "organ"]],
  );
  // Dieselbe Eintragung bestellt sie und loescht die Prokura: sie bleibt Geschaeftsfuehrerin
  // (vorher entfernte "Prokura erloschen" die Person ganz).
  const zusammen = seiteMit([
    ...ersteEintragung("Gesellschaftsvertrag vom 25.11.2020", "13.01.2021", "Mustermann, Max, Minden, *01.02.1990"),
    ...eintragung(2, 300, "10.03.2022", [], ["Einzelprokura:", "Wechsel, Paula, Köln, *05.05.1980"]),
    ...eintragung(3, 360, "20.06.2024", ["Bestellt als Geschäftsführerin:", "Wechsel, Paula, Köln, *05.05.1980"], ["Prokura erloschen:", "Wechsel, Paula, Köln, *05.05.1980"]),
  ]);
  assert.deepEqual(
    parseChronologischerAbdruck([zusammen])?.managingDirectors.map((p) => [p.lastName, p.bestelltAm, p.bestelltAmt]),
    [["Mustermann", "2021-01-13", "organ"], ["Wechsel", "2024-06-20", "organ"]],
  );
  // Reine Prokura bleibt Prokura, mit ihrem eigenen Datum; erlischt sie, ist die Person weg.
  const prokura = seiteMit([
    ...ersteEintragung("Gesellschaftsvertrag vom 25.11.2020", "13.01.2021", "Mustermann, Max, Minden, *01.02.1990"),
    ...eintragung(2, 300, "10.03.2022", [], ["Einzelprokura:", "Wechsel, Paula, Köln, *05.05.1980"]),
  ]);
  assert.deepEqual(
    parseChronologischerAbdruck([prokura])?.managingDirectors.map((p) => [p.lastName, p.bestelltAm, p.bestelltAmt]),
    [["Mustermann", "2021-01-13", "organ"], ["Wechsel", "2022-03-10", "prokura"]],
  );
  const erloschen = seiteMit([
    ...ersteEintragung("Gesellschaftsvertrag vom 25.11.2020", "13.01.2021", "Mustermann, Max, Minden, *01.02.1990"),
    ...eintragung(2, 300, "10.03.2022", [], ["Einzelprokura:", "Wechsel, Paula, Köln, *05.05.1980"]),
    ...eintragung(3, 360, "20.06.2024", [], ["Prokura erloschen:", "Wechsel, Paula, Köln, *05.05.1980"]),
  ]);
  assert.deepEqual(parseChronologischerAbdruck([erloschen])?.managingDirectors.map((p) => p.lastName), ["Mustermann"]);
});

// ---- 2027-01-02: umbrochene Zeilen, Vollstaendigkeit (Namen und Firmen erfunden) ----------------

const gruendungMit = (zeilen: string[]): Array<[number, number, string]> => [
  ...ersteEintragung("Gesellschaftsvertrag vom 25.11.2020", "13.01.2021", "Mustermann, Max, Minden, *01.02.1990").slice(0, -2),
  ...zeilen.map((t, i): [number, number, string] => [218 + 11 * i, 242, t]),
];
const lies = (zeilen: Array<[number, number, string]>) => parseChronologischerAbdruck([seiteMit(zeilen)]);
const leute = (s: ReturnType<typeof lies>) => s?.managingDirectors.map((p) => `${p.firstName} ${p.lastName}, ${p.city ?? "-"}, ${p.birthDay}, ${p.bestelltAmt}`);

test("Personen: Umbruch an jeder Stelle ergibt dieselben zwei Personen, vollstaendig", () => {
  const soll = ["Jana Beispiel, Hannover, 1986-03-04, organ", "Karl Otto Emil Langenname, Neustadt am Rübenberge, 1985-09-12, organ"];
  const arten: Record<string, string[]> = {
    "ohne Umbruch": ["Geschäftsführer:", "Beispiel, Jana, Hannover, *04.03.1986", "Langenname, Karl Otto Emil, Neustadt am Rübenberge, *12.09.1985"],
    "vor dem Ort": ["Geschäftsführer:", "Beispiel, Jana, Hannover, *04.03.1986", "Langenname, Karl Otto Emil,", "Neustadt am Rübenberge, *12.09.1985"],
    "nach dem Nachnamen": ["Geschäftsführer:", "Beispiel, Jana, Hannover, *04.03.1986", "Langenname,", "Karl Otto Emil, Neustadt am Rübenberge, *12.09.1985"],
    "im Vornamen": ["Geschäftsführer:", "Beispiel, Jana, Hannover, *04.03.1986", "Langenname, Karl Otto", "Emil, Neustadt am Rübenberge, *12.09.1985"],
    "im Ort": ["Geschäftsführer:", "Beispiel, Jana, Hannover, *04.03.1986", "Langenname, Karl Otto Emil, Neustadt am", "Rübenberge, *12.09.1985"],
    "vor dem Geburtsdatum": ["Geschäftsführer:", "Beispiel, Jana, Hannover, *04.03.1986", "Langenname, Karl Otto Emil, Neustadt am Rübenberge,", "*12.09.1985"],
    "im Geburtsdatum": ["Geschäftsführer:", "Beispiel, Jana, Hannover, *04.03.1986", "Langenname, Karl Otto Emil, Neustadt am Rübenberge, *12.09.", "1985"],
    "ueber drei Zeilen": ["Geschäftsführer:", "Beispiel, Jana,", "Hannover,", "*04.03.1986", "Langenname, Karl Otto", "Emil, Neustadt am", "Rübenberge, *12.09.1985"],
    "Ueberschrift und Person in einer Zeile": ["Geschäftsführer: Beispiel, Jana, Hannover, *04.03.1986", "Geschäftsführer: Langenname, Karl Otto Emil,", "Neustadt am Rübenberge, *12.09.1985"],
    "mit Nummern": ["Geschäftsführer:", "1. Beispiel, Jana, Hannover, *04.03.1986", "2.", "Langenname, Karl Otto Emil,", "Neustadt am Rübenberge, *12.09.1985"],
    "mit Vertretungsregelung": ["Einzelvertretungsberechtigt mit der Befugnis, im Namen der", "Gesellschaft mit sich im eigenen Namen oder als Vertreter", "eines Dritten Rechtsgeschäfte abzuschließen:", "Geschäftsführer:", "Beispiel, Jana, Hannover, *04.03.1986,", "einzelvertretungsberechtigt; mit der Befugnis, im Namen der", "Gesellschaft mit sich im eigenen Namen oder als Vertreter", "eines Dritten Rechtsgeschäfte abzuschließen.", "Langenname, Karl Otto Emil,", "Neustadt am Rübenberge, *12.09.1985"],
    "mit Semikolon in einer Zeile": ["Geschäftsführer:", "Beispiel, Jana, Hannover, *04.03.1986; Langenname, Karl Otto Emil,", "Neustadt am Rübenberge, *12.09.1985"],
  };
  for (const [art, zeilen] of Object.entries(arten)) {
    const s = lies(gruendungMit(zeilen));
    assert.deepEqual(leute(s), soll, art);
    assert.equal(s?.vollstaendig, true, art);
    assert.equal(s?.quelle, "cd");
  }
});

test("Personen: Namenszusaetze, Bindestrich am Zeilenende, Geburtsname, Ort mit Land, Geburtsdatum mit 'geb.'", () => {
  const s = lies(gruendungMit([
    "Geschäftsführer:", "von und zu", "Musterburg, Friedrich, Celle, *01.01.1960", "Beispiel-", "Muster, Erika, Köln, *02.02.1970",
    "Sample, John, London, Vereinigtes Königreich, *03.03.1975", "Heirat, geb. Vorher, Anna, Bonn, *04.04.1980", "Altblatt, Otto, geb. 05.05.1950, Hameln",
  ]));
  assert.deepEqual(leute(s), [
    "Friedrich von und zu Musterburg, Celle, 1960-01-01, organ", "Erika Beispiel-Muster, Köln, 1970-02-02, organ",
    "John Sample, London, Vereinigtes Königreich, 1975-03-03, organ", "Anna Heirat, Bonn, 1980-04-04, organ", "Otto Altblatt, Hameln, 1950-05-05, organ",
  ]);
  assert.equal(s?.vollstaendig, true);
});

test("Berliner Schreibweise mit mehreren Personen: der Ort der einen wird nicht zum Nachnamen der naechsten", () => {
  const p = (zeilen: string[]) => personenPosten(zeilen).posten.filter((x) => x.art === "person").map((x) => (x.art === "person" ? `${x.vorname} ${x.nachname}, ${x.ort}` : ""));
  assert.deepEqual(p(["Geschäftsführer:", "1. Muster, Mia, *01.01.1980,", "Frankfurt am", "Main", "2. Beispiel, Ben, *02.02.1981,", "Berlin", "Dritter, Dan, *03.03.1982, Potsdam"]), ["Mia Muster, Frankfurt am Main", "Ben Beispiel, Berlin", "Dan Dritter, Potsdam"]);
});

test("Abgang: umbrochene Ueberschrift, Wort in der Mitte, zwei Ueberschriften, Name ohne Geburtsdatum", () => {
  const wechsel: Record<string, string[]> = {
    "in einer Zeile": ["Nicht mehr Geschäftsführer:", "Mustermann, Max, Minden, *01.02.1990"],
    "umbrochen": ["Nicht mehr", "Geschäftsführer:", "Mustermann, Max, Minden, *01.02.1990"],
    "umbrochen mit als": ["Ausgeschieden als", "Geschäftsführer:", "Mustermann, Max,", "Minden, *01.02.1990"],
    "zwei Zeilen mit Doppelpunkt": ["Ausgeschieden:", "Geschäftsführer:", "Mustermann, Max, Minden, *01.02.1990"],
    "alles in einer Zeile": ["Ausgeschieden: Geschäftsführer: Mustermann, Max, Minden, *01.02.1990"],
    "Wort hinten": ["Als Geschäftsführer ausgeschieden:", "Mustermann, Max, Minden, *01.02.1990"],
    "ohne Geburtsdatum": ["Nicht mehr Geschäftsführer:", "1. Mustermann, Max"],
    "ohne Geburtsdatum, umbrochen": ["Nicht mehr Geschäftsführer:", "Mustermann,", "Max"],
    "anderer Wohnort": ["Ausgeschieden als Geschäftsführer:", "Mustermann, Max, Bielefeld, *01.02.1990"],
  };
  for (const [art, zeilen] of Object.entries(wechsel)) {
    const s = lies([...ersteEintragung("Gesellschaftsvertrag vom 25.11.2020", "13.01.2021", "Mustermann, Max, Minden, *01.02.1990"), ...eintragung(2, 300, "04.01.2024", [...zeilen, "Geschäftsführer:", "Beispiel, Erika, Köln, *03.04.1985"])]);
    assert.deepEqual(leute(s), ["Erika Beispiel, Köln, 1985-04-03, organ"], art);
    assert.equal(s?.vollstaendig, true, art);
  }
});

test("'nicht mehr einzelvertretungsberechtigt' und neue Wohnorte sind kein Abgang", () => {
  const s = lies([...ersteEintragung("Gesellschaftsvertrag vom 25.11.2020", "13.01.2021", "Mustermann, Max, Minden, *01.02.1990"), ...eintragung(2, 300, "04.01.2024", ["Vertretungsbefugnis geändert, nicht mehr", "einzelvertretungsberechtigt:", "Mustermann, Max, Bielefeld, *01.02.1990"])]);
  assert.deepEqual(leute(s), ["Max Mustermann, Bielefeld, 1990-02-01, organ"]);
  assert.equal(s?.managingDirectors[0]?.bestelltAm, "2021-01-13");
});

test("Namensaenderung: dieselbe Person, das Bestelldatum bleibt; Zwillinge bleiben zwei", () => {
  const heirat = lies([...gruendungMit(["Geschäftsführer:", "Vorher, Anna, Bonn, *04.04.1980"]), ...eintragung(2, 300, "04.01.2024", ["Name geändert, nun:", "Nachher, Anna, Bonn, *04.04.1980"])]);
  assert.deepEqual(heirat?.managingDirectors.map((p) => [p.lastName, p.bestelltAm]), [["Nachher", "2021-01-13"]]);
  assert.equal(heirat?.vollstaendig, true);
  const zwillinge = lies(gruendungMit(["Geschäftsführer:", "Muster, Tim, Bonn, *04.04.1980", "Muster, Tom, Bonn, *04.04.1980"]));
  assert.equal(zwillinge?.managingDirectors.length, 2);
});

test("Prokura erlischt in umbrochener Ueberschrift; lange Prokura-Ueberschrift ist kein Abgang", () => {
  const s = lies([
    ...ersteEintragung("Gesellschaftsvertrag vom 25.11.2020", "13.01.2021", "Mustermann, Max, Minden, *01.02.1990"),
    ...eintragung(2, 300, "10.03.2022", [], ["Gesamtprokura gemeinsam mit", "einem Geschäftsführer oder", "einem anderen Prokuristen:", "Erster, Paul, Köln,", "*05.05.1980", "Zweite, Zoe, Köln, *06.06.1981"]),
    ...eintragung(3, 400, "20.06.2024", [], ["Prokura", "erloschen:", "Zweite, Zoe, Köln, *06.06.1981"]),
  ]);
  assert.deepEqual(leute(s), ["Max Mustermann, Minden, 1990-02-01, organ", "Paul Erster, Köln, 1980-05-05, prokura"]);
  assert.equal(s?.vollstaendig, true);
});

test("Was sich nicht zuordnen laesst, macht den Abdruck unvollstaendig", () => {
  const basis = ersteEintragung("Gesellschaftsvertrag vom 25.11.2020", "13.01.2021", "Mustermann, Max, Minden, *01.02.1990");
  assert.equal(lies(basis)?.vollstaendig, true);
  // Geburtsdatum ohne Namen.
  assert.equal(lies(gruendungMit(["Geschäftsführer:", "Hannover, *04.03.1986"]))?.vollstaendig, false);
  // Bestellung ohne Geburtsdatum.
  assert.equal(lies(gruendungMit(["Geschäftsführer:", "Mustermann, Max, Minden, *01.02.1990", "Geschäftsführer:", "Ohne, Datum, Köln"]))?.vollstaendig, false);
  // Abgang einer Person, die nie genannt war: Ihre Bestellung wurde ueberlesen.
  assert.equal(lies([...basis, ...eintragung(2, 300, "04.01.2024", ["Ausgeschieden als Geschäftsführer:", "Unbekannt, Uwe, Köln, *07.07.1977"])])?.vollstaendig, false);
  // Luecke in den Nummern, letzte Eintragung ohne Tag.
  assert.equal(lies([...basis, ...eintragung(3, 300, "04.01.2024", ["Bestellt als Geschäftsführer:", "Neu, Nils, Köln, *06.06.1981"])])?.vollstaendig, false);
  const ohneTag = eintragung(2, 300, "04.01.2024", ["Bestellt als Geschäftsführer:", "Neu, Nils, Köln, *06.06.1981"]).filter(([, x]) => x !== 752);
  assert.equal(lies([...basis, ...ohneTag])?.vollstaendig, false);
  // GmbH ohne eine einzige Person in der Leitung.
  assert.equal(lies(basis.slice(0, -2))?.vollstaendig, false);
  // Eine Seite ohne erkennbare Spalten.
  const fremd: CdSeite = { breite: 842, hoehe: 595, texte: Array.from({ length: 8 }, (_, i) => ({ x: 20, y: 100 + 11 * i, s: `Zeile ${i}` })) };
  assert.equal(parseChronologischerAbdruck([seiteMit(basis), fremd])?.vollstaendig, false);
});

test("Rechtsform folgt dem Firmennamen, nicht der Firma aus einem Verschmelzungstext", () => {
  const ag = ersteEintragung("Satzung vom 25.11.2020", "13.01.2021", "Mustermann, Max, Minden, *01.02.1990").map(([y, x, t]): [number, number, string] => [y, x, t === "Muster Software GmbH" ? "Muster Holding AG" : t === "Gesellschaft mit beschränkter Haftung" ? "Aktiengesellschaft" : t === "Geschäftsführer:" ? "Vorstand:" : t]);
  const s = lies([...ag, [300, 29, "2"], [300, 752, "a)"], [311, 752, "04.01.2024"], [300, 554, "a)"], [311, 554, "Verschmelzung mit der Muster Dienste"], [322, 554, "Gesellschaft mit beschränkter Haftung mit Sitz in Köln"]]);
  assert.equal(s?.legalForm, "Aktiengesellschaft");
  assert.equal(s?.vollstaendig, true);
});
