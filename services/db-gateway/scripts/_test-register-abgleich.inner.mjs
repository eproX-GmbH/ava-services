// Wann ersetzt ein neu gelesener Registerstand den gespeicherten, und wann ist es eine Meldung?
//   lib/register-abgleich.ts   Regeln (rein)
//   lib/persist-bus.ts         Schreibweg von Anfang bis Ende auf einem eingebetteten Postgres
// Anlass (2027-01-02): Ein unvollstaendig gelesener Abdruck ersetzte die Geschaeftsfuehrung, und AVA
// meldete jemanden als ausgeschieden, der seit Jahren unveraendert im Blatt steht. Alle Namen erfunden.
import assert from "node:assert/strict";
for (const k of ["DATABASE_URL", "UPSTREAM_MASTER_DATA_URL", "UPSTREAM_COMPANY_PROFILE_URL", "UPSTREAM_COMPANY_CONTACT_URL", "UPSTREAM_COMPANY_PUBLICATION_URL", "UPSTREAM_WEBSITE_URL", "UPSTREAM_STRUCTURED_CONTENT_URL", "EVENT_BUS_URL", "JWKS_URI"]) process.env[k] = "http://127.0.0.1:9/test";
process.env.INTERNAL_HMAC_SECRET = "test-geheimnis";
const A = await import("../src/lib/register-abgleich.ts");
const P = await import("../src/lib/persist-bus.ts");

let fehler = 0;
const pruefe = async (name, fn) => { try { await fn(); console.log(`  ok   ${name}`); } catch (e) { fehler++; console.log(`  FEHL ${name}\n       ${e.stack ?? e.message}`); } };

const DE = "NI-Musterstadt_HRB_1";
const urteil = (alt, neu, companyId = DE) => {
  const r = A.registerAbgleich({ companyId, alt: alt && { gelesenAm: "2026-12-20T10:00:00Z", rollenBekannt: true, ...alt }, neu: { vollstaendig: false, ...neu } });
  return [r.personen, r.stammdaten, r.melden, r.grund];
};

