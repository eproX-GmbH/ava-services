import {
  InsolvenzBadge,
  LandBadge,
  RegisterStatusBadge,
  registerKennung,
  registerZeile,
} from "../components/RegisterStatusBadge";
import { InsolvenzAbschnitt } from "../components/InsolvenzAbschnitt";
import { VerflechtungenTab } from "../components/VerflechtungenTab";
import { KundenTab, type Kunde } from "../components/KundenTab";
import { ZeitachseTab } from "../components/ZeitachseTab";
import { useEffect, useMemo, useRef, useState } from "react";
import type { JSX } from "react";
import { useFeature } from "../store/policy";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useParams } from "react-router-dom";
import { useFirmenZustand, firmaAktivieren } from "../api/firmen-zustand";
import { AktivierenDialog, type AktivierenAnfrage } from "../components/AktivierenDialog";
import { getGatewayUrl } from "../store/config";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { gatewayFetch, GatewayError } from "../api/gateway";
import {
  fmtMoney,
  fmtShareCapital,
  fmtDate,
  fmtDateRange,
  numVal,
  telHref,
  mailHref,
  mapsHref,
  mapsEmbedUrl,
  looksLikeEmail,
  // v0.1.331 — NACE-Parser für die Branchen-Anzeige unter Stammkapital.
  // Imported separately because import-list lives in lib/format.
  looksLikePhone,
} from "../lib/format";
import { parseNaceFromProfile } from "../../../shared/nace-divisions";
import { ExternalLink } from "../components/ExternalLink";
import { FirmenLogo, LogoZeile, logoFuerFlaeche, type FirmenLogos } from "../components/FirmenLogo";

/** Logo im Kopf der Firmenansicht: so hoch wie Name und Registerzeile zusammen. */
const KOPF_LOGO = 40;
import { RechercheBereich } from "../components/RechercheLauf";
import { CompanyCrmPanel } from "../components/CompanyCrmPanel";
import { quellenDerFakten, quellenMitBelegen } from "./kontakt-quellen";
import { sortiereNachRang, rangFuerTitel, RANG_TITEL } from "./kontakt-rang";
import { bewerte } from "./kontakt-suche";
import { FirmaUebernehmen, useIstUebernommen } from "./firma-uebernehmen";
import { Waermeanzeige, ThemaHinweis } from "./waermeanzeige";
import { BuyingCenterKarte } from "../components/BuyingCenterKarte";
import { gewichtFuer } from "./relevanz-gewicht";
import {
  EyeIcon,
  GlobeIcon,
  LinkedInIcon,
  MailIcon,
  CopyIcon,
  HomeIcon,
  DotIcon,
  PhoneIcon,
  XingIcon,
  XIcon,
} from "../components/icons";
import { landAusCompanyId, type RegisterLand } from "../../../shared/register-land";
import { adressZeilen, kartenSuche } from "../../../shared/adresse";

// W8–W13 — single company drill-down, ported from the legacy ava-v2 web app.
//
// The legacy page was a 1000-line shadcn/recharts UI; here we keep the
// structure (hero block, deep-research strip, six tabs: Overview, Financials,
// Management, Contacts, Insights, Jobs) but render it with the Desktop-App's
// plain CSS classes. The point of this page is to surface the data — KPIs,
// stateOfAffairs, fact-rows — not to re-implement the design system.
//
// Notes on data shape:
//   - Volume fields (salesVolume / revenueVolume / totalAssetsVolume) come
//     from upstream as `{value, currency}` value-objects. We tolerate a bare
//     number too (older rows / future flattening) via numVal().
//   - stateOfAffairs is a `{topic, isRelevant, bullets, guidance,
//     risksOpportunities, kpis}` aggregate.
//   - companyFacts / companyObservations / companySignals are `Fact[]`
//     arrays. Renderer groups by entityType + field.
//
// Per-tab queries lazy-load on tab activation (the upstreams are independent
// and pre-fetching all six on every page view would be wasteful).

type TabKey =
  | "overview"
  | "zeitachse"
  | "financials"
  | "management"
  | "contacts"
  | "insights"
  | "jobs"
  | "expansion"
  | "verflechtungen"
  | "buyingcenter"
  | "kunden"
  | "fokus";

const TABS: Array<{ key: TabKey; label: string; workflow: string }> = [
  { key: "overview", label: "Übersicht", workflow: "W8/W10" },
  { key: "zeitachse", label: "Zeitachse", workflow: "H3" },
  { key: "financials", label: "Finanzen", workflow: "W11" },
  { key: "management", label: "Geschäftsführung", workflow: "W13" },
  { key: "contacts", label: "Kontakte", workflow: "W12" },
  { key: "insights", label: "Erkenntnisse", workflow: "W11" },
  { key: "jobs", label: "Stellenanzeigen", workflow: "W10" },
  { key: "expansion", label: "Expansion & Ausschreibungen", workflow: "W10" },
  { key: "verflechtungen", label: "Verflechtungen", workflow: "V6" },
  { key: "buyingcenter", label: "Buying Center", workflow: "BC2" },
  { key: "kunden", label: "Referenzen & Partner", workflow: "K3" },
  { key: "fokus", label: "Mein Fokus", workflow: "T4" },
];

// ---- Shared hooks ----------------------------------------------------------

function useTabQuery<T>(key: string, id: string, path: string, enabled = true) {
  return useQuery<T>({
    queryKey: ["company", id, key],
    queryFn: () => gatewayFetch<T>(path),
    enabled,
    retry: (count, err) => {
      // Don't hammer 404s — those mean "no data yet", not a transient failure.
      if (err instanceof GatewayError && err.status === 404) return false;
      return count < 1;
    },
  });
}

// Helpers — see `lib/format.ts` for the centralised formatters.

// Numeric formatter for plain integer-style values (employee counts,
// review counts) — money / dates / contacts go through `lib/format`.
const numFmt = new Intl.NumberFormat("de-DE");

// ---- Types — kept loose since gateway passes upstream JSON through ---------

interface CompanyProfile {
  id?: string;
  profile?: string | null;
  url?: string | null;
  businessPurpose?: string | null;
  keywords?: string[];
  /** Onboarding O10: Kurzprofil aus dem Firmen-Radar, solange die Verarbeitung fehlt. */
  ersatz?: "radar";
}

interface ManagingDirector {
  id?: string;
  firstName?: string;
  lastName?: string;
  birthDay?: string | null;
  city?: string | null;
}

interface StructuredContent {
  companyId?: string;
  name?: string | null;
  corporatePurpose?: string | null;
  shareCapital?: string | null;
  legalForm?: string | null;
  street?: string | null;
  houseNumber?: string | null;
  zipCode?: string | null;
  city?: string | null;
  foundingYear?: string | number | null;
  managingDirectors?: ManagingDirector[];
}

interface CompanySerp {
  url?: string | null;
  category?: string | null;
  phone?: string | null;
  /** Adresse aus der Websuche (Fallback fuer den Standort). */
  address?: string | null;
  rating?: number | string | null;
  reviewCount?: number | null;
}
interface WebsiteCore {
  url?: string | null;
  siteName?: string | null;
  socialLinks?: Array<{ platform: string; url: string }>;
}

// v0.1.358 — Anzeige-Labels für Social-Media-Plattformen (Chips).
const SOCIAL_LABEL: Record<string, string> = {
  linkedin: "LinkedIn",
  xing: "XING",
  instagram: "Instagram",
  facebook: "Facebook",
  twitter: "X / Twitter",
  youtube: "YouTube",
  tiktok: "TikTok",
};
interface DeepResearch {
  type?: string;
  title?: string;
  company?: string | null;
  country?: string | null;
  date?: string | null;
  url?: string | null;
  citations?: string[];
  [k: string]: unknown;
}
interface JobPosting {
  title?: string;
  location?: string | null;
  workingModel?: string | null;
  releaseDate?: string | null;
  sourceUrl?: string | null;
  description?: string | null;
  requirements?: string[];
  technologies?: string[];
  benefits?: string[];
  [k: string]: unknown;
}
interface FokusBefund {
  schluessel: string;
  name: string;
  status: "gefunden" | "nicht_gefunden" | "unklar";
  zitat: string | null;
  quelleUrl: string | null;
  ueberschrift: string | null;
  begruendung: string | null;
  erstgesehenAt: string | null;
  updatedAt: string;
}
interface Website {
  website?: WebsiteCore | null;
  /** Firmenlogos (docs/PLAN_FIRMENLOGOS.md): Zeichen und Wortmarke, Bild ueber ava-logo://<sha256>. */
  logos?: FirmenLogos;
  /** Fokus-Themen (docs/PLAN_THEMEN.md): Befund je Thema. */
  themen?: FokusBefund[];
  companySerp?: CompanySerp | null;
  deepResearches?: DeepResearch[];
  jobPostings?: JobPosting[];
  /** Karriereseite: Leistungen für Beschäftigte (z. B. betriebliche Altersvorsorge). */
  karriere?: { benefits: string[]; quelleUrl: string | null; auszug: string | null; updatedAt: string } | null;
}

interface KpiItem {
  name: string;
  value: string;
  period?: string | null;
  // v0.1.197 — LLM-assigned Bilanz-Kategorie. NULL on rows extracted
  // before the categoriser shipped; the renderer's legacy
  // name-heuristic kicks in as a back-compat fallback for those.
  category?: string | null;
}
interface StateOfAffairs {
  topic?: string | null;
  isRelevant?: boolean | null;
  bullets?: string[];
  guidance?: string[];
  risksOpportunities?: string[];
  kpis?: KpiItem[];
}
interface Publication {
  name?: string | null;
  year?: number | null;
  begin?: string | null;
  end?: string | null;
  salesVolume?:
    | { value?: number | null; currency?: string | null }
    | number
    | null;
  revenueVolume?:
    | { value?: number | null; currency?: string | null }
    | number
    | null;
  totalAssetsVolume?:
    | { value?: number | null; currency?: string | null }
    | number
    | null;
  stateOfAffairs?: StateOfAffairs | null;
  employeeCount?: number | null;
  /** K1: einzel | konzern. Bei konzern sind die Kennzahlen Angaben zur
   *  Muttergesellschaft (nie konsolidierte Summen). */
  art?: "einzel" | "konzern" | null;
}

/** K1 (docs/PLAN_KONZERNABSCHLUSS.md): Kennzeichnung eines Konzernabschlusses. */
function KonzernBadge({ pub, kurz }: { pub?: Publication | null; kurz?: boolean }) {
  if (pub?.art !== "konzern") return null;
  return (
    <span
      className="pill pill--paused"
      title="Konzernabschluss. Die hier gezeigten Kennzahlen sind die Angaben zur Muttergesellschaft selbst (z. B. Einzelergebnisse, Mitarbeiter am Stammsitz), nicht die konsolidierten Konzernsummen. Konzernzahlen stehen im Lagebericht-Auszug mit dem Vorsatz „Konzern:“."
    >
      {kurz ? "Konzern" : "Konzernabschluss · Kennzahlen der Muttergesellschaft"}
    </span>
  );
}

interface Fact {
  id?: string;
  entityType?: "COMPANY" | "PERSON" | string;
  entityId?: string;
  /** Firma, bei der der Fakt beobachtet wurde. Die Route liefert fuer
   *  Personen auch Fakten anderer Firmen mit (Name, Profil-URL). */
  companyId?: string;
  field?: string;
  value?: string;
  normalized?: string;
  confidence?: number;
  status?: "ACTIVE" | "INACTIVE" | string;
  lastSeen?: string;
  /** 2026-10-12: Firmenbezug im Schluessel (Kontakt-/Rollenfakten je Firma, "" = firmenuebergreifend). */
  scopeCompanyId?: string;
  deactivatedAt?: string | null;
  /** ersetzt | bounce | ttl | fremde-domain | zusammengefuehrt */
  deactivatedReason?: string | null;
  /** Quelle der letzten Beobachtung (z. B. pattern:smtp), vom Gateway mitgeliefert. */
  lastSource?: string | null;
  [k: string]: unknown;
}
/**
 * 2026-10-05 — Rollenfakten gehoeren zur Firma. Die Kontakte-Route liefert
 * fuer jede Person ALLE ihre Fakten (auch die bei anderen Firmen), damit
 * Name und Profil-URL da sind, wenn die Person hier spaeter dazukam. Position,
 * Abteilung und Beginn duerfen aber nur von DIESER Firma stammen: Sonst
 * stand bei Joyce (AI Solutions Engineer bei Strategic IT) die Position
 * „Founder & Managing Director“ ihrer eigenen Firma QUIKK. Identitaets-
 * fakten (Name, LinkedIn, XING) bleiben firmenuebergreifend; E-Mail und
 * Telefon gelten seit 2026-10-12 ebenfalls je Firma (Fact.scopeCompanyId),
 * das Gateway liefert von anderen Firmen nur Adressen passender Domain.
 */
const ROLLENFELDER = new Set(["jobTitle", "department", "employmentSince", "seniority"]);
function nurRollenDieserFirma(facts: Fact[], companyId: string | undefined): Fact[] {
  if (!companyId) return facts;
  return facts.filter(
    (f) => !ROLLENFELDER.has(f.field ?? "") || !f.companyId || f.companyId === companyId
  );
}

/** v0.1.508 — Beobachtung hinter einem Fakt. Der Persist-Weg schreibt
 *  zu jedem Fakt die Belegseite mit (`evidenceUrl`); die Route liefert
 *  die Beobachtungen ohnehin schon mit, sie wurden nur nie angezeigt. */
interface Observation {
  id?: string;
  evidenceUrl?: string | null;
  source?: string | null;
  [k: string]: unknown;
}
interface CompanyContact {
  id?: string;
  companyName?: string | null;
  websiteUrl?: string | null;
  companyFacts?: Fact[];
  companyObservations?: Observation[];
  /** C1 — „Informiert am" (Art. 14) je Person fuer meinen Tenant. */
  personNotices?: Array<{
    personId: string;
    informedAt: string;
    channel: string | null;
  }>;
  /** PM-2026-0063 — Leads der Organisation, deren LinkedIn-Profil zu einem Kontakt gehört. */
  personLeads?: PersonLead[];
}
export interface PersonLead {
  personId: string;
  leadId: string;
  aktivitaet: string;
  postUrl: string | null;
  postTitel: string | null;
  kommentar: string | null;
  status: string;
  createdAt: string;
}

/** Ein Satz zur Herkunft aus einem LinkedIn-Lead (für die Marke am Kontakt). */
export function leadHinweis(l: Pick<PersonLead, "aktivitaet" | "postTitel" | "kommentar" | "createdAt">): string {
  const tag = new Date(l.createdAt);
  const datum = Number.isFinite(tag.getTime()) ? ` am ${tag.toLocaleDateString("de-DE")}` : "";
  const was = l.aktivitaet === "comment" ? "kommentiert" : "darauf reagiert";
  const post = l.postTitel ? `den beobachteten LinkedIn-Post „${l.postTitel.slice(0, 120)}“` : "einen beobachteten LinkedIn-Post";
  return `Hat${datum} ${post} ${was}${l.aktivitaet === "comment" && l.kommentar ? `: „${l.kommentar.slice(0, 200)}“` : ""}.`;
}

/** Fakt-Id → Belegseite. `lastObsId` zeigt auf die Beobachtung, die den
 *  Fakt zuletzt bestaetigt hat. */
/** M4 — Beobachtungs-Id → Quelle (z. B. "pattern:smtp" = abgeleitet + verifiziert). */
function quellenKarte(obs: Observation[] | undefined): Map<string, string> {
  const map = new Map<string, string>();
  for (const o of obs ?? [])
    if (typeof o.id === "string" && typeof o.source === "string")
      map.set(o.id, o.source);
  return map;
}

/** Beobachtungs-Id → Herkunftstext (fuer den Tooltip abgeleiteter Adressen). */
function herkunftKarte(obs: Observation[] | undefined): Map<string, string> {
  const map = new Map<string, string>();
  for (const o of obs ?? [])
    if (
      typeof o.id === "string" &&
      typeof o.evidence === "string" &&
      o.evidence
    )
      map.set(o.id, o.evidence);
  return map;
}

