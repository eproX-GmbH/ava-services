// Wirkungsklasse „Versand“ (docs/PLAN_KONTAKTSTRECKE.md, E2): Standard wie bisher;
// mit abgeschaltetem Organisations-Schalter fragt jeder Versand einzeln, ohne
// dauerhafte Erlaubnis, ohne Modus, ohne „Immer erlauben“.
//   ../../node_modules/.bin/tsx scripts/test-versand.mts
import { mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const dir = mkdtempSync(join(tmpdir(), "ava-versand-"));
process.env.AVA_DATA_DIR = dir;
const load = async (p: string) => { const m: any = await import(p); return m.default && typeof m.default === "object" && Object.keys(m.default).length > 0 ? m.default : m; };
const { UiBridge } = await load("../src/main/agent/ui-bridge.ts");
const { dauerErlaubnis, IMMER_ERLAUBEN } = await load("../src/main/agent/dauer-erlaubnis.ts");
const versand = await load("../src/main/agent/versand.ts");
const orgPolicy = await load("../src/main/org-policy.ts");

let fails = 0;
const check = (ok: boolean, msg: string) => { if (!ok) fails++; console.log(`${ok ? "  ok" : "  FAIL"} ${msg}`); };

let gesehen: Array<{ value: string; label: string }> = [];
const fragen = { n: 0 };
const remoteAsk = { askChoice: async (_p: string, o: Array<{ value: string; label: string }>) => { fragen.n++; gesehen = o; return "ja"; }, askText: async () => "" };
const bruecke = (werkzeug: string | undefined, level = "none", mitKanal = true) => new UiBridge({ emit: () => {}, pending: new Map(), audit: () => {}, werkzeug }, "r1", "c1", true, mitKanal ? remoteAsk : null, level);
const sig = new AbortController().signal;
const frage = { kind: "additive", prompt: "Mail an a@b.de senden?", confirmValue: "ja", options: [{ value: "ja", label: "Senden" }, { value: "nein", label: "Abbrechen" }] };
const setze = (an: boolean) => { try { orgPolicy.applyOrgPolicy({ features: { "versand.selbststaendig": an } }); } catch { /* ohne Fenster */ } };

// --- Standard: wie bisher ---
setze(true);
check(versand.istVersandWerkzeug("mail_send") && !versand.istVersandWerkzeug("mail_entwurf_ablegen"), "Mail-Versand ist Versand, ein Entwurf nicht");
check(!versand.einzelfreigabePflicht() && !versand.versandStreng("mail_send"), "Standard: keine Pflicht zur Einzelfreigabe");
let n = fragen.n;
await bruecke("mail_send", "mutating").confirmAction(frage, sig);
check(fragen.n === n, "Standard: der Modus deckt den Versand wie bisher");

// --- Organisation verlangt Einzelfreigabe ---
setze(false);
check(versand.einzelfreigabePflicht() && versand.versandStreng("mail_send") && versand.versandStreng("mail_reply") && versand.versandStreng("mail_forward"), "Schalter aus: alle Mail-Werkzeuge streng");
check(!versand.versandStreng("mail_entwurf_ablegen") && !versand.versandStreng(undefined), "Entwürfe und Aufrufe ohne Werkzeug bleiben unberührt");
n = fragen.n;
await bruecke("mail_send", "mutating").confirmAction(frage, sig);
check(fragen.n === n + 1, "streng: der Modus ersetzt die Frage nicht");
check(!gesehen.some((o) => o.value === IMMER_ERLAUBEN), "streng: kein „Immer erlauben“ im Dialog");
dauerErlaubnis.erteilen("mail_send", { beispiel: "alt" });
n = fragen.n;
await bruecke("mail_send").confirmAction(frage, sig);
check(fragen.n === n + 1, "streng: eine früher erteilte dauerhafte Erlaubnis gilt nicht");
let fehler = "";
try { await bruecke("mail_send", "mutating", false).confirmAction(frage, sig); } catch (e) { fehler = e instanceof Error ? e.message : String(e); }
check(/eigene Freigabe/.test(fehler), "streng ohne Rückfrage-Kanal: Abbruch statt Versand");
n = fragen.n;
dauerErlaubnis.erteilen("mail_entwurf_ablegen", {});
await bruecke("mail_entwurf_ablegen").confirmAction(frage, sig);
check(fragen.n === n, "streng: andere Werkzeuge behalten ihre dauerhafte Erlaubnis");

// --- Werkzeug verlangt es selbst (z. B. Briefversand), unabhaengig von der Organisation ---
setze(true);
versand.versandWerkzeugMelden("dienst_test_brief_senden", { immerEinzeln: true });
check(versand.versandStreng("dienst_test_brief_senden") && !versand.versandStreng("mail_send"), "immerEinzeln gilt ohne Organisations-Vorgabe, Mail wieder wie bisher");
n = fragen.n;
await bruecke("dienst_test_brief_senden", "mutating").confirmAction(frage, sig);
check(fragen.n === n + 1, "immerEinzeln: fragt trotz Modus");
versand.versandWerkzeugVergessen("dienst_test_brief_senden");
versand.versandWerkzeugVergessen("mail_send");
check(!versand.istVersandWerkzeug("dienst_test_brief_senden") && versand.istVersandWerkzeug("mail_send"), "Abmelden entfernt nur gemeldete Werkzeuge, nie die Mail-Werkzeuge");

void writeFileSync;
if (fails > 0) { console.log(`\n${fails} Fehler`); process.exit(1); }
console.log("\nVersand ok");
