// Kontaktstrecke im Desktop (docs/PLAN_KONTAKTSTRECKE.md): Erklaerung in Alltagssprache,
// Sperr-Waechter um Ansprache-Werkzeuge, Chat-Werkzeuge gegen ein nachgestelltes Gateway.
//   ../../node_modules/.bin/tsx scripts/test-kontaktstrecke.mts
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

process.env.AVA_DATA_DIR = mkdtempSync(join(tmpdir(), "ava-strecke-"));
const load = async (p: string) => { const m: any = await import(p); return m.default && typeof m.default === "object" && Object.keys(m.default).length > 0 ? m.default : m; };
const { streckeErklaeren, leadKurz } = await load("../src/main/kontaktstrecke/erklaeren.ts");
const { SperrAbfrage, mitSperrWaechter } = await load("../src/main/kontaktstrecke/sperr-waechter.ts");
const { buildKontaktstreckeTools } = await load("../src/main/agent/tools/kontaktstrecke.ts");
const { UiBridge } = await load("../src/main/agent/ui-bridge.ts");
const { toolActionKind, isToolAllowedInWorkflows } = await load("../src/main/workflows/catalog.ts");
const { werkzeugTitel } = await load("../src/shared/werkzeug-titel.ts");

let fails = 0;
const check = (ok: boolean, msg: string) => { if (!ok) fails++; console.log(`${ok ? "  ok" : "  FAIL"} ${msg}`); };

const lang = {
  id: "ks_1", name: "Akquise", aktiv: true, tagesziel: 20, arbeitstage: [1, 2, 3, 4, 5], wirkungen: null, abwesenheitTage: null, scoring: { mindestScore: 50, dimensionen: [{ id: "w", name: "Wirtschaft", gewicht: 30, formel: "1" }] },
  kriterien: [{ id: "rf", feld: "firma.rechtsform", vergleich: "gleich", wert: "GmbH", muss: true, name: "GmbH, keine UG" }, { id: "b", feld: "person.beherrschend", vergleich: "gleich", wert: true, muss: false }],
  stufen: [
    { id: "opener", name: "Opener-Mail", kanal: "mail", ausfuehrung: "mensch", nach: null, warteTage: 0, braucht: ["email"], grundlagePflicht: true, optional: true },
    { id: "vernetzen", name: "Vernetzen", kanal: "linkedin", ausfuehrung: "mensch", nach: "opener", warteTage: 2, erledigtDurch: ["angefragt"] },
    { id: "nachricht", name: "Nachricht", kanal: "linkedin", ausfuehrung: "mensch", nach: "vernetzen", warteTage: 1, ausloeser: "angenommen", erledigtDurch: ["gesendet"] },
    { id: "brief", name: "Brief", kanal: "brief", ausfuehrung: "ava", nach: "opener", warteTage: 5 },
    { id: "anruf", name: "Anruf", kanal: "telefon", ausfuehrung: "mensch", nach: "brief", warteTage: 4 },
  ],
  createdBy: "ben", createdAt: "2026-12-12T10:00:00Z", updatedAt: "2026-12-12T10:00:00Z",
};

