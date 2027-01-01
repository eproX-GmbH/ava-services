// Kontaktstrecke KS3: Felder je Firma (src/lib/kontaktstrecke/felder-lader.ts).
//
// Teil 1 prueft die reine Abbildung „rohe Zeilen → FirmenDaten“ mit erfundenen Zeilen.
// Teil 2 laesst das Lesen gegen ein Postgres im Prozess (PGlite) laufen: Die SQL muss
// stimmen, und die Zahl der Abfragen darf nicht mit der Zahl der Firmen wachsen.
// Keine Verbindung zu einer echten Datenbank, kein Aufruf eines Dienstes.

import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
// Das Gateway uebersetzt nach CommonJS, deshalb liegen die Exporte am Standard-Export.
import F from "../src/lib/kontaktstrecke/felder-lader.ts";
import K from "../src/lib/kontaktstrecke/felder.ts";
import KR0 from "../src/lib/kontaktstrecke/kriterien.ts";
const KR = KR0.default?.pruefe ? KR0.default : KR0;
const { bildeFirmenDaten, ladeFelder, ladeRohdaten, ladeZugang, rechtsformAusRegisternamen, volleJahre, datumDe, emailPruefstand, MAX_FIRMEN } = F;
const { FELDER, RECHTSFORMEN } = K;

let fehler = 0;
async function pruefe(name, fn) {
  try { await fn(); console.log(`  ok   ${name}`); }
  catch (e) { fehler++; console.log(`  FEHL ${name}\n       ${e.message.split("\n").slice(0, 6).join("\n       ")}`); }
}

const HEUTE = "2026-12-12";
const JETZT = new Date("2026-12-12T10:00:00Z");
const ID = "DE_BIELEFELD_HRB_4711";

const firma = (f = {}) => ({ companyId: ID, name: "Nordlicht Maschinenbau GmbH", location: "Bielefeld", registerType: "HRB", registerNumber: "4711", state: "Nordrhein-Westfalen", registerStatus: "ACTIVE", insolvencyStatus: "NONE", country: "DE", legalForm: null, zipCode: null, incorporatedAt: null, ...f });
const abruf = (f = {}) => ({ companyId: ID, legalForm: "Gesellschaft mit beschränkter Haftung", shareCapital: "25000.00", zipCode: "33602", city: "Bielefeld", foundingYear: 2009, updatedAt: new Date("2026-11-20T09:15:00Z"), ...f });
const person = (firstName, lastName, birthDay, f = {}) => ({ companyId: ID, firstName, lastName, birthDay, bestelltAm: null, ...f });
const rolle = (personId, vorname, nachname, geburtsdatum) => ({ companyId: ID, personId, rolle: "GESCHAEFTSFUEHRER", vorname, nachname, geburtsdatum });
const liste = (ergebnis, f = {}) => ({ companyId: ID, ergebnis, listeDatum: "2024-05-03", geprueftAt: new Date("2026-11-20T09:20:00Z"), stammkapitalEur: "25000.00", ...f });
const anteil = (f) => ({ companyId: ID, listeDatum: "2024-05-03", typ: "PERSON", personId: null, personName: null, geburtsdatum: null, gesellschafterCompanyId: null, gesellschafterFirmaText: null, nennbetragEur: null, prozent: null, unsicher: false, ...f });
/** Eine Firma abbilden und zurueckgeben. */
const bilde = (roh, bisStufe, id = ID) => bildeFirmenDaten([id], roh, { bisStufe, heute: HEUTE, jetzt: JETZT }).get(id);
const kandidat = (d, name) => d.personen.find((p) => p.name === name);

console.log("Rechtsform aus dem Registernamen");
await pruefe("GmbH, UG, gGmbH, GmbH & Co. KG, AG und weitere", () => {
  const faelle = {
    "Nordlicht Maschinenbau GmbH": "GmbH",
    "Kleinstart UG (haftungsbeschränkt)": "UG",
    "Kleinstart Unternehmergesellschaft (haftungsbeschränkt)": "UG",
    "Lernwerk gGmbH": "gGmbH",
    "Lernwerk gemeinnützige GmbH": "gGmbH",
    "Betzemeier GmbH & Co. KG": "GmbH & Co. KG",
    "Betzemeier GmbH & Co KG": "GmbH & Co. KG",
    "Betzemeier GmbH u. Co. KG": "GmbH & Co. KG",
    "Kleinstart UG (haftungsbeschränkt) & Co. KG": "UG & Co. KG",
    "Hansa Logistik AG": "AG",
    "Hansa Logistik AG & Co. KG": "KG",
    "Hansa Holding SE": "SE",
    "Hansa GmbH & Co. KGaA": "KGaA",
    "Gebrüder Schulte KG": "KG",
    "Schulte & Söhne OHG": "OHG",
    "Blumenhaus Petra Vogel e.K.": "e.K.",
    "Blumenhaus Petra Vogel e. Kfr.": "e.K.",
    "Volksbank Lippe eG": "eG",
    "Sportfreunde Senne e.V.": "e.V.",
    "Wohnungsbaugesellschaft Senne mbH": "GmbH",
    "Becker Schmidt Rechtsanwälte PartG mbB": "PartG",
    "Brightline Ltd.": "Ltd.",
    "Architekten Vogel GbR": "GbR",
  };
  for (const [name, soll] of Object.entries(faelle)) {
    assert.equal(rechtsformAusRegisternamen(name), soll, name);
    assert.ok(RECHTSFORMEN.includes(soll), `${soll} steht nicht im Katalog`);
  }
  assert.equal(rechtsformAusRegisternamen("Hans Vogel"), null, "ohne Rechtsform im Namen bleibt es unbekannt");
  assert.equal(rechtsformAusRegisternamen("Segelschule Seeblick"), null, "„Se…“ im Wort ist keine SE");
  assert.equal(rechtsformAusRegisternamen("SE Handel"), null, "Initialen am Anfang sind keine SE");
  assert.equal(rechtsformAusRegisternamen("SE Tylose GmbH & Co. KG"), "GmbH & Co. KG");
});
await pruefe("als Feld der Stufe 0 mit Quelle; UG ist nicht GmbH", () => {
  const gmbh = bilde({ stamm: [firma()] }, 0);
  assert.equal(gmbh.werte["firma.rechtsform"].wert, "GmbH");
  assert.equal(gmbh.werte["firma.rechtsform"].quelle, "Registername (Handelsregister, Stand 12.12.2026)");
  const ug = bilde({ stamm: [firma({ name: "Kleinstart UG (haftungsbeschränkt)" })] }, 0);
  assert.equal(ug.werte["firma.rechtsform"].wert, "UG");
  const ohne = bilde({ stamm: [firma({ name: "Hans Vogel", registerType: "HRA" })] }, 0);
  assert.equal(ohne.werte["firma.rechtsform"].wert, null);
  assert.match(ohne.werte["firma.rechtsform"].hinweis, /nicht im Registernamen/);
});
await pruefe("Österreich und Schweiz: amtliche Rechtsform aus den Stammdaten", () => {
  const at = bilde({ stamm: [firma({ companyId: "AT_FN56247T", name: "Alpenblick Handels GmbH", country: "AT", registerType: "FN", legalForm: "Gesellschaft mit beschränkter Haftung" })] }, 0, "AT_FN56247T");
  assert.equal(at.werte["firma.rechtsform"].wert, "GmbH");
  assert.equal(at.werte["firma.rechtsform"].quelle, "Firmenbuch, Stand 12.12.2026");
  assert.equal(at.werte["firma.land"].wert, "AT");
  const ch = bilde({ stamm: [firma({ companyId: "CH_CHE101602521", name: "Seeblick AG", country: "CH", registerType: "CHE", legalForm: "Aktiengesellschaft" })] }, 0, "CH_CHE101602521");
  assert.equal(ch.werte["firma.rechtsform"].wert, "AG");
  const kg = bilde({ stamm: [firma({ companyId: "AT_FN1A", name: "Alpenblick GmbH & Co KG", country: "AT", registerType: "FN", legalForm: "Kommanditgesellschaft" })] }, 0, "AT_FN1A");
  assert.equal(kg.werte["firma.rechtsform"].wert, "GmbH & Co. KG");
});

console.log("Stufe 0: Stammdaten");
await pruefe("alle Felder der Stufe 0 gefüllt, nichts aus höheren Stufen", () => {
  const d = bilde({ stamm: [firma()] }, 0);
  assert.equal(d.name, "Nordlicht Maschinenbau GmbH");
  for (const f of FELDER.filter((x) => x.stufe === 0)) assert.ok(d.werte[f.id], `${f.id} fehlt`);
  assert.deepEqual(Object.keys(d.werte).filter((id) => FELDER.find((x) => x.id === id)?.stufe !== 0), []);
  assert.equal(d.werte["firma.registerart"].wert, "HRB");
  assert.equal(d.werte["firma.aktiv"].wert, true);
  assert.equal(d.werte["firma.bundesland"].wert, "Nordrhein-Westfalen");
  assert.equal(d.werte["firma.ort"].wert, "Bielefeld");
  assert.equal(d.werte["firma.plz"].wert, null, "ohne Postleitzahl in den Stammdaten: bekannt ist, dass sie fehlt");
  assert.deepEqual(d.stand, { 0: "da", 1: "fehlt", 2: "fehlt", 3: "fehlt", 4: "fehlt" });
  assert.deepEqual(d.personen, []);
});
await pruefe("gelöscht, Löschung angekündigt, Liquidation im Namen: nicht aktiv", () => {
  assert.equal(bilde({ stamm: [firma({ registerStatus: "CLOSED", closedAt: "2026-03-02T00:00:00.000Z" })] }, 0).werte["firma.aktiv"].wert, false);
  assert.equal(bilde({ stamm: [firma({ registerStatus: "LOESCHUNG_ANGEKUENDIGT" })] }, 0).werte["firma.aktiv"].wert, false);
  const il = bilde({ stamm: [firma({ name: "Nordlicht Maschinenbau GmbH i.L." })] }, 0);
  assert.equal(il.werte["firma.aktiv"].wert, false);
  assert.equal(il.werte["firma.rechtsform"].wert, "GmbH");
  assert.equal(bilde({ stamm: [firma({ name: "Nordlicht GmbH in Liquidation" })] }, 0).werte["firma.aktiv"].wert, false);
  assert.equal(bilde({ stamm: [firma({ name: "A.I.L. Anlagenbau GmbH" })] }, 0).werte["firma.aktiv"].wert, true, "Abkürzung im Namen ist kein Liquidationszusatz");
  const insolvent = bilde({ stamm: [firma({ insolvencyStatus: "EROEFFNET", insolvencyAt: "2026-10-01T00:00:00.000Z" })] }, 0);
  assert.equal(insolvent.werte["firma.aktiv"].wert, true, "aktiv heißt: nicht gelöscht, nicht in Liquidation");
  assert.match(insolvent.werte["firma.aktiv"].hinweis, /Insolvenzverfahren eröffnet \(01\.10\.2026\)/);
});
await pruefe("Firma fehlt in den Stammdaten: Eintrag ohne Namen, Stufe 0 „fehlt“", () => {
  const d = bilde({ stamm: [] }, 0);
  assert.equal(d.name, null);
  assert.deepEqual(d.werte, {});
  assert.equal(d.stand[0], "fehlt");
});

