// OpenAPI-Beschreibung (/openapi.json, /docs): startet das echte Gateway (src/index.ts) im
// Prozess und erzeugt die Beschreibung. Ein einziges Schema, das der Generator nicht kennt
// (z. B. `.catch(...)` ohne `.openapi({ type })`), laesst sonst die ganze Beschreibung mit 500
// scheitern, ohne dass Typpruefung oder Routentests es merken (Befund 2026-12-29).
//
// Ohne Netz und Datenbank: Alle Adressen zeigen auf Port 1 des eigenen Rechners, eine .env
// oder die Umgebung der Shell wird nicht uebernommen, und in der Rolle staging laufen keine
// globalen Jobs.
import assert from "node:assert/strict";
import { createServer } from "node:net";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const port = await new Promise((r) => { const s = createServer(); s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); });
const ZU = "http://127.0.0.1:1";
for (const k of Object.keys(process.env)) if (!["PATH", "HOME", "TMPDIR"].includes(k)) delete process.env[k];
Object.assign(process.env, {
  DOTENV_CONFIG_PATH: "/dev/null", NODE_ENV: "test", GATEWAY_ROLLE: "staging", CLOUD_ABGLEICH: "0", LOG_LEVEL: "fatal", PORT: String(port),
  DATABASE_URL: "postgres://x:y@127.0.0.1:1/x", EVENT_BUS_URL: "amqp://127.0.0.1:1",
  UPSTREAM_MASTER_DATA_URL: ZU, UPSTREAM_COMPANY_PROFILE_URL: ZU, UPSTREAM_COMPANY_CONTACT_URL: ZU,
  UPSTREAM_COMPANY_PUBLICATION_URL: ZU, UPSTREAM_WEBSITE_URL: ZU, UPSTREAM_STRUCTURED_CONTENT_URL: ZU,
  JWT_ISSUER: "https://issuer.test/realms/ava", JWKS_URI: `${ZU}/jwks`,
});

let ok = 0, fehl = 0;
async function pruefe(name, f) {
  try { await f(); ok++; console.log("  ok  ", name); } catch (e) { fehl++; console.log("  FEHL", name, "\n      ", e?.message ?? e); }
}

await import("../src/index.ts");
const hole = async (pfad) => {
  for (let i = 0; ; i++) {
    try { return await fetch(`http://127.0.0.1:${port}${pfad}`); } catch (e) { if (i >= 50) throw e; await new Promise((r) => setTimeout(r, 100)); }
  }
};

console.log("OpenAPI-Beschreibung");
let doc = null;
await pruefe("/openapi.json antwortet mit 200", async () => {
  const res = await hole("/openapi.json");
  const text = await res.text();
  assert.equal(res.status, 200, `HTTP ${res.status}: ${text.slice(0, 600)}\n       Das Schema oben mit .openapi({ type: ... }) beschreiben (meist .catch, .transform oder z.custom in einer createRoute).`);
  doc = JSON.parse(text);
});

await pruefe("jede createRoute aus src/ steht in der Beschreibung", () => {
  assert.ok(doc, "nicht geprueft, weil die Beschreibung fehlt");
  const src = fileURLToPath(new URL("../src", import.meta.url));
  const vorhanden = Object.entries(doc.paths).flatMap(([p, v]) => Object.keys(v).map((m) => `${m} ${p}`));
  const fehlt = [];
  let gefunden = 0;
  for (const datei of readdirSync(src, { recursive: true }).filter((d) => d.endsWith(".ts"))) {
    const text = readFileSync(join(src, datei), "utf8");
    // Nur feste Pfade; zusammengesetzte (`…${x}`) lassen sich so nicht vergleichen.
    for (const t of text.matchAll(/createRoute\(\s*\{([\s\S]{0,600})/g)) {
      const methode = /method:\s*"(\w+)"/.exec(t[1])?.[1], pfad = /path:\s*"([^"]+)"/.exec(t[1])?.[1];
      if (!methode || !pfad) continue;
      gefunden++;
      if (!vorhanden.some((v) => v === `${methode} ${pfad}` || v === `${methode} /v1${pfad}`)) fehlt.push(`${methode} ${pfad} (${datei})`);
    }
  }
  assert.ok(gefunden > 0, "keine createRoute im Quelltext gefunden");
  assert.deepEqual(fehlt, []);
});

await pruefe("/docs zeigt auf /openapi.json", async () => {
  const res = await hole("/docs");
  assert.equal(res.status, 200);
  assert.match(await res.text(), /\/openapi\.json/);
});

console.log("Ergebnismeldung der Register-Jobs: Beschreibung aendert das Pruefen nicht");
const R = await import("../src/routes/v1/register-jobs.ts");
const { ErgebnisShape } = R.default ?? R;
const treffer = { gericht: "Köln", art: "HRB", nummer: 1, bundesland: "NW", name: "ACME GmbH", status: "ACTIVE" };
const melden = (mehr, si) => ErgebnisShape.parse({ workerId: "worker-0001", abfragen: 1, treffer: [{ ...treffer, ...(si === undefined ? {} : { si }) }], ...mehr });

await pruefe("passende Angaben bleiben erhalten", () => {
  const e = melden({ si: { geladen: 2, ohneLink: 0, fehler: 1 }, unbearbeitet: [{ gericht: "Köln", art: "HRB", nummer: 7 }] }, { name: "ACME GmbH", foundingYear: 1999 });
  assert.deepEqual(e.si, { geladen: 2, ohneLink: 0, fehler: 1 });
  assert.deepEqual(e.unbearbeitet, [{ gericht: "Köln", art: "HRB", nummer: 7 }]);
  assert.equal(e.treffer[0].si.foundingYear, 1999);
});
await pruefe("fehlende Angaben sind erlaubt", () => {
  const e = melden({});
  assert.equal(e.si, undefined);
  assert.equal(e.unbearbeitet, undefined);
  assert.equal(e.treffer[0].si, undefined);
});
await pruefe("unpassende Angaben kosten nur das Feld, nicht die Meldung", () => {
  const e = melden({ si: { geladen: -1 }, unbearbeitet: "x" }, { name: "ACME GmbH", foundingYear: 3 });
  assert.equal(e.si, undefined);
  assert.equal(e.unbearbeitet, undefined);
  assert.equal(e.treffer[0].name, "ACME GmbH");
  assert.equal(e.treffer[0].si, undefined);
});

console.log(`\n${ok} ok, ${fehl} Fehler`);
process.exit(fehl ? 1 : 0);
