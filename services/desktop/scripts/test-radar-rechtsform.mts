// Rechtsform im Idealkundenprofil (Umsetzungskatalog 2026-12-13, B33).
//   ../../node_modules/.bin/tsx scripts/test-radar-rechtsform.mts
//
// Echter Profilspeicher, Firmensitz, Suche, Bewertung und Liste gegen ein nachgestelltes Gateway;
// Karte, lokales Embedding und KI-Modell sind durch feste Antworten ersetzt.
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const load = async (p: string) => { const m: any = await import(p); return m.default && typeof m.default === "object" && Object.keys(m.default).length > 0 ? m.default : m; };
process.env.AVA_DATA_DIR = mkdtempSync(join(tmpdir(), "ava-rechtsform-"));
const { setPlatform } = await load("../src/core/platform.ts");
const { createNodePlatform } = await load("../src/core/platform-node.ts");
setPlatform(createNodePlatform());
const { IcpStore } = await load("../src/main/agent/icp-store.ts");
const { Firmensitz } = await load("../src/main/discovery/firmensitz.ts");
const { MatchStore } = await load("../src/main/discovery/match-store.ts");
const { runMatch, hashText } = await load("../src/main/discovery/matcher.ts");
const { runDiscoveryScan } = await load("../src/main/discovery/scan.ts");
const { kandidatenRangliste } = await load("../src/main/discovery/list.ts");
const { besteUebernehmen } = await load("../src/main/discovery/beste.ts");
const { buildIcpTools } = await load("../src/main/agent/tools/icp.ts");
const { icpAusText } = await load("../src/main/discovery/icp-assistant.ts");
const { avaKontextText } = await load("../src/core/relais/ava-kontext.ts");
const Z = await load("../src/shared/radar-ziel.ts");

let fails = 0;
const check = (ok: boolean, msg: string) => { if (!ok) fails++; console.log(`${ok ? "  ok" : "  FAIL"} ${msg}`); };
const dir = () => mkdtempSync(join(tmpdir(), "ava-rechtsform-"));
const sitz = (ort: string | null) => ({ ort: () => ort, ermitteln: async () => ort });
globalThis.fetch = (async (url: any) => new Response(JSON.stringify(String(url).includes("overpass") ? { elements: [] } : { embeddings: [[1, 0]] }), { status: 200 })) as typeof fetch;

console.log("Idealkundenprofil");
{
  const leer = new IcpStore(dir(), sitz("Bielefeld"));
  check(!leer.isSet() && leer.fehlendeFelder().length === 1 && /mindestens ein Kriterium/.test(leer.fehlendeFelder()[0]), "ohne Kriterium: der Radar startet nicht");
  leer.set({ orte: ["Kassel"], radiusKm: 20, ausschluesse: "keine Agenturen" });
  check(!leer.isSet(), "Ort und Ausschlüsse allein sagen noch nicht, wer passt");
  for (const patch of [{ branchen: ["Maschinenbau"] }, { groesse: "20-200 Mitarbeiter" }, { rechtsformen: ["GmbH"] }, { merkmale: ["eigene Produktion"] }, { angebot: "Software" }, { beschreibung: "Mittelstand in OWL" }]) {
    const p = new IcpStore(dir(), sitz("Bielefeld"));
    p.set(patch);
    check(p.isComplete() && p.suchOrte()[0] === "Bielefeld", `ein Kriterium genügt, gesucht wird am Firmensitz: ${Object.keys(patch)[0]}`);
  }
  const ohneSitz = new IcpStore(dir(), sitz(null));
  ohneSitz.set({ rechtsformen: ["GmbH"] });
  check(!ohneSitz.isComplete() && /Ort/.test(ohneSitz.fehlendeFelder()[0]), "Firmensitz unbekannt: nach dem Ort fragen statt raten");

  const p = new IcpStore(dir(), sitz(null));
  p.set({ beschreibung: "Maschinenbauer der Region", branchen: ["Maschinenbau"], orte: ["Bielefeld"], radiusKm: 30 });
  const vorher = p.bewertungsText();
  // Woertlich der Text vor B33: Weicht er ab, verlieren alle Nutzer mit dem Update ihre Punkte.
  check(vorher === "Maschinenbauer der Region\nBranchen: Maschinenbau.\nRegion: Bielefeld (Umkreis 30 km)." && p.renderText() === vorher, "bestehende Profile behalten ihren Text und damit ihre Punkte");
  p.set({ rechtsformen: ["AG", "gmbh", "Quatsch"] as any });
  check(JSON.stringify(p.get().rechtsformen) === JSON.stringify(["GmbH", "AG"]) && p.bewertungsText() === vorher && /Nur diese Rechtsformen: GmbH, AG/.test(p.renderText()), "Rechtsform steht im Profil, aber nicht im Text für die KI");
  check(p.rechtsformvorgabe().allein === false && leer.rechtsformvorgabe().formen.length === 0, "mit Beschreibung entscheidet die Rechtsform nicht allein");
}

