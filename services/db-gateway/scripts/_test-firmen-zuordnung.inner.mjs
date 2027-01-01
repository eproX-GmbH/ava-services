// Zentrale Register-Zuordnung (Umsetzungskatalog 2026-12-13, B3). Die Faelle sind
// Patricks echte Firmen vom 03./04.12. (Stammdaten-Treffer wie am 13.12. gesehen).
import assert from "node:assert/strict";
const Z0 = await import("../src/lib/firmen-zuordnung.ts");
const Z = Z0.default ?? Z0;
let fehler = 0;
const pruefe = async (name, fn) => { try { await fn(); console.log(`  ok   ${name}`); } catch (e) { fehler++; console.log(`  FEHL ${name}\n       ${e.message}`); } };
const k = (companyId, name, location, extra = {}) => ({ companyId, name, location, country: "DE", registerStatus: "ACTIVE", ...extra });

console.log("Zentrale Register-Zuordnung");

await pruefe("Schomaker: gleicher Name, Ort abgekuerzt (Hilter a.T.W.)", () => {
  const r = Z.ordneZu({ name: "Schomaker Convenience Technik GmbH", ort: "Hilter am Teutoburger Wald" }, [
    k("WEB_SCHOMAKER-TEC_DE", "Schomaker Convenience Technik GmbH", "Hilter am Teutoburger Wald", { registerStatus: "ACTIVE" }),
    k("OSNABRUECK_HRB_206317", "Schomaker Convenience Technik GmbH", "Hilter a.T.W."),
    k("OSNABRUECK_HRA_201481", "Schomaker OHG", "Papenburg"),
  ]);
  assert.equal(r.companyId, "OSNABRUECK_HRB_206317");
  assert.equal(r.stufe, "exakt");
});

await pruefe("Löseke & Marx: langer Name bei Google, kurzer im Register, Ortsteil", () => {
  const r = Z.ordneZu({ name: "Löseke & Marx Maschinen- & Anlagenbau GmbH", ort: "Paderborn-Sennelager" }, [
    k("PADERBORN_HRB_12150", "Löseke & Marx GmbH", "Paderborn"),
    k("PADERBORN_HRB_226", "Löseke & Marx Verwaltungs GmbH", "Paderborn-Sande"),
    k("PADERBORN_HRA_882", "Löseke & Marx Vermietungs GmbH & Co. KG", "Paderborn-Sande"),
    k("MONTABAUR_HRB_26471", "Marx Anlagenbau GmbH", "Siershahn"),
  ]);
  assert.equal(r.companyId, "PADERBORN_HRB_12150");
  assert.equal(r.stufe, "aehnlich");
  assert.match(r.hinweis, /bitte prüfen/);
});

await pruefe("Polypack: Betriebsgesellschaft vor Verwaltungs-GmbH", () => {
  const r = Z.ordneZu({ name: "Polypack GmbH & Co.KG", ort: "Leopoldshöhe-Schuckenbaum" }, [
    k("LEMGO_HRB_7802", "Polypack Verwaltungs GmbH", "Leopoldshöhe"),
    k("LEMGO_HRA_5187", "Polypack GmbH & Co. Verpackungsmaschinen", "Leopoldshöhe"),
    k("UK_11616893", "POLYPACK LIMITED", "Walsall", { country: "UK" }),
  ]);
  assert.equal(r.companyId, "LEMGO_HRA_5187");
});

await pruefe("JN Maschinenbau: nicht im Register, nur Namensfremde → keine Zuordnung", () => {
  const r = Z.ordneZu({ name: "JN Maschinenbau", ort: "Belm" }, [
    k("WEB_JN-MASCHINENBAU_DE", "JN Maschinenbau", "Belm"),
    k("HAMBURG_HRB_93560", "JN Verwaltungsgesellschaft mbH", "Hamburg"),
    k("WIESBADEN_HRB_33879", "JN DACHSECURE GmbH", "Wiesbaden"),
  ]);
  assert.equal(r.companyId, null);
});

