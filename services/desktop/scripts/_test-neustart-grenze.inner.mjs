import assert from "node:assert/strict";
import R from "../src/main/producer-resume.ts";
const { resumeStuckStages, NeustartZaehler, istKurzwegVorgang } = R;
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
assert.deepEqual(retries, ["website", "companyContact", "companyEmail"], "im gewoehnlichen Import bleibt die Wiederaufnahme, wie sie war");
assert.equal(r.transactionsScanned, 1);
console.log("Neustart-Grenze-Tests ok");