console.log("Firmensitz");
{
  const orte: Record<string, { name: string; plz: string[] }> = { "32545": { name: "Bad Oeynhausen", plz: ["32545", "32547"] }, Bielefeld: { name: "Bielefeld", plz: ["33602"] }, Wien: { name: "Wien", plz: ["1010"] } };
  const bau = (o: { email?: string | null; website?: string | null; impressum?: object | null; ordner?: string; altesGateway?: boolean }) => {
    const gelesen: string[] = [];
    const s = new Firmensitz({
      dir: o.ordner ?? dir(),
      email: () => (o.email === undefined ? "jo@muster.de" : o.email),
      impressum: async (d: string) => { gelesen.push(d); return o.impressum === undefined ? { ort: "Bad", plz: "32545", url: "" } : o.impressum; },
      gateway: { request: async (pfad: string) => {
        if (pfad === "/v1/onboarding/start") return { stand: o.website ? { website: o.website } : null };
        const near = new URL(pfad, "http://x").searchParams.get("near")!;
        const t = o.altesGateway && /^\d/.test(near) ? undefined : orte[near];
        if (!t) throw new Error("gateway 404");
        return { origin: t };
      } },
    } as any);
    return { s, gelesen };
  };
  const ordner = dir();
  const a = bau({ ordner });
  check((await a.s.ermitteln()) === "Bad Oeynhausen" && a.gelesen[0] === "muster.de", "aus „32545 Bad …“ im Impressum wird Bad Oeynhausen");
  const b = bau({ ordner });
  check((await b.s.ermitteln()) === "Bad Oeynhausen" && b.gelesen.length === 0, "beim nächsten Start gemerkt, ohne neuen Abruf");
  const web = bau({ email: "jo@gmail.com", website: "https://www.eigene-firma.de/" });
  await web.s.ermitteln();
  check(web.gelesen[0] === "eigene-firma.de", "mit Gmail angemeldet: die Website aus der Start-Analyse zählt");
  for (const email of ["jo@gmail.com", "jo@t-online.de", null]) {
    const x = bau({ email });
    check((await x.s.ermitteln()) === null && x.gelesen.length === 0, `kein Firmensitz aus ${email ?? "einer fehlenden Anmeldung"}`);
  }
  check((await bau({ impressum: { ort: "Bielefeld", plz: "33602", url: "" }, altesGateway: true }).s.ermitteln()) === "Bielefeld", "kennt der Server keine Postleitzahlen, zählt der Ortsname");
  check((await bau({ email: "jo@muster.at", impressum: { ort: "Wien", plz: "1010", url: "" } }).s.ermitteln()) === "Wien (AT)", "Österreich mit Landeskürzel");
  const nichts = bau({ impressum: null });
  await nichts.s.ermitteln();
  await nichts.s.ermitteln();
  check(nichts.gelesen.length === 1, "ohne Impressum nicht bei jedem Takt neu versuchen");
}

// ---- Gateway mit Rechtsformen --------------------------------------------------------

