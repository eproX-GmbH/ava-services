// Radar-/Workflow-Import (Umsetzungskatalog 2026-12-13, B3): sichere Zuordnung → Import per ID
// mit Radar-Merkzettel, mehrdeutig → offen mit Auswahl, Suchfehler → offen, ohne Namensbezug →
// Firma ohne Registereintrag ueber die Website, altes Gateway → bisheriger Abgleich.
import assert from "node:assert/strict";
const D0 = await import("../src/main/discovery/decide.ts");
const D = D0.default ?? D0;
let fehler = 0;
const pruefe = async (name, fn) => { try { await fn(); console.log(`  ok   ${name}`); } catch (e) { fehler++; console.log(`  FEHL ${name}\n       ${e.stack}`); } };

function gateway(antworten) {
  const aufrufe = [];
  return {
    aufrufe,
    request: async (pfad, opts = {}) => {
      aufrufe.push({ pfad, body: opts.body });
      const a = antworten[pfad.split("?")[0]];
      if (typeof a === "function") return a(opts.body);
      if (a instanceof Error) throw a;
      if (a === undefined) throw new Error(`gateway 404: unbekannt ${pfad}`);
      return a;
    },
  };
}
const k = (discoveryId, name, city, domain = discoveryId) => ({ discoveryId, decision: "imported", kandidat: { name, city, domain, country: "DE" } });

console.log("Radar-Import ueber die zentrale Zuordnung");

await pruefe("sicher → Import per ID mit discoveryIds, Hinweis der weichen Stufe", async () => {
  const gw = gateway({
    "/v1/companies/zuordnen": { ergebnisse: [
      { companyId: "OSNABRUECK_HRB_206317", name: "Schomaker Convenience Technik GmbH", ort: "Hilter a.T.W.", stufe: "exakt", mehrdeutig: [], hinweis: null },
      { companyId: "PADERBORN_HRB_12150", name: "Löseke & Marx GmbH", ort: "Paderborn", stufe: "aehnlich", mehrdeutig: [], hinweis: "„Löseke & Marx Maschinen- & Anlagenbau GmbH“ → Löseke & Marx GmbH (Paderborn): nur ähnlicher Name, bitte prüfen." },
    ] },
    "/v1/imports/by-ids": { transactionId: "tx1" },
    "/v1/discovery/decisions": (b) => ({ saved: b.decisions.length }),
  });
  const r = await D.decideCandidates(gw, [k("schomaker-tec.de", "Schomaker Convenience Technik GmbH", "Hilter am Teutoburger Wald"), k("lm-anlagen.de", "Löseke & Marx Maschinen- & Anlagenbau GmbH", "Paderborn-Sennelager")]);
  assert.equal(r.importiert, 2);
  assert.equal(r.transactionId, "tx1");
  const imp = gw.aufrufe.find((a) => a.pfad === "/v1/imports/by-ids").body;
  assert.deepEqual(imp.companyIds, ["OSNABRUECK_HRB_206317", "PADERBORN_HRB_12150"]);
  assert.deepEqual(imp.discoveryIds.map((d) => d.discoveryId), ["schomaker-tec.de", "lm-anlagen.de"]);
  assert.ok(r.hinweise.some((h) => /bitte prüfen/.test(h)));
  assert.ok(!gw.aufrufe.some((a) => a.pfad === "/v1/companies/web"), "keine Firma ohne Register");
  const z = gw.aufrufe.find((a) => a.pfad === "/v1/companies/zuordnen").body.firmen[0];
  assert.equal(z.website, "schomaker-tec.de");
  assert.equal(z.discoveryId, "schomaker-tec.de");
});

await pruefe("mehrdeutig → offen mit Auswahl, Suchfehler → offen, nichts ohne Register angelegt", async () => {
  const gw = gateway({
    "/v1/companies/zuordnen": { ergebnisse: [
      { companyId: null, name: null, ort: null, stufe: null, mehrdeutig: [{ companyId: "A_HRB_1", name: "Meyer Technik GmbH & Co. KG", ort: "Herford" }, { companyId: "A_HRB_2", name: "Meyer Technik GmbH", ort: "Herford" }], hinweis: null },
      { companyId: null, name: null, ort: null, stufe: null, mehrdeutig: [], hinweis: null, fehler: "master-data 503" },
    ] },
    "/v1/discovery/decisions": (b) => ({ saved: b.decisions.length }),
  });
  const r = await D.decideCandidates(gw, [k("meyer-technik.de", "Meyer Technik", "Herford"), k("alpha.de", "Alpha GmbH", "Köln")]);
  assert.equal(r.importiert, 0);
  assert.deepEqual(r.ohneZuordnung, ["Meyer Technik", "Alpha GmbH"]);
  assert.deepEqual(r.offene.map((o) => [o.discoveryId, o.auswahl.map((a) => a.companyId)]), [["meyer-technik.de", ["A_HRB_1", "A_HRB_2"]], ["alpha.de", []]]);
  assert.match(r.offene[1].grund, /gerade nicht möglich/);
  assert.ok(r.hinweise.some((h) => /Welche ist es/.test(h)));
  assert.ok(r.hinweise.some((h) => /nicht möglich/.test(h)));
  assert.ok(!gw.aufrufe.some((a) => a.pfad === "/v1/companies/web"));
  assert.ok(!gw.aufrufe.some((a) => a.pfad === "/v1/imports/by-ids"));
});

