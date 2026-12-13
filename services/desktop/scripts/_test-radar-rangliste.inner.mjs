// Radar-Rangliste (Befund Patrick 2026-12-03): Der Gateway liefert nach Aenderungsdatum. Wurde
// dort schon gekuerzt, fehlten die besten Kandidaten, und die Teilliste galt als Gesamtrangliste.
// Umsetzungskatalog 2026-12-13: B7 seitenweise ueber alle offenen Kandidaten (bis 5.000),
// B6 bereitsInAva = steht in Meine Firmen, registerZugeordnet = bisherige Bedeutung.
import assert from "node:assert/strict";
import L0 from "../src/main/discovery/list.ts";
const L = L0.default ?? L0;
let fehler = 0;
const pruefe = async (name, fn) => { try { await fn(); console.log(`  ok   ${name}`); } catch (e) { fehler++; console.log(`  FEHL ${name}\n       ${e.message}`); } };

const zeile = (id, score) => ({ discoveryId: id, name: id, land: "DE", ort: null, plz: null, website: `${id}.example`, kategorie: null, quelle: "places", bereitsInAva: false, inMeinerListe: false, registerZugeordnet: false, profiliert: score !== null, matchScore: score, matchBegruendung: null });
// Reihenfolge wie vom Gateway: zuletzt geaendert zuerst, der Score spielt dort keine Rolle.
const NACH_AENDERUNG = [["a", 86], ["b", 61], ["c", null], ["d", 74], ["e", 40], ["f", 93], ["g", 97], ["h", null], ["i", 90]];
const gwZeile = (id, o = {}) => ({ discoveryId: id, name: id, city: null, plz: null, domain: `${id}.example`, category: null, source: "places", masterCompanyId: null, profiledAt: null, ...o });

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
  assert.equal(L.rangliste([zeile("a", 1)], 2, 3, true).unvollstaendig, true);
  assert.equal(L.rangliste([zeile("a", 1), zeile("b", 2), zeile("c", 3)], 2, 3, false).unvollstaendig, false);
});
await pruefe("aelterer Gateway ohne Seitenabruf: eine Seite, das limit kuerzt erst danach", async () => {
  const pfade = [];
  const gateway = { request: async (p) => { pfade.push(p); return { candidates: NACH_AENDERUNG.map(([id]) => gwZeile(id)) }; } };
  const scores = Object.fromEntries(NACH_AENDERUNG.filter(([, s]) => s !== null).map(([id, s]) => [id, { score: s, begruendung: "passt" }]));
  const r = await L.kandidatenRangliste(gateway, { getAll: () => scores }, { limit: 5 });
  assert.equal(pfade.length, 1);
  assert.match(pfade[0], new RegExp(`limit=${L.RANGLISTE_SEITE}(&|$)`));
  assert.match(pfade[0], /meineListe=1/);
  assert.deepEqual(r.rows.map((x) => x.discoveryId), ["g", "f", "i", "a", "d"]);
  assert.equal(r.unvollstaendig, false);
  const alt = await L.listCandidatesWithMatches(gateway, { getAll: () => scores }, { limit: 3 });
  assert.deepEqual(alt.map((x) => x.discoveryId), ["g", "f", "i"]);
});