const BI = { lat: 52.02, lon: 8.53 };
type K = { id: string; form: string | null; gelesen?: boolean; impressum?: boolean; impressumGrund?: string; profilFehler?: string; ort?: { lat: number; lon: number } };
function gateway(firmen: K[]) {
  const pfade: string[] = [];
  const google: string[] = [];
  return {
    pfade, google,
    request: async (pfad: string, opts: any = {}) => {
      pfade.push(decodeURIComponent(pfad.replace(/\+/g, " ")));
      const u = new URL(pfad, "http://x");
      const zeile = (f: K) => ({ discoveryId: f.id, name: f.id, country: "DE", city: "Bielefeld", ...(f.ort ?? BI), plz: null, domain: f.id, category: null, source: "osm", masterCompanyId: null, profiledAt: f.gelesen === false ? null : "2026-12-26T08:00:00.000Z", profilFehler: f.profilFehler ?? null, inMeinerListe: false, impressumGelesen: f.impressum ?? null, ...(f.impressumGrund ? { impressumGrund: f.impressumGrund } : {}) });
      if (u.pathname === "/v1/geo/places") return { origin: { name: "Bielefeld", kreis: "", ...BI, plz: ["33602"] }, places: ["Bielefeld", "Herford", "Gütersloh"].map((name) => ({ name, plz: ["1"] })), bbox: { minLat: 51.9, maxLat: 52.1, minLon: 8.4, maxLon: 8.6 } };
      if (u.pathname === "/v1/discovery/candidates") return { naechsteSeite: null, candidates: firmen.map((f) => ({ ...zeile(f), ...(u.searchParams.get("rechtsform") ? { rechtsform: f.form } : {}) })) };
      if (u.pathname === "/v1/discovery/candidates/nachschlagen") return { candidates: opts.body.discoveryIds.map((id: string) => ({ ...zeile(firmen.find((f) => f.id === id)!), profileText: id, embedding: [1, 0] })) };
      if (u.pathname === "/v1/discovery/dismissals") return { dismissals: [] };
      if (u.pathname === "/v1/discovery/scans") return { scanId: "s", maxCandidatesPerScan: 300, serpBudget: 30 };
      if (u.pathname === "/v1/discovery/scans/s/candidates") return { added: 0, updated: 0, capped: 0, known: {} };
      if (u.pathname === "/v1/discovery/register-candidates") return { candidates: [], naechster: null };
      if (u.pathname === "/v1/proxy/valueserp") { google.push(opts.body.q); return { places_results: [], organic_results: [] }; }
      if (u.pathname === "/v1/companies/zuordnen") return { ergebnisse: opts.body.firmen.map((x: any) => ({ companyId: `R_${x.discoveryId}`, name: x.discoveryId, ort: "Bielefeld", stufe: "exakt", mehrdeutig: [], hinweis: null, rechtsform: firmen.find((f) => f.id === x.discoveryId)!.form ?? "GmbH", inMeinerListe: false })) };
      if (u.pathname === "/v1/imports/by-ids") return { transactionId: "tx", nichtGefunden: [], ruhend: 0 };
      if (u.pathname === "/v1/discovery/decisions") return { saved: 1 };
      throw new Error(`gateway 404: ${pfad}`);
    },
  };
}
let ki: string[] = [];
let kiAntwort: ((o: any) => string) | null = null;
const providers: any = {
  getStatus: () => ({ ready: true, kind: "openai" }),
  getProducerModelOverride: () => null,
  streamChat: async function* (o: any) {
    const text = o.messages.map((m: any) => m.content).join("\n");
    ki.push(text);
    yield { contentDelta: kiAntwort ? kiAntwort(o) : JSON.stringify({ bewertungen: [...text.matchAll(/^- id: (\S+)/gm)].map((m) => ({ id: m[1], score: 80, begruendung: "Passt gut." })) }) };
    yield { done: true };
  },
};
const FIRMEN: K[] = [
  { id: "gmbh.de", form: "GmbH" },
  { id: "gmbh-ungelesen.de", form: "GmbH", gelesen: false },
  { id: "ag.de", form: "AG" },
  { id: "unklar.de", form: null },
  { id: "gmbh-hamburg.de", form: "GmbH", ort: { lat: 53.55, lon: 10 } },
];
const { suchgebiete } = await load("../src/main/discovery/suchgebiet.ts");
const liste = async (gw: any, store: any, icp: any, o: object = {}): Promise<any> => kandidatenRangliste(gw, store, { limit: 100, vorgabe: icp.rechtsformvorgabe(), gebiete: await suchgebiete(gw, icp.suchgebiet()), ...o });
const zeile = (l: any, id: string) => l.rows.find((r: any) => r.discoveryId === id);

