// Radar: suchen, bewerten, melden (Befunde Patrick 2026-12-25, B28 und B29).
//   ../../node_modules/.bin/tsx scripts/test-radar-suche.mts
//
// Echter Scan, echte Bewertung und echter Melder gegen ein nachgestelltes Gateway; Karte (Overpass),
// lokales Embedding und KI-Modell sind durch feste Antworten ersetzt.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const load = async (p: string) => { const m: any = await import(p); return m.default && typeof m.default === "object" && Object.keys(m.default).length > 0 ? m.default : m; };
process.env.AVA_DATA_DIR = mkdtempSync(join(tmpdir(), "ava-radar-suche-"));
const { setPlatform } = await load("../src/core/platform.ts");
const { createNodePlatform } = await load("../src/core/platform-node.ts");
setPlatform(createNodePlatform());
const { runDiscoveryScan } = await load("../src/main/discovery/scan.ts");
const { RegisterStand } = await load("../src/main/discovery/register-stand.ts");
const { runMatch } = await load("../src/main/discovery/matcher.ts");
const { MatchStore } = await load("../src/main/discovery/match-store.ts");
const { imSuchgebiet } = await load("../src/main/discovery/suchgebiet.ts");
const { kandidatenRangliste } = await load("../src/main/discovery/list.ts");
const { RadarAlertEmitter } = await load("../src/main/discovery/radar-alerts.ts");
const Z = await load("../src/shared/radar-ziel.ts");

let fails = 0;
const check = (ok: boolean, msg: string) => { if (!ok) fails++; console.log(`${ok ? "  ok" : "  FAIL"} ${msg}`); };
const dir = () => mkdtempSync(join(tmpdir(), "ava-radar-suche-"));

const BIELEFELD = { lat: 52.02, lon: 8.53 };
const KASSEL = { lat: 51.31, lon: 9.48 };
let overpass = 0;
/** 400 Firmen auf der Karte, f000 am naechsten am Zentrum. */
const KARTE = Array.from({ length: 400 }, (_, i) => ({ lat: BIELEFELD.lat + i * 0.0002, lon: BIELEFELD.lon, tags: { name: `Firma ${i}`, office: "company", website: `https://f${String(i).padStart(3, "0")}.de` } }));
globalThis.fetch = (async (url: any) => {
  if (String(url).includes("overpass")) {
    overpass++;
    return new Response(JSON.stringify({ elements: KARTE }), { status: 200 });
  }
  return new Response(JSON.stringify({ embeddings: [[1, 0]] }), { status: 200 });
}) as typeof fetch;

type Kandidat = { discoveryId: string; name: string; country: string; city: string | null; lat: number | null; lon: number | null; plz: null; domain: string; category: null; source: string; masterCompanyId: null; profiledAt: string | null; profilFehler: string | null };
const kandidat = (id: string, o: Partial<Kandidat> = {}): Kandidat => ({ discoveryId: id, name: id, country: "DE", city: null, lat: null, lon: null, plz: null, domain: id, category: null, source: "osm", masterCompanyId: null, profiledAt: "2026-12-25T10:00:00.000Z", profilFehler: null, ...o });

