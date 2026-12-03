// IPC der Heute-Liste (docs/PLAN_DASHBOARD.md). Der Dienst entsteht spaet im
// Kern, deshalb als Getter. Aenderungen sendet der Kern als `heute:changed`.

import { ipcMain } from "electron";
import type { HeuteDienst } from "../heute/dienst";
import type { HeuteAblehnGrund, HeuteListe, HeuteRueckmeldung } from "../../shared/heute-types";

const LEER: HeuteListe = { eintraege: [], wartend: 0, stand: null };
const GRUENDE: ReadonlySet<string> = new Set<HeuteAblehnGrund>(["person", "firma", "anlass", "kontakt"]);

/** Eingaben aus der Oberflaeche pruefen: nur bekannte Arten und Gruende. */
function rueckmeldung(v: unknown): HeuteRueckmeldung | null {
  const r = (v ?? {}) as Record<string, unknown>;
  if (r["art"] === "erledigt") return { art: "erledigt" };
  if (r["art"] === "spaeter" && typeof r["bis"] === "string" && Number.isFinite(Date.parse(r["bis"]))) return { art: "spaeter", bis: r["bis"] };
  if (r["art"] === "passt_nicht") {
    const grund = typeof r["grund"] === "string" && GRUENDE.has(r["grund"]) ? (r["grund"] as HeuteAblehnGrund) : undefined;
    return { art: "passt_nicht", ...(grund ? { grund } : {}) };
  }
  return null;
}

export function registerHeuteIpc(deps: { heuteDienst: { readonly current: HeuteDienst | null } }): void {
  ipcMain.handle("heute:liste", () => deps.heuteDienst.current?.liste() ?? LEER);
  ipcMain.handle("heute:rueckmeldung", (_e, id: unknown, eingabe: unknown) => {
    const dienst = deps.heuteDienst.current;
    const r = rueckmeldung(eingabe);
    if (!dienst || typeof id !== "string" || !r) return dienst?.liste() ?? LEER;
    return dienst.rueckmeldung(id, r);
  });
}
