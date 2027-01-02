// linkedin_profil_aktivitaet (PM-2026-0104): einmal nachsehen, worauf EINE Person zuletzt oeffentlich
// reagiert und was sie kommentiert hat. Kein Watchlist-Eintrag, keine Meldung, nichts wird gespeichert;
// nur der Verbrauch zaehlt mit wie bei jedem Apify-Lauf.
//
// Ehrliche Grenzen, die auch im Ergebnis stehen: nur Oeffentliches, das Datum ist das des Beitrags
// (nicht der Reaktion), und die Liste ist ein Ausschnitt.

import * as yup from "yup";
import { defineTool, userDeclined } from "../define-tool";
import type { Tool } from "../types";
import type { ApifyAccess } from "../../linkedin/apify-access";
import { normalizeLinkedInProfileUrl } from "../../linkedin/watchlist/normalize";
import { APIFY_DEFAULT_ACTORS, buildApifyProvider, type ApifyActorConfig } from "../../linkedin/watchlist/providers/apify";
import type { ProfileActivityProvider, ProfileActivitySignal } from "../../linkedin/watchlist/types";

const ANZAHL_STANDARD = 10;
const ANZAHL_MAX = 50;
const LAUF_MS = 5 * 60_000;

const ARTEN = ["reaktionen", "kommentare"] as const;
type Art = (typeof ARTEN)[number];

export interface ProfilAktivitaetDeps {
  gateway: { request<T>(path: string): Promise<T> };
  getApifyAccess: () => Promise<ApifyAccess | null>;
  /** Actors aus der Watchlist-Einstellung und der gemeinsame Monatszaehler. */
  getKeyStore: () => { getConfig(): ApifyActorConfig; addMonthItems(items: number): void } | null;
  /** Nur fuer Tests. */
  anbieter?: (actors: ApifyActorConfig) => Pick<ProfileActivityProvider, "fetchActivity">;
}

const standSchema = yup.object({
  imVertrag: yup.boolean().default(false),
  limitCents: yup.number().nullable().default(null),
  uebrigCents: yup.number().nullable().default(null),
  preise: yup.array().of(yup.object({ schluessel: yup.string().required(), centsJe1000: yup.number().required(), centsJeLauf: yup.number().required() })).default([]),
});
type Stand = yup.InferType<typeof standSchema>;

const euro = (cents: number): string => (cents / 100).toLocaleString("de-DE", { style: "currency", currency: "EUR" });

/** Hoechstpreis in Cent; null, wenn die Preisliste gerade fehlt. Rechnet wie das Gateway: Eintraege plus Startpreis, falls es einen gibt. */
export function hoechstpreisCents(stand: Stand | null, arten: readonly Art[], anzahl: number): number | null {
  let summe = 0;
  for (const art of arten) {
    const p = stand?.preise.find((x) => x.schluessel === (art === "reaktionen" ? "PROFILE_REACTIONS" : "PROFILE_COMMENTS"));
    if (!p) return null;
    summe += p.centsJeLauf + Math.ceil((p.centsJe1000 * anzahl) / 1000);
  }
  return summe;
}

/**
 * Was der Abruf kostet, nachvollziehbar (PM-2026-0111): Aus "kostenEtwa: 0,29 €" wurde im Chat eine
 * Summe ohne Grundlage. Jetzt steht dabei, was sie ist, woraus sie sich ergibt und wo der
 * abgerechnete Betrag steht. null ohne Preisliste.
 */
