// Kontaktstrecke: Speicherzugriff gegen ein echtes Postgres im Prozess (PGlite) mit der
// echten Migration. Prueft die SQL, die Transaktion beim Festhalten, Dubletten, Sperren,
// Tagesfreigabe, Faelligkeit, Vorgangsschutz und Kennzahlen.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import S from "../src/lib/kontaktstrecke/store.ts";

let fehler = 0;
async function pruefe(name, fn) {
  try { await fn(); console.log(`  ok   ${name}`); }
  catch (e) { fehler++; console.log(`  FEHL ${name}\n       ${e.stack?.split("\n").slice(0, 3).join("\n       ") ?? e}`); }
}

const db = new PGlite();
await db.exec(`CREATE TABLE "TenantMember" ("tenantId" TEXT NOT NULL, "actorId" TEXT NOT NULL UNIQUE, "role" TEXT NOT NULL DEFAULT 'member', "name" TEXT);
INSERT INTO "TenantMember" VALUES ('t1','anna','owner','Anna'), ('t1','ben','member','Ben'), ('t1','cleo','member','Cleo'), ('t2','dora','owner','Dora');`);
await db.exec(readFileSync(new URL("../prisma/migrations/20261212_kontaktstrecke/migration.sql", import.meta.url), "utf8"));
const query = async (text, params) => { const r = await db.query(text, params); return { rows: r.rows, rowCount: r.affectedRows || r.rows.length }; };
const pool = { query, connect: async () => ({ query, release() {} }) };

const eingabe = {
  name: "Probe", tagesziel: 2, arbeitstage: [1, 2, 3, 4, 5],
  stufen: [
    { id: "mail", name: "Mail", kanal: "mail", ausfuehrung: "mensch", nach: null, warteTage: 0 },
    { id: "brief", name: "Brief", kanal: "brief", ausfuehrung: "ava", nach: "mail", warteTage: 5 },
    { id: "anruf", name: "Anruf", kanal: "telefon", ausfuehrung: "mensch", nach: "brief", warteTage: 3 },
  ],
  kriterien: [{ id: "rechtsform", feld: "firma.rechtsform", vergleich: "gleich", wert: "GmbH", muss: true }],
};
const MO = "2026-12-14";
let strecke;

console.log("Strecke");
await pruefe("anlegen, lesen, aendern, je Organisation getrennt", async () => {
  strecke = await S.speichereStrecke(pool, "t1", "anna", null, eingabe);
  assert.equal(strecke.stufen.length, 3); assert.deepEqual(strecke.arbeitstage, [1, 2, 3, 4, 5]); assert.equal(strecke.tagesziel, 2);
  assert.equal((await S.listeStrecken(pool, "t1")).length, 1);
  assert.equal((await S.listeStrecken(pool, "t2")).length, 0);
  assert.equal(await S.leseStrecke(pool, "t2", strecke.id), null);
  const g = await S.speichereStrecke(pool, "t1", "anna", strecke.id, { ...eingabe, name: "Probe 2" });
  assert.equal(g.name, "Probe 2"); assert.equal(g.id, strecke.id);
});

console.log("Leads und Dubletten");
let l1, l2, l3;
await pruefe("drei Leads im Vorrat, hoechster Score zuerst", async () => {
  l1 = (await S.legeLeadAn(pool, "t1", "ben", strecke, { streckeId: strecke.id, companyId: "DE_A", companyName: "A GmbH", personId: "p_a", personName: "Ada A", status: "bereit", score: 60 }, MO)).lead;
  l2 = (await S.legeLeadAn(pool, "t1", "ben", strecke, { streckeId: strecke.id, companyId: "DE_B", companyName: "B GmbH", status: "bereit", score: 90 }, MO)).lead;
  l3 = (await S.legeLeadAn(pool, "t1", "ben", strecke, { streckeId: strecke.id, companyId: "DE_C", companyName: "C GmbH", status: "bereit", score: 75 }, MO)).lead;
  assert.equal(l1.status, "bereit"); assert.deepEqual(l1.stand, {}); assert.equal(l1.zustaendigName, "Ben");
});
await pruefe("dieselbe Firma durch ein anderes Mitglied: kein zweiter Lead, der vorhandene kommt zurueck", async () => {
  const r = await S.legeLeadAn(pool, "t1", "cleo", strecke, { streckeId: strecke.id, companyId: "DE_A", status: "aktiv" }, MO);
  assert.equal(r.neu, false); assert.equal(r.lead.id, l1.id); assert.equal(r.lead.zustaendig, "ben"); assert.equal(r.lead.status, "bereit");
  assert.equal((await S.listeLeads(pool, "t1", { limit: 50, offset: 0 })).gesamt, 3);
});
await pruefe("andere Organisation darf dieselbe Firma fuehren", async () => {
  const s2 = await S.speichereStrecke(pool, "t2", "dora", null, eingabe);
  assert.equal((await S.legeLeadAn(pool, "t2", "dora", s2, { streckeId: s2.id, companyId: "DE_A" }, MO)).neu, true);
});

