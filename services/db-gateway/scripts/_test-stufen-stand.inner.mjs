// Statuspunkt je Stufe (Umsetzungskatalog 2026-12-13, B13: "der gruene Punkt kommt zu frueh"),
// ohne Datenbank und Netz:
//   lib/stufen-stand.ts   welche Fortschrittszeile die Firmenliste zeigt
//   lib/persist-bus.ts    Zwischenstand eines Laufs haelt die Stufe offen
//   lib/event-bus.ts      was ein Endzustand ist (spaetes "laeuft" wird nicht mehr angezeigt)
// Festgehaltene Regeln:
//   * Gruen erst mit dem letzten Ergebnis eines Laufs.
//   * Die Firmenliste zeigt einen Lauf mit frischem Lebenszeichen gelb und einen neueren Fehler rot.
//   * Ein abgebrochener Lauf ohne Lebenszeichen haengt nie gelb fest.
import assert from "node:assert/strict";
for (const k of ["DATABASE_URL", "UPSTREAM_MASTER_DATA_URL", "UPSTREAM_COMPANY_PROFILE_URL", "UPSTREAM_COMPANY_CONTACT_URL", "UPSTREAM_COMPANY_PUBLICATION_URL", "UPSTREAM_WEBSITE_URL", "UPSTREAM_STRUCTURED_CONTENT_URL", "EVENT_BUS_URL", "JWKS_URI"]) process.env[k] = "http://127.0.0.1:9/test";
process.env.INTERNAL_HMAC_SECRET = "test-geheimnis";
const S = await import("../src/lib/stufen-stand.ts");
const P = await import("../src/lib/persist-bus.ts");
const E = await import("../src/lib/event-bus.ts");

let fehler = 0;
const pruefe = (name, fn) => { try { fn(); console.log(`  ok   ${name}`); } catch (e) { fehler++; console.log(`  FEHL ${name}\n       ${e.stack ?? e.message}`); } };

const JETZT = Date.parse("2026-12-13T20:00:00Z");
const vor = (minuten) => new Date(JETZT - minuten * 60_000);
const z = (state, minuten, tx = "t") => ({ state, updatedAt: vor(minuten), transactionId: tx });
const stand = (zeilen) => S.aktuelleStufenZeile(zeilen, JETZT);

console.log("Firmenliste: welcher Stand gilt");
pruefe("Neu-Lauf mit frischem Lebenszeichen zeigt gelb, auch nach einem frueheren fertig", () => {
  const r = stand([z("completed", 60 * 24 * 20, "alt"), z("in_progress", 3, "neu")]);
  assert.equal(r.state, "in_progress");
  assert.equal(r.transactionId, "neu");
});
pruefe("abgebrochener Lauf ohne Lebenszeichen haengt nicht gelb fest", () => {
  assert.equal(stand([z("completed", 60 * 24 * 20), z("in_progress", 45)]).state, "completed");
  assert.equal(stand([z("completed", 60 * 24 * 20), z("in_progress", 31)]).state, "completed");
  assert.equal(stand([z("completed", 60 * 24 * 20), z("in_progress", 29)]).state, "in_progress");
});
pruefe("laeuft-Zeile aelter als der letzte Endzustand zaehlt nicht (spaetes Lebenszeichen eines alten Laufs)", () => {
  assert.equal(stand([z("completed", 2, "neu"), z("in_progress", 10, "alt")]).state, "completed");
});
pruefe("neuerer Fehler zeigt rot, auch nach einem frueheren fertig", () => {
  const r = stand([z("completed", 60 * 24 * 40, "alt"), z("failed", 60 * 5, "neu")]);
  assert.equal(r.state, "failed");
  assert.equal(r.transactionId, "neu");
  assert.equal(stand([z("failed", 60 * 24 * 40), z("completed", 60 * 5)]).state, "completed");
});
pruefe("uebersprungen nach fertig bleibt fertig (frisch, Daten sind da); ohne fertig bleibt uebersprungen", () => {
  const r = stand([z("completed", 60 * 24 * 10, "alt"), z("skipped", 30, "neu")]);
  assert.equal(r.state, "completed");
  assert.equal(r.transactionId, "alt");
  assert.equal(stand([z("skipped", 30)]).state, "skipped");
  assert.equal(stand([z("failed", 60 * 24 * 3), z("skipped", 30)]).state, "skipped");
});
pruefe("wartende Zeile gewinnt nie gegen einen Endzustand; ohne Endzustand zeigt sie den offenen Stand", () => {
  assert.equal(stand([z("completed", 60 * 24), z("pending", 1)]).state, "completed");
  assert.equal(stand([z("pending", 1)]).state, "pending");
  assert.equal(stand([z("pending", 5), z("in_progress", 120)]).state, "in_progress");
  assert.equal(stand([]), undefined);
});
pruefe("Zeitstempel als Text (aus der Datenbank) wie als Datum", () => {
  const r = S.aktuelleStufenZeile([{ state: "completed", updatedAt: "2026-11-01T10:00:00Z" }, { state: "in_progress", updatedAt: "2026-12-13T19:58:00Z" }], JETZT);
  assert.equal(r.state, "in_progress");
});

console.log("Zwischenstand eines Laufs haelt die Stufe offen");
pruefe("nur das ausdrueckliche Merkmal zaehlt; aeltere Producer ohne Merkmal schliessen wie bisher", () => {
  assert.equal(P.istZwischenstand({ data: { zwischenstand: true, result: {} } }), true);
  assert.equal(P.istZwischenstand({ data: { result: {} } }), false);
  assert.equal(P.istZwischenstand({ data: { zwischenstand: "true" } }), false);
  assert.equal(P.istZwischenstand({ data: { zwischenstand: false } }), false);
  assert.equal(P.istZwischenstand(undefined), false);
});

console.log("Endzustand: ein spaetes laeuft aendert ihn nicht und wird nicht mehr angezeigt");
pruefe("fertig, Fehler und uebersprungen sind Endzustaende; laeuft und wartet nicht", () => {
  for (const s of ["completed", "failed", "skipped"]) assert.equal(E.istEndzustand(s), true, s);
  for (const s of ["in_progress", "pending", "", null, undefined]) assert.equal(E.istEndzustand(s), false, String(s));
});

console.log(fehler === 0 ? "\nalle Pruefungen bestanden" : `\n${fehler} Pruefung(en) fehlgeschlagen`);
process.exit(fehler === 0 ? 0 : 1);
