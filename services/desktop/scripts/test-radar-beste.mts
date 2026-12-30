// Genau N Firmen aus dem Radar uebernehmen (B30, PM-2026-0074/0075).
//   ../../node_modules/.bin/tsx scripts/test-radar-beste.mts
//
// Echtes Chat-Werkzeug discovery_decide mit `beste` gegen ein nachgestelltes Gateway.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const load = async (p: string) => { const m: any = await import(p); return m.default && typeof m.default === "object" && Object.keys(m.default).length > 0 ? m.default : m; };
process.env.AVA_DATA_DIR = mkdtempSync(join(tmpdir(), "ava-radar-beste-"));
const { setPlatform } = await load("../src/core/platform.ts");
const { createNodePlatform } = await load("../src/core/platform-node.ts");
setPlatform(createNodePlatform());
const { besteUebernehmen } = await load("../src/main/discovery/beste.ts");
const { decideCandidates } = await load("../src/main/discovery/decide.ts");
const { MatchStore } = await load("../src/main/discovery/match-store.ts");
const { buildDiscoveryTools } = await load("../src/main/agent/tools/discovery.ts");

let fails = 0;
const check = (ok: boolean, msg: string) => { if (!ok) fails++; console.log(`${ok ? "  ok" : "  FAIL"} ${msg}`); };
const dir = () => mkdtempSync(join(tmpdir(), "ava-radar-beste-"));

type Z = { companyId?: string; name?: string; mehrdeutig?: string[]; fehler?: string; rechtsform?: string | null; inMeinerListe?: boolean; web?: "ok" | "abgelehnt" | "aus" };
type F = { id: string; score: number; z: Z; rechtsform?: string | null; ort?: string | null; inMeinerListe?: boolean };
/** Nachgestelltes Gateway: offene Treffer, Zuordnung je Treffer, Import, Entscheidungen. */
function aufbau(firmen: F[], o: { ruhend?: number; importFehler?: boolean; formen?: string[] } = {}) {
  const vorgabe = { formen: (o.formen ?? []) as any[], allein: false };
  const offen = new Map(firmen.map((f) => [f.id, f]));
  const importe: any[] = [];
  const web: string[] = [];
  let zugeordnet = 0;
  const gateway: any = {
    request: async (pfad: string, opts: any = {}) => {
      const u = new URL(pfad, "http://x");
      if (u.pathname === "/v1/usage") return { tier: "pro" };
      if (u.pathname === "/v1/discovery/candidates") {
        await new Promise((r) => setTimeout(r, 1));
        return { naechsteSeite: null, candidates: [...offen.values()].map((f) => ({ discoveryId: f.id, name: f.id, country: "DE", city: f.ort === undefined ? "Herford" : f.ort, plz: null, domain: f.id, category: null, source: "osm", masterCompanyId: null, profiledAt: "x", inMeinerListe: f.inMeinerListe ?? false, rechtsform: f.rechtsform ?? null })) };
      }
      if (u.pathname === "/v1/companies/zuordnen") {
        if (opts.body.firmen.length > 50) throw new Error("gateway 400: zu viele");
        zugeordnet += opts.body.firmen.length;
        return { ergebnisse: opts.body.firmen.map((x: any) => { const z = offen.get(x.discoveryId)!.z; return { companyId: z.companyId ?? null, name: z.name ?? null, ort: "Herford", stufe: z.companyId ? "exakt" : null, mehrdeutig: (z.mehrdeutig ?? []).map((n) => ({ companyId: n, name: n, ort: null })), hinweis: null, rechtsform: z.rechtsform ?? null, inMeinerListe: z.inMeinerListe ?? false, ...(z.fehler ? { fehler: z.fehler } : {}) }; }) };
      }
      if (u.pathname === "/v1/companies/web") {
        web.push(opts.body.website);
        const w = offen.get(opts.body.website)!.z.web;
        if (w === "abgelehnt") throw new Error("gateway 422: keine Firmenseite");
        if (w === "aus") throw new Error("gateway 503: weg");
        return { companyId: `WEB_${opts.body.website}`, neu: true };
      }
      if (u.pathname === "/v1/imports/by-ids") {
        if (o.importFehler) throw new Error("gateway 503: weg");
        importe.push(opts.body);
        return { transactionId: `tx${importe.length}`, nichtGefunden: [], ruhend: o.ruhend ?? 0 };
      }
      if (u.pathname === "/v1/discovery/decisions/zuruecknehmen") {
        const zurueck = firmen.filter((f) => opts.body.discoveryIds.includes(f.id));
        for (const f of zurueck) offen.set(f.id, f);
        return { zurueckgeholt: zurueck.length };
      }
      if (u.pathname === "/v1/discovery/decisions") {
        if (opts.body.decisions.length > 200) throw new Error("gateway 400: zu viele");
        for (const d of opts.body.decisions) offen.delete(d.discoveryId);
        return { saved: opts.body.decisions.length };
      }
      if (u.pathname === "/v1/discovery/candidates/nachschlagen") return { candidates: opts.body.discoveryIds.flatMap((id: string) => (offen.has(id) ? [{ discoveryId: id, name: id, city: "Herford", domain: id, country: "DE" }] : [])) };
      throw new Error(`gateway 404: ${pfad}`);
    },
  };
  const ordner = dir();
  const matchStore = new MatchStore(ordner);
  matchStore.setMany(Object.fromEntries(firmen.map((f) => [f.id, { score: f.score, begruendung: "x", matchedAt: "2026-12-25T10:00:00.000Z" }])));
  const nimm = (wunsch: object, tier = "pro") => besteUebernehmen({ gateway, matchStore, tier, dir: ordner, vorgabe }, wunsch);
  return { gateway, matchStore, ordner, offen, importe, web, nimm, zugeordnet: () => zugeordnet };
}
const gut = (id: string, score: number, o: Partial<F> = {}): F => ({ id, score, z: { companyId: `R_${id}`, name: `${id} GmbH`, rechtsform: "GmbH" }, ...o });
const namen = (r: any) => r.uebernommeneFirmen.map((f: any) => f.companyId).join(",");