console.log("Bewerten: Rechtsform und weitere Kriterien");
{
  const gw = gateway(FIRMEN);
  const store = new MatchStore(dir());
  const icp = new IcpStore(dir(), sitz(null));
  icp.set({ beschreibung: "Maschinenbauer der Region", orte: ["Bielefeld"], radiusKm: 30 });
  await runMatch(gw, providers, icp, store);
  check(Object.keys(store.getAll()).sort().join() === "ag.de,gmbh.de,unklar.de", "ohne Vorgabe: alle gelesenen im Umkreis");
  const hash = store.getIcpHash();
  ki = [];
  icp.set({ rechtsformen: ["GmbH"] });
  const nachher: any = await runMatch(gw, providers, icp, store);
  check(ki.length === 0 && nachher.bewertet === 0 && store.getIcpHash() === hash, "Häkchen gesetzt: keine Punkte verworfen, nichts neu bezahlt");
  const l = await liste(gw, store, icp);
  check(zeile(l, "ag.de").matchScore === null && Z.ohnePunkteText(zeile(l, "ag.de").ohnePunkte, zeile(l, "ag.de").ohnePunkteGrund) === "Andere Rechtsform (AG) als in deinem Idealkundenprofil, wird nicht bewertet.", "AG ohne Punkte, mit Grund");
  check(l.rows.filter(Z.istPassend).map((r: any) => r.discoveryId).join() === "gmbh.de" && l.rows.filter(Z.passtBisAufRechtsform).map((r: any) => r.discoveryId).join() === "unklar.de", "passend ist nur die GmbH; die unklare zählt eigens");
  check(l.ohnePunkte.andere_rechtsform === 1 && Z.ohnePunkteZahlen(l.ohnePunkte).includes("1 mit anderer Rechtsform"), `Zahlen: ${Z.ohnePunkteZahlen(l.ohnePunkte).join(", ")}`);
  check((await liste(gw, store, icp, { rechtsformen: ["AG"] })).rows.map((r: any) => `${r.discoveryId} ${r.matchScore}`).join() === "ag.de 80", "„zeig mir nur AGs“ im Chat geht dem Profil vor");
  icp.set({ rechtsformen: [] });
  check(zeile(await liste(gw, store, icp), "ag.de").matchScore === 80, "Auswahl aufgehoben: die Punkte sind wieder da");

  const neu = new MatchStore(dir());
  icp.set({ rechtsformen: ["GmbH"] });
  const r: any = await runMatch(gw, providers, icp, neu);
  check(!("ag.de" in neu.getAll()) && !ki.some((t) => t.includes("id: ag.de")), "andere Rechtsform geht nicht an die KI");
  check("unklar.de" in neu.getAll() && r.ergebnisse.map((e: any) => e.discoveryId).join() === "gmbh.de" && r.bewertet === 2, "unklare wird bewertet, aber nicht als Treffer gemeldet");
}

