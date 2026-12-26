// Phase 1 Firmen-Discovery (docs/PLAN_FIRMEN_DISCOVERY.md) — Agent-Tools.
//
// discovery_scan          — Scan im Umkreis eines Orts starten (OSM +
//                           valueserp), Ergebnis landet im geteilten
//                           zentralen Kandidaten-Bestand.
// discovery_candidates    — Kandidaten aus dem Bestand lesen (Radius).

import * as yup from "yup";
import { defineTool } from "../define-tool";
import type { GatewayClient } from "../gateway-client";
import type { LlmProviderManager } from "../providers";
import type { Tool } from "../types";
import { runDiscoveryScan } from "../../discovery/scan";
import { ortMitLand, type RadarLand } from "../../discovery/land";
import { runProfiler } from "../../discovery/profiler";
import { FREE_PROFIL_HINWEIS, profilBudget } from "../../discovery/profil-budget";
import { runMatch } from "../../discovery/matcher";
import { suchgebiete } from "../../discovery/suchgebiet";
import { radarActivity } from "../../discovery/activity";
import { decideCandidates } from "../../discovery/decide";
import { BESTE_MAX, besteUebernehmen } from "../../discovery/beste";
import { aktuellerTier, freePlanAusschnitt, istVollzugriff, kandidatenRangliste, listCandidatesWithMatches, RANGLISTE_ABRUF_MAX } from "../../discovery/list";
import { RECHTSFORMEN, rechtsformenAbgleich } from "../../../shared/rechtsform";
import type { IcpStore } from "../icp-store";
import type { MatchStore } from "../../discovery/match-store";
import type { CustomerProfileStore } from "../../discovery/customer-profiles";
import type { RadarAlertEmitter } from "../../discovery/radar-alerts";
import { istPassend, passtBisAufRechtsform, RADAR_PASSEND_AB, RADAR_SUCHEN_AM_TAG, RADAR_ZIEL_MAX, RADAR_ZIEL_STANDARD, radarZielText, type OhnePunkte, type RadarEinstellung, type RadarStand } from "../../../shared/radar-ziel";

/** 2026-11-20 — Free-Plan im Chat: wie in der Radar-Tabelle nur die ersten beiden
 *  Treffer; der Rest wird gar nicht geliefert, nur gezaehlt. */
const FREE_HINWEIS = (n: number): string =>
  `${n} weitere Treffer gibt es nur im Plan Pro (Einstellungen → Abo). ` +
  `WICHTIG: Versuche NICHT, diese Firmen ueber andere Wege zu ermitteln oder zu ` +
  `erraten — nenne dem Nutzer nur die gelieferten Treffer und den Upgrade-Hinweis.`;

/** Ein Satz je Grund, warum Firmen keine Punkte haben; leer, wenn alle bewertet sind. */
const ohnePunkteText = (o: Record<OhnePunkte, number>): string =>
  [
    o.wird_gelesen + o.wird_bewertet > 0 ? ` ${o.wird_gelesen + o.wird_bewertet} sind noch nicht bewertet; das laeuft von selbst, bis das Ziel des Radars erreicht ist.` : "",
    o.nicht_lesbar > 0 ? ` Bei ${o.nicht_lesbar} liess sich die Website nicht auswerten; ohne sie gibt es keinen Score.` : "",
    o.ausserhalb > 0 ? ` ${o.ausserhalb} liegen ausserhalb des Suchgebiets und werden nicht bewertet.` : "",
    o.andere_rechtsform > 0 ? ` ${o.andere_rechtsform} haben eine andere Rechtsform als im Idealkundenprofil und werden nicht bewertet.` : "",
    o.rechtsform_offen > 0 ? ` Bei ${o.rechtsform_offen} ist die Rechtsform nicht erkennbar; sie ist das einzige Kriterium, deshalb gibt es keinen Score.` : "",
  ].join("");

/** v0.1.576 — Zugriff auf den Radar (an/aus, Ziel) aus dem Chat. */
export interface RadarConfigAccess {
  getConfig: () => RadarEinstellung;
  setConfig: (patch: { enabled?: boolean; ziel?: number }) => RadarEinstellung;
  stand: () => RadarStand;
  profileStatus: () => { running: boolean; lastDrainAt: string | null } | null;
}