console.log("Genau N (Fall aus PM-2026-0074: fünf gewählt, drei angekommen)");
{
  const g = aufbau([
    gut("a.de", 99),
    { id: "b.de", score: 98, z: { mehrdeutig: ["B Technik GmbH", "B Technik KG"] } },
    gut("c.de", 97),
    gut("c-shop.de", 96, { z: { companyId: "R_c.de", name: "c GmbH" } }),
    gut("d.de", 95, { z: { companyId: "R_d", name: "d", inMeinerListe: true } }),
    { id: "e.de", score: 94, z: { fehler: "master-data 503" } },
    gut("ohne-ort.de", 93, { ort: null }),
    gut("f.de", 92, { inMeinerListe: true }),
    { id: "g.de", score: 91, z: { web: "ok" } },
    { id: "h.de", score: 90, z: { web: "abgelehnt" } },
    gut("i.de", 89), gut("j.de", 88), gut("k.de", 87), gut("l.de", 86), gut("schwach.de", 60),
  ]);
  const r: any = await g.nimm({ anzahl: 5 });
  check(r.importiert === 5 && namen(r) === "R_a.de,R_c.de,WEB_g.de,R_i.de,R_j.de", `genau fünf, die besten zuerst (${namen(r)})`);
  check(g.importe.length === 1 && g.importe[0].companyIds.length === 5 && r.transactionId === "tx1", "ein Vorgang mit fünf Firmen");
  const grund = (n: string) => r.uebersprungen.find((u: any) => u.name === n)?.grund ?? "";
  check(/mehrere passende Firmen im Register \(B Technik GmbH; B Technik KG\)/.test(grund("b.de")) && /gleiche Firma wie „c.de“/.test(grund("c-shop.de")) && /schon in „Meine Firmen“/.test(grund("d.de")) && /nicht möglich/.test(grund("e.de")) && /kein Ort/.test(grund("ohne-ort.de")) && /nicht anlegbar/.test(grund("h.de")), "je ausgelassenem Treffer der Grund");
  check(r.hinweis === "5 von 5 übernommen." && r.vorratErschoepft === false, r.hinweis);
  check(!g.offen.has("c-shop.de") && g.offen.has("b.de") && g.offen.has("e.de") && g.offen.has("k.de"), "der doppelte Treffer ist erledigt, nicht zuordenbare bleiben offen");
  const vorher = g.zugeordnet();
  const z: any = await g.nimm({ anzahl: 5 });
  check(namen(z) === "R_k.de,R_l.de" && z.vorratErschoepft && /^2 von 5 übernommen: Mehr offene Treffer ab 70 Punkten/.test(z.hinweis), `zweiter Lauf: ${z.hinweis}`);
  check(g.zugeordnet() - vorher === 3, `nicht zuordenbare werden nicht erneut geprüft, der Aussetzer schon (${g.zugeordnet() - vorher})`);
  check(z.uebersprungen.some((u: any) => u.name === "b.de"), "sie stehen aber weiter mit Grund im Ergebnis");
}

