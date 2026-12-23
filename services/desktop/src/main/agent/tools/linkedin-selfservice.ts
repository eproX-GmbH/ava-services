// v0.1.490 — Self-Service im Chat fuer die juengeren LinkedIn-Features
// (User-Anweisung 2026-08-31: alles per Chat einstellbar).
//
//   personen_radar_config     — Konfiguration lesen/aendern inkl. Post-URLs
//   personen_radar_check_now  — sofortiger Lauf (kostet Apify-Guthaben)
//   personen_radar_status     — letzter Lauf im Detail (Ungeklaert-Liste)
//   linkedin_beobachter       — Feed-Beobachter Status / an / aus
//
// Grenzen bleiben hart: API-Tokens gehen NIE ueber den Chat, und das
// ERSTMALIGE Aktivieren des Feed-Beobachters braucht das Consent-Modal
// in der UI (hartes Opt-in) — per Chat nur, wenn der Consent frueher
// schon erteilt wurde (Zeitstempel vorhanden).

import * as yup from "yup";
import { defineTool, userDeclined } from "../define-tool";
import type { Tool } from "../types";
import type { PersonenRadarStore } from "../../linkedin/personen-radar/store";
import type { PersonenRadarSupervisor } from "../../linkedin/personen-radar/supervisor";
import { read as readLinkedInSettings, write as writeLinkedInSettings } from "../../linkedin/store";

export interface LinkedInSelfserviceDeps {
  getPradarStore: () => PersonenRadarStore | null;
  getPradarSupervisor: () => PersonenRadarSupervisor | null;
}

