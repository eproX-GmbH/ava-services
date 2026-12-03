// Heute-Liste (docs/PLAN_DASHBOARD.md H1): Auswahl-Logik und Dienst mit erfundenen Daten.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import A0 from "../src/main/heute/auswahl.ts";
import D0 from "../src/main/heute/dienst.ts";
import B0 from "../src/main/heute/bezug.ts";
const A = A0.default ?? A0;
const D = D0.default ?? D0;
const B = B0.default ?? B0;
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
  const zeit = { jetzt: JETZT };
  const d = new D.HeuteDienst({
    dir: mkdtempSync(join(tmpdir(), "heute-test-")),
    alerts: () => alerts,
    kontakte: opt.kontakte ?? (async () => kontakte),
    relevanz: opt.relevanz ?? (async () => new Map()),
    angemeldet: () => true,
    geaendert: () => { geaendert++; },
    jetzt: () => zeit.jetzt,
  });
  return { d, zeit, geaendert: () => geaendert };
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
  assert.equal(B.bezugAusKandidat({ typ: "employer-changed", person: "X Y" }).personen[0].richtung, "weg");
  assert.equal(B.bezugAusKandidat({ typ: "thema-gefunden" }), null);
});

console.log("Dienst");
await pruefe("hoechstens fuenf, einer je Firma, nach Rang; Rest zaehlt als wartend", async () => {
  const alerts = [];
  for (let i = 0; i < 8; i++) alerts.push(meldung({ companyId: `F${i}`, companyName: `Firma ${i}`, createdAt: vor(i) }));
  alerts.push(meldung({ companyId: "F0", companyName: "Firma 0", kind: "job-posting", headline: "Firma 0 sucht Vertrieb", createdAt: vor(0) }));
  const { d } = dienst(alerts);
  await d.abgleichen();
  const l = d.liste();
  assert.equal(l.eintraege.length, 5);
  assert.equal(l.wartend, 8);
  assert.equal(new Set(l.eintraege.map((e) => e.companyId)).size, 5);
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
  alerts.push(meldung({ headline: "Zweiter Anlass", createdAt: new Date(zeit.jetzt).toISOString() }));
  await d.abgleichen();
  assert.equal(d.liste().eintraege.length, 1);
  d.rueckmeldung(d.liste().eintraege[0].id, { art: "passt_nicht", grund: "firma" });
  alerts.push(meldung({ headline: "Dritter Anlass", createdAt: new Date(zeit.jetzt + 1000).toISOString() }));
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

console.log(fehler ? `\n${fehler} Fehler.` : "\nAlles gruen.");
process.exit(fehler ? 1 : 0);
