// Start des Persist-Bus mit Wiederholung (src/lib/persist-start.ts). Ausfall 02.–03.12.2026: ein
// gescheiterter Verbindungsaufbau beim Start, kein zweiter Versuch, 31 Stunden nichts gespeichert.
import assert from "node:assert/strict";
const P0 = await import("../src/lib/persist-start.ts");
const P = P0.default ?? P0;
let fehler = 0;
const pruefe = async (name, fn) => { try { await fn(); console.log(`  ok   ${name}`); } catch (e) { fehler++; console.log(`  FEHL ${name}\n       ${e.message}`); } };
const umgebung = () => { const u = { uhr: 0, pausen: [], meldungen: [], beendet: 0 }; return { u, opts: { warte: async (ms) => { u.pausen.push(ms); u.uhr += ms; }, jetzt: () => u.uhr, melden: async (t) => { u.meldungen.push(t); }, ende: () => { u.beendet++; }, log: { warn() {}, error() {}, fatal() {} } } }; };

console.log("Persist-Bus: Start mit Wiederholung");
await pruefe("gelingt sofort: kein Warten, keine Meldung", async () => {
  const { u, opts } = umgebung(); let n = 0;
  assert.equal(await P.busStarten({ verbinden: async () => { n++; }, vollstaendig: () => true, ...opts }), "verbunden");
  assert.deepEqual([n, u.pausen.length, u.meldungen.length, u.beendet], [1, 0, 0, 0]);
});
await pruefe("erster Versuch scheitert (wie am 02.12.): neuer Versuch, Betreiber erfaehrt Ausfall und Erholung", async () => {
  const { u, opts } = umgebung(); let n = 0;
  const r = await P.busStarten({ verbinden: async () => { n++; if (n < 3) throw new Error("connect ECONNREFUSED"); }, vollstaendig: () => n >= 3, ...opts });
  assert.equal(r, "verbunden");
  assert.equal(n, 3);
  assert.deepEqual(u.pausen, [5000, 15000]);
  assert.equal(u.meldungen.length, 2);
  assert.match(u.meldungen[0], /verbindet sich nicht.*ECONNREFUSED/);
  assert.match(u.meldungen[1], /läuft wieder/);
  assert.equal(u.beendet, 0);
});
await pruefe("verbunden, aber nicht alle Bindungen: zaehlt nicht als Erfolg", async () => {
  const { u, opts } = umgebung(); let n = 0;
  const r = await P.busStarten({ verbinden: async () => { n++; }, vollstaendig: () => n >= 2, ...opts });
  assert.equal(r, "verbunden");
  assert.equal(n, 2);
  assert.deepEqual(u.pausen, [5000]);
});
await pruefe("gelingt in der Frist nicht: Prozess endet fuer den Neustart, mit Nachricht", async () => {
  const { u, opts } = umgebung(); let n = 0;
  const r = await P.busStarten({ verbinden: async () => { n++; throw new Error("down"); }, vollstaendig: () => false, fristMs: 120_000, ...opts });
  assert.equal(r, "aufgegeben");
  assert.equal(u.beendet, 1);
  assert.deepEqual(u.pausen, [5000, 15000, 30000, 60000, 60000]);
  assert.match(u.meldungen.at(-1), /startet neu/);
});
console.log(fehler ? `\n${fehler} Fehler` : "\nalles gruen");
process.exit(fehler ? 1 : 0);
