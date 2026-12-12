// Kontaktstrecke in der Web-App: die Faelle strecken_faellig, strecken_melden und
// strecken_auslassen des App-Kanals gegen ein nachgestelltes Gateway. Dazu das Gemeinsame,
// das auch das Fenster nutzt (gleiche Formen wie vor dem Herausziehen aus dem IPC-Modul).
//   ../../node_modules/.bin/tsx scripts/test-app-strecken.mts
import { EventEmitter } from "node:events";

const load = async (p: string) => { const m: any = await import(p); return m.default && typeof m.default === "object" && Object.keys(m.default).length > 0 ? m.default : m; };
const { AppKanal } = await load("../src/core/relais/app-kanal.ts");
const { streckenFuerApp, streckenSchritte, streckenAntwort, fehlerFuerOberflaeche } = await load("../src/main/app/strecken.ts");
const { StreckenClient } = await load("../src/main/kontaktstrecke/client.ts");

let fails = 0;
const check = (ok: boolean, msg: string) => { if (!ok) fails++; console.log(`${ok ? "  ok" : "  FAIL"} ${msg}`); };

// ---- Nachgestelltes Gateway ------------------------------------------------------
const stufen = [
  { id: "vernetzen", name: "Vernetzen", kanal: "linkedin", ausfuehrung: "mensch", nach: null, warteTage: 0, erledigtDurch: ["angefragt"] },
  { id: "brief", name: "Brief", kanal: "brief", ausfuehrung: "ava", nach: "vernetzen", warteTage: 3 },
  { id: "anruf", name: "Anruf", kanal: "telefon", ausfuehrung: "mensch", nach: "brief", warteTage: 4 },
];
const strecke = { id: "ks_1", name: "Akquise", aktiv: true, stufen, kriterien: [], arbeitstage: [1, 2, 3, 4, 5], createdBy: "ben", createdAt: "", updatedAt: "" };
const strecke2 = { id: "ks_2", name: "Messe", aktiv: false, stufen: [{ id: "einladung", name: "Einladung", kanal: "messe", ausfuehrung: "mensch", nach: null, warteTage: 0 }], kriterien: [], arbeitstage: [1, 2, 3, 4, 5], createdBy: "ben", createdAt: "", updatedAt: "" };
const lead = (id: string, firma: string, extra: Record<string, unknown> = {}) => ({
  id, streckeId: "ks_1", companyId: `DE_${id}`, companyName: firma, personId: `p_${id}`, personName: `Person ${id}`, zustaendig: "ben", zustaendigName: "Ben", status: "aktiv", stand: {},
  pausiertBis: null, stoppGrund: null, pruefung: [{ id: "rf", feld: "firma.rechtsform", muss: true, status: "erfuellt", geprueftAm: "2026-12-01" }], score: 71, interesse: null, kontaktgrundlage: { mail: "mutmasslich" }, aktivAb: "2026-12-01", createdAt: "", updatedAt: "",
  ...extra,
});
const eintrag = (l: any, stufe: any, faelligAb: string, entwurf?: any) => ({ lead: l, stufe, zustand: "warten", faelligAb, ...(entwurf !== undefined ? { entwurf } : {}) });

