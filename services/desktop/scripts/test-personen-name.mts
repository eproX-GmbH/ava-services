// Prueft die gemeinsame Namensregel (PM-2026-0098). Lauf: npm run test:personen-name
import assert from "node:assert/strict";
import * as N0 from "../src/shared/personen-name";
const N = ((N0 as { default?: typeof N0 }).default ?? N0) as typeof N0;
let ok = 0;
const pruefe = (name: string, f: () => void): void => {
  try { f(); ok++; } catch (e) { console.error(`FEHL ${name}\n     ${(e as Error).message}`); process.exitCode = 1; }
};
const faelle: Array<[string, string, N0.NamensTreffer]> = [
  ["Till Oliver Scheurle", "Till O. Scheurle", "gleich"],
  ["Till Oliver Scheurle", "Till Scheurle", "gleich"],
  ["Till O. Scheurle", "Till Scheurle", "gleich"],
  ["Till Oliver Scheurle", "Till P. Scheurle", "nein"],
  ["Max Erwin Müller", "Max Josef Müller", "nein"],
  ["T. Florian Scheurle", "Florian Scheurle", "moeglich"],
  // PM-2026-0112/0113: Register „Günter“, Kontakt „Günther“, Liste „Günther Stephan“.
  ["Günter Zimmer", "Günther Zimmer", "gleich"],
  ["Günter Zimmer", "Günther Stephan Zimmer", "gleich"],
  ["Zimmer, Günther", "Günter Zimmer", "gleich"],
  ["Stefan Zimmer", "Stephan Zimmer", "gleich"],
  ["Jan Zimmer", "Jana Zimmer", "nein"],
  ["René Zimmer", "Renée Zimmer", "nein"],
  ["Michele Zimmer", "Michelle Zimmer", "nein"],
  ["Karl Meyer", "Karl Meier", "nein"],
  ["Timo Florian Scheurle", "T. Florian Scheurle", "gleich"],
  ["T. Scheurle", "Till Scheurle", "moeglich"],
  ["Maximilian Thilo Schröder", "Maximilian Schröder", "gleich"],
  ["Markus Heinrich Hemmen", "Heinrich Hemmen", "moeglich"],
  ["Markus Heinrich Hemmen", "Markus H. Hemmen", "gleich"],
  ["Dr. h. c. Jürgen Müller", "Juergen Mueller", "gleich"],
  ["Jurgen Muller", "Jürgen Müller", "gleich"],
  ["Müller, Hans", "Hans Müller", "gleich"],
  ["Max Müller, MBA", "Max Müller", "gleich"],
  ["Hans-Peter Groß", "Hans Peter Gross", "gleich"],
  ["Michael Bauer", "Michael Baur", "nein"],
  ["Anna Müller", "Anna Müller-Schmidt", "moeglich"],
  ["Stefan Meier", "Meier", "nein"],
  ["Rafflenbeul Joyce", "Joyce Rafflenbeul", "gleich"],
  ["Peter Klein", "Petra Klein", "nein"],
  ["Sean O'Neil", "Sean ONeil", "gleich"],
  ["Lena Ott (she/her)", "Lena Ott", "gleich"],
  ["", "Lena Ott", "nein"],
];
for (const [a, b, soll] of faelle) {
  pruefe(`${a} / ${b}`, () => { assert.equal(N.nameVergleich(a, b), soll); assert.equal(N.nameVergleich(b, a), soll, "umgekehrt"); });
}
type P = { id: string; name: string; li?: string };
const von = { name: (p: P) => p.name, profil: (p: P) => p.li ?? null };
const ids = (z: N0.Zuordnung<P>): [string, string] => [z.person.map((p) => p.id).join(","), z.pruefen.map((p) => p.id).join(",")];
pruefe("Dublette ohne Widerspruch gehoert zusammen", () => {
  assert.deepEqual(ids(N.ordneZu([{ id: "a", name: "Till O. Scheurle", li: "https://www.linkedin.com/in/till" }, { id: "b", name: "Till Scheurle" }], "Till Oliver Scheurle", von)), ["a,b", ""]);
});
pruefe("gleiches Profil in zwei Schreibweisen", () => {
  assert.deepEqual(ids(N.ordneZu([{ id: "a", name: "Till Scheurle", li: "https://de.linkedin.com/in/Till/" }, { id: "b", name: "Till Scheurle", li: "https://www.linkedin.com/in/till?x=1" }], "Till Scheurle", von)), ["a,b", ""]);
});
pruefe("verschiedene Profile: Namensvettern werden nicht vermischt", () => {
  const z = [{ id: "a", name: "Michael Müller", li: "https://www.linkedin.com/in/mm1" }, { id: "b", name: "Michael Müller", li: "https://www.linkedin.com/in/mm2" }];
  assert.deepEqual(ids(N.ordneZu(z, "Michael Müller", von)), ["", "a,b"]);
  assert.deepEqual(ids(N.ordneZu([z[0]!, { ...z[1]!, name: "Michael K. Müller" }], "Michael K. Müller", von)), ["b", "a"]);
});
pruefe("Günter und Günther mit verschiedenen Profilen: nur der genau gleich geschriebene", () => {
  const z = [{ id: "a", name: "Günther Zimmer", li: "https://www.linkedin.com/in/g1" }, { id: "b", name: "Günter Zimmer", li: "https://www.linkedin.com/in/g2" }];
  assert.deepEqual(ids(N.ordneZu(z, "Günter Zimmer", von)), ["b", "a"]);
  assert.deepEqual(ids(N.ordneZu([z[0]!], "Günter Zimmer", von)), ["a", ""]);
});
pruefe("nur moeglich: zum Pruefen", () => {
  assert.deepEqual(ids(N.ordneZu([{ id: "a", name: "Florian Scheurle" }], "T. Florian Scheurle", von)), ["", "a"]);
});
pruefe("Vor- und Nachname trennen", () => {
  const f = (n: string) => { const r = N.namenTrennen(n); return `${r.vorname}|${r.nachname}`; };
  for (const [n, soll] of [
    ["Erika Mustermann", "Erika|Mustermann"], ["Dr. Max von der Heide", "Max|von der Heide"], ["Prof. Dr. h. c. Anna-Lena Groß", "Anna-Lena|Groß"],
    ["Muster, Max Emil", "Max Emil|Muster"], ["Max Müller, MBA", "Max|Müller"], ["Dipl.-Ing. Jörg Ma", "Jörg|Ma"], ["Frau Berg", "|Berg"], ["Berg", "|Berg"],
    ["Ludwig van Beethoven", "Ludwig|van Beethoven"], ["Karl Heinz Schmidt (Vertrieb)", "Karl Heinz|Schmidt"], ["Uwe Stein M.Sc.", "Uwe|Stein"], ["", "|"],
  ] as const) assert.equal(f(n), soll, n);
});
console.log(`${ok} Prüfungen bestanden`);