console.log("Tagesfreigabe und Faelligkeit");
await pruefe("Sonntag: nichts", async () => {
  const r = await S.tagesfreigabe(pool, "t1", "ben", strecke, "2026-12-13");
  assert.deepEqual([r.freigegeben, r.arbeitstag, r.vorrat], [0, false, 3]);
});
await pruefe("Montag: zwei von drei, die mit dem hoechsten Score; zweiter Aufruf am selben Tag gibt nichts mehr frei", async () => {
  const r = await S.tagesfreigabe(pool, "t1", "ben", strecke, MO);
  assert.deepEqual([r.freigegeben, r.heuteGesamt, r.vorrat], [2, 2, 1]);
  l1 = await S.leseLead(pool, "t1", l1.id); l2 = await S.leseLead(pool, "t1", l2.id); l3 = await S.leseLead(pool, "t1", l3.id);
  assert.deepEqual([l1.status, l2.status, l3.status], ["bereit", "aktiv", "aktiv"]);
  assert.equal(l2.aktivAb, MO); assert.equal(l2.stand.mail.faelligAb, MO);
  assert.equal((await S.tagesfreigabe(pool, "t1", "ben", strecke, MO)).freigegeben, 0);
});
await pruefe("Dienstag: der dritte", async () => {
  assert.equal((await S.tagesfreigabe(pool, "t1", "ben", strecke, "2026-12-15")).freigegeben, 1);
  l1 = await S.leseLead(pool, "t1", l1.id); assert.equal(l1.status, "aktiv");
});
await pruefe("faellig: nur die eigenen, AVA ist dran; fremdes Mitglied sieht nichts", async () => {
  const f = await S.faellig(pool, "t1", "ben", [strecke], { limit: 50 }, MO);
  assert.deepEqual(f.map((x) => [x.lead.companyId, x.stufe.id, x.zustand]), [["DE_B", "mail", "vorbereiten"], ["DE_C", "mail", "vorbereiten"]]);
  assert.equal((await S.faellig(pool, "t1", "cleo", [strecke], { limit: 50 }, MO)).length, 0);
});

console.log("Protokoll");
await pruefe("Entwurf → wartet auf den Menschen; gesendet mit Beleg → erledigt, Brief wird faellig", async () => {
  // Fester Zeitpunkt, damit die Reihenfolge der beiden Entwuerfe nicht am Tagesdatum haengt.
  let r = await S.meldeAktivitaet(pool, "t1", "ben", strecke, l2, { kanal: "mail", ereignis: "entwurf", beleg: "m-1", zeitpunkt: "2026-12-14T08:00:00+01:00" }, MO);
  assert.equal(r.neu, true); assert.equal(r.aktivitaet.stufe, "mail"); assert.equal(r.lead.stand.mail.vorbereitetAm, MO);
  const f = await S.faellig(pool, "t1", "ben", [strecke], { zustand: "warten", limit: 50 }, MO);
  assert.deepEqual(f.map((x) => x.lead.companyId), ["DE_B"]);
  assert.equal(f[0].entwurf, undefined, "ohne Wunsch kommt kein Entwurf mit");
  // Ein spaeterer Entwurf derselben Stufe mit Text: mit mitEntwurf kommt der juengste mit.
  await S.meldeAktivitaet(pool, "t1", "ben", strecke, r.lead, { kanal: "mail", ereignis: "entwurf", beleg: "m-1b", zeitpunkt: "2026-12-14T09:30:00+01:00", daten: { entwurf: "Guten Tag Frau Berg", link: "https://example.org/profil" } }, MO);
  const mit = await S.faellig(pool, "t1", "ben", [strecke], { zustand: "warten", limit: 50, mitEntwurf: true }, MO);
  assert.equal(mit.length, 1);
  assert.equal(mit[0].entwurf.daten.entwurf, "Guten Tag Frau Berg");
  assert.match(mit[0].entwurf.zeitpunkt, /^2026-12-14T08:30:00/);
  const alle = await S.faellig(pool, "t1", "ben", [strecke], { limit: 50, mitEntwurf: true }, MO);
  assert.ok(alle.filter((x) => x.zustand === "vorbereiten").every((x) => x.entwurf === undefined), "Schritte, bei denen AVA dran ist, tragen keinen Entwurf");
  r = await S.meldeAktivitaet(pool, "t1", "ben", strecke, r.lead, { kanal: "mail", ereignis: "gesendet", beleg: "m-1", erfasstVon: "mitglied", zeitpunkt: "2026-12-14T10:00:00+01:00" }, MO);
  l2 = r.lead;
  assert.equal(l2.stand.mail.erledigtAm, MO); assert.equal(l2.stand.brief.faelligAb, "2026-12-21");
});
await pruefe("derselbe Beleg ein zweites Mal: nichts doppelt, Stand unveraendert", async () => {
  const r = await S.meldeAktivitaet(pool, "t1", "ben", strecke, l2, { kanal: "mail", ereignis: "gesendet", beleg: "m-1" }, "2026-12-16");
  assert.equal(r.neu, false);
  assert.equal((await S.listeAktivitaeten(pool, "t1", l2.id)).filter((a) => a.ereignis === "gesendet").length, 1);
  assert.equal((await S.leseLead(pool, "t1", l2.id)).stand.mail.erledigtAm, MO);
});
await pruefe("Interesse: gestoppt, Interessen-Wert gesetzt, nichts mehr faellig", async () => {
  const r = await S.meldeAktivitaet(pool, "t1", "ben", strecke, l2, { kanal: "mail", ereignis: "antwort", klasse: "interesse", beleg: "m-2", erfasstVon: "dienst" }, "2026-12-16");
  assert.equal(r.lead.status, "gestoppt"); assert.equal(r.lead.interesse, 50); assert.equal(r.fortschritt.wirkung, "stoppen");
  assert.equal((await S.faellig(pool, "t1", "ben", [strecke], { limit: 50 }, "2027-01-30")).filter((x) => x.lead.id === l2.id).length, 0);
});

