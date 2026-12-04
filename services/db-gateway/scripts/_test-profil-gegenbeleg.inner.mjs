// Arbeitgeberwechsel oder zusaetzliche Rolle (docs/PLAN_KONTAKT_FOLGEN.md, K1):
// Gegenbeleg von der Website und der Zeitbezug der Meldung.
import assert from "node:assert/strict";
import P0 from "../src/lib/contact-extraction/profil-pruefung.ts";
import Z0 from "../src/lib/wechsel-zeitbezug.ts";
const P = P0.default ?? P0;
const Z = Z0.default ?? Z0;
let fehler = 0;
const pruefe = async (name, fn) => { try { await fn(); console.log(`  ok   ${name}`); } catch (e) { fehler++; console.log(`  FEHL ${name}\n       ${e.message}`); } };
const TAG = 86_400_000;
const AM = new Date("2026-12-01T09:00:00Z");
const vor = (tage) => new Date(AM.getTime() - tage * TAG);

/** Nachbau der zwei Prisma-Abfragen: Fakten der Person an der Firma, Beobachtungen dahinter. */
const prisma = (fakten, beobachtungen) => ({
  fact: { findMany: async ({ where }) => fakten.filter((f) => f.entityId === where.entityId && f.scopeCompanyId === where.scopeCompanyId && f.status === "ACTIVE" && f.lastObsId).map((f) => ({ lastObsId: f.lastObsId })) },
  observation: {
    findFirst: async ({ where }) =>
      beobachtungen
        .filter((o) => where.id.in.includes(o.id) && o.source.startsWith(where.source.startsWith))
        .sort((a, b) => b.observedAt - a.observedAt)
        .map((o) => ({ observedAt: o.observedAt }))[0] ?? null,
  },
});
const fakt = (o) => ({ entityId: "p1", scopeCompanyId: "F1", status: "ACTIVE", field: "jobTitle", lastObsId: "o1", ...o });

console.log("Gegenbeleg von der Website");
await pruefe("frisch heisst: hoechstens 14 Tage vor der Pruefung oder spaeter", () => {
  assert.equal(P.istFrischerGegenbeleg(vor(0), AM), true);
  assert.equal(P.istFrischerGegenbeleg(vor(14), AM), true);
  assert.equal(P.istFrischerGegenbeleg(vor(15), AM), false);
  assert.equal(P.istFrischerGegenbeleg(new Date(AM.getTime() + TAG), AM), true);
  assert.equal(P.istFrischerGegenbeleg(null, AM), false);
});
await pruefe("Website fuehrt die Person am selben Tag: Gegenbeleg", async () => {
  const r = await P.websiteGegenbeleg(prisma([fakt({})], [{ id: "o1", source: "agent:website_people", observedAt: vor(0) }]), { personId: "p1", companyId: "F1", am: AM });
  assert.equal(r?.toISOString(), vor(0).toISOString());
});
await pruefe("Website-Sichtung aelter als 14 Tage: kein Gegenbeleg", async () => {
  assert.equal(await P.websiteGegenbeleg(prisma([fakt({})], [{ id: "o1", source: "agent:website", observedAt: vor(40) }]), { personId: "p1", companyId: "F1", am: AM }), null);
});
await pruefe("nur LinkedIn- oder Apify-Quellen: kein Gegenbeleg", async () => {
  assert.equal(await P.websiteGegenbeleg(prisma([fakt({})], [{ id: "o1", source: "apify:employees", observedAt: vor(0) }]), { personId: "p1", companyId: "F1", am: AM }), null);
});
await pruefe("Fakten an einer anderen Firma oder deaktivierte Fakten zaehlen nicht", async () => {
  const b = [{ id: "o1", source: "agent:website", observedAt: vor(0) }];
  assert.equal(await P.websiteGegenbeleg(prisma([fakt({ scopeCompanyId: "F2" })], b), { personId: "p1", companyId: "F1", am: AM }), null);
  assert.equal(await P.websiteGegenbeleg(prisma([fakt({ status: "INACTIVE" })], b), { personId: "p1", companyId: "F1", am: AM }), null);
  assert.equal(await P.websiteGegenbeleg(prisma([], b), { personId: "p1", companyId: "F1", am: AM }), null);
});
await pruefe("von mehreren Sichtungen zaehlt die juengste", async () => {
  const r = await P.websiteGegenbeleg(
    prisma([fakt({}), fakt({ field: "phone", lastObsId: "o2" })], [{ id: "o1", source: "agent:website", observedAt: vor(60) }, { id: "o2", source: "agent:website_people", observedAt: vor(3) }]),
    { personId: "p1", companyId: "F1", am: AM },
  );
  assert.equal(r?.toISOString(), vor(3).toISOString());
});

console.log("Zeitbezug der Meldung");
await pruefe("Arbeitgeberwechsel: der Beginn der alten Stelle zaehlt nicht", () => {
  assert.equal(Z.beginnFuerZeitbezug("employer-changed", new Date("2014-03-01")), null);
});
await pruefe("Funktionswechsel: der Beginn der Position zaehlt weiter", () => {
  const d = new Date("2026-11-01");
  assert.equal(Z.beginnFuerZeitbezug("job-changed", d), d);
  assert.equal(Z.beginnFuerZeitbezug("job-changed", null), null);
});

console.log(fehler ? `\n${fehler} Fehler.` : "\nAlles gruen.");
process.exit(fehler ? 1 : 0);
