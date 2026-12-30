import { mkdtempSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const load = async (p) => { const m = await import(p); return m.default && typeof m.default === "object" && Object.keys(m.default).length > 0 ? m.default : m; };
const W = await load("../src/main/discovery/import-warteschlange.ts");
let fails = 0;
const check = (c, msg) => { if (!c) { fails++; console.log("  FAIL", msg); } else console.log("  ok  ", msg); };
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

// Gateway-Attrappe: Register kennt "Alpha GmbH|Herford", sonst nichts; Website-Anlage scheitert fuer "kaputt.de".
function gateway(log) {
  return {
    request: async (pfad, opts = {}) => {
      log.push(pfad);
      const body = opts.body ?? {};
      if (pfad.startsWith("/v1/discovery/candidates")) throw new Error("Nachschlagen sollte entfallen");
      // Seit 2026-12-13 zentrale Zuordnung im Gateway: Alpha GmbH steht im Register, der Rest nicht.
      if (pfad === "/v1/companies/zuordnen") {
        return { ergebnisse: body.firmen.map((f) => (f.name === "Braun" ? { companyId: null, name: null, ort: null, stufe: null, mehrdeutig: [{ companyId: "S_HRB_1", name: "Gottfried Braun GmbH", ort: "Baiersbronn" }, { companyId: "S_HRB_2", name: "Braun Beton GmbH", ort: "Baiersbronn" }], hinweis: null } : f.name === "Wackel GmbH" ? { companyId: null, name: null, ort: null, stufe: null, mehrdeutig: [], hinweis: null, fehler: "master-data 503" } : f.name === "Alpha GmbH" ? { companyId: "ALPHA_HRB_1", name: "Alpha GmbH", ort: f.ort, stufe: "exakt", mehrdeutig: [], hinweis: null } : { companyId: null, name: null, ort: null, stufe: null, mehrdeutig: [], hinweis: null })) };
      }
      if (pfad === "/v1/imports/from-list" && body.dryRun) {
        return { unmatched: body.companies.filter((c) => c.name !== "Alpha GmbH").map((c) => ({ name: c.name, location: c.city, candidates: [] })) };
      }
      if (pfad === "/v1/imports/from-list") return { transactionId: "tx-1" };
      if (pfad === "/v1/companies/web") { if (body.website === "kaputt.de") throw new Error("nicht erreichbar"); return { companyId: `WEB_${body.website}`, neu: true }; }
      if (pfad === "/v1/imports/by-ids") log.push(`ids:${body.companyIds.join()}`);
      if (pfad === "/v1/imports/by-ids") return { transactionId: "tx-2" };
      if (pfad === "/v1/discovery/decisions/zuruecknehmen") { if (gateway.aus) throw new Error("gateway 503"); log.push(body.discoveryIds.join()); return { zurueckgeholt: body.discoveryIds.length }; }
      if (pfad === "/v1/discovery/decisions") return { saved: body.decisions.length };
      throw new Error("unerwartet: " + pfad);
    },
  };
}

console.log("Sammeln, Rückgängig, ein Lauf");
const dir = mkdtempSync(join(tmpdir(), "radar-ws-"));
const log = [];
let laeufe = 0;
const q = new W.RadarImportWarteschlange({ gateway: gateway(log), dir, verzoegerungMs: 200, nachLauf: () => laeufe++ });
const k = (id, name, city, domain) => ({ discoveryId: id, name, city, domain });
q.hinzufuegen([k("a", "Alpha GmbH", "Herford", "alpha.de")], "imported");
q.hinzufuegen([k("b", "Beta GmbH", "Herford", "beta.de")], "imported");
q.hinzufuegen([k("c", "Gamma GmbH", "Herford", "kaputt.de")], "imported");
q.hinzufuegen([k("d", "Delta GmbH", null, "delta.de")], "imported");
q.hinzufuegen([k("e", "Epsilon GmbH", "Herford", "eps.de")], "dismissed");
q.hinzufuegen([k("f", "Zeta GmbH", "Herford", "zeta.de")], "imported");
check(q.stand().eintraege.every((e) => e.status === "wartet"), "alles wartet vor Ablauf der Pause");
q.rueckgaengig("f");
check(!q.stand().eintraege.some((e) => e.discoveryId === "f"), "Rückgängig nimmt Eintrag heraus");
await pause(500);
const st = q.stand();
check(laeufe === 1, `genau ein Lauf (${laeufe})`);
check(!log.some((p) => p.startsWith("/v1/discovery/candidates")), "kein Nachladen der Kandidatenliste");
check(!st.eintraege.some((e) => ["a", "b", "e"].includes(e.discoveryId)), "importierte und ignorierte verlassen die Warteschlange");
const fehler = Object.fromEntries(st.eintraege.filter((e) => e.status === "fehler").map((e) => [e.discoveryId, e.grund]));
check(fehler.c === "Nicht im Register gefunden und über die Website nicht anlegbar.", `Website-Anlage gescheitert → Fehler mit Grund: ${fehler.c}`);
check(!!fehler.d && /Kein Ort/.test(fehler.d), "ohne Ort → Fehler mit Grund");
check(st.zuletzt?.importiert === 2 && st.zuletzt?.ignoriert === 1, `Ergebnis: ${st.zuletzt?.importiert} importiert, ${st.zuletzt?.ignoriert} ignoriert`);
// Seit 2026-12-13 laeuft jeder Radar-Import per Firmen-ID (ein Vorgang).
check(st.zuletzt?.transactionId === "tx-2", "Vorgang verlinkbar");
const entschieden = log.filter((p) => p === "/v1/discovery/decisions").length;
check(entschieden === 1, "Entscheidungen in einem Aufruf");

console.log("Fehler: erneut, ignorieren, zurück");
q.erneut("c", "dismissed");
check(q.stand().eintraege.find((e) => e.discoveryId === "c")?.status === "wartet", "erneut als Ignorieren → wartet");
q.verwerfen("d");
check(!q.stand().eintraege.some((e) => e.discoveryId === "d"), "Zurück in die Liste entfernt den Fehler");
await pause(500);
check(!q.stand().eintraege.some((e) => e.discoveryId === "c"), "ignoriert nach zweitem Lauf");

console.log("Sammelaktion zurücknehmen (PM-2026-0079)");
q.hinzufuegen([k("s1", "S1 GmbH", "Herford", "s1.de"), k("s2", "S2 GmbH", "Herford", "s2.de")], "dismissed");
check(q.alleRueckgaengig().eintraege.length === 0, "solange sie warten: alle auf einmal");
q.hinzufuegen([k("o1", "O1 GmbH", null, "o1.de"), k("o2", "O2 GmbH", null, "o2.de")], "imported");
await q.jetzt();
check(q.stand().eintraege.length === 2 && q.alleRueckgaengig("wartet").eintraege.length === 2 && q.alleRueckgaengig("fehler").eintraege.length === 0, "gescheiterte alle zurück in die Liste");
q.hinzufuegen([k("s1", "S1 GmbH", "Herford", "s1.de"), k("s2", "S2 GmbH", null, null)], "dismissed");
await q.jetzt();
check(q.stand().zuletzt.ignoriert === 2 && q.stand().zuletzt.ruecknehmbar, "danach sind die Ignorierten zurücknehmbar");
gateway.aus = true;
check("error" in (await q.ignorierteZurueck()) && q.stand().zuletzt.ruecknehmbar, "Gateway weg: Es bleibt möglich");
gateway.aus = false;
check((await q.ignorierteZurueck()).zurueckgeholt === 2 && log.includes("s1,s2") && !q.stand().zuletzt.ruecknehmbar, "zurückgeholt werden genau die des letzten Laufs");
check((await q.ignorierteZurueck()).zurueckgeholt === 0, "ein zweites Mal ändert nichts");

console.log("Der echte Grund, und die Auswahl (PM-2026-0114, Patrick 2026-12-30)");
q.hinzufuegen([k("br", "Braun", "Baiersbronn", "braun.de"), k("wa", "Wackel GmbH", "Herford", "wackel.de"), k("ow", "Ohne Website GmbH", "Herford", null)], "imported");
await q.jetzt();
const offen = (id) => q.stand().eintraege.find((e) => e.discoveryId === id);
check(/mehrere passende Firmen/.test(offen("br").grund) && offen("br").auswahl.length === 2, `mehrere im Register → Frage mit Auswahl: ${offen("br").grund}`);
check(/gerade nicht möglich/.test(offen("wa").grund) && !offen("wa").auswahl, `Aussetzer heißt nicht „keine Firma im Register“: ${offen("wa").grund}`);
check(/keine Website bekannt/.test(offen("ow").grund), `ohne Website: ${offen("ow").grund}`);
const O = await load("../src/main/discovery/offene-zuordnungen.ts");
const vermerkt = new O.OffeneZuordnungen(dir).lesen();
check(vermerkt.has("br") && vermerkt.has("ow") && !vermerkt.has("wa"), "dauerhaft offene sind vermerkt (zählen nicht mehr als passend), der Aussetzer nicht");
q.waehlen("br", { companyId: "S_HRB_1", name: "Gottfried Braun GmbH", ort: "Baiersbronn" });
check(offen("br").status === "wartet" && !offen("br").auswahl, "Auswahl angeklickt → wartet");
await q.jetzt();
check(!offen("br") && log.at(-2) === "ids:S_HRB_1", "übernommen wird genau die gewählte Firma");
q.waehlen("wa", "website");
await q.jetzt();
check(!offen("wa") && log.includes("ids:WEB_wackel.de"), "„Keine davon“ legt über die Website an");
q.alleRueckgaengig("fehler");

console.log("Neustart");
q.hinzufuegen([k("g", "Eta GmbH", "Herford", "eta.de")], "imported");
q.stop();
check(existsSync(join(dir, "radar-warteschlange.json")), "Stand gespeichert");
const log2 = [];
const q2 = new W.RadarImportWarteschlange({ gateway: gateway(log2), dir, verzoegerungMs: 100 });
check(q2.stand().eintraege.some((e) => e.discoveryId === "g"), "Klick übersteht Neustart");
await pause(400);
check(!q2.stand().eintraege.some((e) => e.discoveryId === "g") && log2.includes("/v1/imports/by-ids"), "nach Neustart abgeschickt");
q2.stop();

console.log(fails === 0 ? "\nRadar-Warteschlange ok" : `\n${fails} Fehler`);
process.exit(fails === 0 ? 0 : 1);