export function kostenAngabe(stand: Stand | null, laeufe: Array<{ art: Art; eintraege: number }>): Record<string, unknown> | null {
  if (stand?.imVertrag) return { hinweis: "LinkedIn-Abrufe sind im Vertrag deiner Organisation enthalten; ein Einzelpreis fällt nicht an." };
  const teile: string[] = [];
  let summe = 0;
  for (const l of laeufe) {
    const p = stand?.preise.find((x) => x.schluessel === (l.art === "reaktionen" ? "PROFILE_REACTIONS" : "PROFILE_COMMENTS"));
    if (!p) return null;
    const cents = p.centsJeLauf + Math.ceil((p.centsJe1000 * l.eintraege) / 1000);
    summe += cents;
    teile.push(`${l.art === "reaktionen" ? "Reaktionen" : "Kommentare"}: ${p.centsJeLauf > 0 ? `${euro(p.centsJeLauf)} je Abruf + ` : ""}${l.eintraege} gelieferte Einträge zu ${euro(p.centsJe1000)} je 1.000 = ${euro(cents)}`);
  }
  return {
    geschaetzterPreis: euro(summe),
    berechnung: teile,
    hinweis: "Geschätzter Preis für dich, noch nicht der abgerechnete Betrag. Abgerechnet wird nach dem tatsächlichen Verbrauch; er steht unter Einstellungen → Plan & Abrechnung.",
  };
}

/** Fehler des Anbieters oder des Limits in Worten fuer den Nutzer. */
function fehlerText(err: unknown): string {
  const t = err instanceof Error ? err.message : String(err);
  const limit = /^LINKEDIN_LIMIT:[^:]*:\s*(.+)$/s.exec(t);
  if (limit) return limit[1]!;
  if (t.startsWith("APIFY_CREDITS")) return "Das Guthaben beim Anbieter Apify ist aufgebraucht.";
  if (t.startsWith("APIFY_FORBIDDEN")) return "Der Anbieter Apify lehnt den Abruf gerade ab (Plan oder Kontingent).";
  if (t.startsWith("APIFY_AUTH") || t.startsWith("GATEWAY_AUTH")) return "Der LinkedIn-Zugang ist gerade nicht erreichbar. Neu anmelden und noch einmal versuchen.";
  if (/abort|timeout/i.test(t)) return "Der Anbieter hat nicht rechtzeitig geantwortet.";
  return t.slice(0, 200);
}

function eintrag(s: ProfileActivitySignal, profil: string): Record<string, unknown> {
  return {
    ...(s.activityType === "comment" ? { kommentar: s.commentText ?? null } : { reaktion: s.reactionType ?? null }),
    beitragVon: s.targetAuthorName ?? "unbekannt",
    ...(s.targetAuthorProfileUrl === profil ? { eigenerBeitragDerPerson: true } : {}),
    beitrag: s.targetSnippet ?? "Text nicht verfügbar",
    url: s.targetPostUrl,
    beitragVom: s.observedAtIso ? s.observedAtIso.slice(0, 10) : (s.observedAtRaw ?? "unbekannt"),
  };
}

