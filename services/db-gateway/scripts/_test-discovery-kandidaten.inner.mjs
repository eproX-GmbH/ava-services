// Umsetzungskatalog 2026-12-13, B6/B7: GET /v1/discovery/candidates
//   B7  Seitenabruf nach discoveryId ueber ALLE offenen Kandidaten (statt der 500 zuletzt
//       geaenderten), stabil auch dann, wenn sich updatedAt zwischen den Seiten aendert.
//   B6  inMeinerListe: Registerfirma des Kandidaten steht in „Meine Firmen“ (Importe der
//       Organisation, ohne geloeschte und ruhende Firmen, ohne Deckel).
// Die SQL laeuft gegen ein Postgres im Prozess (PGlite) mit dem echten Schema der
// Kandidaten-Ablage (lib/discovery.ts legt es beim ersten Zugriff an).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
// Die Module laden die Gateway-Umgebung: Platzhalter, es wird nichts verbunden.
for (const k of ["DATABASE_URL", "UPSTREAM_MASTER_DATA_URL", "UPSTREAM_COMPANY_PROFILE_URL", "UPSTREAM_COMPANY_CONTACT_URL", "UPSTREAM_COMPANY_PUBLICATION_URL", "UPSTREAM_WEBSITE_URL", "UPSTREAM_STRUCTURED_CONTENT_URL", "EVENT_BUS_URL", "JWKS_URI"]) process.env[k] = "http://127.0.0.1:9/test";
const D0 = await import("../src/lib/discovery.ts");
const K0 = await import("../src/lib/discovery-kandidaten.ts");
const D = D0.default ?? D0;
const K = K0.default ?? K0;

let fehler = 0;
const pruefe = async (name, fn) => { try { await fn(); console.log(`  ok   ${name}`); } catch (e) { fehler++; console.log(`  FEHL ${name}\n       ${e.stack?.split("\n").slice(0, 3).join("\n       ") ?? e}`); } };

/** pg-aehnlicher Zugang zu PGlite; Anweisungen ohne Parameter duerfen mehrere Befehle enthalten (Schema). */
const zugang = (db) => {
  const query = async (text, params) => {
    if (!params || params.length === 0) {
      const res = await db.exec(text);
      const last = res.at(-1);
      return { rows: last?.rows ?? [], rowCount: last?.affectedRows ?? 0 };
    }
    const r = await db.query(text, params);
    return { rows: r.rows, rowCount: r.affectedRows ?? r.rows.length };
  };
  return { query, connect: async () => ({ query, release() {} }) };
};

const db = new PGlite();
const pool = zugang(db);
// Schema der Kandidaten-Ablage anlegen lassen (wie im Betrieb beim ersten Zugriff).
await D.countOpenCandidates(pool, "niemand");
await db.exec(`
  CREATE TABLE "TenantMember" ("tenantId" TEXT NOT NULL, "actorId" TEXT NOT NULL, "role" TEXT NOT NULL DEFAULT 'member');
  CREATE TABLE "CompanyTombstone" ("userId" TEXT NOT NULL, "companyId" TEXT NOT NULL);
  INSERT INTO "TenantMember" VALUES ('org_a','u1','owner'), ('org_a','u2','member'), ('org_b','u3','owner');
`);
await db.exec(readFileSync(new URL("../prisma/migrations/20261102_firmen_zustand/migration.sql", import.meta.url), "utf8"));

const kandidat = (id, o = {}) => ({ id, name: `Firma ${id}`, source: "places", master: null, ...o });
const KANDIDATEN = [
  kandidat("k01.de", { master: "DE_C1" }),
  kandidat("k02.de", { master: "DE_C3" }),
  kandidat("k03.de", { master: "DE_C2" }),
  kandidat("k04.de"),
  kandidat("k05.de", { source: "personen-radar" }),
  kandidat("k06.de", { master: "DE_C4" }),
  kandidat("k07.de", { master: "DE_FREMD" }),
];
for (const k of KANDIDATEN) {
  await pool.query(
    `INSERT INTO "DiscoveredCompany" ("discoveryId", name, "nameNormalized", domain, source, "masterCompanyId", country) VALUES ($1, $2, $3, $1, $4, $5, 'DE')`,
    [k.id, k.name, k.name.toLowerCase(), k.source, k.master],
  );
}
// u1 hat k03 verworfen; fuer u2 ist er offen.
await db.exec(`INSERT INTO "DiscoveryDecision" ("userId", "discoveryId", decision) VALUES ('u1', 'k03.de', 'dismissed')`);

