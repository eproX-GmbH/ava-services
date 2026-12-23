// Firmenseite: welche Zahlen im Kopf stehen, wie Jahre zusammenkommen und dass jede Person
// genau einmal erscheint (docs/PLAN_FIRMENSEITE.md).
// Aufruf: ../../node_modules/.bin/tsx scripts/test-firmenseite.mts
import assert from "node:assert/strict";
import * as F0 from "../src/renderer/src/lib/finanzen.ts";
import * as P0 from "../src/renderer/src/lib/firma-personen.ts";

// Wie test-zeitachse.mts: unter tsx kommt das Modul je nach Umgebung als Namespace oder als default.
const F = ((F0 as any).kopfKacheln ? F0 : (F0 as any).default) as typeof import("../src/renderer/src/lib/finanzen.ts");
const P = ((P0 as any).firmenPersonen ? P0 : (P0 as any).default) as typeof import("../src/renderer/src/lib/firma-personen.ts");

const fall = (name: string, f: () => void) => {
  f();
  console.log(`  ok  ${name}`);
};
const kz = (wert: number, vorjahr: number | null = null) => ({ wert, vorjahr });
const denios = { year: 2025, art: "einzel" as const, employeeCount: 486, kennzahlen: { umsatz: kz(146.8e6, 141.78e6), mitarbeiter: kz(486, 464), jahresergebnis: kz(10.9e6, 12.63e6), betriebsergebnis: kz(6.99e6), eigenkapitalquote: kz(78.1, 73.7), bilanzsumme: kz(95.7e6) } };

