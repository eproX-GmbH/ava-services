// Kontaktstrecke (docs/PLAN_KONTAKTSTRECKE.md): duenner, typisierter Zugriff auf die
// Gateway-Routen /v1/kontaktstrecke/*. Stand, Protokoll und Sperren liegen im Gateway,
// damit Desktop, Server-Instanz und Web-App dasselbe sehen und die Organisation
// Dubletten erkennt.

import type { GatewayClient } from "../agent/gateway-client";
import type {
  AktivitaetMeldung,
  FaelligeStufe,
  KontaktAktivitaet,
  KontaktLead,
  KontaktSperre,
  KontaktVorgang,
  Kontaktgrundlage,
  Kontaktstrecke,
  KriteriumErgebnis,
  LeadStatus,
  SperrArt,
  SperrPruefung,
  StreckenKennzahlen,
  StreckenKriterium,
  StreckenScoring,
  StreckenOptionen, StreckenStufe, StreckenZufuhr, ZufuhrErgebnis,
  AntwortKlasse,
  Wirkung,
} from "../../shared/kontaktstrecke-types";

type LeadKurz = NonNullable<SperrPruefung["lead"]>;

export interface StreckeEingabe {
  name: string;
  beschreibung?: string | null;
  aktiv?: boolean;
  stufen: StreckenStufe[];
  kriterien?: StreckenKriterium[];
  scoring?: StreckenScoring | null;
  tagesziel?: number | null;
  arbeitstage?: number[];
  wirkungen?: Partial<Record<AntwortKlasse, Wirkung>> | null;
  abwesenheitTage?: number | null;
  /** Nicht genannt = bleibt, wie sie ist; null = entfernen. */
  zufuhr?: StreckenZufuhr | null;
  ansprechpartner?: "register" | "kontakte";
  /** Nicht genannt = bleiben, wie sie sind. */
  optionen?: StreckenOptionen;
}

export interface LeadAnlage {
  streckeId: string;
  companyId: string;
  companyName?: string;
  personId?: string;
  personName?: string;
  status?: Extract<LeadStatus, "pruefung" | "pruefliste" | "ausgeschieden" | "bereit" | "aktiv">;
  pruefung?: KriteriumErgebnis[];
  score?: number;
  kontaktgrundlage?: Record<string, Kontaktgrundlage>;
  stoppGrund?: string;
}

export interface LeadAenderung {
  status?: LeadStatus;
  pausiertBis?: string | null;
  stoppGrund?: string | null;
  zustaendig?: string;
  personId?: string | null;
  personName?: string | null;
  pruefung?: KriteriumErgebnis[] | null;
  score?: number | null;
  kontaktgrundlage?: Record<string, Kontaktgrundlage> | null;
}

export interface MeldeAntwort {
  aktivitaet: KontaktAktivitaet;
  lead: KontaktLead;
  neu: boolean;
  fortschritt: { stufe: string | null; wirkung: string | null; hinweis: string | null; gesperrt: boolean };
}

export interface LeadPruefung {
  urteil: "erfuellt" | "ausgeschieden" | "pruefliste" | "offen";
  begruendung: string;
  fehlt: string | null;
  angestossen: "register" | "gesellschafter" | null;
  verlangt: "aufbereiten" | null;
  /** Nur bei „erfuellt“: steht die Firma im Bestand des Mitglieds? null = nicht feststellbar (auch: aeltere Gegenstelle). */
  imBestand?: boolean | null;
  ruhend?: boolean;
  wartet: boolean;
  hinweis: string | null;
  score: number | null;
  scoreDetails: Array<{ id: string; name: string; gewicht: number; wert: number | null }>;
  person: { name: string; personId?: string } | null;
  lead: KontaktLead;
}

/** Fehlertext des Gateways ohne den technischen Vorspann („gateway 409: …“). */
export function gatewayText(err: unknown): string {
  const m = err instanceof Error ? err.message : String(err);
  return m.replace(/^gateway \d+:\s*/, "").replace(/\s*\[[a-z_]+\]\s*$/, "").split(" — ")[0]!.trim() || m;
}

export function istGesperrtFehler(err: unknown): boolean {
  return /gateway 409/.test(err instanceof Error ? err.message : String(err)) && /Kontaktsperre/.test(err instanceof Error ? err.message : String(err));
}