/** Alle Seiten holen, wie der Desktop es tut. */
const alleSeiten = async (args, zwischendurch) => {
  const ids = [];
  let nach = "";
  let seiten = 0;
  for (;;) {
    const s = await K.kandidatenSeite(pool, { userId: "u1", limit: 2, nach, excludeSource: "personen-radar", ...args });
    seiten++;
    ids.push(...s.candidates.map((c) => c.discoveryId));
    if (zwischendurch) await zwischendurch(seiten);
    if (!s.naechsteSeite) break;
    assert.notEqual(s.naechsteSeite, nach, "Seitenzeiger bewegt sich");
    nach = s.naechsteSeite;
  }
  return { ids, seiten };
};

console.log("B7: Seitenabruf ueber alle offenen Kandidaten");
await pruefe("alle offenen Kandidaten in Seiten, ohne entschiedene und ohne ausgeschlossene Quelle", async () => {
  const { ids, seiten } = await alleSeiten({});
  assert.deepEqual(ids, ["k01.de", "k02.de", "k04.de", "k06.de", "k07.de"]);
  assert.equal(seiten, 3);
});
await pruefe("Aenderungen an updatedAt zwischen den Seiten: nichts doppelt, nichts fehlt", async () => {
  const { ids } = await alleSeiten({}, async (n) => {
    // Der Profil-Worker frischt nach der ersten Seite ausgerechnet einen spaeteren Kandidaten auf.
    if (n === 1) await pool.query(`UPDATE "DiscoveredCompany" SET "updatedAt" = NOW() + INTERVAL '1 hour', "profiledAt" = NOW() WHERE "discoveryId" = $1`, ["k07.de"]);
  });
  assert.deepEqual(ids, ["k01.de", "k02.de", "k04.de", "k06.de", "k07.de"]);
});
await pruefe("letzte Seite genau voll: kein Zeiger auf eine leere Folgeseite", async () => {
  const s = await K.kandidatenSeite(pool, { userId: "u1", limit: 5, nach: "", excludeSource: "personen-radar" });
  assert.equal(s.candidates.length, 5);
  assert.equal(s.naechsteSeite, null);
  const t = await K.kandidatenSeite(pool, { userId: "u1", limit: 4, nach: "", excludeSource: "personen-radar" });
  assert.equal(t.naechsteSeite, "k06.de");
});
await pruefe("Entscheidungen gelten je Nutzer; includeDecided liefert auch entschiedene", async () => {
  const u2 = await K.kandidatenSeite(pool, { userId: "u2", limit: 50, nach: "", excludeSource: "personen-radar" });
  assert.ok(u2.candidates.some((c) => c.discoveryId === "k03.de"));
  const mit = await K.kandidatenSeite(pool, { userId: "u1", limit: 50, nach: "", includeDecided: true });
  assert.equal(mit.candidates.length, 7);
  assert.equal(mit.candidates.find((c) => c.discoveryId === "k03.de").decision, "dismissed");
});
await pruefe("Zeilen haben die Form der bisherigen Route", async () => {
  const s = await K.kandidatenSeite(pool, { userId: "u1", limit: 1, nach: "" });
  assert.deepEqual(Object.keys(s.candidates[0]).sort(), ["category", "city", "country", "decision", "discoveryId", "domain", "impressumGelesen", "lat", "lon", "masterCompanyId", "name", "plz", "profilFehler", "profiledAt", "source"]);
  assert.equal(s.candidates[0].masterCompanyId, "DE_C1");
  assert.equal(s.candidates[0].country, "DE");
});
await pruefe("Obergrenze je Seite 500; noch nie gescannt (keine Tabelle): leere Liste statt Fehler", async () => {
  assert.equal(K.SEITE_MAX, 500);
  const leer = zugang(new PGlite());
  const s = await K.kandidatenSeite(leer, { userId: "u1", limit: 500, nach: "" });
  assert.deepEqual(s, { candidates: [], naechsteSeite: null });
});