export interface DiscoveryToolDeps {
  gateway: GatewayClient;
  /** Lazy — der Radar-Supervisor entsteht erst im App-Boot. */
  getRadar: () => RadarConfigAccess | null;
  providers: LlmProviderManager;
  icp: IcpStore;
  matchStore: MatchStore;
  customerStore: CustomerProfileStore;
  /** Lazy — der Emitter entsteht erst im App-Boot nach dem Registry-Build. */
  getRadarAlerts: () => RadarAlertEmitter | null;
  /** v0.1.475 — Plan-Tier (Cache aus index.ts): das Blur-Gate der
   *  Radar-Tabelle gilt auch fuer die Chat-Tools, sonst waere es per
   *  simpler Chat-Frage umgehbar. null = unbekannt → nicht verdecken. */
  getTier: () => string | null;
  /** Branchen-Fallback aus dem Nutzerprofil (UserProfile.industries). */
  getDefaultIndustries: () => string[];
  /** Audit-Trail — Scans (inkl. der geplanten SERP-Queries) sollen
   *  nachvollziehbar sein. */
  onAudit: (entry: {
    action: string;
    severity: "info" | "warning" | "error";
    summary: string;
    metadata: Record<string, unknown>;
  }) => void;
}

/** Nur, was der Nutzer kennt: keine Suchverlaeufe und Zaehler der Automatik. */
const radarStand = (c: RadarStand) => ({ enabled: c.enabled, ziel: c.ziel, sucht: radarZielText(c.ziel), laeuft: c.laeuft, pause: c.pause, hindernis: c.hindernis, lastRunAt: c.lastRunAt, lastOutcome: c.lastOutcome });

