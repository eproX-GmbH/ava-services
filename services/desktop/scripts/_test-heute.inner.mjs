// Heute-Liste (docs/PLAN_DASHBOARD.md H1): Auswahl-Logik und Dienst mit erfundenen Daten.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import A0 from "../src/main/heute/auswahl.ts";
import D0 from "../src/main/heute/dienst.ts";
import B0 from "../src/main/heute/bezug.ts";
import T0 from "../src/main/heute/text.ts";
import E0 from "../src/main/heute/eingabe.ts";
import L0 from "../src/main/workflows/lage.ts";
import Z0 from "../src/shared/heute-termine.ts";
import P0 from "../src/main/heute/angaben.ts";
import PD0 from "../src/shared/person-dauer.ts";
const A = A0.default ?? A0;
const D = D0.default ?? D0;
const B = B0.default ?? B0;
const T = T0.default ?? T0;
const E = E0.default ?? E0;
const L = L0.default ?? L0;
const Z = Z0.default ?? Z0;
const P = P0.default ?? P0;
const PD = PD0.default ?? PD0;
let fehler = 0;
const pruefe = async (name, fn) => { try { await fn(); console.log(`  ok   ${name}`); } catch (e) { fehler++; console.log(`  FEHL ${name}\n       ${e.message}`); } };

const TAG = 86_400_000;
const JETZT = Date.parse("2026-12-03T09:00:00Z");
const vor = (tage) => new Date(JETZT - tage * TAG).toISOString();
let lfd = 0;
const meldung = (o) => ({ id: `a${++lfd}`, tenantId: null, companyId: "F1", companyName: "Musterwerk GmbH", kind: "contact-change", severity: "warn", headline: "Erika Beispiel ist neue Vertriebsleiterin bei Musterwerk", rationale: "Laut Website.", sourceRef: `contact-change:${lfd}`, createdAt: vor(0), seenAt: null, dismissedAt: null, ...o });
const kontakte = {
  firmenkontakt: { telefon: ["+49 5221 100 0"] },
  personen: [
    { personId: "p1", name: "Erika Beispiel", rolle: "Vertriebsleiterin", telefon: "+49 5221 100 12", email: "e@musterwerk.example", emailStatus: "bestätigt" },
    { personId: "p2", name: "Hans Chef", rolle: "Geschäftsführer", telefon: "+49 5221 100 0", linkedin: "https://www.linkedin.com/in/chef" },
    { personId: "p3", name: "Lara Lehrling", rolle: "Auszubildende Industriekauffrau", telefon: "+49 5221 100 77" },
    { personId: "p4", name: "Otto Abgang", rolle: "Geschäftsführer", telefon: "+49 5221 100 33" },
  ],
};
const dienst = (alerts, opt = {}) => {
  let geaendert = 0;
  const signale = [];
  const zeit = { jetzt: JETZT };
  const d = new D.HeuteDienst({
    dir: mkdtempSync(join(tmpdir(), "heute-test-")),
    alerts: () => alerts,
    kontakte: opt.kontakte ?? (async () => kontakte),
    relevanz: opt.relevanz ?? (async () => new Map()),
    angemeldet: () => true,
    geaendert: () => { geaendert++; },
    jetzt: () => zeit.jetzt,
    ...(opt.entscheidungen ? { entscheidungen: opt.entscheidungen } : {}),
    ...(opt.einstellungen ? { einstellungen: opt.einstellungen } : {}),
    ...(opt.erlaubt ? { erlaubt: opt.erlaubt } : {}),
    ...(opt.morgentext ? { morgentext: opt.morgentext } : {}),
    ...(opt.angaben ? { angaben: opt.angaben } : {}),
    ...(opt.laeufe ? { laeufe: opt.laeufe } : {}),
    signal: (art, companyId) => { signale.push(`${art}:${companyId}`); },
  });
  return { d, zeit, geaendert: () => geaendert, signale };
};

console.log("Staerke und Frische");
await pruefe("Geschaeftsfuehrerwechsel wiegt mehr als ein Stammdatenwechsel", () => {
  const gf = A.staerke({ kind: "profile-change", severity: "urgent", headline: "Geschäftsführerwechsel bei X", rationale: "", sourceRef: "profile-change:1" });
  const adresse = A.staerke({ kind: "profile-change", severity: "info", headline: "Neue Anschrift von X", rationale: "", sourceRef: "profile-change:2" });
  assert.ok(gf > 1 && adresse < 0.3);
});
await pruefe("geaenderte Zentralnummer ist kein Anlass", () => {
  assert.equal(A.staerke({ kind: "contact-change", severity: "warn", headline: "Zentrale Telefonnummer von X geändert", rationale: "", sourceRef: "contact-change:9" }), 0);
});
await pruefe("Frische faellt und endet nach 14 Tagen", () => {
  assert.equal(A.frische(0), 1);
  assert.ok(A.frische(7) < A.frische(1));
  assert.equal(A.frische(15), 0);
});

console.log("Person und Weg");
await pruefe("Person aus dem Signal mit eigener Durchwahl", () => {
  const w = A.personUndWeg({ personen: [{ name: "Erika Beispiel", richtung: "neu" }] }, kontakte);
  assert.equal(w.person.personId, "p1");
  assert.deepEqual(w.kanal, { art: "durchwahl", wert: "+49 5221 100 12" });
  assert.equal(w.weitereKanaele[0].art, "mail");
});
await pruefe("Nummer der Zentrale an der Person zaehlt als Zentrale", () => {
  const w = A.personUndWeg({ personen: [{ name: "Hans Chef", richtung: "wechsel" }] }, kontakte);
  assert.equal(w.kanal.art, "zentrale");
  assert.equal(w.weitereKanaele[0].art, "linkedin");
});
await pruefe("wer gegangen ist, wird nicht angerufen; dann die Leitung, nie Auszubildende", () => {
  const w = A.personUndWeg({ personen: [{ name: "Otto Abgang", richtung: "weg" }] }, kontakte);
  assert.equal(w.person.name, "Hans Chef");
});
await pruefe("Person aus dem Signal, die kein Kontakt ist: Name bleibt, Weg ist die Zentrale", () => {
  const w = A.personUndWeg({ personen: [{ name: "Neu Hier", rolle: "Einkaufsleitung", richtung: "neu" }] }, kontakte);
  assert.deepEqual(w.person, { personId: null, name: "Neu Hier", rolle: "Einkaufsleitung" });
  assert.equal(w.kanal.art, "zentrale");
});
await pruefe("abgelehnte Person wird uebersprungen", () => {
  const w = A.personUndWeg(null, kontakte, new Set([A.personSchluessel("Otto Abgang")]));
  assert.equal(w.person.name, "Hans Chef");
});
await pruefe("ohne Nummern: Mail, sonst LinkedIn, sonst keiner", () => {
  const k = { firmenkontakt: {}, personen: [{ personId: "p", name: "A B", rolle: "Geschäftsführer", linkedin: "https://www.linkedin.com/in/ab" }] };
  assert.equal(A.personUndWeg(null, k).kanal.art, "linkedin");
  assert.equal(A.personUndWeg(null, { firmenkontakt: {}, personen: [] }).kanal.art, "keiner");
});
await pruefe("Bezug aus dem Text aelterer Meldungen erkennt den Abgang", () => {
  const b = A.bezugAusText("Otto Abgang wechselt von Musterwerk zu Anderswo. Erika Beispiel übernimmt.", kontakte);
  assert.equal(b.personen.find((p) => p.name === "Otto Abgang").richtung, "weg");
  assert.equal(b.personen.find((p) => p.name === "Erika Beispiel").richtung, "wechsel");
});
await pruefe("Bezug aus dem Heartbeat-Kandidaten", () => {
  assert.deepEqual(B.bezugAusKandidat({ aenderung: "managing-directors", added: ["Neu Chef"], removed: ["Alt Chef"] }).personen.map((p) => p.richtung), ["neu", "weg"]);
  // Rolle nicht bekannt: keine Behauptung "Geschäftsführung" (PM-2027-0133).
  assert.deepEqual(B.bezugAusKandidat({ aenderung: "managing-directors", added: ["Neu Chef"], removed: ["Alt Person"], rolleOffen: ["Alt Person"] }).personen.map((p) => p.rolle), ["Geschäftsführung", null]);
  assert.equal(B.bezugAusKandidat({ typ: "employer-changed", person: "X Y" }).personen[0].richtung, "weg");
  assert.equal(B.bezugAusKandidat({ typ: "thema-gefunden" }), null);
});

console.log("Abgang einer Person");
await pruefe("die Nummer der gegangenen Person gilt nicht als Zentrale", () => {
  const k = { firmenkontakt: { telefon: ["+49 171 555 01 01", "+49 941 100 0"] }, personen: [{ personId: "g", name: "Gerd Gegangen", rolle: "Geschäftsführer", telefon: "+49 171 5550101" }] };
  const w = A.personUndWeg({ personen: [{ name: "Gerd Gegangen", rolle: "Geschäftsführer", richtung: "weg" }] }, k);
  assert.equal(w.person, null);
  assert.deepEqual(w.kanal, { art: "zentrale", wert: "+49 941 100 0" });
  const nurHandy = A.personUndWeg({ personen: [{ name: "Gerd Gegangen", richtung: "weg" }] }, { ...k, firmenkontakt: { telefon: ["+49 171 555 01 01"] } });
  assert.equal(nurHandy.kanal.art, "keiner");
  // Ohne Abgang bleibt die Firmennummer die Zentrale, auch wenn sie ein Handy ist.
  assert.equal(A.personUndWeg(null, { ...k, firmenkontakt: { telefon: ["+49 171 555 01 01"] } }).kanal.art, "zentrale");
});
await pruefe("reiner Abgang ohne verbleibenden Ansprechpartner ist kein Anruf; mit Ansprechpartner schon", async () => {
  const wechsel = meldung({ companyId: "K1", companyName: "Klein GmbH", headline: "Gerd Gegangen wechselt von Klein zu Anderswo", bezug: { personen: [{ name: "Gerd Gegangen", rolle: "Geschäftsführer", richtung: "weg" }] } });
  const allein = { firmenkontakt: { telefon: ["+49 171 555 01 01"] }, personen: [{ personId: "g", name: "Gerd Gegangen", rolle: "Geschäftsführer", telefon: "+49 171 5550101" }] };
  const ohne = dienst([wechsel], { kontakte: async () => allein });
  await ohne.d.abgleichen();
  assert.equal(ohne.d.liste().eintraege.length, 0);
  assert.equal(ohne.d.liste().wartend, 0);
  const mitNachfolge = { firmenkontakt: { telefon: ["+49 941 100 0"] }, personen: [...allein.personen, { personId: "n", name: "Nora Nachfolge", rolle: "Geschäftsführerin", telefon: "+49 941 100 22" }] };
  const mit = dienst([wechsel], { kontakte: async () => mitNachfolge });
  await mit.d.abgleichen();
  const e = mit.d.liste().eintraege[0];
  assert.equal(e.person.name, "Nora Nachfolge");
  assert.deepEqual(e.kanal, { art: "durchwahl", wert: "+49 941 100 22" });
  // Ein Zugang bleibt ein Anruf, auch ohne weitere Kontakte.
  const neuDa = dienst([meldung({ companyId: "K2", companyName: "Zugang GmbH", bezug: { personen: [{ name: "Paula Neu", rolle: "Vertriebsleiterin", richtung: "neu" }] } })], { kontakte: async () => ({ firmenkontakt: { telefon: ["+49 30 1 0"] }, personen: [] }) });
  await neuDa.d.abgleichen();
  assert.equal(neuDa.d.liste().eintraege.length, 1);
});