console.log("B6: steht in Meine Firmen");
const vorgaenge = (map, aufrufe = []) => async (userIds) => {
  aufrufe.push([...userIds].sort());
  return userIds.flatMap((u) => (map[u] ?? []).map((companyId) => ({ userId: u, companyId })));
};
await pruefe("Importe der Kollegen zaehlen, geloeschte und ruhende nicht, fremde Organisation nicht", async () => {
  await db.exec(`INSERT INTO "CompanyTombstone" VALUES ('u2', 'DE_C4');
    INSERT INTO "FirmenZustand" ("actorId", "companyId", zustand) VALUES ('u1', 'DE_C2', 'ruhend');`);
  const aufrufe = [];
  const meine = await K.meineFirmenMenge(pool, "u1", { vorgaenge: vorgaenge({ u1: ["DE_C1", "DE_C2"], u2: ["DE_C3", "DE_C4"], u3: ["DE_FREMD"] }, aufrufe), frisch: true });
  assert.deepEqual([...meine].sort(), ["DE_C1", "DE_C3"]);
  assert.deepEqual(aufrufe, [["u1", "u2"]]);
});
await pruefe("Kandidaten markieren: nur mit Registerfirma, die in der Liste steht", async () => {
  const meine = new Set(["DE_C1", "DE_C3"]);
  const s = await K.kandidatenSeite(pool, { userId: "u1", limit: 50, nach: "", excludeSource: "personen-radar" });
  const m = K.mitInMeinerListe(s.candidates, meine);
  assert.deepEqual(m.map((c) => [c.discoveryId, c.inMeinerListe]), [["k01.de", true], ["k02.de", true], ["k04.de", false], ["k06.de", false], ["k07.de", false]]);
  // Die Registerzuordnung allein heisst nicht „in meiner Liste“ (k06, k07 sind zugeordnet).
  assert.ok(m.filter((c) => c.masterCompanyId !== null && !c.inMeinerListe).length === 2);
});
await pruefe("ohne Deckel: auch die 600. Firma zaehlt", async () => {
  const viele = Array.from({ length: 600 }, (_, i) => `DE_V${i}`);
  const meine = await K.meineFirmenMenge(pool, "u3", { vorgaenge: vorgaenge({ u3: viele }), frisch: true });
  assert.equal(meine.size, 600);
  assert.ok(meine.has("DE_V599"));
});
await pruefe("einmal je Abruf: innerhalb von 30 Sekunden kein zweiter Abruf bei master-data", async () => {
  const aufrufe = [];
  const v = vorgaenge({ u1: ["DE_C1"] }, aufrufe);
  const t0 = Date.parse("2026-12-13T10:00:00Z");
  await K.meineFirmenMenge(pool, "u2", { vorgaenge: v, jetzt: t0, frisch: true });
  await K.meineFirmenMenge(pool, "u2", { vorgaenge: v, jetzt: t0 + 10_000 });
  await K.meineFirmenMenge(pool, "u2", { vorgaenge: v, jetzt: t0 + 20_000 });
  assert.equal(aufrufe.length, 1);
  await K.meineFirmenMenge(pool, "u2", { vorgaenge: v, jetzt: t0 + 31_000 });
  assert.equal(aufrufe.length, 2);
});
await pruefe("leerer Bestand: leere Menge, ohne Tombstone-Abfrage", async () => {
  const meine = await K.meineFirmenMenge(pool, "u_neu", { vorgaenge: vorgaenge({}), frisch: true });
  assert.equal(meine.size, 0);
});

// ---- B21: Rechtsform je Kandidat ---------------------------------------------------------
const R0 = await import("../src/lib/rechtsform.ts");
const R = R0.default ?? R0;
const namen = (map) => async (ids) => { namen.gefragt = ids; return new Map(Object.entries(map).filter(([id]) => ids.includes(id))); };

