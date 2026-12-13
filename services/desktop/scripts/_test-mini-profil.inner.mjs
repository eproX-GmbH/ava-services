// Mini-Profil des Radars (src/main/discovery/mini-profil.ts): Formfehler des Modells verwerfen
// das Profil nicht mehr. Die Faelle stammen aus Patricks Protokoll (58 verworfene Profile in drei
// Tagen); jeder Fall endete bisher mit "KI: …" und ohne Mini-Profil und Score.
import assert from "node:assert/strict";
import * as yup from "yup";
const M = await import("../src/main/discovery/mini-profil.ts");

let fehler = 0;
const pruefe = async (name, fn) => { try { await fn(); console.log(`  ok   ${name}`); } catch (e) { fehler++; console.log(`  FEHL ${name}\n       ${e.stack ?? e.message}`); } };

const basis = {
  branche: "Maschinenbau",
  kurzbeschreibung: "Familiengeführter Hersteller von Sondermaschinen für die Verpackungsindustrie mit eigenem Service.",
  leistungen: ["Sondermaschinenbau", "Service"],
  zielkunden: "Lebensmittelindustrie",
  region: "OWL",
  groessenIndiz: "rund 120 Beschäftigte",
  keywords: ["Verpackung", "Automatisierung"],
  systeme: ["HubSpot"],
  ort: "Bielefeld",
  plz: "33602",
  mitarbeiterLeistungen: ["Jobrad"],
  websitePasst: true,
};
const n = (anzahl, f) => Array.from({ length: anzahl }, (_, i) => f(i));

// Das alte Schema (bis v0.1.1006), um zu belegen, dass genau diese Faelle frueher scheiterten.
const alt = yup.object({
  branche: yup.string().trim().min(2).max(120).required(),
  kurzbeschreibung: yup.string().trim().min(20).max(500).required(),
  leistungen: yup.array().of(yup.string().trim().min(2).max(120).required()).max(10).default([]),
  keywords: yup.array().of(yup.string().trim().min(2).max(60).required()).max(12).default([]),
  systeme: yup.array().of(yup.string().trim().min(2).max(60).required()).max(12).default([]),
  mitarbeiterLeistungen: yup.array().of(yup.string().trim().min(2).max(80).required()).max(20).default([]),
});
const scheitertAlt = (roh, muster) => assert.throws(() => alt.validateSync(roh, { abortEarly: true }), muster);