console.log("Stufe 1: Registerabruf");
await pruefe("volle Jahre: Stichtag vor und nach dem Geburtstag, 29. Februar", () => {
  assert.equal(volleJahre("1967-12-13", "2026-12-12"), 58);
  assert.equal(volleJahre("1967-12-12", "2026-12-12"), 59);
  assert.equal(volleJahre("1967-01-05", "2026-12-12"), 59);
  assert.equal(volleJahre("1968-02-29", "2026-02-28"), 57);
  assert.equal(volleJahre("1968-02-29", "2026-03-01"), 58);
  assert.equal(volleJahre("2027-01-01", "2026-12-12"), null);
  assert.equal(datumDe("2024-05-03"), "03.05.2024");
});
await pruefe("Alter aus dem Geburtsdatum, Geburtsdatum selbst geht nicht hinaus", () => {
  const d = bilde({ stamm: [firma()], register: [abruf()], personen: [person("Anna", "Becker", "1967-12-13"), person("Bernd", "Carstens", "1967-12-12")] }, 1);
  const anna = kandidat(d, "Anna Becker");
  const bernd = kandidat(d, "Bernd Carstens");
  assert.equal(anna.werte["person.alter"].wert, 58, "Geburtstag ist erst morgen");
  assert.equal(bernd.werte["person.alter"].wert, 59, "Geburtstag ist heute");
  assert.equal(anna.werte["person.geburtsjahr"].wert, 1967);
  assert.equal(anna.werte["person.alter"].quelle, "Handelsregister, Abruf vom 20.11.2026");
  assert.equal(anna.werte["person.alter"].hinweis, undefined);
  const text = JSON.stringify(d);
  assert.ok(!text.includes("1967-12-13") && !text.includes("13.12.1967"), "das Geburtsdatum darf nicht in der Ausgabe stehen");
});
await pruefe("nur Geburtsjahr bekannt: Jahresdifferenz mit Hinweis", () => {
  const d = bilde({ stamm: [firma()], register: [abruf()], personen: [person("Anna", "Becker", null, { birthYear: 1968 })] }, 1);
  const w = kandidat(d, "Anna Becker").werte;
  assert.equal(w["person.geburtsjahr"].wert, 1968);
  assert.equal(w["person.alter"].wert, 58);
  assert.match(w["person.alter"].hinweis, /Nur das Geburtsjahr ist bekannt/);
});
await pruefe("kein Geburtsdatum: null mit Hinweis, nichts geschätzt; unplausibles Datum ebenso", () => {
  const d = bilde({ stamm: [firma()], register: [abruf()], personen: [person("Anna", "Becker", null), person("Bernd", "Carstens", "0001-01-01")] }, 1);
  assert.equal(kandidat(d, "Anna Becker").werte["person.alter"].wert, null);
  assert.match(kandidat(d, "Anna Becker").werte["person.alter"].hinweis, /kein Geburtsdatum/);
  assert.equal(kandidat(d, "Bernd Carstens").werte["person.geburtsjahr"].wert, null);
  assert.match(kandidat(d, "Bernd Carstens").werte["person.geburtsjahr"].hinweis, /nicht plausibel/);
});
await pruefe("Firmenfelder: Gründung, Alter, Kapital; älterer Abruf ohne Rolle: Rolle und Zahl der Geschäftsführer unbekannt", () => {
  const d = bilde({ stamm: [firma()], register: [abruf()], personen: [person("Anna", "Becker", "1970-03-01"), person("", "Amtsgericht Bielefeld", null), person("Anna", "Becker", "1970-03-01")] }, 1);
  assert.equal(d.stand[1], "da");
  assert.equal(d.werte["firma.gruendungsjahr"].wert, 2009);
  assert.equal(d.werte["firma.alterJahre"].wert, 17);
  assert.match(d.werte["firma.alterJahre"].hinweis, /Nur das Gründungsjahr/);
  assert.equal(d.werte["firma.stammkapital"].wert, 25000);
  assert.equal(d.werte["firma.plz"].wert, "33602", "die Postleitzahl kommt mit dem Registerabruf");
  assert.equal(d.personen.length, 1, "das Registergericht ist keine Person, dieselbe Person nur einmal");
  assert.equal(d.werte["firma.geschaeftsfuehrer"].wert, null);
  assert.match(d.werte["firma.geschaeftsfuehrer"].hinweis, /eine natürliche Person/);
  assert.equal(d.personen[0].werte["person.rolle"].wert, null);
  assert.match(d.personen[0].werte["person.rolle"].hinweis, /enthält die Rolle noch nicht; sie kommt mit dem nächsten regulären Abruf/);
  assert.equal(d.personen[0].werte["person.istOrgan"].wert, null);
});
await pruefe("Rolle aus dem Registerabruf: Geschäftsleitung ja/nein, Zahl der Geschäftsführer, zwei Rollen einer Person", () => {
  const d = bilde({ stamm: [firma()], register: [abruf()], personen: [
    person("Anna", "Becker", "1970-03-01", { rolle: "Geschäftsführer(in)" }),
    person("Bernd", "Carstens", "1975-07-15", { rolle: "Prokurist(in)" }),
    person("Dora", "Ernst", "1981-01-09", { rolle: "Prokurist(in)" }), person("Dora", "Ernst", "1981-01-09", { rolle: "Geschäftsführer(in)" }),
  ] }, 1);
  assert.equal(d.stand[1], "da");
  assert.equal(d.werte["firma.geschaeftsfuehrer"].wert, 2);
  const anna = kandidat(d, "Anna Becker").werte;
  assert.equal(anna["person.rolle"].wert, "Geschäftsführer(in)"); assert.equal(anna["person.istOrgan"].wert, true);
  const bernd = kandidat(d, "Bernd Carstens").werte;
  assert.equal(bernd["person.istOrgan"].wert, false); assert.match(bernd["person.istOrgan"].hinweis, /Prokurist/);
  const dora = kandidat(d, "Dora Ernst").werte;
  assert.equal(dora["person.rolle"].wert, "Prokurist(in); Geschäftsführer(in)"); assert.equal(dora["person.istOrgan"].wert, true, "die stärkste Rolle zählt");
  // Eine Person ohne Rolle neben Personen mit Rolle: die Zahl bleibt unbekannt.
  const teil = bilde({ stamm: [firma()], register: [abruf()], personen: [person("Anna", "Becker", "1970-03-01", { rolle: "Geschäftsführer(in)" }), person("Bernd", "Carstens", "1975-07-15")] }, 1);
  assert.equal(teil.werte["firma.geschaeftsfuehrer"].wert, null);
  assert.match(kandidat(teil, "Bernd Carstens").werte["person.istOrgan"].hinweis, /keine Rolle/);
});
await pruefe("Rolle fehlt im gespeicherten Abruf: alter Abruf wird regulär neu geholt, frischer nur mit ausdrücklicher Erlaubnis", () => {
  const ohne = (f, opt = {}) => bildeFirmenDaten([ID], { stamm: [firma()], register: [abruf(f)], personen: [person("Anna", "Becker", "1970-03-01")], rollen: [], fortschritt: [] }, { bisStufe: 1, heute: HEUTE, jetzt: JETZT, ...opt }).get(ID);
  const alt = ohne({ updatedAt: new Date("2026-10-01T09:00:00Z") });
  assert.equal(alt.stand[1], "fehlt", "älter als 30 Tage: der nächste Abruf ist ohnehin fällig");
  assert.match(alt.personen[0].werte["person.rolle"].hinweis, /wird neu geholt/);
  const frisch = ohne({});
  assert.equal(frisch.stand[1], "da", "frischer Abruf: nichts wird erzwungen");
  const erlaubt = ohne({}, { rolleNachholen: true });
  assert.equal(erlaubt.stand[1], "fehlt", "mit Erlaubnis wird der frische Abruf neu angefordert");
  // Angefordert und danach geliefert (Registerinhalt jünger als die Anforderung): erledigt.
  const schon = ohne({ rolleAngefordertAm: "2026-12-05T09:00:00Z", updatedAt: new Date("2026-12-05T09:03:00Z") }, { rolleNachholen: true });
  assert.equal(schon.stand[1], "da", "höchstens einmal in 30 Tagen");
  assert.match(schon.personen[0].werte["person.rolle"].hinweis, /neu geholt und nennt zu den Personen keine Rolle/);
  // Angefordert, aber nichts geliefert (Abruf am Portal gescheitert oder nie gelaufen): nach der
  // Wartezeit wieder offen, statt 30 Tage lang als erledigt zu gelten.
  const verloren = ohne({ rolleAngefordertAm: "2026-12-05T09:00:00Z", updatedAt: new Date("2026-12-01T09:00:00Z") }, { rolleNachholen: true });
  assert.equal(verloren.stand[1], "fehlt");
  assert.match(verloren.personen[0].werte["person.rolle"].hinweis, /nicht angekommen; er wird erneut geholt/);
  const ohneErlaubnis = ohne({ rolleAngefordertAm: "2026-12-05T09:00:00Z", updatedAt: new Date("2026-12-01T09:00:00Z") });
  assert.equal(ohneErlaubnis.stand[1], "da", "ohne Erlaubnis wird nichts als offen gemeldet");
  const unterwegs = ohne({ rolleAngefordertAm: new Date(JETZT.getTime() - 10 * 60_000).toISOString(), updatedAt: new Date("2026-12-01T09:00:00Z") }, { rolleNachholen: true });
  assert.equal(unterwegs.stand[1], "da", "eben erst angefordert: noch unterwegs");
  assert.match(unterwegs.personen[0].werte["person.rolle"].hinweis, /neu angefordert und noch nicht angekommen/);
});
await pruefe("Amt aus dem Abdruck ersetzt die fehlende Rolle; ein Prokura-Datum zählt nicht für die Geschäftsführung", () => {
  const d = bilde({ stamm: [firma()], register: [abruf()], rollen: [], fortschritt: [], besuche: [], personen: [
    person("Anna", "Becker", "1970-03-01", { bestelltAm: "2019-12-13", bestelltAmt: "organ" }),
    person("Bernd", "Carstens", "1975-07-15", { rolle: "Geschäftsführer(in)", bestelltAm: "2015-01-10", bestelltAmt: "prokura" }),
  ], listenStand: [], beteiligungen: [] }, 2);
  const anna = kandidat(d, "Anna Becker").werte;
  assert.equal(anna["person.istOrgan"].wert, true);
  assert.match(anna["person.istOrgan"].quelle, /Chronologischer Abdruck/);
  assert.equal(anna["person.rolleSeitJahre"].wert, 6);
  const bernd = kandidat(d, "Bernd Carstens").werte;
  assert.equal(bernd["person.rolleSeitJahre"].wert, null);
  assert.match(bernd["person.rolleSeitJahre"].hinweis, /anderen Amt/);
});
await pruefe("Gründungsdatum aus den Stammdaten: volle Jahre zum Stichtag", () => {
  const d = bilde({ stamm: [firma({ incorporatedAt: "2023-12-20T00:00:00.000Z" })], register: [abruf()], personen: [] }, 1);
  assert.equal(d.werte["firma.gruendungsjahr"].wert, 2023);
  assert.equal(d.werte["firma.alterJahre"].wert, 2, "der dritte Jahrestag ist erst am 20.12.");
  assert.equal(d.werte["firma.alterJahre"].hinweis, undefined);
});
await pruefe("Firma ohne Abruf: Felder der Stufe 1 fehlen, Stand „fehlt“", () => {
  const d = bilde({ stamm: [firma()], register: [], personen: [], rollen: [], fortschritt: [] }, 1);
  assert.equal(d.stand[1], "fehlt");
  for (const f of FELDER.filter((x) => x.stufe === 1)) assert.equal(d.werte[f.id], undefined, `${f.id} darf nicht gesetzt sein`);
  assert.deepEqual(d.personen, []);
  assert.ok(d.werte["firma.rechtsform"], "Stufe 0 bleibt gefüllt");
});
await pruefe("Abruf unterwegs: „laeuft“; alter offener Auftrag oder schon beendeter Lauf: „fehlt“", () => {
  const mit = (f) => bilde({ stamm: [firma()], register: [], fortschritt: [{ companyId: ID, producer: "structured-content", ...f }] }, 1).stand[1];
  assert.equal(mit({ offenAt: new Date("2026-12-12T09:00:00Z") }), "laeuft");
  assert.equal(mit({ offenAt: new Date("2026-11-20T09:00:00Z") }), "fehlt", "nach sieben Tagen zählt der Auftrag nicht mehr als laufend");
  assert.equal(mit({ offenAt: new Date("2026-12-10T09:00:00Z"), fehlerAt: new Date("2026-12-11T09:00:00Z") }), "fehlt", "der Lauf ist danach gescheitert");
  assert.equal(mit({ fertigAt: new Date("2026-12-10T09:00:00Z"), offenAt: new Date("2026-12-12T08:00:00Z") }), "laeuft", "neuer Lauf nach einem alten");
});
await pruefe("Registerblatt nach dem Abruf geändert: Werte bleiben, Hinweis sagt es", () => {
  const d = bilde({ stamm: [firma()], register: [abruf()], personen: [person("Anna", "Becker", "1970-03-01")], veraltet: [{ companyId: ID, seit: new Date("2026-12-01T08:00:00Z") }] }, 1);
  assert.equal(d.stand[1], "da");
  assert.equal(d.werte["firma.stammkapital"].wert, 25000);
  assert.match(d.werte["firma.stammkapital"].hinweis, /nach diesem Abruf geändert \(01\.12\.2026\)/);
});
await pruefe("Firma ohne Registereintrag: Stufen 1 bis 3 nicht möglich", () => {
  const web = "WEB_SEEBLICK_DE";
  const d = bilde({ stamm: [firma({ companyId: web, name: "Segelschule Seeblick", registerType: "WEB", registerNumber: "seeblick.de" })], register: [abruf({ companyId: web, foundingYear: null, shareCapital: null })], personen: [], abschluesse: new Map() }, 3, web);
  assert.equal(d.stand[1], "nicht_moeglich");
  assert.equal(d.stand[2], "nicht_moeglich");
  assert.equal(d.stand[3], "nicht_moeglich");
  assert.equal(d.werte["firma.gruendungsjahr"].wert, null);
  assert.match(d.werte["firma.gruendungsjahr"].hinweis, /ohne Registereintrag/);
  assert.equal(d.werte["firma.registerart"].quelle, "Firmeneintrag ohne Register, Stand 12.12.2026");
  assert.match(d.werte["finanzen.umsatz"].hinweis, /ohne Registereintrag/);
});

