// company_entscheider: Warten auf nachgeholte Registerdaten (Umsetzungskatalog 2026-12-13, B16).
// Reine Funktionen aus src/main/agent/entscheider-warten.ts, ohne Netz.
//   ../../node_modules/.bin/tsx scripts/test-entscheider-warten.mts
import assert from "node:assert/strict";
// Laden wie in den anderen Pruefskripten: je nach Aufloesung liegen die Exporte unter `default`.
const lade = async (p: string) => { const m: any = await import(p); return m.default && typeof m.default === "object" && Object.keys(m.default).length > 0 ? m.default : m; };
const { ANLAUF_MS, FRIST_WORKFLOW_MIN, hatLuecke, neueLuecke, nochOffen, warteFristMs, wartenHinweis } = await lade("../src/main/agent/entscheider-warten.ts");

let fehler = 0;
const pruefe = (name: string, fn: () => void): void => {
  try { fn(); console.log(`  ok   ${name}`); } catch (e) { fehler++; console.log(`  FEHL ${name}\n       ${(e as Error).stack ?? (e as Error).message}`); }
};

const ZIEL = "BADOEYNHAUSEN_HRB_10512";
const HOLDING = "GUETERSLOH_HRB_4020";
const an = (...ids: string[]): Set<string> => new Set(ids);

console.log("Frist");
pruefe("im Chat kurz, im Workflow-Lauf 5 Minuten; ein Wunsch schlägt den Standard, begrenzt auf 0 bis 60", () => {
  assert.equal(FRIST_WORKFLOW_MIN, 5);
  assert.equal(warteFristMs(undefined, true), 90_000);
  assert.equal(warteFristMs(undefined, false), 5 * 60_000);
  assert.equal(warteFristMs(5, true), 5 * 60_000);
  assert.equal(warteFristMs(0, false), 0);
  assert.equal(warteFristMs(500, false), 60 * 60_000);
  assert.equal(warteFristMs(-3, false), 0);
  assert.equal(warteFristMs(Number.NaN, false), 5 * 60_000);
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
pruefe("Rollen angefordert, Lauf noch nicht sichtbar, keine Lücke gemeldet: im Anlauf warten, solange jemand unentschieden ist", () => {
  const fenster = { register: false, gesellschafterliste: false, kette: [], laeuft: false };
  assert.equal(nochOffen(fenster, ZIEL, an(ZIEL), 5_000, true), true);
  assert.equal(nochOffen(fenster, ZIEL, an(ZIEL), 5_000), true, "ohne Angabe gilt: unentschieden");
  assert.equal(nochOffen(fenster, ZIEL, an(ZIEL), ANLAUF_MS + 1, true), false, "nach dem Anlauf zeigt ein Lauf sich als „läuft“");
  assert.equal(nochOffen(fenster, ZIEL, an(ZIEL), 5_000, false), false, "alle entschieden: fertig, nicht den Anlauf absitzen");
  assert.equal(nochOffen(fenster, ZIEL, an(), 5_000, true), false, "nichts angestoßen: nicht warten");
  assert.equal(nochOffen(fenster, ZIEL, an(HOLDING), 5_000, true), false, "nur die Holding angestoßen und ihre Liste ist da: fertig");
});
pruefe("Lücke ohne Anstoß (ausgelassen): nicht warten", () => {
  assert.equal(nochOffen({ gesellschafterliste: true }, ZIEL, an(), 1_000), false);
  assert.equal(nochOffen({ kette: [{ companyId: HOLDING }] }, ZIEL, an(), 1_000), false);
});
pruefe("Lauf zu Ende und die Liste ist da: fertig", () => {
  assert.equal(nochOffen({ register: false, gesellschafterliste: false, kette: [], laeuft: false }, ZIEL, an(ZIEL), 120_000), false);
  assert.equal(nochOffen({ register: false, gesellschafterliste: false, kette: [], laeuft: false }, ZIEL, an(ZIEL), 20_000, false), false);
});
pruefe("Lauf zu Ende, die Lücke besteht weiter (Abruf gescheitert): nicht bis zur Frist warten", () => {
  assert.equal(nochOffen({ gesellschafterliste: true, laeuft: false }, ZIEL, an(ZIEL), ANLAUF_MS + 30_000), false);
});
pruefe("Holding: warten, solange ihr Lauf offen ist und ihre Liste fehlt", () => {
  const offen = { kette: [{ companyId: HOLDING }], ketteLaeuft: [HOLDING] };
  assert.equal(nochOffen(offen, ZIEL, an(HOLDING), 5 * 60_000), true);
  assert.equal(nochOffen({ kette: [{ companyId: HOLDING }], ketteLaeuft: [] }, ZIEL, an(HOLDING), 5 * 60_000), false);
  assert.equal(nochOffen({ kette: [], ketteLaeuft: [HOLDING] }, ZIEL, an(HOLDING), 5 * 60_000), false);
  // Auch wenn das Gateway die Holding selbst angestoßen hat (sobald die Liste der Firma sie
  // nennt): Ihr Lauf ist offen und ihre Liste fehlt, also warten. Vorher endete der Schritt
  // hier mit „nicht entscheidbar“, obwohl die Liste ein bis drei Minuten später da war.
  assert.equal(nochOffen(offen, ZIEL, an(), 5 * 60_000), true);
  assert.equal(nochOffen(offen, ZIEL, an(ZIEL), 5 * 60_000), true);
});
pruefe("nichts fehlt und niemand ist unentschieden: fertig, auch wenn noch ein Lauf gemeldet wird", () => {
  assert.equal(nochOffen({ register: false, gesellschafterliste: false, kette: [], laeuft: true }, ZIEL, an(ZIEL), 5_000, false), false);
  assert.equal(nochOffen({ register: false, gesellschafterliste: false, kette: [], laeuft: true }, ZIEL, an(ZIEL), 5_000, true), true);
  assert.equal(nochOffen({ gesellschafterliste: true, laeuft: true }, ZIEL, an(ZIEL), 5_000, false), true, "die Lücke besteht noch");
});

console.log("Neue Lücke während des Wartens");
pruefe("die eben gelesene Liste nennt die Holding: noch einmal anstoßen", () => {
  const mitHolding = { register: false, gesellschafterliste: false, kette: [{ companyId: HOLDING }], laeuft: false, ketteLaeuft: [] };
  assert.equal(neueLuecke(mitHolding, ZIEL, an(ZIEL)), true);
  assert.equal(neueLuecke(mitHolding, ZIEL, an(ZIEL, HOLDING)), false, "schon versucht (angestoßen oder vom Gateway ausgelassen)");
  assert.equal(neueLuecke({ ...mitHolding, ketteLaeuft: [HOLDING] }, ZIEL, an(ZIEL)), false, "ihr Abruf läuft schon");
});
pruefe("eigene Lücke ohne Versuch und ohne Lauf: anstoßen; sonst nicht", () => {
  assert.equal(neueLuecke({ gesellschafterliste: true, laeuft: false }, ZIEL, an()), true);
  assert.equal(neueLuecke({ register: true, laeuft: true }, ZIEL, an()), false, "der Abruf läuft");
  assert.equal(neueLuecke({ gesellschafterliste: true, laeuft: false }, ZIEL, an(ZIEL)), false);
  assert.equal(neueLuecke({ register: false, gesellschafterliste: false, kette: [] }, ZIEL, an()), false);
  assert.equal(neueLuecke(undefined, ZIEL, an()), false);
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
