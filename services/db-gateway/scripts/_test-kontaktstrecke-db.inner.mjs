// Kontaktstrecke: Speicherzugriff gegen ein echtes Postgres im Prozess (PGlite) mit der
// echten Migration. Prueft die SQL, die Transaktion beim Festhalten, Dubletten, Sperren,
// Tagesfreigabe, Faelligkeit, Vorgangsschutz und Kennzahlen.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import S from "../src/lib/kontaktstrecke/store.ts";
import F from "../src/lib/kontaktstrecke/firmenschluessel.ts";
import FN from "../src/lib/kontaktstrecke/firmennamen.ts";

let fehler = 0;
async function pruefe(name, fn) {
  try { await fn(); console.log(`  ok   ${name}`); }
  catch (e) { fehler++; console.log(`  FEHL ${name}\n       ${e.stack?.split("\n").slice(0, 3).join("\n       ") ?? e}`); }
}

FN.setzeNamensquelle(async () => new Map()); // keine Stammdaten in diesem Test

const db = new PGlite();
await db.exec(`CREATE TABLE "TenantMember" ("tenantId" TEXT NOT NULL, "actorId" TEXT NOT NULL UNIQUE, "role" TEXT NOT NULL DEFAULT 'member', "name" TEXT);
INSERT INTO "TenantMember" VALUES ('t1','anna','owner','Anna'), ('t1','ben','member','Ben'), ('t1','cleo','member','Cleo'), ('t2','dora','owner','Dora');`);
const migration = (name) => readFileSync(new URL(`../prisma/migrations/${name}/migration.sql`, import.meta.url), "utf8");
await db.exec(migration("20261212_kontaktstrecke"));
// Bestand vor der Umstellung auf Leads je Person: ein Lead ohne und einer mit Ansprechpartner.
await db.exec(`INSERT INTO "KontaktStrecke" ("id", "tenantId", "name", "createdBy") VALUES ('ks_alt', 't9', 'Alt', 'anna');
INSERT INTO "KontaktLead" ("id", "tenantId", "streckeId", "companyId", "personId", "personName", "zustaendig", "status") VALUES
  ('kl_alt1', 't9', 'ks_alt', 'DE_ALT1', NULL, NULL, 'anna', 'pruefung'), ('kl_alt2', 't9', 'ks_alt', 'DE_ALT2', 'p_alt', 'Alt, Adam', 'anna', 'aktiv');`);
await db.exec(migration("20261228_kontaktstrecke_personen"));
await db.exec(migration("20261228_kontaktstrecke_personen")); // ein zweiter Lauf schadet nicht
await db.exec(migration("20261105_dienst_webhooks"));
await db.exec(migration("20261106_dienst_ereignis_zuordnung"));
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

await pruefe("Zwischen Kandidat und Freigabe: der alte Code kann weiter anlegen, eine zweite Person kommt als vorhanden zurueck", async () => {
  // So legt das Prod-Gateway bis v0.1.1025 Leads an.
  await db.query(`INSERT INTO "KontaktLead" ("id", "tenantId", "streckeId", "companyId", "zustaendig") VALUES ('kl_x', 't9', 'ks_alt', 'DE_ALT1', 'anna') ON CONFLICT ("tenantId", "companyId") DO NOTHING`);
  assert.equal((await S.listeLeads(pool, "t9", { limit: 10, offset: 0 })).gesamt, 2);
  const alt = await S.leseStrecke(pool, "t9", "ks_alt");
  const r = await S.legeLeadAn(pool, "t9", "anna", alt, { streckeId: "ks_alt", companyId: "DE_ALT2", personId: "p_neu", personName: "Neu, Nils" }, MO);
  assert.deepEqual([r.neu, r.uebernommen, r.lead.id], [false, false, "kl_alt2"]);
  assert.equal(await F.alterFirmenschluesselWeg(pool), true);
  assert.equal(await F.alterFirmenschluesselWeg(pool), true, "zweiter Start schadet nicht");
});
await pruefe("Umstellung auf Leads je Person: Bestand unveraendert, Firma ohne Person bleibt eindeutig", async () => {
  const alt = (await S.listeLeads(pool, "t9", { limit: 10, offset: 0 })).items.sort((a, b) => a.id.localeCompare(b.id));
  assert.deepEqual(alt.map((l) => [l.id, l.personId, l.personName, l.personGebunden, l.status]), [["kl_alt1", null, null, false, "pruefung"], ["kl_alt2", "p_alt", "Alt, Adam", false, "aktiv"]]);
  await assert.rejects(() => db.query(`INSERT INTO "KontaktLead" ("id", "tenantId", "streckeId", "companyId", "zustaendig") VALUES ('kl_doppelt', 't9', 'ks_alt', 'DE_ALT1', 'anna')`), /KontaktLead_tenant_company_person_key/);
  const idx = await db.query(`SELECT conname FROM pg_constraint WHERE conname = 'KontaktLead_tenant_company_key'`);
  assert.equal(idx.rows.length, 0, "der alte Schluessel je Firma ist weg");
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
  assert.match(letzter.hinweis, /begrenzt oft je Stunde/);
  assert.equal(letzter.lead.pruefStand.angestossen?.["1"], undefined, "kein Versuch gezählt");
  assert.equal(await S.portalLastLetzteStunde(pool, "t1", "cleo", zeit), 40);
  assert.equal(await S.portalLastLetzteStunde(pool, "t1", "cleo", new Date("2026-12-16T11:01:00Z")), 0, "eine Stunde später ist das Budget wieder frei");
  assert.equal(await S.portalLastLetzteStunde(pool, "t1", "anna", zeit), 0, "je Mitglied getrennt");
});

// Ein Rechner, der sein Abfragebuch meldet: gezaehlt ist nur, was das Portal beantwortet hat.
await pool.query(`CREATE TABLE IF NOT EXISTS "EntityProgress" ("transactionId" TEXT NOT NULL, "companyId" TEXT NOT NULL, "producer" TEXT NOT NULL, "state" TEXT NOT NULL, "errorMessage" TEXT, "updatedAt" TIMESTAMP(3) NOT NULL, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY ("transactionId", "companyId", "producer"))`);
const schritt = (companyId, state, at) =>
  pool.query(`INSERT INTO "EntityProgress" ("transactionId", "companyId", "producer", "state", "updatedAt") VALUES ('v', $1, 'structured-content', $2, $3)
              ON CONFLICT ("transactionId", "companyId", "producer") DO UPDATE SET "state" = $2, "updatedAt" = $3`, [companyId, state, at.toISOString().slice(0, -1)]);
