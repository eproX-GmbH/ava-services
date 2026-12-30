// IPC-Handler „Firmen-Discovery, Radar, ICP-Assistent“, aus src/main/index.ts herausgelöst (docs/PLAN_AVA_CLOUD.md §12, R2).
// Die Handler sind unverändert; die Abhängigkeiten kommen explizit über `deps`.
// Spät gesetzte Dienste (vormals `let` in index.ts) werden als Getter übergeben.

import { ipcMain } from "electron";
import { fillProfileFromIcp } from "../agent/icp-profile-sync";
import { radarActivity } from "../discovery/activity";
import { decideCandidates } from "../discovery/decide";
import { RadarImportWarteschlange } from "../discovery/import-warteschlange";
import { windows } from "../../core/platform";
import type { RadarWarteKandidat } from "../../shared/radar-warteschlange-types";
import { buildCustomerInputs, icpAusText, runIcpAnalysis } from "../discovery/icp-assistant";
import { aktuellerTier, freePlanAusschnitt, istVollzugriff, kandidatenRangliste, RANGLISTE_ABRUF_MAX } from "../discovery/list";
import { suchgebiete } from "../discovery/suchgebiet";
import { istPassend, passtBisAufRechtsform, passtOhneZuordnung, passtUndBekannt, radarZielText } from "../../shared/radar-ziel";
import type { AuswahlZeile } from "../../shared/radar-auswahl";
import { domainFromUrl } from "../discovery/scan";
import { join } from "node:path";
import type { AgentOrchestrator, GatewayClient, LlmProviderManager, UserProfileStore } from "../agent";
import type { IcpStore } from "../agent/icp-store";
import type { AuditEventInput } from "../audit/audit-types";
import type { CustomerProfileStore } from "../discovery/customer-profiles";
import type { DecideInput } from "../discovery/decide";
import type { MatchStore } from "../discovery/match-store";
import type { RadarSupervisor } from "../discovery/radar-supervisor";

/** So viele Zeilen zeigt die Radar-Tabelle, die besten zuerst. */
const RADAR_TABELLE_ZEILEN = 300;

export interface DiscoveryIpcDeps {
  agent: AgentOrchestrator;
  audit: (input: AuditEventInput) => void;
  customerProfiles: CustomerProfileStore;
  discoveryMatches: MatchStore;
  gatewayClient: GatewayClient;
  /** Schreibbar: der Handler setzt die Sperre selbst. */
  icpAnalysisRunning: { current: boolean };
  icpStore: IcpStore;
  providers: LlmProviderManager;
  radarSupervisor: { readonly current: RadarSupervisor | null };
  userProfile: UserProfileStore;
}

