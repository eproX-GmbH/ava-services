// Phase 2 Firmen-Discovery (docs/PLAN_FIRMEN_DISCOVERY.md) — Mini-Profil.
//
// Fuer offene Kandidaten mit Website: Kurzcrawl (Startseite + bis zu 4
// relevante Unterseiten wie Impressum/Leistungen, robots.txt wird
// respektiert) → kompaktes deutsches Firmen-Profil per LLM (nutzt das
// GUENSTIGE Producer-Modell, falls konfiguriert — Hintergrundarbeit
// gehoert nicht aufs Chat-Modell) → 768d-Embedding lokal via Ollama →
// zentral ans Gateway (einer verarbeitet, alle profitieren).
//
// Verarbeitungs-Sperre A9: profiledAt juenger als 6 Monate → Kandidat
// wird uebersprungen. Client-seitig vorgefiltert, serverseitig beim
// PUT nochmal durchgesetzt (Schutz gegen parallel arbeitende Nutzer).
//
// Kein Bot-Detection-Bypass (A7): schlaegt ein Abruf fehl (auch 403 &
// Co.), wird die Firma in diesem Lauf einfach uebersprungen —
// profiledAt bleibt leer, ein spaeterer Lauf versucht es erneut.

import { lookup } from "node:dns/promises";
import { appWirdBeendet } from "../file-logger";
import { miniProfilPruefen, type MiniProfile } from "./mini-profil";
import { BrowserWindow } from "electron";
import { platform } from "../../core/platform";
import type { GatewayClient } from "../agent/gateway-client";
import { radarActivity } from "./activity";
import { ortAusImpressum } from "./ort-impressum";
import { firmennameAusImpressum, hatPflichtangaben, htmlZeilen, impressumAusschnitt, impressumLinks, IMPRESSUM_PFADE, istImpressum, nenntRechtsform, type ImpressumBefund } from "./impressum";
import { keineFirmenDomain } from "./keine-firmenseite";
import { hardenBackgroundWindow } from "../download-guard";
import { fensterSkript } from "../fenster-skript";
import type { LlmProviderManager } from "../agent/providers";
import {
  buildMessages,
  parseJsonObject,
  streamToText,
} from "../link-monitor/llm";

const OLLAMA_URL = process.env.OLLAMA_URL ?? "http://127.0.0.1:11434";
const USER_AGENT = "AVA-Desktop-Discovery/0.1 (+https://github.com/eproX-GmbH)";
const PAGE_TIMEOUT_MS = 15_000;
const MAX_PAGE_BYTES = 600_000;
const MAX_SUBPAGES = 4;
const MAX_TEXT_PER_PAGE = 6_000;
const PROFILE_MAX_AGE_MS = 6 * 30 * 24 * 3600 * 1000; // A9: 6 Monate

// Das Impressum fehlt hier bewusst: Es bekommt einen eigenen Platz (impressumLesen). Unter den ersten
// vier Links stand es selten, weil es ganz unten auf der Seite verlinkt ist (PM-2026-0085).
const SUBPAGE_RE =
  /leistung|service|angebot|produkt|portfolio|referenz|ueber-?uns|über-?uns|about|unternehmen|kompetenz|branche|karriere|career|jobs/i;

// T4 (v0.1.510) — Datenschutzseite GETRENNT einsammeln. Sie gehoert
// nicht in die Leistungs-Unterseiten (dort wuerde sie ein Platz aus
// MAX_SUBPAGES verbrauchen), traegt aber als einzige Seite die
// eingesetzten Systeme: die DSGVO zwingt zur Nennung der
// Auftragsverarbeiter. Genau EINE solche Seite, gedeckelter Ausschnitt.
const PRIVACY_RE = /datenschutz|privacy|data-protection/i;
const MAX_PRIVACY_TEXT = 10_000;

// Schema mit Vorverarbeitung (Listen kuerzen, zu kurze Eintraege weg, leere Branche → null):
// Formfehler des Modells verwerfen das Profil nicht mehr (mini-profil.ts).
export type { MiniProfile } from "./mini-profil";

export interface ProfilerSummary {
  betrachtet: number;
  profiliert: number;
  uebersprungenFrisch: number;
  crawlFehler: number;
  llmFehler: number;
  ohneEmbedding: number;
  dauerSek: number;
  beispiele: Array<{ name: string; branche: string }>;
  /** v0.1.474 — IDs, deren Crawl/LLM scheiterte (Backoff im Worker). */
  fehlgeschlagenIds: string[];
}

// ---- Crawl -----------------------------------------------------------------