console.log("B7: seitenweise ueber alle offenen Kandidaten");
/** Gateway mit Seitenabruf: liefert `alle` in Seiten nach discoveryId, wie die neue Route. */
const seitenGateway = (alle, seite = L.RANGLISTE_SEITE) => {
  const pfade = [];
  const sortiert = [...alle].sort((a, b) => (a.discoveryId < b.discoveryId ? -1 : 1));
  return {
    pfade,
    request: async (p) => {
      pfade.push(p);
      const q = new URL(`http://x${p}`).searchParams;
      const nach = q.get("nach") ?? "";
      const rest = sortiert.filter((z) => z.discoveryId > nach);
      const teil = rest.slice(0, seite);
      return { candidates: teil, naechsteSeite: rest.length > seite ? teil.at(-1).discoveryId : null };
    },
  };
};
const id = (i) => `k${String(i).padStart(5, "0")}`;
await pruefe("der beste Kandidat steht auf der letzten Seite und wird trotzdem gefunden", async () => {
  const alle = Array.from({ length: 1234 }, (_, i) => gwZeile(id(i)));
  const scores = { [id(1233)]: { score: 99, begruendung: "bester" }, [id(3)]: { score: 50, begruendung: "" } };
  const gw = seitenGateway(alle);
  const r = await L.kandidatenRangliste(gw, { getAll: () => scores }, { limit: 2 });
  assert.equal(gw.pfade.length, 3);
  assert.match(gw.pfade[0], /nach=(&|$)/);
  assert.match(gw.pfade[1], new RegExp(`nach=${id(499)}`));
  assert.deepEqual(r.rows.map((x) => x.discoveryId), [id(1233), id(3)]);
  assert.equal(r.gesamtOffen, 1234);
  assert.equal(r.unvollstaendig, false);
});
await pruefe("feste Obergrenze 5.000: dann als unvollstaendig gemeldet, kein endloses Blaettern", async () => {
  const alle = Array.from({ length: 5600 }, (_, i) => gwZeile(id(i)));
  const gw = seitenGateway(alle);
  const r = await L.kandidatenRangliste(gw, { getAll: () => ({}) }, { limit: 1000 });
  assert.equal(L.RANGLISTE_ABRUF_MAX, 5000);
  assert.equal(gw.pfade.length, 10);
  assert.equal(r.gesamtOffen, 5000);
  assert.equal(r.rows.length, 1000);
  assert.equal(r.unvollstaendig, true);
});
await pruefe("genau 5.000 offene: vollstaendig, nicht als unvollstaendig gemeldet", async () => {
  const gw = seitenGateway(Array.from({ length: 5000 }, (_, i) => gwZeile(id(i))));
  const r = await L.kandidatenRangliste(gw, { getAll: () => ({}) }, { limit: 10 });
  assert.equal(r.gesamtOffen, 5000);
  assert.equal(r.unvollstaendig, false);
});
await pruefe("derselbe Seitenzeiger zweimal: Abbruch statt Endlosschleife, keine Doppelten", async () => {
  let n = 0;
  const gw = { request: async () => { n++; return { candidates: [gwZeile("a"), gwZeile("b")], naechsteSeite: "b" }; } };
  const r = await L.kandidatenRangliste(gw, { getAll: () => ({}) }, { limit: 10 });
  assert.ok(n <= 2, `${n} Abrufe`);
  assert.equal(r.gesamtOffen, 2);
});

console.log("B6: bereitsInAva heisst „steht in Meine Firmen“");
await pruefe("Gateway liefert inMeinerListe: bereitsInAva folgt ihr, registerZugeordnet ist die Zuordnung", () => {
  const imRegisterNichtInListe = L.zeileAusKandidat(gwZeile("x", { masterCompanyId: "DE_1", inMeinerListe: false }), undefined);
  assert.equal(imRegisterNichtInListe.bereitsInAva, false);
  assert.equal(imRegisterNichtInListe.inMeinerListe, false);
  assert.equal(imRegisterNichtInListe.registerZugeordnet, true);
  const inListe = L.zeileAusKandidat(gwZeile("y", { masterCompanyId: "DE_2", inMeinerListe: true }), { score: 88, begruendung: "passt" });
  assert.deepEqual([inListe.bereitsInAva, inListe.inMeinerListe, inListe.registerZugeordnet, inListe.matchScore, inListe.matchBegruendung], [true, true, true, 88, "passt"]);
  const ohneZuordnung = L.zeileAusKandidat(gwZeile("z", { inMeinerListe: false }), undefined);
  assert.deepEqual([ohneZuordnung.bereitsInAva, ohneZuordnung.registerZugeordnet], [false, false]);
});
await pruefe("aelterer Gateway ohne inMeinerListe: es bleibt bei der bisherigen Bedeutung", () => {
  const z = L.zeileAusKandidat(gwZeile("x", { masterCompanyId: "DE_1" }), undefined);
  assert.deepEqual([z.bereitsInAva, z.inMeinerListe, z.registerZugeordnet], [true, true, true]);
});
await pruefe("gespeicherte Bedingung !$json.bereitsInAva waehlt jetzt die Firmen, die nicht in Meine Firmen stehen", async () => {
  const gw = seitenGateway([
    gwZeile("a", { masterCompanyId: "DE_A", inMeinerListe: false }),
    gwZeile("b", { masterCompanyId: "DE_B", inMeinerListe: true }),
    gwZeile("c", { masterCompanyId: null, inMeinerListe: false }),
  ]);
  const rows = await L.listCandidatesWithMatches(gw, { getAll: () => ({ a: { score: 95 }, b: { score: 92 }, c: { score: 91 } }) }, { limit: 10 });
  assert.deepEqual(rows.filter((r) => !r.bereitsInAva).map((r) => r.discoveryId), ["a", "c"]);
  assert.deepEqual(rows.filter((r) => !r.inMeinerListe).map((r) => r.discoveryId), ["a", "c"]);
  // Frueher: !bereitsInAva = ohne Registerzuordnung, also nur „c“.
  assert.deepEqual(rows.filter((r) => !r.registerZugeordnet).map((r) => r.discoveryId), ["c"]);
});

console.log(fehler === 0 ? "\nalles gruen" : `\n${fehler} Fehler`);
process.exit(fehler === 0 ? 0 : 1);
