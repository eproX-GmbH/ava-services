// Rueckkanal: ein Profil, zwei Firmen (PM-2027-0127). Ohne Datenbank.
import assert from "node:assert/strict";
const { ordneEreignisZu, kontaktAusNutzlast } = await import("../src/lib/dienst-zuordnung.ts");
const alt = { personId: "p_eva", companyId: "ALT", companyName: "Alt Technik GmbH", isCurrent: true };
const neu = { personId: "p_eva2", companyId: "NEU", companyName: "Neu GmbH", isCurrent: true };
const lead = (companyId, companyName, mehr = {}) => ({ companyId, companyName, personId: null, personName: "Eva Berg", status: "aktiv", ...mehr });
const z = (firma, profil, leads, name = "Eva Berg") => ordneEreignisZu({ name, firma, profil, leads });

// Der gemeldete Fall: Profil nur bei Alt hinterlegt, Lead und Firmenangabe bei Neu.
assert.deepEqual(z("Neu GmbH", [alt], [lead("NEU", "Neu GmbH")]), { companyId: "NEU", personId: "p_eva" });
// Lead bei beiden Firmen: die genannte entscheidet.
assert.equal(z("Neu", [alt, neu], [lead("ALT", "Alt Technik GmbH"), lead("NEU", "Neu GmbH")]).companyId, "NEU");
assert.equal(z("Alt Technik", [alt, neu], [lead("ALT", "Alt Technik GmbH"), lead("NEU", "Neu GmbH")]).companyId, "ALT");
// Kein Lead: das Profil bei der genannten Firma, auch wenn es nicht vorn steht.
assert.deepEqual(z("Neu GmbH", [alt, neu], []), { companyId: "NEU", personId: "p_eva2" });
// Widerspruch ohne Lead: die Person bleibt, die Firma bleibt offen.
assert.deepEqual(z("Neu GmbH", [alt], []), { companyId: null, personId: "p_eva" });
assert.deepEqual(z("Ganz Andere AG", [alt, neu], []), { companyId: null, personId: null });
// LinkedIn nennt die Firma anders als das Register, aber genau dort laeuft ein Lead dieser Person.
assert.equal(z("Eva's Werkstatt", [alt], [lead("ALT", "Alt Technik GmbH")]).companyId, "ALT");
// Ein Namensvetter bei einer fremden Firma ist kein Beleg.
assert.equal(z("Ganz Andere AG", [], [lead("X", "Xaver AG")]).companyId, null);
// Ohne Firmenangabe: eine Firma ja, zwei aktuelle nein, eine aktuelle von zweien ja.
assert.equal(z(null, [alt], []).companyId, "ALT");
assert.equal(z(null, [alt, neu], []).companyId, null);
assert.equal(z(null, [alt, { ...neu, isCurrent: false }], []).companyId, "ALT");
assert.equal(z(null, [alt, neu], [lead("NEU", "Neu GmbH")]).companyId, "NEU");
// Firmennamen gerade nicht nachschlagbar: kein Widerspruch.
assert.equal(z("Neu GmbH", [{ ...alt, companyName: null }], []).companyId, "ALT");
// Laufender Lead vor beendetem; gleicher Name vor verwandtem.
assert.equal(z("Neu", [], [lead("NEU", "Neu GmbH", { status: "gestoppt" }), lead("NEU2", "Neu Holding GmbH")]).companyId, "NEU2");
assert.equal(z("Neu GmbH", [], [lead("NEU", "Neu GmbH"), lead("NEU2", "Neu Immobilien GmbH")]).companyId, "NEU");
// Verwandt benannte Firmen ohne eindeutige: offen.
assert.equal(z("Neu", [], [lead("A", "Neu Technik GmbH"), lead("B", "Neu Service GmbH")]).companyId, null);
// Nichts bekannt.
assert.deepEqual(z("Neu GmbH", [], []), { companyId: null, personId: null });

assert.deepEqual(kontaktAusNutzlast({ name: "AVA", workflowName: "W", leadData: { firstName: "Eva", lastName: "Berg", company: "Neu GmbH" } }), { name: "Eva Berg", firma: "Neu GmbH" });
assert.deepEqual(kontaktAusNutzlast({ data: { lead: { full_name: "Eva Berg", company_name: "Neu" } } }), { name: "Eva Berg", firma: "Neu" });
assert.deepEqual(kontaktAusNutzlast("x"), { name: null, firma: null });
console.log("Ereignis-Zuordnung ok");