console.log("Stufe 2: Gesellschafterliste und Abdruck");
const mitListe = (f) => ({ stamm: [firma()], register: [abruf()], rollen: [], fortschritt: [], besuche: [], ...f });
await pruefe("Geschäftsführerin zugleich Gesellschafterin mit 60 %: beherrschend", () => {
  const d = bilde(mitListe({
    personen: [person("Anna", "Becker", "1970-03-01"), person("Bernd", "Carstens", "1975-07-15")],
    rollen: [rolle("p_anna", "Anna", "Becker", "1970-03-01"), rolle("p_bernd", "Bernd", "Carstens", "1975-07-15")],
    listenStand: [liste("LISTE")],
    beteiligungen: [anteil({ personId: "p_anna", personName: "Anna Becker", geburtsdatum: "1970-03-01", prozent: "60.0000", nennbetragEur: "15000.00" }), anteil({ personId: "p_dora", personName: "Dora Ernst", geburtsdatum: "1981-01-09", prozent: "40.0000", nennbetragEur: "10000.00" })],
  }), 2);
  assert.equal(d.stand[2], "da");
  assert.equal(d.werte["firma.gesellschafter"].wert, 2);
  assert.equal(d.werte["firma.gesellschafter"].quelle, "Gesellschafterliste vom 03.05.2024");
  assert.equal(d.werte["firma.gesellschafterlisteSicher"].wert, true);
  const anna = kandidat(d, "Anna Becker");
  assert.equal(anna.personId, "p_anna");
  assert.equal(anna.werte["person.istGesellschafter"].wert, true);
  assert.equal(anna.werte["person.anteilProzent"].wert, 60);
  assert.equal(anna.werte["person.beherrschend"].wert, true);
  const bernd = kandidat(d, "Bernd Carstens");
  assert.equal(bernd.werte["person.istGesellschafter"].wert, false);
  assert.equal(bernd.werte["person.anteilProzent"].wert, 0);
  assert.equal(bernd.werte["person.beherrschend"].wert, false);
  assert.equal(bernd.werte["person.istGesellschafter"].hinweis, undefined, "nur natürliche Personen in der Liste: kein Vorbehalt");
});
await pruefe("zwei Gesellschafter mit je 50 %: keiner beherrschend", () => {
  const d = bilde(mitListe({
    personen: [person("Anna", "Becker", "1970-03-01"), person("Bernd", "Carstens", "1975-07-15")],
    listenStand: [liste("LISTE")],
    beteiligungen: [anteil({ personName: "Anna Becker", geburtsdatum: "1970-03-01", prozent: "50.0000" }), anteil({ personName: "Carstens, Bernd", geburtsdatum: "1975-07-15", prozent: "50.0000" })],
  }), 2);
  for (const n of ["Anna Becker", "Bernd Carstens"]) {
    const w = kandidat(d, n).werte;
    assert.equal(w["person.istGesellschafter"].wert, true, `${n}: Zuordnung über Name und Geburtsdatum`);
    assert.equal(w["person.anteilProzent"].wert, 50);
    assert.equal(w["person.beherrschend"].wert, false, "genau 50 % ist nicht über 50 %");
  }
});
await pruefe("Anteil aus Nennbetrag und Stammkapital gerechnet, wenn die Liste keine Prozente nennt", () => {
  const d = bilde(mitListe({
    personen: [person("Anna", "Becker", "1970-03-01")],
    listenStand: [liste("LISTE")],
    beteiligungen: [anteil({ personName: "Anna Becker", geburtsdatum: "1970-03-01", nennbetragEur: "18750.00" }), anteil({ typ: "FIRMA", gesellschafterFirmaText: "Becker Beteiligungs GmbH HRB 99 Bielefeld", nennbetragEur: "6250.00" })],
  }), 2);
  const w = kandidat(d, "Anna Becker").werte;
  assert.equal(w["person.anteilProzent"].wert, 75);
  assert.equal(w["person.beherrschend"].wert, true);
  assert.match(w["person.anteilProzent"].hinweis, /gerechnet/);
});
await pruefe("unsichere Liste: null mit Hinweis statt Ja oder Nein", () => {
  const d = bilde(mitListe({ personen: [person("Anna", "Becker", "1970-03-01")], listenStand: [liste("UNSICHER")], beteiligungen: [] }), 2);
  assert.equal(d.stand[2], "da");
  assert.equal(d.werte["firma.gesellschafterlisteSicher"].wert, false);
  assert.equal(d.werte["firma.gesellschafter"].wert, null);
  const w = kandidat(d, "Anna Becker").werte;
  for (const f of ["person.istGesellschafter", "person.anteilProzent", "person.beherrschend"]) {
    assert.equal(w[f].wert, null, f);
    assert.match(w[f].hinweis, /nicht sicher gelesen/);
  }
});
await pruefe("Stand sagt Liste, Zeilen fehlen: nichts behauptet", () => {
  const d = bilde(mitListe({ personen: [person("Anna", "Becker", "1970-03-01")], listenStand: [liste("LISTE")], beteiligungen: [] }), 2);
  assert.equal(d.werte["firma.gesellschafter"].wert, null);
  assert.equal(kandidat(d, "Anna Becker").werte["person.istGesellschafter"].wert, null, "ohne Zeilen kein „nicht beteiligt“");
});
await pruefe("gleicher Name, Geburtsdatum fehlt: Zuordnung mehrdeutig, null mit Hinweis", () => {
  const d = bilde(mitListe({ personen: [person("Anna", "Becker", "1970-03-01")], listenStand: [liste("LISTE")], beteiligungen: [anteil({ personName: "Anna Becker", prozent: "100.0000" })] }), 2);
  const w = kandidat(d, "Anna Becker").werte;
  assert.equal(w["person.istGesellschafter"].wert, null);
  assert.match(w["person.istGesellschafter"].hinweis, /nicht sicher/);
  assert.equal(w["person.beherrschend"].wert, null);
});
await pruefe("gleicher Name, anderes Geburtsdatum (Vater und Tochter): keine Gesellschafterin", () => {
  const d = bilde(mitListe({ personen: [person("Anna", "Becker", "1995-03-01")], listenStand: [liste("LISTE")], beteiligungen: [anteil({ personName: "Anna Becker", geburtsdatum: "1960-08-08", prozent: "100.0000" })] }), 2);
  assert.equal(kandidat(d, "Anna Becker").werte["person.istGesellschafter"].wert, false);
});
// PM-2026-0080: Registerblatt und Liste schreiben denselben Nachnamen verschieden.
for (const [firma, register, inListe, geb] of [["SW-Paratus", ["Lars", "Wellerdiek"], ["Lars", "Wellendiek"], "1971-04-05"], ["Baumgarten", ["Tristan", "Frerichs"], ["Tristan", "Freirichs"], "1992-06-07"]]) {
  await pruefe(`${firma}: gleiches Geburtsdatum, abweichende Schreibweise: nicht entscheidbar mit Hinweis, nie 0 %`, () => {
    const d = bilde(mitListe({ personen: [person(...register, geb, { rolle: "Geschäftsführer(in)" })], listenStand: [liste("LISTE")], beteiligungen: [anteil({ personId: "p9", vorname: inListe[0], nachname: inListe[1], personName: inListe.join(" "), geburtsdatum: geb, prozent: "50.0000" }), anteil({ personId: "p8", vorname: "Ute", nachname: "Vogel", personName: "Ute Vogel", geburtsdatum: "1960-01-02", prozent: "50.0000" })] }), 2);
    const p = kandidat(d, register.join(" "));
    for (const f of ["person.istGesellschafter", "person.anteilProzent", "person.beherrschend", "person.beteiligt", "person.anteilGesamtProzent"]) assert.equal(p.werte[f].wert, null, f);
    assert.match(p.werte["person.istGesellschafter"].hinweis, new RegExp(`${inListe.join(" ")}.*${register.join(" ")}.*demselben Geburtsdatum.*prüfen.*50 %`));
    assert.deepEqual(p.abweichung, { was: "schreibweise", registerName: register.join(" "), listenName: inListe.join(" "), anteilProzent: 50, ueberFirma: null });
  });
}
await pruefe("abweichende Schreibweise in der Liste der Holding: mittelbar nicht entscheidbar", () => {
  const H = "BIELEFELD_HRB_99";
  const d = bilde(mitListe({
    personen: [person("Lars", "Wellerdiek", "1971-04-05")], listenStand: [liste("LISTE")],
    beteiligungen: [anteil({ typ: "FIRMA", gesellschafterCompanyId: H, gesellschafterFirmaText: "LW Holding GmbH", prozent: "100.0000" })],
    kettenStand: [{ ...liste("LISTE"), companyId: H }], kettenBeteiligungen: [{ ...anteil({ personName: "Lars Wellendiek", geburtsdatum: "1971-04-05", prozent: "100.0000" }), companyId: H }],
  }), 2);
  const p = kandidat(d, "Lars Wellerdiek");
  assert.equal(p.werte["person.beteiligt"].wert, null);
  assert.match(p.werte["person.mittelbarBeteiligt"].hinweis, /Wellendiek/);
  assert.equal(p.abweichung.ueberFirma, H);
});
await pruefe("Zwillinge und Fremde bleiben ein sicheres Nein; Zahlendreher im Geburtsdatum wird zum Prüffall", () => {
  const fall = (vor, nach, geb) => kandidat(bilde(mitListe({ personen: [person("Anna", "Becker", "1970-03-01")], listenStand: [liste("LISTE")], beteiligungen: [anteil({ personName: `${vor} ${nach}`, geburtsdatum: geb, prozent: "100.0000" })] }), 2), "Anna Becker");
  assert.equal(fall("Petra", "Becker", "1970-03-01").werte["person.istGesellschafter"].wert, false, "Zwilling");
  assert.equal(fall("Jörg", "Schulte", "1970-03-01").werte["person.istGesellschafter"].wert, false, "Fremder mit gleichem Geburtsdatum");
  assert.equal(fall("Anna", "Becker", "1970-08-01").abweichung.was, "geburtsdatum");
  assert.equal(fall("Anna", "Schmidt", "1970-03-01").abweichung.was, "nachname");
});
await pruefe("Gesellschafter seit: älteste Liste ohne Unterbrechung; Geschäftsführer seit aus dem Abdruck", () => {
  const z = (listeDatum, f) => ({ ...anteil(f), listeDatum });
  const anna = { personName: "Anna Becker", geburtsdatum: "1970-03-01" };
  const listenVerlauf = [z("2024-05-03", { ...anna, prozent: "60" }), z("2018-02-01", { ...anna, prozent: "100" }), z("2015-01-01", { personName: "Karl Becker", geburtsdatum: "1940-01-01", prozent: "100" }), z("2011-01-01", { ...anna, prozent: "10" })];
  const d = bilde(mitListe({ personen: [person("Anna", "Becker", "1970-03-01", { rolle: "Geschäftsführer(in)", bestelltSpaetestens: "2013-07-08", bestelltAmt: "organ" }), person("Paul", "Prokur", "1980-01-01", { rolle: "Prokurist(in)", bestelltAm: "2019-01-01", bestelltAmt: "prokura" })], listenStand: [liste("LISTE")], beteiligungen: [listenVerlauf[0]], listenVerlauf }), 2);
  assert.deepEqual(kandidat(d, "Anna Becker").seit, { geschaeftsfuehrer: { datum: "2013-07-08", mindestens: true, quelle: "chronologischer Abdruck des Handelsregisters" }, gesellschafter: { datum: "2018-02-01", mindestens: true, quelle: "Gesellschafterliste vom 01.02.2018; in der Liste vom 01.01.2015 noch nicht genannt" } });
  assert.deepEqual(kandidat(d, "Paul Prokur").seit, { geschaeftsfuehrer: null, gesellschafter: null });
});
await pruefe("Beteiligung über eine Firma: laut Liste nicht unmittelbar, Hinweis nennt es", () => {
  const d = bilde(mitListe({ personen: [person("Anna", "Becker", "1970-03-01")], listenStand: [liste("LISTE")], beteiligungen: [anteil({ typ: "FIRMA", gesellschafterCompanyId: "DE_BIELEFELD_HRB_99", gesellschafterFirmaText: "Becker Holding GmbH", prozent: "100.0000" })] }), 2);
  const w = kandidat(d, "Anna Becker").werte;
  assert.equal(w["person.istGesellschafter"].wert, false);
  assert.match(w["person.istGesellschafter"].hinweis, /Mittelbare Beteiligung noch nicht geprüft/);
  assert.equal(d.werte["firma.gesellschafter"].wert, 1);
});
await pruefe("HRA: Gesellschafterliste nicht möglich", () => {
  const d = bilde(mitListe({ stamm: [firma({ name: "Gebrüder Schulte KG", registerType: "HRA" })], personen: [person("Karl", "Schulte", "1961-02-02")], listenStand: [], beteiligungen: [] }), 2);
  assert.equal(d.stand[2], "nicht_moeglich");
  assert.equal(d.werte["firma.gesellschafter"].wert, null);
  assert.match(d.werte["firma.gesellschafter"].hinweis, /Handelsregister Abteilung B/);
  assert.equal(kandidat(d, "Karl Schulte").werte["person.istGesellschafter"].wert, null);
});
await pruefe("außerhalb Deutschlands: nicht möglich; keine Liste hinterlegt: abgerufen, aber leer", () => {
  const at = "AT_FN56247T";
  const d = bilde({ stamm: [firma({ companyId: at, country: "AT", registerType: "FN", legalForm: "Gesellschaft mit beschränkter Haftung" })], register: [], listenStand: [], beteiligungen: [] }, 2, at);
  assert.equal(d.stand[2], "nicht_moeglich");
  const keine = bilde(mitListe({ personen: [person("Anna", "Becker", "1970-03-01")], listenStand: [liste("KEINE", { listeDatum: null })], beteiligungen: [] }), 2);
  assert.equal(keine.stand[2], "da");
  assert.equal(keine.werte["firma.gesellschafterlisteSicher"].wert, null);
  assert.match(keine.werte["firma.gesellschafterlisteSicher"].hinweis, /lag im Registerportal keine Gesellschafterliste/);
});
await pruefe("nie gelesen: Felder fehlen; Lesung gescheitert zählt wie nie gelesen; Besuch offen: „laeuft“", () => {
  const leer = bilde(mitListe({ personen: [person("Anna", "Becker", "1970-03-01")], listenStand: [], beteiligungen: [] }), 2);
  assert.equal(leer.stand[2], "fehlt");
  assert.equal(leer.werte["firma.gesellschafter"], undefined);
  assert.equal(kandidat(leer, "Anna Becker").werte["person.istGesellschafter"], undefined);
  assert.equal(bilde(mitListe({ personen: [], listenStand: [liste("FEHLER")], beteiligungen: [] }), 2).stand[2], "fehlt");
  assert.equal(bilde(mitListe({ personen: [], listenStand: [], beteiligungen: [], besuche: [{ companyId: ID, status: "angestossen", aktualisiertAt: new Date("2026-12-12T08:00:00Z") }] }), 2).stand[2], "laeuft");
});
await pruefe("Jahre in der Rolle aus dem Tag der Eintragung; ohne Abdruck fehlt das Feld", () => {
  const d = bilde(mitListe({ personen: [person("Anna", "Becker", "1970-03-01", { bestelltAm: "2019-12-13" }), person("Bernd", "Carstens", "1975-07-15")], listenStand: [], beteiligungen: [] }), 2);
  const anna = kandidat(d, "Anna Becker").werte["person.rolleSeitJahre"];
  assert.equal(anna.wert, 6, "sieben Jahre sind es erst morgen");
  assert.equal(anna.quelle, "Chronologischer Abdruck (Handelsregister), Eintragung vom 13.12.2019");
  const bernd = kandidat(d, "Bernd Carstens").werte["person.rolleSeitJahre"];
  assert.equal(bernd.wert, null, "der Abdruck wurde gelesen, nennt zu dieser Person aber nichts");
  assert.match(bernd.hinweis, /kein Bestelldatum/);
  const ohne = bilde(mitListe({ personen: [person("Anna", "Becker", "1970-03-01")], listenStand: [], beteiligungen: [] }), 2);
  assert.equal(kandidat(ohne, "Anna Becker").werte["person.rolleSeitJahre"], undefined);
  const stufe1 = bilde(mitListe({ personen: [person("Anna", "Becker", "1970-03-01", { bestelltAm: "2019-12-13" })] }), 1);
  assert.equal(kandidat(stufe1, "Anna Becker").werte["person.rolleSeitJahre"], undefined, "Feld der Stufe 2 nicht bei bisStufe 1");
});
await pruefe("nur „im Amt genannt seit“: die Dauer ist eine Untergrenze; ein belegtes Datum geht vor", () => {
  const d = bilde(mitListe({ personen: [person("Anna", "Becker", "1970-03-01", { bestelltSpaetestens: "2021-05-04" }), person("Bernd", "Carstens", "1975-07-15", { bestelltAm: "2023-01-10", bestelltSpaetestens: "2018-02-02" })], listenStand: [], beteiligungen: [] }), 2);
  const anna = kandidat(d, "Anna Becker").werte["person.rolleSeitJahre"];
  assert.equal(anna.wert, 5);
  assert.equal(anna.grenze, "mindestens");
  assert.equal(anna.quelle, "Chronologischer Abdruck (Handelsregister), im Amt genannt seit der Eintragung vom 04.05.2021");
  assert.match(anna.hinweis, /kann früher liegen/);
  const bernd = kandidat(d, "Bernd Carstens").werte["person.rolleSeitJahre"];
  assert.equal(bernd.wert, 3);
  assert.equal(bernd.grenze, undefined, "das belegte Bestelldatum zählt, nicht die ältere Untergrenze");
});
await pruefe("Abdruck gelesen, aber ohne Fund: das Feld ist unbekannt statt offen", () => {
  const d = bilde(mitListe({ register: [abruf({ abdruckGelesenAm: "2026-12-10T07:00:00Z" })], personen: [person("Anna", "Becker", "1970-03-01")], listenStand: [], beteiligungen: [] }), 2);
  const w = kandidat(d, "Anna Becker").werte["person.rolleSeitJahre"];
  assert.equal(w.wert, null);
  assert.match(w.hinweis, /kein Bestelldatum/);
});
await pruefe("Geburtsdatum 1970-01-01 ist der Platzhalter des Abrufs, kein Alter", () => {
  const d = bilde({ stamm: [firma()], register: [abruf()], personen: [person("Anna", "Becker", "1970-01-01")] }, 1);
  const w = kandidat(d, "Anna Becker").werte;
  assert.equal(w["person.alter"].wert, null);
  assert.equal(w["person.geburtsjahr"].wert, null);
  assert.match(w["person.alter"].hinweis, /kein Geburtsdatum/);
  // Steht das Datum an der Person in den Stammdaten, kommt es von dort.
  const mit = bilde({ stamm: [firma()], register: [abruf()], personen: [person("Anna", "Becker", "1970-01-01")], rollen: [rolle("p_anna", "Anna", "Becker", "1968-04-02")] }, 1);
  assert.equal(kandidat(mit, "Anna Becker").werte["person.geburtsjahr"].wert, 1968);
});
await pruefe("Organisation hat Gesellschafterlisten abgeschaltet: nichts davon, Stand nicht möglich", () => {
  const d = bilde(mitListe({ personen: [person("Anna", "Becker", "1970-03-01")], funktionen: { verflechtungen: false } }), 2);
  assert.equal(d.stand[2], "nicht_moeglich");
  assert.equal(d.werte["firma.gesellschafter"].wert, null);
  assert.match(kandidat(d, "Anna Becker").werte["person.istGesellschafter"].hinweis, /abgeschaltet/);
});

