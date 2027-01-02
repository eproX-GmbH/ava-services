// Rolle und Bestelldaten der Registerpersonen (docs/PLAN_KONTAKTSTRECKE.md KS3): Gateway-Teile
// ohne echte Datenbank, Bus und Netz.
//   lib/register-rolle.ts                     grobe Klasse einer Rolle (organ, prokura, sonstige)
//   lib/persist-bus.ts                        Rolle, bestelltAm, Untergrenze bestelltSpaetestens
//                                             und deren Amt speichern und nachtragen,
//                                             Merkhilfe "Abdruck gelesen"
//   lib/register-si.ts                        Weg des Register-Delta-Workers
//   lib/verflechtungen.ts                     Zusatz-Marker im Anstoss
//   lib/kontaktstrecke/register-kurzabruf.ts  Kurzabruf anstossen, Rolle und Bestelldaten lesen
// Die Regeln, die hier festgehalten sind:
//   * bestelltAm ist der belegte Tag der Eintragung der Bestellung; die Untergrenze ist KEIN
//     Bestelldatum und wird nie als solches gemeldet.
//   * Ein fehlender Wert loescht nichts (Datum, Untergrenze, Rolle); die Untergrenze wird
//     ueber mehrere Laeufe nur frueher.
//   * Beide Daten gehoeren zu einem Amt. Ein Datum aus der Prokura wird nie als Datum einer
//     Organstellung gespeichert.
//   * Derselbe Abdruck wird nicht immer wieder verlangt; ein Stand wird wegen fehlender
//     Rollen hoechstens einmal in 30 Tagen neu geholt.
// Der letzte Abschnitt prueft das SQL gegen ein eingebettetes Postgres (PGlite), wenn das
// Paket im Arbeitsbaum liegt; sonst wird er uebersprungen.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
// Dieser Test darf nie eine echte Datenbank oder einen echten Dienst erreichen: Die Adressen
// werden gesetzt, nicht nur ergaenzt (ein Teil des Schreibwegs greift nach dem Schreiben auf
// die Gateway-Datenbank zu; hier laeuft das ins Leere und wird dort abgefangen).
for (const k of ["DATABASE_URL", "UPSTREAM_MASTER_DATA_URL", "UPSTREAM_COMPANY_PROFILE_URL", "UPSTREAM_COMPANY_CONTACT_URL", "UPSTREAM_COMPANY_PUBLICATION_URL", "UPSTREAM_WEBSITE_URL", "UPSTREAM_STRUCTURED_CONTENT_URL", "EVENT_BUS_URL", "JWKS_URI"]) process.env[k] = "http://127.0.0.1:9/test";
process.env.INTERNAL_HMAC_SECRET = "test-geheimnis";
const P = await import("../src/lib/persist-bus.ts");
const R = await import("../src/lib/register-rolle.ts");
const S = await import("../src/lib/register-si.ts");
const V = await import("../src/lib/verflechtungen.ts");
const K = await import("../src/lib/kontaktstrecke/register-kurzabruf.ts");
const { logger } = await import("../src/lib/logger.ts");

let fehler = 0;
const pruefe = async (name, fn) => { try { await fn(); console.log(`  ok   ${name}`); } catch (e) { fehler++; console.log(`  FEHL ${name}\n       ${e.stack ?? e.message}`); } };
/** Protokoll waehrend eines Aufrufs stumm (erwartete Hinweise sollen die Ausgabe nicht fuellen). */
const still = async (fn) => { const vorher = logger.level; logger.level = "silent"; try { return await fn(); } finally { logger.level = vorher; } };

// Attrappe einer Datenbank: merkt sich alle Anweisungen, liefert die Personen einer Firma.
const alleAnweisungen = [];
const pool = (zeilen, rowCount = 1) => {
  const aufrufe = [];
  return {
    aufrufe,
    query: async (q, p) => {
      const text = q.replace(/\s+/g, " ").trim();
      aufrufe.push([text, p]);
      alleAnweisungen.push(text);
      if (text.startsWith("SELECT id")) return { rows: zeilen };
      return { rows: [], rowCount };
    },
  };
};
const log = { info: () => undefined };
/** Parameter der Aenderungen an ManagingDirector: [id, bestelltAm, bestelltSpaetestens, bestelltAmt, rolle, rollenCode]. */
const updates = (p) => p.aufrufe.filter(([q]) => q.startsWith('UPDATE "ManagingDirector"')).map(([, par]) => par);
const person = (id, firstName, lastName, rest = {}) => ({ id, firstName, lastName, birthDay: null, bestelltAm: null, bestelltSpaetestens: null, bestelltAmt: null, rolle: null, rollenCode: null, ...rest });
const JETZT = Date.parse("2026-12-12T12:00:00Z");
const leer = { bestelltAm: null, bestelltSpaetestens: null, bestelltAmt: null };

// ---- Rolle → grobe Klasse -------------------------------------------------------------------
console.log("register-rolle: Klasse einer Rolle");
await pruefe("organ, prokura, sonstige, null: nur aus dem Klartext", () => {
  for (const t of ["Geschäftsführer(in)", "Geschaeftsfuehrer", "Vorstand", "Mitglied des Vorstands", "Vorstandsvorsitzende(r)", "Inhaber(in)", "Persönlich haftende(r) Gesellschafter(in)", "persoenlich haftender Gesellschafter", "Liquidator(in)", "Abwickler(in)", "Geschäftsführende(r) Direktor(in)", "Stellvertretende(r) Geschäftsführer(in)"]) assert.equal(R.rollenArtAus(t), "organ", t);
  for (const t of ["Prokurist(in)", "Gesamtprokurist"]) assert.equal(R.rollenArtAus(t), "prokura", t);
  for (const t of ["Kommanditist(in)", "Gesellschafter(in)", "Rechtsträger(in)", "Registergericht", "Einreicher(in)", "Vorsitzende(r) des Aufsichtsrats", "Anteilsinhaber(in)"]) assert.equal(R.rollenArtAus(t), "sonstige", t);
  for (const t of [null, undefined, "", "  ", " ; "]) assert.equal(R.rollenArtAus(t), null, String(t));
});
await pruefe("mehrere Rollen zaehlen als die staerkste; Verbinden ohne Doppelte", () => {
  assert.equal(R.rollenArtAus("Prokurist(in); Geschäftsführer(in)"), "organ");
  assert.equal(R.rollenArtAus("Kommanditist(in); Prokurist(in)"), "prokura");
  assert.equal(R.rollenVerbinden("Prokurist(in)", "Geschäftsführer(in)"), "Prokurist(in); Geschäftsführer(in)");
  assert.equal(R.rollenVerbinden("Prokurist(in); Geschäftsführer(in)", "prokurist(in)"), "Prokurist(in); Geschäftsführer(in)");
  assert.equal(R.rollenVerbinden(null, "Vorstand"), "Vorstand");
  assert.equal(R.rollenVerbinden(undefined, null), null);
});
await pruefe("Klassen heissen wie das Amt des Abdrucks; Organ gegen Prokura widerspricht sich", () => {
  assert.deepEqual([...R.ROLLEN_ARTEN], ["organ", "prokura", "sonstige"]);
  assert.equal(R.amtWiderspricht("organ", "prokura"), true);
  assert.equal(R.amtWiderspricht("prokura", "organ"), true);
  for (const [a, b] of [["organ", "organ"], ["organ", "sonstige"], ["sonstige", "organ"], ["prokura", "sonstige"], [null, "prokura"], ["organ", null]]) assert.equal(R.amtWiderspricht(a, b), false, `${a}/${b}`);
  assert.equal(R.rolleBereinigt("  Geschäftsführer(in)  "), "Geschäftsführer(in)");
  assert.equal(R.rolleBereinigt("x".repeat(300)).length, 200);
  for (const v of [null, undefined, "", 7, {}]) assert.equal(R.rolleBereinigt(v), null);
  assert.equal(R.rollenCodeBereinigt("086"), "086");
  for (const v of ["86a", "", null, "1234567", {}]) assert.equal(R.rollenCodeBereinigt(v), null);
});