console.log("register-abgleich: Regeln");
await pruefe("gleiche Eintragung: nie eine Meldung; der SI berichtigt still, der Abdruck ergaenzt nur", () => {
  const alt = { letzteEintragung: "2022-11-22" };
  assert.deepEqual(urteil(alt, { letzteEintragung: "2022-11-22", quelle: "si" }), ["ersetzen", "ersetzen", false, "keine-neue-eintragung"]);
  assert.deepEqual(urteil(alt, { letzteEintragung: "2022-11-22", quelle: "cd" }), ["behalten", "ergaenzen", false, "abdruck-unvollstaendig"]);
  assert.deepEqual(urteil(alt, { letzteEintragung: "2022-11-22", quelle: "cd", vollstaendig: true }), ["behalten", "ergaenzen", false, "keine-neue-eintragung"]);
  // Ein aelterer Tag als der bekannte ist erst recht keine Aenderung.
  assert.deepEqual(urteil(alt, { letzteEintragung: "2021-01-05", quelle: "si" })[2], false);
});
await pruefe("vollstaendiger Abdruck berichtigt still eine Personenliste ohne Rollen", () => {
  assert.deepEqual(urteil({ letzteEintragung: "2022-11-22", rollenBekannt: false }, { letzteEintragung: "2022-11-22", quelle: "cd", vollstaendig: true }), ["ersetzen", "ergaenzen", false, "keine-neue-eintragung"]);
  assert.deepEqual(urteil({ letzteEintragung: "2022-11-22", rollenBekannt: false }, { letzteEintragung: "2022-11-22", quelle: "cd" })[0], "behalten");
});
await pruefe("neuere Eintragung: SI und vollstaendiger Abdruck melden, ein unvollstaendiger nie", () => {
  const alt = { letzteEintragung: "2022-11-22" };
  assert.deepEqual(urteil(alt, { letzteEintragung: "2026-12-28", quelle: "si" }), ["ersetzen", "ersetzen", true, "neue-eintragung"]);
  assert.deepEqual(urteil(alt, { letzteEintragung: "2026-12-28", quelle: "cd", vollstaendig: true }), ["ersetzen", "ersetzen", true, "neue-eintragung"]);
  assert.deepEqual(urteil(alt, { letzteEintragung: "2026-12-28", quelle: "cd" }), ["behalten", "ergaenzen", false, "abdruck-unvollstaendig"]);
});
await pruefe("Portal zeigt eine Eintragung mit Verzug: sie zaehlt, auch wenn AVA danach schon gelesen hatte", () => {
  assert.deepEqual(urteil({ letzteEintragung: "2022-11-22", gelesenAm: "2026-12-20T10:00:00Z" }, { letzteEintragung: "2026-12-18", quelle: "si" })[2], true);
});
await pruefe("zwei Eintragungen am selben Tag: am Tag selbst oder am naechsten gelesen heisst nicht entscheidbar", () => {
  assert.deepEqual(urteil({ letzteEintragung: "2026-12-20", gelesenAm: "2026-12-20T10:00:00Z" }, { letzteEintragung: "2026-12-20", quelle: "si" }).slice(2), [true, "eintragung-unbekannt"]);
  assert.deepEqual(urteil({ letzteEintragung: "2026-12-20", gelesenAm: "2026-12-23T10:00:00Z" }, { letzteEintragung: "2026-12-20", quelle: "si" }).slice(2), [false, "keine-neue-eintragung"]);
  // Der Abdruck darf einen Stand mit Rollen auch dann nicht ersetzen.
  assert.equal(urteil({ letzteEintragung: "2026-12-20", gelesenAm: "2026-12-20T10:00:00Z" }, { letzteEintragung: "2026-12-20", quelle: "cd", vollstaendig: true })[0], "behalten");
});
await pruefe("Tag der Eintragung nicht gespeichert: eine Eintragung lange vor dem letzten Lesen war schon bekannt", () => {
  const alt = { letzteEintragung: null, gelesenAm: "2026-12-20T10:00:00Z" };
  assert.deepEqual(urteil(alt, { letzteEintragung: "2022-11-22", quelle: "si" }).slice(2), [false, "keine-neue-eintragung"]);
  assert.deepEqual(urteil(alt, { letzteEintragung: "2026-12-10", quelle: "si" }).slice(2), [true, "eintragung-unbekannt"]);
  assert.deepEqual(urteil(alt, { letzteEintragung: null, quelle: "si" }).slice(2), [true, "eintragung-unbekannt"]);
  assert.deepEqual(urteil(alt, { letzteEintragung: null, quelle: "cd" }).slice(0, 3), ["behalten", "ergaenzen", false]);
});
await pruefe("Mitternacht in Ortszeit ist derselbe Tag", () => {
  assert.equal(A.registerTag("2022-11-21T23:00:00.000Z"), "2022-11-22");
  assert.equal(A.registerTag("2022-07-21T22:00:00.000Z"), "2022-07-22");
  assert.equal(A.registerTag("2022-11-22T00:00:00.000Z"), "2022-11-22");
  assert.equal(A.registerTag("2022-11-22"), "2022-11-22");
  assert.equal(A.registerTag("unsinn"), null);
  assert.equal(urteil({ letzteEintragung: new Date("2022-11-21T23:00:00.000Z") }, { letzteEintragung: "2022-11-22", quelle: "si" })[2], false);
});
await pruefe("Erststand und Firmen ohne deutsches Registerblatt wie bisher", () => {
  assert.deepEqual(urteil(null, { letzteEintragung: "2022-11-22", quelle: "cd" }), ["ersetzen", "ersetzen", true, "erststand"]);
  for (const id of ["UK_01234567", "AT_123456a", "CH_CHE123", "NO_987", "FI_1-2", "WEB_muster.de"]) assert.deepEqual(urteil({ letzteEintragung: null }, { letzteEintragung: null, quelle: "si" }, id), ["ersetzen", "ersetzen", true, "anderes-register"], id);
});
await pruefe("Quelle: ausdruecklich, sonst bei aelteren Apps am fehlenden Rollenfeld erkannt", () => {
  const p = (rest = {}) => ({ firstName: "Max", lastName: "Muster", ...rest });
  assert.equal(A.registerQuelle({ quelle: "cd", managingDirectors: [p({ rolle: "Geschäftsführer(in)" })] }), "cd");
  assert.equal(A.registerQuelle({ quelle: "si", abdruckGelesenAm: "2027-01-01", managingDirectors: [p()] }), "si");
  // v0.1.1026 bis 1038: Stand aus dem Abdruck.
  assert.equal(A.registerQuelle({ abdruckGelesenAm: "2027-01-01", managingDirectors: [p({ bestelltAmt: "organ" })] }), "cd");
  assert.equal(A.registerQuelle({ abdruckGelesenAm: "2027-01-01", managingDirectors: [] }), "cd");
  assert.equal(A.registerQuelle({ managingDirectors: [p({ bestelltAmt: "organ" })] }), "cd");
  // SI mit zusaetzlich geladenem Abdruck: Das Rollenfeld ist da, auch wenn es leer ist.
  assert.equal(A.registerQuelle({ abdruckGelesenAm: "2027-01-01", managingDirectors: [p({ rolle: null, rollenCode: null, bestelltAmt: "organ" })] }), "si");
  assert.equal(A.registerQuelle({ managingDirectors: [p()] }), "si");
});
await pruefe("Ergaenzen fuellt nur leere Felder, mischt keine Anschrift und laesst den Tag der Eintragung stehen", () => {
  const neu = { name: "Neu GmbH", legalForm: "Gesellschaft mit beschränkter Haftung", street: "Neue Straße", houseNumber: "9", zipCode: "30159", city: "Hannover", foundingYear: 2001, corporatePurpose: "Handel", shareCapital: 50000, lastRegisterEntry: "2026-12-28", lastRegisterModification: "2026-12-28" };
  const alt = { name: "Alt AG", legalForm: "Aktiengesellschaft", street: "Alter Weg", houseNumber: "", zipCode: "32427", city: "Minden", foundingYear: null, corporatePurpose: " ", shareCapital: "25000.00", lastRegisterEntry: new Date("2022-11-22T00:00:00Z"), lastRegisterModification: null };
  assert.deepEqual(A.standErgaenzen(neu, alt), { name: "Alt AG", legalForm: "Aktiengesellschaft", street: "Alter Weg", houseNumber: "", zipCode: "32427", city: "Minden", foundingYear: 2001, corporatePurpose: "Handel", shareCapital: 25000, lastRegisterEntry: "2022-11-22T00:00:00.000Z", lastRegisterModification: null });
  assert.equal(A.standErgaenzen(neu, { ...alt, street: "", zipCode: null, city: "Minden" }).street, "Neue Straße");
});

