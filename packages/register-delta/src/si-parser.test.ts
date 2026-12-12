import { test } from "node:test";
import assert from "node:assert/strict";
import { istSiXml, namenPassen, parseStrukturierterInhalt, rollenKlartexte } from "./si-parser";

const XML = `<?xml version="1.0" encoding="UTF-8"?>
<tns:nachricht.reg.0400003 xmlns:tns="http://www.xjustiz.de">
  <tns:fachdatenRegister>
    <tns:basisdatenRegister>
      <tns:rechtstraeger>
        <tns:bezeichnung.aktuell>QUIKK Software GmbH</tns:bezeichnung.aktuell>
        <tns:rechtsform listURI="urn:xoev-de:xjustiz:codeliste:gds.rechtsform"><!--Gesellschaft mit beschränkter Haftung (GmbH)--><code>221110</code></tns:rechtsform>
        <tns:sitz><tns:ort>Bad Oeynhausen</tns:ort></tns:sitz>
      </tns:rechtstraeger>
      <tns:anschrift>
        <tns:strasse>Hahler Str.</tns:strasse><tns:hausnummer>1 A</tns:hausnummer>
        <tns:postleitzahl>32545</tns:postleitzahl><tns:ort>Bad Oeynhausen</tns:ort>
      </tns:anschrift>
      <tns:gegenstand>Entwicklung von Software &amp; Beratung</tns:gegenstand>
      <tns:kapital><tns:zahl>25000.00</tns:zahl><tns:waehrung>EUR</tns:waehrung></tns:kapital>
      <tns:ersteSatzung><tns:satzungsdatum>2020-11-25</tns:satzungsdatum></tns:ersteSatzung>
      <tns:letzteEintragung>2024-03-01</tns:letzteEintragung>
      <tns:letzteAenderung><tns:aenderungsdatum>2024-03-01</tns:aenderungsdatum></tns:letzteAenderung>
    </tns:basisdatenRegister>
    <tns:beteiligung>
      <tns:beteiligter><tns:natuerlichePerson>
        <tns:vorname>Joyce Marvin</tns:vorname><tns:nachname>Rafflenbeul</tns:nachname>
        <tns:geburtsdatum>1990-01-02</tns:geburtsdatum><tns:anschrift><tns:ort>Herford</tns:ort></tns:anschrift>
      </tns:natuerlichePerson></tns:beteiligter>
    </tns:beteiligung>
    <tns:beteiligung>
      <tns:beteiligter><tns:organisation><tns:bezeichnung.aktuell>Holding GmbH</tns:bezeichnung.aktuell></tns:organisation></tns:beteiligter>
    </tns:beteiligung>
  </tns:fachdatenRegister>
</tns:nachricht.reg.0400003>`;

test("si-parser: liest Kopf, Adresse, Kapital, Gruendungsjahr und Geschaeftsfuehrer", () => {
  const si = parseStrukturierterInhalt(XML);
  assert.ok(si);
  assert.equal(si.name, "QUIKK Software GmbH");
  assert.equal(si.legalForm, "Gesellschaft mit beschränkter Haftung (GmbH)");
  assert.equal(si.street, "Hahler Str.");
  assert.equal(si.houseNumber, "1 A");
  assert.equal(si.zipCode, "32545");
  assert.equal(si.city, "Bad Oeynhausen");
  assert.equal(si.corporatePurpose, "Entwicklung von Software & Beratung");
  assert.equal(si.shareCapital, 25000);
  assert.equal(si.foundingYear, 2020);
  assert.equal(si.lastRegisterEntry, "2024-03-01");
  assert.equal(si.lastRegisterModification, "2024-03-01");
  // Der Auszug nennt hier keine Rolle: beide Felder sind null.
  assert.deepEqual(si.managingDirectors, [{ firstName: "Joyce Marvin", lastName: "Rafflenbeul", birthDay: "1990-01-02", city: "Herford", rolle: null, rollenCode: null }]);
});

test("si-parser: einzelne Beteiligung (kein Array) und unbekannter Rechtsform-Code", () => {
  const xml = XML.replace(/<tns:beteiligung>\s*<tns:beteiligter><tns:organisation>[\s\S]*?<\/tns:beteiligung>/, "")
    .replace("<!--Gesellschaft mit beschränkter Haftung (GmbH)--><code>221110</code>", "<code>999999</code>")
    .replace(/<tns:ersteSatzung>[\s\S]*?<\/tns:ersteSatzung>/, "")
    .replace(/<tns:kapital>[\s\S]*?<\/tns:kapital>/, "");
  const si = parseStrukturierterInhalt(xml);
  assert.ok(si);
  assert.equal(si.managingDirectors.length, 1);
  assert.equal(si.legalForm, "999999");
  assert.equal(si.foundingYear, 2024);
  assert.equal(si.shareCapital, null);
});

