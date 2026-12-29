// Firmenseite: welche Zahlen im Kopf stehen, wie Jahre zusammenkommen und dass jede Person
// genau einmal erscheint (docs/PLAN_FIRMENSEITE.md).
// Aufruf: ../../node_modules/.bin/tsx scripts/test-firmenseite.mts
import assert from "node:assert/strict";
import * as F0 from "../src/renderer/src/lib/finanzen.ts";
import * as P0 from "../src/renderer/src/lib/firma-personen.ts";
import * as N0 from "../src/renderer/src/lib/firma-netz.ts";

// Wie test-zeitachse.mts: unter tsx kommt das Modul je nach Umgebung als Namespace oder als default.
const F = ((F0 as any).kopfKacheln ? F0 : (F0 as any).default) as typeof import("../src/renderer/src/lib/finanzen.ts");
const P = ((P0 as any).firmenPersonen ? P0 : (P0 as any).default) as typeof import("../src/renderer/src/lib/firma-personen.ts");
const N = ((N0 as any).netzProfile ? N0 : (N0 as any).default) as typeof import("../src/renderer/src/lib/firma-netz.ts");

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

// PM-2026-0078 (Zimmer Group GmbH): Zahlen aus den echten Abschluessen.
const zimmerKonzern = { year: 2025, art: "konzern" as const, kennzahlen: {}, konzernzahlen: { umsatz: kz(150_622_906.84, 158_617_377.5), mitarbeiter: kz(1123), jahresergebnis: kz(6_220_018.33, 5_173_422.06), betriebsergebnis: kz(7_372_000, 6_381_000), eigenkapitalquote: kz(86), bilanzsumme: kz(223_064_935.81, 218_457_803.95) } };
const zimmer2023 = { year: 2023, art: "einzel" as const, kennzahlen: { jahresergebnis: kz(392_018.23), eigenkapitalquote: kz(44.9, 46.9), bilanzsumme: kz(70_180_081.75, 66_367_563.43) } };
const zimmer2025 = { year: 2025, art: "einzel" as const, kennzahlen: { jahresergebnis: kz(6_248_541.71, -2_970_336.27), eigenkapitalquote: kz(37.4, 31.1), bilanzsumme: kz(93_010_604.25, 91_594_876.76) }, stateOfAffairs: { bullets: ["Eigenkapital stieg."] } };
fall("Kopf: im selben Jahr die Gesellschaft, was sie nicht nennt aus dem Konzern, beides gekennzeichnet", () => {
  const k = F.kopfKacheln([zimmerKonzern, zimmer2025, zimmer2023]);
  assert.deepEqual(k.map((x) => [x.label, x.marke, x.wert, x.zusatz]), [
    ["Umsatz 2025", "Konzern", "150,6 Mio. €", "−5 % zum Vorjahr"],
    ["Mitarbeiter 2025", "Konzern", "1.123", null],
    ["Jahresergebnis 2025", "Gesellschaft", "6,2 Mio. €", "Vorjahr -3,0 Mio. €"],
    ["Eigenkapitalquote 2025", "Gesellschaft", "37,4 %", "Vorjahr 31,1 %"],
  ]);
  assert.equal(F.kopfHinweis([zimmerKonzern, zimmer2025, zimmer2023], k), null);
});
fall("Kopf: ein neuerer Konzernwert geht einem alten der Gesellschaft vor; Vorjahre werden nie gemischt", () => {
  const anhang = { ...zimmer2025, kennzahlen: {} };
  const k = F.kopfKacheln([zimmerKonzern, anhang, zimmer2023]);
  assert.deepEqual(k.map((x) => [x.feld, x.jahr, x.ebene]), [["umsatz", 2025, "konzern"], ["mitarbeiter", 2025, "konzern"], ["jahresergebnis", 2025, "konzern"], ["eigenkapitalquote", 2025, "konzern"]]);
  assert.equal(k[2]!.zusatz, "Vorjahr 5,2 Mio. €");
  assert.equal(k[3]!.zusatz, null, "die Quote der Gesellschaft ist kein Vorjahr des Konzerns");
});
fall("Kopf: aeltere Zahlen neben einem neueren Abschluss werden erklaert, ohne „Vorjahr 0“", () => {
  const pubs = [{ ...zimmer2025, kennzahlen: {} }, zimmer2023];
  const k = F.kopfKacheln(pubs);
  assert.deepEqual(k.map((x) => [x.label, x.marke, x.zusatz]), [["Jahresergebnis 2023", null, null], ["Eigenkapitalquote 2023", null, "Vorjahr 46,9 %"], ["Bilanzsumme 2023", null, "Vorjahr 66,4 Mio. €"]]);
  assert.equal(F.kopfHinweis(pubs, k), "Zu Jahresergebnis, Eigenkapitalquote und Bilanzsumme hat AVA im Abschluss 2025 keine Angabe gefunden. Gezeigt ist das jüngste Jahr mit Angabe.");
  assert.equal(F.kopfHinweis([denios], F.kopfKacheln([denios])), null);
  assert.equal(F.kopfHinweis([], []), null);
});
fall("Finanzen: Konzernsummen getrennt, nie in der Jahresreihe der Gesellschaft", () => {
  const pubs = [zimmerKonzern, zimmer2025];
  assert.equal(F.konzernStand(pubs)?.konzernzahlen, zimmerKonzern.konzernzahlen);
  assert.equal(F.konzernStand([zimmer2025]), null);
  assert.equal(F.jahresreihe(pubs).get(2025)?.umsatz, undefined);
  assert.equal(F.jahresreihe(pubs).get(2025)?.bilanzsumme, 93_010_604.25);
  assert.equal(F.hatBeideArten(pubs), true);
  assert.equal(F.hatBeideArten([zimmer2025]), false);
});

