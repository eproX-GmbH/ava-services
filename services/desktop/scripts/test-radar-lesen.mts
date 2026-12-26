// Radar: Websites neuer Firmen lesen (Befunde der echten Suche am 2026-12-25).
//   ../../node_modules/.bin/tsx scripts/test-radar-lesen.mts
//
// Echter Lesedienst gegen ein nachgestelltes Gateway. Tote Adressen enden auf .invalid (gibt es im DNS nie),
// lesbare Websites, Embedding und KI-Modell sind feste Antworten.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const load = async (p: string) => { const m: any = await import(p); return m.default && typeof m.default === "object" && Object.keys(m.default).length > 0 ? m.default : m; };
process.env.AVA_DATA_DIR = mkdtempSync(join(tmpdir(), "ava-radar-lesen-"));
const { setPlatform } = await load("../src/core/platform.ts");
const { createNodePlatform } = await load("../src/core/platform-node.ts");
setPlatform(createNodePlatform());
const { ProfileWorker } = await load("../src/main/discovery/profile-worker.ts");
const { crawlSite } = await load("../src/main/discovery/profiler.ts");

let fails = 0;
const check = (ok: boolean, msg: string) => { if (!ok) fails++; console.log(`${ok ? "  ok" : "  FAIL"} ${msg}`); };
console.warn = () => {};

globalThis.fetch = (async (url: any) => {
  const u = String(url);
  if (u.includes("/api/embed")) return new Response(JSON.stringify({ embeddings: [[1, 0]] }), { status: 200 });
  if (u.includes(".invalid")) throw new TypeError("fetch failed");
  if (u.endsWith("/robots.txt")) return new Response("", { status: 404 });
  return new Response(`<html><body>${"Wir bauen Sondermaschinen in Bielefeld. ".repeat(20)}</body></html>`, { status: 200, headers: { "content-type": "text/html" } });
}) as typeof fetch;

/** Gateway wie im Betrieb: Liste ohne Profile, hoechstens 500; gescheiterte bleiben (aelteres Gateway) vorn stehen. */
function aufbau(o: { tot: number; frisch: number; plan: string | null; cache?: string | null; kiAus?: boolean; ablauf?: string[]; vorn?: object[]; formen?: string[]; abfragen?: string[] }) {
  const firmen = [
    ...Array.from({ length: o.tot }, (_, i) => `tot-${i}.invalid`),
    ...Array.from({ length: o.frisch }, (_, i) => `frisch-${i}.example`),
  ].map((d) => ({ discoveryId: d, name: d, city: "Bielefeld", category: null, domain: d, profiledAt: null as string | null }));
  firmen.unshift(...((o.vorn ?? []) as typeof firmen));
  let ki = 0;
  const gelesen = () => firmen.filter((f) => f.profiledAt).length;
  const gateway = {
    request: async (pfad: string, opts: any = {}) => {
      if (pfad === "/v1/usage") { if (o.plan === null) throw new Error("gateway 401"); return { tier: o.plan }; }
      if (pfad.startsWith("/v1/discovery/candidates?")) o.abfragen?.push(pfad);
      if (pfad.startsWith("/v1/discovery/candidates?")) return { candidates: firmen.filter((f) => !f.profiledAt).slice(0, 500) };
      if (pfad.endsWith("/profil-fehler")) return {};
      if (pfad.endsWith("/profile") && opts.method === "PUT") { firmen.find((f) => pfad.includes(encodeURIComponent(f.discoveryId)))!.profiledAt = new Date().toISOString(); return { saved: true }; }
      throw new Error(`gateway 404: ${pfad}`);
    },
  };
  const providers = {
    getStatus: () => ({ ready: true, kind: "openai" }),
    getProducerModelOverride: () => null,
    streamChat: async function* () {
      ki++;
      if (o.kiAus) { yield { errorMessage: "503" }; return; }
      yield { contentDelta: JSON.stringify({ branche: "Maschinenbau", kurzbeschreibung: "Baut Sondermaschinen.", leistungen: ["Sondermaschinen"], zielkunden: "Industrie", region: "OWL", groessenIndiz: "", keywords: ["Maschinen"], systeme: [], ort: "Bielefeld", plz: "33602", mitarbeiterLeistungen: [], websitePasst: true }) };
      yield { done: true };
    },
  };
  const worker = new ProfileWorker({ gateway, providers, getPrioritizeTerms: () => [], getRechtsformen: () => o.formen ?? [], isSignedIn: () => true, isLlmBusy: () => false, getTier: () => o.cache ?? null,
    onDrained: () => { o.ablauf?.push(`Schluss bei ${gelesen()}`); },
    zwischenBewerten: async () => { const n = gelesen(); await new Promise((r) => setTimeout(r, 30)); o.ablauf?.push(`bewertet ab ${n}`); } });
  return { worker, gelesen, ki: () => ki };
}

