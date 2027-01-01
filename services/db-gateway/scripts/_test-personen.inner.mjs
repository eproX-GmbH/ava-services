// Personen, Beteiligungen und Entscheider (Umsetzungskatalog 2026-12-13, B10 und B11), ohne
// Datenbank und Netz:
//   lib/personen-regel.ts                 eine Namensregel fuer Buying Center, Meldungen, Kontaktstrecke;
//                                         Platzhalter-Geburtsdatum; Spiegel der Registerrollen
//   lib/gesellschafter-anteil.ts          Quote aus Nennbetrag und Stammkapital
//   lib/kontaktstrecke/mittelbar.ts       Beteiligung ueber eine Holding, Quoten durchgerechnet
//   lib/kontaktstrecke/felder-lader.ts    dieselbe Kette in den Feldern einer Person
//   lib/entscheider.ts                    Register, Liste und Kontakt je Person als ein Ergebnis
//   lib/persist-bus.ts                    Registerstufe bleibt offen, bis die Liste da ist
// Festgehaltene Regeln:
//   * Titel werden nur als ganze Woerter entfernt ("Markus" bleibt Markus).
//   * Ohne Geburtsdatum gilt ein Zweitname nur, wenn ERSTER Vorname und Nachname gleich sind.
//   * 1970-01-01 ist kein Geburtsdatum. Prokuristen sind keine Geschaeftsfuehrer.
//   * Eine Quote wird nur gerechnet, nie geschaetzt; "nicht entscheidbar" bleibt null mit Grund.
import assert from "node:assert/strict";
for (const k of ["DATABASE_URL", "UPSTREAM_MASTER_DATA_URL", "UPSTREAM_COMPANY_PROFILE_URL", "UPSTREAM_COMPANY_CONTACT_URL", "UPSTREAM_COMPANY_PUBLICATION_URL", "UPSTREAM_WEBSITE_URL", "UPSTREAM_STRUCTURED_CONTENT_URL", "EVENT_BUS_URL", "JWKS_URI"]) process.env[k] = "http://127.0.0.1:9/test";
process.env.INTERNAL_HMAC_SECRET = "test-geheimnis";
const R = await import("../src/lib/personen-regel.ts");
const A = await import("../src/lib/gesellschafter-anteil.ts");
const M = await import("../src/lib/kontaktstrecke/mittelbar.ts");
const E = await import("../src/lib/entscheider.ts");
const F = await import("../src/lib/kontaktstrecke/felder-lader.ts");
const BC = await import("../src/lib/buying-center-vorschlag.ts");

let fehler = 0;
const pruefe = async (name, fn) => { try { await fn(); console.log(`  ok   ${name}`); } catch (e) { fehler++; console.log(`  FEHL ${name}\n       ${e.stack ?? e.message}`); } };