type Aufruf = { pfad: string; method: string; body?: any; query?: any };
const aufrufe: Aufruf[] = [];
let faelligItems: any[] = [];
let verlauf: Record<string, any[]> = {};
let meldeFehler: string | null = null;
const gateway: any = {
  request: async (pfad: string, o: any = {}) => {
    const method = o.method ?? "GET";
    aufrufe.push({ pfad, method, body: o.body, query: o.query });
    if (pfad === "/v1/kontaktstrecke/strecken") return { items: [strecke, strecke2] };
    if (pfad === "/v1/kontaktstrecke/faellig") return { heute: "2026-12-14", items: faelligItems };
    const mLead = /^\/v1\/kontaktstrecke\/leads\/([^/]+)$/.exec(pfad);
    if (mLead && method === "GET") return { lead: lead(mLead[1]!, "x"), aktivitaeten: verlauf[mLead[1]!] ?? [], strecke };
    const mAkt = /^\/v1\/kontaktstrecke\/leads\/([^/]+)\/aktivitaeten$/.exec(pfad);
    if (mAkt && method === "POST") {
      if (meldeFehler) throw new Error(meldeFehler);
      const sperrt = o.body.ergebnis === "widerspruch";
      return {
        aktivitaet: { id: "ka_1", zeitpunkt: "2026-12-14T09:00:00.000Z" },
        lead: lead(mAkt[1]!, "A GmbH", sperrt ? { status: "gestoppt" } : {}),
        neu: true,
        fortschritt: { stufe: o.body.stufe ?? null, wirkung: sperrt ? "sperren" : o.body.ergebnis === "spaeter" ? "pausieren" : null, hinweis: null, gesperrt: sperrt },
      };
    }
    throw new Error(`gateway 404: unbekannt ${method} ${pfad}`);
  },
};

class FakeAgent extends EventEmitter {
  getStatus() { return { ready: true, model: "m", ollamaHost: null, inFlightRequestId: null, inFlightConversationId: null, errorMessage: null }; }
  send() { return { requestId: "r1" }; }
  abort() {}
  answerChoice() {}
  getPendingPrompts() { return []; }
}
let erlaubt = true;
let geleert = 0;
const strecken = streckenFuerApp({ client: new StreckenClient(gateway), erlaubt: () => erlaubt, sperrenGeaendert: () => { geleert++; } });
const kanal = new AppKanal({ agent: new FakeAgent(), gespraeche: { list: () => [], load: () => [], delete: () => true }, senden: () => {}, instanzName: () => "Test-AVA", extras: { strecken } });
const frage = async (art: string, daten: Record<string, unknown> = {}): Promise<{ r?: any; code?: string; text?: string }> => {
  try { return { r: await kanal.anfrage(art, daten) }; } catch (e: any) { return { code: e.code ?? "kein_code", text: e.message }; }
};

