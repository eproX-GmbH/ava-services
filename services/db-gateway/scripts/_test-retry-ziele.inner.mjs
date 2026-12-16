// Stufen-Neustart (Befund 2026-12-16, AFS Holding GmbH), ohne Datenbank und Netz:
// lib/retry-ziele.ts. Festgehaltene Regeln:
//   * Eine Stufe gilt erst als "laeuft", wenn ein Ausloeser unterwegs ist, den ein Dienst
//     empfaengt. Das Firmenprofil hat nur den Website-Ausloeser; den frueheren zweiten aus dem
//     Unternehmensgegenstand empfaengt seit dem 2026-05-04 niemand.
//   * Profil und Kontakte ohne Website koennen nicht laufen: uebersprungen, mit Begruendung.
//   * Fehlt der Ausgangsdatensatz aus anderem Grund, endet die automatische Wiederholung;
//     bei gestoertem Dienst wird spaeter erneut versucht.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const Z = await import("../src/lib/retry-ziele.ts");

let fehler = 0;
const pruefe = (name, fn) => { try { fn(); console.log(`  ok   ${name}`); } catch (e) { fehler++; console.log(`  FEHL ${name}\n       ${e.stack ?? e.message}`); } };

const STUFEN = ["structuredContent", "companyPublication", "website", "companyProfile", "companyContact", "companyEmail", "deepResearch", "jobPostings"];
const keineWebsite = { ok: false, status: 404, grund: Z.GRUND_KEINE_WEBSITE };

console.log("Ziele je Stufe");
pruefe("jede Stufe hat ein Ziel und einen Dienstnamen", () => {
  for (const s of STUFEN) {
    assert.ok(Z.RETRY_DISPATCH[s]?.length >= 1, s);
    assert.equal(typeof Z.STAGE_TO_SERVICE[s], "string", s);
  }
  assert.deepEqual(Object.keys(Z.RETRY_DISPATCH).sort(), [...STUFEN].sort());
});
pruefe("das Firmenprofil hat nur den Website-Ausloeser", () => {
  assert.deepEqual(Z.RETRY_DISPATCH.companyProfile, [{ kind: "gateway", producer: "website", stage: "companyProfile" }]);
});
pruefe("der Ausloeser ohne Empfaenger wird nirgends mehr gesendet", () => {
  // structuredContent.upsertCompanyProfile baut das Ereignis structuredContent.createCompanyProfile;
  // der Profil-Dienst bindet nur website.createCompanyProfile.
  const quelle = readFileSync(new URL("../src/lib/retry-publish.ts", import.meta.url), "utf8");
  assert.equal(/structuredContent\s*\.\s*upsertCompanyProfile/.test(quelle), false);
});
pruefe("die Schritte im Schema und im Modul sind dieselben", () => {
  const schema = readFileSync(new URL("../src/routes/v1/schemas.ts", import.meta.url), "utf8");
  const block = /export const RetryStage = z\.enum\(\[([\s\S]*?)\]\);/.exec(schema)?.[1] ?? "";
  const imSchema = [...block.matchAll(/^\s*"([A-Za-z]+)",/gm)].map((m) => m[1]);
  assert.deepEqual(imSchema.sort(), [...STUFEN].sort());
});

console.log("Was aus dem Versand folgt");
pruefe("ein Ausloeser unterwegs: die Stufe laeuft", () => {
  assert.deepEqual(Z.retryAusgang("website", [{ ok: true, status: 202 }]), { art: "angestossen" });
  assert.equal(Z.retryAusgang("companyEmail", [{ ok: true, status: 202 }, { ok: false, status: 502 }]).art, "angestossen");
});
pruefe("Befund 16.12.: Firmenprofil einer Firma ohne Website → uebersprungen, nicht laeuft", () => {
  const a = Z.retryAusgang("companyProfile", [keineWebsite]);
  assert.equal(a.art, "ohne_website");
  assert.match(a.meldung, /keine Website bekannt/);
  assert.match(a.meldung, /Firmenprofil/);
  assert.match(a.meldung, /übersprungen/);
});
pruefe("Kontakte ohne Website ebenso", () => {
  const a = Z.retryAusgang("companyContact", [keineWebsite]);
  assert.equal(a.art, "ohne_website");
  assert.match(a.meldung, /Kontaktsuche/);
});
pruefe("404 aus anderem Grund (kein Firmenname, kein Registerdatensatz): aussichtslos", () => {
  assert.equal(Z.retryAusgang("companyContact", [{ ok: false, status: 404 }]).art, "aussichtslos");
  assert.equal(Z.retryAusgang("website", [{ ok: false, status: 404 }]).art, "aussichtslos");
  // Der Grund "keine Website" macht nur Stufen uebersprungen, die an der Website haengen.
  assert.equal(Z.retryAusgang("companyEmail", [keineWebsite]).art, "aussichtslos");
  assert.match(Z.retryAusgang("website", [{ ok: false, status: 404 }]).hinweis, /^Nicht angestoßen/);
});
pruefe("Dienst gestoert: spaeter erneut, nichts wird abgeschrieben", () => {
  assert.equal(Z.retryAusgang("companyProfile", [{ ok: false, status: 502 }]).art, "spaeter");
  assert.equal(Z.retryAusgang("structuredContent", [{ ok: false }]).art, "spaeter");
  assert.equal(Z.retryAusgang("companyProfile", [keineWebsite, { ok: false, status: 503 }]).art, "spaeter");
  assert.equal(Z.retryAusgang("companyProfile", []).art, "spaeter");
});

console.log(fehler === 0 ? "\nalle Faelle bestanden" : `\n${fehler} Fall/Faelle fehlgeschlagen`);
process.exit(fehler === 0 ? 0 : 1);
