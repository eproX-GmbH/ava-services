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
const { hashText } = await load("../src/main/discovery/matcher.ts");
const { IcpStore } = await load("../src/main/agent/icp-store.ts");
const { buildDiscoveryTools } = await load("../src/main/agent/tools/discovery.ts");

let fails = 0;
const check = (ok: boolean, msg: string) => { if (!ok) fails++; console.log(`${ok ? "  ok" : "  FAIL"} ${msg}`); };
const STUNDE = 3600_000;
const vor = (stunden: number) => new Date(Date.now() - stunden * STUNDE).toISOString();

console.log("Regeln");
check(Z.radarPausiert(50, 50) && !Z.radarPausiert(50, 49) && !Z.radarPausiert(0, 9999), "Pause ab dem Ziel, ohne Ende nie");
check(Z.istPassend({ matchScore: 70 }) && !Z.istPassend({ matchScore: 69 }) && !Z.istPassend({ matchScore: null }) && !Z.istPassend({ matchScore: 90, bereitsInAva: true }), "passend: ab 70 Punkten, nicht schon in Meine Firmen");
const zaehlung = [{ matchScore: 90 }, { matchScore: 70, bereitsInAva: true }, { matchScore: 69, bereitsInAva: true }, { matchScore: 95, bereitsInAva: true, rechtsformOffen: true }, { matchScore: null, bereitsInAva: true }];
check(zaehlung.filter(Z.istPassend).length === 1 && zaehlung.filter(Z.passtUndBekannt).length === 1, "neue und bereits bekannte passende getrennt gezählt (PM-2026-0077)");
check(!Z.istPassend({ matchScore: 100, zuordnungOffen: "mehrere" }) && Z.passtOhneZuordnung({ matchScore: 100, zuordnungOffen: "mehrere" }) && !Z.passtOhneZuordnung({ matchScore: 60, zuordnungOffen: "mehrere" }) && !Z.passtOhneZuordnung({ matchScore: 100 }), "nicht zuordenbare zählen nicht für das Ziel (PM-2026-0114)");
check(Z.radarZiel(-1) === 50 && Z.radarZiel("x") === 50 && Z.radarZiel(1e9) === Z.RADAR_ZIEL_MAX && Z.radarZiel(12.7) === 12, "unsinnige Werte werden begrenzt");
const HEUTE = Z.radarTag(new Date());
const tag = (o: object) => ({ tag: HEUTE, suchen: 1, leer: 0, profil: "x", ...o });
const pause = (o: object) => Z.radarPause({ heute: null, orte: 1, letzteFehlgeschlagen: false, lastRunAt: vor(0.01), ...o });
check(pause({}) === null && pause({ heute: tag({ suchen: 9 }) }) === null, "eben erst gesucht: gleich weiter, keine Wartezeit");
check(pause({ heute: tag({ leer: 2 }) })?.grund === "nichts_neues" && pause({ heute: tag({ leer: 1 }) }) === null, "zwei Suchen ohne neue Firma: für heute Schluss");
check(pause({ orte: 3, heute: tag({ leer: 2 }) }) === null && pause({ orte: 3, heute: tag({ leer: 3 }) })?.grund === "nichts_neues", "bei drei Orten erst, wenn jeder einmal leer war");
check(pause({ heute: tag({ suchen: 10 }) })?.grund === "tagesgrenze", "nach zehn Suchen am Tag Schluss");
check(pause({ heute: tag({ tag: "2026-01-01", suchen: 10, leer: 5 }) }) === null, "am nächsten Tag geht es weiter");
check(pause({ letzteFehlgeschlagen: true })?.grund === "fehler" && pause({ letzteFehlgeschlagen: true, lastRunAt: vor(1.1) }) === null, "nach einem Fehler eine Stunde warten");
const morgen = new Date(pause({ heute: tag({ suchen: 10 }) })!.bis);
check(morgen.getHours() === 0 && morgen.getTime() > Date.now() && morgen.getTime() - Date.now() <= 25 * 3600_000, "Pause bis Mitternacht Ortszeit");
const stand = (o: object) => Z.radarStandText({ enabled: true, ziel: 50, passende: 12, lastRunAt: null, lastOutcome: null, letzteFehlgeschlagen: false, laeuft: false, bewertet: false, pause: null, hindernis: null, ...o });
check(/sucht gerade, bis 50 .*\(jetzt 12\)/.test(stand({ laeuft: true })), `Stand: ${stand({ laeuft: true })}`);
check(stand({ laeuft: true, passende: 173 }) === "Der Radar sucht gerade neue Firmen (jetzt 173 passende Firmen).", `Stand, Ziel schon erreicht: ${stand({ laeuft: true, passende: 173 })}`);
check(stand({ laeuft: true, bewertet: true }) === "Der Radar bewertet gerade Firmen, die schon da sind (jetzt 12 passende Firmen). Reicht das nicht, sucht er danach neue.", `Stand beim Bewerten: ${stand({ laeuft: true, bewertet: true })}`);
check(/startet gleich/.test(stand({})) && /ohne Ende/.test(stand({ ziel: 0 })) && /ist aus/.test(stand({ enabled: false })), "zwischen zwei Suchen, ohne Ende, aus");
check(/Ziel erreicht: 50 passende Firmen warten/.test(stand({ passende: 50 })), `Stand: ${stand({ passende: 50 })}`);
check(/morgen weiter/.test(stand({ pause: { grund: "nichts_neues", bis: "" } })) && /10 Mal gesucht/.test(stand({ pause: { grund: "tagesgrenze", bis: "" } })), "Pause nennt den Grund");
check(/gegen \d\d:\d\d Uhr/.test(stand({ pause: { grund: "fehler", bis: new Date().toISOString() } })), "Fehler nennt die Uhrzeit des nächsten Versuchs");
check(stand({ hindernis: "Der Radar wartet: X." }) === "Der Radar wartet: X.", "Hindernis geht vor");

