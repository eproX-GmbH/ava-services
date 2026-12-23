// Firmen-Radar: an/aus und ein Ziel (Wunsch Patrick und Joyce 2026-12-22).
//   ../../node_modules/.bin/tsx scripts/test-radar-ziel.mts
//
// Echter RadarSupervisor gegen ein nachgestelltes Gateway; nur der Lauf selbst (runNow) ist ersetzt,
// damit gezaehlt werden kann, wann er startet. Dazu die Regeln aus shared/radar-ziel.ts und das
// Chat-Werkzeug radar_config.
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const load = async (p: string) => { const m: any = await import(p); return m.default && typeof m.default === "object" && Object.keys(m.default).length > 0 ? m.default : m; };
process.env.AVA_DATA_DIR = mkdtempSync(join(tmpdir(), "ava-radar-ziel-"));
const { setPlatform } = await load("../src/core/platform.ts");
const { createNodePlatform } = await load("../src/core/platform-node.ts");
setPlatform(createNodePlatform());
const Z = await load("../src/shared/radar-ziel.ts");
const { RadarSupervisor } = await load("../src/main/discovery/radar-supervisor.ts");
const { buildDiscoveryTools } = await load("../src/main/agent/tools/discovery.ts");

let fails = 0;
const check = (ok: boolean, msg: string) => { if (!ok) fails++; console.log(`${ok ? "  ok" : "  FAIL"} ${msg}`); };
const STUNDE = 3600_000;
const vor = (stunden: number) => new Date(Date.now() - stunden * STUNDE).toISOString();

console.log("Regeln");
check(Z.radarPausiert(50, 50) && !Z.radarPausiert(50, 49) && !Z.radarPausiert(0, 9999), "Pause ab dem Ziel, ohne Ende nie");
check(Z.radarAbstandStunden(50, 65) === 6 && Z.radarAbstandStunden(50, null) === 6, "Ziel offen: alle sechs Stunden");
check(Z.radarAbstandStunden(50, 0) === 24, "Region gibt nichts Neues mehr her: nur noch täglich");
check(Z.radarAbstandStunden(0, 65) === 24, "ohne Ende: täglich");
check(Z.istPassend({ matchScore: 70 }) && !Z.istPassend({ matchScore: 69 }) && !Z.istPassend({ matchScore: null }) && !Z.istPassend({ matchScore: 90, bereitsInAva: true }), "passend: ab 70 Punkten, nicht schon in Meine Firmen");
check(Z.radarZiel(-1) === 50 && Z.radarZiel("x") === 50 && Z.radarZiel(1e9) === Z.RADAR_ZIEL_MAX && Z.radarZiel(12.7) === 12, "unsinnige Werte werden begrenzt");
const stand = (o: object) => Z.radarStandText({ enabled: true, ziel: 50, passende: 12, lastRunAt: null, fehlgeschlagen: false, ...o });
check(/^Pause: 58 passende Firmen warten/.test(stand({ passende: 58 })), "Statuszeile erklärt die Pause");
check(/jetzt 12/.test(stand({})) && /ohne Ende/.test(stand({ ziel: 0 })) && /ist aus/.test(stand({ enabled: false })) && /nicht geklappt/.test(stand({ fehlgeschlagen: true })), "Statuszeile: Suche, ohne Ende, aus, Fehler");

// ---- Supervisor ---------------------------------------------------------------------