// ---- Reine Regeln ---------------------------------------------------------------------------
console.log("persist-bus: Regeln fuer Datum, Untergrenze, Amt und Rolle");
await pruefe("plausiblerTag: nur ISO-Tage zwischen 1900 und morgen", () => {
  assert.equal(P.plausiblerTag("2003-05-15", JETZT), "2003-05-15");
  assert.equal(P.plausiblerTag("2003-05-15T00:00:00.000Z", JETZT), "2003-05-15");
  for (const v of ["2999-01-01", "1850-01-01", "kein Datum", "15.05.2003", "2003-13-45", 20030515, null, undefined, ""]) assert.equal(P.plausiblerTag(v, JETZT), null, String(v));
});
await pruefe("fruehereUntergrenze: das fruehere Datum bleibt, ein fehlendes loescht nichts", () => {
  assert.equal(P.fruehereUntergrenze("2003-05-15", null, JETZT), "2003-05-15");
  assert.equal(P.fruehereUntergrenze(null, "2003-05-15", JETZT), "2003-05-15");
  assert.equal(P.fruehereUntergrenze(undefined, undefined, JETZT), null);
  assert.equal(P.fruehereUntergrenze("2010-01-01", "2003-05-15", JETZT), "2003-05-15");
  assert.equal(P.fruehereUntergrenze("1999-12-31", "2003-05-15", JETZT), "1999-12-31");
  assert.equal(P.fruehereUntergrenze("2999-01-01", "2003-05-15", JETZT), "2003-05-15", "unplausibles neues Datum zaehlt nicht");
  assert.equal(P.fruehereUntergrenze("kein Datum", null, JETZT), null);
});
await pruefe("Bestelldaten: ohne neue Angabe bleibt alles; gleiches Amt fuehrt zusammen", () => {
  const z = (alt, neu, art = null) => P.bestelldatenZusammenfuehren(alt, neu, art, JETZT);
  const organ2020 = { bestelltAm: "2020-06-01", bestelltSpaetestens: null, bestelltAmt: "organ" };
  assert.deepEqual(z(organ2020, {}), organ2020);
  assert.deepEqual(z(organ2020, { bestelltAm: null, bestelltSpaetestens: null, bestelltAmt: null }), organ2020);
  assert.deepEqual(z(null, {}), leer);
  assert.deepEqual(z(organ2020, { bestelltAm: "2019-01-01", bestelltAmt: "organ" }), { ...organ2020, bestelltAm: "2019-01-01" });
  assert.deepEqual(z({ ...leer, bestelltSpaetestens: "2003-05-15", bestelltAmt: "organ" }, { bestelltSpaetestens: "2010-01-01", bestelltAmt: "organ" }), { ...leer, bestelltSpaetestens: "2003-05-15", bestelltAmt: "organ" });
  assert.deepEqual(z({ ...leer, bestelltSpaetestens: "2003-05-15", bestelltAmt: "organ" }, { bestelltSpaetestens: "1999-12-31", bestelltAmt: "organ" }), { ...leer, bestelltSpaetestens: "1999-12-31", bestelltAmt: "organ" });
  // Das Amt allein (Person laeuft laut Abdruck im Organ, ohne Datum) wird gemerkt.
  assert.deepEqual(z(null, { bestelltAmt: "organ" }), { ...leer, bestelltAmt: "organ" });
});
await pruefe("Bestelldaten: ein Datum aus der Prokura wird nie zum Datum der Organstellung", () => {
  const z = (alt, neu, art = null) => P.bestelldatenZusammenfuehren(alt, neu, art, JETZT);
  const prokura = { bestelltAm: "2015-03-02", bestelltSpaetestens: null, bestelltAmt: "prokura" };
  // Wechsel ins Organ: die Werte der Prokura gehen, auch wenn der Abdruck fuer das Organ nur eine Untergrenze kennt.
  assert.deepEqual(z(prokura, { bestelltAm: "2024-06-20", bestelltAmt: "organ" }), { bestelltAm: "2024-06-20", bestelltSpaetestens: null, bestelltAmt: "organ" });
  assert.deepEqual(z(prokura, { bestelltSpaetestens: "2024-06-20", bestelltAmt: "organ" }), { bestelltAm: null, bestelltSpaetestens: "2024-06-20", bestelltAmt: "organ" });
  assert.deepEqual(z({ ...leer, bestelltSpaetestens: "2003-05-15", bestelltAmt: "prokura" }, { bestelltAm: "2024-06-20", bestelltAmt: "organ" }), { bestelltAm: "2024-06-20", bestelltSpaetestens: null, bestelltAmt: "organ" });
  // Rolle laut strukturiertem Inhalt ist Organ, das Datum gehoert zur Prokura: nichts speichern
  // (weder das gelieferte noch ein gespeichertes), und umgekehrt.
  assert.deepEqual(z(null, { bestelltAm: "2015-03-02", bestelltAmt: "prokura" }, "organ"), leer);
  assert.deepEqual(z(prokura, {}, "organ"), leer);
  assert.deepEqual(z(null, { bestelltAm: "2024-06-20", bestelltAmt: "organ" }, "prokura"), leer);
  // Passt das Amt zur Rolle, bleibt es; "sonstige" widerspricht nie.
  assert.deepEqual(z(null, { bestelltAm: "2015-03-02", bestelltAmt: "prokura" }, "prokura"), prokura);
  assert.deepEqual(z(null, { bestelltAm: "2024-06-20", bestelltAmt: "organ" }, "sonstige"), { bestelltAm: "2024-06-20", bestelltSpaetestens: null, bestelltAmt: "organ" });
});
await pruefe("Bestelldaten ohne Amt (aelterer Producer): wie bisher, aber nie ueber zugeordnete Daten", () => {
  const z = (alt, neu, art = null) => P.bestelldatenZusammenfuehren(alt, neu, art, JETZT);
  assert.deepEqual(z(null, { bestelltAm: "2015-03-02" }), { bestelltAm: "2015-03-02", bestelltSpaetestens: null, bestelltAmt: null });
  assert.deepEqual(z({ ...leer, bestelltAm: "2015-03-02" }, { bestelltAm: "2014-01-01" }), { ...leer, bestelltAm: "2014-01-01" });
  assert.deepEqual(z({ ...leer, bestelltAm: "2015-03-02" }, { bestelltAm: null }), { ...leer, bestelltAm: "2015-03-02" });
  const organ = { bestelltAm: "2020-06-01", bestelltSpaetestens: null, bestelltAmt: "organ" };
  assert.deepEqual(z(organ, { bestelltAm: "2003-05-15" }), organ);
  // Ein ungeprueftes Altdatum bleibt nicht unter einem neuen Amt stehen.
  assert.deepEqual(z({ ...leer, bestelltAm: "2003-05-15" }, { bestelltSpaetestens: "2003-05-15", bestelltAmt: "organ" }), { bestelltAm: null, bestelltSpaetestens: "2003-05-15", bestelltAmt: "organ" });
  // Unbrauchbare Angaben zaehlen nicht.
  assert.deepEqual(z(organ, { bestelltAm: "2999-01-01", bestelltAmt: "chef" }), organ);
});
await pruefe("Rolle: eine gelieferte ersetzt, ein Ergebnis ohne Rolle laesst die gespeicherte stehen", () => {
  const gf = { rolle: "Geschäftsführer(in)", rollenCode: "086" };
  assert.deepEqual(P.rolleZusammenfuehren(null, gf), gf);
  assert.deepEqual(P.rolleZusammenfuehren(gf, {}), gf);
  assert.deepEqual(P.rolleZusammenfuehren(gf, { rolle: null, rollenCode: null }), gf);
  assert.deepEqual(P.rolleZusammenfuehren(gf, { rolle: "  ", rollenCode: "" }), gf);
  assert.deepEqual(P.rolleZusammenfuehren(gf, { rolle: "Prokurist(in)", rollenCode: "285" }), { rolle: "Prokurist(in)", rollenCode: "285" });
  // Nur ein Code ohne Klartext: der gespeicherte Klartext bleibt, wenn es derselbe Code ist.
  assert.deepEqual(P.rolleZusammenfuehren(gf, { rollenCode: "086" }), gf);
  assert.deepEqual(P.rolleZusammenfuehren(gf, { rollenCode: "777" }), { rolle: null, rollenCode: "777" });
  assert.deepEqual(P.rolleZusammenfuehren(undefined, undefined), { rolle: null, rollenCode: null });
});
await pruefe("personStand: Rolle und Bestelldaten zusammen; wird die Prokuristin Geschaeftsfuehrerin, geht das Prokura-Datum", () => {
  const prokuristin = { rolle: "Prokurist(in)", rollenCode: "285", bestelltAm: "2015-03-02", bestelltSpaetestens: null, bestelltAmt: "prokura" };
  // Lauf ohne Rolle und ohne Abdruck: alles bleibt.
  assert.deepEqual(P.personStand(prokuristin, { firstName: "Paula", lastName: "Wechsel" }, JETZT), prokuristin);
  // Neuer strukturierter Inhalt: jetzt Geschaeftsfuehrerin, noch ohne Abdruck.
  assert.deepEqual(P.personStand(prokuristin, { firstName: "Paula", lastName: "Wechsel", rolle: "Geschäftsführer(in)", rollenCode: "086" }, JETZT), { rolle: "Geschäftsführer(in)", rollenCode: "086", ...leer });
  // Mit Abdruck: Datum der Bestellung, Amt organ.
  assert.deepEqual(
    P.personStand(prokuristin, { firstName: "Paula", lastName: "Wechsel", rolle: "Geschäftsführer(in)", rollenCode: "086", bestelltAm: "2024-06-20", bestelltAmt: "organ" }, JETZT),
    { rolle: "Geschäftsführer(in)", rollenCode: "086", bestelltAm: "2024-06-20", bestelltSpaetestens: null, bestelltAmt: "organ" },
  );
  // Beide Rollen zugleich zaehlen als Organ: ein Prokura-Datum bleibt draussen.
  assert.deepEqual(P.personStand(null, { firstName: "Paula", lastName: "Wechsel", rolle: "Prokurist(in); Geschäftsführer(in)", rollenCode: "285", bestelltAm: "2015-03-02", bestelltAmt: "prokura" }, JETZT), { rolle: "Prokurist(in); Geschäftsführer(in)", rollenCode: "285", ...leer });
});

// ---- Nachtrag bei unveraendertem Stand ------------------------------------------------------
console.log("persist-bus: trageBestelldatumNach");
await pruefe("setzt bestelltAm an der eindeutig passenden Zeile, auch bei anderer Schreibweise", async () => {
  const p = pool([person(1, "Günter", "Klug", { birthDay: "1960-05-05" }), person(2, "Erika", "Beispiel", { birthDay: "1985-04-03" })]);
  const n = await P.trageBestelldatumNach(p, { companyId: "X_HRB_1", managingDirectors: [
    { firstName: "Gunter", lastName: "Dr. Klug", birthDay: "1960-05-05T00:00:00.000Z", bestelltAm: "2015-03-02" },
    { firstName: "Erika", lastName: "Beispiel", birthDay: "1985-04-03T00:00:00.000Z", bestelltAm: null },
  ] }, log);
  assert.equal(n, 1);
  assert.deepEqual(updates(p), [[1, "2015-03-02", null, null, null, null]]);
});
await pruefe("ohne Datum, Untergrenze, Amt und Rolle im Ereignis: keine Abfrage, nichts wird geloescht", async () => {
  const p = pool([person(1, "Erika", "Beispiel", { bestelltAm: "2024-01-04", bestelltSpaetestens: "2003-05-15", rolle: "Vorstand", rollenCode: "194" })]);
  assert.equal(await P.trageBestelldatumNach(p, { companyId: "X_HRB_1", managingDirectors: [{ firstName: "Erika", lastName: "Beispiel", bestelltAm: null, bestelltSpaetestens: null, rolle: null }] }, log), 0);
  assert.equal(await P.trageBestelldatumNach(p, { companyId: "X_HRB_1", managingDirectors: [] }, log), 0);
  assert.equal(await P.trageBestelldatumNach(p, undefined, log), 0);
  assert.deepEqual(p.aufrufe, []);
});
await pruefe("gleiches bestelltAm: kein Schreiben; anderes Datum aus dem Abdruck ersetzt", async () => {
  const p = pool([person(7, "Erika", "Beispiel", { bestelltAm: "2024-01-04" })]);
  assert.equal(await P.trageBestelldatumNach(p, { companyId: "X_HRB_1", managingDirectors: [{ firstName: "Erika", lastName: "Beispiel", bestelltAm: "2024-01-04" }] }, log), 0);
  assert.equal(await P.trageBestelldatumNach(p, { companyId: "X_HRB_1", managingDirectors: [{ firstName: "Erika", lastName: "Beispiel", bestelltAm: "2023-11-30" }] }, log), 1);
  assert.deepEqual(updates(p), [[7, "2023-11-30", null, null, null, null]]);
});
await pruefe("mehrdeutig (zwei Zeilen oder zwei Personen im Ereignis), unbekannt, Geburtsdatum widerspricht: nichts", async () => {
  const p = pool([
    person(1, "Karl", "Schmidt", { birthDay: "1950-01-01" }),
    person(2, "Karl", "Schmidt", { birthDay: "1980-02-02" }),
    person(3, "Erika", "Beispiel", { birthDay: "1985-04-03" }),
    person(4, "Doppelt", "Imereignis"),
  ]);
  const n = await P.trageBestelldatumNach(p, { companyId: "X_HRB_1", managingDirectors: [
    { firstName: "Karl", lastName: "Schmidt", birthDay: "1980-02-02", bestelltAm: "2022-03-10" },
    { firstName: "Fremd", lastName: "Person", bestelltAm: "2022-03-10" },
    { firstName: "Erika", lastName: "Beispiel", birthDay: "1979-09-09", bestelltSpaetestens: "2003-05-15" },
    { firstName: "Doppelt", lastName: "Imereignis", bestelltAm: "2020-01-01" },
    { firstName: "Doppelt", lastName: "Imereignis", bestelltSpaetestens: "2021-01-01" },
  ] }, log);
  assert.equal(n, 0);
  assert.deepEqual(updates(p), []);
});
await pruefe("unplausible Daten und Gerichte als Person werden uebergangen", async () => {
  const p = pool([person(1, "Erika", "Beispiel"), person(2, "", "Amtsgericht Hamburg")]);
  for (const wert of ["2999-01-01", "1850-01-01", "kein Datum", "04.01.2024", 20240104]) {
    assert.equal(await P.trageBestelldatumNach(p, { companyId: "X_HRB_1", managingDirectors: [{ firstName: "Erika", lastName: "Beispiel", bestelltAm: wert }] }, log), 0);
    assert.equal(await P.trageBestelldatumNach(p, { companyId: "X_HRB_1", managingDirectors: [{ firstName: "Erika", lastName: "Beispiel", bestelltSpaetestens: wert }] }, log), 0);
  }
  assert.equal(await P.trageBestelldatumNach(p, { companyId: "X_HRB_1", managingDirectors: [{ firstName: "", lastName: "Amtsgericht Hamburg", bestelltAm: "2020-01-01" }] }, log), 0);
  assert.deepEqual(updates(p), []);
});