console.log("Bewerten: nur die Rechtsform");
{
  const gw = gateway(FIRMEN);
  const store = new MatchStore(dir());
  const icp = new IcpStore(dir(), sitz("Bielefeld"));
  icp.set({ rechtsformen: ["GmbH"] });
  ki = [];
  const r: any = await runMatch(gw, providers, icp, store);
  check(ki.length === 0 && r.bewertet === 2 && store.getAll()["gmbh.de"].score === 100 && "gmbh-ungelesen.de" in store.getAll(), "GmbHs im Umkreis passen, ohne KI und ohne gelesene Website");
  const l = await liste(gw, store, icp);
  check(zeile(l, "unklar.de").ohnePunkte === "rechtsform_ausstehend" && zeile(l, "gmbh-hamburg.de").ohnePunkte === "ausserhalb", "unklare und weit entfernte bleiben ohne Punkte");
  icp.set({ rechtsformen: ["AG"] });
  await runMatch(gw, providers, icp, store);
  check((await liste(gw, store, icp)).rows.filter(Z.istPassend).map((x: any) => x.discoveryId).join() === "ag.de", "umgestellt auf AG: nur noch die AG passt");
  icp.set({ rechtsformen: ["GmbH"], radiusKm: 5 });
  await runMatch(gw, providers, icp, store);
  check(!("ag.de" in store.getAll()) && "gmbh.de" in store.getAll(), "anderes Suchgebiet: neu bewertet");
  icp.set({ beschreibung: "Maschinenbauer der Region" });
  await runMatch(gw, providers, icp, store);
  check(store.getAll()["gmbh.de"].score === 80 && store.getIcpHash() === hashText(icp.bewertungsText()), "mit Beschreibung urteilt wieder die KI");
  const ohneOrt = new IcpStore(dir(), sitz(null));
  ohneOrt.set({ rechtsformen: ["GmbH"] });
  check(/fehlt ein Ort/.test(((await runMatch(gw, providers, ohneOrt, new MatchStore(dir()))) as any).error ?? ""), "ohne Ort und Firmensitz: keine Bewertung über ganz Deutschland");
}

console.log("Wie weit ist die Prüfung der Rechtsform? (PM-2026-0085)");
{
  const firmen: K[] = [
    { id: "ungelesen.de", form: null, gelesen: false },
    { id: "altes-profil.de", form: null },
    { id: "geprueft.de", form: null, impressum: true },
    { id: "ohne-impressum.de", form: null, impressum: false, impressumGrund: "auf der Website wurde kein Impressum gefunden" },
    { id: "tot.de", form: null, gelesen: false, profilFehler: "Website nicht erreichbar (https und http)" },
    { id: "ki-aus.de", form: null, gelesen: false, profilFehler: "KI: 503" },
    { id: "gmbh.de", form: "GmbH", gelesen: false },
  ];
  const erwartet: Record<string, string> = {
    "ungelesen.de": "Rechtsformprüfung ausstehend",
    "altes-profil.de": "Rechtsformprüfung ausstehend",
    "geprueft.de": "Rechtsform nicht erkennbar: Im Impressum steht keine eindeutige",
    "ohne-impressum.de": "Rechtsform nicht prüfbar: auf der Website wurde kein Impressum gefunden",
    "tot.de": "Rechtsform nicht prüfbar: die Website ist nicht erreichbar",
    "ki-aus.de": "Rechtsformprüfung ausstehend",
    "gmbh.de": "Rechtsform bekannt",
  };
  const icp = new IcpStore(dir(), sitz("Bielefeld"));
  icp.set({ rechtsformen: ["GmbH"] });
  const l = await liste(gateway(firmen), new MatchStore(dir()), icp);
  for (const [id, text] of Object.entries(erwartet)) {
    const z = zeile(l, id);
    check(Z.rechtsformStandText(z.rechtsformStand, z.rechtsformGrund) === text, `${id}: ${Z.rechtsformStandText(z.rechtsformStand, z.rechtsformGrund)}`);
  }
  const satz = (id: string) => Z.ohnePunkteText(zeile(l, id).ohnePunkte, zeile(l, id).ohnePunkteGrund);
  check(satz("altes-profil.de") === "Rechtsformprüfung ausstehend: Das Impressum wird noch gelesen." && satz("geprueft.de") === "Rechtsform nicht erkennbar: Im Impressum steht keine eindeutige. Deshalb gibt es keine Punkte.", `in der Tabelle: ${satz("altes-profil.de")} / ${satz("geprueft.de")}`);
  check(l.ohnePunkte.rechtsform_ausstehend === 3 && l.ohnePunkte.rechtsform_offen === 3, `Zahlen: ${Z.ohnePunkteZahlen(l.ohnePunkte).join(", ")}`);
}

