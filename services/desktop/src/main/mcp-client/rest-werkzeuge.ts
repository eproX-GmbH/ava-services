// Aufrufe einer REST-Vorlage als AVA-Werkzeuge (docs/PLAN_KONTAKTSTRECKE.md, KS7):
// gleiches Namensschema `mcp_<dienst>_<werkzeug>` und gleiche Kategorie wie die
// Werkzeuge der uebrigen Dienste, damit Rollen, Erlaubnisse und Titel unveraendert
// greifen. Nur freigeschaltete Aufrufe (mit Angaben des Anbieters) werden zu
// Werkzeugen. Schreibende Aufrufe fragen nach; Versand fragt immer einzeln und
// laeuft durch den Vorgangsschutz.

import type { Tool } from "../agent/types";
import type { ActionKind } from "../agent/ui-bridge";
import { userDeclined } from "../agent/define-tool";
import { nichtFreigeschaltet, type DienstVorlage, type RestAnfrage, type RestAufruf, type RestWirkung } from "../../shared/dienst-vorlagen";
import { RestFehler, VERSAND_PARAMETER, baueAnfrage, ergebnisAus, ladeDatei, pruefeArgumente, type DateiQuelle, type GebauteAnfrage, type GeladeneDatei, type RestAntwort, type RestErgebnisWert } from "./rest";
import type { McpDienst } from "./store";
import { SCHUTZ_FEHLT, VorgangsschutzFehler, mitVorgangsschutz, type GeschuetzterVersand, type SendeAusgang, type VorgangGateway } from "./vorgang";
import { kurz, werkzeugName, type WerkzeugBau } from "./werkzeuge";

const KLASSE: Record<RestWirkung, ActionKind | "read"> = { lesen: "read", anlegen: "additive", aendern: "mutating", loeschen: "destructive", versand: "mutating" };

export interface RestWerkzeugUmfeld {
  dienst: McpDienst;
  vorlage: DienstVorlage;
  basis: URL;
  /** Sendet mit Zugang, Zeitlimit und Groessenlimit; markiert den Dienst bei 401/403. */
  senden: (anfrage: GebauteAnfrage, signal: AbortSignal) => Promise<RestAntwort>;
  /** Gateway fuer den Vorgangsschutz; null = nicht verfuegbar (dann kein Versand). */
  gateway: () => VorgangGateway | null;
  /** Dokumenten-Ablage fuer Parameter vom Typ „datei“; null = nur lokale Pfade. */
  dateiQuelle: () => DateiQuelle | null;
  log?: (m: string) => void;
}

export interface RestWerkzeugErgebnis {
  dienst: string;
  aufruf: string;
  status?: number;
  ergebnis: Record<string, RestErgebnisWert> | null;
  /** Nur Versand. */
  gesendet?: boolean;
  bereitsVorhanden?: boolean;
  vorgang?: GeschuetzterVersand<unknown>["vorgang"];
  /** SHA-256 der uebergebenen Datei, damit die Fassung nachvollziehbar bleibt. */
  dateiPruefsumme?: string;
  hinweis?: string;
}