console.log("Nachrücken über viele Ausfälle");
{
  const g = aufbau([...Array.from({ length: 120 }, (_, i): F => ({ id: `x${i}.de`, score: 100 - i / 10, z: { mehrdeutig: ["A", "B"] } })), ...Array.from({ length: 30 }, (_, i) => gut(`y${i}.de`, 80 - i / 10))]);
  const r: any = await g.nimm({ anzahl: 5 });
  check(r.importiert === 5 && r.uebersprungen.length === 30 && r.weitereUebersprungen === 90, `120 nicht zuordenbare davor: trotzdem fünf (${r.importiert})`);
  const w = aufbau(Array.from({ length: 20 }, (_, i): F => ({ id: `w${i}.de`, score: 90 - i, z: { web: "ok" } })));
  await w.nimm({ anzahl: 3 });
  check(w.web.length === 3, `ohne Registereintrag wird nur angelegt, was auch übernommen wird (${w.web.length})`);
  const viele = aufbau(Array.from({ length: 400 }, (_, i): F => ({ id: `v${i}.de`, score: 90, z: { mehrdeutig: ["A", "B"] } })));
  const v: any = await viele.nimm({ anzahl: 5 });
  check(v.importiert === 0 && !v.vorratErschoepft && /Nach 300 geprüften Treffern war Schluss, 100 weitere/.test(v.hinweis), v.hinweis);
}

console.log("Radar voll, aber nichts übernehmbar (Patrick 2026-12-30, PM-2026-0114/0115)");
{
  const L = await load("../src/main/discovery/list.ts");
  const Z = await load("../src/shared/radar-ziel.ts");
  const { readFileSync, writeFileSync } = await import("node:fs");
  const g = aufbau([...Array.from({ length: 74 }, (_, i): F => ({ id: `m${i}.de`, score: 100 - i / 10, z: { mehrdeutig: ["A GmbH", "B GmbH"] } })), gut("x.de", 80), gut("y.de", 79)]);
  const zaehlen = async () => { const { rows } = await L.kandidatenRangliste(g.gateway, g.matchStore, { limit: 5000, vorgabe: null, dir: g.ordner }); return [rows.filter(Z.istPassend).length, rows.filter(Z.passtOhneZuordnung).length]; };
  check((await zaehlen()).join() === "76,0", "vorher: 76 passende");
  const r: any = await g.nimm({ anzahl: 20 });
  check(r.importiert === 2 && /74 passende Treffer fielen heraus: 74 × mehrere passende Firmen im Register\./.test(r.hinweis), r.hinweis);
  check((await zaehlen()).join() === "0,74", "danach zählt der Radar sie nicht mehr als passend und sucht weiter");
  const s: any = await g.nimm({ anzahl: 20 });
  check(s.importiert === 0 && /^0 von 20 übernommen/.test(s.hinweis) && /74 passende Treffer fielen heraus/.test(s.hinweis), s.hinweis);
  // Vermerke aus der Zeit der zu strengen Zuordnung gelten nach dem Update nicht mehr.
  const datei = join(g.ordner, "offene-zuordnungen.json");
  const alt = JSON.parse(readFileSync(datei, "utf8"));
  for (const v of Object.values(alt) as any[]) delete v.stand;
  writeFileSync(datei, JSON.stringify(alt));
  for (const f of g.offen.values()) f.z = { companyId: `R_${f.id}`, name: f.id, rechtsform: "GmbH" };
  const n: any = await g.nimm({ anzahl: 20 });
  check(n.importiert === 20, `nach dem Update sofort wieder wählbar (${n.importiert} von 20)`);
}