console.log("Schreibweg gegen eingebettetes Postgres");
let PGlite = null;
try { ({ PGlite } = await import("@electric-sql/pglite")); } catch { /* nicht installiert */ }
if (!PGlite) console.log("  --   uebersprungen: @electric-sql/pglite ist hier nicht installiert");
else {
  const db = new PGlite();
  const q = { query: async (text, params) => { const r = await db.query(text, params ?? []); return { rows: r.rows, rowCount: r.affectedRows ?? r.rows.length }; } };
  const pgPool = { connect: async () => ({ query: q.query, release: () => undefined }), query: q.query };
  await db.exec(`
    CREATE TABLE "StructuredContent" ("companyId" TEXT PRIMARY KEY, name TEXT NOT NULL, "corporatePurpose" TEXT, "shareCapital" DECIMAL(18,2), "legalForm" TEXT NOT NULL DEFAULT '',
      street TEXT NOT NULL DEFAULT '', "houseNumber" TEXT NOT NULL DEFAULT '', "zipCode" TEXT NOT NULL DEFAULT '', city TEXT NOT NULL DEFAULT '', "foundingYear" INTEGER,
      "lastRegisterEntry" TIMESTAMP(3), "lastRegisterModification" TIMESTAMP(3),
      "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE "ManagingDirector" (id SERIAL PRIMARY KEY, "firstName" TEXT NOT NULL, "lastName" TEXT NOT NULL, "birthDay" TIMESTAMP(3), city TEXT,
      "companyId" TEXT NOT NULL REFERENCES "StructuredContent"("companyId") ON DELETE CASCADE,
      "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP);
  `);
  const stamm = { companyId: DE, name: "Muster GmbH", legalForm: "Gesellschaft mit beschränkter Haftung (GmbH)", street: "Weg", houseNumber: "1", zipCode: "30159", city: "Hannover", foundingYear: 2016, corporatePurpose: "Software", shareCapital: 25000, lastRegisterEntry: "2022-11-22T00:00:00.000Z", lastRegisterModification: null };
  const gf = (firstName, lastName, rest = {}) => ({ firstName, lastName, birthDay: "1985-01-01T00:00:00.000Z", city: "Hannover", rolle: "Geschäftsführer(in)", rollenCode: "086", ...rest });
  const cd = (firstName, lastName, rest = {}) => ({ firstName, lastName, birthDay: "1985-01-01T00:00:00.000Z", city: "Hannover", bestelltAm: null, bestelltAmt: "organ", ...rest });
  /**
   * Schreibt einen Stand und liefert, was danach geschah. Meldung und Verlauf gehen in die
   * Gateway-Datenbank; die gibt es hier nicht, der Versuch steht aber im Protokoll.
   */
  const schreibe = async (wert, wann) => {
    const zeilen = [];
    const log = { info: (o, t) => zeilen.push([t ?? o, o]), warn: (o, t) => zeilen.push([t ?? o, o]), error: () => undefined };
    const stand = await P.schreibeStructuredContent(pgPool, { ...stamm, ...wert }, new Date(wann), log, { runId: null, tenantId: null });
    return { stand, meldung: zeilen.some(([t]) => /^profile-change/.test(String(t))), verlauf: zeilen.some(([t]) => /^register-snapshot/.test(String(t))) };
  };
  const namen = async () => (await db.query(`SELECT "firstName" || ' ' || "lastName" AS n FROM "ManagingDirector" WHERE "companyId" = $1 ORDER BY 1`, [DE])).rows.map((r) => r.n);
  const firma = async () => (await db.query(`SELECT "legalForm", street, to_char("lastRegisterEntry", 'YYYY-MM-DD') AS tag FROM "StructuredContent" WHERE "companyId" = $1`, [DE])).rows[0];

  await pruefe("Der Fall selbst: Abdruck einer aelteren App ohne eine der beiden Personen aendert und meldet nichts", async () => {
    await schreibe({ managingDirectors: [gf("Jana", "Beispiel"), gf("Karl Otto", "Musterfrau")] }, "2026-09-03T10:00:00Z");
    const r = await schreibe({ legalForm: "GmbH", street: "Falsche Straße", abdruckGelesenAm: "2027-01-01T15:09:00.000Z", managingDirectors: [cd("Jana", "Beispiel", { bestelltAm: "2022-11-22" })] }, "2027-01-01T15:10:00Z");
    assert.deepEqual(await namen(), ["Jana Beispiel", "Karl Otto Musterfrau"]);
    assert.equal(r.meldung, false);
    assert.equal(r.verlauf, false);
    assert.equal((await firma()).street, "Weg");
    // Was der Abdruck sicher weiss, kommt trotzdem an: das Bestelldatum der genannten Person.
    assert.equal((await db.query(`SELECT to_char("bestelltAm", 'YYYY-MM-DD') AS d FROM "ManagingDirector" WHERE "firstName" = 'Jana'`)).rows[0].d, "2022-11-22");
    // Und der geltende Stand (fuers Firmennetz) nennt beide mit ihrer Rolle.
    assert.deepEqual(r.stand.managingDirectors.map((m) => [m.lastName, m.rolle]).sort(), [["Beispiel", "Geschäftsführer(in)"], ["Musterfrau", "Geschäftsführer(in)"]]);
  });
  await pruefe("Zusaetzliche, falsch gelesene Person aus dem Abdruck: keine Neubestellung", async () => {
    const r = await schreibe({ quelle: "cd", vollstaendig: true, managingDirectors: [cd("Jana", "Beispiel"), cd("Karl Otto", "Musterfrau"), cd("Geist", "Erfunden")] }, "2027-01-02T10:00:00Z");
    assert.deepEqual(await namen(), ["Jana Beispiel", "Karl Otto Musterfrau"]);
    assert.equal(r.meldung, false);
  });
  await pruefe("Unvollstaendiger Abdruck mit neuer Eintragung: nichts uebernehmen, auch nicht den Tag; der naechste SI meldet den echten Wechsel", async () => {
    const r = await schreibe({ quelle: "cd", vollstaendig: false, lastRegisterEntry: "2027-01-04", managingDirectors: [cd("Neu", "Bestellt")] }, "2027-01-05T10:00:00Z");
    assert.equal(r.meldung, false);
    assert.deepEqual(await namen(), ["Jana Beispiel", "Karl Otto Musterfrau"]);
    assert.equal((await firma()).tag, "2022-11-22");
    const si = await schreibe({ quelle: "si", lastRegisterEntry: "2027-01-04", managingDirectors: [gf("Jana", "Beispiel"), gf("Neu", "Bestellt")] }, "2027-01-06T10:00:00Z");
    assert.equal(si.meldung, true);
    assert.equal(si.verlauf, true);
    assert.deepEqual(await namen(), ["Jana Beispiel", "Neu Bestellt"]);
  });
  await pruefe("Vollstaendiger Abdruck mit neuer Eintragung meldet; Rollen der Bleibenden ueberleben", async () => {
    const r = await schreibe({ quelle: "cd", vollstaendig: true, lastRegisterEntry: "2027-02-01", managingDirectors: [cd("Jana", "Beispiel")] }, "2027-02-03T10:00:00Z");
    assert.equal(r.meldung, true);
    assert.deepEqual(await namen(), ["Jana Beispiel"]);
    assert.equal((await db.query(`SELECT rolle FROM "ManagingDirector" WHERE "companyId" = $1`, [DE])).rows[0].rolle, "Geschäftsführer(in)");
  });
  await pruefe("SI ohne neue Eintragung berichtigt still (Person war frueher verloren gegangen)", async () => {
    const r = await schreibe({ quelle: "si", lastRegisterEntry: "2027-02-01", managingDirectors: [gf("Jana", "Beispiel"), gf("Karl Otto", "Musterfrau")] }, "2027-03-03T10:00:00Z");
    assert.equal(r.meldung, false);
    assert.equal(r.verlauf, true); // alter Stand bleibt liegen, als Berichtigung gekennzeichnet
    assert.deepEqual(await namen(), ["Jana Beispiel", "Karl Otto Musterfrau"]);
  });
  await pruefe("Aelteres Ergebnis schreibt weiter nichts", async () => {
    assert.equal((await schreibe({ quelle: "si", managingDirectors: [gf("Fremd", "Person")] }, "2026-01-01T10:00:00Z")).stand, null);
    assert.equal((await namen()).length, 2);
  });
  await db.close();
}

console.log(fehler ? `\n${fehler} Fehler.` : "\nAlles gruen.");
process.exit(fehler ? 1 : 0);
