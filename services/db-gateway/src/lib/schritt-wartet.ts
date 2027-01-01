// Ein Schritt wurde (neu) angestossen und steht jetzt in der Reihe seines Dienstes.
//
// Befund 2026-12-31 (PM-2026-0117, Import mit 30 Firmen): Ein Neuanstoss setzte die Stufe sofort
// auf "laeuft", obwohl nur ein Auftrag in der Warteschlange lag. Kein Dienst arbeitete daran, also
// kam auch kein Lebenszeichen, und nach 30 Minuten machte der Zeitwaechter (stuck-progress-reaper.ts)
// daraus "Zeitueberschreitung". So wurden um 06:32 Uhr 19 von 20 wartenden Jahresabschluessen auf
// einen Schlag rot.
//
// Regel: "laeuft" (in_progress) schreibt nur der Dienst selbst, wenn er den Auftrag annimmt. Bis
// dahin heisst der Zustand "wartet" (pending), und Warten hat keine Frist von Minuten.

import { transactionProgressBus } from "./event-bus";
import { getGatewayPool } from "./producer-pools";

export interface WartenderSchritt {
  transactionId: string;
  tenantId: string;
  companyId: string;
  /** Dienstname wie in EntityProgress.producer ("company-contact"). */
  service: string;
  /**
   * Zeitpunkt VOR dem Versand des Auftrags. Ein Dienst kann schneller antworten, als diese Zeile
   * geschrieben ist (schon fertig oder uebersprungen); sein Stand bleibt dann stehen.
   */
  angestossenAm: Date;
}

export const SCHRITT_WARTET_SQL = `INSERT INTO "EntityProgress"
   ("transactionId", "companyId", producer, state, "errorMessage", "updatedAt", "createdAt")
 VALUES ($1, $2, $3, 'pending', NULL, NOW(), NOW())
 ON CONFLICT ("transactionId", "companyId", producer) DO UPDATE
 SET state = 'pending', "errorMessage" = NULL, "updatedAt" = NOW(),
     -- War der Schritt aufgegeben, kommt der Anstoss vom Nutzer (die automatische Wiederholung
     -- laesst solche Zeilen aus): Die Zaehlung beginnt neu, sonst bliebe er nach dem naechsten
     -- Aussetzer der Quelle fuer immer aufgegeben (PM-2026-0123).
     "attempts" = CASE WHEN "EntityProgress"."giveUpAt" IS NULL THEN "EntityProgress"."attempts" ELSE 0 END,
     "firstFailureAt" = CASE WHEN "EntityProgress"."giveUpAt" IS NULL THEN "EntityProgress"."firstFailureAt" ELSE NULL END,
     "nextRetryAt" = CASE WHEN "EntityProgress"."giveUpAt" IS NULL THEN "EntityProgress"."nextRetryAt" ELSE NULL END,
     "giveUpAt" = NULL
 WHERE "EntityProgress"."updatedAt" <= $4::timestamptz
   AND ("EntityProgress".state IN ('completed', 'failed', 'skipped', 'pending')
        -- "laeuft" ohne Lebenszeichen seit 15 Minuten: Der Lauf ist tot, der neue Auftrag wartet.
        OR ("EntityProgress".state = 'in_progress' AND "EntityProgress"."updatedAt" < NOW() - INTERVAL '15 minutes'))`;

/** Stufe auf "wartet" setzen und offenen Ansichten melden. Wirft, wenn die Datenbank nicht antwortet. */
export async function schrittWartet(s: WartenderSchritt): Promise<void> {
  const r = await getGatewayPool().query(SCHRITT_WARTET_SQL, [s.transactionId, s.companyId, s.service, s.angestossenAm.toISOString()]);
  if ((r.rowCount ?? 0) === 0) return; // laeuft schon oder hat gerade geantwortet
  transactionProgressBus.publishLocal({
    transactionId: s.transactionId,
    tenantId: s.tenantId,
    service: s.service,
    companyId: s.companyId,
    // Die Typen von @ava/event kennen nur Endzustaende; das Ereignis geht nur an offene Ansichten.
    state: "pending" as never,
    updatedAt: new Date().toISOString(),
  });
}