console.log("Personen-Regel: Namen");
await pruefe("Titel nur als ganzes Wort: Markus, Ingrid, Maria, Bastian bleiben erhalten", () => {
  assert.deepEqual(R.namensTeileGeordnet("Markus Hemmen"), ["markus", "hemmen"]);
  assert.deepEqual(R.namensTeileGeordnet("Ingrid Meyering"), ["ingrid", "meyering"]);
  assert.deepEqual(R.namensTeileGeordnet("Dr.-Ing. Bastian Ingwersen"), ["bastian", "ingwersen"]);
  assert.deepEqual(R.namensTeileGeordnet("Dipl.-Kfm. Hans Müller, MBA"), ["hans", "muller"]);
});
await pruefe("frueherer Fehler: Maria Hemmen ist nicht Ria Hemmen, Malina nicht Lina", () => {
  assert.ok(!R.gleicherName("Maria Hemmen", "Ria Hemmen"));
  assert.ok(!R.gleicherName("Malina Schmidt", "Lina Schmidt"));
  assert.ok(R.gleicherName("Ma Bao", "Bao Ma"));
});
await pruefe("Umlaut-Schreibweisen, Titel, Reihenfolge, Komma", () => {
  assert.ok(R.gleicherName("Dr. Jörg Müller", "Joerg Mueller"));
  assert.ok(R.gleicherName("Jörg Müller", "Jorg Muller"));
  assert.ok(R.gleicherName("Hemmen, Markus", "Markus Hemmen"));
  assert.ok(R.gleicherName("Rafflenbeul Joyce", "Joyce Rafflenbeul"));
});
await pruefe("Zweitname: erster Vorname und Nachname muessen passen (Vater und Sohn bleiben getrennt)", () => {
  assert.ok(R.gleicherName("Markus Heinrich Hemmen", "Markus Hemmen"));
  assert.ok(!R.gleicherName("Markus Heinrich Hemmen", "Heinrich Hemmen"));
  assert.ok(!R.gleicherName("Meier", "Anna Meier"));
  assert.ok(!R.gleicherName("Erina B.", "Erina Buck"));
});
await pruefe("Buying Center benutzt dieselbe Regel", () => {
  assert.equal(BC.gleicherName, R.gleicherName);
  assert.equal(BC.falteName("Dr. Markus Hemmen"), "markus hemmen");
});
await pruefe("Geburtsdatum: Platzhalter und Unsinn sind unbekannt", () => {
  assert.equal(R.geburtsdatumOderNull("1970-01-01"), null);
  assert.equal(R.geburtsdatumOderNull("1970-01-01T00:00:00.000Z"), null);
  assert.equal(R.geburtsdatumOderNull("1968-08-05T00:00:00.000Z"), "1968-08-05");
  assert.equal(R.geburtsdatumOderNull(new Date(1968, 7, 5)), "1968-08-05");
  assert.equal(R.geburtsdatumOderNull("1850-01-01"), null);
  assert.equal(R.geburtsdatumOderNull(null), null);
  assert.equal(R.geburtsjahrOderNull("1970-01-01"), null);
  assert.equal(R.geburtsjahrOderNull(1967), 1967);
});
await pruefe("personenVergleich: Geburtsdatum entscheidet, ohne Datum nur moeglich", () => {
  const reg = { teile: R.namensTeile("Markus Heinrich", "Hemmen"), geburtsdatum: "1968-08-05", hauptNach: "hemmen" };
  assert.equal(R.personenVergleich(reg, { teile: R.namensTeile("Markus Hemmen"), geburtsdatum: "1968-08-05" }), "sicher");
  assert.equal(R.personenVergleich(reg, { teile: R.namensTeile("Markus Hemmen"), geburtsdatum: "1945-02-01" }), "nein");
  assert.equal(R.personenVergleich(reg, { teile: R.namensTeile("Markus Hemmen"), geburtsdatum: null }), "moeglich");
  assert.equal(R.personenVergleich(reg, { teile: R.namensTeile("Stefan Hemmen"), geburtsdatum: "1968-08-05" }), "nein");
});

await pruefe("PM-2026-0112: Schreibvarianten eines Vornamens sind derselbe Name, aehnliche Vornamen nicht", () => {
  for (const [a, b] of [["Günter", "Günther"], ["Stefan", "Stephan"], ["Klaus", "Claus"], ["Matthias", "Mathias"], ["Walter", "Walther"], ["Philipp", "Phillip"], ["Detlef", "Detlev"], ["Sylvia", "Silvia"], ["Markus", "Marcus"], ["Sarah", "Sara"], ["Torsten", "Thorsten"], ["Ralf", "Ralph"]]) {
    assert.ok(R.gleicherName(`${a} Zimmer`, `${b} Zimmer`), `${a}/${b}`);
  }
  for (const [a, b] of [["Jan", "Jana"], ["Lena", "Lina"], ["René", "Renée"], ["Michele", "Michelle"], ["Daniele", "Danielle"], ["Erik", "Erich"], ["Mario", "Maria"], ["Gabriel", "Gabriele"], ["Noah", "Noa"], ["Christian", "Christina"], ["Hans", "Johannes"]]) {
    assert.ok(!R.gleicherName(`${a} Zimmer`, `${b} Zimmer`), `${a}/${b}`);
  }
  assert.ok(!R.gleicherName("Karl Meyer", "Karl Meier"), "Nachnamen bleiben genau");
  assert.ok(!R.gleicherName("Anna Walther", "Anna Walter"));
});
await pruefe("PM-2026-0112, Zimmer Group: Register Günter, Liste Günther Stephan, gleiches Geburtsdatum", () => {
  const reg = { teile: R.namensTeile("Günter", "Zimmer"), geburtsdatum: "1957-12-26", hauptNach: "zimmer" };
  const liste = (vor, geburtsdatum) => ({ teile: R.namensTeile(vor, "Zimmer"), geburtsdatum });
  assert.equal(R.personenVergleich(reg, liste("Günther Stephan", "1957-12-26")), "sicher");
  assert.equal(R.personenWiderspruch(reg, liste("Günther Stephan", "1957-12-26")), null);
  assert.equal(R.personenVergleich(reg, liste("Günther Stephan", "1931-02-03")), "nein");
  assert.equal(R.personenVergleich(reg, liste("Günther", null)), "moeglich");
  assert.equal(R.personenVergleich(reg, liste("Martin Johannes", "1957-12-26")), "nein");
  // Nachnamen bleiben eine offene Frage, kein Treffer.
  const meyer = { teile: R.namensTeile("Karl", "Meyer"), geburtsdatum: "1957-12-26", hauptNach: "meyer" };
  assert.equal(R.personenVergleich(meyer, { teile: R.namensTeile("Karl", "Meier"), geburtsdatum: "1957-12-26" }), "nein");
});