console.log("Impressum lesen");
{
  const I = await load("../src/main/discovery/impressum.ts");
  const name = (html: string, n: string, domain: string) => I.firmennameAusImpressum(I.htmlZeilen(html), { name: n, domain });
  check(name("<h1>Impressum</h1><p>Angaben gemäß § 5 TMG</p><p>Müller Metallbau GmbH<br>Weg 5</p>", "Müller Metallbau", "mueller-metallbau.de") === "Müller Metallbau GmbH", "der Name steht unter den Pflichtangaben");
  check(name("<h1>Impressum</h1><p>Elbgold Handels GmbH &amp; Co. KG</p><p>vertreten durch die Elbgold Verwaltungs GmbH</p>", "Kaffeerösterei", "kaffeezeit.de") === "Elbgold Handels GmbH & Co. KG", "Marke statt Firmenname: Es zählt der Betreiber der Seite");
  check(name("<h1>Impressum</h1><p>Max Mustermann</p><p>Hauptstr. 1</p><p>Umsetzung:</p><p>Pixel GmbH</p>", "Malerbetrieb Mustermann", "maler-mustermann.de") === null, "die Agentur ist nicht die Firma");
  check(name("<h1>Impressum</h1><p>Verantwortlich für den Inhalt: Beispiel UG (haftungsbeschränkt)</p>", "Beispiel", "beispiel.de") === "Beispiel UG (haftungsbeschränkt)", "Vorsatz vor dem Namen stört nicht");
  check(I.nenntRechtsform("DENIOS SE") && !I.nenntRechtsform("SE Handel") && !I.nenntRechtsform("Muster"), "Initialen am Anfang sind keine Rechtsform");

  const N = await load("../src/main/discovery/impressum-nachlesen.ts");
  const gw = gateway([{ id: "altes-profil.de", form: null }, { id: "zuerst.de", form: null }, { id: "geprueft.de", form: null, impressum: true }, { id: "ungelesen.de", form: null, gelesen: false }, { id: "ag.de", form: "AG" }, { id: "kaputt.de", form: null }, { id: "weit-weg.de", form: null, ort: { lat: 53.55, lon: 10 } }]);
  const gemeldet: Record<string, any> = {};
  const echt = gw.request;
  gw.request = async (pfad: string, opts: any = {}) => (pfad.endsWith("/impressum") ? ((gemeldet[pfad.split("/").at(-2)!] = opts.body), { gemerkt: true }) : echt(pfad, opts));
  const besucht: string[] = [];
  const { suchgebiete } = await load("../src/main/discovery/suchgebiet.ts");
  const gebiete = await suchgebiete(gw, { orte: ["Bielefeld"], radiusKm: 30 });
  const lauf = (rechtsformen: string[]) => N.impressumNachlesen({
    gateway: gw, rechtsformen, gebiete, punkte: { "zuerst.de": { score: 90 } }, shouldStop: () => false, shouldPause: () => false,
    pruefen: async (domain: string) => { besucht.push(domain); if (domain === "kaputt.de") throw new Error("kaputt"); return domain === "zuerst.de" ? { gelesen: true, zeilen: ["Impressum", "Zuerst GmbH"], grund: null } : { gelesen: false, zeilen: [], grund: "auf der Website wurde kein Impressum gefunden" }; },
  });
  check((await lauf([])) === 0 && besucht.length === 0, "ohne verlangte Rechtsform wird nichts nachgelesen");
  const n = await lauf(["GmbH"]);
  check(n === 1 && besucht[0] === "zuerst.de" && [...besucht].sort().join() === "altes-profil.de,kaputt.de,zuerst.de", `nachgelesen, wo noch niemand nachgesehen hat, die besten zuerst (${besucht.join(", ")})`);
  check(gemeldet["zuerst.de"].firmenname === "Zuerst GmbH" && gemeldet["altes-profil.de"].gelesen === false && !("kaputt.de" in gemeldet), "Ergebnis steht im Bestand; ein Fehler hält die anderen nicht auf");
}

