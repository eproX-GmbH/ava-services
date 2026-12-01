// Gezielte Recherche nach einer Person (src/main/agent/person-recherche.ts, PM-2026-0061):
// nur Treffer, in denen Name UND Firma belegt sind.
import assert from "node:assert/strict";
import P0 from "../src/main/agent/person-recherche.ts";
const P = P0.default ?? P0;
let fehler = 0;
const pruefe = (name, fn) => { try { fn(); console.log(`  ok   ${name}`); } catch (e) { fehler++; console.log(`  FEHL ${name}\n       ${e.message}`); } };
const ziel = { name: "Jörg Baumann", firma: "Zimmer GmbH", domain: "https://www.zimmer-group.com/" };

console.log("Abfragen und Hilfen");
pruefe("hoechstens vier Abfragen, Rufname ohne Rechtsform, Website nur mit Domain", () => {
  assert.deepEqual(P.suchAnfragen({ name: "Jörg Baumann", firma: "Zimmer GmbH", domain: "zimmer-group.com", ort: "Rheinau" }), [
    'site:linkedin.com/in "Jörg Baumann" "zimmer"', 'site:xing.com/profile "Jörg Baumann" "zimmer"', 'site:zimmer-group.com "Jörg Baumann"', '"Jörg Baumann" "zimmer" Rheinau',
  ]);
  assert.equal(P.suchAnfragen({ name: 'Anna "Anni" Meier', firma: "Holzmann Medien GmbH & Co. KG" }).length, 3);
  assert.equal(P.rufname("Holzmann Medien GmbH & Co. KG"), "holzmann medien");
});
pruefe("Namensteile ohne Titel; Domain ohne www", () => {
  assert.deepEqual(P.namensTeile("Dr. Jörg Baumann"), ["joerg", "baumann"]);
  assert.equal(P.domainVon("https://www.zimmer-group.com/de/kontakt"), "zimmer-group.com");
  assert.equal(P.domainVon("zimmer-group.com"), "zimmer-group.com");
  assert.equal(P.domainVon(null), null);
});
pruefe("Rolle aus dem Profil-Titel", () => {
  assert.equal(P.rolleAusTitel("Jörg Baumann – Leiter Einkauf – Zimmer Group | LinkedIn", "Jörg Baumann", "Zimmer GmbH"), "Leiter Einkauf");
  assert.equal(P.rolleAusTitel("Joerg Baumann - Head of Purchasing bei Zimmer Group - XING", "Jörg Baumann", "Zimmer GmbH"), "Head of Purchasing");
  assert.equal(P.rolleAusTitel("Jörg Baumann | LinkedIn", "Jörg Baumann", "Zimmer GmbH"), null);
});

console.log("Treffer bewerten");
const treffer = [
  { title: "Jörg Baumann – Leiter Einkauf – Zimmer Group | LinkedIn", link: "https://de.linkedin.com/in/joerg-baumann-12345678?trk=x", snippet: "Rheinau · Leiter Einkauf · Zimmer Group" },
  { title: "Jörg Baumann – Geschäftsführer – Baumann Bau | LinkedIn", link: "https://de.linkedin.com/in/joerg-baumann-bau", snippet: "Köln · Baumann Bau GmbH" },
  { title: "Ansprechpartner Einkauf", link: "https://www.zimmer-group.com/de/kontakt/einkauf", snippet: "Jörg Baumann, Tel. +49 7844 1234, joerg.baumann@zimmer-group.com" },
  { title: "Messebericht Motek", link: "https://www.fachpresse.example/motek", snippet: "Jorg Baumann von Zimmer erklärte die neue Greifergeneration" },
  { title: "Zimmer Group Karriere", link: "https://www.zimmer-group.com/de/karriere", snippet: "Werden Sie Teil des Teams" },
  { title: "Jörg Baumann", link: "https://www.linkedin.com/in/ACwAAB1234567890abcdefghijklmnopqrs", snippet: "Zimmer Group" },
];
pruefe("nur Treffer mit Name UND Firma; Namensvetter bei anderer Firma faellt weg", () => {
  const f = P.trefferBewerten(treffer, ziel);
  assert.deepEqual(f.map((x) => `${x.art}:${x.url}`), [
    "linkedin:https://www.linkedin.com/in/joerg-baumann-12345678",
    "website:https://www.zimmer-group.com/de/kontakt/einkauf",
    "web:https://www.fachpresse.example/motek",
  ]);
  assert.equal(f[0].rolle, "Leiter Einkauf");
  assert.equal(f[1].email, "joerg.baumann@zimmer-group.com");
});
pruefe("eindeutig: ein Profil, Rolle, veroeffentlichte Adresse, Beleg von der Firmenwebsite", () => {
  const a = P.auswerten(P.trefferBewerten(treffer, ziel));
  assert.equal(a.stand, "eindeutig");
  assert.equal(a.linkedinUrl, "https://www.linkedin.com/in/joerg-baumann-12345678");
  assert.equal(a.rolle, "Leiter Einkauf");
  assert.equal(a.email, "joerg.baumann@zimmer-group.com");
  assert.equal(a.belegUrl, "https://www.zimmer-group.com/de/kontakt/einkauf");
});
pruefe("mehrere Profile mit Name und Firma: Auswahl, nichts automatisch", () => {
  const zwei = [...treffer, { title: "Jörg Baumann – Vertrieb – Zimmer Group | LinkedIn", link: "https://www.linkedin.com/in/jbaumann-zimmer", snippet: "Zimmer Group" }];
  const a = P.auswerten(P.trefferBewerten(zwei, ziel));
  assert.equal(a.stand, "mehrdeutig");
  assert.equal(a.linkedinUrl, null);
  assert.equal(a.kandidaten.length, 2);
});
pruefe("ohne Profil: Fund nur auf der Firmenwebsite zaehlt, mit der Seite als Beleg", () => {
  const a = P.auswerten(P.trefferBewerten([treffer[2]], ziel));
  assert.equal(a.stand, "eindeutig");
  assert.equal(a.linkedinUrl, null);
  assert.equal(a.belegUrl, "https://www.zimmer-group.com/de/kontakt/einkauf");
});
pruefe("nichts Belegtes: nicht gefunden", () => {
  assert.equal(P.auswerten(P.trefferBewerten([treffer[1], treffer[4], treffer[5]], ziel)).stand, "nicht_gefunden");
  assert.equal(P.auswerten(P.trefferBewerten([], ziel)).stand, "nicht_gefunden");
  assert.deepEqual(P.trefferBewerten(treffer, { name: "", firma: "Zimmer GmbH" }), []);
});
pruefe("fremde Adresse oder Adresse ohne Nachnamen wird nicht uebernommen", () => {
  const f = P.trefferBewerten([{ title: "Kontakt", link: "https://www.zimmer-group.com/kontakt", snippet: "Jörg Baumann · info@zimmer-group.com · baumann@andere-firma.de" }], ziel);
  assert.equal(f[0].email, null);
});
console.log(fehler ? `\n${fehler} Fehler` : "\nalles gruen");
process.exit(fehler ? 1 : 0);