console.log("Spiegel der Registerrollen nach master-data");
await pruefe("Prokuristen getrennt, Platzhalter-Datum unbekannt, Gericht keine Person", () => {
  const r = R.registerRollenFuerSpiegel("X_HRB_1", [
    { firstName: "Derk", lastName: "Weber", birthDay: "1970-01-01T00:00:00.000Z", city: "Osnabrück", rolle: "Geschäftsführer" },
    { firstName: "Tanja", lastName: "Plöger", birthDay: "1966-06-20", city: "Dörentrup", rolle: "Prokurist(in)" },
    { firstName: "", lastName: "Amtsgericht Hamburg", birthDay: null, rolle: null },
  ]);
  assert.deepEqual(r.personen[0], { vorname: "Derk", nachname: "Weber", geburtsdatum: null, wohnort: "Osnabrück", rolle: "GESCHAEFTSFUEHRER" });
  assert.deepEqual(r.personen.slice(1).map((p) => [p.nachname, p.rolle, p.geburtsdatum]), [["Plöger", "PROKURIST", "1966-06-20"]]);
  assert.equal(r.rollenBekannt, true);
});
await pruefe("ohne Rolle im Abruf: nie Geschaeftsfuehrer, sondern Rolle nicht bekannt (PM-2027-0132)", () => {
  const r = R.registerRollenFuerSpiegel("X_HRB_1", [{ firstName: "A", lastName: "B", birthDay: "1960-03-04" }, { firstName: "C", lastName: "D" }]);
  assert.deepEqual(r.personen.map((p) => p.rolle), ["REGISTERPERSON", "REGISTERPERSON"]);
  assert.equal(r.rollenBekannt, false);
});
await pruefe("Amt aus dem chronologischen Abdruck gilt, wenn der Abruf keine Rolle nennt", () => {
  const r = R.registerRollenFuerSpiegel("X_HRB_1", [
    { firstName: "A", lastName: "Alt", rolle: null, bestelltAmt: "organ" },
    { firstName: "B", lastName: "Alt", rolle: null, bestelltAmt: "prokura" },
    { firstName: "C", lastName: "Rolle", rolle: "Geschäftsführer(in)", bestelltAmt: "prokura" },
    { firstName: "D", lastName: "Sonst", rolle: "Empfangsberechtigte Person" },
  ]);
  assert.deepEqual(r.personen.map((p) => p.rolle), ["GESCHAEFTSFUEHRER", "PROKURIST", "GESCHAEFTSFUEHRER"]);
  assert.equal(r.rollenBekannt, true);
});
await pruefe("Companies House liefert nur Directors: ohne Rolle trotzdem Leitung", () => {
  assert.deepEqual(R.registerRollenFuerSpiegel("UK_12345678", [{ firstName: "A", lastName: "B" }]).personen.map((p) => p.rolle), ["GESCHAEFTSFUEHRER"]);
});

console.log("Quote aus Nennbetrag und Stammkapital");
await pruefe("NEUERO: drei Nennbetraege ohne Prozent ergeben 67,69 / 2,98 / 29,33", () => {
  const u = A.antwortMitAnteilen({
    stand: { ergebnis: "LISTE" },
    gesellschafter: [
      { personName: "Heinz Hemmen", nennbetragEur: 363500, prozent: null },
      { personName: "Stefan Hemmen", nennbetragEur: 16000, prozent: null },
      { personName: "Markus Hemmen", nennbetragEur: 157500, prozent: null },
    ],
  });
  assert.deepEqual(u.gesellschafter.map((g) => g.prozent), [67.69, 2.98, 29.33]);
  assert.ok(u.gesellschafter.every((g) => g.prozentGerechnet === true));
});
await pruefe("vorhandene Quote bleibt, unvollstaendige Nennbetraege rechnen nichts, Stammkapital des Stands hilft", () => {
  const z = [{ nennbetragEur: null, prozent: 50 }, { nennbetragEur: 12500, prozent: null }];
  assert.deepEqual(A.zeilenMitAnteil(z).map((g) => g.prozent), [50, null]);
  assert.deepEqual(A.zeilenMitAnteil(z, 25000).map((g) => [g.prozent, g.prozentGerechnet ?? false]), [[50, false], [50, true]]);
  assert.equal(A.anteilBasis([{ nennbetragEur: 100 }, { nennbetragEur: null }]), null);
});
await pruefe("verworfene oder fehlende Liste bleibt unangetastet", () => {
  const u = { stand: { ergebnis: "FEHLER" }, gesellschafter: [{ nennbetragEur: 100, prozent: null }] };
  assert.equal(A.antwortMitAnteilen(u), u);
  const leer = { stand: null, gesellschafter: [] };
  assert.equal(A.antwortMitAnteilen(leer), leer);
});

