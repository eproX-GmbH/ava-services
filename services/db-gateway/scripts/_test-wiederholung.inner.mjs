// Wird ein gescheiterter Schritt noch wiederholt, und seit wann scheitert er? (PM-2026-0122)
// Gegen ein Postgres im Prozess (PGlite), keine Verbindung zu einer echten Datenbank.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
for (const k of ["DATABASE_URL", "UPSTREAM_MASTER_DATA_URL", "UPSTREAM_COMPANY_PROFILE_URL", "UPSTREAM_COMPANY_CONTACT_URL", "UPSTREAM_COMPANY_PUBLICATION_URL", "UPSTREAM_WEBSITE_URL", "UPSTREAM_STRUCTURED_CONTENT_URL", "EVENT_BUS_URL", "JWKS_URI"]) process.env[k] = "http://127.0.0.1:9/test";
process.env.INTERNAL_HMAC_SECRET = "test-geheimnis";
const { wirdWiederholt } = await import("../src/lib/wiederholung.ts");
const { FORTSCHRITT_SQL } = await import("../src/lib/event-bus.ts");
const { ANKUENDIGUNG, AUFGEGEBEN, RETRYABLE_ERROR_SQL_RE } = await import("../src/lib/retry-policy.ts");
const { SCHRITT_WARTET_SQL } = await import("../src/lib/schritt-wartet.ts");

const db = new PGlite();
await db.exec("SET TIME ZONE 'UTC'");
await db.exec(readFileSync("prisma/migrations/20260505_entity_progress/migration.sql", "utf8"));
await db.exec(readFileSync("prisma/migrations/20260515_entity_progress_retry_counters/migration.sql", "utf8"));
let uhr = Date.now() - 3600_000;
const meldung = (state, fehler = null) => db.query(FORTSCHRITT_SQL, ["T", "F", "structured-content", state, fehler, RETRYABLE_ERROR_SQL_RE, new Date((uhr += 1000)).toISOString()]);
const stand = async () => (await db.query(`SELECT state, "firstFailureAt" AS erst, "giveUpAt" FROM "EntityProgress"`)).rows[0];

await meldung("in_progress");
assert.equal((await stand()).erst, null);
await meldung("failed", "Zeitüberschreitung beim Registerportal");
const erster = await stand();
assert.ok(erster.erst, "der erste Fehler wird vermerkt");
assert.equal(wirdWiederholt(erster, false), true, "vorübergehender Fehler: wird wiederholt");
assert.equal(wirdWiederholt(erster, true), false, "ausgesetzte Firma: wird nicht wiederholt");
await db.exec(`UPDATE "EntityProgress" SET state = 'pending'`);
await meldung("in_progress");
await meldung("failed", "Zeitüberschreitung beim Registerportal");
assert.equal((await stand()).erst.getTime(), erster.erst.getTime(), "der Zeitpunkt wandert bei weiteren Fehlern nicht mit");
await db.exec(`UPDATE "EntityProgress" SET state = 'pending'`);
await meldung("completed");
const gut = await stand();
assert.deepEqual([gut.state, gut.erst, wirdWiederholt(gut, false)], ["completed", null, false], "Erfolg räumt den Vermerk weg");
await meldung("failed", "Kein Registereintrag gefunden");
const aus = await stand();
assert.ok(aus.giveUpAt);
assert.equal(wirdWiederholt(aus, false), false, "dauerhafter Fehler: endgültig");