// ---- Supervisor ---------------------------------------------------------------------

type Firma = { id: string; score: number | null; meine?: boolean };
const aufbau = (datei: object | null, firmen: Firma[], opt: { tier?: string; entschieden?: string[]; gatewayKaputt?: boolean; vorrat?: boolean[]; kiBereit?: boolean } = {}) => {
  const dir = mkdtempSync(join(tmpdir(), "ava-radar-ziel-cfg-"));
  if (datei) writeFileSync(join(dir, "radar-config.json"), JSON.stringify(datei));
  const anfragen: string[] = [];
  const profil = { text: "ICP" };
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
    gateway, providers: { getStatus: () => ({ ready: opt.kiBereit !== false }) }, icp: { fehlendeFelder: () => [], sitzKlaeren: async () => {}, suchOrte: () => ["Bielefeld"], rechtsformvorgabe: () => ({ formen: [], allein: false }), suchgebiet: () => ({ orte: ["Bielefeld"], radiusKm: 50 }), bewertungsText: () => profil.text, suchKennung: () => profil.text },
    matchStore: { getAll: () => scores, getIcpHash: () => hashText("ICP") }, customerStore: {}, radarAlerts: {}, profileWorker: {}, isSignedIn: () => true, getTier: () => opt.tier ?? "pro", onAudit: () => {},
  }, dir);
  let laeufe = 0;
  const vorrat = [...(opt.vorrat ?? [])];
  sup.vorratBewerten = async () => vorrat.shift() ?? false;
  sup.runNow = async () => { laeufe++; return "ok"; };
  return { sup, profil, anfragen, laeufe: () => laeufe, gespeichert: () => JSON.parse(readFileSync(join(dir, "radar-config.json"), "utf8")) };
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
  check(wenige.laeufe() === 1 && wenige.anfragen.length === 0, "zu wenige bewertet: Suche, ohne das Gateway zu fragen");
  const profilId = hashText("ICP");
  const frueh = aufbau({ ...NEU, lastRunAt: vor(0.1), heute: tag({ profil: profilId }) }, passende(10));
  await frueh.sup.tick();
  check(frueh.laeufe() === 1, "wenige Minuten nach der letzten Suche: gleich die nächste");
  const leer = aufbau({ ...NEU, lastRunAt: vor(0.1), heute: tag({ leer: 2, profil: profilId }) }, passende(10));
  await leer.sup.tick();
  check(leer.laeufe() === 0 && leer.sup.stand().pause?.grund === "nichts_neues", "zwei leere Suchen: Pause bis morgen, der Stand sagt warum");
  const bewertet: number[] = [];
  leer.sup.vorratBewerten = async () => { bewertet.push(1); leer.sup.vorratLeerSeit = Date.now(); return false; };
  leer.sup.vorratLeerSeit = 0;
  await leer.sup.tick();
  await leer.sup.tick();
  check(leer.laeufe() === 0 && bewertet.length === 1, "auch in der Pause wird Unbewertetes nachgeholt, aber nur stündlich nachgesehen");
  leer.profil.text = "anderes ICP";
  await leer.sup.tick();
  check(leer.laeufe() === 1, "geändertes Idealkundenprofil: es geht sofort weiter");
  const vorrat = aufbau({ ...NEU, lastRunAt: vor(0.1) }, passende(10), { vorrat: [true, false] });
  await vorrat.sup.tick();
  check(vorrat.laeufe() === 0, "liegt noch Unbewertetes: erst bewerten, nicht suchen");
  await vorrat.sup.tick();
  check(vorrat.laeufe() === 1, "danach wird gesucht");
  const ohneKi = aufbau({ ...NEU, lastRunAt: vor(5) }, passende(10), { kiBereit: false });
  await ohneKi.sup.tick();
  check(ohneKi.laeufe() === 0 && /kein KI-Modell/.test(ohneKi.sup.stand().hindernis ?? ""), "ohne KI-Modell: keine Suche, der Stand sagt es");
  const zaehlt = aufbau({ ...NEU, lastRunAt: null }, []);
  zaehlt.sup.setConfigInternal({ heute: zaehlt.sup.gesucht(0) });
  zaehlt.sup.setConfigInternal({ heute: zaehlt.sup.gesucht(0) });
  check(zaehlt.sup.pause()?.grund === "nichts_neues" && zaehlt.gespeichert().heute.suchen === 2, "Zähler steigen und stehen in der Datei");
  zaehlt.sup.setConfigInternal({ heute: zaehlt.sup.gesucht(4) });
  check(zaehlt.sup.pause() === null, "eine neue Firma setzt die leeren Suchen zurück");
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