fall("Kopf: vier Zahlen mit Jahr und Vorjahr", () => {
  const k = F.kopfKacheln([denios]);
  assert.deepEqual(k.map((x) => [x.label, x.wert, x.zusatz]), [
    ["Umsatz 2025", "146,8 Mio. €", "+3,5 % zum Vorjahr"],
    ["Mitarbeiter 2025", "486", "Vorjahr 464"],
    ["Jahresergebnis 2025", "10,9 Mio. €", "Vorjahr 12,6 Mio. €"],
    ["Eigenkapitalquote 2025", "78,1 %", "Vorjahr 73,7 %"],
  ]);
});
fall("Kopf: Fehlendes faellt weg, die Bilanzsumme rueckt nach, nie eine leere Kachel", () => {
  const k = F.kopfKacheln([{ year: 2024, kennzahlen: { umsatz: null, betriebsergebnis: kz(5e4), bilanzsumme: kz(1234567) } }]);
  assert.deepEqual(k.map((x) => x.label), ["Betriebsergebnis 2024", "Bilanzsumme 2024"]);
  assert.deepEqual(F.kopfKacheln([]), []);
  assert.deepEqual(F.kopfKacheln([{ year: 2024, kennzahlen: {} }]), []);
});
fall("Kopf: salesVolume und revenueVolume zaehlen nicht", () => {
  assert.deepEqual(F.kopfKacheln([{ year: 2024, kennzahlen: {}, salesVolume: { value: 0 }, revenueVolume: { value: 9e6 } } as never]), []);
});
fall("Kopf: aeltere Abschluesse fuellen auf, aber hoechstens zwei Jahre zurueck und mit ihrem Jahr", () => {
  const neu = { year: 2025, kennzahlen: { bilanzsumme: kz(1e6) } };
  assert.equal(F.kopfKacheln([neu, { year: 2023, kennzahlen: { umsatz: kz(5e6) } }])[0]!.label, "Umsatz 2023");
  assert.equal(F.kopfKacheln([neu, { year: 2022, kennzahlen: { umsatz: kz(5e6) } }])[0]!.label, "Bilanzsumme 2025");
});
fall("Gateway ohne kennzahlen: nur die Mitarbeiterzahl; mit kennzahlen gilt deren Urteil", () => {
  assert.deepEqual(F.kopfKacheln([{ year: 2024, employeeCount: 12 }]).map((x) => x.wert), ["12"]);
  assert.deepEqual(F.kopfKacheln([{ year: 2024, employeeCount: 12, kennzahlen: { mitarbeiter: null } }]), []);
});
fall("Verluste tragen keinen Prozentsatz", () => {
  assert.equal(F.veraenderung(kz(-5, 10)), null);
  assert.equal(F.veraenderung(kz(5, -10)), null);
  assert.equal(F.veraenderung(kz(5, 0)), null);
  assert.equal(F.veraenderung(kz(12, 10)), 0.2);
});
fall("Jahresreihe: eigener Wert vor Vorjahresspalte, Einzelabschluss vor Konzern", () => {
  const r = F.jahresreihe([
    { year: 2024, art: "konzern", kennzahlen: { umsatz: kz(99) } },
    { year: 2024, art: "einzel", kennzahlen: { umsatz: kz(20, 11) } },
    { year: 2023, art: "einzel", kennzahlen: { umsatz: kz(10, 8) } },
  ]);
  assert.deepEqual([...r].map(([j, w]) => [j, w.umsatz]), [[2022, 8], [2023, 10], [2024, 20]]);
});
fall("Entwicklung: ab zwei Jahren, Veraenderung zum Wert davor, Luecke benannt", () => {
  const e = F.entwicklung([
    { year: 2024, kennzahlen: { umsatz: kz(120, 100), bilanzsumme: kz(50), jahresergebnis: kz(-5, 10) } },
    { year: 2021, kennzahlen: { bilanzsumme: kz(20) } },
  ]);
  assert.deepEqual(e.map((v) => [v.feld, v.punkte.map((p) => p.jahr), v.vergleich, v.richtung, v.bezug]), [
    ["umsatz", [2023, 2024], "+20 %", "gut", "zum Vorjahr"],
    ["jahresergebnis", [2023, 2024], "jetzt im Minus", "schwach", ""],
    ["bilanzsumme", [2021, 2024], "+150 %", "neutral", "seit 2021"],
  ]);
  const erg = (jetzt: number, davor: number) => F.entwicklung([{ year: 2024, kennzahlen: { jahresergebnis: kz(jetzt, davor) } }]).map((v) => [`${v.vergleich} ${v.bezug}`.trim(), v.richtung])[0];
  assert.deepEqual(erg(5, -5), ["wieder im Plus", "gut"]);
  assert.deepEqual(erg(-5, -10), ["Minus kleiner als im Vorjahr", "gut"]);
  assert.deepEqual(erg(-10, -5), ["Minus größer als im Vorjahr", "schwach"]);
  assert.deepEqual(erg(5, 5), ["unverändert zum Vorjahr", "neutral"]);
  assert.deepEqual(erg(5, 0), ["gestiegen zum Vorjahr", "gut"]);
  assert.equal(F.deltaText(0.0354), "+3,5 %");
  assert.equal(F.deltaText(-0.137), "−13,7 %");
  assert.equal(F.deltaText(5.476), "+548 %");
  assert.equal(F.deltaText(0), "unverändert");
});
fall("Saeulen wachsen von der Null, Verluste nach unten", () => {
  assert.deepEqual(F.saeulen([50, 100]), { null: 0, teile: [{ unten: 0, hoehe: 50 }, { unten: 0, hoehe: 100 }] });
  assert.deepEqual(F.saeulen([75, -25]), { null: 25, teile: [{ unten: 25, hoehe: 75 }, { unten: 0, hoehe: 25 }] });
  assert.deepEqual(F.saeulen([0, 0]).teile, [{ unten: 0, hoehe: 0 }, { unten: 0, hoehe: 0 }]);
});
fall("Betraege lesbar", () => {
  assert.equal(F.euroKurz(936_400), "936 Tsd. €");
  assert.equal(F.euroKurz(999_600), "1,0 Mio. €");
  assert.equal(F.euroKurz(1.2e9), "1,2 Mrd. €");
  assert.equal(F.euroKurz(-25_000), "-25 Tsd. €");
  assert.equal(F.euroKurz(9_500), "9.500 €");
});
fall("Vorjahreswerte haengen an der Zeile des Berichtsjahres", () => {
  const k = F.kpisDesJahres({ year: 2024, stateOfAffairs: { kpis: [{ name: "Bilanzsumme", value: "2", period: "31.12.2024" }, { name: "Bilanzsumme", value: "1", period: "31.12.2023" }, { name: "Umsatz", value: "3" }] } });
  assert.deepEqual(k.map((x) => x.value), ["2 (Vorjahr: 1)", "3"]);
});

