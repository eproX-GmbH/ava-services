// Gezielte Recherche nach einer Person (src/main/agent/person-recherche.ts, PM-2026-0061):
// nur Treffer, in denen Name UND Firma belegt sind.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import P0 from "../src/main/agent/person-recherche.ts";
const P = P0.default ?? P0;
let fehler = 0;
const pruefe = (name, fn) => { try { fn(); console.log(`  ok   ${name}`); } catch (e) { fehler++; console.log(`  FEHL ${name}\n       ${e.message}`); } };
const pruefeAsync = async (name, fn) => { try { await fn(); console.log(`  ok   ${name}`); } catch (e) { fehler++; console.log(`  FEHL ${name}\n       ${e.message}`); } };
const ziel = { name: "Jörg Baumann", firma: "Zimmer GmbH", domain: "https://www.zimmer-group.com/" };

console.log("Abfragen und Hilfen");
pruefe("hoechstens vier Abfragen, Rufname ohne Rechtsform, Website nur mit Domain", () => {
  assert.deepEqual(P.suchAnfragen({ name: "Jörg Baumann", firma: "Zimmer GmbH", domain: "zimmer-group.com", ort: "Rheinau" }), [
    'site:linkedin.com/in "Jörg Baumann" "zimmer"', 'site:xing.com/profile "Jörg Baumann" "zimmer"', 'site:zimmer-group.com "Jörg Baumann"', '"Jörg Baumann" "zimmer" Rheinau',
  ]);
  assert.equal(P.suchAnfragen({ name: "Anna Meier", firma: "Holzmann Medien GmbH & Co. KG" }).length, 3);
  assert.equal(P.rufname("Holzmann Medien GmbH & Co. KG"), "holzmann medien");
});
pruefe("Zusatzabfrage mit Rufname + Nachname nur bei mehreren Vornamen, an zweiter Stelle", () => {
  assert.deepEqual(P.suchAnfragen({ name: "Markus Heinrich Hemmen", firma: "Hemmen Maschinenbau GmbH", domain: "hemmen-maschinenbau.de", ort: "Papenburg" }), [
    'site:linkedin.com/in "Markus Heinrich Hemmen" "hemmen maschinenbau"',
    'site:linkedin.com/in "Markus Hemmen" "hemmen maschinenbau"',
    'site:xing.com/profile "Markus Heinrich Hemmen" "hemmen maschinenbau"',
    'site:hemmen-maschinenbau.de "Markus Heinrich Hemmen"',
    '"Markus Heinrich Hemmen" "hemmen maschinenbau" Papenburg',
  ]);
  assert.equal(P.zusatzAnfrage({ name: "Markus Heinrich Hemmen", firma: "Hemmen Maschinenbau GmbH" }), 'site:linkedin.com/in "Markus Hemmen" "hemmen maschinenbau"');
  // Spitzname in Anfuehrungszeichen zaehlt als zweiter Vorname; die Zeichen selbst stehen nie in der Abfrage.
  assert.equal(P.zusatzAnfrage({ name: 'Anna "Anni" Meier', firma: "Holzmann Medien GmbH & Co. KG" }), 'site:linkedin.com/in "Anna Meier" "holzmann medien"');
  for (const name of ["Jörg Baumann", "Dr. Jörg Baumann", "Baumann", "Hans Müller-Lüdenscheid", "Karl-Heinz Schmidt", "Nic von Palombini"]) {
    assert.equal(P.zusatzAnfrage({ name, firma: "Zimmer GmbH" }), null, name);
    assert.equal(P.suchAnfragen({ name, firma: "Zimmer GmbH", domain: "zimmer-group.com", ort: "Rheinau" }).length, 4, name);
  }
});

