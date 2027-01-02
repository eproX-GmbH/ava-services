// Registergericht aus einer Gesellschafterliste → companyId des Bestands (02.01.2027: "Ludwigshafen"
// und jede Berliner Firma wurden nicht gefunden).
//   npm run test:gerichte
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

for (const k of ["DATABASE_URL", "UPSTREAM_MASTER_DATA_URL", "UPSTREAM_COMPANY_PROFILE_URL", "UPSTREAM_COMPANY_CONTACT_URL", "UPSTREAM_COMPANY_PUBLICATION_URL", "UPSTREAM_WEBSITE_URL", "UPSTREAM_STRUCTURED_CONTENT_URL", "UPSTREAM_COMPANY_EVALUATION_URL", "EVENT_BUS_URL"])
  process.env[k] = "postgres://test:test@127.0.0.1:1/test";
process.env.LOG_LEVEL = "fatal";
process.env.JWKS_URI = "https://example.test/jwks";

const m: any = await import("../src/lib/verflechtungen.ts");
const { loeseFirmenAuf } = m.default?.loeseFirmenAuf ? m.default : m;

const wurzel = join(dirname(fileURLToPath(import.meta.url)), "../../..");
assert.equal(readFileSync(join(wurzel, "services/db-gateway/src/lib/gerichte.ts"), "utf8"), readFileSync(join(wurzel, "packages/register-delta/src/gerichte.ts"), "utf8"), "gerichte.ts muss in Gateway und register-delta zeichengleich sein");

const loese = (registerGericht: string | null, registerNummer: string, registerArt = "HRB") => {
  const r = loeseFirmenAuf({ gesellschafter: [{ typ: "FIRMA", name: "Holding GmbH", registerGericht, registerArt, registerNummer }] });
  return { id: r.liste.gesellschafter[0].gesellschafterCompanyId, firma: r.firmen[0] };
};
const faelle: Array<[string | null, string, string, string | null]> = [
  ["Ludwigshafen", "3539", "HRB", "LUDWIGSHAFENARHEINLUDWIGSHAFEN_HRB_3539"],
  ["Amtsgericht Charlottenburg", "198015 B", "HRB", "BERLINCHARLOTTENBURG_HRB_198015"],
  ["Berlin (Charlottenburg)", "198015", "HRB", "BERLINCHARLOTTENBURG_HRB_198015"],
  ["Amtsgericht Bielefeld", "777", "HRB", "BIELEFELD_HRB_777"],
  ["Flensburg", "100 FL", "HRA", "FLENSBURG_HRA_100FL"],
  ["Frankfurt", "12", "HRB", null],
  ["Companies House Cardiff", "1265975", "HRB", null],
  [null, "12", "HRB", null],
];
for (const [gericht, nummer, art, soll] of faelle) assert.equal(loese(gericht, nummer, art).id, soll, `${gericht} ${art} ${nummer}`);
assert.equal(loese("Ludwigshafen", "3539").firma.gericht, "Ludwigshafen a.Rhein (Ludwigshafen)", "der Registerabruf bekommt die Schreibweise des Bestands");
assert.equal(loese("Frankfurt", "12").firma, undefined, "ohne eindeutiges Gericht kein Registerabruf");
console.log("ok   Gerichte aus Gesellschafterlisten");
process.exit(0);