type Firma = { id: string; score: number | null; meine?: boolean };
const aufbau = (datei: object | null, firmen: Firma[], opt: { tier?: string; entschieden?: string[]; gatewayKaputt?: boolean } = {}) => {
  const dir = mkdtempSync(join(tmpdir(), "ava-radar-ziel-cfg-"));
  if (datei) writeFileSync(join(dir, "radar-config.json"), JSON.stringify(datei));
  const anfragen: string[] = [];
  const offen = firmen.filter((f) => !(opt.entschieden ?? []).includes(f.id));
  const gateway = {
    request: async (p: string) => {
      anfragen.push(p);
      if (opt.gatewayKaputt) throw new Error("offline");
      return { candidates: offen.map((f) => ({ discoveryId: f.id, name: f.id, city: null, plz: null, domain: f.id, category: null, source: "osm", masterCompanyId: null, profiledAt: "x", inMeinerListe: f.meine === true })), naechsteSeite: null };
    },
  };
  const scores = Object.fromEntries(firmen.filter((f) => f.score !== null).map((f) => [f.id, { score: f.score, begruendung: "b", matchedAt: "x" }]));
  const sup: any = new RadarSupervisor({
    gateway, providers: { getStatus: () => ({ ready: true }) }, icp: { fehlendeFelder: () => [], get: () => ({}) },
    matchStore: { getAll: () => scores }, customerStore: {}, radarAlerts: {}, profileWorker: {}, isSignedIn: () => true, getTier: () => opt.tier ?? "pro", onAudit: () => {},
  }, dir);
  let laeufe = 0;
  sup.runNow = async () => { laeufe++; return "ok"; };
  return { sup, anfragen, laeufe: () => laeufe, gespeichert: () => JSON.parse(readFileSync(join(dir, "radar-config.json"), "utf8")) };
};
const passende = (n: number): Firma[] => Array.from({ length: n }, (_, i) => ({ id: `p${i}`, score: 80 }));
const andere = (n: number): Firma[] => Array.from({ length: n }, (_, i) => ({ id: `a${i}`, score: i % 2 ? 30 : null }));
const NEU = { enabled: true, ziel: 50, lastRunDetails: { quellen: {}, neu: 65, bereitsBekannt: 0, serpQueries: [], hinweise: [] } };

console.log("Stand vor der Vereinfachung");
{
  // Joyces Datei vom 22.12.: 3.228 offene Firmen gegen den Deckel 300, das Radar suchte nicht mehr.
  const alt = { enabled: true, intervalHours: 24, profileSofort: false, maxOffeneKandidaten: 300, lastRunAt: vor(1), lastOutcome: "Kein Radar-Scan: 3228 offene Kandidaten, Deckel 300. Erst Kandidaten importieren …", runCount: 7 };
  const a = aufbau(alt, [...passende(20), ...andere(3200)]);
  await a.sup.tick();
  check(a.laeufe() === 1, "viele offene, aber erst 20 passende: das Radar sucht wieder, sofort");
  check(a.sup.getConfig().ziel === 50 && a.sup.getConfig().lastOutcome === null && a.sup.getConfig().runCount === 7, "Ziel 50, alte Deckel-Meldung weg, Verlauf bleibt");
  a.sup.setConfig({ ziel: 30 });
  check(["intervalHours", "profileSofort", "maxOffeneKandidaten"].every((k) => !(k in a.gespeichert())), "alte Einstellungen verschwinden aus der Datei");
  check(aufbau({ ...alt, maxOffeneKandidaten: 0 }, []).sup.getConfig().ziel === 0, "Deckel war 0 (unbegrenzt): sucht ohne Ende");
  check(aufbau({ ...alt, enabled: false }, []).sup.getConfig().enabled === false, "ausgeschaltet bleibt ausgeschaltet");
  check(aufbau({ ...alt, lastOutcome: "221 Kandidaten …" }, []).sup.getConfig().lastRunAt === alt.lastRunAt, "echte letzte Suche bleibt stehen");
  check(aufbau(null, []).sup.getConfig().enabled === false, "neue Nutzer: anfangs aus");
}

