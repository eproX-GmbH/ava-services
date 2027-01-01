// Zeitachse zeigt nur echte Änderungen (Befund 2026-11-24: „Kapital 25000.00 → 25000“ zweimal
// bei derselben Firma, „beschrankter → beschränkter Haftung (GmbH)“, „Gunter → Günter“).
// Aufruf: ../../node_modules/.bin/tsx scripts/test-zeitachse.mts
import assert from "node:assert/strict";
import * as Z0 from "../src/renderer/src/lib/zeitachse.ts";

// Wie test-wissen.mts: unter tsx kommt das Modul je nach Umgebung als Namespace oder als default.
const Z = ((Z0 as any).echteAenderung ? Z0 : (Z0 as any).default) as typeof import("../src/renderer/src/lib/zeitachse.ts");
const { echteAenderung, eintraegeProfil, eintraegeRegister, eintraegeMeldungen, schreibweise } = Z;

const fall = (name: string, f: () => void) => {
  f();
  console.log(`  ok  ${name}`);
};

const pa = (id: string, kind: string, vorher: unknown, nachher: unknown, createdAt = "2026-11-13T08:00:00Z") => ({
  id, kind, added: [{ value: nachher }], removed: [{ value: vorher }], createdAt, bestandVon: "2026-10-13T08:00:00Z",
});

fall("Kapital mit und ohne Nachkommastellen ist kein Eintrag", () => {
  assert.equal(echteAenderung("share-capital", "25000.00", "25000"), false);
  assert.equal(eintraegeProfil([pa("a", "share-capital", "25000.00", 25000), pa("b", "share-capital", "25000.00", "25000", "2026-10-13T08:00:00Z")], "DE", "Firma").length, 0);
});

fall("echte Kapitalerhöhung bleibt", () => {
  const e = eintraegeProfil([pa("a", "share-capital", "25000.00", "50000")], "DE", "Firma");
  assert.equal(e.length, 1);
  assert.equal(e[0]!.titel, "Kapital geändert");
  assert.notEqual(e[0]!.aenderungen![0]!.vorher, e[0]!.aenderungen![0]!.nachher);
});

fall("Rechtsform, Sitz und Gegenstand nur anders geschrieben", () => {
  assert.equal(echteAenderung("legal-form", "Gesellschaft mit beschrankter Haftung", "Gesellschaft mit beschränkter Haftung (GmbH)"), false);
  assert.equal(echteAenderung("legal-form", "221110", "Gesellschaft mit beschränkter Haftung (GmbH)"), false);
  assert.equal(echteAenderung("legal-form", "Gesellschaft mit beschrankter Haftung", "Gesellschaft mit beschrÃ¤nkter Haftung (GmbH)"), false);
  assert.equal(echteAenderung("address", "Wohlertstrae 12 - 13, 10115 Berlin", "Wöhlertstraße 12 - 13, 10115 Berlin"), false);
  assert.equal(echteAenderung("address", "Hauptstr. 5, 33602 Bielefeld", "Hauptstraße 5, 33602 Bielefeld"), false);
  assert.equal(echteAenderung("address", "Muhlenstrae 8 A, 14167 Berlin", ", 14167 Berlin"), false);
  assert.equal(echteAenderung("purpose", "Verwaltung eigenen Vermogens", "Verwaltung eigenen Vermögens"), false);
  assert.equal(echteAenderung("name", "Arena Verwaltungs- und Beteiligungs-GmbH", "Arena Verwaltungsund Beteiligungs-GmbH"), false);
  assert.equal(schreibweise("Straße"), schreibweise("Str."));
});

fall("echter Umzug und Formwechsel bleiben", () => {
  assert.equal(echteAenderung("address", "Porschestraße 38, 38440 Wolfsburg", "Rodelandring 20, 38446 Wolfsburg"), true);
  assert.equal(echteAenderung("legal-form", "Gesellschaft mit beschränkter Haftung", "Aktiengesellschaft"), true);
});

fall("Geschäftsführung: gleiche Person anders geschrieben ist kein Wechsel", () => {
  const gf = (added: object[], removed: object[]) => ({ id: "g", kind: "managing-directors", added, removed, createdAt: "2026-11-13T08:00:00Z", bestandVon: null }) as never;
  assert.equal(eintraegeProfil([gf([{ firstName: "Günter", lastName: "Beispiel" }], [{ firstName: "Gunter", lastName: "Beispiel" }])], "DE", "Firma").length, 0);
  const e = eintraegeProfil([gf([{ firstName: "Günter", lastName: "Beispiel" }, { firstName: "Lea", lastName: "Neu" }], [{ firstName: "Gunter", lastName: "Beispiel" }])], "DE", "Firma");
  assert.equal(e[0]!.titel, "Neu in der Geschäftsführung");
  assert.equal(e[0]!.aenderungen![0]!.nachher, "+ Lea Neu");
});

