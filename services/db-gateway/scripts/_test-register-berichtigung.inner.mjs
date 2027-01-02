// Falsch gemeldete Registeraenderungen zuruecknehmen (lib/register-berichtigung.ts), auf einem
// eingebetteten Postgres von Anfang bis Ende. Alle Namen und Firmen sind erfunden.
import assert from "node:assert/strict";
for (const k of ["DATABASE_URL", "UPSTREAM_MASTER_DATA_URL", "UPSTREAM_COMPANY_PROFILE_URL", "UPSTREAM_COMPANY_CONTACT_URL", "UPSTREAM_COMPANY_PUBLICATION_URL", "UPSTREAM_WEBSITE_URL", "UPSTREAM_STRUCTURED_CONTENT_URL", "EVENT_BUS_URL", "JWKS_URI"]) process.env[k] = "http://127.0.0.1:9/test";
process.env.INTERNAL_HMAC_SECRET = "test-geheimnis";
const B = await import("../src/lib/register-berichtigung.ts");
const P = await import("../src/lib/profile-changes.ts");

let fehler = 0;
const pruefe = async (name, fn) => { try { await fn(); console.log(`  ok   ${name}`); } catch (e) { fehler++; console.log(`  FEHL ${name}\n       ${e.stack ?? e.message}`); } };

const DE = "NI-Musterstadt_HRB_1";
const stand = (rest = {}) => ({ name: "Muster GmbH", legalForm: "Gesellschaft mit beschränkter Haftung", street: "Weg", houseNumber: "1", zipCode: "30159", city: "Hannover", foundingYear: 2016, corporatePurpose: "Software", shareCapital: "25000.00", lastRegisterEntry: "2022-11-22", lastRegisterModification: null, geschaeftsfuehrung: [], ...rest });

console.log("register-berichtigung: Regeln");
const fall = (rest) => ({ stand: stand(rest.stand), felder: ["geschaeftsfuehrung"], bestandVon: new Date("2026-09-03T10:00:00Z"), ...rest, ...(rest.stand ? { stand: stand(rest.stand) } : {}) });
await pruefe("gleicher Tag der Eintragung ist ein Lesefehler, eine neuere Eintragung nicht", () => {
  assert.equal(B.nurLesefehler(DE, fall({}), "2022-11-22"), true);
  assert.equal(B.nurLesefehler(DE, fall({}), "2026-12-10"), false);
  assert.equal(B.nurLesefehler("UK_01234567", fall({}), "2022-11-22"), false);
});
await pruefe("Altzeile in Ortszeit (ein Tag frueher) ist dieselbe Eintragung; zwei Eintragungen an Folgetagen nicht", () => {
  assert.equal(B.nurLesefehler(DE, fall({ stand: { lastRegisterEntry: "2022-11-21" } }), "2022-11-22"), true);
  assert.equal(B.nurLesefehler(DE, fall({ stand: { lastRegisterEntry: "2026-09-02" } }), "2026-09-03"), false);
});
await pruefe("nur ein neues Aenderungsdatum zaehlt nicht", () => {
  assert.equal(B.nurLesefehler(DE, fall({ felder: ["lastRegisterModification"] }), "2022-11-22"), false);
});

