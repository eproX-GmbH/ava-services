import assert from "node:assert/strict";
import C from "../src/main/agent/tools/companies.ts";
const { buildCompanyTools } = C;
const aufrufe = [];
const gateway = {
  request: async (path) => {
    aufrufe.push(path);
    if (path === "/v1/companies/X") return { companyId: "X", name: "Test GmbH", country: "DE", registerStatus: "ACTIVE" };
    if (path.endsWith("/profile")) return { branche: "IT" };
    if (path.endsWith("/publications")) return { items: [{ year: 2025, name: "JA 2025", employeeCount: 12, salesVolume: { value: 0, currency: "EURO" }, revenueVolume: { value: 90000, currency: "EURO" }, kennzahlen: { umsatz: { wert: 1500000, vorjahr: null }, jahresergebnis: { wert: 90000, vorjahr: null } }, stateOfAffairs: { topic: "GROWTH", bullets: ["Umsatz gestiegen"], kpis: [{ name: "EBIT", value: "100" }], guidance: ["x"], risksOpportunities: ["y"] } }] };
    if (path.endsWith("/contacts")) return { companyName: "Test GmbH", companyFacts: [], companyObservations: [], employments: [] };
    if (path.endsWith("/structured-content")) throw new Error("gateway 404: nicht da");
    return {};
  },
};
const tools = Object.fromEntries(buildCompanyTools({ gateway, getTenantCompanyIds: async () => [] }).map((t) => [t.name, t]));
const ctx = { signal: new AbortController().signal, log() {}, ui: {}, conversationId: "c" };
const nur = await tools.company_get.run({ companyId: "X" }, ctx);
assert.equal(nur.name, "Test GmbH"); assert.equal(nur.bereiche, undefined);
const r = await tools.company_get.run({ companyId: "X", bereiche: ["profil", "publikationen", "kontakte", "register", "profil"] }, ctx);
assert.equal(r.bereiche.profil.branche, "IT");
assert.equal(r.bereiche.publikationen.items[0].umsatz, "1.500.000 EUR", "kompakt: Betrag formatiert");
assert.equal(r.bereiche.publikationen.items[0].jahresergebnis, "90.000 EUR", "Jahresergebnis steht getrennt vom Umsatz");
assert.equal(r.bereiche.publikationen.items[0].guidance, undefined, "kompakt: keine Prognose");
assert.equal(r.bereiche.kontakte.anzahlPersonen, 0);
assert.match(r.bereiche.register.fehler, /404/, "Fehler je Bereich, nicht der ganze Aufruf");
assert.equal(aufrufe.filter((p) => p.endsWith("/profile")).length, 1, "doppelter Bereich nur einmal");
const voll = await tools.company_get.run({ companyId: "X", bereiche: ["publikationen"], ansicht: "voll" }, ctx);
assert.deepEqual(voll.bereiche.publikationen.items[0].stateOfAffairs.guidance, ["x"], "voll: Rohdaten");
assert.match(tools.company_get.preview(r), /\+ profil, publikationen, kontakte, register/);

// company_entscheider: ein Ergebnis je Person; 'ggf' filtert, ohne Unentscheidbares zu verschweigen.
{
  const personen = [
    { name: "Markus Hemmen", istOrgan: true, geschaeftsfuehrenderGesellschafter: true, linkedin: "https://www.linkedin.com/in/markus-hemmen" },
    { name: "Ingrid Meyering", istOrgan: true, geschaeftsfuehrenderGesellschafter: false, linkedin: null },
    { name: "Jonas Degenhardt", istOrgan: true, geschaeftsfuehrenderGesellschafter: null, linkedin: null },
    { name: "Tanja Plöger", istOrgan: false, geschaeftsfuehrenderGesellschafter: false, linkedin: null },
  ];
  const gw = { request: async (path) => { assert.equal(path, "/v1/companies/OSNABRUECK_HRB_16167/entscheider"); return { companyId: "OSNABRUECK_HRB_16167", stand: { register: "da", gesellschafterliste: "da", kontakte: "da" }, personen, hinweise: [] }; } };
  const t = Object.fromEntries(buildCompanyTools({ gateway: gw, getTenantCompanyIds: async () => [] }).map((x) => [x.name, x])).company_entscheider;
  assert.ok(t, "Werkzeug registriert");
  const alle = await t.run({ companyId: "OSNABRUECK_HRB_16167" }, ctx);
  assert.equal(alle.personen.length, 4);
  assert.equal(alle.nichtEntscheidbar, undefined);
  const ggf = await t.run({ companyId: "OSNABRUECK_HRB_16167", nur: "ggf" }, ctx);
  assert.deepEqual(ggf.personen.map((p) => p.name), ["Markus Hemmen"]);
  assert.equal(ggf.nichtEntscheidbar, 1, "wer nicht entscheidbar ist, wird gezaehlt statt verschwiegen");
  assert.equal(ggf.stand.kontakte, "da");
  const organe = await t.run({ companyId: "OSNABRUECK_HRB_16167", nur: "organe" }, ctx);
  assert.equal(organe.personen.length, 3);
  assert.equal(t.preview(ggf), "1 Person, 1 geschäftsführende Gesellschafter, 1 nicht entscheidbar");
}
console.log("company_get-Tests ok");
