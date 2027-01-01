// PM-2027-0135: Bei Geschaeftsfuehrern und Gesellschaftern gilt NUR, was im Handelsregister steht.
// Website, Impressum, LinkedIn und Websuche koennen niemanden aus der Leitung ausscheiden lassen.
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import pg from "pg";

for (const k of ["DATABASE_URL", "UPSTREAM_MASTER_DATA_URL", "UPSTREAM_COMPANY_PROFILE_URL", "UPSTREAM_COMPANY_CONTACT_URL", "UPSTREAM_COMPANY_PUBLICATION_URL", "UPSTREAM_WEBSITE_URL", "UPSTREAM_STRUCTURED_CONTENT_URL", "EVENT_BUS_URL"])
  process.env[k] = "postgres://test:test@127.0.0.1:1/test";
process.env.LOG_LEVEL = "fatal";
process.env.JWKS_URI = "https://example.test/jwks";

const db = new PGlite();
await db.exec(`
  CREATE TABLE "ManagingDirector" (id serial, "companyId" text, "firstName" text, "lastName" text, rolle text);
  CREATE TABLE "Person" (id text, "fullName" text);
  CREATE TABLE "Employment" (id text, "companyId" text, "personId" text, title text, "isCurrent" boolean, "lastSeen" timestamptz);
  INSERT INTO "ManagingDirector" ("companyId","firstName","lastName",rolle) VALUES
    ('HRB_A','Jürgen','Müller','Geschäftsführer/in'), ('HRB_A','Petra','Prokura','Prokurist/in'), ('HRB_A','Olaf','Offen',NULL), ('HRB_B','Jürgen','Müller','Geschäftsführer/in');
  INSERT INTO "Person" VALUES ('p1','Dr. Juergen Mueller'),('p2','Petra Prokura'),('p3','Olaf Offen'),('p4','Vera Vertrieb');
  INSERT INTO "Employment" VALUES
    ('e1a','HRB_A','p1','Geschäftsführer',false,'2026-10-01'), ('e1b','HRB_A','p1','CEO',false,'2026-12-01'),
    ('e2','HRB_A','p2','Prokuristin',false,'2026-12-01'), ('e3','HRB_A','p3','Leiter Technik',false,'2026-12-01'), ('e4','HRB_A','p4','Vertriebsleiterin',false,'2026-12-01');
`);
let registerAus = false;
pg.Pool.prototype.query = async function (sql, werte) {
  if (registerAus && /ManagingDirector/.test(sql)) throw new Error("Datenbank nicht erreichbar");
  return db.query(sql, werte);
};

const L = await import("../src/lib/register-leitung.ts").then((m) => m.default ?? m);
const E = await import("../src/lib/contact-extraction/employment.ts").then((m) => m.default ?? m);
const S = await import("../src/lib/contact-extraction/employee-contact.ts").then((m) => m.default ?? m);
const Z = await import("../src/lib/fluktuation-zaehlen.ts").then((m) => m.default ?? m);

let fehler = 0;
const pruefe = async (name, fn) => { try { await fn(); console.log(`  ok   ${name}`); } catch (e) { fehler++; console.log(`  FEHL ${name}\n       ${e.message}`); } };

await pruefe("Geschäftsführung und Gesellschafter sind Registersache, andere Titel nicht", () => {
  for (const t of ["Geschäftsführer", "Geschäftsführerin", "Managing Director", "CEO", "Geschäftsführender Gesellschafter", "Gesellschafter", "Shareholder"]) assert.equal(L.istRegisterSache(t), true, t);
  for (const t of ["Vertriebsleiter", "Leiter Einkauf", "Head of Sales", "", null, undefined]) assert.equal(L.istRegisterSache(t), false, String(t));
});
await pruefe("im Amt: Leitung und unbekannte Rolle ja, Prokura und Fremde nein", async () => {
  const l = await L.registerLeitungLaden(["HRB_A", "HRB_B"]);
  assert.equal(L.imAmt(l, "HRB_A", "Dr. Juergen Mueller"), true, "Titel und Umlaute zählen nicht");
  assert.equal(L.imAmt(l, "HRB_A", "Olaf Offen"), true, "Rolle nicht bekannt: gilt als eingetragen");
  assert.equal(L.imAmt(l, "HRB_A", "Petra Prokura"), false);
  assert.equal(L.imAmt(l, "HRB_A", "Vera Vertrieb"), false);
  assert.equal(L.imAmt(l, "HRB_C", "Jürgen Müller"), false, "nur bei der eigenen Firma");
});
await pruefe("zu Unrecht beendete Beschäftigung: die jüngste Zeile gilt wieder, alle anderen bleiben beendet", async () => {
  assert.deepEqual((await L.beschaeftigungenLautRegister(["HRB_A"])).sort(), ["e1b", "e3"]);
});

