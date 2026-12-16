// Entscheider: Fehlendes nachholen (Umsetzungskatalog 2026-12-13, B16), ohne Datenbank und Netz:
//   lib/entscheider.ts            Luecken und "beherrschend" im Ergebnis
//   lib/kontaktstrecke/mittelbar.ts  welche Firmen der Kette sich nachholen lassen
//   lib/entscheider-nachholen.ts  was angestossen wird und was nicht
// Festgehaltene Regeln:
//   * Angestossen wird nur, was fuer das Urteil fehlt; die Firma selbst nur aus dem Bestand.
//   * Holdings ausserhalb des Bestands laufen als Vorpruefung, hoechstens drei je Aufruf.
//   * Eben gescheiterte und dauerhaft unlesbare Listen werden nicht erneut verlangt;
//     dieselbe Firma fruehestens nach sechs Stunden.
import assert from "node:assert/strict";
for (const k of ["DATABASE_URL", "UPSTREAM_MASTER_DATA_URL", "UPSTREAM_COMPANY_PROFILE_URL", "UPSTREAM_COMPANY_CONTACT_URL", "UPSTREAM_COMPANY_PUBLICATION_URL", "UPSTREAM_WEBSITE_URL", "UPSTREAM_STRUCTURED_CONTENT_URL", "EVENT_BUS_URL", "JWKS_URI"]) process.env[k] = "http://127.0.0.1:9/test";
process.env.INTERNAL_HMAC_SECRET = "test-geheimnis";
const E = await import("../src/lib/entscheider.ts");
const M = await import("../src/lib/kontaktstrecke/mittelbar.ts");
const N = await import("../src/lib/entscheider-nachholen.ts");
const { LESER_STAND } = await import("../src/lib/gesellschafterliste-nachholung.ts");

let fehler = 0;
const pruefe = async (name, fn) => { try { await fn(); console.log(`  ok   ${name}`); } catch (e) { fehler++; console.log(`  FEHL ${name}\n       ${e.stack ?? e.message}`); } };

const ZIEL = "BADOEYNHAUSEN_HRB_10512";
const HOLDING = "GUETERSLOH_HRB_4020";
const AUTH = { tenantId: "t-1", actorId: "u-1" };
const JETZT = new Date("2026-12-15T14:30:00Z");
const luecken = (a = {}) => ({ register: false, gesellschafterliste: false, kette: [], laeuft: false, ...a });
const offenOhneStand = (ids) => ids.map((companyId) => ({ companyId, stand: null }));

function aufbau(a = {}) {
  const aufrufe = [];
  const abh = {
    bestand: async () => new Set(a.bestand ?? [ZIEL]),
    offeneListen: async (ids) => (a.offeneListen === undefined ? offenOhneStand(ids) : typeof a.offeneListen === "function" ? a.offeneListen(ids) : a.offeneListen),
    anstossen: async (e) => {
      aufrufe.push(e);
      const geparkt = (a.geparkt ?? []).filter((id) => e.companyIds.includes(id));
      return { transactionId: e.transactionId, angestossen: e.companyIds.filter((id) => !geparkt.includes(id)), geparkt, unbekannt: [], nichtUnterstuetzt: [], mitBestelldatum: [], bestelldatumVorhanden: [], abdruckKuerzlichGelesen: [], rolleNeuGeholt: [], markerUebernommen: true };
    },
    gedaechtnis: a.gedaechtnis ?? new Map(),
    jetzt: () => a.jetzt ?? JETZT,
  };
  return { abh, aufrufe };
}

