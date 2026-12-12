// Vorgangsschutz fuer alles, was nach aussen geht (docs/PLAN_KONTAKTSTRECKE.md, KS7):
// Vor dem Senden wird im Gateway ein Vorgang reserviert, danach sein Ergebnis
// festgehalten. Gibt es zu demselben Schluessel schon einen Vorgang, wird NICHT
// erneut gesendet, sondern der bekannte Stand zurueckgegeben. Ist der Ausgang
// offen (Zeitueberschreitung), bleibt der Vorgang reserviert: nie blind wiederholen.
//
// Allgemein gehalten: der Schutz weiss nichts von einem bestimmten Dienst oder
// Kanal. Ohne erreichbaren Schutz wird nicht gesendet.

import * as yup from "yup";
import type { KontaktVorgang } from "../../shared/kontaktstrecke-types";

/** Was der Schutz vom Gateway braucht (erfuellt `GatewayClient`). */
export interface VorgangGateway {
  request<T = unknown>(path: string, opts?: { method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE"; body?: unknown; signal?: AbortSignal }): Promise<T>;
}

export type VorgangZustand = KontaktVorgang["zustand"];

/** Stand eines Vorgangs, wie das Gateway ihn liefert (Lead und Firma duerfen fehlen). */
export interface VorgangStand {
  id: string;
  kanal: string;
  schluessel: string;
  zustand: VorgangZustand;
  leadId: string | null;
  companyId: string | null;
  beleg: string | null;
  fehler: string | null;
}

export interface VorgangAngaben {
  leadId?: string;
  companyId?: string;
  kanal: string;
  schluessel: string;
}

const ZUSTAENDE: readonly VorgangZustand[] = ["freigegeben", "uebergeben", "bestaetigt", "fehler"];

const vorgangForm = yup.object({
  id: yup.string().strict().min(1).required(),
  kanal: yup.string().strict().required(),
  schluessel: yup.string().strict().required(),
  zustand: yup.string().strict().oneOf([...ZUSTAENDE]).required(),
  leadId: yup.string().strict().nullable().optional(),
  companyId: yup.string().strict().nullable().optional(),
  beleg: yup.string().strict().nullable().optional(),
  fehler: yup.string().strict().nullable().optional(),
});
const reservierungForm = yup.object({ vorgang: vorgangForm.required(), neu: yup.boolean().strict().required() });

function standAus(v: yup.InferType<typeof vorgangForm>): VorgangStand {
  return { id: v.id, kanal: v.kanal, schluessel: v.schluessel, zustand: v.zustand as VorgangZustand, leadId: v.leadId ?? null, companyId: v.companyId ?? null, beleg: v.beleg ?? null, fehler: v.fehler ?? null };
}

/** Der Schutz ist nicht verfuegbar; es wurde nichts gesendet. */
export class VorgangsschutzFehler extends Error {
  constructor(message: string) {
    super(message);
    this.name = "VorgangsschutzFehler";
  }
}

/** Der Versand ist gescheitert oder sein Ausgang ist offen. */
export class VersandFehler extends Error {
  constructor(
    message: string,
    readonly art: "nicht_gesendet" | "ungewiss",
    readonly vorgangId: string,
  ) {
    super(message);
    this.name = "VersandFehler";
  }
}

export const SCHUTZ_FEHLT =
  "Nichts wurde verschickt: Der Schutz vor doppeltem Versand steht gerade nicht bereit, und ohne ihn verschickt AVA nichts. " +
  "Nicht erneut versuchen; dem Nutzer sagen, dass der Versand im Moment nicht möglich ist.";

/** Vorgang reservieren. `neu: false` = es gibt ihn schon; dann wird nicht gesendet. */
export async function vorgangReservieren(gw: VorgangGateway, a: VorgangAngaben, signal?: AbortSignal): Promise<{ vorgang: VorgangStand; neu: boolean }> {
  let roh: unknown;
  try {
    roh = await gw.request("/v1/kontaktstrecke/vorgaenge", {
      method: "POST",
      body: { ...(a.leadId ? { leadId: a.leadId } : {}), ...(a.companyId ? { companyId: a.companyId } : {}), kanal: a.kanal, schluessel: a.schluessel },
      ...(signal ? { signal } : {}),
    });
  } catch (err) {
    const m = err instanceof Error ? err.message : String(err);
    // 404 = das Gateway kennt den Vorgangsschutz (noch) nicht.
    if (/^gateway 404\b/.test(m)) throw new VorgangsschutzFehler(SCHUTZ_FEHLT);
    throw new VorgangsschutzFehler(`Nichts wurde verschickt: Der Schutz vor doppeltem Versand ist gerade nicht erreichbar (${m.replace(/\s+/g, " ").slice(0, 160)}). Ohne ihn verschickt AVA nichts.`);
  }
  let r: yup.InferType<typeof reservierungForm>;
  try {
    r = reservierungForm.validateSync(roh, { stripUnknown: true });
  } catch {
    throw new VorgangsschutzFehler("Nichts wurde verschickt: Der Schutz vor doppeltem Versand hat unerwartet geantwortet. Ohne ihn verschickt AVA nichts.");
  }
  const vorgang = standAus(r.vorgang);
  if (vorgang.schluessel !== a.schluessel || vorgang.kanal !== a.kanal) {
    throw new VorgangsschutzFehler("Nichts wurde verschickt: Der Schutz vor doppeltem Versand hat einen anderen Vorgang geliefert als angefragt.");
  }
  return { vorgang, neu: r.neu };
}

/** Ergebnis festhalten. Wirft nie; `null` = es liess sich nicht festhalten (der Vorgang bleibt reserviert). */
export async function vorgangFesthalten(gw: VorgangGateway, id: string, daten: { zustand: "uebergeben" | "bestaetigt" | "fehler"; beleg?: string; fehler?: string }): Promise<VorgangStand | null> {
  const body = { zustand: daten.zustand, ...(daten.beleg ? { beleg: daten.beleg.slice(0, 300) } : {}), ...(daten.fehler ? { fehler: daten.fehler.slice(0, 500) } : {}) };
  for (let versuch = 0; versuch < 2; versuch++) {
    try {
      const roh = await gw.request<unknown>(`/v1/kontaktstrecke/vorgaenge/${encodeURIComponent(id)}`, { method: "PATCH", body });
      const innen = roh && typeof roh === "object" && "vorgang" in roh ? (roh as { vorgang: unknown }).vorgang : roh;
      try {
        return standAus(vorgangForm.validateSync(innen, { stripUnknown: true }));
      } catch {
        // Angenommen, aber ohne lesbaren Stand: nichts weiter zu tun.
        return null;
      }
    } catch {
      if (versuch === 0) await new Promise((r) => setTimeout(r, 400));
    }
  }
  return null;
}

/** Was ein Sendeversuch ergeben hat. */
export type SendeAusgang<T> =
  /** Der Dienst hat angenommen. */
  | { art: "uebergeben"; beleg?: string | null; ergebnis: T; hinweis?: string }
  /** Sicher nicht angenommen (abgelehnt, nicht erreichbar). */
  | { art: "nicht_gesendet"; grund: string }
  /** Offen, ob der Dienst angenommen hat (Zeitueberschreitung, Abbruch unterwegs). */
  | { art: "ungewiss"; grund: string };

export interface GeschuetzterVersand<T> {
  /** true = bei diesem Aufruf an den Dienst uebergeben. */
  gesendet: boolean;
  /** true = zu diesem Schluessel gab es schon einen Vorgang; es wurde NICHT erneut gesendet. */
  bereitsVorhanden: boolean;
  vorgang: { id: string; zustand: VorgangZustand; beleg: string | null; fehler: string | null };
  ergebnis: T | null;
  hinweis?: string;
}

function hinweisZumStand(v: VorgangStand): string {
  switch (v.zustand) {
    case "uebergeben":
      return "Zu diesem Schlüssel wurde schon verschickt (an den Dienst übergeben). Es wurde nicht erneut gesendet.";
    case "bestaetigt":
      return "Zu diesem Schlüssel wurde schon verschickt und der Dienst hat es bestätigt. Es wurde nicht erneut gesendet.";
    case "fehler":
      return `Ein früherer Versuch zu diesem Schlüssel ist gescheitert${v.fehler ? ` (${v.fehler.slice(0, 200)})` : ""}. Es wurde nicht erneut gesendet; ein neuer Versand braucht eine neue Freigabe.`;
    default:
      return "Zu diesem Schlüssel läuft schon ein Versuch, oder sein Ausgang ist offen. Es wurde nicht erneut gesendet; den Stand beim Dienst prüfen.";
  }
}

/**
 * Einen Versand mit Vorgangsschutz ausfuehren. `senden` laeuft hoechstens einmal
 * und nur, wenn der Vorgang neu reserviert wurde.
 */
export async function mitVorgangsschutz<T>(
  gw: VorgangGateway | null,
  angaben: VorgangAngaben,
  senden: () => Promise<SendeAusgang<T>>,
  opts: { signal?: AbortSignal; log?: (m: string) => void } = {},
): Promise<GeschuetzterVersand<T>> {
  if (!gw) throw new VorgangsschutzFehler(SCHUTZ_FEHLT);
  const { vorgang, neu } = await vorgangReservieren(gw, angaben, opts.signal);
  const kurz = (v: VorgangStand): GeschuetzterVersand<T>["vorgang"] => ({ id: v.id, zustand: v.zustand, beleg: v.beleg, fehler: v.fehler });
  // Nur ein frisch reservierter, unberuehrter Vorgang darf senden.
  if (!neu || vorgang.zustand !== "freigegeben" || vorgang.beleg) {
    return { gesendet: false, bereitsVorhanden: true, vorgang: kurz(vorgang), ergebnis: null, hinweis: hinweisZumStand(vorgang) };
  }
  let ausgang: SendeAusgang<T>;
  try {
    ausgang = await senden();
  } catch (err) {
    // Unerwarteter Fehler unterwegs: vorsichtig als offen behandeln.
    ausgang = { art: "ungewiss", grund: err instanceof Error ? err.message : String(err) };
  }
  if (ausgang.art === "uebergeben") {
    const fest = await vorgangFesthalten(gw, vorgang.id, { zustand: "uebergeben", ...(ausgang.beleg ? { beleg: ausgang.beleg } : {}) });
    const hinweise = [ausgang.hinweis, fest ? undefined : "Der Dienst hat angenommen, aber der Stand ließ sich nicht festhalten. Der Vorgang bleibt reserviert; es wird nicht erneut gesendet."].filter(Boolean);
    return {
      gesendet: true,
      bereitsVorhanden: false,
      vorgang: fest ? kurz(fest) : { ...kurz(vorgang), beleg: ausgang.beleg ?? null },
      ergebnis: ausgang.ergebnis,
      ...(hinweise.length > 0 ? { hinweis: hinweise.join(" ") } : {}),
    };
  }
  if (ausgang.art === "nicht_gesendet") {
    await vorgangFesthalten(gw, vorgang.id, { zustand: "fehler", fehler: `nicht_gesendet: ${ausgang.grund}` });
    opts.log?.(`[vorgang] ${angaben.kanal} ${vorgang.id}: nicht gesendet`);
    throw new VersandFehler(`Nicht verschickt: ${ausgang.grund} Der Vorgang ${vorgang.id} ist als gescheitert vermerkt.`, "nicht_gesendet", vorgang.id);
  }
  // Ausgang offen: der Vorgang bleibt reserviert (freigegeben), damit niemand blind wiederholt.
  opts.log?.(`[vorgang] ${angaben.kanal} ${vorgang.id}: Ausgang offen`);
  throw new VersandFehler(
    `Ob der Versand angekommen ist, ist offen: ${ausgang.grund} AVA sendet zu diesem Schlüssel kein zweites Mal (Vorgang ${vorgang.id} bleibt reserviert). ` +
      "Nicht erneut versuchen; dem Nutzer sagen, dass er den Stand beim Dienst prüfen soll.",
    "ungewiss",
    vorgang.id,
  );
}