console.log("Sperren");
await pruefe("Widerspruch: Sperre fuer Firma und Person, Lead gestoppt, danach kein Entwurf mehr", async () => {
  const r = await S.meldeAktivitaet(pool, "t1", "ben", strecke, l1, { kanal: "mail", ereignis: "antwort", klasse: "widerspruch" }, "2026-12-16");
  assert.equal(r.fortschritt.gesperrt, true); assert.equal(r.lead.status, "gestoppt");
  const s = await S.aktiveSperren(pool, "t1", { personId: "p_a" });
  assert.equal(s.length, 1); assert.equal(s[0].art, "widerspruch"); assert.equal(s[0].companyId, "DE_A");
  assert.equal((await S.aktiveSperren(pool, "t1", { companyId: "DE_A", kanal: "brief" })).length, 1, "gilt fuer jeden Kanal");
  assert.equal((await S.aktiveSperren(pool, "t2", { companyId: "DE_A" })).length, 0, "nicht in der anderen Organisation");
  await assert.rejects(() => S.meldeAktivitaet(pool, "t1", "ben", strecke, r.lead, { kanal: "brief", ereignis: "entwurf" }, "2026-12-17"), (e) => e instanceof S.GesperrtFehler && e.sperren.length === 1);
  const g = await S.meldeAktivitaet(pool, "t1", "ben", strecke, r.lead, { kanal: "mail", ereignis: "notiz", erfasstVon: "mitglied", notiz: "Vermerk" }, "2026-12-17");
  assert.equal(g.neu, true, "Vermerke bleiben moeglich");
});
await pruefe("Sperre ueber die Adresse: nur der Hash wird gespeichert, Gross-/Kleinschreibung egal", async () => {
  const s = await S.legeSperreAn(pool, "t1", "ben", { email: "Max.Muster@Beispiel.de", art: "manuell", grund: "Wunsch am Telefon" });
  assert.equal(s.adresse, true);
  const roh = await db.query(`SELECT "adressHash" FROM "KontaktSperre" WHERE "id" = $1`, [s.id]);
  assert.match(roh.rows[0].adressHash, /^[0-9a-f]{64}$/);
  assert.equal((await S.aktiveSperren(pool, "t1", { email: "max.muster@beispiel.de" })).length, 1);
  assert.equal((await S.aktiveSperren(pool, "t1", { email: "anders@beispiel.de" })).length, 0);
});
await pruefe("Pause bis Datum: Lead pausiert, wacht am Stichtag auf; abgelaufene Sperre gilt nicht mehr", async () => {
  await S.legeSperreAn(pool, "t1", "ben", { companyId: "DE_C", art: "pause", bis: "2027-02-01", grund: "erst nach dem Jahresabschluss" });
  assert.equal((await S.leseLead(pool, "t1", l3.id)).status, "pausiert");
  assert.equal((await S.faellig(pool, "t1", "ben", [strecke], { limit: 50 }, "2027-01-31")).filter((x) => x.lead.id === l3.id).length, 0);
  const f = (await S.faellig(pool, "t1", "ben", [strecke], { limit: 50 }, "2027-02-01")).filter((x) => x.lead.id === l3.id);
  assert.equal(f.length, 1); assert.equal(f[0].faelligAb, "2027-02-01");
  assert.equal((await S.leseLead(pool, "t1", l3.id)).status, "aktiv");
  assert.equal((await S.aktiveSperren(pool, "t1", { companyId: "DE_C" }, "2027-02-02")).length, 0);
});
await pruefe("Sperre nur fuer einen Kanal haelt den Lead nicht an", async () => {
  await S.legeSperreAn(pool, "t1", "ben", { companyId: "DE_C", art: "manuell", kanal: "telefon" });
  assert.equal((await S.leseLead(pool, "t1", l3.id)).status, "aktiv");
  assert.equal((await S.aktiveSperren(pool, "t1", { companyId: "DE_C", kanal: "mail" }, "2027-02-02")).length, 0);
  assert.equal((await S.aktiveSperren(pool, "t1", { companyId: "DE_C", kanal: "telefon" }, "2027-02-02")).length, 1);
});
await pruefe("aufheben", async () => {
  const s = (await S.listeSperren(pool, "t1", 50)).find((x) => x.kanal === "telefon");
  assert.equal(await S.hebeSperreAuf(pool, "t1", "ben", s.id), true);
  assert.equal(await S.hebeSperreAuf(pool, "t1", "ben", s.id), false);
});

console.log("Lead von Hand aendern");
await pruefe("gestoppten Lead wieder aktivieren: Offenes fruehestens heute", async () => {
  l2 = await S.leseLead(pool, "t1", l2.id);
  const g = await S.aendereLead(pool, "t1", strecke, l2, { status: "aktiv" }, "2027-01-11");
  assert.equal(g.status, "aktiv"); assert.equal(g.stoppGrund, null); assert.equal(g.stand.brief.faelligAb, "2027-01-11"); assert.equal(g.stand.mail.erledigtAm, MO);
});
await pruefe("Pruefergebnis, Score, Kontaktgrundlage und Zustaendigkeit", async () => {
  const g = await S.aendereLead(pool, "t1", strecke, await S.leseLead(pool, "t1", l3.id), {
    pruefung: [{ id: "rechtsform", feld: "firma.rechtsform", muss: true, status: "erfuellt", wert: "GmbH", quelle: "Handelsregister", geprueftAm: "2026-12-14" }],
    score: 82.5, kontaktgrundlage: { mail: "keine", brief: "mutmasslich" }, zustaendig: "cleo",
  });
  assert.equal(g.pruefung[0].status, "erfuellt"); assert.equal(g.score, 82.5); assert.equal(g.kontaktgrundlage.mail, "keine"); assert.equal(g.zustaendigName, "Cleo");
});