test("si-parser: Gruendungsdatum (HRA) geht vor Satzungsdatum", () => {
  const xml = XML.replace("<tns:gegenstand>", "<tns:gruendungsmetadaten><tns:gruendungsdatum>2002-03-22</tns:gruendungsdatum></tns:gruendungsmetadaten><tns:gegenstand>");
  assert.equal(parseStrukturierterInhalt(xml)?.foundingYear, 2002);
});

test("si-parser: kein XML, HTML-Fehlerseite oder ohne Firmenname → null", () => {
  assert.equal(istSiXml("<html><body>Fehler</body></html>"), false);
  assert.equal(parseStrukturierterInhalt("<html><body>Fehler</body></html>"), null);
  assert.equal(parseStrukturierterInhalt("PK nicht xml"), null);
  assert.equal(parseStrukturierterInhalt(XML.replace(/<tns:bezeichnung.aktuell>QUIKK Software GmbH<\/tns:bezeichnung.aktuell>/, "")), null);
});

test("si-parser: Rechtstraeger nur als Beteiligung — nur mit passendem erwarteten Namen", () => {
  // Auszug ohne Basisdaten-Namen: die Firma steht als beteiligte Organisation,
  // daneben eine Gesellschafterin. Ohne erwarteten Namen darf nichts gelesen werden.
  const xml = `<?xml version="1.0"?><tns:n xmlns:tns="http://www.xjustiz.de">
    <tns:basisdatenRegister><tns:gegenstand>Handel</tns:gegenstand>
      <tns:anschrift><tns:strasse>Weg</tns:strasse><tns:hausnummer>2</tns:hausnummer><tns:postleitzahl>28195</tns:postleitzahl><tns:ort>Bremen</tns:ort></tns:anschrift>
    </tns:basisdatenRegister>
    <tns:beteiligung><tns:natuerlichePerson><tns:vorname>Eva</tns:vorname><tns:nachname>Beispiel</tns:nachname></tns:natuerlichePerson></tns:beteiligung>
    <tns:beteiligung><tns:organisation><tns:bezeichnung.aktuell>Nordlicht Handels GmbH</tns:bezeichnung.aktuell></tns:organisation></tns:beteiligung>
  </tns:n>`;
  assert.equal(parseStrukturierterInhalt(xml), null);
  const si = parseStrukturierterInhalt(xml, "Nordlicht Handels GmbH");
  assert.ok(si);
  assert.equal(si.name, "Nordlicht Handels GmbH");
  assert.equal(si.city, "Bremen");
  assert.equal(si.managingDirectors[0]?.lastName, "Beispiel");
  // Fremder erwarteter Name: der Auszug gehoert nicht zu dieser Firma.
  assert.equal(parseStrukturierterInhalt(xml, "Suedwind Logistik GmbH"), null);
});

test("si-parser: Namensabgleich ist tolerant bei Rechtsform und Zusaetzen, aber nicht beliebig", () => {
  assert.equal(namenPassen("QUIKK Software GmbH", "QUIKK Software GmbH"), true);
  assert.equal(namenPassen("QUIKK Software GmbH", "QUIKK Software UG (haftungsbeschränkt)"), true);
  // Kaufmaennisches Und und ausgeschriebenes Und meinen dieselbe Firma.
  assert.equal(namenPassen("Meyer & Sohn KG", "Meyer und Sohn KG"), true);
  // Ein einzelnes gemeinsames Wort reicht nicht.
  assert.equal(namenPassen("Nordlicht Handels GmbH", "Nordlicht Immobilien Verwaltung GmbH"), false);
  assert.equal(namenPassen("Nordlicht Handels GmbH", "Südwind Logistik GmbH"), false);
  assert.equal(namenPassen("", "Irgendwas GmbH"), false);
});