await pruefe("Rechtsform kommt aus dem Namen der zugeordneten Registerfirma, nicht aus dem Web-Namen", async () => {
  const r = await K.mitRechtsform(
    [
      { discoveryId: "a", name: "IMA Schelling", masterCompanyId: "BADOEYNHAUSEN_HRB_7747" },
      { discoveryId: "b", name: "DENIOS", masterCompanyId: "BADOEYNHAUSEN_HRB_18195" },
      { discoveryId: "c", name: "Sollich", masterCompanyId: "LEMGO_HRA_158" },
      { discoveryId: "d", name: "Brinkmann Pumpen", masterCompanyId: "ISERLOHN_HRA_1234" },
    ],
    namen({ BADOEYNHAUSEN_HRB_7747: "IMA Schelling Deutschland GmbH", BADOEYNHAUSEN_HRB_18195: "DENIOS SE", LEMGO_HRA_158: "Sollich KG", ISERLOHN_HRA_1234: "K. H. Brinkmann GmbH & Co. KG" }),
  );
  assert.deepEqual(r.map((x) => x.rechtsform), ["GmbH", "SE", "KG", "GmbH & Co. KG"]);
  assert.deepEqual(r.map((x) => x.registerart), ["HRB", "HRB", "HRA", "HRA"]);
  assert.equal(r[0].registerName, "IMA Schelling Deutschland GmbH");
  assert.equal(r[0].discoveryId, "a", "die uebrigen Felder bleiben");
});
await pruefe("ohne Registerzuordnung zaehlt der Name des Treffers; nennt er keine Rechtsform, bleibt sie unbekannt", async () => {
  const r = await K.mitRechtsform(
    [
      { name: "Muster Maschinenbau GmbH", masterCompanyId: null },
      { name: "Muster Maschinenbau", masterCompanyId: null },
      { name: "Web-Name ohne Form", masterCompanyId: "BIELEFELD_HRB_1" },
    ],
    namen({}),
  );
  assert.deepEqual(r.map((x) => x.rechtsform), ["GmbH", null, null]);
  assert.deepEqual(r.map((x) => x.registerart), [null, null, "HRB"]);
  assert.ok(!("registerName" in r[1]) && !("registerName" in r[2]), "ohne gelesenen Registernamen fehlt das Feld");
});
await pruefe("eine Abfrage der Stammdaten je Seite, jede Firma einmal", async () => {
  await K.mitRechtsform(
    [{ name: "A", masterCompanyId: "X_HRB_1" }, { name: "B", masterCompanyId: "X_HRB_1" }, { name: "C", masterCompanyId: null }, { name: "D", masterCompanyId: "X_HRB_2" }],
    namen({}),
  );
  assert.deepEqual(namen.gefragt, ["X_HRB_1", "X_HRB_2"]);
});
await pruefe("Registerart aus der Firmen-ID", async () => {
  assert.equal(K.registerartAusCompanyId("BADOEYNHAUSEN_HRB_7747"), "HRB");
  assert.equal(K.registerartAusCompanyId("KIEL_HRA_7372KI"), "HRA");
  assert.equal(K.registerartAusCompanyId("WEB_MASA-GROUP_COM"), null);
  assert.equal(K.registerartAusCompanyId(null), null);
});
await pruefe("die Ableitung aus dem Namen ist dieselbe wie in der Kontaktstrecke", async () => {
  assert.equal(R.rechtsformAusRegisternamen("SE Tylose GmbH & Co. KG"), "GmbH & Co. KG");
  assert.equal(R.rechtsformAusRegisternamen("Muster UG (haftungsbeschränkt)"), "UG");
  assert.equal(R.rechtsformAusRegisternamen("Muster gGmbH"), "gGmbH");
  assert.equal(R.rechtsformAusRegisternamen("Muster AG"), "AG");
  assert.equal(R.rechtsformAusRegisternamen("Hans Vogel"), null);
});

console.log("\nBestimmte Kandidaten nachschlagen (B29/B30)");
await pruefe("nach ID, auch entschiedene; unbekannte fehlen; Profil nur auf Wunsch", async () => {
  await pool.query(`UPDATE "DiscoveredCompany" SET "profiledAt" = NOW(), "profileText" = 'Text', embedding = $2 WHERE "discoveryId" = $1`, ["k03.de", [0.5, 1]]);
  const ohne = await K.kandidatenNachschlagen(pool, "u1", ["k03.de", "k04.de", "gibtsnicht.de", "k03.de"], false);
  assert.deepEqual(ohne.map((c) => c.discoveryId).sort(), ["k03.de", "k04.de"]);
  assert.equal(ohne.find((c) => c.discoveryId === "k03.de").decision, "dismissed");
  assert.ok(!("embedding" in ohne[0]), "ohne mitProfil kein Embedding");
  const mit = await K.kandidatenNachschlagen(pool, "u1", ["k03.de"], true);
  assert.equal(mit[0].profileText, "Text");
  assert.deepEqual(mit[0].embedding, [0.5, 1]);
});
await pruefe("Grund fuer ein fehlendes Mini-Profil steht am Kandidaten, auch beim Seitenabruf; mit Profil nicht mehr", async () => {
  await D.profilFehlerMerken(pool, { discoveryId: "k04.de", grund: "Website antwortet nicht", dauerhaft: false });
  const [k] = await K.kandidatenNachschlagen(pool, "u1", ["k04.de"], false);
  assert.equal(k.profilFehler, "Website antwortet nicht");
  const s = await K.kandidatenSeite(pool, { userId: "u1", limit: 50, nach: "" });
  assert.equal(s.candidates.find((c) => c.discoveryId === "k04.de").profilFehler, "Website antwortet nicht");
  assert.equal(s.candidates.find((c) => c.discoveryId === "k01.de").profilFehler, null);
  await pool.query(`UPDATE "DiscoveredCompany" SET "profiledAt" = NOW() WHERE "discoveryId" = $1`, ["k04.de"]);
  assert.equal((await K.kandidatenNachschlagen(pool, "u1", ["k04.de"], false))[0].profilFehler, null);
});