console.log("Stufe 3: Jahresabschluss");
const kz = (wert, jahr, f = {}) => ({ wert, einheit: "EUR", jahr, zeile: "Zeile", herkunft: "tabelle", quelle: `Jahresabschluss ${jahr}, Unternehmensregister`, quelleUrl: `https://www.unternehmensregister.de/beispiel/${jahr}`, ...f });
const abschluss = (jahr, f = {}) => ({
  jahr, art: "einzel", quelle: `Jahresabschluss ${jahr}, Unternehmensregister`, quelleUrl: `https://www.unternehmensregister.de/beispiel/${jahr}`, mitarbeiter: null, guvVorhanden: true, hinweise: [],
  eigenkapital: null, gezeichnetesKapital: null, gewinnVerlustvortrag: null, jahresergebnis: null, bilanzgewinn: null, liquideMittel: null, rueckstellungen: null, pensionsrueckstellungen: null, verbindlichkeiten: null, bilanzsumme: null, umsatz: null, ...f,
});
const mitAbschluss = (jahre, f = {}) => ({ stamm: [firma()], register: [abruf()], personen: [], listenStand: [], beteiligungen: [], fortschritt: [], frische: [], abschluesse: new Map(jahre ? [[ID, jahre]] : []), ...f });
await pruefe("vollständiger Abschluss: Werte mit Geschäftsjahr, Quelle und Adresse", () => {
  const d = bilde(mitAbschluss([
    abschluss(2023, { umsatz: kz(4_200_000, 2023), jahresergebnis: kz(310_000, 2023), bilanzsumme: kz(2_000_000, 2023), eigenkapital: kz(800_000, 2023), liquideMittel: kz(350_000, 2023), rueckstellungen: kz(120_000, 2023), pensionsrueckstellungen: kz(40_000, 2023), mitarbeiter: 38 }),
    abschluss(2022, { jahresergebnis: kz(-45_000, 2022) }),
    abschluss(2021, { jahresergebnis: kz(150_000, 2021) }),
    abschluss(2020, { jahresergebnis: kz(90_000, 2020) }),
  ]), 3);
  assert.equal(d.stand[3], "da");
  for (const f of FELDER.filter((x) => x.stufe === 3)) assert.ok(d.werte[f.id], `${f.id} fehlt`);
  assert.equal(d.werte["finanzen.geschaeftsjahr"].wert, 2023);
  assert.equal(d.werte["finanzen.umsatz"].wert, 4_200_000);
  assert.equal(d.werte["finanzen.umsatz"].geschaeftsjahr, 2023);
  assert.equal(d.werte["finanzen.umsatz"].quelle, "Jahresabschluss 2023, Unternehmensregister");
  assert.equal(d.werte["finanzen.umsatz"].quelleUrl, "https://www.unternehmensregister.de/beispiel/2023");
  assert.equal(d.werte["finanzen.eigenkapitalquote"].wert, 40);
  assert.equal(d.werte["finanzen.mitarbeiter"].wert, 38);
  assert.equal(d.werte["finanzen.ergebnisPositivJahre"].wert, 2, "2023 und 2021 mit Überschuss, 2022 Fehlbetrag; 2020 liegt außerhalb der drei Jahre");
  assert.match(d.werte["finanzen.ergebnisPositivJahre"].hinweis, /2023: Überschuss, 2022: kein Überschuss, 2021: Überschuss/);
});
await pruefe("Abschluss ohne Ergebnis (verkürzte Bilanz): null mit Hinweis, Bilanzposten bleiben", () => {
  const d = bilde(mitAbschluss([abschluss(2023, { guvVorhanden: false, bilanzsumme: kz(600_000, 2023), eigenkapital: kz(150_000, 2023) })]), 3);
  assert.equal(d.stand[3], "da");
  for (const f of ["finanzen.jahresergebnis", "finanzen.umsatz"]) {
    assert.equal(d.werte[f].wert, null, f);
    assert.match(d.werte[f].hinweis, /Verkürzte Bilanz ohne Gewinn- und Verlustrechnung/);
    assert.equal(d.werte[f].geschaeftsjahr, 2023);
  }
  assert.equal(d.werte["finanzen.ergebnisPositivJahre"].wert, null, "kein ausgewiesenes Ergebnis: nicht null Jahre, sondern unbekannt");
  assert.match(d.werte["finanzen.ergebnisPositivJahre"].hinweis, /kein Jahresergebnis ausgewiesen/);
  assert.equal(d.werte["finanzen.bilanzsumme"].wert, 600_000);
  assert.equal(d.werte["finanzen.eigenkapitalquote"].wert, 25);
  assert.equal(d.werte["finanzen.pensionsrueckstellungen"].wert, null);
  assert.match(d.werte["finanzen.pensionsrueckstellungen"].hinweis, /nicht gesondert ausgewiesen/);
});
await pruefe("Lücke im mittleren Jahr zählt nicht als Überschuss und nicht als Fehlbetrag", () => {
  const d = bilde(mitAbschluss([abschluss(2023, { jahresergebnis: kz(10_000, 2023) }), abschluss(2021, { jahresergebnis: kz(20_000, 2021) })]), 3);
  assert.equal(d.werte["finanzen.ergebnisPositivJahre"].wert, 2);
  assert.match(d.werte["finanzen.ergebnisPositivJahre"].hinweis, /2022: nicht ausgewiesen/);
});
await pruefe("nie abgerufen: Felder fehlen; abgerufen ohne Fund: null; e.K. ohne Fund: nicht möglich; Ausland: nicht möglich", () => {
  const nie = bilde(mitAbschluss(null), 3);
  assert.equal(nie.stand[3], "fehlt");
  assert.equal(nie.werte["finanzen.umsatz"], undefined);
  const leer = bilde(mitAbschluss(null, { fortschritt: [{ companyId: ID, producer: "company-publication", fertigAt: new Date("2026-12-01T09:00:00Z") }] }), 3);
  assert.equal(leer.stand[3], "da");
  assert.equal(leer.werte["finanzen.umsatz"].wert, null);
  assert.match(leer.werte["finanzen.umsatz"].hinweis, /kein Abschluss gefunden/);
  const ek = bilde(mitAbschluss(null, { stamm: [firma({ name: "Blumenhaus Petra Vogel e.K.", registerType: "HRA" })], frische: [{ companyId: ID, stage: "company-publication", updatedAt: new Date("2026-12-01T09:00:00Z") }] }), 3);
  assert.equal(ek.stand[3], "nicht_moeglich");
  assert.match(ek.werte["finanzen.bilanzsumme"].hinweis, /keine Pflicht zur Offenlegung/);
  const unterwegs = bilde(mitAbschluss(null, { fortschritt: [{ companyId: ID, producer: "company-publication", offenAt: new Date("2026-12-12T09:30:00Z") }] }), 3);
  assert.equal(unterwegs.stand[3], "laeuft");
  const uk = "UK_00077570";
  const ausland = bilde({ stamm: [firma({ companyId: uk, country: "UK", registerType: "CH", name: "Brightline Ltd." })], abschluesse: new Map() }, 3, uk);
  assert.equal(ausland.stand[3], "nicht_moeglich");
});