console.log("Rechtsformen");
{
  const firmen = (): F[] => [
    gut("kg.de", 99, { rechtsform: "KG" }),
    { id: "unklar-kg.de", score: 98, z: { companyId: "R_kg", name: "u KG", rechtsform: "KG" } },
    { id: "unklar-gmbh.de", score: 97, z: { companyId: "R_gmbh", name: "u GmbH", rechtsform: "GmbH" } },
    { id: "ohne-register.de", score: 96, z: { web: "ok" } },
    gut("gmbh.de", 95, { rechtsform: "GmbH" }),
  ];
  const g = aufbau(firmen());
  const r: any = await g.nimm({ anzahl: 5, rechtsformen: ["gmbh"] });
  check(namen(r) === "R_gmbh,R_gmbh.de" && g.web.length === 0, `nur GmbHs, auch wenn erst das Register die Form verrät (${namen(r)})`);
  check(r.uebersprungen.some((u: any) => u.grund === "Rechtsform KG") && r.uebersprungen.some((u: any) => u.grund === "Rechtsformprüfung ausstehend") && /\(GmbH\)/.test(r.hinweis), r.hinweis);
  const vorher = g.zugeordnet();
  await g.nimm({ anzahl: 5, rechtsformen: ["GmbH"] });
  check(g.zugeordnet() === vorher, "bekannte Formen werden nicht erneut geprüft");
  const alle: any = await g.nimm({ anzahl: 5 });
  check(namen(alle) === "R_kg.de,R_kg,WEB_ohne-register.de", "ohne Rechtsform-Wunsch sind sie wieder wählbar");
  check(/Unbekannte Rechtsform/.test(((await g.nimm({ anzahl: 1, rechtsformen: ["Quatsch"] })) as any).error ?? ""), "unbekannte Rechtsform wird abgewiesen");
}

console.log("Grenzfälle");
{
  const g = aufbau(Array.from({ length: 10 }, (_, i) => gut(`p${i}.de`, 90 - i)));
  const [a, b]: any[] = await Promise.all([g.nimm({ anzahl: 3 }), g.nimm({ anzahl: 3 })]);
  check(namen(a) === "R_p0.de,R_p1.de,R_p2.de" && namen(b) === "R_p3.de,R_p4.de,R_p5.de", "zwei Workflows gleichzeitig nehmen verschiedene Firmen");
  const frei: any = await aufbau(Array.from({ length: 10 }, (_, i) => gut(`q${i}.de`, 90 - i))).nimm({ anzahl: 5 }, "free");
  check(frei.importiert === 2 && /kostenlosen Plan/.test(frei.hinweis), `kostenloser Plan: ${frei.hinweis}`);
  const kaputt = aufbau([gut("a.de", 90)], { importFehler: true });
  const k: any = await kaputt.nimm({ anzahl: 1 });
  check(/nichts übernommen/.test(k.error) && kaputt.offen.has("a.de"), "Import gescheitert: Treffer bleiben offen");
  const ruht: any = await aufbau([gut("a.de", 90), gut("b.de", 89)], { ruhend: 1 }).nimm({ anzahl: 2 });
  check(/1 davon ruht, weil das Kontingent voll ist/.test(ruht.hinweis), ruht.hinweis);
  const leer: any = await aufbau([]).nimm({ anzahl: 5, mindestScore: 90 });
  check(leer.importiert === 0 && leer.transactionId === null && leer.vorratErschoepft && /ab 90 Punkten/.test(leer.hinweis), leer.hinweis);
}

