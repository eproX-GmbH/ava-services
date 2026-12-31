import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
for (const k of ["UPSTREAM_MASTER_DATA_URL", "UPSTREAM_COMPANY_PROFILE_URL", "UPSTREAM_COMPANY_CONTACT_URL", "UPSTREAM_COMPANY_PUBLICATION_URL", "UPSTREAM_WEBSITE_URL", "UPSTREAM_STRUCTURED_CONTENT_URL"]) process.env[k] ??= "http://127.0.0.1:9";
for (const [k, v] of Object.entries({ KEYCLOAK_URL: "http://127.0.0.1:9", KEYCLOAK_REALM: "x", JWKS_URI: "http://127.0.0.1:9/jwks", EVENT_BUS_URL: "amqp://127.0.0.1:9", DATABASE_URL: "postgres://x@127.0.0.1:9/x" })) process.env[k] ??= v;
const { warumKeineKontakte } = await import("../src/lib/kontakte-fehlen.ts");
const rufe = [];
const menge = (alt, frisch) => async (_p, _a, o = {}) => { rufe.push(!!o.frisch); return new Set(o.frisch ? frisch : alt); };
assert.equal(await warumKeineKontakte({}, "u", "F1", menge(["F1"], [])), "noch_keine_kontakte");
assert.deepEqual(rufe.splice(0), [false], "steht sie in der gemerkten Liste, wird nicht erneut gefragt");
assert.equal(await warumKeineKontakte({}, "u", "F1", menge([], ["F1"])), "noch_keine_kontakte", "eben erst aufgenommen");
assert.equal(await warumKeineKontakte({}, "u", "F1", menge([], ["F2"])), "not_found");
assert.equal(await warumKeineKontakte({}, "u", "F1", async () => { throw new Error("weg"); }), "bestand_unklar");
// Beide Seiten muessen dieselben Woerter benutzen.
const desktop = readFileSync(new URL("../../desktop/src/shared/kontakte-fehlen.ts", import.meta.url), "utf8");
for (const w of ["noch_keine_kontakte", "bestand_unklar"]) assert.ok(desktop.includes(w), w);
console.log("Kontakte-fehlen-Tests ok");