export function registerDiscoveryIpc(deps: DiscoveryIpcDeps): void {
  const { agent, audit, customerProfiles, discoveryMatches, gatewayClient, icpAnalysisRunning, icpStore, providers, radarSupervisor, userProfile } = deps;

  // v0.1.636 — Live-Aktivitaet des Radars (Indikator + Popup).
  ipcMain.handle("discovery:activity", () => radarActivity.get());

  const rangliste = async () =>
    kandidatenRangliste(gatewayClient, discoveryMatches, { limit: RANGLISTE_ABRUF_MAX, gebiete: await suchgebiete(gatewayClient, icpStore.suchgebiet()), vorgabe: icpStore.rechtsformvorgabe() });

  ipcMain.handle("discovery:candidates", async () => {
    try {
      // Plan frisch lesen: im Free-Plan verlassen nur die ersten beiden Treffer den
      // Hauptprozess, der Rest erreicht die Oberflaeche nie (auch nicht geblurred).
      const [alle, tier] = await Promise.all([
        rangliste(),
        aktuellerTier(gatewayClient),
      ]);
      const ausschnitt = freePlanAusschnitt(tier, alle.rows.slice(0, RADAR_TABELLE_ZEILEN));
      return {
        ok: true,
        candidates: ausschnitt.rows,
        // Ueber ALLE offenen Firmen gezaehlt, nicht nur ueber die gezeigten Zeilen: dieselbe Zahl,
        // nach der die Automatik pausiert.
        passende: alle.rows.filter(istPassend).length,
        passendeBekannt: alle.rows.filter(passtUndBekannt).length,
        passendeOhneRechtsform: alle.rows.filter(passtBisAufRechtsform).length,
        passendeFormAusstehend: alle.rows.filter((r) => passtBisAufRechtsform(r) && r.rechtsformStand === "ausstehend").length,
        passendeOhneZuordnung: alle.rows.filter(passtOhneZuordnung).length,
        gesamtOffen: alle.gesamtOffen,
        ohnePunkte: alle.ohnePunkte,
        ...(ausschnitt.weitere > 0 ? { gesperrt: { weitere: ausschnitt.weitere } } : {}),
      };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  });

  // PM-2026-0079/0103: alle offenen Firmen fuer die Sammelaktion, auch jenseits der gezeigten Zeilen.
  ipcMain.handle("discovery:auswahl", async (): Promise<{ zeilen: AuswahlZeile[] } | { error: string }> => {
    try {
      const [alle, tier] = await Promise.all([rangliste(), aktuellerTier(gatewayClient)]);
      if (!istVollzugriff(tier)) return { error: "Die Sammelaktion gibt es ab dem Plan Pro." };
      return {
        zeilen: alle.rows.map((r) => ({
          discoveryId: r.discoveryId, name: r.name, land: r.land, ort: r.ort, plz: r.plz, website: r.website, matchScore: r.matchScore, ohnePunkte: r.ohnePunkte, ohnePunkteGrund: r.ohnePunkteGrund,
          rechtsform: r.rechtsform, rechtsformStand: r.rechtsformStand, bereitsInAva: r.bereitsInAva,
        })),
      };
    } catch (err) {
      return { error: err instanceof Error ? err.message : String(err) };
    }
  });

  ipcMain.handle(
    "discovery:decide",
    async (_e, decisions: DecideInput[]) => {
      const result = await decideCandidates(gatewayClient, decisions ?? []);
      if (!("error" in result)) {
        radarSupervisor.current?.anstossen();
        audit({
          actorType: "user",
          actorId: null,
          category: "import",
          action: "discovery.decide",
          severity: "info",
          subjectType: null,
          subjectId: result.transactionId,
          summary: `Radar: ${result.importiert} Firmen importiert, ${result.ignoriert} ignoriert`,
          metadata: {
            importiert: result.importiert,
            ignoriert: result.ignoriert,
            ohneOrt: result.ohneOrt,
          },
        });
      }
      return result;
    },
  );

  // 2026-11-12 — Radar „anklicken, weg, fertig“: Klicks je Zeile sammeln, nach kurzer
  // Pause gesammelt entscheiden (siehe discovery/import-warteschlange.ts).
  const warteschlange = new RadarImportWarteschlange({
    gateway: gatewayClient,
    nachLauf: (r) => {
      // Entschieden macht Platz: Fehlen jetzt passende Firmen, sucht der Radar gleich weiter.
      radarSupervisor.current?.anstossen();
      audit({
        actorType: "user",
        actorId: null,
        category: "import",
        action: "discovery.decide",
        severity: "info",
        subjectType: null,
        subjectId: r.transactionId,
        summary: `Radar: ${r.importiert} Firmen importiert, ${r.ignoriert} ignoriert`,
        metadata: { importiert: r.importiert, ignoriert: r.ignoriert, ohneOrt: r.ohneOrt, ohneZuordnung: r.ohneZuordnung },
      });
    },
  });
  warteschlange.on("changed", (stand) => windows().broadcast("discovery:warteschlange:changed", stand));
  ipcMain.handle("discovery:warteschlange", () => warteschlange.stand());
  ipcMain.handle("discovery:warteschlange:hinzufuegen", (_e, kandidaten: RadarWarteKandidat[], entscheidung: "imported" | "dismissed") =>
    warteschlange.hinzufuegen(Array.isArray(kandidaten) ? kandidaten.filter((k) => k && typeof k.discoveryId === "string" && typeof k.name === "string") : [], entscheidung === "dismissed" ? "dismissed" : "imported"),
  );
  ipcMain.handle("discovery:warteschlange:rueckgaengig", (_e, id: string) => warteschlange.rueckgaengig(String(id)));
  ipcMain.handle("discovery:warteschlange:alleRueckgaengig", (_e, status: unknown) => warteschlange.alleRueckgaengig(status === "fehler" ? "fehler" : "wartet"));
  ipcMain.handle("discovery:warteschlange:ignorierteZurueck", () => warteschlange.ignorierteZurueck());
  ipcMain.handle("discovery:warteschlange:erneut", (_e, id: string, entscheidung?: "imported" | "dismissed") =>
    warteschlange.erneut(String(id), entscheidung === "dismissed" || entscheidung === "imported" ? entscheidung : undefined),
  );
  ipcMain.handle("discovery:warteschlange:waehlen", (_e, id: string, wahl: unknown) => {
    const w = wahl as { companyId?: unknown; name?: unknown; ort?: unknown } | string | null;
    if (w === "website") return warteschlange.waehlen(String(id), "website");
    if (w && typeof w === "object" && typeof w.companyId === "string" && w.companyId)
      return warteschlange.waehlen(String(id), { companyId: w.companyId, ...(typeof w.name === "string" ? { name: w.name } : {}), ...(typeof w.ort === "string" ? { ort: w.ort } : {}) });
    return warteschlange.stand();
  });
  ipcMain.handle("discovery:warteschlange:verwerfen", (_e, id: string) => warteschlange.verwerfen(String(id)));

  const icpStand = () => ({
    ...icpStore.get(),
    gesetzt: icpStore.isSet(),
    vollstaendig: icpStore.isComplete(),
    fehlend: icpStore.fehlendeFelder(),
    suchOrte: icpStore.suchOrte(),
  });
  ipcMain.handle("discovery:getIcp", async () => {
    // Nur beim ersten Mal ohne Ort: kurz warten, sonst stuende dort „Ort fehlt“, obwohl der Sitz gleich da ist.
    await icpStore.sitzKlaeren(2_000);
    return icpStand();
  });

  // Dritter Weg: bestehendes ICP aus Dokument/Freitext in das Formular verdichten.
  ipcMain.handle(
    "icpAssistant:ausText",
    async (e, args: { text: string; quelle: string }) => {
      if (icpAnalysisRunning.current) return { error: "Es laeuft bereits eine Analyse." };
      icpAnalysisRunning.current = true;
      try {
        return await icpAusText(providers, { text: String(args?.text ?? ""), quelle: String(args?.quelle ?? "Text") }, (p) => {
          try {
            e.sender.send("icpAssistant:progress", p);
          } catch {
            /* Fenster ggf. geschlossen */
          }
        });
      } finally {
        icpAnalysisRunning.current = false;
      }
    },
  );

  ipcMain.handle(
    "icpAssistant:analyze",
    async (e, args: { eigeneUrl: string; kundenUrls: string[] }) => {
      if (icpAnalysisRunning.current) {
        return { error: "Es laeuft bereits eine Analyse." };
      }
      const eigeneDomain = domainFromUrl(args?.eigeneUrl);
      if (!eigeneDomain) {
        return { error: "Die eigene Website-URL ist nicht verwertbar." };
      }
      const { inputs: kunden, unbrauchbar } = buildCustomerInputs(
        args?.kundenUrls ?? [],
        eigeneDomain,
      );
      icpAnalysisRunning.current = true;
      try {
        const result = await runIcpAnalysis(
          gatewayClient,
          providers,
          { eigeneDomain, kunden },
          (p) => {
            try {
              e.sender.send("icpAssistant:progress", p);
            } catch {
              /* Fenster ggf. geschlossen */
            }
          },
          customerProfiles,
        );
        audit({
          actorType: "user",
          actorId: null,
          category: "import",
          action: "discovery.icp-analyze",
          severity: "error" in result ? "warning" : "info",
          subjectType: null,
          subjectId: null,
          summary:
            "error" in result
              ? `ICP-Analyse fehlgeschlagen: ${result.error}`
              : `ICP-Analyse ${eigeneDomain}: ${result.kunden.length}/${kunden.length} Kunden-Websites eingeflossen` +
                (result.kundenFehlgeschlagen.length > 0
                  ? ` (fehlgeschlagen: ${result.kundenFehlgeschlagen.map((f) => f.domain).join(", ")})`
                  : ""),
          metadata: {
            eigeneDomain,
            kundenAnzahl: kunden.length,
            ...( "error" in result
              ? {}
              : {
                  beruecksichtigt: result.kunden.map((k) => `${k.name} (${k.domain})`),
                  fehlgeschlagen: result.kundenFehlgeschlagen,
                }),
            unbrauchbareUrls: unbrauchbar,
          },
        });
        if (!("error" in result) && unbrauchbar.length > 0) {
          result.hinweise.push(
            `Nicht als URL verwertbar: ${unbrauchbar.join(", ")}.`,
          );
        }
        return result;
      } finally {
        icpAnalysisRunning.current = false;
      }
    },
  );

  // I1 ICP-Assistent — Handeingabe ueber das Fragenkatalog-Formular.
  ipcMain.handle(
    "discovery:setIcp",
    async (_e, patch: Partial<import("../agent/icp-store").IcpProfile>) => {
      const next = icpStore.set({ ...patch, quelle: patch.quelle ?? "manuell" });
      // ICP → Profil-Bruecke (v0.1.521): leere UND unveraendert
      // ICP-abgeleitete Felder werden aktualisiert; vom Nutzer
      // bearbeitete bleiben unangetastet und werden gemeldet.
      const sync = fillProfileFromIcp(userProfile, next);
      const profilErgaenzt = sync.aktualisiert;
      const profilBeibehalten = sync.beibehalten;
      audit({
        actorType: "user",
        actorId: null,
        category: "import",
        action: "discovery.icp-set",
        severity: "info",
        subjectType: null,
        subjectId: null,
        summary: `ICP aktualisiert (${next.quelle ?? "manuell"})`,
        metadata: { quelle: next.quelle },
      });
      await icpStore.sitzKlaeren();
      return { ...icpStand(), profilErgaenzt, profilBeibehalten };
    },
  );

  // Phase 4 — Radar an/aus und Ziel (Opt-in).
  ipcMain.handle("discovery:getRadarConfig", () =>
    radarSupervisor.current ? radarSupervisor.current.stand() : null,
  );

  ipcMain.handle(
    "discovery:setRadarConfig",
    (_e, patch: { enabled?: boolean; ziel?: number }) => {
      if (!radarSupervisor.current) return null;
      const next = radarSupervisor.current.setConfig(patch ?? {});
      audit({
        actorType: "user",
        actorId: null,
        category: "import",
        action: "discovery.radar-config",
        severity: "info",
        subjectType: null,
        subjectId: null,
        summary: next.enabled ? `Firmen-Radar an, sucht ${radarZielText(next.ziel)}` : "Firmen-Radar aus",
        metadata: { enabled: next.enabled, ziel: next.ziel },
      });
      return radarSupervisor.current.stand();
    },
  );

  ipcMain.handle("discovery:radarRunNow", async () => {
    if (!radarSupervisor.current) return { error: "Radar noch nicht initialisiert." };
    return { outcome: await radarSupervisor.current.runNow("manuell") };
  });
}