console.log("Idealkundenprofil geändert (PM-2026-0084)");
{
  const profilId = hashText("ICP");
  // Der gemeldete Ablauf: Ziel mit dem alten Profil erreicht, zehnmal gesucht, dann neuer Ort.
  const a = aufbau({ ...NEU, lastRunAt: vor(12), heute: tag({ suchen: 10, profil: profilId }) }, passende(54));
  await a.sup.tick();
  check(a.laeufe() === 0, "altes Profil: Ziel erreicht, keine Suche");
  a.sup.vorratLeerSeit = Date.now();
  a.profil.text = "Stuttgart, 100 km";
  a.sup.start();
  a.sup.profilGeaendert();
  a.sup.profilGeaendert();
  await new Promise((r) => setTimeout(r, 1_300));
  a.sup.stop();
  check(a.laeufe() === 1, "neuer Ort: die Suche startet in Sekunden, trotz Tagesgrenze und Punkten aus dem alten Profil, und nur einmal");
  check(a.sup.stand().pause === null && a.sup.heute().suchen === 0, "der Tageszähler fängt für das neue Profil bei null an");

  const f = aufbau({ ...NEU, lastRunAt: vor(0.1), letzteFehlgeschlagen: true }, []);
  check(f.sup.stand().pause?.grund === "fehler", "nach einem Fehler: Pause");
  f.sup.profilGeaendert();
  check(f.sup.stand().pause === null, "neues Profil hebt die Pause nach einem Fehler auf");

  const aus = aufbau({ ...NEU, enabled: false }, []);
  aus.sup.start();
  aus.sup.profilGeaendert();
  await new Promise((r) => setTimeout(r, 1_100));
  aus.sup.stop();
  check(aus.laeufe() === 0, "ausgeschaltet bleibt ausgeschaltet");

  const kaputt = aufbau({ ...NEU, lastRunAt: vor(5) }, []);
  kaputt.sup.vorratBewerten = async () => { throw new Error("Liste nicht lesbar"); };
  await kaputt.sup.tick();
  check(kaputt.sup.stand().pause?.grund === "fehler" && /Liste nicht lesbar/.test(kaputt.sup.stand().lastOutcome) && kaputt.gespeichert().letzteFehlgeschlagen, "ein unerwarteter Fehler steht im Stand, statt still zu verschwinden");
}
{
  const icp = new IcpStore(mkdtempSync(join(tmpdir(), "ava-radar-ziel-icp-")));
  let n = 0;
  icp.onChange(() => n++);
  icp.set({ rechtsformen: ["GmbH"], orte: ["Bielefeld"], radiusKm: 50 });
  const alt = icp.suchKennung();
  icp.set({ rechtsformen: ["GmbH"], quelle: "manuell" });
  check(n === 1, "Speichern ohne Änderung stößt nichts an");
  icp.set({ orte: ["Stuttgart"] });
  check(n === 2 && icp.suchKennung() !== alt && !icp.renderText().includes("Stuttgart"), "nur die Rechtsform verlangt: Ein neuer Ort wird trotzdem bemerkt");
  icp.set({ radiusKm: 100 });
  check(n === 3, "ein neuer Umkreis auch");
}

console.log("Einschalten");
{
  const a = aufbau({ enabled: false, ziel: 50, lastRunAt: vor(3) }, []);
  await a.sup.tick();
  check(a.laeufe() === 0, "aus: keine Suche");
  a.sup.setConfig({ enabled: true });
  await new Promise((r) => setTimeout(r, 20));
  check(a.laeufe() === 1, "Einschalten sucht gleich los");
}

console.log("Chat-Werkzeug radar_config");
{
  let config = { enabled: false, ziel: 50, lastRunAt: null as string | null, lastOutcome: null, letzteFehlgeschlagen: false, serpHistory: ["x"] };
  const fragen: string[] = [];
  const radar = { getConfig: () => config, setConfig: (p: object) => (config = { ...config, ...p }), stand: () => ({ ...config, laeuft: false, bewertet: false, pause: null, hindernis: null }), profileStatus: () => null };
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