console.log("persist-bus: Untergrenze (spaetestens seit)");
await pruefe("Untergrenze wird gesetzt, wenn noch keine da ist; bestelltAm bleibt unberuehrt", async () => {
  const p = pool([person(1, "Anton", "Alt", { birthDay: "1950-02-02" }), person(2, "Nils", "Neu", { bestelltAm: "2022-03-10" })]);
  const n = await P.trageBestelldatumNach(p, { companyId: "X_HRB_1", managingDirectors: [
    { firstName: "Anton", lastName: "Alt", birthDay: "1950-02-02T00:00:00.000Z", bestelltAm: null, bestelltSpaetestens: "2003-05-15" },
    { firstName: "Nils", lastName: "Neu", bestelltAm: "2022-03-10", bestelltSpaetestens: null },
  ] }, log);
  assert.equal(n, 1);
  assert.deepEqual(updates(p), [[1, null, "2003-05-15", null, null, null]]);
});
await pruefe("mehrere Laeufe: das fruehere Datum bleibt, ein spaeteres aendert nichts", async () => {
  const p = pool([person(1, "Anton", "Alt", { bestelltSpaetestens: "2003-05-15" })]);
  assert.equal(await P.trageBestelldatumNach(p, { companyId: "X_HRB_1", managingDirectors: [{ firstName: "Anton", lastName: "Alt", bestelltSpaetestens: "2010-01-01" }] }, log), 0);
  assert.equal(await P.trageBestelldatumNach(p, { companyId: "X_HRB_1", managingDirectors: [{ firstName: "Anton", lastName: "Alt", bestelltSpaetestens: "2003-05-15" }] }, log), 0);
  assert.equal(await P.trageBestelldatumNach(p, { companyId: "X_HRB_1", managingDirectors: [{ firstName: "Anton", lastName: "Alt", bestelltSpaetestens: "1999-12-31" }] }, log), 1);
  assert.deepEqual(updates(p), [[1, null, "1999-12-31", null, null, null]]);
});
await pruefe("beide Werte in einem Ereignis gehen in einer Anweisung hinaus; die Untergrenze wird nie zum Bestelldatum", async () => {
  const p = pool([person(1, "Anton", "Alt", { bestelltSpaetestens: "2003-05-15" })]);
  assert.equal(await P.trageBestelldatumNach(p, { companyId: "X_HRB_1", managingDirectors: [{ firstName: "Anton", lastName: "Alt", bestelltAm: "2020-06-01", bestelltSpaetestens: "2001-01-01" }] }, log), 1);
  assert.deepEqual(updates(p), [[1, "2020-06-01", "2001-01-01", null, null, null]]);
  const q = pool([person(1, "Anton", "Alt")]);
  await P.trageBestelldatumNach(q, { companyId: "X_HRB_1", managingDirectors: [{ firstName: "Anton", lastName: "Alt", bestelltSpaetestens: "2003-05-15" }] }, log);
  assert.deepEqual(updates(q), [[1, null, "2003-05-15", null, null, null]], "ohne bestelltAm im Ereignis bleibt bestelltAm leer");
});

console.log("persist-bus: Rolle und Amt im Nachtrag");
await pruefe("Rolle und Amt werden nachgetragen; ein Ereignis ohne Rolle laesst die gespeicherte stehen", async () => {
  const p = pool([person(1, "Gerda", "Geschäft"), person(2, "Paul", "Prokura", { rolle: "Prokurist(in)", rollenCode: "285" })]);
  const n = await P.trageBestelldatumNach(p, { companyId: "X_HRB_1", managingDirectors: [
    { firstName: "Gerda", lastName: "Geschäft", rolle: "Geschäftsführer(in)", rollenCode: "086", bestelltAm: "2021-01-13", bestelltAmt: "organ" },
    { firstName: "Paul", lastName: "Prokura", bestelltAm: "2022-03-10", bestelltAmt: "prokura" },
  ] }, log);
  assert.equal(n, 2);
  assert.deepEqual(updates(p), [[1, "2021-01-13", null, "organ", "Geschäftsführer(in)", "086"], [2, "2022-03-10", null, "prokura", "Prokurist(in)", "285"]]);
});
await pruefe("dieselbe Person in zwei Beteiligungen: Rollen werden verbunden; zwei Personen gleichen Namens bleiben unzugeordnet", async () => {
  const p = pool([person(1, "Zoe", "Zweifach", { birthDay: "1980-05-05" })]);
  const n = await P.trageBestelldatumNach(p, { companyId: "X_HRB_1", managingDirectors: [
    { firstName: "Zoe", lastName: "Zweifach", birthDay: "1980-05-05T00:00:00.000Z", rolle: "Prokurist(in)", rollenCode: "285" },
    { firstName: "Zoe", lastName: "Zweifach", birthDay: "1980-05-05T00:00:00.000Z", rolle: "Vorstand", rollenCode: "194" },
  ] }, log);
  assert.equal(n, 1);
  assert.deepEqual(updates(p), [[1, null, null, null, "Prokurist(in); Vorstand", "285"]]);
  const q = pool([person(1, "Karl", "Schmidt")]);
  assert.equal(await P.trageBestelldatumNach(q, { companyId: "X_HRB_1", managingDirectors: [
    { firstName: "Karl", lastName: "Schmidt", birthDay: "1950-01-01", rolle: "Geschäftsführer(in)", rollenCode: "086" },
    { firstName: "Karl", lastName: "Schmidt", birthDay: "1980-02-02", rolle: "Prokurist(in)", rollenCode: "285" },
  ] }, log), 0);
  assert.deepEqual(updates(q), []);
});
await pruefe("Prokura-Datum fuer eine Person, die laut Register Geschaeftsfuehrerin ist: wird nicht gespeichert", async () => {
  const p = pool([person(1, "Paula", "Wechsel", { rolle: "Geschäftsführer(in)", rollenCode: "086" })]);
  assert.equal(await P.trageBestelldatumNach(p, { companyId: "X_HRB_1", managingDirectors: [{ firstName: "Paula", lastName: "Wechsel", bestelltAm: "2015-03-02", bestelltAmt: "prokura" }] }, log), 0);
  assert.deepEqual(updates(p), []);
  // Gespeichertes Prokura-Datum, jetzt kommt das Organ-Datum: das alte geht, das neue gilt.
  const q = pool([person(1, "Paula", "Wechsel", { rolle: "Geschäftsführer(in)", rollenCode: "086", bestelltSpaetestens: "2003-05-15", bestelltAmt: "prokura" })]);
  assert.equal(await P.trageBestelldatumNach(q, { companyId: "X_HRB_1", managingDirectors: [{ firstName: "Paula", lastName: "Wechsel", bestelltAm: "2024-06-20", bestelltAmt: "organ" }] }, log), 1);
  assert.deepEqual(updates(q), [[1, "2024-06-20", null, "organ", "Geschäftsführer(in)", "086"]]);
});

console.log("persist-bus: Merkhilfe Abdruck gelesen");
await pruefe("frisches Ereignis: Verbuchungszeit der Datenbank; altes Ereignis: sein eigener Zeitpunkt", async () => {
  const p = pool([]);
  assert.equal(await P.merkeAbdruckGelesen(p, { companyId: "X_HRB_1", abdruckGelesenAm: "2026-12-12T11:59:00.000Z" }, JETZT), true);
  assert.equal(await P.merkeAbdruckGelesen(p, { companyId: "X_HRB_1", abdruckGelesenAm: "2026-11-01T08:00:00.000Z" }, JETZT), true);
  const u = p.aufrufe.filter(([q]) => q.startsWith('UPDATE "StructuredContent"'));
  assert.deepEqual(u.map(([, par]) => par), [["X_HRB_1", "2026-12-12T11:59:00.000Z", true], ["X_HRB_1", "2026-11-01T08:00:00.000Z", false]]);
  assert.match(u[0][0], /GREATEST\(COALESCE\(s\."abdruckGelesenAm", w\.t\), w\.t\)/);
  assert.ok(!/"updatedAt"/.test(u[0][0]), "updatedAt steuert last-write-wins und bleibt unberuehrt");
});
await pruefe("ohne oder mit unbrauchbarem Zeitpunkt: nichts; unbekannte Firma: false", async () => {
  const p = pool([]);
  for (const wert of [undefined, null, "", "kein Datum", 123, "2999-01-01T00:00:00Z", "2020-01-01T00:00:00Z"]) {
    assert.equal(await P.merkeAbdruckGelesen(p, { companyId: "X_HRB_1", abdruckGelesenAm: wert }, JETZT), false, String(wert));
  }
  assert.equal(await P.merkeAbdruckGelesen(p, undefined, JETZT), false);
  assert.deepEqual(p.aufrufe.filter(([q]) => q.startsWith("UPDATE")), []);
  const keine = pool([], 0);
  assert.equal(await P.merkeAbdruckGelesen(keine, { companyId: "GIBT_HRB_0", abdruckGelesenAm: "2026-12-12T11:59:00.000Z" }, JETZT), false);
});