console.log("Mini-Profil: Formfehler des Modells");
await pruefe("branche leer oder ein Zeichen (29-mal): null statt Ablehnung", () => {
  for (const branche of ["", "X", "  ", null, undefined]) {
    const roh = { ...basis, branche };
    if (branche !== null && branche !== undefined) scheitertAlt(roh, /branche must be at least 2 characters/);
    const p = M.miniProfilPruefen(roh);
    assert.equal(p.branche, null, JSON.stringify(branche));
    assert.equal(p.kurzbeschreibung, basis.kurzbeschreibung);
  }
});
await pruefe("kurzbeschreibung unter 20 Zeichen: aus Branche und Leistungen ergaenzt", () => {
  const roh = { ...basis, kurzbeschreibung: "Familienbetrieb." };
  scheitertAlt(roh, /kurzbeschreibung must be at least 20 characters/);
  const p = M.miniProfilPruefen(roh);
  assert.equal(p.kurzbeschreibung, "Familienbetrieb. Branche: Maschinenbau. Leistungen: Sondermaschinenbau, Service.");
  // Steht die Branche schon im Satz, wird sie nicht wiederholt.
  assert.equal(M.miniProfilPruefen({ ...basis, kurzbeschreibung: "Maschinenbauer." }).kurzbeschreibung, "Maschinenbauer. Leistungen: Sondermaschinenbau, Service.");
  const leer = M.miniProfilPruefen({ ...basis, kurzbeschreibung: "" });
  assert.equal(leer.kurzbeschreibung, "Branche: Maschinenbau. Leistungen: Sondermaschinenbau, Service.");
});
await pruefe("keywords mit mehr als 12 Eintraegen: auf 12 gekuerzt", () => {
  const roh = { ...basis, keywords: n(15, (i) => `Stichwort ${i + 1}`) };
  scheitertAlt(roh, /keywords field must have less than or equal to 12 items/);
  const p = M.miniProfilPruefen(roh);
  assert.equal(p.keywords.length, 12);
  assert.equal(p.keywords[11], "Stichwort 12");
});
await pruefe("leistungen mit mehr als 10 Eintraegen: auf 10 gekuerzt", () => {
  const roh = { ...basis, leistungen: n(13, (i) => `Leistung ${i + 1}`) };
  scheitertAlt(roh, /leistungen field must have less than or equal to 10 items/);
  assert.equal(M.miniProfilPruefen(roh).leistungen.length, 10);
});
await pruefe("mitarbeiterLeistungen: mehr als 20 Eintraege und [6] ueber 80 Zeichen", () => {
  const lang = "Betriebliche Altersvorsorge mit Arbeitgeberzuschuss von dreißig Prozent und zusätzlicher Berufsunfähigkeitsversicherung";
  const viele = n(25, (i) => (i === 6 ? lang : `Vorteil ${i + 1}`));
  scheitertAlt({ ...basis, mitarbeiterLeistungen: viele }, /mitarbeiterLeistungen field must have less than or equal to 20 items/);
  scheitertAlt({ ...basis, mitarbeiterLeistungen: viele.slice(0, 10) }, /mitarbeiterLeistungen\[6\] must be at most 80 characters/);
  const p = M.miniProfilPruefen({ ...basis, mitarbeiterLeistungen: viele });
  assert.equal(p.mitarbeiterLeistungen.length, 20);
  assert.ok(p.mitarbeiterLeistungen[6].length <= 80, p.mitarbeiterLeistungen[6]);
  assert.ok(p.mitarbeiterLeistungen[6].startsWith("Betriebliche Altersvorsorge mit Arbeitgeberzuschuss"));
  assert.ok(p.mitarbeiterLeistungen[6].endsWith("…"));
});
await pruefe("systeme[9] mit einem Zeichen: Eintrag entfernt, Rest bleibt", () => {
  const systeme = n(10, (i) => (i === 9 ? "X" : `System ${i + 1}`));
  scheitertAlt({ ...basis, systeme }, /systeme\[9\] must be at least 2 characters/);
  const p = M.miniProfilPruefen({ ...basis, systeme });
  assert.deepEqual(p.systeme, n(9, (i) => `System ${i + 1}`));
});
await pruefe("alles auf einmal (wie in einer echten Antwort)", () => {
  const p = M.miniProfilPruefen({
    branche: "",
    kurzbeschreibung: "IT-Dienstleister",
    leistungen: [...n(12, (i) => `Leistung ${i}`), "", "a"],
    keywords: n(14, (i) => `k${i}x`),
    systeme: ["Microsoft 365", "", "G", "Microsoft 365", null, 42],
    mitarbeiterLeistungen: "Jobrad, Homeoffice; Obstkorb",
    zielkunden: null,
    region: 7,
    plz: "D-33602 Bielefeld",
    websitePasst: "true",
  });
  assert.equal(p.branche, null);
  assert.equal(p.kurzbeschreibung, "IT-Dienstleister. Leistungen: Leistung 0, Leistung 1, Leistung 2, Leistung 3.");
  assert.equal(p.leistungen.length, 10);
  assert.equal(p.keywords.length, 12);
  assert.deepEqual(p.systeme, ["Microsoft 365", "42"]);
  assert.deepEqual(p.mitarbeiterLeistungen, ["Jobrad", "Homeoffice", "Obstkorb"]);
  assert.equal(p.zielkunden, "");
  assert.equal(p.region, "7");
  assert.equal(p.plz, "33602");
  assert.equal(p.websitePasst, true);
});
await pruefe("zu lange Texte werden gekuerzt statt verworfen", () => {
  const p = M.miniProfilPruefen({ ...basis, kurzbeschreibung: "Wort ".repeat(200), branche: "B".repeat(200), zielkunden: "z".repeat(400) });
  assert.ok(p.kurzbeschreibung.length <= 500 && p.kurzbeschreibung.endsWith("…"));
  assert.equal(p.branche.length, 120);
  assert.equal(p.zielkunden.length, 300);
});
await pruefe("websitePasst false bleibt false (falsche Zuordnung wird weiter erkannt)", () => {
  assert.equal(M.miniProfilPruefen({ ...basis, websitePasst: false }).websitePasst, false);
  assert.equal(M.miniProfilPruefen({ ...basis, websitePasst: "false" }).websitePasst, false);
  assert.equal(M.miniProfilPruefen({ ...basis, websitePasst: undefined }).websitePasst, true);
});

console.log("Mini-Profil: echte Unbrauchbarkeit wird weiter verworfen");
await pruefe("ohne jeden Inhalt", () => {
  for (const roh of [{}, { branche: "", kurzbeschreibung: "", leistungen: [], keywords: [] }, { branche: "X", kurzbeschreibung: "kurz", leistungen: ["a"], keywords: [""] }]) {
    assert.throws(() => M.miniProfilPruefen(roh), (e) => e instanceof yup.ValidationError && /Mini-Profil ohne Inhalt/.test(e.message), JSON.stringify(roh));
  }
});
await pruefe("keine Objekt-Antwort", () => {
  for (const roh of [null, "Branche: Maschinenbau", ["a"], 42]) assert.throws(() => M.miniProfilPruefen(roh), yup.ValidationError, JSON.stringify(roh));
});
await pruefe("nur Branche oder nur Stichworte reichen als Inhalt", () => {
  assert.equal(M.miniProfilPruefen({ branche: "IT" }).branche, "IT");
  assert.deepEqual(M.miniProfilPruefen({ keywords: ["ERP", "Beratung"] }).keywords, ["ERP", "Beratung"]);
});

console.log("Hilfen");
await pruefe("kuerzen: Wortgrenze, Auslassungszeichen, nie laenger als erlaubt", () => {
  assert.equal(M.kuerzen("kurz", 10), "kurz");
  const k = M.kuerzen("eins zwei drei vier fuenf sechs", 20);
  assert.ok(k.length <= 20 && k.endsWith("…"), k);
  assert.equal(k, "eins zwei drei vier…");
  assert.equal(M.kuerzen("x".repeat(30), 10).length, 10);
});

console.log(fehler === 0 ? "\nalle Pruefungen bestanden" : `\n${fehler} Pruefung(en) fehlgeschlagen`);
process.exit(fehler === 0 ? 0 : 1);