console.log("Vorgangsschutz");
await pruefe("gleicher Schluessel: zweiter Aufruf bekommt den vorhandenen Vorgang", async () => {
  const a = await S.reserviereVorgang(pool, "t1", "ben", { leadId: l2.id, kanal: "brief", schluessel: "sha-abc-123456" });
  const b = await S.reserviereVorgang(pool, "t1", "ben", { leadId: l2.id, kanal: "brief", schluessel: "sha-abc-123456" });
  assert.equal(a.neu, true); assert.equal(b.neu, false); assert.equal(b.vorgang.id, a.vorgang.id); assert.equal(b.vorgang.zustand, "freigegeben");
  const c = await S.aendereVorgang(pool, "t1", a.vorgang.id, { zustand: "uebergeben", beleg: "vs-77" });
  assert.equal(c.zustand, "uebergeben"); assert.equal(c.beleg, "vs-77");
  assert.equal((await S.reserviereVorgang(pool, "t1", "ben", { kanal: "brief", schluessel: "sha-abc-123456" })).vorgang.beleg, "vs-77");
  assert.equal(await S.aendereVorgang(pool, "t2", a.vorgang.id, { zustand: "fehler" }), null, "fremde Organisation");
});
await pruefe("sicher nicht gesendet: derselbe Schluessel darf neu vergeben werden; ungewisser Ausgang und anderer Fehler nicht", async () => {
  const a = await S.reserviereVorgang(pool, "t1", "ben", { leadId: l2.id, kanal: "brief", schluessel: "sha-def-123456" });
  await S.aendereVorgang(pool, "t1", a.vorgang.id, { zustand: "fehler", fehler: "nicht_gesendet: Zugang abgelaufen" });
  const b = await S.reserviereVorgang(pool, "t1", "cleo", { leadId: l2.id, kanal: "brief", schluessel: "sha-def-123456" });
  assert.equal(b.neu, true); assert.equal(b.vorgang.id, a.vorgang.id); assert.equal(b.vorgang.zustand, "freigegeben"); assert.equal(b.vorgang.fehler, null);
  // Ausgang ungewiss: bleibt „freigegeben“ und gesperrt.
  assert.equal((await S.reserviereVorgang(pool, "t1", "ben", { kanal: "brief", schluessel: "sha-def-123456" })).neu, false);
  await S.aendereVorgang(pool, "t1", a.vorgang.id, { zustand: "fehler", fehler: "Dienst meldet Fehler nach Annahme" });
  assert.equal((await S.reserviereVorgang(pool, "t1", "ben", { kanal: "brief", schluessel: "sha-def-123456" })).neu, false);
  const offen = await S.listeVorgaenge(pool, "t1", { limit: 50 });
  assert.deepEqual(offen.map((v) => v.zustand).sort(), ["fehler"]);
  assert.equal((await S.listeVorgaenge(pool, "t1", { zustand: ["uebergeben"], limit: 50 })).length, 1);
});

console.log("Lead prüfen");
const Pm = await import("../src/lib/kontaktstrecke/pruefung.ts");
const P = Pm.default?.pruefeLead ? Pm.default : Pm;
const w = (wert, quelle = "Test") => ({ wert, quelle });
const k = (feld, vergleich, wert, muss = true) => ({ id: feld.replace(/\./g, "_").toLowerCase(), feld, vergleich, ...(wert !== undefined ? { wert } : {}), muss });
const pruefStrecke = await S.speichereStrecke(pool, "t1", "anna", null, {
  name: "Prüfprobe", stufen: eingabe.stufen,
  kriterien: [k("firma.rechtsform", "gleich", "GmbH"), k("person.alter", "kleiner", 60), k("person.rolleSeitJahre", "mindestens", 3), k("person.istGesellschafter", "gleich", true)],
  scoring: { dimensionen: [{ id: "wirtschaft", name: "Wirtschaft", gewicht: 100, formel: "(finanzen.ergebnisPositivJahre ?? 0) / 3" }] },
});
let pl = (await S.legeLeadAn(pool, "t1", "ben", pruefStrecke, { streckeId: pruefStrecke.id, companyId: "DE_P", companyName: "P GmbH" }, MO)).lead;
let jetzt = new Date("2026-12-14T08:00:00Z");
let felderDaten;
const abrufe = [];
const abh = {
  ladeFelder: async (ids, o) => { abh.letzteStufe = o.bisStufe; return new Map([[ids[0], felderDaten]]); },
  kurzabruf: async (a) => { abrufe.push(a); return { angestossen: a.companyIds, geparkt: [], unbekannt: [], nichtUnterstuetzt: [] }; },
  speichere: S.speicherePruefung,
  jetzt: () => jetzt,
};
const stand = (bis, laeuft) => Object.fromEntries([0, 1, 2, 3, 4].map((s) => [s, s <= bis ? "da" : s === laeuft ? "laeuft" : "fehlt"]));
const laufPruefung = async () => { const r = await P.pruefeLead(pool, { tenantId: "t1", actorId: "ben" }, pruefStrecke, pl, { anstossen: true }, abh); pl = r.lead; return r; };
const gf = (werte) => ({ personId: "p_jan", name: "Jung, Jan", werte });