/** Nachgestelltes Gateway mit gemeinsamem Bestand, wie es die Routen heute beantworten. */
function gateway(o: { bestand?: Kandidat[]; register?: string[]; ohneWebsite?: Set<string> } = {}) {
  const bestand = new Map((o.bestand ?? []).map((k) => [k.discoveryId, k]));
  const register = o.register ?? [];
  const pfade: string[] = [];
  const registerAufrufe: string[] = [];
  return {
    bestand, pfade, registerAufrufe,
    request: async (pfad: string, opts: any = {}) => {
      pfade.push(pfad);
      const u = new URL(pfad, "http://x");
      if (u.pathname === "/v1/geo/places") {
        const kassel = u.searchParams.get("near") === "Kassel";
        const m = kassel ? KASSEL : BIELEFELD;
        return { origin: { name: "x", kreis: "", ...m }, places: kassel ? [{ name: "Kassel", plz: ["1"] }] : [{ name: "Bielefeld", plz: ["1"] }, { name: "Porta Westfalica", plz: ["1"] }], bbox: { minLat: m.lat - 0.1, maxLat: m.lat + 0.1, minLon: m.lon - 0.1, maxLon: m.lon + 0.1 } };
      }
      if (u.pathname === "/v1/discovery/scans") return { scanId: "s", maxCandidatesPerScan: 300, serpBudget: 30 };
      if (u.pathname === "/v1/discovery/scans/s/candidates") {
        let added = 0;
        for (const c of opts.body.candidates) if (!bestand.has(c.domain)) { added++; bestand.set(c.domain, kandidat(c.domain)); }
        return { added, updated: opts.body.candidates.length - added, capped: 0, known: {} };
      }
      if (u.pathname === "/v1/discovery/candidates/nachschlagen") {
        if (opts.body.discoveryIds.length > 500) throw new Error("gateway 400: zu viele IDs");
        return { candidates: opts.body.discoveryIds.flatMap((id: string) => (bestand.has(id) ? [{ ...bestand.get(id)!, ...(opts.body.mitProfil ? { profileText: id, embedding: [1, 0] } : {}) }] : [])) };
      }
      if (u.pathname === "/v1/discovery/candidates") {
        const alle = [...bestand.values()].sort((a, b) => (a.discoveryId < b.discoveryId ? -1 : 1)).filter((k) => k.discoveryId > (u.searchParams.get("nach") ?? "") && k.source !== u.searchParams.get("ohneQuelle"));
        const limit = Number(u.searchParams.get("limit"));
        return { candidates: alle.slice(0, limit), naechsteSeite: alle.length > limit ? alle[limit - 1]!.discoveryId : null };
      }
      if (u.pathname === "/v1/discovery/register-candidates") {
        const nach = u.searchParams.get("nach") ?? "";
        registerAufrufe.push(nach);
        const ab = nach ? register.indexOf(nach.slice(2)) + 1 : 0;
        const teil = register.slice(ab, ab + Number(u.searchParams.get("limit")));
        return { candidates: teil.map((id) => ({ companyId: id, name: id, location: "Bielefeld" })), naechster: ab + teil.length >= register.length ? null : `o:${teil.at(-1)}` };
      }
      if (u.pathname === "/v1/proxy/valueserp") {
        const firma = String(opts.body.q).split(" ")[0]!;
        return opts.body.search_type === "places" ? { places_results: [] } : { organic_results: o.ohneWebsite?.has(firma) ? [] : [{ link: `https://${firma.toLowerCase().replace(/_/g, "-")}.de` }] };
      }
      if (u.pathname === "/v1/discovery/dismissals") return { dismissals: [] };
      throw new Error(`gateway 404: ${pfad}`);
    },
  };
}

console.log("Suche an Suche (B28)");
{
  const gw = gateway({ register: ["R_1", "R_2", "R_3", ...Array.from({ length: 20 }, (_, i) => `S_${i}`)], ohneWebsite: new Set(["R_1", "R_2", "R_3"]) });
  const suche = () => runDiscoveryScan(gw as any, null, { ort: "Bielefeld", radiusKm: 30, branchen: ["Maschinenbau"] });
  const a: any = await suche();
  const nachA = new Set(gw.bestand.keys());
  const b: any = await suche();
  const c: any = await suche();
  check(a.added === 300 && nachA.has("s-0.de") && nachA.has("f000.de") && !nachA.has("f399.de"), `erste Suche: Registertreffer und die naechstgelegenen der Karte (${a.added})`);
  check(b.added === 107 + 10 && b.bereitsBekannt === 293, `zweite Suche: der Rest der Karte, nicht wieder dieselben 300 (${b.added} neu, ${b.bereitsBekannt} bekannt)`);
  check(c.added === 3 && c.quellen.osm === 400, `dritte Suche: nur noch Register (${c.added} neu)`);
  check(overpass === 1, `die Karte wird nur einmal abgefragt (${overpass})`);
  check(JSON.stringify(gw.registerAufrufe) === JSON.stringify(["", "o:S_6", "o:S_16"]), `das Register wird weitergelesen, auch hinter Firmen ohne Website (${gw.registerAufrufe.join(", ")})`);
  await suche();
  check(gw.registerAufrufe.length === 3, "Umkreis im Register durch: keine weitere Abfrage");
}
{
  const s = new RegisterStand(dir());
  check(s.lesen("DE|x|30") === "", "unbekanntes Gebiet: von vorn");
  s.merken("DE|x|30", "o:A");
  s.merken("DE|y|30", null);
  check(s.lesen("DE|x|30") === "o:A" && s.lesen("DE|y|30") === null, "Position je Gebiet, durch heisst durch");
  check(s.lesen("DE|y|30", Date.now() + 31 * 24 * 3600_000) === "", "nach 30 Tagen wieder von vorn");
}

