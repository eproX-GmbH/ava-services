// Impressum finden und den Firmennamen mit Rechtsform daraus lesen, ohne KI-Modell (PM-2026-0085).
//
// „Rechtsform nicht erkennbar“ stand bisher auch bei Firmen, deren Impressum nie gelesen wurde: Der
// Lesedienst nahm die ersten vier passenden Links der Startseite, und der Link zum Impressum steht
// fast immer ganz unten. Hier stehen nur reine Funktionen; das Laden bleibt in profiler.ts.

/** Ergebnis fuer das Gateway. null statt dessen = nicht festgestellt, wird nachgeholt. */
export interface ImpressumBefund {
  gelesen: boolean;
  /** Text je Zeile; leer, wenn nicht gelesen. */
  zeilen: string[];
  /** Warum nicht, als Satzteil fuer den Nutzer. */
  grund: string | null;
}

/** Uebliche Adressen, wenn die Startseite keinen Link hergibt. */
export const IMPRESSUM_PFADE = ["/impressum", "/impressum/", "/impressum.html", "/imprint"] as const;

const LINK_RE = /impressum|imprint|legal-?notice|anbieterkennzeichnung/i;
const MARKE_RE = /angaben\s+gem(?:äß|aess|\.)?\s*§\s*\d|§\s*5\s*(?:abs\S*\s*\d\s*)?(?:TMG|DDG|ECG)|anbieterkennzeichnung/i;
const UEBERSCHRIFT_RE = /^(?:impressum|imprint|legal notice)\b/i;

/** Links zum Impressum, erkannt an Adresse oder Linktext, ohne Dopplungen. */
export function impressumLinks(html: string, base: URL, coreDomain: string): string[] {
  const aus: string[] = [];
  for (const m of html.matchAll(/<a\b[^>]*?href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]{0,300}?)<\/a>/gi)) {
    if (!LINK_RE.test(m[1]!) && !LINK_RE.test(m[2]!.replace(/<[^>]+>/g, " "))) continue;
    try {
      const u = new URL(m[1]!, base);
      if (!/^https?:$/.test(u.protocol) || !u.hostname.endsWith(coreDomain)) continue;
      u.hash = "";
      const adresse = u.toString();
      if (adresse !== base.toString() && !aus.includes(adresse)) aus.push(adresse);
    } catch {
      /* unbrauchbarer Link */
    }
  }
  return aus.slice(0, 3);
}