console.log("Stufe 4: Kontaktdaten und Website");
const kontaktFall = (fakten, f = {}) => ({
  stamm: [firma()], register: [abruf()], personen: [person("Anna", "Becker", "1970-03-01")], rollen: [], listenStand: [], beteiligungen: [], abschluesse: new Map(), fortschritt: [], frische: [],
  kontaktFirmen: [{ companyId: ID, websiteUrl: null, updatedAt: new Date("2026-12-02T09:00:00Z") }],
  kontaktPersonen: [{ companyId: ID, personId: "k1", fullName: "Dr. Anna Becker", isCurrent: true, lastSeen: new Date("2026-12-02T09:00:00Z") }],
  kontaktFakten: fakten, firmenTelefon: [], profilPruefungen: [],
  websites: [{ companyId: ID, url: "https://www.nordlicht-maschinenbau.de/", phone: null, updatedAt: new Date("2026-11-21T09:00:00Z") }],
  websiteUrteile: [{ companyId: ID, matchIndex: 0, confidence: "high", candidatesConsidered: 6, judgedAt: new Date("2026-11-21T09:00:00Z") }],
  profilUrls: [], ...f,
});
const fakt = (field, value, quelle, f = {}) => ({ personId: "k1", companyId: ID, scopeCompanyId: field === "linkedinUrl" ? "" : ID, field, value, lastSeen: new Date("2026-12-02T09:00:00Z"), quelle, belegUrl: null, ...f });
await pruefe("Mail-Adresse mit jedem Prüfstand", () => {
  const faelle = [
    ["agent:website", "bestätigt", true, /^Firmenwebsite, Stand 02\.12\.2026$/],
    ["pattern:smtp", "bestätigt", true, /abgeleitet \(E-Mail-Muster\), vom Mail-Server bestätigt/],
    ["pattern:reply", "bestätigt", true, /Antwort von dieser Adresse erhalten/],
    ["zuordnung:smtp", "bestätigt", true, /Firmenadresse, der Person zugeordnet, vom Mail-Server bestätigt/],
    ["pattern:catchall", "wahrscheinlich", true, /Mail-Server nimmt jede Adresse an/],
    ["pattern:offen", "ungeprüft", true, /Prüfung beim Mail-Server nicht möglich/],
    ["pattern:abgelehnt", "abgelehnt", false, /vom Mail-Server abgelehnt/],
  ];
  for (const [quelle, status, vorhanden, text] of faelle) {
    assert.equal(emailPruefstand(quelle), status, quelle);
    const w = bilde(kontaktFall([fakt("email", "anna.becker@nordlicht-maschinenbau.de", quelle)]), 4).personen[0].werte;
    assert.equal(w["kontakt.emailStatus"].wert, status, quelle);
    assert.equal(w["kontakt.email"].wert, vorhanden, `${quelle}: Adresse vorhanden`);
    assert.match(w["kontakt.emailStatus"].quelle, text, quelle);
  }
  const text = JSON.stringify(bilde(kontaktFall([fakt("email", "anna.becker@nordlicht-maschinenbau.de", "pattern:smtp")]), 4));
  assert.ok(!text.includes("anna.becker@"), "die Adresse selbst gehört nicht in ein Ja-Nein-Feld");
});
await pruefe("mehrere Adressen: die belastbarste zählt; nur abgelehnte: keine verwendbare Adresse", () => {
  const w = bilde(kontaktFall([fakt("email", "a.becker@nordlicht-maschinenbau.de", "pattern:abgelehnt"), fakt("email", "anna.becker@nordlicht-maschinenbau.de", "pattern:catchall"), fakt("email", "becker@nordlicht-maschinenbau.de", "pattern:offen")]), 4).personen[0].werte;
  assert.equal(w["kontakt.emailStatus"].wert, "wahrscheinlich");
  assert.equal(w["kontakt.email"].wert, true);
  const nur = bilde(kontaktFall([fakt("email", "a.becker@nordlicht-maschinenbau.de", "pattern:abgelehnt")]), 4).personen[0].werte;
  assert.equal(nur["kontakt.email"].wert, false);
  assert.match(nur["kontakt.email"].hinweis, /abgelehnt/);
});
await pruefe("Adresse einer anderen Firma zählt nicht, außer die Domain passt zur Website", () => {
  const fremd = bilde(kontaktFall([fakt("email", "anna@andere-firma.de", "agent:website", { companyId: "DE_X", scopeCompanyId: "DE_X" })]), 4).personen[0].werte;
  assert.equal(fremd["kontakt.email"].wert, false);
  assert.equal(fremd["kontakt.emailStatus"].wert, null);
  const passt = bilde(kontaktFall([fakt("email", "anna@nordlicht-maschinenbau.de", "agent:website", { companyId: "DE_X", scopeCompanyId: "DE_X" })]), 4).personen[0].werte;
  assert.equal(passt["kontakt.email"].wert, true);
});
await pruefe("LinkedIn: sicher nur mit geprüftem Bezug zur Firma", () => {
  const profil = "https://www.linkedin.com/in/anna-becker-123";
  const lese = (quelle, pruefung) => bilde(kontaktFall([fakt("linkedinUrl", profil, quelle)], { profilPruefungen: pruefung ? [{ personId: "k1", companyId: ID, value: pruefung, observedAt: new Date("2026-12-05T09:00:00Z") }] : [] }), 4).personen[0].werte;
  const suche = lese("search:linkedin_lookup");
  assert.equal(suche["kontakt.linkedin"].wert, true);
  assert.equal(suche["kontakt.linkedin"].quelleUrl, profil);
  assert.equal(suche["kontakt.linkedinSicher"].wert, null);
  assert.match(suche["kontakt.linkedinSicher"].hinweis, /Websuche; geprüft ist nur der Name/);
  assert.equal(lese("apify:company-profile")["kontakt.linkedinSicher"].wert, null);
  assert.match(lese("apify:company-profile")["kontakt.linkedinSicher"].hinweis, /noch nicht einzeln geprüft/);
  assert.equal(lese("agent:linkedin_lookup")["kontakt.linkedinSicher"].wert, null);
  const geprueft = lese("apify:company-profile", "bestaetigt 2026-12-05 · Nordlicht Maschinenbau GmbH");
  assert.equal(geprueft["kontakt.linkedinSicher"].wert, true);
  assert.match(geprueft["kontakt.linkedinSicher"].quelle, /Profil-Prüfung vom 05\.12\.2026/);
  assert.equal(lese("agent:person_recherche")["kontakt.linkedinSicher"].wert, true);
  assert.equal(lese("user:angabe")["kontakt.linkedinSicher"].wert, true);
  const weg = lese("agent:person_recherche", "nicht_gefunden 2026-12-05");
  assert.equal(weg["kontakt.linkedinSicher"].wert, null, "eine spätere Prüfung ohne Fund hebt die Sicherheit auf");
  assert.match(weg["kontakt.linkedinSicher"].hinweis, /fand das Profil nicht/);
  const ohne = bilde(kontaktFall([]), 4).personen[0].werte;
  assert.equal(ohne["kontakt.linkedin"].wert, false);
  assert.equal(ohne["kontakt.linkedinSicher"].wert, null);
});
await pruefe("Telefon: Durchwahl der Person, sonst Zentrale, sonst nein", () => {
  assert.equal(bilde(kontaktFall([fakt("phone", "+49 521 123456-12", "agent:website")]), 4).personen[0].werte["kontakt.telefon"].hinweis, undefined);
  const zentrale = bilde(kontaktFall([], { firmenTelefon: [{ companyId: ID, value: "+49 521 123456-0" }] }), 4).personen[0].werte["kontakt.telefon"];
  assert.equal(zentrale.wert, true);
  assert.match(zentrale.hinweis, /Zentrale/);
  assert.equal(bilde(kontaktFall([]), 4).personen[0].werte["kontakt.telefon"].wert, false);
});
await pruefe("Zuordnung Kontakt zu Registerperson über den Namen: Titel, Umlaute, zweiter Vorname", () => {
  const fall = (register, kontakt) => bilde(kontaktFall([fakt("email", "x@nordlicht-maschinenbau.de", "agent:website")], { personen: [person(register[0], register[1], "1970-03-01")], kontaktPersonen: [{ companyId: ID, personId: "k1", fullName: kontakt, isCurrent: true }] }), 4).personen[0].werte["kontakt.email"].wert;
  assert.equal(fall(["Jürgen", "Müller"], "Prof. Dr. Juergen Mueller"), true);
  assert.equal(fall(["Hans Peter", "Groß"], "Hans Gross"), true);
  assert.equal(fall(["Anna", "Becker"], "Anne Becker"), false, "anderer Vorname ist eine andere Person");
  assert.equal(fall(["Anna", "Becker"], "Becker"), false, "nur der Nachname reicht nicht");
});
await pruefe("Person nicht in den Kontaktdaten, ausgeschieden, oder Name doppelt: kein falscher Treffer", () => {
  const fehlt = bilde(kontaktFall([], { kontaktPersonen: [] }), 4).personen[0].werte;
  assert.equal(fehlt["kontakt.email"].wert, false);
  assert.match(fehlt["kontakt.email"].hinweis, /nicht in den Kontaktdaten/);
  // PM-2027-0135: Wer im Registerblatt als Leitung steht, ist nicht ausgeschieden, egal was eine Kontaktquelle beendet hat.
  const beendet = (mehr = {}) => bilde(kontaktFall([fakt("email", "anna.becker@nordlicht-maschinenbau.de", "agent:website")], { kontaktPersonen: [{ companyId: ID, personId: "k1", fullName: "Anna Becker", isCurrent: false }], ...mehr }), 4).personen[0].werte;
  assert.equal(beendet()["kontakt.email"].wert, true, "das Register führt die Person, die beendete Beschäftigung gilt nicht");
  assert.equal(beendet({ personen: [person("Anna", "Becker", "1970-03-01", { rolle: "Prokurist/in" })] })["kontakt.email"]?.wert ?? false, false, "Prokura schützt nicht");
  const doppelt = bilde(kontaktFall([fakt("email", "anna.becker@nordlicht-maschinenbau.de", "agent:website")], { personen: [person("Anna", "Becker", "1970-03-01"), person("Anna", "Becker", "1995-03-01")] }), 4);
  assert.equal(doppelt.personen.length, 2);
  for (const p of doppelt.personen) assert.equal(p.werte["kontakt.email"].wert, null);
  const zwei = bilde(kontaktFall([fakt("email", "anna.becker@nordlicht-maschinenbau.de", "agent:website", { personId: "k2" })], { kontaktPersonen: [{ companyId: ID, personId: "k1", fullName: "Anna Becker", isCurrent: true }, { companyId: ID, personId: "k2", fullName: "Anna Becker", isCurrent: true }] }), 4).personen[0].werte;
  assert.equal(zwei["kontakt.email"].wert, true, "doppelt angelegter Kontakt gleichen Namens: Angaben beider Datensätze");
});
await pruefe("Stand der Kontaktstufe; ohne Abruf fehlen die Kontaktfelder", () => {
  const nie = bilde(kontaktFall([], { kontaktFirmen: [], kontaktPersonen: [] }), 4);
  assert.equal(nie.stand[4], "fehlt");
  assert.equal(nie.personen[0].werte["kontakt.email"], undefined);
  assert.equal(bilde(kontaktFall([], { kontaktFirmen: [], fortschritt: [{ companyId: ID, producer: "company-contact", offenAt: new Date("2026-12-12T09:00:00Z") }] }), 4).stand[4], "laeuft");
  const leer = bilde(kontaktFall([], { kontaktFirmen: [], kontaktPersonen: [], fortschritt: [{ companyId: ID, producer: "company-contact", fertigAt: new Date("2026-12-10T09:00:00Z") }] }), 4);
  assert.equal(leer.stand[4], "da", "gelaufen, nichts gefunden");
  assert.equal(leer.personen[0].werte["kontakt.email"].wert, false);
  const aus = bilde(kontaktFall([fakt("email", "anna.becker@nordlicht-maschinenbau.de", "agent:website")], { funktionen: { kontakte: false } }), 4);
  assert.equal(aus.stand[4], "nicht_moeglich");
  assert.equal(aus.personen[0].werte["kontakt.email"].wert, null);
  assert.equal(aus.werte["firma.website"].wert, true, "die Website ist keine Kontaktangabe einer Person");
});
await pruefe("Website: gefunden mit Urteil, nicht gefunden, nie gesucht", () => {
  const da = bilde(kontaktFall([]), 4).werte["firma.website"];
  assert.equal(da.wert, true);
  assert.equal(da.quelle, "Website-Suche, Urteil vom 21.11.2026 (Sicherheit hoch)");
  assert.equal(da.quelleUrl, "https://www.nordlicht-maschinenbau.de/");
  const keine = bilde(kontaktFall([], { websites: [], websiteUrteile: [{ companyId: ID, matchIndex: null, confidence: null, candidatesConsidered: 4, judgedAt: new Date("2026-11-21T09:00:00Z") }] }), 4).werte["firma.website"];
  assert.equal(keine.wert, false);
  assert.match(keine.hinweis, /Kein Suchtreffer passte/);
  assert.equal(bilde(kontaktFall([], { websites: [], websiteUrteile: [] }), 4).werte["firma.website"], undefined);
  const profil = bilde(kontaktFall([], { websites: [], websiteUrteile: [], profilUrls: [{ companyId: ID, url: "https://nordlicht-maschinenbau.de" }] }), 4).werte["firma.website"];
  assert.equal(profil.wert, true);
  assert.equal(profil.quelle, "Firmenprofil");
});
await pruefe("jedes gesetzte Feld steht im Katalog, auf der richtigen Ebene, mit Quelle oder Hinweis", () => {
  const d = bilde(kontaktFall([fakt("email", "anna.becker@nordlicht-maschinenbau.de", "pattern:smtp"), fakt("linkedinUrl", "https://www.linkedin.com/in/anna-becker-123", "agent:person_recherche")], {
    personen: [person("Anna", "Becker", "1970-03-01", { bestelltAm: "2015-06-01" })],
    listenStand: [liste("LISTE")], beteiligungen: [anteil({ personName: "Anna Becker", geburtsdatum: "1970-03-01", prozent: "100.0000" })],
    abschluesse: new Map([[ID, [abschluss(2023, { bilanzsumme: kz(600_000, 2023) })]]]),
  }), 4);
  const katalog = new Map(FELDER.map((f) => [f.id, f]));
  const istPerson = (id) => id.startsWith("person.") || id.startsWith("kontakt.");
  for (const [id, w] of Object.entries(d.werte)) {
    assert.ok(katalog.has(id), `${id} steht nicht im Katalog`);
    assert.ok(!istPerson(id), `${id} gehört zur Person`);
    assert.ok(w.quelle || w.hinweis, `${id} ohne Quelle und Hinweis`);
    if (w.wert === null) assert.ok(w.hinweis, `${id}: null ohne Hinweis`);
  }
  for (const [id, w] of Object.entries(d.personen[0].werte)) {
    assert.ok(katalog.has(id) && istPerson(id), `${id} gehört nicht zur Person`);
    assert.ok(w.quelle || w.hinweis, `${id} ohne Quelle und Hinweis`);
    if (w.wert === null) assert.ok(w.hinweis, `${id}: null ohne Hinweis`);
    assert.ok((w.quelle ?? "").length <= 300 && (w.hinweis ?? "").length <= 400);
  }
  const gesetzt = new Set([...Object.keys(d.werte), ...Object.keys(d.personen[0].werte)]);
  assert.deepEqual(FELDER.map((f) => f.id).filter((id) => !gesetzt.has(id)), [], "bei vollständigen Daten ist jedes Katalogfeld gesetzt");
  assert.deepEqual(d.stand, { 0: "da", 1: "da", 2: "da", 3: "da", 4: "da" });
});

