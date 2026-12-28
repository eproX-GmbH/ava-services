// Kontaktstrecke, Umstellung auf Leads je Person (PM-2026-0095/0096), zweiter Schritt.
//
// Bis v0.1.1025 war eine Firma je Organisation hoechstens einmal Lead (KontaktLead_tenant_company_key);
// deren Code legt Leads mit ON CONFLICT ("tenantId", "companyId") an und braucht diese Regel. Kandidaten
// wenden Migrationen aber schon auf die Produktionsdatenbank an, waehrend Prod noch den alten Code
// faehrt (docs/PLAN_STAGING.md §4.2). Darum ergaenzt die Migration 20261228_kontaktstrecke_personen nur,
// und die alte Regel faellt erst hier: im freigegebenen Prod-Gateway, zehn Minuten nach dem Start, wenn
// die alten Maschinen des Rollouts beendet sind. Bis dahin meldet legeLeadAn eine zweite Person einer
// Firma als schon vorhanden, wie vor der Umstellung.
//
// Zurueck auf einen Stand vor v0.1.1026 geht danach nur, wenn die Regel wieder angelegt wird (und keine
// Firma mehrere Leads hat).

import type pg from "pg";

export const ALTER_FIRMENSCHLUESSEL = "KontaktLead_tenant_company_key";
const START_MS = 10 * 60_000;
const NEUVERSUCH_MS = 30 * 60_000;

/** true = die alte Regel ist weg (jetzt entfernt oder schon vorher). */
export async function alterFirmenschluesselWeg(pool: Pick<pg.Pool, "query" | "connect">): Promise<boolean> {
  const da = await pool.query(`SELECT 1 FROM pg_constraint WHERE conname = $1 AND conrelid = to_regclass('"KontaktLead"')`, [ALTER_FIRMENSCHLUESSEL]);
  if (da.rows.length === 0) return true;
  // Nie ohne den neuen Dubletten-Schutz.
  const neu = await pool.query(`SELECT 1 FROM pg_class WHERE relname = 'KontaktLead_tenant_company_person_key'`);
  if (neu.rows.length === 0) return false;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SET LOCAL lock_timeout = '3s'");
    await client.query(`ALTER TABLE "KontaktLead" DROP CONSTRAINT IF EXISTS "${ALTER_FIRMENSCHLUESSEL}"`);
    await client.query("COMMIT");
    return true;
  } catch (e) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw e;
  } finally {
    client.release();
  }
}

/** Nur im Prod-Gateway starten (index.ts). */
export function starteFirmenschluesselUmstellung(pool: pg.Pool, logger: { info(o: object, m: string): void; warn(o: object, m: string): void }): void {
  const lauf = async (): Promise<void> => {
    let fertig = false;
    try {
      fertig = await alterFirmenschluesselWeg(pool);
      logger.info({ fertig }, "[kontaktstrecke] Leads je Person: alter Schluessel je Firma");
    } catch (err) {
      logger.warn({ err: err instanceof Error ? err.message : String(err) }, "[kontaktstrecke] alter Schluessel je Firma nicht entfernt, neuer Versuch in 30 min");
    }
    if (!fertig) setTimeout(() => void lauf(), NEUVERSUCH_MS).unref?.();
  };
  setTimeout(() => void lauf(), START_MS).unref?.();
}