console.log("Mittelbare Beteiligung ueber eine Holding");
const kette = (listen, staende, istPerson) =>
  M.mittelbareBeteiligung({ companyId: "ZIEL", zeilenVon: (id) => listen[id] ?? [], standVon: (id) => staende[id], istPerson });
const PERSON = (personId, extra = {}) => ({ typ: "PERSON", personId, personName: personId, ...extra });
const FIRMA = (id, extra = {}) => ({ typ: "FIRMA", gesellschafterCompanyId: id, gesellschafterFirmaText: `${id} GmbH`, ...extra });
const IST = (id) => (z) => (z.personId === id ? "sicher" : "nein");
const L = { ergebnis: "LISTE" };
await pruefe("Holding haelt 100 %, Person haelt 60 % der Holding: mittelbar 60 %", () => {
  const r = kette({ ZIEL: [FIRMA("H1", { prozent: 100 })], H1: [PERSON("p1", { prozent: 60 }), PERSON("p2", { prozent: 40 })] }, { ZIEL: L, H1: L }, IST("p1"));
  assert.deepEqual(r, { beteiligt: true, anteilProzent: 60, ueber: ["H1 GmbH"], offen: [], offenFirmen: [], moeglich: false });
});
await pruefe("zwei Ebenen, Quoten multipliziert; Nennbetraege statt Prozent", () => {
  const r = kette(
    { ZIEL: [FIRMA("H1", { nennbetragEur: 20000 }), PERSON("px", { nennbetragEur: 5000 })], H1: [FIRMA("H2", { prozent: 50 }), PERSON("py", { prozent: 50 })], H2: [PERSON("p1", { prozent: 100 })] },
    { ZIEL: L, H1: L, H2: L },
    IST("p1"),
  );
  assert.equal(r.beteiligt, true);
  assert.equal(r.anteilProzent, 40); // 80 % x 50 % x 100 %
  assert.deepEqual(r.ueber, ["H1 GmbH"]);
});
await pruefe("Liste der Holding fehlt: nicht entscheidbar, Holding als offen genannt", () => {
  const zeile = (id) => ({ typ: "FIRMA", gesellschafterCompanyId: id, gesellschafterFirmaText: "H1 GmbH", prozent: 100 });
  const r = kette({ ZIEL: [zeile("MUSTER_HRB_1")] }, { ZIEL: L }, IST("p1"));
  // B16: Die Holding ist einer Registerfirma (HRB) zugeordnet und nie gelesen, also nachholbar.
  assert.deepEqual(r, { beteiligt: null, anteilProzent: null, ueber: [], offen: ["H1 GmbH"], offenFirmen: [{ companyId: "MUSTER_HRB_1", name: "H1 GmbH" }], moeglich: false });
  // Eine KG (HRA) hat keine Gesellschafterliste im Registerordner: offen, aber nicht nachholbar.
  const kg = kette({ ZIEL: [zeile("MUSTER_HRA_1")] }, { ZIEL: L }, IST("p1"));
  assert.deepEqual(kg, { beteiligt: null, anteilProzent: null, ueber: [], offen: ["H1 GmbH"], offenFirmen: [], moeglich: false });
});
await pruefe("Firmen-Gesellschafter ohne Registerzuordnung: nicht entscheidbar", () => {
  const r = kette({ ZIEL: [{ typ: "FIRMA", gesellschafterCompanyId: null, gesellschafterFirmaText: "Müller Holding GmbH" }] }, { ZIEL: L }, IST("p1"));
  assert.equal(r.beteiligt, null);
  assert.deepEqual(r.offen, ["Müller Holding GmbH"]);
});
await pruefe("alle Ketten gelesen, Person nirgends: nicht beteiligt", () => {
  const r = kette({ ZIEL: [FIRMA("H1", { prozent: 100 })], H1: [PERSON("p2", { prozent: 100 })] }, { ZIEL: L, H1: L }, IST("p1"));
  assert.deepEqual(r, { beteiligt: false, anteilProzent: 0, ueber: [], offen: [], offenFirmen: [], moeglich: false });
});
await pruefe("nur der Name passt (kein Geburtsdatum): nicht entscheidbar", () => {
  const r = kette({ ZIEL: [FIRMA("H1", { prozent: 100 })], H1: [PERSON("p9", { prozent: 100 })] }, { ZIEL: L, H1: L }, () => "moeglich");
  assert.equal(r.beteiligt, null);
  assert.equal(r.moeglich, true);
});
await pruefe("Ringbeteiligung endet, vierte Ebene wird nicht mehr verfolgt", () => {
  const ring = kette({ ZIEL: [FIRMA("H1", { prozent: 100 })], H1: [FIRMA("ZIEL", { prozent: 10 }), PERSON("p1", { prozent: 90 })] }, { ZIEL: L, H1: L }, IST("p1"));
  assert.equal(ring.beteiligt, true);
  assert.equal(ring.anteilProzent, 90);
  const tief = kette(
    { ZIEL: [FIRMA("H1", { prozent: 100 })], H1: [FIRMA("H2", { prozent: 100 })], H2: [FIRMA("H3", { prozent: 100 })], H3: [FIRMA("H4", { prozent: 100 })], H4: [PERSON("p1", { prozent: 100 })] },
    { ZIEL: L, H1: L, H2: L, H3: L, H4: L },
    IST("p1"),
  );
  assert.equal(tief.beteiligt, null);
  assert.deepEqual(tief.offen, ["H4 GmbH"]);
});
await pruefe("unmittelbare Zeilen der Zielfirma zaehlen hier nicht", () => {
  const r = kette({ ZIEL: [PERSON("p1", { prozent: 100 })] }, { ZIEL: L }, IST("p1"));
  assert.equal(r.beteiligt, false);
});