await pruefe("Stufe 0 bestanden: Registerabruf angestossen (ohne Gesellschafterliste), Lead bleibt in Pruefung", async () => {
  felderDaten = { companyId: "DE_P", name: "P GmbH", werte: { "firma.rechtsform": w("GmbH") }, personen: [], stand: stand(0) };
  const r = await laufPruefung();
  assert.equal(r.urteil, "offen"); assert.equal(r.angestossen, "register"); assert.equal(r.fehlt, "Registerabruf"); assert.equal(r.wartet, true);
  assert.equal(abrufe.length, 1); assert.equal(abrufe[0].mitGesellschafterliste, false); assert.equal(abrufe[0].mitBestelldatum, false);
  assert.equal(abrufe[0].vorpruefung, true, "der Abruf vor dem Eintritt ist eine Vorprüfung (zählt nicht als aktive Firma)");
  assert.match(abrufe[0].transactionId, /^vorpruefung:.+:ben:\d{4}-\d{2}$/, "ein Vorgang je Strecke, Mitglied und Monat");
  assert.equal(abrufe[0].mitRolle, undefined, "ohne Erlaubnis des Betreibers wird kein frischer Abruf neu geholt");
  assert.equal(pl.status, "pruefung"); assert.equal(pl.pruefStand.angestossen["1"].versuche, 1);
  assert.equal(abh.letzteStufe, 3, "geladen wird nur bis zur hoechsten Stufe, die die Strecke braucht");
});
await pruefe("gleich danach noch einmal: wartet, kein zweiter Abruf", async () => {
  const r = await laufPruefung();
  assert.equal(r.wartet, true); assert.equal(r.angestossen, null); assert.equal(abrufe.length, 1);
});
await pruefe("Register da, Person 45: jetzt Gesellschafterliste mit Abdruck (die Strecke braucht die Dauer in der Rolle)", async () => {
  jetzt = new Date("2026-12-14T10:00:00Z");
  felderDaten = { ...felderDaten, personen: [gf({ "person.alter": w(45, "Handelsregister, Stand 14.12.2026") })], stand: stand(1) };
  const r = await laufPruefung();
  assert.equal(r.angestossen, "gesellschafter"); assert.equal(abrufe.length, 2);
  assert.equal(abrufe[1].mitGesellschafterliste, true); assert.equal(abrufe[1].mitBestelldatum, true);
  assert.equal(pl.personName, "Jung, Jan"); assert.equal(pl.personId, "p_jan");
});
await pruefe("Abruf laeuft laut Datenstand: warten", async () => {
  jetzt = new Date("2026-12-16T10:00:00Z");
  felderDaten = { ...felderDaten, stand: stand(1, 2) };
  const r = await laufPruefung();
  assert.equal(r.wartet, true); assert.equal(abrufe.length, 2);
});
await pruefe("Stufe 2 da und bestanden, Bewertung braucht den Abschluss: vollstaendige Aufbereitung verlangt, kein Kurzabruf", async () => {
  felderDaten = { ...felderDaten, personen: [gf({ "person.alter": w(45), "person.rolleSeitJahre": w(8, "Chronologischer Abdruck"), "person.istGesellschafter": w(true, "Gesellschafterliste vom 03.05.2024") })], stand: stand(2) };
  const r = await laufPruefung();
  assert.equal(r.urteil, "offen"); assert.equal(r.verlangt, "aufbereiten"); assert.equal(r.fehlt, "Jahresabschluss"); assert.equal(abrufe.length, 2);
});
await pruefe("alles da: bereit, mit Quelle je Kriterium und Bewertung", async () => {
  jetzt = new Date("2026-12-18T10:00:00Z");
  felderDaten = { ...felderDaten, werte: { ...felderDaten.werte, "finanzen.ergebnisPositivJahre": w(2, "Jahresabschlüsse 2022–2024") }, stand: stand(4) };
  const r = await laufPruefung();
  assert.equal(r.urteil, "erfuellt"); assert.equal(pl.status, "bereit"); assert.equal(r.score, 66.7);
  assert.equal(pl.pruefung.find((x) => x.feld === "person.istGesellschafter").quelle, "Gesellschafterliste vom 03.05.2024");
  assert.equal(pl.pruefStand.urteil, "erfuellt");
});
await pruefe("spaetere Pruefung mit verfehltem Kriterium: aus dem Vorrat ausgeschieden, mit Grund", async () => {
  felderDaten = { ...felderDaten, personen: [gf({ "person.alter": w(61), "person.rolleSeitJahre": w(8), "person.istGesellschafter": w(true) })] };
  const r = await laufPruefung();
  assert.equal(r.urteil, "ausgeschieden"); assert.equal(pl.status, "ausgeschieden"); assert.match(pl.stoppGrund, /Alter der Person/);
});
await pruefe("Lead in der Strecke: Pruefung aendert den Stand nicht mehr", async () => {
  pl = await S.aendereLead(pool, "t1", pruefStrecke, pl, { status: "aktiv" }, MO);
  const r = await laufPruefung();
  assert.equal(r.urteil, "ausgeschieden"); assert.equal(pl.status, "aktiv");
});
await pruefe("Quelle kommt nie: nach drei Versuchen Pruefliste statt endloser Abrufe", async () => {
  let q = (await S.legeLeadAn(pool, "t1", "ben", pruefStrecke, { streckeId: pruefStrecke.id, companyId: "DE_Q", companyName: "Q GmbH" }, MO)).lead;
  felderDaten = { companyId: "DE_Q", name: "Q GmbH", werte: { "firma.rechtsform": w("GmbH") }, personen: [], stand: stand(0) };
  const vorher = abrufe.length;
  let r;
  for (let tag = 0; tag < 4; tag++) {
    jetzt = new Date(Date.parse("2026-12-20T08:00:00Z") + tag * 86_400_000);
    r = await P.pruefeLead(pool, { tenantId: "t1", actorId: "ben" }, pruefStrecke, q, { anstossen: true }, abh);
    q = r.lead;
  }
  assert.equal(abrufe.length - vorher, 3); assert.equal(r.urteil, "pruefliste"); assert.equal(q.status, "pruefliste"); assert.match(q.stoppGrund, /nach 3 Versuchen/);
});
await pruefe("nurLesen (anstossen=false) ruft nichts ab", async () => {
  let n = (await S.legeLeadAn(pool, "t1", "ben", pruefStrecke, { streckeId: pruefStrecke.id, companyId: "DE_N" }, MO)).lead;
  felderDaten = { companyId: "DE_N", name: null, werte: { "firma.rechtsform": w("UG") }, personen: [], stand: stand(0) };
  const vorher = abrufe.length;
  const r = await P.pruefeLead(pool, { tenantId: "t1", actorId: "ben" }, pruefStrecke, n, { anstossen: false }, abh);
  assert.equal(abrufe.length, vorher); assert.equal(r.urteil, "ausgeschieden"); assert.equal(r.lead.status, "ausgeschieden");
});