console.log("persist-bus: Spalten und Leser");
await pruefe("Spalten entstehen additiv, ohne Index; StructuredContent nur wenn noetig und mit kurzer Sperrfrist", () => {
  const ddl = alleAnweisungen.filter((q) => /^(ALTER|DO|CREATE)\b/.test(q));
  assert.deepEqual(ddl.filter((q) => q.startsWith("ALTER")), [
    'ALTER TABLE "ManagingDirector" ADD COLUMN IF NOT EXISTS "bestelltAm" DATE',
    'ALTER TABLE "ManagingDirector" ADD COLUMN IF NOT EXISTS "bestelltSpaetestens" DATE',
    'ALTER TABLE "ManagingDirector" ADD COLUMN IF NOT EXISTS "bestelltAmt" TEXT',
    'ALTER TABLE "ManagingDirector" ADD COLUMN IF NOT EXISTS "rolle" TEXT',
    'ALTER TABLE "ManagingDirector" ADD COLUMN IF NOT EXISTS "rollenCode" TEXT',
  ]);
  const block = ddl.filter((q) => q.startsWith("DO"));
  assert.equal(block.length, 2);
  for (const [i, spalte] of ["abdruckGelesenAm", "rolleAngefordertAm"].entries()) {
    assert.match(block[i], new RegExp(`IF NOT EXISTS \\(SELECT 1 FROM information_schema\\.columns .*'StructuredContent'.*'${spalte}'\\)`));
    assert.match(block[i], new RegExp(`SET LOCAL lock_timeout = '3s'; ALTER TABLE "StructuredContent" ADD COLUMN IF NOT EXISTS "${spalte}" TIMESTAMPTZ`));
  }
  assert.ok(!alleAnweisungen.some((q) => /\bINDEX\b/i.test(q)));
});
await pruefe("Quelltext: Meldungen lesen nur bestelltAm; der Stand schreibt Rolle, Daten und Amt je Person", () => {
  const meldungen = readFileSync(new URL("../src/routes/v1/alerts-neuheiten.ts", import.meta.url), "utf8");
  assert.ok(meldungen.includes('"bestelltAm"'), "alerts-neuheiten.ts liest bestelltAm");
  assert.ok(!/bestelltSpaetestens/.test(meldungen), "alerts-neuheiten.ts darf die Untergrenze nicht lesen (sie ist kein Bestelldatum)");
  const bus = readFileSync(new URL("../src/lib/persist-bus.ts", import.meta.url), "utf8");
  const insert = /`(INSERT INTO "ManagingDirector"[\s\S]*?)`/.exec(bus)?.[1] ?? "";
  assert.match(insert, /"bestelltAm", "bestelltSpaetestens", "bestelltAmt", "rolle", "rollenCode"\)/);
  assert.match(insert, /\$7::date, \$8::date, \$9, \$10, \$11\)/);
  assert.match(bus, /const stand = personStand\(/);
});

// ---- Weg des Register-Delta-Workers ---------------------------------------------------------
console.log("register-si: Ergebnis des Register-Delta-Workers");
await pruefe("Rolle reist mit; Bestelldaten nur mit Amt (aelterer Worker schickt sie ungeprueft)", () => {
  const personen = S.nurZugeordneteBestelldaten([
    { firstName: "Gerda", lastName: "Geschäft", rolle: "Geschäftsführer(in)", rollenCode: "086" },
    { firstName: "Anton", lastName: "Alt", bestelltAm: "2003-05-15" },
    { firstName: "Nils", lastName: "Neu", bestelltAm: "2022-03-10", bestelltAmt: "organ" },
    { firstName: "Olga", lastName: "Unter", bestelltSpaetestens: "2003-05-15", bestelltAmt: "organ" },
  ]);
  assert.deepEqual(personen.map((p) => [p.lastName, p.rolle ?? null, p.bestelltAm ?? null, p.bestelltSpaetestens ?? null, p.bestelltAmt ?? null]), [
    ["Geschäft", "Geschäftsführer(in)", null, null, null],
    ["Alt", null, null, null, null],
    ["Neu", null, "2022-03-10", null, "organ"],
    ["Unter", null, null, "2003-05-15", "organ"],
  ]);
  assert.deepEqual(S.nurZugeordneteBestelldaten(undefined), []);
  // Die Route nimmt die Felder an (Schema im Quelltext; ein unpassender Wert kostet nur das Feld).
  const route = readFileSync(new URL("../src/routes/v1/register-jobs.ts", import.meta.url), "utf8");
  for (const feld of ["rolle", "rollenCode", "bestelltAm", "bestelltSpaetestens", "bestelltAmt"]) assert.match(route, new RegExp(`\\b${feld}: z\\.[^\\n]*\\.nullable\\(\\)\\.optional\\(\\)\\.catch\\(null\\)`), feld);
});

// ---- verflechtungen: Marker im Anstoss ------------------------------------------------------
console.log("verflechtungen: kurzwegAnstossen");
const echtesFetch = globalThis.fetch;
const anfragen = [];
globalThis.fetch = async (url, init) => {
  const body = JSON.parse(init.body);
  anfragen.push({ url: String(url), body, sig: init.headers["x-internal-signature"] });
  return new Response(JSON.stringify({ userId: "u1", angestossen: body.companyIds, geparkt: [], unbekannt: [], marker: body.marker ?? [] }), { status: 200, headers: { "content-type": "application/json" } });
};
await pruefe("ohne Marker bleibt der Auftrag an master-data wie bisher", async () => {
  anfragen.length = 0;
  const a = await V.kurzwegAnstossen({ tenantId: "t1", userId: "u1", transaction: { id: "tx", name: "Verflechtungen X" }, companyIds: ["A_HRB_1"] });
  assert.deepEqual(a.angestossen, ["A_HRB_1"]);
  assert.equal(anfragen[0].url, "http://127.0.0.1:9/test/internal/verflechtungen/anstossen");
  assert.deepEqual(anfragen[0].body, { tenantId: "t1", userId: "u1", transaction: { id: "tx", name: "Verflechtungen X" }, companyIds: ["A_HRB_1"] });
  assert.match(anfragen[0].sig, /^[a-f0-9]{64}$/);
});
await pruefe("nur bekannte Marker gehen hinaus, in fester Reihenfolge", async () => {
  anfragen.length = 0;
  await V.kurzwegAnstossen({ tenantId: "t1", userId: null, transaction: { id: "tx", name: "n" }, companyIds: ["A_HRB_1"], marker: ["ohne-gesellschafterliste", "bestelldatum", "unsinn", "bestelldatum"] });
  assert.deepEqual(anfragen[0].body.marker, ["bestelldatum", "ohne-gesellschafterliste"]);
  assert.equal("userId" in anfragen[0].body, false);
});
globalThis.fetch = echtesFetch;