console.log("Chat-Werkzeug discovery_decide");
{
  const g = aufbau([gut("a.de", 90), gut("a-shop.de", 89, { z: { companyId: "R_a.de", name: "a" } }), gut("b.de", 88)]);
  const tool = buildDiscoveryTools({ gateway: g.gateway, matchStore: g.matchStore, getTier: () => "pro", getRadar: () => null, icp: { rechtsformvorgabe: () => ({ formen: [], allein: false }) }, providers: {}, customerStore: {}, getRadarAlerts: () => null }).find((t: any) => t.name === "discovery_decide");
  const c: any = { signal: new AbortController().signal, ui: {} };
  const r: any = await tool.run(tool.parseArgs({ beste: { anzahl: "2" } }), c);
  check(r.importiert === 2, "beste mit Anzahl");
  let abgewiesen = false;
  try { tool.parseArgs({ beste: { anzahl: 0 } }); } catch { abgewiesen = true; }
  check(abgewiesen && /Es fehlt die Angabe/.test((await tool.run(tool.parseArgs({}), c)).error), "Anzahl 0 und leerer Aufruf werden abgewiesen");
  const w = aufbau([{ id: "braun.de", score: 90, z: { mehrdeutig: ["Gottfried Braun GmbH", "Braun Beton GmbH"] } }]);
  const wt = buildDiscoveryTools({ gateway: w.gateway, matchStore: w.matchStore, getTier: () => "pro", getRadar: () => null, icp: { rechtsformvorgabe: () => ({ formen: [], allein: false }) }, providers: {}, customerStore: {}, getRadarAlerts: () => null }).find((t: any) => t.name === "discovery_decide");
  const w1: any = await wt.run(wt.parseArgs({ decisions: [{ discoveryId: "braun.de", decision: "imported" }] }), c);
  check(w1.importiert === 0 && w1.offene[0].auswahl.length === 2, "Chat: mehrere im Register → Auswahl im Ergebnis");
  const w2: any = await wt.run(wt.parseArgs({ decisions: [{ discoveryId: "braun.de", decision: "imported", companyId: w1.offene[0].auswahl[0].companyId }] }), c);
  check(w2.importiert === 1 && w.importe[0].companyIds[0] === "Gottfried Braun GmbH", "Chat: mit der gewählten Firma übernommen");
  const h = aufbau([gut("a.de", 90), gut("a-shop.de", 89, { z: { companyId: "R_a.de", name: "a" } })]);
  const d: any = await decideCandidates(h.gateway, [{ discoveryId: "a.de", decision: "imported" }, { discoveryId: "a-shop.de", decision: "imported" }, { discoveryId: "weg.de", decision: "imported" }]);
  check(d.importiert === 1 && d.entschieden === 2 && d.unbekannt[0] === "weg.de", "einzelne Entscheidungen: gezählt werden Firmen, nicht Treffer");
  check(/1 nicht mehr im Radar/.test(tool.preview(d)), "die Vorschau nennt unbekannte Treffer");
}

