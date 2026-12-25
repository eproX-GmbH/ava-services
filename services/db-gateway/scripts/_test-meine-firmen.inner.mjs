// B31 (PM-2026-0072): „Meine Firmen“ zeigte fuenf Seiten, vier davon fast leer, die letzte ganz.
// Geloeschte Firmen fielen erst nach dem Blaettern heraus, Zahl und Seiten zaehlten sie mit.
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
for (const k of ["DATABASE_URL", "UPSTREAM_MASTER_DATA_URL", "UPSTREAM_COMPANY_PROFILE_URL", "UPSTREAM_COMPANY_CONTACT_URL", "UPSTREAM_COMPANY_PUBLICATION_URL", "UPSTREAM_WEBSITE_URL", "UPSTREAM_STRUCTURED_CONTENT_URL", "EVENT_BUS_URL", "JWKS_URI"]) process.env[k] = "http://127.0.0.1:9/test";
const S0 = await import("../src/lib/meine-firmen-seite.ts");
const T0 = await import("../src/lib/company-tombstones.ts");
const S = S0.default ?? S0;
const T = T0.default ?? T0;

let fehler = 0;
const pruefe = async (name, fn) => { try { await fn(); console.log(`  ok   ${name}`); } catch (e) { fehler++; console.log(`  FEHL ${name}\n       ${e.stack?.split("\n").slice(0, 3).join("\n       ") ?? e}`); } };

/** master-data nachgestellt: feste Reihenfolge, count = alle. */
const quelle = (n) => {
  const alle = Array.from({ length: n }, (_, i) => ({ companyId: `F${i + 1}`, name: `Firma ${i + 1}` }));
  const abrufe = [];
  return { abrufe, abruf: async (pageNumber, pageSize) => { abrufe.push([pageNumber, pageSize]); assert.ok(pageSize <= 200, "master-data nimmt hoechstens 200 je Seite"); return { pageNumber, pageSize, count: n, companies: alle.slice((pageNumber - 1) * pageSize, pageNumber * pageSize) }; } };
};
const nr = (co) => Number(co.companyId.slice(1));

await pruefe("ohne geloeschte Firmen: ein direkter Abruf wie bisher", async () => {
  const q = quelle(223);
  const s = await S.firmenSeite(q.abruf, { pageNumber: 2, pageSize: 50, behalten: null });
  assert.equal(s.count, 223); assert.equal(s.companies.length, 50); assert.deepEqual(q.abrufe, [[2, 50]]);
});
await pruefe("Patricks Fall: 223 importiert, 180 geloescht → eine volle Seite, keine leere", async () => {
  const q = quelle(223);
  const s = await S.firmenSeite(q.abruf, { pageNumber: 1, pageSize: 50, behalten: (id) => Number(id.slice(1)) > 180 });
  assert.equal(s.count, 43); assert.equal(s.companies.length, 43); assert.equal(Math.ceil(s.count / 50), 1);
});
await pruefe("Seiten sind voll, luecken- und doppelfrei, Reihenfolge bleibt", async () => {
  const q = quelle(1010);
  const alle = [];
  for (let p = 1; ; p++) {
    const s = await S.firmenSeite(q.abruf, { pageNumber: p, pageSize: 200, behalten: (id) => Number(id.slice(1)) % 3 !== 0 });
    alle.push(...s.companies.map(nr));
    assert.equal(s.count, 674);
    if (s.companies.length < 200) break; // so hoeren alle Hintergrunddienste auf
  }
  assert.equal(alle.length, 674);
  assert.deepEqual(alle, [...alle].sort((a, b) => a - b));
  assert.equal(new Set(alle).size, 674);
});
await pruefe("rutscht waehrend des Ladens eine Firma auf die naechste Seite, zaehlt sie einmal", async () => {
  const s = await S.firmenSeite(async (p, g) => ({ pageNumber: p, pageSize: g, count: 201, companies: p === 1 ? Array.from({ length: 200 }, (_, i) => ({ companyId: `F${i + 1}` })) : [{ companyId: "F200" }] }), { pageNumber: 1, pageSize: 50, behalten: () => true });
  assert.equal(s.count, 200);
});
await pruefe("geloeschte Firmen je Nutzer", async () => {
  const db = new PGlite();
  const pool = { query: async (t, p) => (p ? { rows: (await db.query(t, p)).rows } : (await db.exec(t), { rows: [] })) };
  assert.equal((await T.alleGeloeschten(pool, "patrick")).size, 0);
  await db.exec(`INSERT INTO "CompanyTombstone" ("userId", "companyId") VALUES ('patrick','F1'),('patrick','F2'),('joyce','F3')`);
  assert.deepEqual([...(await T.alleGeloeschten(pool, "patrick"))].sort(), ["F1", "F2"]);
  assert.equal((await T.alleGeloeschten(pool, "")).size, 0);
});
console.log(fehler ? `\n${fehler} Fehler` : "\nalles ok");
process.exit(fehler ? 1 : 0);