/** Zuhoerer fuer jede neu festgehaltene Aktivitaet, gleich aus welchem Weg (Chat, Oberflaeche, Mail-Verfolgung, Workflow). */
type AktivitaetZuhoerer = (r: MeldeAntwort, m: AktivitaetMeldung) => void;
const zuhoerer = new Set<AktivitaetZuhoerer>();
export function beiAktivitaet(f: AktivitaetZuhoerer): () => void {
  zuhoerer.add(f);
  return () => zuhoerer.delete(f);
}

export class StreckenClient {
  constructor(private readonly gw: GatewayClient) {}

  private get<T>(pfad: string, query?: Record<string, string | undefined>, signal?: AbortSignal): Promise<T> {
    return this.gw.request<T>(pfad, { ...(query ? { query } : {}), ...(signal ? { signal } : {}) });
  }
  private sende<T>(method: "POST" | "PUT" | "PATCH" | "DELETE", pfad: string, body?: unknown, signal?: AbortSignal): Promise<T> {
    return this.gw.request<T>(pfad, { method, ...(body !== undefined ? { body } : {}), ...(signal ? { signal } : {}) });
  }

  async strecken(signal?: AbortSignal): Promise<Kontaktstrecke[]> {
    return (await this.get<{ items: Kontaktstrecke[] }>("/v1/kontaktstrecke/strecken", undefined, signal)).items ?? [];
  }
  async strecke(id: string, signal?: AbortSignal): Promise<Kontaktstrecke | null> {
    return (await this.strecken(signal)).find((s) => s.id === id) ?? null;
  }
  speichere(id: string | null, e: StreckeEingabe, signal?: AbortSignal): Promise<Kontaktstrecke> {
    return id ? this.sende("PUT", `/v1/kontaktstrecke/strecken/${encodeURIComponent(id)}`, e, signal) : this.sende("POST", "/v1/kontaktstrecke/strecken", e, signal);
  }
  entferne(id: string, signal?: AbortSignal): Promise<{ ok: true }> {
    return this.sende("DELETE", `/v1/kontaktstrecke/strecken/${encodeURIComponent(id)}`, undefined, signal);
  }
  /** Neue Kandidaten aus der Zufuhr der Strecke aufnehmen (oder mit `vorschau` nur zeigen). */
  zufuhr(id: string, o: { limit?: number; vorschau?: boolean; neuBeginnen?: boolean } = {}, signal?: AbortSignal): Promise<ZufuhrErgebnis> {
    return this.sende("POST", `/v1/kontaktstrecke/strecken/${encodeURIComponent(id)}/zufuhr`, { ...(o.limit ? { limit: o.limit } : {}), ...(o.vorschau ? { vorschau: true } : {}), ...(o.neuBeginnen ? { neuBeginnen: true } : {}) }, signal);
  }

  tagesfreigabe(id: string, signal?: AbortSignal): Promise<{ freigegeben: number; heuteGesamt: number; vorrat: number; arbeitstag: boolean; tagesziel: number | null }> {
    return this.sende("POST", `/v1/kontaktstrecke/strecken/${encodeURIComponent(id)}/tagesfreigabe`, {}, signal);
  }

  leadAnlegen(a: LeadAnlage, signal?: AbortSignal): Promise<{ neu: boolean; lead: KontaktLead | null; vorhanden: LeadKurz | null; gesperrt: KontaktSperre[] }> {
    return this.sende("POST", "/v1/kontaktstrecke/leads", a, signal);
  }
  leads(f: { streckeId?: string; status?: LeadStatus[]; mitglied?: string; limit?: number; offset?: number } = {}, signal?: AbortSignal): Promise<{ items: KontaktLead[]; gesamt: number }> {
    return this.get("/v1/kontaktstrecke/leads", {
      streckeId: f.streckeId,
      status: f.status && f.status.length > 0 ? f.status.join(",") : undefined,
      mitglied: f.mitglied,
      limit: String(f.limit ?? 100),
      offset: f.offset ? String(f.offset) : undefined,
    }, signal);
  }
  leadZuFirma(companyId: string, signal?: AbortSignal): Promise<{ lead: KontaktLead | null; vorhanden: LeadKurz | null; aktivitaeten: KontaktAktivitaet[]; strecke: Kontaktstrecke | null }> {
    return this.get(`/v1/kontaktstrecke/leads/firma/${encodeURIComponent(companyId)}`, undefined, signal);
  }
  lead(id: string, signal?: AbortSignal): Promise<{ lead: KontaktLead; aktivitaeten: KontaktAktivitaet[]; strecke: Kontaktstrecke | null }> {
    return this.get(`/v1/kontaktstrecke/leads/${encodeURIComponent(id)}`, undefined, signal);
  }
  leadAendern(id: string, a: LeadAenderung, signal?: AbortSignal): Promise<KontaktLead> {
    return this.sende("PATCH", `/v1/kontaktstrecke/leads/${encodeURIComponent(id)}`, a, signal);
  }
  async melde(leadId: string, m: AktivitaetMeldung, signal?: AbortSignal): Promise<MeldeAntwort> {
    const r = await this.sende<MeldeAntwort>("POST", `/v1/kontaktstrecke/leads/${encodeURIComponent(leadId)}/aktivitaeten`, m, signal);
    if (r.neu) {
      for (const f of zuhoerer) {
        try {
          f(r, m);
        } catch (err) {
          console.warn("[strecke] Zuhörer gescheitert:", err instanceof Error ? err.message : err);
        }
      }
    }
    return r;
  }
  pruefeLead(leadId: string, anstossen = true, signal?: AbortSignal): Promise<LeadPruefung> {
    return this.sende("POST", `/v1/kontaktstrecke/leads/${encodeURIComponent(leadId)}/pruefen`, { anstossen }, signal);
  }
  /** Meldet zu einer Firma, wenn sie Lead des Mitglieds ist; sonst null (nichts zu tun). */
  async meldeZuFirma(companyId: string, m: AktivitaetMeldung, signal?: AbortSignal): Promise<MeldeAntwort | null> {
    const r = await this.leadZuFirma(companyId, signal);
    if (!r.lead) return null;
    return this.melde(r.lead.id, m, signal);
  }

