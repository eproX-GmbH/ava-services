// Ein abgebrochener Lauf gilt nicht als verarbeitet (Umsetzungskatalog 2026-12-13, B15),
// ohne Datenbank und Netz: lib/eigener-lauf.ts, die Regel hinter ?runId= an /v1/companies/:id/state.
// Festgehaltene Regeln:
//   * Der Stempel eines fremden Laufs zaehlt wie bisher (Schutz vor doppelter Arbeit).
//   * Der Stempel des eigenen Laufs zaehlt nicht, wenn dessen Stufe nie abgeschlossen wurde.
//   * Solange der eigene Lauf noch leben koennte (junges Lebenszeichen), heisst es "unklar":
//     warten statt doppelt rechnen.
import assert from "node:assert/strict";
const L = await import("../src/lib/eigener-lauf.ts");

let fehler = 0;
const pruefe = (name, fn) => { try { fn(); console.log(`  ok   ${name}`); } catch (e) { fehler++; console.log(`  FEHL ${name}\n       ${e.stack ?? e.message}`); } };

const JETZT = Date.parse("2026-12-14T13:39:50Z");
const vor = (sekunden) => JETZT - sekunden * 1000;
const FIRMA = "GUETERSLOH_HRB_4013";
const LAUF = `7943a63c-7915-4b12-bb5c-945966d85e75:${FIRMA}`;
const stand = (a) => L.eigenerLaufStand({ stempelRunId: LAUF, eigeneRunId: LAUF, laufStand: "in_progress", letztesZeichen: vor(26), jetzt: JETZT, ...a });

console.log("Wessen Stempel ist es");
pruefe("fremder Lauf: keine Aussage, es bleibt beim bisherigen Ueberspringen", () => {
  assert.equal(stand({ stempelRunId: `d8046d3b-37a4-48a5-b805-6b5dcfe49f8e:${FIRMA}` }), null);
});
pruefe("ohne eigene Lauf-ID (aeltere Producer): keine Aussage", () => {
  assert.equal(stand({ eigeneRunId: undefined }), null);
  assert.equal(stand({ eigeneRunId: "" }), null);
  assert.equal(stand({ stempelRunId: null }), null);
});
pruefe("Block-Stapel desselben Laufs zaehlen als derselbe Lauf", () => {
  assert.equal(stand({ stempelRunId: `${LAUF}:blocks:3`, letztesZeichen: vor(600) }), "unterbrochen");
});

console.log("Ist der eigene Lauf zu Ende gekommen");
pruefe("abgeschlossen oder uebersprungen: keine Aussage, der Stempel gilt", () => {
  assert.equal(stand({ laufStand: "completed" }), null);
  assert.equal(stand({ laufStand: "skipped" }), null);
});
pruefe("keine Fortschrittszeile: keine Aussage", () => {
  assert.equal(stand({ laufStand: null }), null);
  assert.equal(stand({ laufStand: undefined }), null);
});
pruefe("gescheitert: neu ansetzen, auch wenn der Fehler eben erst kam", () => {
  assert.equal(stand({ laufStand: "failed", letztesZeichen: vor(2) }), "unterbrochen");
});

console.log("Lebt der eigene Lauf vielleicht noch");
pruefe("Befund 14.12.: Neuzustellung 26 s nach dem letzten Zwischenstand ist unklar", () => {
  assert.equal(stand({}), "unklar");
});
pruefe("nach der Stille von 6,5 Minuten gilt der Lauf als unterbrochen", () => {
  assert.equal(stand({ letztesZeichen: vor(L.STILLE_MS / 1000) }), "unklar");
  assert.equal(stand({ letztesZeichen: vor(L.STILLE_MS / 1000 + 1) }), "unterbrochen");
  assert.equal(stand({ letztesZeichen: new Date(vor(7 * 60)) }), "unterbrochen");
});
pruefe("wartende Stufe ohne Zeitangabe: unterbrochen", () => {
  assert.equal(stand({ laufStand: "pending", letztesZeichen: null }), "unterbrochen");
});
pruefe("Befund 13.12.: Lauf vom Vorabend ohne Abschluss ist unterbrochen", () => {
  const firma = "AUGSBURG_HRB_37716";
  const lauf = `gesellschafterlisten:7cd31493-c2f0-48a2-84b7-319b693018a5:2026-12:${firma}`;
  assert.equal(L.eigenerLaufStand({ stempelRunId: lauf, eigeneRunId: lauf, laufStand: "in_progress", letztesZeichen: Date.parse("2026-12-13T19:58:00Z"), jetzt: JETZT }), "unterbrochen");
});

console.log("Vorgang aus der Lauf-ID");
pruefe("einfacher Vorgang und Vorgang mit Doppelpunkten", () => {
  assert.equal(L.vorgangAusLauf(LAUF, FIRMA), "7943a63c-7915-4b12-bb5c-945966d85e75");
  assert.equal(L.vorgangAusLauf("gesellschafterlisten:u-1:2026-12:AUGSBURG_HRB_37716", "AUGSBURG_HRB_37716"), "gesellschafterlisten:u-1:2026-12");
  assert.equal(L.vorgangAusLauf(`${LAUF}:blocks:2`, FIRMA), "7943a63c-7915-4b12-bb5c-945966d85e75");
});
pruefe("Lauf einer anderen Firma oder ohne Vorgang: nichts", () => {
  assert.equal(L.vorgangAusLauf(LAUF, "AUGSBURG_HRB_37716"), null);
  assert.equal(L.vorgangAusLauf(`:${FIRMA}`, FIRMA), null);
  assert.equal(L.vorgangAusLauf(null, FIRMA), null);
  assert.equal(L.vorgangAusLauf(LAUF, ""), null);
});

console.log(fehler === 0 ? "\nalle Pruefungen bestanden" : `\n${fehler} Pruefung(en) fehlgeschlagen`);
process.exit(fehler === 0 ? 0 : 1);