export async function fetchPageText(url: string): Promise<string | null> {
  try {
    const res = await fetch(url, {
      headers: { "user-agent": USER_AGENT, accept: "text/html" },
      redirect: "follow",
      signal: AbortSignal.timeout(PAGE_TIMEOUT_MS),
    });
    if (!res.ok) return null;
    const type = res.headers.get("content-type") ?? "";
    if (!type.includes("html") && !type.includes("text")) return null;
    const reader = res.body?.getReader();
    if (!reader) return null;
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        chunks.push(value);
        total += value.length;
        if (total > MAX_PAGE_BYTES) {
          await reader.cancel().catch(() => {});
          break;
        }
      }
    }
    return Buffer.concat(chunks).toString("utf8");
  } catch {
    return null;
  }
}

export function htmlToText(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&auml;/g, "ä")
    .replace(/&ouml;/g, "ö")
    .replace(/&uuml;/g, "ü")
    .replace(/&szlig;/g, "ß")
    .replace(/&[a-z#0-9]+;/gi, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_TEXT_PER_PAGE);
}

/** Minimaler robots.txt-Check: Disallow-Prefixe fuer User-agent *. */
async function fetchDisallows(base: string): Promise<string[]> {
  try {
    const res = await fetch(`${base}/robots.txt`, {
      headers: { "user-agent": USER_AGENT },
      signal: AbortSignal.timeout(8_000),
    });
    if (!res.ok) return [];
    const text = (await res.text()).slice(0, 50_000);
    const out: string[] = [];
    let forAll = false;
    for (const raw of text.split("\n")) {
      const line = raw.trim();
      const ua = /^user-agent:\s*(.+)$/i.exec(line);
      if (ua) {
        forAll = ua[1]!.trim() === "*";
        continue;
      }
      if (!forAll) continue;
      const dis = /^disallow:\s*(\S+)/i.exec(line);
      if (dis?.[1] && dis[1] !== "/") out.push(dis[1]);
      // "Disallow: /" fuer alle → ganze Site tabu.
      if (dis?.[1] === "/") return ["/"];
    }
    return out;
  } catch {
    return [];
  }
}

function isAllowed(path: string, disallows: string[]): boolean {
  return !disallows.some((d) => path.startsWith(d));
}

export function pickSubpageLinks(html: string, base: URL, coreDomain: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const re = /href\s*=\s*["']([^"'#]+)["']/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null && out.length < 30) {
    const href = m[1]!;
    if (!SUBPAGE_RE.test(href)) continue;
    try {
      const u = new URL(href, base);
      if (!u.hostname.endsWith(coreDomain)) continue;
      u.hash = "";
      u.search = "";
      const key = u.toString();
      if (seen.has(key) || key === base.toString()) continue;
      seen.add(key);
      out.push(key);
    } catch {
      /* unbrauchbarer Link */
    }
  }
  return out.slice(0, MAX_SUBPAGES);
}

/** Erste Datenschutz-Seite auf der Startseite. Getrennt von
 *  pickSubpageLinks, damit das Unterseiten-Budget unangetastet bleibt. */
export function pickPrivacyLink(
  html: string,
  base: URL,
  coreDomain: string,
): string | null {
  const re = /href\s*=\s*["']([^"'#]+)["']/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null) {
    const href = m[1]!;
    if (!PRIVACY_RE.test(href)) continue;
    try {
      const u = new URL(href, base);
      if (!u.hostname.endsWith(coreDomain)) continue;
      u.hash = "";
      u.search = "";
      return u.toString();
    } catch {
      /* unbrauchbarer Link */
    }
  }
  return null;
}

/** Adressen, unter denen das Impressum zu suchen ist: die verlinkten, sonst die ueblichen. */
function impressumAdressen(homeHtml: string, base: URL, coreDomain: string): string[] {
  const links = impressumLinks(homeHtml, base, coreDomain);
  return links.length > 0 ? links : IMPRESSUM_PFADE.map((p) => `${base.origin}${p}`);
}

/** Impressum einer Website lesen, deren Startseite schon geladen ist. `browser`: auch gerendert versuchen
 *  (teuer, die Fenster laufen einzeln). null = so nicht festzustellen. */
