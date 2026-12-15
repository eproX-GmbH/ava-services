// company_entscheider: Warten auf nachgeholte Registerdaten (Umsetzungskatalog 2026-12-13, B16).
// Reine Funktionen aus src/main/agent/entscheider-warten.ts, ohne Netz.
//   ../../node_modules/.bin/tsx scripts/test-entscheider-warten.mts
import assert from "node:assert/strict";
// Laden wie in den anderen Pruefskripten: je nach Aufloesung liegen die Exporte unter `default`.
const lade = async (p: string) => { const m: any = await import(p); return m.default && typeof m.default === "object" && Object.keys(m.default).length > 0 ? m.default : m; };
const { ANLAUF_MS, hatLuecke, nochOffen, warteFristMs, wartenHinweis } = await lade("../src/main/agent/entscheider-warten.ts");

let fehler = 0;
const pruefe = (name: string, fn: () => void): void => {
  try { fn(); console.log(`  ok   ${name}`); } catch (e) { fehler++; console.log(`  FEHL ${name}\n       ${(e as Error).stack ?? (e as Error).message}`); }
};

const ZIEL = "BADOEYNHAUSEN_HRB_10512";
const HOLDING = "GUETERSLOH_HRB_4020";
const an = (...ids: string[]): Set<string> => new Set(ids);

console.log("Frist");
pruefe("im Chat kurz, im Workflow 15 Minuten; ein Wunsch schlägt den Standard, begrenzt auf 0 bis 60", () => {
  assert.equal(warteFristMs(undefined, true), 90_000);
  assert.equal(warteFristMs(undefined, false), 15 * 60_000);
  assert.equal(warteFristMs(5, true), 5 * 60_000);
  assert.equal(warteFristMs(0, false), 0);
  assert.equal(warteFristMs(500, false), 60 * 60_000);
  assert.equal(warteFristMs(-3, false), 0);
  assert.equal(warteFristMs(Number.NaN, false), 15 * 60_000);
});

console.log("Fehlt etwas");
pruefe("Registerblatt, Liste oder eine Firma der Kette", () => {
  assert.equal(hatLuecke({ register: true }), true);
  assert.equal(hatLuecke({ gesellschafterliste: true }), true);
  assert.equal(hatLuecke({ kette: [{ companyId: HOLDING }] }), true);
  assert.equal(hatLuecke({ laeuft: true }), false);
  assert.equal(hatLuecke({}), false);
  assert.equal(hatLuecke(undefined), false);
});

console.log("Lohnt weiteres Warten");
pruefe("ein Abruf für die Firma ist offen: ja, auch ohne eigenen Anstoß", () => {
  assert.equal(nochOffen({ laeuft: true }, ZIEL, an(), 10 * 60_000), true);
});
pruefe("eben angestoßen, Lauf noch nicht sichtbar: ja, aber nur im Anlauf", () => {
  assert.equal(nochOffen({ gesellschafterliste: true }, ZIEL, an(ZIEL), 5_000), true);
  assert.equal(nochOffen({ gesellschafterliste: true }, ZIEL, an(ZIEL), ANLAUF_MS + 1), false);
});
pruefe("Lücke ohne Anstoß (ausgelassen): nicht warten", () => {
  assert.equal(nochOffen({ gesellschafterliste: true }, ZIEL, an(), 1_000), false);
  assert.equal(nochOffen({ kette: [{ companyId: HOLDING }] }, ZIEL, an(), 1_000), false);
});
pruefe("Lauf zu Ende und die Liste ist da: fertig", () => {
  assert.equal(nochOffen({ register: false, gesellschafterliste: false, kette: [], laeuft: false }, ZIEL, an(ZIEL), 120_000), false);
});
pruefe("Lauf zu Ende, die Lücke besteht weiter (Abruf gescheitert): nicht bis zur Frist warten", () => {
  assert.equal(nochOffen({ gesellschafterliste: true, laeuft: false }, ZIEL, an(ZIEL), ANLAUF_MS + 30_000), false);
});
pruefe("Holding: warten, solange ihr Lauf offen ist und ihre Liste fehlt", () => {
  const offen = { kette: [{ companyId: HOLDING }], ketteLaeuft: [HOLDING] };
  assert.equal(nochOffen(offen, ZIEL, an(HOLDING), 5 * 60_000), true);
  assert.equal(nochOffen({ kette: [{ companyId: HOLDING }], ketteLaeuft: [] }, ZIEL, an(HOLDING), 5 * 60_000), false);
  assert.equal(nochOffen({ kette: [], ketteLaeuft: [HOLDING] }, ZIEL, an(HOLDING), 5 * 60_000), false);
  // Der Lauf einer Holding, die jemand anderes angestoßen hat, hält den Schritt nicht auf.
  assert.equal(nochOffen(offen, ZIEL, an(), 5 * 60_000), false);
});
pruefe("ohne Angabe vom Gateway (älterer Stand): nicht warten", () => {
  assert.equal(nochOffen(undefined, ZIEL, an(ZIEL), 0), false);
});

console.log("Hinweis im Ergebnis");
pruefe("unterwegs, weiter offen oder nichts zu sagen", () => {
  assert.match(wartenHinweis({ laeuft: true }, true) ?? "", /werden gerade abgerufen/);
  assert.match(wartenHinweis({ gesellschafterliste: true }, false) ?? "", /fehlen weiter Registerdaten/);
  assert.equal(wartenHinweis({}, false), null);
});

console.log(fehler === 0 ? "\nalle Prüfungen bestanden" : `\n${fehler} Prüfung(en) fehlgeschlagen`);
process.exit(fehler === 0 ? 0 : 1);
