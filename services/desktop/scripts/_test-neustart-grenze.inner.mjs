import assert from "node:assert/strict";
import R from "../src/main/producer-resume.ts";
import G from "../src/main/gateway-token-ablehnung.ts";
const { resumeStuckStages: aufnehmen, NeustartZaehler, istKurzwegVorgang, zeigtArbeit, istRuhig, RUHIG_NACH_MS, ANLAUF_MS } = R;
/** Standard der Proben: Der Dienst ist nachweislich ruhig. */
const resumeStuckStages = (d) => aufnehmen({ producerRuhig: () => true, ...d });
const vor = (min) => new Date(Date.now() - min * 60_000).toISOString();
let cells = {};
const retries = [];
let vorgaenge = ["T1"];
const gelesen = [];
const gateway = {
  request: async (path, opts) => {
    if (path === "/v1/transactions") return { items: vorgaenge.map((id) => ({ id, createdAt: new Date().toISOString() })) };
    if (path.endsWith("/pipeline")) gelesen.push(decodeURIComponent(path.split("/")[3]));
    if (path.endsWith("/pipeline")) return { rows: [{ companyId: "C1", cells }] };
    if (path.endsWith("/retry")) { retries.push(opts.body.stage); return {}; }
    throw new Error(path);
  },
};
const still = { info() {}, warn() {}, debug() {} };
const z = new NeustartZaehler();
// lebt (Lebenszeichen vor 5 Min.) → nicht anfassen
cells = { structuredContent: { state: "in_progress", updatedAt: vor(5) } };
await resumeStuckStages({ gateway, neustartZaehler: z, logger: still });
assert.equal(retries.length, 0, "lebender Schritt bleibt unberuehrt");
// still seit 20 Min. → Neuanstoss, aber hoechstens zweimal
cells = { structuredContent: { state: "in_progress", updatedAt: vor(20) } };
for (let i = 0; i < 4; i++) await resumeStuckStages({ gateway, neustartZaehler: z, logger: still });
assert.equal(retries.length, 2, "hoechstens zwei automatische Neuanstoesse");
// B14: Kurzweg-Vorgaenge (nur Handelsregister) nimmt die Wiederaufnahme nicht auf. Dort stehen
// alle uebrigen Stufen als "wartet" da, ein Retry startete die volle Verarbeitung.
for (const id of ["gesellschafterlisten:u1:2026-12", "entscheider-kette:u1:2026-12", "verflechtungen:GUETERSLOH_HRB_4020:mxp8zt8r", "vorpruefung:ks_1:u1:2026-12", "register-kurzabruf:5f0c"]) assert.equal(istKurzwegVorgang(id), true, id);
for (const id of ["8ca105bb-9dac-48ae-8aad-4f8a6ab73f56", "T1", "resume:BIELEFELD_HRB_1"]) assert.equal(istKurzwegVorgang(id), false, id);
vorgaenge = ["gesellschafterlisten:u1:2026-12", "verflechtungen:GUETERSLOH_HRB_4020:mxp8zt8r", "T2"];
cells = { structuredContent: { state: "completed", updatedAt: vor(30) }, website: { state: "pending" }, companyContact: { state: "pending" }, companyEmail: { state: "pending" } };
retries.length = 0;
gelesen.length = 0;
const r = await resumeStuckStages({ gateway, neustartZaehler: new NeustartZaehler(), logger: still });
assert.deepEqual(gelesen, ["T2"], "nur der gewoehnliche Import wird ueberhaupt gelesen");
assert.deepEqual(retries, ["website"], "nur die Stufe, deren Vorgaenger fertig ist: Kontakte und E-Mail bekommen ihren Auftrag erst danach");
assert.equal(r.transactionsScanned, 1);

