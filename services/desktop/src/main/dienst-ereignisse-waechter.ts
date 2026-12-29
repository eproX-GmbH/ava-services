// Wächter für den Rückkanal fremder Dienste (docs/PLAN_CLOSE_MCP.md, C4):
// fragt alle drei Minuten neue, ungelesene Ereignisse ab. Gehoert eines zu einem Lead
// der Kontaktstrecke, schreibt es dessen Stand fort (kontaktstrecke/dienst-anbindung.ts);
// alles uebrige kommt als Benachrichtigung ("CompLeadly: Lead hat geantwortet · Max Muster, Firma").
// Markiert sie danach als gelesen; im Chat bleiben sie über dienst_ereignisse
// abrufbar.

import type { GatewayClient } from "./agent/gateway-client";
import { ereignisKurz, type Ereignis } from "./agent/tools/dienste";
import { dienstArt } from "./kontaktstrecke/dienst-anbindung";
import { notifier, windows } from "../core/platform";

const TAKT_MS = 3 * 60_000;
const ERSTER_TAKT_MS = 90_000;
/** So oft wird ein Ereignis fuer die Strecke versucht; danach kommt es als gewoehnliche Meldung, statt alle spaeteren aufzuhalten. */
const MAX_VERSUCHE = 5;

/** Lohnt ein neuer Versuch? Eine Ablehnung (4xx) oder ein Fehler im Programm aendert sich nicht von selbst. */
function voruebergehend(err: unknown): boolean {
  const m = err instanceof Error ? err.message : String(err);
  return /gateway (401|408|425|429|5\d\d)|nicht erreichbar|not signed in/i.test(m);
}

const TYP_TEXT: Record<string, string> = {
  connection_request_sent: "Kontaktanfrage gesendet",
  connection_request_accepted: "Kontaktanfrage angenommen",
  message_sent: "Nachricht gesendet",
  lead_replied: "Lead hat geantwortet",
  inmail_sent: "InMail gesendet",
  profile_visited: "Profil besucht",
  profile_viewed: "Profil angesehen",
  lead_exported: "Lead exportiert",
};

function typText(typ: string | null): string {
  if (!typ) return "Ereignis";
  const key = typ.toLowerCase().replace(/[\s.-]+/g, "_");
  return TYP_TEXT[key] ?? typ.replace(/[_.]+/g, " ");
}

export class DienstEreignisseWaechter {
  private timer: NodeJS.Timeout | null = null;
  private laeuft = false;
  private readonly versuche = new Map<string, number>();

  constructor(
    private readonly deps: {
      gateway: GatewayClient;
      signedIn: () => boolean;
      log?: (m: string) => void;
      /** Workflow-Ausloeser "dienst.ereignis" (ein Ereignis = ein Lauf). */
      workflowEreignis?: (payload: Record<string, unknown>) => void;
      /** true = einem Lead der Kontaktstrecke zugeordnet und dort festgehalten. Wirft, wenn es spaeter erneut versucht werden soll. */
      strecke?: (e: Ereignis) => Promise<boolean>;
    },
  ) {}

  start(): void {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      void this.tick();
      this.timer = setInterval(() => void this.tick(), TAKT_MS);
    }, ERSTER_TAKT_MS);
  }

  stop(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      clearInterval(this.timer);
    }
    this.timer = null;
  }

  async tick(): Promise<void> {
    if (this.laeuft || !this.deps.signedIn()) return;
    this.laeuft = true;
    try {
      const r = await this.deps.gateway.request<{ ereignisse: Ereignis[] }>(
        "/v1/dienste/ereignisse",
        { query: { ungelesen: "1", limit: "200" } },
      );
      // Aelteste zuerst, damit Folgen in der richtigen Reihenfolge laufen (angefragt, angenommen, geantwortet).
      const alle = [...(r.ereignisse ?? [])].reverse();
      const liste: Ereignis[] = [];
      const uebrig: Ereignis[] = [];
      for (const e of alle) {
        try {
          if (!(await this.deps.strecke?.(e))) uebrig.push(e);
          liste.push(e);
          this.versuche.delete(e.id);
        } catch (err) {
          const grund = err instanceof Error ? err.message : String(err);
          const n = (this.versuche.get(e.id) ?? 0) + 1;
          if (voruebergehend(err) && n < MAX_VERSUCHE) {
            // Gateway gerade gestoert: dieses und alle spaeteren bleiben ungelesen und kommen erneut.
            this.versuche.set(e.id, n);
            this.deps.log?.(`[dienst-ereignisse] ${e.id} später erneut: ${grund}`);
            break;
          }
          this.versuche.delete(e.id);
          this.deps.log?.(`[dienst-ereignisse] ${e.id} nicht in der Strecke festgehalten, nur gemeldet: ${grund}`);
          uebrig.push(e);
          liste.push(e);
        }
      }
      if (liste.length === 0) return;
      const jeDienst = new Map<string, Ereignis[]>();
      for (const e of uebrig) jeDienst.set(e.dienst, [...(jeDienst.get(e.dienst) ?? []), e]);
      for (const [dienst, es] of jeDienst) {
        // Eine Antwort ist wichtiger als „Nachricht gesendet“; sonst das neueste.
        const vorn = es.filter((e) => dienstArt(e.typ) === "antwort").at(-1) ?? es.at(-1)!;
        const k = ereignisKurz(vorn) as { name?: string; firma?: string; text?: string };
        const wer = [k.name, k.firma].filter(Boolean).join(", ");
        const text = k.text ? `„${k.text.length > 160 ? `${k.text.slice(0, 159)}…` : k.text}“` : "";
        const titel = `${dienstName(dienst)}: ${typText(vorn.typ)}${es.length > 1 ? ` (+${es.length - 1})` : ""}`;
        notifier().show({ title: titel, body: [wer, text].filter(Boolean).join(": ") || "Neues Ereignis über den Rückkanal", silent: true, onClick: () => windows().focusMain() });
      }
      if (this.deps.workflowEreignis) {
        for (const e of liste) {
          const k = ereignisKurz(e);
          try {
            this.deps.workflowEreignis({ ...k, ereignisId: e.id, ...(k.firma ? { companyName: k.firma } : {}), nutzlast: e.nutzlast });
          } catch {
            /* ein fehlerhafter Workflow haelt die uebrigen nicht auf */
          }
        }
      }
      await this.deps.gateway.request("/v1/dienste/ereignisse/gelesen", { method: "POST", body: { ids: liste.map((e) => e.id) } }).catch(() => undefined);
      this.deps.log?.(`[dienst-ereignisse] ${liste.length} Ereignisse gemeldet`);
    } catch (err) {
      this.deps.log?.(`[dienst-ereignisse] ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      this.laeuft = false;
    }
  }
}

export function dienstName(slug: string): string {
  if (slug === "compleadly") return "CompLeadly";
  if (slug === "close") return "Close";
  return slug.charAt(0).toUpperCase() + slug.slice(1);
}