await pruefe("Lesedienst: frische Firmen zuerst, gescheiterte pausieren 1, 7, dann 30 Tage, KI-Aussetzer gar nicht", async () => {
  const neu = async (id) => pool.query(`INSERT INTO "DiscoveredCompany" ("discoveryId", name, "nameNormalized", domain, source, country) VALUES ($1, $1, $1, $1, 'osm', 'DE')`, [id]);
  for (const id of ["tot.de", "ki.de", "robots.de", "frisch.de"]) await neu(id);
  const liste = async () => (await D.listCandidates(pool, { userId: "u9", limit: 500, withoutProfiles: true })).map((c) => c.discoveryId);
  const zurueck = async (id, tage) => pool.query(`UPDATE "DiscoveredCompany" SET "metaJson" = jsonb_set("metaJson", '{profilFehler,am}', to_jsonb((NOW() - $2::int * INTERVAL '1 day')::text)) WHERE "discoveryId" = $1`, [id, tage]);
  const scheitert = async (id, grund = "Website nicht erreichbar (https und http)", dauerhaft = false) => D.profilFehlerMerken(pool, { discoveryId: id, grund, dauerhaft });
  await scheitert("ki.de", "KI-Zeitüberschreitung (60 s)");
  await scheitert("robots.de", "Website untersagt Crawling (robots.txt)", true);
  for (const [versuch, pause] of [[1, 1], [2, 7], [3, 30], [4, 30]]) {
    await scheitert("tot.de");
    if (pause > 1) await zurueck("tot.de", pause - 1);
    assert.ok(!(await liste()).includes("tot.de"), `Versuch ${versuch}: vor ${pause} Tagen Pause`);
    await zurueck("tot.de", pause);
    assert.ok((await liste()).includes("tot.de"), `Versuch ${versuch}: nach ${pause} Tagen wieder dran`);
  }
  await pool.query(`UPDATE "DiscoveredCompany" SET "updatedAt" = NOW() + INTERVAL '1 hour' WHERE "discoveryId" = 'tot.de'`);
  const l = await liste();
  assert.ok(l.includes("ki.de") && !l.includes("robots.de"));
  assert.ok(l.indexOf("frisch.de") < l.indexOf("tot.de") && l.indexOf("frisch.de") < l.indexOf("ki.de"), "nie versuchte zuerst, auch wenn andere juenger geaendert sind");
  await pool.query(`UPDATE "DiscoveredCompany" SET "metaJson" = '{"profilFehler":{"grund":"Website nicht erreichbar","dauerhaft":false,"am":"2026-12-01T00:00:00Z"}}'::jsonb WHERE "discoveryId" = 'tot.de'`);
  assert.ok((await liste()).includes("tot.de"), "Altbestand ohne Zaehler gilt als ein Versuch");
  await pool.query(`DELETE FROM "DiscoveredCompany" WHERE "discoveryId" = ANY($1)`, [["tot.de", "ki.de", "robots.de", "frisch.de"]]);
});