// ── Teil 2: Lesen gegen PGlite ────────────────────────────────────────────────

console.log("Ansprechpartner aus den Kontakten");
const bildeK = (roh, bisStufe) => bildeFirmenDaten([ID], roh, { bisStufe, heute: HEUTE, jetzt: JETZT, personenAus: "kontakte" }).get(ID);
const kontakt = (personId, fullName, title, f = {}) => ({ companyId: ID, personId, fullName, isCurrent: true, lastSeen: new Date("2026-12-02T09:00:00Z"), title, department: null, ...f });
await pruefe("jede aktuelle Person mit Position ist Kandidat; Registerangaben nur bei sicherer Zuordnung", () => {
  const d = bildeK(kontaktFall([fakt("email", "anna.becker@nordlicht-maschinenbau.de", "agent:website"), fakt("email", "c.dorn@nordlicht-maschinenbau.de", "pattern:smtp", { personId: "k7" })], {
    kontaktAlle: [kontakt("k1", "Dr. Anna Becker", "Geschäftsführerin"), kontakt("k7", "Carla Dorn", "Leiterin Einkauf", { department: "Einkauf" }), kontakt("k7", "Carla Dorn", "Head of Procurement")],
  }), 4);
  assert.equal(d.personenAus, "kontakte");
  assert.deepEqual(d.personen.map((p) => p.name).sort(), ["Carla Dorn", "Dr. Anna Becker"]);
  const carla = kandidat(d, "Carla Dorn");
  assert.equal(carla.personId, "k7");
  assert.equal(carla.werte["person.position"].wert, "Leiterin Einkauf; Head of Procurement");
  assert.match(carla.werte["person.position"].hinweis, /Abteilung: Einkauf/);
  assert.equal(carla.werte["kontakt.email"].wert, true); assert.equal(carla.werte["kontakt.emailStatus"].wert, "bestätigt");
  assert.equal(carla.werte["person.alter"], undefined, "keine Registerperson: kein Alter");
  const anna = kandidat(d, "Dr. Anna Becker");
  assert.equal(anna.werte["person.alter"].wert, 56, "dieselbe Person steht im Register: ihr Alter kommt von dort");
  assert.equal(anna.werte["person.position"].wert, "Geschäftsführerin");
  assert.equal(anna.werte["kontakt.email"].wert, true);
});
await pruefe("ohne Kontaktdaten gibt es keine Kandidaten; die Quelle der Personen ist dann Stufe 4", () => {
  const ohne = bildeK(kontaktFall([], { kontaktFirmen: [], kontaktPersonen: [], kontaktAlle: [], frische: [], fortschritt: [] }), 4);
  assert.equal(ohne.personenAus, "kontakte"); assert.equal(ohne.personen.length, 0); assert.equal(ohne.stand[4], "fehlt");
  const frueh = bildeK(kontaktFall([], { kontaktAlle: [kontakt("k7", "Carla Dorn", "Leiterin Einkauf")] }), 1);
  assert.equal(frueh.personen.length, 0, "bis Stufe 1 gelesen: Kontakte sind noch nicht dabei");
  // Ohne die Einstellung bleibt alles wie bisher: Personen des Registerblatts.
  const register = bilde(kontaktFall([], { kontaktAlle: [kontakt("k7", "Carla Dorn", "Leiterin Einkauf")] }), 4);
  assert.equal(register.personenAus, undefined); assert.deepEqual(register.personen.map((p) => p.name), ["Anna Becker"]);
});
await pruefe("Kriterium auf die Position wählt den passenden Kontakt; ohne Kontaktdaten ist die Quelle offen, nicht die Prüfliste", () => {
  const strecke = { kriterien: [{ id: "pos", feld: "person.position", vergleich: "enthaelt", wert: "Einkauf", muss: true }, { id: "mail", feld: "kontakt.email", vergleich: "vorhanden", muss: true }], scoring: null };
  const d = bildeK(kontaktFall([fakt("email", "c.dorn@nordlicht-maschinenbau.de", "pattern:smtp", { personId: "k7" })], { kontaktAlle: [kontakt("k1", "Dr. Anna Becker", "Geschäftsführerin"), kontakt("k7", "Carla Dorn", "Leiterin Einkauf")] }), 4);
  const r = KR.pruefe(strecke, d, { heute: HEUTE });
  assert.equal(r.urteil, "erfuellt"); assert.equal(r.person.name, "Carla Dorn");
  const keiner = KR.pruefe(strecke, bildeK(kontaktFall([], { kontaktAlle: [kontakt("k1", "Dr. Anna Becker", "Geschäftsführerin")] }), 4), { heute: HEUTE });
  assert.equal(keiner.urteil, "ausgeschieden");
  assert.equal(keiner.ergebnisse.find((e) => e.id === "pos").status, "nicht_erfuellt");
  assert.equal(keiner.ergebnisse.find((e) => e.id === "pos").wert, "Geschäftsführerin");
  const zwei = KR.pruefe(strecke, bildeK(kontaktFall([], { kontaktAlle: [kontakt("k1", "Dr. Anna Becker", "Geschäftsführerin"), kontakt("k8", "Emil Frank", "Leiter Vertrieb")] }), 4), { heute: HEUTE });
  assert.match(zwei.ergebnisse.find((e) => e.id === "pos").hinweis, /Geprüft: 2 Kontakte der Firma/);
  const ohne = KR.pruefe(strecke, bildeK(kontaktFall([], { kontaktFirmen: [], kontaktPersonen: [], kontaktAlle: [], frische: [], fortschritt: [] }), 4), { heute: HEUTE });
  assert.equal(ohne.urteil, "offen"); assert.equal(ohne.naechsteStufe, 4);
  const leer = KR.pruefe(strecke, bildeK(kontaktFall([], { kontaktAlle: [] }), 4), { heute: HEUTE });
  assert.equal(leer.urteil, "pruefliste");
  assert.match(leer.ergebnisse.find((e) => e.id === "pos").hinweis, /keine aktuelle Person mit Position/);
});

