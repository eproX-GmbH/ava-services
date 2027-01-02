// Insolvenz-Auftraege nur fuer Firmen mit deutschem Registerblatt (02.01.2027: britische Firmen
// liessen ganze Buendel scheitern). Datenbank eingebettet (PGlite), master-data als Attrappe.
//   npm run test:insolvenz-auswahl
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";

for (const k of ["DATABASE_URL", "UPSTREAM_MASTER_DATA_URL", "UPSTREAM_COMPANY_PROFILE_URL", "UPSTREAM_COMPANY_CONTACT_URL", "UPSTREAM_COMPANY_PUBLICATION_URL", "UPSTREAM_WEBSITE_URL", "UPSTREAM_STRUCTURED_CONTENT_URL", "UPSTREAM_COMPANY_EVALUATION_URL", "EVENT_BUS_URL"])
  process.env[k] = "postgres://test:test@127.0.0.1:1/test";
process.env.UPSTREAM_MASTER_DATA_URL = "http://master-data.test";
process.env.INTERNAL_HMAC_SECRET = "test-geheimnis";
process.env.LOG_LEVEL = "fatal";
process.env.JWKS_URI = "https://example.test/jwks";

const anfragen: Array<{ url: string; companyIds: string[] }> = [];
// master-data antwortet wie echt: jede angefragte Firma, auch eine auslaendische.
globalThis.fetch = (async (url: string, init: { body: string }) => {
  const { companyIds } = JSON.parse(init.body) as { companyIds: string[] };
  anfragen.push({ url: String(url), companyIds });
  const firmen = companyIds.map((companyId) => ({ companyId, districtCourt: companyId.startsWith("UK_") ? "Companies House Cardiff" : "Köln", registerType: "HRB", registerNumber: "1" }));
  return new Response(JSON.stringify({ firmen }), { status: 200 });
}) as unknown as typeof fetch;

const m: any = await import("../src/lib/register-jobs.ts");
const J = m.default?.insolvenzFaellige ? m.default : m;

const db = new PGlite();
await db.exec(`
  CREATE TABLE "EntityProgress" ("transactionId" text, "companyId" text);
  CREATE TABLE "RegisterJob" ("id" bigserial PRIMARY KEY, "art" text, "schluessel" text UNIQUE, "payload" jsonb, "prioritaet" int);
  INSERT INTO "EntityProgress" VALUES
    ('t1','AT_FN12345A'), ('t1','CH_CHE123456789'), ('t1','FI_12345678'), ('t1','NO_123456789'), ('t1','UK_01265975'), ('t1','WEB_MUSTER'),
    ('t1','KOELN_HRB_1'), ('t2','KOELN_HRB_1'), ('t1','ULM_HRB_2'), ('t1','ATTENDORN_HRB_3');
`);
const pool = { query: async (sql: string, werte: unknown[]) => { const r = await db.query(sql, werte as never[]); return { rows: r.rows, rowCount: r.affectedRows ?? r.rows.length }; } };

assert.equal(await J.erzeugeInsolvenzJobs(pool), 1, "ein Buendel fuer die drei deutschen Firmen");
assert.deepEqual(anfragen, [{ url: "http://master-data.test/internal/companies/insolvency-due", companyIds: ["ATTENDORN_HRB_3", "KOELN_HRB_1", "ULM_HRB_2"] }]);
const jobs = (await db.query(`SELECT "art", "payload" FROM "RegisterJob"`)).rows as Array<{ art: string; payload: { firmen: Array<{ companyId: string }> } }>;
assert.equal(jobs[0].art, "insolvenz");
assert.deepEqual(jobs[0].payload.firmen.map((f) => f.companyId), ["ATTENDORN_HRB_3", "KOELN_HRB_1", "ULM_HRB_2"]);
console.log("ok   Pool: nur Firmen mit deutschem Registerblatt");

// Anforderung fuer konkrete Firmen (Route /register-jobs/insolvenz)
anfragen.length = 0;
assert.deepEqual((await J.insolvenzFaellige(["UK_01265975", "KOELN_HRB_1"], 0)).map((f: { companyId: string }) => f.companyId), ["KOELN_HRB_1"]);
assert.deepEqual(await J.insolvenzFaellige(["UK_01265975"], 0), []);
assert.equal(anfragen.length, 1, "nur auslaendische Firmen: keine Anfrage");
console.log("ok   Anforderung: auslaendische Firmen bleiben draussen");
process.exit(0);