console.log("Ergebnis der Leseroute");
await pruefe("beherrschend: mehr als die Haelfte; ohne Quote oder ohne Urteil nicht entscheidbar", () => {
  assert.equal(E.beherrschendAus(true, 52), true);
  assert.equal(E.beherrschendAus(true, 50), false);
  assert.equal(E.beherrschendAus(true, null), null);
  assert.equal(E.beherrschendAus(false, 0), false);
  assert.equal(E.beherrschendAus(null, null), null);
});
await pruefe("Luecken aus dem Stand der Quellen und der Kette", () => {
  const person = { name: "Amier Alexander Shami", werte: { "person.istOrgan": { wert: true }, "person.beteiligt": { wert: null } } };
  const r = E.entscheiderAus({ companyId: ZIEL, name: "Horstmann Anlagentechnik GmbH", werte: {}, personen: [person], stand: { 0: "da", 1: "da", 2: "fehlt", 3: "fehlt", 4: "da" } });
  assert.deepEqual(r.luecken, { register: false, gesellschafterliste: true, kette: [], laeuft: false });
  assert.equal(r.personen[0].geschaeftsfuehrenderGesellschafter, null);
  const k = E.entscheiderAus({ companyId: "GUETERSLOH_HRB_4013", name: "Schirmer", werte: {}, personen: [person], stand: { 0: "da", 1: "da", 2: "da", 3: "fehlt", 4: "da" }, ketteOffen: [{ companyId: HOLDING, name: "AFS Holding GmbH" }] });
  assert.deepEqual(k.luecken.kette, [{ companyId: HOLDING, name: "AFS Holding GmbH" }]);
  assert.ok(k.hinweise.some((h) => h.includes("AFS Holding GmbH")));
  const l = E.entscheiderAus({ companyId: ZIEL, name: null, werte: {}, personen: [], stand: { 0: "da", 1: "laeuft", 2: "laeuft", 3: "fehlt", 4: "fehlt" } });
  assert.equal(l.luecken.laeuft, true);
  assert.equal(l.luecken.register, false);
});
await pruefe("Rollen fehlen: der Hinweis nennt den neuen Abruf, nicht 'Firma zuerst aufnehmen'", () => {
  const r = E.entscheiderAus({ companyId: ZIEL, name: null, werte: {}, personen: [{ name: "Petra Baumann", werte: {} }], stand: { 0: "da", 1: "fehlt", 2: "da", 3: "fehlt", 4: "da" } });
  assert.equal(r.luecken.register, true);
  assert.ok(r.hinweise.some((h) => /Rollen/.test(h)));
  assert.ok(!r.hinweise.some((h) => /zuerst aufnehmen/.test(h)));
});

await pruefe("ein 'laeuft' ohne frischen Lauf gilt als fehlend; mit frischem Lauf wird abgewartet", () => {
  const e = E.entscheiderAus({ companyId: ZIEL, name: null, werte: {}, personen: [], stand: { 0: "da", 1: "da", 2: "laeuft", 3: "fehlt", 4: "da" }, ketteOffen: [{ companyId: HOLDING, name: "H" }] });
  assert.equal(e.luecken.laeuft, true);
  const alt = E.lueckenNachLaufStand(e, new Set());
  assert.deepEqual(alt, { register: false, gesellschafterliste: true, kette: [{ companyId: HOLDING, name: "H" }], laeuft: false, ketteLaeuft: [] });
  const frisch = E.lueckenNachLaufStand(e, new Set([ZIEL, HOLDING]));
  assert.equal(frisch.laeuft, true);
  assert.equal(frisch.gesellschafterliste, false);
  assert.deepEqual(frisch.ketteLaeuft, [HOLDING]);
  assert.equal(E.LAUF_FRISCH_MINUTEN, 45);
});
await pruefe("eben angestossen und seither kein Lauf zu Ende: der Abruf laeuft, auch ohne sichtbaren Stand", () => {
  const T = Date.parse("2026-12-15T20:00:00Z");
  const min = (n) => n * 60_000;
  const offen = (am, ende, jetzt) => [...E.angestossenOffen({ ids: [ZIEL], angestossenAm: () => am, endeAm: () => ende, jetzt })];
  assert.deepEqual(offen(T, null, T + min(2)), [ZIEL], "noch kein Lauf je gesehen");
  assert.deepEqual(offen(T, T - min(60 * 24), T + min(2)), [ZIEL], "alter Endzustand aus demselben Monats-Vorgang zaehlt nicht");
  assert.deepEqual(offen(T, T + min(1), T + min(2)), [], "ein Lauf ist nach dem Anstoss zu Ende gegangen");
  assert.deepEqual(offen(T, null, T + min(E.ANSTOSS_GILT_MINUTEN)), [], "nach der Frist gilt wieder nur der sichtbare Stand");
  assert.deepEqual(offen(undefined, null, T), [], "nie angestossen");
  // Rollen angefordert: Der Stand der Quellen zeigt weder Luecke noch Lauf.
  const e = E.entscheiderAus({ companyId: ZIEL, name: null, werte: {}, personen: [], stand: { 0: "da", 1: "da", 2: "da", 3: "fehlt", 4: "da" }, ketteOffen: [{ companyId: HOLDING, name: "H" }] });
  assert.equal(E.lueckenNachLaufStand(e, new Set()).laeuft, false);
  const mit = E.lueckenNachLaufStand(e, new Set(), new Set([ZIEL, HOLDING]));
  assert.equal(mit.laeuft, true);
  assert.deepEqual(mit.ketteLaeuft, [HOLDING], "auch die angestossene Holding gilt als laufend");
});