console.log("Suchen");
{
  const gw = gateway([]);
  await runDiscoveryScan(gw as any, null, { ort: "Bielefeld", radiusKm: 30, branchen: [], icpText: "", rechtsformen: ["GmbH", "GmbH & Co. KG"] });
  check(gw.google.length > 0 && gw.google.every((q) => /^GmbH( & Co\. KG)? (Bielefeld|Herford|Gütersloh)$/.test(q)), `nur die Rechtsform bekannt: ${gw.google.slice(0, 3).join(" | ")}`);
  check(gw.pfade.some((p) => p.startsWith("/v1/discovery/register-candidates") && p.includes("rechtsformen=GmbH,GmbH & Co. KG")), "das Register liefert nur die gewünschten Formen");
  const alt = gateway([]);
  await runDiscoveryScan(alt as any, null, { ort: "Bielefeld", radiusKm: 30, branchen: ["Maschinenbau"] });
  check(alt.google.every((q) => q.startsWith("Maschinenbau ")) && !alt.pfade.some((p) => p.includes("rechtsformen")), "ohne Vorgabe wie bisher");
}

console.log("Profilwechsel mitten in der Suche (PM-2026-0084)");
{
  const { RadarSupervisor } = await load("../src/main/discovery/radar-supervisor.ts");
  const icp = new IcpStore(dir(), sitz("Bielefeld"));
  icp.set({ rechtsformen: ["GmbH"], orte: ["Bielefeld"], radiusKm: 30 });
  let gelesen = 0;
  const lauf = (aendern: boolean) => {
    const sup: any = new RadarSupervisor({
      gateway: gateway([]), providers, icp, matchStore: new MatchStore(dir()), customerStore: { list: () => [] }, radarAlerts: { emit: () => {} },
      profileWorker: { drain: async () => { gelesen++; if (aendern) { icp.set({ orte: ["Herford"] }); sup.profilGeaendert(); } return { profiliert: 0 }; } },
      isSignedIn: () => true, getTier: () => "pro", onAudit: () => {},
    } as any, dir());
    return sup;
  };
  const a = lauf(true);
  a.setConfigInternal({ enabled: true });
  a.start();
  let danach = 0;
  a.tick = async () => { danach++; };
  const satz = await a.runNow("manuell");
  check(/geändertes Idealkundenprofil/.test(satz) && a.stand().pause === null && a.heute().suchen === 0, `die Suche nach dem alten Profil zählt nicht für das neue: ${satz}`);
  await new Promise((r) => setTimeout(r, 1_300));
  a.stop();
  check(danach === 1 && gelesen === 1, "gleich danach geht es mit dem neuen Profil weiter");
  const b = lauf(false);
  b.setConfigInternal({ enabled: true });
  const ohne = await b.runNow("manuell");
  check(/Keine neuen Firmen/.test(ohne) && b.heute().suchen === 1 && b.heute().leer === 1, "ohne Wechsel zählt sie wie bisher");
}

