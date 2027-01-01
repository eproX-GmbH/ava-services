// Gesellschafterlisten (Befund Patrick 2026-12-13): Gateway-Teile ohne echte Datenbank, Bus und Netz.
//   lib/gesellschafterliste-persist.ts    Ergebnis an master-data (FEHLER durchreichen,
//                                         Speicherfehler als Stand FEHLER statt nur Protokoll)
//   lib/verflechtungen.ts                 nachListe schliesst den Besuch auch bei FEHLER;
//                                         Grund, wenn die Liste nicht faellig ist
//   lib/gesellschafterliste-nachholung.ts Takt: HRB-Firmen ohne Stand oder mit altem FEHLER
//                                         anstossen (gedeckelt, zaehlt nicht als aktive Firma)
// Die Regeln, die hier festgehalten sind:
//   * Jedes Ergebnis des Producers wird ein Stand; nichts endet nur im Protokoll.
//   * Scheitert das Speichern einer Liste, entsteht ein Stand FEHLER mit Grund; nur wenn auch der
//     nicht zu speichern ist, geht der Fehler an den Bus.
//   * Nachgeholt werden nur HRB-Firmen aus dem Bestand von Nutzern, deren AVA laeuft, nie mehr
//     als die Deckel erlauben, nie dauerhafte Fehler, nie dieselbe Firma binnen 6 Stunden.
// Der letzte Abschnitt prueft das SQL gegen ein eingebettetes Postgres (PGlite), wenn das Paket
// im Arbeitsbaum liegt; sonst wird er uebersprungen.
import assert from "node:assert/strict";
for (const k of ["DATABASE_URL", "UPSTREAM_MASTER_DATA_URL", "UPSTREAM_COMPANY_PROFILE_URL", "UPSTREAM_COMPANY_CONTACT_URL", "UPSTREAM_COMPANY_PUBLICATION_URL", "UPSTREAM_WEBSITE_URL", "UPSTREAM_STRUCTURED_CONTENT_URL", "EVENT_BUS_URL", "JWKS_URI"]) process.env[k] = "http://127.0.0.1:9/test";
process.env.INTERNAL_HMAC_SECRET = "test-geheimnis";
const G = await import("../src/lib/gesellschafterliste-persist.ts");
const V = await import("../src/lib/verflechtungen.ts");
const N = await import("../src/lib/gesellschafterliste-nachholung.ts");
const { logger } = await import("../src/lib/logger.ts");

let fehler = 0;
const pruefe = async (name, fn) => { try { await fn(); console.log(`  ok   ${name}`); } catch (e) { fehler++; console.log(`  FEHL ${name}\n       ${e.stack ?? e.message}`); } };
const still = async (fn) => { const vorher = logger.level; logger.level = "silent"; try { return await fn(); } finally { logger.level = vorher; } };
const ID = "BIELEFELD_HRB_12345";
const stummLog = { info: () => undefined, warn: () => undefined, error: () => undefined };

/** Abhaengigkeiten fuer gesellschafterlisteUebernehmen: master-data-Aufrufe und Rekursion merken. */
const abh = (antworten = []) => {
  const md = [];
  const rek = [];
  const fehlerLog = [];
  return {
    md, rek, fehlerLog,
    d: {
      masterData: async (method, path, body) => {
        md.push({ method, path, body });
        const a = antworten.shift();
        if (a instanceof Error) throw a;
        return a ?? { ergebnis: body?.ergebnis ?? "LISTE" };
      },
      nachListe: async (p) => void rek.push(p),
      log: { ...stummLog, error: (o, m) => void fehlerLog.push([o, m]) },
    },
  };
};
const ereignis = (result, transaction = "tx-1") => ({ ...(transaction ? { transaction } : {}), data: { tenantId: "t1", computedAt: "2026-12-13T10:00:00.000Z", result } });