// PM-2026-0123: Der Registerfehler kuendigt einen neuen Versuch an, also gibt es einen, mit
// wachsendem Abstand und einem Ende.
await db.exec(`DELETE FROM "EntityProgress"`);
const REGISTER = `Das Registerportal bietet für dieses Blatt derzeit keinen strukturierten Inhalt (SI) an, und der chronologische Abdruck ließ sich nicht lesen. ${ANKUENDIGUNG}`;
const zaehlung = async () => (await db.query(`SELECT "attempts" AS n, "giveUpAt" AS ende, "errorMessage" AS text, round(extract(epoch from ("nextRetryAt" - NOW())) / 60) AS minuten FROM "EntityProgress"`)).rows[0];
const faellig = async () => (await db.query(`SELECT 1 FROM "EntityProgress" WHERE state = 'failed' AND "giveUpAt" IS NULL AND ("nextRetryAt" IS NULL OR "nextRetryAt" <= NOW())`)).rows.length;
const anstossen = () => db.query(SCHRITT_WARTET_SQL, ["T", "F", "structured-content", new Date(Date.now() + 1000).toISOString()]);
const abstaende = [];
for (let i = 1; i <= 4; i++) {
  if (i > 1) await anstossen();
  await meldung("in_progress");
  await meldung("failed", REGISTER);
  const z = await zaehlung();
  assert.equal(z.n, i, `Versuch ${i} gezaehlt`);
  assert.equal(z.ende, null, `Versuch ${i}: wird weiter wiederholt`);
  assert.equal(await faellig(), 0, `Versuch ${i}: nicht sofort wieder faellig`);
  abstaende.push(Number(z.minuten));
}
assert.deepEqual(abstaende, [5, 30, 120, 480], "Abstaende wachsen");
// Dieselbe Meldung kommt bei zwei Gateway-Instanzen an: zaehlt einmal.
await db.query(FORTSCHRITT_SQL, ["T", "F", "structured-content", "failed", REGISTER, RETRYABLE_ERROR_SQL_RE, new Date(uhr).toISOString()]);
assert.equal((await zaehlung()).n, 4, "doppelt zugestellte Meldung zaehlt nicht doppelt");
// Fuenfter Fehlschlag am selben Tag: noch nicht das Ende.
await anstossen();
await meldung("failed", REGISTER);
assert.equal((await zaehlung()).ende, null, "am ersten Tag wird nicht aufgegeben");
await db.exec(`UPDATE "EntityProgress" SET "firstFailureAt" = NOW() - INTERVAL '34 hours'`);
await anstossen();
await meldung("failed", REGISTER);
const ende = await zaehlung();
assert.ok(ende.ende, "nach einem Tag und genug Versuchen ist Schluss");
assert.ok(ende.text.includes(AUFGEGEBEN) && !ende.text.includes(ANKUENDIGUNG), "der Text kuendigt dann nichts mehr an");
// Neustart durch den Nutzer: Die Zaehlung beginnt neu, ein Aussetzer wird wieder wiederholt.
await anstossen();
await meldung("failed", REGISTER);
const neu = await zaehlung();
assert.deepEqual([neu.n, neu.ende, Number(neu.minuten)], [1, null, 5], "nach dem Neustart wieder von vorn");
await meldung("completed");
const fertig = (await db.query(`SELECT "attempts" AS n, "nextRetryAt" AS naechster FROM "EntityProgress"`)).rows[0];
assert.deepEqual([fertig.n, fertig.naechster], [0, null], "Erfolg raeumt die Zaehlung weg");

// Kein Dienst darf einen neuen Versuch ankuendigen, den es nicht gibt.
const re = new RegExp(RETRYABLE_ERROR_SQL_RE.replace(/\\m|\\M/g, "\\b"), "i");
for (const t of [REGISTER, "Could not obtain SI XML from handelsregister.de (no new tab)", 'Could not locate "Erweiterte Suche" link in sidebar']) assert.ok(re.test(t), `wird wiederholt: ${t}`);
for (const t of ["Kein Registereintrag gefunden: Köln HRB 1", "Erwartetes Seitenelement nicht gefunden", "Invalid URL", AUFGEGEBEN]) assert.ok(!re.test(t), `bleibt endgueltig: ${t}`);
const quellen = (d) => readdirSync(d, { withFileTypes: true }).flatMap((x) => (x.isDirectory() ? (/^(node_modules|__tests__)$/.test(x.name) ? [] : quellen(join(d, x.name))) : x.name.endsWith(".ts") ? [join(d, x.name)] : []));
let geprueft = 0;
for (const dienst of ["structured-content", "company-publication", "company-contact", "company-profile", "website"]) {
  const d = join("../..", dienst, "src");
  if (!existsSync(d)) continue; // Submodul nicht ausgecheckt
  for (const datei of quellen(d))
    for (const [, text] of readFileSync(datei, "utf8").matchAll(/new Error\(\s*(["'`][\s\S]{0,600}?)\s*,?\s*\)\s*;/g)) {
      if (!/später erneut|spaeter erneut|derzeit/i.test(text)) continue;
      geprueft++;
      assert.ok(re.test(text), `${datei} kündigt einen neuen Versuch an, den das Gateway nicht einplant: ${text.slice(0, 200)}`);
    }
}
console.log(`Fehlertexte der Dienste geprueft: ${geprueft}`);
console.log("Wiederholungs-Tests ok");
process.exit(0);