function AbgeleitetBadge({
  quellen,
  obsId,
  evidence,
}: {
  quellen?: Map<string, string>;
  obsId: string | null;
  evidence?: string | null;
}) {
  const src = obsId ? quellen?.get(obsId) : undefined;
  if (!src || !(src.startsWith("pattern:") || src.startsWith("zuordnung:"))) return null;
  // Vorgabe des Operators (2026-10-12): auf der Karte nur das gruene Badge fuer
  // verifizierte Adressen. Ob abgeleitet, zugeordnet, ungeprueft oder abgelehnt
  // steht im Tooltip der Zuverlaessigkeit und im Herkunftsnachweis, nicht in der
  // Zeile — die war damit ueberladen.
  const art = src.split(":")[1] ?? "";
  if (art !== "smtp" && art !== "reply") return null;
  const m = evidence?.match(/(?:geprueft|eingegangen) am (\d{4})-(\d{2})-(\d{2})/);
  const datum = m ? ` Geprüft am ${m[3]}.${m[2]}.${m[1]}.` : "";
  return (
    <span
      className="pill pill--active"
      title={
        art === "reply"
          ? `Bestätigt durch eine eingegangene Antwort.${datum}`
          : `Per Mail-Server-Anfrage auf Existenz geprüft, ohne eine E-Mail zu senden.${datum}`
      }
    >
      verifiziert
    </span>
  );
}

/** Reine Annahme ohne Pruefung (2026-10-21): die naechstverbreiteten Schreibweisen
 *  stehen im Herkunftstext; auf der Karte als Hinweis, damit z. B. jrafflenbeul@
 *  neben joyce.rafflenbeul@ sichtbar ist. */
function MoeglicheSchreibweisen({ evidence }: { evidence?: string | null }) {
  const m = evidence?.match(/Weitere moegliche Schreibweisen: ([^.]+?)\.?(?:\s|$)/);
  if (!m?.[1]) return null;
  const liste = m[1].split(",").map((x) => x.trim()).filter(Boolean);
  if (liste.length === 0) return null;
  return (
    <span className="muted small" title="Die Adresse ist ungeprüft nach dem häufigsten Format gebildet. Diese Schreibweisen sind ebenfalls üblich.">
      oder {liste.join(", ")}
    </span>
  );
}