console.log("\nRegister im Umkreis weiterlesen (B28)");
await db.exec(`
  CREATE TABLE "GermanCompany" ("companyId" TEXT PRIMARY KEY, name TEXT, location TEXT, country TEXT DEFAULT 'DE', "districtCourt" TEXT, "registerStatus" TEXT DEFAULT 'ACTIVE');
  CREATE TABLE IF NOT EXISTS "CompanyNameCache" ("companyId" TEXT PRIMARY KEY);
  INSERT INTO "GermanCompany" SELECT 'BIELEFELD_HRB_' || lpad(g::text, 5, '0'), 'Firma ' || g, 'Bielefeld', 'DE', 'Bielefeld', CASE WHEN g = 3 THEN 'DELETED' ELSE 'ACTIVE' END FROM generate_series(1, 1200) g;
  INSERT INTO "GermanCompany" VALUES ('HERFORD_HRB_1', 'Randfirma', 'Bielefeld-Sennestadt', 'DE', 'Bielefeld', 'ACTIVE'), ('KOELN_HRB_1', 'Weit weg', 'Köln', 'DE', 'Köln', 'ACTIVE');
  INSERT INTO "CompanyNameCache" SELECT 'BIELEFELD_HRB_' || lpad(g::text, 5, '0') FROM generate_series(5, 700) g;
`);
const register = (nach, limit = 4) => D.findRegisterCandidates(pool, ["Bielefeld"], limit, { nach }, pool);
await pruefe("jeder Aufruf liest hinter dem vorigen weiter, auch wenn niemand die Firmen uebernommen hat", async () => {
  const a = await register(undefined);
  // 3 ist geloescht, 5 bis 700 sind schon verarbeitet: der vierte Treffer liegt erst auf der zweiten Seite.
  assert.deepEqual(a.candidates.map((c) => c.companyId), ["BIELEFELD_HRB_00001", "BIELEFELD_HRB_00002", "BIELEFELD_HRB_00004", "BIELEFELD_HRB_00701"]);
  const b = await register(a.naechster);
  assert.deepEqual(b.candidates.map((c) => c.companyId), ["BIELEFELD_HRB_00702", "BIELEFELD_HRB_00703", "BIELEFELD_HRB_00704", "BIELEFELD_HRB_00705"]);
});
await pruefe("nach den Orten kommt der Gerichtsbezirk, danach ist der Umkreis durch", async () => {
  const c = await register("o:BIELEFELD_HRB_01198");
  assert.deepEqual(c.candidates.map((x) => x.companyId), ["BIELEFELD_HRB_01199", "BIELEFELD_HRB_01200", "HERFORD_HRB_1"]);
  assert.equal(c.naechster, null);
});
await pruefe("alles durchlaufen: jede Firma genau einmal", async () => {
  const ids = [];
  let nach;
  for (let i = 0; i < 200; i++) {
    const s = await register(nach, 50);
    ids.push(...s.candidates.map((x) => x.companyId));
    if (!s.naechster) break;
    nach = s.naechster;
  }
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(ids.length, 1200 - 1 - 696 + 1);
});
await pruefe("Stammdaten nicht lesbar: leer, und die Leseposition bleibt stehen", async () => {
  const kaputt = { query: async () => { throw new Error("weg"); } };
  const r = await D.findRegisterCandidates(pool, ["Bielefeld"], 4, { nach: "o:X" }, kaputt);
  assert.deepEqual(r, { candidates: [], naechster: "o:X" });
});

