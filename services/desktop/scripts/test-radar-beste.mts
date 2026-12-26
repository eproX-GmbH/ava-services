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
      if (u.pathname === "/v1/discovery/decisions") {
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
  return { gateway, matchStore, offen, importe, web, nimm, zugeordnet: () => zugeordnet };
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
  check(r.uebersprungen.some((u: any) => u.grund === "Rechtsform KG") && r.uebersprungen.some((u: any) => u.grund === "Rechtsform nicht erkennbar") && /\(GmbH\)/.test(r.hinweis), r.hinweis);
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
  const h = aufbau([gut("a.de", 90), gut("a-shop.de", 89, { z: { companyId: "R_a.de", name: "a" } })]);
  const d: any = await decideCandidates(h.gateway, [{ discoveryId: "a.de", decision: "imported" }, { discoveryId: "a-shop.de", decision: "imported" }, { discoveryId: "weg.de", decision: "imported" }]);
  check(d.importiert === 1 && d.entschieden === 2 && d.unbekannt[0] === "weg.de", "einzelne Entscheidungen: gezählt werden Firmen, nicht Treffer");
  check(/1 nicht mehr im Radar/.test(tool.preview(d)), "die Vorschau nennt unbekannte Treffer");
}

console.log(fails ? `\n${fails} Fehler.` : "\nAlles grün.");
process.exit(fails ? 1 : 0);