// ---- strecken_faellig --------------------------------------------------------------
console.log("strecken_faellig");
const lA = lead("kl_a", "A GmbH", { stand: { anruf: { faelligAb: "2026-12-10", versuche: 2 } } });
const lB = lead("kl_b", "B GmbH");
const lC = lead("kl_c", "C GmbH");
const lM = lead("kl_m", "Messe AG", { streckeId: "ks_2" });
faelligItems = [
  eintrag(lA, stufen[2], "2026-12-12", { zeitpunkt: "2026-12-12T07:00:00.000Z", daten: { entwurf: "Leitfaden:\n1. Anlass nennen", dokumentId: "dok-0123456789" } }),
  eintrag(lM, strecke2.stufen[0], "2026-12-14", null),
  eintrag(lB, stufen[0], "2026-12-13", { zeitpunkt: "2026-12-13T07:00:00.000Z", daten: { entwurf: "  Guten Tag Frau B  ", link: "https://www.linkedin.com/in/bea-b", geheim: "x" } }),
  eintrag(lC, stufen[0], "2026-12-11", { zeitpunkt: "2026-12-11T07:00:00.000Z", daten: { entwurf: "Guten Tag Herr C", link: "javascript:alert(1)" } }),
  eintrag(lC, stufen[1], "2026-12-14", { zeitpunkt: "2026-12-14T07:00:00.000Z", daten: { dokumentId: "dok-abcdef0123" } }),
  { lead: lead("kl_v", "V GmbH"), stufe: stufen[0], zustand: "vorbereiten", faelligAb: "2026-12-14" },
];
aufrufe.length = 0;
let a = await frage("strecken_faellig", { streckeId: "", unbekannt: 1 });
const q = aufrufe.find((x) => x.pfad === "/v1/kontaktstrecke/faellig")?.query ?? {};
check(q.zustand === "warten" && q.mitEntwurf === "true" && q.limit === "100" && q.streckeId === undefined, "fragt nur Wartendes ab, mit Entwurf, höchstens 100 Zeilen; leere Strecke heißt alle");
const h = a.r;
check(h.heute === "2026-12-14" && h.abgeschaltet === undefined && h.gekuerzt === false, "Datum der Gegenstelle, nicht abgeschaltet, nicht gekürzt");
check(JSON.stringify(h.schritte.map((s: any) => `${s.streckeId}:${s.stufe.id}`)) === JSON.stringify(["ks_1:vernetzen", "ks_1:brief", "ks_1:anruf", "ks_2:einladung"]), `Schritte in der Reihenfolge der Strecke: ${h.schritte.map((s: any) => s.stufe.id).join(", ")}`);
check(JSON.stringify(h.strecken) === JSON.stringify([{ id: "ks_1", name: "Akquise", aktiv: true }, { id: "ks_2", name: "Messe", aktiv: false }]), "Strecken mit Namen und Stand");
const [vernetzen, brief, anruf, messe] = h.schritte;
check(vernetzen.stufe.kanalText === "LinkedIn" && JSON.stringify(vernetzen.ereignisse) === JSON.stringify([{ ereignis: "angefragt", text: "Kontaktanfrage gesendet" }]) && vernetzen.ergebnisse.length === 0, "Bestätigung folgt aus der Stufe (erledigtDurch)");
check(anruf.ereignisse.length === 0 && anruf.ergebnisse.map((e: any) => e.ergebnis).join(",") === "erreicht,nicht_erreicht,termin,spaeter,kein_interesse,widerspruch" && anruf.ergebnisse[3].text === "Später melden", "Anruf: Gesprächsergebnisse statt einfacher Bestätigung");
check(JSON.stringify(messe.ereignisse) === JSON.stringify([{ ereignis: "gesendet", text: "Gesendet" }, { ereignis: "erledigt", text: "Erledigt" }]) && messe.stufe.kanalText === "Messe", "unbekannter Kanal: Standard-Bestätigungen und eigener Name");
check(brief.stufe.ausfuehrung === "ava" && brief.ereignisse.length === 0 && brief.ergebnisse.length === 0, "Schritt, den AVA ausführt: keine Bestätigung von Hand");
check(vernetzen.leads.map((l: any) => l.leadId).join(",") === "kl_c,kl_b", "älteste Zeile zuerst");
const zB = vernetzen.leads[1];
check(zB.vorbereitet.entwurf === "Guten Tag Frau B" && zB.vorbereitet.link === "https://www.linkedin.com/in/bea-b" && zB.vorbereitet.am === "2026-12-13T07:00:00.000Z" && !("geheim" in zB.vorbereitet), "Vorbereitetes: Text und Link, Unbekanntes fällt weg");
check(vernetzen.leads[0].vorbereitet.entwurf === "Guten Tag Herr C" && vernetzen.leads[0].vorbereitet.link === undefined, "Link nur http(s)");
check(anruf.leads[0].versuche === 2 && anruf.leads[0].vorbereitet.dokument === true && !JSON.stringify(h).includes("dok-"), "Versuche gezählt; Dokument nur als Hinweis, ohne Kennung");
check(messe.leads[0].vorbereitet === null && !h.schritte.some((s: any) => s.leads.some((l: any) => l.leadId === "kl_v")), "ohne Entwurf kein Vorbereitetes; was AVA noch vorbereitet, erscheint nicht");
check(!/pruefung|score|kontaktgrundlage|zustaendig/.test(JSON.stringify(h)), "schlanke Form: keine Prüfergebnisse, kein Score");

aufrufe.length = 0;
a = await frage("strecken_faellig", { streckeId: "ks_1", limit: 2 });
check(aufrufe.find((x) => x.pfad.endsWith("/faellig"))?.query.streckeId === "ks_1" && a.r.gekuerzt === true, "Filter auf eine Strecke; volle Antwort meldet, dass mehr warten");

