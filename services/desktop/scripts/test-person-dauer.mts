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
pruefe("Altersgrenze mit vollem Geburtsdatum: genau, Grenzen eingeschlossen", () => {
  const u = (alter: number, g: object) => P.inAltersgrenze({ alter }, g, heute);
  assert.deepEqual([u(59, { hoechstens: 59 }), u(60, { hoechstens: 59 }), u(30, { mindestens: 30 }), u(29, { mindestens: 30, hoechstens: 59 })], ["ja", "nein", "ja", "nein"]);
});
pruefe("Altersgrenze nur mit Geburtsjahr: zaehlt, wenn es eindeutig reicht", () => {
  // Am 28.12.2026 ist Jahrgang 1967 58 oder 59, Jahrgang 1966 59 oder 60, Jahrgang 1965 60 oder 61.
  const u = (geburtsjahr: number, g: object, am = heute) => P.inAltersgrenze({ alter: null, geburtsjahr }, g, am);
  assert.deepEqual([u(1967, { hoechstens: 59 }), u(1966, { hoechstens: 59 }), u(1965, { hoechstens: 59 })], ["ja", "offen", "nein"]);
  assert.deepEqual([u(1996, { mindestens: 30 }), u(1995, { mindestens: 30 })], ["offen", "ja"]);
  // Am letzten Tag des Jahres hatte jeder Jahrgang Geburtstag.
  assert.equal(u(1966, { hoechstens: 59 }, new Date(2026, 11, 31)), "nein");
  assert.equal(u(1966, { hoechstens: 60 }, new Date(2026, 11, 31)), "ja");
});
pruefe("Altersgrenze ohne Angabe: offen, nie stillschweigend drin oder draussen", () => {
  assert.equal(P.inAltersgrenze({}, { hoechstens: 59 }, heute), "offen");
  assert.equal(P.altersgrenzeText({ mindestens: 30, hoechstens: 59 }), "zwischen 30 und 59 Jahren");
  assert.equal(P.altersgrenzeText({ mindestens: 30 }), "mindestens 30 Jahre");
});
console.log(`person-dauer: ${n} Pruefungen bestanden`);