console.log("Felder einer Person: Geschaeftsfuehrer haelt ueber seine Holding");
const ZIEL = "LEMGO_HRB_1";
const HOLD = "LEMGO_HRB_2";
const roh = (extra = {}) => ({
  stamm: [{ companyId: ZIEL, name: "Hemmen Maschinenbau GmbH", registerType: "HRB", registerNumber: "1", country: "DE", registerStatus: "ACTIVE" }],
  register: [{ companyId: ZIEL, legalForm: "Gesellschaft mit beschränkter Haftung (GmbH)", shareCapital: "25000", updatedAt: "2026-12-01T10:00:00Z" }],
  personen: [
    { companyId: ZIEL, firstName: "Markus Heinrich", lastName: "Hemmen", birthDay: "1968-08-05", rolle: "Geschäftsführer" },
    { companyId: ZIEL, firstName: "Ingrid", lastName: "Meyering", birthDay: "1971-05-25", rolle: "Geschäftsführer" },
  ],
  rollen: [],
  listenStand: [{ companyId: ZIEL, ergebnis: "LISTE", listeDatum: "2024-05-03", geprueftAt: "2026-12-01T10:05:00Z" }],
  beteiligungen: [{ companyId: ZIEL, typ: "FIRMA", gesellschafterCompanyId: HOLD, gesellschafterFirmaText: "Hemmen Holding GmbH", nennbetragEur: "25000", prozent: null }],
  funktionen: {},
  ...extra,
});
const felderVon = (r) => F.bildeFirmenDaten([ZIEL], r, { bisStufe: 2, heute: "2026-12-13" }).get(ZIEL);
await pruefe("Liste der Holding gelesen: mittelbar beteiligt mit 100 %, unmittelbar nicht", () => {
  const d = felderVon(roh({
    kettenStand: [{ companyId: HOLD, ergebnis: "LISTE", listeDatum: "2023-01-10" }],
    kettenBeteiligungen: [{ companyId: HOLD, typ: "PERSON", personName: "Markus Hemmen", geburtsdatum: "1968-08-05", nennbetragEur: "25000", prozent: null }],
  }));
  const m = d.personen.find((p) => p.name.includes("Hemmen")).werte;
  assert.equal(m["person.istGesellschafter"].wert, false);
  assert.equal(m["person.mittelbarBeteiligt"].wert, true);
  assert.equal(m["person.anteilMittelbarProzent"].wert, 100);
  assert.equal(m["person.beteiligt"].wert, true);
  assert.equal(m["person.anteilGesamtProzent"].wert, 100);
  assert.match(m["person.mittelbarBeteiligt"].hinweis, /Hemmen Holding GmbH/);
  const i = d.personen.find((p) => p.name.includes("Meyering")).werte;
  assert.equal(i["person.mittelbarBeteiligt"].wert, false);
  assert.equal(i["person.beteiligt"].wert, false);
  const e = E.entscheiderAus(d);
  assert.equal(e.personen.find((p) => p.name.includes("Hemmen")).geschaeftsfuehrenderGesellschafter, true);
  assert.equal(e.personen.find((p) => p.name.includes("Meyering")).geschaeftsfuehrenderGesellschafter, false);
  assert.equal(e.stand.gesellschafterliste, "da");
});
await pruefe("Liste der Holding noch nicht gelesen: nicht entscheidbar mit Grund, nie 'nicht beteiligt'", () => {
  const d = felderVon(roh());
  const m = d.personen.find((p) => p.name.includes("Hemmen")).werte;
  assert.equal(m["person.istGesellschafter"].wert, false);
  assert.equal(m["person.mittelbarBeteiligt"].wert, null);
  assert.equal(m["person.beteiligt"].wert, null);
  assert.match(m["person.beteiligt"].hinweis, /Hemmen Holding GmbH/);
  assert.equal(E.entscheiderAus(d).personen.find((p) => p.name.includes("Hemmen")).geschaeftsfuehrenderGesellschafter, null);
});
await pruefe("unmittelbar und mittelbar zugleich: Gesamtquote addiert", () => {
  const d = felderVon(roh({
    beteiligungen: [
      { companyId: ZIEL, typ: "FIRMA", gesellschafterCompanyId: HOLD, gesellschafterFirmaText: "Hemmen Holding GmbH", nennbetragEur: "15000", prozent: null },
      { companyId: ZIEL, typ: "PERSON", personName: "Markus Heinrich Hemmen", geburtsdatum: "1968-08-05", nennbetragEur: "10000", prozent: null },
    ],
    kettenStand: [{ companyId: HOLD, ergebnis: "LISTE", listeDatum: "2023-01-10" }],
    kettenBeteiligungen: [{ companyId: HOLD, typ: "PERSON", personName: "Markus Hemmen", geburtsdatum: "1968-08-05", prozent: "50" }, { companyId: HOLD, typ: "PERSON", personName: "Stefan Hemmen", geburtsdatum: "1967-01-02", prozent: "50" }],
  }));
  const m = d.personen.find((p) => p.name.includes("Hemmen")).werte;
  assert.equal(m["person.istGesellschafter"].wert, true);
  assert.equal(m["person.anteilProzent"].wert, 40);
  assert.equal(m["person.anteilMittelbarProzent"].wert, 30);
  assert.equal(m["person.anteilGesamtProzent"].wert, 70);
});

