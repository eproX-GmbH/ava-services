// Firmenstatus-Waechter (B32): prueft er ueberhaupt Firmen, meldet er einmal, fasst er Altfaelle zusammen?
//   ../../node_modules/.bin/tsx scripts/test-status-waechter.mts
//
// Bis v0.1.1021 las der Waechter Feldnamen, die das Gateway nicht liefert, und pruefte nie eine Firma.
// Deshalb kommen Feldname und Seitenparameter hier aus der Route selbst.
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const load = async (p: string) => { const m: any = await import(p); return m.default && typeof m.default === "object" && Object.keys(m.default).length > 0 ? m.default : m; };
process.env.AVA_DATA_DIR = mkdtempSync(join(tmpdir(), "ava-status-"));
const { setPlatform } = await load("../src/core/platform.ts");
const { createNodePlatform } = await load("../src/core/platform-node.ts");
setPlatform(createNodePlatform());
const { StatusWatcher } = await load("../src/main/status-watcher.ts");
const { AlertsStore } = await load("../src/main/agent/alerts-store.ts");

let fails = 0;
const check = (ok: boolean, msg: string) => { if (!ok) fails++; console.log(`${ok ? "  ok" : "  FAIL"} ${msg}`); };

// ---- Vertrag mit dem Gateway: Namen aus der Route lesen ----
const route = readFileSync(join(import.meta.dirname, "../../db-gateway/src/routes/v1/companies-matrix.ts"), "utf8");
const antwort = route.slice(route.indexOf("const CompaniesMatrixResponseShape"), route.indexOf("const CompaniesMatrixQuery"));
const abfrage = route.slice(route.indexOf("const CompaniesMatrixQuery"), route.indexOf("interface UpstreamCompany"));
const LISTE = /(\w+): z\.array\(/.exec(antwort)?.[1] ?? "?";
const PARAMETER = new Set([...abfrage.matchAll(/^ {2}(\w+): z/gm)].map((m) => m[1]!));
const MAX = Number(/pageSize: .*\.max\((\d+)\)/.exec(abfrage)?.[1]);
check(LISTE === "companies" && PARAMETER.has("pageNumber") && MAX === 200, `Route gelesen: Liste „${LISTE}“, Seite „pageNumber“, höchstens ${MAX}`);

type Firma = { companyId: string; name: string; [k: string]: unknown };
const firma = (i: number, extra: object = {}): Firma => ({ companyId: `F${i}`, name: `Firma ${i} GmbH`, registerStatus: "ACTIVE", ...extra });
const aufbau = (firmen: Firma[], opt: { stand?: object; dir?: string } = {}) => {
  const dir = opt.dir ?? mkdtempSync(join(tmpdir(), "ava-status-w-"));
  if (opt.stand) writeFileSync(join(dir, "status-watcher.json"), JSON.stringify(opt.stand));
  const store = new AlertsStore(dir); store.probe();
  const z = { firmen, gemeldet: [] as any[], protokoll: [] as any[], kaputtAbSeite: 0, form: null as null | ((r: any) => any), dir };
  const w = new StatusWatcher({
    gatewayRequest: async (pfad: string) => {
      const u = new URL(pfad, "http://x");
      if (u.pathname.endsWith("/shareholders")) return { veraenderungen: { vorherigeListeDatum: "2026-01-01", neu: [{ typ: "PERSON", personName: "Petra Neu", gesellschafterFirmaText: null, gesellschafterCompanyId: null, prozent: 50 }], weg: [], geaendert: [] } };
      for (const k of u.searchParams.keys()) if (!PARAMETER.has(k)) throw new Error(`unbekannter Parameter ${k}`);
      const seite = Number(u.searchParams.get("pageNumber") ?? 1), groesse = Number(u.searchParams.get("pageSize") ?? 50);
      if (groesse > MAX) throw new Error("Seite zu gross");
      if (z.kaputtAbSeite && seite >= z.kaputtAbSeite) throw new Error("503");
      const r = { pageNumber: seite, pageSize: groesse, count: z.firmen.length, [LISTE]: z.firmen.slice((seite - 1) * groesse, seite * groesse) };
      return z.form ? z.form(r) : r;
    },
    isSignedIn: () => true, tenantId: () => null,
    addAlert: (i: any) => store.add({ tenantId: null, ...i }),
    notify: (a: any) => z.gemeldet.push(a),
    audit: (e: any) => z.protokoll.push(e),
  }, dir);
  return { z, w, store };
};
const snap = (dir: string) => JSON.parse(readFileSync(join(dir, "status-watcher.json"), "utf8"));

console.log("Prüfen und melden");
{
  const { z, w } = aufbau([firma(1), firma(2, { insolvencyStatus: "EROEFFNET" })], { stand: {} });
  const r = await w.pruefeJetzt();
  check(r.geprueft === 2 && r.gemeldet === 1, "leere Merkdatei aus alten Versionen: beide Firmen geprüft, eine gemeldet");
  check(z.gemeldet[0]?.companyId === "F2" && z.gemeldet[0]?.severity === "urgent" && /^Insolvent: Firma 2/.test(z.gemeldet[0]?.headline), "Insolvenz kommt dringend und mit Firmenbezug");
  check(z.protokoll.length === 1 && /2 Firmen/.test(z.protokoll[0].summary), "jeder Lauf steht mit der Zahl der Firmen im Protokoll");
  await w.pruefeJetzt();
  check(z.gemeldet.length === 1, "zweiter Lauf meldet nichts doppelt");
  z.firmen = [firma(1, { registerStatus: "CLOSED" }), firma(2, { insolvencyStatus: "EROEFFNET" })];
  await w.pruefeJetzt();
  check(z.gemeldet.length === 2 && z.gemeldet[1].companyId === "F1" && /Gelöscht/.test(z.gemeldet[1].headline), "neue Löschung wird gemeldet");
}
{
  const { z, w } = aufbau([firma(1, { insolvencyStatus: "EROEFFNET", zustand: "ruhend" })]);
  await w.pruefeJetzt();
  check(z.gemeldet.length === 0, "ruhende Firma meldet nichts");
}
console.log("Alle Seiten");
{
  const viele = Array.from({ length: 450 }, (_, i) => firma(i + 1));
  viele[449] = firma(450, { registerStatus: "LOESCHUNG_ANGEKUENDIGT" });
  const { z, w } = aufbau(viele);
  const r = await w.pruefeJetzt();
  check(r.geprueft === 450 && z.gemeldet[0]?.companyId === "F450", "450 Firmen über drei Seiten, Treffer auf der letzten");
}
console.log("Altfälle gesammelt");
{
  const alt = Array.from({ length: 40 }, (_, i) => firma(i + 1, i % 2 ? { insolvencyStatus: "EROEFFNET" } : { insolvencyStatus: "AUFGEHOBEN" }));
  const { z, w, store } = aufbau([...alt, firma(99)], { stand: {} });
  const r = await w.pruefeJetzt();
  const a = z.gemeldet[0];
  check(z.gemeldet.length === 1 && r.gemeldet === 40, "40 Altfälle: eine Meldung statt vierzig");
  check(a.headline === "Firmenstatus: Warnungen bei 40 deiner Firmen" && a.severity === "urgent" && a.firmen.length === 40, "Überschrift, Dringlichkeit, alle Firmen hinterlegt");
  check((a.rationale.match(/^- \[/gm) ?? []).length === 25 && /Dazu 15 weitere/.test(a.rationale) && a.rationale.length < 3600, `25 Zeilen, Rest gezählt, passt in eine Telegram-Nachricht (${a.rationale.length} Zeichen)`);
  check(/insolvent$/.test(a.rationale.split("\n").find((l: string) => l.startsWith("- ["))), "Dringendes steht oben");
  await w.pruefeJetzt();
  check(store.list().length === 1, "zweiter Lauf: keine weitere Sammelmeldung");
  z.firmen = [...alt, firma(99, { registerStatus: "CLOSED" })];
  await w.pruefeJetzt();
  check(z.gemeldet.length === 2 && z.gemeldet[1].companyId === "F99", "danach kommt jede neue Änderung einzeln");
}
console.log("Fehler verschlucken keine Wechsel");
{
  const viele = Array.from({ length: 250 }, (_, i) => firma(i + 1, { gesellschafterStand: "2026-01-01|a" }));
  const { z, w } = aufbau(viele);
  await w.pruefeJetzt();
  const vorher = JSON.stringify(snap(z.dir));
  z.kaputtAbSeite = 2;
  const r = await w.pruefeJetzt();
  check(r.geprueft === 0 && JSON.stringify(snap(z.dir)) === vorher && z.protokoll.at(-1).severity === "warning", "Seite 2 nicht geladen: Stand bleibt, Fehler steht im Protokoll");
  z.kaputtAbSeite = 0;
  z.form = (x) => ({ items: x.companies, total: x.count });
  await w.pruefeJetzt();
  check(/ohne Firmenliste/.test(z.protokoll.at(-1).metadata.grund), "anderes Antwortformat fällt auf statt still nichts zu prüfen");
}
console.log("Gesellschafterwechsel");
{
  const { z, w } = aufbau([firma(1, { gesellschafterStand: "2024-05-05|a" })], { stand: {} });
  await w.pruefeJetzt();
  z.firmen = [firma(1, { gesellschafterStand: "2024-05-05|b" })];
  await w.pruefeJetzt();
  check(z.gemeldet.length === 0, "dieselbe Liste neu gelesen (ältere Listen inzwischen bekannt): keine Meldung");
  z.firmen = [firma(1, { gesellschafterStand: "2026-12-01|c" })];
  await w.pruefeJetzt();
  check(z.gemeldet.length === 1 && /^Gesellschafterwechsel: Firma 1/.test(z.gemeldet[0].headline), "Liste mit neuerem Datum: eine Meldung");
}
console.log(fails ? `\n${fails} Fehler` : "\nalles ok");
process.exit(fails ? 1 : 0);
