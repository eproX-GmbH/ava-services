// Radar-Rangliste (Befund Patrick 2026-12-03): Der Gateway liefert nach Aenderungsdatum. Wurde
// dort schon gekuerzt, fehlten die besten Kandidaten, und die Teilliste galt als Gesamtrangliste.
import assert from "node:assert/strict";
import L0 from "../src/main/discovery/list.ts";
const L = L0.default ?? L0;
let fehler = 0;
const pruefe = async (name, fn) => { try { await fn(); console.log(`  ok   ${name}`); } catch (e) { fehler++; console.log(`  FEHL ${name}\n       ${e.message}`); } };

const zeile = (id, score) => ({ discoveryId: id, name: id, land: "DE", ort: null, plz: null, website: `${id}.example`, kategorie: null, quelle: "places", bereitsInAva: false, profiliert: score !== null, matchScore: score, matchBegruendung: null });
// Reihenfolge wie vom Gateway: zuletzt geaendert zuerst, der Score spielt dort keine Rolle.
const NACH_AENDERUNG = [["a", 86], ["b", 61], ["c", null], ["d", 74], ["e", 40], ["f", 93], ["g", 97], ["h", null], ["i", 90]];

await pruefe("limit 5 liefert die fuenf BESTEN, nicht die fuenf zuletzt geaenderten", () => {
  const r = L.rangliste(NACH_AENDERUNG.map(([id, s]) => zeile(id, s)), 5);
  assert.deepEqual(r.rows.map((x) => x.discoveryId), ["g", "f", "i", "a", "d"]);
  assert.equal(r.hoechsterScore, 97);
});
await pruefe("Zahlen gelten fuer alle offenen Kandidaten, auch die nicht gelieferten", () => {
  const r = L.rangliste(NACH_AENDERUNG.map(([id, s]) => zeile(id, s)), 2);
  assert.equal(r.rows.length, 2);
  assert.equal(r.gesamtOffen, 9);
  assert.equal(r.bewertet, 7);
  assert.equal(r.hoechsterScore, 97);
  assert.equal(r.unvollstaendig, false);
});
await pruefe("ohne Score: zuletzt, hoechsterScore null wenn nichts bewertet ist", () => {
  const r = L.rangliste([zeile("x", null), zeile("y", null)], 10);
  assert.equal(r.hoechsterScore, null);
  assert.equal(r.bewertet, 0);
  const g = L.rangliste([zeile("x", null), zeile("y", 12)], 10);
  assert.deepEqual(g.rows.map((x) => x.discoveryId), ["y", "x"]);
});
await pruefe("Obergrenze des Abrufs erreicht: als unvollstaendig gemeldet", () => {
  const r = L.rangliste([zeile("a", 1), zeile("b", 2), zeile("c", 3)], 2, 3);
  assert.equal(r.unvollstaendig, true);
});
await pruefe("der Abruf holt immer die Obergrenze, das limit kuerzt erst danach", async () => {
  let pfad = "";
  const gateway = { request: async (p) => { pfad = p; return { candidates: NACH_AENDERUNG.map(([id]) => ({ discoveryId: id, name: id, city: null, plz: null, domain: `${id}.example`, category: null, source: "places", masterCompanyId: null, profiledAt: null })) }; } };
  const scores = Object.fromEntries(NACH_AENDERUNG.filter(([, s]) => s !== null).map(([id, s]) => [id, { score: s, begruendung: "passt" }]));
  const r = await L.kandidatenRangliste(gateway, { getAll: () => scores }, { limit: 5 });
  assert.match(pfad, new RegExp(`limit=${L.RANGLISTE_ABRUF_MAX}(&|$)`));
  assert.deepEqual(r.rows.map((x) => x.discoveryId), ["g", "f", "i", "a", "d"]);
  const alt = await L.listCandidatesWithMatches(gateway, { getAll: () => scores }, { limit: 3 });
  assert.deepEqual(alt.map((x) => x.discoveryId), ["g", "f", "i"]);
});

console.log(fehler === 0 ? "\nalles gruen" : `\n${fehler} Fehler`);
process.exit(fehler === 0 ? 0 : 1);
