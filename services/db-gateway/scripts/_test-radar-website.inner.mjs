// Website aus dem Firmenradar (src/lib/radar-website.ts, PM-2026-0064): strenge Zuordnung.
import assert from "node:assert/strict";
const R0 = await import("../src/lib/radar-website.ts");
const R = R0.default ?? R0;
let fehler = 0;
const pruefe = (name, fn) => { try { fn(); console.log(`  ok   ${name}`); } catch (e) { fehler++; console.log(`  FEHL ${name}\n       ${e.message}`); } };
const z = (discoveryId, name, masterCompanyId = null, domain = null) => ({ discoveryId, name, masterCompanyId, domain });
console.log("Website aus dem Firmenradar");
pruefe("vom Radar gemerkte Register-Firma", () => {
  assert.deepEqual(R.radarWahl([z("baumgarten-bsa.de", "Baumgarten Silo- und Anlagentechnik GmbH", "BADOEYNHAUSEN_HRB_4810")], "BADOEYNHAUSEN_HRB_4810", "Baumgarten Silo- und Anlagentechnik GmbH"), { domain: "baumgarten-bsa.de", discoveryId: "baumgarten-bsa.de", weg: "register" });
});
pruefe("gleicher Name trotz Schreibweise und Rechtsform (Faelle vom 02.12.)", () => {
  assert.equal(R.radarWahl([z("neue-jaeger.de", "Neue JÄGER Maschinenbau GmbH & Co. KG")], "BADOEYNHAUSEN_HRA_9137", "Neue Jäger Maschinenbau GmbH & Co. KG")?.domain, "neue-jaeger.de");
  assert.equal(R.radarWahl([z("atbwater.de", "ATB Water")], "BADOEYNHAUSEN_HRB_3847", "ATB WATER GmbH")?.domain, "atbwater.de");
  assert.equal(R.radarWahl([z("primus-praezision.de", "Primus Präzisionstechnik GmbH & Co. KG")], "STADTHAGEN_HRA_2114", "Primus Präzisionstechnik GmbH & Co. KG")?.weg, "name");
});
pruefe("mehrere verschiedene Websites zum Namen, zu kurzer Name, fremde Register-Firma: nichts", () => {
  assert.equal(R.radarWahl([z("mueller-bau.de", "Müller Bau GmbH"), z("mueller-bau-koeln.de", "Müller Bau GmbH")], "X_HRB_1", "Müller Bau GmbH"), null);
  assert.equal(R.radarWahl([z("masa-group.com", "MASA GmbH")], "X_HRB_1", "MASA GmbH"), null);
  assert.equal(R.radarWahl([z("andere.de", "Primus Präzisionstechnik GmbH & Co. KG", "ANDERE_HRA_9")], "STADTHAGEN_HRA_2114", "Primus Präzisionstechnik GmbH & Co. KG"), null);
  assert.equal(R.radarWahl([], "X_HRB_1", "Irgendwer GmbH"), null);
  assert.equal(R.radarWahl([z("neue-jaeger.de", "Neue Jäger Maschinenbau GmbH & Co. KG")], "X_HRB_1", null), null);
});
pruefe("Domain aus Feld oder Kennung, Unsinn faellt weg", () => {
  assert.equal(R.radarDomain({ discoveryId: "x", domain: "https://www.Firma.de/kontakt" }), "firma.de");
  assert.equal(R.radarDomain({ discoveryId: "firma.de", domain: null }), "firma.de");
  assert.equal(R.radarDomain({ discoveryId: "places:abc123", domain: null }), null);
});
console.log(fehler ? `\n${fehler} Fehler` : "\nalles gruen");
process.exit(fehler ? 1 : 0);