console.log("Sammelaktion (PM-2026-0079)");
{
  const A = await load("../src/shared/radar-auswahl.ts");
  const z = (discoveryId: string, matchScore: number | null, o: object = {}) => ({ discoveryId, name: discoveryId, ort: null, plz: null, website: discoveryId, matchScore, rechtsform: "GmbH", rechtsformStand: "bekannt", bereitsInAva: false, ...o });
  const alle = [z("a", 49), z("b", 50), z("c", 79), z("d", 80), z("e", null), z("f", 90, { rechtsform: "AG", bereitsInAva: true }), z("g", 20, { rechtsform: null })];
  const ids = (r: object) => A.auswahlTreffer(alle, r).map((x: any) => x.discoveryId).join("");
  check(ids({ scoreBis: 49 }) === "ag" && ids({ scoreVon: 80 }) === "fd" && ids({ scoreVon: 50, scoreBis: 79 }) === "cb", "Grenzen einschließlich, beste zuerst");
  check(!ids({}).includes("e") && !ids({ status: "neu" }).includes("e") && !ids({ scoreBis: 0 }).includes("e"), "ohne Score nie dabei");
  check(ids({ rechtsformen: ["AG"] }) === "f" && ids({ scoreBis: 100, rechtsformen: ["GmbH"] }) === "dcba", "Rechtsform: nicht feststehende sind nicht dabei");
  check(ids({ status: "bekannt" }) === "f" && ids({ scoreVon: 80, status: "neu" }) === "d", "schon bekannt oder nicht");
  check(!A.hatEingrenzung({ status: "alle", rechtsformen: [] }) && A.hatEingrenzung({ scoreVon: 0 }), "ohne Eingrenzung keine Aktion");
  check(A.auswahlText({ scoreVon: 50, scoreBis: 79, rechtsformen: ["GmbH", "UG"], status: "neu" }) === "Score 50 bis 79, Rechtsform GmbH, UG, noch nicht in „Meine Firmen“", "Auswahl in Worten");

  // PM-2026-0103: Firmen ohne Score nach Grund, unabhängig vom Score.
  const o = (id: string, ohnePunkte: string, ohnePunkteGrund: string | null = null, x: object = {}) => z(id, null, { ohnePunkte, ohnePunkteGrund, ...x });
  const ohne = [
    o("h", "nicht_lesbar", "Website nicht erreichbar (Adresse gibt es nicht)"), o("i", "nicht_lesbar", "Website nicht erreichbar (https und http)", { rechtsform: "AG" }), o("j", "nicht_lesbar", "Website liefert zu wenig Text (unter 200 Zeichen)"),
    o("k", "nicht_lesbar", "Website untersagt Crawling (robots.txt)"), o("l", "nicht_lesbar", "Plattform statt eigener Firmen-Website"), o("m", "nicht_lesbar", "Lesen fehlgeschlagen: x"),
    o("n", "ausserhalb"), o("o", "andere_rechtsform", "KG"), o("p", "rechtsform_offen", "x"), o("q", "wird_gelesen"), o("r", "wird_bewertet"), o("s", "rechtsform_ausstehend"),
  ];
  const mit = (r: object) => A.auswahlTreffer([...alle, ...ohne], r).map((x: any) => x.discoveryId).join("");
  check(mit({ ohneScore: ["website_nicht_erreichbar"] }) === "hi" && mit({ ohneScore: ["website_zu_wenig_text", "website_untersagt", "keine_firmenwebsite", "website_nicht_lesbar"] }) === "jklm", "je Grund wählbar, bewertete Firmen bleiben draußen");
  check(mit({ ohneScore: A.OHNE_SCORE_GRUENDE }) === "hijklmnop", "alle Gründe zusammen: ausstehende Bewertungen sind nie dabei");
  check(mit({ scoreBis: 49, ohneScore: ["ausserhalb"] }) === "agn" && mit({ ohneScore: ["website_nicht_erreichbar"], rechtsformen: ["AG"] }) === "i" && mit({ scoreBis: 49 }) === "ag", "zusammen mit Score-Bereich und Rechtsform");
  const zz = A.ohneScoreZahlen(ohne);
  check(zz.ausstehend === 3 && zz.gruende.website_nicht_erreichbar === 2 && Object.values(zz.gruende).reduce((x: number, y: any) => x + y, 0) === 9 && A.ohneScoreZahlen(ohne, { rechtsformen: ["AG"] }).gruende.website_nicht_erreichbar === 1, "Zahlen je Grund, ausstehende getrennt");
  check(A.hatEingrenzung({ ohneScore: ["ausserhalb"] }) && A.auswahlText({ scoreBis: 49, ohneScore: ["ausserhalb"], status: "neu" }) === "Score bis 49 und dazu ohne Score (Außerhalb deines Suchgebiets), noch nicht in „Meine Firmen“", "Grund in Worten");

  const viele = Array.from({ length: 450 }, (_, i) => gut(`f${i}.de`, i % 100));
  const g = aufbau([...viele, gut("bekannt.de", 95, { inMeinerListe: true })]);
  let gefragt = "";
  let antwort = "nein";
  let angestossen = 0;
  const bauen = (tier: string) => buildDiscoveryTools({ gateway: { request: async (p: string, o: any) => (p === "/v1/usage" ? { tier } : g.gateway.request(p, o)) }, matchStore: g.matchStore, getTier: () => tier, getRadar: () => ({ anstossen: () => angestossen++ }), icp: { rechtsformvorgabe: () => ({ formen: [], allein: false }), suchgebiet: () => ({ orte: [], radiusKm: 30 }) }, providers: {}, customerStore: {}, getRadarAlerts: () => null }).find((t: any) => t.name === "discovery_decide");
  const tool = bauen("pro");
  const c: any = { signal: new AbortController().signal, ui: { confirmAction: async (x: any) => ((gefragt = x.prompt), antwort) } };
  const los = async (a: object, t = tool): Promise<any> => t.run(t.parseArgs(a), c);
  const nein = await los({ auswahl: { aktion: "dismissed", scoreBis: 49 } });
  check(nein.abgebrochen === true && nein.treffer === 250 && g.offen.size === 451 && /^250 Firmen ignorieren\? \(Score bis 49\)/.test(gefragt), `erst Zahl und Beispiele, dann fragen: ${gefragt.split("\n")[0]}`);
  antwort = "ja";
  const ja = await los({ auswahl: { aktion: "dismissed", scoreBis: 49 } });
  check(ja.ignoriert === 250 && g.offen.size === 201 && angestossen === 1, "über alle Seiten und Blöcke hinweg ignoriert; der Radar darf weitersuchen");
  check(tool.preview(await los({ zuruecknehmen: true })) === "250 ignorierte Firmen wieder offen" && g.offen.size === 451, "im Chat zurücknehmen");
  check(/nichts ignoriert/.test((await los({ zuruecknehmen: true })).error), "nur einmal");
  const imp = await los({ auswahl: { aktion: "imported", scoreVon: 0, rechtsformen: ["GmbH"] } });
  check(imp.treffer === 0 && imp.hinweis.includes("Keine offene Firma"), "die Rechtsform steht bei diesen Treffern nicht fest: nichts importiert");
  const teil = await los({ auswahl: { aktion: "imported", scoreVon: 10 } });
  check(teil.importiert === 300 && teil.nichtDabei === teil.treffer - 300 && /299 Firmen sind neu und zählen gegen dein Kontingent, 1 steht schon/.test(gefragt), `Importe höchstens 300, die besten zuerst (${teil.importiert} von ${teil.treffer})`);
  const leer = await los({ auswahl: { aktion: "dismissed", ohneScore: ["ausserhalb"] } });
  check(leer.treffer === 0 && /ohne Score \(Außerhalb/.test(leer.hinweis), "Chat: Grund ohne Treffer wird benannt");
  check(/Es fehlt, welche/.test((await los({ auswahl: { aktion: "dismissed" } })).error) && /Nur eines/.test((await los({ zuruecknehmen: true, beste: { anzahl: 1 } })).error), "ohne Eingrenzung oder doppelt: abgewiesen");
  check(/ab dem Plan Pro/.test((await los({ auswahl: { aktion: "dismissed", scoreBis: 10 } }, bauen("free"))).error), "kostenloser Plan: nicht verfügbar");
}

console.log(fails ? `\n${fails} Fehler.` : "\nAlles grün.");
process.exit(fails ? 1 : 0);