console.log("Gesellschafter seit: eine Berechnung ueber alle gelesenen Listen");
{
  const S = await import("../src/lib/gesellschafter-seit.ts");
  const z = (listeDatum, f) => ({ companyId: "X", listeDatum, typ: "PERSON", ...f });
  const max = { personId: "p1", vorname: "Max", nachname: "Muster", personName: "Max Muster", geburtsdatum: "1970-05-05" };
  await pruefe("Quotenaenderung setzt nicht zurueck, Wiedereintritt zaehlt neu, Firmen ueber Kennung oder Namen", () => {
    const verlauf = [z("2024-01-01", { ...max, prozent: "40" }), z("2020-01-01", { ...max, prozent: "80" }), z("2016-01-01", { personId: "p2", vorname: "Eva", nachname: "Fremd", personName: "Eva Fremd", geburtsdatum: "1965-01-01" }), z("2010-01-01", max),
      z("2024-01-01", { typ: "FIRMA", gesellschafterCompanyId: "A_HRB_1", gesellschafterFirmaText: "Alt GmbH" }), z("2020-01-01", { typ: "FIRMA", gesellschafterCompanyId: "A_HRB_1", gesellschafterFirmaText: "Früher anders GmbH" })];
    assert.deepEqual(S.seitJeZeile([verlauf[0], verlauf[4]], verlauf, "2024-01-01").map((x) => x.datum), ["2020-01-01", "2020-01-01"]);
    assert.ok(S.seitJeZeile([verlauf[0]], verlauf, "2024-01-01")[0].mindestens);
  });
  await pruefe("gleicher Name ohne Geburtsdatum (Vater?) verlaengert nicht; Tippfehler bei gleichem Geburtsdatum schon", () => {
    const verlauf = [z("2024-01-01", max), z("2015-01-01", { personName: "Max Mustre", geburtsdatum: "1970-05-05" }), z("2009-01-01", { personName: "Max Muster" })];
    assert.equal(S.seitJeZeile([verlauf[0]], verlauf, "2024-01-01")[0].datum, "2015-01-01");
  });
  await pruefe("Listen nach der gueltigen zaehlen nicht; ohne gueltige Liste kein Wert", () => {
    const verlauf = [z("2025-01-01", max), z("2024-01-01", max)];
    assert.equal(S.gesellschafterSeit(() => true, verlauf, "2024-01-01").datum, "2024-01-01");
    assert.equal(S.gesellschafterSeit(() => true, verlauf, null), null);
  });
  await pruefe("Antwort der Verflechtungen: seit je Zeile und die gelesenen Listen", () => {
    const verlauf = [z("2024-01-01", max), z("2018-01-01", max)];
    const a = S.antwortMitSeit({ stand: { ergebnis: "LISTE", listeDatum: "2024-01-01" }, gesellschafter: [{ typ: "PERSON", personId: "p1", personName: "Max Muster", geburtsjahr: 1970 }, { typ: "PERSON", personId: null, personName: "Neu Hier" }] }, verlauf);
    assert.equal(a.gesellschafter[0].seit.datum, "2018-01-01");
    assert.equal(a.gesellschafter[1].seit, null);
    assert.deepEqual(a.gelesenListen, ["2024-01-01", "2018-01-01"]);
    assert.deepEqual(S.antwortMitSeit({ stand: { ergebnis: "KEINE", listeDatum: null }, gesellschafter: [] }, []).gelesenListen, []);
    assert.equal("ehemaligeGesellschafter" in a, false, "niemand ausgeschieden: kein Feld");
  });
  await pruefe("Ehemalige: eigenes Feld, zuletzt Ausgeschiedene zuerst, nie unter den Gesellschaftern", () => {
    const p = (listeDatum, personId, personName, geburtsdatum, mehr = {}) => ({ companyId: "X_HRB_1", listeDatum, typ: "PERSON", personId, personName, geburtsdatum, ...mehr });
    const f = (listeDatum, text, id, mehr = {}) => ({ companyId: "X_HRB_1", listeDatum, typ: "FIRMA", gesellschafterFirmaText: text, gesellschafterCompanyId: id, ...mehr });
    const verlauf = [
      p("2024-01-01", "p1", "Max Muster", "1970-05-05", { nennbetragEur: "25000" }),
      p("2018-01-01", "p1", "Max Muster", "1970-05-05", { nennbetragEur: "10000" }), p("2018-01-01", "p2", "Eva Weg", "1960-01-01", { nennbetragEur: "15000" }),
      p("2010-01-01", "p2", "Eva Weg", "1960-01-01", { prozent: "60" }), f("2010-01-01", "Alte Holding GmbH", "ALT_HRB_2", { prozent: "40" }),
    ];
    const antwort = S.antwortMitSeit({ stand: { ergebnis: "LISTE", listeDatum: "2024-01-01" }, gesellschafter: [{ typ: "PERSON", personId: "p1", personName: "Max Muster", geburtsjahr: 1970 }] }, verlauf);
    assert.deepEqual(antwort.ehemaligeGesellschafter, [
      { typ: "PERSON", name: "Eva Weg", personId: "p2", companyId: null, zuletztInListeVom: "2018-01-01", nichtMehrInListeVom: "2024-01-01", damalsProzent: 60 },
      { typ: "FIRMA", name: "Alte Holding GmbH", personId: null, companyId: "ALT_HRB_2", zuletztInListeVom: "2010-01-01", nichtMehrInListeVom: "2018-01-01", damalsProzent: 40 },
    ]);
    assert.deepEqual(antwort.gesellschafter.map((x) => x.personName), ["Max Muster"]);
    assert.equal(antwort.gesellschafter[0].seit.datum, "2018-01-01");
    // Wer wiederkommt, ist heute dabei. Ohne gueltige Liste im Verlauf keine Aussage.
    assert.deepEqual(S.ehemaligeGesellschafter([p("2024-01-01", "p2", "Eva Weg", "1960-01-01"), p("2018-01-01", "p1", "Max Muster", "1970-05-05"), p("2010-01-01", "p2", "Eva Weg", "1960-01-01")], "2024-01-01").map((x) => x.name), ["Max Muster"]);
    assert.deepEqual(S.ehemaligeGesellschafter(verlauf, "2025-01-01"), []);
  });
  await pruefe("Ehemalige: im Zweifel (ohne Geburtsdatum, andere Schreibweise) gilt jemand als noch dabei, der Vater nicht", () => {
    const p = (listeDatum, personName, geburtsdatum) => ({ companyId: "X_HRB_1", listeDatum, typ: "PERSON", personId: null, personName, geburtsdatum });
    const wer = (alt) => S.ehemaligeGesellschafter([p("2024-01-01", "Lars Wellendiek", "1975-03-03"), alt], "2024-01-01").map((x) => x.name);
    assert.deepEqual(wer(p("2018-01-01", "Lars Wellendiek", null)), []);
    assert.deepEqual(wer(p("2018-01-01", "Lars Wellerdiek", "1975-03-03")), []);
    assert.deepEqual(wer(p("2018-01-01", "Lars Wellendiek", "1942-08-01")), ["Lars Wellendiek"]);
  });
}