await pruefe("Wahl des Nutzers: gewaehlte Registerfirma ohne neuen Abgleich, „keine davon“ ueber die Website", async () => {
  const gw = gateway({
    "/v1/companies/web": { companyId: "WEB_AREUS_DE", neu: true },
    "/v1/imports/by-ids": { transactionId: "tx9" },
    "/v1/discovery/decisions": (b) => ({ saved: b.decisions.length }),
  });
  const r = await D.decideCandidates(gw, [{ ...k("meyer-technik.de", "Meyer Technik", "Herford"), wahl: { companyId: "A_HRB_2", name: "Meyer Technik GmbH" } }, { ...k("areus.de", "Areus Engineering GmbH", "Herrenberg"), wahl: "website" }]);
  assert.equal(r.importiert, 2);
  assert.deepEqual(gw.aufrufe.find((a) => a.pfad === "/v1/imports/by-ids").body.companyIds, ["A_HRB_2", "WEB_AREUS_DE"]);
  assert.ok(!gw.aufrufe.some((a) => a.pfad === "/v1/companies/zuordnen"));
  assert.deepEqual(r.offene, []);
});

await pruefe("ohne Namensbezug im Register → Firma ohne Registereintrag ueber die Website", async () => {
  const gw = gateway({
    "/v1/companies/zuordnen": { ergebnisse: [{ companyId: null, name: null, ort: null, stufe: null, mehrdeutig: [], hinweis: null }] },
    "/v1/companies/web": { companyId: "WEB_JN-MASCHINENBAU_DE", neu: true },
    "/v1/imports/by-ids": { transactionId: "tx2" },
    "/v1/discovery/decisions": (b) => ({ saved: b.decisions.length }),
  });
  const r = await D.decideCandidates(gw, [k("jn-maschinenbau.de", "JN Maschinenbau", "Belm")]);
  assert.equal(r.importiert, 1);
  const imp = gw.aufrufe.find((a) => a.pfad === "/v1/imports/by-ids").body;
  assert.deepEqual(imp.companyIds, ["WEB_JN-MASCHINENBAU_DE"]);
  assert.deepEqual(imp.discoveryIds, []);
  assert.ok(r.hinweise.some((h) => /nicht im Register gefunden/.test(h)));
});

await pruefe("Schranke im Gateway findet die Registerfirma beim Anlegen → deren Hinweis", async () => {
  const gw = gateway({
    "/v1/companies/zuordnen": { ergebnisse: [{ companyId: null, name: null, ort: null, stufe: null, mehrdeutig: [], hinweis: null }] },
    "/v1/companies/web": { companyId: "X_HRB_1", neu: false, konflikt: [{ companyId: "X_HRB_1", name: "X GmbH" }], zuordnung: { stufe: "name_im_land", hinweis: "„X“ → X GmbH (Y): gleicher Name, Sitz laut Register Y statt Z." } },
    "/v1/imports/by-ids": { transactionId: "tx3" },
    "/v1/discovery/decisions": (b) => ({ saved: b.decisions.length }),
  });
  const r = await D.decideCandidates(gw, [k("x.de", "X", "Z")]);
  assert.deepEqual(gw.aufrufe.find((a) => a.pfad === "/v1/imports/by-ids").body.companyIds, ["X_HRB_1"]);
  assert.ok(r.hinweise.some((h) => /Sitz laut Register/.test(h)));
});

await pruefe("Startpaket geht an den Import per ID", async () => {
  const gw = gateway({
    "/v1/companies/zuordnen": { ergebnisse: [{ companyId: "A_HRB_1", name: "A GmbH", ort: "B", stufe: "exakt", mehrdeutig: [], hinweis: null }] },
    "/v1/imports/by-ids": { transactionId: "tx4" },
    "/v1/discovery/decisions": (b) => ({ saved: b.decisions.length }),
  });
  await D.decideCandidates(gw, [k("a.de", "A GmbH", "B")], { startpaket: true });
  assert.equal(gw.aufrufe.find((a) => a.pfad === "/v1/imports/by-ids").body.startpaket, true);
});

await pruefe("aelteres Gateway ohne Zuordnung (404) → bisheriger Abgleich", async () => {
  const gw = gateway({
    "/v1/imports/from-list": (b) => (b.dryRun ? { unmatched: [] } : { transactionId: "tx-alt" }),
    "/v1/discovery/decisions": (b) => ({ saved: b.decisions.length }),
  });
  const r = await D.decideCandidates(gw, [k("a.de", "A GmbH", "B")]);
  assert.equal(r.transactionId, "tx-alt");
  assert.equal(r.importiert, 1);
});

console.log(fehler ? `\n${fehler} Fehler` : "\nalles gruen");
process.exit(fehler ? 1 : 0);