// ---- kontaktstrecke/register-kurzabruf ------------------------------------------------------
console.log("kontaktstrecke: registerKurzabrufAnstossen");
const abh = (o = {}) => {
  const rufe = [];
  const ablauf = [];
  return {
    rufe,
    ablauf,
    anstossen: async (p) => {
      rufe.push(p);
      ablauf.push("anstossen");
      if (o.fehlerAb && rufe.length >= o.fehlerAb) throw new Error("master-data POST /internal/verflechtungen/anstossen → 409 no_user");
      const unbekannt = p.companyIds.filter((id) => (o.unbekannt ?? []).includes(id));
      const geparkt = p.companyIds.filter((id) => (o.geparkt ?? []).includes(id));
      return { userId: p.userId, angestossen: p.companyIds.filter((id) => !unbekannt.includes(id) && !geparkt.includes(id)), geparkt, unbekannt, ...(o.alt ? {} : { marker: p.marker ?? [] }) };
    },
    bestelldatumStand: async (ids) => ({
      vorhanden: new Set(ids.filter((id) => (o.vorhanden ?? []).includes(id))),
      kuerzlichGelesen: new Set(ids.filter((id) => (o.kuerzlichGelesen ?? []).includes(id))),
    }),
    rolleFehlt: async (ids) => {
      ablauf.push("rolleFehlt");
      return new Set(ids.filter((id) => (o.rolleFehlt ?? []).includes(id)));
    },
    standFreigeben: async (ids) => {
      ablauf.push(`freigeben:${ids.join(",")}`);
      if (o.freigabeScheitert) throw new Error("Datenbank antwortet nicht");
    },
    rolleMerkerZuruecknehmen: async (ids) => {
      ablauf.push(`zurueck:${ids.join(",")}`);
    },
    neueId: () => "id1",
  };
};
await pruefe("Marker aus den beiden Schaltern", () => {
  assert.deepEqual(K.kurzabrufMarker({ mitGesellschafterliste: true, mitBestelldatum: false }), []);
  assert.deepEqual(K.kurzabrufMarker({ mitGesellschafterliste: false, mitBestelldatum: false }), ["ohne-gesellschafterliste"]);
  assert.deepEqual(K.kurzabrufMarker({ mitGesellschafterliste: true, mitBestelldatum: true }), ["bestelldatum"]);
  assert.deepEqual(K.kurzabrufMarker({ mitGesellschafterliste: false, mitBestelldatum: true }), ["bestelldatum", "ohne-gesellschafterliste"]);
});
await pruefe("nur Register: ein Vorgang, Marker ohne-gesellschafterliste, fremde Register aussortiert", () => still(async () => {
  const a = abh({ unbekannt: ["KOELN_HRB_2"], rolleFehlt: ["KOELN_HRB_2"] });
  const r = await K.registerKurzabrufAnstossen({ tenantId: "t1", actorId: "u1", companyIds: ["BADOEYNHAUSEN_HRB_17559", "KOELN_HRB_2", "KOELN_HRB_2", "AT_123456a", "WEB_abc", "UK_00077570", " "], mitGesellschafterliste: false, mitBestelldatum: false }, a);
  assert.equal(r.transactionId, "register-kurzabruf:id1");
  assert.deepEqual(r.angestossen, ["BADOEYNHAUSEN_HRB_17559"]);
  assert.deepEqual(r.unbekannt, ["KOELN_HRB_2"]);
  assert.deepEqual(r.nichtUnterstuetzt, ["AT_123456a", "WEB_abc", "UK_00077570"]);
  assert.deepEqual([r.mitBestelldatum, r.bestelldatumVorhanden, r.abdruckKuerzlichGelesen, r.rolleNeuGeholt], [[], [], [], []]);
  assert.equal(r.markerUebernommen, true);
  assert.deepEqual(a.rufe, [{ tenantId: "t1", userId: "u1", transaction: { id: "register-kurzabruf:id1", name: "Registerabruf" }, companyIds: ["BADOEYNHAUSEN_HRB_17559", "KOELN_HRB_2"], marker: ["ohne-gesellschafterliste"] }]);
  // Ohne mitRolle wird nie ein Stand freigegeben.
  assert.deepEqual(a.ablauf, ["anstossen"]);
}));
await pruefe("Marker bestelldatum nur, wo beides fehlt und der Abdruck nicht kuerzlich gelesen wurde", () => still(async () => {
  const a = abh({ vorhanden: ["KOELN_HRB_2"], kuerzlichGelesen: ["BONN_HRB_3"] });
  const r = await K.registerKurzabrufAnstossen({ tenantId: "t1", actorId: "u1", companyIds: ["BADOEYNHAUSEN_HRB_17559", "KOELN_HRB_2", "BONN_HRB_3"], mitGesellschafterliste: true, mitBestelldatum: true, vorgangName: "Qualifizierung Stufe 3", transactionId: "tx-eigen" }, a);
  assert.deepEqual(a.rufe.map((x) => [x.companyIds, x.marker, x.transaction]), [
    [["BADOEYNHAUSEN_HRB_17559"], ["bestelldatum"], { id: "tx-eigen", name: "Qualifizierung Stufe 3" }],
    [["KOELN_HRB_2", "BONN_HRB_3"], [], { id: "tx-eigen", name: "Qualifizierung Stufe 3" }],
  ]);
  assert.deepEqual(r.mitBestelldatum, ["BADOEYNHAUSEN_HRB_17559"]);
  assert.deepEqual(r.bestelldatumVorhanden, ["KOELN_HRB_2"]);
  assert.deepEqual(r.abdruckKuerzlichGelesen, ["BONN_HRB_3"]);
  assert.deepEqual(r.angestossen, ["BADOEYNHAUSEN_HRB_17559", "KOELN_HRB_2", "BONN_HRB_3"]);
}));
await pruefe("bestelldatumErneut hebt beide Sperren auf", () => still(async () => {
  const b = abh({ vorhanden: ["KOELN_HRB_2"], kuerzlichGelesen: ["BONN_HRB_3"] });
  const r = await K.registerKurzabrufAnstossen({ tenantId: "t1", actorId: "u1", companyIds: ["KOELN_HRB_2", "BONN_HRB_3"], mitGesellschafterliste: false, mitBestelldatum: true, bestelldatumErneut: true }, b);
  assert.deepEqual(b.rufe.map((x) => [x.companyIds, x.marker]), [[["KOELN_HRB_2", "BONN_HRB_3"], ["bestelldatum", "ohne-gesellschafterliste"]]]);
  assert.deepEqual([r.mitBestelldatum, r.bestelldatumVorhanden, r.abdruckKuerzlichGelesen], [["KOELN_HRB_2", "BONN_HRB_3"], [], []]);
}));
await pruefe("mitRolle: Stand der Firmen ohne Rolle wird freigegeben, bevor der Ausloeser hinausgeht", () => still(async () => {
  const a = abh({ rolleFehlt: ["KOELN_HRB_2", "FREMD_HRB_9"] });
  const r = await K.registerKurzabrufAnstossen({ tenantId: "t1", actorId: "u1", companyIds: ["BADOEYNHAUSEN_HRB_17559", "KOELN_HRB_2"], mitGesellschafterliste: false, mitBestelldatum: false, mitRolle: true }, a);
  assert.deepEqual(a.ablauf, ["rolleFehlt", "freigeben:KOELN_HRB_2", "anstossen"]);
  assert.deepEqual(r.rolleNeuGeholt, ["KOELN_HRB_2"]);
  assert.deepEqual(r.angestossen, ["BADOEYNHAUSEN_HRB_17559", "KOELN_HRB_2"]);
  // Niemandem fehlt die Rolle (oder die Freigabe liegt weniger als 30 Tage zurueck): nichts freigeben.
  const b = abh({ rolleFehlt: [] });
  const r2 = await K.registerKurzabrufAnstossen({ tenantId: "t1", actorId: "u1", companyIds: ["KOELN_HRB_2"], mitGesellschafterliste: false, mitBestelldatum: false, mitRolle: true }, b);
  assert.deepEqual(b.ablauf, ["rolleFehlt", "anstossen"]);
  assert.deepEqual(r2.rolleNeuGeholt, []);
  // Scheitert die Freigabe, laeuft der Kurzabruf trotzdem; gemeldet wird nichts als freigegeben.
  const c = abh({ rolleFehlt: ["KOELN_HRB_2"], freigabeScheitert: true });
  const r3 = await K.registerKurzabrufAnstossen({ tenantId: "t1", actorId: "u1", companyIds: ["KOELN_HRB_2"], mitGesellschafterliste: false, mitBestelldatum: false, mitRolle: true }, c);
  assert.deepEqual([r3.rolleNeuGeholt, r3.angestossen], [[], ["KOELN_HRB_2"]]);
}));
await pruefe("mitRolle: kommt kein Lauf zustande (unbekannt, geparkt), wird der Merker zurueckgenommen", () => still(async () => {
  const a = abh({ rolleFehlt: ["KOELN_HRB_2", "BONN_HRB_3", "BADOEYNHAUSEN_HRB_17559"], unbekannt: ["KOELN_HRB_2"], geparkt: ["BONN_HRB_3"] });
  const r = await K.registerKurzabrufAnstossen({ tenantId: "t1", actorId: "u1", companyIds: ["BADOEYNHAUSEN_HRB_17559", "KOELN_HRB_2", "BONN_HRB_3"], mitGesellschafterliste: true, mitBestelldatum: false, mitRolle: true }, a);
  assert.deepEqual(r.angestossen, ["BADOEYNHAUSEN_HRB_17559"]);
  assert.deepEqual(r.rolleNeuGeholt, ["BADOEYNHAUSEN_HRB_17559"], "nur wer wirklich laeuft, gilt als neu geholt");
  assert.deepEqual(a.ablauf, ["rolleFehlt", "freigeben:BADOEYNHAUSEN_HRB_17559,KOELN_HRB_2,BONN_HRB_3", "anstossen", "zurueck:KOELN_HRB_2,BONN_HRB_3"]);
}));
await pruefe("Buendel zu 200; geparkte Firmen werden gemeldet", () => still(async () => {
  const ids = Array.from({ length: 450 }, (_, i) => `KOELN_HRB_${i + 1}`);
  const a = abh({ geparkt: ["KOELN_HRB_450"] });
  const r = await K.registerKurzabrufAnstossen({ tenantId: "t1", actorId: "u1", companyIds: ids, mitGesellschafterliste: false, mitBestelldatum: false }, a);
  assert.deepEqual(a.rufe.map((x) => x.companyIds.length), [200, 200, 50]);
  assert.equal(r.angestossen.length, 449);
  assert.deepEqual(r.geparkt, ["KOELN_HRB_450"]);
}));
await pruefe("aelteres master-data bestaetigt die Marker nicht: wird gemeldet", () => still(async () => {
  const a = abh({ alt: true });
  const r = await K.registerKurzabrufAnstossen({ tenantId: "t1", actorId: "u1", companyIds: ["KOELN_HRB_2"], mitGesellschafterliste: false, mitBestelldatum: true }, a);
  assert.equal(r.markerUebernommen, false);
  assert.deepEqual(r.mitBestelldatum, []);
  const b = abh({ alt: true });
  const r2 = await K.registerKurzabrufAnstossen({ tenantId: "t1", actorId: "u1", companyIds: ["KOELN_HRB_2"], mitGesellschafterliste: true, mitBestelldatum: false }, b);
  assert.equal(r2.markerUebernommen, true, "ohne Zusatz-Marker gibt es nichts zu bestaetigen");
}));
await pruefe("Pflichtangaben, Obergrenze, leere Liste, Fehler von master-data", () => still(async () => {
  await assert.rejects(K.registerKurzabrufAnstossen({ tenantId: "", actorId: "u1", companyIds: ["KOELN_HRB_2"], mitGesellschafterliste: false, mitBestelldatum: false }, abh()), /Pflicht/);
  await assert.rejects(K.registerKurzabrufAnstossen({ tenantId: "t1", actorId: "u1", companyIds: Array.from({ length: 2001 }, (_, i) => `KOELN_HRB_${i + 1}`), mitGesellschafterliste: false, mitBestelldatum: false }, abh()), /hoechstens 2000/);
  const ohne = abh();
  const r = await K.registerKurzabrufAnstossen({ tenantId: "t1", actorId: "u1", companyIds: ["AT_1a"], mitGesellschafterliste: false, mitBestelldatum: true, mitRolle: true }, ohne);
  assert.deepEqual([r.angestossen, r.nichtUnterstuetzt, ohne.rufe.length, ohne.ablauf], [[], ["AT_1a"], 0, []]);
  await assert.rejects(K.registerKurzabrufAnstossen({ tenantId: "t1", actorId: "u1", companyIds: ["KOELN_HRB_2"], mitGesellschafterliste: false, mitBestelldatum: false }, abh({ fehlerAb: 1 })), /Register-Kurzabruf register-kurzabruf:id1: Anstoss fehlgeschlagen nach 0 angestossenen Firmen .*409 no_user/);
}));
await pruefe("deutsche Registerfirma an der Kennung", () => {
  for (const id of ["BADOEYNHAUSEN_HRB_17559", "FLENSBURG_HRA_100FL", "CHARLOTTENBURG_HRB_152981B", "CHEMNITZ_HRB_1", "BADOEYNHAUSEN_HRB_2400_FHERFORD", "KOELN_GNR_12", "MUENCHEN_PR_7", "ATHEN_VR_3"]) assert.ok(K.istDeutscheRegisterfirma(id), id);
  for (const id of ["AT_123456a", "CH_CHE123456789", "UK_00077570", "NO_912345678", "FI_1234567-8", "WEB_abc", "", "HRB_1"]) assert.ok(!K.istDeutscheRegisterfirma(id), id);
});

