// IPC der Heute-Liste (docs/PLAN_DASHBOARD.md). Der Dienst entsteht spaet im
// Kern, deshalb als Getter. Aenderungen sendet der Kern als `heute:changed`.

import { ipcMain } from "electron";
import { featureEnabled } from "../org-policy";
import type { HeuteDienst, HeuteEinstellungenStore } from "../heute/dienst";
import { HEUTE_EINSTELLUNGEN_STANDARD, type HeuteAblehnGrund, type HeuteArt, type HeuteEinstellungen, type HeuteErgebnis, type HeuteListe, type HeuteRueckmeldung } from "../../shared/heute-types";

const LEER: HeuteListe = { eintraege: [], wartend: 0, stand: null, startansicht: false };
const GRUENDE: ReadonlySet<string> = new Set<HeuteAblehnGrund>(["person", "firma", "anlass", "kontakt"]);
const ERGEBNISSE: ReadonlySet<string> = new Set<HeuteErgebnis>(["erreicht", "nicht_erreicht", "termin"]);
const ARTEN: HeuteArt[] = ["anruf", "freigabe", "lead", "radar"];

/** Eingaben aus der Oberflaeche pruefen: nur bekannte Arten, Gruende und Ergebnisse. */
function rueckmeldung(v: unknown): HeuteRueckmeldung | null {
  const r = (v ?? {}) as Record<string, unknown>;
  if (r["art"] === "erledigt") {
    const ergebnis = typeof r["ergebnis"] === "string" && ERGEBNISSE.has(r["ergebnis"]) ? (r["ergebnis"] as HeuteErgebnis) : undefined;
    return { art: "erledigt", ...(ergebnis ? { ergebnis } : {}) };
  }
  if (r["art"] === "spaeter" && typeof r["bis"] === "string" && Number.isFinite(Date.parse(r["bis"]))) return { art: "spaeter", bis: r["bis"] };
  if (r["art"] === "passt_nicht") {
    const grund = typeof r["grund"] === "string" && GRUENDE.has(r["grund"]) ? (r["grund"] as HeuteAblehnGrund) : undefined;
    return { art: "passt_nicht", ...(grund ? { grund } : {}) };
  }
  return null;
}

export type HeuteEinstellungenAntwort = HeuteEinstellungen & { orgErlaubt: boolean };

export function registerHeuteIpc(deps: { heuteDienst: { readonly current: HeuteDienst | null }; heuteEinstellungen: { readonly current: HeuteEinstellungenStore | null } }): void {
  const einstellungen = (): HeuteEinstellungenAntwort => ({ ...(deps.heuteEinstellungen.current?.get() ?? HEUTE_EINSTELLUNGEN_STANDARD), orgErlaubt: featureEnabled("heute") });

  ipcMain.handle("heute:liste", () => deps.heuteDienst.current?.liste() ?? LEER);

  ipcMain.handle("heute:rueckmeldung", (_e, id: unknown, eingabe: unknown) => {
    const dienst = deps.heuteDienst.current;
    const r = rueckmeldung(eingabe);
    if (!dienst || typeof id !== "string" || !r) return dienst?.liste() ?? LEER;
    return dienst.rueckmeldung(id, r);
  });

  ipcMain.handle("heute:getSettings", () => einstellungen());

  ipcMain.handle("heute:setSettings", (_e, eingabe: unknown) => {
    const store = deps.heuteEinstellungen.current;
    const p = (eingabe ?? {}) as Record<string, unknown>;
    if (!store) return einstellungen();
    const arten = (p["arten"] ?? {}) as Record<string, unknown>;
    store.set({
      ...(typeof p["an"] === "boolean" ? { an: p["an"] } : {}),
      ...(typeof p["startansicht"] === "boolean" ? { startansicht: p["startansicht"] } : {}),
      ...(typeof p["hoechstens"] === "number" ? { hoechstens: p["hoechstens"] } : {}),
      arten: Object.fromEntries(ARTEN.filter((a) => typeof arten[a] === "boolean").map((a) => [a, arten[a] as boolean])),
    });
    deps.heuteDienst.current?.einstellungGeaendert();
    return einstellungen();
  });
}