function belegKarte(obs: Observation[] | undefined): Map<string, string> {
  const map = new Map<string, string>();
  for (const o of obs ?? []) {
    const id = typeof o.id === "string" ? o.id : null;
    const url = typeof o.evidenceUrl === "string" ? o.evidenceUrl : null;
    if (id && url && /^https?:\/\//i.test(url)) map.set(id, url);
  }
  return map;
}

/** Kompakter "Quelle"-Link neben einem Fakt. Oeffnet die Seite, auf der
 *  der Wert gefunden wurde. */
function QuellenLink({ url }: { url: string }) {
  let label = "Quelle";
  try {
    const u = new URL(url);
    const pfad = u.pathname.replace(/\/$/, "");
    label =
      pfad && pfad !== ""
        ? `Quelle: ${pfad.slice(0, 28)}`
        : `Quelle: ${u.hostname}`;
  } catch {
    /* Fallback bleibt "Quelle" */
  }
  return (
    <ExternalLink href={url} className="fact-source" title={url}>
      {label}
    </ExternalLink>
  );
}

// v0.1.65 — per-stage LLM provenance.
//
// `llmTier` (1..4 → C/B/A/S, see /MODEL_TIERS.md) is the reliability
// bucket the persist-bus uses for write/skip decisions. `llmModel` is
// the exact model id ("gpt-4o", "qwen2.5:7b", …) — the audit trail.
// Both null on non-LLM stages (structured-content, company-publication)
// and on rows written before the column landed.
interface StageState {
  updatedAt: string | null;
  llmTier: number | null;
  llmModel: string | null;
}
interface CompanyStateResponse {
  companyId: string;
  stages: Record<string, StageState>;
}

// ---- Page ------------------------------------------------------------------

export function CompanyDetail() {
  const { id } = useParams<{ id: string }>();
  const [tab, setTab] = useState<TabKey>("overview");
  // O3/v0.1.561 — Kontakte per Organisationsvorgabe abgeschaltet: Tab weg.
  const kontakteErlaubt = useFeature("kontakte");
  const verflechtungenErlaubt = useFeature("verflechtungen");
  // BC6 — Buying Center per Organisationsvorgabe abgeschaltet: kein Reiter, keine Abfrage.
  const buyingcenterErlaubt = useFeature("buyingcenter");

  // Phase 8.r4 — interest signal. Pinging on every CompanyDetail mount
  // tells the freshness scheduler the user is paying attention to this
  // company; its stale cells get a 0–1 boost in the score formula so
  // they sort to the top of the next refresh tick. Fire-and-forget;
  // a failure here shouldn't block the page render.
  useEffect(() => {
    if (!id) return;
    void window.api.interest.record(id);
  }, [id]);
  // P10 — ruhende Firma: nur der Steckbrief (Grunddaten), kein Reiter mit Ergebnissen.
  const zustandAbfrage = useFirmenZustand(id, true);
  const zustand = zustandAbfrage.data?.zustaende[0];
  const ruhend = zustandAbfrage.data?.aktivModell === true && zustand?.zustand === "ruhend";
  // Die Reiterleiste scrollt bei schmalem Fenster waagerecht (kein Umbruch).
  // Ein Mausrad liefert nur senkrechte Bewegung; ueber der Leiste wird sie
  // in waagerechtes Scrollen umgesetzt, damit auch Maus-Nutzer an die
  // hinteren Reiter kommen. Natives Listener-Registrieren, weil Reacts
  // onWheel passiv ist und preventDefault dort nichts bewirkt.
  const reiterLeisteRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const el = reiterLeisteRef.current;
    if (!el) return;
    const aufRad = (e: WheelEvent) => {
      if (el.scrollWidth <= el.clientWidth) return;
      if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
      el.scrollLeft += e.deltaY;
      e.preventDefault();
    };
    el.addEventListener("wheel", aufRad, { passive: false });
    return () => el.removeEventListener("wheel", aufRad);
  }, [ruhend]);
  // Ergebnisse (Profil, Website, Kontakte, Abschluesse) erst laden, wenn klar ist, dass die Firma aktiv ist.
  const datenErlaubt = zustandAbfrage.isError || (zustandAbfrage.isSuccess && !ruhend);
  const [aktivierenAnfrage, setAktivierenAnfrage] = useState<AktivierenAnfrage | null>(null);
  const [aktivierenLaeuft, setAktivierenLaeuft] = useState(false);
  const [aktivierenMeldung, setAktivierenMeldung] = useState<string | null>(null);
  const qcZustand = useQueryClient();
  const jetztAktivieren = async () => {
    if (!id) return;
    setAktivierenLaeuft(true);
    try {
      const r = await firmaAktivieren(id, { quelle: "firmenansicht" });
      if (!r.ok) setAktivierenAnfrage({ companyId: id, name: summary.data?.name ?? id, ablehnung: r.ablehnung });
      else setAktivierenMeldung(r.ruhend.includes(id) ? "Passt gerade nicht ins Kontingent, bleibt ruhend." : "Aktiviert, die Verarbeitung läuft.");
      void qcZustand.invalidateQueries({ queryKey: ["firmen-zustand"] });
      void qcZustand.invalidateQueries({ queryKey: ["companies-matrix"] });
    } finally {
      setAktivierenLaeuft(false);
    }
  };

  // Hero data — always fetch profile + structured-content + website so the
  // hero (name/keywords/KPI tiles) has something even before the user clicks
  // around. These are the same calls the legacy page eager-loaded.
  const summary = useQuery({
    queryKey: ["company", id],
    queryFn: () =>
      gatewayFetch<{
        id: string;
        name?: string;
        city?: string;
        registerStatus?: string | null;
        closedAt?: string | null;
        formerCourt?: string | null;
        insolvencyStatus?: string | null;
        insolvencyAt?: string | null;
        location?: string | null;
        country?: string | null;
        registerType?: string | null;
        registerNumber?: string | null;
        districtCourt?: string | null;
        legalForm?: string | null;
        uid?: string | null;
      }>(`/v1/companies/${id}`),
    enabled: !!id,
  });
  // Finanzen kommen aus dem Bundesanzeiger; fuer oesterreichische und Schweizer Firmen gibt es
  // diese Quelle nicht (Schweizer Abschluesse sind nicht oeffentlich).
  // Norwegen: Abschluesse liegen offen im Regnskapsregisteret, sind aber noch nicht angebunden.
  const istAt = summary.data?.country === "AT" || summary.data?.country === "CH" || summary.data?.country === "NO" || summary.data?.country === "FI";
  // Verflechtungen (Gesellschafterlisten) gibt es nur fuer deutsche Registerfirmen und nur mit Org-Feature.
  const istDeRegister = /^[A-Z0-9]+_HR[AB]_/.test(id ?? "");
  const verflechtungenSichtbar = verflechtungenErlaubt && istDeRegister;
  const profile = useTabQuery<CompanyProfile>(
    "profile",
    id!,
    `/v1/companies/${id}/profile?ersatz=radar`,
    !!id && datenErlaubt
  );
  const structured = useTabQuery<StructuredContent>(
    "structured",
    id!,
    `/v1/companies/${id}/structured-content`,
    !!id && datenErlaubt
  );
  const website = useTabQuery<Website>(
    "website",
    id!,
    `/v1/companies/${id}/website`,
    !!id && datenErlaubt
  );
  // Fokus-Themen des Nutzers (lokal), damit der Reiter auch vor der ersten Pruefung erscheint.
  const fokusThemen = useQuery({ queryKey: ["themen", "liste"], queryFn: () => window.api.themen.list(), staleTime: 60_000 });
  // Standort-Fallback aus den Kontaktdaten (Adress-Fakt), wenn das Register nichts liefert.
  const contactFallback = useTabQuery<CompanyContact>(
    "contacts",
    id!,
    `/v1/companies/${id}/contacts`,
    !!id && datenErlaubt && kontakteErlaubt
  );
  // Kunden/Referenzen (docs/PLAN_KUNDEN.md): eigene Route, Abgleich gegen
  // die Stammdaten passiert beim Lesen im Gateway.
  const kunden = useTabQuery<{ items: Kunde[] }>(
    "kunden",
    id!,
    `/v1/companies/${id}/kunden`,
    Boolean(id),
  );
  const publications = useTabQuery<{ items: Publication[] }>(
    "publications",
    id!,
    `/v1/companies/${id}/publications`,
    !!id && datenErlaubt
  );
  // v0.1.65 — per-stage LLM provenance for the "Datenqualität" banner
  // and per-cell tooltips. One row per stage in ContentFreshness;
  // tier (1..4 / null) + exact model id (gpt-4o, qwen2.5:7b, …) + freshness.
  const stageState = useTabQuery<CompanyStateResponse>(
    "state",
    id!,
    `/v1/companies/${id}/state`,
    !!id && datenErlaubt
  );

  // Buying Center (docs/PLAN_BUYING_CENTER.md): Der Reiter erscheint NUR,
  // wenn der Nutzer selbst eines zu dieser Firma hat. Die der Kollegen
  // gehoeren nicht hierher — sie gehoeren ihm auch nicht.
  const eigenesBc = useQuery({
    queryKey: ["buying-center", "firma", id],
    queryFn: () => gatewayFetch<{ items: Array<{ id: string; status: string }> }>(`/v1/buying-center?companyId=${encodeURIComponent(id!)}&status=aktiv`),
    enabled: Boolean(id) && buyingcenterErlaubt,
    staleTime: 30_000,
  });
  const eigenesBcId = eigenesBc.data?.items[0]?.id ?? null;

  // Ein Reiter ohne Inhalt ist eine Einladung ins Leere: Man klickt ihn an
  // und bekommt "Keine Angaben". Deshalb erscheinen nur Reiter, hinter denen
  // wirklich etwas steht.
  //
  // Dafuer muessen die Daten ALLER Reiter schon beim Oeffnen vorliegen —
  // das tun sie: Die Abfragen oben laufen samt und sonders im Elternteil,
  // und die Unter-Reiter greifen ueber denselben Abfrageschluessel auf den
  // Zwischenspeicher zu, ohne ein zweites Mal zu holen.
  const hatDaten: Record<TabKey, boolean> = {
    // Die Uebersicht traegt Name, Register und Anschrift — die gibt es immer.
    overview: true,
    financials: (publications.data?.items ?? []).length > 0,
    management:
      (structured.data?.managingDirectors ?? []).length > 0 ||
      leitungAusKontakten(contactFallback.data).length > 0,
    contacts: (contactFallback.data?.companyFacts ?? []).length > 0,
    // Erkenntnisse leben von Branche und Gruendungsjahr; ohne beides bleibt
    // eine Seite mit Gedankenstrichen.
    insights: Boolean(
      parseNaceFromProfile(profile.data?.profile) || structured.data?.foundingYear,
    ),
    // Stellen ODER Leistungen laut Karriereseite — die Leistungen sind auch ohne
    // einzelne Anzeigen ein Befund (docs/PLAN_RECHERCHE_PERSIST.md R4).
    jobs:
      (website.data?.jobPostings ?? []).length > 0 ||
      (website.data?.karriere?.benefits ?? []).length > 0,
    expansion: (website.data?.deepResearches ?? []).length > 0,
    // Mein Fokus: sichtbar, sobald der Nutzer Fokus-Themen hat (auch vor der ersten Pruefung).
    fokus: (website.data?.themen ?? []).length > 0 || (fokusThemen.data ?? []).some((t) => t.aktiv),
    // Ausnahme, und zwar eine bewusste: Verflechtungen ist kein reiner
    // Anzeige-Reiter, sondern der einzige Ort, an dem sich "Tiefer
    // verfolgen" anstossen laesst. Waere er bei leerem Stand verborgen,
    // gaebe es keinen Weg mehr, die Gesellschafterliste ueberhaupt zu
    // holen — der Reiter waere genau dann weg, wenn man ihn braucht.
    verflechtungen: true,
    // Zeitachse: immer da, auch leer (Notiz-Eingabe oben).
    zeitachse: true,
    buyingcenter: buyingcenterErlaubt && eigenesBcId !== null,
    kunden: (kunden.data?.items ?? []).length > 0,
  };

  // Erst urteilen, wenn die Daten da sind. Sonst erschiene ein Reiter kurz
  // und verschwaende wieder, sobald die Antwort eintrifft — das ist
  // unruhiger als einen Wimpernschlag zu warten.
  const tabsBereit =
    !publications.isLoading &&
    !structured.isLoading &&
    !website.isLoading &&
    !profile.isLoading &&
    !kunden.isLoading &&
    (!kontakteErlaubt || !contactFallback.isLoading) &&
    (!buyingcenterErlaubt || !eigenesBc.isLoading);

  const sichtbareTabs = TABS.filter(
    (t) =>
      (kontakteErlaubt || t.key !== "contacts") &&
      (!istAt || t.key !== "financials") &&
      (verflechtungenSichtbar || t.key !== "verflechtungen") &&
      hatDaten[t.key],
  );
  useEffect(() => {
    if (!kontakteErlaubt && tab === "contacts") setTab("overview");
    if (istAt && tab === "financials") setTab("overview");
    if (!verflechtungenSichtbar && tab === "verflechtungen") setTab("overview");
    // Auch dann zurueck zur Uebersicht, wenn der gewaehlte Reiter leer ist —
    // etwa weil die Ansicht ueber einen Verweis direkt dort geoeffnet wurde.
    if (tabsBereit && !hatDaten[tab]) setTab("overview");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kontakteErlaubt, istAt, verflechtungenSichtbar, tab, tabsBereit]);

  // Relevanz (docs/PLAN_RELEVANZ.md): dieselbe Ansicht, aber als dauerhafte
  // Naehe — und erst, wenn die Firmendaten da sind. Dann kann das GEWICHT
  // mit: die sachliche Passung, die ohne jedes Verhalten zustande kommt und
  // verhindert, dass der Heartbeat nur noch dorthin sieht, wo er schon war.
  const uebernommen = useIstUebernommen(id);
  // Gleicher Schluessel wie in der Uebersicht: einmal geladen, zweimal genutzt.
  const fluktuationFirma = useQuery<{ hinweise: string[] }>({
    queryKey: ["company", id, "fluktuation"],
    queryFn: () => gatewayFetch(`/v1/companies/${encodeURIComponent(id!)}/fluktuation`),
    enabled: Boolean(id),
    retry: false,
    staleTime: 10 * 60_000,
  });
  const fluktuationFertig = fluktuationFirma.isFetched || fluktuationFirma.isError;
  useEffect(() => {
    if (!id || !summary.data || !fluktuationFertig) return;
    const d = summary.data;
    const statusWarnung =
      Boolean(d.insolvencyStatus) ||
      Boolean(d.closedAt) ||
      (d.registerStatus ?? "").toLowerCase().includes("gelöscht");
    void window.api.relevanz.erfasse("firma.ansicht", id, {
      gewicht: gewichtFuer({
        statusWarnung,
        meineFirma: uebernommen,
        leitungImWandel: (fluktuationFirma.data?.hinweise ?? []).length > 0,
      }),
    });
    // Absichtlich nur an `id` haengend: Ein Nachladen derselben Firma soll
    // kein zweites Signal ausloesen. Die Entprellung im Hauptprozess faengt
    // den Rest ab.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, Boolean(summary.data), fluktuationFertig]);

  const adresse = ermittleAdresse({
    land: landAusCompanyId(id),
    structured: structured.data,
    contact: contactFallback.data,
    website: website.data,
    summary: summary.data,
  });
  const pubs = publications.data?.items ?? [];
  const sorted = [...pubs].sort((a, b) => (a.year ?? 0) - (b.year ?? 0));
  const latest = sorted.length > 0 ? sorted[sorted.length - 1] : undefined;

  // Kopf: Name mit Marken und Registerzeile; mit Logo stehen beide als Block neben der Logo-Flaeche
  // (Grossbuchstabe oben bis Grundlinie unten so hoch wie das Logo, Befund Joyce 2026-11-27).
  const firmenName = structured.data?.name ?? summary.data?.name;
  const mitLogo = Boolean(logoFuerFlaeche(website.data?.logos, { groesse: KOPF_LOGO, breit: true }));
  const registerText = summary.data ? registerZeile(summary.data) : null;
  const kopfName = (
    <>
          {structured.data?.name ?? summary.data?.name ?? "Firma"}
          <LandBadge country={summary.data?.country} />
          <RegisterStatusBadge
            status={summary.data?.registerStatus}
            closedAt={summary.data?.closedAt}
          />
          <InsolvenzBadge
            status={summary.data?.insolvencyStatus}
            seit={summary.data?.insolvencyAt}
          />
          {/* Relevanz: erscheint erst, wenn es etwas zu zeigen gibt. Eine
              frische Firma mit "1 von 10" saehe aus wie ein Urteil, ist
              aber nur fehlendes Wissen. */}
          <Waermeanzeige zielArt="firma" zielId={id} />
    </>
  );

  return (
    <section>
      {/* ---- Hero ---------------------------------------------------------- */}
      <header className="company-hero">
        {/* v0.1.699 — Weg in den eigenen Bestand. Oben rechts neben dem
            Namen: praesent genug, um gefunden zu werden, aber ausserhalb
            des Lesepfads von Name, Register und Kennzahlen. */}
        <div className={mitLogo ? "company-hero__kopf company-hero__kopf--logo" : "company-hero__kopf"}>
          {mitLogo ? (
            <LogoZeile
              hoehe={KOPF_LOGO}
              className="company-hero__titel"
              logo={<FirmenLogo logos={website.data?.logos} name={firmenName} groesse={KOPF_LOGO} ohneRueckfall breit />}
            >
              <h2 className={registerText ? "logo-zeile__oben" : "logo-zeile__oben logo-zeile__unten"}>{kopfName}</h2>
              {registerText && <p className="muted small logo-zeile__unten">{registerText}</p>}
            </LogoZeile>
          ) : (
          <div className="company-hero__titel">
        <h2 style={{ marginBottom: "0.25rem" }}>{kopfName}</h2>
        {registerText && (
          <p className="muted small" style={{ marginTop: 0 }}>
            {registerText}
          </p>
        )}
        <ThemaHinweis companyId={id} />
          </div>
          )}
          <FirmaUebernehmen
            name={structured.data?.name ?? summary.data?.name}
            ort={summary.data?.location ?? structured.data?.city}
            uebernommen={uebernommen}
            companyId={id}
            onFertig={() => void stageState.refetch?.()}
          />
        </div>
        {mitLogo && <ThemaHinweis companyId={id} />}

        {/* Unter dem Namen primär die Keywords als Chips. Nur wenn KEINE
            Keywords vorhanden sind, fällt der Hero auf den Geschäftszweck
            (corporatePurpose) zurück — bewusst NICHT auf den Profiltext,
            der ist zu lang/roh für den Hero und lebt im Profil-Tab. */}
        {profile.data?.keywords && profile.data.keywords.length > 0 ? (
          <ul className="chips" style={{ marginTop: "0.5rem" }}>
            {profile.data.keywords.slice(0, 12).map((k) => (
              <li key={k} className="chip">
                {k}
              </li>
            ))}
          </ul>
        ) : structured.data?.corporatePurpose ? (
          <p className="muted" style={{ maxWidth: "60ch" }}>
            {structured.data.corporatePurpose.slice(0, 240)}
            {structured.data.corporatePurpose.length > 240 && "…"}
          </p>
        ) : null}

        <div className="kpi-grid">
          {adresse && (
            <KpiTile label="Standort">
              <AddressLink
                parts={
                  adresse.quelle === "Handelsregister"
                    ? [structured.data?.zipCode, structured.data?.city]
                    : [adresse.zeilen[adresse.zeilen.length - 1] ?? ""]
                }
              />
            </KpiTile>
          )}
          {registerKennung(summary.data ?? {}) && (
            <KpiTile
              label={
                summary.data?.registerType === "WEB"
                  ? "Register"
                  : summary.data?.country === "AT"
                  ? "Firmenbuch"
                  : summary.data?.country === "CH"
                  ? "Handelsregister CH"
                  : summary.data?.country === "NO"
                  ? "Enhetsregisteret"
                  : summary.data?.country === "FI"
                  ? "Kaupparekisteri"
                  : "Handelsregister"
              }
            >
              {registerKennung(summary.data ?? {})}
            </KpiTile>
          )}
          {structured.data?.foundingYear && (
            <KpiTile label="Gegründet">
              {String(structured.data.foundingYear)}
            </KpiTile>
          )}
          {latest?.employeeCount != null && (
            <KpiTile label={latest.art === "konzern" ? `Mitarbeiter (${latest.year ?? ""}, lt. Konzernabschluss)` : "Mitarbeiter"}>
              {numFmt.format(latest.employeeCount)}
            </KpiTile>
          )}
          {website.data?.companySerp?.url && (
            <KpiTile label="Website">
              <a
                href={website.data.companySerp.url}
                target="_blank"
                rel="noreferrer"
              >
                Aufrufen ↗
              </a>
            </KpiTile>
          )}
          {website.data?.website?.socialLinks &&
            website.data.website.socialLinks.length > 0 && (
              <KpiTile label="Social Media">
                <span
                  style={{ display: "flex", flexWrap: "wrap", gap: "0.4rem" }}
                >
                  {website.data.website.socialLinks.map((s) => (
                    <a
                      key={s.platform}
                      href={s.url}
                      target="_blank"
                      rel="noreferrer"
                      className="ct-pill ct-pill--muted"
                      style={{ textDecoration: "none" }}
                      title={s.url}
                    >
                      {SOCIAL_LABEL[s.platform] ?? s.platform}
                    </a>
                  ))}
                </span>
              </KpiTile>
            )}
        </div>
      </header>

      {/* ---- P10: ruhend = Steckbrief ------------------------------------- */}
      {ruhend && (
        <div className="ct-card company-ruhend" role="status">
          <p>
            <strong>Diese Firma ruht bei dir.</strong> AVA zeigt nur die Grunddaten aus dem Register, bereitet nichts auf und meldet nichts.
            {zustand?.geplant === "aktiv" && zustand.geplantAb ? ` Sie wird zum Monatswechsel aktiv.` : ""}
          </p>
          <div className="company-ruhend__aktionen">
            <button type="button" className="btn btn--primaer" disabled={aktivierenLaeuft || zustand?.geplant === "aktiv"} onClick={() => void jetztAktivieren()}>
              Aktivieren
            </button>
            {aktivierenMeldung && <span className="muted small">{aktivierenMeldung}</span>}
          </div>
        </div>
      )}
      {aktivierenAnfrage && (
        <AktivierenDialog anfrage={aktivierenAnfrage} onSchliessen={() => setAktivierenAnfrage(null)} onFertig={(m) => setAktivierenMeldung(m)} />
      )}

      {/* ---- Tabs --------------------------------------------------------- */}
      {!ruhend && (
      <nav className="tabs" ref={reiterLeisteRef}>
        {/* Bis die Daten da sind, bleibt die Leiste leer, behaelt aber ihre
            Hoehe — sonst springt der Inhalt darunter. */}
        {tabsBereit &&
          sichtbareTabs.map((t) => (
          <button
            key={t.key}
            type="button"
            className={`tab ${tab === t.key ? "active" : ""}`}
            onClick={() => setTab(t.key)}
            title={t.label}
          >
            {t.label}
          </button>
          ))}
      </nav>
      )}

      {!ruhend && (
      <div className="tab-body">
        {/* 2026-10-14: keine Modell-Tier-Pillen mehr in der Oberflaeche — die
         *  Verarbeitung laeuft ueber AVAs Modell; das Tier bleibt in den Daten
         *  (ContentFreshness) fuer den Betreiber. */}
        {tab === "overview" && (
          <InsolvenzAbschnitt
            companyId={id!}
            status={summary.data?.insolvencyStatus}
            country={summary.data?.country}
          />
        )}
        {tab === "overview" && (
          <OverviewTab
            companyId={id!}
            companyName={structured.data?.name ?? summary.data?.name ?? ""}
            profile={profile.data}
            structured={structured.data}
            website={website.data}
            adresse={adresse}
            rechtsform={summary.data?.legalForm ?? null}
          />
        )}
        {tab === "financials" && <FinancialsTab pubs={sorted} />}
        {tab === "management" && (
          <ManagementTab
            structured={structured.data}
            contact={contactFallback.data}
          />
        )}
        {tab === "contacts" && kontakteErlaubt && <ContactsTab id={id!} />}
        {tab === "insights" && (
          <InsightsTab
            structured={structured.data}
            profile={profile.data}
            latest={latest}
          />
        )}
        {tab === "jobs" && <JobsTab jobs={website.data?.jobPostings ?? []} karriere={website.data?.karriere ?? null} />}
        {tab === "expansion" && <ExpansionTab items={website.data?.deepResearches ?? []} />}
        {tab === "fokus" && <FokusTab companyId={id!} befunde={website.data?.themen ?? []} themen={fokusThemen.data ?? []} />}
        {tab === "kunden" && (
          <KundenTab items={kunden.data?.items ?? []} onFertig={() => void kunden.refetch()} />
        )}
        {tab === "zeitachse" && (
          <ZeitachseTab
            id={id!}
            name={summary.data?.name ?? null}
            country={summary.data?.country ?? null}
            websiteUrl={contactFallback.data?.websiteUrl ?? null}
            an={datenErlaubt}
            onReiter={(r) => (r === "overview" || r === "financials") && setTab(r)}
          />
        )}
        {tab === "verflechtungen" && verflechtungenSichtbar && <VerflechtungenTab id={id!} name={summary.data?.name ?? null} />}
        {tab === "buyingcenter" && eigenesBcId && <BuyingCenterKarte id={eigenesBcId} />}
      </div>
      )}
    </section>
  );
}

/** Map each tab to the LLM-driven stage keys whose data feeds it. Tabs
 *  that surface only non-LLM data (structured-content, publications)
 *  intentionally have empty arrays — no tier badge to show. */
const STAGES_FOR_TAB: Record<TabKey, string[]> = {
  overview: ["company-profile", "website"],
  zeitachse: [],
  financials: [],
  management: [],
  contacts: ["company-contact"],
  kunden: ["company-contact"],
  insights: ["website"],
  jobs: ["website"],
  expansion: ["website"],
  fokus: ["website"],
  verflechtungen: ["structured-content"],
  buyingcenter: [],
};

function KpiTile({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="kpi-tile">
      <div className="kpi-label">{label}</div>
      <div className="kpi-value">{children}</div>
    </div>
  );
}

// ---- Mein Fokus (docs/PLAN_THEMEN.md, T4) ------------------------------------

const FOKUS_STATUS: Record<FokusBefund["status"], { text: string; klasse: string }> = {
  gefunden: { text: "Gefunden", klasse: "badge ok" },
  unklar: { text: "Unklar", klasse: "badge warn" },
  nicht_gefunden: { text: "Nicht gefunden", klasse: "badge" },
};

function FokusTab({ companyId, befunde, themen }: { companyId: string; befunde: FokusBefund[]; themen: Array<{ id: string; name: string; aktiv: boolean }> }) {
  const qc = useQueryClient();
  const [meldung, setMeldung] = useState<string | null>(null);
  const pruefen = async () => {
    setMeldung(null);
    try {
      const r = await gatewayFetch<{ angestossen: boolean; grund?: string }>(`/v1/companies/${encodeURIComponent(companyId)}/research`, { method: "POST", body: { feature: "themen", stufe: "standard" } });
      setMeldung(r.angestossen ? "Prüfung läuft, das Ergebnis erscheint hier in etwa einer Minute." : (r.grund ?? "Nicht gestartet."));
      await qc.invalidateQueries({ queryKey: ["company", companyId, "research-verlauf"] });
    } catch (e) {
      setMeldung(e instanceof Error ? e.message : String(e));
    }
  };
  const aktive = themen.filter((t) => t.aktiv);
  const ungeprueft = aktive.filter((t) => !befunde.some((b) => b.name.toLowerCase() === t.name.toLowerCase()));
  return (
    <>
      <p className="muted" style={{ marginTop: 0 }}>
        Deine Fokus-Themen, geprüft auf der Website dieser Firma. Jeder Fund trägt ein wörtliches Zitat und die Seite als Quelle.{" "}
        <Link to="/settings/recherche#themen-section">Fokus-Themen bearbeiten</Link>
      </p>
      {befunde.length === 0 && aktive.length > 0 && (
        <p className="muted">Für diese Firma noch nicht geprüft. Die Prüfung läuft mit dem nächsten Website-Lauf oder jetzt:</p>
      )}
      {befunde.length === 0 && aktive.length === 0 && <p className="muted">Noch keine Fokus-Themen festgelegt.</p>}
      <div className="grid-2">
        {befunde.map((b) => (
          <article key={b.schluessel} className="panel">
            <div style={{ display: "flex", justifyContent: "space-between", gap: "0.5rem", alignItems: "center" }}>
              <span className={FOKUS_STATUS[b.status].klasse}>{FOKUS_STATUS[b.status].text}</span>
              <span className="muted" style={{ fontSize: 12 }}>{b.updatedAt ? fmtDate(b.updatedAt) : ""}</span>
            </div>
            <h3 style={{ margin: "0.5rem 0 0.25rem" }}>{b.name}</h3>
            {b.zitat && (
              <blockquote style={{ margin: "0.5rem 0", paddingLeft: 12, borderLeft: "3px solid var(--border, #ccc)" }}>
                „{b.zitat}“
              </blockquote>
            )}
            {b.begruendung && <p className="muted" style={{ fontSize: 12, marginTop: 0 }}>{b.begruendung}</p>}
            {b.quelleUrl && (
              <p style={{ marginBottom: 0 }}>
                <a href={b.quelleUrl} target="_blank" rel="noreferrer">
                  Quelle: {hostVon(b.quelleUrl)}{b.ueberschrift ? ` · ${b.ueberschrift}` : ""} ↗
                </a>
              </p>
            )}
          </article>
        ))}
      </div>
      {ungeprueft.length > 0 && befunde.length > 0 && (
        <p className="muted small" style={{ marginTop: "0.75rem" }}>Noch nicht geprüft: {ungeprueft.map((t) => t.name).join(", ")}.</p>
      )}
      {aktive.length > 0 && (
        <div style={{ marginTop: "0.75rem", display: "flex", gap: 8, alignItems: "center" }}>
          <button type="button" className="btn small" onClick={() => void pruefen()}>Jetzt prüfen</button>
          {meldung && <span className="muted small">{meldung}</span>}
        </div>
      )}
    </>
  );
}

// ---- Expansion & Ausschreibungen -------------------------------------------

const EXPANSION_ART: Record<string, string> = {
  EXPANSION: "Expansion",
  TENDER: "Ausschreibung",
  PROCUREMENT: "Beschaffung",
};

/** Gleiche Adresse trotz Schraegstrich, Gross-/Kleinschreibung oder http/https. */
function urlGleich(a: string, b: string): boolean {
  const n = (u: string) => u.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/+$/, "");
  return n(a) === n(b);
}

