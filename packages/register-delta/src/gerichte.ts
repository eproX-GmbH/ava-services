// Registergerichte in der Schreibweise des Bestands (districtCourt in master-data, daraus entsteht
// die companyId) und die Schreibweisen, in denen Dokumente sie nennen.
//
// Anlass (02.01.2027): Eine Gesellschafterliste nannte "Amtsgericht Ludwigshafen, HRB 3539". Im
// Bestand heisst das Gericht "Ludwigshafen a.Rhein (Ludwigshafen)". Die Firma wurde deshalb nicht
// gefunden, und der Registerabruf scheiterte, weil das Portal "Ludwigshafen" nicht kennt. Dasselbe
// galt fuer jede Berliner Firma ("Charlottenburg").
//
// Diese Datei liegt zeichengleich in packages/register-delta/src und services/db-gateway/src/lib
// (test:gerichte im Gateway prueft das).

/** Alle Registergerichte des Bestands (master-data/scripts/de/scraper_unternehmensregister.ipynb). */
export const REGISTERGERICHTE: readonly string[] = [
  "Aachen", "Amberg", "Ansbach", "Arnsberg", "Aschaffenburg", "Augsburg", "Aurich", "Bad Hersfeld", "Bad Homburg v.d.H.",
  "Bad Kreuznach", "Bad Oeynhausen", "Bamberg", "Bayreuth", "Berlin (Charlottenburg)", "Bielefeld", "Bochum", "Bonn",
  "Braunschweig", "Bremen", "Chemnitz", "Coburg", "Coesfeld", "Cottbus", "Darmstadt", "Deggendorf", "Dortmund", "Dresden",
  "Duisburg", "Düren", "Düsseldorf", "Eschwege", "Essen", "Flensburg", "Frankfurt am Main", "Frankfurt/Oder", "Freiburg",
  "Friedberg", "Fritzlar", "Fulda", "Fürth", "Gelsenkirchen", "Gießen", "Göttingen", "Gütersloh", "Hagen", "Hamburg", "Hamm",
  "Hanau", "Hannover", "Hildesheim", "Hof", "Homburg", "Ingolstadt", "Iserlohn", "Jena", "Kaiserslautern", "Kassel",
  "Kempten (Allgäu)", "Kerpen", "Kiel", "Kleve", "Koblenz", "Köln", "Königstein", "Korbach", "Krefeld", "Landau", "Landshut",
  "Langenfeld", "Lebach", "Leipzig", "Lemgo", "Limburg", "Lübeck", "Ludwigshafen a.Rhein (Ludwigshafen)", "Lüneburg", "Mainz",
  "Mannheim", "Marburg", "Memmingen", "Merzig", "Mönchengladbach", "Montabaur", "München", "Münster", "Neubrandenburg",
  "Neunkirchen", "Neuruppin", "Neuss", "Nürnberg", "Offenbach am Main", "Oldenburg (Oldenburg)", "Osnabrück", "Ottweiler",
  "Paderborn", "Passau", "Pinneberg", "Potsdam", "Recklinghausen", "Regensburg", "Rostock", "Saarbrücken", "Saarlouis",
  "Schleiden", "Schweinfurt", "Schwerin", "Siegburg", "Siegen", "St. Ingbert (St Ingbert)", "St. Wendel (St Wendel)",
  "Stadthagen", "Steinfurt", "Stendal", "Stralsund", "Straubing", "Stuttgart", "Tostedt", "Traunstein", "Ulm", "Völklingen",
  "Walsrode", "Weiden i. d. OPf.", "Wetzlar", "Wiesbaden", "Wittlich", "Wuppertal", "Würzburg", "Zweibrücken",
];

/** Weitere Schreibweisen je Gericht; verglichen wird ohne Gross-/Kleinschreibung, Umlaute und Satzzeichen. */
const SCHREIBWEISEN: Record<string, readonly string[]> = {
  "Bad Homburg v.d.H.": ["Bad Homburg", "Bad Homburg v.d. Höhe", "Bad Homburg vor der Höhe"],
  "Berlin (Charlottenburg)": ["Berlin", "Charlottenburg", "Charlottenburg (Berlin)"],
  "Frankfurt am Main": ["Frankfurt a.M.", "Frankfurt a. Main", "Frankfurt (Main)"],
  "Frankfurt/Oder": ["Frankfurt an der Oder", "Frankfurt a.d. Oder"],
  Freiburg: ["Freiburg im Breisgau", "Freiburg i. Breisgau", "Freiburg i. Br.", "Freiburg (Breisgau)"],
  Friedberg: ["Friedberg (Hessen)"],
  Homburg: ["Homburg (Saar)"],
  "Kempten (Allgäu)": ["Kempten", "Kempten im Allgäu"],
  Königstein: ["Königstein im Taunus", "Königstein i. Taunus", "Königstein i. Ts.", "Königstein (Taunus)"],
  Landau: ["Landau in der Pfalz", "Landau i. d. Pfalz", "Landau (Pfalz)"],
  Limburg: ["Limburg a.d. Lahn", "Limburg an der Lahn", "Limburg (Lahn)"],
  "Ludwigshafen a.Rhein (Ludwigshafen)": ["Ludwigshafen", "Ludwigshafen a. Rhein", "Ludwigshafen am Rhein", "Ludwigshafen a. Rh.", "Ludwigshafen (Rhein)"],
  Münster: ["Münster (Westfalen)", "Münster (Westf.)"],
  "Offenbach am Main": ["Offenbach", "Offenbach a.M.", "Offenbach a. Main", "Offenbach (Main)"],
  "Oldenburg (Oldenburg)": ["Oldenburg", "Oldenburg (Oldb.)", "Oldenburg i. O."],
  "St. Ingbert (St Ingbert)": ["St. Ingbert", "Sankt Ingbert"],
  "St. Wendel (St Wendel)": ["St. Wendel", "Sankt Wendel"],
  "Weiden i. d. OPf.": ["Weiden", "Weiden in der Oberpfalz", "Weiden i. d. Oberpfalz", "Weiden (Oberpfalz)"],
};

function schluessel(text: string): string {
  return text
    .trim()
    .toUpperCase()
    .replace(/Ä/g, "AE")
    .replace(/Ö/g, "OE")
    .replace(/Ü/g, "UE")
    .replace(/ß/g, "SS")
    .replace(/[^A-Z0-9]/g, "");
}

const NACH_SCHLUESSEL = new Map<string, string>();
for (const g of REGISTERGERICHTE) NACH_SCHLUESSEL.set(schluessel(g), g);
for (const [g, weitere] of Object.entries(SCHREIBWEISEN)) for (const w of weitere) NACH_SCHLUESSEL.set(schluessel(w), g);

/**
 * Gericht, wie es in einem Dokument steht → Schreibweise des Bestands. null, wenn es kein
 * Registergericht des Bestands ist oder mehrere passen ("Frankfurt" ohne Zusatz): lieber keine
 * Zuordnung als die falsche Firma.
 */
export function gerichtImBestand(text: string | null | undefined): string | null {
  const t = String(text ?? "")
    .replace(/^\s*(?:(?:beim|des|vom)\s+)?(?:Amtsgerichte?s?|Registergerichte?s?|Handelsregister|AG)(?:\s+(?:des\s+Amtsgerichts|beim\s+Amtsgericht|in|zu))?[\s:]+/i, "")
    .trim();
  return t ? (NACH_SCHLUESSEL.get(schluessel(t)) ?? null) : null;
}