export function buildLinkedInSelfserviceTools(
  deps: LinkedInSelfserviceDeps,
): Tool[] {
  const pradarConfig = defineTool({
    name: "personen_radar_config",
    summary:
      "Personen-Radar-Einstellungen anzeigen oder aendern (Post-URLs, Automatik, Intervall, Items je Post).",
    category: "linkedin personen-radar einstellungen",
    description:
      "Ohne Parameter: aktuelle Personen-Radar-Konfiguration. Mit " +
      "Parametern: Einstellungen aendern (Wirkungsklasse mutating). " +
      "addPostUrls/removePostUrls pflegen die beobachteten " +
      "LinkedIn-Post-URLs (max. 25). Jede Person aus einem Lauf wird ihrer Firma zugeordnet " +
      "(seit v0.1.973 ohne Deckel je Lauf); die Kosten begrenzt das LinkedIn-Monatslimit.",
    parameters: {
      type: "object",
      properties: {
        automatik: { type: "boolean", description: "Automatische Laeufe an/aus." },
        intervalHours: { type: "number", enum: [24, 168], description: "24 = taeglich, 168 = woechentlich." },
        maxItemsPerPost: { type: "number", description: "Engagement-Items je Post (1-200)." },
        addPostUrls: { type: "array", items: { type: "string" }, description: "LinkedIn-Post-URLs hinzufuegen." },
        removePostUrls: { type: "array", items: { type: "string" }, description: "Post-URLs entfernen." },
      },
    },
    schema: yup.object({
      automatik: yup.boolean().optional(),
      intervalHours: yup.number().oneOf([24, 168]).optional(),
      maxItemsPerPost: yup.number().min(1).max(200).optional(),
      addPostUrls: yup.array().of(yup.string().required()).optional(),
      removePostUrls: yup.array().of(yup.string().required()).optional(),
    }),
    preview: (r) => JSON.stringify(r).slice(0, 80),
    run: async (args, c) => {
      const store = deps.getPradarStore();
      if (!store) return "Personen-Radar nicht initialisiert.";
      const vorher = store.getConfig();

      const aenderungen: string[] = [];
      const patch: Record<string, unknown> = {};
      if (args.automatik !== undefined) {
        patch.enabled = args.automatik === true;
        aenderungen.push(`Automatik → ${args.automatik ? "an" : "aus"}`);
      }
      if (args.intervalHours !== undefined) {
        patch.intervalHours = args.intervalHours;
        aenderungen.push(`Intervall → ${args.intervalHours}h`);
      }
      if (args.maxItemsPerPost !== undefined) {
        patch.maxItemsPerPost = args.maxItemsPerPost;
        aenderungen.push(`Items/Post → ${args.maxItemsPerPost}`);
      }
      if (
        (args.addPostUrls && args.addPostUrls.length > 0) ||
        (args.removePostUrls && args.removePostUrls.length > 0)
      ) {
        const entfernen = new Set(
          (args.removePostUrls ?? []).map((u) => u.trim()),
        );
        const urls = vorher.postUrls.filter((u) => !entfernen.has(u));
        for (const u of args.addPostUrls ?? []) {
          const t = u.trim();
          if (t && !urls.includes(t)) urls.push(t);
        }
        patch.postUrls = urls.slice(0, 25);
        aenderungen.push(
          `Post-URLs → ${(patch.postUrls as string[]).length} Stueck`,
        );
      }

      if (aenderungen.length === 0) {
        return {
          automatik: vorher.enabled,
          intervalHours: vorher.intervalHours,
          maxItemsPerPost: vorher.maxItemsPerPost,
          postUrls: vorher.postUrls,
          letzterLauf: vorher.lastRunAt,
          letztesErgebnis: vorher.lastOutcome,
        };
      }

      const value = await c.ui.confirmAction(
        {
          kind: "mutating",
          prompt: `Personen-Radar aendern: ${aenderungen.join(", ")}?`,
          confirmValue: "save",
          options: [
            { value: "save", label: "Aendern" },
            { value: "cancel", label: "Abbrechen" },
          ],
        },
        c.signal,
      );
      if (value !== "save") return userDeclined();
      const nach = store.setConfig(patch);
      return {
        gespeichert: true,
        automatik: nach.enabled,
        intervalHours: nach.intervalHours,
        maxItemsPerPost: nach.maxItemsPerPost,
        postUrls: nach.postUrls,
      };
    },
  });

  const pradarCheckNow = defineTool({
    name: "personen_radar_check_now",
    summary: "Personen-Radar sofort laufen lassen (kostet Apify-Guthaben).",
    category: "linkedin personen-radar",
    description:
      "Stoesst einen sofortigen Personen-Radar-Lauf ueber die " +
      "konfigurierten Post-URLs an. Kostet Apify-Items (BYOK — der " +
      "Nutzer zahlt). Gefundene Firmen erscheinen im Firmen-Radar.",
    parameters: { type: "object", properties: {} },
    schema: yup.object({}),
    preview: (r) => String(r).slice(0, 80),
    run: async (_args, c) => {
      const sup = deps.getPradarSupervisor();
      if (!sup) return "Personen-Radar nicht initialisiert.";
      const value = await c.ui.confirmAction(
        {
          kind: "additive",
          prompt:
            "Personen-Radar jetzt laufen lassen? Das ruft den Scraping-Anbieter auf und kostet Items (dein Apify-Guthaben).",
          confirmValue: "run",
          options: [
            { value: "run", label: "Jetzt laufen lassen" },
            { value: "cancel", label: "Abbrechen" },
          ],
        },
        c.signal,
      );
      if (value !== "run") return userDeclined();
      return sup.runNow("manuell");
    },
  });

  // v0.1.518 — Lauf-Ergebnis im Detail (User-Frage 2026-09-02: "Warum
  // kann ich im Chat nicht die Ergebnisse des Laufs auswerten?" — das
  // Config-Tool lieferte nur die Aggregat-Zeile; die Ungeklaert-Liste
  // gab es bisher ausschliesslich in der UI).
  const pradarStatus = defineTool({
    name: "personen_radar_status",
    summary:
      "Letzten Personen-Radar-Lauf im Detail auswerten: ungeklaerte Personen mit Grund.",
    category: "linkedin personen-radar ergebnis auswertung ungeklaert",
    description:
      "Liefert das Ergebnis des letzten Personen-Radar-Laufs im Detail: " +
      "Zusammenfassung plus die Liste der UNGEKLAERTEN Personen (Name, " +
      "Headline, Profil-URL, Grund, seit wann). Nutze es, wenn der " +
      "Nutzer fragt, welche Personen gefunden wurden oder warum keine " +
      "Firma zugeordnet werden konnte. Aufgeloeste Firmen stehen als " +
      "Kandidaten im Firmen-Radar (dort mit Ausloeser-Person). Read-only.",
    parameters: { type: "object", properties: {} },
    schema: yup.object({}),
    preview: () => "Personen-Radar-Ergebnis",
    run: async () => {
      const store = deps.getPradarStore();
      if (!store) return "Personen-Radar nicht initialisiert.";
      const cfg = store.getConfig();
      const unklar = await store.listUnklar();
      return {
        letzterLauf: cfg.lastRunAt,
        zusammenfassung: cfg.lastOutcome,
        ...(deps.getPradarSupervisor()?.getFortschritt() ? { laeuftGerade: deps.getPradarSupervisor()!.getFortschritt() } : {}),
        hinweis:
          "Grund 'keine belastbare Firma' = weder aktuelle Position mit " +
          "Unternehmensseite noch eindeutige Website ueber den Firmennamen; " +
          "AVA raet nie. Ungeklaerte verfallen nach 14 Tagen.",
        ungeklaert: unklar.map((u) => ({
          name: u.name,
          headline: u.headline,
          profileUrl: u.profileUrl,
          grund: u.grund,
          seit: u.firstSeen,
        })),
      };
    },
  });

  // v0.1.519 — Ungeklaerte gezielt freigeben (Self-Service).
  const pradarFreigeben = defineTool({
    name: "personen_radar_freigeben",
    summary:
      "Ungeklaerte Personen des Personen-Radars fuer einen erneuten Aufloesungsversuch freigeben.",
    category: "linkedin personen-radar ungeklaert erneut",
    description:
      "Hebt die 90-Tage-Sperre fuer alle aktuell ungeklaerten Personen " +
      "auf, sodass der naechste Personen-Radar-Lauf sie erneut aufzuloesen " +
      "versucht (kostet dann Apify-Items). Sinnvoll nach Verbesserungen " +
      "der Aufloesung oder wenn Profile inzwischen gepflegt wurden. " +
      "Wirkungsklasse mutating.",
    parameters: { type: "object", properties: {} },
    schema: yup.object({}),
    preview: () => "Ungeklaerte freigeben",
    run: async (_args, c) => {
      const store = deps.getPradarStore();
      if (!store) return "Personen-Radar nicht initialisiert.";
      const unklar = await store.listUnklar();
      if (unklar.length === 0) return "Keine ungeklaerten Personen vorhanden.";
      const value = await c.ui.confirmAction(
        {
          kind: "mutating",
          prompt: `${unklar.length} ungeklaerte Person(en) fuer einen erneuten Aufloesungsversuch freigeben? Der naechste Lauf kostet dafuer Apify-Items.`,
          confirmValue: "release",
          options: [
            { value: "release", label: "Freigeben" },
            { value: "cancel", label: "Abbrechen" },
          ],
        },
        c.signal,
      );
      if (value !== "release") return userDeclined();
      const n = await store.releaseUnklar();
      return `${n} Person(en) freigegeben — beim naechsten Lauf (oder per personen_radar_check_now) werden sie erneut aufgeloest.`;
    },
  });

  const beobachter = defineTool({
    name: "linkedin_beobachter",
    summary:
      "LinkedIn-Feed-Beobachter: Status, an-/ausschalten, automatische Durchläufe, Abstand und Vorsichtsmodus.",
    category: "linkedin signale einstellungen",
    description:
      "action 'status' zeigt den Zustand. 'aus' deaktiviert den " +
      "Beobachter (Consent bleibt erhalten). 'an' aktiviert ihn — das " +
      "geht per Chat NUR, wenn der Nutzer den Consent frueher schon in " +
      "der UI erteilt hat; sonst muss er einmalig auf der Signale-Seite " +
      "durch das Consent-Modal (hartes Opt-in, nicht delegierbar). " +
      "'einstellen' aendert automatisch (Durchlaeufe im Hintergrund; ohne " +
      "sie liest AVA den Feed nur auf Knopfdruck), intervallStunden (1-24) " +
      "und vorsichtsmodus (laengere Pausen, weniger Beitraege je Durchlauf, " +
      "damit LinkedIn seltener drosselt). Abstand und Vorsichtsmodus gibt es nur hier, nicht in den Einstellungen.",
    parameters: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["status", "an", "aus", "einstellen"] },
        automatisch: { type: "boolean", description: "Nur bei 'einstellen'" },
        intervallStunden: { type: "integer", minimum: 1, maximum: 24, description: "Nur bei 'einstellen'" },
        vorsichtsmodus: { type: "boolean", description: "Nur bei 'einstellen'" },
      },
      required: ["action"],
    },
    schema: yup.object({
      action: yup.string().oneOf(["status", "an", "aus", "einstellen"]).required(),
      automatisch: yup.boolean().optional(),
      intervallStunden: yup.number().integer().min(1).max(24).optional(),
      vorsichtsmodus: yup.boolean().optional(),
    }),
    preview: (r) => JSON.stringify(r).slice(0, 80),
    run: async (args, c) => {
      const cur = readLinkedInSettings();
      if (args.action === "status") {
        return {
          aktiv: cur.enabled === true,
          consentErteilt: cur.consentAcceptedAt != null,
          automatisch: cur.automaticScans === true,
          intervallStunden: cur.scanIntervalHours,
          vorsichtsmodus: cur.aggressiveMode === true,
        };
      }
      if (args.action === "einstellen") {
        const teile: string[] = [];
        if (args.automatisch !== undefined) teile.push(`automatische Durchläufe → ${args.automatisch ? "an" : "aus"}`);
        if (args.intervallStunden !== undefined) teile.push(`Abstand → alle ${args.intervallStunden} Stunden`);
        if (args.vorsichtsmodus !== undefined) teile.push(`Vorsichtsmodus → ${args.vorsichtsmodus ? "an" : "aus"}`);
        if (teile.length === 0) return { error: "Was soll sich aendern? automatisch, intervallStunden oder vorsichtsmodus angeben." };
        const ja = await c.ui.confirmAction(
          {
            kind: "mutating",
            prompt: `LinkedIn-Beobachter ändern: ${teile.join(", ")}?`,
            confirmValue: "ja",
            options: [
              { value: "ja", label: "Ändern" },
              { value: "cancel", label: "Abbrechen" },
            ],
          },
          c.signal,
        );
        if (ja !== "ja") return userDeclined();
        const neu = writeLinkedInSettings({
          ...(args.automatisch !== undefined ? { automaticScans: args.automatisch } : {}),
          ...(args.intervallStunden !== undefined ? { scanIntervalHours: args.intervallStunden } : {}),
          // Das Feld heisst aus historischen Gruenden andersherum, meint aber den Vorsichtsmodus.
          ...(args.vorsichtsmodus !== undefined ? { aggressiveMode: args.vorsichtsmodus } : {}),
        });
        return { aktiv: neu.enabled === true, automatisch: neu.automaticScans, intervallStunden: neu.scanIntervalHours, vorsichtsmodus: neu.aggressiveMode === true, ...(neu.enabled ? {} : { hinweis: "Der Beobachter selbst ist aus." }) };
      }
      if (args.action === "an") {
        if (cur.enabled) return { aktiv: true, hinweis: "war schon an" };
        if (!cur.consentAcceptedAt) {
          return (
            "Aktivieren per Chat nicht moeglich: Der Beobachter wurde noch " +
            "nie per Consent freigegeben. Bitte einmalig auf der " +
            "Signale-Seite ueber 'Beobachter aktivieren' zustimmen."
          );
        }
        const value = await c.ui.confirmAction(
          {
            kind: "mutating",
            prompt:
              "LinkedIn-Feed-Beobachter aktivieren? (Consent liegt bereits vor.)",
            confirmValue: "on",
            options: [
              { value: "on", label: "Aktivieren" },
              { value: "cancel", label: "Abbrechen" },
            ],
          },
          c.signal,
        );
        if (value !== "on") return userDeclined();
        const next = writeLinkedInSettings({ enabled: true });
        return { aktiv: next.enabled === true };
      }
      // aus
      if (!cur.enabled) return { aktiv: false, hinweis: "war schon aus" };
      const value = await c.ui.confirmAction(
        {
          kind: "mutating",
          prompt:
            "LinkedIn-Feed-Beobachter deaktivieren? (Consent bleibt erhalten, Wieder-Einschalten geht jederzeit.)",
          confirmValue: "off",
          options: [
            { value: "off", label: "Deaktivieren" },
            { value: "cancel", label: "Abbrechen" },
          ],
        },
        c.signal,
      );
      if (value !== "off") return userDeclined();
      const next = writeLinkedInSettings({ enabled: false });
      return { aktiv: next.enabled === true };
    },
  });

  return [pradarConfig, pradarCheckNow, pradarStatus, pradarFreigeben, beobachter];
}