  async faellig(f: { streckeId?: string; stufe?: string; zustand?: "vorbereiten" | "warten"; limit?: number; mitEntwurf?: boolean } = {}, signal?: AbortSignal): Promise<{ heute: string; items: FaelligeStufe[] }> {
    return this.get("/v1/kontaktstrecke/faellig", { streckeId: f.streckeId, stufe: f.stufe, zustand: f.zustand, limit: String(f.limit ?? 100), ...(f.mitEntwurf ? { mitEntwurf: "true" } : {}) }, signal);
  }

  async sperren(limit = 200, signal?: AbortSignal): Promise<KontaktSperre[]> {
    return (await this.get<{ items: KontaktSperre[] }>("/v1/kontaktstrecke/sperren", { limit: String(limit) }, signal)).items ?? [];
  }
  sperre(s: { companyId?: string; companyName?: string; personId?: string; personName?: string; email?: string; art: SperrArt; kanal?: string; bis?: string; grund?: string; quelle?: string }, signal?: AbortSignal): Promise<KontaktSperre> {
    return this.sende("POST", "/v1/kontaktstrecke/sperren", s, signal);
  }
  sperreAufheben(id: string, signal?: AbortSignal): Promise<{ ok: true }> {
    return this.sende("DELETE", `/v1/kontaktstrecke/sperren/${encodeURIComponent(id)}`, undefined, signal);
  }
  pruefe(f: { companyId?: string; personId?: string; email?: string; kanal?: string }, signal?: AbortSignal): Promise<SperrPruefung> {
    return this.sende("POST", "/v1/kontaktstrecke/sperren/pruefen", f, signal);
  }

  vorgang(v: { leadId?: string; companyId?: string; kanal: string; schluessel: string }, signal?: AbortSignal): Promise<{ vorgang: KontaktVorgang; neu: boolean }> {
    return this.sende("POST", "/v1/kontaktstrecke/vorgaenge", v, signal);
  }
  vorgangAendern(id: string, a: { zustand: "uebergeben" | "bestaetigt" | "fehler"; beleg?: string; fehler?: string }, signal?: AbortSignal): Promise<KontaktVorgang> {
    return this.sende("PATCH", `/v1/kontaktstrecke/vorgaenge/${encodeURIComponent(id)}`, a, signal);
  }

  kennzahlen(f: { von?: string; bis?: string } = {}, signal?: AbortSignal): Promise<StreckenKennzahlen & { alle: boolean }> {
    return this.get("/v1/kontaktstrecke/kennzahlen", { von: f.von, bis: f.bis }, signal);
  }
  einsicht(signal?: AbortSignal): Promise<{ items: Array<{ actorId: string; name: string | null }>; ich: boolean }> {
    return this.get("/v1/kontaktstrecke/einsicht", undefined, signal);
  }
  setzeEinsicht(actorId: string, einsicht: boolean, signal?: AbortSignal): Promise<{ ok: true }> {
    return this.sende("PUT", `/v1/kontaktstrecke/einsicht/${encodeURIComponent(actorId)}`, { einsicht }, signal);
  }
}
