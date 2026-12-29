import {
  InsolvenzBadge,
  LandBadge,
  RegisterStatusBadge,
  registerZeile,
} from "../components/RegisterStatusBadge";
import { InsolvenzAbschnitt } from "../components/InsolvenzAbschnitt";
import { VerflechtungenTab } from "../components/VerflechtungenTab";
import { KundenTab, type Kunde } from "../components/KundenTab";
import { ZeitachseTab } from "../components/ZeitachseTab";
import { Uebersicht } from "../components/firma/Uebersicht";
import { Finanzen } from "../components/firma/Finanzen";
import { KopfzahlenZeile } from "../components/firma/Kopfzahlen";
import { Netzprofile } from "../components/firma/Netzprofile";
import { AngabenBelege, AngabenZeile, Initialen, PruefHinweis, RangMarke, RegisterKarte, RegisterZeile } from "../components/firma/Personenkarte";
import { RechercheTab, type DeepResearch, type FokusBefund, type JobPosting, type Karriere } from "../components/firma/Recherche";
import type { Publikation } from "../lib/finanzen";
import { firmenPersonen, personFinden, personenAngaben, personRang, registerName, rolleText, type EntscheiderPerson, type FirmenPerson, type KartenAngaben, type KontaktPerson, type Registerperson } from "../lib/firma-personen";
import { Globe, MessageCircle } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useFeature } from "../store/policy";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import { useFirmenZustand, firmaAktivieren } from "../api/firmen-zustand";
import { AktivierenDialog, type AktivierenAnfrage } from "../components/AktivierenDialog";
import { getGatewayUrl } from "../store/config";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { gatewayFetch, GatewayError } from "../api/gateway";
import {
  fmtDate,
  telHref,
  mailHref,
  mapsHref,
  looksLikeEmail,
  looksLikePhone,
} from "../lib/format";
import { parseNaceFromProfile } from "../../../shared/nace-divisions";
import { ExternalLink } from "../components/ExternalLink";
import { FirmenLogo, LogoZeile, logoFuerFlaeche, type FirmenLogos } from "../components/FirmenLogo";

/** Logo im Kopf der Firmenansicht: so hoch wie Name und Registerzeile zusammen. */
const KOPF_LOGO = 40;
import { quellenDerFakten, quellenMitBelegen } from "./kontakt-quellen";
import { RANG_TITEL } from "./kontakt-rang";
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
import { adressZeilen } from "../../../shared/adresse";

// Firmenansicht (docs/PLAN_FIRMENSEITE.md): Kopf mit den wichtigsten Zahlen, darunter hoechstens
// acht Reiter. Jede Angabe steht genau einmal. Uebersicht, Finanzen und Recherche liegen in
// components/firma/, die Personenkarten hier. Alle Daten der Reiter laden beim Oeffnen: Erst dann
// steht fest, welche Reiter es gibt und was ihre Zaehler sagen.

type Reiter = "uebersicht" | "personen" | "finanzen" | "recherche" | "referenzen" | "verflechtungen" | "buyingcenter" | "zeitachse";