console.log("Karte: nur passende Arten von Betrieben");
{
  const { KartenKategorien } = await load("../src/main/discovery/karten-kategorien.ts");
  const fragen: string[] = [];
  let antwortKarte = '{"unpassend": ["Versicherung", "Handwerk: Maler", "Erfunden"]}';
  const modell: any = { getStatus: () => ({ ready: true }), getProducerModelOverride: () => null, streamChat: async function* (o: any) { fragen.push(o.messages[1].content); yield { contentDelta: antwortKarte }; yield { done: true }; } };
  const d = dir();
  const p = { kennung: "p1", text: "Maschinenbau" };
  const h: string[] = [];
  const a = await new KartenKategorien(d).unpassende(modell, p, ["Versicherung", "Handwerk: Maler", "IT-Dienstleister", "Versicherung"], h);
  check([...a].sort().join() === "Handwerk: Maler,Versicherung" && fragen.length === 1, "unpassende Arten erkannt, Erfundenes ignoriert");
  await new KartenKategorien(d).unpassende(modell, p, ["Versicherung", "IT-Dienstleister"], h);
  check(fragen.length === 1, "gleiches Profil, gleiche Arten: keine zweite Frage, auch nach Neustart");
  antwortKarte = '{"unpassend": []}';
  const c = await new KartenKategorien(d).unpassende(modell, p, ["Versicherung", "Logistik"], h);
  check(fragen.length === 2 && !/Versicherung/.test(fragen[1]!) && /Logistik/.test(fragen[1]!) && c.has("Versicherung"), "nur die neue Art wird gefragt, das alte Urteil gilt weiter");
  await new KartenKategorien(d).unpassende(modell, { kennung: "p2", text: "Versicherungen" }, ["Versicherung"], h);
  check(fragen.length === 3, "neues Idealkundenprofil: neu fragen");
  antwortKarte = "keine Ahnung";
  const leer = await new KartenKategorien(dir()).unpassende(modell, p, ["Versicherung"], h);
  check(leer.size === 0 && h.length === 1 && (await new KartenKategorien(dir()).unpassende(null, p, ["Versicherung"], h)).size === 0, "ohne brauchbares Urteil oder Modell wird nichts aussortiert");

  // Die ganze Suche: Versicherungen von der Karte bleiben weg, gleichnamige Google- und Registertreffer nicht.
  const alt = KARTE.map((k) => k.tags.office);
  KARTE.forEach((k, i) => { if (i % 2) k.tags.office = "insurance"; });
  const suchend: any = { ...modell, streamChat: async function* (o: any) { yield { contentDelta: /Arten:/.test(o.messages[1].content) ? '{"unpassend": ["Versicherung"]}' : '{"queries": ["Maschinenbau Herford", "Anlagenbau Herford", "Fertigung Herford"]}' }; yield { done: true }; } };
  const gw = gateway({ register: ["R_9"] });
  const r: any = await runDiscoveryScan(gw as any, suchend, { ort: "Bielefeld", radiusKm: 31, branchen: [], icpText: "Maschinenbau" });
  const osm = [...gw.bestand.keys()].filter((id) => /^f\d+\.de$/.test(id)).map((id) => Number(id.slice(1, 4)));
  check(osm.length === 200 && osm.every((n) => n % 2 === 0) && gw.bestand.has("r-9.de") && r.added === 201, `nur passende Arten gespeichert (${osm.length} von 400), das Register bleibt (${r.added} neu)`);
  check(r.hinweise.some((x: string) => /^200 Betriebe von der Karte ausgelassen/.test(x)), "die Zahl der ausgelassenen steht im Lauf");
  KARTE.forEach((k, i) => { k.tags.office = alt[i]!; });
}