console.log("gesellschafterliste-persist: Ergebnis an master-data");
await pruefe("FEHLER vom Producer wird Stand FEHLER mit Grund und schliesst den Besuch", async () => {
  const x = abh();
  await G.gesellschafterlisteUebernehmen(ereignis({ companyId: ID, ergebnis: "FEHLER", fehler: "Portal-Stundenbudget ausgeschöpft (60/60 Portal-Abfragen in der letzten Stunde). AVA liest die Liste später." }), x.d);
  assert.deepEqual(x.md, [{ method: "POST", path: "/internal/companies/shareholders", body: { companyId: ID, ergebnis: "FEHLER", fehler: "Portal-Stundenbudget ausgeschöpft (60/60 Portal-Abfragen in der letzten Stunde). AVA liest die Liste später.", listeDatum: null, format: undefined, gesehenAt: "2026-12-13T10:00:00.000Z" } }]);
  assert.deepEqual(x.rek.map((p) => [p.companyId, p.ergebnis, p.quelleTransactionId, p.firmen.length]), [[ID, "FEHLER", "tx-1", 0]]);
});
await pruefe("FEHLER ohne Grund und ohne Vorgang (gescheiterter Registerlauf)", async () => {
  const x = abh();
  await G.gesellschafterlisteUebernehmen(ereignis({ companyId: ID, ergebnis: "FEHLER" }, null), x.d);
  assert.equal(x.md[0].body.fehler, "Lesen fehlgeschlagen (ohne Angabe eines Grundes)");
  assert.equal(x.rek[0].quelleTransactionId, null);
});
await pruefe("KEINE wie bisher", async () => {
  const x = abh();
  await G.gesellschafterlisteUebernehmen(ereignis({ companyId: ID, ergebnis: "KEINE" }), x.d);
  assert.deepEqual(x.md[0].body, { companyId: ID, ergebnis: "KEINE", gesehenAt: "2026-12-13T10:00:00.000Z" });
  assert.equal(x.rek[0].ergebnis, "KEINE");
});
const listeErgebnis = {
  companyId: ID, ergebnis: "LISTE", listeDatum: "2025-03-01", format: "pdf",
  liste: { firma: { name: "Muster GmbH" }, gesellschafter: [
    { typ: "PERSON", name: "Erika Muster", konfidenz: 0.9 },
    { typ: "FIRMA", name: "Holding GmbH", registerGericht: "Amtsgericht Bielefeld", registerArt: "HRB", registerNummer: "777", konfidenz: 0.9 },
  ] },
  dokument: { dateiname: "l.pdf", mime: "application/pdf", inhalt: "JVBERi0=", sha256: "x" },
};
await pruefe("LISTE: Firmen aufgeloest, Kinder an die Rekursion", async () => {
  const x = abh([{ ergebnis: "LISTE", firmenIds: ["BIELEFELD_HRB_777"], unbekannteFirmen: [] }]);
  await G.gesellschafterlisteUebernehmen(ereignis(listeErgebnis), x.d);
  assert.equal(x.md.length, 1);
  assert.equal(x.md[0].body.liste.companyId, ID);
  assert.equal(x.md[0].body.liste.gesellschafter[1].gesellschafterCompanyId, "BIELEFELD_HRB_777");
  assert.deepEqual(x.rek.map((p) => [p.ergebnis, p.ursprungName, p.firmen.map((f) => f.companyId)]), [["LISTE", "Muster GmbH", ["BIELEFELD_HRB_777"]]]);
});
await pruefe("LISTE, master-data 400: Stand FEHLER 'Speichern fehlgeschlagen', kein Wurf, laut protokolliert", async () => {
  const x = abh([new Error('master-data POST /internal/companies/shareholders → 400 {"error":"bad_request","detail":"gesellschafter[0].name is required"}'), { ergebnis: "FEHLER" }]);
  await G.gesellschafterlisteUebernehmen(ereignis(listeErgebnis), x.d);
  assert.equal(x.md.length, 2);
  assert.deepEqual(x.md[1].body, { companyId: ID, ergebnis: "FEHLER", fehler: 'Speichern fehlgeschlagen (Stammdatendienst antwortet 400): {"error":"bad_request","detail":"gesellschafter[0].name is required"}', listeDatum: "2025-03-01", format: "pdf", gesehenAt: "2026-12-13T10:00:00.000Z" });
  assert.equal(x.fehlerLog.length, 1);
  assert.equal(x.rek[0].ergebnis, "FEHLER");
});
await pruefe("LISTE, master-data ganz weg: Fehler geht an den Bus (nicht still)", async () => {
  const x = abh([new Error("master-data POST /internal/companies/shareholders → 500"), new Error("fetch failed")]);
  await assert.rejects(G.gesellschafterlisteUebernehmen(ereignis(listeErgebnis), x.d), /→ 500; Stand FEHLER ebenfalls nicht gespeichert: fetch failed/);
  assert.equal(x.rek.length, 0);
});
await pruefe("UNSICHER bleibt FEHLER mit Praefix (aelterer master-data-Stand versteht es)", async () => {
  const x = abh();
  await G.gesellschafterlisteUebernehmen(ereignis({ companyId: ID, ergebnis: "UNSICHER", gruende: ["Lesungen weichen ab: Anzahl Gesellschafter 2 / 3"], listeDatum: "2025-03-01", format: "pdf" }), x.d);
  assert.equal(x.md[0].body.fehler, "UNSICHER: Lesungen weichen ab: Anzahl Gesellschafter 2 / 3");
  assert.equal(x.rek[0].ergebnis, "UNSICHER");
});
await pruefe("LISTE ohne Inhalt und unbekanntes Ergebnis werden sichtbar", async () => {
  const x = abh();
  await G.gesellschafterlisteUebernehmen(ereignis({ companyId: ID, ergebnis: "LISTE", liste: null }), x.d);
  await G.gesellschafterlisteUebernehmen(ereignis({ companyId: ID, ergebnis: "TEILWEISE" }), x.d);
  assert.deepEqual(x.md.map((m) => m.body.fehler), ["Liste ohne Inhalt übermittelt", "Unbekanntes Ergebnis vom Leser: TEILWEISE"]);
});
await pruefe("fruehere Liste (PM-2026-0092): eigener Weg, kein Stand, keine Rekursion", async () => {
  const x = abh([{ gespeichert: true, zeilen: 2 }]);
  const e = ereignis({ ...listeErgebnis, historisch: true, listeDatum: "2015-03-01" }, null);
  assert.equal(G.istFruehereListe(e), true);
  assert.equal(G.istFruehereListe(ereignis(listeErgebnis)), false);
  await G.gesellschafterlisteUebernehmen(e, x.d);
  assert.deepEqual(x.md.map((m) => m.path), ["/internal/companies/shareholders/historisch"]);
  assert.equal(x.md[0].body.liste.gesellschafter[1].gesellschafterCompanyId, "BIELEFELD_HRB_777");
  assert.equal(x.rek.length, 0);
  // Aelterer Stammdatendienst: nie als gueltige Liste speichern, nur vermerken. Andere Fehler an den Bus.
  const alt = abh([new Error("master-data POST /internal/companies/shareholders/historisch → 404")]);
  await G.gesellschafterlisteUebernehmen(e, alt.d);
  assert.equal(alt.md.length, 1);
  await assert.rejects(G.gesellschafterlisteUebernehmen(e, abh([new Error("fetch failed")]).d), /fetch failed/);
  const leer = abh();
  await G.gesellschafterlisteUebernehmen(ereignis({ companyId: ID, ergebnis: "UNSICHER", historisch: true }, null), leer.d);
  assert.equal(leer.md.length, 0);
});
await pruefe("ohne companyId: Wurf", async () => {
  await assert.rejects(G.gesellschafterlisteUebernehmen({ data: { result: {} } }, abh().d), /missing result.companyId/);
});
await pruefe("speicherFehlerText ohne Status", () => {
  assert.equal(G.speicherFehlerText(new Error("fetch failed")), "Speichern fehlgeschlagen: fetch failed");
});

// ---- verflechtungen: Grund "nicht faellig" -----------------------------------------------------
console.log("verflechtungen: Grund, wenn die Liste nicht faellig ist");
const echtesFetch = globalThis.fetch;
const md = (routen) => {
  const anfragen = [];
  globalThis.fetch = async (url, init) => {
    const pfad = String(url).replace("http://127.0.0.1:9/test", "");
    const body = JSON.parse(init.body);
    anfragen.push({ pfad, body });
    const a = routen[pfad];
    if (a === undefined) return new Response("not found", { status: 404 });
    const wert = typeof a === "function" ? a(body) : a;
    return new Response(JSON.stringify(wert), { status: 200, headers: { "content-type": "application/json" } });
  };
  return anfragen;
};
const keinErzwungen = { query: async () => ({ rows: [], rowCount: 0 }) };
await pruefe("frische LISTE: Datum der Lesung und ab wann erneut", async () => {
  md({ "/internal/companies/shareholders/due": { companyIds: [] }, "/internal/companies/shareholders/staende": { firmen: [{ companyId: ID, registerType: "HRB", stand: { ergebnis: "LISTE", fehler: null, geprueftAt: "2026-12-01T09:00:00.000Z" } }] } });
  const r = await V.listeFaellig(keinErzwungen, ID);
  assert.deepEqual(r, { faellig: false, grund: "letzte Lesung am 01.12.2026 ergab LISTE; erneut ab 31.12.2026 (30-Tage-Sperre)" });
});
await pruefe("KEINE sperrt nur 7 Tage; ein KEINE vom alten Leser gar nicht (keineVor)", async () => {
  const anfragen = md({ "/internal/companies/shareholders/due": { companyIds: [] }, "/internal/companies/shareholders/staende": { firmen: [{ companyId: ID, registerType: "HRB", stand: { ergebnis: "KEINE", fehler: null, geprueftAt: "2027-01-10T09:00:00.000Z" } }] } });
  const r = await V.listeFaellig(keinErzwungen, ID);
  assert.equal(r.grund, "letzte Lesung am 10.01.2027 ergab KEINE; erneut ab 17.01.2027 (7-Tage-Sperre)");
  assert.deepEqual(anfragen[0].body, { companyIds: [ID], aelterAlsTage: 30, keineAelterAlsTage: 7, keineVor: V.KEINE_GILT_AB });
});
await pruefe("manueller Start: ohne und mit frueheren Listen", async () => {
  const erzwungen = (fruehere) => ({ query: async () => ({ rows: [{ fruehere }], rowCount: 1 }) });
  assert.deepEqual(await V.listeFaellig(erzwungen(0), ID, async () => assert.fail("nicht noetig")), { faellig: true, grund: "manuell gestartet" });
  assert.deepEqual(await V.listeFaellig(erzwungen(8), ID, async () => ["2019-05-05"]), { faellig: true, grund: "manuell gestartet, mit bis zu 8 früheren Listen", fruehere: 8, gelesen: ["2019-05-05"] });
});
await pruefe("unbekannte Firma heisst nicht mehr 'innerhalb der Sperre'", async () => {
  md({ "/internal/companies/shareholders/due": { companyIds: [] }, "/internal/companies/shareholders/staende": { firmen: [] } });
  const r = await V.listeFaellig(keinErzwungen, ID);
  assert.equal(r.grund, "Firma nicht als deutsche Registerfirma in den Stammdaten");
  assert.doesNotMatch(r.grund, /innerhalb/);
});
await pruefe("aelterer master-data-Stand ohne Endpunkt: allgemeine, aber ehrliche Fassung", async () => {
  md({ "/internal/companies/shareholders/due": { companyIds: [] } });
  const r = await V.listeFaellig(keinErzwungen, ID);
  assert.match(r.grund, /juenger als 30 Tage, oder die Firma ist nicht als deutsche Registerfirma bekannt/);
});
await pruefe("faellig: FEHLER und UNSICHER zaehlen nicht als Lesung", async () => {
  md({ "/internal/companies/shareholders/due": { companyIds: [ID] } });
  const r = await V.listeFaellig(keinErzwungen, ID);
  assert.equal(r.faellig, true);
  assert.match(r.grund, /nie gelesen, verworfen oder gescheitert/);
});
await pruefe("offeneListenAusMasterData: Auswahl in master-data, 404 heisst aelterer Stand", async () => {
  const anfragen = md({ "/internal/companies/shareholders/staende": (b) => ({ firmen: b.companyIds.map((companyId) => ({ companyId, registerType: "HRB", stand: null })) }) });
  assert.deepEqual(await N.offeneListenAusMasterData(["A_HRB_1"]), [{ companyId: "A_HRB_1", registerType: "HRB", stand: null }]);
  assert.deepEqual(anfragen[0].body, { companyIds: ["A_HRB_1"], nurOffen: true, fehlerAelterAlsStunden: 6 });
  await N.offeneListenAusMasterData(["A_HRB_1"], true);
  assert.equal(anfragen[1].body.keineVor, V.KEINE_GILT_AB, "ueberholte KEINE nur beim neuen Leser");
  assert.equal(anfragen[1].body.unsicherVor, N.LESER_STAND.seit, "von master-data Verworfenes ebenso");
  md({});
  assert.equal(await N.offeneListenAusMasterData(["A_HRB_1"]), null);
});
globalThis.fetch = echtesFetch;