// Aelteres Gateway: liefert den Entwurf nicht mit, dann je Lead aus dem Verlauf.
faelligItems = [eintrag(lB, stufen[0], "2026-12-13")];
verlauf = { kl_b: [{ id: "ka_e", leadId: "kl_b", companyId: "DE_kl_b", kanal: "linkedin", ereignis: "entwurf", stufe: "vernetzen", zeitpunkt: "2026-12-13T07:00:00.000Z", erfasstVon: "ava", actorId: "ben", daten: { entwurf: "Aus dem Verlauf" } }] };
aufrufe.length = 0;
a = await frage("strecken_faellig");
check(a.r.schritte[0].leads[0].vorbereitet.entwurf === "Aus dem Verlauf" && aufrufe.some((x) => x.pfad === "/v1/kontaktstrecke/leads/kl_b"), "älteres Gateway: Vorbereitetes kommt aus dem Verlauf des Leads");

// Sehr viele lange Texte: die Antwort bleibt unter der Grenze des Relais.
faelligItems = Array.from({ length: 45 }, (_, i) => eintrag(lead(`kl_${i}`, `Firma ${i}`), stufen[0], "2026-12-14", { zeitpunkt: "2026-12-14T07:00:00.000Z", daten: { entwurf: "x".repeat(39_000), link: "https://example.org/p" } }));
a = await frage("strecken_faellig");
const lang = a.r.schritte[0].leads;
const mitText = lang.filter((l: any) => typeof l.vorbereitet.entwurf === "string").length;
check(mitText === 38 && lang.filter((l: any) => l.vorbereitet.textFehlt === true && l.vorbereitet.entwurf === undefined && l.vorbereitet.link).length === 7 && JSON.stringify(a.r).length < 2_000_000, `Textmenge gedeckelt: ${mitText} Texte gehen mit, der Rest ist gekennzeichnet und behält den Link`);

a = await frage("strecken_faellig", { limit: 9999 });
check(a.code === "ungueltig" && !!a.text, `ungültiger Filter wird abgelehnt: ${a.text}`);