console.log("Übernehmen");
{
  const firmen: K[] = [{ id: "ag.de", form: "AG" }, { id: "gmbh.de", form: "GmbH" }, { id: "unklar.de", form: null }];
  const gw = gateway(firmen);
  const store = new MatchStore(dir());
  store.setMany(Object.fromEntries(firmen.map((f, i) => [f.id, { score: 90 - i, begruendung: "x", matchedAt: "2026-12-26T08:00:00.000Z" }])));
  const vorgabe = { formen: ["GmbH"], allein: false };
  const ids = (r: any) => r.uebernommeneFirmen.map((f: any) => f.companyId).join();
  check(ids(await besteUebernehmen({ gateway: gw, matchStore: store, vorgabe, tier: "pro", dir: dir() } as any, { anzahl: 3 })) === "R_gmbh.de,R_unklar.de", "ohne Angabe gilt das Profil; die unklare ist laut Register eine GmbH");
  check(ids(await besteUebernehmen({ gateway: gw, matchStore: store, vorgabe, tier: "pro", dir: dir() } as any, { anzahl: 3, rechtsformen: ["AG"] })) === "R_ag.de", "eine ausdrückliche Angabe im Workflow geht vor");
}

console.log("Chat und Dokument");
{
  const icp = new IcpStore(dir(), sitz("Bielefeld"));
  const profil: any = { get: () => ({ industries: [], geographies: [], topics: [] }), set: (p: any) => p, update: (p: any) => p };
  const tools: any[] = buildIcpTools({ icp, profile: profil, providers, gateway: {}, customerStore: {} } as any);
  const setzen = tools.find((t) => t.name === "icp_set");
  const ctx: any = { signal: new AbortController().signal, log: () => {}, ui: {} };
  const falsch: any = await setzen.run(setzen.parseArgs({ rechtsformen: ["GmbH", "Firma"] }), ctx);
  check(/Nichts gespeichert.*Firma/.test(falsch.error ?? "") && !icp.isSet(), "unbekannte Rechtsform: Fehler statt stiller Lücke");
  const r: any = await setzen.run(setzen.parseArgs({ rechtsformen: ["gmbh"] }), ctx);
  check(icp.get().rechtsformen.join() === "GmbH" && icp.isComplete() && JSON.stringify(r).includes("Firmensitz Bielefeld"), "„nur GmbHs“ genügt, und AVA nennt den Ort der Suche");
  check((await tools.find((t) => t.name === "icp_get").run({}, ctx)).suchOrte.join() === "Bielefeld", "icp_get nennt den Ort der Suche");
  await setzen.run(setzen.parseArgs({ groesse: "ab 50 Mitarbeiter" }), ctx);
  check(icp.get().rechtsformen.join() === "GmbH", "andere Änderungen lassen die Rechtsform stehen");
  await setzen.run(setzen.parseArgs({ rechtsformen: [] }), ctx);
  check(icp.get().rechtsformen.length === 0, "leere Liste hebt die Einschränkung auf");

  kiAntwort = () => JSON.stringify({ beschreibung: "Deine idealen Kunden sind Maschinenbauer.", branchen: ["Maschinenbau"], rechtsformen: ["GmbH", "GmbH & Co KG", "Konzern"], fehlend: [] });
  const d: any = await icpAusText(providers, { text: "Wir verkaufen nur an GmbHs und GmbH & Co. KGs im Maschinenbau. ".repeat(3), quelle: "Test" }, () => {});
  check(d.icp?.rechtsformen?.join() === "GmbH,GmbH & Co. KG", `aus dem Dokument übernommen (${d.error ?? d.icp?.rechtsformen})`);
  kiAntwort = null;
  icp.set({ rechtsformen: ["SE"] });
  const kontext = await avaKontextText({ profil: () => null, icp: () => icp.get(), gedaechtnis: () => [], skills: () => [], faehigkeiten: () => "", lage: async () => ({}), instanzName: () => "Test" } as any);
  check(/- Nur diese Rechtsformen: SE/.test(kontext), "verbundene KIs sehen die Rechtsform");
}

const formular = readFileSync(new URL("../src/renderer/src/routes/IcpAssistant.tsx", import.meta.url), "utf8");
check(/rechtsformen: form\.rechtsformen/.test(formular) && /rechtsformen: icp\.rechtsformen/.test(formular), "das Formular lädt und speichert die Auswahl");

console.log(fails ? `\n${fails} Fehler.` : "\nAlles grün.");
process.exit(fails ? 1 : 0);