/** Seitentext mit einer Zeile je Absatz: Im Impressum steht der Name fast immer allein in einer Zeile. */
export function htmlZeilen(html: string): string[] {
  return html
    .replace(/<(script|style|noscript)\b[\s\S]*?<\/\1>|<!--[\s\S]*?-->/gi, " ")
    .replace(/\s+/g, " ")
    .replace(/<br\s*\/?>|<\/?(?:p|div|li|ul|tr|td|h\d|section|article|address|header|footer|nav|main|dt|dd)\b[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;|&#160;/g, " ")
    .replace(/&amp;|&#38;/g, "&")
    .replace(/&auml;/g, "ä").replace(/&ouml;/g, "ö").replace(/&uuml;/g, "ü")
    .replace(/&Auml;/g, "Ä").replace(/&Ouml;/g, "Ö").replace(/&Uuml;/g, "Ü").replace(/&szlig;/g, "ß")
    .replace(/&[a-z#0-9]+;/gi, " ")
    .split("\n")
    .map((z) => z.replace(/\s+/g, " ").trim())
    .filter(Boolean);
}

/** Traegt die Seite selbst die Pflichtangaben (Einseiter ohne eigene Impressum-Seite)? */
export const hatPflichtangaben = (zeilen: readonly string[]): boolean => zeilen.some((z) => MARKE_RE.test(z));

/** Ist die geladene Seite ein Impressum und nicht die Startseite oder eine Fehlerseite unter dieser Adresse? */
export function istImpressum(zeilen: readonly string[]): boolean {
  if (hatPflichtangaben(zeilen)) return true;
  const text = zeilen.join(" ");
  return LINK_RE.test(text) && (zeilen.some((z) => NAME_RE.test(z)) || /handelsregister|registergericht|amtsgericht|firmenbuch|ust-?\s?id|umsatzsteuer|vertreten|gesch(?:ä|ae)ftsf(?:ü|ue)hr|inhaber|verantwortlich/i.test(text));
}

const FORM =
  "(?:gGmbH|GmbH|mbH|gUG|UG|AG|SE|Ltd\\.?|Limited)(?:\\s*\\(haftungsbeschr(?:ä|ae)nkt\\))?(?:\\s*(?:&|\\+|und|u\\.)\\s*Co\\.?\\s*(?:KGaA|KG|OHG))?" +
  "|KGaA|KG|OHG|eGbR|GbR|e\\.\\s?K(?:fm|fr)?\\.?|e\\.\\s?V\\.|eG|PartG(?:\\s?mbB)?|Aktiengesellschaft|Gesellschaft mit beschr(?:ä|ae)nkter Haftung|Kommanditgesellschaft|eingetragene[rn]? Kauf(?:mann|frau)";
const NAME_RE = new RegExp(`^(.{2,90}?[\\s-](?:${FORM}))(?=$|[\\s,.;:|()\\u2013\\u2014-])`);
/** Am Anfang sind es Initialen („SE Handel“). */
const FORM_RE = new RegExp(`[\\s-](?:${FORM})(?=$|[\\s,.;:|()-])`);

/** Nennt der Name eine Rechtsform? */
export const nenntRechtsform = (name: string | null | undefined): boolean => FORM_RE.test((name ?? "").trim());

/** Zeilen ueber andere: Agentur, Hoster, Bildnachweis, Dienste aus dem Datenschutztext. */
const FREMD_RE =
  /web-?design|web-?agentur|umsetzung|realisier|konzept|gestaltung|programmier|hosting|hoster|provider|design\s*(?:by|&|und|:)|bildnachweis|bildquelle|\bfotos?\b|fotograf|erstellt (?:von|durch)|e-?recht\s?24|google|facebook|meta platforms|matomo|versicherer|versicherung:|haftpflicht|registergericht|amtsgericht|handelsregister|aufsichtsbeh|bank\b|sparkasse|iban/i;
const VORSATZ_RE = /^(?:impressum|imprint|angaben\s+gem\S*\s*§\s*\d+[^A-ZÄÖÜ]*(?:TMG|DDG|ECG)?|diensteanbieter|anbieter|betreiber(?:in)?(?: der (?:web)?seite)?|herausgeber(?:in)?|verantwortlich\S*(?: f(?:ü|ue)r den inhalt)?|firma|firmenname|(?:die|diese) (?:web|internet)?-?(?:site|seiten?|auftritt) (?:(?:ist ein (?:angebot|service)|wird betrieben) )?(?:von der|von|der)|copyright|©|\(c\)|\d{4})[\s:.,–|-]*/i;

const wortstaemme = (s: string): string[] =>
  s
    .toLowerCase()
    .replace(/ä/g, "ae").replace(/ö/g, "oe").replace(/ü/g, "ue").replace(/ß/g, "ss")
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 3 && !/^(?:gmbh|mbh|und|the|www|com|der|die|das|co|kg|ohg|gbr|group|gruppe|holding|deutschland|germany)$/.test(w));

/**
 * Firmenname mit Rechtsform laut Impressum, null = nicht eindeutig. Ein Name, der zur Firma oder ihrer
 * Domain passt, zaehlt ueberall. Passt keiner (Marke statt Firmenname), zaehlt nur der erste gleich
 * hinter der Ueberschrift oder den Pflichtangaben: Dort steht der Betreiber der Seite.
 */
export function firmennameAusImpressum(zeilen: readonly string[], firma: { name: string; domain: string }): string | null {
  const domain = firma.domain.replace(/^www\./, "").split(".")[0]!.toLowerCase().replace(/[^a-z0-9]/g, "");
  const eigene = wortstaemme(firma.name);
  let hinterMarke = 0;
  let betreiber: string | null = null;
  for (const [i, zeile] of zeilen.entries()) {
    if (MARKE_RE.test(zeile) || UEBERSCHRIFT_RE.test(zeile)) hinterMarke = 6;
    else if (hinterMarke > 0) hinterMarke--;
    let z = zeile;
    for (let vorher = ""; vorher !== z; ) {
      vorher = z;
      z = z.replace(VORSATZ_RE, "").trim();
    }
    const name = NAME_RE.exec(z)?.[1]?.trim();
    if (!name || FREMD_RE.test(name) || (i > 0 && zeilen[i - 1]!.length < 60 && FREMD_RE.test(zeilen[i - 1]!))) continue;
    const worte = wortstaemme(name);
    const passt = worte.some((w) => eigene.includes(w) || (w.length >= 4 && domain.includes(w))) || (domain.length >= 3 && worte.join("").includes(domain));
    if (passt) return name;
    if (hinterMarke > 0) betreiber ??= name;
  }
  return betreiber;
}

/** Kurzer Ausschnitt fuer das KI-Modell: um die erste Zeile mit Rechtsform, sonst vom Anfang. */
export function impressumAusschnitt(zeilen: readonly string[], max = 2_500): string {
  const treffer = zeilen.findIndex((z) => MARKE_RE.test(z) || NAME_RE.test(z));
  return zeilen.slice(Math.max(0, treffer - 5)).join(" ").slice(0, max);
}