console.log("Lesen (PGlite)");
const zaehler = { stamm: 0, register: 0, kontakt: 0, rest: 0, dienst: 0 };
const alsQuelle = (db, name) => ({ query: async (sql, werte) => { zaehler[name]++; return { rows: (await db.query(sql, werte)).rows }; } });
const stammDb = new PGlite();
const kontaktDb = new PGlite();
const restDb = new PGlite();
await stammDb.exec(`
CREATE TABLE "Person" (id TEXT PRIMARY KEY, vorname TEXT NOT NULL, nachname TEXT NOT NULL, geburtsdatum DATE);
CREATE TABLE "PersonRole" (id SERIAL PRIMARY KEY, "personId" TEXT NOT NULL, "companyId" TEXT NOT NULL, rolle TEXT NOT NULL, von DATE, bis DATE);
CREATE TABLE "ShareholderListCheck" ("companyId" TEXT PRIMARY KEY, "geprueftAt" TIMESTAMP(3) NOT NULL, "listeDatum" DATE, ergebnis TEXT NOT NULL, "stammkapitalEur" DECIMAL(18,2));
CREATE TABLE "Shareholding" (id SERIAL PRIMARY KEY, "companyId" TEXT NOT NULL, "listeDatum" DATE NOT NULL, typ TEXT NOT NULL, "personId" TEXT, "personName" TEXT, geburtsdatum DATE,
  "gesellschafterCompanyId" TEXT, "gesellschafterFirmaText" TEXT, "nennbetragEur" DECIMAL(18,2), prozent DECIMAL(9,4), unsicher BOOLEAN NOT NULL DEFAULT false);
INSERT INTO "Person" VALUES ('p_anna','Anna','Becker','1970-03-01'), ('p_dora','Dora','Ernst','1981-01-09'), ('p_alt','Alt','Vorgänger','1950-01-01'), ('p_juergen','Jürgen','Müller','1964-12-24');
INSERT INTO "PersonRole" ("personId","companyId",rolle,bis) VALUES ('p_anna','${ID}','GESCHAEFTSFUEHRER',NULL), ('p_alt','${ID}','GESCHAEFTSFUEHRER','2020-01-01'), ('p_anna','${ID}','GESELLSCHAFTER',NULL), ('p_juergen','${ID}','REGISTERPERSON',NULL);
INSERT INTO "ShareholderListCheck" VALUES ('${ID}','2026-11-20 09:20:00','2024-05-03','LISTE',25000.00), ('DE_B','2026-11-20 09:20:00',NULL,'KEINE',NULL);
INSERT INTO "Shareholding" ("companyId","listeDatum",typ,"personId","personName",geburtsdatum,prozent,"nennbetragEur") VALUES
  ('${ID}','2024-05-03','PERSON','p_anna','Anna Becker','1970-03-01',60,15000), ('${ID}','2024-05-03','PERSON','p_dora','Dora Ernst','1981-01-09',40,10000),
  ('${ID}','2019-01-01','PERSON','p_alt','Alt Vorgänger','1950-01-01',100,25000);
`);
await restDb.exec(`
CREATE TABLE "StructuredContent" ("companyId" TEXT PRIMARY KEY, name TEXT NOT NULL, "legalForm" TEXT NOT NULL, "shareCapital" DECIMAL(10,2), "zipCode" TEXT NOT NULL, city TEXT NOT NULL, "foundingYear" INT, "updatedAt" TIMESTAMP(3) NOT NULL);
CREATE TABLE "ManagingDirector" (id SERIAL PRIMARY KEY, "firstName" TEXT NOT NULL, "lastName" TEXT NOT NULL, "birthDay" TIMESTAMP(3), city TEXT, "companyId" TEXT NOT NULL);
CREATE TABLE "CompanySerp" ("companyId" TEXT PRIMARY KEY, url TEXT, phone TEXT, "updatedAt" TIMESTAMP(3) NOT NULL);
CREATE TABLE "CompanyProfile" (id TEXT PRIMARY KEY, url TEXT);
CREATE TABLE "EntityProgress" ("transactionId" TEXT, "companyId" TEXT, producer TEXT, state TEXT, "updatedAt" TIMESTAMP(3), PRIMARY KEY ("transactionId","companyId",producer));
CREATE TABLE "ContentFreshness" ("companyId" TEXT, stage TEXT, "updatedAt" TIMESTAMP(3), PRIMARY KEY ("companyId", stage));
CREATE TABLE "StructuredContentStale" ("companyId" TEXT PRIMARY KEY, seit TIMESTAMP(3), grund TEXT);
CREATE TABLE "VerflechtungBesuch" (kontext TEXT, "companyId" TEXT, tiefe INT, status TEXT, "aktualisiertAt" TIMESTAMP(3), PRIMARY KEY (kontext, "companyId"));
CREATE TABLE "WebsiteJudgment" ("companyId" TEXT PRIMARY KEY, "matchIndex" INT, confidence TEXT, "candidatesConsidered" INT, "judgedAt" TIMESTAMP(3));
INSERT INTO "StructuredContent" VALUES ('${ID}','Nordlicht Maschinenbau GmbH','Gesellschaft mit beschränkter Haftung',25000.00,'33602','Bielefeld',2009,'2026-11-20 09:15:00');
INSERT INTO "ManagingDirector" ("firstName","lastName","birthDay",city,"companyId") VALUES ('Anna','Becker','1970-03-01 00:00:00','Bielefeld','${ID}'), ('Jürgen','Müller','1964-12-24 00:00:00','Herford','${ID}');
INSERT INTO "CompanySerp" VALUES ('${ID}','https://www.nordlicht-maschinenbau.de/','+49 521 123456-0','2026-11-21 09:00:00');
INSERT INTO "EntityProgress" VALUES ('t1','${ID}','structured-content','completed','2026-11-20 09:15:00'), ('t1','${ID}','company-contact','completed','2026-12-02 09:00:00'),
  ('t2','DE_B','structured-content','in_progress',NOW()), ('t2','DE_B','company-publication','pending',NOW());
INSERT INTO "ContentFreshness" VALUES ('${ID}','company-contact','2026-12-02 09:00:00');
INSERT INTO "WebsiteJudgment" VALUES ('${ID}',0,'high',6,'2026-11-21 09:00:00');
`);
await kontaktDb.exec(`
CREATE TABLE "Company" (id TEXT PRIMARY KEY, name TEXT, "websiteUrl" TEXT, "updatedAt" TIMESTAMP(3) NOT NULL);
CREATE TABLE "Person" (id TEXT PRIMARY KEY, "fullName" TEXT NOT NULL);
CREATE TABLE "Employment" (id TEXT PRIMARY KEY, "personId" TEXT NOT NULL, "companyId" TEXT NOT NULL, title TEXT, "isCurrent" BOOLEAN NOT NULL DEFAULT true, "lastSeen" TIMESTAMP(3) NOT NULL, department TEXT);
CREATE TABLE "EmploymentSource" (id TEXT PRIMARY KEY, "employmentId" TEXT NOT NULL, source TEXT, url TEXT);
CREATE TABLE "Observation" (id TEXT PRIMARY KEY, "entityType" TEXT, "entityId" TEXT, field TEXT, value TEXT, source TEXT, "evidenceUrl" TEXT, "observedAt" TIMESTAMP(3), "companyId" TEXT, "personId" TEXT);
CREATE TABLE "Fact" (id TEXT PRIMARY KEY, "entityType" TEXT, "entityId" TEXT, field TEXT, value TEXT, status TEXT DEFAULT 'ACTIVE', "lastSeen" TIMESTAMP(3), "lastObsId" TEXT, "companyId" TEXT, "personId" TEXT, "scopeCompanyId" TEXT DEFAULT '');
INSERT INTO "Company" VALUES ('${ID}','Nordlicht Maschinenbau GmbH',NULL,'2026-12-02 09:00:00');
INSERT INTO "Person" VALUES ('k1','Dr. Anna Becker'), ('k2','Juergen Mueller'), ('k3','Zoe Fremd'), ('k4','Max Beckermann');
INSERT INTO "Employment" VALUES ('e1','k1','${ID}','Geschäftsführerin',true,'2026-12-02 09:00:00'), ('e2','k2','${ID}','Geschäftsführer',true,'2026-12-02 09:00:00'),
  ('e3','k3','${ID}','Vertrieb',true,'2026-12-02 09:00:00'), ('e4','k4','${ID}','Einkauf',true,'2026-12-02 09:00:00');
INSERT INTO "Observation" VALUES ('o1','PERSON','k1','email','anna.becker@nordlicht-maschinenbau.de','pattern:smtp',NULL,'2026-12-02 09:00:00','${ID}','k1'),
  ('o2','PERSON','k1','linkedinUrl','https://www.linkedin.com/in/anna-becker-123','apify:company-profile','https://www.linkedin.com/company/nordlicht','2026-12-02 09:00:00','${ID}','k1'),
  ('o3','PERSON','k1','linkedin:pruefung','gesperrt 2026-12-03','linkedin:oeffentlich',NULL,'2026-12-03 09:00:00','${ID}','k1'),
  ('o4','PERSON','k1','linkedin:pruefung','bestaetigt 2026-12-05 · Nordlicht Maschinenbau GmbH','linkedin:oeffentlich',NULL,'2026-12-05 09:00:00','${ID}','k1'),
  ('o5','PERSON','k2','email','j.mueller@nordlicht-maschinenbau.de','pattern:catchall',NULL,'2026-12-02 09:00:00','${ID}','k2');
INSERT INTO "Fact" VALUES ('f1','PERSON','k1','email','anna.becker@nordlicht-maschinenbau.de','ACTIVE','2026-12-02 09:00:00','o1','${ID}','k1','${ID}'),
  ('f2','PERSON','k1','linkedinUrl','https://www.linkedin.com/in/anna-becker-123','ACTIVE','2026-12-02 09:00:00','o2','${ID}','k1',''),
  ('f3','PERSON','k2','email','j.mueller@nordlicht-maschinenbau.de','ACTIVE','2026-12-02 09:00:00','o5','${ID}','k2','${ID}'),
  ('f4','PERSON','k2','email','alt@nordlicht-maschinenbau.de','INACTIVE','2026-10-02 09:00:00',NULL,'${ID}','k2','${ID}'),
  ('f5','COMPANY','${ID}','phone','+49 521 123456-0','ACTIVE','2026-12-02 09:00:00',NULL,'${ID}',NULL,'');
`);
const stammdaten = async (ids) => { zaehler.dienst++; return [firma(), firma({ companyId: "DE_B", name: "Bergblick Handel GmbH", location: "Herford" })].filter((x) => ids.includes(x.companyId)); };
const quellen = {
  stammdaten,
  stammdatenDb: alsQuelle(stammDb, "stamm"), register: alsQuelle(restDb, "register"), kontakt: alsQuelle(kontaktDb, "kontakt"),
  website: alsQuelle(restDb, "rest"), profil: alsQuelle(restDb, "rest"), gateway: alsQuelle(restDb, "rest"),
  abschluesse: async (ids) => { zaehler.dienst++; return new Map(ids.includes(ID) ? [[ID, [abschluss(2023, { bilanzsumme: kz(600_000, 2023), jahresergebnis: kz(12_000, 2023) })]]] : []); },
  funktionen: async () => ({}),
};
const lade = (ids, bisStufe, q = quellen) => ladeFelder(ids, { bisStufe, actorId: "anna", tenantId: "t1", heute: HEUTE, jetzt: JETZT }, q);