await pruefe("Bremse für das Registerportal: ist das Stundenbudget verbraucht, wird nicht angestoßen und kein Versuch gezählt", async () => {
  const s2 = await S.speichereStrecke(pool, "t1", "anna", null, { name: "Bremse", stufen: eingabe.stufen, kriterien: [{ id: "alter", feld: "firma.alterJahre", vergleich: "mindestens", wert: 3, muss: true }] });
  const zeit = new Date("2026-12-16T10:00:00Z");
  const abhB = { ...abh, jetzt: () => zeit, portalLast: (t, a, j) => S.portalLastLetzteStunde(pool, t, a, j) };
  const vorher = abrufe.length;
  let letzter;
  for (let i = 0; i < 22; i++) {
    const l = (await S.legeLeadAn(pool, "t1", "cleo", s2, { streckeId: s2.id, companyId: `DE_BR_${i}`, companyName: `Bremse ${i} GmbH` }, MO)).lead;
    felderDaten = { companyId: l.companyId, name: l.companyName, werte: {}, personen: [], stand: stand(0) };
    letzter = await P.pruefeLead(pool, { tenantId: "t1", actorId: "cleo" }, s2, l, { anstossen: true }, abhB);
  }
  assert.equal(abrufe.length - vorher, 20, "40 Abfragen je Stunde reichen für 20 Registerabrufe");
  assert.equal(letzter.angestossen, null); assert.equal(letzter.wartet, true);
  assert.match(letzter.hinweis, /begrenzte Zahl von Abfragen je Stunde/);
  assert.equal(letzter.lead.pruefStand.angestossen?.["1"], undefined, "kein Versuch gezählt");
  assert.equal(await S.portalLastLetzteStunde(pool, "t1", "cleo", zeit), 40);
  assert.equal(await S.portalLastLetzteStunde(pool, "t1", "cleo", new Date("2026-12-16T11:01:00Z")), 0, "eine Stunde später ist das Budget wieder frei");
  assert.equal(await S.portalLastLetzteStunde(pool, "t1", "anna", zeit), 0, "je Mitglied getrennt");
});

console.log("Rechte und Kennzahlen");
await pruefe("Einsicht: Admin immer, Mitglied nur nach Vergabe", async () => {
  assert.equal(await S.darfAlles(pool, "t1", "anna"), true);
  assert.equal(await S.darfAlles(pool, "t1", "cleo"), false);
  await S.setzeEinsicht(pool, "t1", "cleo", "anna", true);
  assert.equal(await S.darfAlles(pool, "t1", "cleo"), true);
  assert.deepEqual(await S.listeEinsicht(pool, "t1"), [{ actorId: "cleo", name: "Cleo" }]);
  await S.setzeEinsicht(pool, "t1", "dora", "anna", true);
  assert.equal(await S.darfAlles(pool, "t1", "dora"), false, "kein Mitglied dieser Organisation");
  await S.setzeEinsicht(pool, "t1", "cleo", "anna", false);
  assert.equal(await S.darfAlles(pool, "t1", "cleo"), false);
});
await pruefe("Kennzahlen je Mitglied", async () => {
  const k = await S.kennzahlen(pool, "t1", { von: "2026-12-01", bis: "2026-12-31" });
  const ben = k.mitglieder.find((m) => m.actorId === "ben");
  assert.equal(ben.aktivitaeten["mail.gesendet"], 1); assert.equal(ben.aktivitaeten["mail.entwurf"], 2, "zwei Entwürfe derselben Stufe (der zweite mit Text)");
  assert.equal(ben.antworten.interesse, 1); assert.equal(ben.antworten.widerspruch, 1);
  const nur = await S.kennzahlen(pool, "t1", { von: "2026-12-01", bis: "2026-12-31", actorId: "cleo" });
  assert.deepEqual(nur.mitglieder.map((m) => m.actorId), ["cleo"]);
});
await pruefe("Strecke entfernen: Leads bleiben, nichts wird mehr faellig", async () => {
  assert.equal(await S.loescheStrecke(pool, "t1", strecke.id), true);
  assert.equal((await S.listeStrecken(pool, "t1")).some((x) => x.id === strecke.id), false);
  assert.equal((await S.listeLeads(pool, "t1", { streckeId: strecke.id, limit: 50, offset: 0 })).gesamt, 3);
});