await pruefe("gleicher Ort allein oder nur „GmbH“ reicht nie", () => {
  const r = Z.ordneZu({ name: "Müller GmbH", ort: "Bielefeld" }, [k("BIELEFELD_HRB_1", "ABC GmbH", "Bielefeld"), k("BIELEFELD_HRB_2", "Schmidt GmbH", "Bielefeld")]);
  assert.equal(r.companyId, null);
});

await pruefe("mehrere gleich gute am Ort → Auswahl statt Zuordnung", () => {
  const r = Z.ordneZu({ name: "Meyer Technik GmbH", ort: "Herford" }, [k("A_HRB_1", "Meyer Technik GmbH & Co. KG", "Herford"), k("A_HRB_2", "Meyer Technik GmbH", "Herford-Elverdissen")]);
  // exakter voller Name entscheidet
  assert.equal(r.companyId, "A_HRB_2");
  const r2 = Z.ordneZu({ name: "Meyer Technik", ort: "Herford" }, [k("A_HRB_1", "Meyer Technik GmbH & Co. KG", "Herford"), k("A_HRB_2", "Meyer Technik GmbH", "Herford")]);
  assert.equal(r2.companyId, null);
  assert.equal(r2.mehrdeutig.length, 2);
});

await pruefe("anderer Ort: gleicher unterscheidender Name, im Land eindeutig", () => {
  const r = Z.ordneZu({ name: "Kohlstädt Präzisionsdrehteile GmbH", ort: "Vlotho-Exter" }, [k("BADOEYNHAUSEN_HRB_940", "Kohlstädt Präzisionsdrehteile GmbH", "Bad Oeynhausen")]);
  assert.equal(r.stufe, "name_im_land");
  assert.match(r.hinweis, /Sitz laut Register Bad Oeynhausen/);
});

await pruefe("anderer Ort, kurzer Name oder zweimal im Land → keine Zuordnung", () => {
  assert.equal(Z.ordneZu({ name: "Polypack GmbH", ort: "Hamburg" }, [k("X_HRB_1", "Polypack GmbH", "München")]).companyId, null);
  assert.equal(Z.ordneZu({ name: "Schulz Elektrotechnik GmbH", ort: "Kiel" }, [k("X_HRB_1", "Schulz Elektrotechnik GmbH", "München"), k("X_HRB_2", "Schulz Elektrotechnik GmbH", "Berlin")]).companyId, null);
});

// Befund Patrick 2026-12-30: 74 „passende“ Firmen im Radar, keine liess sich uebernehmen.
const AREUS = [
  k("HILDESHEIM_HRB_22003", "AUREUS ENGINEERING GMBH", "Burgdorf"),
  k("MUENCHEN_HRB_64136", "ARES Engineering GmbH", "München"),
  k("HANNOVER_HRB_223669", "Areus Holding GmbH", "Hannover"),
  k("MEMMINGEN_HRB_20004", "Artus GmbH", "Bad Wörishofen"),
  k("HANNOVER_HRB_212319", "Arens GmbH", "Hannover"),
  k("STUTTGART_HRB_245221", "Architektur-Team GmbH Herrenberg", "Herrenberg"),
];
await pruefe("aehnliche Schreibweise an anderem Ort ist keine Auswahl (Areus Engineering, Herrenberg)", () => {
  const r = Z.ordneZu({ name: "Areus Engineering GmbH", ort: "Herrenberg" }, AREUS);
  assert.equal(r.companyId, null);
  assert.deepEqual(r.mehrdeutig, []);
});
await pruefe("gleicher Name an anderem Ort bleibt eine Auswahl, ein laengerer mit zwei gleichen Woertern auch", () => {
  assert.equal(Z.ordneZu({ name: "Polypack GmbH", ort: "Hamburg" }, [k("X_HRB_1", "Polypack GmbH", "München")]).mehrdeutig.length, 1);
  assert.equal(Z.ordneZu({ name: "Löseke & Marx Maschinenbau GmbH", ort: "Soest" }, [k("PADERBORN_HRB_12150", "Löseke & Marx GmbH", "Paderborn")]).mehrdeutig.length, 1);
  assert.equal(Z.ordneZu({ name: "Marx Anlagenbau", ort: "Soest" }, [k("X_HRB_2", "Marx GmbH", "Paderborn")]).mehrdeutig.length, 0);
});
await pruefe("ohne bekannten Ort bleibt die breite Auswahl (LinkedIn-Lead)", () => {
  assert.ok(Z.ordneZu({ name: "Areus Engineering GmbH", ort: null }, AREUS).mehrdeutig.length >= 2);
});