test("si-parser: Anschrift aus einem Block, nicht Ort vom Sitz und Strasse von der Anschrift", () => {
  // Sitz Bielefeld, Geschaeftsanschrift in Kappeln: vorher „Hafenpromenade 3, 24376 Bielefeld“.
  const xml = XML.replace("<tns:sitz><tns:ort>Bad Oeynhausen</tns:ort></tns:sitz>", "<tns:sitz><tns:ort>Bielefeld</tns:ort></tns:sitz>")
    .replace(/<tns:anschrift>\s*<tns:strasse>Hahler Str\.[\s\S]*?<\/tns:anschrift>/, "<tns:anschrift><tns:strasse>Hafenpromenade</tns:strasse><tns:hausnummer>3</tns:hausnummer><tns:postleitzahl>24376</tns:postleitzahl><tns:ort>Kappeln</tns:ort></tns:anschrift>");
  const si = parseStrukturierterInhalt(xml);
  assert.ok(si);
  assert.deepEqual([si.street, si.houseNumber, si.zipCode, si.city], ["Hafenpromenade", "3", "24376", "Kappeln"]);
  // Ohne Anschrift bleibt der Sitz als Ort.
  const ohne = parseStrukturierterInhalt(XML.replace(/<tns:anschrift>\s*<tns:strasse>Hahler Str\.[\s\S]*?<\/tns:anschrift>/, ""));
  assert.equal(ohne?.city, "Bad Oeynhausen");
  assert.equal(ohne?.street, "");
});

test("si-parser: Registergericht ist kein Geschaeftsfuehrer, unmoegliche Geburtstage fallen weg", () => {
  const xml = XML.replace("<tns:beteiligung>", "<tns:beteiligung><tns:beteiligter><tns:natuerlichePerson><tns:nachname>Amtsgericht Hamburg</tns:nachname><tns:anschrift><tns:ort>Hamburg</tns:ort></tns:anschrift></tns:natuerlichePerson></tns:beteiligter></tns:beteiligung><tns:beteiligung>")
    .replace("<tns:geburtsdatum>1990-01-02</tns:geburtsdatum>", "<tns:geburtsdatum>2970-04-15</tns:geburtsdatum>");
  const si = parseStrukturierterInhalt(xml);
  assert.ok(si);
  assert.deepEqual(si.managingDirectors.map((p) => p.lastName), ["Rafflenbeul"]);
  assert.equal(si.managingDirectors[0]?.birthDay, null);
});

test("si-parser: doppelt kodierte Rechtsform und Codes ohne Kommentar", () => {
  const moji = XML.replace("Gesellschaft mit beschränkter Haftung (GmbH)", "Gesellschaft mit beschrÃ¤nkter Haftung (GmbH)");
  assert.equal(parseStrukturierterInhalt(moji)?.legalForm, "Gesellschaft mit beschränkter Haftung (GmbH)");
  const code = XML.replace("<!--Gesellschaft mit beschränkter Haftung (GmbH)--><code>221110</code>", "<code>411000</code>");
  assert.equal(parseStrukturierterInhalt(code)?.legalForm, "eingetragener Kaufmann (e.K.)");
});

test("si-parser: Gruendungsjahr nur bis heute", () => {
  const xml = XML.replace("<tns:satzungsdatum>2020-11-25</tns:satzungsdatum>", "<tns:satzungsdatum>2105-11-25</tns:satzungsdatum>");
  assert.equal(parseStrukturierterInhalt(xml)?.foundingYear, null);
});

// Aufbau der Beteiligungen wie in echten Auszuegen (XJustiz 3.3): Rolle mit Nummer, ID und
// Rollenbezeichnung (Klartext nur als Kommentar vor dem Code), dann der Beteiligte.
const rolle = (code: string, kommentar?: string, nr = 1) =>
  `<tns:rolle><tns:rollennummer>${nr}</tns:rollennummer><tns:rollenID><tns:id>R${code}</tns:id></tns:rollenID>
     <tns:rollenbezeichnung listVersionID="3.3" listURI="urn:xoev-de:xjustiz:codeliste:gds.rollenbezeichnung">${kommentar ? `<!--${kommentar}-->` : ""} <code>${code}</code></tns:rollenbezeichnung></tns:rolle>`;
const person = (vorname: string, nachname: string, geb = "1980-05-05") =>
  `<tns:beteiligter><tns:beteiligtennummer>9</tns:beteiligtennummer><tns:auswahl_beteiligter><tns:natuerlichePerson>
     <tns:vollerName><tns:vorname>${vorname}</tns:vorname><tns:nachname>${nachname}</tns:nachname></tns:vollerName>
     <tns:geburt><tns:geburtsdatum>${geb}</tns:geburtsdatum></tns:geburt><tns:anschrift><tns:ort>Minden</tns:ort></tns:anschrift>
   </tns:natuerlichePerson></tns:auswahl_beteiligter></tns:beteiligter>`;