console.log("Wann gesucht wird");
{
  const voll = aufbau({ ...NEU, lastRunAt: vor(30) }, [...passende(60), ...andere(100)]);
  await voll.sup.tick();
  check(voll.laeufe() === 0 && voll.sup.getConfig().lastRunAt !== null, "Ziel erreicht: keine Suche");
  const wieder = aufbau({ ...NEU, lastRunAt: vor(30) }, passende(60), { entschieden: passende(15).map((f) => f.id) });
  await wieder.sup.tick();
  check(wieder.laeufe() === 1, "15 von 60 entschieden: die Suche geht von selbst weiter");
  const bekannt = aufbau({ ...NEU, lastRunAt: vor(30) }, passende(60).map((f, i) => ({ ...f, meine: i < 20 })));
  await bekannt.sup.tick();
  check(bekannt.laeufe() === 1, "Firmen aus Meine Firmen zählen nicht für das Ziel");
  const wenige = aufbau({ ...NEU, lastRunAt: vor(7) }, passende(10));
  await wenige.sup.tick();
  check(wenige.laeufe() === 1 && wenige.anfragen.length === 0, "zu wenige bewertet: Suche nach sechs Stunden, ohne das Gateway zu fragen");
  const frueh = aufbau({ ...NEU, lastRunAt: vor(5) }, passende(10));
  await frueh.sup.tick();
  check(frueh.laeufe() === 0, "vor Ablauf der sechs Stunden nicht");
  const leer = aufbau({ ...NEU, lastRunAt: vor(7), lastRunDetails: { ...NEU.lastRunDetails, neu: 0 } }, passende(10));
  await leer.sup.tick();
  check(leer.laeufe() === 0, "letzte Suche ohne neue Firma: erst nach einem Tag wieder");
  const endlos = aufbau({ ...NEU, ziel: 0, lastRunAt: vor(25) }, passende(500));
  await endlos.sup.tick();
  check(endlos.laeufe() === 1 && endlos.anfragen.length === 0, "ohne Ende: sucht auch bei 500 passenden weiter");
  const offline = aufbau({ ...NEU, lastRunAt: vor(30) }, passende(60), { gatewayKaputt: true });
  await offline.sup.tick();
  check(offline.laeufe() === 1, "Zählen gescheitert: lieber suchen als still stehen");
  const frei = aufbau({ ...NEU, lastRunAt: null }, [], { tier: "free" });
  await frei.sup.tick();
  check(frei.laeufe() === 0, "kostenloser Plan: keine Suche von selbst");
}

console.log("Einschalten");
{
  const a = aufbau({ enabled: false, ziel: 50, lastRunAt: vor(3) }, []);
  await a.sup.tick();
  check(a.laeufe() === 0, "aus: keine Suche");
  a.sup.setConfig({ enabled: true });
  await new Promise((r) => setTimeout(r, 20));
  check(a.laeufe() === 1, "Einschalten sucht gleich los, auch wenn der letzte Lauf erst drei Stunden her ist");
  const b = aufbau({ enabled: false, ziel: 50, lastRunAt: vor(0.2) }, []);
  b.sup.setConfig({ enabled: true });
  await new Promise((r) => setTimeout(r, 20));
  check(b.laeufe() === 0, "kurzes Aus und An löst keine zweite Suche aus");
}

console.log("Chat-Werkzeug radar_config");
{
  let config = { enabled: false, ziel: 50, lastRunAt: null as string | null, lastOutcome: null, letzteFehlgeschlagen: false, serpHistory: ["x"] };
  const fragen: string[] = [];
  const radar = { getConfig: () => config, setConfig: (p: object) => (config = { ...config, ...p }), profileStatus: () => null };
  const tool: any = buildDiscoveryTools({ getRadar: () => radar } as any).find((t: any) => t.name === "radar_config");
  const ctx: any = { signal: new AbortController().signal, ui: { confirmAction: async (a: any) => { fragen.push(a.prompt); return "ja"; } } };
  check(JSON.stringify(Object.keys(tool.parameters.properties)) === JSON.stringify(["enabled", "ziel"]), "nur noch zwei Angaben: an/aus und Ziel");
  const lesen: any = await tool.run({}, ctx);
  check(lesen.geaendert === false && !("serpHistory" in lesen.config) && fragen.length === 0, "Lesen fragt nicht nach und zeigt keine Interna");
  const r: any = await tool.run({ enabled: true, ziel: 30 }, ctx);
  check(r.geaendert && config.enabled && config.ziel === 30 && fragen[0] === "Firmen-Radar einschalten und suchen, bis 30 passende Firmen offen sind?", `Ändern mit Rückfrage: ${fragen[0]}`);
  const wirft = (a: object) => { try { tool.parseArgs(a); return false; } catch { return true; } };
  check(JSON.stringify(tool.parseArgs({ enabled: true, intervalHours: 24, profileSofort: true, maxOffeneKandidaten: 300 })) === JSON.stringify({ enabled: true }), "alte Angaben aus gespeicherten Workflows stören nicht");
  check(wirft({ ziel: -1 }) && wirft({ ziel: 5000 }) && !wirft({ ziel: 0 }), "unsinnige Ziele werden abgewiesen");
}

console.log(fails ? `\n${fails} Fehler.` : "\nAlles grün.");
process.exit(fails ? 1 : 0);