console.log("Entscheider: Hinweise zur Firma");
await pruefe("Kontakte nicht verarbeitet und Profil fehlt: beides steht als Hinweis da", () => {
  const e = E.entscheiderAus({
    companyId: ZIEL,
    name: "Hemmen Maschinenbau GmbH",
    werte: {},
    stand: { 0: "da", 1: "da", 2: "da", 3: "fehlt", 4: "fehlt" },
    personen: [{ name: "Markus Hemmen", werte: { "person.istOrgan": { wert: true }, "person.beteiligt": { wert: true }, "kontakt.linkedin": { wert: false, hinweis: "Die Person steht nicht in den Kontaktdaten der Firma." } } }],
  });
  assert.equal(e.personen[0].geschaeftsfuehrenderGesellschafter, true);
  assert.equal(e.personen[0].linkedin, null);
  assert.equal(e.personen[0].linkedinVorhanden, false);
  assert.ok(e.hinweise.some((h) => /Kontakte der Firma sind noch nicht verarbeitet/.test(h)));
  assert.ok(e.hinweise.some((h) => /Ohne LinkedIn-Profil.*Markus Hemmen/.test(h)));
});
await pruefe("PM-2026-0080: abweichende Schreibweise ist weder GGF noch sicheres Nein, die Firma nennt den Pruefhinweis", () => {
  const abweichung = { was: "schreibweise", registerName: "Lars Wellerdiek", listenName: "Lars Wellendiek", anteilProzent: 50, ueberFirma: null };
  const e = E.entscheiderAus({ companyId: ZIEL, name: "X", werte: {}, stand: { 0: "da", 1: "da", 2: "da", 3: "da", 4: "da" }, personen: [{ name: "Lars Wellerdiek", abweichung, seit: { geschaeftsfuehrer: { datum: "2015-01-01", mindestens: false }, gesellschafter: null }, werte: { "person.istOrgan": { wert: true }, "person.beteiligt": { wert: null }, "person.alter": { wert: 55 } } }] });
  assert.equal(e.personen[0].geschaeftsfuehrenderGesellschafter, null);
  assert.deepEqual(e.personen[0].abweichung, abweichung);
  assert.equal(e.personen[0].alter, 55);
  assert.equal(e.personen[0].geschaeftsfuehrerSeit.datum, "2015-01-01");
  assert.ok(e.hinweise.some((h) => /Bitte prüfen: Lars Wellerdiek .* Lars Wellendiek/.test(h)));
});
await pruefe("Profil aus den Kontaktdaten wird mit Adresse geliefert", () => {
  const e = E.entscheiderAus({
    companyId: ZIEL, name: "X", werte: {}, stand: { 0: "da", 1: "da", 2: "da", 3: "da", 4: "da" },
    personen: [{ personId: "p1", name: "Markus Hemmen", werte: { "person.istOrgan": { wert: true }, "person.beteiligt": { wert: true }, "kontakt.linkedin": { wert: true, quelleUrl: "https://www.linkedin.com/in/markus-hemmen" }, "kontakt.linkedinSicher": { wert: null, hinweis: "noch nicht einzeln geprüft" } } }],
  });
  assert.equal(e.personen[0].linkedin, "https://www.linkedin.com/in/markus-hemmen");
  assert.equal(e.personen[0].linkedinSicher, null);
  assert.deepEqual(e.personen[0].hinweise, ["noch nicht einzeln geprüft"]);
  assert.equal(e.hinweise.length, 0);
});

