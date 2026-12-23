// Tab „Recherche“ (docs/PLAN_EINSTELLUNGEN_UI.md §3): Wonach sucht AVA bei
// meinen Firmen? Fokus-Themen, Beobachtungen, Link-Ueberwachung,
// Stammdaten mitpflegen. Die E-Mail-Ableitung laeuft immer; ihre Schalter gibt
// es seit B26 (2026-12-23) nur noch im Chat (email_muster_config). Stellen/Ausschreibungen laufen seit 2026-11-02 immer
// (Stufe Standard, Betreiber-Spur) und sind keine Einstellung mehr.
import { WatchesSection } from "../Settings";
import { ThemenSection } from "./ThemenSection";
import { LinkMonitorSection } from "./LinkMonitorSection";
import { MithelfenSection } from "./MithelfenSection";

export function RechercheTab() {
  return (
    <>
      <ThemenSection />
      <WatchesSection />
      <LinkMonitorSection />
      <MithelfenSection />
    </>
  );
}
