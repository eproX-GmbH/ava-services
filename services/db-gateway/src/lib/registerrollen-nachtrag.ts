// Registerrollen im Bestand berichtigen (PM-2027-0132, PM-2027-0133).
//
// Befund vom 2027-01-01: Bis dahin stand jede Person des Registerblatts ohne bekannte Rolle in
// master-data als GESCHAEFTSFUEHRER. Das deutsche Registerblatt fuehrt aber auch Prokuristen, und
// aeltere Abrufe haben die Rolle nicht gespeichert. Ein Prokurist erschien so im Firmengeflecht als
// Geschaeftsfuehrung. Neu gespeicherte Firmen spiegelt der Persist richtig
// (spiegleRegisterrollen in persist-bus.ts), der Bestand braucht einen Durchgang.
//
// Der Durchgang nimmt je Firma den gespeicherten Registerstand und schickt ihn mit `berichtigen`
// an denselben internen Endpunkt wie der laufende Spiegel. Was nur geraten war, wird ersetzt
// (Prokura oder "Rolle nicht bekannt") statt als "frueher Geschaeftsfuehrung" beendet. Ein zweiter
// Lauf ueber dieselbe Firma aendert nichts. Nebenbei bekommen Firmen ihre Rollen, denen sie fehlen.
//
// Loest gf-rollen-nachtrag.ts ab (Nachtrag vom 2026-09-20, Tabelle "GfRollenNachtrag", fertig).
// Schonend: kleine Buendel im Minutentakt; der Fortschritt steht in der Datenbank.
//
// GF_NACHTRAG_DISABLED=1 schaltet ab.

import { logger } from "./logger";
import { getGatewayPool, getProducerPool } from "./producer-pools";
import { masterData } from "./register-jobs";
import { registerRollenFuerSpiegel } from "./personen-regel";

/** Firmen je Durchgang. 200/Minute → der Bestand ist in gut drei Stunden durch. */
const JE_LAUF = 200;
const INTERVAL_MS = 60_000;
/** So viele Fehler in Folge heissen: Der Dienst antwortet nicht. Dann bleibt der Cursor stehen. */
const FEHLER_IN_FOLGE = 5;

let timer: NodeJS.Timeout | null = null;
let laeuft = false;

async function ensureSchema(): Promise<void> {
  await getGatewayPool().query(`CREATE TABLE IF NOT EXISTS "RegisterrollenNachtrag" (
    "id"         INT PRIMARY KEY DEFAULT 1,
    "cursor"     TEXT NOT NULL DEFAULT '',
    "erledigt"   INT  NOT NULL DEFAULT 0,
    "umgestellt" INT  NOT NULL DEFAULT 0,
    "fertigAt"   TIMESTAMPTZ,
    "updatedAt"  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT "RegisterrollenNachtrag_einzeilig" CHECK ("id" = 1)
  )`);
  await getGatewayPool().query(`INSERT INTO "RegisterrollenNachtrag" ("id") VALUES (1) ON CONFLICT ("id") DO NOTHING`);
}

type Zeile = { companyId: string; firstName: string | null; lastName: string | null; birthDay: Date | null; city: string | null; rolle: string | null; bestelltAmt: string | null };

