// Schaetzung der LinkedIn-Abrufe: Eintraege mal Preis, Startpreis nur bei den Firmen-Actors.
import assert from "node:assert/strict";
const M = await import("../src/lib/apify-preise.ts");
const { kundenPreistabelle, kundenpreisCents, schaetzeLaufUsd } = M.schaetzeLaufUsd ? M : M.default;

let n = 0;
const fall = (name, fn) => { fn(); n++; console.log(`  ok   ${name}`); };
const nah = (ist, soll) => assert.ok(Math.abs(ist - soll) < 1e-9, `${ist} statt ${soll}`);

fall("Person: nur die Eintraege, keine Startgebuehr", () => {
  nah(schaetzeLaufUsd("harvestapi~linkedin-profile-reactions", { profiles: ["a"], maxItems: 10 }), 0.02);
  nah(schaetzeLaufUsd("harvestapi/linkedin-profile-comments", { profiles: ["a", "b"], maxItems: 10 }), 0.04);
  assert.equal(kundenpreisCents(0.02), 7);
});
fall("Kundenpreisliste: Beobachtung ohne Betrag je Lauf", () => {
  const b = kundenPreistabelle().filter((p) => p.beobachtung);
  assert.deepEqual(b.map((p) => p.centsJeLauf), b.map(() => 0));
  assert.equal(b.find((p) => p.schluessel === "PROFILE_REACTIONS").centsJe1000, 736);
});
fall("Mitarbeiterabruf behaelt seinen Startpreis, unbekannter Actor wird vorsichtig geschaetzt", () => {
  nah(schaetzeLaufUsd("harvestapi~linkedin-company-employees", { companies: ["a"], maxItems: 50 }), 0.42);
  nah(schaetzeLaufUsd("fremd~actor", { maxItems: 10 }), 0.06);
});
fall("per Env ueberschreibbar", () => {
  process.env.APIFY_START_PROFILE_REACTIONS_USD = "0.01";
  nah(schaetzeLaufUsd("harvestapi~linkedin-profile-reactions", { maxItems: 10 }), 0.03);
  assert.equal(kundenPreistabelle().find((p) => p.schluessel === "PROFILE_REACTIONS").centsJeLauf, 4);
  delete process.env.APIFY_START_PROFILE_REACTIONS_USD;
});
console.log(`\nalles gruen (${n})`);