const BRAUN = [
  k("STUTTGART_HRB_430209", "Gottfried Braun GmbH", "Baiersbronn"),
  k("STUTTGART_HRB_430601", "Braun Verwaltungs GmbH", "Baiersbronn"),
  k("STUTTGART_HRB_431090", "Braun Beton GmbH", "Baiersbronn"),
  k("STUTTGART_HRA_430545", "Braun Anlagen GmbH & Co. KG", "Baiersbronn"),
];
await pruefe("Name laut Impressum entscheidet unter mehreren am Ort (Braun, Baiersbronn)", async () => {
  const fragen = [];
  const dienste = { suche: async (q) => { fragen.push(q); return BRAUN; } };
  const ohne = await Z.zuordnen({ name: "Braun", ort: "Baiersbronn" }, dienste);
  assert.equal(ohne.companyId, null);
  assert.equal(ohne.mehrdeutig.length, 3);
  fragen.length = 0;
  const mit = await Z.zuordnen({ name: "Braun", ort: "Baiersbronn", impressumName: "Gottfried Braun GmbH" }, dienste);
  assert.equal(mit.companyId, "STUTTGART_HRB_430209");
  assert.equal(mit.stufe, "exakt");
  assert.deepEqual(fragen, ["Braun", "braun baiersbronn", "Gottfried Braun GmbH", "gottfried braun baiersbronn"]);
});
await pruefe("Treffer am Ort schlaegt die Konzernmutter aus dem Impressum", async () => {
  const dienste = { suche: async () => [k("A_HRB_1", "Meyer Technik GmbH", "Herford"), k("M_HRB_9", "Nordwest Industrie Gruppe GmbH", "München")] };
  const r = await Z.zuordnen({ name: "Meyer Technik GmbH", ort: "Herford", impressumName: "Nordwest Industrie Gruppe GmbH" }, dienste);
  assert.equal(r.companyId, "A_HRB_1");
  const nur = await Z.zuordnen({ name: "Meytec", ort: "Herford", impressumName: "Nordwest Industrie Gruppe GmbH" }, dienste);
  assert.equal(nur.stufe, "name_im_land");
});
await pruefe("leeres oder gleiches Impressum aendert nichts", async () => {
  const fragen = [];
  const dienste = { suche: async (q) => { fragen.push(q); return BRAUN; } };
  for (const impressumName of ["", " ", "GmbH", "Braun GmbH & Co. KG", "BRAUN"]) await Z.zuordnen({ name: "Braun", ort: "Baiersbronn", impressumName }, dienste);
  assert.ok(fragen.length <= 12);
});

await pruefe("Website einer Registerfirma gewinnt", () => {
  const r = Z.ordneZu({ name: "Neue Jäger", ort: "Porta Westfalica", website: "neue-jaeger.de" }, [], [k("BADOEYNHAUSEN_HRA_9137", "Neue Jäger Maschinenbau GmbH & Co. KG", "Porta Westfalica")]);
  assert.equal(r.companyId, "BADOEYNHAUSEN_HRA_9137");
  assert.equal(r.stufe, "website");
});

await pruefe("geschlossene Firmen, Firmen ohne Register und anderes Land zaehlen nicht", () => {
  const r = Z.ordneZu({ name: "Alpha Beta GmbH", ort: "Köln" }, [k("K_HRB_1", "Alpha Beta GmbH", "Köln", { registerStatus: "CLOSED" }), k("WEB_ALPHA_DE", "Alpha Beta GmbH", "Köln"), k("AT_FN1", "Alpha Beta GmbH", "Köln", { country: "AT" })]);
  assert.equal(r.companyId, null);
});

await pruefe("Orte: Ortsteile, Abkuerzungen, Bad/Sankt", () => {
  assert.ok(Z.ortPasst("Hilter am Teutoburger Wald", "Hilter a.T.W."));
  assert.ok(Z.ortPasst("Frankfurt a. M.", "Frankfurt am Main"));
  assert.ok(Z.ortPasst("St. Ingbert", "Sankt Ingbert"));
  assert.ok(Z.ortPasst("Bremervörde OT Bevern", "Bremervörde"));
  assert.ok(!Z.ortPasst("Bad Oeynhausen", "Bad Salzuflen"));
  assert.ok(!Z.ortPasst("Herford", "Bielefeld"));
});

