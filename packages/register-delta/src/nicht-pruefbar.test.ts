// Auftraege mit Firmen, die das Portal nicht kennt (02.01.2027): Eine britische Firma liess das
// ganze Insolvenz-Buendel scheitern, das Gericht "Ludwigshafen" den Registerabruf.
import { test } from "node:test";
import assert from "node:assert/strict";
import { fuehreJobAus } from "./jobs";
import { bestandGericht, companyIdAus, NichtImPortal, portalGericht } from "./ids";
import { gerichtImBestand, REGISTERGERICHTE } from "./gerichte";
import { FORMULAR_SKRIPT } from "./insolvenz-portal";
import { parseTrefferliste } from "./insolvenz-parser";
import type { Treffer } from "./parser";

const registerportal = {
  async suche(): Promise<never> { throw new Error("nein"); },
  async bekanntmachungenText() { return { gesperrt: false, text: "" }; },
};
const auftrag = (art: "insolvenz" | "refresh", payload: Record<string, unknown>) => ({ id: "1", art, schluessel: "", payload, prioritaet: 2, leaseUntil: null, versuche: 1, abfragenJeStunde: 60 });
const firma = (companyId: string, gericht: string, nummer: string) => ({ companyId, gericht, art: "HRB", nummer });
const UK = { companyId: "UK_01265975", gericht: "Companies House Cardiff", art: "CRN", nummer: "01265975" };

function insolvenzportal(antwort: (gericht: string, nummer: string) => unknown) {
  const gesucht: string[] = [];
  return {
    gesucht,
    async sucheRegistereintrag(g: string, _a: string, n: number | string) {
      gesucht.push(`${g} ${n}`);
      const r = antwort(g, String(n));
      if (r instanceof Error) throw r;
      return (r ?? { gesperrt: false, fehler: "", zeilen: [] }) as never;
    },
    async ladeText() { return "<p>Das Insolvenzverfahren wird aufgehoben.</p>"; },
  };
}
async function insolvenz(firmen: unknown[], portal: ReturnType<typeof insolvenzportal>) {
  const log: string[] = [];
  let gebucht = 0;
  const e = await fuehreJobAus(auftrag("insolvenz", { firmen, grund: "pool" }), { workerId: "w1", portal: registerportal, insolvenz: async () => portal, takt: { warten: async () => { gebucht++; }, frei: () => 60 }, log: (z) => log.push(z) });
  return { e, log, gebucht };
}

test("insolvenz: Firmen anderer Laender werden ausgelassen, die deutschen davor und danach geprueft", async () => {
  const portal = insolvenzportal((_g, n) => (n === "2" ? { gesperrt: false, fehler: "", zeilen: parseTrefferliste([{ index: 0, zellen: ["14.09.2026", "1 IN 1/26", "Köln", "X GmbH", "Köln", "Köln, HRB 2"] }]) } : undefined));
  const { e, log, gebucht } = await insolvenz([firma("KOELN_HRB_1", "Köln", "1"), UK, firma("KOELN_HRB_2", "Köln", "2")], portal);
  assert.deepEqual(portal.gesucht, ["Köln 1", "Köln 2"]);
  assert.deepEqual(e.insolvenz?.geprueft, ["KOELN_HRB_1", "KOELN_HRB_2"]);
  assert.equal(e.insolvenz?.meldungen.length, 1);
  assert.equal(e.abfragen, 3);
  assert.equal(gebucht, 3, "die ausgelassene Firma kostet keinen Platz");
  assert.match(log.at(-1)!, /ausgelassen: UK_01265975/);
});

test("insolvenz: nur nicht pruefbare Firmen: Auftrag ist erledigt, nichts gilt als geprueft", async () => {
  const { e } = await insolvenz([UK], insolvenzportal(() => new Error("darf nicht gefragt werden")));
  assert.deepEqual(e.insolvenz, { meldungen: [], geprueft: [] });
  assert.equal(e.abfragen, 0);
});

test("insolvenz: unbekanntes deutsches Gericht kippt das Buendel nicht und gilt nicht als geprueft", async () => {
  const portal = insolvenzportal((g) => (g === "Herford" ? new NichtImPortal("Insolvenzportal-Formular: option fehlt Herford") : undefined));
  const { e, log } = await insolvenz([firma("HERFORD_HRB_1", "Herford", "1"), firma("KOELN_HRB_2", "Köln", "2")], portal);
  assert.deepEqual(e.insolvenz?.geprueft, ["KOELN_HRB_2"]);
  assert.match(log[0], /HERFORD_HRB_1: .*option fehlt Herford/);
});

test("insolvenz: Ausfall mittendrin behaelt das Gepruefte, Ausfall bei der ersten Firma stellt den Auftrag zurueck", async () => {
  const haengt = (bei: string) => insolvenzportal((_g, n) => (n === bei ? new Error("timeout: Timed out receiving message from renderer") : undefined));
  const firmen = ["1", "2", "3"].map((n) => firma(`KOELN_HRB_${n}`, "Köln", n));
  const mitte = haengt("2");
  const { e, log } = await insolvenz(firmen, mitte);
  assert.deepEqual(e.insolvenz?.geprueft, ["KOELN_HRB_1"]);
  assert.deepEqual(mitte.gesucht, ["Köln 1", "Köln 2"], "nach dem Ausfall keine weitere Anfrage");
  assert.match(log[0], /KOELN_HRB_2: timeout.*endet nach 1 Firmen/);
  await assert.rejects(insolvenz(firmen, haengt("1")), /timeout/);
});

