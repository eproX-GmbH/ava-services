// Ereignisse fremder Dienste (docs/PLAN_CLOSE_MCP.md, C4): was ueber den
// Rueckkanal (Webhook) hereinkam, z. B. "Lead hat geantwortet" aus CompLeadly.
// Lesend; auf Wunsch als gelesen markieren. Ohne Rueckkanal holt AVA den Stand
// ueber die Werkzeuge des Dienstes (mcp_<dienst>_…).

import * as yup from "yup";
import { defineTool } from "../define-tool";
import { gemeinteDienste } from "../../../shared/dienst-vorlagen";
import type { GatewayClient } from "../gateway-client";
import type { Tool } from "../types";

export interface Ereignis {
  id: string;
  dienst: string;
  typ: string | null;
  nutzlast: unknown;
  personId?: string | null;
  companyId?: string | null;
  empfangenAt: string;
  gelesenAt: string | null;
}

type Objekt = Record<string, unknown>;
const objekt = (v: unknown): Objekt | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Objekt) : null);

/** Wo Dienste ihre Angaben ablegen: am Kontakt, auf der obersten Ebene oder eine Huelle tiefer. */
function fundorte(e: Ereignis): { kontakt: Objekt[]; ereignis: Objekt[] } {
  const n = objekt(e.nutzlast) ?? {};
  const huellen = ["metadata", "data", "payload"].map((k) => objekt(n[k])).filter((o): o is Objekt => o !== null);
  const ereignis = [n, ...huellen];
  const kontakt = ereignis.flatMap((o) => ["leadData", "lead", "contact", "profile"].map((k) => objekt(o[k]))).filter((o): o is Objekt => o !== null);
  return { kontakt, ereignis };
}

const TEXT_FELDER = ["message", "text", "messageText", "message_text", "replyText", "reply", "body", "content"];

/** Text der Nachricht oder Antwort, falls der Dienst ihn mitschickt. */
export function ereignisText(e: Ereignis): string | null {
  const { kontakt, ereignis } = fundorte(e);
  for (const o of [...ereignis, ...kontakt]) {
    for (const k of TEXT_FELDER) {
      const innen = objekt(o[k]);
      const v = innen ? TEXT_FELDER.map((t) => innen[t]).find((x) => typeof x === "string" && x.trim()) : o[k];
      if (typeof v === "string" && v.trim()) return v.trim();
    }
  }
  return null;
}