export async function runRegisterrollenNachtragOnce(): Promise<{ firmen: number; fertig: boolean }> {
  await ensureSchema();
  const pool = getGatewayPool();
  const stand = (await pool.query<{ cursor: string; erledigt: number; umgestellt: number; fertigAt: Date | null }>(`SELECT "cursor", "erledigt", "umgestellt", "fertigAt" FROM "RegisterrollenNachtrag" WHERE "id" = 1`)).rows[0];
  if (stand?.fertigAt) return { firmen: 0, fertig: true };

  // Firmen in stabiler Reihenfolge: Der Cursor ist die zuletzt erledigte companyId.
  const sc = getProducerPool("structured-content");
  const ids = (
    await sc.query<{ companyId: string }>(`SELECT DISTINCT "companyId" FROM "ManagingDirector" WHERE "companyId" > $1 ORDER BY "companyId" ASC LIMIT $2`, [stand?.cursor ?? "", JE_LAUF])
  ).rows.map((r) => r.companyId);
  if (ids.length === 0) {
    await pool.query(`UPDATE "RegisterrollenNachtrag" SET "fertigAt" = NOW(), "updatedAt" = NOW() WHERE "id" = 1`);
    logger.info({ erledigt: stand?.erledigt ?? 0, umgestellt: stand?.umgestellt ?? 0 }, "[registerrollen] Bestand vollstaendig berichtigt");
    return { firmen: 0, fertig: true };
  }

  const jeFirma = new Map<string, Zeile[]>();
  for (const r of (
    await sc.query<Zeile>(`SELECT "companyId", "firstName", "lastName", "birthDay", city, "rolle", "bestelltAmt" FROM "ManagingDirector" WHERE "companyId" = ANY($1::text[]) ORDER BY id`, [ids])
  ).rows) jeFirma.set(r.companyId, [...(jeFirma.get(r.companyId) ?? []), r]);

  let getan = 0;
  let umgestellt = 0;
  let inFolge = 0;
  let letzte: string | null = null;
  /** Letzte Firma vor der laufenden Fehlerserie: dort geht es weiter, wenn der Dienst wieder antwortet. */
  let sicher: string | null = null;
  for (const companyId of ids) {
    const { personen, rollenBekannt } = registerRollenFuerSpiegel(companyId, jeFirma.get(companyId) ?? []);
    if (personen.length > 0) {
      try {
        const r = (await masterData("POST", "/internal/companies/register-roles", { companyId, personen, rollenBekannt, berichtigen: true, quelle: "nachtrag-structured-content" })) as { umgestellt?: number; entfernt?: number } | null;
        getan++;
        umgestellt += (r?.umgestellt ?? 0) + (r?.entfernt ?? 0);
        inFolge = 0;
      } catch (err) {
        // Eine einzelne Firma darf den Durchgang nicht kippen. Antwortet der Dienst gar nicht
        // (etwa noch in der alten Fassung), bleibt der Cursor vor der Fehlerserie stehen.
        inFolge++;
        logger.warn({ companyId, err: err instanceof Error ? err.message : String(err) }, "[registerrollen] Firma uebersprungen");
        if (inFolge >= FEHLER_IN_FOLGE) {
          letzte = sicher;
          break;
        }
        letzte = companyId;
        continue;
      }
    }
    letzte = companyId;
    sicher = companyId;
  }

  if (letzte !== null) {
    await pool.query(`UPDATE "RegisterrollenNachtrag" SET "cursor" = $1, "erledigt" = "erledigt" + $2, "umgestellt" = "umgestellt" + $3, "updatedAt" = NOW() WHERE "id" = 1`, [letzte, getan, umgestellt]);
  }
  logger.info({ firmen: getan, umgestellt, cursor: letzte }, "[registerrollen] Buendel berichtigt");
  return { firmen: getan, fertig: false };
}

export function startRegisterrollenNachtrag(): void {
  if (process.env.GF_NACHTRAG_DISABLED === "1") {
    logger.info("[registerrollen] abgeschaltet (GF_NACHTRAG_DISABLED=1)");
    return;
  }
  if (timer) return;
  const tick = async () => {
    if (laeuft) return;
    laeuft = true;
    try {
      const r = await runRegisterrollenNachtragOnce();
      if (r.fertig && timer) {
        clearInterval(timer);
        timer = null;
      }
    } catch (err) {
      logger.warn({ err: err instanceof Error ? err.message : String(err) }, "[registerrollen] Durchgang fehlgeschlagen");
    } finally {
      laeuft = false;
    }
  };
  timer = setInterval(() => void tick(), INTERVAL_MS);
  timer.unref?.();
  // Erster Lauf nach zwei Minuten: Der Start soll nicht mit dem uebrigen Hochfahren konkurrieren.
  setTimeout(() => void tick(), 120_000).unref?.();
}