console.log("Dienst");
await pruefe("alle Eintraege ohne Obergrenze, einer je Firma, nach Rang", async () => {
  const alerts = [];
  for (let i = 0; i < 8; i++) alerts.push(meldung({ companyId: `F${i}`, companyName: `Firma ${i}`, createdAt: vor(i) }));
  alerts.push(meldung({ companyId: "F0", companyName: "Firma 0", kind: "job-posting", headline: "Firma 0 sucht Vertrieb", createdAt: vor(0) }));
  const { d } = dienst(alerts);
  await d.abgleichen();
  const l = d.liste();
  assert.equal(l.eintraege.length, 8);
  assert.equal(l.wartend, 8);
  assert.equal(new Set(l.eintraege.map((e) => e.companyId)).size, 8);
  assert.deepEqual(l.eintraege.map((e) => e.rang), [...l.eintraege.map((e) => e.rang)].sort((a, b) => b - a));
  assert.equal(l.eintraege[0].companyId, "F0");
});
await pruefe("erst nach der Anreicherung sichtbar; nicht abrufbare Kontakte halten den Eintrag zurueck", async () => {
  let ok = false;
  const { d } = dienst([meldung({})], { kontakte: async () => (ok ? kontakte : null) });
  await d.abgleichen();
  assert.equal(d.liste().eintraege.length, 0);
  await d.fertig();
  ok = true;
  await d.abgleichen();
  assert.equal(d.liste().eintraege.length, 1);
});
await pruefe("Firma nicht im Bestand: kein Eintrag", async () => {
  const { d } = dienst([meldung({})], { kontakte: async () => "nicht_im_bestand" });
  await d.abgleichen();
  assert.equal(d.liste().wartend, 0);
});
await pruefe("Statuswarnung sperrt die Firma; Radar- und Workflow-Meldungen sind kein Anruf", async () => {
  const { d } = dienst([meldung({}), meldung({ kind: "status", headline: "Insolvenz", sourceRef: "status:1" }), meldung({ companyId: "", kind: "radar-match", sourceRef: "radar:1" }), meldung({ companyId: "F2", kind: "workflow", sourceRef: "wf:1" })]);
  await d.abgleichen();
  assert.equal(d.liste().wartend, 0);
});
await pruefe("Erledigt entfernt den Eintrag und laesst aeltere Anlaesse der Firma ruhen", async () => {
  const { d, geaendert } = dienst([meldung({}), meldung({ kind: "job-posting", headline: "Musterwerk sucht Vertrieb", createdAt: vor(2) })]);
  await d.abgleichen();
  const erster = d.liste().eintraege[0];
  const vorher = geaendert();
  const l = d.rueckmeldung(erster.id, { art: "erledigt" });
  assert.equal(l.eintraege.length, 0);
  assert.ok(geaendert() > vorher);
});
await pruefe("Zurueckgezogene Meldung (Lesefehler am Register) verschwindet von der Liste; anderes und Erledigtes bleibt", async () => {
  const falsch = meldung({ kind: "profile-change", headline: "Geschäftsführerwechsel bei Musterwerk", sourceRef: "profile-change:falsch" });
  const quelle = [falsch, meldung({ companyId: "F2", kind: "job-posting", headline: "Zweitwerk sucht Vertrieb", sourceRef: "job:2" })];
  const { d, geaendert } = dienst(quelle);
  await d.abgleichen();
  assert.equal(d.liste().eintraege.length, 2);
  const vorher = geaendert();
  quelle.splice(0, 1); // die Meldung selbst ist verworfen
  assert.equal(d.zurueckziehen(["profile-change:falsch", "profile-change:unbekannt"]), 1);
  assert.ok(geaendert() > vorher);
  await d.abgleichen();
  assert.deepEqual(d.liste().eintraege.map((e) => e.companyId), ["F2"]);
  d.rueckmeldung(d.liste().eintraege[0].id, { art: "erledigt" });
  assert.equal(d.zurueckziehen(["job:2"]), 0, "Bearbeitetes bleibt im Verlauf");
});
await pruefe("Spaeter kommt am gewaehlten Tag wieder, vorher nicht", async () => {
  const { d, zeit } = dienst([meldung({})]);
  await d.abgleichen();
  const id = d.liste().eintraege[0].id;
  d.rueckmeldung(id, { art: "spaeter", bis: new Date(JETZT + 2 * TAG).toISOString() });
  assert.equal(d.liste().eintraege.length, 0);
  zeit.jetzt = JETZT + 2 * TAG + 1000;
  assert.equal(d.liste().eintraege[0].id, id);
});
await pruefe("Passt nicht (Anlass) kommt nicht wieder; Firma passt nicht sperrt auch neue Anlaesse", async () => {
  const alerts = [meldung({})];
  const { d, zeit } = dienst(alerts);
  await d.abgleichen();
  d.rueckmeldung(d.liste().eintraege[0].id, { art: "passt_nicht", grund: "anlass" });
  zeit.jetzt = JETZT + TAG;
  await d.abgleichen();
  assert.equal(d.liste().eintraege.length, 0);
  // Dieselbe Art von Anlass ruht jetzt 30 Tage; ein Anlass anderer Art kommt durch.
  alerts.push(meldung({ kind: "job-posting", headline: "Zweiter Anlass", createdAt: new Date(zeit.jetzt).toISOString() }));
  await d.abgleichen();
  assert.equal(d.liste().eintraege.length, 1);
  d.rueckmeldung(d.liste().eintraege[0].id, { art: "passt_nicht", grund: "firma" });
  alerts.push(meldung({ kind: "fokus-thema", headline: "Dritter Anlass", createdAt: new Date(zeit.jetzt + 1000).toISOString() }));
  zeit.jetzt += 2000;
  await d.abgleichen();
  assert.equal(d.liste().eintraege.length, 0);
});
await pruefe("Falsche Person: Anlass bleibt, naechste Person rueckt nach", async () => {
  const { d } = dienst([meldung({ headline: "Musterwerk nennt CRM-Themen", kind: "fokus-thema", sourceRef: "thema-gefunden:1" })]);
  await d.abgleichen();
  const e = d.liste().eintraege[0];
  assert.equal(e.person.name, "Otto Abgang"); // Geschaeftsfuehrung mit eigener Durchwahl zuerst
  d.rueckmeldung(e.id, { art: "passt_nicht", grund: "person" });
  await d.fertig();
  const danach = d.liste().eintraege[0];
  assert.equal(danach.id, e.id);
  assert.equal(danach.person.name, "Hans Chef");
});
await pruefe("nach 14 Tagen verfaellt ein unbearbeiteter Anlass", async () => {
  const { d, zeit } = dienst([meldung({})]);
  await d.abgleichen();
  zeit.jetzt = JETZT + 15 * TAG;
  assert.equal(d.liste().eintraege.length, 0);
});
await pruefe("Relevanz der Firma hebt den Rang", async () => {
  const alerts = [meldung({ companyId: "A", companyName: "A" }), meldung({ companyId: "B", companyName: "B" })];
  const { d } = dienst(alerts, { relevanz: async () => new Map([["B", 10], ["A", 1]]) });
  await d.abgleichen();
  assert.equal(d.liste().eintraege[0].companyId, "B");
});