async function impressumLesen(homeHtml: string, base: URL, coreDomain: string, disallows: string[], browser: boolean): Promise<ImpressumBefund | null> {
  const start = htmlZeilen(homeHtml);
  const adressen = impressumAdressen(homeHtml, base, coreDomain).filter((a) => isAllowed(new URL(a).pathname, disallows));
  if (adressen.length === 0) return hatPflichtangaben(start) ? { gelesen: true, zeilen: start, grund: null } : { gelesen: false, zeilen: [], grund: "die Website erlaubt kein automatisches Lesen des Impressums" };
  let geladen: string | null = null;
  for (const adresse of adressen) {
    const html = await fetchPageText(adresse);
    if (!html) continue;
    geladen ??= adresse;
    const zeilen = htmlZeilen(html);
    if (istImpressum(zeilen)) return { gelesen: true, zeilen, grund: null };
  }
  if (hatPflichtangaben(start)) return { gelesen: true, zeilen: start, grund: null };
  // Eine Seite gibt es, aber ohne Angaben im Quelltext: Sie entsteht erst im Browser.
  if (!browser) return geladen ? null : { gelesen: false, zeilen: [], grund: "auf der Website wurde kein Impressum gefunden" };
  const text = await fetchTextViaBrowser(geladen ?? adressen[0]!, true);
  if (text === null && geladen) return { gelesen: false, zeilen: [], grund: "das Impressum ließ sich nicht laden" };
  const zeilen = (text ?? "").split("\n").map((z) => z.trim()).filter(Boolean);
  return istImpressum(zeilen) ? { gelesen: true, zeilen, grund: null } : { gelesen: false, zeilen: [], grund: "auf der Website wurde kein Impressum gefunden" };
}

/**
 * Nur das Impressum einer Firma pruefen, ohne KI-Modell (Nachholen fuer Mini-Profile, bei denen es nie
 * gelesen wurde).
 */
export async function impressumPruefen(coreDomain: string): Promise<ImpressumBefund> {
  let base: URL | null = null;
  let homeHtml: string | null = null;
  for (const adresse of [`https://${coreDomain}`, `https://www.${coreDomain}`, `http://${coreDomain}`]) {
    homeHtml = await fetchPageText(adresse);
    if (homeHtml) {
      base = new URL(adresse);
      break;
    }
  }
  if (!homeHtml || !base) return { gelesen: false, zeilen: [], grund: "die Website ist nicht erreichbar" };
  const disallows = await fetchDisallows(base.origin);
  if (disallows.includes("/")) return { gelesen: false, zeilen: [], grund: "die Website erlaubt kein automatisches Lesen" };
  return (await impressumLesen(homeHtml, base, coreDomain, disallows, true))!;
}

// ---- Browser-Fallback ------------------------------------------------------
//
// Plain-HTTP scheitert an JS-gerenderten Seiten (SPA liefert leeres
// HTML) und an Bot-Gates, die den schlichten fetch-UA ablehnen. Dann
// laedt ein verstecktes Electron-Fenster die Seite wie ein echter
// Browser und liest das GERENDERTE innerText. Serialisiert (Mutex),
// damit parallele Crawls keine Fenster-Flut erzeugen. Kein Bypass von
// Challenges (A7): wenn die Seite nach dem Rendern leer bleibt, bleibt
// sie leer.

let browserFetchChain: Promise<unknown> = Promise.resolve();

export async function fetchTextViaBrowser(url: string, mitZeilen = false): Promise<string | null> {
  const run = async (): Promise<string | null> => {
    // Beim Beenden keine neuen Fenster mehr (Absturz beim Beenden, 2026-10-04).
    if (appWirdBeendet()) return null;
    // Server: kein Fenster; der fetch-Weg davor ist das Ende der Fahnenstange.
    if (platform().kind !== "electron") return null;
    let win: BrowserWindow | null = null;
    try {
      win = new BrowserWindow({
        show: false,
        width: 1280,
        height: 900,
        webPreferences: {
          // 2026-09-12 — eigene, nicht persistente Sitzung: keine Cookies
          // des Hauptfensters, Download-Sperre (hardenBackgroundWindow).
          partition: "ava-bg-fetch",
          backgroundThrottling: false,
          images: false,
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
        },
      });
      hardenBackgroundWindow(win);
      // v0.1.481 — Helfer-Fenster nie im macOS-Fenster-/Dock-Menue listen.
      win.excludedFromShownWindowsMenu = true;
      await Promise.race([
        win.loadURL(url),
        new Promise((_, rej) =>
          setTimeout(() => rej(new Error("browser timeout")), 25_000),
        ),
      ]);
      // Kurz rendern lassen (Hydration/Nachlade-Inhalte).
      await new Promise((r) => setTimeout(r, 2_500));
      const text = await fensterSkript<string>(win, "document.body ? document.body.innerText : ''", { geste: true });
      const cleaned = (text ?? "").replace(mitZeilen ? /[^\S\n]+/g : /\s+/g, " ").trim();
      return cleaned.length >= 200 ? cleaned.slice(0, 30_000) : null;
    } catch {
      return null;
    } finally {
      try {
        win?.destroy();
      } catch {
        /* schon zu */
      }
    }
  };
  const result = browserFetchChain.then(run, run);
  browserFetchChain = result.catch(() => null);
  return result as Promise<string | null>;
}

