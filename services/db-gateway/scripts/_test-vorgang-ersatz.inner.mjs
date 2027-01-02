// Ersatz-Vorgang beim Neustart einer Stufe (src/lib/vorgang-ersatz.ts). Keine Datenbank nötig.
import assert from "node:assert/strict";
const m = await import("../src/lib/vorgang-ersatz.ts");
const { juengsterEigenerVorgang } = m.default ?? m;
let fehler = 0;
async function pruefe(name, f) { try { await f(); console.log("  ok  ", name); } catch (e) { fehler++; console.log("  FEHL", name, "\n      ", e?.message ?? e); } }
const seiten = (alle) => { const abrufe = []; return { abrufe, hole: async (s, g) => { abrufe.push(s); return alle.slice((s - 1) * g, s * g); } }; };
const viele = Array.from({ length: 167 }, (_, i) => `v${i}`);

await pruefe("gelöschter Vorgang vorn: der jüngste eigene wird genommen", async () => {
  assert.equal(await juengsterEigenerVorgang(["weg", "fremd", "v20", "v3"], seiten(viele).hole), "v20");
});
await pruefe("eigener Vorgang jenseits der ersten Seite wird gefunden", async () => {
  const s = seiten(viele);
  assert.equal(await juengsterEigenerVorgang(["weg", "v160"], s.hole), "v160");
  assert.deepEqual(s.abrufe, [1, 2, 3, 4]);
});
await pruefe("nur fremde Vorgänge: kein Ersatz", async () => {
  assert.equal(await juengsterEigenerVorgang(["weg", "fremd"], seiten(viele).hole), null);
});
await pruefe("Firma ohne Vorgänge: keine Abfrage", async () => {
  const s = seiten(viele);
  assert.equal(await juengsterEigenerVorgang([], s.hole), null);
  assert.equal(s.abrufe.length, 0);
});
console.log(fehler ? `\n${fehler} Fehler` : "\nalles gruen");
process.exit(fehler ? 1 : 0);
