// IPC der Heute-Liste (docs/PLAN_DASHBOARD.md). Der Dienst entsteht spaet im
// Kern, deshalb als Getter. Aenderungen sendet der Kern als `heute:changed`.

import { ipcMain } from "electron";
import { featureEnabled } from "../org-policy";
import type { HeuteDienst, HeuteEinstellungenStore } from "../heute/dienst";
import { anrufeSpaeterAusEingabe, rueckmeldungAusEingabe } from "../heute/eingabe";
import { HEUTE_ABLAEUFE_LEER, HEUTE_EINSTELLUNGEN_STANDARD, type HeuteArt, type HeuteEinstellungen, type HeuteListe } from "../../shared/heute-types";

const LEER: HeuteListe = { eintraege: [], wartend: 0, stand: null, startansicht: false };
const ARTEN: HeuteArt[] = ["anruf", "vorgemerkt", "freigabe", "lead", "radar"];

/** `telegramBereit`: Telegram ist verbunden und in der Organisation erlaubt (sonst bleibt der Morgentext ausgeblendet). */
export type HeuteEinstellungenAntwort = HeuteEinstellungen & { orgErlaubt: boolean; telegramBereit: boolean };

export function registerHeuteIpc(deps: { heuteDienst: { readonly current: HeuteDienst | null }; heuteEinstellungen: { readonly current: HeuteEinstellungenStore | null }; telegramVerbunden: () => boolean }): void {
  const einstellungen = (): HeuteEinstellungenAntwort => ({ ...(deps.heuteEinstellungen.current?.get() ?? HEUTE_EINSTELLUNGEN_STANDARD), orgErlaubt: featureEnabled("heute"), telegramBereit: featureEnabled("telegram") && deps.telegramVerbunden() });

  ipcMain.handle("heute:liste", () => deps.heuteDienst.current?.liste() ?? LEER);

  ipcMain.handle("heute:ablaeufe", () => deps.heuteDienst.current?.ablaeufe() ?? HEUTE_ABLAEUFE_LEER);

  ipcMain.handle("heute:rueckmeldung", (_e, id: unknown, eingabe: unknown) => {
    const dienst = deps.heuteDienst.current;
    const r = rueckmeldungAusEingabe(eingabe);
    if (!dienst || typeof id !== "string" || !r) return dienst?.liste() ?? LEER;
    return dienst.rueckmeldung(id, r);
  });

  // „Alle Anrufe auf morgen“ (PM-2027-0124): eine Bestaetigung, ein Aufruf.
  ipcMain.handle("heute:anrufeSpaeter", (_e, eingabe: unknown) => {
    const dienst = deps.heuteDienst.current;
    const r = anrufeSpaeterAusEingabe(eingabe);
    return dienst && r ? dienst.anrufeSpaeter(r.ids, r.bis) : null;
  });

  ipcMain.handle("heute:getSettings", () => einstellungen());

  ipcMain.handle("heute:setSettings", (_e, eingabe: unknown) => {
    const store = deps.heuteEinstellungen.current;
    const p = (eingabe ?? {}) as Record<string, unknown>;
    if (!store) return einstellungen();
    const arten = (p["arten"] ?? {}) as Record<string, unknown>;
    const telegram = (p["telegram"] ?? {}) as Record<string, unknown>;
    store.set({
      ...(typeof p["an"] === "boolean" ? { an: p["an"] } : {}),
      ...(typeof p["startansicht"] === "boolean" ? { startansicht: p["startansicht"] } : {}),
      arten: Object.fromEntries(ARTEN.filter((a) => typeof arten[a] === "boolean").map((a) => [a, arten[a] as boolean])),
      telegram: { ...(typeof telegram["an"] === "boolean" ? { an: telegram["an"] } : {}), ...(typeof telegram["uhrzeit"] === "string" ? { uhrzeit: telegram["uhrzeit"] } : {}) },
    });
    deps.heuteDienst.current?.einstellungGeaendert();
    return einstellungen();
  });
}