function groesseText(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1).replace(".", ",")} MB`;
}

function parameterSchema(a: RestAufruf): Record<string, unknown> {
  const properties: Record<string, unknown> = {};
  for (const [name, p] of Object.entries(a.parameter.properties)) {
    // `titel` ist nur fuer die Rueckfrage an den Nutzer.
    const { titel: _titel, ...schema } = p;
    properties[name] = schema;
  }
  const required = [...(a.parameter.required ?? [])];
  if (a.wirkung === "versand") {
    properties["vorgangsSchluessel"] = {
      type: "string",
      description: "Eindeutiger Schlüssel dieses Versands, z. B. Prüfsumme des freigegebenen Dokuments plus Empfänger. Zu demselben Schlüssel wird nie zweimal verschickt.",
    };
    properties["leadId"] = { type: "string", description: "Lead der Kontaktstrecke, zu dem der Versand gehört (falls vorhanden)" };
    properties["companyId"] = { type: "string", description: "Firma, zu der der Versand gehört (falls bekannt)" };
    required.push("vorgangsSchluessel");
  }
  return { type: "object", properties, ...(required.length > 0 ? { required } : {}) };
}

function empfaengerZeile(a: RestAufruf, args: Record<string, unknown>): string {
  return (a.versand?.empfaenger ?? [])
    .map((gruppe) =>
      gruppe
        .map((p) => args[p])
        .filter((x) => x !== undefined && x !== null && String(x).trim() !== "")
        .map((x) => String(x).trim())
        .join(" "),
    )
    .filter(Boolean)
    .join(", ");
}

/** Was ausser Empfaenger und Datei noch an den Dienst geht (z. B. Versandart): gehoert in die Rueckfrage. */
function weitereAngaben(a: RestAufruf, anfrage: RestAnfrage, args: Record<string, unknown>): string[] {
  const gezeigt = new Set((a.versand?.empfaenger ?? []).flat());
  return Object.entries(anfrage.abbildung)
    .filter(([param, ziel]) => ziel.nach !== "datei" && !gezeigt.has(param) && args[param] !== undefined && args[param] !== null)
    .map(([param]) => `${a.parameter.properties[param]?.titel ?? param}: ${typeof args[param] === "boolean" ? (args[param] ? "ja" : "nein") : kurz(String(args[param]), 200)}`);
}

/** Rueckfrage vor einem Versand: Empfaenger, was verschickt wird, Kosten, kein Zurueck. */
function versandFrage(dienst: McpDienst, a: RestAufruf, empfaenger: string, dateien: Record<string, GeladeneDatei>, weitere: string[]): string {
  const gegenstand = a.versand?.gegenstand ?? a.titel;
  const datei = Object.values(dateien)[0];
  return [
    `${gegenstand} über ${dienst.name} verschicken?`,
    "",
    `Empfänger: ${empfaenger}`,
    `Verschickt wird: ${gegenstand}${datei ? ` „${datei.name}“ (${groesseText(datei.groesse)})` : ""}`,
    ...(weitere.length > 0 ? [`Weitere Angaben: ${weitere.join(", ")}`] : []),
    ...(a.versand?.hinweis ? [a.versand.hinweis] : []),
    "Das kann Geld kosten und lässt sich nach dem Absenden nicht zurückholen.",
  ].join("\n");
}

function schreibFrage(dienst: McpDienst, a: RestAufruf, args: Record<string, unknown>): string {
  const zeilen = Object.entries(args)
    .filter(([, v]) => v !== undefined)
    .map(([k, v]) => `${k}: ${String(v)}`)
    .join("\n");
  return `Soll ich bei ${dienst.name} „${a.titel}“ ausführen?${zeilen ? `\n\n${zeilen.slice(0, 1200)}` : ""}`;
}

/** Werkzeuge aus den freigeschalteten Aufrufen der Vorlage. */
export function baueRestWerkzeuge(u: RestWerkzeugUmfeld): WerkzeugBau[] {
  const { dienst, vorlage } = u;
  const offen = nichtFreigeschaltet(vorlage);
  const offenText = offen.length > 0 ? ` Bei ${dienst.name} noch nicht freigeschaltet (dafür gibt es noch kein Werkzeug): ${offen.map((o) => `${o.titel} (${o.grund})`).join(", ")}.` : "";
  const out: WerkzeugBau[] = [];
  for (const a of vorlage.rest?.aufrufe ?? []) {
    const anfrage = a.anfrage;
    // Nicht freigeschaltet: kein Werkzeug, also auch nicht aufrufbar.
    if (!anfrage) continue;
    const klasse = KLASSE[a.wirkung];
    const versand = a.wirkung === "versand";
    const name = werkzeugName(dienst.slug, a.name);
    const description =
      `[${dienst.name}] ${a.beschreibung}` +
      (versand
        ? " Versand: AVA fragt vor jedem Aufruf einzeln nach, eine dauerhafte Erlaubnis gibt es dafür nicht. `vorgangsSchluessel` ist Pflicht; zu demselben Schlüssel wird nie zweimal verschickt, dann kommt der bekannte Stand zurück."
        : klasse === "read"
          ? ""
          : ` Schreibendes Werkzeug des Dienstes ${dienst.name}; AVA fragt vor dem Ausführen nach.`) +
      offenText;
    const tool: Tool<Record<string, unknown>, RestWerkzeugErgebnis> = {
      name,
      summary: `${dienst.name}: ${a.titel} — ${kurz(a.beschreibung, 90)}`,
      category: `mcp:${dienst.slug}`,
      description,
      parameters: parameterSchema(a),
      parseArgs: (raw: unknown) => pruefeArgumente(a, raw),
      run: async (alleArgs, ctx) => {
        const args: Record<string, unknown> = { ...alleArgs };
        const schluessel = typeof args["vorgangsSchluessel"] === "string" ? args["vorgangsSchluessel"] : "";
        const leadId = typeof args["leadId"] === "string" ? args["leadId"] : undefined;
        const companyId = typeof args["companyId"] === "string" ? args["companyId"] : undefined;
        for (const z of VERSAND_PARAMETER) delete args[z];
        // Alles, was am eigenen Rechner scheitern kann, zuerst: Datei laden, Anfrage bauen.
        const dateien: Record<string, GeladeneDatei> = {};
        for (const [param, ziel] of Object.entries(anfrage.abbildung)) {
          if (ziel.nach !== "datei" || args[param] === undefined) continue;
          dateien[param] = await ladeDatei(String(args[param]), { quelle: u.dateiQuelle() });
        }
        const gebaut = baueAnfrage(u.basis, anfrage, args, dateien, schluessel);
        const ablehnung = (): RestWerkzeugErgebnis => userDeclined(`${dienst.name}: ${a.titel}`) as unknown as RestWerkzeugErgebnis;

        if (!versand) {
          if (klasse !== "read") {
            const wert = await ctx.ui.confirmAction(
              {
                kind: klasse,
                prompt: schreibFrage(dienst, a, args),
                confirmValue: "ja",
                options: [
                  { value: "ja", label: "Ausführen", description: `Aufruf geht an ${dienst.name}` },
                  { value: "nein", label: "Abbrechen" },
                ],
              },
              ctx.signal,
            );
            if (wert !== "ja") return ablehnung();
          }
          const r = await u.senden(gebaut, ctx.signal);
          return { dienst: dienst.name, aufruf: a.titel, status: r.status, ergebnis: ergebnisAus(anfrage, r.json) };
        }

        // ---- Versand ----
        if (!schluessel) throw new Error("vorgangsSchluessel fehlt.");
        const empfaenger = empfaengerZeile(a, args);
        if (!empfaenger) throw new Error("Der Empfänger fehlt. Ohne Empfänger kann niemand den Versand freigeben.");
        // Die Freigabe muss den ganzen Empfänger zeigen; nichts wird für die Anzeige gekürzt.
        if (empfaenger.length > 500) throw new Error("Die Angaben zum Empfänger sind zu lang für eine Freigabe. Bitte auf die Anschrift beschränken.");
        // Ohne Schutz vor doppeltem Versand gar nicht erst fragen.
        const gw = u.gateway();
        if (!gw) throw new VorgangsschutzFehler(SCHUTZ_FEHLT);
        // Klasse "destructive": keine Vollmacht-Stufe bestaetigt das von selbst, auch
        // dort nicht, wo der Aufruf ohne Werkzeugnamen laeuft (Mail-Ausloeser, Relais).
        const wert = await ctx.ui.confirmAction(
          {
            kind: "destructive",
            immerFragen: true,
            prompt: versandFrage(dienst, a, empfaenger, dateien, weitereAngaben(a, anfrage, args)),
            confirmValue: "ja",
            options: [
              { value: "ja", label: "Jetzt verschicken", description: `Geht an ${dienst.name}` },
              { value: "nein", label: "Abbrechen" },
            ],
          },
          ctx.signal,
        );
        if (wert !== "ja") return ablehnung();
        const pruefsumme = Object.values(dateien)[0]?.pruefsumme;
        const beleg = a.versand?.beleg;
        const r = await mitVorgangsschutz<{ status: number; ergebnis: Record<string, RestErgebnisWert> }>(
          gw,
          { ...(leadId ? { leadId } : {}), ...(companyId ? { companyId } : {}), kanal: a.versand?.kanal ?? "versand", schluessel },
          async (): Promise<SendeAusgang<{ status: number; ergebnis: Record<string, RestErgebnisWert> }>> => {
            let antwort: RestAntwort;
            try {
              antwort = await u.senden(gebaut, ctx.signal);
            } catch (err) {
              if (!(err instanceof RestFehler)) return { art: "ungewiss", grund: err instanceof Error ? err.message : String(err) };
              // 2xx, aber die Antwort ist nicht verwertbar: der Dienst hat angenommen.
              if (err.art === "antwort") return { art: "uebergeben", beleg: null, ergebnis: { status: err.status ?? 0, ergebnis: {} }, hinweis: `Der Dienst hat angenommen, seine Antwort war aber nicht verwertbar (${err.message})` };
              if (err.art === "ungewiss") return { art: "ungewiss", grund: err.message };
              return { art: "nicht_gesendet", grund: err.message };
            }
            let ergebnis: Record<string, RestErgebnisWert> = {};
            try {
              ergebnis = ergebnisAus(anfrage, antwort.json);
            } catch {
              ergebnis = {};
            }
            const kennung = beleg ? ergebnis[beleg] : null;
            return {
              art: "uebergeben",
              beleg: kennung === null || kennung === undefined ? null : String(kennung),
              ergebnis: { status: antwort.status, ergebnis },
              ...(beleg && (kennung === null || kennung === undefined) ? { hinweis: "Der Dienst hat angenommen, aber keine Kennung für den Vorgang genannt." } : {}),
            };
          },
          { signal: ctx.signal, ...(u.log ? { log: u.log } : {}) },
        );
        return {
          dienst: dienst.name,
          aufruf: a.titel,
          gesendet: r.gesendet,
          bereitsVorhanden: r.bereitsVorhanden,
          vorgang: r.vorgang,
          ...(r.ergebnis ? { status: r.ergebnis.status } : {}),
          ergebnis: r.ergebnis?.ergebnis ?? null,
          ...(pruefsumme ? { dateiPruefsumme: pruefsumme } : {}),
          ...(r.hinweis ? { hinweis: r.hinweis } : {}),
        };
      },
      preview: (r) => {
        if ((r as { userDeclined?: unknown }).userDeclined === true) return `${dienst.name} · ${a.titel}: abgelehnt`;
        if (r.gesendet === true) return `${r.dienst} · ${r.aufruf}: verschickt${r.vorgang?.beleg ? ` (${r.vorgang.beleg})` : ""}`;
        if (r.bereitsVorhanden) return `${r.dienst} · ${r.aufruf}: nicht erneut gesendet (${r.vorgang?.zustand ?? "bekannt"})`;
        const felder = Object.entries(r.ergebnis ?? {})
          .filter(([, v]) => v !== null)
          .slice(0, 3)
          .map(([k, v]) => `${k}: ${String(v)}`)
          .join(", ");
        return `${r.dienst} · ${r.aufruf}${felder ? `: ${kurz(felder, 120)}` : r.status ? `: Status ${r.status}` : ""}`;
      },
    };
    out.push({ tool: tool as unknown as Tool, klasse, ...(versand ? { versand: true } : {}), ...(a.rolle ? { rolle: a.rolle } : {}) });
  }
  return out;
}
