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
  assert.deepEqual(Object.keys(s.candidates[0]).sort(), ["category", "city", "country", "decision", "discoveryId", "domain", "lat", "lon", "masterCompanyId", "name", "plz", "profiledAt", "source"]);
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

console.log(fehler ? `\n${fehler} Fehler` : "\nalles gruen");
process.exit(fehler ? 1 : 0);