console.log("Erklärung");
const e = streckeErklaeren(lang);
check(/montags bis freitags/.test(e) && /bis zu 20 neue, geprüfte Leads/.test(e), "Arbeitstage und Tagesziel");
check(/1\. Opener-Mail \(E-Mail\), gleich nach der Aufnahme/.test(e), "erster Schritt beginnt mit der Aufnahme");
check(/4\. Brief \(Brief\), 5 Arbeitstage später nach „Opener-Mail“\. Ich bereite vor und führe aus, sobald du diese eine Fassung freigegeben hast/.test(e), "Brief: AVA führt nach Freigabe aus");
check(/3\. Nachricht \(LinkedIn\), einen Arbeitstag später nach „Kontaktanfrage angenommen“/.test(e), "Auslöser statt Vorgänger");
check(/laufen nebeneinander/.test(e) && /„Vernetzen“/.test(e) && /„Brief“/.test(e), "nebeneinander laufende Schritte werden genannt");
check(/Pflicht für jeden Lead: GmbH, keine UG/.test(e) && /Prüfliste/.test(e) && /Bevorzugt:/.test(e), "Pflicht und bevorzugt, Prüfliste");
check(/nur mit dokumentierter Kontaktgrundlage/.test(e) && /wird ausgelassen, wenn etwas davon fehlt/.test(e), "Kontaktgrundlage und optional");
{
  const v = streckeErklaeren({ ...lang, optionen: { annahmeHaeltAn: true }, stufen: [
    { id: "vernetzen", name: "Vernetzen", kanal: "linkedin", ausfuehrung: "mensch", nach: null, warteTage: 0, braucht: ["linkedin"], erledigtDurch: ["angefragt"], ohneAngabe: "warten" },
    { id: "brief", name: "Brief", kanal: "brief", ausfuehrung: "ava", nach: "vernetzen", warteTage: 7, warteArt: "kalendertage" },
  ] });
  check(/2\. Brief \(Brief\), 7 Kalendertage später nach „Vernetzen“/.test(v) && /am nächsten Arbeitstag dran/.test(v), "Frist in Kalendertagen wird so benannt");
  check(/fehlt eine Angabe, wartet der Lead hier; ich sehe jeden Arbeitstag nach/.test(v) && !/wird ausgelassen/.test(v), "Warten statt Auslassen wird erklärt");
  check(/Nimmt die Person deine Kontaktanfrage an, auch später noch, halte ich die offenen Schritte der anderen Kanäle/.test(v) && !/Nimmt die Person/.test(e) && !/Kalendertag/.test(e), "Annahme hält andere Kanäle an: erklärt, aber nur wenn eingeschaltet");
  check(leadKurz({ id: "kl_w", companyId: "DE_W", status: "aktiv", stand: { opener: { faelligAb: "2026-12-14", wartetSeit: "2026-12-14", geprueftAm: "2026-12-15", grund: "Kein LinkedIn-Profil bekannt." } } }, lang).stand[0] === "Opener-Mail: wartet seit 2026-12-14 auf eine Angabe (Kein LinkedIn-Profil bekannt.)", "Kurzfassung nennt, worauf gewartet wird");
}
check(/Widerspruch: Kontaktsperre für Firma und Person/.test(e) && /Termin vereinbart: der Lead ist abgeschlossen/.test(e), "Wirkungen der Antworten");
check(!/PLAN_|docs\//.test(e) && !/[a-z]ae[a-z]|[a-z]ue[a-z]r\b/.test(e.replace(/aktuell|Frage|neue|Steuer/gi, "")), "kein Verweis auf Plan-Dokumente, Umlaute ausgeschrieben");
const k = leadKurz({ id: "kl_1", streckeId: "ks_1", companyId: "DE_A", companyName: "A GmbH", personName: "Ada A", zustaendig: "ben", zustaendigName: "Ben", status: "aktiv", stand: { opener: { faelligAb: "2026-12-14", vorbereitetAm: "2026-12-14" }, brief: { faelligAb: "2026-12-21" } }, pruefung: [{ id: "x", feld: "person.rolleSeitJahre", name: "Jahre in der Rolle", muss: true, status: "unbekannt", geprueftAm: "2026-12-14", hinweis: "nicht lesbar" }], createdAt: "", updatedAt: "" }, lang);
check(k.stand[0] === "Opener-Mail: vorbereitet am 2026-12-14, wartet auf dich" && k.stand[1] === "Brief: fällig ab 2026-12-21" && k.offeneKriterien[0] === "Jahre in der Rolle: unbekannt (nicht lesbar)", "Kurzfassung eines Leads");

console.log("Sperr-Wächter");
const gesperrteAdressen = new Set(["gesperrt@firma.de"]);
let abfragen = 0;
let gatewayKaputt = false;
const sperrClient = { pruefe: async (f: any) => { abfragen++; if (gatewayKaputt) throw new Error("Server nicht erreichbar (ECONNRESET) — POST /v1/kontaktstrecke/sperren/pruefen"); const g = gesperrteAdressen.has(String(f.email ?? "").toLowerCase()) || f.companyId === "DE_GESPERRT"; return { gesperrt: g, sperren: g ? [{ id: "sp_1", art: "widerspruch", kanal: null, bis: null, grund: "will keine Werbung" }] : [], lead: null }; } };
const abfrage = new SperrAbfrage(() => sperrClient);
let gelaufen: any[] = [];
const einzel = { name: "mail_entwurf_ablegen", description: "", parameters: {}, parseArgs: (x: any) => x, run: async (a: any) => { gelaufen.push(a); return { ok: true }; } };
const sammel = { name: "mail_entwuerfe_ablegen", description: "", parameters: {}, parseArgs: (x: any) => x, run: async (a: any) => { gelaufen.push(a); return { ok: true, abgelegt: a.entwuerfe.length }; } };
const ziele = (a: any) => [...(a.an ?? []).map((email: string) => ({ email })), ...(a.companyId ? [{ companyId: a.companyId }] : [])];
const ctx: any = { signal: new AbortController().signal, log: () => {} };
const w1 = mitSperrWaechter(einzel, { kanal: "mail", ziele }, abfrage);
let r: any = await w1.run({ an: ["frei@firma.de"], betreff: "x", text: "y" }, ctx);
check(r.ok === true && gelaufen.length === 1, "freier Empfänger: Werkzeug läuft");
r = await w1.run({ an: ["Gesperrt@Firma.de"], betreff: "x", text: "y" }, ctx);
check(r.gesperrt === true && /Kontaktsperre für Gesperrt@Firma\.de \(Widerspruch\): will keine Werbung/.test(r.error) && gelaufen.length === 1, "gesperrter Empfänger: nichts wird abgelegt, Grund genannt");
r = await w1.run({ an: [], companyId: "DE_GESPERRT", betreff: "x", text: "y" }, ctx);
check(r.gesperrt === true && gelaufen.length === 1, "gesperrte Firma ohne Adresse: ebenfalls blockiert");
const vorher = abfragen;
await w1.run({ an: ["frei@firma.de"], betreff: "x", text: "y" }, ctx);
check(abfragen === vorher, "dieselbe Frage innerhalb einer Minute geht nicht erneut ans Gateway");
const w2 = mitSperrWaechter(sammel, { kanal: "mail", ziele: (a: any) => a.entwuerfe.flatMap(ziele), ohne: (a: any, g: any[]) => { const rest = a.entwuerfe.filter((x: any) => !ziele(x).some((z: any) => g.some((s) => s.email && s.email === z.email))); return rest.length ? { ...a, entwuerfe: rest } : null; } }, abfrage);
gelaufen = [];
r = await w2.run({ entwuerfe: [{ an: ["a@x.de"] }, { an: ["gesperrt@firma.de"] }, { an: ["b@x.de"] }] }, ctx);
check(r.abgelegt === 2 && gelaufen[0].entwuerfe.length === 2 && r.gesperrtAusgelassen.length === 1, "Sammel-Werkzeug: nur der gesperrte Eintrag fällt heraus, der Rest läuft");
r = await w2.run({ entwuerfe: [{ an: ["gesperrt@firma.de"] }] }, ctx);
check(r.gesperrt === true && gelaufen.length === 1, "Sammel-Werkzeug nur mit Gesperrtem: läuft gar nicht");
gatewayKaputt = true; abfrage.vergessen(); gelaufen = [];
r = await w1.run({ an: ["neu@firma.de"], betreff: "x", text: "y" }, ctx);
check(/ließen sich gerade nicht prüfen/.test(r.error) && gelaufen.length === 0, "Sperren nicht prüfbar: im Zweifel wird nichts vorbereitet");
gatewayKaputt = false;
r = await mitSperrWaechter(einzel, { kanal: "mail", ziele }, abfrage).run({ an: [], betreff: "x", text: "y" }, ctx);
check(r.ok === true, "ohne Empfänger und ohne Firma gibt es nichts zu prüfen");

console.log("Werkzeuge");
const aufrufe: Array<{ pfad: string; method: string; body?: any; query?: any }> = [];
const leadA = { id: "kl_a", streckeId: "ks_1", companyId: "DE_A", companyName: "A GmbH", personId: "p_a", personName: "Ada A", zustaendig: "ben", zustaendigName: "Ben", status: "aktiv", stand: { opener: { faelligAb: "2026-12-14" } }, pausiertBis: null, stoppGrund: null, pruefung: null, score: 70, interesse: null, kontaktgrundlage: null, aktivAb: "2026-12-14", createdAt: "", updatedAt: "" };
let zufuhrBody: any = null;
let zufuhrGrund = "aufgenommen";
const zufuhrAntwort = (body: any) => {
  zufuhrBody = body;
  const leer = zufuhrGrund !== "aufgenommen";
  return {
    aufgenommen: leer ? [] : [{ companyId: "DE_N1", name: "Nord GmbH", ort: "Bielefeld", leadId: "kl_n1" }, { companyId: "DE_N2", name: "Süd GmbH", ort: "Herford", leadId: "kl_n2" }],
    angesehen: leer ? 0 : 12, verworfen: leer ? {} : { "GmbH, keine UG": 7 }, schonLead: leer ? 0 : 1, gesperrt: 0, nichtAktiv: leer ? 0 : 2,
    erschoepft: zufuhrGrund === "erschoepft", grund: zufuhrGrund, inPruefung: leer ? 5 : 22, vorrat: zufuhrGrund === "vorrat_voll" ? 60 : 3, bedarf: leer ? 0 : 2, ziele: { inPruefung: 40, vorrat: 60 },
  };
};
const gateway: any = {
  request: async (pfad: string, o: any = {}) => {
    const method = o.method ?? "GET";
    aufrufe.push({ pfad, method, body: o.body, query: o.query });
    if (pfad === "/v1/kontaktstrecke/strecken" && method === "GET") return { items: [lang] };
    if (pfad === "/v1/kontaktstrecke/strecken" && method === "POST") return { ...lang, id: "ks_neu", name: o.body.name };
    if (pfad === "/v1/kontaktstrecke/leads" && method === "GET") return { items: [leadA], gesamt: 1 };
    if (pfad === "/v1/kontaktstrecke/strecken/ks_1/zufuhr") return zufuhrAntwort(o.body ?? {});
    if (pfad === "/v1/kontaktstrecke/faellig") return { heute: "2026-12-14", items: [{ lead: leadA, stufe: lang.stufen[0], zustand: "vorbereiten", faelligAb: "2026-12-14" }] };
    if (pfad === "/v1/kontaktstrecke/leads" && method === "POST") {
      if (o.body.companyId === "DE_FREMD") return { neu: false, lead: null, vorhanden: { id: "kl_f", status: "aktiv", zustaendig: "cleo", zustaendigName: "Cleo", streckeId: "ks_1", stoppGrund: null, pausiertBis: null }, gesperrt: [] };
      if (o.body.companyId === "DE_GESPERRT") return { neu: false, lead: null, vorhanden: null, gesperrt: [{ id: "sp_1", art: "widerspruch", grund: "will keine Werbung" }] };
      return { neu: true, lead: { ...leadA, id: `kl_${o.body.companyId}`, companyId: o.body.companyId, status: o.body.status }, vorhanden: null, gesperrt: [] };
    }
    if (pfad === "/v1/kontaktstrecke/leads/firma/DE_A") return { lead: leadA, vorhanden: null, aktivitaeten: [{ id: "ka_1", leadId: "kl_a", companyId: "DE_A", kanal: "mail", ereignis: "gesendet", zeitpunkt: "2026-12-14T09:00:00.000Z", erfasstVon: "mitglied", actorId: "ben", verfasser: "Ben" }], strecke: lang };
    if (pfad === "/v1/kontaktstrecke/leads/firma/DE_FREMD") return { lead: null, vorhanden: { id: "kl_f", status: "aktiv", zustaendig: "cleo", zustaendigName: "Cleo", streckeId: "ks_1" }, aktivitaeten: [], strecke: null };
    if (pfad === "/v1/kontaktstrecke/leads/kl_a/aktivitaeten") {
      if (o.body.klasse === "widerspruch") return { aktivitaet: { id: "ka_2" }, lead: { ...leadA, status: "gestoppt", stoppGrund: "Antwort: widerspruch" }, neu: true, fortschritt: { stufe: "opener", wirkung: "sperren", hinweis: null, gesperrt: true } };
      return { aktivitaet: { id: "ka_3" }, lead: { ...leadA, stand: { opener: { faelligAb: "2026-12-14", erledigtAm: "2026-12-14" } } }, neu: true, fortschritt: { stufe: "opener", wirkung: null, hinweis: null, gesperrt: false } };
    }
    if (pfad === "/v1/kontaktstrecke/sperren" && method === "POST") return { id: "sp_9", art: o.body.art, kanal: o.body.kanal ?? null, bis: o.body.bis ?? null, adresse: Boolean(o.body.email), actorId: "ben", createdAt: "2026-12-14T00:00:00Z" };
    if (pfad === "/v1/kontaktstrecke/kennzahlen") return { von: "2026-12-01", bis: "2026-12-14", alle: false, mitglieder: [{ actorId: "ben", name: "Ben", leads: { aktiv: 3, pruefliste: 1 }, aktivitaeten: { "mail.gesendet": 5, "telefon.ergebnis": 2 }, antworten: { interesse: 1 }, termine: 1 }] };
    throw new Error(`gateway 404: unbekannt ${method} ${pfad}`);
  },
};
let antwort = "ja";
let fragen: string[] = [];
const remoteAsk = { askChoice: async (p: string) => { fragen.push(p); return antwort; }, askText: async () => "" };
const tctx = (name: string): any => ({ signal: new AbortController().signal, log: () => {}, autonomousMode: true, ui: new UiBridge({ emit: () => {}, pending: new Map(), audit: () => {}, werkzeug: name }, "r1", "c1", true, remoteAsk, "none") });
let geleert = 0;
const tools: any[] = buildKontaktstreckeTools({ gateway, sperrenGeaendert: () => { geleert++; } });
const tool = (n: string) => tools.find((t) => t.name === n);
const lauf = async (n: string, a: any) => tool(n).run(tool(n).parseArgs(a), tctx(n));

check(tools.length === 25 && tools.every((t) => t.category === "strecke" && t.summary), "25 Werkzeuge, alle mit Kurzbeschreibung und Kategorie");
r = await lauf("strecken", {});
check(r.anzahl === 1 && r.strecken[0].meineLeads["in der Strecke"] === 1 && r.strecken[0].heuteFaellig["Opener-Mail"].vorbereiten === 1, "Überblick: Leads nach Stand und was heute fällig ist");
r = await lauf("strecke_faellig", { zustand: "vorbereiten" });
check(r.anzahl === 1 && r.items[0].zustand === "AVA bereitet vor" && r.items[0].stufe === "opener", "fällig: wer dran ist");

fragen = [];
r = await lauf("strecke_lead_aufnehmen", { streckeId: "ks_1", firmen: [{ companyId: "DE_NEU", companyName: "Neu GmbH" }, { companyId: "DE_FREMD", companyName: "Fremd GmbH" }, { companyId: "DE_GESPERRT" }] });
check(r.aufgenommen === 1 && r.schonLead[0].liegtBei === "Cleo" && r.gesperrt[0].sperre === "widerspruch", "aufnehmen: neu, schon Lead bei Kollegin, gesperrt werden getrennt gemeldet");
check(fragen.length === 1 && /3 Firmen in die Strecke „Akquise“ aufnehmen/.test(fragen[0]!), "eine Rückfrage für alle");
antwort = "nein";
r = await lauf("strecke_lead_aufnehmen", { streckeId: "ks_1", firmen: [{ companyId: "DE_X" }] });
check(r.userDeclined === true, "abgelehnt: nichts wird angelegt");
antwort = "ja";

aufrufe.length = 0;
r = await lauf("strecke_schritt_melden", { companyId: "DE_A", kanal: "mail", ereignis: "gesendet", erfasstVon: "mitglied", zeitpunkt: "2026-12-14 10:15" });
const meld = aufrufe.find((a) => a.pfad.endsWith("/aktivitaeten"))!;
check(r.festgehalten === true && meld.body.erfasstVon === "mitglied" && /^2026-12-14T/.test(meld.body.zeitpunkt) && r.stand[0].startsWith("Opener-Mail: erledigt am 2026-12-14"), "Schritt melden: Zeitpunkt als ISO, Stand fortgeschrieben");
r = await lauf("strecke_schritt_melden", { companyId: "DE_A", kanal: "mail", ereignis: "antwort", klasse: "widerspruch" });
check(/gesetzt \(Widerspruch\)/.test(String(r.kontaktsperre ?? "")) && r.wirkung === "sperren" && geleert === 1, "Widerspruch: Sperre gemeldet, Zwischenspeicher der Sperr-Abfrage geleert");
r = await lauf("strecke_schritt_melden", { companyId: "DE_FREMD", kanal: "mail", ereignis: "gesendet" });
check(/schon Lead von Cleo/.test(r.error), "fremder Lead: nichts festhalten, Besitzer nennen");
r = await lauf("strecke_lead", { companyId: "DE_A" });
check(r.verlauf.length === 1 && r.verlauf[0].kanal === "E-Mail" && r.verlauf[0].ereignis === "gesendet" && r.verlauf[0].von === "Ben", "Verlauf in Klartext");

r = await lauf("kontakt_sperren", { email: "max@firma.de", art: "pause" });
check(/Datum/.test(r.error), "Pause ohne Datum wird abgelehnt");
r = await lauf("kontakt_sperren", { email: "max@firma.de", art: "widerspruch", grund: "am Telefon gesagt" });
check(r.gesperrt === true && r.kanal === "alle Kanäle" && geleert === 2, "Sperre setzen");
r = await lauf("strecke_kennzahlen", {});
check(r.umfang === "nur deine Zahlen" && r.mitglieder[0].aktivitaeten["E-Mail: gesendet"] === 5 && r.mitglieder[0].aktivitaeten["Anruf: Gespräch"] === 2 && r.mitglieder[0].leads["braucht deine Prüfung"] === 1, "Kennzahlen in Klartext");
r = await lauf("strecke_einrichten", { name: "Kurz", stufen: [{ id: "mail", name: "Mail", kanal: "mail", ausfuehrung: "mensch", nach: null, warteTage: 0 }, { id: "anruf", name: "Anruf", kanal: "telefon", ausfuehrung: "mensch", nach: "mail", warteTage: 3 }] });
check(r.streckeId === "ks_neu" && typeof r.erklaerung === "string", "einrichten: legt an und erklärt");
let schemaFehler = "";
try { tool("strecke_einrichten").parseArgs({ name: "X", stufen: [{ id: "Mail Eins", name: "Mail", kanal: "mail", ausfuehrung: "mensch", nach: null, warteTage: 0 }] }); } catch (err) { schemaFehler = String(err); }
check(/Kleinbuchstaben/.test(schemaFehler), "Kurzname mit Großbuchstaben oder Leerzeichen wird abgelehnt");

console.log("Fassung freigeben");
const { DokumentAblage } = await load("../src/main/dokument/ablage.ts");
const { rolleMelden } = await load("../src/main/workflows/rollen.ts");
const dok = new DokumentAblage().ablegen({ pdf: Buffer.from("%PDF-1.4\n% Probe\n"), seiten: 1, titel: "Brief an Ada A", empfaenger: ["A GmbH"] });
const leadBrief = { ...leadA, id: "kl_b", companyId: "DE_B", companyName: "B GmbH", personName: "Berg, Bea", stand: { opener: { faelligAb: "2026-12-14", erledigtAm: "2026-12-14" }, brief: { faelligAb: "2026-12-21", vorbereitetAm: "2026-12-21" } } };
const gemeldet: any[] = [];
const gatewayBrief: any = {
  request: async (pfad: string, o: any = {}) => {
    if (pfad === "/v1/kontaktstrecke/leads/firma/DE_B") return { lead: leadBrief, vorhanden: null, strecke: lang, aktivitaeten: [{ id: "ka_e", leadId: "kl_b", companyId: "DE_B", kanal: "brief", ereignis: "entwurf", stufe: "brief", zeitpunkt: "2026-12-21T08:00:00.000Z", erfasstVon: "ava", actorId: "ben", daten: { dokumentId: dok.id } }] };
    // Wie in echt: Bei deutschen Firmen fuehren die Stammdaten keine Strasse und keine PLZ, nur das Registerblatt.
    if (pfad === "/v1/companies/DE_B") return { companyId: "DE_B", name: "B GmbH", location: "Detmold", country: "DE", legalForm: null, street: null, zipCode: null };
    if (pfad === "/v1/companies/DE_B/structured-content") return { companyId: "DE_B", name: "B GmbH", street: "Hauptstraße", houseNumber: "5", zipCode: "32756", city: "Detmold" };
    if (pfad === "/v1/kontaktstrecke/leads/kl_b/aktivitaeten") { gemeldet.push(o.body); return { aktivitaet: { id: "ka_x", zeitpunkt: "2026-12-21T09:00:00.000Z" }, lead: { ...leadBrief, stand: { ...leadBrief.stand, brief: { ...leadBrief.stand.brief, ...(o.body.ereignis === "uebergeben" ? { erledigtAm: "2026-12-21" } : {}) } } }, neu: true, fortschritt: { stufe: "brief", wirkung: null, hinweis: null, gesperrt: false } }; }
    throw new Error(`gateway 404: unbekannt ${pfad}`);
  },
};
let dienstAufrufe: any[] = [];
let dienstAntwort: any = { gesendet: true, bereitsVorhanden: false, vorgang: { id: "kv_1", zustand: "uebergeben", beleg: "V-77" } };
const briefWerkzeug: any = {
  name: "mcp_briefdienst_brief_versenden", category: "mcp:briefdienst", summary: "Brief versenden", description: "", parseArgs: (x: any) => x,
  parameters: { type: "object", properties: { datei: {}, company: {}, firstName: {}, lastName: {}, street: {}, zip: {}, city: {}, country: {}, vorgangsSchluessel: {}, leadId: {} }, required: ["datei", "street", "zip", "city", "vorgangsSchluessel"] },
  run: async (a: any) => { dienstAufrufe.push(a); return dienstAntwort; },
};
rolleMelden(briefWerkzeug.name, "brief_versenden");
let verbunden: any[] = [briefWerkzeug];
const toolsBrief: any[] = buildKontaktstreckeTools({ gateway: gatewayBrief, werkzeuge: () => verbunden });
const frei = toolsBrief.find((x) => x.name === "strecke_freigeben");
r = await frei.run(frei.parseArgs({ companyId: "DE_B" }), tctx("strecke_freigeben"));
const da = dienstAufrufe[0] ?? {};
check(r.versendet === true && r.vorgangskennung === "V-77" && da.datei === dok.id && da.company === "B GmbH" && da.street === "Hauptstraße 5" && da.zip === "32756" && da.city === "Detmold" && da.firstName === "Bea" && da.lastName === "Berg" && da.leadId === "kl_b", "Brief geht mit Dokument und Anschrift an den verbundenen Dienst");
check(da.vorgangsSchluessel === `kl_b:${dok.pruefsumme}`, "Schlüssel aus Lead und Prüfsumme der Fassung: derselbe Brief geht nie zweimal raus");
check(gemeldet.length === 2 && gemeldet[0].ereignis === "freigegeben" && gemeldet[0].beleg === dok.pruefsumme && gemeldet[0].erfasstVon === "mitglied" && gemeldet[1].ereignis === "uebergeben" && gemeldet[1].beleg === "V-77", "Freigabe und Übergabe werden festgehalten, mit Fassung und Vorgangskennung");
gemeldet.length = 0; dienstAufrufe = [];
dienstAntwort = { applied: false, userDeclined: true, message: "abgelehnt" };
r = await frei.run(frei.parseArgs({ companyId: "DE_B" }), tctx("strecke_freigeben"));
check(r.userDeclined === true && gemeldet.length === 0, "abgelehnt: nichts versendet, nichts festgehalten");
dienstAntwort = { gesendet: false, bereitsVorhanden: true, vorgang: { id: "kv_1", zustand: "uebergeben", beleg: "V-77" } };
r = await frei.run(frei.parseArgs({ companyId: "DE_B" }), tctx("strecke_freigeben"));
check(r.versendet === false && /nicht noch einmal versendet/.test(r.hinweis) && gemeldet.length === 2, "schon übergebene Fassung: kein zweiter Versand, Protokoll wird nachgezogen");
dienstAntwort = { gesendet: false, bereitsVorhanden: true, vorgang: { id: "kv_1", zustand: "freigegeben", beleg: null } }; gemeldet.length = 0;
r = await frei.run(frei.parseArgs({ companyId: "DE_B" }), tctx("strecke_freigeben"));
check(/offen/.test(r.error) && r.vorgangId === "kv_1" && gemeldet.length === 0, "früherer Versuch mit offenem Ausgang gilt nicht als übergeben");
// Ein Dienst, der statt eines PDFs einen dort angelegten Brief verschickt.
const vorlagenDienst: any = { ...briefWerkzeug, name: "mcp_versendio_brief_versenden", category: "mcp:versendio", parameters: { type: "object", properties: { briefId: {}, nachname: {}, vorname: {}, firma: {}, strasse: {}, plz: {}, ort: {}, vorgangsSchluessel: {}, leadId: {} }, required: ["briefId", "strasse", "plz", "ort", "vorgangsSchluessel"] } };
rolleMelden(vorlagenDienst.name, "brief_versenden");
verbunden = [vorlagenDienst]; dienstAufrufe = [];
r = await frei.run(frei.parseArgs({ companyId: "DE_B" }), tctx("strecke_freigeben"));
check(/dort angelegt/.test(r.error) && /dienstVorlageId/.test(r.error) && dienstAufrufe.length === 0, "Dienst ohne PDF-Annahme und keine Kennung: klare Meldung, nichts versendet");
dienstAntwort = { gesendet: true, bereitsVorhanden: false, ergebnis: { preisCent: 125 }, vorgang: { id: "kv_2", zustand: "uebergeben", beleg: "job_1" } };
const stufeBrief = lang.stufen.find((s: any) => s.id === "brief") as any;
stufeBrief.dienstVorlageId = "5a1f";
const standVorher = leadBrief.stand;
(leadBrief as any).stand = { opener: standVorher.opener, brief: { faelligAb: "2026-12-21" } };
r = await frei.run(frei.parseArgs({ companyId: "DE_B" }), tctx("strecke_freigeben"));
check(r.versendet === true && r.kosten === "1,25 €" && dienstAufrufe[0].briefId === "5a1f" && dienstAufrufe[0].nachname === "Berg" && !("datei" in dienstAufrufe[0]) && dienstAufrufe[0].vorgangsSchluessel === "kl_b:brief:5a1f", "Kennung an der Stufe: der angelegte Brief geht raus, auch ohne vorbereiteten Text");
check(gemeldet.length === 2 && gemeldet[1].daten.vorlageId === "5a1f" && !("dokumentId" in gemeldet[1].daten), "festgehalten ist, welcher Brief rausging");
delete stufeBrief.dienstVorlageId; (leadBrief as any).stand = standVorher;
verbunden = []; gemeldet.length = 0;
r = await frei.run(frei.parseArgs({ companyId: "DE_B" }), tctx("strecke_freigeben"));
check(/kein Dienst verbunden/.test(r.error) && r.dokumentId === dok.id && gemeldet.length === 0, "ohne Briefdienst: klare Meldung, nichts festgehalten");
r = await frei.run(frei.parseArgs({ companyId: "DE_B", stufe: "opener" }), tctx("strecke_freigeben"));
check(/führst du selbst aus/.test(r.error), "Schritt des Menschen lässt sich nicht „freigeben“");

console.log("Anschrift für den Brief");
{
  // Formen wie im Betrieb: Antwort je Quelle, null = 404, Text = Fehler beim Abruf.
  const NF = "gateway 404: not_found Nicht gefunden: Die Firma ist nicht in deinem Pool oder die ID stimmt nicht.";
  const lauf1 = async (companyId: string, stamm: any, blatt: any, optional = false) => {
    const strecke1 = { ...lang, stufen: lang.stufen.map((x: any) => (x.id === "brief" ? { ...x, optional } : x)) };
    const lead1 = { ...leadA, id: "kl_an", companyId, companyName: "Name aus dem Lead", personName: "Dr. Bea Berg", stand: { opener: { faelligAb: "2026-12-14", erledigtAm: "2026-12-14" }, brief: { faelligAb: "2026-12-21" } } };
    const pfade: string[] = []; const geschrieben: any[] = []; const versand: any[] = [];
    const aus = (x: any) => { if (x === null) throw new Error(NF); if (typeof x === "string") throw new Error(x); return x; };
    const gw: any = {
      request: async (pfad: string, o: any = {}) => {
        if (pfad.startsWith("/v1/companies/")) pfade.push(pfad);
        if (pfad === `/v1/kontaktstrecke/leads/firma/${companyId}`) return { lead: lead1, vorhanden: null, strecke: strecke1, aktivitaeten: [] };
        if (pfad === "/v1/kontaktstrecke/sperren/pruefen") return { gesperrt: false, sperren: [], lead: null };
        if (pfad === `/v1/companies/${companyId}`) return aus(stamm);
        if (pfad === `/v1/companies/${companyId}/structured-content`) return aus(blatt);
        if ((o.method ?? "GET") !== "GET") { geschrieben.push({ pfad, ...o.body }); return { aktivitaet: { id: "ka_y", zeitpunkt: "2026-12-21T09:00:00.000Z" }, lead: lead1, neu: true, fortschritt: { stufe: "brief", wirkung: null, hinweis: null, gesperrt: false } }; }
        throw new Error(`gateway 404: unbekannt ${pfad}`);
      },
    };
    const dienst = { ...vorlagenDienst, run: async (x: any) => { versand.push(x); return { gesendet: true, bereitsVorhanden: false, vorgang: { id: "kv_9", zustand: "uebergeben", beleg: "job_9" } }; }, parameters: { ...vorlagenDienst.parameters, properties: { ...vorlagenDienst.parameters.properties, land: {} } } };
    const t: any[] = buildKontaktstreckeTools({ gateway: gw, werkzeuge: () => [dienst] });
    const rufe1 = (name: string, a: any) => { const w = t.find((x) => x.name === name); return w.run(w.parseArgs(a), tctx(name)); };
    const begonnen: any = await rufe1("strecke_stufe_beginnen", { companyId, stufe: "brief" });
    const beimBeginnen = geschrieben.splice(0);
    const frei1: any = await rufe1("strecke_freigeben", { companyId, stufe: "brief", vorlageId: "v1" });
    return { begonnen, beimBeginnen, frei: frei1, beimFreigeben: geschrieben, versand, pfade };
  };
  const deStamm = { companyId: "DE_X", name: "Alter Name GmbH", location: "Lemgo", country: "DE", street: null, zipCode: null };
  const deBlatt = { companyId: "DE_X", name: "Neuer Name GmbH", street: "Lagesche Straße", houseNumber: "15", zipCode: "32657", city: "Bad Salzuflen" };

  let x = await lauf1("DE_X", deStamm, deBlatt);
  check(x.begonnen.weiter === true && JSON.stringify(x.begonnen.anschrift) === JSON.stringify(["Neuer Name GmbH", "Dr. Bea Berg", "Lagesche Straße 15", "32657 Bad Salzuflen"]) && x.beimBeginnen.length === 0, "deutsche Firma: Anschrift samt Ort und Name aus dem Registerblatt, Stufe wird nicht ausgelassen");
  const v = x.versand[0] ?? {};
  check(x.frei.versendet === true && v.firma === "Neuer Name GmbH" && v.strasse === "Lagesche Straße 15" && v.plz === "32657" && v.ort === "Bad Salzuflen" && v.land === "DE" && v.vorname === "Bea" && v.nachname === "Berg", "dieselbe Anschrift geht an den Briefdienst");

  x = await lauf1("CH_CHE1", { name: "Alpen AG", location: "Zürich", country: "CH", street: "Bahnhofstrasse 1", zipCode: "8001" }, "darf nicht gelesen werden");
  check(JSON.stringify(x.begonnen.anschrift) === JSON.stringify(["Alpen AG", "Dr. Bea Berg", "Bahnhofstrasse 1", "8001 Zürich"]) && x.versand[0]?.land === "CH" && !x.pfade.some((q) => q.endsWith("/structured-content")), "vollständige Stammdaten (Schweiz): gelten weiter, das Registerblatt wird nicht gebraucht");
  x = await lauf1("UK_02605313", { name: "SAMPLE LIMITED", location: "England", country: "UK", street: "1 Finway Road, Hemel Hempstead, Hertfordshire", zipCode: "HP2 7PT" }, null);
  check(JSON.stringify(x.begonnen.anschrift) === JSON.stringify(["SAMPLE LIMITED", "Dr. Bea Berg", "1 Finway Road", "Hemel Hempstead", "HP2 7PT"]) && x.versand[0]?.ort === "Hemel Hempstead", "britische Firma: „England“ ist kein Ort");

  x = await lauf1("DE_X", deStamm, { ...deBlatt, houseNumber: "" });
  check(x.begonnen.anschrift?.[2] === "Lagesche Straße", "Straße ohne Hausnummer reicht");
  x = await lauf1("DE_X", { ...deStamm, street: "Alte Straße 1" }, { ...deBlatt, street: "" });
  check(x.begonnen.weiter === false && x.begonnen.pruefliste === true && /vollständige Anschrift/.test(x.begonnen.grund) && /vollständige Anschrift/.test(x.frei.error) && x.versand.length === 0, "keine Quelle für sich vollständig: nichts zusammengewürfelt, Lead in der Prüfliste, kein Versand");
  x = await lauf1("DE_X", deStamm, null, true);
  check(x.begonnen.ausgelassen === true && x.beimBeginnen[0]?.ereignis === "uebersprungen" && x.versand.length === 0, "kein Registerblatt, Stufe optional: wird ausgelassen");
  for (const [was, stamm, blatt] of [["Registerblatt", deStamm, "gateway 502: bad gateway"], ["Stammdaten", "Server nicht erreichbar (ECONNRESET) — GET /v1/companies/DE_X.", deBlatt]] as const) {
    x = await lauf1("DE_X", stamm, blatt, true);
    check(x.begonnen.weiter === false && typeof x.begonnen.error === "string" && !x.begonnen.ausgelassen && x.beimBeginnen.length === 0 && typeof x.frei.error === "string" && x.beimFreigeben.length === 0 && x.versand.length === 0, `Abruf gestört (${was}): Stufe bleibt fällig, nichts ausgelassen, nichts versendet`);
  }
}

console.log("Abläufe je Stufe");
const { ablaeufeFuerStrecke, entwurfsart } = await load("../src/main/kontaktstrecke/stufen-workflows.ts");
const { validateDefinition } = await load("../src/main/workflows/store.ts");
const { resolveValue } = await load("../src/main/workflows/expressions.ts");
check(entwurfsart(lang.stufen[0]) === "mail" && entwurfsart(lang.stufen[1]) === "linkedin_vernetzung" && entwurfsart(lang.stufen[2]) === "linkedin_nachricht" && entwurfsart(lang.stufen[3]) === "brief" && entwurfsart(lang.stufen[4]) === "anruf" && entwurfsart({ ...lang.stufen[0], kanal: "messe" }) === null, "Art des Entwurfs folgt aus dem Kanal; unbekannter Kanal hat keine");
const plan: any[] = ablaeufeFuerStrecke(lang, { takt: 60, werkzeugDa: () => true });
check(plan.length === 7 && plan.filter((x) => x.stufe).length === 5 && plan[0].def.name === "Akquise: Leads prüfen" && plan[1].def.name === "Akquise: Tagesfreigabe", `Prüfung, Tagesfreigabe und je Stufe ein Ablauf: ${plan.map((x) => x.def.name).join(" | ")}`);
const probleme = plan.flatMap((x) => validateDefinition({ id: "wf_t", version: 1, enabled: true, createdAt: "", updatedAt: "", createdBy: "agent", ...x.def }, () => true).map((pr: any) => `${x.def.name}: ${pr.node ?? ""} ${pr.message}`));
check(probleme.length === 0, `der Prüfer der Workflows findet nichts${probleme.length ? `: ${probleme.slice(0, 4).join(" || ")}` : ""}`);
check(plan.every((x) => x.def.settings.notifyOnFinish === false) && plan.every((x) => x.def.trigger.kind === "schedule" && x.def.trigger.intervalMinutes === 60), "alle laufen still und im Takt (kein fester Zeitpunkt, nichts geht verloren)");
const mailPlan = plan.find((x) => x.stufe === "opener").def;
check(JSON.stringify(mailPlan.trigger.companySource) === JSON.stringify({ kind: "strecke", streckeId: "ks_1", stufe: "opener", limit: 100 }), "Quelle: Leads, für die genau diese Stufe vorzubereiten ist");
check(!mailPlan.nodes.some((n: any) => /mail_send|mail_reply|_versenden/.test(String(n.parameters.tool ?? ""))) && plan.every((x) => !x.def.nodes.some((n: any) => /^mail_(send|reply|forward)$/.test(String(n.parameters.tool ?? "")))), "kein Ablauf versendet etwas");
const schreibend = mailPlan.nodes.filter((n: any) => n.confirmed).map((n: any) => n.parameters.tool);
check(JSON.stringify(schreibend) === JSON.stringify(["mail_entwurf_ablegen", "strecke_schritt_melden"]), "ohne Rückfrage laufen nur Entwurf ablegen und Festhalten");
// Ausdruecke an Beispieldaten ausrechnen (dieselbe Maschine wie im Lauf).
const ausgaben: Record<string, any[]> = {
  "Stufe beginnen": [{ json: { weiter: true, leadId: "kl_a", companyId: "DE_A", firma: "A GmbH", person: "Ada A", anschrift: ["A GmbH", "Ada A", "Weg 1", "12345 Ort"] } }],
  "Ansprache vorbereiten": [{ json: { empfaenger: { name: "Ada A", email: "ada@a.de", emailStatus: "bestätigt", linkedin: "https://www.linkedin.com/in/ada" }, firma: { name: "A GmbH" }, aufhaenger: [{ fakt: "Neuer Standort" }], angebot: { angebot: "X" }, regeln: { laenge: "60-200" } } }],
  "Brief schreiben": [{ json: { betreff: "Ihr Standort", anrede: "Sehr geehrte Frau A,", absaetze: ["Eins.", "Zwei."], grussformel: "Mit freundlichen Grüßen" } }],
};
const ectx = (json: any) => ({ json, itemIndex: 0, inputItems: [{ json }], nodeOutput: (n: string) => ausgaben[n], pairedIndex: () => 0, vars: {}, run: { index: 0, executionId: "e", workflowName: "w", dryRun: false }, company: { companyId: "DE_A", name: "A GmbH" } });
const knoten = (def: any, name: string) => def.nodes.find((n: any) => n.name === name);
let a: any = resolveValue(knoten(mailPlan, "Stufe beginnen").parameters.args, ectx({}));
check(a.companyId === "DE_A" && a.stufe === "opener", "Stufe beginnen bekommt Firma und Stufe");
a = resolveValue(knoten(mailPlan, "Ansprache vorbereiten").parameters.args, ectx(ausgaben["Stufe beginnen"]![0].json));
check(a.companyId === "DE_A" && a.art === "mail" && a.empfaenger === "Ada A", "Vorbereitung mit Art und Ansprechpartner");
check(resolveValue(knoten(mailPlan, "Adresse vorhanden").parameters.condition, ectx(ausgaben["Ansprache vorbereiten"]![0].json)) === true && resolveValue(knoten(mailPlan, "Adresse vorhanden").parameters.condition, ectx({ empfaenger: { email: "x@y.de", emailStatus: "abgelehnt" } })) === false && resolveValue(knoten(mailPlan, "Adresse vorhanden").parameters.condition, ectx({ empfaenger: null })) === false, "Verzweigung: nutzbare Adresse ja, abgelehnte oder fehlende nein");
a = resolveValue(knoten(mailPlan, "Entwurf ablegen").parameters.args, ectx({ betreff: "Hallo", text: "Text" }));
check(JSON.stringify(a.an) === JSON.stringify(["ada@a.de"]) && a.leadId === "kl_a" && a.companyId === "DE_A" && a.stufe === "opener", "Entwurf trägt Empfänger, Lead und Stufe");
a = resolveValue(knoten(mailPlan, "Festhalten").parameters.args, ectx({ ok: true, belegHash: "h1" }));
check(a.leadId === "kl_a" && a.ereignis === "entwurf" && a.kanal === "mail" && a.beleg === "h1", "Festhalten mit Beleg des Entwurfs");
const prompt = String(resolveValue(knoten(mailPlan, "Mail schreiben").parameters.prompt, ectx(ausgaben["Ansprache vorbereiten"]![0].json)));
check(/Neuer Standort/.test(prompt) && /keine Vorgabe/.test(prompt) && /60-200/.test(prompt) && !/\[object Object\]/.test(prompt), "Schreib-Auftrag enthält Anlässe, Regeln und einen Ersatz für fehlenden Stil");
const liPlan = plan.find((x) => x.stufe === "vernetzen").def;
a = resolveValue(knoten(liPlan, "Festhalten").parameters.args, ectx({ text: "Guten Tag Frau A" }));
check(knoten(liPlan, "Ansprache vorbereiten").parameters.args.art === "linkedin_vernetzung" && a.entwurf === "Guten Tag Frau A" && a.link === "https://www.linkedin.com/in/ada", "LinkedIn: Text zum Kopieren und Profil-Adresse werden festgehalten");
const briefPlan = plan.find((x) => x.stufe === "brief").def;
a = resolveValue(knoten(briefPlan, "Dokument erzeugen").parameters.args, ectx(ausgaben["Brief schreiben"]![0].json));
check(JSON.stringify(a.empfaenger) === JSON.stringify(["A GmbH", "Ada A", "Weg 1", "12345 Ort"]) && a.text === "Eins.\n\nZwei." && a.titel === "Brief an Ada A", "Brief: Anschrift aus dem Lead, Absätze als Text");
const ohneDok: any[] = ablaeufeFuerStrecke(lang, { takt: 30, werkzeugDa: (n: string) => n !== "dokument_erzeugen" && n !== "strecke_lead_pruefen" });
check(ohneDok.length === 6 && /als Text vorbereitet/.test(ohneDok.find((x) => x.stufe === "brief").hinweis) && !ohneDok.find((x) => x.stufe === "brief").def.nodes.some((n: any) => n.parameters.tool === "dokument_erzeugen"), "ohne Dokument-Werkzeug: Brief als Text, mit Hinweis; ohne Prüf-Werkzeug kein Prüf-Ablauf");
const fremd: any[] = ablaeufeFuerStrecke({ ...lang, kriterien: [], stufen: [{ id: "messe", name: "Messe-Einladung", kanal: "messe", ausfuehrung: "mensch", nach: null, warteTage: 0 }] }, { takt: 60, werkzeugDa: () => true });
check(fremd.length === 2 && fremd[1].def.nodes.length === 4 && /Messe-Einladung/.test(String(fremd[1].def.nodes[3].parameters.args.entwurf)), "unbekannter Kanal: Ablauf meldet den Schritt als dran, ohne Text zu schreiben");

{
  const mitVorlage: any = { ...lang, stufen: lang.stufen.map((s: any) => (s.id === "brief" ? { ...s, dienstVorlageId: "5a1f" } : s)) };
  const p = ablaeufeFuerStrecke(mitVorlage, { takt: 60, werkzeugDa: () => true }).find((x: any) => x.stufe === "brief")!;
  const { ausdrucksProbleme, resolveValue } = await load("../src/main/workflows/expressions.ts");
  const fest = p.def.nodes.at(-1)!;
  const text = resolveValue((fest.parameters as any).args.entwurf, { json: { anschrift: ["B GmbH", "Hauptstraße 5"] }, itemIndex: 0, inputItems: [], nodeOutput: () => [{ json: {} }], pairedIndex: () => 0, vars: {}, run: { index: 0, executionId: "x", workflowName: "x", dryRun: false } });
  check(!p.def.nodes.some((n: any) => n.type === "ai") && ausdrucksProbleme(p.def.nodes).length === 0 && String(text).endsWith("geht er an:\n\nB GmbH\nHauptstraße 5"), "Brief beim Dienst angelegt: kein eigener Text, nur zur Freigabe mit Anschrift");
}

console.log("Workflows und Titel");
check(toolActionKind("strecke_schritt_melden") === "additive" && toolActionKind("strecke_lead_aufnehmen") === "additive" && toolActionKind("strecke_lead_aendern") === "mutating" && toolActionKind("kontakt_sperren") === "mutating" && toolActionKind("strecke_faellig") === "read", "Wirkungsklassen im Workflow-Katalog");
check(!isToolAllowedInWorkflows("strecke_einrichten") && !isToolAllowedInWorkflows("strecke_entfernen") && !isToolAllowedInWorkflows("strecke_einsicht") && !isToolAllowedInWorkflows("kontakt_sperre_aufheben") && isToolAllowedInWorkflows("strecke_schritt_melden") && isToolAllowedInWorkflows("kontakt_pruefen"), "Einrichten, Entfernen, Einsicht und Sperre aufheben nicht in Workflows");
check(werkzeugTitel("kontakt_sperren") === "Kontaktsperre setzen" && werkzeugTitel("strecke_schritt_melden") === "Schritt in einer Kontaktstrecke festhalten" && werkzeugTitel("strecke_faellig").startsWith("Kontaktstrecken"), `Klartext-Titel: ${werkzeugTitel("kontakt_sperren")} / ${werkzeugTitel("strecke_schritt_melden")} / ${werkzeugTitel("strecke_faellig")}`);

console.log("Lead prüfen");
{
  const importe: any[] = [];
  let pruefAntwort: any = {};
  const importTool = { name: "import_companies", parseArgs: (x: any) => x, run: async (a: any) => { importe.push(a); return { ok: true }; } };
  const gw: any = { request: async (pfad: string, o: any = {}) => {
    if (pfad === "/v1/kontaktstrecke/leads/kl_a/pruefen") return { urteil: "erfuellt", begruendung: "Alle Pflichtkriterien sind belegt.", fehlt: null, angestossen: null, verlangt: null, wartet: false, hinweis: null, score: 72, scoreDetails: [], person: { name: "Ada A" }, lead: { ...leadA, status: "bereit", pruefung: [] }, ...pruefAntwort };
    return gateway.request(pfad, o);
  } };
  const tp: any[] = buildKontaktstreckeTools({ gateway: gw, werkzeuge: () => [importTool] });
  const laufP = async (a: any) => { const t = tp.find((x) => x.name === "strecke_lead_pruefen"); return t.run(t.parseArgs(a), tctx("strecke_lead_pruefen")); };
  antwort = "ja";
  pruefAntwort = { imBestand: false, ruhend: false };
  let rp = await laufP({ companyId: "DE_A" });
  check(importe.length === 1 && importe[0].companyIds[0] === "DE_A" && /^Leads: /.test(importe[0].transactionName) && /qualifiziert; die Firma wird jetzt vollständig aufbereitet/.test(rp.aufbereitung), "qualifiziert und nicht im Bestand: die Firma wird vollständig aufbereitet");
  pruefAntwort = { imBestand: true, ruhend: false };
  rp = await laufP({ companyId: "DE_A" });
  check(importe.length === 1 && rp.aufbereitung === undefined, "schon im Bestand: kein zweiter Import");
  pruefAntwort = { imBestand: null, ruhend: false };
  rp = await laufP({ companyId: "DE_A" });
  check(importe.length === 1, "Bestand nicht feststellbar: nichts wird auf Verdacht importiert");
  pruefAntwort = { imBestand: true, ruhend: true };
  rp = await laufP({ companyId: "DE_A" });
  check(importe.length === 1 && /ruht in deinem Bestand/.test(rp.aufbereitung), "ruhende Firma wird nicht still aktiviert");
  pruefAntwort = { imBestand: false, ruhend: false };
  rp = await laufP({ companyId: "DE_A", nurLesen: true });
  check(importe.length === 1, "nur lesen: kein Import");
  pruefAntwort = { urteil: "offen", verlangt: "aufbereiten", imBestand: null };
  rp = await laufP({ companyId: "DE_A" });
  check(importe.length === 2 && /^Prüfung: /.test(importe[1].transactionName), "Kriterium braucht Abschluss oder Kontaktdaten: Aufbereitung wie bisher");
}

console.log("Zufuhr neuer Kandidaten");
const mitZufuhr = { ...lang, zufuhr: { art: "register", near: "Bielefeld", radiusKm: 30, country: "DE" } };
check(/Neue Kandidaten suche ich selbst: Firmen aus dem Handelsregister mit Sitz im Umkreis von 30 km um Bielefeld/.test(streckeErklaeren(mitZufuhr)) && !/Neue Kandidaten/.test(streckeErklaeren(lang)), "Erklärung nennt die Zufuhr nur, wenn sie eingestellt ist");
const planZ: any[] = ablaeufeFuerStrecke(mitZufuhr, { takt: 30, werkzeugDa: () => true });
const nachfuellen = planZ.find((x) => /Kandidaten nachfüllen$/.test(x.def.name));
check(planZ.length === plan.length + 1 && nachfuellen && nachfuellen.def.trigger.intervalMinutes === 60 && nachfuellen.def.nodes[1].parameters.tool === "strecke_kandidaten" && nachfuellen.def.nodes[1].confirmed === true, "mit Zufuhr gibt es einen eigenen Ablauf, höchstens stündlich");
const problemeZ = validateDefinition({ id: "wf_z", version: 1, enabled: true, createdAt: "", updatedAt: "", createdBy: "agent", ...nachfuellen.def }, () => true).map((pr: any) => `${pr.node ?? ""} ${pr.message}`);
check(problemeZ.length === 0, `der Ablauf ist gültig (${problemeZ.join("; ")})`);
check(toolActionKind("strecke_kandidaten") === "additive" && isToolAllowedInWorkflows("strecke_kandidaten") && werkzeugTitel("strecke_kandidaten") === "Neue Kandidaten in eine Kontaktstrecke aufnehmen", "Wirkungsklasse, Workflow-Freigabe und Titel");
antwort = "ja"; fragen = [];
r = await lauf("strecke_kandidaten", { streckeId: "ks_1" });
check(r.error === undefined && r.aufgenommen === 0 && /sucht nicht selbst nach neuen Kandidaten/.test(r.hinweis) && fragen.length === 0, "ohne Zufuhr an der Strecke: klare Auskunft, kein Fehler, keine Rückfrage");
(lang as any).zufuhr = mitZufuhr.zufuhr;
zufuhrBody = null;
r = await lauf("strecke_kandidaten", { streckeId: "ks_1", vorschau: true });
check(r.vorschau === true && r.aufgenommen === 2 && fragen.length === 0 && zufuhrBody.vorschau === true, "Vorschau fragt nicht und nimmt nichts auf");
r = await lauf("strecke_kandidaten", { streckeId: "ks_1", limit: 2 });
check(r.aufgenommen === 2 && r.firmen[0].name === "Nord GmbH" && r.aussortiert["GmbH, keine UG"] === 7 && r.schonLead === 1 && fragen.length === 1 && /Umkreis von 30 km um Bielefeld, bis zu 2/.test(fragen[0]!) && zufuhrBody.limit === 2, "aufnehmen: eine Rückfrage, Ergebnis mit Gründen fürs Aussortieren");
zufuhrGrund = "vorrat_voll";
r = await lauf("strecke_kandidaten", { streckeId: "ks_1" });
check(r.aufgenommen === 0 && /Der Vorrat reicht: 60 qualifizierte Leads warten/.test(r.hinweis), "voller Vorrat: nichts kommt nach, mit Begründung");
zufuhrGrund = "erschoepft";
r = await lauf("strecke_kandidaten", { streckeId: "ks_1" });
check(/Umkreis ist durchgesehen/.test(r.hinweis), "durchgesehener Umkreis wird gesagt");
antwort = "nein";
r = await lauf("strecke_kandidaten", { streckeId: "ks_1" });
check(r.userDeclined === true, "abgelehnt: nichts aufgenommen");
delete (lang as any).zufuhr;
check(/aus den aktuellen Kontakten der Firma \(nach Position\)/.test(streckeErklaeren({ ...lang, ansprechpartner: "kontakte" })) && !/aus den aktuellen Kontakten/.test(streckeErklaeren(lang)), "Erklärung nennt die Wahl der Ansprechpartner aus den Kontakten");

console.log("Mehrere Personen einer Firma");
{
  const { heuteBerlin } = await load("../src/main/kontaktstrecke/stufen-workflows.ts");
  const heute = heuteBerlin();
  const person = (id: string, name: string, mehr: any = {}): any => ({ ...leadA, id, companyId: "DE_M", companyName: "Muster GmbH", personId: `p_${id}`, personName: name, personGebunden: true, stand: { opener: { faelligAb: heute } }, ...mehr });
  let firma: any[] = [person("kl_jan", "Jan Jung"), person("kl_eva", "Berg, Eva")];
  const verlauf: Record<string, any[]> = {
    kl_jan: [{ id: "ka_j", leadId: "kl_jan", companyId: "DE_M", kanal: "mail", ereignis: "gesendet", zeitpunkt: "2026-12-20T09:00:00.000Z", erfasstVon: "mitglied" }],
    kl_eva: [{ id: "ka_e1", leadId: "kl_eva", companyId: "DE_M", kanal: "linkedin", ereignis: "angefragt", zeitpunkt: "2026-12-21T09:00:00.000Z", erfasstVon: "mitglied" }],
  };
  const strecke = { ...lang, stufen: [{ ...lang.stufen[0], grundlagePflicht: false }, ...lang.stufen.slice(1)] };
  const gemeldetM: any[] = [];
  const geaendert: any[] = [];
  const geprueft: string[] = [];
  let anlegen: (b: any) => any = () => ({});
  const gespeichert: any[] = [];
  let streckeJetzt: any = { ...strecke, zufuhr: mitZufuhr.zufuhr, stufen: strecke.stufen.map((x: any, i: number) => (i === 0 ? { ...x, workflowId: "wf_opener" } : x)) };
  const gwM: any = { request: async (pfad: string, o: any = {}) => {
    const method = o.method ?? "GET";
    if (pfad === "/v1/kontaktstrecke/strecken" && method === "GET") return { items: [streckeJetzt] };
    if (pfad === "/v1/kontaktstrecke/strecken/ks_1" && method !== "GET") { gespeichert.push(o.body); streckeJetzt = { ...streckeJetzt, ...o.body }; return streckeJetzt; }
    if (pfad === "/v1/kontaktstrecke/leads/firma/DE_M") { const [e1, ...rest] = firma.map((lead) => ({ lead, aktivitaeten: verlauf[lead.id] ?? [], strecke })); return { ...e1, vorhanden: null, weitere: rest }; }
    if (pfad === "/v1/kontaktstrecke/leads" && method === "POST") return anlegen(o.body);
    if (pfad === "/v1/kontaktstrecke/leads" && method === "GET") return { items: firma, gesamt: firma.length };
    if (pfad === "/v1/kontaktstrecke/faellig") return { heute, items: [] };
    if (pfad === "/v1/kontaktstrecke/sperren/pruefen") return { gesperrt: false, sperren: [], lead: null };
    const akt = /^\/v1\/kontaktstrecke\/leads\/(kl_[a-z]+)\/aktivitaeten$/.exec(pfad);
    if (akt) { gemeldetM.push({ leadId: akt[1], ...o.body }); return { aktivitaet: { id: "ka_x" }, lead: firma.find((l) => l.id === akt[1]), neu: true, fortschritt: { stufe: null, wirkung: null, hinweis: null, gesperrt: false } }; }
    const pr = /^\/v1\/kontaktstrecke\/leads\/(kl_[a-z]+)\/pruefen$/.exec(pfad);
    if (pr) { geprueft.push(pr[1]!); return { urteil: "erfuellt", begruendung: "", fehlt: null, angestossen: null, verlangt: null, score: null, scoreDetails: [], person: null, imBestand: false, ruhend: false, lead: firma.find((l) => l.id === pr[1]) }; }
    const ei = /^\/v1\/kontaktstrecke\/leads\/(kl_[a-z]+)$/.exec(pfad);
    if (ei && method === "PATCH") { geaendert.push({ leadId: ei[1], ...o.body }); return { ...firma.find((l) => l.id === ei[1]), ...o.body }; }
    if (ei) { const lead = firma.find((l) => l.id === ei[1]); return { lead, aktivitaeten: verlauf[lead.id] ?? [], strecke }; }
    throw new Error(`gateway 404: unbekannt ${method} ${pfad}`);
  } };
  const abl: any[] = [
    { id: "wf_nach", name: "Akquise: Kandidaten nachfüllen", enabled: true, nodes: [{ type: "trigger", parameters: {} }, { type: "tool", parameters: { tool: "strecke_kandidaten", args: { streckeId: "ks_1" } } }] },
    { id: "wf_eigen", name: "Mein Ablauf", enabled: true, nodes: [{ type: "tool", parameters: { tool: "strecke_kandidaten", args: { streckeId: "ks_1" } } }, { type: "tool", parameters: { tool: "notify", args: {} } }] },
    { id: "wf_andere", name: "Zweite: Kandidaten nachfüllen", enabled: true, nodes: [{ type: "tool", parameters: { tool: "strecke_kandidaten", args: { streckeId: "ks_2" } } }] },
  ];
  const dienst: any = { list: () => abl.map((w) => ({ id: w.id, name: w.name })), get: (id: string) => abl.find((w) => w.id === id) ?? null, patch: (id: string, x: any) => { const w = abl.find((y) => y.id === id); if (w) Object.assign(w, x); return w ?? null; } };
  const importeM: any[] = [];
  const tm: any[] = buildKontaktstreckeTools({ gateway: gwM, getWorkflows: () => dienst, werkzeuge: () => [{ name: "import_companies", parseArgs: (x: any) => x, run: async (x: any) => { importeM.push(x); return { ok: true }; } } as any] });
  const m = async (n: string, a: any) => { const t = tm.find((x) => x.name === n); return t.run(t.parseArgs(a), tctx(n)); };
  antwort = "ja";

  // Aufnehmen: mehrere Personen je Firma, Ausgang je Person.
  const angelegt: any[] = [];
  anlegen = (b) => {
    angelegt.push(b);
    if (b.personName === "Zweite Person") return { neu: false, uebernommen: true, lead: person("kl_neu", b.personName), vorhanden: null, gesperrt: [] };
    if (b.personName === "Schon Da") return { neu: false, uebernommen: false, lead: person("kl_da", b.personName, { status: "pausiert" }), vorhanden: { id: "kl_da", status: "pausiert", zustaendig: "ben", zustaendigName: "Ben" }, gesperrt: [] };
    if (b.personName === "Gesperrt") return { neu: false, uebernommen: false, lead: null, vorhanden: null, gesperrt: [{ id: "sp", art: "widerspruch", grund: null }] };
    if (b.personName === "Kaputt") throw new Error("gateway 500: kaputt");
    if (b.companyId === "DE_FREMD") return { neu: false, uebernommen: false, lead: null, vorhanden: { id: "kl_f", status: "aktiv", zustaendig: "cleo", zustaendigName: "Cleo" }, gesperrt: [] };
    return { neu: true, uebernommen: false, lead: person(`kl_${angelegt.length}`, b.personName), vorhanden: null, gesperrt: [] };
  };
  fragen = [];
  let q = await m("strecke_lead_aufnehmen", { streckeId: "ks_1", firmen: [
    { companyId: "DE_M", companyName: "Muster GmbH", personen: [{ personId: "p1", personName: "Erste Person" }, { personName: "Zweite Person" }, "Schon Da", { name: "Gesperrt" }, { personName: "Kaputt" }] },
    { companyId: "DE_FREMD", companyName: "Fremd GmbH", personen: [{ personName: "Dritte Person" }] },
    { companyId: "DE_LEER", companyName: "Leer GmbH", personen: [] },
    { companyId: "DE_FIRMA", companyName: "Nur Firma GmbH" },
  ] });
  check(q.ergebnisse.map((x: any) => x.ausgang).join(",") === "aufgenommen,uebernommen,schon_lead,gesperrt,fehler,bei_anderem_mitglied,ohne_person,aufgenommen", `Ausgang je Person: ${q.ergebnisse.map((x: any) => `${x.person ?? x.firma}=${x.ausgang}`).join(", ")}`);
  check(q.aufgenommen === 2 && q.uebernommen === 1 && q.gescheitert === 1 && q.schonLead.length === 2 && q.gesperrt.length === 1, "Zählung passt zu den Einzelergebnissen; ein Fehler hält die übrigen nicht auf");
  check(!angelegt.some((b) => b.companyId === "DE_LEER") && angelegt.find((b) => b.companyId === "DE_FIRMA").personName === undefined && angelegt[0].personId === "p1" && angelegt[2].personName === "Schon Da", "leere Personenliste legt nichts an; ohne Personen gilt die Firma wie bisher");
  check(fragen.length === 1 && /^7 Leads aus 3 Firmen in die Strecke „Akquise“ aufnehmen/.test(fragen[0]!) && /Erste Person \(Muster GmbH\)/.test(fragen[0]!), "eine Rückfrage, sie nennt die Personen");
  anlegen = () => { throw new Error("gateway 503: nicht erreichbar"); };
  q = await m("strecke_lead_aufnehmen", { streckeId: "ks_1", firmen: [{ companyId: "DE_M", personen: ["A B", "C D", "E F", "G H", "I J"] }] });
  check(typeof q.error === "string" && q.ergebnisse.length === 5 && /Nicht versucht/.test(q.ergebnisse[4].grund), "nichts gelungen: Fehler für den Workflow, nach drei Fehlversuchen kein weiterer Versuch");
  q = await m("strecke_lead_aufnehmen", { streckeId: "ks_1", firmen: Array.from({ length: 2 }, (_, i) => ({ companyId: `DE_${i}`, personen: Array.from({ length: 60 }, (_x, j) => `Person ${j}`) })) });
  check(/Höchstens 100 Leads/.test(q.error), "Obergrenze zählt Leads, nicht Firmen");

  // Lesen und Festhalten: eindeutig oder nachfragen.
  q = await m("strecke_lead", { companyId: "DE_M" });
  check(q.leads.length === 2 && q.leads[1].person === "Berg, Eva" && q.leads[1].letzterKontakt.kanal === "LinkedIn", "nur die Firma genannt: Übersicht aller Personen mit letztem Kontakt");
  q = await m("strecke_lead", { companyId: "DE_M", person: "Eva Berg" });
  check(q.leadId === "kl_eva" && q.verlauf.length === 1 && q.verlauf[0].kanal === "LinkedIn", "mit Namen: Verlauf genau dieser Person");
  q = await m("strecke_schritt_melden", { companyId: "DE_M", kanal: "mail", ereignis: "gesendet" });
  check(/mehrere Personen/.test(q.error) && q.leads.map((x: any) => x.leadId).join() === "kl_jan,kl_eva" && gemeldetM.length === 0, "Festhalten ohne Person: nichts geraten, Auswahl genannt");
  q = await m("strecke_schritt_melden", { companyId: "DE_M", person: "Frau Berg", kanal: "linkedin", ereignis: "angenommen" });
  check(q.festgehalten === true && gemeldetM.length === 1 && gemeldetM[0].leadId === "kl_eva", "Nachname genügt, wenn er eindeutig ist");
  q = await m("strecke_lead_aendern", { companyId: "DE_M", status: "pausiert", pausiertBis: "2027-02-01" });
  check(/mehrere Personen/.test(q.error) && geaendert.length === 0, "Ändern ohne Person: ebenfalls Auswahl");
  fragen = [];
  await m("strecke_lead_aendern", { leadId: "kl_eva", status: "pausiert", pausiertBis: "2027-02-01" });
  check(geaendert[0].leadId === "kl_eva" && /Lead Muster GmbH, Berg, Eva ändern/.test(fragen[0]!), "mit leadId: nur diese Person, Rückfrage nennt sie");

  // Vorbereitung: Der Ablauf nennt nur die Firma und kommt je Lead einmal dran.
  let b1 = await m("strecke_stufe_beginnen", { companyId: "DE_M", stufe: "opener" });
  let b2 = await m("strecke_stufe_beginnen", { companyId: "DE_M", stufe: "opener" });
  check(b1.weiter && b2.weiter && b1.leadId === "kl_jan" && b2.leadId === "kl_eva" && b2.person === "Berg, Eva" && b2.bisherigeKontakte === 1, "zwei Läufe zur selben Firma bereiten zwei Personen vor");
  q = await m("strecke_stufe_auslassen", { companyId: "DE_M", stufe: "opener", grund: "Keine Adresse." });
  check(gemeldetM.at(-1).leadId === "kl_eva" && gemeldetM.at(-1).ereignis === "uebersprungen", "Auslassen aus einem älteren Ablauf trifft die zuletzt begonnene Person");
  await m("strecke_stufe_auslassen", { companyId: "DE_M", leadId: "kl_jan", stufe: "opener", grund: "Keine Adresse." });
  check(gemeldetM.at(-1).leadId === "kl_jan", "Auslassen mit leadId trifft genau diese Person");
  // Fehlt etwas, entscheidet die Stufe: warten laesst den Lead in der Strecke (PM-2027-0137).
  const ersteStufe = strecke.stufen[0] as any;
  ersteStufe.ohneAngabe = "warten";
  const vorAendern = geaendert.length;
  q = await m("strecke_stufe_auslassen", { companyId: "DE_M", leadId: "kl_jan", stufe: "opener", grund: "Kein LinkedIn-Profil bekannt." });
  check(q.wartet === true && q.weiter === false && gemeldetM.at(-1).ereignis === "wartet" && gemeldetM.at(-1).notiz === "Kein LinkedIn-Profil bekannt." && geaendert.length === vorAendern, "warten: festgehalten, weder ausgelassen noch in der Prüfliste");
  const vorWarten = firma;
  firma = [person("kl_jan", "Jan Jung", { stand: { opener: { faelligAb: heute, wartetSeit: heute, geprueftAm: heute, grund: "Kein LinkedIn-Profil bekannt." } } })];
  q = await m("strecke_stufe_beginnen", { companyId: "DE_M", stufe: "opener" });
  check(q.weiter === false && /heute schon geprüft\. Kein LinkedIn-Profil/.test(q.grund), "heute schon nachgesehen: der Ablauf lässt den Lead in Ruhe");
  check((await m("strecke_stufe_beginnen", { companyId: "DE_M", stufe: "opener", leadId: "kl_jan" })).weiter === true, "ausdrücklich genannt: gleich noch einmal");
  firma[0].stand.opener.geprueftAm = "2026-12-01";
  check((await m("strecke_stufe_beginnen", { companyId: "DE_M", stufe: "opener" })).weiter === true, "am nächsten Arbeitstag ist er wieder dran");
  ersteStufe.ohneAngabe = "pruefliste";
  q = await m("strecke_stufe_auslassen", { companyId: "DE_M", leadId: "kl_jan", stufe: "opener", grund: "Keine Adresse." });
  check(q.pruefliste === true && geaendert.at(-1).status === "pruefliste", "pruefliste geht der älteren Angabe optional vor");
  delete ersteStufe.ohneAngabe;
  geaendert.length = vorAendern;
  firma = vorWarten;
  firma = [person("kl_jan", "Jan Jung", { status: "gestoppt", stoppGrund: "Absage" }), firma[1]];
  b1 = await m("strecke_stufe_beginnen", { companyId: "DE_M", stufe: "opener" });
  check(b1.weiter && b1.leadId === "kl_eva", "Absage der einen Person hält die andere nicht auf");
  b2 = await m("strecke_stufe_beginnen", { companyId: "DE_M", stufe: "opener", streckeId: "ks_2" });
  check(b2.weiter === false, "Leads einer anderen Strecke bleiben außen vor");
  const auslass = mailPlan.nodes.find((n: any) => n.name === "Auslassen").parameters.args;
  check(resolveValue(auslass, ectx({})).leadId === "kl_a" && resolveValue(knoten(mailPlan, "Stufe beginnen").parameters.args, ectx({})).streckeId === "ks_1", "neue Abläufe geben Lead und Strecke mit");

  // Pruefung je Person, Aufbereitung je Firma einmal.
  firma = [person("kl_jan", "Jan Jung", { status: "pruefung", pruefStand: { zuletzt: "2026-12-27T10:00:00Z" } }), person("kl_eva", "Berg, Eva", { status: "pruefung" }), person("kl_ida", "Ida Alt", { status: "aktiv" })];
  q = await m("strecke_lead_pruefen", { companyId: "DE_M" });
  check(geprueft[0] === "kl_eva" && q.person === "Berg, Eva" && q.weitereInPruefung.length === 1 && q.weitereInPruefung[0].leadId === "kl_jan", "Prüfung: zuerst, wer am längsten wartet, mit Hinweis auf die übrigen");
  await m("strecke_lead_pruefen", { companyId: "DE_M" });
  check(geprueft[1] === "kl_jan" && importeM.length === 1, "zweiter Lauf prüft die nächste Person; die Firma wird nur einmal aufbereitet");

  // Eigene Suche abschalten: Teilaenderung, Ablauf angehalten, Rest bleibt.
  check(streckeJetzt.zufuhr !== null && /Neue Kandidaten suche ich selbst/.test(streckeErklaeren(streckeJetzt)), "Ausgangslage: die Strecke sucht selbst");
  fragen = [];
  q = await m("strecke_einrichten", { streckeId: "ks_1", zufuhr: null });
  const g = gespeichert[0];
  check(g.zufuhr === null && g.name === "Akquise" && g.stufen.length === 5 && g.stufen[0].workflowId === "wf_opener" && g.kriterien.length === 2 && g.tagesziel === 20 && g.scoring.mindestScore === 50, "nur die Suche genannt: alles andere bleibt, auch die Zuordnung der Abläufe");
  check(q.angehalteneAblaeufe.join() === "Akquise: Kandidaten nachfüllen" && abl[0].enabled === false && abl[1].enabled === true && abl[2].enabled === true, "der Ablauf zum Nachfüllen wird angehalten, eigene und fremde Abläufe nicht");
  check(/keine eigene Suche, nur über einen Workflow oder von Hand/.test(fragen[0]!) && /Angehalten wird: „Akquise: Kandidaten nachfüllen“/.test(fragen[0]!) && !/Schritte:/.test(fragen[0]!), "die Rückfrage nennt nur, was sich ändert");
  check(/Neue Leads kommen nur aus einem Workflow oder von Hand/.test(q.erklaerung) && /jede zählt einzeln für das Tagesziel/.test(q.erklaerung), "die Erklärung sagt, woher neue Leads kommen und dass je Person gezählt wird");
  q = await m("strecke_kandidaten", { streckeId: "ks_1" });
  check(q.aufgenommen === 0 && q.error === undefined, "die Strecke nimmt selbst nichts mehr auf");
  q = await m("strecken", { streckeId: "ks_1" });
  check(/keine eigene Suche/.test(q.strecken[0].neueLeads) && q.strecken[0].einstellung.stufen.length === 5 && q.strecken[0].einstellung.zufuhr === null, "Überblick zeigt die Quelle neuer Leads und die ganze Einstellung");
  await m("strecke_einrichten", { streckeId: "ks_1", stufen: streckeJetzt.stufen.map(({ workflowId: _w, ...x }: any) => x) });
  check(gespeichert.at(-1).stufen[0].workflowId === "wf_opener" && gespeichert.at(-1).zufuhr === undefined, "neue Schritte ohne Ablauf-Kennung: die Zuordnung bleibt");
  fragen = [];
  q = await m("strecke_einrichten", { streckeId: "ks_1", optionen: { annahmeHaeltAn: true }, stufen: streckeJetzt.stufen.map((x: any, i: number) => (i === 1 ? { ...x, warteArt: "kalendertage", ohneAngabe: "warten" } : x)) });
  check(JSON.stringify(gespeichert.at(-1).optionen) === `{"annahmeHaeltAn":true}` && gespeichert.at(-1).stufen[1].warteArt === "kalendertage" && gespeichert.at(-1).stufen[1].ohneAngabe === "warten" && /offene Schritte der anderen Kanäle werden angehalten/.test(fragen[0]!) && /Nimmt die Person deine Kontaktanfrage an/.test(q.erklaerung), "Annahme, Kalendertage und Warten lassen sich im Chat einstellen");
  q = await m("strecke_einrichten", { stufen: lang.stufen });
  check(/name und stufen/.test(q.error), "neue Strecke ohne Namen wird abgelehnt");
  q = await m("strecke_einrichten", { streckeId: "ks_1" });
  check(/Nichts zu ändern/.test(q.error), "ohne Angabe wird nichts gespeichert");

  console.log("Antworten der richtigen Person zuordnen");
  const { verfolgungZuStrecke } = await load("../src/main/kontaktstrecke/verfolgung-anbindung.ts");
  firma = [person("kl_jan", "Jan Jung"), person("kl_eva", "Müller, Eva")];
  const meldungen: any[] = [];
  const { StreckenClient } = await load("../src/main/kontaktstrecke/client.ts");
  const verfolge = verfolgungZuStrecke({ client: new StreckenClient(gwM), melde: (x: any) => meldungen.push(x), log: () => {} });
  const ereignis = (x: any): any => ({ art: "antwort", companyId: "DE_M", zeitpunkt: "2026-12-28T08:00:00.000Z", belegHash: `h${Math.random()}`, klasse: "interesse", ...x });
  gemeldetM.length = 0;
  await verfolge(ereignis({ email: "e.mueller@muster.de" }));
  check(gemeldetM.length === 1 && gemeldetM[0].leadId === "kl_eva", "über die Adresse erkannt, auch mit ausgeschriebenem Umlaut");
  await verfolge(ereignis({ person: "Jan Jung", email: "info@muster.de" }));
  check(gemeldetM.length === 2 && gemeldetM[1].leadId === "kl_jan", "über den Namen erkannt");
  meldungen.length = 0;
  await verfolge(ereignis({ email: "info@muster.de" }));
  check(gemeldetM.length === 2 && meldungen.length === 1 && meldungen[0].dringend === true && /Jan Jung, Müller, Eva/.test(meldungen[0].text), "nicht erkennbar: nichts festgehalten, dafür eine Meldung mit den Personen");
  await verfolge(ereignis({ email: "info@muster.de", klasse: "widerspruch" }));
  check(gemeldetM.length === 3 && gemeldetM[2].klasse === "widerspruch" && !/Jan Jung/.test(meldungen[1].titel), "Widerspruch wird immer festgehalten, ohne eine Person zu behaupten");
  firma = [person("kl_jan", "Jan Jung")];
  await verfolge(ereignis({ email: "info@muster.de" }));
  check(gemeldetM.length === 4 && gemeldetM[3].leadId === "kl_jan", "nur ein Lead bei der Firma: wie bisher");

  console.log("Rückkanal verbundener Dienste schreibt die Strecke fort");
  const { dienstZuStrecke, ereignisNachtrag, dienstArt, gleicheFirma } = await load("../src/main/kontaktstrecke/dienst-anbindung.ts");
  const { ereignisKurz } = await load("../src/main/agent/tools/dienste.ts");
  check(["connection_request_sent", "connection_request_accepted", "message_sent", "inmail_sent", "lead_replied", "Lead replied"].map(dienstArt).join() === "angefragt,angenommen,gesendet,gesendet,antwort,antwort" && ["profile_viewed", "lead_exported", "connection_request_withdrawn", null].every((t) => dienstArt(t) === null), "Art des Ereignisses, unabhängig vom Dienst");
  check(gleicheFirma("Berg Maschinenbau GmbH & Co. KG", "Berg Maschinenbau") === true && gleicheFirma("Berg GmbH", "Tal AG") === false && gleicheFirma("Berg GmbH", "") === null, "Firmenname: Rechtsform zählt nicht, fehlende Angabe widerspricht nicht");
  const roh = (typ: string, lead: any, mehr: any = {}): any => ({ id: `de_${Math.random()}`, dienst: "compleadly", typ, personId: null, companyId: null, empfangenAt: "2026-12-29T08:05:00.000Z", gelesenAt: null, ...mehr, nutzlast: { eventType: typ, timestamp: mehr.zeit ?? "2026-12-29T08:00:00.000Z", leadData: { linkedinUrl: "https://www.linkedin.com/in/eva-berg", ...lead }, ...(mehr.text ? { metadata: { message: mehr.text } } : {}) } });
  const eva = { firstName: "Eva", lastName: "Berg", name: "Eva Berg", company: "Muster" };
  const kk = ereignisKurz(roh("lead_replied", { firstName: "Eva", lastName: "Berg", company: "Muster" }, { text: "Klingt gut" }));
  check(kk.text === "Klingt gut" && kk.name === "Eva Berg", "Text der Antwort und Name werden auch verschachtelt gelesen");
  const modellAntworten: string[] = [];
  let modellKlasse = "interesse";
  let modellAus: "" | "fehler" | "null" = "";
  const modell = async (x: any) => { modellAntworten.push(x.prompt); if (modellAus === "fehler") throw new Error("Bad Request"); if (modellAus === "null") return null; return JSON.stringify({ klasse: modellKlasse, begruendung: "Möchte mehr wissen.", wiedervorlage: null }); };
  let alleLeads: any[] = [];
  let wirkungD: any = {};
  const { client: gwD, gemeldet: gemeldetD } = ((): any => {
    const gemeldet: any[] = [];
    const belege = new Set<string>();
    return { gemeldet, client: { request: async (pfad: string, o: any = {}) => {
      if (pfad.includes("/leads/firma/")) { const l = alleLeads.filter((x) => decodeURIComponent(pfad).endsWith(x.companyId)); return { lead: l[0] ?? null, vorhanden: null, aktivitaeten: [], strecke: null, weitere: l.slice(1).map((lead) => ({ lead, aktivitaeten: [], strecke: null })) }; }
      if (pfad.endsWith("/aktivitaeten")) {
        const leadId = pfad.split("/").at(-2); /* je Lead, wie im Gateway */ const b = `${leadId}|${o.body.ereignis}|${o.body.beleg}`; const neu = !belege.has(b); belege.add(b);
        if (neu) gemeldet.push({ leadId, ...o.body });
        return { neu, aktivitaet: {}, lead: alleLeads.find((x) => x.id === leadId), fortschritt: wirkungD };
      }
      const einer = /\/leads\/([^/]+)$/.exec(pfad); if (einer) return { lead: alleLeads.find((x) => x.id === einer[1]), aktivitaeten: [], strecke: null };
      if (pfad.endsWith("/leads")) { const s = (o.query.status ?? "").split(","); const items = alleLeads.filter((x) => s.includes(x.status)); return { items, gesamt: items.length }; }
      throw new Error(`gateway 404: ${pfad}`);
    } } };
  })();
  const streckeAn = (gw: any) => { const m: any[] = []; return { m, f: dienstZuStrecke({ client: new StreckenClient(gw), modell, melde: (x: any) => m.push(x), dienstName: () => "CompLeadly", log: () => {} }) }; };
  const { m: md, f: fort } = streckeAn(gwD);
  const lead = (id: string, personName: string | null, companyName: string, mehr: any = {}) => ({ id, companyId: `DE_${companyName}`, companyName, personName, personId: null, status: "aktiv", stand: {}, ...mehr });
  alleLeads = [lead("a", "Berg, Eva", "Muster GmbH"), lead("b", "Jan Jung", "Muster GmbH"), lead("c", "Eva Tal", "Tal AG")];
  check((await fort(roh("connection_request_sent", eva))) && (await fort(roh("connection_request_accepted", eva))) && (await fort(roh("message_sent", eva))), "Anfrage, Annahme und Nachricht werden dem Lead zugeordnet");
  check(gemeldetD.map((x: any) => `${x.leadId}:${x.kanal}:${x.ereignis}`).join() === "a:linkedin:angefragt,a:linkedin:angenommen,a:linkedin:gesendet" && md.length === 0 && gemeldetD[1].erfasstVon === "dienst", "… und still festgehalten");
  const dienstAntwortE = roh("lead_replied", eva, { text: "Klingt gut, schicken Sie mir gerne mehr." });
  check((await fort(dienstAntwortE)) && gemeldetD[3].klasse === "interesse" && md.length === 1 && md[0].dringend && /„Klingt gut/.test(md[0].text) && md[0].url === "https://www.linkedin.com/in/eva-berg" && md[0].urlTitel === "Profil auf LinkedIn", "Antwort: eingeordnet, Strecke hält an, Meldung mit Wortlaut");
  check((await fort({ ...dienstAntwortE, id: "de_nochmal" })) && gemeldetD.length === 4 && md.length === 1, "doppelt zugestellt: nur einmal festgehalten und gemeldet");
  check((await fort(roh("lead_replied", eva, { zeit: "2026-12-29T08:01:00.000Z" }))) && gemeldetD[4].klasse === "unklar" && /nicht mitgeschickt/.test(gemeldetD[4].notiz) && /Prüfliste/.test(md[1].text), "ohne Text: Prüfliste statt Raten");
  modellAntworten.length = 0;
  check((await fort(roh("lead_replied", eva, { zeit: "2026-12-29T08:02:00.000Z", text: "Bitte kontaktieren Sie mich nicht mehr." }))) && gemeldetD[5].klasse === "widerspruch" && modellAntworten.length === 0 && /Kontaktsperre/.test(md[2].text), "Widerspruch greift ohne Modell");
  const vorher = gemeldetD.length;
  check(!(await fort(roh("lead_replied", { name: "Otto Neu", company: "Muster" }, { text: "Hallo" }))) && !(await fort(roh("lead_replied", { name: "Berg" }, { text: "Hallo" }))) && !(await fort(roh("profile_viewed", eva))) && !(await fort(roh("lead_replied", { ...eva, linkedinUrl: "" }, { text: "Hallo" }))) && gemeldetD.length === vorher, "fremder Name, nur Nachname, belangloses Ereignis, ohne LinkedIn-Adresse: nicht zugeordnet");
  alleLeads = [lead("a", "Eva Berg", "Muster GmbH"), lead("d", "Eva Berg", "Quelle AG")];
  check((await fort(roh("message_sent", { ...eva, company: "Quelle" }, { zeit: "2026-12-29T09:00:00.000Z" }))) && gemeldetD.at(-1).leadId === "d" && (await fort(roh("message_sent", { ...eva, company: "" }, { zeit: "2026-12-29T09:01:00.000Z" }))) && /passen mehrere Leads/.test(md.at(-1).text), "Namensvettern: die Firma entscheidet, ohne sie wird gefragt");
  alleLeads = [lead("a", "Eva Berg", "Muster GmbH", { status: "gestoppt" })];
  check((await fort(roh("lead_replied", eva, { zeit: "2026-12-29T09:02:00.000Z", text: "Bitte löschen Sie meine Daten." }))) && gemeldetD.at(-1).klasse === "widerspruch" && !(await fort(roh("message_sent", eva, { zeit: "2026-12-29T09:03:00.000Z" }))), "nach dem Ende zählt nur noch eine Antwort");
  // PM-2027-0137: Die Anfrage war noch offen, als der Lead schon fertig war.
  const mVorher = md.length;
  check((await fort(roh("connection_request_accepted", eva, { zeit: "2026-12-29T09:03:30.000Z" }))) && gemeldetD.at(-1).leadId === "a" && gemeldetD.at(-1).ereignis === "angenommen" && md.length === mVorher, "… und eine späte Annahme: beim richtigen Lead festgehalten, ohne Meldung, wenn sie nichts ändert");
  wirkungD = { wirkung: "kanaele_angehalten", hinweis: "Angehalten: „Brief“, „Anruf“." };
  alleLeads = [lead("a", "Eva Berg", "Muster GmbH")];
  const annahme = roh("connection_request_accepted", eva, { zeit: "2026-12-29T09:03:40.000Z" });
  check((await fort(annahme)) && (await fort({ ...annahme, id: "de_zwei" })) && md.length === mVorher + 1 && /Kontaktanfrage angenommen: Eva Berg/.test(md.at(-1).titel) && /Angehalten: „Brief“, „Anruf“/.test(md.at(-1).text) && !md.at(-1).dringend, "hält die Annahme andere Kanäle an, sagt AVA es einmal");
  wirkungD = {};
  alleLeads = [lead("a", "Jan Jung", "Muster GmbH")];
  check(!(await fort(roh("lead_replied", eva, { companyId: "DE_Muster GmbH", zeit: "2026-12-29T09:04:00.000Z", text: "Gerne" }))) && (await fort(roh("lead_replied", eva, { companyId: "DE_Muster GmbH", zeit: "2026-12-29T09:05:00.000Z", text: "Keine weiteren Nachrichten bitte" }))) && gemeldetD.at(-1).klasse === "widerspruch" && /Eva Berg/.test(md.at(-1).titel), "andere Person derselben Firma: nur ein Widerspruch zählt für die Firma");
  // PM-2027-0126: Das Profil ist im Bestand bei Firma Alt hinterlegt, der Lead steht bei Firma Neu.
  alleLeads = [lead("n", "Eva Berg", "Neu GmbH")];
  const beiAlt = (typ: string, zeit: string, mehr: any = {}, wer: any = {}) => roh(typ, { ...eva, company: "Neu GmbH", ...wer }, { companyId: "DE_Alt GmbH", personId: "p_eva", zeit, ...mehr });
  check((await fort(beiAlt("connection_request_sent", "2026-12-29T10:00:00.000Z"))) && gemeldetD.at(-1).leadId === "n" && gemeldetD.at(-1).ereignis === "angefragt", "Person mit zwei Firmen: das Profil liegt bei der einen, der Lead bei der anderen");
  const davor = gemeldetD.length;
  const davorM = md.length;
  check((await fort(beiAlt("connection_request_accepted", "2026-12-29T10:01:00.000Z", {}, { company: "" }))) && md.length === davorM + 1 && /nicht genannt/.test(md.at(-1).text) && gemeldetD.length === davor, "… ohne Firmenangabe wird gefragt statt geraten");
  check(!(await fort(beiAlt("connection_request_accepted", "2026-12-29T10:02:00.000Z", {}, { company: "Alt GmbH" }))) && gemeldetD.length === davor && md.length === davorM + 1, "… steht die Firma fest, ist ein Namensvetter bei einer anderen kein Zweifelsfall");
  alleLeads = [lead("n", "Eva Berg", "Neu GmbH", { personId: "p_eva" })];
  check((await fort(beiAlt("connection_request_accepted", "2026-12-29T10:03:00.000Z", {}, { company: "Alt GmbH" }))) && gemeldetD.at(-1).leadId === "n", "… oder dieselbe Person laut Kennung");
  alleLeads = [lead("x", "Jan Jung", "Alt GmbH"), lead("n", "Eva Berg", "Neu GmbH")];
  check((await fort(beiAlt("lead_replied", "2026-12-29T10:04:00.000Z", { text: "Klingt gut" }))) && gemeldetD.at(-1).leadId === "n" && gemeldetD.at(-1).klasse === "interesse", "… auch wenn die erste Firma einen anderen Lead hat");
  alleLeads = [lead("m", "Eva Berg", "Alt GmbH"), lead("n", "Eva Berg", "Neu GmbH")];
  check((await fort(beiAlt("message_sent", "2026-12-29T10:05:00.000Z"))) && gemeldetD.at(-1).leadId === "n", "zwei Leads derselben Person: die Firma, die der Dienst nennt, entscheidet (PM-2027-0127)");
  check((await fort(beiAlt("message_sent", "2026-12-29T10:06:00.000Z", {}, { company: "Alt GmbH" }))) && gemeldetD.at(-1).leadId === "m" && (await fort(beiAlt("message_sent", "2026-12-29T10:07:00.000Z", {}, { company: "" }))) && gemeldetD.at(-1).leadId === "m", "… nennt er die des Profils oder keine, zählt das Profil");
  alleLeads = [lead("f", null, "Alt GmbH")];
  let n = gemeldetD.length;
  check(!(await fort(beiAlt("message_sent", "2026-12-29T10:08:00.000Z"))) && gemeldetD.length === n && (await fort(beiAlt("message_sent", "2026-12-29T10:09:00.000Z", {}, { company: "Alt" }))) && gemeldetD.at(-1).leadId === "f", "ein Lead nur für die Firma zählt nicht, wenn der Dienst eine andere nennt");
  // Nur der Name passt: vorlegen statt raten, je Person einmal; eine Antwort drängt.
  alleLeads = [lead("x1", "Eva Berg", "Quelle AG"), lead("x2", "Eva Berg", "Tal AG")];
  n = gemeldetD.length; const mv = md.length;
  const fraglich = (typ: string, zeit: string, mehr: any = {}) => roh(typ, { ...eva, company: "Ganz Andere AG" }, { zeit, ...mehr });
  check((await fort(fraglich("connection_request_sent", "2026-12-29T11:00:00.000Z"))) && (await fort(fraglich("lead_replied", "2026-12-29T11:01:00.000Z", { text: "Gerne" }))) && gemeldetD.length === n && md.length === mv + 2, "nur der Name passt: nichts eingetragen, aber zur Prüfung vorgelegt");
  check(/ohne eindeutigen Lead: Eva Berg/.test(md.at(-1).titel) && /Quelle AG/.test(md.at(-1).text) && /Tal AG/.test(md.at(-1).text) && /Ganz Andere AG/.test(md.at(-1).text) && md.at(-1).dringend && !md.at(-2).dringend && md.at(-1).schluessel !== md.at(-2).schluessel, "… mit den möglichen Leads; nur die Antwort drängt");

  console.log("KI-Modell antwortet nicht: erst wiederholen, dann ehrlich melden");
  {
    alleLeads = [lead("a", "Eva Berg", "Muster GmbH")];
    const versuch = async (e: any): Promise<string> => fort(e).then((x: boolean) => String(x), (err: any) => String(err?.message ?? err));
    const frage1 = roh("lead_replied", eva, { zeit: "2026-12-29T13:00:00.000Z", text: "Danke, das klingt spannend. Können wir nächste Woche dazu telefonieren?" });
    let g = gemeldetD.length; let z = md.length;
    modellAus = "fehler";
    const erster = await versuch(frage1);
    check(/nicht erreichbar/.test(erster) && gemeldetD.length === g && md.length === z, "gestört: nichts festgehalten, nichts gemeldet, kommt beim nächsten Takt wieder");
    modellAus = "";
    check((await versuch(frage1)) === "true" && gemeldetD.at(-1).klasse === "interesse" && md.length === z + 1 && /^Antwort mit Interesse/.test(md.at(-1).titel), "beim nächsten Versuch richtig eingeordnet und gemeldet");
    const frage2 = roh("lead_replied", eva, { zeit: "2026-12-29T13:05:00.000Z", text: "Können wir telefonieren?" });
    g = gemeldetD.length; z = md.length; modellAus = "null";
    const drei = [await versuch(frage2), await versuch(frage2), await versuch(frage2)];
    check(drei.map((x) => x === "true").join() === "false,false,true" && gemeldetD.length === g + 1 && gemeldetD.at(-1).klasse === "unklar", "bleibt es dabei, kommt die Antwort nach drei Versuchen trotzdem an");
    check(/^Neue Antwort: Eva Berg/.test(md.at(-1).titel) && md.at(-1).dringend && /„Können wir telefonieren\?“/.test(md.at(-1).text) && /nicht selbst einordnen/.test(md.at(-1).text) && !/Einordnung: unklar/.test(md.at(-1).text), "… mit Wortlaut und dem wahren Grund statt „unklar“");
    z = md.length;
    check((await versuch(roh("lead_replied", eva, { zeit: "2026-12-29T13:06:00.000Z", text: "Bitte löschen Sie meine Daten." }))) === "true" && /^Widerspruch/.test(md.at(-1).titel), "ein Widerspruch wartet nicht auf das Modell");
    modellAus = "";
  }

  console.log("Ereignisse nachtragen (PM-2027-0127)");
  const { buildDiensteTools } = await load("../src/main/agent/tools/dienste.ts");
  alleLeads = [lead("n", "Eva Berg", "Neu GmbH"), lead("m", "Jan Jung", "Alt GmbH")];
  const alteE = [["connection_request_sent", "12:00"], ["connection_request_accepted", "12:05"], ["message_sent", "12:06"], ["lead_replied", "12:10"]].map(([typ, um], i) => ({ ...beiAlt(typ!, `2026-12-29T${um}:00.000Z`, typ === "lead_replied" ? { text: "Gerne ein Telefonat" } : {}), id: `alt${i}`, empfangenAt: `2026-12-29T${um}:01.000Z`, gelesenAt: "2026-12-29T13:00:00.000Z" }));
  const nachtrag = ereignisNachtrag({ client: new StreckenClient(gwD), modell, melde: (x: any) => md.push(x), dienstName: () => "CompLeadly", log: () => {} });
  const gwE = { request: async (p: string, o: any) => (p === "/v1/dienste/ereignisse" ? { ereignisse: [...alteE].reverse() } : gwD.request(p, o)) };
  const wz = buildDiensteTools({ gateway: gwE as any, getNachtrag: () => nachtrag }).find((t: any) => t.name === "dienst_ereignis_zuordnen") as any;
  let frage = ""; let antwortJa = "nein";
  const cE = { signal: new AbortController().signal, ui: { confirmAction: async (x: any) => { frage = x.prompt; return antwortJa; } } };
  const rufe = async (a: any) => wz.run(wz.parseArgs(a), cE);
  n = gemeldetD.length;
  let erg = await rufe({ ereignisIds: alteE.map((x) => x.id) });
  check("userDeclined" in erg && gemeldetD.length === n && /4 Ereignisse/.test(frage) && (frage.match(/Eva Berg, Neu GmbH → Eva Berg, Neu GmbH/g) ?? []).length === 4 && /nichts versendet/.test(frage), "erst fragen, mit Ereignis und Lead je Zeile; ohne Ja passiert nichts");
  antwortJa = "ja";
  erg = await rufe({ ereignisIds: [...alteE.map((x) => x.id), "weg"] });
  check(erg.eingetragen === 4 && gemeldetD.slice(n).map((x: any) => `${x.leadId}:${x.ereignis}`).join() === "n:angefragt,n:angenommen,n:gesendet,n:antwort" && gemeldetD.at(-1).klasse === "interesse" && gemeldetD[n].zeitpunkt === "2026-12-29T12:00:00.000Z" && erg.offen.length === 1 && erg.offen[0].id === "weg", "schon gelesene Ereignisse landen in der richtigen Reihenfolge und mit ihrer Zeit beim Lead");
  const mn = md.length;
  erg = await rufe({ ereignisIds: alteE.map((x) => x.id) });
  check(erg.eingetragen === 0 && gemeldetD.length === n + 4 && md.length === mn && erg.ergebnis.every((x: any) => /stand schon/.test(x.hinweis)), "noch einmal nachtragen: nichts doppelt, keine zweite Meldung");
  alleLeads = [lead("x1", "Eva Berg", "Quelle AG"), lead("x2", "Eva Berg", "Tal AG")];
  erg = await rufe({ ereignisIds: ["alt0"] });
  check(erg.eingetragen === 0 && /Kein eindeutiger Lead/.test(erg.offen[0].grund), "kein eindeutiger Lead: offen statt geraten");
  erg = await rufe({ ereignisIds: ["alt0"], leadId: "x2" });
  check(erg.eingetragen === 1 && gemeldetD.at(-1).leadId === "x2", "… mit genanntem Lead geht es");

  console.log("Wächter: Reihenfolge, Wiederholung, Benachrichtigung");
  const { DienstEreignisseWaechter } = await load("../src/main/dienst-ereignisse-waechter.ts");
  const gesehenW: string[] = []; const gelesenW: string[] = []; const flowsW: string[] = [];
  const e1 = roh("connection_request_sent", eva); const e2 = roh("lead_replied", eva, { text: "Ja" }); e1.id = "e1"; e2.id = "e2";
  let kaputt = true;
  const waechter = new DienstEreignisseWaechter({
    gateway: { request: async (p: string, o: any) => { if (p.endsWith("/gelesen")) { gelesenW.push(...o.body.ids); return {}; } return { ereignisse: [e2, e1].filter((x) => !gelesenW.includes(x.id)) }; } } as any,
    signedIn: () => true, workflowEreignis: (x: any) => flowsW.push(x.ereignisId),
    strecke: async (x: any) => { gesehenW.push(x.id); if (x.id === "e2" && kaputt) throw new Error("gateway 503"); return true; },
  });
  await waechter.tick();
  check(gesehenW.join() === "e1,e2" && gelesenW.join() === "e1" && flowsW.join() === "e1", "älteste zuerst; scheitert eines am Gateway, bleibt es ungelesen und löst nichts aus");
  kaputt = false;
  await waechter.tick();
  check(gelesenW.join() === "e1,e2" && flowsW.join() === "e1,e2", "beim nächsten Takt genau einmal nachgeholt");
  // Ein Ereignis, das sich nicht festhalten laesst, darf die spaeteren nicht aufhalten und geht nicht verloren.
  const { setPlatform, platform } = await load("../src/core/platform.ts");
  const gezeigt: string[] = [];
  const mitFehler = (meldung: string) => {
    const gelesen: string[] = [];
    const w = new DienstEreignisseWaechter({
      gateway: { request: async (p: string, o: any) => { if (p.endsWith("/gelesen")) { gelesen.push(...o.body.ids); return {}; } return { ereignisse: [e2, e1].filter((x) => !gelesen.includes(x.id)) }; } } as any,
      signedIn: () => true, strecke: async (x: any) => { if (x.id === "e1") throw new Error(meldung); return true; },
    });
    return { w, gelesen };
  };
  setPlatform({ ...platform(), notifier: { show: (x: any) => { gezeigt.push(`${x.title} ${x.body}`); } }, windows: { focusMain: () => {} } } as any);
  const ab = mitFehler("gateway 400: ungueltig");
  await ab.w.tick();
  check(ab.gelesen.join() === "e1,e2" && gezeigt.length === 1 && /Kontaktanfrage gesendet/.test(gezeigt[0]!), "vom Gateway abgelehnt: als gewöhnliche Meldung, das nächste läuft weiter");
  const dauer = mitFehler("gateway 503");
  for (let i = 0; i < 4; i++) await dauer.w.tick();
  const nachVier = dauer.gelesen.length;
  await dauer.w.tick();
  check(nachVier === 0 && dauer.gelesen.join() === "e1,e2" && gezeigt.length === 2, "dauerhaft gestört: nach fünf Versuchen als gewöhnliche Meldung");

  console.log("Verlauf für die Ansprache");
  const { verlaufLaden, protokollFuer } = await load("../src/main/agent/tools/ansprache.ts");
  firma = [person("kl_jan", "Jan Jung"), person("kl_eva", "Berg, Eva")];
  const alle = await verlaufLaden(gwM, "DE_M");
  let va = protokollFuer(alle, { name: "Eva Berg" });
  check(alle.length === 2 && va.stand.personName === "Berg, Eva" && va.eintraege.length === 1 && va.eintraege[0].kanal === "linkedin", "Verlauf der Person, an die geschrieben wird");
  va = protokollFuer(alle, { name: "Otto Neu" });
  check(va.stand === null && va.eintraege.length === 0, "andere Person der Firma: kein fremder Verlauf im Text");
  check(protokollFuer(alle.slice(0, 1), { name: "Otto Neu" }).stand.personName === "Jan Jung", "nur ein Lead bei der Firma: wie bisher");
}

if (fails > 0) { console.log(`\n${fails} Fehler`); process.exit(1); }
console.log("\nKontaktstrecke (Desktop) ok");