// PM-2026-0117: Import mit 30 Firmen. Der Dienst arbeitet Firma fuer Firma; wartende Schritte sind
// kein Fehler. Bis v0.1.1030 wurden sie nach 60 Sekunden alle neu angestossen, der Dienst neu gestartet.
vorgaenge = ["T3"];
const zeilen = Array.from({ length: 30 }, (_, i) => ({
  companyId: `F${i}`,
  cells: { structuredContent: { state: i < 5 ? "completed" : "pending", updatedAt: vor(20) }, website: { state: "pending", updatedAt: vor(20) } },
}));
const grosserImport = { request: async (path, opts) => (path === "/v1/transactions" ? { items: [{ id: "T3", createdAt: new Date().toISOString() }] } : path.endsWith("/pipeline") ? { rows: zeilen } : (retries.push(`${opts.body.stage}`), {})) };
const neu = [];
const lauf = (producerRuhig) => aufnehmen({ gateway: grosserImport, neustartZaehler: new NeustartZaehler(), logger: still, restartProducer: async (n) => void neu.push(n), producerRuhig });
retries.length = 0;
let e = await lauf(() => false);
assert.equal(retries.length, 0, "arbeitender Dienst: nichts doppelt anstossen");
assert.equal(neu.length, 0, "arbeitender Dienst: kein Neustart");
assert.equal(e.wartend, 30, "25 Register und 5 Websites stehen in der Reihe");
// Der Dienst ist ruhig, aber eine andere Firma derselben Stufe lebt: weiter warten.
zeilen[29].cells.structuredContent = { state: "in_progress", updatedAt: vor(4) };
e = await lauf((n) => n === "structured-content");
assert.equal(retries.length, 0, "Lebenszeichen einer Firma haelt die uebrigen in der Reihe");
// Niemand arbeitet mehr und ein Schritt steht seit 20 Minuten: Dienst neu starten, dann anstossen.
zeilen[29].cells.structuredContent = { state: "in_progress", updatedAt: vor(20) };
e = await lauf(() => true);
assert.deepEqual(neu, ["structured-content"], "verklemmter Dienst wird genau einmal neu gestartet");
assert.deepEqual([retries.filter((x) => x === "structuredContent").length, retries.filter((x) => x === "website").length], [25, 5]);

// Woran man Arbeit erkennt: Zeilen vom Start und von der Verbindung zaehlen nicht.
for (const leer of ["Application running at: http://127.0.0.1:52100/api-docs", "[AMQP] reconnected", "2026-12-31T05:57:21.001Z | info | Bound queue + listener for website compute", "[company-email compute] AMQP getrennt — neuer Versuch in 5 s", "  "]) assert.equal(zeigtArbeit(leer), false, leer);
for (const arbeit of ["[website compute] runId=T1:F1 received", "Switched to iframe index 2", "[AMQP] reconnected\n[walker] Sitemap: 41 URLs"]) assert.equal(zeigtArbeit(arbeit), true, arbeit);
const jetzt = 10_000_000_000;
assert.equal(istRuhig({ bereit: false, bereitSeit: null, letzteArbeit: null }, jetzt), false, "startender Dienst ist nicht ruhig");
assert.equal(istRuhig({ bereit: true, bereitSeit: jetzt - ANLAUF_MS + 1, letzteArbeit: null }, jetzt), false, "gerade gestartet");
assert.equal(istRuhig({ bereit: true, bereitSeit: jetzt - RUHIG_NACH_MS, letzteArbeit: null }, jetzt), true);
assert.equal(istRuhig({ bereit: true, bereitSeit: 1, letzteArbeit: jetzt - RUHIG_NACH_MS + 1 }, jetzt), false, "hat eben noch gearbeitet");

// Abgelehntes Gateway-Token: erst auffrischen, dann abwarten, erst danach diesen einen Dienst neu starten.
const { GatewayAblehnungen, ABWARTEN_MS, NEUSTART_ABSTAND_MS } = G;
const a = new GatewayAblehnungen();
const ja = { sicher: true, tokenDienst: true };
assert.equal(a.folge("website", ja, jetzt), "auffrischen");
assert.equal(a.folge("website", ja, jetzt + 1_000), "abwarten", "die Zeilen desselben Laufs");
assert.equal(a.folge("company-contact", ja, jetzt + 1_000), "auffrischen", "je Dienst getrennt");
assert.equal(a.folge("website", { sicher: false, tokenDienst: true }, jetzt + ABWARTEN_MS), "abwarten", "401 einer fremden Seite startet nichts neu");
assert.equal(a.folge("website", ja, jetzt + ABWARTEN_MS), "neustart");
assert.equal(a.folge("website", ja, jetzt + 2 * ABWARTEN_MS), "abwarten", "hoechstens alle 30 Minuten");
assert.equal(a.folge("website", ja, jetzt + ABWARTEN_MS + NEUSTART_ABSTAND_MS), "auffrischen", "neuer Anlauf beginnt wieder mit dem Auffrischen");
assert.equal(new GatewayAblehnungen().folge("website", { sicher: true, tokenDienst: false }, jetzt), "neustart", "ohne Token-Dienst hilft nur ein Neustart");
console.log("Neustart-Grenze-Tests ok");