console.log("Zufuhr neuer Kandidaten");
const Zm = await import("../src/lib/kontaktstrecke/zufuhr.ts");
const Z = Zm.default?.fuelleNach ? Zm.default : Zm;
// 450 Registerfirmen im Umkreis: jede dritte ist eine UG, jede zehnte geloescht.
const REGISTER = Array.from({ length: 450 }, (_, i) => {
  const nr = String(i + 1).padStart(4, "0");
  const ug = i % 3 === 2;
  return { companyId: `DE_Z_${nr}`, name: ug ? `Firma ${nr} UG (haftungsbeschränkt)` : `Firma ${nr} GmbH`, location: i % 2 ? "Bielefeld" : "Herford", registerStatus: i % 10 === 9 ? "CLOSED" : "ACTIVE", rechtsform: ug ? "UG" : "GmbH" };
});
let firmenAufrufe = 0;
const zufuhrAbh = (jetzt = "2026-12-14T08:00:00Z") => ({
  orte: async (near) => (near === "Nirgendwo" ? null : ["Bielefeld", "Herford"]),
  firmen: async (_land, _orte, nach, limit) => { firmenAufrufe++; return REGISTER.filter((f) => f.companyId > (nach ?? "")).slice(0, limit); },
  ladeFelder: async (ids) => new Map(ids.map((id) => {
    const f = REGISTER.find((x) => x.companyId === id);
    return [id, { companyId: id, name: f.name, werte: { "firma.rechtsform": { wert: f.rechtsform, quelle: "Stammdaten" } }, personen: [], stand: { 0: "da", 1: "fehlt", 2: "fehlt", 3: "fehlt", 4: "fehlt" } }];
  })),
  jetzt: () => new Date(jetzt),
});
const cleo = { tenantId: "t1", actorId: "cleo" };
let zs;
await pruefe("ohne Zufuhr an der Strecke und mit unbekanntem Ort: benannter Fehler, nichts aufgenommen", async () => {
  const ohne = await S.speichereStrecke(pool, "t1", "anna", null, { ...eingabe, name: "Ohne Zufuhr" });
  await assert.rejects(() => Z.fuelleNach(pool, cleo, ohne, {}, zufuhrAbh()), (e) => e.code === "keine_zufuhr");
  const fremd = await S.speichereStrecke(pool, "t1", "anna", null, { ...eingabe, name: "Fremder Ort", zufuhr: { art: "register", near: "Nirgendwo", radiusKm: 20, country: "DE" } });
  await assert.rejects(() => Z.fuelleNach(pool, cleo, fremd, {}, zufuhrAbh()), (e) => e.code === "ort_unbekannt");
});
await pruefe("Vorschau nimmt nichts auf; UG und gelöschte Firmen fallen schon aus den Stammdaten heraus", async () => {
  zs = await S.speichereStrecke(pool, "t1", "anna", null, { ...eingabe, name: "Mit Zufuhr", zufuhr: { art: "register", near: "Bielefeld", radiusKm: 20, country: "DE" } });
  assert.deepEqual(zs.zufuhr, { art: "register", near: "Bielefeld", radiusKm: 20, country: "DE" });
  assert.deepEqual(Z.zufuhrZiele(zs), { inPruefung: 20, vorrat: 6 });
  const v = await Z.fuelleNach(pool, cleo, zs, { vorschau: true }, zufuhrAbh());
  assert.equal(v.aufgenommen.length, 20, "Bedarf = so viele sollen in Prüfung stehen");
  assert.ok(v.aufgenommen.every((k) => / GmbH$/.test(k.name)));
  assert.ok(Object.values(v.verworfen).reduce((a, b) => a + b, 0) > 0 && v.nichtAktiv > 0);
  assert.equal((await S.listeLeads(pool, "t1", { streckeId: zs.id, limit: 50, offset: 0 })).gesamt, 0);
  assert.deepEqual(await S.leseZufuhrStand(pool, "t1", zs.id), {}, "die Vorschau merkt sich nichts");
});
await pruefe("auffüllen bis genug in Prüfung stehen; danach passiert nichts, bis wieder Bedarf ist", async () => {
  const r = await Z.fuelleNach(pool, cleo, zs, {}, zufuhrAbh());
  assert.equal(r.grund, "aufgenommen"); assert.equal(r.aufgenommen.length, 20); assert.equal(r.inPruefung, 20);
  const leads = await S.listeLeads(pool, "t1", { streckeId: zs.id, limit: 50, offset: 0 });
  assert.equal(leads.gesamt, 20); assert.ok(leads.items.every((l) => l.status === "pruefung" && l.zustaendig === "cleo"));
  const stand = await S.leseZufuhrStand(pool, "t1", zs.id);
  assert.equal(stand.nach, r.aufgenommen.at(-1).companyId, "die Suche merkt sich die letzte angesehene Firma");
  const vorher = firmenAufrufe;
  const nochmal = await Z.fuelleNach(pool, cleo, zs, {}, zufuhrAbh());
  assert.equal(nochmal.grund, "genug_in_pruefung"); assert.equal(nochmal.aufgenommen.length, 0); assert.equal(firmenAufrufe, vorher, "ohne Bedarf keine Abfrage der Stammdaten");
});
await pruefe("ausdrücklich gewünscht: setzt hinter der letzten Firma fort; gesperrte Firma und fremder Lead werden übersprungen", async () => {
  const stand = await S.leseZufuhrStand(pool, "t1", zs.id);
  const naechste = REGISTER.filter((f) => f.companyId > stand.nach && f.rechtsform === "GmbH" && f.registerStatus === "ACTIVE");
  await S.legeSperreAn(pool, "t1", "anna", { companyId: naechste[0].companyId, art: "manuell" });
  await S.legeLeadAn(pool, "t1", "ben", strecke, { streckeId: strecke.id, companyId: naechste[1].companyId, companyName: naechste[1].name }, MO);
  const r = await Z.fuelleNach(pool, cleo, zs, { limit: 5 }, zufuhrAbh());
  assert.equal(r.aufgenommen.length, 5); assert.equal(r.gesperrt, 1); assert.equal(r.schonLead, 1);
  assert.deepEqual(r.aufgenommen.map((k) => k.companyId), naechste.slice(2, 7).map((f) => f.companyId));
  assert.equal((await S.listeLeads(pool, "t1", { streckeId: zs.id, limit: 100, offset: 0 })).gesamt, 25);
});
await pruefe("voller Vorrat: nichts kommt nach, obwohl wenige in Prüfung stehen", async () => {
  const leads = (await S.listeLeads(pool, "t1", { streckeId: zs.id, limit: 100, offset: 0 })).items;
  for (const l of leads.slice(0, 20)) await pool.query(`UPDATE "KontaktLead" SET "status" = 'bereit' WHERE "id" = $1`, [l.id]);
  const r = await Z.fuelleNach(pool, cleo, zs, {}, zufuhrAbh());
  assert.equal(r.grund, "vorrat_voll"); assert.equal(r.vorrat, 20); assert.equal(r.aufgenommen.length, 0);
});
await pruefe("Umkreis durchgesehen: erschöpft, 30 Tage Ruhe, danach ein neuer Durchgang ohne Dubletten", async () => {
  let r = await Z.fuelleNach(pool, cleo, zs, { limit: 200 }, zufuhrAbh());
  assert.equal(r.erschoepft, false); assert.equal(r.aufgenommen.length, 200);
  r = await Z.fuelleNach(pool, cleo, zs, { limit: 200 }, zufuhrAbh());
  assert.equal(r.erschoepft, true, "nach 450 Firmen ist Schluss");
  const gesamt = (await S.listeLeads(pool, "t1", { streckeId: zs.id, limit: 1, offset: 0 })).gesamt;
  assert.ok(gesamt > 225 && gesamt < 300, `rund 270 der 450 Firmen sind aktive GmbH (${gesamt})`);
  const vorher = firmenAufrufe;
  r = await Z.fuelleNach(pool, cleo, zs, { limit: 10 }, zufuhrAbh("2026-12-20T08:00:00Z"));
  assert.equal(r.grund, "erschoepft"); assert.equal(firmenAufrufe, vorher, "innerhalb von 30 Tagen keine neue Suche");
  r = await Z.fuelleNach(pool, cleo, zs, { limit: 10 }, zufuhrAbh("2027-01-20T08:00:00Z"));
  assert.equal(r.aufgenommen.length, 0, "neuer Durchgang: alles Passende ist schon Lead, die gesperrte Firma bleibt draußen");
  assert.equal(r.gesperrt, 1); assert.ok(r.schonLead > 250); assert.equal(r.erschoepft, true); assert.ok(firmenAufrufe > vorher, "nach 30 Tagen wird wieder gesucht");
});
await pruefe("geänderte Zufuhr (anderer Ort) beginnt von vorn; unveränderte behält den Stand", async () => {
  const gleich = await S.speichereStrecke(pool, "t1", "anna", zs.id, { ...eingabe, name: "Mit Zufuhr", zufuhr: { art: "register", near: "Bielefeld", radiusKm: 20, country: "DE" } });
  assert.ok((await S.leseZufuhrStand(pool, "t1", gleich.id)).nach);
  await S.speichereStrecke(pool, "t1", "anna", zs.id, { ...eingabe, name: "Mit Zufuhr", zufuhr: { art: "register", near: "Herford", radiusKm: 10, country: "DE" } });
  assert.deepEqual(await S.leseZufuhrStand(pool, "t1", zs.id), {});
});
await pruefe("Ansprechpartner und Zusätze: Standard, setzen, bleiben ohne Angabe stehen", async () => {
  let s = await S.speichereStrecke(pool, "t1", "anna", null, { ...eingabe, name: "Zusätze" });
  assert.equal(s.ansprechpartner, "register"); assert.deepEqual(s.optionen, {});
  s = await S.speichereStrecke(pool, "t1", "anna", s.id, { ...eingabe, name: "Zusätze", ansprechpartner: "kontakte", optionen: { linkedinBeobachten: true } });
  assert.equal(s.ansprechpartner, "kontakte"); assert.deepEqual(s.optionen, { linkedinBeobachten: true });
  s = await S.speichereStrecke(pool, "t1", "anna", s.id, { ...eingabe, name: "Zusätze 2" });
  assert.equal(s.ansprechpartner, "kontakte", "nicht genannt = bleibt"); assert.deepEqual(s.optionen, { linkedinBeobachten: true });
  s = await S.speichereStrecke(pool, "t1", "anna", s.id, { ...eingabe, name: "Zusätze 2", optionen: {} });
  assert.deepEqual(s.optionen, {}, "leere Angabe schaltet ab");
});
await pruefe("Vorprüfung zählt je Organisation und Monat, dieselbe Firma nur einmal, mit Grenze", async () => {
  const e = (companyId, tenantId = "t1", monat = "2026-12") => S.reserviereVorpruefung(pool, { tenantId, monat, companyId, actorId: "cleo", limit: 2 });
  assert.deepEqual(await e("DE_Z_0001"), { granted: true, used: 1 });
  assert.deepEqual(await e("DE_Z_0001"), { granted: true, used: 1 }, "dieselbe Firma zählt nicht doppelt");
  assert.deepEqual(await e("DE_Z_0002"), { granted: true, used: 2 });
  assert.deepEqual(await e("DE_Z_0003"), { granted: false, used: 2 }, "Grenze erreicht");
  assert.deepEqual(await e("DE_Z_0001"), { granted: true, used: 2 }, "schon gezählte Firma geht weiter");
  assert.deepEqual(await e("DE_Z_0003", "t1", "2027-01"), { granted: true, used: 1 }, "neuer Monat");
  assert.deepEqual(await e("DE_Z_0003", "t2"), { granted: true, used: 1 }, "andere Organisation");
  assert.equal(await S.zaehleVorpruefungen(pool, "t1", "2026-12"), 2);
});

if (fehler > 0) { console.log(`\n${fehler} Fehler`); process.exit(1); }
console.log("\nKontaktstrecke-Speicher ok");
process.exit(0);