console.log("kontaktstrecke: Bestand lesen");
const leser = (rows, wirft = false) => {
  const aufrufe = [];
  return { aufrufe, query: async (q, p) => { const text = q.replace(/\s+/g, " ").trim(); aufrufe.push([text, p]); if (wirft && text.startsWith("SELECT")) throw new Error("Verbindung abgelehnt"); return { rows: text.startsWith("SELECT") ? rows : [], rowCount: rows.length }; } };
};
await pruefe("bestelldatumStandAusBestand: vorhanden, kuerzlich gelesen, sonst offen; Fehler heisst alle laden", () => still(async () => {
  const q = leser([{ companyId: "A_HRB_1", vorhanden: true, versorgt: true }, { companyId: "B_HRB_2", vorhanden: false, versorgt: true }, { companyId: "C_HRB_3", vorhanden: false, versorgt: false }]);
  const s = await K.bestelldatumStandAusBestand(["A_HRB_1", "B_HRB_2", "C_HRB_3", "D_HRB_4"], q);
  assert.deepEqual([[...s.vorhanden], [...s.kuerzlichGelesen]], [["A_HRB_1"], ["B_HRB_2"]]);
  // Nur lesen, keine Schemaaenderung auf dem Leseweg; Zusatzspalten ueber to_jsonb.
  assert.deepEqual(q.aufrufe.map(([t]) => t.split(" ")[0]), ["SELECT"]);
  assert.deepEqual(q.aufrufe[0][1], [["A_HRB_1", "B_HRB_2", "C_HRB_3", "D_HRB_4"], K.ABDRUCK_SPERRE_TAGE]);
  assert.match(q.aufrufe[0][0], /COALESCE\(to_jsonb\(m\)->>'bestelltAm', to_jsonb\(m\)->>'bestelltSpaetestens'\) IS NOT NULL/);
  assert.match(q.aufrufe[0][0], /COALESCE\(\(to_jsonb\(s\)->>'abdruckGelesenAm'\)::timestamptz > NOW\(\) - make_interval\(days => \$2::int\) AND m\."createdAt" <= \(to_jsonb\(s\)->>'abdruckGelesenAm'\)::timestamptz, FALSE\)/);
  assert.match(q.aufrufe[0][0], /= ANY\(\$1::text\[\]\)/);
  const leerStand = await K.bestelldatumStandAusBestand([], leser([]));
  assert.deepEqual([leerStand.vorhanden.size, leerStand.kuerzlichGelesen.size], [0, 0]);
  const kaputt = await K.bestelldatumStandAusBestand(["A_HRB_1"], leser([], true));
  assert.deepEqual([kaputt.vorhanden.size, kaputt.kuerzlichGelesen.size], [0, 0]);
}));
await pruefe("rolleFehltImBestand und standFuerRolleFreigeben: nur lesen bzw. nur die Registerstufe freigeben", () => still(async () => {
  const q = leser([{ companyId: "A_HRB_1" }]);
  assert.deepEqual([...(await K.rolleFehltImBestand(["A_HRB_1", "B_HRB_2"], q))], ["A_HRB_1"]);
  assert.deepEqual(q.aufrufe[0][1], [["A_HRB_1", "B_HRB_2"], K.ROLLE_SPERRE_TAGE]);
  assert.match(q.aufrufe[0][0], /HAVING bool_and\(COALESCE\(to_jsonb\(m\)->>'rolle', ''\) = ''\) AND COALESCE\(max\(\(to_jsonb\(s\)->>'rolleAngefordertAm'\)::timestamptz\) <= NOW\(\) - make_interval\(days => \$2::int\), TRUE\)/);
  assert.equal((await K.rolleFehltImBestand([], leser([]))).size, 0);
  assert.equal((await K.rolleFehltImBestand(["A_HRB_1"], leser([], true))).size, 0, "Fehler: kein Stand wird freigegeben");
  const gateway = leser([]);
  const bestand = leser([]);
  await K.standFuerRolleFreigeben(["A_HRB_1"], gateway, bestand);
  assert.deepEqual(gateway.aufrufe, [['DELETE FROM "ContentFreshness" WHERE "companyId" = ANY($1::text[]) AND stage = ANY($2::text[])', [["A_HRB_1"], ["structured-content"]]]]);
  const u = bestand.aufrufe.filter(([t]) => t.startsWith("UPDATE"));
  assert.deepEqual(u, [['UPDATE "StructuredContent" SET "rolleAngefordertAm" = NOW() WHERE "companyId" = ANY($1::text[])', [["A_HRB_1"]]]]);
  const nichts = leser([]);
  await K.standFuerRolleFreigeben([], nichts, nichts);
  assert.deepEqual(nichts.aufrufe, []);
}));
await pruefe("ladeBestelldaten: ein Zugriff, jede Firma in der Karte; Rolle, Klasse mit Quelle und Amt des Datums", async () => {
  const q = leser([
    { companyId: "A_HRB_1", firstName: "Anton", lastName: "Alt", geburtsdatum: "1950-02-02", bestelltAm: null, bestelltSpaetestens: "2003-05-15", bestelltAmt: "organ", rolle: "Geschäftsführer(in)", rollenCode: "086" },
    { companyId: "A_HRB_1", firstName: "Paul", lastName: "Prokura", geburtsdatum: null, bestelltAm: "2022-03-10", bestelltSpaetestens: null, bestelltAmt: "prokura", rolle: "Prokurist(in)", rollenCode: "285" },
    // Ohne Rolle aus dem strukturierten Inhalt: das laufende Amt des Abdrucks springt ein.
    { companyId: "A_HRB_1", firstName: "Nora", lastName: "Nurabdruck", geburtsdatum: null, bestelltAm: "2021-01-13", bestelltSpaetestens: null, bestelltAmt: "organ", rolle: null, rollenCode: null },
    // Altbestand: weder Rolle noch Amt.
    { companyId: "A_HRB_1", firstName: "Alma", lastName: "Altbestand", geburtsdatum: "1970-01-01", bestelltAm: "2015-03-02", bestelltSpaetestens: null, bestelltAmt: null, rolle: null, rollenCode: null },
    { companyId: "A_HRB_1", firstName: "Kurt", lastName: "Kommandit", geburtsdatum: null, bestelltAm: null, bestelltSpaetestens: null, bestelltAmt: "chef", rolle: " Kommanditist(in) ", rollenCode: "" },
    { companyId: "FREMD_HRB_9", firstName: "Nicht", lastName: "Gefragt", geburtsdatum: null, bestelltAm: null, bestelltSpaetestens: null, bestelltAmt: null, rolle: null, rollenCode: null },
  ]);
  const karte = await K.ladeBestelldaten(["A_HRB_1", "B_HRB_2", "A_HRB_1", ""], q);
  assert.deepEqual([...karte.keys()], ["A_HRB_1", "B_HRB_2"]);
  assert.deepEqual(karte.get("A_HRB_1"), [
    { vorname: "Anton", nachname: "Alt", geburtsdatum: "1950-02-02", bestelltAm: null, bestelltSpaetestens: "2003-05-15", bestelltAmt: "organ", rolle: "Geschäftsführer(in)", rollenCode: "086", rollenArt: "organ", rollenArtQuelle: "register" },
    { vorname: "Paul", nachname: "Prokura", geburtsdatum: null, bestelltAm: "2022-03-10", bestelltSpaetestens: null, bestelltAmt: "prokura", rolle: "Prokurist(in)", rollenCode: "285", rollenArt: "prokura", rollenArtQuelle: "register" },
    { vorname: "Nora", nachname: "Nurabdruck", geburtsdatum: null, bestelltAm: "2021-01-13", bestelltSpaetestens: null, bestelltAmt: "organ", rolle: null, rollenCode: null, rollenArt: "organ", rollenArtQuelle: "abdruck" },
    { vorname: "Alma", nachname: "Altbestand", geburtsdatum: "1970-01-01", bestelltAm: "2015-03-02", bestelltSpaetestens: null, bestelltAmt: null, rolle: null, rollenCode: null, rollenArt: null, rollenArtQuelle: null },
    { vorname: "Kurt", nachname: "Kommandit", geburtsdatum: null, bestelltAm: null, bestelltSpaetestens: null, bestelltAmt: null, rolle: "Kommanditist(in)", rollenCode: null, rollenArt: "sonstige", rollenArtQuelle: "register" },
  ]);
  assert.deepEqual(karte.get("B_HRB_2"), []);
  // Ein Zugriff, nur lesen; Zusatzspalten ueber to_jsonb, damit es auch ohne sie laeuft.
  assert.deepEqual(q.aufrufe.map(([t]) => t.split(" ")[0]), ["SELECT"]);
  assert.deepEqual(q.aufrufe[0][1], [["A_HRB_1", "B_HRB_2"]]);
  assert.match(q.aufrufe[0][0], /FROM "ManagingDirector" m WHERE m\."companyId" = ANY\(\$1::text\[\]\) ORDER BY m\."companyId", m\.id/);
  for (const feld of ["bestelltAm", "bestelltSpaetestens", "bestelltAmt", "rolle", "rollenCode"]) assert.ok(q.aufrufe[0][0].includes(`to_jsonb(m)->>'${feld}'`), feld);
  const ohne = leser([]);
  assert.equal((await K.ladeBestelldaten([], ohne)).size, 0);
  assert.deepEqual(ohne.aufrufe, []);
  await assert.rejects(K.ladeBestelldaten(["A_HRB_1"], leser([], true)), /Verbindung abgelehnt/);
});

