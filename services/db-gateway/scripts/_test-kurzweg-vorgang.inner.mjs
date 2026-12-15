// Kurzweg-Vorgaenge (Umsetzungskatalog 2026-12-13, B14), ohne Datenbank und Netz:
// lib/kurzweg-vorgang.ts. Festgehaltene Regeln:
//   * Ein Kurzweg-Vorgang plant nur das Handelsregister. Alle anderen Stufen, die nur "warten",
//     gelten als uebersprungen; die Wiederaufnahme der App findet sie dann nicht mehr.
//   * Ein gewoehnlicher Import (UUID) bleibt, wie er ist.
//   * Die Vorgangs-Kennungen hier muessen zu den Stellen passen, die sie bilden.
import assert from "node:assert/strict";
const K = await import("../src/lib/kurzweg-vorgang.ts");

let fehler = 0;
const pruefe = (name, fn) => { try { fn(); console.log(`  ok   ${name}`); } catch (e) { fehler++; console.log(`  FEHL ${name}\n       ${e.stack ?? e.message}`); } };

console.log("Welche Vorgaenge Kurzweg sind");
pruefe("die Kennungen, die das Gateway selbst bildet", () => {
  // nachholVorgang und ketteVorgang pruefen ihre Kennung in test-gesellschafterliste und
  // test-entscheider-nachholen gegen istKurzwegVorgang (dort sind die Module ohnehin geladen).
  assert.equal(K.istKurzwegVorgang("gesellschafterlisten:7cd31493-c2f0-48a2-84b7-319b693018a5:2026-12"), true);
  assert.equal(K.istKurzwegVorgang("entscheider-kette:7cd31493-c2f0-48a2-84b7-319b693018a5:2026-12"), true);
  assert.equal(K.istKurzwegVorgang("verflechtungen:GUETERSLOH_HRB_4020:mxp8zt8r"), true);
  assert.equal(K.istKurzwegVorgang("vorpruefung:ks_1:user-1:2026-12"), true);
  assert.equal(K.istKurzwegVorgang("register-kurzabruf:5f0c"), true);
});
pruefe("gewoehnliche Importe und Unsinn nicht", () => {
  for (const id of ["8ca105bb-9dac-48ae-8aad-4f8a6ab73f56", "resume:BIELEFELD_HRB_1", "tx-eigen", "", null, undefined, "x:gesellschafterlisten:1"]) assert.equal(K.istKurzwegVorgang(id), false, String(id));
});

console.log("Zellen der Pipeline-Ansicht");
const wartet = { state: "pending", errorCount: 0 };
pruefe("Befund 15.12.: nur das Register hat eine Zeile, der Rest wartet → uebersprungen", () => {
  const z = K.kurzwegZellen({
    masterData: { state: "completed", errorCount: 0 },
    structuredContent: { state: "completed", updatedAt: "2026-12-15T22:03:09Z", errorCount: 0 },
    companyPublication: wartet, website: wartet, companyProfile: wartet, companyContact: wartet, companyEmail: wartet,
  });
  assert.equal(z.structuredContent.state, "completed");
  assert.equal(z.masterData.state, "completed");
  for (const s of ["companyPublication", "website", "companyProfile", "companyContact", "companyEmail"]) assert.equal(z[s].state, "skipped", s);
});
pruefe("die Registerstufe bleibt, wie sie ist, auch wenn sie wartet oder haengt", () => {
  assert.equal(K.kurzwegZellen({ structuredContent: wartet }).structuredContent.state, "pending");
  assert.equal(K.kurzwegZellen({ structuredContent: { state: "in_progress", errorCount: 0 } }).structuredContent.state, "in_progress");
});
pruefe("eine nicht geplante Stufe, die laeuft oder ein Ergebnis hat, bleibt sichtbar", () => {
  const z = K.kurzwegZellen({ companyContact: { state: "in_progress", errorCount: 0 }, website: { state: "completed", errorCount: 0 }, companyEmail: { state: "failed", errorCount: 1 } });
  assert.deepEqual([z.companyContact.state, z.website.state, z.companyEmail.state], ["in_progress", "completed", "failed"]);
});
pruefe("die Eingabe wird nicht veraendert", () => {
  const ein = { website: wartet };
  K.kurzwegZellen(ein);
  assert.equal(ein.website.state, "pending");
});

console.log(fehler === 0 ? "\nalle Pruefungen bestanden" : `\n${fehler} Pruefung(en) fehlgeschlagen`);
process.exit(fehler === 0 ? 0 : 1);