/** Von mehreren Schreibweisen je Rechnername die erste, und nur, wenn es den Namen im DNS gibt. Nur eine
 *  klare Absage zaehlt: Ist der Namensdienst selbst gestoert, bleibt die Adresse drin. */
async function nurVorhandene(adressen: string[]): Promise<string[]> {
  const jeName = new Map<string, string>();
  for (const a of adressen) {
    if (!URL.canParse(a)) continue;
    const name = new URL(a).hostname;
    if (!jeName.has(name)) jeName.set(name, a);
  }
  const da = await Promise.all(
    [...jeName.keys()].map((name) => lookup(name).then(() => true, (err: NodeJS.ErrnoException) => err.code !== "ENOTFOUND")),
  );
  return [...jeName.values()].filter((_, i) => da[i]);
}

/** Website eines Kandidaten kurz crawlen. null = nicht erreichbar.
 *
 *  `startUrl` (optional): exakte Einstiegs-URL inkl. Pfad — wichtig fuer
 *  Kunden-Beispiele im ICP-Assistenten (z. B. der konkrete
 *  Engel-&-Voelkers-Shop statt der globalen Konzern-Startseite).
 *  Ohne startUrl wird wie bisher die Domain-Wurzel (+www-Fallback)
 *  genommen. */
export async function crawlSite(
  coreDomain: string,
  startUrl?: string,
  /** Bekommt den Grund, wenn nichts Lesbares herauskam. Je Aufruf, nicht ueber eine gemeinsame
   *  Variable: Es laufen mehrere Websites gleichzeitig, sonst landet der Grund bei der falschen Firma. */
  fehler: (grund: string) => void = () => {},
  /** Bekommt, was beim Impressum herauskam; ohne Aufruf ist es nicht festgestellt. */
  impressum: (befund: ImpressumBefund) => void = () => {},
): Promise<string | null> {
  let homeHtml: string | null = null;
  let base: URL | null = null;
  // v0.1.651 — auch http:// versuchen: viele kleine Firmenseiten (OSM-Kandidaten)
  // haben kein oder ein kaputtes HTTPS; vorher war das pauschal "nicht lesbar".
  const starts = startUrl
    ? [startUrl, `https://${coreDomain}`, `http://${coreDomain}`]
    : [`https://${coreDomain}`, `https://www.${coreDomain}`, `http://${coreDomain}`, `http://www.${coreDomain}`];
  for (const candidate of starts) {
    homeHtml = await fetchPageText(candidate);
    if (homeHtml) {
      base = new URL(candidate);
      break;
    }
  }
  // Duennes/leeres statisches HTML (SPA, Bot-Gate) → Browser-Fallback:
  // gerendertes innerText aus einem versteckten Electron-Fenster. Das
  // Ergebnis ist bereits Text (kein HTML) und hat keine Links fuer den
  // Unterseiten-Crawl — fuer die LLM-Analyse reicht die gerenderte
  // Startseite in der Praxis aus.
  if (!homeHtml || htmlToText(homeHtml).length < 200) {
    // Die Fenster laufen einzeln nacheinander: nur oeffnen, was Aussicht hat. Antwortet eine Adresse,
    // reicht diese; sonst jeder Name, den es ueberhaupt gibt, einmal. Tote Domains hielten vorher mit
    // vier Versuchen je rund zehn Sekunden den ganzen Lesedienst auf (echte Suche 2026-12-25).
    const fenster = base ? [base.href] : await nurVorhandene(starts);
    if (fenster.length === 0) {
      fehler("Website nicht erreichbar (Adresse gibt es nicht)");
      return null;
    }
    for (const candidate of fenster) {
      const rendered = await fetchTextViaBrowser(candidate);
      if (rendered) return rendered;
    }
  }
  if (!homeHtml || !base) {
    fehler(homeHtml ? "Website liefert zu wenig Text (unter 200 Zeichen, auch gerendert)" : "Website nicht erreichbar (https und http)");
    return null;
  }

  const disallows = await fetchDisallows(base.origin);
  if (disallows.includes("/")) {
    // Site verbietet Crawling komplett — respektieren, nur nicht crawlen.
    fehler("Website untersagt Crawling (robots.txt)");
    return null;
  }
  const parts: string[] = [htmlToText(homeHtml)];
  // Gleich hinter der Startseite: Der Text wird fuer das KI-Modell hinten abgeschnitten.
  const befund = await impressumLesen(homeHtml, base, coreDomain, disallows, false);
  if (befund) {
    impressum(befund);
    if (befund.gelesen) parts.push(`[Seite /impressum] ${impressumAusschnitt(befund.zeilen)}`);
  }
  for (const link of pickSubpageLinks(homeHtml, base, coreDomain)) {
    const path = new URL(link).pathname;
    if (!isAllowed(path, disallows)) continue;
    const html = await fetchPageText(link);
    if (html) parts.push(`[Seite ${path}] ${htmlToText(html)}`);
  }
  // T4 — Datenschutzseite ans Ende, klar markiert. Der Profil-Prompt
  // weist das Modell an, daraus NUR die genannten Dienstleister zu
  // ziehen (nicht die Rechtstexte selbst).
  const privacyLink = pickPrivacyLink(homeHtml, base, coreDomain);
  if (privacyLink) {
    const path = new URL(privacyLink).pathname;
    if (isAllowed(path, disallows)) {
      const html = await fetchPageText(privacyLink);
      if (html) {
        parts.push(
          `[Datenschutzerklaerung ${path}] ${htmlToText(html).slice(0, MAX_PRIVACY_TEXT)}`,
        );
      }
    }
  }
  const text = parts.join("\n\n").trim();
  if (text.length < 200) fehler("Website liefert zu wenig Text (unter 200 Zeichen)");
  return text.length >= 200 ? text : null;
}

