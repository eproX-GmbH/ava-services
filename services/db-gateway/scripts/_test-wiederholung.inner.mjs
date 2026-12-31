// Wird ein gescheiterter Schritt noch wiederholt, und seit wann scheitert er? (PM-2026-0122)
// Gegen ein Postgres im Prozess (PGlite), keine Verbindung zu einer echten Datenbank.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
for (const k of ["DATABASE_URL", "UPSTREAM_MASTER_DATA_URL", "UPSTREAM_COMPANY_PROFILE_URL", "UPSTREAM_COMPANY_CONTACT_URL", "UPSTREAM_COMPANY_PUBLICATION_URL", "UPSTREAM_WEBSITE_URL", "UPSTREAM_STRUCTURED_CONTENT_URL", "EVENT_BUS_URL", "JWKS_URI"]) process.env[k] = "http://127.0.0.1:9/test";
process.env.INTERNAL_HMAC_SECRET = "test-geheimnis";
const { wirdWiederholt } = await import("../src/lib/wiederholung.ts");
const { FORTSCHRITT_SQL } = await import("../src/lib/event-bus.ts");
const { RETRYABLE_ERROR_SQL_RE } = await import("../src/lib/retry-policy.ts");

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
console.log("Wiederholungs-Tests ok");
process.exit(0);