console.log("Bewerten (B29)");
const { IcpStore } = await load("../src/main/agent/icp-store.ts");
const icp = new IcpStore(dir());
icp.set({ beschreibung: "Maschinenbauer der Region", orte: ["Bielefeld", "Kassel"], radiusKm: 30 });
let kiAufrufe = 0;
const verschweigt = new Set<string>();
const providers = {
  getStatus: () => ({ ready: true }),
  getProducerModelOverride: () => null,
  streamChat: null as any,
};
/** KI: jede Firma bekommt 80 Punkte, ausser den verschwiegenen. */
const antwort = (user: string) => {
  kiAufrufe++;
  const ids = [...user.matchAll(/^- id: (\S+)/gm)].map((m) => m[1]!);
  return JSON.stringify({ bewertungen: ids.filter((id) => !verschweigt.has(id)).map((id) => ({ id, score: 80, begruendung: "Passt gut zum Profil." })) });
};
providers.streamChat = async function* (o: any) {
  yield { contentDelta: antwort(o.messages[1].content) };
  yield { done: true };
};
{
  const nah = { lat: BIELEFELD.lat, lon: BIELEFELD.lon };
  const firmen = [
    ...Array.from({ length: 600 }, (_, i) => kandidat(`b${String(i).padStart(3, "0")}.de`, nah)),
    kandidat("kassel.de", { lat: KASSEL.lat, lon: KASSEL.lon }),
    kandidat("register-porta.de", { city: "Porta Westfalica-Barkhausen" }),
    kandidat("hamburg.de", { lat: 53.55, lon: 10 }),
    kandidat("register-hamburg.de", { city: "Hamburg" }),
    kandidat("lead.de", { city: "Hamburg", source: "personen-radar" }),
    kandidat("kaputt.de", { ...nah, profiledAt: null, profilFehler: "Website untersagt Crawling (robots.txt)" }),
    kandidat("ki-aus.de", { ...nah, profiledAt: null, profilFehler: "KI-Zeitüberschreitung (60 s)" }),
  ];
  const gw = gateway({ bestand: firmen });
  const store = new MatchStore(dir());
  const laeufe: number[] = [];
  for (let i = 0; i < 20; i++) {
    const r: any = await runMatch(gw, providers, icp, store);
    if (r.error) { check(false, r.error); break; }
    laeufe.push(r.bewertet);
    if (r.bewertet === 0) break;
  }
  const punkte = store.getAll();
  check(firmen.filter((f) => f.discoveryId.startsWith("b")).every((f) => f.discoveryId in punkte), `alle 600 Firmen im Umkreis bekommen Punkte (Läufe: ${laeufe.join(", ")})`);
  check("kassel.de" in punkte, "auch im zweiten Ort des Idealkundenprofils");
  check("register-porta.de" in punkte && "lead.de" in punkte, "ohne Koordinaten zählt der Ort; Firmen aus LinkedIn-Posts immer");
  check(!("hamburg.de" in punkte) && !("register-hamburg.de" in punkte), "außerhalb wird nicht bewertet");
  const { suchgebiete } = await load("../src/main/discovery/suchgebiet.ts");
  const liste: any = await kandidatenRangliste(gw, store, { limit: 5000, vorgabe: null, gebiete: await suchgebiete(gw, icp.suchgebiet()) });
  const z = (id: string) => liste.rows.find((r: any) => r.discoveryId === id);
  check(z("b000.de").ohnePunkte === null && z("hamburg.de").ohnePunkte === "ausserhalb", "Liste: bewertet und außerhalb unterschieden");
  check(z("kaputt.de").ohnePunkte === "nicht_lesbar" && /kein automatisches Lesen/.test(Z.ohnePunkteText("nicht_lesbar", z("kaputt.de").ohnePunkteGrund)), `Liste: ${Z.ohnePunkteText("nicht_lesbar", z("kaputt.de").ohnePunkteGrund)}`);
  check(z("ki-aus.de").ohnePunkte === "wird_gelesen", "Aussetzer der KI gilt nicht als unlesbare Website");
  check(JSON.stringify(liste.ohnePunkte) === JSON.stringify({ wird_gelesen: 1, nicht_lesbar: 1, ausserhalb: 2, wird_bewertet: 0, andere_rechtsform: 0, rechtsform_ausstehend: 0, rechtsform_offen: 0 }), `Zahlen: ${Z.ohnePunkteZahlen(liste.ohnePunkte).join(", ")}`);
}
{
  const nah = { lat: BIELEFELD.lat, lon: BIELEFELD.lon };
  const gw = gateway({ bestand: [kandidat("a.de", nah), kandidat("b.de", nah)] });
  const store = new MatchStore(dir());
  const vorher = kiAufrufe;
  const [x, y] = await Promise.all([runMatch(gw, providers, icp, store), runMatch(gw, providers, icp, store)]);
  check(x === y && kiAufrufe - vorher === 1, "zwei Anstöße gleichzeitig: ein Lauf, einmal bezahlt");
  const st = new MatchStore(dir());
  verschweigt.add("a.de");
  const n: number[] = [];
  for (let i = 0; i < 5; i++) n.push(((await runMatch(gw, providers, icp, st)) as any).wartend ?? -1);
  check(n[0] === 1 && n.at(-1) === 0, `vom Modell ausgelassene Firma blockiert nicht ewig (${n.join(", ")})`);
}
{
  const gw = gateway({ bestand: [kandidat("c.de", { lat: BIELEFELD.lat, lon: BIELEFELD.lon })] });
  const weg = { ...providers, streamChat: async function* () { yield { errorMessage: "503" }; } };
  const r: any = await runMatch(gw, weg, icp, new MatchStore(dir()));
  check(/nicht erreichbar/.test(r.error ?? ""), "KI-Modell nicht erreichbar: Fehler statt stiller Null");
}
check(imSuchgebiet({ country: "AT", city: "Bielefeld" }, [{ land: "DE", minLat: 0, maxLat: 1, minLon: 0, maxLon: 1, orte: ["bielefeld"] }]) === false && imSuchgebiet({ city: "x" }, []) === true, "anderes Land zählt nicht; ohne auflösbare Orte wird nicht gefiltert");