// ---- SQL gegen ein eingebettetes Postgres (nur wenn PGlite im Arbeitsbaum liegt) ------------
console.log("SQL gegen eingebettetes Postgres");
let PGlite = null;
try { ({ PGlite } = await import("@electric-sql/pglite")); } catch { /* nicht installiert */ }
if (!PGlite) {
  console.log("  --   uebersprungen: @electric-sql/pglite ist hier nicht installiert");
} else {
  const db = new PGlite();
  const q = { query: async (text, params) => { const r = await db.query(text, params ?? []); return { rows: r.rows, rowCount: r.affectedRows ?? r.rows.length }; } };
  /** Wie ein pg-Pool, aber auf dem eingebetteten Postgres (eine Verbindung). */
  const pgPool = { connect: async () => ({ query: q.query, release: () => undefined }), query: q.query };
  const zeilen = async (id) =>
    (await db.query(`SELECT "firstName", to_char("bestelltAm",'YYYY-MM-DD') AS am, to_char("bestelltSpaetestens",'YYYY-MM-DD') AS sp, "bestelltAmt" AS amt, rolle, "rollenCode" AS code FROM "ManagingDirector" WHERE "companyId" = $1 ORDER BY id`, [id])).rows.map((r) => [r.firstName, r.am, r.sp, r.amt, r.rolle, r.code]);
  // Tabellen wie in structured-content/prisma, ohne die Zusatzspalten.
  await db.exec(`
    CREATE TABLE "StructuredContent" ("companyId" TEXT PRIMARY KEY, name TEXT NOT NULL, "corporatePurpose" TEXT, "shareCapital" DECIMAL(10,2), "legalForm" TEXT NOT NULL DEFAULT '',
      street TEXT NOT NULL DEFAULT '', "houseNumber" TEXT NOT NULL DEFAULT '', "zipCode" TEXT NOT NULL DEFAULT '', city TEXT NOT NULL DEFAULT '', "foundingYear" INTEGER,
      "lastRegisterEntry" TIMESTAMP(3), "lastRegisterModification" TIMESTAMP(3),
      "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE "ManagingDirector" (id SERIAL PRIMARY KEY, "firstName" TEXT NOT NULL, "lastName" TEXT NOT NULL, "birthDay" TIMESTAMP(3), city TEXT,
      "companyId" TEXT NOT NULL REFERENCES "StructuredContent"("companyId") ON DELETE CASCADE,
      "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP);
    INSERT INTO "StructuredContent" ("companyId", name) VALUES ('A_HRB_1', 'Alt GmbH'), ('B_HRB_2', 'Neu GmbH'), ('C_HRB_3', 'Leer GmbH');
    INSERT INTO "ManagingDirector" ("firstName", "lastName", "birthDay", "companyId") VALUES
      ('Anton', 'Alt', '1950-02-02', 'A_HRB_1'), ('Nils', 'Neu', '1981-06-06', 'A_HRB_1'), ('Ohne', 'Treffer', NULL, 'A_HRB_1'),
      ('Erika', 'Beispiel', '1985-04-03', 'B_HRB_2');
  `);
  await pruefe("Leser laufen schon, bevor die Zusatzspalten angelegt sind", async () => {
    const karte = await K.ladeBestelldaten(["A_HRB_1"], q);
    assert.deepEqual(karte.get("A_HRB_1")[0], { vorname: "Anton", nachname: "Alt", geburtsdatum: "1950-02-02", bestelltAm: null, bestelltSpaetestens: null, bestelltAmt: null, rolle: null, rollenCode: null, rollenArt: null, rollenArtQuelle: null });
    const stand = await K.bestelldatumStandAusBestand(["A_HRB_1", "B_HRB_2"], q);
    assert.deepEqual([[...stand.vorhanden], [...stand.kuerzlichGelesen]], [[], []]);
    assert.deepEqual([...(await K.rolleFehltImBestand(["A_HRB_1", "B_HRB_2", "C_HRB_3"], q))].sort(), ["A_HRB_1", "B_HRB_2"]);
  });
  await pruefe("PM-2026-0117: Stammkapital ab 100 Mio. EUR passt nach der Erweiterung, Werte bleiben, zweiter Lauf harmlos", async () => {
    const setze = (id, v) => db.query(`UPDATE "StructuredContent" SET "shareCapital" = $2 WHERE "companyId" = $1`, [id, v]);
    const typ = async () => (await db.query(`SELECT numeric_precision AS p, numeric_scale AS s FROM information_schema.columns WHERE table_name = 'StructuredContent' AND column_name = 'shareCapital'`)).rows[0];
    await setze("A_HRB_1", "25564.59");
    await assert.rejects(setze("B_HRB_2", "150000000.00"), /overflow/);
    // Gelingt es nicht (Sperre), wirft es nicht und wird beim naechsten Mal erneut versucht.
    let gewarnt = 0;
    assert.equal(await P.ensureStammkapitalFeld({ query: async () => { throw new Error("canceling statement due to lock timeout"); } }, { warn: () => { gewarnt++; } }), false);
    assert.equal(gewarnt, 1);
    assert.equal(await P.ensureStammkapitalFeld(q), true);
    assert.equal(await P.ensureStammkapitalFeld({ query: async () => { throw new Error("kein zweiter Lauf"); } }), true);
    assert.deepEqual(await typ(), { p: 18, s: 2 });
    await setze("B_HRB_2", "150000000.00");
    assert.deepEqual((await db.query(`SELECT "shareCapital"::text AS k FROM "StructuredContent" WHERE "companyId" IN ('A_HRB_1','B_HRB_2') ORDER BY "companyId"`)).rows.map((r) => r.k), ["25564.59", "150000000.00"]);
  });
  // Die Schalter "Spalten schon angelegt" stehen nach den Attrappen oben auf wahr; hier muessen
  // die Anweisungen wirklich laufen. Deshalb dieselben Anweisungen, die oben aufgezeichnet wurden.
  for (const ddl of alleAnweisungen.filter((x) => /^(ALTER|DO)\b/.test(x))) await db.query(ddl);
  await pruefe("Nachtrag: Datum und Untergrenze, frueheres Datum bleibt, bestelltAm unberuehrt", async () => {
    assert.equal(await P.trageBestelldatumNach(q, { companyId: "A_HRB_1", managingDirectors: [
      { firstName: "Anton", lastName: "Alt", birthDay: "1950-02-02T00:00:00.000Z", bestelltSpaetestens: "2003-05-15" },
      { firstName: "Nils", lastName: "Neu", birthDay: "1981-06-06T00:00:00.000Z", bestelltAm: "2022-03-10" },
      { firstName: "Ohne", lastName: "Treffer", bestelltAm: null },
    ] }, log), 2);
    assert.deepEqual((await zeilen("A_HRB_1")).map((z) => z.slice(0, 3)), [["Anton", null, "2003-05-15"], ["Nils", "2022-03-10", null], ["Ohne", null, null]]);
    assert.equal(await P.trageBestelldatumNach(q, { companyId: "A_HRB_1", managingDirectors: [{ firstName: "Anton", lastName: "Alt", bestelltSpaetestens: "2010-01-01" }] }, log), 0);
    assert.equal(await P.trageBestelldatumNach(q, { companyId: "A_HRB_1", managingDirectors: [{ firstName: "Anton", lastName: "Alt", bestelltSpaetestens: "1999-12-31" }, { firstName: "Nils", lastName: "Neu", bestelltSpaetestens: "2020-01-01" }] }, log), 2);
    assert.deepEqual((await zeilen("A_HRB_1")).map((z) => z.slice(0, 3)), [["Anton", null, "1999-12-31"], ["Nils", "2022-03-10", "2020-01-01"], ["Ohne", null, null]]);
  });
  await pruefe("Merkhilfe: Verbuchungszeit der Datenbank, spaeterer Wert bleibt, altes Ereignis behaelt seinen Zeitpunkt", async () => {
    assert.equal(await P.merkeAbdruckGelesen(q, { companyId: "A_HRB_1", abdruckGelesenAm: new Date().toISOString() }), true);
    assert.equal(await P.merkeAbdruckGelesen(q, { companyId: "GIBT_HRB_0", abdruckGelesenAm: new Date().toISOString() }), false);
    const alt = new Date(Date.now() - 20 * 86_400_000).toISOString();
    assert.equal(await P.merkeAbdruckGelesen(q, { companyId: "A_HRB_1", abdruckGelesenAm: alt }), true);
    assert.equal(await P.merkeAbdruckGelesen(q, { companyId: "C_HRB_3", abdruckGelesenAm: alt }), true);
    const nach = (await db.query(`SELECT "companyId", "abdruckGelesenAm" >= NOW() - interval '1 minute' AS frisch, "abdruckGelesenAm" < NOW() - interval '19 days' AS alt FROM "StructuredContent" ORDER BY "companyId"`)).rows;
    assert.deepEqual(nach.map((r) => [r.companyId, r.frisch, r.alt]), [["A_HRB_1", true, false], ["B_HRB_2", null, null], ["C_HRB_3", false, true]]);
  });
  await pruefe("Stand fuer den Kurzabruf: kuerzlich gelesen sperrt, eine neue Person hebt die Sperre auf, ohne gelesenen Abdruck bleibt die Firma offen", async () => {
    let stand = await K.bestelldatumStandAusBestand(["A_HRB_1", "B_HRB_2", "C_HRB_3"], q);
    assert.deepEqual([[...stand.vorhanden], [...stand.kuerzlichGelesen]], [[], ["A_HRB_1"]]);
    await new Promise((r) => setTimeout(r, 30));
    await db.query(`INSERT INTO "ManagingDirector" ("firstName", "lastName", "companyId") VALUES ('Spaet', 'Dazu', 'A_HRB_1')`);
    stand = await K.bestelldatumStandAusBestand(["A_HRB_1", "B_HRB_2"], q);
    assert.deepEqual([[...stand.vorhanden], [...stand.kuerzlichGelesen]], [[], []]);
    await db.query(`UPDATE "ManagingDirector" SET "bestelltSpaetestens" = '2001-01-01' WHERE "companyId" = 'B_HRB_2' AND "firstName" = 'Erika'`);
    stand = await K.bestelldatumStandAusBestand(["A_HRB_1", "B_HRB_2"], q);
    assert.deepEqual([[...stand.vorhanden], [...stand.kuerzlichGelesen]], [["B_HRB_2"], []]);
  });

  // Schreiben des Stands von Anfang bis Ende (schreibeStructuredContent), auf einer eigenen Firma.
  const stammdaten = { companyId: "D_HRB_4", name: "Rollen GmbH", legalForm: "Gesellschaft mit beschränkter Haftung (GmbH)", street: "Weg", houseNumber: "1", zipCode: "32427", city: "Minden", foundingYear: 2020, corporatePurpose: "Handel", shareCapital: 25000, lastRegisterEntry: "2024-03-01", lastRegisterModification: null };
  const schreibe = (personen, wann) => still(() => P.schreibeStructuredContent(pgPool, { ...stammdaten, managingDirectors: personen }, new Date(wann), logger, { runId: `test:${wann}`, tenantId: null })).then((stand) => stand !== null);
  await pruefe("Schreiben des Stands: Rolle und Code werden gespeichert; doppelte Person traegt beide Rollen", async () => {
    assert.equal(await schreibe([
      { firstName: "Gerda", lastName: "Geschäft", birthDay: "1980-05-05T00:00:00.000Z", city: "Minden", rolle: "Geschäftsführer(in)", rollenCode: "086" },
      { firstName: "Paul", lastName: "Prokura", birthDay: null, city: null, rolle: "Prokurist(in)", rollenCode: "285", bestelltAm: "2022-03-10", bestelltAmt: "prokura" },
      // Dieselbe Person in zwei Beteiligungen des Auszugs.
      { firstName: "Zoe", lastName: "Zweifach", birthDay: null, city: null, rolle: "Prokurist(in)", rollenCode: "285" },
      { firstName: "Zoe", lastName: "Zweifach", birthDay: null, city: null, rolle: "Vorstand", rollenCode: "194" },
      { firstName: "Otto", lastName: "Ohne", birthDay: null, city: null, rolle: null, rollenCode: null },
    ], "2026-12-01T10:00:00Z"), true);
    assert.deepEqual(await zeilen("D_HRB_4"), [
      ["Gerda", null, null, null, "Geschäftsführer(in)", "086"],
      ["Paul", "2022-03-10", null, "prokura", "Prokurist(in)", "285"],
      ["Zoe", null, null, null, "Prokurist(in); Vorstand", "285"],
      ["Otto", null, null, null, null, null],
    ]);
    // Fehlendes Geburtsdatum bleibt leer (kein 1970-01-01).
    assert.equal((await db.query(`SELECT count(*)::int AS n FROM "ManagingDirector" WHERE "companyId" = 'D_HRB_4' AND "birthDay" IS NOT NULL`)).rows[0].n, 1);
  });
  await pruefe("Schreiben des Stands: ein Ergebnis ohne Rolle und ohne Abdruck (aelterer Producer) laesst Rolle, Datum und Amt stehen", async () => {
    assert.equal(await schreibe([
      { firstName: "Gerda", lastName: "Geschäft", birthDay: "1980-05-05T00:00:00.000Z", city: "Minden" },
      { firstName: "Paul", lastName: "Prokura", birthDay: null, city: null },
      { firstName: "Zoe", lastName: "Zweifach", birthDay: null, city: null },
      { firstName: "Otto", lastName: "Ohne", birthDay: null, city: null },
    ], "2026-12-02T10:00:00Z"), true);
    assert.deepEqual(await zeilen("D_HRB_4"), [
      ["Gerda", null, null, null, "Geschäftsführer(in)", "086"],
      ["Paul", "2022-03-10", null, "prokura", "Prokurist(in)", "285"],
      ["Zoe", null, null, null, "Prokurist(in); Vorstand", "285"],
      ["Otto", null, null, null, null, null],
    ]);
    // Ein aelteres Ergebnis (frueherer Zeitpunkt) schreibt nichts.
    assert.equal(await schreibe([{ firstName: "Fremd", lastName: "Person", birthDay: null, city: null }], "2026-11-01T10:00:00Z"), false);
    assert.equal((await zeilen("D_HRB_4")).length, 4);
  });
  await pruefe("Schreiben des Stands: Prokura-Datum wird nicht zum Organ-Datum, Untergrenze nur frueher, Datum aus dem Abdruck mit Amt", async () => {
    assert.equal(await schreibe([
      // Gerda: Abdruck liefert das Bestelldatum im Organ.
      { firstName: "Gerda", lastName: "Geschäft", birthDay: "1980-05-05T00:00:00.000Z", city: "Minden", rolle: "Geschäftsführer(in)", rollenCode: "086", bestelltAm: "2021-01-13", bestelltAmt: "organ" },
      // Paul ist jetzt Geschaeftsfuehrer; ein Abdruck fuer das neue Amt liegt noch nicht vor:
      // das Datum der Prokura darf nicht als sein Bestelldatum stehen bleiben.
      { firstName: "Paul", lastName: "Prokura", birthDay: null, city: null, rolle: "Geschäftsführer(in)", rollenCode: "086" },
      // Zoe (Prokuristin und Vorstand): ein Prokura-Datum bleibt draussen.
      { firstName: "Zoe", lastName: "Zweifach", birthDay: null, city: null, rolle: "Prokurist(in); Vorstand", rollenCode: "285", bestelltAm: "2019-02-02", bestelltAmt: "prokura" },
      // Otto: nur die Untergrenze, im Organ.
      { firstName: "Otto", lastName: "Ohne", birthDay: null, city: null, bestelltSpaetestens: "2010-01-01", bestelltAmt: "organ" },
    ], "2026-12-03T10:00:00Z"), true);
    assert.deepEqual(await zeilen("D_HRB_4"), [
      ["Gerda", "2021-01-13", null, "organ", "Geschäftsführer(in)", "086"],
      ["Paul", null, null, null, "Geschäftsführer(in)", "086"],
      ["Zoe", null, null, null, "Prokurist(in); Vorstand", "285"],
      ["Otto", null, "2010-01-01", "organ", null, null],
    ]);
    assert.equal(await schreibe([
      { firstName: "Gerda", lastName: "Geschäft", birthDay: "1980-05-05T00:00:00.000Z", city: "Minden" },
      { firstName: "Paul", lastName: "Prokura", birthDay: null, city: null, bestelltAm: "2024-06-20", bestelltAmt: "organ" },
      { firstName: "Zoe", lastName: "Zweifach", birthDay: null, city: null },
      { firstName: "Otto", lastName: "Ohne", birthDay: null, city: null, bestelltSpaetestens: "2012-01-01", bestelltAmt: "organ" },
    ], "2026-12-04T10:00:00Z"), true);
    assert.deepEqual(await zeilen("D_HRB_4"), [
      ["Gerda", "2021-01-13", null, "organ", "Geschäftsführer(in)", "086"],
      ["Paul", "2024-06-20", null, "organ", "Geschäftsführer(in)", "086"],
      ["Zoe", null, null, null, "Prokurist(in); Vorstand", "285"],
      ["Otto", null, "2010-01-01", "organ", null, null],
    ]);
  });
  await pruefe("ladeBestelldaten liest Rolle, Klasse mit Quelle und Amt je Person", async () => {
    const karte = await K.ladeBestelldaten(["D_HRB_4", "C_HRB_3", "D_HRB_4"], q);
    assert.deepEqual([...karte.keys()], ["D_HRB_4", "C_HRB_3"]);
    assert.deepEqual(karte.get("C_HRB_3"), []);
    assert.deepEqual(karte.get("D_HRB_4"), [
      { vorname: "Gerda", nachname: "Geschäft", geburtsdatum: "1980-05-05", bestelltAm: "2021-01-13", bestelltSpaetestens: null, bestelltAmt: "organ", rolle: "Geschäftsführer(in)", rollenCode: "086", rollenArt: "organ", rollenArtQuelle: "register" },
      { vorname: "Paul", nachname: "Prokura", geburtsdatum: null, bestelltAm: "2024-06-20", bestelltSpaetestens: null, bestelltAmt: "organ", rolle: "Geschäftsführer(in)", rollenCode: "086", rollenArt: "organ", rollenArtQuelle: "register" },
      { vorname: "Zoe", nachname: "Zweifach", geburtsdatum: null, bestelltAm: null, bestelltSpaetestens: null, bestelltAmt: null, rolle: "Prokurist(in); Vorstand", rollenCode: "285", rollenArt: "organ", rollenArtQuelle: "register" },
      { vorname: "Otto", nachname: "Ohne", geburtsdatum: null, bestelltAm: null, bestelltSpaetestens: "2010-01-01", bestelltAmt: "organ", rolle: null, rollenCode: null, rollenArt: "organ", rollenArtQuelle: "abdruck" },
    ]);
  });
  await pruefe("mitRolle: Stand ohne Rollen wird freigegeben, hoechstens einmal in 30 Tagen; Firmen mit einer Rolle oder ohne Personen nie", async () => {
    // A: niemand hat eine Rolle. B: niemand. C: keine Personen. D: Rollen vorhanden.
    assert.deepEqual([...(await K.rolleFehltImBestand(["A_HRB_1", "B_HRB_2", "C_HRB_3", "D_HRB_4"], q))].sort(), ["A_HRB_1", "B_HRB_2"]);
    const gateway = { aufrufe: [], query: async (t, p) => { gateway.aufrufe.push([t.replace(/\s+/g, " ").trim(), p]); return { rows: [], rowCount: 1 }; } };
    await K.standFuerRolleFreigeben(["A_HRB_1"], gateway, q);
    assert.equal(gateway.aufrufe.length, 1);
    assert.deepEqual(gateway.aufrufe[0][1], [["A_HRB_1"], ["structured-content"]]);
    // Gleich danach: A ist gesperrt, B noch offen.
    assert.deepEqual([...(await K.rolleFehltImBestand(["A_HRB_1", "B_HRB_2"], q))], ["B_HRB_2"]);
    // 29 Tage spaeter immer noch gesperrt, nach 31 Tagen wieder offen (ein aelterer Producer hat keine Rolle geliefert).
    await db.query(`UPDATE "StructuredContent" SET "rolleAngefordertAm" = NOW() - interval '29 days' WHERE "companyId" = 'A_HRB_1'`);
    assert.deepEqual([...(await K.rolleFehltImBestand(["A_HRB_1"], q))], []);
    await db.query(`UPDATE "StructuredContent" SET "rolleAngefordertAm" = NOW() - interval '31 days' WHERE "companyId" = 'A_HRB_1'`);
    assert.deepEqual([...(await K.rolleFehltImBestand(["A_HRB_1"], q))], ["A_HRB_1"]);
    // Sobald eine Person eine Rolle hat, wird nichts mehr freigegeben.
    await db.query(`UPDATE "ManagingDirector" SET rolle = 'Geschäftsführer(in)' WHERE "companyId" = 'A_HRB_1' AND "firstName" = 'Anton'`);
    assert.deepEqual([...(await K.rolleFehltImBestand(["A_HRB_1"], q))], []);
  });
  await db.close();
}

console.log(fehler ? `\n${fehler} Fehler.` : "\nAlles gruen.");
process.exit(fehler ? 1 : 0);