// ---- Nachholung --------------------------------------------------------------------------------
console.log("gesellschafterliste-nachholung: Takt");
const JETZT = new Date("2026-12-13T12:00:00Z");
const stand = (ergebnis, fehler, stundenAlt) => ({ ergebnis, fehler, geprueftAt: new Date(JETZT.getTime() - stundenAlt * 3_600_000).toISOString() });
const nachholAbh = (o = {}) => {
  const anstoesse = [];
  const gefragt = [];
  return {
    anstoesse, gefragt,
    d: {
      aktiveNutzer: async () => o.nutzer ?? [{ actorId: "u1", tenantId: "t1" }],
      verflechtungenErlaubt: async (t) => !(o.ohneFeature ?? []).includes(t),
      bestand: async (actorId) => (o.bestand ?? {})[actorId] ?? [],
      offeneListen: async (ids) => {
        gefragt.push(ids);
        if (o.alt) return null;
        return ids.filter((id) => id in (o.offen ?? {})).map((id) => ({ companyId: id, stand: o.offen[id] }));
      },
      anstossen: async (p) => {
        anstoesse.push(p);
        return { userId: p.userId, angestossen: p.companyIds, geparkt: [], unbekannt: [] };
      },
      jetzt: () => JETZT,
      log: stummLog,
    },
  };
};
await pruefe("nur HRB, zuerst ohne Stand, dann aeltester Fehler; Deckel je Nutzer; Vorpruefung", async () => {
  const x = nachholAbh({
    bestand: { u1: ["A_HRB_1", "B_HRA_2", "C_HRB_3", "D_HRB_4", "UK_123", "E_HRB_5"] },
    offen: { A_HRB_1: stand("FEHLER", "Registerportal: Zeitüberschreitung: Download", 7), C_HRB_3: null, D_HRB_4: stand("FEHLER", "KI-Lesung fehlgeschlagen: Rate limit", 30), E_HRB_5: stand("FEHLER", "KI-Modell nicht freigegeben: x versteht keine Bilder", 48) },
  });
  const r = await N.gesellschafterlistenNachholen(x.d, new Map());
  assert.deepEqual(x.gefragt, [["A_HRB_1", "C_HRB_3", "D_HRB_4", "E_HRB_5"]]);
  assert.equal(x.anstoesse.length, 1);
  assert.deepEqual(x.anstoesse[0], { tenantId: "t1", userId: "u1", transaction: { id: "gesellschafterlisten:u1:2026-12", name: "Gesellschafterlisten nachholen" }, companyIds: ["C_HRB_3", "D_HRB_4"], zweck: "nachholung" });
  assert.deepEqual(r, { nutzer: 1, kandidaten: 3, angestossen: 2, geparkt: 0, unbekannt: 0, masterDataAlt: false });
});
await pruefe("Amtsdauer (PM-2026-0107): erst wenn keine Liste mehr fehlt, nur HRB, danach 24 Stunden Ruhe", async () => {
  const lauf = async (offen, g = new Map(), jetzt = JETZT) => {
    const x = nachholAbh({ bestand: { u1: ["A_HRB_1", "B_HRA_2", "C_HRB_3"] }, offen });
    const gefragt = [];
    x.d.jetzt = () => jetzt;
    x.d.ohneAmtsdauer = async (ids, n) => { gefragt.push(ids); return ids.slice(0, n); };
    const r = await N.gesellschafterlistenNachholen(x.d, g);
    return { r, gefragt, anstoesse: x.anstoesse, g };
  };
  // Eine nie gelesene Liste (laufender Import) hat Vorrang.
  const import_ = await lauf({ A_HRB_1: null });
  assert.deepEqual([import_.gefragt, import_.anstoesse.map((a) => a.companyIds)], [[], [["A_HRB_1"]]]);
  // Nichts fehlt: Abdruck mit eigenem Marker, ohne Gesellschafterliste, ohne Kontingent.
  const frei = await lauf({});
  assert.deepEqual(frei.gefragt, [["A_HRB_1", "C_HRB_3"]]);
  assert.deepEqual(frei.anstoesse, [{ tenantId: "t1", userId: "u1", transaction: { id: "gesellschafterlisten:u1:2026-12", name: "Gesellschafterlisten nachholen" }, companyIds: ["A_HRB_1", "C_HRB_3"], marker: ["bestelldatum", "ohne-gesellschafterliste"], zweck: "nachholung" }]);
  assert.equal(frei.r.amtsdauer, 2);
  // Kam kein Abdruck, fragt der Takt nicht jede Stunde.
  assert.deepEqual((await lauf({}, frei.g)).anstoesse, []);
  assert.equal((await lauf({}, frei.g, new Date(JETZT.getTime() + 25 * 3_600_000))).anstoesse.length, 1);
  // Eine gescheiterte Lesung haelt sie nicht auf.
  const fehler = await lauf({ A_HRB_1: stand("FEHLER", "KI-Lesung fehlgeschlagen: Rate limit", 30) });
  assert.equal(fehler.anstoesse.length, 2);
});
await pruefe("fruehere Listen: erst wenn Listen und Amtsdauer stehen, nur neue App, zwei je Takt, 24 Stunden Ruhe", async () => {
  const lauf = async ({ offen = {}, amtsdauer = [], version = "0.1.1037", gedaechtnis = new Map() } = {}) => {
    const anstoesse = [];
    const gefragt = [];
    const b = await N.gesellschafterlistenNachholen({
      aktiveNutzer: async () => [{ actorId: "u1", tenantId: "t1", version }],
      verflechtungenErlaubt: async () => true,
      bestand: async () => ["A_HRB_1", "B_HRB_2", "C_HRB_3", "D_HRA_4"],
      offeneListen: async (ids) => ids.filter((id) => id in offen).map((companyId) => ({ companyId, stand: offen[companyId] })),
      anstossen: async (p) => { anstoesse.push(p); return { angestossen: p.companyIds, geparkt: [], unbekannt: [] }; },
      ohneAmtsdauer: async () => amtsdauer,
      ohneFruehere: async (ids) => { gefragt.push(ids); return ids; },
      jetzt: () => new Date("2027-02-01T10:00:00Z"),
      log: { info() {}, warn() {} },
    }, gedaechtnis);
    return { b, anstoesse, gefragt, gedaechtnis };
  };
  const frei = await lauf();
  assert.deepEqual(frei.anstoesse.map((a) => [a.companyIds, a.marker, a.zweck]), [[["A_HRB_1", "B_HRB_2"], undefined, "nachholung"]]);
  assert.deepEqual([frei.gefragt, frei.b.fruehere], [[["A_HRB_1", "B_HRB_2", "C_HRB_3"]], 2]);
  assert.deepEqual((await lauf({ gedaechtnis: frei.gedaechtnis })).anstoesse.map((a) => a.companyIds), [["C_HRB_3"]], "dieselbe Firma erst nach 24 Stunden wieder");
  assert.equal((await lauf({ offen: { A_HRB_1: null } })).gefragt.length, 0, "eine fehlende Liste geht vor");
  assert.equal((await lauf({ amtsdauer: ["A_HRB_1"] })).gefragt.length, 0, "die Amtsdauer geht vor");
  assert.equal((await lauf({ version: "0.1.1036" })).gefragt.length, 0, "aeltere App kann es nicht");
});
await pruefe("dauerhafte Fehler und UNSICHER werden nicht nachgeholt", () => {
  assert.equal(N.istDauerhafterFehler(stand("FEHLER", "UNSICHER: Kopf passt nicht", 10)), true);
  assert.equal(N.istDauerhafterFehler(stand("FEHLER", "Registerportal: Gericht/Art nicht im Portal-Select: X / HRB", 10)), true);
  assert.equal(N.istDauerhafterFehler(stand("FEHLER", "Registerlauf gescheitert, die Liste wurde nicht geladen: x", 10)), false);
  assert.equal(N.istDauerhafterFehler(null), false);
});
// Die Zeitpunkte haengen am Stand des Lesers (LESER_STAND), nicht an festen Daten: Wird der
// Stand angehoben (zuletzt 2026-12-16 fuer die Namenshistorie, B20), gelten die Faelle weiter.
const STAND_MS = Date.parse(N.LESER_STAND.seit);
const vorStand = (stunden) => new Date(STAND_MS - stunden * 3_600_000).toISOString();
const nachStand = (stunden) => new Date(STAND_MS + stunden * 3_600_000).toISOString();
const [VMAJ, VMIN, VPAT] = N.LESER_STAND.version.split(".").map(Number);
const VERSION_NEU = `${VMAJ}.${VMIN}.${VPAT + 4}`;
const VERSION_ALT = `${VMAJ}.${VMIN}.${VPAT - 1}`;
await pruefe("G6: eine Verwerfung von vor dem Stand des Lesers ist fuer den neuen Leser nicht dauerhaft", () => {
  const alt = { ergebnis: "FEHLER", fehler: "UNSICHER: weder Stammkapital noch vollstaendige Prozentangaben", geprueftAt: vorStand(38) };
  const neu = { ...alt, geprueftAt: nachStand(10) };
  assert.equal(N.istUeberholteVerwerfung(alt), true);
  assert.equal(N.istUeberholteVerwerfung(neu), false, "nach dem Stand geprueft: das Urteil des neuen Lesers gilt");
  assert.equal(/T23:00:00\.000Z$/.test(new Date(STAND_MS).toISOString()), true, "der Stand beginnt um Mitternacht Berliner Zeit");
  assert.equal(N.istUeberholteVerwerfung({ ...alt, geprueftAt: new Date(STAND_MS - 1000).toISOString() }), true, "Grenze in Berliner Zeit");
  assert.equal(N.istUeberholteVerwerfung({ ...alt, geprueftAt: new Date(STAND_MS).toISOString() }), false);
  assert.equal(N.istUeberholteVerwerfung({ ...alt, fehler: "Registerportal: Gericht/Art nicht im Portal-Select: X / HRB" }), false, "nur Verwerfungen");
  assert.equal(N.istUeberholteVerwerfung({ ...alt, ergebnis: "LISTE", fehler: null }), false);
  assert.equal(N.istUeberholteVerwerfung(null), false);
  assert.equal(N.istUeberholteVerwerfung({ ergebnis: "UNSICHER", fehler: null, geprueftAt: vorStand(38) }), true, "von master-data verworfen");
  assert.equal(N.istDauerhafterFehler(alt), true, "ohne neuen Leser bleibt es dabei");
  assert.equal(N.istDauerhafterFehler(alt, true), false);
  assert.equal(N.istDauerhafterFehler(neu, true), true);
  assert.equal(N.istDauerhafterFehler({ ...alt, fehler: "KI-Modell nicht freigegeben" }, true), true, "andere dauerhafte Fehler bleiben dauerhaft");
});
await pruefe("G6: neuer Leser ab der Version aus LESER_STAND; unbekannte Version zaehlt nicht", () => {
  assert.equal(N.LESER_STAND.version, "0.1.1037", "Stand vom 2027-01-01 (Registerordner gilt); beim Anheben hier mitziehen");
  for (const v of [N.LESER_STAND.version, VERSION_NEU, `v${VERSION_NEU}`, "0.2.0", "1.0.0"]) assert.equal(N.hatNeuenLeser(v), true, v);
  for (const v of [VERSION_ALT, "0.1.999", "", null, undefined, "Desktop", "abc"]) assert.equal(N.hatNeuenLeser(v), false, String(v));
});
await pruefe("G6 im Takt: ueberholte Verwerfung wird nur beim Nutzer mit neuem Leser nachgeholt, eine frische nie", async () => {
  const offen = {
    ALT_HRB_1: { ergebnis: "FEHLER", fehler: "UNSICHER: Lesungen weichen ab", geprueftAt: vorStand(110) },
    FRISCH_HRB_2: { ergebnis: "FEHLER", fehler: "UNSICHER: Lesungen weichen ab", geprueftAt: nachStand(10) },
  };
  const bestand = { u1: ["ALT_HRB_1", "FRISCH_HRB_2"] };
  const spaeter = () => new Date(STAND_MS + 21 * 3_600_000);
  for (const [version, erwartet] of [[VERSION_NEU, [["ALT_HRB_1"]]], [VERSION_ALT, []], [null, []], [undefined, []]]) {
    const x = nachholAbh({ nutzer: [{ actorId: "u1", tenantId: "t1", version }], bestand, offen });
    x.d.jetzt = spaeter;
    await N.gesellschafterlistenNachholen(x.d, new Map());
    assert.deepEqual(x.anstoesse.map((a) => a.companyIds), erwartet, `Version ${version}`);
  }
});
await pruefe("G6: die Abfrage der aktiven Nutzer liefert die App-Version mit", async () => {
  const gesehen = [];
  const q = { query: async (sql, werte) => { gesehen.push({ sql, werte }); return { rows: [{ actorId: "u1", tenantId: "t1", version: "0.1.1012" }] }; } };
  assert.deepEqual(await N.aktiveNutzerAus(q), [{ actorId: "u1", tenantId: "t1", version: "0.1.1012" }]);
  assert.match(gesehen[0].sql, /SELECT "actorId", "tenantId", version FROM "NutzerAktivitaet"/);
});
await pruefe("Gedaechtnis: dieselbe Firma fruehestens nach 6 Stunden, nach drei Anstoessen taeglich", async () => {
  const g = new Map();
  const x = nachholAbh({ bestand: { u1: ["A_HRB_1"] }, offen: { A_HRB_1: null } });
  await N.gesellschafterlistenNachholen(x.d, g);
  await N.gesellschafterlistenNachholen(x.d, g);
  assert.equal(x.anstoesse.length, 1);
  assert.deepEqual(g.get("A_HRB_1"), { am: JETZT.getTime(), mal: 1 });
  const t = JETZT.getTime();
  assert.equal(N.istGesperrt({ am: t - 5 * 3_600_000, mal: 2 }, t), true);
  assert.equal(N.istGesperrt({ am: t - 7 * 3_600_000, mal: 2 }, t), false);
  assert.equal(N.istGesperrt({ am: t - 7 * 3_600_000, mal: 3 }, t), true);
  assert.equal(N.istGesperrt({ am: t - 25 * 3_600_000, mal: 3 }, t), false);
});
await pruefe("ohne Feature, ohne HRB oder ohne offene Liste: kein Anstoss", async () => {
  const x = nachholAbh({ nutzer: [{ actorId: "u1", tenantId: "aus" }, { actorId: "u2", tenantId: "t2" }, { actorId: "u3", tenantId: "t3" }], ohneFeature: ["aus"], bestand: { u1: ["A_HRB_1"], u2: ["B_HRA_2"], u3: ["C_HRB_3"] }, offen: { A_HRB_1: null } });
  const r = await N.gesellschafterlistenNachholen(x.d, new Map());
  assert.equal(x.anstoesse.length, 0);
  assert.deepEqual(x.gefragt, [["C_HRB_3"]]);
  assert.equal(r.nutzer, 1);
});
await pruefe("dieselbe Firma bei zwei Nutzern nur einmal; Gesamtdeckel", async () => {
  const nutzer = Array.from({ length: 40 }, (_, i) => ({ actorId: `u${i}`, tenantId: "t" }));
  const bestand = Object.fromEntries(nutzer.map((u, i) => [u.actorId, ["GEMEINSAM_HRB_1", `X_HRB_${i}a`, `X_HRB_${i}b`]]));
  const offen = Object.fromEntries(Object.values(bestand).flat().map((id) => [id, null]));
  const x = nachholAbh({ nutzer, bestand, offen });
  const r = await N.gesellschafterlistenNachholen(x.d, new Map());
  const alle = x.anstoesse.flatMap((a) => a.companyIds);
  assert.equal(alle.filter((id) => id === "GEMEINSAM_HRB_1").length, 1);
  assert.equal(alle.length, N.NACHHOL_JE_LAUF);
  assert.equal(new Set(alle).size, alle.length);
  assert.ok(x.anstoesse.every((a) => a.companyIds.length <= N.NACHHOL_JE_NUTZER));
  assert.equal(r.angestossen, N.NACHHOL_JE_LAUF);
});
await pruefe("aelterer master-data-Stand: Takt setzt aus", async () => {
  const x = nachholAbh({ bestand: { u1: ["A_HRB_1"] }, alt: true });
  const r = await N.gesellschafterlistenNachholen(x.d, new Map());
  assert.equal(r.masterDataAlt, true);
  assert.equal(x.anstoesse.length, 0);
});
await pruefe("Fehler bei einem Nutzer haelt die anderen nicht auf", async () => {
  const x = nachholAbh({ nutzer: [{ actorId: "kaputt", tenantId: "t" }, { actorId: "u1", tenantId: "t" }], bestand: { u1: ["A_HRB_1"] }, offen: { A_HRB_1: null } });
  const bestand = x.d.bestand;
  x.d.bestand = async (a) => { if (a === "kaputt") throw new Error("master-data weg"); return bestand(a); };
  await still(() => N.gesellschafterlistenNachholen(x.d, new Map()));
  assert.deepEqual(x.anstoesse.map((a) => a.userId), ["u1"]);
});