await pruefe("mit Abfragebuch: die vollen 120 je Stunde, höchstens 30 auf einmal unterwegs; Fehlschläge zählen nicht", async () => {
  const s3 = await S.speichereStrecke(pool, "t1", "anna", null, { name: "Volle Stunde", stufen: eingabe.stufen, kriterien: [{ id: "alter", feld: "firma.alterJahre", vergleich: "mindestens", wert: 3, muss: true }] });
  for (let i = 0; i < 80; i++) await S.legeLeadAn(pool, "t1", "dana", s3, { streckeId: s3.id, companyId: `DE_V_${i}`, companyName: `Voll ${i} GmbH` }, MO);
  const wer = { tenantId: "t1", actorId: "dana" };
  const da = new Set();
  const ladeFelder = async (ids) => new Map(ids.map((id) => [id, { companyId: id, name: id, werte: da.has(id) ? { "firma.alterJahre": w(1) } : {}, personen: [], stand: da.has(id) ? stand(1) : stand(0) }]));
  let uhr = new Date("2026-12-16T10:00:00Z");
  const buch = []; // Zeitpunkte beantworteter Abfragen
  const meldung = () => ({ frei: 120 - buch.filter((t) => t > uhr.getTime() - 3_600_000).length, offen: 0 });
  const abhV = { ...abh, ladeFelder, jetzt: () => uhr, portalLast: (t, a, j) => S.portalLastLetzteStunde(pool, t, a, j), portalOffen: (t, a, j) => S.portalOffenUnterwegs(pool, t, a, j), kurzabruf: async (a) => { unterwegs.push(a.companyIds[0]); return { angestossen: a.companyIds, geparkt: [], unbekannt: [], nichtUnterstuetzt: [] }; } };
  let unterwegs = [];
  const runde = async (portal) => {
    const offen = (await S.listeLeads(pool, "t1", { streckeId: s3.id, status: ["pruefung"], limit: 500, offset: 0 })).items;
    const dran = await P.pruefbareLeads(wer, s3, { pruefen: offen, alle: offen }, { limit: 100, portal }, abhV);
    const zuvor = unterwegs.length;
    for (const l of dran) await P.pruefeLead(pool, wer, s3, l, { anstossen: true, portal }, abhV);
    return { dran: dran.length, neu: unterwegs.length - zuvor };
  };
  let r = await runde(meldung());
  assert.deepEqual(r, { dran: 15, neu: 15 }, "30 Abfragen auf einmal = 15 Registerabrufe, die Auswahl nennt genau diese");
  r = await runde(meldung());
  assert.deepEqual(r, { dran: 0, neu: 0 }, "alle unterwegs: kein Lauf, der doch nur wartet");

  let gescheitert = 0;
  let gesamt = 15;
  for (let m = 5; m < 60; m += 5) {
    uhr = new Date(Date.parse("2026-12-16T10:00:00Z") + m * 60_000);
    // Der Rechner arbeitet ab; jeder fünfte Abruf bleibt ohne Antwort und steht nicht im Buch.
    for (const [i, id] of unterwegs.entries()) {
      const fehl = i % 5 === 4;
      await schritt(id, fehl ? "failed" : "completed", uhr);
      if (fehl) gescheitert++;
      else { buch.push(uhr.getTime(), uhr.getTime()); da.add(id); }
    }
    unterwegs = [];
    gesamt += (await runde(meldung())).neu;
  }
  assert.equal(buch.length + unterwegs.length * 2, 120, "genau 120 beantwortete Abfragen in der Stunde");
  assert.ok(gescheitert > 0 && gesamt === 60 + gescheitert, `für ${gescheitert} Ausfälle kamen andere Leads dran`);
  assert.equal((await runde({ frei: 1, offen: 0 })).neu, 0, "eine freie Abfrage reicht nicht für einen Abruf");
  assert.equal((await runde({ frei: 120, offen: 40 })).neu, 0, "ein laufender Import auf dem Rechner geht vor");
});
await pruefe("Auswahl: Eingetroffenes sofort, am weitesten Gekommene zuerst, verlorene Abrufe halten nichts auf", async () => {
  const s4 = await S.speichereStrecke(pool, "t1", "anna", null, { name: "Auswahl", stufen: eingabe.stufen, kriterien: [k("person.alter", "kleiner", 60), k("person.istGesellschafter", "gleich", true)] });
  const neu = async (id) => (await S.legeLeadAn(pool, "t1", "emil", s4, { streckeId: s4.id, companyId: id, companyName: id }, MO)).lead;
  const leads = [await neu("DE_W_neu"), await neu("DE_W_reg"), await neu("DE_W_fertig"), await neu("DE_W_laeuft")];
  const daten = {
    DE_W_neu: { personen: [], stand: stand(0) },
    DE_W_reg: { personen: [gf({ "person.alter": w(50) })], stand: stand(1) },
    DE_W_fertig: { personen: [gf({ "person.alter": w(70) })], stand: stand(1) },
    DE_W_laeuft: { personen: [], stand: stand(0, 1) },
  };
  const uhr = new Date("2026-12-17T10:00:00Z");
  const a = { ladeFelder: async (ids) => new Map(ids.map((id) => [id, { companyId: id, name: id, werte: {}, ...daten[id] }])), jetzt: () => uhr };
  const wahl = async (portal) => (await P.pruefbareLeads({ tenantId: "t1", actorId: "emil" }, s4, { pruefen: leads, alle: leads }, { limit: 100, portal }, a)).map((l) => l.companyId);
  assert.deepEqual(await wahl({ frei: 120, offen: 0 }), ["DE_W_fertig", "DE_W_reg", "DE_W_neu"]);
  assert.deepEqual(await wahl({ frei: 7, offen: 0 }), ["DE_W_fertig", "DE_W_reg"]);
  assert.deepEqual(await wahl({ frei: 4, offen: 0 }), ["DE_W_fertig"], "für die Liste wird gespart, statt neue Leads vorzuziehen");
  const verloren = { am: "2026-12-17T07:30:00Z", versuche: 1 };
  await pool.query(`UPDATE "KontaktLead" SET "pruefStand" = $2::jsonb WHERE "id" = $1`, [leads[3].id, JSON.stringify({ angestossen: { 1: verloren } })]);
  await schritt("DE_W_laeuft", "pending", new Date(verloren.am));
  assert.equal(await S.portalOffenUnterwegs(pool, "t1", "emil", new Date("2026-12-17T08:30:00Z")), 2);
  assert.equal(await S.portalOffenUnterwegs(pool, "t1", "emil", uhr), 0, "nach zwei Stunden gilt der Abruf als verloren");
});
await pruefe("Monatskontingent ausgeschöpft: kein neuer Versuch in jeder Runde, nach sechs Stunden wieder", async () => {
  const s6 = await S.speichereStrecke(pool, "t1", "anna", null, { name: "Kontingent", stufen: eingabe.stufen, kriterien: [k("person.alter", "kleiner", 60)] });
  const wer = { tenantId: "t1", actorId: "emil" };
  let l = (await S.legeLeadAn(pool, "t1", "emil", s6, { streckeId: s6.id, companyId: "DE_K", companyName: "K GmbH" }, MO)).lead;
  let uhr = new Date("2026-12-17T10:00:00Z");
  let voll = true;
  const a = { ...abh, jetzt: () => uhr, ladeFelder: async () => new Map([["DE_K", { companyId: "DE_K", name: "K GmbH", werte: {}, personen: [], stand: stand(0) }]]), kurzabruf: async (x) => ({ angestossen: voll ? [] : x.companyIds, geparkt: voll ? x.companyIds : [], unbekannt: [], nichtUnterstuetzt: [] }) };
  const portal = { frei: 120, offen: 0 };
  const dran = async () => (await P.pruefbareLeads(wer, s6, { pruefen: [l], alle: [l] }, { limit: 100, portal }, a)).length;
  assert.equal(await dran(), 1);
  l = (await P.pruefeLead(pool, wer, s6, l, { anstossen: true, portal }, a)).lead;
  assert.ok(l.pruefStand.geparktAm); assert.equal(await dran(), 0);
  uhr = new Date("2026-12-17T16:01:00Z"); voll = false;
  assert.equal(await dran(), 1);
  l = (await P.pruefeLead(pool, wer, s6, l, { anstossen: true, portal }, a)).lead;
  assert.equal(l.pruefStand.geparktAm, undefined); assert.equal(l.pruefStand.angestossen["1"].versuche, 1);
});
await pruefe("Liste da, Abdruck nicht geladen: erneut abrufen statt Prüfliste", async () => {
  const s5 = await S.speichereStrecke(pool, "t1", "anna", null, { name: "Abdruck", stufen: eingabe.stufen, kriterien: [k("person.rolleSeitJahre", "mindestens", 3), k("person.istGesellschafter", "gleich", true)] });
  const l = (await S.legeLeadAn(pool, "t1", "emil", s5, { streckeId: s5.id, companyId: "DE_AD", companyName: "AD GmbH" }, MO)).lead;
  const a = (werte) => ({ ...abh, jetzt: () => new Date("2026-12-17T10:00:00Z"), ladeFelder: async () => new Map([["DE_AD", { companyId: "DE_AD", name: "AD GmbH", werte: {}, personen: [gf(werte)], stand: stand(2) }]]) });
  const vorher = abrufe.length;
  let r = await P.pruefeLead(pool, { tenantId: "t1", actorId: "emil" }, s5, l, { anstossen: false }, a({ "person.istGesellschafter": w(true) }));
  assert.equal(r.urteil, "offen"); assert.equal(r.lead.status, "pruefung");
  r = await P.pruefeLead(pool, { tenantId: "t1", actorId: "emil" }, s5, r.lead, { anstossen: true }, a({ "person.istGesellschafter": w(true) }));
  assert.equal(r.angestossen, "gesellschafter"); assert.equal(abrufe.length, vorher + 1); assert.equal(abrufe.at(-1).mitBestelldatum, true);
  r = await P.pruefeLead(pool, { tenantId: "t1", actorId: "emil" }, s5, r.lead, { anstossen: true }, a({ "person.istGesellschafter": w(true), "person.rolleSeitJahre": w(null, "Chronologischer Abdruck") }));
  assert.equal(r.urteil, "pruefliste", "gelesen, aber ohne Datum: ein Mensch entscheidet");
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
  // Die Meldungen oben tragen die echte Uhrzeit; der Zeitraum muss heute einschliessen.
  const bis = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
  const k = await S.kennzahlen(pool, "t1", { von: "2026-12-01", bis });
  const ben = k.mitglieder.find((m) => m.actorId === "ben");
  assert.equal(ben.aktivitaeten["mail.gesendet"], 1); assert.equal(ben.aktivitaeten["mail.entwurf"], 2, "zwei Entwürfe derselben Stufe (der zweite mit Text)");
  assert.equal(ben.antworten.interesse, 1); assert.equal(ben.antworten.widerspruch, 1);
  const nur = await S.kennzahlen(pool, "t1", { von: "2026-12-01", bis, actorId: "cleo" });
  assert.deepEqual(nur.mitglieder.map((m) => m.actorId), ["cleo"]);
});
await pruefe("Strecke entfernen: Leads bleiben, nichts wird mehr faellig", async () => {
  assert.equal(await S.loescheStrecke(pool, "t1", strecke.id), true);
  assert.equal((await S.listeStrecken(pool, "t1")).some((x) => x.id === strecke.id), false);
  assert.equal((await S.listeLeads(pool, "t1", { streckeId: strecke.id, limit: 50, offset: 0 })).gesamt, 3);
});