export function buildProfilAktivitaetTools(deps: ProfilAktivitaetDeps): Tool[] {
  const abruf = defineTool({
    name: "linkedin_profil_aktivitaet",
    summary: "Einmalig ansehen, was EINE Person auf LinkedIn zuletzt geliked und kommentiert hat (Profil-URL noetig, ohne Watchlist).",
    category: "linkedin profil reaktionen likes kommentare aktivitaet einmalig person",
    description:
      "Holt einmalig die letzten oeffentlichen Reaktionen (Likes) und Kommentare GENAU EINER Person ueber den Anbieter Apify. Die Person kommt NICHT auf die Watchlist, andere Personen " +
      "werden nicht geprueft, die Automatik bleibt, wie sie ist. Braucht die Profil-URL (linkedin.com/in/…); ist sie unbekannt, erst contact_linkedin_lookup. " +
      "Kostet je geliefertem Eintrag; die Rueckfrage mit Hoechstpreis und Limit stellt das Werkzeug selbst, also vorher nicht zusaetzlich fragen. " +
      "GRENZEN, die du VOR einer Zusage nennst: nur Oeffentliches; das Datum ist das des Beitrags, nicht der Reaktion; ein Ausschnitt ohne Gewaehr fuer Vollstaendigkeit oder Reihenfolge; " +
      "selbst verfasste Beitraege der Person liefert der Abruf nicht. " +
      "Beim Zusammenfassen Reaktionen und Kommentare GETRENNT auffuehren, je Beitrag Thema, Link und Datum; ein Like ist keine Zustimmung zu jedem Satz und kein Beleg fuer Kaufinteresse. " +
      "Kosten nur so nennen, wie sie im Ergebnis stehen: geschaetzter Preis fuer den Nutzer, nie als abgerechneten Betrag; auf Nachfrage die Berechnung aus dem Ergebnis zeigen. " +
      "Fuer dauerhaftes Beobachten: linkedin_watchlist_add.",
    parameters: {
      type: "object",
      required: ["profileUrl"],
      properties: {
        profileUrl: { type: "string", description: "LinkedIn-Profil-URL (…/in/<slug>)." },
        name: { type: "string", description: "Name der Person, fuer die Rueckfrage." },
        arten: { type: "array", items: { type: "string", enum: [...ARTEN] }, description: "Standard: beides. Nur Likes gefragt: ['reaktionen']." },
        anzahl: { type: "integer", description: `Hoechstens so viele Eintraege je Art (1-${ANZAHL_MAX}, Standard ${ANZAHL_STANDARD}).` },
      },
    },
    schema: yup
      .object({
        profileUrl: yup.string().trim().min(10).max(500).required(),
        name: yup.string().trim().max(200).optional(),
        arten: yup.array().of(yup.string().oneOf([...ARTEN]).required()).max(ARTEN.length).optional(),
        anzahl: yup.number().integer().min(1).max(ANZAHL_MAX).optional(),
      })
      .noUnknown(true),
    preview: (r) => {
      const x = r as { error?: string; reaktionen?: unknown[]; kommentare?: unknown[] };
      return x.error ?? [x.reaktionen && `${x.reaktionen.length} Reaktionen`, x.kommentare && `${x.kommentare.length} Kommentare`].filter(Boolean).join(", ");
    },
    run: async (args, c) => {
      const profil = normalizeLinkedInProfileUrl(args.profileUrl);
      if (!profil) return { error: "Das ist keine Adresse eines LinkedIn-Profils (linkedin.com/in/…). Firmenseiten und Kurzlinks gehen nicht." };
      const arten = ARTEN.filter((a) => !args.arten?.length || args.arten.includes(a));
      const anzahl = args.anzahl ?? ANZAHL_STANDARD;
      const zugang = await deps.getApifyAccess();
      const store = deps.getKeyStore();
      if (!zugang || !store) return { error: "Der LinkedIn-Zugang ist gerade nicht erreichbar. Bist du angemeldet?" };

      const stand = await deps.gateway
        .request<unknown>("/v1/usage/linkedin")
        .then((x) => standSchema.validate(x, { stripUnknown: true }))
        .catch(() => null);
      const hoechstens = hoechstpreisCents(stand, arten, anzahl);
      if (stand && !stand.imVertrag && stand.uebrigCents !== null && hoechstens !== null && stand.uebrigCents < hoechstens) {
        return { error: `Das Monatslimit der LinkedIn-Beobachtung reicht nicht: übrig sind ${euro(stand.uebrigCents)}, der Abruf kostet höchstens ${euro(hoechstens)}. Das Limit steht unter Einstellungen → Plan & Abrechnung. Es wurde nichts abgerufen.` };
      }
      const wer = args.name ? `${args.name} (${profil})` : profil;
      const was = arten.map((a) => (a === "reaktionen" ? "Reaktionen" : "Kommentare")).join(" und ");
      const wahl = await c.ui.confirmAction(
        {
          kind: "additive",
          prompt: [
            `LinkedIn-Aktivität einmalig abrufen?\n${wer}`,
            `Die letzten öffentlichen ${was}, höchstens ${anzahl}${arten.length > 1 ? " je Art" : ""}. Die Person kommt nicht auf die Watchlist.`,
            stand?.imVertrag
              ? "Kosten: im Vertrag deiner Organisation enthalten."
              : hoechstens !== null
              ? `Kosten: geschätzt höchstens ${euro(hoechstens)}, abgerechnet wird nach Verbrauch${stand?.uebrigCents != null ? `, übrig im Monatslimit sind ${euro(stand.uebrigCents)}` : ""}.`
              : "Der Abruf kostet nach Verbrauch; der genaue Preis ist gerade nicht abrufbar.",
          ].join("\n\n"),
          confirmValue: "abrufen",
          options: [
            { value: "abrufen", label: "Abrufen" },
            { value: "nein", label: "Abbrechen" },
          ],
        },
        c.signal,
      );
      if (wahl !== "abrufen") return userDeclined();

      // Je Art ein eigener Lauf: Scheitert der zweite, bleibt das (bezahlte) Ergebnis des ersten.
      const cfg = store.getConfig();
      const actors: Record<Art, string> = { reaktionen: cfg.reactionsActorId || APIFY_DEFAULT_ACTORS.reactionsActorId, kommentare: cfg.commentsActorId || APIFY_DEFAULT_ACTORS.commentsActorId };
      const bauen = deps.anbieter ?? buildApifyProvider;
      let eintraege = 0;
      const jeLauf: Array<{ art: Art; eintraege: number }> = [];
      const hinweise: string[] = [];
      const ergebnis: Partial<Record<Art, Array<Record<string, unknown>>>> = {};
      await Promise.all(
        arten.map(async (art) => {
          const titel = art === "reaktionen" ? "Reaktionen" : "Kommentare";
          try {
            const r = await bauen({ reactionsActorId: art === "reaktionen" ? actors.reaktionen : "", commentsActorId: art === "kommentare" ? actors.kommentare : "" }).fetchActivity(zugang, [profil], {
              maxItemsPerProfile: anzahl,
              signal: AbortSignal.any([c.signal, AbortSignal.timeout(LAUF_MS)]),
            });
            eintraege += r.kosteneinheiten;
            jeLauf.push({ art, eintraege: r.kosteneinheiten });
            const gesehen = new Set<string>();
            const liste = r.signals.filter((s) => {
              const k = `${s.targetPostUrl}|${s.commentText ?? ""}`;
              return !gesehen.has(k) && Boolean(gesehen.add(k));
            });
            const grund = r.fehlgeschlagen[0]?.grund ?? "";
            if (liste.length > 0) ergebnis[art] = liste.slice(0, anzahl).map((s) => eintrag(s, profil));
            else if (!grund || grund.includes("keine oeffentliche Aktivitaet")) {
              ergebnis[art] = [];
              hinweise.push(`${titel}: nichts Öffentliches gefunden. Das Profil kann privat sein, oder LinkedIn zeigt es nicht an; es heißt nicht, dass die Person nichts getan hat.`);
            } else hinweise.push(`${titel} nicht abrufbar: ${fehlerText(grund.replace(/^(reaction|comment): /, ""))}`);
          } catch (err) {
            hinweise.push(`${titel} nicht abrufbar: ${fehlerText(err)}`);
          }
        }),
      );
      if (eintraege > 0) store.addMonthItems(eintraege);
      if (arten.every((a) => !ergebnis[a])) return { error: hinweise.join(" ") };
      const kosten = kostenAngabe(stand, jeLauf);
      return {
        profil,
        ...(ergebnis.reaktionen ? { reaktionen: ergebnis.reaktionen } : {}),
        ...(ergebnis.kommentare ? { kommentare: ergebnis.kommentare } : {}),
        ...(hinweise.length > 0 ? { hinweise } : {}),
        grenzen: "Nur Öffentliches und nur ein Ausschnitt; beitragVom ist das Datum des Beitrags, nicht der Reaktion. Selbst verfasste Beiträge der Person sind nicht enthalten.",
        verbrauch: { eintraege, ...(kosten ? { kosten } : {}) },
        watchlist: "unverändert",
      };
    },
  });
  return [abruf];
}