// ---- LLM + Embedding -------------------------------------------------------

export async function buildProfile(
  providers: LlmProviderManager,
  candidate: { name: string; city: string | null; category: string | null },
  siteText: string,
  /** Bekommt den Grund, wenn kein Profil entstand (je Aufruf, siehe crawlSite). */
  fehler: (grund: string) => void = () => {},
): Promise<MiniProfile | null> {
  const melden = (grund: string): void => {
    console.warn(`[discovery] Mini-Profil ${candidate.name}: ${grund}`);
    fehler(grund);
  };
  if (!providers.getStatus().ready) return null;
  const system =
    "Du erstellst ein KOMPAKTES deutsches Firmen-Kurzprofil ausschliesslich " +
    "auf Basis des mitgelieferten Website-Texts. Keine Vermutungen ueber " +
    "Dinge, die nicht im Text stehen. KEINE Personennamen aufnehmen. " +
    'Antworte NUR als JSON: {"branche": "...", "kurzbeschreibung": ' +
    '"2-3 Saetze", "leistungen": ["..."], "zielkunden": "...", ' +
    '"region": "...", "groessenIndiz": "z. B. Teamgroesse/Standorte, ' +
    'falls erkennbar, sonst leer", "keywords": ["..."], "systeme": ["..."], ' +
    '"ort": "Sitz der Firma laut Impressum oder Kontaktseite, nur der Ortsname (z. B. Bielefeld), sonst leer", ' +
    '"plz": "Postleitzahl des Sitzes, falls im Text, sonst leer", ' +
    '"firmenname": "voller Name der Firma mit Rechtsform, woertlich laut Impressum (z. B. Muster Metallbau GmbH & Co. KG), sonst leer; nie der Name einer Agentur oder eines Hosters", ' +
    '"mitarbeiterLeistungen": ["was die Firma Beschaeftigten bietet, NUR woertlich aus Karriere-/Jobs-Seiten (z. B. betriebliche Altersvorsorge, Jobrad, Homeoffice), sonst leer"], ' +
    '"websitePasst": true oder false}' +
    "\n\nZu \"websitePasst\": false, wenn der Website-Text erkennbar NICHT die genannte Firma beschreibt " +
    "(andere Firma, Plattform oder Marktplatz, Branchenverzeichnis, Domain zu verkaufen). Im Zweifel true." +
    "\n\nZu \"systeme\": NUR aus einem mitgelieferten Abschnitt " +
    "[Datenschutzerklaerung ...] die dort NAMENTLICH genannten " +
    "Dienstleister und Software-Anbieter uebernehmen (z. B. CRM, " +
    "Hosting, Newsletter, Analyse). Die Firma selbst, Anwaelte, " +
    "Datenschutzbeauftragte und Behoerden gehoeren NICHT dazu. Gibt es " +
    "keinen solchen Abschnitt oder keine Nennungen: leere Liste. " +
    "Niemals aus Weltwissen ergaenzen.";
  const user =
    `Firma: ${candidate.name}` +
    (candidate.city ? ` (${candidate.city})` : "") +
    (candidate.category ? `\nQuell-Kategorie: ${candidate.category}` : "") +
    `\n\nWebsite-Text:\n${siteText.slice(0, 24_000)}`;
  try {
    const raw = await streamToText(
      providers,
      buildMessages(system, user, "discprofile"),
      {
        timeoutMs: 60_000,
        ...(providers.getProducerModelOverride()
          ? { modelOverride: providers.getProducerModelOverride() }
          : {}),
      },
    );
    const parsed = parseJsonObject(raw);
    if (!parsed) {
      melden(`KI-Antwort ohne JSON (${raw.trim().slice(0, 80) || "leer"})`);
      return null;
    }
    const profil = miniProfilPruefen(parsed);
    if (!profil.websitePasst) {
      melden("Website gehört erkennbar nicht zu dieser Firma");
      return null;
    }
    return profil;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    melden(/abort/i.test(msg) ? "KI-Zeitüberschreitung (60 s)" : `KI: ${msg.slice(0, 160)}`);
    return null;
  }
}