export function buildDiscoveryTools(deps: DiscoveryToolDeps): Tool[] {
  const scan = defineTool({
    name: "discovery_scan",
    summary:
      "NEUE Firmen im Umkreis eines Orts entdecken (noch nicht in AVA/CRM) — OSM + Google-Places-Scan, Ergebnis im zentralen Kandidaten-Bestand.",
    category: "discovery neue firmen umkreis radar akquise",
    description:
      "Startet einen Discovery-Scan: findet Firmen im Umkreis eines Orts, " +
      "die noch NICHT in AVA importiert sind (Quellen: OpenStreetMap-" +
      "Gewerbeeintraege + Google-Places-Suche pro Branchenbegriff). " +
      "Kandidaten landen im geteilten zentralen Bestand; bereits bekannte " +
      "Firmen werden automatisch markiert. Dauert 30-90 Sekunden. " +
      "Branchenbegriffe verbessern das Ergebnis deutlich — ohne Angabe " +
      "werden die Branchen aus dem Nutzerprofil verwendet. Tageslimit " +
      "pro Konto beachten (Fehlermeldung nennt es).",
    parameters: {
      type: "object",
      required: ["ort"],
      properties: {
        ort: {
          type: "string",
          description: "Ortsname als Zentrum, z. B. 'Hannover'. Ausserhalb Deutschlands mit Landkuerzel: 'Wien (AT)', 'Zürich (CH)', 'Manchester (UK)', 'Oslo (NO)', 'Helsinki (FI)'.",
        },
        land: { type: "string", enum: ["DE", "AT", "CH", "UK", "NO", "FI"], description: "Land des Suchgebiets; Standard aus dem Kuerzel im Ort, sonst DE." },
        radiusKm: {
          type: "integer",
          description: "Umkreis in km (Default 30, max 100).",
        },
        branchen: {
          type: "array",
          items: { type: "string" },
          description:
            "Branchenbegriffe fuer die Places-Suche, z. B. ['IT-Dienstleister', 'Maschinenbau']. Max 8.",
        },
      },
    },
    schema: yup.object({
      ort: yup.string().trim().min(2).max(80).required(),
      land: yup.string().oneOf(["DE", "AT", "CH", "UK", "NO", "FI"]).optional(),
      radiusKm: yup.number().integer().min(1).max(100).optional(),
      branchen: yup
        .array()
        .of(yup.string().trim().min(2).max(60).required())
        .max(8)
        .optional(),
    }),
    preview: (r) => {
      const res = r as { error?: string; kandidatenGesamt?: number; added?: number };
      if (res.error) return res.error;
      return `${res.kandidatenGesamt ?? 0} Kandidaten (${res.added ?? 0} neu)`;
    },
    run: async (args) => {
      // v0.1.574 — Kein Scan ohne Kriterium im ICP: Google-/Register-Suchen kosten
      // Kontingent und liefern sonst nur eine unsortierte Masse. Den Ort nennt der Aufruf.
      if (!deps.icp.isSet()) {
        return {
          error:
            "Kein Radar-Scan: Im Idealkundenprofil steht noch kein Kriterium. Eines genuegt (Branche, Groesse, Rechtsform, Merkmal oder eine Beschreibung). " +
            "Frag den Nutzer danach und speichere es mit icp_set; danach den Scan starten.",
          icpUnvollstaendig: true,
        };
      }
      const branchen =
        args.branchen && args.branchen.length > 0
          ? args.branchen
          : deps.icp.get().branchen.length > 0
            ? deps.icp.get().branchen
            : // Ist die Rechtsform das einzige Kriterium, soll keine Branche die Suche verengen.
              deps.icp.rechtsformvorgabe().allein
              ? []
              : deps.getDefaultIndustries();
      const gebiet = ortMitLand(args.ort);
      const result = await runDiscoveryScan(deps.gateway, deps.providers, {
        ort: gebiet.ort,
        land: (args.land as RadarLand | undefined) ?? gebiet.land,
        radiusKm: args.radiusKm ?? 30,
        branchen,
        icpText: deps.icp.bewertungsText(),
        rechtsformen: deps.icp.get().rechtsformen,
      });
      if (!("error" in result)) {
        deps.onAudit({
          action: "discovery.scan",
          severity: "info",
          summary:
            `Radar-Scan ${args.ort} (${args.radiusKm ?? 30} km): ` +
            `${result.kandidatenGesamt} Kandidaten — SERP-Recherche ` +
            `(${result.queryPlanung}): ${result.serpQueries.join(" | ") || "—"}`,
          metadata: {
            scanId: result.scanId,
            queryPlanung: result.queryPlanung,
            serpQueries: result.serpQueries,
            quellen: result.quellen,
            hinweise: result.hinweise,
          },
        });
      }
      return result;
    },
  });

  const list = defineTool({
    name: "discovery_candidates",
    summary:
      "Discovery-Kandidaten aus dem zentralen Bestand lesen — Rangliste nach ICP-Score, mit Markierung „steht schon in Meine Firmen“.",
    category: "discovery neue firmen kandidaten",
    description:
      "Liest die OFFENEN Firmen-Kandidaten aus dem Discovery-Bestand als " +
      "Rangliste nach ICP-Match-Score (heisseste zuerst, inkl. Warum-" +
      "Begruendung, sobald bewertet). limit kuerzt " +
      "NACH dem Ordnen: geliefert werden die besten N von allen offenen. " +
      "gesamtOffen, bewertet und hoechsterScore gelten fuer ALLE offenen " +
      "Kandidaten, auch die nicht gelieferten (bis 5.000 offene; gesamtOffenUnvollstaendig: true heisst, es gibt noch mehr). " +
      "inMeinerListe (gleichbedeutend: bereitsInAva) = die Firma steht schon in der Firmenliste des Nutzers oder seiner Organisation (Meine Firmen); " +
      "fuer „nur neue Firmen“ also !$json.inMeinerListe bzw. !$json.bereitsInAva. " +
      "ohnePunkte = warum eine Firma keinen Score hat: wird_gelesen (Website kommt noch dran), wird_bewertet (Bewertung folgt), nicht_lesbar (Website liess sich nicht auswerten, Grund in ohnePunkteGrund), " +
      "ausserhalb (liegt nicht im Suchgebiet des Idealkundenprofils und wird nicht bewertet), andere_rechtsform (das Idealkundenprofil verlangt eine andere, wird nicht bewertet), " +
      "rechtsform_offen (die Rechtsform ist das einzige Kriterium und hier nicht erkennbar); null = hat einen Score. " +
      "rechtsformOffen: true = das Idealkundenprofil verlangt eine Rechtsform, bei dieser Firma ist sie aber nicht erkennbar: Sie kann trotz Score die falsche haben und zaehlt nicht als passend. passende = Zahl passender Firmen (ab " + RADAR_PASSEND_AB + " Punkten), dieselbe wie auf der Radar-Seite. " +
      "registerZugeordnet = das Radar hat den Treffer einer Firma im Handelsregister zugeordnet; das sagt NICHTS darueber, ob sie in Meine Firmen steht. profiliert = Mini-Profil vorhanden. " +
      "rechtsform = Rechtsform der Firma (" + RECHTSFORMEN.join(", ") + "), aus dem Namen der zugeordneten Registerfirma, sonst aus dem Namen des Treffers; null = nicht erkennbar. " +
      "Rechtsformen aus dem Idealkundenprofil gelten hier von selbst. Will der Nutzer in DIESER Abfrage nur bestimmte Rechtsformen (z. B. „nur GmbHs“, „nur GmbH & Co. KG“, „nur AG und SE“), setze `rechtsformen`: Dann wird VOR dem Ordnen gefiltert, limit liefert die besten N dieser Rechtsform. " +
      "„GmbH“ meint die reine GmbH; GmbH & Co. KG, gGmbH und UG sind eigene Werte und kommen nur mit, wenn sie genannt sind. Kandidaten ohne erkennbare Rechtsform fallen bei gesetztem Filter heraus (Zahl in ohneRechtsform).",
    parameters: {
      type: "object",
      properties: {
        limit: { type: "integer", description: "Wie viele der besten Kandidaten geliefert werden (Default 50, max 1000)." },
        rechtsformen: {
          type: "array",
          items: { type: "string", enum: [...RECHTSFORMEN] },
          description: "Nur Kandidaten dieser Rechtsformen, z. B. [\"GmbH\"] oder [\"AG\", \"SE\"]. Ohne Angabe alle.",
        },
      },
    },
    schema: yup.object({
      limit: yup.number().integer().min(1).max(1000).optional(),
      rechtsformen: yup.array().of(yup.string().trim().max(40).required()).max(RECHTSFORMEN.length).optional(),
    }),
    preview: (r) => {
      const res = r as { candidates?: unknown[]; error?: string; rechtsformen?: string[] };
      if (res.error) return res.error;
      return `${res.candidates?.length ?? 0} Kandidaten${res.rechtsformen?.length ? ` (${res.rechtsformen.join(", ")})` : ""}`;
    },
    run: async (args) => {
      // Rechtsformen: nachsichtig lesen ("gmbh", "GmbH & Co KG"); eine unbekannte Angabe ist ein
      // Fehler und kein stiller Verzicht auf den Filter, sonst kaemen doch alle Rechtsformen durch.
      const wunsch = rechtsformenAbgleich(args.rechtsformen ?? []);
      if (wunsch.unbekannt.length > 0) {
        return { error: `Unbekannte Rechtsform: ${wunsch.unbekannt.join(", ")}. Möglich sind: ${RECHTSFORMEN.join(", ")}.` };
      }
      const gebiete = await suchgebiete(deps.gateway, deps.icp.suchgebiet());
      const vorgabe = deps.icp.rechtsformvorgabe();
      const alle = await kandidatenRangliste(deps.gateway, deps.matchStore, { limit: RANGLISTE_ABRUF_MAX, gebiete, vorgabe, ...(wunsch.bekannt.length > 0 ? { rechtsformen: wunsch.bekannt } : {}) });
      const liste = { ...alle, rows: alle.rows.slice(0, args.limit ?? 50) };
      const passtOhneForm = alle.rows.filter(passtBisAufRechtsform).length;
      const gated = freePlanAusschnitt(await aktuellerTier(deps.gateway, deps.getTier()), liste.rows);
      const gekuerzt = liste.gesamtOffen > liste.rows.length;
      const gefiltert = wunsch.bekannt.length > 0;
      return {
        hinweis:
          (gefiltert
            ? `Gefiltert auf ${wunsch.bekannt.join(", ")}: gesamtOffen, bewertet und hoechsterScore gelten nur fuer diese Rechtsform(en).` +
              (liste.andereRechtsform ? ` ${liste.andereRechtsform} offene Kandidaten haben eine andere Rechtsform.` : "") +
              (liste.ohneRechtsform ? ` Bei ${liste.ohneRechtsform} ist die Rechtsform nicht erkennbar (kein Registereintrag zugeordnet); sie sind NICHT enthalten.` : "") +
              " "
            : "") +
          "Nur offene Kandidaten (importierte/verworfene ausgeblendet), Rangliste nach ICP-Match-Score ueber alle offenen." +
          (gekuerzt ? ` Geliefert sind die ${liste.rows.length} besten von ${liste.gesamtOffen}.` : " Das ist die vollstaendige Liste.") +
          (vorgabe.formen.length > 0 && !gefiltert ? ` Das Idealkundenprofil verlangt ${vorgabe.formen.join(", ")}.` : "") +
          (passtOhneForm > 0 ? ` Bei ${passtOhneForm} sonst passenden Firmen steht die Rechtsform noch nicht fest (rechtsformOffen); sie zaehlen nicht zu passende.` : "") +
          ohnePunkteText(liste.ohnePunkte) +
          (liste.unvollstaendig ? ` Es gibt mehr als ${liste.gesamtOffen} offene Kandidaten; die Rangliste umfasst nur diese ${liste.gesamtOffen}, die uebrigen fehlen darin.` : "") +
          (gated.weitere > 0 ? ` ${FREE_HINWEIS(gated.weitere)}` : ""),
        gesamtOffen: liste.gesamtOffen,
        ...(liste.unvollstaendig ? { gesamtOffenUnvollstaendig: true } : {}),
        ...(gefiltert ? { rechtsformen: wunsch.bekannt, andereRechtsform: liste.andereRechtsform ?? 0, ohneRechtsform: liste.ohneRechtsform ?? 0 } : {}),
        bewertet: liste.bewertet,
        passende: alle.rows.filter(istPassend).length,
        ohnePunkte: liste.ohnePunkte,
        // Im Free-Plan verlaesst nichts ueber die sichtbaren Treffer hinaus den Hauptprozess.
        hoechsterScore: gated.weitere > 0 ? (gated.rows[0]?.matchScore ?? null) : liste.hoechsterScore,
        candidates: gated.rows,
      };
    },
  });

  const profile = defineTool({
    name: "discovery_profile_run",
    summary:
      "Mini-Profile fuer offene Discovery-Kandidaten erstellen (Website-Kurzcrawl + LLM + Embedding, zentral geteilt).",
    category: "discovery profil firmenprofil",
    description:
      "Erstellt fuer bis zu N offene Discovery-Kandidaten ein kompaktes " +
      "Firmen-Kurzprofil: Website kurz crawlen (Startseite + Impressum/" +
      "Leistungen, robots.txt respektiert), Profil per LLM (nutzt das " +
      "guenstige Producer-Modell, falls konfiguriert), Embedding lokal, " +
      "zentrale Ablage — einer verarbeitet, alle profitieren. Firmen mit " +
      "Profil juenger als 6 Monate werden uebersprungen. Dauert grob " +
      "10-20 Sekunden pro Firma; Default 10 Firmen pro Lauf.",
    parameters: {
      type: "object",
      properties: {
        limit: {
          type: "integer",
          description: "Wie viele Kandidaten dieser Lauf verarbeitet (Default 10, max 25).",
        },
      },
    },
    schema: yup.object({
      limit: yup.number().integer().min(1).max(25).optional(),
    }),
    preview: (r) => {
      const res = r as { error?: string; profiliert?: number; betrachtet?: number };
      if (res.error) return res.error;
      return `${res.profiliert ?? 0}/${res.betrachtet ?? 0} Profile erstellt`;
    },
    run: async (args) => {
      // Kostenloser Plan: dasselbe Wochenkontingent wie der Hintergrund-Worker.
      const tier = await aktuellerTier(deps.gateway, deps.getTier());
      const budget = profilBudget();
      const rest = budget.rest(tier);
      if (rest === 0) return { error: FREE_PROFIL_HINWEIS };
      const wunsch = args.limit ?? 10;
      const r = await runProfiler(deps.gateway, deps.providers, {
        limit: rest === null ? wunsch : Math.min(wunsch, rest),
        // ICP-Branchen zuerst profilieren — echte Treffer vor Absagen.
        prioritizeTerms: deps.icp.get().branchen,
        rechtsformen: deps.icp.get().rechtsformen,
      });
      if (!("error" in r)) budget.verbuchen(tier, r.profiliert + r.crawlFehler + r.llmFehler);
      return r;
    },
  });

  const match = defineTool({
    name: "discovery_match_run",
    summary:
      "Profilierte Discovery-Kandidaten gegen das ICP matchen — Score 0-100 + Warum-Begruendung pro Firma.",
    category: "discovery icp match radar",
    description:
      "Matcht die profilierten offenen Kandidaten gegen das Idealkunden-" +
      "profil des Nutzers: lokales Embedding-Vorranking, dann LLM-Urteil " +
      "(guenstiges Producer-Modell) mit Score 0-100 und einem Satz, WARUM " +
      "die Firma (nicht) passt. Bewertet werden nur Kandidaten ohne Punkte, " +
      "je Lauf hoechstens 120 (wartend = noch offen, dann erneut aufrufen); " +
      "das laeuft sonst von selbst. Ergebnisse landen lokal und sortieren die " +
      "Kandidaten-Tabelle. Braucht ein gesetztes ICP (icp_set) und " +
      "profilierte Kandidaten (discovery_profile_run).",
    parameters: { type: "object", properties: {} },
    schema: yup.object({}),
    preview: (r) => {
      const res = r as { error?: string; bewertet?: number };
      if (res.error) return res.error;
      return `${res.bewertet ?? 0} Kandidaten bewertet`;
    },
    run: async () => {
      const result = await runMatch(
        deps.gateway,
        deps.providers,
        deps.icp,
        deps.matchStore,
        deps.customerStore,
      );
      // Heisse Treffer melden (Glocke/Push/Telegram) — alle Match-Pfade
      // laufen durch denselben Emitter (Dedup inklusive).
      if (!("error" in result)) {
        const emitted = deps.getRadarAlerts()?.emit(result.ergebnisse);
        if (emitted && (emitted.neu > 0 || emitted.bereitsGemeldet > 0)) {
          result.hinweise.push(
            `${emitted.neu} neue heisse Treffer gemeldet` +
              (emitted.bereitsGemeldet > 0
                ? ` (${emitted.bereitsGemeldet} bereits frueher gemeldet)`
                : "") +
              ".",
          );
        }
        // Free-Plan: auch das Match-Ergebnis im Chat nur mit den ersten beiden Treffern
        // (die Alerts oben laufen durch die eigene Plan-Politik des Emitters).
        // Massgeblich sind dieselben zwei Firmen wie in der Tabelle, nicht die besten dieses Laufs.
        const tier = await aktuellerTier(deps.gateway, deps.getTier());
        if (!istVollzugriff(tier)) {
          const frei = new Set(
            freePlanAusschnitt(tier, await listCandidatesWithMatches(deps.gateway, deps.matchStore, { limit: 300, vorgabe: deps.icp.rechtsformvorgabe() })).rows.map((r) => r.discoveryId),
          );
          const sichtbar = result.ergebnisse.filter((r) => frei.has(r.discoveryId));
          const weitere = result.ergebnisse.length - sichtbar.length;
          result.ergebnisse = sichtbar;
          if (weitere > 0) result.hinweise.push(FREE_HINWEIS(weitere));
        }
      }
      return result;
    },
  });

  const decide = defineTool({
    name: "discovery_decide",
    summary:
      "Discovery-Kandidaten importieren (volle Verarbeitung) oder ignorieren — NUR auf explizite Nutzer-Anweisung.",
    category: "discovery import ignorieren",
    description:
      "Speichert Entscheidungen zu Kandidaten. Genau EINE von zwei Angaben:\n" +
      "- decisions: einzelne Kandidaten; 'imported' startet EINEN Bulk-Import (eine Transaktion, volle Pipeline) " +
      "fuer alle gewaehlten Firmen, 'dismissed' blendet sie dauerhaft aus. Es koennen WENIGER Firmen entstehen " +
      "als Kandidaten gewaehlt sind: ohne eindeutige Registerfirma bleibt ein Kandidat offen, zwei koennen dieselbe Firma sein.\n" +
      "- beste: die besten offenen Kandidaten in einer festen Zahl NEUER Firmen ('die besten 5', 'jeden Morgen 10', " +
      "'5 GmbHs'). Ordnet erst zu, laesst Doppelte und schon vorhandene Firmen weg und rueckt nach, bis die Zahl " +
      "stimmt. Immer nehmen, wenn der Nutzer eine ANZAHL nennt, im Chat wie im Workflow; dann braucht es vorher weder " +
      "discovery_candidates noch einen Filter. Sind es weniger als gewuenscht, sagt hinweis, warum; uebersprungen nennt je Treffer den Grund.\n" +
      "Entschiedene Firmen verschwinden aus der Kandidatenliste. WICHTIG: Nur aufrufen, wenn der Nutzer die " +
      "Entscheidung explizit getroffen hat — nie eigenmaechtig importieren. Import braucht einen Ort; Firmen ohne Ort werden gemeldet.",
    parameters: {
      type: "object",
      properties: {
        beste: {
          type: "object",
          required: ["anzahl"],
          properties: {
            anzahl: { type: "integer", description: `So viele neue Firmen sollen es werden (1-${BESTE_MAX})` },
            mindestScore: { type: "integer", description: `Nur Kandidaten ab diesem Score (Standard ${RADAR_PASSEND_AB})` },
            rechtsformen: { type: "array", items: { type: "string", enum: [...RECHTSFORMEN] }, description: "Nur diese Rechtsformen, z. B. ['GmbH']; ohne Angabe die aus dem Idealkundenprofil, sonst alle" },
          },
        },
        decisions: {
          type: "array",
          items: {
            type: "object",
            required: ["discoveryId", "decision"],
            properties: {
              discoveryId: { type: "string" },
              decision: { type: "string", enum: ["imported", "dismissed"] },
              reason: { type: "string", description: "Optional, z. B. Verwerf-Grund." },
            },
          },
        },
      },
    },
    schema: yup.object({
      beste: yup
        .object({
          anzahl: yup.number().integer().min(1).max(BESTE_MAX).required(),
          mindestScore: yup.number().integer().min(0).max(100).optional(),
          rechtsformen: yup.array().of(yup.string().required()).max(RECHTSFORMEN.length).optional(),
        })
        .default(undefined)
        .optional(),
      decisions: yup
        .array()
        .of(
          yup.object({
            discoveryId: yup.string().trim().min(4).max(100).required(),
            decision: yup.string().oneOf(["imported", "dismissed"]).required(),
            reason: yup.string().trim().max(500).optional(),
          }),
        )
        .min(1)
        .max(200)
        .optional(),
    }),
    preview: (r) => {
      const res = r as { error?: string; gewuenscht?: number; importiert?: number; ignoriert?: number; hinweise?: string[]; ohneOrt?: string[]; ohneZuordnung?: string[]; unbekannt?: string[] };
      if (res.error) return res.error;
      const pruefen = (res.hinweise ?? []).length;
      const zahlen = [
        ...(res.gewuenscht !== undefined ? [`${res.importiert ?? 0} von ${res.gewuenscht} importiert`] : [`${res.importiert ?? 0} importiert`, `${res.ignoriert ?? 0} ignoriert`]),
        ...(pruefen ? [`${pruefen} Zuordnungen zum Prüfen`] : []),
        ...(res.ohneZuordnung?.length ? [`${res.ohneZuordnung.length} ohne passende Firma`] : []),
        ...(res.ohneOrt?.length ? [`${res.ohneOrt.length} ohne Ort`] : []),
        ...(res.unbekannt?.length ? [`${res.unbekannt.length} nicht mehr im Radar`] : []),
      ];
      return zahlen.join(", ");
    },
    run: async (args, c) => {
      if (args.beste) {
        if (args.decisions) return { error: "Entweder beste oder decisions angeben, nicht beides." };
        return besteUebernehmen({ gateway: deps.gateway, matchStore: deps.matchStore, vorgabe: deps.icp.rechtsformvorgabe(), tier: await aktuellerTier(deps.gateway, deps.getTier()), signal: c.signal }, args.beste);
      }
      if (!args.decisions) return { error: "Es fehlt die Angabe, welche Firmen: beste (eine Anzahl) oder decisions (einzelne Kandidaten)." };
      return decideCandidates(
        deps.gateway,
        args.decisions.map((d) => ({
          discoveryId: d.discoveryId,
          decision: d.decision as "imported" | "dismissed",
          reason: d.reason ?? null,
        })),
      );
    },
  });

  // v0.1.576 — Radar per Chat steuerbar. Seit 2026-12-22 nur noch an/aus und das Ziel.
  const radarConfig = defineTool({
    name: "radar_config",
    summary: "Firmen-Radar ein- oder ausschalten und festlegen, bis wann es sucht (Zahl passender Firmen oder ohne Ende).",
    category: "radar firmenradar automatik einschalten ausschalten ziel passende firmen ohne ende einstellungen",
    description:
      "Liest oder aendert das Firmen-Radar. Ohne Argumente: aktueller Stand. Mit Argumenten (nach Bestaetigung): " +
      "enabled = Radar an oder aus; ziel = suchen, bis so viele passende Firmen offen sind (Standard " + RADAR_ZIEL_STANDARD + ", 0 = ohne Ende). " +
      "Passend heisst: Score ab " + RADAR_PASSEND_AB + ", noch nicht entschieden, noch nicht in „Meine Firmen“. Ist das Ziel erreicht, macht das Radar Pause und sucht " +
      "von selbst weiter, sobald der Nutzer Firmen importiert oder ignoriert hat. Bis zum Ziel folgt Suche auf Suche ohne Wartezeit. Fuer den Tag ist nur Schluss, wenn " +
      "mehrere Suchen hintereinander nichts Neues bringen (pause.grund nichts_neues) oder nach " + RADAR_SUCHEN_AM_TAG + " Suchen (tagesgrenze); nach einem Fehler geht es nach einer Stunde weiter. " +
      "pause.bis sagt, wann. Mehr laesst sich nicht einstellen: Suchabstand, Mini-Profile und Bewertung laufen immer von selbst. Fragt der Nutzer nach einem Intervall oder nach Mini-Profil-Einstellungen, sag ihm das.",
    parameters: {
      type: "object",
      properties: {
        enabled: { type: "boolean", description: "true = Radar an, false = aus" },
        ziel: { type: "number", description: "Zahl passender offener Firmen, bei der das Radar pausiert; 0 = ohne Ende" },
      },
    },
    schema: yup
      .object({
        enabled: yup.boolean().optional(),
        ziel: yup.number().integer().min(0).max(RADAR_ZIEL_MAX).optional(),
      })
      .noUnknown(true),
    preview: (r: { error?: string; geaendert?: boolean }) => (r.error ? r.error : r.geaendert ? "Radar-Einstellungen geändert" : "Radar-Einstellungen gelesen"),
    run: async (args, c) => {
      const radar = deps.getRadar();
      if (!radar) return { error: "Radar noch nicht initialisiert." };
      const patch: { enabled?: boolean; ziel?: number } = {};
      const aenderungen: string[] = [];
      if (args.enabled !== undefined) {
        patch.enabled = args.enabled;
        aenderungen.push(args.enabled ? "einschalten" : "ausschalten");
      }
      if (args.ziel !== undefined) {
        patch.ziel = args.ziel;
        aenderungen.push(`suchen${args.ziel > 0 ? "," : ""} ${radarZielText(args.ziel)}`);
      }
      if (aenderungen.length === 0) {
        return { geaendert: false, config: radarStand(radar.stand()), profile: radar.profileStatus() };
      }
      const value = await c.ui.confirmAction(
        {
          kind: "additive",
          prompt: `Firmen-Radar ${aenderungen.join(" und ")}?`,
          confirmValue: "ja",
          options: [
            { value: "ja", label: "Ändern" },
            { value: "nein", label: "Abbrechen" },
          ],
        },
        c.signal,
      );
      if (value !== "ja") return { geaendert: false, abgebrochen: true };
      radar.setConfig(patch);
      return { geaendert: true, config: radarStand(radar.stand()) };
    },
  });

  // v0.1.636 — "Laeuft der Radar gerade?" auch im Chat beantwortbar.
  const activity = defineTool({
    name: "radar_activity",
    summary: "Live-Stand des Firmen-Radars: laeuft gerade ein Scan, eine Mini-Profil-Runde oder ein ICP-Match, und woran genau?",
    category: "radar firmenradar status aktivitaet laeuft haengt live fortschritt",
    description:
      "Zeigt, was der Firmen-Radar in diesem Moment tut: Phase (Scan / Mini-Profile / ICP-Match / nichts), aktueller Schritt, " +
      "aktuelle Google-Suchanfrage, gefundene Firmen je Quelle, Firmen, die gerade ein Mini-Profil oder ein ICP-Urteil bekommen, " +
      "offene Zaehler, letzter Fehler, juengste Ereignisse und der letzte abgeschlossene Lauf. Dieselben Daten wie das Popup " +
      "hinter dem Aktivitaets-Indikator auf der Radar-Seite.",
    parameters: { type: "object", properties: {} },
    schema: yup.object({}).noUnknown(true),
    preview: (r: { phase?: string; schritt?: string | null }) =>
      r.phase === "idle" ? "Radar: nichts in Arbeit" : `Radar: ${r.phase}${r.schritt ? ` — ${r.schritt}` : ""}`,
    run: async () => {
      const s = radarActivity.get();
      return { ...s, ereignisse: s.ereignisse.slice(0, 15) };
    },
  });

  return [scan, list, profile, match, decide, radarConfig, activity];
}
