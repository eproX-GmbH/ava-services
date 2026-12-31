// "Wartet" und "laeuft" je Verarbeitungsschritt (PM-2026-0117, Import mit 30 Firmen), gegen ein
// Postgres im Prozess (PGlite). Keine Verbindung zu einer echten Datenbank.
//   lib/schritt-wartet.ts         ein Neuanstoss steht in der Reihe, er laeuft noch nicht
//   lib/stuck-progress-reaper.ts  nur verfallene Neuanstoesse enden als Fehler
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
for (const k of ["DATABASE_URL", "UPSTREAM_MASTER_DATA_URL", "UPSTREAM_COMPANY_PROFILE_URL", "UPSTREAM_COMPANY_CONTACT_URL", "UPSTREAM_COMPANY_PUBLICATION_URL", "UPSTREAM_WEBSITE_URL", "UPSTREAM_STRUCTURED_CONTENT_URL", "EVENT_BUS_URL", "JWKS_URI"]) process.env[k] = "http://127.0.0.1:9/test";
process.env.INTERNAL_HMAC_SECRET = "test-geheimnis";
const W = await import("../src/lib/schritt-wartet.ts");
const R = await import("../src/lib/stuck-progress-reaper.ts");

const db = new PGlite();
await db.exec("SET TIME ZONE 'UTC'");
await db.exec(readFileSync("prisma/migrations/20260505_entity_progress/migration.sql", "utf8"));
await db.exec(readFileSync("prisma/migrations/20260515_entity_progress_retry_counters/migration.sql", "utf8"));

const vor = (min) => new Date(Date.now() - min * 60_000);
const zeile = async (firma, state, updated, created = updated) =>
  db.query(`INSERT INTO "EntityProgress" ("transactionId","companyId",producer,state,"errorMessage","updatedAt","createdAt") VALUES ('T',$1,'website',$2,'alt',$3,$4)`, [firma, state, updated.toISOString(), created.toISOString()]);
const stand = async (firma) => (await db.query(`SELECT state, "errorMessage" AS e FROM "EntityProgress" WHERE "companyId" = $1`, [firma])).rows[0];
const anstossen = (firma, am = new Date()) => db.query(W.SCHRITT_WARTET_SQL, ["T", firma, "website", am.toISOString()]);

await zeile("gescheitert", "failed", vor(60));
await anstossen("gescheitert");
assert.deepEqual(await stand("gescheitert"), { state: "pending", e: null }, "Neuanstoss: wartet, nicht laeuft");
await anstossen("neu");
assert.equal((await stand("neu")).state, "pending", "ohne Zeile wird sie angelegt");

await zeile("laeuft", "in_progress", vor(4));
await anstossen("laeuft");
assert.equal((await stand("laeuft")).state, "in_progress", "ein lebender Lauf bleibt, was er ist");
await zeile("tot", "in_progress", vor(20));
await anstossen("tot");
assert.equal((await stand("tot")).state, "pending", "ein Lauf ohne Lebenszeichen macht dem neuen Auftrag Platz");

// Der Dienst war schneller als diese Zeile: sein Ergebnis bleibt stehen.
await zeile("schnell", "skipped", new Date());
await anstossen("schnell", vor(1));
assert.equal((await stand("schnell")).state, "skipped", "schnelle Antwort wird nicht ueberschrieben");

// Zeitwaechter: Warten hat keine Frist von Minuten.
const waechter = () => db.query(R.VERFALLEN_SQL, ["Grund", R.VERFALLEN_NACH_MINUTEN]);
await db.exec(`DELETE FROM "EntityProgress"`);
await zeile("grosser-import", "pending", vor(7 * 60)); // seit Stunden in der Reihe, nie neu angestossen
await zeile("eben-angestossen", "pending", vor(5 * 60), vor(24 * 60));
await zeile("verfallen", "pending", vor(6 * 60 + 45), vor(24 * 60));
await waechter();
assert.equal((await stand("grosser-import")).state, "pending", "wartende Firma eines grossen Imports bleibt unberuehrt");
assert.equal((await stand("eben-angestossen")).state, "pending", "fuenf Stunden in der Reihe sind kein Fehler");
assert.deepEqual(await stand("verfallen"), { state: "failed", e: "Grund" }, "nach Ablauf der Aufbewahrung beim Broker");
console.log("Schritt-wartet-Tests ok");
process.exit(0);