// ---- SQL gegen ein eingebettetes Postgres ---------------------------------------------------------
console.log("SQL gegen eingebettetes Postgres");
let PGlite = null;
try { ({ PGlite } = await import("@electric-sql/pglite")); } catch { /* nicht installiert */ }
if (!PGlite) {
  console.log("  --   uebersprungen: @electric-sql/pglite ist hier nicht installiert");
} else {
  const db = new PGlite();
  const q = { query: async (text, params) => { const r = await db.query(text, params ?? []); return { rows: r.rows, rowCount: r.affectedRows ?? r.rows.length }; } };
  await pruefe("firmenOhneAmtsdauer: nur Leitung ohne Datum, frischer Stand, Abdruck nicht schon gelesen; neueste zuerst", async () => {
    const eigen = new PGlite();
    const e = { query: async (text, params) => ({ rows: (await eigen.query(text, params ?? [])).rows }) };
    const AM = await import("../src/lib/amtsdauer-nachholung.ts");
    const basis = `CREATE TABLE "StructuredContent" ("companyId" TEXT PRIMARY KEY, "updatedAt" TIMESTAMPTZ NOT NULL);
      CREATE TABLE "ManagingDirector" (id SERIAL PRIMARY KEY, "companyId" TEXT NOT NULL, "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW());`;
    await eigen.exec(basis);
    await eigen.exec(`INSERT INTO "StructuredContent" VALUES ('OHNE_SPALTEN_HRB_1', NOW()); INSERT INTO "ManagingDirector" ("companyId") VALUES ('OHNE_SPALTEN_HRB_1');`);
    assert.deepEqual(await AM.firmenOhneAmtsdauer(e, ["OHNE_SPALTEN_HRB_1"], 5), ["OHNE_SPALTEN_HRB_1"]);
    await eigen.exec(`ALTER TABLE "StructuredContent" ADD "abdruckGelesenAm" TIMESTAMPTZ; ALTER TABLE "ManagingDirector" ADD "bestelltAm" DATE, ADD "bestelltSpaetestens" DATE, ADD rolle TEXT;
      INSERT INTO "StructuredContent" VALUES ('ALT_HRB_1', NOW() - interval '2 days', NULL), ('NEU_HRB_2', NOW() - interval '1 hour', NULL), ('BELEGT_HRB_3', NOW(), NOW()), ('GELESEN_HRB_4', NOW(), NOW()),
        ('PROKURA_HRB_5', NOW(), NULL), ('VERALTET_HRB_6', NOW() - interval '40 days', NULL), ('NACHZUEGLER_HRB_7', NOW() - interval '3 days', NOW() - interval '5 days'), ('LANGEHER_HRB_8', NOW() - interval '4 days', NOW() - interval '45 days');
      INSERT INTO "ManagingDirector" ("companyId", "createdAt", "bestelltAm", "bestelltSpaetestens", rolle) VALUES
        ('ALT_HRB_1', NOW() - interval '2 days', NULL, NULL, 'Geschäftsführer(in)'), ('NEU_HRB_2', NOW(), '2010-01-01', NULL, 'Geschäftsführer(in)'), ('NEU_HRB_2', NOW(), NULL, NULL, 'Geschäftsführer(in)'),
        ('BELEGT_HRB_3', NOW(), '2010-01-01', NULL, NULL), ('BELEGT_HRB_3', NOW(), NULL, '2005-01-01', NULL), ('GELESEN_HRB_4', NOW() - interval '1 day', NULL, NULL, 'Geschäftsführer(in)'),
        ('PROKURA_HRB_5', NOW(), NULL, NULL, 'Prokurist(in)'), ('VERALTET_HRB_6', NOW() - interval '40 days', NULL, NULL, NULL), ('NACHZUEGLER_HRB_7', NOW() - interval '3 days', NULL, NULL, NULL), ('LANGEHER_HRB_8', NOW() - interval '60 days', NULL, NULL, NULL);`);
    const alle = ["ALT_HRB_1", "NEU_HRB_2", "BELEGT_HRB_3", "GELESEN_HRB_4", "PROKURA_HRB_5", "VERALTET_HRB_6", "NACHZUEGLER_HRB_7", "LANGEHER_HRB_8"];
    assert.deepEqual(await AM.firmenOhneAmtsdauer(e, alle, 10), ["NEU_HRB_2", "ALT_HRB_1", "NACHZUEGLER_HRB_7", "LANGEHER_HRB_8"]);
    assert.deepEqual(await AM.firmenOhneAmtsdauer(e, alle, 1), ["NEU_HRB_2"]);
    assert.deepEqual(await AM.firmenOhneAmtsdauer(e, [], 1), []);
    await eigen.close();
  });
  await db.exec(`
    CREATE TABLE "NutzerAktivitaet" ("actorId" TEXT PRIMARY KEY, "tenantId" TEXT, geraet TEXT NOT NULL DEFAULT 'Desktop', version TEXT, "appZuletztAt" TIMESTAMPTZ(6));
    INSERT INTO "NutzerAktivitaet" ("actorId", "tenantId", version, "appZuletztAt") VALUES
      ('online', 't1', '0.1.1012', NOW() - interval '2 minutes'), ('offline', 't1', '0.1.1012', NOW() - interval '3 hours'), ('ohneTenant', NULL, NULL, NOW()), ('nieApp', 't1', NULL, NULL);
    CREATE TABLE "CompanyTombstone" ("userId" TEXT NOT NULL, "companyId" TEXT NOT NULL, "deletedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(), PRIMARY KEY ("userId", "companyId"));
    INSERT INTO "CompanyTombstone" VALUES ('online', 'WEG_HRB_1', NOW()), ('andere', 'A_HRB_1', NOW());
    CREATE TABLE "FirmenZustand" ("actorId" TEXT NOT NULL, "companyId" TEXT NOT NULL, zustand TEXT NOT NULL, PRIMARY KEY ("actorId", "companyId"));
    INSERT INTO "FirmenZustand" VALUES ('online', 'RUHT_HRB_2', 'ruhend'), ('online', 'A_HRB_1', 'aktiv');
    CREATE TABLE "VerflechtungKontext" (kontext TEXT PRIMARY KEY, "tenantId" TEXT NOT NULL, "ursprungCompanyId" TEXT NOT NULL, "transactionId" TEXT NOT NULL, "quelleTransactionId" TEXT, "userId" TEXT, "maxTiefe" INT NOT NULL, "maxFirmen" INT NOT NULL, "ohneBremse" BOOLEAN NOT NULL DEFAULT FALSE, "erstelltAt" TIMESTAMP NOT NULL DEFAULT NOW());
    CREATE TABLE "VerflechtungBesuch" (kontext TEXT NOT NULL REFERENCES "VerflechtungKontext"(kontext) ON DELETE CASCADE, "companyId" TEXT NOT NULL, tiefe INT NOT NULL, status TEXT NOT NULL, grund TEXT, gericht TEXT, art TEXT, nummer TEXT, zusatz TEXT, "aktualisiertAt" TIMESTAMP NOT NULL DEFAULT NOW(), PRIMARY KEY (kontext, "companyId"));
    INSERT INTO "VerflechtungKontext" (kontext, "tenantId", "ursprungCompanyId", "transactionId", "maxTiefe", "maxFirmen") VALUES ('k1', 't1', 'W_HRB_9', 'verflechtungen:k1', 1, 200);
    INSERT INTO "VerflechtungBesuch" (kontext, "companyId", tiefe, status) VALUES ('k1', '${ID}', 1, 'angestossen');
    CREATE TABLE "VerflechtungErzwungen" ("companyId" TEXT PRIMARY KEY, bis TIMESTAMP NOT NULL);
  `);
  const { readFileSync: lies } = await import("node:fs");
  await db.exec(lies(new URL("../prisma/migrations/20261228_verflechtung_fruehere/migration.sql", import.meta.url), "utf8"));
  await pruefe("aktive Nutzer: nur AVA in den letzten 15 Minuten, mit Tenant", async () => {
    assert.deepEqual(await N.aktiveNutzerAus(q), [{ actorId: "online", tenantId: "t1", version: "0.1.1012" }]);
  });
  await pruefe("Bestand ohne geloeschte und ruhende Firmen, Tombstones anderer zaehlen nicht", async () => {
    const r = await N.bestandDesNutzers(q, "online", async () => [
      { userId: "online", companyId: "A_HRB_1" }, { userId: "online", companyId: "WEG_HRB_1" }, { userId: "online", companyId: "RUHT_HRB_2" }, { userId: "online", companyId: "A_HRB_1" }, { userId: "online", companyId: "" },
    ]);
    assert.deepEqual(r, ["A_HRB_1"]);
  });
  await pruefe("nachListe mit FEHLER schliesst den offenen Besuch und legt keinen Kontext an", async () => {
    await V.nachListe(q, { tenantId: "t1", companyId: ID, ursprungName: null, quelleTransactionId: null, firmen: [], ergebnis: "FEHLER" });
    const b = (await db.query(`SELECT status, grund FROM "VerflechtungBesuch" WHERE "companyId" = $1`, [ID])).rows;
    assert.deepEqual(b, [{ status: "erledigt", grund: "FEHLER" }]);
    await V.nachListe(q, { tenantId: "t1", companyId: "NEU_HRB_1", ursprungName: null, quelleTransactionId: null, firmen: [], ergebnis: "FEHLER" });
    assert.equal((await db.query(`SELECT count(*)::int AS n FROM "VerflechtungKontext"`)).rows[0].n, 1);
  });
  // PM-2027-0134: Listen der Holdings ("geht nicht in die Tiefe").
  const besuche = async (kontext) => (await db.query(`SELECT "companyId" AS id, tiefe, status, grund FROM "VerflechtungBesuch" WHERE kontext = $1 ORDER BY tiefe, "companyId"`, [kontext])).rows;
  const kontextMit = async (kontext, maxTiefe, zeilen) => {
    await db.query(`INSERT INTO "VerflechtungKontext" (kontext, "tenantId", "ursprungCompanyId", "transactionId", "maxTiefe", "maxFirmen") VALUES ($1, 't1', 'W_HRB_9', $2, $3, 200)`, [kontext, `verflechtungen:${kontext}`, maxTiefe]);
    for (const [id, tiefe, status, grund = null, alter = "0 hours"] of zeilen) await db.query(`INSERT INTO "VerflechtungBesuch" (kontext, "companyId", tiefe, status, grund, "aktualisiertAt") VALUES ($1, $2, $3, $4, $5, NOW() - $6::interval)`, [kontext, id, tiefe, status, grund, alter]);
  };
  const halter = (...ids) => ids.map((companyId) => ({ companyId, gericht: "", art: "", nummer: "", zusatz: "", name: "" }));
  /** master-data nimmt jeden Anstoss an und merkt ihn sich. */
  const mitAnstoss = async (fn) => {
    const vorher = globalThis.fetch;
    const angestossen = [];
    globalThis.fetch = async (url, init) => {
      assert.match(String(url), /\/internal\/verflechtungen\/anstossen$/);
      const ids = JSON.parse(init.body).companyIds;
      angestossen.push(...ids);
      return new Response(JSON.stringify({ userId: "online", angestossen: ids, geparkt: [], unbekannt: [] }), { status: 200, headers: { "content-type": "application/json" } });
    };
    try { await still(() => fn(angestossen)); } finally { globalThis.fetch = vorher; }
  };
  const keineDa = async () => new Map();
  const PORTAL = "Registerportal hat bei 4 Versuchen nicht geantwortet (Zeitüberschreitung: Suchergebnis). AVA liest die Liste später von selbst.";
  await pruefe("welcher Fehler sich von selbst gibt", () => {
    for (const f of [PORTAL, "Registerportal: Zeitüberschreitung: Suchergebnis", "Portal-Stundenbudget ausgeschöpft (55/60)", "Speichern fehlgeschlagen (Stammdatendienst antwortet 502)"]) assert.equal(V.istAusfall(f), true, f);
    for (const f of [null, "", "KI-Modell nicht freigegeben", "Registerportal: Gericht/Art nicht im Portal-Select: X / HRB", "Speichern fehlgeschlagen (Stammdatendienst antwortet 400)"]) assert.equal(V.istAusfall(f), false, String(f));
  });
  await pruefe("Portal antwortet nicht: Holding bleibt offen, kommt nach sechs Stunden wieder dran, nach fünf Ausfällen ist Schluss", async () => {
    await kontextMit("k2", 1, [["HOLD_HRB_1", 1, "angestossen"]]);
    const ausfall = () => V.nachListe(q, { tenantId: "t1", companyId: "HOLD_HRB_1", ursprungName: null, quelleTransactionId: "verflechtungen:k2", firmen: [], ergebnis: "FEHLER", fehler: PORTAL }, keineDa);
    await mitAnstoss(async (angestossen) => {
      await ausfall();
      assert.match((await besuche("k2"))[0].grund, /^Ausfall 1: Registerportal hat/);
      await db.query(`UPDATE "VerflechtungBesuch" SET "aktualisiertAt" = NOW() - interval '2 hours' WHERE kontext = 'k2'`);
      await V.nachziehen(q, keineDa);
      assert.deepEqual(angestossen, []);
      for (let n = 2; n <= V.AUSFALL_HOECHSTENS; n++) {
        await db.query(`UPDATE "VerflechtungBesuch" SET "aktualisiertAt" = NOW() - interval '7 hours' WHERE kontext = 'k2'`);
        await V.nachziehen(q, keineDa);
        assert.equal(angestossen.length, n - 1);
        assert.equal((await besuche("k2"))[0].status, "angestossen");
        await ausfall();
      }
    });
    assert.deepEqual(await besuche("k2"), [{ id: "HOLD_HRB_1", tiefe: 1, status: "erledigt", grund: "FEHLER" }]);
  });
  await pruefe("Liste der Holding liegt schon vor: kein Abruf, und es geht von ihr aus weiter", async () => {
    await kontextMit("k3", 3, [["WURZEL_HRB_3", 0, "angestossen"]]);
    const da = async (ids) => new Map(ids.filter((id) => id === "HOLD_HRB_3").map((id) => [id, halter("OBEN_HRB_3", "WURZEL_HRB_3")]));
    await mitAnstoss(async (angestossen) => {
      await V.nachListe(q, { tenantId: "t1", companyId: "WURZEL_HRB_3", ursprungName: "Muster GmbH", quelleTransactionId: "verflechtungen:k3", firmen: halter("HOLD_HRB_3"), ergebnis: "LISTE" }, da);
      assert.deepEqual(angestossen, ["OBEN_HRB_3"]);
    });
    assert.deepEqual((await besuche("k3")).map((b) => [b.id, b.tiefe, b.status]), [["WURZEL_HRB_3", 0, "erledigt"], ["HOLD_HRB_3", 1, "erledigt"], ["OBEN_HRB_3", 2, "angestossen"]]);
  });
  await pruefe("der Leser meldet „nicht fällig“: alle offenen Besuche der Holding schließen, fremde Tenants nicht", async () => {
    await kontextMit("k4", 1, [["HOLD_HRB_4", 1, "angestossen"]]);
    await kontextMit("k5", 2, [["HOLD_HRB_4", 1, "angestossen"]]);
    await mitAnstoss(async (angestossen) => {
      const da = async (ids) => new Map(ids.filter((id) => id === "HOLD_HRB_4").map((id) => [id, halter("OBEN_HRB_4")]));
      assert.equal(await V.ohneLesungAbschliessen(q, "t2", "HOLD_HRB_4", da), 0);
      assert.equal(await V.ohneLesungAbschliessen(q, "t1", "HOLD_HRB_4", keineDa), 0);
      assert.equal(await V.ohneLesungAbschliessen(q, "t1", "HOLD_HRB_4", da), 2);
      assert.deepEqual(angestossen, ["OBEN_HRB_4"]); // k4 endet bei einer Ebene
    });
    assert.deepEqual((await besuche("k4")).map((b) => b.status), ["erledigt"]);
    assert.deepEqual((await besuche("k5")).map((b) => [b.id, b.status]), [["HOLD_HRB_4", "erledigt"], ["OBEN_HRB_4", "angestossen"]]);
  });
  await pruefe("Firma im eigenen Import und zugleich Holding einer anderen: ihre eigenen Halter werden trotzdem besucht", async () => {
    await kontextMit("k6", 1, [["HOLD_HRB_6", 1, "angestossen"]]);
    await mitAnstoss(async (angestossen) => {
      await V.nachListe(q, { tenantId: "t1", companyId: "HOLD_HRB_6", ursprungName: null, quelleTransactionId: "import-1", firmen: halter("OBEN_HRB_6"), ergebnis: "LISTE" }, keineDa);
      assert.deepEqual(angestossen, ["OBEN_HRB_6"]);
    });
    assert.deepEqual((await besuche("k6")).map((b) => [b.id, b.status]), [["HOLD_HRB_6", "erledigt"]]);
  });
  await pruefe("alte offene Besuche: abgeschlossen, wenn die Liste längst vorliegt; verschollene kommen noch einmal dran", async () => {
    await kontextMit("k7", 1, [["DA_HRB_7", 1, "angestossen", null, "5 days"], ["WEG_HRB_7", 1, "angestossen", null, "3 days"], ["NEU_HRB_7", 1, "angestossen", null, "5 hours"], ["URALT_HRB_7", 1, "angestossen", null, "20 days"]]);
    await mitAnstoss(async () => {
      const r = await V.nachziehen(q, async (ids) => new Map(ids.filter((id) => id === "DA_HRB_7").map((id) => [id, []])));
      assert.equal(r.abgeschlossen, 1);
    });
    const k7 = Object.fromEntries((await besuche("k7")).map((b) => [b.id, `${b.status} ${b.grund ?? ""}`.trim()]));
    assert.equal(k7.DA_HRB_7, "erledigt");
    assert.equal(k7.NEU_HRB_7, "angestossen");
    assert.match(k7.WEG_HRB_7, /^geparkt Ausfall 1: keine Rückmeldung/);
    assert.ok(!k7.URALT_HRB_7.startsWith("angestossen"));
  });
  await pruefe("manuell gestartet: Eintrag wird verbraucht, kein master-data-Aufruf", async () => {
    await V.erzwingen(q, ID);
    const r = await V.listeFaellig(q, ID);
    assert.deepEqual(r, { faellig: true, grund: "manuell gestartet" });
    assert.equal((await db.query(`SELECT count(*)::int AS n FROM "VerflechtungErzwungen"`)).rows[0].n, 0);
  });
  await pruefe("fruehere Listen: Migration, Wunsch bleibt bis zum Lauf, gedeckelt, verfaellt nach der Stunde", async () => {
    await db.exec(lies(new URL("../prisma/migrations/20261228_verflechtung_fruehere/migration.sql", import.meta.url), "utf8")); // zweites Mal: ohne Wirkung
    const gelesen = async () => ["2019-05-05"];
    await V.erzwingen(q, ID, 99);
    await V.erzwingen(q, ID); // gewoehnlicher Start danach nimmt den Wunsch nicht zurueck
    assert.equal((await V.listeFaellig(q, ID, gelesen)).fruehere, 8);
    await V.erzwingen(q, ID, 5);
    await db.query(`UPDATE "VerflechtungErzwungen" SET bis = NOW() - interval '1 minute'`);
    await V.erzwingen(q, ID);
    assert.deepEqual(await V.listeFaellig(q, ID, gelesen), { faellig: true, grund: "manuell gestartet" });
  });
  const F = await import("../src/lib/fruehere-listen.ts");
  await db.exec(lies(new URL("../prisma/migrations/20270101_gesellschafterliste_fruehere/migration.sql", import.meta.url), "utf8"));
  await db.exec(`
    CREATE TABLE "ShareholderListCheck" ("companyId" TEXT PRIMARY KEY, ergebnis TEXT NOT NULL, "listeDatum" DATE, "geprueftAt" TIMESTAMP NOT NULL);
    CREATE TABLE "Shareholding" (id SERIAL PRIMARY KEY, "companyId" TEXT NOT NULL, "listeDatum" DATE NOT NULL, typ TEXT NOT NULL, "personName" TEXT, "gesellschafterFirmaText" TEXT);
    INSERT INTO "ShareholderListCheck" VALUES ('NEU_HRB_1', 'LISTE', '2024-05-05', '2027-01-02'), ('ALT_HRB_2', 'LISTE', '2020-01-01', '2026-11-01'), ('VOLL_HRB_3', 'LISTE', '2024-01-01', '2027-01-03'), ('OHNE_HRB_4', 'KEINE', NULL, '2027-01-03');
    INSERT INTO "Shareholding" ("companyId", "listeDatum", typ, "personName", "gesellschafterFirmaText") VALUES
      ('NEU_HRB_1', '2024-05-05', 'PERSON', 'Max Muster', NULL), ('NEU_HRB_1', '2024-05-05', 'FIRMA', NULL, 'Holding GmbH'), ('NEU_HRB_1', '2019-01-01', 'PERSON', 'Karl Alt', NULL),
      ('ALT_HRB_2', '2020-01-01', 'PERSON', 'Eva Weg', NULL),
      ('VOLL_HRB_3', '2024-01-01', 'PERSON', 'A', NULL), ('VOLL_HRB_3', '2020-01-01', 'PERSON', 'A', NULL), ('VOLL_HRB_3', '2015-01-01', 'PERSON', 'A', NULL), ('VOLL_HRB_3', '2010-01-01', 'PERSON', 'A', NULL);
  `);
  await pruefe("fruehere Listen: was noch zu lesen ist, mit den heutigen Gesellschaftern", async () => {
    assert.deepEqual(await F.nachlesenFuer(q, q, "NEU_HRB_1"), { hoechstens: 2, gelesen: ["2019-01-01"], gesellschafter: [{ typ: "PERSON", name: "Max Muster" }, { typ: "FIRMA", name: "Holding GmbH" }] });
    assert.equal(await F.nachlesenFuer(q, q, "VOLL_HRB_3"), null, "drei sind genug");
    assert.deepEqual(await F.nachlesenFuer(q, q, "UNGELESEN_HRB_9"), { hoechstens: 3, gelesen: [], gesellschafter: [] });
    assert.equal(await F.nachlesenFuer({ query: async () => { throw new Error("Tabelle fehlt"); } }, q, "NEU_HRB_1"), null, "nicht feststellbar: nicht lesen");
  });
  await pruefe("fruehere Listen: Firmen zum Nachholen, erledigt nach dem Abschluss, Fehlversuch nach sieben Tagen erneut", async () => {
    const alle = ["ALT_HRB_2", "VOLL_HRB_3", "OHNE_HRB_4", "NEU_HRB_1"];
    assert.deepEqual(await F.firmenOhneFruehere(q, q, alle, 5), ["NEU_HRB_1", "ALT_HRB_2"]);
    await F.fruehereVermerken(q, { companyId: "NEU_HRB_1", listen: 2, fehler: null });
    await F.fruehereVermerken(q, { companyId: "ALT_HRB_2", listen: 0, fehler: "Registerportal: Zeitüberschreitung" });
    assert.deepEqual([await F.firmenOhneFruehere(q, q, alle, 5), await F.nachlesenFuer(q, q, "NEU_HRB_1")], [[], null]);
    await db.query(`UPDATE "GesellschafterlisteFruehere" SET "geprueftAt" = NOW() - interval '8 days'`);
    assert.deepEqual(await F.firmenOhneFruehere(q, q, alle, 5), ["ALT_HRB_2"]);
    await F.fruehereVermerken(q, { companyId: "ALT_HRB_2", listen: 1, fehler: null });
    await F.fruehereVermerken(q, { companyId: "ALT_HRB_2", listen: 0, fehler: "spaeter" });
    assert.deepEqual((await db.query(`SELECT listen, fehler FROM "GesellschafterlisteFruehere" WHERE "companyId" = 'ALT_HRB_2'`)).rows, [{ listen: 1, fehler: null }], "ein Fehlversuch nimmt Erledigtes nicht zurueck");
  });
}

console.log(fehler === 0 ? "\nalle Pruefungen bestanden" : `\n${fehler} Pruefung(en) fehlgeschlagen`);
process.exit(fehler === 0 ? 0 : 1);