const REITER: Array<{ key: Reiter; label: string }> = [
  { key: "uebersicht", label: "Übersicht" },
  { key: "personen", label: "Personen" },
  { key: "finanzen", label: "Finanzen" },
  { key: "recherche", label: "Recherche" },
  { key: "referenzen", label: "Referenzen & Partner" },
  { key: "verflechtungen", label: "Verflechtungen" },
  { key: "buyingcenter", label: "Buying Center" },
  { key: "zeitachse", label: "Zeitachse" },
];
/** Namen aus frueheren Fassungen (bis v0.1.1020) und aus der Web-App. */
const FRUEHER: Record<string, Reiter> = {
  management: "personen",
  geschaeftsfuehrung: "personen",
  contacts: "personen",
  kontakte: "personen",
  financials: "finanzen",
  jobs: "recherche",
  expansion: "recherche",
  fokus: "recherche",
  kunden: "referenzen",
};
/** Der Reiter steht in der Adresse („#personen“): So fuehren Links direkt hin, und Zurueck landet wieder dort. */
function reiterAus(hash: string): Reiter {
  const h = hash.replace(/^#/, "").toLowerCase();
  return REITER.find((r) => r.key === h)?.key ?? FRUEHER[h] ?? "uebersicht";
}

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
  managingDirectors?: Registerperson[];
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

interface Website {
  website?: WebsiteCore | null;
  /** Firmenlogos (docs/PLAN_FIRMENLOGOS.md): Zeichen und Wortmarke, Bild ueber ava-logo://<sha256>. */
  logos?: FirmenLogos;
  /** Fokus-Themen (docs/PLAN_THEMEN.md): Befund je Thema. */
  themen?: FokusBefund[];
  companySerp?: CompanySerp | null;
  deepResearches?: DeepResearch[];
  jobPostings?: JobPosting[];
  karriere?: Karriere | null;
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
        ? `Quelle: ${pfad.length > 28 ? `${pfad.slice(0, 27)}…` : pfad}`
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

// ---- Page ------------------------------------------------------------------

export function CompanyDetail() {
  const { id } = useParams<{ id: string }>();
  const { hash } = useLocation();
  const navigate = useNavigate();
  const gewaehlt = reiterAus(hash);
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
  const publications = useTabQuery<{ items: Publikation[] }>(
    "publications",
    id!,
    `/v1/companies/${id}/publications`,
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

  // Register und Kontakte als eine Liste: jede Person einmal (lib/firma-personen.ts).
  const personen = useMemo(
    () => firmenPersonen(structured.data?.managingDirectors ?? [], kontaktPersonen(contactFallback.data, id)),
    [structured.data, contactFallback.data, id],
  );
  const pubs = publications.data?.items ?? [];
  const fokusBefunde = website.data?.themen ?? [];

  // Ein Reiter ohne Inhalt ist eine Einladung ins Leere: Er erscheint nur, wenn etwas
  // dahintersteht. Ausnahmen sind die Reiter, in denen man etwas anstoesst (Recherche,
  // Verflechtungen, Zeitachse mit der Notiz-Eingabe): Waeren sie leer verborgen, gaebe
  // es keinen Weg, sie zu fuellen.
  //
  // Dafuer muessen die Daten ALLER Reiter schon beim Oeffnen vorliegen —
  // das tun sie: Die Abfragen oben laufen samt und sonders im Elternteil.
  const sichtbar: Record<Reiter, boolean> = {
    uebersicht: true,
    personen: personen.length > 0 || (contactFallback.data?.companyFacts ?? []).length > 0,
    finanzen: !istAt && pubs.length > 0,
    recherche: true,
    referenzen: (kunden.data?.items ?? []).length > 0,
    verflechtungen: verflechtungenSichtbar,
    buyingcenter: buyingcenterErlaubt && eigenesBcId !== null,
    zeitachse: true,
  };
  const zaehler: Partial<Record<Reiter, number>> = {
    personen: personen.length,
    finanzen: pubs.length,
    recherche: (website.data?.jobPostings ?? []).length + (website.data?.deepResearches ?? []).length + fokusBefunde.filter((b) => b.status === "gefunden").length,
    referenzen: (kunden.data?.items ?? []).length,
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

  // Fuehrt der Link auf einen Reiter, den es hier nicht gibt, steht dort die Uebersicht.
  const tab: Reiter = !tabsBereit || sichtbar[gewaehlt] ? gewaehlt : "uebersicht";
  const reiterAnfangRef = useRef<HTMLDivElement | null>(null);
  const [leisteKlebt, setLeisteKlebt] = useState(false);
  useEffect(() => {
    const anfang = reiterAnfangRef.current;
    if (!anfang) return;
    const waechter = new IntersectionObserver(
      ([e]) => setLeisteKlebt(Boolean(e && !e.isIntersecting && e.rootBounds && e.boundingClientRect.top < e.rootBounds.top)),
      { root: anfang.closest("main") },
    );
    waechter.observe(anfang);
    return () => waechter.disconnect();
  }, [ruhend]);
  const oeffne = (ziel: string) => {
    const r = reiterAus(ziel);
    navigate({ hash: r === "uebersicht" ? "" : r }, { replace: true });
    // Die Leiste klebt oben: Nach dem Wechsel beginnt der neue Reiter an seinem Anfang.
    const anfang = reiterAnfangRef.current;
    const flaeche = anfang?.closest("main");
    if (anfang && flaeche && anfang.getBoundingClientRect().top < flaeche.getBoundingClientRect().top) anfang.scrollIntoView({ block: "start" });
  };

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
  // Kopf: Name mit Marken und Registerzeile; mit Logo stehen beide als Block neben der Logo-Flaeche
  // (Grossbuchstabe oben bis Grundlinie unten so hoch wie das Logo, Befund Joyce 2026-11-27).
  const firmenName = structured.data?.name ?? summary.data?.name;
  const mitLogo = Boolean(logoFuerFlaeche(website.data?.logos, { groesse: KOPF_LOGO, breit: true }));
  const registerText = summary.data ? registerZeile(summary.data) : null;
  const websiteUrl = website.data?.website?.url ?? website.data?.companySerp?.url ?? contactFallback.data?.websiteUrl ?? profile.data?.url ?? null;
  const firmenFakten = (contactFallback.data?.companyFacts ?? []).filter((f) => f.entityType === "COMPANY");
  const telefon = website.data?.companySerp?.phone?.trim() || firmenFakten.find((f) => f.field === "phone" && f.status === "ACTIVE" && f.value)?.value || null;
  const bewertung = website.data?.companySerp?.rating;
  // Ein Verfahren steht ueber allem; ohne Verfahren genuegt die Pruefzeile unter der Uebersicht.
  const insolvent = Boolean(summary.data?.insolvencyStatus) && summary.data?.insolvencyStatus !== "NONE";
  const insolvenz = <InsolvenzAbschnitt companyId={id!} status={summary.data?.insolvencyStatus} country={summary.data?.country} />;
  const besprechen = () =>
    navigate("/chat", {
      state: { prefill: `Was weißt du über [${(firmenName ?? id ?? "").replace(/[[\]]/g, "")}](company:${id})? Fasse das Wichtigste für den Vertrieb zusammen und schlag einen nächsten Schritt vor.` },
    });
  const kopfName = (
    <>
          {firmenName ?? "Firma"}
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
            name={firmenName}
            ort={summary.data?.location ?? structured.data?.city}
            uebernommen={uebernommen}
            companyId={id}
            vorne={
              <>
                {!ruhend && (
                  <button type="button" className={uebernommen ? "primary" : "btn"} onClick={besprechen} title="Öffnet den Chat mit einer vorbereiteten Frage zu dieser Firma">
                    <MessageCircle size={15} aria-hidden /> Mit AVA besprechen
                  </button>
                )}
                {websiteUrl && (
                  <a className="btn" href={websiteUrl} target="_blank" rel="noreferrer" title={websiteUrl}>
                    <Globe size={15} aria-hidden /> Website
                  </a>
                )}
              </>
            }
          />
        </div>
        {mitLogo && <ThemaHinweis companyId={id} />}
        {!ruhend && <Netzprofile links={website.data?.website?.socialLinks} />}

        {!ruhend && <KopfzahlenZeile pubs={istAt ? [] : pubs} standort={publications.isLoading ? null : (adresse?.zeilen.at(-1) ?? null)} />}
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

      {/* ---- Reiter ------------------------------------------------------- */}
      {!ruhend && <div ref={reiterAnfangRef} />}
      {!ruhend && (
      <nav className={`tabs tabs--firma${leisteKlebt ? " tabs--klebt" : ""}`} ref={reiterLeisteRef}>
        {/* Bis die Daten da sind, bleibt die Leiste leer, behaelt aber ihre
            Hoehe — sonst springt der Inhalt darunter. */}
        {tabsBereit &&
          REITER.filter((r) => sichtbar[r.key]).map((r) => (
          <button
            key={r.key}
            type="button"
            className={`tab ${tab === r.key ? "active" : ""}`}
            aria-current={tab === r.key ? "page" : undefined}
            onClick={() => oeffne(r.key)}
          >
            {r.label}
            {(zaehler[r.key] ?? 0) > 0 && <span className="tab__zahl">{numFmt.format(zaehler[r.key]!)}</span>}
          </button>
          ))}
      </nav>
      )}

      {!ruhend && (
      <div className="tab-body">
        {tab === "uebersicht" && insolvent && insolvenz}
        {tab === "uebersicht" && (
          <Uebersicht
            companyId={id!}
            companyName={firmenName ?? ""}
            country={summary.data?.country ?? null}
            registerType={summary.data?.registerType ?? null}
            rechtsform={structured.data?.legalForm || summary.data?.legalForm || null}
            profil={profile.data}
            profilText={profile.data?.profile ? ohneBranchenzeile(normaliseProfileMarkdown(profile.data.profile)) : null}
            gegenstand={structured.data?.corporatePurpose?.trim() || null}
            kapital={structured.data?.shareCapital ?? null}
            gruendungsjahr={structured.data?.foundingYear ?? null}
            adresse={adresse}
            websiteUrl={websiteUrl}
            telefon={telefon}
            bewertung={bewertung != null ? { note: Number(bewertung).toLocaleString("de-DE"), anzahl: website.data?.companySerp?.reviewCount ?? null } : null}
            pubs={istAt ? [] : pubs}
            personen={personen}
            laedt={!tabsBereit}
            an={datenErlaubt}
            onReiter={oeffne}
            fuss={insolvent ? null : insolvenz}
            zusatz={<TechStackPanel facts={firmenFakten} belege={belegKarte(contactFallback.data?.companyObservations)} />}
          />
        )}
        {tab === "personen" && (
          <PersonenTab
            id={id!}
            personen={personen}
            data={contactFallback.data}
            laedt={!tabsBereit}
            fehler={contactFallback.error instanceof GatewayError && contactFallback.error.status === 404 ? null : (contactFallback.error?.message ?? null)}
            country={summary.data?.country ?? null}
            kontakteErlaubt={kontakteErlaubt}
          />
        )}
        {tab === "finanzen" && <Finanzen pubs={pubs} />}
        {tab === "recherche" && (
          <RechercheTab
            companyId={id!}
            jobs={website.data?.jobPostings ?? []}
            karriere={website.data?.karriere ?? null}
            expansion={website.data?.deepResearches ?? []}
            befunde={fokusBefunde}
            themen={fokusThemen.data ?? []}
          />
        )}
        {tab === "referenzen" && (
          <KundenTab items={kunden.data?.items ?? []} onFertig={() => void kunden.refetch()} />
        )}
        {tab === "zeitachse" && (
          <ZeitachseTab
            id={id!}
            name={summary.data?.name ?? null}
            country={summary.data?.country ?? null}
            websiteUrl={contactFallback.data?.websiteUrl ?? null}
            an={datenErlaubt}
            onReiter={oeffne}
          />
        )}
        {tab === "verflechtungen" && verflechtungenSichtbar && <VerflechtungenTab id={id!} name={summary.data?.name ?? null} />}
        {tab === "buyingcenter" && eigenesBcId && <BuyingCenterKarte id={eigenesBcId} />}
      </div>
      )}
    </section>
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

/** Personen aus den Kontakten. Eintraege ohne Namen kann man weder anschreiben noch zuordnen, sie bleiben draussen. */
function kontaktPersonen(contact: CompanyContact | undefined, companyId: string | undefined): KontaktPerson[] {
  const jePerson = groupBy(
    nurRollenDieserFirma(contact?.companyFacts ?? [], companyId).filter((f) => f.entityType === "PERSON"),
    (f) => f.entityId ?? "?",
  );
  return Object.entries(jePerson).flatMap(([id, facts]) => {
    const name = facts.find((f) => f.field === "fullName")?.value?.trim();
    if (!name) return [];
    const aktiv = (feld: string) => facts.find((f) => f.field === feld && f.status === "ACTIVE")?.value?.trim() || null;
    return [{ id, name, titel: aktiv("jobTitle"), profil: aktiv("linkedinUrl") }];
  });
}

/**
 * Reiter „Personen“: oben, wer im Register steht (Vertretungsorgan zuerst, mit Kontaktdaten, wenn
 * AVA sie kennt), darunter alle weiteren Ansprechpartner nach Rolle, am Ende die zentralen
 * Kontaktdaten der Firma. Alle Personen haben dieselbe Karte, auch die ohne Kontaktdaten.
 */
function PersonenTab({
  id,
  personen,
  data,
  laedt,
  fehler,
  country,
  kontakteErlaubt,
}: {
  id: string;
  personen: FirmenPerson[];
  data?: CompanyContact;
  laedt: boolean;
  fehler: string | null;
  country: string | null;
  kontakteErlaubt: boolean;
}) {
  const [suche, setSuche] = useState("");
  const qc = useQueryClient();
  // Aus der Heute-Liste und den Kontaktstrecken: „?person=<Kontakt-Id>&name=<Name>“ zeigt genau diese
  // Karte (PM-2026-0099). Der Name hilft, wenn der Kontakt inzwischen zusammengefuehrt ist.
  const { search } = useLocation();
  const ausLink = new URLSearchParams(search);
  const [gesuchteId, gesuchterName] = [ausLink.get("person"), ausLink.get("name")];
  const gesucht = gesuchterName ?? gesuchteId;
  const gemeint = useMemo(() => {
    if (laedt) return null;
    return (gesuchteId ? personFinden(personen, gesuchteId) : null) ?? (gesuchterName ? personFinden(personen, gesuchterName) : null);
  }, [gesuchteId, gesuchterName, laedt, personen]);
  const flaeche = useRef<HTMLDivElement>(null);
  const gemeintSchluessel = gemeint?.schluessel ?? null;
  useEffect(() => {
    if (!gemeintSchluessel) return;
    flaeche.current?.querySelector(`[data-person="${CSS.escape(gemeintSchluessel)}"]`)?.scrollIntoView({ block: "center" });
  }, [gemeintSchluessel, gesucht]);
  const zusammenfuehren = async (personId: string, andere: { id: string }) => {
    await gatewayFetch(`/v1/companies/${encodeURIComponent(id)}/contacts/zusammenfuehren-bestaetigt`, { method: "POST", body: { personId, andereId: andere.id } });
    await qc.invalidateQueries({ queryKey: ["company", id, "contacts"] });
  };
  // Alter, Dauer und Beteiligung aus derselben Quelle wie die Heute-Liste. Die Abfrage liest nur;
  // fehlende Registerdaten holt sie nicht nach. Scheitert sie, fehlen die Angaben auf den Karten.
  const entscheider = useQuery<{ personen?: EntscheiderPerson[] }>({
    queryKey: ["company", id, "entscheider"],
    queryFn: () => gatewayFetch(`/v1/companies/${encodeURIComponent(id)}/entscheider`),
    enabled: /^[A-Z0-9]+_HR[AB]_/.test(id) && personen.some((p) => p.register),
    retry: false,
    staleTime: 5 * 60_000,
  });
  const angaben = useMemo(() => personenAngaben(personen, entscheider.data?.personen ?? [], registerName(country)), [personen, entscheider.data, country]);
  const facts = useMemo(() => nurRollenDieserFirma(data?.companyFacts ?? [], id), [data, id]);
  // Angaben je Karte: Wer doppelt angelegt ist, bringt die Angaben aller Eintraege mit.
  const jePerson = useMemo(() => {
    const jeKontakt = groupBy(facts.filter((f) => f.entityType === "PERSON"), (f) => f.entityId ?? "?");
    return Object.fromEntries(personen.flatMap((p) => (p.kontaktId ? [[p.kontaktId, [p.kontaktId, ...p.weitereIds].flatMap((x) => jeKontakt[x] ?? [])]] : []))) as Record<string, Fact[]>;
  }, [facts, personen]);
  // v0.1.508 — Belegseiten je Fakt (Telefon/E-Mail/Adresse). Kommt aus
  // den ohnehin mitgelieferten Beobachtungen.
  const belege = useMemo(() => belegKarte(data?.companyObservations), [data]);
  const quellen = useMemo(() => quellenKarte(data?.companyObservations), [data]);
  const obsHerkunft = useMemo(() => herkunftKarte(data?.companyObservations), [data]);

  // Die Kontakte liegen vollstaendig vor — gesucht wird deshalb im Fenster,
  // ohne Abfrage. Durchsucht werden Name, Position, Abteilung, Kontaktdaten,
  // Profil-Adressen sowie Herkunft und Rolleneinordnung: So findet "linkedin"
  // alle ueber LinkedIn gefundenen und "leitung" die Fuehrungsebene.
  const wert = (pf: Fact[], feld: string) =>
    pf.find((f) => f.field === feld && f.status === "ACTIVE")?.value ??
    pf.find((f) => f.field === feld)?.value;
  const gefunden = useMemo(() => {
    const bewertet = personen.map((p) => {
      const pf = p.kontaktId ? (jePerson[p.kontaktId] ?? []) : [];
      const rang = personRang(p.titel, p.register);
      return {
        p,
        rang,
        punkte: bewerte(
          [
            { wert: p.name, gewicht: 3 },
            { wert: p.titel ?? undefined, gewicht: 2 },
            { wert: p.register ? (rolleText(p.register) ?? undefined) : undefined, gewicht: 2 },
            { wert: wert(pf, "department"), gewicht: 1.5 },
            { wert: wert(pf, "email"), gewicht: 1.5 },
            { wert: wert(pf, "phone"), gewicht: 1 },
            { wert: wert(pf, "linkedinUrl"), gewicht: 1 },
            { wert: wert(pf, "xingUrl"), gewicht: 1 },
            { wert: quellenDerFakten(pf, quellen).join(" "), gewicht: 1 },
            { wert: p.kontaktId ? RANG_TITEL[rang] : undefined, gewicht: 1 },
          ],
          suche,
        ),
      };
    });
    const treffer = bewertet.filter((x) => x.punkte > 0);
    // Ohne Eingabe bleibt die gewohnte Ordnung: Register in seiner Reihenfolge, Kontakte nach
    // Rolle. Mit Eingabe zaehlt zuerst die Trefferguete — wer sucht, will das Gesuchte oben sehen.
    const sucht = Boolean(suche.trim());
    return treffer
      .sort((a, b) => (sucht ? b.punkte - a.punkte : 0) || (a.p.register && b.p.register && !sucht ? 0 : b.rang - a.rang || a.p.name.localeCompare(b.p.name, "de")))
      .map((x) => x.p);
  }, [personen, jePerson, suche, quellen]);

  // Relevanz (docs/PLAN_RELEVANZ.md, 3.2): Wer sucht und wenige Treffer
  // bekommt, hat genau die gemeint — dieselbe Regel wie bei
  // Werkzeugergebnissen. Eine Eingabe, die halbe Belegschaften trifft, ist
  // ein Durchblaettern und zaehlt nicht.
  //
  // Verzoegert, damit nicht jeder Tastendruck auf dem Weg zum Wort ein
  // Signal wirft: "m", "me", "mei" treffen zwischendurch immer mal wenige.
  useEffect(() => {
    const ids = gefunden.flatMap((p) => (p.kontaktId ? [p.kontaktId] : []));
    if (!suche.trim() || ids.length === 0 || ids.length > 3) return;
    const t = setTimeout(() => {
      for (const pid of ids) void window.api.relevanz.erfasse("person.gesucht", pid, { firmaId: id });
    }, 1200);
    return () => clearTimeout(t);
  }, [suche, gefunden, id]);

  const zentral = (feld: string) => facts.filter((f) => f.entityType === "COMPANY" && f.field === feld && f.status === "ACTIVE");
  const [phones, emails, addresses] = [zentral("phone"), zentral("email"), zentral("address")];
  const ausRegister = gefunden.filter((p) => p.register);
  const weitere = gefunden.filter((p) => !p.register);
  const alleWeiteren = personen.filter((p) => !p.register).length;
  const alleRegister = personen.length - alleWeiteren;
  const anzahl = (gezeigt: number, alle: number) => (suche.trim() ? `${numFmt.format(gezeigt)} von ${numFmt.format(alle)}` : numFmt.format(alle));
  const karte = (p: FirmenPerson) => (
    <PersonCard
      key={p.schluessel}
      person={p}
      hervor={p === gemeint}
      pruefHinweis={<PruefHinweis p={p} onZusammenfuehren={zusammenfuehren} />}
      personId={p.kontaktId!}
      facts={jePerson[p.kontaktId!] ?? []}
      companyId={id}
      belege={belege}
      quellen={quellen}
      obsHerkunft={obsHerkunft}
      informiertAm={data?.personNotices?.find((n) => n.personId === p.kontaktId || p.weitereIds.includes(n.personId))?.informedAt ?? null}
      leads={(data?.personLeads ?? []).filter((l) => l.personId === p.kontaktId || p.weitereIds.includes(l.personId ?? ""))}
      register={p.register}
      registerAls={registerName(country)}
      angaben={angaben.get(p.schluessel) ?? null}
    />
  );

  if (laedt) return <p className="muted">Lädt …</p>;

  return (
    <div className="fk-personen" ref={flaeche}>
      {gesucht && !gemeint && !fehler && <p className="muted small">„{gesuchterName ?? "Die gesuchte Person"}“ steht nicht (mehr) unter den Personen dieser Firma.</p>}
      {fehler && <p className="error">Die Kontakte konnten nicht geladen werden: {fehler}</p>}
      {/* Erst ab einer Handvoll Personen: Bei drei Karten ist ein Suchfeld nur im Weg. */}
      {personen.length >= 6 && (
        <div className="kontakt-suche kontakt-suche--breit">
          <input
            type="search"
            className="kontakt-suche__feld"
            placeholder="Name, Position, Abteilung, Kontakt …"
            value={suche}
            onChange={(e) => setSuche(e.target.value)}
            aria-label="Personen durchsuchen"
          />
          {suche && (
            <button type="button" className="kontakt-suche__leeren" onClick={() => setSuche("")} title="Suche zurücksetzen">
              <span className="visually-hidden">Suche zurücksetzen</span>
              <XIcon size={14} />
            </button>
          )}
        </div>
      )}
      {suche.trim() && gefunden.length === 0 && (
        <p className="muted small">Niemand gefunden. Gesucht wird in Name, Position, Abteilung, Kontaktdaten, Profilen sowie Herkunft und Rolle.</p>
      )}

      {ausRegister.length > 0 && (
        <section>
          <h3>
            Laut {registerName(country)} ({anzahl(ausRegister.length, alleRegister)})
          </h3>
          <div className="grid-2">
            {ausRegister.map((p) =>
              p.kontaktId ? (
                karte(p)
              ) : (
                <RegisterKarte key={p.schluessel} p={p} registerAls={registerName(country)} angaben={angaben.get(p.schluessel)} kontakteGesucht={kontakteErlaubt && !fehler} hervor={p === gemeint} />
              ),
            )}
          </div>
        </section>
      )}

      {weitere.length > 0 && (
        <section>
          <h3>
            {alleRegister > 0 ? "Weitere Ansprechpartner" : "Ansprechpartner"} ({anzahl(weitere.length, alleWeiteren)})
          </h3>
          <div className="grid-2">{weitere.map(karte)}</div>
        </section>
      )}

      {phones.length + emails.length + addresses.length > 0 && !suche.trim() && (
        <section>
          <h3>Zentrale Kontaktdaten</h3>
          <div className="fk-personenliste">
            <FactGroup title="Telefon" kind="phone" facts={phones} belege={belege} />
            <FactGroup title="E-Mail" kind="email" facts={emails} belege={belege} />
            <FactGroup title="Adressen" kind="address" facts={addresses} belege={belege} />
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
  person,
  hervor,
  pruefHinweis,
  facts,
  companyId,
  belege,
  quellen,
  obsHerkunft,
  personId,
  informiertAm = null,
  leads = [],
  register = null,
  registerAls = "Handelsregister",
  angaben = null,
}: {
  person: FirmenPerson;
  /** Aus einem Link gemeint: kurz hervorgehoben. */
  hervor?: boolean;
  pruefHinweis?: ReactNode;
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
  /** Dieselbe Person im Register: Rolle, Wohnort und Geburtstag. */
  register?: Registerperson | null;
  registerAls?: string;
  /** Alter, Dauer und Beteiligung laut Register und Gesellschafterliste. */
  angaben?: KartenAngaben | null;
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
  // Doppelt angelegt: Auskunft, Hinweis und Loeschen gelten fuer jeden Eintrag dieser Person.
  const alleIds = [pid, ...person.weitereIds];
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
      const token = await window.api.auth.getAccessToken();
      const texte: string[] = [];
      for (const x of alleIds) {
        const url = new URL(`/v1/persons/${encodeURIComponent(x)}/herkunft`, getGatewayUrl());
        url.searchParams.set("format", "markdown");
        const res = await fetch(url, {
          headers: token ? { authorization: `Bearer ${token}` } : {},
        });
        if (!res.ok) throw new Error(`Herkunft nicht abrufbar (${res.status})`);
        texte.push(await res.text());
      }
      setHerkunft(texte.join("\n\n---\n\n"));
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
      for (const x of alleIds) {
        await gatewayFetch(`/v1/persons/${encodeURIComponent(x)}/informed`, {
          method: "POST",
          body: { channel: "manuell" },
        });
      }
      setC1Notice("Als informiert markiert.");
      void qc.invalidateQueries({
        queryKey: ["company", companyId ?? "", "contacts"],
      });
    });
  const loeschen = () => {
    if (
      !window.confirm(
        `${
          person.name
        } im gesamten Bestand löschen? Die Person wird für alle Organisationen entfernt und gegen erneute Erfassung gesperrt.`
      )
    )
      return;
    void c1(async () => {
      for (const x of alleIds) {
        await gatewayFetch(`/v1/persons/${encodeURIComponent(x)}`, {
          method: "DELETE",
          body: { reason: "Loeschwunsch" },
        });
      }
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
  const name = person.name;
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
  const rang = personRang(job?.value, register);
  const registerRolle = register ? rolleText(register) : null;
  // Ohne bekannte Position steht die Rolle aus dem Register an ihrer Stelle, wie bei jeder Karte.
  const rolleOben = !job && !dept ? registerRolle : null;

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
    <article className={`panel pc${hervor ? " pc--hervor" : ""}`} data-person={person.schluessel}>
      <header className="pc__head">
        <Initialen name={name} />
        <div className="pc__ident">
          <h4 className="pc__name">{name}</h4>
          {leads.length > 0 && (
            <span className="pc__lead" title={leads.map((l) => leadHinweis(l)).join("\n")}>
              LinkedIn-Lead
            </span>
          )}
          <RangMarke rang={rang} />
          {(job || dept || rolleOben || herkunftsGruppen.length > 0) && (
            <p className="pc__role">
              {job?.value ?? rolleOben}
              {/* Abteilung nur, wenn sie nicht bloss die Position wiederholt
                  („Consultant · Consultant“, Befund 2026-10-06). */}
              {job && dept && dept.value?.trim().toLowerCase() !== job.value?.trim().toLowerCase() ? ` · ${dept.value}` : !job ? dept?.value : ""}
              {herkunftsGruppen.length > 0 && (
                <>
                  {job || dept || rolleOben ? " · " : ""}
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
          {register && <RegisterZeile register={register} registerAls={registerAls} ohneRolle={rolleOben !== null} />}
          <AngabenZeile angaben={angaben} rolle={registerRolle} />
          {person.weitereIds.length > 0 && (
            <p className="pc__doppelt" title="Diese Person ist bei der Firma mehrfach gespeichert, zum Beispiel von der Website und von LinkedIn. Die Karte zeigt alle Angaben zusammen.">
              Aus {person.weitereIds.length + 1} Einträgen zusammengefasst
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
      {pruefHinweis}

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
                      // Eintritt ins Unternehmen, nicht der Beginn als Geschaeftsfuehrer (der steht oben).
                      <span>Im Unternehmen {seitText(primary.value)}</span>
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
          <AngabenBelege angaben={angaben} rolle={registerRolle} />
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

/** Die Branche steht im Steckbrief; ihre Zeile im Profiltext entfaellt, sofern sie dort gelesen werden konnte. */
function ohneBranchenzeile(text: string): string {
  return parseNaceFromProfile(text) ? text.replace(/^\s*\*\*NACE[^\n]*\n+/i, "") : text;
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
