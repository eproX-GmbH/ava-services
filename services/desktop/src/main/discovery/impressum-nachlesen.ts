// Impressum nachholen, wenn das Idealkundenprofil eine Rechtsform verlangt (PM-2026-0085).
//
// Mini-Profile aus der Zeit vor B33 (2026-12-26) entstanden, ohne nach dem Firmennamen im Impressum zu
// fragen, und werden erst nach sechs Monaten erneuert. Bei diesen Firmen hiess es „Rechtsform nicht
// erkennbar“, obwohl niemand nachgesehen hatte. Hier wird nur das Impressum gelesen: kein KI-Modell,
// kein Kontingent. Das Ergebnis liegt im gemeinsamen Bestand, einmal nachsehen genuegt fuer alle.

import type { GatewayClient } from "../agent/gateway-client";
import { appWirdBeendet } from "../file-logger";
import { radarActivity } from "./activity";
import { firmennameAusImpressum, nenntRechtsform } from "./impressum";
import { offeneKandidaten, type GatewayKandidat } from "./list";
import { impressumPruefen } from "./profiler";
import { imSuchgebiet, type Suchgebiet } from "./suchgebiet";

/** Je Durchgang; der naechste folgt spaetestens nach zehn Minuten. */
const JE_DURCHGANG = 200;
const PARALLEL = 6;
/** Der Radar wartet auf den Durchgang; Seiten, die erst im Browser entstehen, laufen einzeln. */
const HOECHSTENS_MS = 5 * 60_000;

export interface NachlesenDeps {
  gateway: GatewayClient;
  /** Verlangt das Idealkundenprofil keine Rechtsform, gibt es nichts zu tun. */
  rechtsformen: readonly string[];
  gebiete: readonly Suchgebiet[];
  /** Punkte je Firma: Wer sonst schon passt, kommt zuerst dran. */
  punkte: Readonly<Record<string, { score: number }>>;
  shouldStop: () => boolean;
  shouldPause: () => boolean;
  /** Test. */
  pruefen?: typeof impressumPruefen;
}

/** Firmen, deren Impressum noch niemand gelesen hat und deren Rechtsform fehlt. Reine Funktion (Test).
 *  `impressumGelesen` fehlt bei aelteren Gateways: Dann liesse sich das Ergebnis nicht speichern. */
export function nachzulesen(kandidaten: readonly GatewayKandidat[], gebiete: readonly Suchgebiet[], punkte: NachlesenDeps["punkte"]): GatewayKandidat[] {
  return kandidaten
    .filter((c) => c.profiledAt && c.rechtsform === null && c.impressumGelesen === null && imSuchgebiet(c, gebiete))
    .sort((a, b) => (punkte[b.discoveryId]?.score ?? -1) - (punkte[a.discoveryId]?.score ?? -1));
}

/** Liefert, bei wie vielen Firmen jetzt eine Rechtsform feststeht. */
export async function impressumNachlesen(deps: NachlesenDeps): Promise<number> {
  if (deps.rechtsformen.length === 0) return 0;
  const { kandidaten } = await offeneKandidaten(deps.gateway, { rechtsform: "1" });
  const reihe = nachzulesen(kandidaten, deps.gebiete, deps.punkte).slice(0, JE_DURCHGANG);
  if (reihe.length === 0) return 0;
  radarActivity.ereignis(`Rechtsform: Impressum von ${reihe.length} Firmen wird gelesen`);
  let erkannt = 0;
  const ende = Date.now() + HOECHSTENS_MS;
  await Promise.all(
    Array.from({ length: PARALLEL }, async () => {
      for (let c = reihe.shift(); c; c = reihe.shift()) {
        while (deps.shouldPause() && !deps.shouldStop()) await new Promise((r) => setTimeout(r, 5_000));
        if (deps.shouldStop() || Date.now() > ende) return;
        try {
          const b = await (deps.pruefen ?? impressumPruefen)(c.domain);
          // Beim Beenden brechen Seiten mitten im Laden ab: Das darf nicht als Ergebnis im gemeinsamen Bestand landen.
          if (deps.shouldStop() || appWirdBeendet()) return;
          const firmenname = b.gelesen ? firmennameAusImpressum(b.zeilen, c) : null;
          await deps.gateway.request(`/v1/discovery/candidates/${encodeURIComponent(c.discoveryId)}/impressum`, { method: "PUT", body: { gelesen: b.gelesen, firmenname, grund: b.grund } });
          if (nenntRechtsform(firmenname)) erkannt++;
        } catch (err) {
          // Eine kaputte Seite haelt die anderen nicht auf; sie bleibt „ausstehend“.
          console.warn(`[discovery] Impressum ${c.domain}:`, err instanceof Error ? err.message : err);
        }
      }
    }),
  );
  radarActivity.ereignis(`Rechtsform: bei ${erkannt} Firmen erkannt`);
  return erkannt;
}