console.log("Welche Firmen der Kette sich nachholen lassen");
const H = "MUSTER_HRB_77";
const kette = (standHolding, tiefe, holdingId = H, zeilenHolding = []) =>
  M.mittelbareBeteiligung({
    companyId: "Z",
    zeilenVon: (id) => (id === "Z" ? [{ typ: "FIRMA", gesellschafterCompanyId: holdingId, gesellschafterFirmaText: "Holding GmbH", prozent: 100 }, { typ: "FIRMA", gesellschafterFirmaText: "Unbekannte Stiftung", prozent: 0 }] : id === holdingId ? zeilenHolding : []),
    standVon: (id) => (id === "Z" ? { ergebnis: "LISTE" } : id === holdingId ? standHolding : undefined),
    istPerson: () => "nein",
    ...(tiefe !== undefined ? { maxTiefe: tiefe } : {}),
  });
await pruefe("nie gelesen oder gescheitert: nachholbar; ohne Zuordnung, endgueltiges Urteil, jenseits der Tiefe: nicht", () => {
  assert.deepEqual(kette(undefined).offenFirmen, [{ companyId: H, name: "Holding GmbH" }]);
  assert.deepEqual(kette({ ergebnis: "FEHLER" }).offenFirmen, [{ companyId: H, name: "Holding GmbH" }]);
  assert.deepEqual(kette({ ergebnis: "KEINE" }).offenFirmen, []);
  assert.deepEqual(kette({ ergebnis: "UNSICHER" }).offenFirmen, []);
  assert.deepEqual(kette(undefined, 0).offenFirmen, []);
  assert.ok(kette(undefined).offen.includes("Unbekannte Stiftung"));
});
await pruefe("Holding ohne Gesellschafterliste im Register (KG, HRA): offen genannt, aber nie als nachholbar", () => {
  const kg = kette(undefined, undefined, "MUSTER_HRA_12");
  assert.deepEqual(kg.offenFirmen, []);
  assert.ok(kg.offen.includes("Holding GmbH"));
  assert.equal(kg.beteiligt, null);
});
await pruefe("Holding mit Stand LISTE, aber ohne Zeilen: nicht entscheidbar statt 'niemand beteiligt'", () => {
  const leer = kette({ ergebnis: "LISTE" }, undefined, H, []);
  assert.equal(leer.beteiligt, null);
  assert.ok(leer.offen.includes("Holding GmbH"));
  const voll = M.mittelbareBeteiligung({
    companyId: "Z",
    zeilenVon: (id) => (id === "Z" ? [{ typ: "FIRMA", gesellschafterCompanyId: H, gesellschafterFirmaText: "Holding GmbH", prozent: 100 }] : [{ typ: "PERSON", personName: "Andere Person", prozent: 100 }]),
    standVon: () => ({ ergebnis: "LISTE" }),
    istPerson: () => "nein",
  });
  assert.equal(voll.beteiligt, false, "Liste der Holding gelesen, Person steht nicht darin: nicht beteiligt");
});
await pruefe("Kette: laufende Firmen werden nicht erneut angestossen; nicht nachholbare belegen keinen Platz", async () => {
  const ids = ["A_HRB_1", "B_HRB_2", "C_HRB_3", "D_HRB_4", "E_HRB_5"];
  const dauerhaft = { ergebnis: "FEHLER", fehler: "Gericht nicht im Portal-Select", geprueftAt: "2026-12-15T10:00:00Z" };
  // A laeuft schon, B und C sind dauerhaft nicht lesbar: D und E kommen zum Zug.
  const a = aufbau({ offeneListen: (gefragt) => gefragt.map((companyId) => ({ companyId, stand: companyId === "B_HRB_2" || companyId === "C_HRB_3" ? dauerhaft : null })) });
  const r = await N.entscheiderNachholen(AUTH, ZIEL, luecken({ kette: ids.map((companyId) => ({ companyId, name: companyId })), ketteLaeuft: ["A_HRB_1"] }), a.abh);
  assert.deepEqual(r.angestossen, ["D_HRB_4", "E_HRB_5"]);
  assert.deepEqual(r.ausgelassen.map((x) => x.companyId), ["B_HRB_2", "C_HRB_3"]);
});

