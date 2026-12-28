// Alter, Dauer und Beteiligung einer Person (src/shared/person-dauer.ts, B34): eine Schreibweise fuer
// Heute-Liste, Personenkarten, Verflechtungen und Chat.
import assert from "node:assert/strict";
import * as P0 from "../src/shared/person-dauer";
const P = ((P0 as unknown as { default?: typeof P0 }).default ?? P0) as typeof P0;
const heute = new Date(2026, 11, 28);
const b = (datum: string, mindestens = false, quelle: string | null = null) => ({ datum, mindestens, quelle });
let n = 0;
const pruefe = (name: string, fn: () => void) => {
  fn();
  n++;
  console.log(`  ok   ${name}`);
};

pruefe("volle Jahre erst ab dem Jahrestag", () => {
  assert.equal(P.volleJahreSeit("2014-12-28", heute), 12);
  assert.equal(P.volleJahreSeit("2014-12-29", heute), 11);
  assert.equal(P.volleJahreSeit("2027-01-01", heute), null, "kuenftig");
  assert.equal(P.volleJahreSeit("kein datum", heute), null);
  assert.equal(P.volleJahreSeit(null, heute), null);
});
pruefe("Dauer: belegt, mindestens, unter einem Jahr", () => {
  assert.equal(P.dauerText(b("2014-10-02"), heute), "seit 12 Jahren");
  assert.equal(P.dauerText(b("2014-10-02", true), heute), "seit mindestens 12 Jahren");
  assert.equal(P.dauerText(b("2025-12-01"), heute), "seit 1 Jahr");
  assert.equal(P.dauerText(b("2026-05-04"), heute), "seit Mai 2026");
  assert.equal(P.dauerText(b("2026-05-04", true), heute), "mindestens seit Mai 2026");
  assert.equal(P.dauerText(null, heute), null);
});
pruefe("Beleg nennt Tag und Quelle, bei einer Liste nie einen Beginn", () => {
  assert.equal(P.beginnBeleg(b("2024-10-02", true, "Gesellschafterliste vom 02.10.2024")), "Erstmals nachgewiesen am 02.10.2024 (Gesellschafterliste vom 02.10.2024)");
  assert.equal(P.beginnBeleg(b("2010-01-15")), "Beginn am 15.01.2010");
  assert.equal(P.beginnBeleg(undefined), null);
});
pruefe("Unbekanntes fehlt einzeln, 0 Prozent ist keine Beteiligung", () => {
  assert.deepEqual(P.angabenTeile({ alter: null, anteilProzent: 0 }, heute), []);
  assert.deepEqual(P.angabenTeile({ alter: 58, geschaeftsfuehrerSeit: b("2010-01-15"), anteilProzent: 33.333 }, heute).map((t) => t.text), ["58 Jahre", "Geschäftsführer seit 16 Jahren", "33,33 % beteiligt"]);
});
console.log(`person-dauer: ${n} Pruefungen bestanden`);