/** Quelle lesbar: Hostname ohne www. */
function hostVon(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

function ExpansionTab({ items }: { items: DeepResearch[] }) {
  const [expanded, setExpanded] = useState(false);
  if (items.length === 0) return <p className="muted">Noch keine Expansionen oder Ausschreibungen gefunden.</p>;
  const more = items.length > 6;
  const shown = expanded ? items : items.slice(0, 6);
  return (
    <>
      <p className="muted" style={{ marginTop: 0 }}>
        Expansionsankündigungen, öffentliche Ausschreibungen und Beschaffungsmeldungen laut Recherche. Jeder Eintrag
        trägt seine Quelle.
      </p>
      <div className="grid-2">
        {shown.map((r, i) => {
          const belege = (r.citations ?? []).filter((c, i, arr) => c && !(r.url && urlGleich(c, r.url)) && arr.findIndex((x) => urlGleich(x, c)) === i);
          return (
            <article key={i} className="panel">
              <div style={{ display: "flex", justifyContent: "space-between", gap: "0.5rem", alignItems: "center" }}>
                <span className="badge">{EXPANSION_ART[(r.type ?? "").toUpperCase()] ?? "Sonstiges"}</span>
                <span className="muted" style={{ fontSize: 12 }}>
                  {[r.country, r.date ? fmtDate(r.date) : null].filter(Boolean).join(" · ")}
                </span>
              </div>
              <h3 style={{ margin: "0.5rem 0 0.25rem" }}>{r.title ?? "Ohne Titel"}</h3>
              {r.company && <p className="muted" style={{ fontSize: 12, marginTop: 0 }}>{r.company}</p>}
              {typeof r.value === "string" && r.value && <p style={{ marginTop: 0 }}>{r.value}</p>}
              {r.url && (
                <p style={{ marginBottom: belege.length ? "0.25rem" : 0 }}>
                  <a href={r.url} target="_blank" rel="noreferrer">
                    Quelle: {hostVon(r.url)} ↗
                  </a>
                </p>
              )}
              {belege.length > 0 && (
                <p className="muted" style={{ fontSize: 12, marginTop: 0 }}>
                  Weitere Belege:{" "}
                  {belege.slice(0, 3).map((c, j) => (
                    <span key={j}>
                      {j > 0 ? ", " : ""}
                      <a href={c} target="_blank" rel="noreferrer">
                        {hostVon(c)}
                      </a>
                    </span>
                  ))}
                </p>
              )}
            </article>
          );
        })}
      </div>
      {more && (
        <div style={{ marginTop: "0.75rem" }}>
          <button type="button" className="tab" onClick={() => setExpanded((p) => !p)}>
            {expanded ? "Weniger anzeigen" : `Alle anzeigen (${items.length})`}
          </button>
        </div>
      )}
    </>
  );
}

// ---- Tabs ------------------------------------------------------------------

/**
 * Standort mit Fallback-Kette: Handelsregister (structured-content) →
 * Adress-Fakt des Kontakt-Producers → Websuche (SERP) → Stammdaten (Ort).
 * Oesterreichische Firmen haben kein Handelsregister, dort greift die Kette.
 */
export function ermittleAdresse(q: {
  land?: RegisterLand;
  structured?: StructuredContent;
  contact?: CompanyContact;
  website?: Website;
  summary?: { location?: string | null };
}): {
  zeilen: string[];
  quelle: "Handelsregister" | "Kontaktdaten" | "Websuche" | "Stammdaten";
  land: RegisterLand;
} | null {
  const land = q.land ?? "DE";
  // Reihenfolge je Land (UK: "Nr Straße", "Ort Postcode"); alte UK-Daten mit
  // "England" als Ort werden dabei bereinigt.
  const register = q.structured ? adressZeilen(q.structured, land) : [];
  if (register.length > 0)
    return {
      zeilen: register,
      quelle: "Handelsregister",
      land,
    };
  const fakt = (q.contact?.companyFacts ?? []).find(
    (f) =>
      f.entityType === "COMPANY" &&
      f.field === "address" &&
      f.status === "ACTIVE" &&
      typeof f.value === "string" &&
      f.value.trim()
  );
  if (fakt?.value) {
    const teile = fakt.value
      .split(/,\s*/)
      .map((t) => t.trim())
      .filter(Boolean);
    const letzte = teile[teile.length - 1] ?? "";
    return {
      zeilen:
        teile.length > 1
          ? [teile.slice(0, -1).join(", "), letzte]
          : [fakt.value.trim()],
      quelle: "Kontaktdaten",
      land,
    };
  }
  const serp = q.website?.companySerp?.address?.trim();
  if (serp) return { zeilen: [serp], quelle: "Websuche", land };
  const ort = q.summary?.location?.trim();
  if (ort) return { zeilen: [ort], quelle: "Stammdaten", land };
  return null;
}

function OverviewTab({
  companyId,
  companyName,
  profile,
  structured,
  website,
  adresse,
  rechtsform,
}: {
  companyId: string;
  companyName: string;
  profile?: CompanyProfile;
  structured?: StructuredContent;
  website?: Website;
  adresse: ReturnType<typeof ermittleAdresse>;
  /** Rechtsform aus den Stammdaten (AT/CH), wenn das Register nichts liefert. */
  rechtsform?: string | null;
}) {
  // Fluktuation der Leitung (Zu- und Abgaenge in 24 Monaten): nur auffaellige Hinweise;
  // fehlt die Route oder scheitert sie, bleibt die Zeile weg.
  const fluktuation = useQuery<{ hinweise: string[]; leitungVerweildauer: { medianMonate: number; anzahl: number } | null }>({
    queryKey: ["company", companyId, "fluktuation"],
    queryFn: () => gatewayFetch(`/v1/companies/${encodeURIComponent(companyId)}/fluktuation`),
    retry: false,
    staleTime: 10 * 60_000,
  });
  const fluktuationHinweise = Array.isArray(fluktuation.data?.hinweise) ? fluktuation.data.hinweise : [];
  if (!profile && !structured && !website) {
    return <p className="muted">Noch keine Daten.</p>;
  }
  // Address parts get reused for the maps link AND the visible string.
  const street = adresse?.zeilen[0] ?? "";
  const cityLine = adresse?.zeilen[1] ?? "";
  // Fuer die Karte mit Landesname, sonst landen gleichnamige Orte oder
  // britische Postcodes irgendwo (und Google zeigt die Weltkarte).
  const suche = adresse ? kartenSuche(adresse.zeilen, adresse.land) : null;
  const mapsUrl = suche ? mapsHref([suche]) : null;
  const mapsEmbed = suche ? mapsEmbedUrl([suche]) : null;
  const legalForm = structured?.legalForm || rechtsform || null;
  const zeigeKontaktKarte = Boolean(
    adresse || website?.companySerp?.phone || website?.website?.url
  );

  return (
    <div className="grid-2">
      <article className="panel">
        <h3>Firmenprofil</h3>
        {profile?.ersatz === "radar" && (
          <p className="muted" style={{ marginTop: 0 }}>
            Kurzprofil aus dem Firmen-Radar. Die vollständige Auswertung läuft noch und ersetzt es, sobald sie fertig ist.
            {profile.url && !website?.website?.url && (
              <>
                {" "}Website:{" "}
                <a href={profile.url} target="_blank" rel="noreferrer">
                  {profile.url.replace(/^https?:\/\//, "")}
                </a>
              </>
            )}
          </p>
        )}
        {profile?.profile ? (
          <div className="markdown">
            <ReactMarkdown remarkPlugins={[remarkGfm]}>
              {normaliseProfileMarkdown(profile.profile)}
            </ReactMarkdown>
          </div>
        ) : (
          <p className="muted">Noch kein Profil.</p>
        )}
        {profile?.businessPurpose && (
          <>
            <h4>Geschäftszweck</h4>
            <p className="muted">{profile.businessPurpose}</p>
          </>
        )}
        <dl className="tx-summary" style={{ marginTop: "1rem" }}>
          {structured?.foundingYear && (
            <div>
              <dt>Gründungsjahr</dt>
              <dd>{structured.foundingYear}</dd>
            </div>
          )}
          {fmtShareCapital(structured?.shareCapital) && (
            <div>
              <dt>Stammkapital</dt>
              <dd>{fmtShareCapital(structured?.shareCapital)}</dd>
            </div>
          )}
          {legalForm && (
            <div>
              <dt>Rechtsform</dt>
              <dd>{legalForm}</dd>
            </div>
          )}
          {/* v0.1.331 — SERP-Kategorie entfernt (Daten kommen seit
              v0.1.59 nicht mehr aus dem website-Producer, weil der
              LLM-Judge-Pfad keine places-category mehr liefert).
              Stattdessen Branche aus dem NACE-Block im Firmenprofil
              (klassifiziert vom company-profile-Producer LLM). */}
          {(() => {
            const nace = parseNaceFromProfile(profile?.profile);
            if (!nace) return null;
            return (
              <div>
                <dt>Branche</dt>
                <dd title={`NACE ${nace.code} (WZ 2008)`}>{nace.name}</dd>
              </div>
            );
          })()}
          {fluktuationHinweise.length > 0 && (
            <div>
              <dt>Wechsel in der Leitung</dt>
              <dd>
                {fluktuationHinweise.map((h) => (
                  <span key={h} style={{ display: "block" }}>{h}</span>
                ))}
              </dd>
            </div>
          )}
        </dl>
      </article>

      {zeigeKontaktKarte && (
        <article className="panel">
          <h3>Kontakt &amp; Standort</h3>
          {adresse && (
            <>
              <h4>Adresse</h4>
              <p>
                {mapsUrl ? (
                  <a href={mapsUrl} target="_blank" rel="noreferrer">
                    {street}
                    {cityLine && <br />}
                    {cityLine}{" "}
                    <span className="muted" style={{ fontSize: 12 }}>
                      (Karte ↗)
                    </span>
                  </a>
                ) : (
                  <>
                    {street}
                    {cityLine && <br />}
                    {cityLine}
                  </>
                )}
                {adresse.quelle !== "Handelsregister" && (
                  <span
                    className="muted small"
                    style={{ display: "block" }}
                    title="Kein Registereintrag mit Adresse; Angabe aus einer anderen Quelle"
                  >
                    Quelle: {adresse.quelle}
                  </span>
                )}
              </p>
            </>
          )}
          {mapsEmbed && (
            // v0.1.319 — Google-Maps Basic-Embed direkt unter der Adresse.
            // Kein API-Key (output=embed-Endpunkt). loading="lazy" damit
            // der Iframe nicht beim ersten Render der Page lädt, sondern
            // erst wenn er in den Viewport scrollt.
            <iframe
              title="Standort auf Google Maps"
              src={mapsEmbed}
              loading="lazy"
              referrerPolicy="no-referrer-when-downgrade"
              style={{
                width: "100%",
                height: 220,
                border: "1px solid var(--border)",
                borderRadius: 6,
                marginTop: 4,
                marginBottom: 8,
              }}
            />
          )}
          {website?.companySerp?.phone && (
            <>
              <h4>Telefon</h4>
              <p>
                <a href={telHref(website.companySerp.phone)}>
                  {website.companySerp.phone}
                </a>
              </p>
            </>
          )}
          {website?.website?.url && (
            <>
              <h4>Website</h4>
              <p>
                <a href={website.website.url} target="_blank" rel="noreferrer">
                  {website.website.url.replace(/^https?:\/\//, "")} ↗
                </a>
              </p>
            </>
          )}
          {website?.companySerp?.rating != null && (
            <>
              <h4>Bewertung</h4>
              <p>
                {String(website.companySerp.rating)} ★{" "}
                {website.companySerp.reviewCount != null && (
                  <span className="muted">
                    ({numFmt.format(website.companySerp.reviewCount)}{" "}
                    Bewertungen)
                  </span>
                )}
              </p>
            </>
          )}
        </article>
      )}

      {/* 2026-09-24 — gezielte Recherche je Firma mit Protokoll, unten
       *  neben der CRM-Verbindung (Nutzerwunsch: nicht im Kopf). */}
      {companyId && <RechercheBereich companyId={companyId} />}

      {/* Workstream C4 — CRM linkage. Spans both columns of the
       *  grid-2 layout so deals + contacts have horizontal room. */}
      {companyId && (
        <CompanyCrmPanel companyId={companyId} companyName={companyName} />
      )}
    </div>
  );
}

/** Render `parts` as a Google-Maps link when at least one part is non-empty. */
function AddressLink({ parts }: { parts: Array<string | null | undefined> }) {
  const text = parts.filter(Boolean).join(" ");
  const url = mapsHref(parts);
  if (!text) return <></>;
  if (!url) return <>{text}</>;
  return (
    <a href={url} target="_blank" rel="noreferrer">
      {text}
    </a>
  );
}

function FinancialsTab({ pubs }: { pubs: Publication[] }) {
  if (pubs.length === 0) {
    return <p className="muted">Noch keine Veröffentlichungen.</p>;
  }

  // Build per-series rows for the four mini bar-charts. Each series is
  // skipped if every value is missing.
  // v0.1.140 — Umsatz / Erlöse / Bilanzsumme aus dem Producer
  // wurden im Januar abgeschaltet (callMetrics block in
  // company-publication/src/infrastructure/openai/index.ts), weil
  // das LLM Finanzzahlen halluziniert hat. Im Frontend zeigen wir
  // sie deshalb nicht mehr an — nur Mitarbeiter-Werte + KPI-/
  // Lagebericht-Aggregate aus dem StateOfAffairs-Pfad. Bilanzsumme
  // wieder einzublenden setzt voraus, dass Workstream A (numerische
  // Extraktion) den Regex-first/LLM-fallback ausgebaut hat.
  const series: Array<{
    title: string;
    format: "eur" | "num";
    data: Array<{ year: number | null; value: number | null }>;
  }> = [
    {
      title: "Mitarbeiter",
      format: "num",
      data: pubs.map((p) => ({
        year: p.year ?? null,
        value: p.employeeCount ?? null,
      })),
    },
  ];

  return (
    <div className="grid-2">
      {series
        .filter((s) => s.data.some((d) => d.value != null && d.value !== 0))
        .map((s) => (
          <article key={s.title} className="panel">
            <h3>{s.title}</h3>
            <BarChart data={s.data} format={s.format} />
          </article>
        ))}

      {/* v0.1.196 — hide the whole Jahresübersicht/Mitarbeiter table
          when no publication has an employee count. Empty rows look
          like extraction failed; if we genuinely have nothing, just
          don't show the table. */}
      {pubs.some((p) => p.employeeCount != null) && (
        <article className="panel" style={{ gridColumn: "1 / -1" }}>
          <h3>Jahresübersicht</h3>
          <table className="matrix">
            <thead>
              <tr>
                <th>Jahr</th>
                <th>Mitarbeiter</th>
              </tr>
            </thead>
            <tbody>
              {[...pubs].reverse().map((p, i) => (
                <tr key={i}>
                  <td>
                    {p.year ?? ""} <KonzernBadge pub={p} kurz />
                  </td>
                  <td>
                    {p.employeeCount != null
                      ? numFmt.format(p.employeeCount)
                      : ""}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </article>
      )}

      {/* Per-publication detail: each year's KPIs, period, and full
          stateOfAffairs aggregate. Reverse-chronological so the latest
          is on top. */}
      <section style={{ gridColumn: "1 / -1", display: "grid", gap: "1rem" }}>
        <h3 style={{ margin: 0 }}>Jahresberichte</h3>
        {[...pubs].reverse().map((p, i) => (
          <PublicationCard key={i} pub={p} />
        ))}
      </section>
    </div>
  );
}

function PublicationCard({ pub }: { pub: Publication }) {
  const soa = pub.stateOfAffairs;
  const period = fmtDateRange(pub.begin, pub.end);
  return (
    <article className="panel">
      <header
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "baseline",
          gap: "1rem",
          flexWrap: "wrap",
          marginBottom: "0.75rem",
        }}
      >
        <h3 style={{ margin: 0 }}>
          {pub.year ?? ""}
          {pub.name && (
            <span
              className="muted"
              style={{ fontWeight: 400, marginLeft: "0.5rem" }}
            >
              {pub.name}
            </span>
          )}
        </h3>
        <span style={{ display: "inline-flex", gap: "0.5rem", alignItems: "center" }}>
          <KonzernBadge pub={pub} />
          {period && <span className="muted">{period}</span>}
        </span>
      </header>

      {/* Finanz-KPI-Tiles (Umsatz/Erlöse/Bilanzsumme) wurden ausgeblendet
          weil das LLM in der Numeric-Extraktion zu oft halluziniert hat
          (Producer-Side seit Jan 2026 deaktiviert). Mitarbeiterzahl bleibt
          — kommt aus einem separaten, deterministischen Extraktor. */}
      {(pub.employeeCount != null || (pub.art === "konzern" && pub.salesVolume && typeof pub.salesVolume === "object" && pub.salesVolume.value != null)) && (
        <div className="kpi-grid">
          {pub.employeeCount != null && (
            <KpiTile label={pub.art === "konzern" ? "Mitarbeiter (Muttergesellschaft)" : "Mitarbeiter"}>
              {numFmt.format(pub.employeeCount)}
            </KpiTile>
          )}
          {/* K1: Umsatz der Muttergesellschaft aus der Einzelergebnisse-Tabelle
              des Konzernabschlusses (deterministisch gelesen, kein LLM). */}
          {pub.art === "konzern" && pub.salesVolume && typeof pub.salesVolume === "object" && pub.salesVolume.value != null && (
            <KpiTile label="Umsatz (Muttergesellschaft)">
              {numFmt.format(Math.round(pub.salesVolume.value / 1_000_000))} Mio. EUR
            </KpiTile>
          )}
        </div>
      )}

      {soa?.isRelevant ? (
        <div style={{ marginTop: "1rem" }}>
          {soa.topic && soa.topic.toUpperCase() !== "NOTHING" && (
            <p style={{ margin: "0 0 0.75rem" }}>
              <span className="badge">{topicLabel(soa.topic)}</span>
            </p>
          )}
          <BulletList title="Kernpunkte" items={soa.bullets} />
          <BulletList title="Ausblick" items={soa.guidance} />
          <BulletList
            title="Risiken &amp; Chancen"
            items={soa.risksOpportunities}
          />
          {soa.kpis && soa.kpis.length > 0 && (
            <>
              <h4>KPIs</h4>
              {/* v0.1.196 — group KPIs by Bilanz-Kategorie (GuV / Aktiva /
                  Passiva / Bilanzsumme / Sonstiges) with a colour-coded dot
                  in the top-right of each tile. Sort order matches the
                  legend below so visually related numbers cluster. */}
              <KpiCategoryLegend />
              <div className="kpi-grid">
                {sortKpisByCategory(
                  filterKpisToYear(soa.kpis, pub.year ?? null)
                ).map((k, i) => {
                  const cat = resolveKpiCategory(k);
                  return (
                    <div key={i} className="kpi-tile">
                      <span
                        className={`kpi-cat-dot kpi-cat-${cat}`}
                        title={kpiCategoryLabel(cat)}
                        aria-label={kpiCategoryLabel(cat)}
                      />
                      <div className="kpi-label">{k.name}</div>
                      <div className="kpi-value">{k.value}</div>
                      {k.period && (
                        <div className="muted" style={{ fontSize: 11 }}>
                          {k.period}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </div>
      ) : (
        <p className="muted" style={{ marginTop: "1rem", marginBottom: 0 }}>
          Keine Lagebericht-Zusammenfassung für diesen Bericht.
        </p>
      )}
    </article>
  );
}

function BarChart({
  data,
  format,
}: {
  data: Array<{ year: number | null; value: number | null }>;
  format: "eur" | "num";
}) {
  const filtered = data.filter((d) => d.value != null);
  if (filtered.length === 0) return <p className="muted">Keine Daten.</p>;
  const max = Math.max(...filtered.map((d) => d.value!));
  return (
    <div className="bar-chart">
      {filtered.map((d, i) => (
        <div key={i} className="bar-row">
          <span className="bar-label">{d.year ?? "?"}</span>
          <span className="bar-track">
            <span
              className="bar-fill"
              style={{ width: max > 0 ? `${(d.value! / max) * 100}%` : "0%" }}
            />
          </span>
          <span className="bar-value">
            {format === "eur" ? fmtMoney(d.value!) : numFmt.format(d.value!)}
          </span>
        </div>
      ))}
    </div>
  );
}

const LEITUNG_RE =
  /geschäftsführ|geschaeftsfuehr|geschäftsleit|vorstand|\bceo\b|\bcfo\b|\bcoo\b|managing director|general manager|prokurist|inhaber|gründer|founder|verwaltungsrat|direktor/i;

/**
 * Fallback fuer Firmen ohne Registerdaten (Oesterreich, Schweiz): Personen
 * aus dem Kontakt-Producer, deren Position nach Leitung aussieht. Register-
 * daten (structured-content) gehen immer vor, sobald sie vorliegen.
 */
export function leitungAusKontakten(
  contact?: CompanyContact
): Array<{ id: string; name: string; position: string }> {
  const personen = groupBy(
    nurRollenDieserFirma(contact?.companyFacts ?? [], contact?.id).filter(
      (f) => f.entityType === "PERSON" && f.status === "ACTIVE"
    ),
    (f) => f.entityId ?? "?"
  );
  const out: Array<{ id: string; name: string; position: string }> = [];
  for (const [id, facts] of Object.entries(personen)) {
    const name = facts.find((f) => f.field === "fullName")?.value?.trim();
    const position = facts.find((f) => f.field === "jobTitle")?.value?.trim();
    if (name && position && LEITUNG_RE.test(position))
      out.push({ id, name, position });
  }
  return out;
}

function ManagementTab({
  structured,
  contact,
}: {
  structured?: StructuredContent;
  contact?: CompanyContact;
}) {
  const dirs = structured?.managingDirectors ?? [];
  if (dirs.length === 0) {
    const leitung = leitungAusKontakten(contact);
    if (leitung.length === 0)
      return <p className="muted">Keine Angaben zur Geschäftsführung.</p>;
    return (
      <>
        <p className="muted small">
          Quelle: Kontaktdaten der Website (kein Registereintrag mit
          Geschäftsführung).
        </p>
        <div className="grid-2">
          {leitung.map((l) => (
            <article key={l.id} className="panel">
              <h3 style={{ margin: 0 }}>{l.name}</h3>
              <p className="muted" style={{ marginTop: "0.25rem" }}>
                {l.position}
              </p>
            </article>
          ))}
        </div>
      </>
    );
  }
  return (
    <div className="grid-2">
      {dirs.map((d, i) => (
        <article key={d.id ?? i} className="panel">
          <h3 style={{ margin: 0 }}>
            {[d.firstName, d.lastName].filter(Boolean).join(" ") || "Unbekannt"}
          </h3>
          <p className="muted" style={{ marginTop: "0.25rem" }}>
            Geschäftsführer:in
          </p>
          {d.city && (
            <p className="muted" style={{ fontSize: 12 }}>
              {d.city}
            </p>
          )}
          {d.birthDay && (
            <p className="muted" style={{ fontSize: 12 }}>
              Geboren am {fmtDate(d.birthDay)}
            </p>
          )}
        </article>
      ))}
    </div>
  );
}

// Contacts tab — fact-based view ported from legacy <Contacts/>. Groups
// company-level facts by field (phone/email/address) and person-level facts
// by entityId. Each fact row shows status + confidence.

function ContactsTab({ id }: { id: string }) {
  const q = useTabQuery<CompanyContact>(
    "contacts",
    id,
    `/v1/companies/${id}/contacts`
  );

  if (q.isLoading) return <p>Lädt…</p>;
  if (q.error) {
    if (q.error instanceof GatewayError && q.error.status === 404) {
      return <p className="muted">Noch keine Kontakte.</p>;
    }
    return <p className="error">{(q.error as Error).message}</p>;
  }
  const data = q.data;
  if (
    !data ||
    !Array.isArray(data.companyFacts) ||
    data.companyFacts.length === 0
  ) {
    return <p className="muted">Noch keine Kontakte.</p>;
  }

  const facts = nurRollenDieserFirma(data.companyFacts, id);
  const companyFacts = facts.filter((f) => f.entityType === "COMPANY");
  const personFacts = facts.filter((f) => f.entityType === "PERSON");

  const byField = groupBy(companyFacts, (f) => f.field ?? "other");
  const [suche, setSuche] = useState("");
  const byPerson = groupBy(personFacts, (f) => f.entityId ?? "?");
  // Eintraege ohne Namen sind nicht verwendbar — man kann sie weder
  // anschreiben noch zuordnen. Sie standen als "Unbekannte Person" in der
  // Liste und verdraengten echte Kontakte aus dem Blick. Der Producer legt
  // sie seit v0.1.700 nicht mehr an; hier werden die uebrigen aus dem
  // Bestand ausgeblendet, damit die Ansicht sofort stimmt.
  for (const [pid, pf] of Object.entries(byPerson)) {
    const name = pf.find((f) => f.field === "fullName")?.value?.trim();
    if (!name) delete byPerson[pid];
  }
  // v0.1.508 — Belegseiten je Fakt (Telefon/E-Mail/Adresse). Kommt aus
  // den ohnehin mitgelieferten Beobachtungen.
  const belege = belegKarte(data.companyObservations);
  const quellen = quellenKarte(data.companyObservations);
  const obsHerkunft = herkunftKarte(data.companyObservations);

  const phones = (byField.phone ?? []).filter((f) => f.status === "ACTIVE");
  const emails = (byField.email ?? []).filter((f) => f.status === "ACTIVE");
  const addresses = (byField.address ?? []).filter(
    (f) => f.status === "ACTIVE"
  );

  // Die Kontakte liegen vollstaendig vor — gesucht wird deshalb im Fenster,
  // ohne Abfrage. Durchsucht werden Name, Position, Abteilung, Kontaktdaten,
  // Profil-Adressen sowie Herkunft und Rolleneinordnung: So findet "linkedin"
  // alle ueber LinkedIn gefundenen und "leitung" die Fuehrungsebene.
  const wert = (pf: Fact[], feld: string) =>
    pf.find((f) => f.field === feld && f.status === "ACTIVE")?.value ??
    pf.find((f) => f.field === feld)?.value;
  const gefundenePersonen: Array<[string, Fact[]]> = useMemo(() => {
    const eintraege = Object.entries(byPerson);
    const bewertet = eintraege.map((e) => {
      const [, pf] = e;
      const titel = wert(pf, "jobTitle");
      const rang = rangFuerTitel(titel);
      return {
        eintrag: e,
        rang,
        name: wert(pf, "fullName") ?? "",
        punkte: bewerte(
          [
            { wert: wert(pf, "fullName"), gewicht: 3 },
            { wert: titel, gewicht: 2 },
            { wert: wert(pf, "department"), gewicht: 1.5 },
            { wert: wert(pf, "email"), gewicht: 1.5 },
            { wert: wert(pf, "phone"), gewicht: 1 },
            { wert: wert(pf, "linkedinUrl"), gewicht: 1 },
            { wert: wert(pf, "xingUrl"), gewicht: 1 },
            { wert: quellenDerFakten(pf, quellen).join(" "), gewicht: 1 },
            { wert: RANG_TITEL[rang], gewicht: 1 },
          ],
          suche,
        ),
      };
    });
    const treffer = bewertet.filter((x) => x.punkte > 0);
    // Ohne Eingabe bleibt die gewohnte Ordnung nach Rolle. Mit Eingabe zaehlt
    // zuerst die Trefferguete — wer sucht, will das Gesuchte oben sehen.
    treffer.sort((a, b) =>
      suche.trim()
        ? b.punkte - a.punkte || b.rang - a.rang || a.name.localeCompare(b.name, "de")
        : b.rang - a.rang || a.name.localeCompare(b.name, "de"),
    );
    return treffer.map((x) => x.eintrag);
  }, [byPerson, suche, quellen]);

  // Relevanz (docs/PLAN_RELEVANZ.md, 3.2): Wer sucht und wenige Treffer
  // bekommt, hat genau die gemeint — dieselbe Regel wie bei
  // Werkzeugergebnissen. Eine Eingabe, die halbe Belegschaften trifft, ist
  // ein Durchblaettern und zaehlt nicht.
  //
  // Verzoegert, damit nicht jeder Tastendruck auf dem Weg zum Wort ein
  // Signal wirft: "m", "me", "mei" treffen zwischendurch immer mal wenige.
  useEffect(() => {
    if (!suche.trim() || gefundenePersonen.length === 0 || gefundenePersonen.length > 3) {
      return;
    }
    const t = setTimeout(() => {
      for (const [pid] of gefundenePersonen) {
        void window.api.relevanz.erfasse("person.gesucht", pid, { firmaId: id });
      }
    }, 1200);
    return () => clearTimeout(t);
  }, [suche, gefundenePersonen, id]);

  return (
    <div style={{ display: "grid", gap: "1.5rem" }}>
      <article className="panel">
        <h3 style={{ marginTop: 0 }}>Kontakte &amp; Personen</h3>
        <div className="kpi-grid">
          <KpiTile label="Telefonnummern">
            {numFmt.format(phones.length)}
          </KpiTile>
          <KpiTile label="E-Mail-Adressen">
            {numFmt.format(emails.length)}
          </KpiTile>
          <KpiTile label="Personen">
            {numFmt.format(Object.keys(byPerson).length)}
          </KpiTile>
        </div>
      </article>

      <TechStackPanel facts={companyFacts} belege={belege} />

      <FactGroup title="Telefon" kind="phone" facts={phones} belege={belege} />
      <FactGroup title="E-Mail" kind="email" facts={emails} belege={belege} />
      <FactGroup
        title="Adressen"
        kind="address"
        facts={addresses}
        belege={belege}
      />

      {Object.keys(byPerson).length > 0 && (
        <section>
          <div className="kontakt-suche__kopf">
            <h3 style={{ margin: 0 }}>
              Zugeordnete Personen (
              {suche.trim()
                ? `${numFmt.format(gefundenePersonen.length)} von ${numFmt.format(Object.keys(byPerson).length)}`
                : numFmt.format(Object.keys(byPerson).length)}
              )
            </h3>
            {/* Erst ab einer Handvoll Kontakte sichtbar: Bei drei Karten ist
                ein Suchfeld nur im Weg. */}
            {Object.keys(byPerson).length >= 6 && (
              <div className="kontakt-suche">
                <input
                  type="search"
                  className="kontakt-suche__feld"
                  placeholder="Name, Position, Abteilung, Kontakt …"
                  value={suche}
                  onChange={(e) => setSuche(e.target.value)}
                  aria-label="Ansprechpartner durchsuchen"
                />
                {suche && (
                  <button
                    type="button"
                    className="kontakt-suche__leeren"
                    onClick={() => setSuche("")}
                    title="Suche zurücksetzen"
                  >
                    <span className="visually-hidden">Suche zurücksetzen</span>
                    <XIcon size={14} />
                  </button>
                )}
              </div>
            )}
          </div>
          {suche.trim() && gefundenePersonen.length === 0 && (
            <p className="muted small" style={{ marginTop: "0.75rem" }}>
              Niemand gefunden. Gesucht wird in Name, Position, Abteilung,
              Kontaktdaten, Profilen sowie Herkunft und Rolle.
            </p>
          )}
          {/* v0.1.698 — nach Rolle sortiert statt nach Zufall: Die
              Geschaeftsleitung steht oben, Namen ohne Rolle unten. Der
              Rang wird aus dem Titel bestimmt und gilt damit fuer alle
              Quellen, auch fuer die, die nie bewertet wurden. */}
          <div className="grid-2">
            {gefundenePersonen.map(([pid, pf]) => (
              <PersonCard
                key={pid}
                personId={pid}
                facts={pf}
                companyId={id!}
                belege={belege}
                quellen={quellen}
                obsHerkunft={obsHerkunft}
                informiertAm={
                  data.personNotices?.find((n) => n.personId === pid)
                    ?.informedAt ?? null
                }
                leads={(data.personLeads ?? []).filter((l) => l.personId === pid)}
              />
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

/**
 * Render a fact's value as a clickable link when its `kind` (or content
 * sniff) maps to a URI scheme: phones → `tel:`, emails → `mailto:`,
 * addresses → Google Maps. Falls back to plain text otherwise.
 */
function FactValue({
  value,
  kind,
}: {
  value: string;
  kind?: "phone" | "email" | "address" | "url";
}) {
  const isPhone =
    kind === "phone" || (kind === undefined && looksLikePhone(value));
  const isEmail =
    kind === "email" || (kind === undefined && looksLikeEmail(value));
  // URL kind sniff: explicit `kind === "url"` (set on linkedinUrl /
  // xingUrl / websiteUrl fields) wins; otherwise auto-detect any
  // http(s) value so a stray URL in a generic fact still becomes
  // clickable. The explicit kind controls icon choice; the auto-
  // detected branch falls back to a generic globe.
  const isUrl =
    kind === "url" || (kind === undefined && looksLikeHttpUrl(value));
  if (isPhone) {
    return <a href={telHref(value)}>{value}</a>;
  }
  if (isEmail) {
    return <a href={mailHref(value)}>{value}</a>;
  }
  if (kind === "address") {
    const url = mapsHref([value]);
    return url ? (
      <a href={url} target="_blank" rel="noreferrer">
        {value}
      </a>
    ) : (
      <>{value}</>
    );
  }
  if (isUrl) {
    return (
      <ExternalLink href={value} className="fact-url">
        <UrlIcon href={value} />
        <span className="fact-url__label">{value}</span>
      </ExternalLink>
    );
  }
  return <>{value}</>;
}

function UrlIcon({ href }: { href: string }) {
  const host = (() => {
    try {
      return new URL(href).host.toLowerCase();
    } catch {
      return "";
    }
  })();
  if (/(^|\.)linkedin\.com$/.test(host)) return <LinkedInIcon size={14} />;
  if (/(^|\.)xing\.com$/.test(host)) return <XingIcon size={14} />;
  return <GlobeIcon size={14} />;
}

function looksLikeHttpUrl(value: string): boolean {
  if (!value) return false;
  return /^https?:\/\/[^\s]+$/i.test(value.trim());
}

// T3 (v0.1.509) — "Eingesetzte Systeme" aus der Datenschutzerklaerung.
// Fakten liegen als `tech:<kategorie>` an der Firma. Reihenfolge =
// Aussagekraft: CRM und Marketing sind das eigentliche Signal,
// Consent-/Hosting-Dienste eher Rauschen.
const TECH_KATEGORIE_LABEL: Record<string, string> = {
  crm: "CRM",
  erp: "ERP & Warenwirtschaft",
  buchhaltung: "Buchhaltung & Finanzen",
  produktivitaet: "Produktivität & Zusammenarbeit",
  marketing: "Marketing-Automation",
  support: "Support & Ticketing",
  shop: "Shop",
  hr: "HR & Recruiting",
  kommunikation: "Kommunikation",
  analytics: "Analyse & Tracking",
  zahlung: "Zahlung",
  hosting: "Hosting & Cloud",
  consent: "Einwilligungs-Verwaltung",
};
const TECH_REIHENFOLGE = [
  "crm",
  "erp",
  "buchhaltung",
  "marketing",
  "produktivitaet",
  "support",
  "shop",
  "hr",
  "kommunikation",
  "analytics",
  "zahlung",
  "hosting",
  "consent",
];

function TechStackPanel({
  facts,
  belege,
}: {
  facts: Fact[];
  belege: Map<string, string>;
}) {
  const tech = facts.filter(
    (f) => (f.field ?? "").startsWith("tech:") && f.status === "ACTIVE"
  );
  if (tech.length === 0) return null;

  const proKategorie = new Map<string, Fact[]>();
  for (const f of tech) {
    const kat = (f.field ?? "").slice("tech:".length);
    const arr = proKategorie.get(kat) ?? [];
    arr.push(f);
    proKategorie.set(kat, arr);
  }
  const sortiert = TECH_REIHENFOLGE.filter((k) => proKategorie.has(k)).concat(
    [...proKategorie.keys()].filter((k) => !TECH_REIHENFOLGE.includes(k))
  );

  return (
    <article className="panel">
      <h3 style={{ marginTop: 0 }}>
        Eingesetzte Systeme ({numFmt.format(tech.length)})
      </h3>
      <p className="muted" style={{ marginTop: 0, fontSize: 12 }}>
        Aus der Datenschutzerklärung der Firma — dort müssen Auftragsverarbeiter
        benannt werden. Eine Nennung belegt eine Geschäftsbeziehung, nicht
        zwingend den aktiven Betrieb: solche Seiten sind oft veraltet oder aus
        Vorlagen erzeugt.
      </p>
      <ul className="list">
        {sortiert.map((kat) => (
          <li key={kat} className="fact-row">
            <span className="muted">{TECH_KATEGORIE_LABEL[kat] ?? kat}:</span>
            <span className="fact-value">
              {(proKategorie.get(kat) ?? [])
                .map((f) => f.value ?? "")
                .filter(Boolean)
                .join(", ")}
            </span>
            <span className="fact-meta">
              {(() => {
                const erster = (proKategorie.get(kat) ?? [])[0];
                const obsId =
                  erster && typeof erster.lastObsId === "string"
                    ? erster.lastObsId
                    : null;
                const url = obsId ? belege.get(obsId) : undefined;
                return url ? <QuellenLink url={url} /> : null;
              })()}
            </span>
          </li>
        ))}
      </ul>
    </article>
  );
}

function FactGroup({
  title,
  facts,
  kind,
  belege,
}: {
  title: string;
  facts: Fact[];
  kind?: "phone" | "email" | "address";
  /** Fakt-Id → Belegseite (siehe belegKarte). */
  belege?: Map<string, string>;
}) {
  if (facts.length === 0) return null;
  return (
    <article className="panel">
      <h3 style={{ marginTop: 0 }}>
        {title} ({numFmt.format(facts.length)})
      </h3>
      <ul className="list">
        {facts.map((f, i) => (
          <li key={f.id ?? i} className="fact-row">
            <span className="fact-value">
              {f.value ? <FactValue value={f.value} kind={kind} /> : ""}
            </span>
            {/* Die interne Dedup-Normalform ("+495219426029") wird nicht
                mehr angezeigt — sie ist Technik, keine Information. */}
            <span className="fact-meta">
              {(() => {
                const obsId =
                  typeof f.lastObsId === "string" ? f.lastObsId : null;
                const url = obsId ? belege?.get(obsId) : undefined;
                return url ? <QuellenLink url={url} /> : null;
              })()}
              <StatusPill status={f.status} lastSeen={f.lastSeen} reason={f.deactivatedReason} />
              <ConfidenceBar confidence={f.confidence} />
            </span>
          </li>
        ))}
      </ul>
    </article>
  );
}

function PersonCard({
  facts,
  companyId,
  belege,
  quellen,
  obsHerkunft,
  personId,
  informiertAm = null,
  leads = [],
}: {
  facts: Fact[];
  companyId?: string;
  /** v0.1.508 — Fakt-Id → Belegseite (Telefon/E-Mail an der Person). */
  belege?: Map<string, string>;
  /** M4 — Beobachtungs-Id → Quelle (abgeleitete Adressen kennzeichnen). */
  quellen?: Map<string, string>;
  /** Beobachtungs-Id → Herkunftstext (Pruefdatum abgeleiteter Adressen). */
  obsHerkunft?: Map<string, string>;
  /** C1 — Person-ID (entityId der Personen-Fakten). */
  personId?: string;
  informiertAm?: string | null;
  /** PM-2026-0063 — Leads, aus denen diese Person bekannt ist (jüngster zuerst). */
  leads?: PersonLead[];
}) {
  // C1 — Herkunft, Art.-14-Hinweis, Informiert am, Loeschen.
  const qc = useQueryClient();
  const [herkunft, setHerkunft] = useState<string | null>(null);
  const [c1Notice, setC1Notice] = useState<string | null>(null);
  const [c1Busy, setC1Busy] = useState(false);
  const pid =
    personId ??
    (typeof facts[0]?.personId === "string"
      ? (facts[0].personId as string)
      : facts[0]?.entityId ?? "");
  const c1 = async (fn: () => Promise<void>) => {
    setC1Busy(true);
    setC1Notice(null);
    try {
      await fn();
    } catch (e) {
      setC1Notice(e instanceof Error ? e.message : String(e));
    } finally {
      setC1Busy(false);
    }
  };
  const zeigeHerkunft = () =>
    c1(async () => {
      if (herkunft) {
        setHerkunft(null);
        return;
      }
      const url = new URL(
        `/v1/persons/${encodeURIComponent(pid)}/herkunft`,
        getGatewayUrl()
      );
      url.searchParams.set("format", "markdown");
      const token = await window.api.auth.getAccessToken();
      const res = await fetch(url, {
        headers: token ? { authorization: `Bearer ${token}` } : {},
      });
      if (!res.ok) throw new Error(`Herkunft nicht abrufbar (${res.status})`);
      setHerkunft(await res.text());
    });
  const hinweisKopieren = () =>
    c1(async () => {
      const r = await gatewayFetch<{ text: string }>(
        `/v1/persons/${encodeURIComponent(pid)}/hinweis`
      );
      await navigator.clipboard.writeText(r.text);
      // Das staerkste Absichtssignal, das AVA kennt: Wer den Hinweis
      // kopiert, schreibt diese Person an.
      void window.api.relevanz.erfasse("person.hinweis", pid, { firmaId: companyId ?? null });
      setC1Notice("Art.-14-Hinweistext in die Zwischenablage kopiert.");
    });
  const informiert = () =>
    c1(async () => {
      await gatewayFetch(`/v1/persons/${encodeURIComponent(pid)}/informed`, {
        method: "POST",
        body: { channel: "manuell" },
      });
      setC1Notice("Als informiert markiert.");
      void qc.invalidateQueries({
        queryKey: ["company", companyId ?? "", "contacts"],
      });
    });
  const loeschen = () => {
    if (
      !window.confirm(
        `${
          facts.find((f) => f.field === "fullName")?.value ?? "Diese Person"
        } im gesamten Bestand löschen? Die Person wird für alle Organisationen entfernt und gegen erneute Erfassung gesperrt.`
      )
    )
      return;
    void c1(async () => {
      await gatewayFetch(`/v1/persons/${encodeURIComponent(pid)}`, {
        method: "DELETE",
        body: { reason: "Loeschwunsch" },
      });
      void qc.invalidateQueries({
        queryKey: ["company", companyId ?? "", "contacts"],
      });
    });
  };
  // WL4 — "Auf die Watchlist": nur wenn eine LinkedIn-Profil-URL
  // am Kontakt haengt; setzt companyId mit (direkter Firmen-Link
  // in den Watchlist-Alerts).
  const [wlNotice, setWlNotice] = useState<string | null>(null);
  const find = (field: string) => facts.find((f) => f.field === field);
  const name = find("fullName")?.value ?? "Unbekannte Person";
  const job = facts.find(
    (f) => f.field === "jobTitle" && f.status === "ACTIVE"
  );
  const dept = facts.find(
    (f) => f.field === "department" && f.status === "ACTIVE"
  );
  const xing = find("xingUrl");
  const linkedin = find("linkedinUrl");
  const herkunftsGruppen = quellenDerFakten(facts, quellen);
  // 2026-09-24 — "Firmenwebsite" fuehrt auf die Belegseite der Person.
  const herkunftsLinks = quellenMitBelegen(facts, quellen, belege);
  // Relevanz (docs/PLAN_RELEVANZ.md, 3.2): Was der Nutzer an dieser Person
  // TUT, sagt mehr als das, was ueber sie bekannt ist. Die Aufrufe sind
  // folgenlos, wenn die Erfassung aus ist, und werfen nie.
  const merke = (art: string) => {
    if (personId || facts[0]?.entityId) {
      void window.api.relevanz.erfasse(
        art,
        personId ?? (facts[0]?.entityId as string),
        { firmaId: companyId ?? null },
      );
    }
  };
  // Der Rang erklaert die Reihenfolge der Karten. Bei "Weitere" bleibt er
  // weg — ein Abzeichen an jeder zweiten Karte sagt nichts.
  const rang = rangFuerTitel(job?.value);

  // The producer emits one "Fact" row per observation, so a person
  // typically has 3-6 ACTIVE rows + a tail of INACTIVE history. Dumping
  // them all flooded the card. New treatment:
  //   1. Hide the identity-meta fields (name, identityKey, employmentCompanyId).
  //   2. Collapse ACTIVE rows by `field` — show the highest-confidence
  //      one inline. Sibling variants (e.g. two Abteilungs the
  //      reconciler couldn't merge) get bundled into one row with a
  //      "+N Varianten" disclosure.
  //   3. Move INACTIVE history into a <details> "Historie (N)" block.
  // v0.1.628 — Position/Abteilung stehen im Kopf der Karte, nicht nochmal als Zeile.
  // v0.1.723 — "Platz x von y" (websiteHervorhebung) ist ein Beleg fuer den
  // Einfluss-Vorschlag im Buying Center und die Sortierung, keine Auskunft
  // fuer die Karte; er bleibt im Herkunftsnachweis und in der Belegkette.
  const visibleFacts = facts.filter(
    (f) =>
      ![
        "fullName",
        "identityKey",
        "employmentCompanyId",
        "jobTitle",
        "department",
        "websiteHervorhebung",
      ].includes(f.field ?? "")
  );
  const activeFacts = visibleFacts.filter((f) => f.status === "ACTIVE");
  // 2026-10-12: deaktivierte Ableitungen (Bounce, fremde Domain, ersetzt) sind
  // keine Historie fuer die Karte; das Gateway filtert sie schon, hier zur Sicherheit.
  const inactiveFacts = visibleFacts.filter(
    (f) => f.status !== "ACTIVE" && !(f.field === "email" && (/^(pattern|zuordnung):/.test(String(f.lastSource ?? "")) || ["bounce", "fremde-domain", "zusammengefuehrt"].includes(String(f.deactivatedReason ?? "")))),
  );

  const activeGroups = (() => {
    const groups = new Map<string, Fact[]>();
    for (const f of activeFacts) {
      const key = f.field ?? "_other";
      const arr = groups.get(key) ?? [];
      arr.push(f);
      groups.set(key, arr);
    }
    // Within a group, sort by confidence desc so the inline-shown
    // representative is the most-confident one.
    for (const arr of groups.values()) {
      arr.sort((a, b) => (b.confidence ?? 0) - (a.confidence ?? 0));
    }
    // Iteration order = insertion order = source order, which keeps
    // the layout stable across renders.
    return Array.from(groups.entries());
  })();

  // Map a fact `field` → the link kind so contact rows on a person card
  // also dial / open mail / open maps / open URL with the right icon
  // and (for LinkedIn) the warning gate.
  const kindFor = (
    field?: string
  ): "phone" | "email" | "address" | "url" | undefined => {
    switch (field) {
      case "phone":
      case "mobilePhone":
        return "phone";
      case "email":
        return "email";
      case "address":
        return "address";
      case "linkedinUrl":
      case "xingUrl":
      case "websiteUrl":
      case "homepage":
      case "url":
        return "url";
      default:
        return undefined;
    }
  };

  const initialen = name
    .split(/\s+/)
    .filter((t) => t && !/^(dr|prof|dipl|ing)\.?$/i.test(t))
    .slice(0, 2)
    .map((t) => t.charAt(0).toUpperCase())
    .join("");
  const email = activeGroups.find(([f]) => f === "email")?.[1][0];
  const phone = activeGroups.find(
    ([f]) => f === "phone" || f === "mobilePhone"
  )?.[1][0];
  const reihenfolge = [
    "email",
    "phone",
    "mobilePhone",
    "address",
    "linkedinUrl",
    "xingUrl",
  ];
  const sortierteGruppen = [...activeGroups]
    .filter(([f]) => !["linkedinUrl", "xingUrl"].includes(f)) // Profile sind Icons im Kopf
    .sort(
      (a, b) =>
        (reihenfolge.indexOf(a[0]) === -1 ? 99 : reihenfolge.indexOf(a[0])) -
        (reihenfolge.indexOf(b[0]) === -1 ? 99 : reihenfolge.indexOf(b[0]))
    );
  const konfidenzFarbe = (c?: number): string =>
    c === undefined
      ? "var(--muted)"
      : c >= 0.8
      ? "#0f9d6f"
      : c >= 0.6
      ? "#d98e04"
      : "#c0392b";
  // Die Zeilen trugen bisher Unicode-Zeichen (U+2709 Briefumschlag,
  // U+260E Telefon). Die zeichnet jede Schrift anders und meist viel zu
  // zierlich — neben den SVG-Knoepfen der Karte sahen sie aus, als waeren
  // sie versehentlich verkleinert worden. Jetzt dieselben Glyphen wie oben.
  const iconFuer = (field: string) =>
    field === "email" ? (
      <MailIcon size={15} />
    ) : field === "phone" || field === "mobilePhone" ? (
      <PhoneIcon size={15} />
    ) : field === "address" ? (
      <HomeIcon size={15} />
    ) : (
      <DotIcon size={15} />
    );

  return (
    <article className="panel pc">
      <header className="pc__head">
        <div className="pc__avatar" aria-hidden="true">
          {initialen || "?"}
        </div>
        <div className="pc__ident">
          <h4 className="pc__name">{name}</h4>
          {leads.length > 0 && (
            <span className="pc__lead" title={leads.map((l) => leadHinweis(l)).join("\n")}>
              LinkedIn-Lead
            </span>
          )}
          {rang > 0 && (
            <span className="pc__rang" title="Nach Rolle eingeordnet — bestimmt die Reihenfolge der Karten">
              {RANG_TITEL[rang]}
            </span>
          )}
          {(job || dept || herkunftsGruppen.length > 0) && (
            <p className="pc__role">
              {job?.value}
              {/* Abteilung nur, wenn sie nicht bloss die Position wiederholt
                  („Consultant · Consultant“, Befund 2026-10-06). */}
              {job && dept && dept.value?.trim().toLowerCase() !== job.value?.trim().toLowerCase() ? ` · ${dept.value}` : !job ? dept?.value : ""}
              {herkunftsGruppen.length > 0 && (
                <>
                  {job || dept ? " · " : ""}
                  <span
                    className="pc__quelle"
                    title={`Gefunden über: ${herkunftsGruppen.join(", ")}`}
                  >
                    {herkunftsLinks.map((h, i) => (
                      <span key={h.gruppe}>
                        {i > 0 ? " · " : ""}
                        {h.url ? (
                          <ExternalLink href={h.url} className="pc__quelle-link" title={`Belegseite öffnen: ${h.url}`}>
                            {h.gruppe}
                          </ExternalLink>
                        ) : (
                          h.gruppe
                        )}
                      </span>
                    ))}
                  </span>
                </>
              )}
            </p>
          )}
          {informiertAm && (
            <span
              className="pc__informed"
              title="Information nach Art. 14 DSGVO dokumentiert"
            >
              Art. 14 informiert am{" "}
              {new Date(informiertAm).toLocaleDateString("de-DE")}
            </span>
          )}
        </div>
        <div className="pc__quick">
          {email?.value && (
            <a
              className="pc__iconbtn"
              href={`mailto:${email.value}`}
              title={`E-Mail an ${email.value}`}
              onClick={() => merke("person.mail")}
            >
              <span className="visually-hidden">E-Mail schreiben</span>
              <MailIcon size={18} />
            </a>
          )}
          {phone?.value && (
            <a
              className="pc__iconbtn"
              href={`tel:${String(phone.value).replace(/\s+/g, "")}`}
              title={`Anrufen: ${phone.value}`}
            >
              <span className="visually-hidden">Anrufen</span>
              <PhoneIcon size={18} />
            </a>
          )}
          {linkedin?.value && (
            <ExternalLink
              href={linkedin.value}
              className="pc__iconbtn pc__iconbtn--brand"
              title="LinkedIn-Profil öffnen"
              onOpen={() => merke("person.profil")}
            >
              <span className="visually-hidden">LinkedIn</span>
              <LinkedInIcon size={17} />
            </ExternalLink>
          )}
          {xing?.value && (
            <ExternalLink
              href={xing.value}
              className="pc__iconbtn pc__iconbtn--brand"
              title="XING-Profil öffnen"
              onOpen={() => merke("person.profil")}
            >
              <span className="visually-hidden">XING</span>
              <XingIcon size={17} />
            </ExternalLink>
          )}
          {linkedin?.value && linkedin.value.includes("/in/") && (
            <button
              type="button"
              className="pc__iconbtn"
              title="Öffentliche LinkedIn-Aktivität beobachten (Personen-Watchlist)"
              onClick={() =>
                void window.api.linkedin.watchlist
                  .add({
                    profileUrl: linkedin.value ?? "",
                    label: name,
                    companyId: companyId ?? null,
                    quelle: "kontakt",
                  })
                  .then((r) =>
                    setWlNotice(
                      "error" in r && r.error ? r.error : "Auf der Watchlist ✓"
                    )
                  )
              }
            >
              <span className="visually-hidden">Beobachten</span>
              <EyeIcon size={18} />
            </button>
          )}
        </div>
      </header>
      {wlNotice && <p className="pc__notice">{wlNotice}</p>}

      {sortierteGruppen.length > 0 ? (
        <ul className="pc__facts">
          {sortierteGruppen.map(([field, group]) => {
            const primary = group[0];
            if (!primary) return null;
            const variants = group.slice(1);
            const obsId =
              typeof primary.lastObsId === "string" ? primary.lastObsId : null;
            const quelleUrl = obsId ? belege?.get(obsId) : undefined;
            const pct =
              primary.confidence !== undefined
                ? Math.round(primary.confidence * 100)
                : null;
            return (
              <li key={field} className="pc__fact" title={fieldLabel(field)}>
                <span className="pc__fact-icon" aria-hidden="true">
                  {iconFuer(field)}
                </span>
                <span className="pc__fact-value">
                  {primary.value ? (
                    field === "employmentSince" ? (
                      <span title={fieldLabel(field)}>{seitText(primary.value)}</span>
                    ) : (
                      <FactValue value={primary.value} kind={kindFor(field)} />
                    )
                  ) : (
                    ""
                  )}
                  {variants.length > 0 && (
                    <PersonCardVariants
                      variants={variants}
                      kind={kindFor(field)}
                    />
                  )}
                </span>
                <span className="pc__fact-meta">
                  {field === "email" && (
                    <MoeglicheSchreibweisen evidence={obsId ? obsHerkunft?.get(obsId) : undefined} />
                  )}
                  {field === "email" && (
                    <AbgeleitetBadge
                      quellen={quellen}
                      obsId={obsId}
                      evidence={obsId ? obsHerkunft?.get(obsId) : undefined}
                    />
                  )}
                  {quelleUrl &&
                    ["phone", "mobilePhone", "email", "address"].includes(
                      field
                    ) && (
                      <ExternalLink
                        href={quelleUrl}
                        className="pc__src"
                        title={`Gefunden auf ${quelleUrl}`}
                      >
                        Quelle
                      </ExternalLink>
                    )}
                  {pct !== null && (
                    <span
                      className="pc__conf"
                      title={`Zuverlässigkeit ${pct} %`}
                      style={{
                        ["--pc-conf" as string]: konfidenzFarbe(
                          primary.confidence
                        ),
                      }}
                    >
                      <i />
                      {pct}%
                    </span>
                  )}
                </span>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="muted small">Keine Kontaktdaten hinterlegt.</p>
      )}

      <footer className="pc__foot">
        <details className="pc__more">
          <summary>Datenschutz &amp; Herkunft</summary>
          <div className="pc__more-actions">
            <button
              type="button"
              className="link"
              disabled={c1Busy}
              onClick={() => void zeigeHerkunft()}
              title="Herkunftsnachweis (Art. 15): alle Angaben mit Quelle, Beleg, Zeitpunkt"
            >
              {herkunft ? "Herkunft ausblenden" : "Herkunftsnachweis"}
            </button>
            <button
              type="button"
              className="link"
              disabled={c1Busy}
              onClick={() => void hinweisKopieren()}
              title="Vorformulierten Hinweistext nach Art. 14 DSGVO kopieren"
            >
              Art.-14-Hinweis kopieren
            </button>
            {!informiertAm && (
              <button
                type="button"
                className="link"
                disabled={c1Busy}
                onClick={() => void informiert()}
                title="Dokumentieren, dass die Person nach Art. 14 informiert wurde"
              >
                als informiert markieren
              </button>
            )}
            <button
              type="button"
              className="link pc__danger"
              disabled={c1Busy}
              onClick={loeschen}
              title="Person global löschen (Löschwunsch, Art. 17)"
            >
              Person löschen
            </button>
            {c1Notice && <span className="muted small">{c1Notice}</span>}
          </div>
          {herkunft && (
            <div className="pc__herkunft-huelle">
              <button
                type="button"
                className="pc__iconbtn pc__herkunft-kopieren"
                title="Herkunftsnachweis in die Zwischenablage kopieren"
                onClick={() => {
                  void navigator.clipboard
                    .writeText(herkunft)
                    .then(() => setC1Notice("Herkunftsnachweis in die Zwischenablage kopiert."))
                    .catch(() => setC1Notice("Kopieren nicht moeglich."));
                }}
              >
                <span className="visually-hidden">Herkunftsnachweis kopieren</span>
                <CopyIcon size={16} />
              </button>
              {/* remarkGfm: der Nachweis enthaelt eine Tabelle der
                  gespeicherten Angaben. Ohne das Plugin stand sie als
                  Rohtext mit Strichen und Pipes in der Karte. */}
              <div className="markdown pc__herkunft">
                <ReactMarkdown remarkPlugins={[remarkGfm]}>{herkunft}</ReactMarkdown>
              </div>
            </div>
          )}
        </details>
        {inactiveFacts.length > 0 && (
          <details className="pc__more">
            <summary>Frühere Angaben ({inactiveFacts.length})</summary>
            <ul className="pc__facts pc__facts--alt">
              {inactiveFacts.map((f, i) => (
                <li key={f.id ?? `inactive-${i}`} className="pc__fact">
                  <span className="pc__fact-icon" aria-hidden="true">
                    {iconFuer(f.field ?? "")}
                  </span>
                  <span className="pc__fact-value">
                    <span className="muted small">
                      {fieldLabel(f.field ?? "")}:{" "}
                    </span>
                    {f.value ? (
                      <FactValue value={f.value} kind={kindFor(f.field)} />
                    ) : (
                      ""
                    )}
                  </span>
                </li>
              ))}
            </ul>
          </details>
        )}
      </footer>
    </article>
  );
}

function PersonCardVariants({
  variants,
  kind,
}: {
  variants: Fact[];
  kind: "phone" | "email" | "address" | "url" | undefined;
}) {
  const [open, setOpen] = useState(false);
  if (variants.length === 0) return null;
  return (
    <span className="fact-variants">
      <button
        type="button"
        className="link fact-variants__toggle"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
      >
        {open
          ? "weniger"
          : `+${variants.length} Variante${variants.length === 1 ? "" : "n"}`}
      </button>
      {open && (
        <span className="fact-variants__list">
          {variants.map((v, i) => (
            <span key={v.id ?? i} className="fact-variants__item">
              {v.value ? <FactValue value={v.value} kind={kind} /> : ""}
            </span>
          ))}
        </span>
      )}
    </span>
  );
}

/** Relative deutsche Zeitangabe ("vor 3 Tagen"). */
function relTimeDe(iso?: string): string | null {
  if (!iso) return null;
  const ms = Date.now() - Date.parse(iso);
  if (!Number.isFinite(ms) || ms < 0) return null;
  const days = Math.floor(ms / 86_400_000);
  if (days === 0) return "heute";
  if (days === 1) return "gestern";
  if (days < 30) return `vor ${days} Tagen`;
  const months = Math.floor(days / 30);
  return months === 1 ? "vor 1 Monat" : `vor ${months} Monaten`;
}

// Ehrliches Badge statt "ACTIVE": Der Status ist keine Verifikation,
// sondern nur "zuletzt auf der Website gesehen und nicht verdraengt".
const DEAKTIVIERT_LABEL: Record<string, [string, string]> = {
  ersetzt: ["ersetzt", "Durch einen neueren Wert derselben Firma ersetzt."],
  bounce: ["unzustellbar", "Eine Unzustellbarkeitsmeldung hat diese Adresse entfernt."],
  ttl: ["nicht mehr gefunden", "Beim letzten Website-Crawl nicht mehr gefunden."],
  "fremde-domain": ["falsche Domain", "Abgeleitet aus der Adresse einer anderen Firma; bei der Bereinigung entfernt."],
  zusammengefuehrt: ["zusammengeführt", "Beim Zusammenführen doppelter Personen durch die vollere Angabe ersetzt."],
};

function StatusPill({
  status,
  lastSeen,
  reason,
}: {
  status?: string;
  lastSeen?: string;
  reason?: string | null;
}) {
  if (!status) return null;
  const active = status === "ACTIVE";
  const rel = relTimeDe(lastSeen);
  const grund = !active && reason ? DEAKTIVIERT_LABEL[reason] : undefined;
  const label = active ? (rel ? `gesehen ${rel}` : "aktuell") : (grund?.[0] ?? "veraltet");
  const title = active
    ? "Zuletzt beim Website-Crawl gefunden — keine inhaltliche Verifikation."
    : (grund?.[1] ?? "Beim letzten Crawl nicht mehr gefunden oder durch einen neueren Wert ersetzt.");
  return (
    <span className={`badge ${active ? "ok" : "warn"}`} title={title}>
      {label}
    </span>
  );
}

function ConfidenceBar({ confidence }: { confidence?: number }) {
  if (confidence == null) return null;
  const pct = Math.round(confidence * 100);
  return (
    <span
      className="confidence"
      title="Konfidenz aus der Beleglage: steigt, wenn derselbe Wert auf mehreren Seiten und aus mehreren Quellen bestätigt wurde."
    >
      <span className="confidence-track">
        <span className="confidence-fill" style={{ width: `${pct}%` }} />
      </span>
      <span className="muted" style={{ fontSize: 11 }}>
        {pct}%
      </span>
    </span>
  );
}

// v0.1.196 — KPI categorisation for the Jahresberichte panel.
//
// The publication producer's LLM returns a flat `kpis: [{name, value,
// period}]` array per publication. Visually it helps to group them by
// Bilanz-Kategorie so the user can scan "everything on the Aktiva
// side", "everything on the Passiva side", etc. Each tile gets a
// small coloured dot in the top-right; tiles are sorted by category
// in this fixed order so the same KPI category always appears in the
// same spot.
//
// The taxonomy is intentionally coarse (5 buckets) so most LLM names
// fall cleanly into one bucket without arguing over edge cases like
// "Rechnungsabgrenzungsposten" (which can technically be ARAP or
// PRAP). Unmatched names land in "sonstiges" with a grey dot.
type KpiCategory = "guv" | "aktiva" | "passiva" | "bilanzsumme" | "sonstiges";

/**
 * v0.1.197 — prefer the LLM-assigned category on the KPI object;
 * fall back to a name-heuristic only when the producer didn't fill
 * it (legacy rows extracted before v0.1.197). The heuristic is
 * intentionally narrow — it only catches the most obvious names so
 * unrecognised legacy KPIs land in "sonstiges" rather than being
 * mis-categorised.
 */
function resolveKpiCategory(kpi: {
  name: string;
  category?: string | null;
}): KpiCategory {
  const assigned = (kpi.category ?? "").toLowerCase();
  if (
    assigned === "bilanzsumme" ||
    assigned === "aktiva" ||
    assigned === "passiva" ||
    assigned === "guv" ||
    assigned === "sonstiges"
  ) {
    return assigned;
  }
  return kpiCategoryHeuristic(kpi.name);
}

function kpiCategoryHeuristic(name: string): KpiCategory {
  const n = (name || "").toUpperCase();
  // Bilanzsumme + Aktiva/Passiva-Summen — check first so they don't
  // get misrouted by the "SUMME PASSIVA"-includes-PASSIV match below.
  if (/BILANZSUMME|SUMME\s+AKTIVA|SUMME\s+PASSIVA|GESAMTKAPITAL/.test(n))
    return "bilanzsumme";
  // GuV: Jahresergebnis, Umsatz, Erlöse. Exclude "GEWINNVORTRAG"
  // (that's equity → passiva).
  if (
    /JAHRES(ÜBERSCHUSS|FEHLBETRAG|ERGEBNIS)|UMSATZ|ERLÖSE?|BETRIEBSERGEBNIS|ABSCHREIBUNGEN|MATERIAL(?:AUFWAND|KOSTEN)|PERSONAL(?:AUFWAND|KOSTEN)/.test(
      n
    )
  )
    return "guv";
  // Passiva (right side of balance sheet): equity components,
  // provisions, liabilities.
  if (
    /EIGENKAPITAL|GEZEICHNETES\s+KAPITAL|KAPITALR[ÜU]CKLAGE|GEWINNR[ÜU]CKLAGE|GEWINNVORTRAG|VERLUSTVORTRAG|R[ÜU]CKSTELLUNG|VERBINDLICHKEIT|ANLEIHE|DARLEHEN|GENUSSRECHTSKAPITAL|SONDERPOSTEN|FREMDKAPITAL/.test(
      n
    )
  )
    return "passiva";
  // Aktiva (left side): fixed assets, current assets, cash, inventory.
  if (
    /SACHANLAGE|IMMATERIELLE(?:N)?\s+VERMÖGEN|ANLAGEVERMÖGEN|FINANZANLAGEN|UMLAUFVERMÖGEN|FORDERUNG|KASSENBESTAND|GUTHABEN|BUNDESBANK|SCHECKS|VORR[ÄA]TE|WERTPAPIERE|BETEILIGUNG|GRUNDST[ÜU]CK/.test(
      n
    )
  )
    return "aktiva";
  // Default for everything we don't recognise (ARAP/PRAP, etc.).
  return "sonstiges";
}

function kpiCategoryLabel(cat: KpiCategory): string {
  switch (cat) {
    case "guv":
      return "GuV (Gewinn & Verlust)";
    case "aktiva":
      return "Aktiva (Vermögen)";
    case "passiva":
      return "Passiva (Eigen- & Fremdkapital)";
    case "bilanzsumme":
      return "Bilanzsumme";
    case "sonstiges":
      return "Sonstiges";
  }
}

const KPI_CATEGORY_ORDER: KpiCategory[] = [
  "bilanzsumme",
  "aktiva",
  "passiva",
  "guv",
  "sonstiges",
];

/**
 * v0.1.201 — drop KPI entries that belong to a different fiscal year
 * than the surrounding Jahresabschluss block. German Jahresabschlüsse
 * always include a prior-year comparison column (e.g. the 2024 report
 * lists both 31.12.2024 and 31.12.2023 figures), so without this
 * filter the user sees their 2023 numbers twice: once in the 2023
 * card and again in the 2024 card.
 *
 * We extract the first 4-digit year from the KPI's `period` string
 * and keep only those that match the publication's `year`. Defensive
 * fall-throughs:
 *   - publication has no year context → keep everything
 *   - KPI has no period string → keep (assume current year)
 *   - period doesn't contain a 4-digit year → keep
 */
function filterKpisToYear<T extends { name: string; value: string; period?: string | null }>(
  kpis: T[],
  pubYear: number | null
): T[] {
  // 2026-10-12: Vorjahreswerte stehen nicht mehr als eigene Zeile daneben
  // ("Konzern: Verbindlichkeiten gesamt" zweimal mit verschiedenen Betraegen),
  // sondern haengen an der Zeile des Berichtsjahres: "… (Vorjahr: …)". Die
  // Periode erkennt das Vorjahr am Jahr (Berichtsjahr − 1) oder am Wort
  // "Vorjahr" ("Vorjahr (Jahr nicht genannt)").
  const jahrVon = (k: T): number | null => {
    const m = String(k.period ?? "").match(/(?:19|20)\d{2}/g);
    return m ? parseInt(m[m.length - 1]!, 10) : null;
  };
  const istVorjahr = (k: T) => {
    const j = jahrVon(k);
    if (j != null) return pubYear != null && j < pubYear;
    return /vorjahr|vorperiode|previous/i.test(String(k.period ?? ""));
  };
  const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();
  const vorjahr = new Map<string, string>();
  for (const k of kpis) if (istVorjahr(k) && !vorjahr.has(norm(k.name))) vorjahr.set(norm(k.name), k.value);
  return kpis
    .filter((k) => {
      if (istVorjahr(k)) return false;
      const j = jahrVon(k);
      return pubYear == null || j == null || j === pubYear;
    })
    .map((k) => {
      const v = vorjahr.get(norm(k.name));
      return v && !/vorjahr/i.test(k.value) ? { ...k, value: `${k.value} (Vorjahr: ${v})` } : k;
    });
}

function sortKpisByCategory<
  T extends { name: string; category?: string | null }
>(kpis: T[]): T[] {
  // Stable sort by (category-index, original-position). Within a
  // category we preserve the LLM's natural order — the model usually
  // walks down the Bilanz so leaves things in a sensible reading
  // sequence.
  return kpis
    .map((k, idx) => ({
      kpi: k,
      catIdx: KPI_CATEGORY_ORDER.indexOf(resolveKpiCategory(k)),
      idx,
    }))
    .sort((a, b) => a.catIdx - b.catIdx || a.idx - b.idx)
    .map((x) => x.kpi);
}

function KpiCategoryLegend(): JSX.Element {
  return (
    <div className="kpi-cat-legend">
      {KPI_CATEGORY_ORDER.map((cat) => (
        <span key={cat}>
          <span className={`kpi-cat-dot kpi-cat-${cat}`} />
          {kpiCategoryLabel(cat)}
        </span>
      ))}
    </div>
  );
}

/**
 * v0.1.189 — paragraph-break the four standard Firmenprofil sections.
 *
 * The company-profile producer's LLM prompt asks for one Markdown
 * paragraph per section ("**Leistungen/Produkte:** …",
 * "**Anwendungsfälle:** …", "**Besonderheiten/USPs/Zertifikate:** …",
 * "**Tätigkeitsschwerpunkt:** …"). Pre-v0.1.189 the prompt did NOT
 * enforce a blank line between sections, so models often returned
 * one long flow paragraph. ReactMarkdown then renders it as a single
 * `<p>` and the bold labels disappear into the prose.
 *
 * This normaliser injects a blank line in front of each labelled
 * section after the first, so old profiles render with the same
 * layout as new ones. We match conservatively (only the four known
 * labels) so unrelated bold spans inside the prose aren't broken.
 */
function normaliseProfileMarkdown(raw: string): string {
  if (!raw) return raw;
  // Labels we treat as section starts. Trailing colon may be inside
  // or outside the bold span (the prompt evolved across versions);
  // match both.
  const labels = [
    "Leistungen/Produkte",
    "Anwendungsfälle",
    "Besonderheiten/USPs/Zertifikate",
    "Tätigkeitsschwerpunkt",
  ];
  const pattern = new RegExp(
    "(?:^|\\s)(\\*\\*(?:" +
      labels.map((l) => l.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|") +
      ")(?::?\\*\\*|\\*\\*:))",
    "g"
  );
  // Replace each occurrence with two newlines + the matched bold
  // label. Trim leading newlines that would render as an empty first
  // paragraph.
  return raw.replace(pattern, "\n\n$1").replace(/^\n+/, "");
}

function fieldLabel(field: string): string {
  const labels: Record<string, string> = {
    phone: "Telefon",
    mobilePhone: "Mobil",
    email: "E-Mail",
    address: "Adresse",
    fullName: "Name",
    jobTitle: "Position",
    department: "Abteilung",
    xingUrl: "XING",
    linkedinUrl: "LinkedIn",
    employmentSince: "Im Unternehmen seit",
    websiteBeschreibung: "Auf der Website",
    websiteHervorhebung: "Hervorhebung auf der Website",
  };
  return labels[field] ?? field;
}

/** "2015-03" → "seit März 2015 (10 Jahre)"; "2010" → "seit 2010 (16 Jahre)". */
export function seitText(wert: string, jetzt = new Date()): string {
  const m = /^(\d{4})(?:-(\d{2}))?$/.exec(wert.trim());
  if (!m) return wert;
  const jahr = Number(m[1]);
  const monat = m[2] ? Number(m[2]) : null;
  const wann = monat
    ? new Date(Date.UTC(jahr, monat - 1, 1)).toLocaleDateString("de-DE", { month: "long", year: "numeric", timeZone: "UTC" })
    : String(jahr);
  const monate = (jetzt.getUTCFullYear() - jahr) * 12 + (jetzt.getUTCMonth() + 1 - (monat ?? 1));
  const dauer =
    monate < 1 ? "diesen Monat" :
    monate < 12 ? `${monate} ${monate === 1 ? "Monat" : "Monate"}` :
    `${Math.floor(monate / 12)} ${Math.floor(monate / 12) === 1 ? "Jahr" : "Jahre"}`;
  return `seit ${wann} (${dauer})`;
}

function groupBy<T>(items: T[], key: (item: T) => string): Record<string, T[]> {
  return items.reduce((acc, it) => {
    const k = key(it);
    (acc[k] ??= []).push(it);
    return acc;
  }, {} as Record<string, T[]>);
}

// Insights — derived signals (industry position, company age) plus a
// latest-financials snapshot. The full per-publication stateOfAffairs
// narrative lives on the Financials tab now (one card per year), so we
// don't duplicate it here.

function InsightsTab({
  structured,
  profile,
  latest,
}: {
  structured?: StructuredContent;
  profile?: CompanyProfile;
  latest?: Publication;
}) {
  // Branche kommt aus dem NACE-Block im Firmenprofil (klassifiziert vom
  // company-profile-Producer LLM) — dieselbe Quelle wie der Übersicht-Tab.
  // Früher las dieser Tab fälschlich website.companySerp.category (= null
  // seit v0.1.59, da der LLM-Judge-Pfad keine places-category mehr liefert).
  const nace = parseNaceFromProfile(profile?.profile);
  const founding = structured?.foundingYear
    ? Number(structured.foundingYear)
    : null;
  const age =
    founding && Number.isFinite(founding)
      ? new Date().getFullYear() - founding
      : null;

  return (
    <div className="grid-2">
      <article className="panel">
        <h3 style={{ marginTop: 0 }}>Erkenntnisse</h3>
        <dl className="tx-summary">
          <div>
            <dt>Branche</dt>
            <dd title={nace ? `NACE ${nace.code} (WZ 2008)` : undefined}>
              {nace?.name ?? ""}
            </dd>
          </div>
          <div>
            <dt>Firmenalter</dt>
            <dd>{age != null ? `${age} Jahre am Markt` : ""}</dd>
          </div>
          <div>
            <dt>Unternehmensgegenstand</dt>
            <dd>{structured?.corporatePurpose ?? ""}</dd>
          </div>
        </dl>
      </article>

      <article className="panel">
        <h3 style={{ marginTop: 0 }}>Aktuelle Finanzen</h3>
        {latest ? (
          <dl className="tx-summary">
            <div>
              <dt>Letztes Berichtsjahr</dt>
              <dd>
                {latest.year ?? ""} <KonzernBadge pub={latest} kurz />
              </dd>
            </div>
            <div>
              <dt>Mitarbeiter</dt>
              <dd>
                {latest.employeeCount != null
                  ? numFmt.format(latest.employeeCount)
                  : ""}
              </dd>
            </div>
            {/* Finanz-Volumina (Umsatz/Erlöse/Bilanzsumme) ausgeblendet:
                Producer-Side ist die LLM-Numeric-Extraktion seit Jan 2026
                deaktiviert wegen Halluzinations-Drift. Sobald Workstream A
                den Regex-first/LLM-fallback Pfad gebaut hat, wieder
                einblenden. */}
          </dl>
        ) : (
          <p className="muted">Noch keine Veröffentlichungen.</p>
        )}
      </article>
    </div>
  );
}

function BulletList({ title, items }: { title: string; items?: string[] }) {
  if (!items || items.length === 0) return null;
  return (
    <>
      <h4>{title}</h4>
      <ul>
        {items.map((b, i) => (
          <li key={i}>{b}</li>
        ))}
      </ul>
    </>
  );
}

function topicLabel(t?: string | null): string {
  switch ((t ?? "").toUpperCase()) {
    case "ECONOMIC_STATE":
      return "Wirtschaftslage";
    case "FORECAST":
      return "Prognose";
    case "ALL":
      return "Gesamtüberblick";
    default:
      return t ?? "";
  }
}

function JobsTab({ jobs, karriere }: { jobs: JobPosting[]; karriere: Website["karriere"] }) {
  const [expanded, setExpanded] = useState(false);
  // Leistungen aus Karriereseite und Anzeigen zusammen, Karriereseite zuerst.
  const leistungen = [...new Set([...(karriere?.benefits ?? []), ...jobs.flatMap((j) => j.benefits ?? [])])];
  if (jobs.length === 0 && leistungen.length === 0)
    return <p className="muted">Noch keine Stellenanzeigen.</p>;
  const more = jobs.length > 4;
  const shown = expanded ? jobs : jobs.slice(0, 4);
  return (
    <>
      {leistungen.length > 0 && (
        <article className="panel" style={{ marginBottom: 12 }}>
          <h3 style={{ marginTop: 0 }}>Was die Firma Beschäftigten bietet</h3>
          <ul className="chips">
            {leistungen.map((l) => (
              <li key={l} className="chip">{l}</li>
            ))}
          </ul>
          <p className="muted" style={{ fontSize: 12, marginBottom: 0 }}>
            {karriere?.quelleUrl ? (
              <>Laut <a href={karriere.quelleUrl} target="_blank" rel="noreferrer">Karriereseite</a>{jobs.some((j) => (j.benefits ?? []).length > 0) ? " und Stellenanzeigen" : ""}.</>
            ) : (
              "Laut Stellenanzeigen."
            )}
            {karriere?.auszug ? ` „${karriere.auszug}“` : ""}
          </p>
        </article>
      )}
      {jobs.length === 0 && <p className="muted">Noch keine einzelnen Stellenanzeigen.</p>}
      <div className="grid-2">
        {shown.map((j, i) => (
          <article key={i} className="panel">
            <h3 style={{ marginTop: 0 }}>{j.title ?? "Ohne Titel"}</h3>
            <p className="muted" style={{ fontSize: 12, marginTop: 0 }}>
              {[
                j.location,
                j.workingModel,
                j.releaseDate ? fmtDate(j.releaseDate) : null,
              ]
                .filter(Boolean)
                .join(" · ")}
            </p>
            {j.sourceUrl && (
              <p>
                <a href={j.sourceUrl} target="_blank" rel="noreferrer">
                  Quelle: {hostVon(j.sourceUrl)} ↗
                </a>
              </p>
            )}
            {j.description && <p>{j.description}</p>}
            {Array.isArray(j.requirements) && j.requirements.length > 0 && (
              <>
                <h4>Anforderungen</h4>
                <ul>
                  {j.requirements.map((r, k) => (
                    <li key={k}>{r}</li>
                  ))}
                </ul>
              </>
            )}
            {Array.isArray(j.benefits) && j.benefits.length > 0 && (
              <>
                <h4>Leistungen</h4>
                <ul className="chips">
                  {j.benefits.map((b, k) => (
                    <li key={k} className="chip">{b}</li>
                  ))}
                </ul>
              </>
            )}
            {Array.isArray(j.technologies) && j.technologies.length > 0 && (
              <>
                <h4>Technologien</h4>
                <ul className="chips">
                  {j.technologies.map((t, k) => (
                    <li key={k} className="chip">
                      {t}
                    </li>
                  ))}
                </ul>
              </>
            )}
          </article>
        ))}
      </div>
      {more && (
        <div style={{ marginTop: "0.75rem" }}>
          <button
            type="button"
            className="tab"
            onClick={() => setExpanded((p) => !p)}
          >
            {expanded ? "Weniger anzeigen" : `Alle anzeigen (${jobs.length})`}
          </button>
        </div>
      )}
    </>
  );
}