console.log("Entscheidungen, Ergebnis, Einstellungen (H4 bis H6)");
const STD = { an: true, startansicht: true, ansicht: "liste", arten: { anruf: true, freigabe: true, lead: true, radar: true, vorgemerkt: true }, telegram: { an: false, uhrzeit: "07:30" } };
const entscheidungen = (leads = 3) => async () => [
  { schluessel: "freigabe:a1", art: "freigabe", titel: "Workflow „X“ wartet auf deine Freigabe", text: "Schritt „Mail“", ziel: "/workflows", anzahl: 1, seit: vor(0) },
  { schluessel: "lead", art: "lead", titel: `${leads} LinkedIn-Leads warten`, text: "", ziel: "/linkedin", anzahl: leads, seit: vor(1) },
  { schluessel: "radar", art: "radar", titel: "2 heiße Radar-Treffer warten", text: "", ziel: "/radar", anzahl: 2, seit: vor(2) },
];
await pruefe("Freigabe steht oben, Leads und Radar ordnen sich nach Rang zwischen die Anrufe", async () => {
  const { d } = dienst([meldung({})], { entscheidungen: entscheidungen() });
  await d.abgleichen();
  const l = d.liste();
  assert.deepEqual(l.eintraege.map((e) => e.art), ["freigabe", "anruf", "lead", "radar"]);
  assert.equal(l.eintraege[0].ziel, "/workflows");
  assert.equal(l.eintraege[2].anzahl, 3);
  assert.equal(l.wartend, 4);
});
await pruefe("Entscheidung laesst sich zurueckstellen und kommt wieder, wenn es mehr werden", async () => {
  let leads = 3;
  const { d } = dienst([], { entscheidungen: async () => (await entscheidungen(leads)()).filter((x) => x.art === "lead") });
  await d.abgleichen();
  assert.equal(d.liste().eintraege.length, 1);
  assert.equal(d.rueckmeldung("lead", { art: "spaeter", bis: new Date(JETZT + TAG).toISOString() }).eintraege.length, 0);
  assert.equal(d.rueckmeldung("lead", { art: "erledigt" }).eintraege.length, 0); // nur Zurueckstellen wirkt
  leads = 5;
  d.anstossen({ entscheidungen: true });
  await d.fertig();
  assert.equal(d.liste().eintraege[0].anzahl, 5);
});
await pruefe("Alle Anrufe auf morgen: nur Anrufe, auch verdeckte Anlaesse derselben Firma, 0 Uhr, ein Ereignis", async () => {
  const { d, zeit, geaendert, signale } = dienst(
    [meldung({}), meldung({ kind: "job-posting", headline: "Musterwerk sucht Vertrieb", createdAt: vor(2) }), meldung({ companyId: "F2", companyName: "Zweite GmbH" })],
    { entscheidungen: entscheidungen() },
  );
  await d.abgleichen();
  const anrufe = d.liste().eintraege.filter((e) => e.art === "anruf");
  assert.equal(anrufe.length, 2);
  const vorher = geaendert();
  const morgen = new Date(JETZT + TAG);
  const r = d.anrufeSpaeter([...anrufe.map((e) => e.id), "lead", "gibt-es-nicht"], morgen.toISOString());
  assert.equal(r.verschoben, 2);
  assert.equal(r.nichtMehrOffen, 1);
  assert.equal(r.fehler, undefined);
  // Der zweite Anlass von Musterwerk rueckt nicht nach; die Entscheidungen bleiben alle.
  assert.deepEqual(r.liste.eintraege.map((e) => e.art).sort(), ["freigabe", "lead", "radar"]);
  assert.equal(geaendert(), vorher + 1);
  assert.deepEqual(signale, []);
  const ab = new Date(r.wiederAb);
  assert.deepEqual([ab.getHours(), ab.getMinutes(), ab.getDate()], [0, 0, morgen.getDate()]);
  zeit.jetzt = ab.getTime() + 1000;
  assert.equal(d.liste().eintraege.filter((e) => e.art === "anruf").length, 2);
});
await pruefe("Alle Anrufe auf morgen: neu dazugekommene bleiben; ohne Speichern bleibt alles, wo es war", async () => {
  const { chmodSync, mkdtempSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const alerts = [meldung({}), meldung({ companyId: "F2", companyName: "Zweite GmbH" })];
  const { d } = dienst(alerts);
  await d.abgleichen();
  const gesehen = d.liste().eintraege.map((e) => e.id);
  alerts.push(meldung({ companyId: "F3", companyName: "Dritte GmbH" }));
  await d.abgleichen();
  const r = d.anrufeSpaeter(gesehen, new Date(JETZT + TAG).toISOString());
  assert.equal(r.verschoben, 2);
  assert.deepEqual(r.liste.eintraege.map((e) => e.companyId), ["F3"]);
  const nochmal = d.anrufeSpaeter(gesehen, new Date(JETZT + TAG).toISOString());
  assert.deepEqual([nochmal.verschoben, nochmal.nichtMehrOffen], [0, 2]);
  const dir = mkdtempSync(join(tmpdir(), "heute-voll-"));
  const z = new D.HeuteDienst({ dir, alerts: () => alerts, kontakte: async () => kontakte, relevanz: async () => new Map(), angemeldet: () => true, geaendert: () => undefined, jetzt: () => JETZT });
  await z.abgleichen();
  chmodSync(dir, 0o500);
  const f = z.anrufeSpaeter(z.liste().eintraege.map((e) => e.id), new Date(JETZT + TAG).toISOString());
  chmodSync(dir, 0o700);
  assert.equal(f.verschoben, 0);
  assert.match(f.fehler, /nicht speichern/);
  assert.equal(f.liste.eintraege.length, 3);
});
await pruefe("Alle Anrufe auf morgen im Chat: eine Bestaetigung mit Namen, erst nach Ja, Antwort mit Anzahl und Tag", async () => {
  const H0 = await import("../src/main/agent/tools/heute.ts");
  const H = H0.default ?? H0;
  const { d } = dienst([meldung({}), meldung({ companyId: "F2", companyName: "Zweite GmbH" })], { entscheidungen: entscheidungen(), jetzt: undefined });
  await d.abgleichen();
  const werkzeug = H.buildHeuteTools({ get: () => d, settings: () => null, erlaubt: () => true }).find((t) => t.name === "heute_rueckmeldung");
  const fragen = [];
  const kontext = (antwort) => ({ signal: new AbortController().signal, log: () => {}, ui: { confirmAction: async (x) => { fragen.push(x); return antwort; } } });
  assert.match((await werkzeug.run(werkzeug.parseArgs({ art: "erledigt", alleAnrufe: true }), kontext("ja"))).error, /nur zurückstellen/);
  const args = werkzeug.parseArgs({ art: "spaeter", alleAnrufe: true });
  assert.equal((await werkzeug.run(args, kontext("nein"))).abgebrochen, true);
  assert.equal(d.liste().eintraege.length, 5);
  const ja = await werkzeug.run(args, kontext("ja"));
  assert.equal(fragen.length, 2);
  assert.match(fragen[0].prompt, /Alle 2 Anrufe zurückstellen/);
  assert.match(fragen[0].prompt, /Zweite GmbH/);
  assert.match(fragen[0].prompt, /Freigaben, Leads und Radar bleiben stehen/);
  assert.equal(ja.verschoben, 2);
  assert.match(ja.text, /^2 Anrufe stehen ab .+, 0 Uhr, wieder auf der Liste\.$/);
  assert.equal(ja.eintraege.filter((e) => e.art === "anruf").length, 0);
  assert.equal((await werkzeug.run(args, kontext("ja"))).verschoben, 0);
  assert.equal(fragen.length, 2);
});
await pruefe("keine Obergrenze, Arten aus der Einstellung; aus oder gesperrt heisst leere Liste", async () => {
  // Ein alter Wert „hoechstens“ aus einer gespeicherten Einstellung bleibt ohne Wirkung.
  let e = { ...STD, hoechstens: 2 };
  let erlaubt = true;
  const { d } = dienst([meldung({})], { entscheidungen: entscheidungen(), einstellungen: () => e, erlaubt: () => erlaubt });
  await d.abgleichen();
  assert.equal(d.liste().eintraege.length, 4);
  assert.equal(d.liste().wartend, 4);
  e = { ...STD, arten: { ...STD.arten, anruf: false, radar: false } };
  assert.deepEqual(d.liste().eintraege.map((x) => x.art), ["freigabe", "lead"]);
  e = { ...STD, startansicht: false };
  assert.equal(d.liste().startansicht, false);
  // Die Seite „Heute“ steht auch ohne Eintraege da; abgeschaltet oder gesperrt gibt es sie nicht.
  e = { ...STD, arten: { anruf: false, freigabe: false, lead: false, radar: false, vorgemerkt: false } };
  assert.deepEqual([d.liste().an, d.liste().wartend], [true, 0]);
  e = { ...STD, an: false };
  assert.deepEqual([d.liste().an, d.liste().eintraege.length], [false, 0]);
  e = STD;
  erlaubt = false;
  assert.deepEqual([d.liste().an, d.liste().wartend], [false, 0]);
});
await pruefe("Ergebnis: erreicht meldet an die Relevanz; nicht erreicht kommt morgen wieder", async () => {
  const { d, zeit, signale } = dienst([meldung({}), meldung({ companyId: "F2", companyName: "Zweite GmbH" })]);
  await d.abgleichen();
  const [a, b] = d.liste().eintraege;
  d.rueckmeldung(a.id, { art: "erledigt", ergebnis: "erreicht" });
  assert.deepEqual(signale, [`firma.heute.erledigt:${a.companyId}`]);
  d.rueckmeldung(b.id, { art: "erledigt", ergebnis: "nicht_erreicht" });
  assert.equal(signale.length, 1);
  assert.equal(d.liste().eintraege.length, 0);
  zeit.jetzt = JETZT + TAG + 1000;
  assert.equal(d.liste().eintraege[0].id, b.id);
});
await pruefe("Anlass uninteressant laesst dieselbe Meldungsart der Firma ruhen, andere Arten nicht", async () => {
  const alerts = [meldung({})];
  const { d, zeit, signale } = dienst(alerts);
  await d.abgleichen();
  d.rueckmeldung(d.liste().eintraege[0].id, { art: "passt_nicht", grund: "anlass" });
  zeit.jetzt = JETZT + TAG;
  alerts.push(meldung({ headline: "Noch ein Kontaktwechsel", createdAt: new Date(zeit.jetzt).toISOString() }));
  alerts.push(meldung({ kind: "job-posting", headline: "Musterwerk sucht Vertrieb", createdAt: new Date(zeit.jetzt).toISOString() }));
  await d.abgleichen();
  assert.deepEqual(d.liste().eintraege.map((e) => e.signalArt), ["job-posting"]);
  assert.equal(signale.length, 0);
});
await pruefe("Firma passt nicht meldet die Ablehnung an die Relevanz", async () => {
  const { d, signale } = dienst([meldung({})]);
  await d.abgleichen();
  d.rueckmeldung(d.liste().eintraege[0].id, { art: "passt_nicht", grund: "firma" });
  assert.deepEqual(signale, ["firma.heute.abgelehnt:F1"]);
});
await pruefe("nach einem Neustart mit frischem Stand erscheinen die Entscheidungen trotzdem", async () => {
  const dir = mkdtempSync(join(tmpdir(), "heute-neustart-"));
  const bau = () => new D.HeuteDienst({ dir, alerts: () => [meldung({ sourceRef: "contact-change:neustart" })], kontakte: async () => kontakte, relevanz: async () => new Map(), angemeldet: () => true, geaendert: () => undefined, jetzt: () => JETZT, entscheidungen: entscheidungen() });
  const erster = bau();
  await erster.abgleichen();
  assert.equal(erster.liste().eintraege.length, 4);
  // Neuer Prozess, derselbe Speicher, Stand ist frisch: liste() muss selbst abgleichen.
  const zweiter = bau();
  assert.deepEqual(zweiter.liste().eintraege.map((e) => e.art), ["anruf"]);
  await zweiter.fertig();
  assert.deepEqual(zweiter.liste().eintraege.map((e) => e.art), ["freigabe", "anruf", "lead", "radar"]);
});
await pruefe("Einstellungs-Speicher: Standard, Grenzen, Teilaenderung der Arten", () => {
  const store = new D.HeuteEinstellungenStore(mkdtempSync(join(tmpdir(), "heute-einst-")));
  assert.deepEqual(store.get(), STD);
  assert.equal("hoechstens" in store.set({ hoechstens: 2 }), false);
  const n = store.set({ arten: { radar: false }, startansicht: false });
  assert.deepEqual(n.arten, { ...STD.arten, radar: false });
  assert.equal(n.startansicht, false);
  assert.equal(store.set({ ansicht: "karten" }).ansicht, "karten");
  assert.equal(store.set({ an: true }).ansicht, "karten", "andere Aenderungen lassen die Ansicht stehen");
  assert.deepEqual([E.ansichtAusEingabe("liste"), E.ansichtAusEingabe("karten"), E.ansichtAusEingabe("kreis"), E.ansichtAusEingabe(null)], ["liste", "karten", null, null]);
});

console.log("Morgentext und Eingaben (H7)");
await pruefe("Morgentext: reiner Text mit Nummer, Zentrale-Hinweis und Entscheidung; leer ergibt nichts", async () => {
  const { d } = dienst([meldung({}), meldung({ companyId: "F2", companyName: "Zweite GmbH", headline: "Zweite GmbH sucht Vertrieb", kind: "job-posting" })], {
    kontakte: async (id) => (id === "F2" ? { firmenkontakt: { telefon: ["+49 30 200 0"] }, personen: [{ personId: "x", name: "Hans Chef", rolle: "Geschäftsführer" }] } : kontakte),
    entscheidungen: async () => (await entscheidungen()()).filter((x) => x.art === "radar"),
  });
  await d.abgleichen();
  const text = T.morgentext(d.liste());
  assert.match(text, /^Guten Morgen\. Heute sind 3 Dinge dran:/);
  assert.match(text, /1\. Erika Beispiel \(Vertriebsleiterin\), Musterwerk GmbH\nTel\. \+49 5221 100 12\nAnlass: /);
  assert.match(text, /Zentrale \+49 30 200 0, nach Hans Chef fragen/);
  assert.match(text, /3\. 2 heiße Radar-Treffer warten/);
  assert.ok(!/[*_#`]/.test(text), "kein Markdown");
  assert.equal(T.morgentext({ eintraege: [], wartend: 0, stand: null, startansicht: true }), null);
  // Die Liste in der App zeigt alle; aufs Handy gehen die wichtigsten fuenf, der Rest als Zahl.
  const viele = Array.from({ length: 8 }, (_, i) => ({ ...d.liste().eintraege[0], id: `v${i}` }));
  const lang = T.morgentext({ eintraege: viele, wartend: 8, stand: null, startansicht: true });
  assert.match(lang, /^Guten Morgen\. Heute sind 8 Dinge dran, die wichtigsten 5:/);
  assert.ok(/\n\n5\. /.test(lang) && !/\n\n6\. /.test(lang), "nur fuenf Eintraege im Text");
  assert.match(lang, /Die übrigen 3 stehen in der Heute-Liste in AVA\./);
});
await pruefe("Morgentext: einmal je Werktag im Zeitfenster, nicht am Wochenende, nicht ohne Wunsch", async () => {
  const gesendet = [];
  let e = { ...STD, telegram: { an: true, uhrzeit: "07:30" } };
  let bereit = true;
  const { d, zeit } = dienst([meldung({})], { einstellungen: () => e, morgentext: { bereit: () => bereit, senden: async (t) => { gesendet.push(t); } } });
  const um = (y, m, t, h, min) => new Date(y, m - 1, t, h, min, 0).getTime();
  zeit.jetzt = um(2026, 12, 3, 7, 10); // Donnerstag, zu frueh
  assert.equal(await d.morgentextPruefen(), "nichts");
  zeit.jetzt = um(2026, 12, 3, 7, 31);
  assert.equal(await d.morgentextPruefen(), "gesendet");
  assert.equal(await d.morgentextPruefen(), "nichts"); // schon erledigt fuer heute
  assert.equal(gesendet.length, 1);
  zeit.jetzt = um(2026, 12, 5, 8, 0); // Samstag
  assert.equal(await d.morgentextPruefen(), "nichts");
  zeit.jetzt = um(2026, 12, 7, 13, 0); // Montag, Fenster vorbei
  assert.equal(await d.morgentextPruefen(), "nichts");
  zeit.jetzt = um(2026, 12, 8, 8, 0); // Dienstag, Telegram nicht verbunden
  bereit = false;
  assert.equal(await d.morgentextPruefen(), "nichts");
  bereit = true;
  e = { ...STD, telegram: { an: false, uhrzeit: "07:30" } };
  assert.equal(await d.morgentextPruefen(), "nichts");
  assert.equal(gesendet.length, 1);
});
await pruefe("Morgentext: an einem Tag ohne Eintrag geht nichts raus", async () => {
  const gesendet = [];
  const { d, zeit } = dienst([], { einstellungen: () => ({ ...STD, telegram: { an: true, uhrzeit: "07:30" } }), morgentext: { bereit: () => true, senden: async (t) => { gesendet.push(t); } } });
  zeit.jetzt = new Date(2026, 11, 3, 8, 0, 0).getTime();
  assert.equal(await d.morgentextPruefen(), "leer");
  assert.equal(gesendet.length, 0);
});
await pruefe("Eingaben: nur bekannte Rueckmeldungen und lesbare Uhrzeiten", () => {
  assert.deepEqual(E.rueckmeldungAusEingabe({ art: "erledigt", ergebnis: "termin" }), { art: "erledigt", ergebnis: "termin" });
  assert.deepEqual(E.rueckmeldungAusEingabe({ art: "erledigt", ergebnis: "quatsch" }), { art: "erledigt" });
  assert.equal(E.rueckmeldungAusEingabe({ art: "spaeter", bis: "kein Datum" }), null);
  assert.equal(E.rueckmeldungAusEingabe({ art: "loeschen" }), null);
  assert.equal(E.uhrzeitMinuten("07:30"), 450);
  assert.equal(E.uhrzeitMinuten("25:00"), null);
  const store = new D.HeuteEinstellungenStore(mkdtempSync(join(tmpdir(), "heute-tg-")));
  assert.deepEqual(store.set({ telegram: { an: true, uhrzeit: "quatsch" } }).telegram, { an: true, uhrzeit: "07:30" });
  assert.equal(store.set({ telegram: { uhrzeit: "06:45" } }).telegram.uhrzeit, "06:45");
});

console.log("Ablaeufe rund um jetzt");
{
  const MIN = 60_000;
  const um = (min) => new Date(JETZT + min * MIN).toISOString();
  const def = (id, name, extra = {}) => ({ id, name, enabled: true, trigger: { kind: "schedule", at: "10:00" }, nodes: [
    { name: "Start", type: "trigger", parameters: {} },
    { name: "Lesen", type: "tool", parameters: {} },
    { name: "Warten", type: "wait", parameters: {} },
    { name: "Notiz", type: "note", parameters: {} },
    { name: "Mail", type: "tool", parameters: {} },
  ], ...extra });
  const lauf = (o) => ({ id: "ex1", workflowId: "w1", workflowName: "Tagesbericht", workflowVersion: 1, trigger: "schedule", dryRun: false, status: "running", startedAt: um(-5), nodeRuns: {}, ...o });
  const schritt = (status, min = -4) => [{ startedAt: um(min), status, inputItems: 1, outputItems: [1] }];
  const lage = (o) => L.ablaufLage({ definitionen: [def("w1", "Tagesbericht"), def("w2", "Wochenplan")], unterwegs: [], beendet: [], naechsterStart: () => null, jetzt: JETZT, ...o });

  await pruefe("anstehend: nur Starts in den naechsten 30 Minuten, der naechste zuerst", () => {
    const l = lage({ naechsterStart: (d) => (d.id === "w1" ? um(25) : um(45)) });
    assert.deepEqual(l.anstehend.map((a) => [a.name, a.um]), [["Tagesbericht", um(25)]]);
    const beide = lage({ naechsterStart: (d) => (d.id === "w1" ? um(25) : um(3)) });
    assert.deepEqual(beide.anstehend.map((a) => a.name), ["Wochenplan", "Tagesbericht"]);
  });
  await pruefe("anstehend: ein Workflow, der schon laeuft, steht nicht zugleich als faellig da", () => {
    const l = lage({ naechsterStart: () => um(5), unterwegs: [lauf({})] });
    assert.deepEqual(l.anstehend.map((a) => a.workflowId), ["w2"]);
  });
  await pruefe("laufend: Fortschritt zaehlt Arbeitsschritte ohne Start und Notiz", () => {
    const l = lage({ unterwegs: [lauf({ nodeRuns: { Start: schritt("success", -5), Lesen: schritt("success"), Warten: schritt("running", -3) } })] });
    const x = l.laufend[0];
    assert.equal(x.zustand, "laeuft");
    assert.equal(x.schritt, "Warten");
    assert.deepEqual([x.fertig, x.gesamt], [1, 3]);
  });
  await pruefe("laufend: wartender Lauf nennt Firmen fertig/offen, Freigabe ist ein eigener Zustand", () => {
    const w = lage({ unterwegs: [lauf({ status: "waiting", waiting: { node: "Warten", transactionId: "tx", stufen: [], weitergegeben: [], seit: um(-5), bis: um(600), fertig: 1, offen: 3 }, nodeRuns: { Start: schritt("success"), Lesen: schritt("success"), Warten: schritt("success") } })] }).laufend[0];
    assert.equal(w.zustand, "wartet");
    assert.deepEqual([w.schritt, w.firmenFertig, w.firmenOffen, w.fertig, w.gesamt], ["Warten", 1, 3, 1, 3]);
    const f = lage({ unterwegs: [lauf({ status: "paused", pausedAt: { node: "Mail", reason: "confirmation" }, nodeRuns: { Lesen: schritt("success"), Mail: schritt("paused") } })] }).laufend[0];
    assert.deepEqual([f.zustand, f.schritt], ["freigabe", "Mail"]);
  });
  await pruefe("laufend: hoechstens vier Zeilen, der Rest als Zahl; Probelaeufe zaehlen nicht", () => {
    const viele = Array.from({ length: 6 }, (_, i) => lauf({ id: `ex${i}`, startedAt: um(-i) }));
    const l = lage({ unterwegs: [...viele, lauf({ id: "probe", dryRun: true, trigger: "test" })] });
    assert.equal(l.laufend.length, 4);
    assert.equal(l.weitereLaufend, 2);
  });
  await pruefe("kuerzlich: nur die letzten 30 Minuten, je Workflow und Ergebnis eine Zeile, Fehler zuerst", () => {
    const l = lage({ beendet: [
      lauf({ id: "a", status: "success", finishedAt: um(-10) }),
      lauf({ id: "b", status: "success", finishedAt: um(-4) }),
      lauf({ id: "c", status: "success", finishedAt: um(-50) }),
      lauf({ id: "d", status: "cancelled", finishedAt: um(-2) }),
      lauf({ id: "e", workflowId: "w2", workflowName: "Wochenplan", status: "error", finishedAt: um(-20), error: "Node „Tagesmail senden“: Tagesgrenze für Mails erreicht (1 je Tag)." }),
      lauf({ id: "probe", status: "error", finishedAt: um(-1), dryRun: true, trigger: "test", error: "x" }),
    ] });
    assert.deepEqual(l.kuerzlich.map((k) => [k.name, k.ergebnis, k.anzahl, k.executionId]), [["Wochenplan", "fehler", 1, "e"], ["Tagesbericht", "erfolg", 2, "b"]]);
    assert.equal(l.kuerzlich[0].schritt, "Tagesmail senden");
    assert.equal(l.kuerzlich[0].text, "Tagesgrenze für Mails erreicht (1 je Tag).");
  });
  await pruefe("kuerzlich: erfolgreicher Lauf, der an einem Filter endete, sagt das dazu", () => {
    const gefiltert = lauf({ id: "g", status: "success", finishedAt: um(-3), nodeRuns: { Start: schritt("success"), Lesen: schritt("success"), Pruefen: [{ startedAt: um(-3), status: "success", inputItems: 2, outputItems: [0] }], Mail: [{ startedAt: um(-3), status: "success", inputItems: 0, outputItems: [0] }] } });
    const l = L.ablaufLage({ definitionen: [def("w1", "Tagesbericht", { nodes: [{ name: "Start", type: "trigger", parameters: {} }, { name: "Lesen", type: "tool", parameters: {} }, { name: "Pruefen", type: "filter", parameters: { condition: "{{ $json.anzahl > 0 }}" } }, { name: "Mail", type: "tool", parameters: {} }] })], unterwegs: [], beendet: [gefiltert], naechsterStart: () => null, jetzt: JETZT });
    assert.equal(l.kuerzlich[0].ergebnis, "erfolg");
    assert.equal(l.kuerzlich[0].text, "Schritt „Pruefen“ hat alle 2 Einträge aussortiert; die folgenden Schritte hatten nichts zu tun.");
    // Laeuft alles durch, bleibt der Text leer.
    const durch = lauf({ id: "d", status: "success", finishedAt: um(-3), nodeRuns: { Lesen: schritt("success"), Mail: schritt("success") } });
    assert.equal(L.ablaufLage({ definitionen: [def("w1", "Tagesbericht")], unterwegs: [], beendet: [durch], naechsterStart: () => null, jetzt: JETZT }).kuerzlich[0].text, null);
  });
  await pruefe("lesbarer Fehler: Schritt getrennt, technische Meldungen uebersetzt", () => {
    assert.deepEqual(L.lesbarerLaufFehler("Node „Sub“: Node „Firma lesen“: fetch failed"), { schritt: "Firma lesen", text: "Die Verbindung zum Dienst ist fehlgeschlagen. Beim nächsten Lauf versuche ich es erneut." });
    assert.equal(L.lesbarerLaufFehler("Node „Warten“: Warten-Node: kein Vorgang vorhanden").text, "Warten-Schritt: kein Vorgang vorhanden");
    assert.equal(L.lesbarerLaufFehler("HTTP 429 Too Many Requests").schritt, null);
    assert.match(L.lesbarerLaufFehler("HTTP 429 Too Many Requests").text, /zu vieler Anfragen/);
    assert.match(L.lesbarerLaufFehler(undefined).text, /ohne Fehlermeldung/);
  });
  await pruefe("Dienst: Ablaeufe folgen dem Schalter der Liste und der Organisation", () => {
    const voll = { anstehend: [{ workflowId: "w1", name: "Tagesbericht", um: um(5) }], laufend: [], kuerzlich: [], weitereLaufend: 0 };
    const mit = (extra) => new D.HeuteDienst({ dir: mkdtempSync(join(tmpdir(), "heute-abl-")), alerts: () => [], kontakte: async () => null, relevanz: async () => new Map(), angemeldet: () => true, geaendert: () => {}, ablaeufe: () => voll, ...extra });
    assert.equal(mit({}).ablaeufe().anstehend.length, 1);
    assert.equal(mit({ erlaubt: () => false }).ablaeufe().anstehend.length, 0);
    assert.equal(mit({ einstellungen: () => ({ ...D0.HEUTE_EINSTELLUNGEN_STANDARD, an: false, arten: {}, telegram: { an: false, uhrzeit: "07:30" }, startansicht: true }) }).ablaeufe().anstehend.length, 0);
    assert.equal(mit({ ablaeufe: () => { throw new Error("kaputt"); } }).ablaeufe().laufend.length, 0);
  });
}

console.log("Vorgemerkte Anrufe (Umsetzungskatalog B4, heute_vormerken)");
{
  const WF = { art: "workflow", workflowId: "wf_ggf", workflowName: "GGF-Akquise", executionId: "ex_1" };
  const zweiGf = [
    { companyId: "F1", companyName: "Musterwerk GmbH", personName: "Hans Chef", rolle: "Geschäftsführer", linkedin: "linkedin.com/in/chef", anlass: "Gesellschafter-Geschäftsführer, passt zum Profil" },
    { companyId: "F1", companyName: "Musterwerk GmbH", personId: "p1", personName: "Erika Beispiel", rolle: "Geschäftsführerin", anlass: "Gesellschafter-Geschäftsführerin, passt zum Profil" },
  ];
  const offeneVorgemerkte = (d) => d.liste().eintraege.filter((e) => e.signalArt === "vorgemerkt");

  await pruefe("zwei Personen derselben Firma: zwei eigene Eintraege der Art anruf", async () => {
    const { d } = dienst([]);
    const r = await d.vormerken(zweiGf, WF);
    assert.deepEqual(r.map((x) => x.status), ["angelegt", "angelegt"]);
    const l = offeneVorgemerkte(d);
    assert.equal(l.length, 2);
    assert.ok(l.every((e) => e.art === "anruf" && e.companyId === "F1"));
    assert.deepEqual(l.map((e) => e.person.name).sort(), ["Erika Beispiel", "Hans Chef"]);
  });
  await pruefe("Weg: mitgegebenes LinkedIn plus Zentrale aus den Firmendaten; Kontakt-ID liefert die Durchwahl", async () => {
    const { d } = dienst([]);
    await d.vormerken(zweiGf, WF);
    const [hans] = offeneVorgemerkte(d).filter((e) => e.person.name === "Hans Chef");
    assert.deepEqual(hans.kanal, { art: "zentrale", wert: "+49 5221 100 0" });
    assert.deepEqual(hans.weitereKanaele, [{ art: "linkedin", wert: "https://linkedin.com/in/chef" }]);
    const [erika] = offeneVorgemerkte(d).filter((e) => e.person.name === "Erika Beispiel");
    assert.deepEqual(erika.kanal, { art: "durchwahl", wert: "+49 5221 100 12" });
    assert.equal(erika.person.personId, "p1");
    assert.equal(erika.grund, "Gesellschafter-Geschäftsführerin, passt zum Profil");
    assert.equal(erika.einordnung, "Vorgemerkt vom Workflow „GGF-Akquise“.");
    assert.deepEqual(erika.quellen, [{ url: "/workflows/wf_ggf?lauf=ex_1", titel: "Workflow „GGF-Akquise“" }]);
    // Person ohne Kontakt und ohne mitgegebenen Weg: Zentrale, nach ihr fragen.
    await d.vormerken([{ companyId: "F1", personName: "Neu Hier", rolle: "Prokurist", anlass: "Neu im Register" }], WF);
    assert.equal(offeneVorgemerkte(d).find((e) => e.person.name === "Neu Hier").kanal.art, "zentrale");
  });
  // Befund Patrick 2026-12-17: Der GGF stand ohne LinkedIn auf der Liste, obwohl der Kontakt-Tab ein
  // Profil zeigte. Der Workflow gibt das Profil nicht mit (der Entscheider kannte es nicht); die Liste
  // muss es selbst in den Kontakten finden.
  const kontakteGgf = {
    firmenkontakt: { telefon: ["+49 5221 100 0"] },
    personen: [
      // Website-Eintrag ohne Profil, dazu derselbe Mann noch einmal aus der LinkedIn-Firmenseite.
      { personId: "w1", name: "Dr. Hans-Peter Müller", rolle: "Geschäftsführer", email: "hp.mueller@musterwerk.example", emailStatus: "bestätigt" },
      { personId: "l1", name: "Hans Peter Mueller", rolle: "CEO", linkedin: "https://www.linkedin.com/in/hpmueller" },
      { personId: "x1", name: "Erika Beispiel", rolle: "Vertriebsleiterin", telefon: "+49 5221 100 12" },
    ],
    // Beschaeftigung geschlossen: das Profil nennt die Betriebsfirma statt der Holding.
    ehemalige: [{ personId: "e1", name: "Petra Holding", rolle: "Geschäftsführerin", linkedin: "https://www.linkedin.com/in/petra-holding", telefon: "+49 170 1111111" }],
  };
  await pruefe("Befund Patrick: Profil aus dem doppelt angelegten Eintrag derselben Person (Bindestrich, Umlaut, Titel)", async () => {
    const { d } = dienst([], { kontakte: async () => kontakteGgf });
    await d.vormerken([{ companyId: "F1", personName: "Hans-Peter Müller", rolle: "Geschäftsführer", anlass: "GGF" }], WF);
    const [e] = offeneVorgemerkte(d);
    assert.equal(e.person.name, "Hans-Peter Müller");
    assert.equal(e.person.personId, "w1");
    assert.deepEqual(e.kanal, { art: "zentrale", wert: "+49 5221 100 0" });
    assert.deepEqual(e.weitereKanaele, [
      { art: "mail", wert: "hp.mueller@musterwerk.example" },
      { art: "linkedin", wert: "https://www.linkedin.com/in/hpmueller" },
    ]);
  });
  await pruefe("Befund Patrick: Profil auch, wenn die Beschaeftigung geschlossen ist; Nummer von dort nicht", async () => {
    const { d } = dienst([], { kontakte: async () => kontakteGgf });
    await d.vormerken([{ companyId: "F1", personName: "Petra Holding", rolle: "Geschäftsführerin", anlass: "GGF" }], WF);
    const [e] = offeneVorgemerkte(d);
    assert.deepEqual(e.kanal, { art: "zentrale", wert: "+49 5221 100 0" });
    assert.deepEqual(e.weitereKanaele, [{ art: "linkedin", wert: "https://www.linkedin.com/in/petra-holding" }]);
  });
  await pruefe("Name in Registerform „Nachname, Vorname“ und mit Klammerzusatz trifft den Kontakt", () => {
    for (const name of ["Müller, Hans-Peter", "Hans Peter Müller (he/him)"]) {
      const w = A.wegFuerVorgemerkt({ personId: null, name, rolle: null, kanaele: [] }, kontakteGgf);
      assert.ok(w.weitereKanaele.some((k) => k.art === "linkedin"), name);
    }
    // Andere Person gleichen Nachnamens bleibt fremd.
    const fremd = A.wegFuerVorgemerkt({ personId: null, name: "Anna Müller", rolle: null, kanaele: [] }, kontakteGgf);
    assert.ok(!fremd.weitereKanaele.some((k) => k.art === "linkedin"));
    assert.equal(fremd.kanal.art, "zentrale");
  });
  await pruefe("fehlen Wege, wird erst alle fuenf Minuten, dann bis zu stuendlich nachgesehen (PM-2026-0105)", async () => {
    const profil = { art: "linkedin", wert: "https://www.linkedin.com/in/karl-spaet" };
    let k = { firmenkontakt: { telefon: ["+49 5221 100 0"] }, personen: [{ personId: "w1", name: "Karl Spaet", rolle: "Geschäftsführer" }] };
    const { d, zeit } = dienst([], { kontakte: async () => k });
    await d.vormerken([{ companyId: "F1", personName: "Karl Spaet", rolle: "Geschäftsführer", anlass: "GGF" }], WF);
    assert.deepEqual(offeneVorgemerkte(d)[0].weitereKanaele, []);
    await d.fertig();
    k = { ...k, personen: [{ ...k.personen[0], linkedin: profil.wert }] };
    zeit.jetzt = JETZT + 4 * 60_000;
    assert.equal(d.nachsehenPruefen(), false, "nach vier Minuten noch nicht");
    zeit.jetzt = JETZT + 6 * 60_000;
    assert.equal(d.nachsehenPruefen(), true, "im Minutentakt von selbst");
    await d.fertig();
    assert.deepEqual(offeneVorgemerkte(d)[0].weitereKanaele, [profil]);
    // Weiter ohne Mail: nach vier Stunden im Abstand von 40 Minuten, am naechsten Tag stuendlich.
    zeit.jetzt = JETZT + 4 * 3_600_000;
    await d.abgleichen();
    zeit.jetzt += 30 * 60_000;
    assert.equal(d.nachsehenPruefen(), false);
    zeit.jetzt += 20 * 60_000;
    assert.equal(d.nachsehenPruefen(), true);
    await d.fertig();
    zeit.jetzt = JETZT + 3 * TAG;
    await d.abgleichen();
    zeit.jetzt += 59 * 60_000;
    assert.equal(d.nachsehenPruefen(), false);
    zeit.jetzt += 2 * 60_000;
    assert.equal(d.nachsehenPruefen(), true);
    await d.fertig();
  });
  await pruefe("geaenderte Kontakte einer Firma erscheinen sofort, auch bei vollstaendigen Eintraegen", async () => {
    let k = kontakteGgf;
    const { d, geaendert } = dienst([], { kontakte: async () => k });
    await d.vormerken([{ companyId: "F1", personName: "Hans-Peter Müller", anlass: "GGF" }], WF);
    const vorher = geaendert();
    k = { ...k, personen: [{ ...k.personen[0], telefon: "+49 5221 100 55" }, ...k.personen.slice(1)] };
    assert.equal(d.kontakteGeaendert("F2"), false);
    assert.equal(d.kontakteGeaendert("F1"), true);
    await d.fertig();
    assert.deepEqual(offeneVorgemerkte(d)[0].kanal, { art: "durchwahl", wert: "+49 5221 100 55" });
    assert.ok(geaendert() > vorher, "das Fenster erfaehrt davon");
  });
  // PM-2026-0105: Milko Konzelmann stand ohne jeden Weg auf der Karte, obwohl alles gespeichert war.
  await pruefe("alle gespeicherten Wege stehen auf der Karte; Firmenangaben und ungepruefte Mail sind als solche erkennbar", async () => {
    const k = {
      firmenkontakt: { telefon: ["07143 4080 0"], adressen: ["Musterweg 1, 74321 Musterstadt"] },
      personen: [{ personId: "m1", name: "Milko Muster", rolle: "Geschäftsführer", linkedin: "https://www.linkedin.com/in/milko-muster", email: "m.muster@firma.example", emailStatus: "ungeprüft", emailHerkunft: "abgeleitet (E-Mail-Muster), Prüfung beim Mail-Server nicht möglich" }],
    };
    const { d } = dienst([], { kontakte: async () => k });
    await d.vormerken([{ companyId: "F1", personId: "m1", personName: "Milko Muster", anlass: "GGF" }], WF);
    const [e] = offeneVorgemerkte(d);
    assert.deepEqual(e.kanal, { art: "zentrale", wert: "07143 4080 0" });
    assert.deepEqual(e.weitereKanaele, [
      { art: "linkedin", wert: "https://www.linkedin.com/in/milko-muster" },
      { art: "mail", wert: "m.muster@firma.example", pruefung: "ungeprüft", herkunft: "abgeleitet (E-Mail-Muster), Prüfung beim Mail-Server nicht möglich" },
    ]);
    assert.deepEqual(e.firma, { telefon: "07143 4080 0", anschrift: "Musterweg 1, 74321 Musterstadt", website: null });
    assert.equal(e.vielleicht, undefined);
    // Ohne Firmennummer empfiehlt die Karte das Profil, nie die ungepruefte Adresse; eine abgelehnte fehlt ganz.
    const ohneNummer = A.wegFuerVorgemerkt({ personId: "m1", name: null, rolle: null, kanaele: [] }, { ...k, firmenkontakt: {} });
    assert.equal(ohneNummer.kanal.art, "linkedin");
    const abgelehnt = A.wegFuerVorgemerkt({ personId: "m1", name: null, rolle: null, kanaele: [] }, { firmenkontakt: {}, personen: [{ ...k.personen[0], linkedin: "", emailStatus: "abgelehnt" }] });
    assert.equal(abgelehnt.kanal.art, "keiner");
    // Vom Workflow mitgegeben: dieselbe Adresse behaelt ihren Pruefstand.
    const mitgegeben = A.wegFuerVorgemerkt({ personId: "m1", name: null, rolle: null, kanaele: [{ art: "mail", wert: "M.Muster@firma.example" }] }, k);
    assert.equal(mitgegeben.weitereKanaele.find((x) => x.art === "mail").pruefung, "ungeprüft");
  });
  // PM-2026-0098: zweimal angelegt, einmal mit Initiale; ein weiterer Name ist nur vielleicht derselbe.
  await pruefe("Initiale und Zweitname sind dieselbe Person; „vielleicht“ wird genannt, nie zugeordnet", () => {
    const k = {
      firmenkontakt: {},
      personen: [
        { personId: "t1", name: "Till Muster", telefon: "+49 711 5" },
        { personId: "t2", name: "Till O. Muster", linkedin: "https://www.linkedin.com/in/till-muster" },
        { personId: "f1", name: "Florian Muster", linkedin: "https://www.linkedin.com/in/florian-muster" },
      ],
    };
    const till = A.wegFuerVorgemerkt({ personId: null, name: "Till Oliver Muster", rolle: null, kanaele: [] }, k);
    assert.deepEqual([till.kanal.art, till.weitereKanaele.map((x) => x.art)], ["durchwahl", ["linkedin"]]);
    assert.deepEqual(till.vielleicht, []);
    const florian = A.wegFuerVorgemerkt({ personId: null, name: "T. Florian Muster", rolle: null, kanaele: [] }, k);
    assert.equal(florian.kanal.art, "keiner");
    assert.deepEqual(florian.vielleicht, [{ personId: "f1", name: "Florian Muster" }]);
    // Namensvettern mit verschiedenen Profilen werden nicht vermischt.
    const zwei = { firmenkontakt: {}, personen: [{ personId: "a", name: "Jan Alt", linkedin: "https://www.linkedin.com/in/jan1" }, { personId: "b", name: "Jan Alt", linkedin: "https://www.linkedin.com/in/jan2", telefon: "+49 5 1" }] };
    assert.equal(A.wegFuerVorgemerkt({ personId: "a", name: "Jan Alt", rolle: null, kanaele: [] }, zwei).kanal.art, "linkedin");
    assert.equal(A.wegFuerVorgemerkt({ personId: null, name: "Jan Alt", rolle: null, kanaele: [] }, zwei).kanal.art, "keiner");
  });
  await pruefe("Abhaken einer Person laesst die andere stehen", async () => {
    const { d } = dienst([]);
    await d.vormerken(zweiGf, WF);
    const hans = offeneVorgemerkte(d).find((e) => e.person.name === "Hans Chef");
    d.rueckmeldung(hans.id, { art: "erledigt", ergebnis: "erreicht" });
    assert.deepEqual(offeneVorgemerkte(d).map((e) => e.person.name), ["Erika Beispiel"]);
  });
  await pruefe("erneuter Lauf legt keine Doppel an; Erledigtes kommt 90 Tage nicht wieder, danach schon", async () => {
    const { d, zeit } = dienst([]);
    await d.vormerken(zweiGf, WF);
    const zweiter = await d.vormerken(zweiGf, { ...WF, executionId: "ex_2" });
    assert.deepEqual(zweiter.map((x) => x.status), ["aufgefrischt", "aufgefrischt"]);
    assert.equal(offeneVorgemerkte(d).length, 2);
    assert.ok(offeneVorgemerkte(d).every((e) => e.quellen.some((q) => q.url.endsWith("ex_2"))), "Quelle zeigt auf den neuesten Lauf");
    const hans = offeneVorgemerkte(d).find((e) => e.person.name === "Hans Chef");
    d.rueckmeldung(hans.id, { art: "erledigt" });
    zeit.jetzt = JETZT + 10 * TAG;
    const dritter = await d.vormerken(zweiGf, { ...WF, executionId: "ex_3" });
    assert.equal(dritter[0].status, "uebersprungen");
    assert.match(dritter[0].grund, /schon erledigt/);
    assert.equal(dritter[1].status, "aufgefrischt");
    assert.equal(offeneVorgemerkte(d).length, 1);
    zeit.jetzt = JETZT + 91 * TAG;
    const vierter = await d.vormerken(zweiGf, { ...WF, executionId: "ex_4" });
    assert.equal(vierter[0].status, "wieder_offen");
    assert.equal(vierter[0].id, hans.id);
    assert.equal(offeneVorgemerkte(d).filter((e) => e.person.name === "Hans Chef").length, 1);
  });
  await pruefe("dieselbe Person aus einem anderen Workflow oder nur mit Kontakt-ID: aufgefrischt, kein Doppel", async () => {
    const { d } = dienst([]);
    await d.vormerken(zweiGf, WF);
    const r = await d.vormerken([{ companyId: "F1", personName: "Erika  Beispiel", anlass: "Anderer Workflow" }, { companyId: "F1", personId: "p1", anlass: "Nur mit Kontakt-ID" }], { ...WF, workflowId: "wf_anders", workflowName: "Anders" });
    assert.deepEqual(r.map((x) => x.status), ["aufgefrischt", "aufgefrischt"]);
    assert.equal(offeneVorgemerkte(d).length, 2);
    // Im selben Aufruf doppelt: auch kein Doppel.
    const { d: d2 } = dienst([]);
    const r2 = await d2.vormerken([zweiGf[0], zweiGf[0]], WF);
    assert.deepEqual(r2.map((x) => x.status), ["angelegt", "aufgefrischt"]);
    assert.equal(offeneVorgemerkte(d2).length, 1);
  });
  await pruefe("Rang: unter frischen Signalen, ueber Radar-Treffern", async () => {
    const { d } = dienst([meldung({ companyId: "F9", companyName: "Signal GmbH" })], {
      kontakte: async (id) => (id === "F9" ? { firmenkontakt: { telefon: ["+49 30 9 0"] }, personen: [] } : kontakte),
      entscheidungen: async () => (await entscheidungen()()).filter((x) => x.art === "radar" || x.art === "lead"),
    });
    await d.abgleichen();
    await d.vormerken([zweiGf[0]], WF);
    const l = d.liste().eintraege;
    assert.deepEqual(l.map((e) => (e.signalArt === "vorgemerkt" ? "vorgemerkt" : e.art)), ["anruf", "lead", "vorgemerkt", "radar"]);
    const rang = l.find((e) => e.signalArt === "vorgemerkt").rang;
    assert.ok(rang > 40 && rang < 50, `Rang ${rang}`);
  });
  await pruefe("Faelligkeit und Ablauf: erst ab faelligAb, unbearbeitet nach 14 Tagen weg, Spaeter verschiebt den Ablauf", async () => {
    const { d, zeit } = dienst([]);
    await d.vormerken([{ ...zweiGf[0], faelligAb: "2026-12-10" }], WF);
    assert.equal(offeneVorgemerkte(d).length, 0);
    zeit.jetzt = Date.parse("2026-12-09T23:59:00");
    assert.equal(offeneVorgemerkte(d).length, 0);
    zeit.jetzt = Date.parse("2026-12-10T00:00:00");
    assert.equal(offeneVorgemerkte(d).length, 1, "ab 0 Uhr des genannten Tages");
    // Faellig ab 10.12., 0 Uhr; 14 volle Tage spaeter (24.12., 0 Uhr) laeuft der Eintrag ab.
    zeit.jetzt = Date.parse("2026-12-23T23:30:00");
    assert.equal(offeneVorgemerkte(d).length, 1, "am 14. Tag abends noch da");
    zeit.jetzt = Date.parse("2026-12-24T00:30:00");
    assert.equal(offeneVorgemerkte(d).length, 0, "danach abgelaufen");
    // Kuerzerer Ablauf und Verschieben.
    const { d: d2, zeit: z2 } = dienst([]);
    const [r] = await d2.vormerken([{ ...zweiGf[0], ablaufTage: 2 }], WF);
    d2.rueckmeldung(r.id, { art: "spaeter", bis: new Date(JETZT + 5 * TAG).toISOString() });
    z2.jetzt = JETZT + 5 * TAG + 1000;
    assert.equal(offeneVorgemerkte(d2).length, 1, "nach Spaeter am gewaehlten Tag wieder da, obwohl der alte Ablauf vorbei ist");
    z2.jetzt = JETZT + 8 * TAG;
    assert.equal(offeneVorgemerkte(d2).length, 0);
  });
  await pruefe("uebersprungen: Firma nicht in Meine Firmen, Firma ruht, falsche Person; nichts angelegt", async () => {
    const { d } = dienst([], { kontakte: async (id) => (id === "WEG" ? "nicht_im_bestand" : kontakte) });
    const r = await d.vormerken([{ companyId: "WEG", personName: "A B", anlass: "x" }, { companyId: "F1", anlass: "" }, { companyId: "", anlass: "y" }], WF);
    assert.deepEqual(r.map((x) => x.status), ["uebersprungen", "uebersprungen", "uebersprungen"]);
    assert.match(r[0].grund, /nicht in „Meine Firmen“/);
    assert.match(r[1].grund, /Anlass fehlt/);
    assert.equal(offeneVorgemerkte(d).length, 0);
    // Falsche Person auf einem vorgemerkten Eintrag: er ist zu, und die Person kommt nicht wieder.
    await d.vormerken(zweiGf, WF);
    const hans = offeneVorgemerkte(d).find((e) => e.person.name === "Hans Chef");
    d.rueckmeldung(hans.id, { art: "passt_nicht", grund: "person" });
    await d.fertig();
    assert.deepEqual(offeneVorgemerkte(d).map((e) => e.person.name), ["Erika Beispiel"]);
    const wieder = await d.vormerken([{ ...zweiGf[0] }], { ...WF, workflowId: "wf_anders" });
    assert.match(wieder[0].grund, /falsche Person/);
    // Firma passt nicht: die Firma ruht, auch fuer neue Vormerkungen.
    d.rueckmeldung(offeneVorgemerkte(d)[0].id, { art: "passt_nicht", grund: "firma" });
    const ruht = await d.vormerken([{ companyId: "F1", personName: "Dritte Person", anlass: "z" }], WF);
    assert.match(ruht[0].grund, /ruht bis/);
  });
  await pruefe("Vorschau (Trockenlauf) speichert nichts und meldet trotzdem, was entstuende", async () => {
    const { d, geaendert } = dienst([]);
    const vorher = geaendert();
    const r = await d.vormerken(zweiGf, WF, { nurVorschau: true });
    assert.deepEqual(r.map((x) => x.status), ["angelegt", "angelegt"]);
    assert.equal(r[0].kanal.art, "zentrale");
    assert.equal(offeneVorgemerkte(d).length, 0);
    assert.equal(geaendert(), vorher);
    await d.vormerken(zweiGf, WF);
    const r2 = await d.vormerken(zweiGf, WF, { nurVorschau: true });
    assert.deepEqual(r2.map((x) => x.status), ["aufgefrischt", "aufgefrischt"]);
    assert.equal(offeneVorgemerkte(d)[0].quellen[0].url, "/workflows/wf_ggf?lauf=ex_1", "Vorschau aendert vorhandene Eintraege nicht");
  });
  await pruefe("Chat: erledigter Eintrag oeffnet auf ausdruecklichen Wunsch wieder; eigene Quelle ohne Lauf-Link", async () => {
    const { d } = dienst([]);
    const [r] = await d.vormerken([zweiGf[0]], { art: "chat" });
    assert.equal(offeneVorgemerkte(d)[0].einordnung, "Im Chat vorgemerkt.");
    assert.deepEqual(offeneVorgemerkte(d)[0].quellen, []);
    d.rueckmeldung(r.id, { art: "erledigt" });
    const [w] = await d.vormerken([zweiGf[0]], { art: "chat" });
    assert.equal(w.status, "wieder_offen");
    assert.equal(offeneVorgemerkte(d).length, 1);
  });
  await pruefe("Schalter „vorgemerkt“ blendet nur die vorgemerkten aus; ohne Schalter bleiben Anrufe aus Meldungen", async () => {
    let e = STD;
    const { d } = dienst([meldung({ companyId: "F9", companyName: "Signal GmbH" })], { einstellungen: () => e });
    await d.abgleichen();
    await d.vormerken([zweiGf[0]], WF);
    assert.equal(d.liste().eintraege.length, 2);
    e = { ...STD, arten: { ...STD.arten, vorgemerkt: false } };
    assert.deepEqual(d.liste().eintraege.map((x) => x.signalArt), ["contact-change"]);
    assert.equal(d.vorgemerktAusgeblendet(), true);
    e = { ...STD, arten: { ...STD.arten, anruf: false } };
    assert.deepEqual(d.liste().eintraege.map((x) => x.signalArt), ["vorgemerkt"]);
  });
  await pruefe("Werkzeug im Chat: fragt vorher, legt erst nach Ja an; leere Felder aus Ausdruecken zaehlen nicht", async () => {
    const H0 = await import("../src/main/agent/tools/heute.ts");
    const H = H0.default ?? H0;
    const { d } = dienst([]);
    const werkzeug = H.buildHeuteTools({ get: () => d, settings: () => null, erlaubt: () => true }).find((t) => t.name === "heute_vormerken");
    const fragen = [];
    const kontext = (antwort) => ({ signal: new AbortController().signal, log: () => {}, ui: { confirmAction: async (x) => { fragen.push(x); return antwort; } } });
    const args = werkzeug.parseArgs({ eintraege: [
      { companyId: "F1", companyName: "Musterwerk GmbH", personName: "Hans  Chef", rolle: "Geschäftsführer", linkedin: "", telefon: null, anlass: "Neu im Register" },
      { companyId: "F1", personName: ["Erika Beispiel"], email: "e@musterwerk.example", ablaufTage: "7", anlass: "Zweite Geschäftsführerin" },
    ] });
    assert.equal(args.eintraege[0].linkedin, undefined);
    assert.equal(args.eintraege[0].personName, "Hans Chef");
    assert.equal(args.eintraege[1].personName, "Erika Beispiel");
    assert.equal(args.eintraege[1].ablaufTage, 7);
    const nein = await werkzeug.run(args, kontext("nein"));
    assert.equal(nein.abgebrochen, true);
    assert.equal(offeneVorgemerkte(d).length, 0);
    assert.equal(fragen[0].kind, "additive");
    assert.match(fragen[0].prompt, /Auf die Heute-Liste setzen: 2 Anrufe, Hans Chef \(Musterwerk GmbH\)/);
    const ja = await werkzeug.run(args, kontext("ja"));
    assert.equal(ja.angelegt, 2);
    assert.equal(offeneVorgemerkte(d).length, 2);
    assert.ok(ja.eintraege.every((x) => x.id && x.statusText === "neu"));
    // Einzelner Eintrag direkt in den Feldern; ohne companyId/anlass ein klarer Fehler.
    const einzeln = await werkzeug.run(werkzeug.parseArgs({ companyId: "F1", personName: "Hans Chef", anlass: "Nochmal" }), kontext("ja"));
    assert.equal(einzeln.aufgefrischt, 1);
    assert.match((await werkzeug.run(werkzeug.parseArgs({ personName: "X Y" }), kontext("ja"))).error, /companyId und anlass/);
  });
  await pruefe("Speicher ueberlebt einen Neustart; Aufraeumen behaelt die 90-Tage-Sperre", async () => {
    const dir = mkdtempSync(join(tmpdir(), "heute-vormerken-"));
    const zeit = { jetzt: JETZT };
    const bau = () => new D.HeuteDienst({ dir, alerts: () => [], kontakte: async () => kontakte, relevanz: async () => new Map(), angemeldet: () => true, geaendert: () => undefined, jetzt: () => zeit.jetzt });
    const a = bau();
    const [r] = await a.vormerken([zweiGf[0]], WF);
    // Am Tag 50 erledigt; am Tag 130 ist der Eintrag aelter als die uebliche Aufbewahrung (120 Tage),
    // sperrt aber noch bis Tag 140.
    zeit.jetzt = JETZT + 50 * TAG;
    a.rueckmeldung(r.id, { art: "erledigt" });
    zeit.jetzt = JETZT + 130 * TAG;
    const b = bau();
    await b.abgleichen();
    const [r2] = await b.vormerken([zweiGf[0]], WF);
    assert.equal(r2.status, "uebersprungen");
    zeit.jetzt = JETZT + 141 * TAG;
    await b.abgleichen();
    const [r3] = await b.vormerken([zweiGf[0]], WF);
    assert.ok(r3.status === "angelegt" || r3.status === "wieder_offen", r3.status);
    assert.equal(b.liste().eintraege.filter((e) => e.signalArt === "vorgemerkt").length, 1);
  });
}

console.log("Wiedervorlage (PM-2026-0094)");
{
  const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")} ${d.getHours()}:${d.getMinutes()}`;
  await pruefe("Morgen, Naechste Woche und Nicht erreicht beginnen um 0 Uhr; Werktag ist Montag bis Freitag", () => {
    const am = (tag, std = 15) => new Date(2026, 11, tag, std, 20); // 28.12.2026 ist ein Montag
    assert.equal(iso(Z.morgenAb(am(28))), "2026-12-29 0:0");
    assert.equal(iso(Z.morgenAb(am(31, 23))), "2027-1-1 0:0".replace("-1-1", "-01-01"));
    assert.equal(iso(Z.naechsteWocheAb(am(28))), "2027-01-04 0:0", "am Montag der Montag danach");
    assert.equal(iso(Z.naechsteWocheAb(am(27))), "2026-12-28 0:0", "am Sonntag der naechste Tag");
    assert.equal(iso(Z.naechsterWerktagAb(am(17))), "2026-12-18 0:0", "Donnerstag → Freitag");
    for (const tag of [18, 19, 20]) assert.equal(iso(Z.naechsterWerktagAb(am(tag))), "2026-12-21 0:0", "Freitag bis Sonntag → Montag");
    assert.equal(Z.terminText(Z.morgenAb(am(28)), am(28)), "ab Di., 29.12., 0 Uhr");
    // Zeitumstellung: 0 Uhr bleibt 0 Uhr.
    assert.equal(iso(Z.morgenAb(new Date(2026, 9, 24, 12))), "2026-10-25 0:0");
    assert.equal(iso(Z.morgenAb(new Date(2026, 9, 25, 12))), "2026-10-26 0:0");
  });
  const WF = { art: "workflow", workflowId: "wf_1", workflowName: "Test", executionId: "ex_1" };
  const alle = (d) => d.liste().eintraege.filter((e) => e.signalArt === "vorgemerkt");
  await pruefe("Dienst: nicht erreicht am Freitag kommt Montag 0 Uhr wieder; eine Uhrzeit rastet auf den Tagesbeginn ein", async () => {
    const { d, zeit, geaendert } = dienst([]);
    zeit.jetzt = new Date(2026, 11, 18, 16, 0).getTime();
    const [r] = await d.vormerken([{ companyId: "F1", personName: "Hans Chef", anlass: "Test" }], WF);
    d.rueckmeldung(r.id, { art: "erledigt", ergebnis: "nicht_erreicht" });
    d.faelligPruefen();
    zeit.jetzt = new Date(2026, 11, 20, 23, 59).getTime();
    assert.equal(alle(d).length, 0);
    assert.equal(d.faelligPruefen(), false);
    const vorher = geaendert();
    zeit.jetzt = new Date(2026, 11, 21, 0, 0).getTime();
    assert.equal(alle(d).length, 1, "Montag 0 Uhr");
    assert.equal(d.faelligPruefen(), true, "das offene Fenster erfaehrt davon");
    assert.equal(geaendert(), vorher + 1);
    assert.equal(d.faelligPruefen(), false, "nur einmal");
    // Eine aeltere App schickt noch 9 Uhr.
    d.rueckmeldung(r.id, { art: "spaeter", bis: new Date(2026, 11, 22, 9, 0).toISOString() });
    assert.equal(alle(d).length, 0);
    zeit.jetzt = new Date(2026, 11, 22, 0, 0).getTime();
    assert.equal(alle(d).length, 1);
  });
}

console.log("Angaben zur Person (PM-2026-0090)");
{
  const WF = { art: "workflow", workflowId: "wf_1", workflowName: "Test", executionId: "ex_1" };
  const antwort = { personen: [
    { name: "Hans Chef", alter: 58, geschaeftsfuehrerSeit: { datum: "2010-05-01", mindestens: false, quelle: "Handelsregister" }, gesellschafterSeit: { datum: "2014-03-12", mindestens: true }, anteilProzent: 50, anteilGesamtProzent: 50 },
    { name: "Erika Beispiel", alter: null, geschaeftsfuehrerSeit: null, gesellschafterSeit: "kaputt", anteilMittelbarProzent: 33.333, anteilGesamtProzent: 33.333 },
    { name: "Ohne Angaben" },
  ] };
  await pruefe("neue und alte Gateway-Antwort: Unbekanntes und Unlesbares fehlt einzeln", () => {
    const p = P.angabenAusEntscheider(antwort);
    assert.deepEqual(p.map((x) => x.name), ["Hans Chef", "Erika Beispiel"]);
    const heute = new Date(2026, 11, 28);
    assert.deepEqual(PD.angabenTeile(p[0].angaben, heute).map((t) => t.text), ["58 Jahre", "Gesellschafter seit mindestens 12 Jahren", "Geschäftsführer seit 16 Jahren", "50 % beteiligt"]);
    assert.deepEqual(PD.angabenTeile(p[1].angaben, heute).map((t) => t.text), ["33,33 % mittelbar beteiligt"]);
    assert.deepEqual(P.angabenAusEntscheider({ personen: [{ name: "Hans Chef", anteilGesamtProzent: 50, anteilProzent: 50 }] })[0].angaben.alter, null);
    for (const x of [null, {}, { personen: "x" }, { personen: [null, 3] }]) assert.deepEqual(P.angabenAusEntscheider(x), []);
  });
  await pruefe("zwei Personen mit passendem Namen: lieber keine Angabe als die falsche", () => {
    const zwei = [{ name: "Hans Chef", angaben: { alter: 58 } }, { name: "Hans Chef", angaben: { alter: 28 } }];
    assert.equal(P.angabenFuer("Hans Chef", zwei), null);
    assert.equal(P.angabenFuer("Hans Chef", zwei.slice(0, 1)).alter, 58);
    assert.equal(P.angabenFuer("Karla Fremd", zwei), null);
  });
  await pruefe("am Eintrag: ein Abruf je Firma, erst nach 12 Stunden wieder; ein Fehler laesst die alten Angaben stehen", async () => {
    let abrufe = 0;
    let kaputt = false;
    const { d, zeit } = dienst([meldung({ headline: "Hans Chef ist neuer Geschäftsführer", bezug: { personen: [{ name: "Hans Chef", richtung: "neu" }] } }), meldung({})], { angaben: async () => { abrufe++; return kaputt ? null : P.angabenAusEntscheider(antwort); } });
    await d.abgleichen();
    const hans = () => d.liste().eintraege.find((e) => e.person?.name === "Hans Chef");
    assert.equal(hans().angaben.alter, 58);
    assert.equal(abrufe, 1);
    await d.abgleichen();
    assert.equal(abrufe, 1);
    kaputt = true;
    zeit.jetzt = JETZT + 13 * 3600_000;
    await d.vormerken([{ companyId: "F1", personName: "Hans Chef", anlass: "Test" }], WF);
    assert.equal(hans().angaben.alter, 58);
  });
  await pruefe("ohne Abruf (aeltere Verdrahtung) steht der Eintrag wie bisher da", async () => {
    const { d } = dienst([meldung({})]);
    await d.abgleichen();
    assert.equal(d.liste().eintraege.length, 1);
    assert.ok(!d.liste().eintraege[0].angaben);
  });
}

console.log("Verlauf und Festhalten (PM-2026-0097, PM-2026-0093)");
{
  const WF = { art: "workflow", workflowId: "wf_1", workflowName: "Test", executionId: "ex_1" };
  const namen = ["Hans Chef", "Erika Beispiel", "Lara Lehrling"];
  await pruefe("jede Uebergabe mit heutigem Stand, auch erledigt, verschoben und abgelaufen; ueberlebt einen Neustart", async () => {
    const { d, zeit } = dienst([]);
    const r = await d.vormerken(namen.map((personName) => ({ companyId: "F1", personName, anlass: "Test" })), WF);
    zeit.jetzt = JETZT + 3600_000;
    await d.vormerken([{ companyId: "F1", personName: namen[0], anlass: "Test" }], { ...WF, executionId: "ex_2" });
    d.rueckmeldung(r[0].id, { art: "erledigt", ergebnis: "erreicht" });
    d.rueckmeldung(r[1].id, { art: "spaeter", bis: new Date(JETZT + 5 * TAG).toISOString() });
    const v = d.verlauf(JETZT - TAG, JETZT + TAG);
    assert.deepEqual(v.zeilen.map((z) => [z.quelle.executionId, z.person, z.status, z.heute]).sort(), [
      ["ex_1", "Erika Beispiel", "angelegt", "spaeter"], ["ex_1", "Hans Chef", "angelegt", "erledigt"], ["ex_1", "Lara Lehrling", "angelegt", "offen"], ["ex_2", "Hans Chef", "aufgefrischt", "erledigt"],
    ]);
    assert.equal(v.zeilen[0].quelle.executionId, "ex_2", "neueste zuerst");
    zeit.jetzt = JETZT + 30 * TAG;
    assert.equal(d.verlauf(JETZT - TAG, JETZT + TAG).zeilen.find((z) => z.person === "Lara Lehrling").heute, "abgelaufen");
    assert.equal(d.verlauf(JETZT + 2 * TAG, JETZT + 3 * TAG).zeilen.length, 0, "nur der Zeitraum");
    const dir = mkdtempSync(join(tmpdir(), "heute-verlauf-"));
    const bau = () => new D.HeuteDienst({ dir, alerts: () => [], kontakte: async () => kontakte, relevanz: async () => new Map(), angemeldet: () => true, geaendert: () => undefined, jetzt: () => JETZT });
    await bau().vormerken([{ companyId: "F1", personName: "Hans Chef", anlass: "Test" }], WF);
    assert.equal(bau().verlauf(JETZT - TAG, JETZT + TAG).zeilen[0].person, "Hans Chef");
  });
  await pruefe("steht die Firma nicht mehr in der Liste, bleibt der vorgemerkte Eintrag mit Person, Wegen und Anlass; ein Meldungs-Anruf entfaellt", async () => {
    let antwort = kontakte;
    const { d, zeit } = dienst([meldung({})], { kontakte: async () => antwort });
    await d.abgleichen();
    await d.vormerken([{ companyId: "F1", personName: "Hans Chef", anlass: "GGF mit 50 %" }], WF);
    antwort = "nicht_im_bestand";
    zeit.jetzt = JETZT + 2 * 3600_000;
    await d.vormerken([{ companyId: "F1", personName: "Hans Chef", anlass: "GGF mit 50 %" }], WF);
    for (let i = 0; i < 3; i++) { zeit.jetzt += 2 * TAG; await d.abgleichen(); }
    const e = d.liste().eintraege.find((x) => x.signalArt === "vorgemerkt");
    assert.equal(e.person.name, "Hans Chef");
    assert.equal(e.grund, "GGF mit 50 %");
    assert.ok([e.kanal, ...e.weitereKanaele].some((k) => k.art === "linkedin"));
    assert.ok(!d.liste().eintraege.some((x) => x.signalArt !== "vorgemerkt"));
  });
  await pruefe("Import laeuft noch (PM-2026-0106): Lead kommt auf die Liste und bekommt seinen Weg, sobald die Kontakte da sind", async () => {
    let antwort = { firmenkontakt: {}, personen: [], ehemalige: [], nochKeine: true };
    const { d, zeit } = dienst([meldung({})], { kontakte: async () => antwort });
    const r = await d.vormerken([{ companyId: "F1", personName: "Hans Chef", anlass: "GGF" }], WF);
    assert.equal(r[0].status, "angelegt");
    await d.abgleichen();
    assert.equal(d.liste().eintraege.find((x) => x.signalArt === "vorgemerkt").person.name, "Hans Chef");
    assert.ok(d.liste().wartend >= 2, "auch die Meldung zur Firma bleibt");
    // Derselbe Workflow noch einmal: kein Doppel.
    assert.equal((await d.vormerken([{ companyId: "F1", personName: "Hans Chef", anlass: "GGF" }], WF))[0].status, "aufgefrischt");
    antwort = kontakte;
    zeit.jetzt = JETZT + 11 * 60_000;
    await d.abgleichen();
    const e = d.liste().eintraege.filter((x) => x.signalArt === "vorgemerkt");
    assert.equal(e.length, 1);
    assert.notEqual(e[0].kanal.art, "keiner");
  });
  await pruefe("festhalten sichert auch Anrufe aus Meldungen; ohne lesbare Kontakte sagt es nein", async () => {
    let antwort = kontakte;
    const { d, zeit } = dienst([meldung({})], { kontakte: async () => antwort });
    await d.abgleichen();
    assert.deepEqual([...(await d.festhalten(["F1", "F2"]))], [["F1", { eintraege: 1, gesichert: true }], ["F2", { eintraege: 0, gesichert: true }]]);
    antwort = "nicht_im_bestand";
    zeit.jetzt = JETZT + 2 * TAG;
    await d.abgleichen();
    assert.equal(d.liste().eintraege.length, 1);
    const { d: d2 } = dienst([], { kontakte: async () => null });
    await d2.vormerken([{ companyId: "F1", personName: "Hans Chef", anlass: "Test" }], WF);
    assert.equal((await d2.festhalten(["F1"])).get("F1").gesichert, false);
  });
}

console.log("Wisch-Ansicht: Zuruecknehmen, Tagesbilanz, Serie, Website");
{
  const schritte = (d) => d.liste().tag.schritte.map((x) => `${x.art}:${x.anzahl}`);
  await pruefe("jeder Schritt laesst sich zuruecknehmen: der Eintrag steht wieder da wie zuvor, samt Ruhe der Firma", async () => {
    for (const r of [
      { art: "erledigt", ergebnis: "termin" },
      { art: "erledigt", ergebnis: "nicht_erreicht" },
      { art: "spaeter", bis: new Date(JETZT + 3 * TAG).toISOString() },
      { art: "passt_nicht" },
      { art: "passt_nicht", grund: "firma" },
      { art: "passt_nicht", grund: "kontakt" },
      { art: "passt_nicht", grund: "anlass" },
    ]) {
      const { d } = dienst([meldung({})]);
      await d.abgleichen();
      const vorher = d.liste().eintraege;
      const l = d.rueckmeldung(vorher[0].id, r);
      assert.equal(l.eintraege.length, 0, JSON.stringify(r));
      assert.equal(l.tag.zurueck.name, "Erika Beispiel");
      assert.equal(l.tag.zurueck.id, vorher[0].id);
      const z = d.zuruecknehmen(l.tag.zurueck.schritt);
      assert.equal(z.zurueck, "Erika Beispiel");
      assert.deepEqual(z.liste.eintraege, vorher, JSON.stringify(r));
      assert.deepEqual(z.liste.tag, { schritte: [], zurueck: null, serie: 0 });
      // Derselbe Firmenanlass darf danach wieder vorgemerkt werden (keine Ruhe uebrig).
      assert.equal((await d.vormerken([{ companyId: "F1", personName: "Hans Chef", anlass: "Test" }], { art: "chat" }, { nurVorschau: true }))[0].status, "angelegt");
    }
  });
  await pruefe("falsche Person zuruecknehmen: dieselbe Person steht wieder da und ist nicht mehr ausgeschlossen", async () => {
    const { d } = dienst([meldung({})]);
    await d.abgleichen();
    const vorher = d.liste().eintraege[0];
    d.rueckmeldung(vorher.id, { art: "passt_nicht", grund: "person" });
    await d.fertig();
    assert.equal(d.liste().eintraege[0].person.name, "Otto Abgang", "die naechste Person");
    d.zuruecknehmen(d.liste().tag.zurueck.schritt);
    assert.equal(d.liste().eintraege[0].person.name, "Erika Beispiel");
    d.anstossen();
    await d.fertig();
    assert.equal(d.liste().eintraege[0].person.name, "Erika Beispiel");
  });
  await pruefe("Grund nachgereicht wirkt wie gleich genannt und bleibt ein Schritt; Zuruecknehmen holt die Karte zurueck", async () => {
    const { d, signale } = dienst([meldung({})]);
    await d.abgleichen();
    const e = d.liste().eintraege[0];
    d.rueckmeldung(e.id, { art: "passt_nicht" });
    assert.deepEqual(signale, []);
    d.rueckmeldung(e.id, { art: "passt_nicht", grund: "firma" });
    assert.deepEqual(signale, ["firma.heute.abgelehnt:F1"]);
    assert.deepEqual(schritte(d), ["passt_nicht:1"]);
    assert.equal((await d.vormerken([{ companyId: "F1", anlass: "Test" }], { art: "chat" }, { nurVorschau: true }))[0].status, "uebersprungen");
    d.zuruecknehmen(d.liste().tag.zurueck.schritt);
    assert.equal(d.liste().eintraege.length, 1);
    // Falsche Person nachgereicht: die naechste Person rueckt nach.
    d.rueckmeldung(e.id, { art: "passt_nicht" });
    d.rueckmeldung(e.id, { art: "passt_nicht", grund: "person" });
    await d.fertig();
    assert.equal(d.liste().eintraege[0].person.name, "Otto Abgang", "die naechste Person");
    assert.deepEqual(schritte(d), ["passt_nicht:1"]);
  });
  await pruefe("Entscheidung und alle Anrufe auf morgen lassen sich zuruecknehmen; nur der genannte letzte Schritt zaehlt", async () => {
    const { d, zeit } = dienst([meldung({}), meldung({ companyId: "F2", companyName: "Zweite GmbH" })], { entscheidungen: async () => [{ schluessel: "radar", art: "radar", titel: "3 Treffer", text: "", ziel: "/discovery", anzahl: 3, seit: vor(0) }] });
    await d.abgleichen();
    assert.equal(d.liste().eintraege.length, 3);
    const erster = d.rueckmeldung("radar", { art: "spaeter", bis: new Date(JETZT + TAG).toISOString() }).tag.zurueck;
    assert.equal(erster.name, "3 Treffer");
    const ids = d.liste().eintraege.map((x) => x.id);
    const s = d.anrufeSpaeter(ids, new Date(JETZT + TAG).toISOString());
    assert.equal(s.liste.tag.zurueck.name, "2 Anrufe");
    assert.deepEqual(schritte(d), ["spaeter:1", "spaeter:2"]);
    assert.equal(d.zuruecknehmen(erster.schritt).zurueck, null, "aelterer Schritt: nichts passiert");
    assert.equal(d.liste().eintraege.length, 0);
    assert.equal(d.zuruecknehmen().zurueck, "2 Anrufe");
    assert.equal(d.zuruecknehmen().zurueck, "3 Treffer");
    assert.equal(d.liste().eintraege.length, 3);
    // Am naechsten Tag gibt es nichts mehr zurueckzunehmen.
    d.rueckmeldung("radar", { art: "spaeter", bis: new Date(JETZT + 2 * TAG).toISOString() });
    zeit.jetzt = JETZT + TAG;
    assert.deepEqual([d.liste().tag.schritte, d.liste().tag.zurueck], [[], null]);
  });
  await pruefe("Serie: zaehlt Tage mit Bearbeitung; nur auf morgen legen, Wochenende und leere Tage zaehlen nicht, ein ausgelassener Tag beendet sie", async () => {
    // 2026-12-03 ist ein Donnerstag.
    let alerts = [];
    const { d, zeit } = dienst([], {});
    d.deps.alerts = () => alerts;
    const tag = async (n, was) => {
      zeit.jetzt = JETZT + n * TAG;
      if (was !== "leer") alerts = [...alerts, meldung({ companyId: `F${10 + n}`, createdAt: new Date(zeit.jetzt).toISOString() })];
      await d.abgleichen();
      if (was === "erledigt") for (const e of d.liste().eintraege) d.rueckmeldung(e.id, { art: "erledigt", ergebnis: "erreicht" });
      if (was === "morgen") for (const e of d.liste().eintraege) d.rueckmeldung(e.id, { art: "spaeter", bis: new Date(zeit.jetzt + TAG).toISOString() });
      return d.liste().tag.serie;
    };
    assert.equal(await tag(0, "erledigt"), 1);
    assert.equal(await tag(1, "erledigt"), 2);
    assert.equal(await tag(2, "offen"), 2, "Samstag mit offenem Eintrag");
    assert.equal(await tag(4, "offen"), 2, "heute ist noch nicht vorbei");
    assert.equal(await tag(4, "erledigt"), 3);
    assert.equal(await tag(5, "leer"), 3, "nichts offen");
    assert.equal(await tag(6, "erledigt"), 4);
    assert.equal(await tag(7, "morgen"), 4);
    assert.equal(await tag(8, "erledigt"), 1, "am Vortag nur verschoben");
    const z = d.liste().tag.zurueck;
    d.zuruecknehmen(z.schritt);
    assert.ok(d.liste().tag.serie <= 1);
  });
  await pruefe("Tagesbilanz und Zuruecknehmen ueberstehen einen Neustart", async () => {
    const dir = mkdtempSync(join(tmpdir(), "heute-karten-"));
    const bau = () => new D.HeuteDienst({ dir, alerts: () => [meldungFest], kontakte: async () => kontakte, relevanz: async () => new Map(), angemeldet: () => true, geaendert: () => undefined, jetzt: () => JETZT });
    const meldungFest = meldung({});
    const d = bau();
    await d.abgleichen();
    d.rueckmeldung(d.liste().eintraege[0].id, { art: "erledigt", ergebnis: "termin" });
    const neu = bau();
    assert.deepEqual(schritte(neu), ["termin:1"]);
    assert.equal(neu.liste().tag.serie, 1);
    neu.zuruecknehmen(neu.liste().tag.zurueck.schritt);
    assert.equal(neu.liste().eintraege.length, 1);
  });
  await pruefe("Website der Firma kommt auf die Karte; nur http und https, alte Eintraege werden einmal nachgezogen", async () => {
    assert.deepEqual(["https://www.muster.example", "muster.example/start", "http://muster.example", "javascript:alert(1)", "file:///etc/passwd", "muster", "", null].map(A.webAdresse), ["https://www.muster.example/", "https://muster.example/start", "http://muster.example/", null, null, null, null, null]);
    let gelesen = 0;
    const { d, zeit } = dienst([meldung({})], { kontakte: async () => { gelesen++; return { ...kontakte, website: "www.muster.example" }; } });
    await d.abgleichen();
    assert.equal(d.liste().eintraege[0].firma.website, "https://www.muster.example/");
    const alt = d.lade().eintraege[0];
    delete alt.firma.website;
    zeit.jetzt += 60_000;
    await d.abgleichen();
    assert.equal(d.liste().eintraege[0].firma.website, "https://www.muster.example/");
    await d.abgleichen();
    assert.equal(gelesen, 2);
  });
  await pruefe("Chat: letzten Schritt zuruecknehmen und Ansicht umstellen, je mit Bestaetigung", async () => {
    const { d } = dienst([meldung({})]);
    await d.abgleichen();
    const H = (await import("../src/main/agent/tools/heute.ts").then((m) => m.default ?? m));
    const store = new D.HeuteEinstellungenStore(mkdtempSync(join(tmpdir(), "heute-einst-")));
    const werkzeuge = H.buildHeuteTools({ get: () => d, settings: () => store, erlaubt: () => true });
    const ruf = (name, args, antwort = "ja") => werkzeuge.find((t) => t.name === name).run(args, { ui: { confirmAction: async () => antwort } });
    assert.ok((await ruf("heute_rueckmeldung", { art: "zuruecknehmen" })).error);
    await ruf("heute_rueckmeldung", { nummer: 1, art: "erledigt", ergebnis: "termin" });
    const l = await ruf("heute_liste", {});
    assert.deepEqual(l.heuteGeschafft, { bearbeitet: 1, termine: 1, aufSpaeter: 0, tageInFolge: 1 });
    assert.equal("tag" in l, false);
    assert.equal((await ruf("heute_rueckmeldung", { art: "zuruecknehmen" }, "nein")).abgebrochen, true);
    const z = await ruf("heute_rueckmeldung", { art: "zuruecknehmen" });
    assert.equal(z.text, "„Erika Beispiel“ steht wieder auf der Liste.");
    assert.equal(d.liste().eintraege.length, 1);
    assert.equal((await ruf("heute_einstellen", { ansicht: "karten" })).ansicht, "karten");
    assert.equal(store.get().ansicht, "karten");
  });
}

// Wisch-Ansicht (heute-karten/ablauf.ts und konfetti.ts, Zwilling in ava-app): reine Logik.
{
  const W = await import("../src/renderer/src/components/chat/heute-karten/ablauf.ts").then((m) => m.default ?? m);
  const K = await import("../src/renderer/src/components/chat/heute-karten/konfetti.ts").then((m) => m.default ?? m);
  const tag = (schritte = [], zurueck = null) => ({ schritte, zurueck, serie: 2 });
  const zug = (dx, dy = 0, ms = 400, um = false) => W.wertung({ dx, dy, ms, um });
  await pruefe("Wischen: Weg, Tempo, Tippen, hoch nur auf der Vorderseite", () => {
    assert.equal(zug(3, 2), "tipp");
    assert.equal(zug(96), "rechts");
    assert.equal(zug(-96), "links");
    assert.equal(zug(40), "zurueck");
    assert.equal(zug(40, 0, 50), "rechts");
    assert.equal(zug(10, -120), "hoch");
    assert.equal(zug(10, -120, 400, true), "zurueck");
    assert.equal(zug(0, 200), "zurueck");
  });
  await pruefe("Stapel: oben bleibt oben, Neues dahinter, Zurueckgeholtes nach vorn", () => {
    assert.deepEqual(W.stapelfolge(null, ["a", "b"], null), ["a", "b"]);
    assert.deepEqual(W.stapelfolge(["b", "a"], ["neu", "a", "b"], null), ["b", "a", "neu"]);
    assert.deepEqual(W.stapelfolge(["b", "c"], ["b", "c", "a"], "a"), ["a", "b", "c"]);
    assert.deepEqual(W.stapelfolge(["b"], ["b"], "weg"), ["b"]);
  });
  await pruefe("Tageszaehler: sofort gezaehlt, nachgereichter Grund zaehlt nicht doppelt", () => {
    const t1 = W.mitSchritt(tag(), "a", { art: "passt_nicht" });
    const t2 = W.mitSchritt(t1, "a", { art: "passt_nicht", grund: "firma" });
    const t3 = W.mitSchritt(W.mitSchritt(t2, "b", { art: "erledigt", ergebnis: "termin" }), "c", { art: "spaeter", bis: "2027-01-03" });
    assert.equal(t2.schritte.length, 1);
    assert.deepEqual(W.bilanz(t3), { erledigt: 1, termine: 1, wieder: 1, weg: 1, bearbeitet: 2 });
  });
  await pruefe("Balken: einer je Karte, ab 15 nach Art zusammengefasst", () => {
    const t = tag([{ id: "a", art: "termin", anzahl: 1 }, { id: "b", art: "nicht_erreicht", anzahl: 1 }]);
    assert.deepEqual(W.balken(t, 2).map((x) => x.art), ["termin", "spaeter", "jetzt", "offen"]);
    assert.deepEqual(W.balken(t, 20), [{ art: "termin", breite: 1 }, { art: "spaeter", breite: 1 }, { art: "offen", breite: 20 }]);
  });
  await pruefe("Wege: Durchwahl vor Zentrale, nur echte Webadressen werden Links", () => {
    const e = { id: "x", art: "anruf", companyId: "F1", companyName: "Musterwerk GmbH", person: null, grund: "", einordnung: "", signalAm: "", quellen: [], kanal: { art: "zentrale", wert: "+49 5221 1" }, weitereKanaele: [{ art: "durchwahl", wert: "+49 5221 12" }, { art: "linkedin", wert: "javascript:alert(1)" }], firma: { telefon: "+49 5221 1", anschrift: "Weg 1, 32049 Herford", website: "https://www.muster.example/a" } };
    assert.deepEqual(W.wege(e), { nummer: "+49 5221 12", zentrale: false, firmennummer: "+49 5221 1", mail: null, mailPruefung: null, linkedin: null, website: "https://www.muster.example/a" });
    assert.equal(W.telLink("+49 (5221) 12-3"), "tel:+495221123");
    assert.equal(W.hostAus("https://www.muster.example/a"), "muster.example");
    assert.equal(W.ortAus(e.firma.anschrift), "Herford");
    assert.equal(W.buchstaben("Nordwerk Anlagenbau GmbH"), "NA");
    assert.equal(W.zielName({ ...e, art: "freigabe" }), "Zur Freigabe");
    assert.equal(W.zielName({ ...e, art: "freigabe", ziel: "/strecken/1" }), "Zur Kontaktstrecke");
  });
  await pruefe("Konfetti: steigt und faellt zuegig, auch bei langsamen Bildern", () => {
    for (const dt of [1 / 120, 1 / 30]) {
      const s = { x: 0, y: 0, vx: 0, vy: -1000, kipp: 0, kippTempo: 9, dreh: 0, drehTempo: 3, widerstand: 1.6, gleiten: 20 };
      let scheitel = 0;
      let t = 0;
      while (s.y <= 0 && t < 5) { K.schritt(s, dt); scheitel = Math.min(scheitel, s.y); t += dt; }
      assert.ok(scheitel < -80 && scheitel > -500, `Scheitel ${scheitel}`);
      assert.ok(t > 0.6 && t < 2, `Dauer ${t}`);
    }
  });
}

console.log(fehler ? `\n${fehler} Fehler.` : "\nAlles gruen.");
process.exit(fehler ? 1 : 0);
