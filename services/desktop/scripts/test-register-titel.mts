// Position einer Registerperson im CRM und in der App (PM-2027-0132). Lauf: npm run test:register-titel
import assert from "node:assert/strict";
import * as T0 from "../src/main/crm/register-titel";
import * as P0 from "../src/renderer/src/lib/firma-personen";
const T = ((T0 as { default?: typeof T0 }).default ?? T0) as typeof T0;
const P = ((P0 as { default?: typeof P0 }).default ?? P0) as typeof P0;
let ok = 0;
const gleich = (ist: unknown, soll: unknown, was: string): void => {
  try { assert.deepEqual(ist, soll); ok++; } catch (e) { console.error(`FEHL ${was}\n     ${(e as Error).message}`); process.exitCode = 1; }
};
const GMBH = "Gesellschaft mit beschränkter Haftung";

// CRM: Titel nach der Rolle im Register, nie pauschal "Geschäftsführer".
gleich(T.registerTitel({ rolle: "Geschäftsführer(in)", rollenArt: "organ" }, GMBH), "Geschäftsführer", "Geschäftsführung");
gleich(T.registerTitel({ rolle: "Prokurist(in)", rollenArt: "prokura" }, GMBH), "Prokurist", "Prokura");
gleich(T.registerTitel({ rolle: "Vorstand", rollenArt: "organ" }, "Aktiengesellschaft"), "Vorstand", "Vorstand");
gleich(T.registerTitel({ rolle: "Persönlich haftende(r) Gesellschafter(in)", rollenArt: "organ" }, null), "Persönlich haftender Gesellschafter", "phG");
gleich(T.registerTitel({ rolle: "Prokurist(in); Geschäftsführer(in)", rollenArt: "organ" }, GMBH), "Prokurist, Geschäftsführer", "zwei Rollen");
gleich(T.registerTitel({ rolle: null, rollenArt: null }, GMBH), null, "Rolle unbekannt: kein Titel");
gleich(T.registerTitel({}, GMBH), null, "älteres Gateway: kein Titel");
gleich(T.registerTitel({ rolle: null, rollenArt: "prokura" }, GMBH), "Prokurist", "Prokura laut Abdruck");
gleich(T.registerTitel({ rolle: null, rollenArt: "organ" }, GMBH), "Geschäftsführer", "Organ laut Abdruck, GmbH");
gleich(T.registerTitel({ rolle: null, rollenArt: "organ" }, "Unternehmergesellschaft (haftungsbeschränkt)"), "Geschäftsführer", "Organ laut Abdruck, UG");
gleich(T.registerTitel({ rolle: null, rollenArt: "organ" }, "Aktiengesellschaft (AG)"), "Vorstand", "Organ laut Abdruck, AG");
gleich(T.registerTitel({ rolle: null, rollenArt: "organ" }, "Kommanditgesellschaft"), null, "Organ laut Abdruck, KG: Bezeichnung offen");

// App: Amt ohne Klartext der Rolle.
gleich(P.rolleText({ rolle: "Prokurist(in)", rollenArt: "prokura" }), "Prokurist:in", "Klartext");
gleich(P.rolleText({ rolle: null, rollenArt: "prokura" }), "Prokura", "nur Amt");
gleich(P.rolleText({ rolle: null, rollenArt: null }), null, "nichts bekannt");
const person = (rollenArt: "organ" | "prokura" | null, rolle: string | null, titel: string | null) => ({ register: { rolle, rollenArt }, titel }) as unknown as Parameters<typeof P.positionText>[0];
gleich(P.positionText(person("organ", "Geschäftsführer(in)", "CEO")), "Geschäftsführer:in", "Organ nach Register");
gleich(P.positionText(person("organ", null, "Geschäftsführerin")), "Geschäftsführerin", "nur Amt: Position aus dem Kontakt");
gleich(P.positionText(person("organ", null, null)), "Vertretungsberechtigt laut Register", "nur Amt, kein Kontakt");

if (!process.exitCode) console.log(`register-titel: ${ok} Fälle ok`);