// Ein Lauf bei HRB_X findet dieselbe Person in der dortigen LinkedIn-Mitarbeiterliste (so ist es passiert).
const fakePrisma = (fullName, companyIdAlt) => {
  const beendet = [];
  return {
    beendet,
    fact: { findMany: async () => [
      { id: "f1", field: "employmentCompanyId", value: "HRB_X", normalized: "hrb_x", status: "ACTIVE", lastSeen: new Date(), confidence: 0.9 },
      { id: "f0", field: "employmentCompanyId", value: companyIdAlt, normalized: "alt", status: "INACTIVE", lastSeen: new Date(), confidence: 0.9 },
    ] },
    person: { findUnique: async () => ({ id: "p", fullName }), findMany: async () => [{ id: "p", fullName }] },
    observation: { findMany: async () => [] },
    factObservationLink: { findMany: async () => [] },
    employment: {
      findMany: async () => [{ id: "alt", personId: "p", companyId: companyIdAlt, title: "Geschäftsführer", department: null, isCurrent: true, lastSeen: new Date(0) }],
      findFirst: async () => null,
      update: async ({ where, data }) => { if (data.isCurrent === false) beendet.push(where.id); return { id: where.id }; },
      create: async () => ({ id: "neu" }),
    },
    employmentSource: { create: async () => ({}) },
    signalEvent: { upsert: async () => ({ id: "s1" }) },
    signalSource: { create: async () => ({}) },
    factSignalLink: { create: async () => ({}) },
  };
};
await pruefe("Mitarbeiterliste einer anderen Firma beendet die Beschäftigung eines eingetragenen Geschäftsführers nicht", async () => {
  const p = fakePrisma("Jürgen Müller", "HRB_A");
  await E.upsertCurrentEmployment(p, { runId: "r", personId: "p" });
  assert.deepEqual(p.beendet, []);
  assert.equal(await S.emitEmployerChangeSignal(p, { runId: "r", personId: "p" }), null, "keine Meldung „Arbeitgeberwechsel“");
});
await pruefe("wer nicht im Register steht, wechselt wie bisher", async () => {
  const p = fakePrisma("Vera Vertrieb", "HRB_A");
  await E.upsertCurrentEmployment(p, { runId: "r", personId: "p" });
  assert.deepEqual(p.beendet, ["alt"]);
  assert.equal(await S.emitEmployerChangeSignal(p, { runId: "r", personId: "p" }), "s1");
});
await pruefe("Register gerade nicht lesbar: nichts wird beendet", async () => {
  registerAus = true;
  const p = fakePrisma("Vera Vertrieb", "HRB_D");
  await E.upsertCurrentEmployment(p, { runId: "r", personId: "p" });
  assert.deepEqual(p.beendet, []);
  assert.equal(await L.registerLeitungLaden(["HRB_A"]), null);
  registerAus = false;
});
await pruefe("Fluktuation der Geschäftsführung zählt nur Registerereignisse", () => {
  const ev = (art, rolle, rolleVorher = null) => ({ art, rolle, rolleVorher });
  const nur = Z.leitungZaehlen([ev("neu", "Geschäftsführer"), ev("verlassen", null, "Geschäftsführer")], { zu: 0, ab: 0 });
  assert.equal(nur.some((g) => g.gruppe === "geschaeftsfuehrung" && (g.zugaenge || g.abgaenge)), false);
});

console.log(fehler ? `\n${fehler} Fehler.` : "\nAlles grün.");
process.exit(fehler ? 1 : 0);