console.log("Melden");
{
  const meldungen: any[] = [];
  const ereignisse: any[] = [];
  const neu = (tier?: object) => new RadarAlertEmitter({ alerts: { add: (a: any) => a }, notify: (a: any) => meldungen.push(a), onAlertsChanged: () => {}, getPolicy: () => tier ?? { threshold: 65, maxPerEmit: 10, budget: null }, onNeueHeisse: (r: any[]) => ereignisse.push(...r) } as any, dir());
  const treffer = (n: number, ab = 0) => Array.from({ length: n }, (_, i) => ({ discoveryId: `t${ab + i}`, name: `Treffer ${ab + i}`, ort: "Herford", score: 70 + (i % 30), begruendung: "Passt." }));
  const e = neu();
  e.emit(treffer(2));
  check(meldungen.length === 2 && /Treffer/.test(meldungen[0].headline), "wenige Treffer: je eine Meldung");
  meldungen.length = 0;
  const viele = treffer(40, 100);
  e.emit(viele);
  e.emit(viele);
  check(meldungen.length === 1 && meldungen[0].headline === "Radar: 40 neue passende Firmen" && /Dazu 30 weitere/.test(meldungen[0].rationale), "viele Treffer: eine Meldung mit Liste, auch wenn das Ergebnis zweimal ankommt");
  check(ereignisse.length === 2 + 10, "Workflow-Ereignisse bleiben je Lauf begrenzt");
  meldungen.length = 0;
  e.emit(treffer(40, 100));
  check(meldungen.length === 0, "schon gemeldete Firmen kommen nicht wieder");
  const frei = neu({ threshold: 75, maxPerEmit: 3, budget: { max: 3, windowDays: 7 } });
  // Waehrend des Lesens bewertet: erst am Ende eine Meldung, auch nach einem Neustart dazwischen.
  meldungen.length = 0;
  const ordner = dir();
  const mit = () => new RadarAlertEmitter({ alerts: { add: (a: any) => a }, notify: (a: any) => meldungen.push(a), onAlertsChanged: () => {}, getPolicy: () => ({ threshold: 65, maxPerEmit: 10, budget: null }) } as any, ordner);
  mit().vormerken(treffer(5, 700));
  mit().vormerken(treffer(6, 800));
  check(meldungen.length === 0, "vorgemerkt: noch keine Meldung");
  const ende = mit();
  ende.emit([]);
  ende.emit([]);
  check(meldungen.length === 1 && /11 neue passende Firmen/.test(meldungen[0].headline), `am Ende eine Meldung für alle (${meldungen.map((m) => m.headline).join(" | ")})`);
  meldungen.length = 0;
  frei.emit(treffer(30, 500));
  frei.emit(treffer(30, 600));
  check(meldungen.length === 3, "kostenloser Plan: drei Treffer je Woche, wie bisher");
}

console.log(fails ? `\n${fails} Fehler.` : "\nAlles grün.");
process.exit(fails ? 1 : 0);