/** Kurzfassung je Ereignis fuer das Modell: Typ, Name, Firma, Position, LinkedIn-Adresse, Text, Workflow. */
export function ereignisKurz(e: Ereignis): Record<string, unknown> {
  const { kontakt, ereignis } = fundorte(e);
  const feld = (...namen: string[]): string | undefined => {
    for (const o of [...kontakt, ...ereignis]) {
      for (const k of namen) {
        const v = o[k];
        if (typeof v === "string" && v.trim()) return v.trim();
      }
    }
    return undefined;
  };
  const name = feld("name", "fullName", "full_name") ?? ([feld("firstName", "first_name"), feld("lastName", "last_name")].filter(Boolean).join(" ") || undefined);
  const firma = feld("company", "companyName", "company_name");
  const position = feld("position", "job_position", "jobTitle");
  const linkedin = feld("linkedinUrl", "linkedin_url", "linkedInUrl", "profileUrl", "profile_url", "profile_link_linkedin");
  const text = ereignisText(e);
  return {
    id: e.id,
    dienst: e.dienst,
    typ: e.typ,
    empfangen: e.empfangenAt,
    gelesen: Boolean(e.gelesenAt),
    ...(e.companyId ? { companyId: e.companyId } : {}),
    ...(e.personId ? { personId: e.personId } : {}),
    ...(name ? { name } : {}),
    ...(firma ? { firma } : {}),
    ...(position ? { position } : {}),
    ...(linkedin ? { linkedin } : {}),
    ...(feld("email") ? { email: feld("email") } : {}),
    ...(feld("workflowName") ? { workflow: feld("workflowName") } : {}),
    ...(text ? { text: text.slice(0, 600) } : {}),
  };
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

/** Ereignis eines Dienstes in Alltagssprache. */
export function typText(typ: string | null): string {
  if (!typ) return "Ereignis";
  const key = typ.toLowerCase().replace(/[\s.-]+/g, "_");
  return TYP_TEXT[key] ?? typ.replace(/[_.]+/g, " ");
}

interface VerbundenerDienst {
  id: string;
  name: string;
  slug: string;
}

interface Empfang {
  dienst: string;
  anzahl: number;
  zuletztAt: string | null;
}

/** Warum eine Abfrage leer blieb: sagen, was wirklich da ist, statt Vermutungen aufzuzaehlen. */
function warumLeer(
  empfang: Empfang[] | null,
  args: { dienst?: string; nurUngelesen?: boolean; seit?: string },
  kurznamen: string[],
  name: (slug: string) => string | undefined,
): string {
  const einrichten = "Einrichten und prüfen: dienst_rueckkanal. Den Stand liefern auch die Werkzeuge des Dienstes.";
  if (!empfang) return `Keine Ereignisse gefunden. Ob ein Rückkanal eingerichtet ist, ließ sich gerade nicht prüfen (dienste_liste). ${einrichten}`;
  const stand = (l: Empfang[]): string => l.map((e) => `${name(e.dienst) ? `${name(e.dienst)} (${e.dienst})` : `${e.dienst} (nicht mehr verbunden)`}: ${e.anzahl}${e.zuletztAt ? `, zuletzt ${e.zuletztAt}` : ""}`).join("; ");
  const gefragt = args.dienst ? empfang.filter((e) => kurznamen.includes(e.dienst)) : empfang;
  const mitEingang = gefragt.filter((e) => e.anzahl > 0);
  if (mitEingang.length > 0) {
    const filter = [args.nurUngelesen ? "nurUngelesen" : "", args.seit ? "seit" : ""].filter(Boolean).join(" und ");
    return `Mit dieser Auswahl nichts, insgesamt eingegangen sind: ${stand(mitEingang)}.${filter ? ` AVA meldet neue Ereignisse selbst und hakt sie danach ab; ohne ${filter} erneut abfragen.` : ""}`;
  }
  if (gefragt.length > 0) return `Der Rückkanal ist eingerichtet, bisher ist nichts eingegangen. ${einrichten}`;
  const andere = empfang.filter((e) => e.anzahl > 0);
  if (args.dienst && andere.length > 0) return `Für „${args.dienst}“ ist kein Rückkanal eingerichtet. Ereignisse gibt es bei: ${stand(andere)}. ${einrichten}`;
  return `${args.dienst ? `Für „${args.dienst}“` : "Es"} ist kein Rückkanal eingerichtet. ${einrichten}`;
}

export function buildDiensteTools(ctx: { gateway: GatewayClient; getDienste?: () => { liste(): VerbundenerDienst[] } | null }): Tool[] {
  const ereignisse = defineTool({
    name: "dienst_ereignisse",
    summary: "Ereignisse verbundener Dienste (Rückkanal), z. B. 'Lead hat geantwortet' aus CompLeadly; neueste zuerst",
    category: "dienste",
    description:
      "Liest Ereignisse, die verbundene Dienste über ihren Rückkanal an AVA gemeldet haben (z. B. CompLeadly: Kontaktanfrage angenommen, Lead hat geantwortet, Nachricht gesendet). " +
      "Neueste zuerst, je Ereignis Typ, Name, Firma, Position, LinkedIn-Adresse, Zeit und, falls der Dienst ihn mitschickt, der Text der Antwort; companyId/personId, wenn die LinkedIn-Adresse einer Person im Bestand zugeordnet werden konnte (dann als [Name](company:<id>) verlinken); die Rohdaten stehen in `nutzlast`. " +
      "Ist für einen Dienst kein Rückkanal eingerichtet (kommt nichts an), den Stand über die Werkzeuge des Dienstes holen (mcp_<dienst>_…). " +
      "Mit gelesenMarkieren=true gelten die gelieferten Ereignisse danach als erledigt.",
    parameters: {
      type: "object",
      properties: {
        dienst: { type: "string", description: "Nur dieser Dienst (Name oder Kurzname, siehe dienste_liste)" },
        seit: { type: "string", description: "Nur Ereignisse nach diesem Zeitpunkt (ISO-8601)" },
        nurUngelesen: { type: "boolean", description: "Nur noch nicht als gelesen markierte Ereignisse" },
        limit: { type: "integer", description: "Anzahl, Standard 20, höchstens 200" },
        gelesenMarkieren: { type: "boolean", description: "Gelieferte Ereignisse als gelesen markieren" },
        mitRohdaten: { type: "boolean", description: "Rohdaten (nutzlast) mitliefern; Standard nein" },
      },
    },
    schema: yup.object({
      dienst: yup.string().trim().max(60).optional(),
      seit: yup.string().trim().optional(),
      nurUngelesen: yup.boolean().optional(),
      limit: yup.number().integer().min(1).max(200).optional(),
      gelesenMarkieren: yup.boolean().optional(),
      mitRohdaten: yup.boolean().optional(),
    }),
    run: async (args, c) => {
      const verbunden = ctx.getDienste?.()?.liste() ?? [];
      const nameVon = (slug: string): string | undefined => verbunden.find((d) => d.slug === slug)?.name;
      // Abgelegt wird unter dem Kurznamen; gefragt wird oft mit dem Namen oder dem Kurznamen eines
      // frueheren Eintrags. Die Angabe selbst zaehlt immer mit: Ereignisse entfernter Dienste bleiben lesbar.
      const kurznamen = args.dienst ? [...new Set([...gemeinteDienste(verbunden, args.dienst).map((d) => d.slug), args.dienst.toLowerCase()])] : [];
      const limit = args.limit ?? 20;
      const hole = async (dienst?: string): Promise<Ereignis[]> =>
        (await ctx.gateway.request<{ ereignisse?: Ereignis[] }>("/v1/dienste/ereignisse", {
          query: {
            ...(dienst ? { dienst } : {}),
            ...(args.seit ? { seit: new Date(args.seit).toISOString() } : {}),
            ...(args.nurUngelesen ? { ungelesen: "1" } : {}),
            limit: String(limit),
          },
          signal: c.signal,
        })).ereignisse ?? [];
      const liste = args.dienst
        ? (await Promise.all(kurznamen.map((k) => hole(k)))).flat().sort((a, b) => b.empfangenAt.localeCompare(a.empfangenAt)).slice(0, limit)
        : await hole();
      if (args.gelesenMarkieren && liste.length > 0) {
        await ctx.gateway.request("/v1/dienste/ereignisse/gelesen", { method: "POST", body: { ids: liste.map((e) => e.id) }, signal: c.signal }).catch(() => undefined);
      }
      return {
        anzahl: liste.length,
        ereignisse: liste.map((e) => ({ ...ereignisKurz(e), ...(nameVon(e.dienst) ? { dienstName: nameVon(e.dienst) } : {}), ...(args.mitRohdaten ? { nutzlast: e.nutzlast } : {}) })),
        ...(liste.length === 0
          ? { hinweis: warumLeer(await ctx.gateway.request<{ empfaenger?: Empfang[] }>("/v1/dienste/webhooks", { signal: c.signal }).then((r) => r.empfaenger ?? [], () => null), args, kurznamen, nameVon) }
          : {}),
      };
    },
    preview: (r) => `${r.anzahl} Ereignisse`,
  });
  return [ereignisse];
}
