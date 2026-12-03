// Befehle einer Workflow-Freigabe als eigene Telegram-Nachrichten.
import assert from "node:assert/strict";
import F0 from "../src/main/telegram/freigabe-befehle.ts";
const F = F0.default ?? F0;
let fehler = 0;
const pruefe = (name, fn) => { try { fn(); console.log(`  ok   ${name}`); } catch (e) { fehler++; console.log(`  FEHL ${name}\n       ${e.message}`); } };

pruefe("ja und nein werden je ein eigener Befehl", () => {
  const r = F.freigabeBefehle({ kind: "workflow", rationale: "Sollen diese Kandidaten aufgenommen werden?\nPer Telegram: /ja ap_5843ac7a-3 oder /nein ap_5843ac7a-3" });
  assert.deepEqual(r, ["/ja ap_5843ac7a-3", "/nein ap_5843ac7a-3"]);
});
pruefe("mit 'immer': Reihenfolge ja, nein, immer", () => {
  const r = F.freigabeBefehle({ kind: "workflow", rationale: "Notiz anlegen?\nPer Telegram: /ja ap_9f8d3215-7, /immer ap_9f8d3215-7 (Schritt künftig ohne Rückfrage) oder /nein ap_9f8d3215-7" });
  assert.deepEqual(r, ["/ja ap_9f8d3215-7", "/nein ap_9f8d3215-7", "/immer ap_9f8d3215-7"]);
});
pruefe("Workflow-Meldung ohne Freigabe: nichts", () => {
  assert.deepEqual(F.freigabeBefehle({ kind: "workflow", rationale: "MB Maschinenbau GmbH · 6 Schritte · zuletzt „Ohne Firmenprofil abbrechen“" }), []);
  assert.deepEqual(F.freigabeBefehle({ kind: "workflow", rationale: null }), []);
});
pruefe("andere Meldungsarten: nichts, auch wenn der Text so aussieht", () => {
  assert.deepEqual(F.freigabeBefehle({ kind: "contact-change", rationale: "Antworte mit /ja ap_12345678-9" }), []);
});
pruefe("ein Befehl ohne Kennung zaehlt nicht", () => {
  assert.deepEqual(F.freigabeBefehle({ kind: "workflow", rationale: "Antworte mit /ja oder /nein." }), []);
});

console.log(fehler === 0 ? "\nalles gruen" : `\n${fehler} Fehler`);
process.exit(fehler === 0 ? 0 : 1);