console.log("Namen zerlegen");
pruefe("Nachname = letzter Teil, Vornamen davor, Titel weg", () => {
  assert.deepEqual(P.namenZerlegen("Markus Heinrich Hemmen"), { vornamen: ["Markus", "Heinrich"], nachname: "Hemmen", vornamenTeile: [["markus"], ["heinrich"]], nachnameTeile: ["hemmen"], kurzname: "Markus Hemmen" });
  assert.deepEqual(P.namenZerlegen("Prof. Dr. h.c. Jörg Baumann"), { vornamen: ["Jörg"], nachname: "Baumann", vornamenTeile: [["joerg"]], nachnameTeile: ["baumann"], kurzname: "Jörg Baumann" });
  assert.deepEqual(P.namenZerlegen("Baumann"), { vornamen: [], nachname: "Baumann", vornamenTeile: [], nachnameTeile: ["baumann"], kurzname: "Baumann" });
  assert.deepEqual(P.namenZerlegen("  "), { vornamen: [], nachname: "", vornamenTeile: [], nachnameTeile: [], kurzname: "" });
});
pruefe("Doppelname: beide Haelften sind Pflicht; Bindestrich-Vorname bleibt ein Vorname", () => {
  assert.deepEqual(P.namenZerlegen("Hans Müller-Lüdenscheid"), { vornamen: ["Hans"], nachname: "Müller-Lüdenscheid", vornamenTeile: [["hans"]], nachnameTeile: ["mueller", "luedenscheid"], kurzname: "Hans Müller-Lüdenscheid" });
  const z = P.namenZerlegen("Karl-Heinz Peter Schmidt");
  assert.deepEqual(z.vornamenTeile, [["karl", "heinz"], ["peter"]]);
  assert.equal(z.kurzname, "Karl-Heinz Schmidt");
});
pruefe("Partikel gehoeren zum Nachnamen, sind aber kein Pflichtteil", () => {
  assert.deepEqual(P.namenZerlegen("Nic von Palombini"), { vornamen: ["Nic"], nachname: "von Palombini", vornamenTeile: [["nic"]], nachnameTeile: ["palombini"], kurzname: "Nic von Palombini" });
  const g = P.namenZerlegen("Karl Theodor von und zu Guttenberg");
  assert.deepEqual([g.vornamen, g.nachname, g.nachnameTeile, g.kurzname], [["Karl", "Theodor"], "von und zu Guttenberg", ["guttenberg"], "Karl von und zu Guttenberg"]);
  assert.deepEqual(P.namenZerlegen("Maria van der Berg").nachnameTeile, ["berg"]);
  // Der erste Teil bleibt Vorname, der letzte Nachname, auch wenn er wie ein Partikel aussieht.
  assert.deepEqual([P.namenZerlegen("Van Nguyen").vornamen, P.namenZerlegen("Minh Le").nachnameTeile], [["Van"], ["le"]]);
});
pruefe("Registerschreibweise mit Komma: Nachname steht vorn", () => {
  assert.deepEqual(P.namenZerlegen("Hemmen, Markus Heinrich"), P.namenZerlegen("Markus Heinrich Hemmen"));
  assert.deepEqual(P.namenZerlegen("von Palombini, Nic").nachnameTeile, ["palombini"]);
  assert.deepEqual(P.namenZerlegen("Markus Hemmen, MBA"), P.namenZerlegen("Markus Hemmen"));
});
pruefe("Namensbeleg: voll, Rufname, nur anderer Vorname, nichts", () => {
  const im = (slug) => (teil) => slug.includes(teil);
  const z = P.namenZerlegen("Markus Heinrich Hemmen");
  assert.equal(P.namensBeleg(z, im("markus-heinrich-hemmen")), "voll");
  assert.equal(P.namensBeleg(z, im("markus-hemmen-1a2b3c")), "rufname");
  assert.equal(P.namensBeleg(z, im("heinrich-hemmen")), "anderer_vorname");
  assert.equal(P.namensBeleg(z, im("petra-hemmen")), null);
  assert.equal(P.namensBeleg(z, im("markus-heinrich")), null);
  // Ein Vorname: entweder voll belegt oder gar nicht.
  assert.equal(P.namensBeleg(P.namenZerlegen("Jörg Baumann"), im("joerg-baumann")), "voll");
  assert.equal(P.namensBeleg(P.namenZerlegen("Jörg Baumann"), im("baumann")), null);
  assert.equal(P.namensBeleg(P.namenZerlegen("Hans Müller-Lüdenscheid"), im("hans-mueller")), null);
  assert.equal(P.namensBeleg(P.namenZerlegen("Nic von Palombini"), im("nic-palombini")), "voll");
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
  // Ein Vorname: jeder Fund traegt den vollen Namen, keiner ist nur zur Auswahl.
  assert.deepEqual(f.map((x) => [x.nameVoll, x.andererVorname]), [[true, false], [true, false], [true, false]]);
});
pruefe("eindeutig: ein Profil, Rolle, veroeffentlichte Adresse, Beleg von der Firmenwebsite", () => {
  const a = P.auswerten(P.trefferBewerten(treffer, ziel));
  assert.equal(a.stand, "eindeutig");
  assert.equal(a.linkedinUrl, "https://www.linkedin.com/in/joerg-baumann-12345678");
  assert.equal(a.nameVoll, true);
  assert.deepEqual(a.kandidaten, []);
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

// Das Register fuehrt alle Vornamen, das Profil nur den Rufnamen (Befund Dezember 2026).
console.log("Mehrere Vornamen");
const hemmen = { name: "Markus Heinrich Hemmen", firma: "Hemmen Maschinenbau GmbH", domain: "hemmen-maschinenbau.de" };
const H = {
  ruf: { title: "Markus Hemmen – Geschäftsführer – Hemmen Maschinenbau | LinkedIn", link: "https://de.linkedin.com/in/markus-hemmen", snippet: "Papenburg · Geschäftsführer · Hemmen Maschinenbau GmbH" },
  ruf2: { title: "Markus Hemmen – Konstruktion – Hemmen Maschinenbau | LinkedIn", link: "https://de.linkedin.com/in/markus-hemmen-2b7", snippet: "Hemmen Maschinenbau GmbH" },
  voll: { title: "Markus Heinrich Hemmen – Gesellschafter – Hemmen Maschinenbau | LinkedIn", link: "https://www.linkedin.com/in/mh-hemmen-77", snippet: "Hemmen Maschinenbau" },
  vater: { title: "Heinrich Hemmen – Seniorchef – Hemmen Maschinenbau | LinkedIn", link: "https://de.linkedin.com/in/heinrich-hemmen", snippet: "Papenburg · Hemmen Maschinenbau GmbH" },
  fremd: { title: "Markus Hemmen – Vertrieb – Nordland Papier | LinkedIn", link: "https://de.linkedin.com/in/markus-hemmen-nordland", snippet: "Dörpen · Nordland Papier" },
  seite: { title: "Geschäftsleitung", link: "https://www.hemmen-maschinenbau.de/kontakt", snippet: "Markus Hemmen, Geschäftsführer, m.hemmen@hemmen-maschinenbau.de" },
  seiteVater: { title: "Unsere Geschichte", link: "https://www.hemmen-maschinenbau.de/historie", snippet: "Heinrich Hemmen gründete den Betrieb 1978" },
};
const bewerte = (...t) => P.trefferBewerten(t, hemmen);
pruefe("Profil mit Rufname + Nachname und belegter Firma: eindeutig, nameVoll false", () => {
  const f = bewerte(H.ruf);
  assert.deepEqual(f.map((x) => [x.art, x.url, x.nameVoll, x.andererVorname, x.rolle]), [["linkedin", "https://www.linkedin.com/in/markus-hemmen", false, false, "Geschäftsführer"]]);
  const a = P.auswerten(f);
  assert.deepEqual([a.stand, a.linkedinUrl, a.nameVoll, a.kandidaten.length], ["eindeutig", "https://www.linkedin.com/in/markus-hemmen", false, 0]);
  // Nur der Slug traegt den Namen: zaehlt genauso.
  assert.equal(P.auswerten(bewerte({ ...H.ruf, title: "Geschäftsführer bei Hemmen Maschinenbau | LinkedIn" })).linkedinUrl, "https://www.linkedin.com/in/markus-hemmen");
});
pruefe("ohne belegte Firma bleibt auch der Rufname verworfen", () => {
  assert.deepEqual(bewerte(H.fremd), []);
  assert.equal(P.auswerten(bewerte(H.fremd, { ...H.vater, title: "Heinrich Hemmen – Inhaber – Hemmen Reisen | LinkedIn", snippet: "Leer" })).stand, "nicht_gefunden");
});
pruefe("Profil mit nur einem ANDEREN Vornamen: nie eindeutig, nur zur Auswahl", () => {
  const f = bewerte(H.vater);
  assert.deepEqual(f.map((x) => [x.url, x.nameVoll, x.andererVorname]), [["https://www.linkedin.com/in/heinrich-hemmen", false, true]]);
  const a = P.auswerten(f);
  assert.deepEqual([a.stand, a.linkedinUrl, a.nameVoll, a.belege.length], ["mehrdeutig", null, null, 0]);
  assert.deepEqual(a.kandidaten.map((k) => [k.url, k.andererVorname]), [["https://www.linkedin.com/in/heinrich-hemmen", true]]);
  assert.equal(P.zusatzAnfrageNoetig(f), true, "kein Profil der Person: Zusatzabfrage laeuft");
});
pruefe("Rufname schlaegt anderen Vornamen; voller Name schlaegt Rufname", () => {
  const a = P.auswerten(bewerte(H.vater, H.ruf));
  assert.deepEqual([a.stand, a.linkedinUrl, a.nameVoll, a.kandidaten.length, a.belege.length], ["eindeutig", "https://www.linkedin.com/in/markus-hemmen", false, 0, 1]);
  const b = P.auswerten(bewerte(H.ruf, H.ruf2, H.vater, H.voll));
  assert.deepEqual([b.stand, b.linkedinUrl, b.nameVoll, b.rolle], ["eindeutig", "https://www.linkedin.com/in/mh-hemmen-77", true, "Gesellschafter"]);
});
pruefe("zwei Profile nur ueber den Rufnamen: mehrdeutig, Auswahl mit Merkmal", () => {
  const a = P.auswerten(bewerte(H.vater, H.ruf, H.ruf2));
  assert.deepEqual([a.stand, a.linkedinUrl], ["mehrdeutig", null]);
  assert.deepEqual(a.kandidaten.map((k) => [k.url.split("/in/")[1], k.nameVoll, k.andererVorname]), [["markus-hemmen", false, false], ["markus-hemmen-2b7", false, false], ["heinrich-hemmen", false, true]]);
});
pruefe("Website: Rufname ist Beleg, anderer Vorname nicht; fragliches Profil bleibt zur Auswahl", () => {
  assert.deepEqual(bewerte(H.seiteVater), []);
  const a = P.auswerten(bewerte(H.seiteVater, H.vater, H.seite));
  assert.deepEqual([a.stand, a.linkedinUrl, a.nameVoll, a.belegUrl, a.email], ["eindeutig", null, null, "https://www.hemmen-maschinenbau.de/kontakt", "m.hemmen@hemmen-maschinenbau.de"]);
  assert.deepEqual(a.kandidaten.map((k) => k.url), ["https://www.linkedin.com/in/heinrich-hemmen"]);
  assert.deepEqual(a.belege.map((b) => b.art), ["website"]);
});
pruefe("dieselbe Fundstelle aus zwei Abfragen: die staerkere Namensangabe gilt", () => {
  const f = bewerte(H.ruf, { ...H.ruf, snippet: "Markus Heinrich Hemmen ist Geschäftsführer der Hemmen Maschinenbau GmbH" });
  assert.deepEqual(f.map((x) => [x.url, x.nameVoll]), [["https://www.linkedin.com/in/markus-hemmen", true]]);
});
pruefe("Zusatzabfrage entfaellt, sobald ein LinkedIn-Profil der Person belegt ist", () => {
  assert.equal(P.zusatzAnfrageNoetig([]), true);
  assert.equal(P.zusatzAnfrageNoetig(bewerte(H.seite, H.fremd)), true);
  assert.equal(P.zusatzAnfrageNoetig(bewerte(H.ruf)), false);
  assert.equal(P.zusatzAnfrageNoetig(bewerte(H.voll)), false);
});
pruefe("Firma heisst wie die Person: der Name allein belegt die Firma nicht", () => {
  const a = { name: "Markus Heinrich Hemmen", firma: "Hemmen GmbH", domain: null };
  const fremd = [{ title: "Markus Hemmen – Vertrieb – Nordland Papier | LinkedIn", link: "https://de.linkedin.com/in/markus-hemmen-nordland", snippet: "Dörpen · Vertrieb bei Nordland Papier" }];
  assert.deepEqual(P.trefferBewerten(fremd, a), []);
  const eigen = [{ title: "Markus Hemmen – Geschäftsführer – Hemmen GmbH | LinkedIn", link: "https://de.linkedin.com/in/markus-hemmen", snippet: "Melle · Geschäftsführer bei Hemmen GmbH" }];
  const f = P.trefferBewerten(eigen, a);
  assert.equal(f.length, 1);
  assert.equal(f[0].url, "https://www.linkedin.com/in/markus-hemmen");
  // Traegt die Firma ein weiteres Kernwort, genuegt wie bisher jedes Kernwort im Text.
  assert.equal(P.trefferBewerten([{ title: "Markus Hemmen – Hemmen Maschinenbau | LinkedIn", link: "https://de.linkedin.com/in/markus-hemmen", snippet: "" }], { ...a, firma: "Hemmen Maschinenbau GmbH" }).length, 1);
});
pruefe("Rolle: der Rufname im Titel ist der Name, nicht die Rolle", () => {
  assert.equal(P.rolleAusTitel("Markus Hemmen – Geschäftsführer – Nordland Papier | LinkedIn", "Markus Heinrich Hemmen", "Nordland Papier GmbH"), "Geschäftsführer");
  assert.equal(P.rolleAusTitel("Markus Hemmen | LinkedIn", "Markus Heinrich Hemmen", "Nordland Papier GmbH"), null);
});
pruefe("Umlaut-Schreibweisen gelten auch fuer Rufname + Nachname", () => {
  const f = P.trefferBewerten([{ title: "Leiter Einkauf – Zimmer Group | LinkedIn", link: "https://de.linkedin.com/in/jorg-baumann-9", snippet: "Zimmer Group" }], { ...ziel, name: "Jörg Peter Baumann" });
  assert.deepEqual(f.map((x) => [x.url, x.nameVoll]), [["https://www.linkedin.com/in/jorg-baumann-9", false]]);
});
pruefe("Doppelname: beide Haelften noetig", () => {
  const z = { ...ziel, name: "Hans Müller-Lüdenscheid" };
  const profil = (titel, slug) => ({ title: `${titel} – Vertrieb – Zimmer Group | LinkedIn`, link: `https://de.linkedin.com/in/${slug}`, snippet: "Zimmer Group" });
  const f = P.trefferBewerten([profil("Hans Müller-Lüdenscheid", "hans-mueller-luedenscheid"), profil("Hans Müller", "hans-mueller-4"), profil("Hans Lüdenscheid", "hans-luedenscheid")], z);
  assert.deepEqual(f.map((x) => [x.url, x.nameVoll, x.andererVorname]), [["https://www.linkedin.com/in/hans-mueller-luedenscheid", true, false]]);
  assert.equal(P.auswerten(f).stand, "eindeutig");
});
pruefe("Partikel: Profil ohne 'von' zaehlt, Name gilt als voll", () => {
  const z = { ...ziel, name: "Nic von Palombini" };
  const f = P.trefferBewerten([
    { title: "Nic Palombini – CEO – Zimmer Group | LinkedIn", link: "https://de.linkedin.com/in/nic-palombini", snippet: "Zimmer Group" },
    { title: "Nic von Palombini – CEO – Zimmer Group | XING", link: "https://www.xing.com/profile/Nic_vonPalombini", snippet: "Zimmer Group" },
    { title: "Carla von Palombini – Marketing – Zimmer Group | LinkedIn", link: "https://de.linkedin.com/in/carla-von-palombini", snippet: "Zimmer Group" },
  ], z);
  assert.deepEqual(f.map((x) => [x.art, x.nameVoll, x.andererVorname, x.rolle]), [["linkedin", true, false, "CEO"], ["xing", true, false, "CEO"]]);
  const a = P.auswerten(f);
  assert.deepEqual([a.stand, a.linkedinUrl, a.xingUrl, a.nameVoll], ["eindeutig", "https://www.linkedin.com/in/nic-palombini", "https://www.xing.com/profile/Nic_vonPalombini", true]);
});

// Die Werkzeuge selbst, mit nachgestelltem Suchdienst: welche Abfragen laufen, was kommt beim Modell an.
console.log("Werkzeuge");
const C0 = await import("../src/main/agent/tools/companies.ts");
const { buildCompanyTools } = C0.default ?? C0;
const aufbau = (antwort) => {
  const anfragen = [];
  const gespeichert = [];
  const gateway = {
    request: async (path, opt) => {
      if (path === "/v1/proxy/valueserp") { anfragen.push(opt.body.q); return { organic_results: antwort(opt.body.q) }; }
      if (path === "/v1/companies/X") return { name: hemmen.firma, location: "Papenburg" };
      if (path === "/v1/companies/X/profile") return { url: `https://www.${hemmen.domain}/` };
      if (path === "/v1/companies/X/contacts/person") { gespeichert.push(opt.body); return { personId: "p1", created: true }; }
      if (path === "/v1/companies/X/contacts/linkedin-url") { gespeichert.push(opt.body); return { saved: true, personId: "p1", normalizedUrl: opt.body.linkedinUrl }; }
      return null;
    },
  };
  const tools = Object.fromEntries(buildCompanyTools({ gateway, getTenantCompanyIds: async () => [] }).map((t) => [t.name, t]));
  const ctx = { signal: new AbortController().signal, log() {}, ui: { confirmAction: async () => "save" }, conversationId: "c" };
  return { anfragen, gespeichert, recherche: (fullName) => tools.person_recherche.run({ companyId: "X", fullName }, ctx), lookup: (fullName) => tools.contact_linkedin_lookup.run({ companyId: "X", fullName, companyName: hemmen.firma }, ctx) };
};
const KURZ = 'site:linkedin.com/in "Markus Hemmen"';
const VOLL = 'site:linkedin.com/in "Markus Heinrich Hemmen"';
await pruefeAsync("person_recherche: Profil schon aus der ersten Abfrage, Zusatzabfrage gespart", async () => {
  const t = aufbau((q) => (q.startsWith(VOLL) ? [H.ruf] : []));
  const r = await t.recherche(hemmen.name);
  assert.equal(t.anfragen.length, 4);
  assert.ok(!t.anfragen.some((q) => q.startsWith(KURZ)));
  assert.deepEqual([r.stand, r.angelegt, r.linkedinUrl, r.nameVoll, r.rolle], ["eindeutig", true, "https://www.linkedin.com/in/markus-hemmen", false, "Geschäftsführer"]);
  assert.match(r.namensHinweis, /nur „Markus Hemmen“/);
  assert.match(r.geprueft, /^4 von 4 Suchen/);
  assert.deepEqual(t.gespeichert.map((b) => [b.fullName, b.linkedinUrl]), [[hemmen.name, "https://www.linkedin.com/in/markus-hemmen"]]);
});
await pruefeAsync("person_recherche: erst die Zusatzabfrage findet das Profil (fuenf Abfragen)", async () => {
  const t = aufbau((q) => (q.startsWith(KURZ) ? [H.ruf, H.fremd] : q.startsWith(VOLL) ? [H.vater] : []));
  const r = await t.recherche(hemmen.name);
  assert.equal(t.anfragen.length, 5);
  assert.ok(t.anfragen[0].startsWith(VOLL) && t.anfragen[1].startsWith(KURZ));
  assert.deepEqual([r.stand, r.linkedinUrl, r.nameVoll, r.unsichereProfile], ["eindeutig", "https://www.linkedin.com/in/markus-hemmen", false, undefined]);
  assert.match(r.geprueft, /^5 von 5 Suchen/);
});
await pruefeAsync("person_recherche: nur das Profil mit anderem Vornamen → Auswahl, nichts angelegt", async () => {
  const t = aufbau((q) => (q.includes("linkedin.com") ? [H.vater] : []));
  const r = await t.recherche(hemmen.name);
  assert.deepEqual([r.stand, r.angelegt, r.linkedinUrl], ["mehrdeutig", false, undefined]);
  assert.deepEqual(r.kandidaten, [{ url: "https://www.linkedin.com/in/heinrich-hemmen", titel: H.vater.title, rolle: "Seniorchef", nameVoll: false, andererVorname: true }]);
  assert.match(r.hinweis, /anderen Vornamen/);
  assert.deepEqual(t.gespeichert, []);
});
await pruefeAsync("person_recherche: Fund nur auf der Website, fragliches Profil wird genannt, nicht zugeordnet", async () => {
  const t = aufbau((q) => (q.startsWith(VOLL) ? [H.vater] : q.startsWith("site:hemmen") ? [H.seite] : []));
  const r = await t.recherche(hemmen.name);
  assert.deepEqual([r.stand, r.angelegt, r.linkedinUrl, r.nameVoll, r.email], ["eindeutig", true, null, undefined, "m.hemmen@hemmen-maschinenbau.de"]);
  assert.deepEqual(r.unsichereProfile.map((k) => [k.url, k.andererVorname]), [["https://www.linkedin.com/in/heinrich-hemmen", true]]);
  assert.deepEqual(t.gespeichert.map((b) => [b.linkedinUrl, b.evidenceUrl]), [[undefined, "https://www.hemmen-maschinenbau.de/kontakt"]]);
});
await pruefeAsync("person_recherche: ein Vorname → vier Abfragen wie bisher, nameVoll true", async () => {
  const t = aufbau((q) => (q.startsWith("site:linkedin.com") ? [{ ...H.ruf, link: "https://de.linkedin.com/in/markus-hemmen" }] : []));
  const r = await t.recherche("Markus Hemmen");
  assert.equal(t.anfragen.length, 4);
  assert.deepEqual([r.stand, r.linkedinUrl, r.nameVoll, r.namensHinweis], ["eindeutig", "https://www.linkedin.com/in/markus-hemmen", true, undefined]);
});
await pruefeAsync("contact_linkedin_lookup: zweite Abfrage mit Rufname + Nachname nur, wenn die erste nichts Passendes brachte", async () => {
  const leer = aufbau((q) => (q.startsWith(KURZ) ? [H.ruf] : [{ link: "https://de.linkedin.com/in/petra-hemmen", title: "Petra Hemmen" }]));
  const r = await leer.lookup(hemmen.name);
  assert.deepEqual(leer.anfragen, [`${VOLL} "${hemmen.firma}"`, `${KURZ} "${hemmen.firma}"`]);
  assert.deepEqual([r.saved, r.url, r.nameVoll], [true, "https://www.linkedin.com/in/markus-hemmen", false]);
  assert.match(r.namensHinweis, /nur „Markus Hemmen“/);
  const gleich = aufbau(() => [H.ruf]);
  const r2 = await gleich.lookup(hemmen.name);
  assert.equal(gleich.anfragen.length, 1);
  assert.deepEqual([r2.saved, r2.nameVoll], [true, false]);
});
await pruefeAsync("contact_linkedin_lookup: voller Name im Slug hat Vorrang; zwei Rufnamen-Profile → Auswahl", async () => {
  const vorrang = aufbau(() => [H.ruf, { link: "https://de.linkedin.com/in/markus-heinrich-hemmen", title: "Markus Heinrich Hemmen" }, H.vater]);
  const r = await vorrang.lookup(hemmen.name);
  assert.deepEqual([r.saved, r.url, r.nameVoll, r.namensHinweis], [true, "https://www.linkedin.com/in/markus-heinrich-hemmen", true, undefined]);
  const zwei = aufbau(() => [H.ruf, H.ruf2, H.vater]);
  const r2 = await zwei.lookup(hemmen.name);
  assert.equal(r2.saved, false);
  assert.deepEqual(r2.kandidaten.map((k) => [k.url.split("/in/")[1], k.nameVoll, k.andererVorname]), [["markus-hemmen", false, undefined], ["markus-hemmen-2b7", false, undefined], ["heinrich-hemmen", false, true]]);
  assert.deepEqual(zwei.gespeichert, []);
});
await pruefeAsync("contact_linkedin_lookup: nur ein anderer Vorname im Slug wird nie gespeichert", async () => {
  const t = aufbau(() => [H.vater]);
  const r = await t.lookup(hemmen.name);
  assert.equal(t.anfragen.length, 2);
  assert.equal(r.saved, false);
  assert.deepEqual(r.kandidaten, [{ url: "https://www.linkedin.com/in/heinrich-hemmen", titel: H.vater.title, nameVoll: false, andererVorname: true }]);
  assert.match(r.hinweis, /anderen Vornamen/);
  assert.deepEqual(t.gespeichert, []);
});
await pruefeAsync("contact_linkedin_lookup: ein Vorname → eine Abfrage, Verhalten wie bisher", async () => {
  const nichts = aufbau(() => [H.vater]);
  const r = await nichts.lookup("Jörg Baumann");
  assert.equal(nichts.anfragen.length, 1);
  assert.deepEqual([r.saved, r.kandidaten], [false, undefined]);
  const da = aufbau(() => [{ link: "https://de.linkedin.com/in/j%C3%B6rg-baumann-12", title: "Jörg Baumann" }]);
  const r2 = await da.lookup("Dr. Jörg Baumann");
  assert.deepEqual([r2.saved, r2.url, r2.nameVoll], [true, "https://www.linkedin.com/in/j%C3%B6rg-baumann-12", true]);
  const partikel = aufbau(() => [{ link: "https://de.linkedin.com/in/nic-palombini", title: "Nic Palombini" }]);
  const r3 = await partikel.lookup("Nic von Palombini");
  assert.deepEqual([partikel.anfragen.length, r3.saved, r3.nameVoll], [1, true, true]);
});

console.log("Kopie im Kontakt-Producer (B34, PM-2026-0089)");
pruefe("Bewertungsregel und Kernwoerter sind in company-contact dieselben", () => {
  const lies = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
  const ordner = "../../../company-contact/src/infrastructure/contact-extraction/";
  // Ohne ausgecheckten Producer (eigenes Repository) gibt es nichts zu vergleichen.
  if (!existsSync(new URL(ordner, import.meta.url))) return;
  const ohneImport = (t) => t.replace(/^import \{ kernWoerter \} from .*$/m, "");
  assert.equal(ohneImport(lies(`${ordner}person-recherche.ts`)), ohneImport(lies("../src/main/agent/person-recherche.ts")), "beide Fassungen von person-recherche.ts immer zusammen aendern");
  const original = lies("../src/main/discovery/namensabgleich.ts");
  const teil = original.slice(original.indexOf("const RECHTSFORM"), original.indexOf("export function kernName(")).trim();
  assert.ok(lies(`${ordner}firmenname.ts`).includes(teil), "kernWoerter in namensabgleich.ts und firmenname.ts immer zusammen aendern");
});
console.log(fehler ? `\n${fehler} Fehler` : "\nalles gruen");
process.exit(fehler ? 1 : 0);