const organisation = (name: string) =>
  `<tns:beteiligter><tns:beteiligtennummer>1</tns:beteiligtennummer><tns:auswahl_beteiligter><tns:organisation><tns:bezeichnung><tns:bezeichnung.aktuell>${name}</tns:bezeichnung.aktuell></tns:bezeichnung></tns:organisation></tns:auswahl_beteiligter></tns:beteiligter>`;
const MIT_ROLLEN = XML.replace(
  /<tns:beteiligung>[\s\S]*<\/tns:beteiligung>/,
  [
    `<tns:beteiligung>${rolle("287", "Rechtsträger(in)")}${organisation("QUIKK Software GmbH")}</tns:beteiligung>`,
    `<tns:beteiligung>${rolle("288", "Registergericht")}${organisation("Amtsgericht Bad Oeynhausen")}</tns:beteiligung>`,
    `<tns:beteiligung>${rolle("086", "Geschäftsführer(in)")}${person("Gerda", "Geschäft")}</tns:beteiligung>`,
    // Code ohne Kommentar: nur fuer die drei bekannten Codes gibt es den Klartext.
    `<tns:beteiligung>${rolle("285")}${person("Paul", "Prokura")}</tns:beteiligung>`,
    `<tns:beteiligung>${rolle("777")}${person("Uwe", "Unbekannt")}</tns:beteiligung>`,
    // Zwei Rollen in einer Beteiligung.
    `<tns:beteiligung>${rolle("285", "Prokurist(in)", 1)}${rolle("086", "Geschäftsführer(in)", 2)}${person("Doris", "Doppel")}</tns:beteiligung>`,
    // Ohne Rolle.
    `<tns:beteiligung>${person("Otto", "Ohne")}</tns:beteiligung>`,
    // Dieselbe Person in zwei Beteiligungen: sie steht wie bisher zweimal im Ergebnis.
    `<tns:beteiligung>${rolle("285", "Prokurist(in)")}${person("Zoe", "Zweifach")}</tns:beteiligung>`,
    `<tns:beteiligung>${rolle("194", "Vorstand")}${person("Zoe", "Zweifach")}</tns:beteiligung>`,
  ].join("\n"),
);

test("si-parser: Rolle je Person aus Kommentar und Code; ohne Rolle null; zwei Rollen verbunden", () => {
  const si = parseStrukturierterInhalt(MIT_ROLLEN);
  assert.ok(si);
  assert.equal(si.name, "QUIKK Software GmbH");
  assert.deepEqual(
    si.managingDirectors.map((p) => [p.lastName, p.rolle, p.rollenCode]),
    [
      ["Geschäft", "Geschäftsführer(in)", "086"],
      ["Prokura", "Prokurist(in)", "285"],
      ["Unbekannt", null, "777"],
      ["Doppel", "Prokurist(in); Geschäftsführer(in)", "285"],
      ["Ohne", null, null],
      ["Zweifach", "Prokurist(in)", "285"],
      ["Zweifach", "Vorstand", "194"],
    ],
  );
  // Die uebrigen Felder der Person bleiben, wie sie waren.
  assert.deepEqual(si.managingDirectors[0], { firstName: "Gerda", lastName: "Geschäft", birthDay: "1980-05-05", city: "Minden", rolle: "Geschäftsführer(in)", rollenCode: "086" });
});

test("si-parser: Klartext der Rolle kommt aus dem Kommentar, auch doppelt kodiert; Organisationen zaehlen nicht als Person", () => {
  assert.deepEqual([...rollenKlartexte(MIT_ROLLEN)], [
    ["287", "Rechtsträger(in)"],
    ["288", "Registergericht"],
    ["086", "Geschäftsführer(in)"],
    ["285", "Prokurist(in)"],
    ["194", "Vorstand"],
  ]);
  const moji = parseStrukturierterInhalt(MIT_ROLLEN.replace("<!--Geschäftsführer(in)-->", "<!--GeschÃ¤ftsfÃ¼hrer(in)-->"));
  assert.equal(moji?.managingDirectors[0]?.rolle, "Geschäftsführer(in)");
  // Ein Kommentar gewinnt gegen die eingebaute Zuordnung (andere Listenversion, anderer Wortlaut).
  const anders = parseStrukturierterInhalt(MIT_ROLLEN.replace(/<!--Geschäftsführer\(in\)-->/g, "<!--Geschäftsführerin oder Geschäftsführer-->"));
  assert.equal(anders?.managingDirectors[0]?.rolle, "Geschäftsführerin oder Geschäftsführer");
  assert.equal(parseStrukturierterInhalt(MIT_ROLLEN)?.managingDirectors.some((p) => /Amtsgericht|QUIKK/.test(p.lastName)), false);
});