console.log("\nRechtsform aus dem Idealkundenprofil (B33)");
await pruefe("Angabe aus der Abfrage: bekannte Werte, auch mit Leer- und Sonderzeichen; Unbekanntes faellt weg", async () => {
  assert.deepEqual(R.rechtsformenAusAngabe("GmbH,GmbH & Co. KG, AG ,Quatsch,"), ["GmbH", "GmbH & Co. KG", "AG"]);
  assert.deepEqual(R.rechtsformenAusAngabe(undefined), []);
});
await pruefe("Register: nur die gewuenschte Form, auch wenn sie selten ist, und jede genau einmal", async () => {
  await db.exec(`INSERT INTO "GermanCompany" SELECT 'LEMGO_HRB_' || lpad(g::text, 5, '0'), 'Betrieb ' || g || CASE WHEN g % 700 = 0 THEN ' AG' WHEN g % 2 = 0 THEN ' GmbH' ELSE ' GmbH & Co. KG' END, 'Lemgo', 'DE', 'Lemgo', 'ACTIVE' FROM generate_series(1, 9000) g`);
  const ids = [];
  let nach, aufrufe = 0;
  for (; aufrufe < 50; aufrufe++) {
    const s = await D.findRegisterCandidates(pool, ["Lemgo"], 5, { nach, rechtsformen: ["AG"] }, pool);
    ids.push(...s.candidates.map((x) => x.name));
    if (!s.naechster) break;
    nach = s.naechster;
  }
  assert.deepEqual(ids, [700, 1400, 2100, 2800, 3500, 4200, 4900, 5600, 6300, 7000, 7700, 8400].map((n) => `Betrieb ${n} AG`));
  assert.ok(aufrufe <= 4, `${aufrufe} Aufrufe`);
  const zwei = await D.findRegisterCandidates(pool, ["Lemgo"], 4, { rechtsformen: ["GmbH & Co. KG"] }, pool);
  assert.ok(zwei.candidates.length === 4 && zwei.candidates.every((x) => x.name.endsWith("GmbH & Co. KG")));
});
await pruefe("Lesedienst: andere erkennbare Formen fallen weg, nicht erkennbare bleiben", async () => {
  const r = await K.ohneAndereRechtsform(
    [{ name: "A GmbH", masterCompanyId: null }, { name: "B AG", masterCompanyId: null }, { name: "C", masterCompanyId: null }, { name: "D", masterCompanyId: "X_HRB_9" }],
    ["GmbH"], namen({ X_HRB_9: "D Holding SE" }),
  );
  assert.deepEqual(r.map((x) => x.name), ["A GmbH", "C"]);
});
await pruefe("Name laut Impressum: Register geht vor, dann Impressum, dann der Name des Treffers", async () => {
  await pool.query(`INSERT INTO "DiscoveredCompany" ("discoveryId", name, "nameNormalized", domain, source, country, "profileJson", "profiledAt") VALUES
    ('z01.de', 'Muster', 'muster', 'z01.de', 'places', 'DE', '{"firmenname":"Muster Anlagenbau GmbH & Co. KG"}', now()),
    ('z02.de', 'Beispiel UG', 'beispiel ug', 'z02.de', 'places', 'DE', '{"branche":"Handel"}', now())`);
  const s = await K.kandidatenSeite(pool, { userId: "u9", limit: 50, nach: "z", excludeSource: "personen-radar" });
  assert.deepEqual(s.candidates.map((x) => x.impressumName), ["Muster Anlagenbau GmbH & Co. KG", undefined]);
  const r = await K.mitRechtsform([...s.candidates, { name: "X", masterCompanyId: "X_HRB_7", impressumName: "X AG" }], namen({ X_HRB_7: "X GmbH" }));
  assert.deepEqual(r.map((x) => x.rechtsform), ["GmbH & Co. KG", "UG", "GmbH"]);
});
await pruefe("Ortsverzeichnis kennt Postleitzahlen (Firmensitz aus dem Impressum)", async () => {
  const G0 = await import("../src/lib/geo-places.ts");
  const G = G0.default ?? G0;
  const { rows } = JSON.parse(readFileSync(new URL("../src/data/geo-places.json", import.meta.url), "utf8"));
  // Das volle Verzeichnis ist fuer den Test zu gross: Bestand als vollstaendig melden, nur einen Ausschnitt ablegen.
  const query = async (text, params) => (/COUNT\(\*\)::int AS n FROM "GeoPlace"/.test(text) ? { rows: [{ n: rows.length }] } : pool.query(text, params));
  const geo = { query, connect: async () => ({ query, release() {} }) };
  assert.equal(await G.findPlacesNearby(geo, "32545", 5), null);
  for (const r of rows.filter((x) => x[0] === "DE" && x[5] === "05770")) {
    await pool.query(`INSERT INTO "GeoPlace" (country, name, "nameLower", plz, bundesland, kreis, "agsKreis", lat, lon) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`, [r[0], r[1], r[1].toLowerCase(), ...r.slice(2)]);
  }
  const o = (await G.findPlacesNearby(geo, "32545", 5)).origin;
  assert.equal(o.name, "Bad Oeynhausen");
  assert.ok(o.plz.includes("32549"), "alle Postleitzahlen des Ortes");
  assert.equal((await G.findPlacesNearby(geo, "minden", 5)).origin.name, "Minden");
  assert.equal(await G.findPlacesNearby(geo, "99999", 5), null);
  assert.equal(await G.findPlacesNearby(geo, "32545", 5, "AT"), null);
});

await pruefe("Zahl oder IP-Adresse ist keine Firmen-Domain", async () => {
  for (const x of ["47", "0.47", "http://192.168.1.10/", "https://10.0.0.1:8080"]) assert.equal(D.normalizeDomain(x), null, x);
  assert.equal(D.normalizeDomain("https://www.shop.muster.co.uk/x"), "muster.co.uk");
  assert.equal(D.normalizeDomain("www.3m.de"), "3m.de");
});