const reg = (firstName: string, lastName: string, rolle: string | null, rollenArt: "organ" | "prokura" | "sonstige" | null) => ({ firstName, lastName, rolle, rollenArt });
fall("Personen: Register und Kontakt sind eine Person, Titel und Umlaute stoeren nicht", () => {
  const p = P.firmenPersonen([reg("Jürgen", "Müller", "Prokurist(in)", "prokura"), reg("Eva", "Kern", "Vorstand", "organ")], [
    { id: "k1", name: "Dr. Juergen Mueller", titel: "Leiter Vertrieb" },
    { id: "k2", name: "Tom Einkauf", titel: "Einkäufer" },
  ]);
  assert.deepEqual(p.map((x) => [x.name, x.kontaktId, P.positionText(x)]), [["Eva Kern", null, "Vorstand"], ["Jürgen Müller", "k1", "Leiter Vertrieb"], ["Tom Einkauf", "k2", "Einkäufer"]]);
});
fall("Personen: bei Namensgleichheit wird nicht geraten", () => {
  const zwei = [{ id: "a", name: "Max Muster", titel: null }, { id: "b", name: "Max Muster", titel: null }];
  assert.deepEqual(P.firmenPersonen([reg("Max", "Muster", null, null)], zwei).map((x) => x.kontaktId), [null, "a", "b"]);
  assert.deepEqual(P.firmenPersonen([reg("Max", "Muster", null, null), reg("Max", "Muster", null, null)], zwei.slice(0, 1)).map((x) => x.kontaktId), [null, null, "a"]);
});
fall("Rolle: ohne Angabe wird keine behauptet", () => {
  assert.equal(P.rolleText({ rolle: null }), null);
  assert.equal(P.rolleText({ rolle: "Geschäftsführer(in); Prokurist(in)" }), "Geschäftsführer:in, Prokurist:in");
});
fall("Wichtigste Personen: Organ, Geschaeftsleitung, Leitung, dann Prokura; ohne Rolle niemand", () => {
  const p = P.firmenPersonen([reg("P", "Rokura", "Prokurist(in)", "prokura"), reg("V", "Orstand", "Vorstand", "organ")], [
    { id: "1", name: "Ohne Titel", titel: null },
    { id: "2", name: "Lea Leiter", titel: "Leiterin Einkauf" },
    { id: "3", name: "Gerd Chef", titel: "Geschäftsführer" },
  ]);
  assert.deepEqual(P.wichtigstePersonen(p).map((x) => x.name), ["V Orstand", "Gerd Chef", "Lea Leiter", "P Rokura"]);
});
fall("Beschriftung nach Register und Rechtsform", () => {
  assert.equal(P.gruendungsLabel("HRB").label, "Satzung von");
  assert.equal(P.gruendungsLabel("HRA").label, "Gegründet");
  assert.equal(P.kapitalLabel("Europäische Aktiengesellschaft (SE)"), "Grundkapital");
  assert.equal(P.kapitalLabel("Gesellschaft mit beschränkter Haftung"), "Stammkapital");
  assert.equal(P.kapitalLabel("Kommanditgesellschaft (KG)"), "Kapital laut Register");
  assert.equal(P.kapitalLabel("Kommanditgesellschaft auf Aktien (KGaA)"), "Grundkapital");
});
console.log("alles ok");