console.log("Mehrere Personen einer Firma");
const MP = "DE_MP";
const auf = (person, extra = {}, wer = "ben", st = pruefStrecke) => S.legeLeadAn(pool, "t1", wer, st, { streckeId: st.id, companyId: MP, companyName: "MP GmbH", ...person, ...extra }, MO);
const zahlMp = async (firma = MP) => (await S.leseLeadsZuFirma(pool, "t1", firma)).length;
let pa, pb;
await pruefe("zwei Personen derselben Firma: zwei Leads; dieselbe Person noch einmal (Kennung oder Schreibweise): der vorhandene", async () => {
  const a = await auf({ personId: "p_jan", personName: "Jung, Jan" });
  const b = await auf({ personName: "Dr. Mia Jung" });
  pa = a.lead; pb = b.lead;
  assert.deepEqual([a.neu, b.neu, pa.personGebunden, pb.personGebunden], [true, true, true, true]);
  assert.notEqual(pa.id, pb.id);
  for (const [p, soll] of [[{ personId: "p_jan" }, pa.id], [{ personName: "Jan Jung" }, pa.id], [{ personId: "k_77", personName: "Jan Jung" }, pa.id], [{ personName: "Jung, Mia" }, pb.id], [{ personId: "p_mia", personName: "Mia Jung" }, pb.id]]) {
    const r = await auf(p);
    assert.deepEqual([r.neu, r.uebernommen, r.lead.id], [false, false, soll], JSON.stringify(p));
  }
  assert.equal(await zahlMp(), 2);
});
await pruefe("gleichzeitige Aufnahme derselben Person entsteht nur einmal", async () => {
  // PGlite hat eine Verbindung: zwei Transaktionen laufen nacheinander, der Index ist die letzte Sicherung.
  const r = [await auf({ personId: "p_zwei", personName: "Zwei, Zoe" }, { companyId: "DE_MP2" }), await auf({ personName: "Zoe Zwei" }, { companyId: "DE_MP2" })];
  assert.deepEqual(r.map((x) => x.neu), [true, false]);
  await assert.rejects(() => db.query(`INSERT INTO "KontaktLead" ("id", "tenantId", "streckeId", "companyId", "zustaendig", "personSchluessel") VALUES ('kl_d2', 't1', $1, 'DE_MP2', 'ben', 'p:p_zwei')`, [pruefStrecke.id]), /KontaktLead_tenant_company_person_key/);
});
await pruefe("die Firma bleibt bei einem Mitglied: eine andere Person derselben Firma bekommt ein anderes Mitglied nicht", async () => {
  const r = await auf({ personId: "p_neu", personName: "Neu, Nina" }, {}, "cleo");
  assert.equal(r.neu, false); assert.equal(r.lead.zustaendig, "ben"); assert.equal(await zahlMp(), 2);
});
await pruefe("ohne genannte Person wie bisher: die Firma ist schon Lead, nichts Neues entsteht", async () => {
  const r = await auf({});
  assert.equal(r.neu, false); assert.ok([pa.id, pb.id].includes(r.lead.id)); assert.equal(await zahlMp(), 2);
});
await pruefe("wartender Firmen-Lead ohne Ansprechpartner gilt ab jetzt der genannten Person, die zweite bekommt einen eigenen", async () => {
  const f = (await S.legeLeadAn(pool, "t1", "ben", pruefStrecke, { streckeId: pruefStrecke.id, companyId: "DE_MP3", companyName: "MP3 GmbH" }, MO)).lead;
  await S.speicherePruefung(pool, "t1", f.id, { pruefung: [], score: 12, pruefStand: { angestossen: { 1: { am: "2026-12-14T08:00:00.000Z", versuche: 1 } }, urteil: "offen" } });
  const a = await auf({ personName: "Anna Eins" }, { companyId: "DE_MP3" });
  assert.deepEqual([a.neu, a.uebernommen, a.lead.id, a.lead.personName, a.lead.personGebunden, a.lead.score], [false, true, f.id, "Anna Eins", true, null]);
  assert.deepEqual(a.lead.pruefStand, { angestossen: { 1: { am: "2026-12-14T08:00:00.000Z", versuche: 1 } } }, "der schon ausgeloeste Abruf zaehlt weiter");
  const b = await auf({ personName: "Ben Zwei" }, { companyId: "DE_MP3" });
  assert.equal(b.neu, true); assert.equal(await zahlMp("DE_MP3"), 2);
});
await pruefe("gestarteter Firmen-Lead bleibt, wie er ist; dieselbe Person wird erkannt, eine andere kommt dazu", async () => {
  const f = (await S.legeLeadAn(pool, "t1", "ben", pruefStrecke, { streckeId: pruefStrecke.id, companyId: "DE_MP4", status: "aktiv" }, MO)).lead;
  await S.speicherePruefung(pool, "t1", f.id, { pruefung: [], score: null, pruefStand: null, personId: "p_gf", personName: "Gross, Gerd" });
  const gleich = await auf({ personName: "Gerd Gross" }, { companyId: "DE_MP4" });
  assert.deepEqual([gleich.neu, gleich.lead.id, gleich.lead.status, gleich.lead.personGebunden], [false, f.id, "aktiv", true]);
  const neu = await auf({ personName: "Klein, Karl" }, { companyId: "DE_MP4" });
  assert.equal(neu.neu, true); assert.equal((await S.leseLead(pool, "t1", f.id)).personName, "Gross, Gerd");
});
await pruefe("Pruefung gilt genau der Person des Leads, auch wenn eine andere besser passt; der Registerabruf laeuft nur einmal je Firma", async () => {
  const abhM = { ...abh, geschwister: async (t, firma, leadId) => (await S.leseLeadsZuFirma(pool, t, firma)).filter((l) => l.id !== leadId) };
  jetzt = new Date("2026-12-28T08:00:00Z");
  felderDaten = { companyId: MP, name: "MP GmbH", werte: { "firma.rechtsform": w("GmbH") }, personen: [], stand: stand(0) };
  const vorher = abrufe.length;
  const lauf = async (l) => P.pruefeLead(pool, { tenantId: "t1", actorId: "ben" }, pruefStrecke, l, { anstossen: true }, abhM);
  let ra = await lauf(pa);
  let rb = await lauf(pb);
  assert.equal(abrufe.length - vorher, 1); assert.equal(ra.angestossen, "register"); assert.equal(rb.angestossen, null); assert.equal(rb.wartet, true);
  const voll = { "person.rolleSeitJahre": w(8), "person.istGesellschafter": w(true) };
  felderDaten = {
    companyId: MP, name: "MP GmbH", werte: { "firma.rechtsform": w("GmbH"), "finanzen.ergebnisPositivJahre": w(3) }, stand: stand(4),
    personen: [{ personId: "p_jan", name: "Jung, Jan", werte: { "person.alter": w(45), ...voll } }, { personId: "p_mia", name: "Jung, Mia", werte: { "person.alter": w(66), ...voll } }],
  };
  ra = await lauf(ra.lead); rb = await lauf(rb.lead);
  assert.deepEqual([ra.urteil, ra.person.name, ra.lead.status], ["erfuellt", "Jung, Jan", "bereit"]);
  assert.deepEqual([rb.urteil, rb.person.name, rb.lead.status, rb.lead.personId], ["ausgeschieden", "Jung, Mia", "ausgeschieden", "p_mia"], "66 Jahre: nicht still auf Jan ausgewichen");
  const fremde = (await auf({ personName: "Unbekannt, Udo" })).lead;
  const ru = await lauf(fremde);
  assert.equal(ru.urteil, "pruefliste"); assert.equal(ru.person, null); assert.equal(ru.lead.personName, "Unbekannt, Udo");
  assert.match(ru.lead.pruefung.find((x) => x.feld === "person.alter").hinweis, /Unbekannt, Udo steht nicht in der Geschäftsführung laut Register/);
  pa = ra.lead;
});
await pruefe("Firmen-Lead waehlt niemanden, der schon einen eigenen Lead hat", async () => {
  await auf({ personId: "p_1", personName: "Erst, Eva" }, { companyId: "DE_MP5" });
  await db.query(`INSERT INTO "KontaktLead" ("id", "tenantId", "streckeId", "companyId", "zustaendig") VALUES ('kl_firma5', 't1', $1, 'DE_MP5', 'ben')`, [pruefStrecke.id]);
  const voll = { "person.alter": w(40), "person.rolleSeitJahre": w(8), "person.istGesellschafter": w(true) };
  felderDaten = { companyId: "DE_MP5", name: "MP5", werte: { "firma.rechtsform": w("GmbH"), "finanzen.ergebnisPositivJahre": w(3) }, stand: stand(4), personen: [{ personId: "p_1", name: "Erst, Eva", werte: voll }, { personId: "p_2", name: "Zweit, Zara", werte: { ...voll, "person.alter": w(50) } }] };
  const abhM = { ...abh, geschwister: async (t, firma, leadId) => (await S.leseLeadsZuFirma(pool, t, firma)).filter((l) => l.id !== leadId) };
  const r = await P.pruefeLead(pool, { tenantId: "t1", actorId: "ben" }, pruefStrecke, await S.leseLead(pool, "t1", "kl_firma5"), { anstossen: false }, abhM);
  assert.equal(r.person.name, "Zweit, Zara"); assert.equal(r.lead.personGebunden, false);
});
const personenStrecke = await S.speichereStrecke(pool, "t1", "anna", null, { ...eingabe, name: "Personen", tagesziel: 2, kriterien: [] });
let e1, e2, e3;
await pruefe("Tagesziel zaehlt Personen: zwei Personen einer Firma fuellen zwei Plaetze, die dritte wartet", async () => {
  const neu = async (personName, score) => (await S.legeLeadAn(pool, "t1", "ben", personenStrecke, { streckeId: personenStrecke.id, companyId: "DE_TZ", companyName: "TZ GmbH", personName, status: "bereit", score }, MO)).lead;
  e1 = await neu("Eins, Ella", 90); e2 = await neu("Zwei, Zeno", 80); e3 = await neu("Drei, Dana", 70);
  const r = await S.tagesfreigabe(pool, "t1", "ben", personenStrecke, MO);
  assert.deepEqual([r.freigegeben, r.heuteGesamt, r.vorrat], [2, 2, 1]);
  [e1, e2, e3] = await Promise.all([e1, e2, e3].map((l) => S.leseLead(pool, "t1", l.id)));
  assert.deepEqual([e1.status, e2.status, e3.status], ["aktiv", "aktiv", "bereit"]);
  assert.equal((await S.faellig(pool, "t1", "ben", [personenStrecke], { limit: 50 }, MO)).length, 2, "je Person eine eigene Aufgabe");
});
await pruefe("Verlauf, Antwort und Wiedervorlage je Person getrennt", async () => {
  e1 = (await S.meldeAktivitaet(pool, "t1", "ben", personenStrecke, e1, { kanal: "mail", ereignis: "gesendet", beleg: "m-e1", erfasstVon: "mitglied" }, MO)).lead;
  e1 = (await S.meldeAktivitaet(pool, "t1", "ben", personenStrecke, e1, { kanal: "mail", ereignis: "antwort", klasse: "spaeter", wiedervorlage: "2027-03-01" }, "2026-12-16")).lead;
  e2 = await S.leseLead(pool, "t1", e2.id);
  assert.deepEqual([e1.status, e1.pausiertBis, e2.status, e2.pausiertBis], ["pausiert", "2027-03-01", "aktiv", null]);
  assert.equal(e2.stand.mail.erledigtAm, undefined);
  assert.equal((await S.listeAktivitaeten(pool, "t1", e1.id)).length, 2); assert.equal((await S.listeAktivitaeten(pool, "t1", e2.id)).length, 0);
  assert.deepEqual((await S.leseLeadsZuFirma(pool, "t1", "DE_TZ")).map((l) => l.id), [e2.id, e1.id, e3.id], "vorn steht, was laeuft");
  assert.equal(S.leadDerPerson(await S.leseLeadsZuFirma(pool, "t1", "DE_TZ"), { personName: "Ella Eins" }).id, e1.id);
});
await pruefe("Zustaendigkeit gilt fuer die ganze Firma: alle Leads gehen gemeinsam ueber", async () => {
  await S.aendereLead(pool, "t1", personenStrecke, e2, { zustaendig: "cleo" }, MO);
  assert.deepEqual((await S.leseLeadsZuFirma(pool, "t1", "DE_TZ")).map((l) => l.zustaendig), ["cleo", "cleo", "cleo"]);
  await S.aendereLead(pool, "t1", personenStrecke, await S.leseLead(pool, "t1", e2.id), { zustaendig: "ben" }, MO);
});
await pruefe("Person von Hand setzen: bindet, setzt bei einem Wechsel die Pruefung zurueck, nimmt keine vergebene Person", async () => {
  e3 = await S.leseLead(pool, "t1", e3.id);
  await assert.rejects(() => S.aendereLead(pool, "t1", personenStrecke, e3, { personName: "Zeno Zwei" }, MO), (e) => e instanceof S.PersonVergebenFehler && e.lead.id === e2.id);
  e3 = await S.aendereLead(pool, "t1", personenStrecke, e3, { personId: "p_drei" }, MO);
  assert.deepEqual([e3.personId, e3.personName, e3.score], ["p_drei", "Drei, Dana", 70], "nur die Kennung ergaenzt: dieselbe Person");
  e3 = await S.aendereLead(pool, "t1", personenStrecke, e3, { personName: "Vier, Vera" }, MO);
  assert.deepEqual([e3.personId, e3.personName, e3.score, e3.personGebunden], [null, "Vier, Vera", null, true]);
});
await pruefe("Widerspruch einer Person sperrt die Firma und haelt die Leads aller ihrer Personen an", async () => {
  const r = await S.meldeAktivitaet(pool, "t1", "ben", personenStrecke, await S.leseLead(pool, "t1", e2.id), { kanal: "linkedin", ereignis: "antwort", klasse: "widerspruch" }, "2026-12-17");
  assert.equal(r.fortschritt.gesperrt, true);
  const alle = await S.leseLeadsZuFirma(pool, "t1", "DE_TZ");
  assert.deepEqual([...new Set(alle.map((l) => l.status))], ["gestoppt"]);
  assert.equal(alle.find((l) => l.id === e1.id).stoppGrund, "Kontaktsperre: widerspruch");
  assert.equal((await S.aktiveSperren(pool, "t1", { companyId: "DE_TZ", personId: "p_noch_jemand" })).length, 1, "auch eine weitere Person dieser Firma ist gesperrt");
});
await pruefe("Absage einer Person beendet nur ihren Lead; Firmen-Sperre von Hand haelt alle an", async () => {
  const neu = async (personName) => (await S.legeLeadAn(pool, "t1", "ben", personenStrecke, { streckeId: personenStrecke.id, companyId: "DE_AB", personName, status: "aktiv" }, MO)).lead;
  const x = await neu("Ab, Anton"); const y = await neu("Bleibt, Bela");
  await S.meldeAktivitaet(pool, "t1", "ben", personenStrecke, x, { kanal: "mail", ereignis: "antwort", klasse: "absage" }, MO);
  assert.deepEqual([(await S.leseLead(pool, "t1", x.id)).status, (await S.leseLead(pool, "t1", y.id)).status], ["gestoppt", "aktiv"]);
  await S.legeSperreAn(pool, "t1", "ben", { companyId: "DE_AB", art: "kunde", grund: "Bestandskunde" });
  assert.equal((await S.leseLead(pool, "t1", y.id)).status, "gestoppt");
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
  zs = await S.speichereStrecke(pool, "t1", "anna", null, { ...eingabe, name: "Mit Zufuhr", zufuhr: { art: "register", near: "Bielefeld", radiusKm: 20, country: "DE", inPruefung: 20 } });
  assert.deepEqual(zs.zufuhr, { art: "register", near: "Bielefeld", radiusKm: 20, country: "DE", inPruefung: 20 });
  assert.deepEqual(Z.zufuhrZiele({ tagesziel: 2, zufuhr: { ...zs.zufuhr, inPruefung: undefined } }), { inPruefung: 60, vorrat: 6 }, "ohne Angabe genug für 120 Registerabfragen je Stunde");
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
  const gleich = await S.speichereStrecke(pool, "t1", "anna", zs.id, { ...eingabe, name: "Mit Zufuhr", zufuhr: { art: "register", near: "Bielefeld", radiusKm: 20, country: "DE", inPruefung: 20 } });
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
  s = await S.speichereStrecke(pool, "t1", "anna", s.id, { ...eingabe, name: "Zusätze 2", optionen: { linkedinBeobachten: true } });
  s = await S.speichereStrecke(pool, "t1", "anna", s.id, { ...eingabe, name: "Zusätze 2", optionen: { annahmeHaeltAn: true } });
  assert.deepEqual(s.optionen, { linkedinBeobachten: true, annahmeHaeltAn: true }, "ein einzeln genannter Zusatz laesst die anderen stehen");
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

console.log("Firmenname und Kennung nachtragen (PM-2026-0102)");
const nachgeschlagen = [];
FN.setzeNamensquelle(async (ids) => { nachgeschlagen.push(...ids); return new Map(ids.filter((x) => x.startsWith("DE_N_")).map((x) => [x, `Name ${x} GmbH`])); });
const ohneName = (companyId, extra = {}) => ({ streckeId: strecke.id, companyId, ...extra });
const nameInDb = async (id) => (await pool.query(`SELECT "companyName", "personId", "personSchluessel" FROM "KontaktLead" WHERE "id" = $1`, [id])).rows[0];
await pruefe("neuer Lead ohne companyName bekommt ihn aus den Stammdaten", async () => {
  const r = await S.legeLeadAn(pool, "t1", "ben", strecke, ohneName("DE_N_1", { personName: "Maximilian Thilo Schröder" }), MO);
  assert.equal(r.neu, true); assert.equal(r.lead.companyName, "Name DE_N_1 GmbH");
});
await pruefe("Bestand ohne Namen: die Liste zeigt ihn und traegt ihn nach, ein vorhandener bleibt", async () => {
  const a = (await S.legeLeadAn(pool, "t1", "ben", strecke, ohneName("DE_N_2"), MO)).lead;
  const b = (await S.legeLeadAn(pool, "t1", "ben", strecke, ohneName("DE_N_3", { companyName: "Eigener Name" }), MO)).lead;
  await pool.query(`UPDATE "KontaktLead" SET "companyName" = NULL WHERE "id" = $1`, [a.id]);
  const liste = (await S.listeLeads(pool, "t1", { streckeId: strecke.id, limit: 100, offset: 0 })).items;
  assert.equal(liste.find((l) => l.id === a.id).companyName, "Name DE_N_2 GmbH");
  assert.equal(liste.find((l) => l.id === b.id).companyName, "Eigener Name");
  assert.equal((await nameInDb(a.id)).companyName, "Name DE_N_2 GmbH");
  nachgeschlagen.length = 0;
  await S.leseLead(pool, "t1", a.id);
  assert.deepEqual(nachgeschlagen, [], "danach wird nicht mehr nachgeschlagen");
});
await pruefe("erneute Aufnahme ergaenzt Name und Kontakt-Kennung, ohne zweiten Lead", async () => {
  const name = "Maximilian Thilo Schröder";
  const [vorher] = await S.leseLeadsZuFirma(pool, "t1", "DE_N_1");
  await pool.query(`UPDATE "KontaktLead" SET "companyName" = NULL WHERE "id" = $1`, [vorher.id]);
  const r = await S.legeLeadAn(pool, "t1", "ben", strecke, ohneName("DE_N_1", { companyName: "TopTrans GmbH", personId: "p_ms", personName: "Maximilian Schröder" }), MO);
  assert.equal(r.neu, false); assert.equal(r.lead.id, vorher.id); assert.equal(r.lead.companyName, "Name DE_N_1 GmbH", "der Registername geht vor"); assert.equal(r.lead.personId, "p_ms"); assert.equal(r.lead.personName, name);
  // Kennen die Stammdaten die Firma nicht, gilt der genannte Name.
  const o = (await S.legeLeadAn(pool, "t1", "ben", strecke, ohneName("DE_OHNE"), MO)).lead;
  assert.equal(o.companyName ?? null, null);
  assert.equal((await S.legeLeadAn(pool, "t1", "ben", strecke, ohneName("DE_OHNE", { companyName: "Genannt GmbH" }), MO)).lead.companyName, "Genannt GmbH");
  assert.equal((await nameInDb(vorher.id)).personSchluessel, vorher.personSchluessel ?? (await nameInDb(vorher.id)).personSchluessel);
  // Mit der Kennung wird er wiedergefunden; ein fremdes Mitglied aendert nichts.
  assert.equal((await S.legeLeadAn(pool, "t1", "ben", strecke, ohneName("DE_N_1", { personId: "p_ms" }), MO)).neu, false);
  await pool.query(`UPDATE "KontaktLead" SET "personId" = NULL WHERE "id" = $1`, [vorher.id]);
  await S.legeLeadAn(pool, "t1", "cleo", strecke, ohneName("DE_N_1", { personId: "p_x", personName: name }), MO);
  assert.equal((await nameInDb(vorher.id)).personId, null);
});
await pruefe("Stammdaten nicht erreichbar: der Lead kommt trotzdem", async () => {
  FN.setzeNamensquelle(async () => { throw new Error("aus"); });
  const r = await S.legeLeadAn(pool, "t1", "ben", strecke, ohneName("DE_N_9"), MO);
  assert.equal(r.neu, true); assert.equal(r.lead.companyName ?? null, null);
  FN.setzeNamensquelle(null);
});

console.log("Rueckkanal: ein Konto beim Dienst, mehrere Empfaenger (PM-2027-0129)");
FN.setzeNamensquelle(async () => new Map());
for (const [actor, dienst] of [["anna", "compleadly2"], ["ben", "compleadly"], ["cleo", "compleadly"]])
  await pool.query(`INSERT INTO "WebhookEmpfaenger" ("id","token","tenantId","actorId","dienst") VALUES ($1,$1,'t1',$2,$3)`, [`we_${actor}`, actor, dienst]);
let nr = 0;
/** Ein Ereignis, wie es bei einem Mitglied eingeht; liefert die Meldung, die dessen AVA daraus macht. */
const eingang = async (actor, typ, art, stempel, { nutzlast = {}, vor = 0, slug = "pat-probe" } = {}) => {
  const id = `de_${++nr}`;
  const empfangen = new Date(Date.parse("2027-01-01T12:25:03.000Z") + nr * 200 - vor * 60_000).toISOString();
  await pool.query(`INSERT INTO "DienstEreignis" ("id","empfaengerId","tenantId","actorId","dienst","typ","nutzlast","linkedinSlug","empfangenAt") VALUES ($1,$2,'t1',$3,'x',$4,$5::jsonb,$6,$7)`,
    [id, `we_${actor}`, actor, typ, JSON.stringify({ ...nutzlast, ...(stempel ? { timestamp: stempel } : {}) }), slug, empfangen]);
  return { kanal: "linkedin", ereignis: art, zeitpunkt: stempel ?? empfangen, erfasstVon: "dienst", beleg: `${actor}:${stempel ?? id}`, daten: { dienst: actor, ereignisId: id } };
};
const neuerLead = async (companyId, actor) => (await S.legeLeadAn(pool, "t1", actor, strecke, { streckeId: strecke.id, companyId, companyName: "P GmbH", personName: "Pat Probe", status: "aktiv" }, MO)).lead;
const melde = async (actor, lead, m) => S.meldeAktivitaet(pool, "t1", actor, strecke, await S.leseLead(pool, "t1", lead.id), m, MO);
const verlauf = async (lead) => (await S.listeAktivitaeten(pool, "t1", lead.id)).filter((a) => a.erfasstVon === "dienst").map((a) => `${a.ereignis}:${a.actorId}`).sort();

await pruefe("empfaengt das zustaendige Mitglied selbst, haelt nur dessen AVA es fest", async () => {
  const lead = await neuerLead("DE_RK1", "ben");
  const fremd = await eingang("anna", "lead_replied", "antwort", "2027-01-01T12:35:01.510Z");
  const eigen = await eingang("ben", "lead_replied", "antwort", "2027-01-01T12:35:01.510Z");
  const a = await melde("anna", lead, { ...fremd, klasse: "unklar" });
  assert.equal(a.neu, false); assert.match(a.fortschritt.hinweis, /zuständige Mitglied/); assert.equal(typeof a.aktivitaet.id, "string");
  assert.deepEqual(await verlauf(lead), [], "Annas AVA schreibt nichts");
  const b = await melde("ben", lead, { ...eigen, klasse: "interesse" });
  assert.equal(b.neu, true); assert.equal(b.aktivitaet.klasse, "interesse"); assert.equal(b.lead.status, "gestoppt");
  assert.equal((await melde("anna", lead, { ...fremd, klasse: "unklar" })).neu, false);
  assert.deepEqual(await verlauf(lead), ["antwort:ben"]);
  assert.equal((await S.leseLead(pool, "t1", lead.id)).status, "gestoppt");
});
await pruefe("war die andere AVA schneller, zaehlt es trotzdem nur einmal", async () => {
  const lead = await neuerLead("DE_RK2", "ben");
  const fremd = await eingang("anna", "connection_request_sent", "angefragt", "2027-01-01T13:00:01.000Z");
  assert.equal((await melde("anna", lead, fremd)).neu, true, "Bens Zustellung fehlt noch");
  const eigen = await eingang("ben", "connection_request_sent", "angefragt", "2027-01-01T13:00:01.000Z");
  const b = await melde("ben", lead, eigen);
  assert.equal(b.neu, false); assert.equal(b.aktivitaet.actorId, "anna");
  assert.deepEqual(await verlauf(lead), ["angefragt:anna"]);
});
await pruefe("ohne eigene Adresse des Zustaendigen haelt eine andere AVA es fest, genau einmal", async () => {
  const lead = await neuerLead("DE_RK3", "ben");
  const a = await eingang("anna", "message_sent", "gesendet", "2027-01-01T14:00:01.000Z");
  const c = await eingang("cleo", "message_sent", "gesendet", "2027-01-01T14:00:01.000Z");
  assert.equal((await melde("anna", lead, a)).neu, true); assert.equal((await melde("cleo", lead, c)).neu, false);
  assert.deepEqual(await verlauf(lead), ["gesendet:anna"]);
});
await pruefe("Dienst ohne Zeitstempel: gleiche Nutzlast kurz nacheinander ist dasselbe, spaeter nicht", async () => {
  const lead = await neuerLead("DE_RK4", "ben");
  const n = { nutzlast: { text: "Ja, gern" }, slug: "rk4" };
  const a = await eingang("anna", "lead_replied", "antwort", null, n);
  assert.equal((await melde("anna", lead, { ...a, klasse: "einwand" })).neu, true);
  const b = await eingang("ben", "lead_replied", "antwort", null, n);
  assert.equal((await melde("ben", lead, { ...b, klasse: "einwand" })).neu, false);
  const spaeter = await eingang("ben", "lead_replied", "antwort", null, { ...n, vor: -60 });
  assert.equal((await melde("ben", lead, { ...spaeter, klasse: "einwand" })).neu, true);
});
await pruefe("zwei verschiedene Ereignisse derselben Art zaehlen beide, auch nacheinander vom selben Mitglied", async () => {
  const lead = await neuerLead("DE_RK5", "ben");
  for (const t of ["2027-01-01T15:00:01.000Z", "2027-01-01T15:01:01.000Z"]) assert.equal((await melde("ben", lead, await eingang("ben", "message_sent", "gesendet", t))).neu, true);
  assert.equal((await verlauf(lead)).length, 2);
});
await pruefe("von Hand nachgetragen gilt auch fuer das andere Mitglied, doppelt wird es nicht", async () => {
  const lead = await neuerLead("DE_RK6", "ben");
  const t = "2027-01-01T16:00:01.000Z";
  const fremd = await eingang("anna", "connection_request_accepted", "angenommen", t);
  const eigen = await eingang("ben", "connection_request_accepted", "angenommen", t);
  const vonHand = { ...fremd, daten: { ...fremd.daten, vonHand: true } };
  assert.equal((await melde("anna", lead, vonHand)).neu, true); assert.equal((await melde("anna", lead, vonHand)).neu, false);
  assert.equal((await melde("ben", lead, eigen)).neu, false);
  assert.deepEqual(await verlauf(lead), ["angenommen:anna"]);
});
await pruefe("als unklar festgehalten und neu eingeordnet: Eintrag und Lead ziehen nach, bis jemand entschieden hat", async () => {
  const t = "2027-01-01T18:00:01.000Z";
  const neuEingeordnet = async (companyId, klasse, extra = {}) => {
    const lead = await neuerLead(companyId, "ben");
    const e = await eingang("ben", "lead_replied", "antwort", t, { slug: companyId });
    assert.equal((await melde("ben", lead, { ...e, klasse: "unklar", notiz: "Modell gestoert" })).lead.status, "pruefliste");
    assert.equal((await melde("ben", lead, { ...e, klasse: "unklar" })).neu, false, "weiter unklar: nichts Neues");
    return { lead, e, r: await melde("ben", lead, { ...e, klasse, notiz: "Will telefonieren", ...extra }) };
  };
  const a = await neuEingeordnet("DE_RK8", "interesse");
  assert.equal(a.r.neu, true); assert.equal(a.r.lead.status, "gestoppt"); assert.equal(a.r.lead.stoppGrund, "Antwort: interesse"); assert.match(a.r.fortschritt.hinweis, /neu eingeordnet/);
  assert.ok(a.r.lead.interesse > 0, "zaehlt als Interesse");
  const v = (await S.listeAktivitaeten(pool, "t1", a.lead.id)).filter((x) => x.ereignis === "antwort");
  assert.equal(v.length, 1); assert.equal(v[0].klasse, "interesse"); assert.equal(v[0].notiz, "Will telefonieren");
  assert.equal((await melde("ben", a.lead, { ...a.e, klasse: "absage" })).neu, false, "eine Einordnung wird nicht umgeworfen");
  const b = await neuEingeordnet("DE_RK9", "abwesenheit", { wiedervorlage: "2027-02-01" });
  assert.equal(b.r.lead.status, "aktiv", "Abwesenheit: zurueck in der Strecke");
  const c = await neuEingeordnet("DE_RK10", "spaeter", { wiedervorlage: "2027-03-01" });
  assert.equal(c.r.lead.status, "pausiert"); assert.equal(c.r.lead.pausiertBis, "2027-03-01");
  const lead = await neuerLead("DE_RK11", "ben");
  const e = await eingang("ben", "lead_replied", "antwort", t, { slug: "DE_RK11" });
  await melde("ben", lead, { ...e, klasse: "unklar" });
  await pool.query(`UPDATE "KontaktLead" SET "status" = 'aktiv', "stoppGrund" = NULL WHERE "id" = $1`, [lead.id]);
  const d = await melde("ben", lead, { ...e, klasse: "absage" });
  assert.equal(d.neu, false); assert.equal(d.lead.status, "aktiv", "von Hand entschieden: bleibt");
});
await pruefe("andere Organisation und Meldungen ohne Rueckkanal bleiben unberuehrt", async () => {
  const lead = await neuerLead("DE_RK7", "ben");
  const t = "2027-01-01T17:00:01.000Z";
  const mail = (b) => ({ kanal: "linkedin", ereignis: "gesendet", zeitpunkt: t, erfasstVon: "dienst", beleg: b });
  assert.equal((await melde("ben", lead, mail("m1"))).neu, true); assert.equal((await melde("ben", lead, mail("m2"))).neu, true);
  await pool.query(`UPDATE "DienstEreignis" SET "tenantId" = 't2' WHERE "id" = $1`, [(await eingang("ben", "message_sent", "gesendet", t, { slug: "rk7" })).daten.ereignisId]);
  assert.equal((await melde("anna", lead, await eingang("anna", "message_sent", "gesendet", t, { slug: "rk7" }))).neu, true);
});

console.log("Annahme haelt an, warten auf eine Angabe (PM-2027-0137)");
await pruefe("fehlendes Profil: im Verlauf steht es einmal, nachgesehen wird taeglich; die Annahme haelt den Brief an, auch im Speicher", async () => {
  const s = await S.speichereStrecke(pool, "t1", "anna", null, { ...eingabe, name: "Vernetzen", optionen: { annahmeHaeltAn: true }, stufen: [
    { id: "vernetzen", name: "Vernetzen", kanal: "linkedin", ausfuehrung: "mensch", nach: null, warteTage: 0, erledigtDurch: ["angefragt"], ohneAngabe: "warten" },
    { id: "brief", name: "Brief", kanal: "brief", ausfuehrung: "ava", nach: "vernetzen", warteTage: 7, warteArt: "kalendertage" },
  ] });
  assert.equal(s.stufen[1].warteArt, "kalendertage"); assert.equal(s.stufen[0].ohneAngabe, "warten");
  let l = (await S.legeLeadAn(pool, "t1", "ben", s, { streckeId: s.id, companyId: "DE_WARTE", companyName: "Warte GmbH", personId: "p_w", personName: "Wanda W", status: "aktiv" }, MO)).lead;
  const fehlt = { kanal: "linkedin", ereignis: "wartet", stufe: "vernetzen", notiz: "Kein LinkedIn-Profil bekannt." };
  const faellig = async (tag) => (await S.faellig(pool, "t1", "ben", [s], { limit: 50 }, tag)).map((x) => x.stufe.id);
  let r = await S.meldeAktivitaet(pool, "t1", "ben", s, l, fehlt, MO);
  assert.equal(r.neu, true); assert.equal(r.lead.status, "aktiv"); assert.equal(r.lead.stand.vernetzen.wartetSeit, MO);
  assert.deepEqual([await faellig(MO), await faellig("2026-12-15")], [[], ["vernetzen"]]);
  r = await S.meldeAktivitaet(pool, "t1", "ben", s, r.lead, fehlt, "2026-12-15");
  assert.equal(r.neu, false); assert.equal(r.lead.stand.vernetzen.geprueftAm, "2026-12-15"); assert.deepEqual(await faellig("2026-12-15"), []);
  const zaehle = async () => (await pool.query(`SELECT COUNT(*)::int AS n FROM "KontaktAktivitaet" WHERE "leadId" = $1`, [l.id])).rows[0].n;
  assert.equal(await zaehle(), 1, "kein Eintrag je Tag");
  l = await S.aendereLead(pool, "t1", s, r.lead, { status: "aktiv" }, "2026-12-15");
  assert.deepEqual(await faellig("2026-12-15"), ["vernetzen"], "auf Wunsch gleich noch einmal");
  r = await S.meldeAktivitaet(pool, "t1", "ben", s, l, { kanal: "linkedin", ereignis: "angefragt", beleg: "a1", zeitpunkt: "2026-12-16T09:00:00+01:00" }, "2026-12-16");
  assert.deepEqual([r.lead.stand.vernetzen.wartetSeit, r.lead.stand.brief.faelligAb], [undefined, "2026-12-23"]);
  r = await S.meldeAktivitaet(pool, "t1", "ben", s, r.lead, { kanal: "linkedin", ereignis: "angenommen", beleg: "a2", zeitpunkt: "2026-12-28T09:00:00+01:00" }, "2026-12-28");
  assert.deepEqual([r.fortschritt.wirkung, r.lead.status, r.lead.stoppGrund, r.lead.stand.brief.uebersprungenAm], ["kanaele_angehalten", "abgeschlossen", "Kontaktanfrage angenommen", "2026-12-28"]);
  assert.deepEqual(await faellig("2026-12-28"), []); assert.equal(await zaehle(), 3, "der Verlauf bleibt vollstaendig");
});

if (fehler > 0) { console.log(`\n${fehler} Fehler`); process.exit(1); }
console.log("\nKontaktstrecke-Speicher ok");
process.exit(0);