test("insolvenz: Sperre haelt den Auftrag weiter an", async () => {
  const portal = insolvenzportal((_g, n) => (n === "2" ? { gesperrt: true, fehler: "429", zeilen: [] } : undefined));
  const { e } = await insolvenz([UK, firma("KOELN_HRB_1", "Köln", "1"), firma("KOELN_HRB_2", "Köln", "2"), firma("KOELN_HRB_3", "Köln", "3")], portal);
  assert.equal(e.gesperrt, true);
  assert.deepEqual(e.insolvenz?.geprueft, ["KOELN_HRB_1"]);
  assert.deepEqual(portal.gesucht, ["Köln 1", "Köln 2"]);
});

test("Insolvenzportal: Fehlt das Gericht in der Auswahl, wird nichts abgesendet", () => {
  const laufe = (gericht: string) => {
    let gesendet = 0;
    const auswahl = (texte: string[]) => ({ options: texte.map((text) => ({ text, value: text })), value: "", dispatchEvent() {} });
    const felder: Record<string, unknown> = {
      "frm_suche:ir_registereintrag:som_registergericht:mysom": auswahl(["Köln"]),
      "frm_suche:ir_registereintrag:som_registerart:mysom": auswahl(["HRB"]),
      "frm_suche:ir_registereintrag:itx_registernummer": { value: "", dispatchEvent() {} },
    };
    const document = { getElementById: (id: string) => felder[id] ?? null, querySelectorAll: (s: string) => (s.startsWith("button") ? [{ textContent: "Suchen", click: () => { gesendet++; } }] : []) };
    const antwort = new Function("document", "Event", "a", "b", "c", `return (function(){${FORMULAR_SKRIPT}})(a, b, c)`)(document, class {}, gericht, "HRB", "1") as string[];
    return { antwort, gesendet };
  };
  assert.deepEqual(laufe("Köln").antwort, ["ok", "ok"]);
  assert.equal(laufe("Köln").gesendet, 1);
  assert.deepEqual(laufe("Companies House Cardiff"), { antwort: ["option fehlt Companies House Cardiff", "ok"], gesendet: 0 });
});

const treffer = (nummer: number, extra: Partial<Treffer>): Treffer => ({ kopf: "", kopfGeparst: true, bundesland: "RP", gericht: "", art: "HRB", nummer, zusatz: "", frueher: "", name: "Muster GmbH", sitz: "X", status: "ACTIVE", statusText: "aktuell", historie: [], ...extra });

test("refresh: Kurzform des Gerichts meldet unter der vorhandenen companyId, unbekanntes Gericht haelt den Rest nicht auf", async () => {
  const gesucht: string[] = [];
  const portal = {
    ...registerportal,
    async suche(g: string, _a: string, n: number | string) {
      if (g === "Herford") throw new NichtImPortal("Gericht/Art nicht im Portal-Select: Herford / HRB");
      gesucht.push(portalGericht(g));
      return { gesperrt: false, treffer: [treffer(Number(n), { gericht: portalGericht(g) })], trefferRoh: 1, dauerMs: 1 };
    },
  };
  const e = await fuehreJobAus(auftrag("refresh", { firmen: [{ gericht: "Herford", art: "HRB", nummer: 1 }, { gericht: "Ludwigshafen", art: "HRB", nummer: 3539 }] }), { workerId: "w1", portal, takt: { warten: async () => {}, frei: () => 60 } });
  assert.deepEqual(gesucht, ["Ludwigshafen a.Rhein (Ludwigshafen)"]);
  assert.equal(e.treffer.length, 1);
  assert.equal(companyIdAus(e.treffer[0].gericht, e.treffer[0].art, e.treffer[0].nummer), "LUDWIGSHAFENARHEINLUDWIGSHAFEN_HRB_3539");
  assert.equal(e.unbearbeitet, undefined, "das unbekannte Gericht wird nicht neu eingereiht");
});

test("refresh: andere Fehler der Suche stellen den Auftrag wie bisher zurueck", async () => {
  const portal = { ...registerportal, async suche(): Promise<never> { throw new Error("Zeitueberschreitung"); } };
  await assert.rejects(fuehreJobAus(auftrag("refresh", { firmen: [{ gericht: "Köln", art: "HRB", nummer: 1 }] }), { workerId: "w1", portal, takt: { warten: async () => {}, frei: () => 60 } }), /Zeitueberschreitung/);
});

test("Gerichte: Schreibweisen aus Dokumenten, eindeutig oder gar nicht", () => {
  const faelle: Array<[string, string | null]> = [
    ["Ludwigshafen", "Ludwigshafen a.Rhein (Ludwigshafen)"],
    ["Amtsgericht Ludwigshafen am Rhein", "Ludwigshafen a.Rhein (Ludwigshafen)"],
    ["Amtsgericht Charlottenburg", "Berlin (Charlottenburg)"],
    ["AG Charlottenburg (Berlin)", "Berlin (Charlottenburg)"],
    ["Handelsregister des Amtsgerichts Köln", "Köln"],
    ["Registergericht: MUENCHEN", "München"],
    ["Amtsgericht Frankfurt a.M.", "Frankfurt am Main"],
    ["Frankfurt (Oder)", "Frankfurt/Oder"],
    ["Königstein i.Ts.", "Königstein"],
    ["Freiburg i. Br.", "Freiburg"],
    ["Aachen", "Aachen"],
    ["Frankfurt", null],
    ["Herford", null],
    ["Companies House Cardiff", null],
    ["", null],
  ];
  for (const [text, soll] of faelle) assert.equal(gerichtImBestand(text), soll, text);
  for (const g of REGISTERGERICHTE) {
    assert.equal(gerichtImBestand(g), g, "jedes Gericht des Bestands bleibt, wie es ist");
    assert.equal(bestandGericht(portalGericht(g)), g, "Portal-Schreibweise fuehrt zur selben companyId zurueck");
  }
});
