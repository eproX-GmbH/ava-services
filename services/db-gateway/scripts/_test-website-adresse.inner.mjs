// Website-Adressen sind vollstaendig (PM-2026-0123): "Invalid URL" beendete Kontaktlaeufe.
import assert from "node:assert/strict";
const { vollstaendigeAdresse } = await import("../src/lib/website-adresse.ts");
const faelle = [
  ["bk-cad.de", "https://bk-cad.de"],
  [" www.firma.de/kontakt ", "https://www.firma.de/kontakt"],
  ["//firma.de", "https://firma.de"],
  ["http://firma.de/", "http://firma.de/"],
  ["https://firma.de/team?x=1", "https://firma.de/team?x=1"],
  ["müller-bau.de", "https://müller-bau.de"],
  ["", null], [null, null], [undefined, null], ["keine Website", null], ["firma", null], ["ftp://firma.de", null], ["mailto:info@firma.de", null],
];
for (const [roh, soll] of faelle) assert.equal(vollstaendigeAdresse(roh), soll, String(roh));
for (const [, soll] of faelle) if (soll) new URL(soll); // wirft nicht
console.log("Website-Adressen ok");