export function renderProfileText(name: string, city: string | null, p: MiniProfile): string {
  const lines = [
    `${name}${city ? ` (${city})` : ""}${p.branche ? ` — ${p.branche}` : ""}.`,
    p.kurzbeschreibung,
  ];
  if (p.leistungen.length > 0) lines.push(`Leistungen: ${p.leistungen.join(", ")}.`);
  if (p.zielkunden) lines.push(`Zielkunden: ${p.zielkunden}.`);
  if (p.region) lines.push(`Region: ${p.region}.`);
  if (p.groessenIndiz) lines.push(`Groesse: ${p.groessenIndiz}.`);
  if (p.keywords.length > 0) lines.push(`Stichworte: ${p.keywords.join(", ")}.`);
  // T4 — fliesst in Embedding UND LLM-Urteil ein: damit wird ein ICP wie
  // "Firmen mit Microsoft-Stack" ueberhaupt matchbar.
  if (p.systeme && p.systeme.length > 0) {
    lines.push(`Eingesetzte Systeme: ${p.systeme.join(", ")}.`);
  }
  if (p.mitarbeiterLeistungen && p.mitarbeiterLeistungen.length > 0) lines.push(`Bietet Beschaeftigten: ${p.mitarbeiterLeistungen.join(", ")}.`);
  return lines.join("\n");
}

export async function embedText(text: string): Promise<number[] | null> {
  try {
    const res = await fetch(`${OLLAMA_URL}/api/embed`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: "embeddinggemma:latest", input: [text] }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) return null;
    const json = (await res.json()) as { embeddings?: number[][] };
    return json.embeddings?.[0] ?? null;
  } catch {
    return null;
  }
}

// ---- Lauf ------------------------------------------------------------------

interface CandidateForProfiling {
  discoveryId: string;
  name: string;
  city: string | null;
  category: string | null;
  domain: string;
  profiledAt: string | null;
}

/** Prioritaets-Sortierung: Kandidaten, deren Kategorie oder Name zu den
 *  ICP-Branchen passt, werden ZUERST profiliert — so liefern schon die
 *  ersten Laeufe echte Treffer statt ehrlicher Absagen. Substring in
 *  beide Richtungen ("Immobilien" ↔ "Immobilienmakler"). */
function prioritize<T extends { name: string; category: string | null }>(
  candidates: T[],
  terms: string[],
): T[] {
  const t = terms.map((s) => s.trim().toLowerCase()).filter((s) => s.length > 2);
  if (t.length === 0) return candidates;
  const matches = (c: T): boolean => {
    const hay = `${c.category ?? ""} ${c.name}`.toLowerCase();
    return t.some((term) => hay.includes(term) || (c.category ?? "").toLowerCase().length > 2 && term.includes((c.category ?? "").toLowerCase()));
  };
  const hit: T[] = [];
  const rest: T[] = [];
  for (const c of candidates) (matches(c) ? hit : rest).push(c);
  return [...hit, ...rest];
}

/** PM-2026-0046 — Grund am Kandidaten merken, damit Leads ihn zeigen und dauerhafte
 *  Gruende (robots.txt, keine Firmen-Website) nicht jeden Neustart neu versucht werden.
 *  Aeltere Gateways kennen den Weg nicht: dann bleibt es beim lokalen Backoff. */