const { PGlite } = await import("@electric-sql/pglite");
const db = new PGlite();
const q = { query: async (t, p) => { const r = p ? await db.query(t, p) : (await db.exec(t)).at(-1) ?? { rows: [] }; return { rows: r.rows, rowCount: r.affectedRows || r.rows.length }; } };
const pool = { ...q, connect: async () => ({ ...q, release: () => undefined }) };
await db.exec(`
  CREATE TABLE "StructuredContent" ("companyId" TEXT PRIMARY KEY, name TEXT NOT NULL, "corporatePurpose" TEXT, "shareCapital" DECIMAL(18,2), "legalForm" TEXT NOT NULL DEFAULT '',
    street TEXT NOT NULL DEFAULT '', "houseNumber" TEXT NOT NULL DEFAULT '', "zipCode" TEXT NOT NULL DEFAULT '', city TEXT NOT NULL DEFAULT '', "foundingYear" INTEGER,
    "lastRegisterEntry" TIMESTAMP(3), "lastRegisterModification" TIMESTAMP(3), "abdruckGelesenAm" TIMESTAMPTZ,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP);
  CREATE TABLE "ManagingDirector" (id SERIAL PRIMARY KEY, "firstName" TEXT NOT NULL, "lastName" TEXT NOT NULL, "birthDay" TIMESTAMP(3), city TEXT, "companyId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "bestelltAm" DATE, "bestelltSpaetestens" DATE, "bestelltAmt" TEXT, "rolle" TEXT, "rollenCode" TEXT);
  CREATE TABLE "RegisterSnapshot" (id BIGSERIAL PRIMARY KEY, "companyId" TEXT NOT NULL, quelle TEXT NOT NULL, stand JSONB NOT NULL, felder TEXT[] NOT NULL DEFAULT '{}',
    "bestandVon" TIMESTAMPTZ, "ersetztAm" TIMESTAMPTZ NOT NULL, "runId" TEXT, "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW());
  CREATE TABLE "StructuredContentStale" ("companyId" TEXT PRIMARY KEY, seit TIMESTAMPTZ NOT NULL DEFAULT NOW(), grund TEXT NOT NULL);
`);
await P.ensureProfileChangeSchema(pool);

const person = (firstName, lastName, rest = {}) => ({ firstName, lastName, birthDay: "1985-01-01", city: "Hannover", bestelltAm: null, ...rest });
const JANA = person("Jana", "Beispiel");
const KARL = person("Karl Otto", "Musterfrau", { bestelltAm: "2022-11-22" });
let n = 0;
/** Eine Firma mit Verlauf anlegen: Abloesungen (aelteste zuerst) samt Ereignis und der heutige Stand. */
const firma = async ({ abloesungen, heute, personen, abdruck = "2027-01-01T15:09:30Z" }) => {
  const id = `NI-Musterstadt_HRB_${100 + n++}`;
  const s = stand(heute);
  await db.query(`INSERT INTO "StructuredContent" ("companyId", name, "corporatePurpose", "shareCapital", "legalForm", street, "houseNumber", "zipCode", city, "foundingYear", "lastRegisterEntry", "abdruckGelesenAm") VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
    [id, s.name, s.corporatePurpose, s.shareCapital, s.legalForm, s.street, s.houseNumber, s.zipCode, s.city, s.foundingYear, s.lastRegisterEntry, abdruck]);
  for (const p of personen) await db.query(`INSERT INTO "ManagingDirector" ("firstName", "lastName", "birthDay", city, "companyId", "bestelltAm", "bestelltAmt", "rolle") VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [p.firstName, p.lastName, p.birthDay, p.city, id, p.bestelltAm, p.bestelltAmt ?? null, p.rolle ?? null]);
  for (const [i, a] of abloesungen.entries()) {
    await db.query(`INSERT INTO "ProfileChangeEvent" (id, "companyId", kind, added, removed, "createdAt", "bestandVon") VALUES ($1,$2,$3,'[]',$4::jsonb,$5::timestamptz - INTERVAL '1 second',$6)`, [`${id}:${i}`, id, a.kind ?? "managing-directors", JSON.stringify([{ firstName: "Karl Otto", lastName: "Musterfrau" }]), a.ersetztAm, a.bestandVon]);
    await db.query(`INSERT INTO "RegisterSnapshot" ("companyId", quelle, stand, felder, "bestandVon", "ersetztAm", "createdAt") VALUES ($1,'structured-content',$2::jsonb,$3::text[],$4,$5,$5)`, [id, JSON.stringify(stand(a.stand)), a.felder ?? ["geschaeftsfuehrung"], a.bestandVon, a.ersetztAm]);
  }
  return id;
};
const gespiegelt = [];
const log = { info: () => undefined, warn: () => undefined };
const berichtige = (id) => B.berichtigeFirma(id, { gw: pool, sc: pool, log, spiegeln: async (b) => { gespiegelt.push(b); } });
const namen = async (id) => (await db.query(`SELECT "firstName" || ' ' || "lastName" AS n FROM "ManagingDirector" WHERE "companyId" = $1 ORDER BY 1`, [id])).rows.map((r) => r.n);
const widerlegt = async (id) => (await db.query(`SELECT id FROM "ProfileChangeEvent" WHERE "companyId" = $1 AND "widerlegtAm" IS NOT NULL ORDER BY id`, [id])).rows.map((r) => r.id.slice(id.length + 1));
const sichtbar = async (id) => (await db.query(`SELECT count(*)::int AS n FROM "RegisterSnapshot" WHERE "companyId" = $1 AND quelle <> 'berichtigung'`, [id])).rows[0].n;
const ALT = { bestandVon: "2026-09-03T10:00:00Z", ersetztAm: "2027-01-01T15:10:00Z" };