await pruefe("Stufe 0 braucht nur die Stammdaten, keine Datenbank", async () => {
  for (const k of Object.keys(zaehler)) zaehler[k] = 0;
  const m = await lade([ID, "DE_B", "DE_UNBEKANNT"], 0);
  assert.deepEqual(zaehler, { stamm: 0, register: 0, kontakt: 0, rest: 0, dienst: 1 });
  assert.equal(m.size, 3);
  assert.equal(m.get("DE_UNBEKANNT").stand[0], "fehlt");
  assert.equal(m.get("DE_B").werte["firma.ort"].wert, "Herford");
});
await pruefe("ManagingDirector ohne Spalte bestelltAm: die Abfrage läuft trotzdem", async () => {
  const d = (await lade([ID], 2)).get(ID);
  assert.equal(d.personen.length, 2);
  assert.equal(d.personen[0].werte["person.rolleSeitJahre"], undefined);
});
await restDb.exec(`ALTER TABLE "ManagingDirector" ADD COLUMN "bestelltAm" DATE; UPDATE "ManagingDirector" SET "bestelltAm" = '2015-06-01' WHERE "lastName" = 'Becker';`);
let abfragenEine = 0;
await pruefe("alle Stufen für eine Firma, aus den Tabellen gelesen", async () => {
  for (const k of Object.keys(zaehler)) zaehler[k] = 0;
  const d = (await lade([ID], 4)).get(ID);
  abfragenEine = Object.values(zaehler).reduce((a, b) => a + b, 0);
  assert.deepEqual(d.stand, { 0: "da", 1: "da", 2: "da", 3: "da", 4: "da" });
  assert.equal(d.werte["firma.gruendungsjahr"].wert, 2009);
  assert.equal(d.werte["firma.stammkapital"].wert, 25000);
  assert.equal(d.werte["firma.gesellschafter"].wert, 2, "nur die neueste Liste zählt");
  assert.equal(d.werte["finanzen.bilanzsumme"].wert, 600_000);
  assert.equal(d.werte["firma.website"].wert, true);
  const anna = kandidat(d, "Anna Becker");
  assert.equal(anna.personId, "p_anna");
  assert.equal(anna.werte["person.alter"].wert, 56);
  assert.equal(anna.werte["person.rolleSeitJahre"].wert, 11);
  assert.equal(anna.werte["person.istGesellschafter"].wert, true);
  assert.equal(anna.werte["person.anteilProzent"].wert, 60);
  assert.equal(anna.werte["person.beherrschend"].wert, true);
  assert.equal(anna.werte["kontakt.emailStatus"].wert, "bestätigt");
  assert.equal(anna.werte["kontakt.linkedin"].wert, true);
  assert.equal(anna.werte["kontakt.linkedinSicher"].wert, true, "die jüngste Profil-Prüfung zählt");
  assert.equal(anna.werte["kontakt.telefon"].wert, true);
  const juergen = kandidat(d, "Jürgen Müller");
  assert.equal(juergen.personId, "p_juergen", "Kennung auch, wenn die Rolle in den Stammdaten nicht bekannt ist (PM-2027-0132)");
  assert.equal(juergen.werte["person.alter"].wert, 61, "Geburtstag am 24.12. steht noch aus");
  assert.equal(juergen.werte["person.istGesellschafter"].wert, false);
  assert.equal(juergen.werte["kontakt.emailStatus"].wert, "wahrscheinlich", "Kontakt „Juergen Mueller“ gehört zu „Jürgen Müller“; die inaktive Adresse zählt nicht");
  assert.equal(juergen.werte["kontakt.linkedin"].wert, false);
  assert.equal(juergen.kontakt.name, "Juergen Mueller", "Name des Eintrags in den Kontakten, damit ein Nachtrag keinen zweiten anlegt");
  assert.match(juergen.werte["person.rolleSeitJahre"].hinweis, /kein Bestelldatum/);
});
await pruefe("Ansprechpartner aus den Kontakten, aus den Tabellen gelesen: alle aktuellen Personen mit Position", async () => {
  const d = (await ladeFelder([ID], { bisStufe: 4, actorId: "anna", tenantId: "t1", heute: HEUTE, jetzt: JETZT, personenAus: "kontakte" }, quellen)).get(ID);
  assert.equal(d.personenAus, "kontakte");
  assert.deepEqual(d.personen.map((x) => x.name).sort(), ["Dr. Anna Becker", "Juergen Mueller", "Max Beckermann", "Zoe Fremd"]);
  assert.equal(kandidat(d, "Max Beckermann").werte["person.position"].wert, "Einkauf");
  assert.equal(kandidat(d, "Zoe Fremd").werte["person.alter"], undefined);
  assert.equal(kandidat(d, "Dr. Anna Becker").werte["person.position"].wert, "Geschäftsführerin");
  assert.equal(kandidat(d, "Dr. Anna Becker").werte["kontakt.email"].wert, true);
});
await pruefe("zweite Firma: Lauf unterwegs, keine Liste hinterlegt", async () => {
  const d = (await lade([ID, "DE_B"], 4)).get("DE_B");
  assert.equal(d.stand[1], "laeuft");
  assert.equal(d.stand[2], "da", "KEINE ist ein Ergebnis");
  assert.equal(d.stand[3], "laeuft");
  assert.equal(d.stand[4], "fehlt");
  assert.deepEqual(d.personen, []);
});
await pruefe("kein N+1: 150 Firmen brauchen so viele Abfragen wie eine", async () => {
  for (const k of Object.keys(zaehler)) zaehler[k] = 0;
  const viele = [ID, "DE_B", ...Array.from({ length: 148 }, (_, i) => `DE_X_HRB_${i}`)];
  const m = await lade(viele, 4);
  assert.equal(m.size, 150);
  assert.equal(Object.values(zaehler).reduce((a, b) => a + b, 0), abfragenEine, JSON.stringify(zaehler));
  assert.ok(abfragenEine <= 20, `${abfragenEine} Abfragen`);
});
await pruefe("abgeschaltete Vorgaben: Listen und Kontakte werden gar nicht erst gelesen", async () => {
  for (const k of Object.keys(zaehler)) zaehler[k] = 0;
  const d = (await lade([ID], 4, { ...quellen, funktionen: async () => ({ verflechtungen: false, kontakte: false }) })).get(ID);
  assert.equal(zaehler.kontakt, 0);
  assert.equal(zaehler.stamm, 1, "nur die Kennungen der Personen");
  assert.equal(d.stand[2], "nicht_moeglich");
  assert.equal(d.stand[4], "nicht_moeglich");
  assert.equal(kandidat(d, "Anna Becker").werte["person.istGesellschafter"].wert, null);
  assert.equal(kandidat(d, "Anna Becker").werte["kontakt.email"].wert, null);
  assert.equal(kandidat(d, "Anna Becker").werte["person.rolleSeitJahre"].wert, 11, "das Bestelldatum stammt aus dem Register, nicht aus der Liste");
});
await pruefe("mehr als 200 Firmen: Fehler statt halber Antwort; leere Liste: leere Antwort", async () => {
  await assert.rejects(() => ladeRohdaten(Array.from({ length: MAX_FIRMEN + 1 }, (_, i) => `DE_${i}`), { bisStufe: 0, tenantId: "t1" }, quellen), /höchstens 200/);
  assert.equal((await lade([], 4)).size, 0);
  assert.equal((await lade([ID, ID, ""], 0)).size, 1);
});
await pruefe("Ausfall einer Quelle wird nicht zu „nie abgerufen“", async () => {
  await assert.rejects(() => lade([ID], 1, { ...quellen, register: { query: async () => { throw new Error("Verbindung weg"); } } }), /Verbindung weg/);
});

console.log("Sicht des Nutzers");
await pruefe("Bestand, entfernte und ruhende Firmen, Vorgaben der Organisation; nichts wird gefiltert", async () => {
  const q = { gateway: alsQuelle(restDb, "rest"), eigeneFirmen: async () => [ID, "DE_B", "DE_C"], funktionen: async () => ({ kontakte: false }) };
  // Ohne die Tabelle der entfernten Firmen (sie entsteht erst beim ersten Entfernen) gilt: nichts entfernt.
  await restDb.exec(`CREATE TABLE "FirmenZustand" ("actorId" TEXT, "companyId" TEXT, zustand TEXT, PRIMARY KEY ("actorId", "companyId"));
    INSERT INTO "FirmenZustand" VALUES ('anna','DE_B','ruhend'), ('ben','${ID}','ruhend'), ('anna','DE_C','aktiv');`);
  const vorher = await ladeZugang([ID, "DE_B", "DE_C", "DE_FREMD"], { actorId: "anna", tenantId: "t1" }, q);
  assert.deepEqual(vorher, { nichtImBestand: ["DE_FREMD"], ruhend: ["DE_B"], funktionen: { kontakte: false, verflechtungen: true } });
  await restDb.exec(`CREATE TABLE "CompanyTombstone" ("userId" TEXT, "companyId" TEXT, PRIMARY KEY ("userId", "companyId"));
    INSERT INTO "CompanyTombstone" VALUES ('anna','DE_C'), ('ben','${ID}');`);
  const nachher = await ladeZugang([ID, "DE_B", "DE_C", "DE_FREMD"], { actorId: "anna", tenantId: "t1" }, q);
  assert.deepEqual(nachher.nichtImBestand, ["DE_C", "DE_FREMD"], "selbst entfernt zählt nicht mehr zum Bestand; fremde Einträge wirken nicht");
  assert.deepEqual(nachher.ruhend, ["DE_B"]);
});

console.log(fehler ? `\n${fehler} Fehler` : "\nfelder-lader: alle Prüfungen bestanden");
// Wie die anderen PGlite-Tests: ausdruecklich beenden, die Datenbanken im Prozess halten ihn sonst offen.
process.exit(fehler ? 1 : 0);