{
  const start = Date.now();
  const gruende: string[] = [];
  const t = await crawlSite("gibt-es-nicht.invalid", undefined, (g: string) => gruende.push(g));
  check(t === null && /^Website nicht erreichbar/.test(gruende[0] ?? "") && Date.now() - start < 3_000, `tote Adresse sofort erkannt (${Date.now() - start} ms, ${gruende[0]})`);
}
{
  const a = aufbau({ tot: 130, frisch: 20, plan: "pro" });
  const r: any = await a.worker.drain();
  check(a.gelesen() === 20 && r.profiliert === 20, `frische Funde werden gelesen, auch wenn die erste Runde nur tote Websites hat (${a.gelesen()} von 20)`);
  check(r.betrachtet === 150, `bezahlter Plan, noch nicht im Zwischenspeicher: kein Wochenkontingent (${r.betrachtet} betrachtet)`);
}
{
  const a = aufbau({ tot: 0, frisch: 45, plan: "free" });
  await a.worker.drain();
  check(a.gelesen() === 30, `kostenloser Plan: weiter 30 pro Woche (${a.gelesen()})`);
}
{
  const a = aufbau({ tot: 0, frisch: 250, plan: "pro", kiAus: true });
  await a.worker.drain();
  check(a.ki() === 100, `KI-Modell weg: nach einer Runde Schluss, der Rest bleibt fuer spaeter (${a.ki()} Versuche)`);
}
{
  const ablauf: string[] = [];
  const a = aufbau({ tot: 0, frisch: 250, plan: "pro", ablauf });
  await a.worker.drain();
  check(ablauf[0] === "bewertet ab 100" && ablauf.at(-1) === "Schluss bei 250", `bewertet wird schon waehrend des Lesens, abschliessend zuletzt (${ablauf.join(", ")})`);
}
{
  // Eine Firma im Bestand hatte "47" als Website (gespeichert als "0.47"): Der Fehler dabei brach jeden Durchgang ab.
  const ablauf: string[] = [];
  const f = (d: string) => ({ discoveryId: d, name: d, city: "Herford" as string | null, category: null, domain: d, profiledAt: null });
  const kaputt = f("kaputt.example");
  Object.defineProperty(kaputt, "city", { get() { throw new Error("unerwartet"); } });
  const a = aufbau({ tot: 0, frisch: 20, plan: "pro", ablauf, vorn: [f("0.47"), f("47"), kaputt] });
  const r: any = await a.worker.drain();
  check(a.gelesen() === 20 && r.crawlFehler === 3 && ablauf.at(-1) === "Schluss bei 20", `eine kaputte Firma bricht den Durchgang nicht ab (${a.gelesen()} von 20 gelesen, ${r.crawlFehler} Fehler, ${ablauf.at(-1)})`);
  const { domainFromUrl } = await load("../src/main/discovery/scan.ts");
  check(["47", "http://192.168.1.10/", "https://0.47"].every((x) => domainFromUrl(x) === null) && domainFromUrl("https://www.müller.de/") === "xn--mller-kva.de", "Zahl und IP-Adresse werden nicht als Website uebernommen");
  const gruende: string[] = [];
  check((await crawlSite("47", undefined, (g: string) => gruende.push(g))) !== undefined, "unbrauchbare Adresse wirft keinen Fehler");
}
{
  const { fensterSkript } = await load("../src/main/fenster-skript.ts");
  const fenster = (f: () => Promise<unknown>) => ({ webContents: { executeJavaScript: f } });
  const start = Date.now();
  const stumm = await fensterSkript(fenster(() => new Promise(() => {})), "x", { ms: 200 }).then(() => "Antwort", (e: Error) => e.message);
  check(stumm === "Seite antwortet nicht" && Date.now() - start < 2_000, `Seite, die nie antwortet, haelt nichts auf (${Date.now() - start} ms)`);
  check((await fensterSkript(fenster(async () => "Text"), "x")) === "Text", "normale Seite: Ergebnis kommt durch");
}
console.log(fails ? `\n${fails} Fehler.` : "\nAlles grün.");
process.exit(fails ? 1 : 0);