await pruefe("Suchbegriffe: Name wie im Suchfeld, Kern mit Ort, die ersten zwei Kernwoerter", () => {
  assert.deepEqual(Z.suchbegriffe({ name: "Löseke & Marx Maschinen- & Anlagenbau GmbH", ort: "Paderborn-Sennelager" }), [
    "Löseke & Marx Maschinen- & Anlagenbau GmbH",
    "loeseke marx maschinen paderborn",
    "loeseke marx",
  ]);
});

await pruefe("zuordnen: Suchfehler wirft, ist kein stilles „nicht gefunden“", async () => {
  await assert.rejects(() => Z.zuordnen({ name: "Alpha GmbH", ort: "Köln" }, { suche: async () => { throw new Error("master-data 503"); } }), /503/);
});

await pruefe("zuordnen: Treffer aus mehreren Suchen werden zusammengefuehrt", async () => {
  const fragen = [];
  const r = await Z.zuordnen({ name: "Löseke & Marx Maschinen- & Anlagenbau GmbH", ort: "Paderborn-Sennelager" }, {
    suche: async (q) => { fragen.push(q); return q === "loeseke marx" ? [k("PADERBORN_HRB_12150", "Löseke & Marx GmbH", "Paderborn")] : []; },
  });
  assert.equal(fragen.length, 3);
  assert.equal(r.companyId, "PADERBORN_HRB_12150");
});

await pruefe("Website-Persist ohne Treffer: kein Frische-Stempel (persist-bus.websiteGefunden)", async () => {
  for (const k of ["DATABASE_URL", "UPSTREAM_MASTER_DATA_URL", "UPSTREAM_COMPANY_PROFILE_URL", "UPSTREAM_COMPANY_CONTACT_URL", "UPSTREAM_COMPANY_PUBLICATION_URL", "UPSTREAM_WEBSITE_URL", "UPSTREAM_STRUCTURED_CONTENT_URL", "EVENT_BUS_URL", "JWKS_URI"]) process.env[k] ??= "http://127.0.0.1:9/test";
  const P0 = await import("../src/lib/persist-bus.ts");
  const P = P0.default ?? P0;
  assert.equal(P.websiteGefunden({ data: { result: { companyId: "X" } } }), false);
  assert.equal(P.websiteGefunden({ data: { result: { website: { url: null }, serp: { url: "" } } } }), false);
  assert.equal(P.websiteGefunden({ data: { result: { website: { url: "https://firma.de/" } } } }), true);
  assert.equal(P.websiteGefunden({ data: { result: { serp: { url: "https://firma.de/" } } } }), true);
  // KI-Fehler im Urteil ist kein endgueltiges „keine Website“: Text faellt unter die automatische Wiederholung.
  const t = await P.websiteFehlerText("X_HRB_1", "keine Zuordnung (Modell nicht erreichbar)");
  assert.match(t, /nicht erreichbar/);
  const R0 = await import("../src/lib/retry-policy.ts");
  const re = new RegExp((R0.default ?? R0).RETRYABLE_ERROR_SQL_RE.replace(/\\m|\\M/g, "\\b"), "i");
  assert.ok(re.test(t));
  // PM-2027-0136: hinterlegte Website antwortet gerade nicht.
  const h = await P.websiteFehlerText("X_HRB_1", "Hinterlegte Website https://firma.de/kontakt nicht erreichbar");
  assert.equal(h, "Hinterlegte Website https://firma.de/kontakt nicht erreichbar, wird wiederholt");
  assert.ok(re.test(h));
  assert.ok(re.test("Keine Unternehmenswebseite gefunden, Firmenradar kennt firma.de (wird nachgeholt)"));
  assert.ok(!re.test("Keine Unternehmenswebseite gefunden"));
});

console.log(fehler ? `\n${fehler} Fehler` : "\nalles gruen");
process.exit(fehler ? 1 : 0);