console.log("Durchgang gegen eingebettetes Postgres");
await pruefe("Der Fall selbst: Person kommt zurueck, Ereignis ist widerlegt, Verlauf ist still", async () => {
  const id = await firma({ abloesungen: [{ ...ALT, stand: { geschaeftsfuehrung: [JANA, KARL] }, felder: ["geschaeftsfuehrung", "legalForm"] }], heute: { legalForm: "Aktiengesellschaft" }, personen: [{ ...JANA, bestelltAm: "2022-11-22", bestelltAmt: "organ" }] });
  assert.deepEqual(await berichtige(id), { faelle: 1, widerlegt: 1, wiederhergestellt: true, offen: false });
  assert.deepEqual(await namen(id), ["Jana Beispiel", "Karl Otto Musterfrau"]);
  const k = (await db.query(`SELECT to_char("birthDay", 'YYYY-MM-DD') AS geb, to_char("bestelltAm", 'YYYY-MM-DD') AS am, to_char("createdAt", 'YYYY-MM-DD') AS seit FROM "ManagingDirector" WHERE "companyId" = $1 AND "lastName" = 'Musterfrau'`, [id])).rows[0];
  assert.deepEqual(k, { geb: "1985-01-01", am: "2022-11-22", seit: "2026-09-03" });
  // Wer stehen blieb, behaelt Amt und Datum aus dem Abdruck.
  assert.equal((await db.query(`SELECT "bestelltAmt" AS a FROM "ManagingDirector" WHERE "companyId" = $1 AND "lastName" = 'Beispiel'`, [id])).rows[0].a, "organ");
  const s = (await db.query(`SELECT "legalForm", street, "abdruckGelesenAm" FROM "StructuredContent" WHERE "companyId" = $1`, [id])).rows[0];
  assert.deepEqual(s, { legalForm: "Gesellschaft mit beschränkter Haftung", street: "Weg", abdruckGelesenAm: null });
  assert.deepEqual(await widerlegt(id), ["0"]);
  assert.equal(await sichtbar(id), 0);
  assert.deepEqual(gespiegelt.at(-1).personen.map((p) => p.nachname).sort(), ["Beispiel", "Musterfrau"]);
  assert.equal(gespiegelt.at(-1).falschSeit, "2027-01-01");
  // Zweiter Lauf: nichts mehr zu tun.
  assert.deepEqual(await berichtige(id), { faelle: 0, widerlegt: 0, wiederhergestellt: false, offen: false });
  assert.deepEqual(await namen(id), ["Jana Beispiel", "Karl Otto Musterfrau"]);
});
await pruefe("erfundene Person verschwindet", async () => {
  const id = await firma({ abloesungen: [{ ...ALT, stand: { geschaeftsfuehrung: [JANA] } }], personen: [{ ...JANA, bestelltAmt: "organ" }, { ...person("Ort", "Nachname"), bestelltAmt: "organ" }] });
  assert.equal((await berichtige(id)).wiederhergestellt, true);
  assert.deepEqual(await namen(id), ["Jana Beispiel"]);
});
await pruefe("echter Wechsel mit neuer Eintragung bleibt unberuehrt", async () => {
  const id = await firma({ abloesungen: [{ ...ALT, stand: { geschaeftsfuehrung: [JANA, KARL] }, felder: ["geschaeftsfuehrung", "lastRegisterEntry"] }], heute: { lastRegisterEntry: "2026-12-15" }, personen: [JANA] });
  assert.deepEqual(await berichtige(id), { faelle: 0, widerlegt: 0, wiederhergestellt: false, offen: false });
  assert.deepEqual(await widerlegt(id), []);
  assert.equal(await sichtbar(id), 1);
});
await pruefe("Falsch gelesen, danach echte neue Eintragung: der neue Stand bleibt, nur das falsche Ereignis faellt", async () => {
  const id = await firma({
    abloesungen: [{ ...ALT, stand: { geschaeftsfuehrung: [JANA, KARL] } }, { bestandVon: "2027-01-01T15:10:00Z", ersetztAm: "2027-01-02T09:00:00Z", stand: { geschaeftsfuehrung: [JANA] }, felder: ["geschaeftsfuehrung", "lastRegisterEntry"] }],
    heute: { lastRegisterEntry: "2026-12-30" }, personen: [person("Neu", "Bestellt", { rolle: "Geschäftsführer(in)" })],
  });
  const r = await berichtige(id);
  assert.deepEqual([r.faelle, r.widerlegt, r.wiederhergestellt], [1, 1, false]);
  assert.deepEqual(await namen(id), ["Neu Bestellt"]);
  assert.deepEqual(await widerlegt(id), ["0"]);
});
await pruefe("Inzwischen vom strukturierten Inhalt bestaetigt: der heutige Stand gilt", async () => {
  // Der Lauf las keinen Abdruck.
  const ohne = await firma({ abloesungen: [{ ...ALT, stand: { geschaeftsfuehrung: [JANA, KARL] } }], personen: [JANA], abdruck: null });
  assert.deepEqual([(await berichtige(ohne)).wiederhergestellt, await namen(ohne)], [false, ["Jana Beispiel"]]);
  // Alle tragen heute eine Rolle, der alte Stand kannte keine.
  const mit = await firma({ abloesungen: [{ ...ALT, stand: { geschaeftsfuehrung: [JANA, KARL] } }], personen: [{ ...JANA, rolle: "Geschäftsführer(in)" }] });
  assert.deepEqual([(await berichtige(mit)).wiederhergestellt, await namen(mit)], [false, ["Jana Beispiel"]]);
  // Kannte der alte Stand die Rolle der fehlenden Person, stammt die Rolle der anderen auch von dort.
  const rollen = await firma({ abloesungen: [{ ...ALT, stand: { geschaeftsfuehrung: [{ ...JANA, rollenArt: "organ" }, { ...KARL, rollenArt: "organ" }] } }], personen: [{ ...JANA, rolle: "Geschäftsführer(in)" }] });
  assert.deepEqual([(await berichtige(rollen)).wiederhergestellt, (await namen(rollen)).length], [true, 2]);
});
await pruefe("War schon der alte Stand aus einem Abdruck, bleibt der Fall offen; das Ereignis faellt trotzdem", async () => {
  const id = await firma({ abloesungen: [{ bestandVon: "2026-12-29T10:00:00Z", ersetztAm: "2027-01-01T15:10:00Z", stand: { geschaeftsfuehrung: [JANA, KARL] } }], personen: [JANA] });
  assert.deepEqual(await berichtige(id), { faelle: 1, widerlegt: 1, wiederhergestellt: false, offen: true });
  assert.deepEqual(await namen(id), ["Jana Beispiel"]);
});
await pruefe("aeltere Schein-Aenderung (vor dem 28.12.): Ereignis widerlegt, Stand bleibt", async () => {
  const id = await firma({ abloesungen: [{ bestandVon: "2026-09-03T10:00:00Z", ersetztAm: "2026-12-01T10:00:00Z", stand: { geschaeftsfuehrung: [JANA, KARL] } }], personen: [JANA] });
  assert.deepEqual(await berichtige(id), { faelle: 1, widerlegt: 1, wiederhergestellt: false, offen: false });
});
await pruefe("Kein Leser zeigt widerlegte Ereignisse; die App bekommt ihre Kennungen", async () => {
  const offen = (await db.query(`SELECT count(*)::int AS n FROM "ProfileChangeEvent" WHERE "widerlegtAm" IS NULL`)).rows[0].n;
  assert.equal(offen, 2);
});
await db.close();
console.log(fehler ? `\n${fehler} Fehler` : "\nregister-berichtigung: alle Pruefungen bestanden");
process.exit(fehler ? 1 : 0);