console.log("Registerstufe wartet auf die Gesellschafterliste");
const P = await import("../src/lib/persist-bus.ts");
await pruefe("Merkmal am Register-Persist; aeltere Producer ohne Merkmal schliessen wie bisher", () => {
  assert.equal(P.gesellschafterlisteFolgt({ data: { gesellschafterlisteFolgt: true, result: {} } }), true);
  assert.equal(P.gesellschafterlisteFolgt({ data: { result: {} } }), false);
  assert.equal(P.gesellschafterlisteFolgt({ data: { gesellschafterlisteFolgt: "true" } }), false);
  assert.equal(P.gesellschafterlisteFolgt(undefined), false);
});
await pruefe("Hinweis an der Stufe: nicht gelesen, nicht uebernommen, sonst keiner", () => {
  assert.equal(P.listenHinweis({ data: { result: { ergebnis: "LISTE" } } }), null);
  assert.equal(P.listenHinweis({ data: { result: { ergebnis: "KEINE" } } }), null);
  assert.equal(P.listenHinweis({ data: { result: { ergebnis: "FEHLER", fehler: "Registerportal: Zeitüberschreitung" } } }), "Gesellschafterliste nicht gelesen: Registerportal: Zeitüberschreitung");
  assert.match(P.listenHinweis({ data: { result: { ergebnis: "UNSICHER", gruende: ["Lesungen weichen ab: Prozent A: 50 / 60"] } } }), /^Gesellschafterliste gelesen, aber nicht übernommen: Lesungen weichen ab/);
});

console.log(fehler === 0 ? "\nalle Pruefungen bestanden" : `\n${fehler} Pruefung(en) fehlgeschlagen`);
process.exit(fehler === 0 ? 0 : 1);