fall("Social Media: jedes Netzwerk einmal, berufliche zuerst, nur echte Adressen", () => {
  const l = N.netzProfile([
    { platform: "youtube", url: "https://www.youtube.com/@zimmer" },
    { platform: "Facebook", url: "https://www.facebook.com/zimmer" },
    { platform: "linkedin", url: "https://www.linkedin.com/company/zimmer" },
    { platform: "linkedin", url: "https://www.linkedin.com/company/zweite" },
    { platform: "twitter", url: "https://x.com/zimmer" },
    { platform: "xing", url: "javascript:alert(1)" },
    { platform: "Vimeo", url: "https://vimeo.com/zimmer" },
  ]);
  assert.deepEqual(l.map((x) => x.name), ["LinkedIn", "Facebook", "YouTube", "X", "Vimeo"]);
  assert.equal(l[0]!.url, "https://www.linkedin.com/company/zimmer");
  assert.deepEqual(N.netzProfile(null), []);
});

const reg = (firstName: string, lastName: string, rolle: string | null, rollenArt: "organ" | "prokura" | "sonstige" | null) => ({ firstName, lastName, rolle, rollenArt });
fall("Personen: Register und Kontakt sind eine Person, Titel und Umlaute stoeren nicht", () => {
  const p = P.firmenPersonen([reg("Jürgen", "Müller", "Prokurist(in)", "prokura"), reg("Eva", "Kern", "Vorstand", "organ")], [
    { id: "k1", name: "Dr. Juergen Mueller", titel: "Leiter Vertrieb" },
    { id: "k2", name: "Tom Einkauf", titel: "Einkäufer" },
  ]);
  assert.deepEqual(p.map((x) => [x.name, x.kontaktId, P.positionText(x)]), [["Eva Kern", null, "Vorstand"], ["Jürgen Müller", "k1", "Leiter Vertrieb"], ["Tom Einkauf", "k2", "Einkäufer"]]);
});
// PM-2026-0098: doppelt angelegt heisst eine Karte, nicht „keine Kontaktdaten“ neben zwei weiteren Karten.
fall("Personen: doppelt angelegte Kontakte stehen auf einer Karte, auch mit Initiale", () => {
  const zwei = [{ id: "a", name: "Till Muster", titel: null }, { id: "b", name: "Till O. Muster", titel: "Geschäftsführer", profil: "https://www.linkedin.com/in/till" }];
  const p = P.firmenPersonen([reg("Till Oliver", "Muster", null, null)], zwei);
  assert.deepEqual(p.map((x) => [x.name, x.kontaktId, x.weitereIds, x.titel]), [["Till Oliver Muster", "a", ["b"], "Geschäftsführer"]]);
  // Ohne Registereintrag genauso; der ausfuehrlichste Name steht oben.
  assert.deepEqual(P.firmenPersonen([], zwei).map((x) => [x.name, x.kontaktId, x.weitereIds]), [["Till O. Muster", "a", ["b"]]]);
});
fall("Personen: „Florian“ zu „T. Florian“ ist nur ein Hinweis, je Paar an einer Karte", () => {
  const k = [{ id: "f", name: "Florian Muster", titel: null }, { id: "t", name: "Till Muster", titel: null }];
  const p = P.firmenPersonen([reg("T. Florian", "Muster", null, null), reg("Till Oliver", "Muster", null, null)], k);
  assert.deepEqual(p.map((x) => [x.name, x.kontaktId, x.pruefen.map((y) => y.id)]), [["T. Florian Muster", null, ["f"]], ["Till Oliver Muster", "t", []], ["Florian Muster", "f", []]]);
  const nurKontakte = P.firmenPersonen([], [{ id: "1", name: "Florian Muster", titel: null }, { id: "2", name: "T. Florian Muster", titel: null }]);
  assert.deepEqual(nurKontakte.map((x) => [x.kontaktId, x.pruefen.map((y) => y.id)]), [["1", ["2"]], ["2", []]]);
});
fall("Personen: Namensvettern werden nicht vermischt", () => {
  const vettern = [{ id: "a", name: "Max Muster", titel: null, profil: "https://www.linkedin.com/in/max-1" }, { id: "b", name: "Max Muster", titel: null, profil: "https://www.linkedin.com/in/max-2" }];
  const p = P.firmenPersonen([reg("Max", "Muster", null, null)], vettern);
  assert.deepEqual(p.map((x) => [x.kontaktId, x.weitereIds.length]), [[null, 0], ["a", 0], ["b", 0]]);
  assert.deepEqual(p[0]!.pruefen.map((x) => x.id), ["a", "b"]);
  // Zwei gleichnamige Registerpersonen: Der Kontakt bleibt fuer sich.
  assert.deepEqual(P.firmenPersonen([reg("Max", "Muster", null, null), reg("Max", "Muster", null, null)], vettern.slice(0, 1)).map((x) => x.kontaktId), [null, null, "a"]);
  // „Hans“ passt zu „Hans Peter“ und „Hans Georg“, die beiden aber nicht zueinander.
  const drei = ["Hans Peter Muster", "Hans Muster", "Hans Georg Muster"].map((name, i) => ({ id: String(i), name, titel: null }));
  assert.ok(P.firmenPersonen([], drei).every((x) => x.weitereIds.length === 0));
});
fall("Personen: ein Link findet die Person ueber Kontakt-Id, Dublette oder Namen", () => {
  const p = P.firmenPersonen([reg("Till Oliver", "Muster", null, null)], [{ id: "a", name: "Till Muster", titel: null }, { id: "b", name: "Till O. Muster", titel: null }, { id: "c", name: "Eva Kern", titel: null }]);
  assert.deepEqual(["b", "Till Muster", "c", "Kern, Eva", "Niemand Da"].map((x) => P.personFinden(p, x)?.name ?? null), ["Till Oliver Muster", "Till Oliver Muster", "Eva Kern", "Eva Kern", null]);
});
fall("Personen: 400 Kontakte bleiben fluessig", () => {
  const viele = Array.from({ length: 400 }, (_, i) => ({ id: String(i), name: `Vorname${String.fromCharCode(97 + (i % 26))}${i} Nachname${i % 90}`, titel: null }));
  const t = performance.now();
  P.firmenPersonen(viele.slice(0, 5).map((x) => reg(x.name.split(" ")[0]!, x.name.split(" ")[1]!, null, null)), viele);
  const ms = performance.now() - t;
  assert.ok(ms < 400, `${Math.round(ms)} ms`);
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

// PM-2026-0082 und 0091
const heute = new Date(2026, 11, 28);
const texte = (a: ReturnType<typeof P.personenAngaben>, schluessel: string, rolle: string | null = "Geschäftsführer:in") => P.kartenTeile(a.get(schluessel), rolle, heute).map((t) => t.text);
fall("Karte: Alter, Dauer und Anteil aus den Entscheidern, Unbekanntes fehlt einzeln", () => {
  const p = P.firmenPersonen([{ ...reg("Michael", "Lutz", "Geschäftsführer(in)", "organ"), id: "1", birthDay: "1964-02-29T00:00:00.000Z" }], [{ id: "k", name: "Michael Lutz", titel: null }]);
  const e = { name: "Lutz, Michael".split(", ").reverse().join(" "), geburtsjahr: 1964, alter: 62, geschaeftsfuehrerSeit: { datum: "2003-10-23", mindestens: false, quelle: "Handelsregister" }, gesellschafterSeit: { datum: "2003-10-23", mindestens: true }, anteilProzent: 50, anteilMittelbarProzent: null, anteilGesamtProzent: 50 };
  const a = P.personenAngaben(p, [e], "Handelsregister", heute);
  assert.deepEqual(texte(a, "r-1"), ["62 Jahre", "Gesellschafter seit mindestens 23 Jahren", "Geschäftsführer seit 23 Jahren", "50 % beteiligt"]);
  assert.equal(P.kartenTeile(a.get("r-1"), "Geschäftsführer:in", heute)[2]!.beleg, "Beginn am 23.10.2003 (Handelsregister)");
  assert.equal(a.get("k-k"), undefined);
});
fall("Karte: ein Gateway ohne die neuen Felder oder ohne Antwort stoert nicht; das Alter kommt aus dem Geburtstag", () => {
  const p = P.firmenPersonen([{ ...reg("Michael", "Lutz", null, "organ"), id: "1", birthDay: "1964-12-29T00:00:00.000Z" }, { ...reg("Ohne", "Datum", null, "organ"), id: "2", birthDay: null }], []);
  assert.deepEqual(texte(P.personenAngaben(p, [{ name: "Michael Lutz" }], "Handelsregister", heute), "r-1"), ["61 Jahre"], "Geburtstag erst morgen");
  assert.deepEqual(texte(P.personenAngaben(p, [], "Handelsregister", heute), "r-1"), ["61 Jahre"]);
  assert.deepEqual(texte(P.personenAngaben(p, [], "Handelsregister", heute), "r-2"), []);
  // Companies House kennt nur Monat und Jahr: kein erfundener Geburtstag, kein Alter.
  assert.deepEqual(texte(P.personenAngaben(p, [], P.registerName("UK"), heute), "r-1"), []);
  assert.equal(P.geburtText("1932-06-01T00:00:00.000Z", P.registerName("UK")), "geboren 06/1932");
  assert.equal(P.geburtText("1964-02-29T00:00:00.000Z", "Handelsregister"), "geboren am 29.02.1964");
});
fall("Karte: gleicher Name, anderes Geburtsjahr wird nicht zugeordnet; ohne Unterscheidung niemand", () => {
  const zwei = [{ ...reg("Hans", "Maier", null, "organ"), id: "alt", birthDay: "1950-01-01" }, { ...reg("Hans", "Maier", null, "organ"), id: "jung", birthDay: "1985-01-01" }] as const;
  const p = P.firmenPersonen([...zwei], []);
  const a = P.personenAngaben(p, [{ name: "Hans Maier", geburtsjahr: 1985, anteilProzent: 100 }], "Handelsregister", heute);
  assert.deepEqual([texte(a, "r-alt"), texte(a, "r-jung")], [["76 Jahre"], ["41 Jahre", "100 % beteiligt"]]);
  assert.deepEqual(texte(P.personenAngaben(p, [{ name: "Hans Maier", anteilProzent: 100 }], "Handelsregister", heute), "r-jung"), ["41 Jahre"]);
});
fall("Karte: Beteiligung ueber eine Firma heisst mittelbar, beides zusammen nennt die Aufteilung", () => {
  const p = P.firmenPersonen([{ ...reg("Eva", "Kern", null, "organ"), id: "1" }], []);
  assert.deepEqual(texte(P.personenAngaben(p, [{ name: "Eva Kern", anteilProzent: null, anteilMittelbarProzent: 33.333, anteilGesamtProzent: 33.333 }], "Handelsregister", heute), "r-1"), ["33,33 % mittelbar beteiligt"]);
  const t = P.kartenTeile(P.personenAngaben(p, [{ name: "Eva Kern", anteilProzent: 10, anteilMittelbarProzent: 40, anteilGesamtProzent: 50 }], "Handelsregister", heute).get("r-1"), null, heute)[0]!;
  assert.deepEqual([t.text, t.beleg], ["50 % beteiligt", "Laut Gesellschafterlisten: 10 % unmittelbar, 40 % über eine andere Firma"]);
});
fall("Karte: ein Vorstand heisst nicht Geschaeftsfuehrer; Einordnung und Initialen auch ohne Kontakt", () => {
  const a = { geschaeftsfuehrerSeit: { datum: "2020-01-01", mindestens: false } };
  assert.equal(P.kartenTeile(a, "Vorstand", heute)[0]!.text, "Vorstand seit 6 Jahren");
  assert.equal(P.kartenTeile(a, "Liquidator:in", heute)[0]!.text, "In dieser Rolle seit 6 Jahren");
  assert.equal(P.personRang(null, { rollenArt: "organ" }), 3);
  assert.equal(P.personRang(null, { rollenArt: "prokura" }), 2);
  assert.equal(P.personRang("Einkäufer", null), 1);
  assert.equal(P.initialen("Dr. Andreas Stefan Hermann"), "AS");
});
console.log("alles ok");