fall("Register-Snapshot: Prokura ist keine Geschäftsführung", () => {
  const p = (firstName: string, rollenArt?: string) => ({ firstName, lastName: "Muster", ...(rollenArt ? { rollenArt } : {}) });
  const wechsel = (alt: object[], neu: object[]) => eintraegeRegister([{ id: "1", quelle: "x", felder: ["geschaeftsfuehrung"], bestandVon: null, ersetztAm: "2026-11-13T08:00:00Z", stand: { geschaeftsfuehrung: alt } }] as never, { managingDirectors: neu } as never, "DE", "Firma")[0]?.aenderungen?.[0]?.nachher ?? null;
  const gf = p("Heinz", "organ");
  assert.equal(wechsel([gf], [gf, p("Pia", "prokura")]), null, "neue Prokura");
  assert.equal(wechsel([p("Heinz"), p("Pia")], [gf, p("Pia", "prokura")]), null, "alter Stand ohne Rollen");
  assert.equal(wechsel([gf, p("Pia", "prokura")], [gf, p("Pia", "organ")]), "+ Pia Muster", "von Prokura in die Geschäftsführung");
  assert.equal(wechsel([gf, p("Pia", "organ")], [gf]), "− Pia Muster");
  assert.equal(wechsel([gf, p("Ute")], [gf]), "− Ute Muster", "Rolle nicht bekannt: bleibt sichtbar");
});

fall("Register-Snapshot: nur echte Felder, sonst kein Eintrag", () => {
  const alt = { name: "Muster GmbH", legalForm: "Gesellschaft mit beschrankter Haftung", street: "Wohlertstrae", houseNumber: "12", zipCode: "10115", city: "Berlin", shareCapital: "25000.00", foundingYear: null, lastRegisterEntry: "2024-01-05", geschaeftsfuehrung: [{ firstName: "Gunter", lastName: "Beispiel" }] };
  const aktuell = { ...alt, legalForm: "Gesellschaft mit beschränkter Haftung (GmbH)", street: "Wöhlertstraße", shareCapital: 25000, foundingYear: 2014, managingDirectors: [{ firstName: "Günter", lastName: "Beispiel" }] };
  const sn = (felder: string[]) => ({ id: "1", quelle: "x", felder, bestandVon: null, ersetztAm: "2026-11-13T08:00:00Z", stand: alt }) as never;
  assert.equal(eintraegeRegister([sn(["legalForm", "address", "foundingYear", "shareCapital", "geschaeftsfuehrung"])], aktuell as never, "DE", "Firma").length, 0);
  const mitEintrag = eintraegeRegister([sn(["legalForm", "lastRegisterEntry"])], { ...aktuell, lastRegisterEntry: "2026-11-01" } as never, "DE", "Firma");
  assert.equal(mitEintrag.length, 1);
  assert.equal(mitEintrag[0]!.titel, "Registerstand geändert: Letzte Eintragung");
  const umzug = eintraegeRegister([sn(["address"])], { ...aktuell, street: "Rodelandring", zipCode: "38446", city: "Wolfsburg" } as never, "DE", "Firma");
  assert.equal(umzug[0]!.titel, "Registerstand geändert: Sitz");
});

fall("Stellenwechsel steht beim Beginn der neuen Rolle, nicht am Lesetag (Befund 2026-11-27)", () => {
  const m = { art: "contact-change", id: "s1", companyId: "X_HRB_1", typ: "job-changed", personName: "Nils Beispiel", before: "Konstrukteur", after: "Teamleiter Konstruktion", occurredAt: "2026-11-27T13:07:00Z", seit: "2026-09-01T00:00:00Z", vorherGesehenAm: "2026-10-28T10:11:00Z", quellen: [] };
  const [e] = eintraegeMeldungen([m], null, "Firma");
  assert.equal(e!.datum, "2026-09-01T00:00:00Z");
  assert.equal((e as { von?: string }).von, undefined);
  // ohne Beginn laut Profil bleibt der Tag der Beobachtung
  const [o] = eintraegeMeldungen([{ ...m, seit: null }], null, "Firma");
  assert.equal(o!.datum, "2026-11-27T13:07:00Z");
  assert.equal((o as { von?: string }).von, "2026-10-28T10:11:00Z");
  // andere Kontaktaenderungen behalten ihren Tag
  const [t] = eintraegeMeldungen([{ ...m, typ: "company-phone-changed" }], null, "Firma");
  assert.equal(t!.datum, "2026-11-27T13:07:00Z");
});

fall("Kontaktstrecke: mehrere Personen einer Firma stehen zusammen, mit Namen; ein einzelner Lead wie bisher", () => {
  const lead = (id: string, personName: string) => ({
    lead: { id, personName },
    strecke: { name: "Akquise", stufen: [{ id: "opener", name: "Opener-Mail" }] },
    aktivitaeten: [{ id: `ka_${id}`, kanal: "mail", ereignis: "gesendet", stufe: "opener", klasse: null, ergebnis: null, zeitpunkt: "2026-12-20T09:00:00Z", erfasstVon: "ava", verfasser: null, notiz: null }],
  });
  const zwei = Z.eintraegeStrecke({ ...lead("a", "Jan Jung"), weitere: [lead("b", "Eva Berg")] }, "Firma");
  assert.deepEqual(zwei.map((e) => e.text), ["Jan Jung · Schritt „Opener-Mail“ · festgehalten von AVA", "Eva Berg · Schritt „Opener-Mail“ · festgehalten von AVA"]);
  assert.match(zwei[1]!.frage!, /zu Eva Berg bei Firma steht/);
  assert.equal(Z.eintraegeStrecke(lead("a", "Jan Jung"), "Firma")[0]!.text, "Schritt „Opener-Mail“ · festgehalten von AVA");
});

console.log("Zeitachse: alle Fälle ok");