console.log("Was angestossen wird");
await pruefe("nichts fehlt: kein Aufruf, auch der Bestand wird nicht gelesen", async () => {
  let gelesen = false;
  const { abh, aufrufe } = aufbau();
  abh.bestand = async () => { gelesen = true; return new Set(); };
  const r = await N.entscheiderNachholen(AUTH, ZIEL, luecken(), abh);
  assert.deepEqual(r, { angestossen: [], ausgelassen: [] });
  assert.equal(aufrufe.length, 0);
  assert.equal(gelesen, false);
});
await pruefe("Befund Horstmann: Liste fehlt, Firma im Bestand → Nachholung im Monats-Vorgang, ohne Kontingent", async () => {
  const { abh, aufrufe } = aufbau();
  const r = await N.entscheiderNachholen(AUTH, ZIEL, luecken({ gesellschafterliste: true }), abh);
  assert.deepEqual(r.angestossen, [ZIEL]);
  assert.equal(aufrufe.length, 1);
  assert.equal(aufrufe[0].zweck, "nachholung");
  assert.equal(aufrufe[0].transactionId, "gesellschafterlisten:u-1:2026-12");
  assert.equal(aufrufe[0].mitGesellschafterliste, true);
  assert.equal(aufrufe[0].mitRolle, true);
  assert.equal(aufrufe[0].mitBestelldatum, false);
});
await pruefe("Firma nicht im Bestand: nicht angefasst", async () => {
  const { abh, aufrufe } = aufbau({ bestand: [] });
  const r = await N.entscheiderNachholen(AUTH, ZIEL, luecken({ register: true, gesellschafterliste: true }), abh);
  assert.deepEqual(r.angestossen, []);
  assert.deepEqual(r.ausgelassen, [{ companyId: ZIEL, grund: "nicht_im_bestand" }]);
  assert.equal(aufrufe.length, 0);
});
await pruefe("Befund ATB WATER: Rollen fehlen → Abruf, auch wenn die Liste gerade nicht lesbar waere", async () => {
  const { abh, aufrufe } = aufbau({ offeneListen: [] });
  const r = await N.entscheiderNachholen(AUTH, ZIEL, luecken({ register: true }), abh);
  assert.deepEqual(r.angestossen, [ZIEL]);
  assert.equal(aufrufe[0].zweck, "nachholung");
});
await pruefe("Befund Schirmer: Liste der Holding fehlt → Holding ausserhalb des Bestands als Vorpruefung", async () => {
  const { abh, aufrufe } = aufbau({ bestand: ["GUETERSLOH_HRB_4013"] });
  const r = await N.entscheiderNachholen(AUTH, "GUETERSLOH_HRB_4013", luecken({ kette: [{ companyId: HOLDING, name: "AFS Holding GmbH" }] }), abh);
  assert.deepEqual(r.angestossen, [HOLDING]);
  assert.equal(aufrufe.length, 1);
  assert.equal(aufrufe[0].zweck, "vorpruefung");
  assert.equal(aufrufe[0].transactionId, "entscheider-kette:u-1:2026-12");
});
await pruefe("Holding im Bestand: Nachholung, zusammen mit der Firma in einem Aufruf", async () => {
  const { abh, aufrufe } = aufbau({ bestand: [ZIEL, HOLDING] });
  const r = await N.entscheiderNachholen(AUTH, ZIEL, luecken({ gesellschafterliste: true, kette: [{ companyId: HOLDING, name: "H" }] }), abh);
  assert.deepEqual(r.angestossen, [ZIEL, HOLDING]);
  assert.equal(aufrufe.length, 1);
  assert.deepEqual(aufrufe[0].companyIds, [ZIEL, HOLDING]);
});
await pruefe("Liste eben erst gescheitert (master-data nennt sie nicht als offen): nicht erneut", async () => {
  const { abh, aufrufe } = aufbau({ offeneListen: [] });
  const r = await N.entscheiderNachholen(AUTH, ZIEL, luecken({ gesellschafterliste: true }), abh);
  assert.deepEqual(r.ausgelassen, [{ companyId: ZIEL, grund: "liste_nicht_lesbar" }]);
  assert.equal(aufrufe.length, 0);
});
await pruefe("dauerhafter Fehler (Gericht nicht im Portal): nicht erneut", async () => {
  const stand = { ergebnis: "FEHLER", fehler: "Gericht nicht im Portal-Select", geprueftAt: "2026-12-01T00:00:00Z" };
  const { abh, aufrufe } = aufbau({ offeneListen: [{ companyId: ZIEL, stand }] });
  const r = await N.entscheiderNachholen(AUTH, ZIEL, luecken({ gesellschafterliste: true }), abh);
  assert.deepEqual(r.ausgelassen, [{ companyId: ZIEL, grund: "liste_nicht_lesbar" }]);
  assert.equal(aufrufe.length, 0);
});
await pruefe("G6, Befund Horstmann: vom alten Leser verworfene Liste wird neu gelesen, eine frisch verworfene nicht", async () => {
  // Zeitpunkte relativ zum Stand des Lesers, damit der Fall ein Anheben des Stands uebersteht.
  const standMs = Date.parse(LESER_STAND.seit);
  const alt = { ergebnis: "FEHLER", fehler: "UNSICHER: weder Stammkapital noch vollstaendige Prozentangaben", geprueftAt: new Date(standMs - 38 * 3_600_000).toISOString() };
  const a = aufbau({ offeneListen: [{ companyId: ZIEL, stand: alt }] });
  const r = await N.entscheiderNachholen(AUTH, ZIEL, luecken({ gesellschafterliste: true }), a.abh);
  assert.deepEqual(r, { angestossen: [ZIEL], ausgelassen: [] });
  assert.equal(a.aufrufe[0].zweck, "nachholung");
  const frisch = { ...alt, geprueftAt: new Date(standMs + 10 * 3_600_000).toISOString() };
  const b = aufbau({ offeneListen: [{ companyId: ZIEL, stand: frisch }] });
  const s = await N.entscheiderNachholen(AUTH, ZIEL, luecken({ gesellschafterliste: true }), b.abh);
  assert.deepEqual(s.ausgelassen, [{ companyId: ZIEL, grund: "liste_nicht_lesbar" }]);
  assert.equal(b.aufrufe.length, 0);
  // Auch die Holding in der Kette: ihre alte Verwerfung haelt die Vorpruefung nicht mehr auf.
  const c = aufbau({ offeneListen: [{ companyId: HOLDING, stand: alt }] });
  const k = await N.entscheiderNachholen(AUTH, ZIEL, luecken({ kette: [{ companyId: HOLDING, name: "Holding" }] }), c.abh);
  assert.deepEqual(k.angestossen, [HOLDING]);
});
await pruefe("master-data ohne Stand-Endpunkt: jede Liste gilt als offen", async () => {
  const { abh } = aufbau({ offeneListen: null });
  const r = await N.entscheiderNachholen(AUTH, ZIEL, luecken({ gesellschafterliste: true }), abh);
  assert.deepEqual(r.angestossen, [ZIEL]);
});
await pruefe("dieselbe Firma fruehestens nach sechs Stunden erneut, je Nutzer", async () => {
  const gedaechtnis = new Map();
  const a = aufbau({ gedaechtnis });
  await N.entscheiderNachholen(AUTH, ZIEL, luecken({ gesellschafterliste: true }), a.abh);
  const b = aufbau({ gedaechtnis, jetzt: new Date(JETZT.getTime() + 5 * 3_600_000) });
  const r = await N.entscheiderNachholen(AUTH, ZIEL, luecken({ gesellschafterliste: true }), b.abh);
  assert.deepEqual(r.ausgelassen, [{ companyId: ZIEL, grund: "kuerzlich_angestossen" }]);
  assert.equal(b.aufrufe.length, 0);
  const c = aufbau({ gedaechtnis, jetzt: new Date(JETZT.getTime() + 7 * 3_600_000) });
  assert.deepEqual((await N.entscheiderNachholen(AUTH, ZIEL, luecken({ gesellschafterliste: true }), c.abh)).angestossen, [ZIEL]);
  const d = aufbau({ gedaechtnis });
  assert.deepEqual((await N.entscheiderNachholen({ tenantId: "t-1", actorId: "u-2" }, ZIEL, luecken({ gesellschafterliste: true }), d.abh)).angestossen, [ZIEL]);
});
await pruefe("hoechstens drei Firmen der Kette je Aufruf", async () => {
  const k = ["A_HRB_1", "A_HRB_2", "A_HRB_3", "A_HRB_4", "A_HRB_5"].map((companyId) => ({ companyId, name: companyId }));
  const { abh, aufrufe } = aufbau();
  const r = await N.entscheiderNachholen(AUTH, ZIEL, luecken({ kette: k }), abh);
  assert.deepEqual(r.angestossen, ["A_HRB_1", "A_HRB_2", "A_HRB_3"]);
  assert.equal(aufrufe.length, 1);
  assert.equal(N.KETTE_JE_AUFRUF, 3);
});
await pruefe("Kontingent erschoepft: als ausgelassen mit Grund, kein Eintrag im Gedaechtnis", async () => {
  const gedaechtnis = new Map();
  const { abh } = aufbau({ bestand: ["Z_HRB_1"], geparkt: [HOLDING], gedaechtnis });
  const r = await N.entscheiderNachholen(AUTH, "Z_HRB_1", luecken({ kette: [{ companyId: HOLDING, name: "H" }] }), abh);
  assert.deepEqual(r.angestossen, []);
  assert.deepEqual(r.ausgelassen, [{ companyId: HOLDING, grund: "kontingent" }]);
  assert.equal(gedaechtnis.size, 0);
});
await pruefe("B14: beide Vorgaenge des Nachholens sind Kurzweg-Vorgaenge (nur Register geplant)", async () => {
  const K = await import("../src/lib/kurzweg-vorgang.ts");
  const G = await import("../src/lib/gesellschafterliste-nachholung.ts");
  assert.equal(K.istKurzwegVorgang(N.ketteVorgang(AUTH.actorId, JETZT)), true);
  assert.equal(K.istKurzwegVorgang(G.nachholVorgang(AUTH.actorId, JETZT)), true);
});
await pruefe("jeder Grund hat einen Satz fuer den Nutzer", () => {
  for (const g of ["nicht_im_bestand", "kuerzlich_angestossen", "liste_nicht_lesbar", "kontingent", "unbekannt", "kein_deutsches_register"]) assert.ok(N.ausgelassenText(g).length > 20, g);
});

console.log(fehler === 0 ? "\nalle Pruefungen bestanden" : `\n${fehler} Pruefung(en) fehlgeschlagen`);
process.exit(fehler === 0 ? 0 : 1);