// ---- strecken_melden ---------------------------------------------------------------
console.log("strecken_melden");
aufrufe.length = 0;
a = await frage("strecken_melden", { leadId: "kl_a", meldung: { kanal: "telefon", ereignis: "ergebnis", stufe: "anruf", ergebnis: "spaeter", wiedervorlage: "2026-12-28", notiz: "", beleg: "erfunden", zeitpunkt: "2020-01-01T00:00:00Z", daten: { entwurf: "x" }, erfasstVon: "ava", actorId: "fremd" } });
let body = aufrufe.find((x) => x.pfad.endsWith("/aktivitaeten"))?.body ?? {};
check(JSON.stringify(Object.keys(body).sort()) === JSON.stringify(["ereignis", "erfasstVon", "ergebnis", "kanal", "stufe", "wiedervorlage"]), `ans Gateway geht nur Geprüftes: ${Object.keys(body).sort().join(", ")}`);
check(body.erfasstVon === "mitglied" && body.wiedervorlage === "2026-12-28", "immer als Mitglied erfasst; Beleg, Zeitpunkt und freie Daten sind verworfen");
check(a.r.neu === true && a.r.fortschritt.wirkung === "pausieren" && a.r.satz === "Der Lead ruht bis zur Wiedervorlage." && !("lead" in a.r), "Ergebnis schlank, mit Satz zur Wirkung");
a = await frage("strecken_melden", { leadId: "kl_a", meldung: { kanal: "telefon", ereignis: "ergebnis", stufe: "anruf", ergebnis: "widerspruch" } });
check(geleert === 1 && a.r.fortschritt.gesperrt === true && /Kontaktsperre gesetzt/.test(a.r.satz), "Widerspruch: Sperre gemeldet, Zwischenspeicher der Sperr-Abfrage geleert");
aufrufe.length = 0;
a = await frage("strecken_melden", { leadId: "kl_a", meldung: { kanal: "Mail Eins", ereignis: "gesendet" } });
check(a.code === "ungueltig" && /Kurzname/.test(a.text ?? "") && aufrufe.length === 0, "ungültiger Kanal: abgelehnt, nichts geht ans Gateway");
a = await frage("strecken_melden", { meldung: { kanal: "mail", ereignis: "gesendet" } });
check(a.code === "ungueltig" && aufrufe.length === 0, "ohne Lead: abgelehnt");
a = await frage("strecken_melden", { leadId: "kl_a", meldung: { kanal: "mail", ereignis: "gesendet", wiedervorlage: "morgen" } });
check(a.code === "ungueltig" && /JJJJ-MM-TT/.test(a.text ?? "") && aufrufe.length === 0, "Wiedervorlage nur als Datum");
meldeFehler = "gateway 409: Für diese Firma besteht eine Kontaktsperre. [gesperrt]";
a = await frage("strecken_melden", { leadId: "kl_a", meldung: { kanal: "mail", ereignis: "gesendet" } });
check(a.code === "fehler" && a.text === "Für diese Firma besteht eine Kontaktsperre.", `Ablehnung des Gateways kommt als Satz an: ${a.text}`);
meldeFehler = "Server nicht erreichbar (ECONNRESET) — POST /v1/kontaktstrecke/leads/kl_a/aktivitaeten. Bitte Internetverbindung prüfen und erneut versuchen.";
a = await frage("strecken_melden", { leadId: "kl_a", meldung: { kanal: "mail", ereignis: "gesendet" } });
check(/gerade nicht erreichbar/.test(a.text ?? "") && !/ECONNRESET|\/v1\//.test(a.text ?? ""), "Netzfehler ohne technische Einzelheiten");
meldeFehler = null;

// ---- strecken_auslassen ------------------------------------------------------------
console.log("strecken_auslassen");
aufrufe.length = 0;
a = await frage("strecken_auslassen", { leadId: "kl_b", kanal: "linkedin", stufe: "vernetzen", grund: "  schon persönlich gesprochen ", ereignis: "gesendet", beleg: "x" });
body = aufrufe.find((x) => x.pfad === "/v1/kontaktstrecke/leads/kl_b/aktivitaeten")?.body ?? {};
check(body.ereignis === "uebersprungen" && body.notiz === "schon persönlich gesprochen" && body.stufe === "vernetzen" && body.kanal === "linkedin" && body.erfasstVon === "mitglied" && !("beleg" in body), "auslassen: Ereignis „uebersprungen“ mit Grund, als Mitglied");
check(a.r.neu === true && a.r.satz === null, "Ergebnis wie beim Bestätigen");
aufrufe.length = 0;
a = await frage("strecken_auslassen", { leadId: "kl_b", kanal: "linkedin", stufe: "vernetzen", grund: "   " });
check(a.code === "ungueltig" && a.text === "Bitte einen Grund angeben." && aufrufe.length === 0, "ohne Grund: abgelehnt, nichts festgehalten");
a = await frage("strecken_auslassen", { leadId: "kl_b", kanal: "linkedin", grund: "x" });
check(a.code === "ungueltig" && aufrufe.length === 0, "ohne Stufe: abgelehnt");

// ---- Organisations-Vorgabe „workflows“ abgeschaltet ---------------------------------
console.log("abgeschaltet");
erlaubt = false;
aufrufe.length = 0;
a = await frage("strecken_faellig", { streckeId: "ks_1" });
check(a.r.abgeschaltet === true && a.r.schritte.length === 0 && a.r.strecken.length === 0 && /^\d{4}-\d{2}-\d{2}$/.test(a.r.heute) && aufrufe.length === 0, "nichts anzeigen: leere Antwort mit Kennzeichen, kein Abruf");
a = await frage("strecken_melden", { leadId: "kl_a", meldung: { kanal: "mail", ereignis: "gesendet" } });
const b = await frage("strecken_auslassen", { leadId: "kl_a", kanal: "mail", stufe: "opener", grund: "x" });
check(a.code === "kein_zugriff" && b.code === "kein_zugriff" && /abgeschaltet/.test(a.text ?? "") && aufrufe.length === 0, "nichts ausführen: Bestätigen und Auslassen werden abgelehnt, kein Aufruf");
erlaubt = true;

// ---- AVA ohne diese Faehigkeit --------------------------------------------------------
console.log("ohne die Fähigkeit");
const ohne = new AppKanal({ agent: new FakeAgent(), gespraeche: { list: () => [], load: () => [], delete: () => true }, senden: () => {}, instanzName: () => "Alt", extras: {} });
let code = "";
try { await ohne.anfrage("strecken_faellig", {}); } catch (e: any) { code = e.code; }
check(code === "nicht_verfuegbar", "fehlt die Fähigkeit, antwortet der Kanal „nicht verfügbar“");

// ---- Das Gemeinsame, wie es das Fenster nutzt ----------------------------------------
console.log("gemeinsam mit dem Fenster");
const gemeinsam = streckenSchritte(new StreckenClient(gateway), { sperrenGeaendert: () => { geleert++; } });
faelligItems = [
  eintrag(lB, stufen[0], "2026-12-13", { zeitpunkt: "2026-12-13T07:00:00.000Z", daten: { entwurf: "Guten Tag Frau B", dokumentId: "dok-0123456789" } }),
  { lead: lead("kl_v", "V GmbH"), stufe: stufen[0], zustand: "vorbereiten", faelligAb: "2026-12-14" },
];
aufrufe.length = 0;
let f: any = await gemeinsam.faellig({ streckeId: "ks_1", limit: 500 });
check(aufrufe[0]!.query.limit === "500" && aufrufe[0]!.query.mitEntwurf === "true" && aufrufe[0]!.query.zustand === undefined && f.items.length === 2, "Fenster: alle Zustände, eigenes Limit, mit Entwurf");
check(f.items[0].lead.score === 71 && f.items[0].vorbereitet.entwurf === "Guten Tag Frau B" && f.items[0].vorbereitet.dokumentId === "dok-0123456789" && !("entwurf" in f.items[0]) && !("vorbereitet" in f.items[1]), "Fenster: voller Lead, Vorbereitetes mit Dokument-Kennung, nur an wartenden Zeilen");
aufrufe.length = 0;
f = await gemeinsam.faellig({ mitVorbereitetem: false });
check(aufrufe[0]!.query.mitEntwurf === undefined && aufrufe[0]!.query.limit === "200" && "entwurf" in f.items[0], "Fenster: ohne Vorbereitetes bleibt die Antwort des Gateways unverändert");
const m: any = await gemeinsam.melden("kl_a", { kanal: "mail", ereignis: "gesendet", stufe: "", klasse: "interesse" });
check(m.lead.id === "kl_a" && m.neu === true && m.fortschritt.gesperrt === false && aufrufe.at(-1)!.body.klasse === "interesse" && !("stufe" in aufrufe.at(-1)!.body), "Fenster: Antwort mit Lead; leere Felder gelten als nicht angegeben");
let abgelehnt = "";
try { await gemeinsam.melden("kl_a", { kanal: "mail", ereignis: "gesendet", klasse: "erfunden" }); } catch (e) { abgelehnt = fehlerFuerOberflaeche(e).error; }
check(!!abgelehnt && fehlerFuerOberflaeche(new Error("gateway 403: ")).error === "Dafür fehlt dir die Berechtigung." && fehlerFuerOberflaeche(new Error("not signed in")).status === 401, "Fehlertexte wie bisher");
const zu = await streckenAntwort(() => false, async () => { throw new Error("darf nicht laufen"); });
const auf = await streckenAntwort(() => true, async () => 7);
check(zu.error === "Dieser Bereich ist in deiner Organisation abgeschaltet." && zu.status === 403 && auf.daten === 7, "abgeschaltet antwortet mit einem Satz und führt nichts aus; sonst kommen die Daten");

if (fails > 0) { console.log(`\n${fails} Fehler`); process.exit(1); }
console.log("\nKontaktstrecke (Web-App) ok");