console.log("\nImpressum geprueft oder nicht (PM-2026-0085)");
const stand = async (id) => (await K.kandidatenSeite(pool, { userId: "u9", limit: 1, nach: id.slice(0, -1), excludeSource: "personen-radar" })).candidates[0];
await pruefe("altes Mini-Profil: noch nicht geprueft; nach dem Nachlesen traegt der Name aus dem Impressum die Rechtsform", async () => {
  assert.equal((await stand("z02.de")).impressumGelesen, null);
  const vorher = (await pool.query(`SELECT "profiledAt", "updatedAt" FROM "DiscoveredCompany" WHERE "discoveryId" = 'z02.de'`)).rows[0];
  assert.equal(await D.impressumMerken(pool, { discoveryId: "z02.de", gelesen: true, firmenname: "Beispiel Handel GmbH" }), true);
  const s = await stand("z02.de");
  assert.equal(s.impressumGelesen, true);
  assert.equal((await K.mitRechtsform([s], namen({})))[0].rechtsform, "GmbH");
  const r = (await pool.query(`SELECT "profileJson", "profiledAt", "updatedAt" FROM "DiscoveredCompany" WHERE "discoveryId" = 'z02.de'`)).rows[0];
  assert.equal(r.profileJson.branche, "Handel");
  assert.deepEqual([r.profiledAt, r.updatedAt], [vorher.profiledAt, vorher.updatedAt]);
});
await pruefe("nicht lesbar: Grund bleibt 30 Tage stehen, dann wird neu geprueft", async () => {
  await D.impressumMerken(pool, { discoveryId: "z01.de", gelesen: false, firmenname: "Darf nicht zaehlen AG", grund: "kein Impressum gefunden" });
  const s = await stand("z01.de");
  assert.deepEqual([s.impressumGelesen, s.impressumGrund, s.impressumName], [false, "kein Impressum gefunden", "Muster Anlagenbau GmbH & Co. KG"]);
  await db.exec(`UPDATE "DiscoveredCompany" SET "metaJson" = jsonb_set("metaJson", '{impressum,am}', to_jsonb((now() - interval '31 days')::text)) WHERE "discoveryId" = 'z01.de'`);
  const alt = await stand("z01.de");
  assert.deepEqual([alt.impressumGelesen, alt.impressumGrund], [null, undefined]);
});
await pruefe("ohne Mini-Profil wird nichts gemerkt; ein neues Profil bringt seinen Stand mit", async () => {
  await pool.query(`INSERT INTO "DiscoveredCompany" ("discoveryId", name, "nameNormalized", domain, source, country, "metaJson") VALUES ('z03.de', 'Neu', 'neu', 'z03.de', 'places', 'DE', '{"profilFehler":{"grund":"x"},"q":1}')`);
  assert.equal(await D.impressumMerken(pool, { discoveryId: "z03.de", gelesen: true, firmenname: "Neu GmbH" }), false);
  assert.deepEqual(await D.saveProfile(pool, { discoveryId: "z03.de", profileJson: { branche: "Bau", firmenname: "" }, profileText: "Neu baut", embedding: null, impressum: { gelesen: true } }), { saved: true });
  const s = await stand("z03.de");
  assert.deepEqual([s.impressumGelesen, s.impressumName, s.profilFehler], [true, undefined, null]);
  assert.equal((await pool.query(`SELECT "metaJson" FROM "DiscoveredCompany" WHERE "discoveryId" = 'z03.de'`)).rows[0].metaJson.q, 1);
});

console.log("\nIgnorieren zuruecknehmen (PM-2026-0079)");
await pruefe("nur eigene ignorierte werden wieder offen, Importe und andere Nutzer nicht", async () => {
  await D.saveDecisions(pool, { userId: "u8", decisions: [{ discoveryId: "k01.de", decision: "dismissed" }, { discoveryId: "k02.de", decision: "imported" }, { discoveryId: "k04.de", decision: "dismissed" }] });
  await D.saveDecisions(pool, { userId: "u7", decisions: [{ discoveryId: "k01.de", decision: "dismissed" }] });
  assert.deepEqual(await D.ignorierteZurueckholen(pool, { userId: "u8", discoveryIds: ["k01.de", "k02.de", "gibt-es-nicht.de"] }), { zurueckgeholt: 1 });
  const rest = (await pool.query(`SELECT "userId", "discoveryId" FROM "DiscoveryDecision" WHERE "userId" = ANY($1::text[]) ORDER BY 1, 2`, [["u7", "u8"]])).rows.map((r) => `${r.userId} ${r.discoveryId}`);
  assert.deepEqual(rest, ["u7 k01.de", "u8 k02.de", "u8 k04.de"]);
});

console.log(fehler ? `\n${fehler} Fehler` : "\nalles gruen");
process.exit(fehler ? 1 : 0);