const DAUERHAFT_RE = /robots\.txt|statt (eigener )?Firmen-Website|gehört erkennbar nicht zu dieser Firma/;
async function profilFehlerMelden(gateway: GatewayClient, discoveryId: string, grund: string): Promise<void> {
  try {
    await gateway.request(`/v1/discovery/candidates/${encodeURIComponent(discoveryId)}/profil-fehler`, {
      method: "PUT",
      body: { grund: grund.slice(0, 200), dauerhaft: DAUERHAFT_RE.test(grund) },
    });
  } catch {
    // best effort
  }
}

export async function runProfiler(
  gateway: GatewayClient,
  providers: LlmProviderManager,
  opts: {
    limit: number;
    /** ICP-Branchen fuer die Prioritaets-Sortierung (optional). */
    prioritizeTerms?: string[];
    /** Nur diese Rechtsformen lesen, dazu Firmen ohne erkennbare (B33); leer = alle. */
    rechtsformen?: readonly string[];
    /** v0.1.474 — Kandidaten mit Fehl-Backoff ueberspringen. */
    exclude?: Set<string>;
    /** v0.1.474 — true = LLM gerade anderweitig gebraucht (Chat-Turn)
     *  → Worker wartet zwischen Kandidaten, statt zu konkurrieren. */
    shouldPause?: () => boolean;
    /** v0.1.689 — true = laufende Arbeit sofort beenden (Worker-Modus).
     *  Anders als shouldPause wird nicht gewartet, sondern abgebrochen. */
    shouldStop?: () => boolean;
    /** v0.1.576 — parallele Kandidaten (Default 3; Sofort-Modus mehr). */
    concurrency?: number;
  },
): Promise<ProfilerSummary | { error: string }> {
  const t0 = Date.now();
  let all: CandidateForProfiling[];
  try {
    // v0.1.636 — withoutProfiles: nur unprofilierte Kandidaten holen. Vorher
    // kamen die 500 zuletzt GEAENDERTEN, und da Profilieren updatedAt setzt,
    // verdraengten profilierte Firmen die offenen aus dem Fenster — bei
    // >500 Kandidaten blieb der Rest fuer immer ohne Profil ("nach 50-60
    // Mini-Profilen ist Schluss"). Aeltere Gateways ignorieren den Parameter.
    const formen = opts.rechtsformen ?? [];
    const qs = new URLSearchParams({ limit: "500", withoutProfiles: "true", ...(formen.length > 0 ? { rechtsformen: formen.join(",") } : {}) });
    const r = await gateway.request<{ candidates: CandidateForProfiling[] }>(`/v1/discovery/candidates?${qs.toString()}`);
    all = r.candidates;
  } catch (err) {
    return {
      error: `Kandidaten-Abruf fehlgeschlagen: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  // A9-Vorfilter: nur Kandidaten ohne (aktuelles) Profil.
  const now = Date.now();
  const due = all.filter(
    (c) =>
      (!c.profiledAt || now - Date.parse(c.profiledAt) > PROFILE_MAX_AGE_MS) &&
      !opts.exclude?.has(c.discoveryId),
  );
  const batch = prioritize(due, opts.prioritizeTerms ?? []).slice(0, opts.limit);
  radarActivity.profileOffen(due.length);

  const summary: ProfilerSummary = {
    betrachtet: batch.length,
    profiliert: 0,
    uebersprungenFrisch: 0,
    crawlFehler: 0,
    llmFehler: 0,
    ohneEmbedding: 0,
    dauerSek: 0,
    beispiele: [],
    fehlgeschlagenIds: [],
  };
  if (batch.length === 0) {
    summary.dauerSek = Math.round((Date.now() - t0) / 1000);
    return summary;
  }

  // v0.1.474 — Concurrency 3 (Crawls ueberlappen; das LLM serialisiert
  // sich bei Ollama ohnehin selbst). Zwischen Kandidaten wird pausiert,
  // wenn der Nutzer gerade aktiv chattet (shouldPause).
  const queue = [...batch];
  const parallel = Math.max(1, Math.min(opts.concurrency ?? 3, 12));
  const workers = Array.from({ length: parallel }, async () => {
    for (;;) {
      // Erst fragen, ob ueberhaupt noch gearbeitet werden soll: im
      // Worker-Modus darf keine angefangene Liste zu Ende laufen.
      if (opts.shouldStop?.()) return;
      const cand = queue.shift();
      if (!cand) return;
      // Aktiver Chat-Turn hat Vorrang vor Hintergrund-Profilen.
      if (opts.shouldPause?.()) radarActivity.profilePausiert(true);
      while (opts.shouldPause?.()) {
        if (opts.shouldStop?.()) return;
        await new Promise((r) => setTimeout(r, 5_000));
      }
      radarActivity.profilePausiert(false);
      radarActivity.profileFirma(cand.name, "start");
      // Ein Fehler bei EINER Firma darf nie den Durchgang abbrechen: Sie kaeme bei jedem Lauf wieder dran,
      // und hinter ihr wuerde nichts mehr gelesen oder bewertet (eine Website "47", 2026-12-25).
      try {
        await firmaLesen(cand);
      } catch (err) {
        const grund = `Lesen fehlgeschlagen: ${err instanceof Error ? err.message.slice(0, 120) : String(err)}`;
        console.warn(`[discovery] Mini-Profil ${cand.name}: ${cand.domain}:`, err);
        summary.crawlFehler++;
        summary.fehlgeschlagenIds.push(cand.discoveryId);
        radarActivity.profileFirma(cand.name, "fehler", { art: "website", text: `${cand.domain}: ${grund}` });
        await profilFehlerMelden(gateway, cand.discoveryId, grund);
      }
    }
  });
  await Promise.all(workers);

  summary.dauerSek = Math.round((Date.now() - t0) / 1000);
  return summary;

  async function firmaLesen(cand: CandidateForProfiling): Promise<void> {
    const keineFirma = keineFirmenDomain(cand.domain);
    let grund = keineFirma ?? "Website nicht lesbar";
    let impressum: ImpressumBefund | null = null;
    const siteText = keineFirma ? null : await crawlSite(cand.domain, undefined, (g) => (grund = g), (b) => (impressum = b));
    if (!siteText) {
      summary.crawlFehler++;
      summary.fehlgeschlagenIds.push(cand.discoveryId);
      console.warn(`[discovery] Mini-Profil ${cand.name}: ${cand.domain}: ${grund}`);
      radarActivity.profileFirma(cand.name, "fehler", { art: "website", text: `${cand.domain}: ${grund}` });
      await profilFehlerMelden(gateway, cand.discoveryId, grund);
      return;
    }
    grund = "KI-Antwort unbrauchbar";
    const profile = await buildProfile(providers, cand, siteText, (g) => (grund = g));
    if (!profile) {
      summary.llmFehler++;
      summary.fehlgeschlagenIds.push(cand.discoveryId);
      radarActivity.profileFirma(cand.name, "fehler", { art: "ki", text: grund });
      await profilFehlerMelden(gateway, cand.discoveryId, grund);
      return;
    }
    // Nennt das Modell keine Rechtsform, zaehlt, was woertlich im Impressum steht.
    const befund = impressum as ImpressumBefund | null;
    if (befund?.gelesen && !nenntRechtsform(profile.firmenname)) {
      profile.firmenname = firmennameAusImpressum(befund.zeilen, cand) ?? profile.firmenname;
    }
    // Kein Ort von der KI (z. B. Impressum nur mit Schraegstrich erreichbar): Impressum direkt lesen.
    if (!cand.city && !profile.ort && cand.domain) {
      const imp = await ortAusImpressum(cand.domain);
      if (imp) {
        profile.ort = imp.ort;
        profile.plz = imp.plz;
      }
    }
    const profileText = renderProfileText(cand.name, cand.city || profile.ort || null, profile);
    const embedding = await embedText(profileText);
    if (!embedding) summary.ohneEmbedding++;
    try {
      const res = await gateway.request<{ saved: boolean; skipped?: string }>(
        `/v1/discovery/candidates/${encodeURIComponent(cand.discoveryId)}/profile`,
        {
          method: "PUT",
          body: {
            profileJson: profile,
            profileText,
            embedding,
            // Ort nur nachtragen, wenn der Kandidat keinen hat (Personen-Radar).
            ...(!cand.city && profile.ort ? { ort: profile.ort, plz: profile.plz || undefined } : {}),
            ...(befund ? { impressum: { gelesen: befund.gelesen, grund: befund.grund } } : {}),
          },
        },
      );
      if (res.saved) {
        summary.profiliert++;
        if (summary.beispiele.length < 5) {
          summary.beispiele.push({ name: cand.name, branche: profile.branche ?? "Branche unbekannt" });
        }
      } else {
        summary.uebersprungenFrisch++;
      }
      radarActivity.profileFirma(cand.name, "ok");
    } catch (err) {
      console.warn(
        `[discovery] Profil-Upload fuer ${cand.discoveryId} fehlgeschlagen:`,
        err,
      );
      summary.llmFehler++;
      radarActivity.profileFirma(cand.name, "fehler", { art: "speichern", text: `Speichern fehlgeschlagen: ${err instanceof Error ? err.message.slice(0, 120) : String(err)}` });
    }
  }
}
