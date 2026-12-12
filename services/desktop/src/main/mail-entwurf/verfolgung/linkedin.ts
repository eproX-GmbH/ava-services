// Benachrichtigungen von LinkedIn im Posteingang (docs/PLAN_KONTAKTSTRECKE.md,
// Leitentscheidung 9: kein Scraping, Ereignisse aus den Mails von LinkedIn).
// Erkannt werden „Kontaktanfrage angenommen“ und „hat kommentiert / erwaehnt“,
// deutsch und englisch. Ausgewertet wird nur mit festen Mustern; der Inhalt geht
// an kein Modell. Getrennt schaltbar (Einstellung `linkedin`).
//
// Die Wortlaute sind bekannten Fassungen nachgebildet und noch nicht an echten Mails
// geprueft. LinkedIn aendert sie gelegentlich: unbekannte Betreffzeilen werden nicht
// geoeffnet, neue Fassungen kommen als weiteres Muster in die Listen unten.

import type { GeleseneMail, Kopf } from "./mail-lesen";

export type LinkedinArt = "linkedin_angenommen" | "linkedin_kommentar";

export interface LinkedinMeldung {
  art: LinkedinArt;
  person: string;
  profilUrl?: string;
  beitragUrl?: string;
  auszug?: string;
}

const ABSENDER_RE = /@(?:[a-z0-9-]+\.)*linkedin\.com$/i;

/** Name: beginnt mit einem Buchstaben, ohne Zeilenumbruch, hoechstens 80 Zeichen. */
const NAME = "(\\p{L}[^\\n]{0,79}?)";

const ANGENOMMEN: RegExp[] = [
  new RegExp(`^${NAME} hat (?:Ihre|deine|eure) (?:Einladung|Kontaktanfrage|Vernetzungsanfrage) angenommen`, "iu"),
  new RegExp(`^${NAME} (?:has )?accepted your (?:invitation|invite|connection request)`, "iu"),
  new RegExp(`^(?:Sie sind|Du bist) (?:jetzt|nun) mit ${NAME} vernetzt`, "iu"),
  new RegExp(`^You are now connected (?:to|with) ${NAME}[.!]?$`, "iu"),
  new RegExp(`^You and ${NAME} are now connected`, "iu"),
  new RegExp(`(?:start a conversation with|say hello to) your new connection,? ${NAME}[.!]?$`, "iu"),
  new RegExp(`(?:Unterhaltung|Gespräch) mit (?:Ihrem|deinem) neuen Kontakt,? ${NAME}[.!]?$`, "iu"),
];

const KOMMENTAR: RegExp[] = [
  new RegExp(`^${NAME} hat auf (?:Ihren|deinen|euren) Kommentar (?:geantwortet|reagiert)`, "iu"),
  new RegExp(`^${NAME} hat (?:Sie|dich|euch) in einem (?:Kommentar|Beitrag) erwähnt`, "iu"),
  new RegExp(`^${NAME} (?:hat|haben) [^\\n]{0,80}?kommentiert`, "iu"),
  new RegExp(`^${NAME} replied to your comment`, "iu"),
  new RegExp(`^${NAME} mentioned you\\b`, "iu"),
  new RegExp(`^${NAME} commented on\\b`, "iu"),
];

/** Grobe Vorauswahl am Betreff: nur solche LinkedIn-Mails werden ueberhaupt geoeffnet. */
const BETREFF_VORAUSWAHL_RE = /angenommen|accepted your|vernetzt|now connected|new connection|neuen Kontakt|kommentiert|commented on|erwähnt|mentioned you|replied to your comment|Kommentar (?:geantwortet|reagiert)/i;

export function istLinkedinAbsender(k: Kopf): boolean {
  return ABSENDER_RE.test(k.von ?? "");
}

/**
 * Trifft die Mail nach Absender und Betreff eine der beiden Arten? Mails, bei denen
 * der Posteingangs-Server die Echtheit ausdruecklich verneint (DKIM oder DMARC
 * gescheitert), zaehlen nicht.
 */
export function linkedinKandidat(k: Kopf): boolean {
  if (!istLinkedinAbsender(k)) return false;
  const auth = k.wert("authentication-results") ?? "";
  if (/\b(?:dkim|dmarc)\s*=\s*(?:fail|permerror)\b/i.test(auth)) return false;
  return BETREFF_VORAUSWAHL_RE.test(k.betreff);
}

function nameSaeubern(roh: string): string {
  return roh
    .replace(/\s+(?:und|and)\s+\d+\s+(?:weitere(?:\s+Personen)?|others?|other people)\s*$/iu, "")
    .replace(/[\s,.:;!]+$/u, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
}

function erkenne(zeile: string): { art: LinkedinArt; person: string } | null {
  const z = zeile.replace(/\s+/g, " ").trim();
  for (const [art, liste] of [
    ["linkedin_angenommen", ANGENOMMEN],
    ["linkedin_kommentar", KOMMENTAR],
  ] as const) {
    for (const re of liste) {
      const m = re.exec(z);
      const person = m?.[1] ? nameSaeubern(m[1]) : "";
      if (person.length >= 2) return { art, person };
    }
  }
  return null;
}

const umlautfrei = (s: string) =>
  s
    .toLowerCase()
    .replace(/ä/g, "ae")
    .replace(/ö/g, "oe")
    .replace(/ü/g, "ue")
    .replace(/ß/g, "ss")
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

const PROFIL_RE = /https?:\/\/(?:[a-z]{2,3}\.)?linkedin\.com\/(?:comm\/)?in\/([^/?#"'\s<>&]+)/gi;
const BEITRAG_RE = /https?:\/\/(?:[a-z]{2,3}\.)?linkedin\.com\/(?:comm\/)?(?:feed\/update\/(urn(?::|%3A)li(?::|%3A)(?:activity|share|ugcPost)(?::|%3A)\d+)|posts\/([^/?#"'\s<>&]+))/i;

function slugLesbar(slug: string): string {
  try {
    return decodeURIComponent(slug);
  } catch {
    return slug;
  }
}

/** Profiladresse der Person: nur, wenn der Link erkennbar zu ihrem Namen gehoert. */
function profilAdresse(mail: GeleseneMail, person: string): string | undefined {
  const quelle = `${mail.html}\n${mail.text}`;
  // Ueberlange Kurznamen sind keine Profile (und wuerden die Laengengrenze des Speichers sprengen).
  const slugs = [...new Set([...quelle.matchAll(PROFIL_RE)].map((m) => m[1]!))].filter((x) => x.length <= 200);
  if (slugs.length === 0) return undefined;
  const kanonisch = (slug: string) => `https://www.linkedin.com/in/${slug}`;
  const nameN = umlautfrei(person);
  const namensTeile = nameN.split(" ").filter((t) => t.length >= 3);
  // 1. Link, dessen Text den Namen traegt.
  for (const m of mail.html.matchAll(/<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]{0,400}?)<\/a>/gi)) {
    const treffer = new RegExp(PROFIL_RE.source, "i").exec(m[1]!.replace(/&amp;/g, "&"));
    if (!treffer || treffer[1]!.length > 200) continue;
    const text = umlautfrei(m[2]!.replace(/<[^>]+>/g, " "));
    if (nameN && text.includes(nameN)) return kanonisch(treffer[1]!);
  }
  // 2. Kurzname des Profils enthaelt Vor- und Nachnamen (oder bei einem Namensteil diesen).
  for (const slug of slugs) {
    const s = umlautfrei(slugLesbar(slug));
    const treffer = namensTeile.filter((t) => s.includes(t) || s.includes(t.replace(/ae/g, "a").replace(/oe/g, "o").replace(/ue/g, "u")));
    if (namensTeile.length > 0 && treffer.length >= Math.min(2, namensTeile.length)) return kanonisch(slug);
  }
  return undefined;
}

function beitragAdresse(mail: GeleseneMail): string | undefined {
  const m = BEITRAG_RE.exec(`${mail.html}\n${mail.text}`);
  if (!m) return undefined;
  if (m[1]) return `https://www.linkedin.com/feed/update/${slugLesbar(m[1])}/`;
  return m[2] && m[2].length <= 300 ? `https://www.linkedin.com/posts/${m[2]}` : undefined;
}

const FLOSKEL_RE = /unsubscribe|abbestellen|abmelden|this email was intended|diese e-mail (?:wurde|war)|linkedin corporation|©|you are receiving|sie erhalten diese|du erhältst diese|help center|hilfebereich|datenschutz|privacy|^(?:antworten|reply|view|anzeigen|ansehen|kommentar anzeigen|view comment|gefällt mir|like|see all|alle anzeigen)[\s.!:]*$/i;

/** Kurzer Auszug des Kommentars, soweit die Mail ihn als eigenen Absatz traegt. */
function kommentarAuszug(mail: GeleseneMail, person: string, kopfzeile: string): string | undefined {
  const nameN = umlautfrei(person);
  for (const absatz of mail.text.split(/\r?\n[ \t]*\r?\n/)) {
    const t = absatz.replace(/\s+/g, " ").trim();
    if (t.length < 15 || /https?:\/\//i.test(t) || FLOSKEL_RE.test(t)) continue;
    const n = umlautfrei(t);
    if (n === umlautfrei(kopfzeile) || erkenne(t)) continue;
    // Name mit Berufsbezeichnung darunter ist kein Kommentar.
    if (nameN && n.startsWith(nameN) && t.length < 160) continue;
    return t.length > 280 ? `${t.slice(0, 279)}…` : t;
  }
  return undefined;
}

/** Wertet eine geoeffnete LinkedIn-Mail aus; null, wenn sie keine der beiden Arten ist. */
export function linkedinLesen(mail: GeleseneMail): LinkedinMeldung | null {
  if (!istLinkedinAbsender(mail.kopf)) return null;
  let treffer = erkenne(mail.kopf.betreff);
  let kopfzeile = mail.kopf.betreff;
  if (!treffer) {
    // Manche Fassungen nennen den Namen erst in der ersten Zeile des Textes.
    for (const zeile of mail.text.split(/\r?\n/).slice(0, 12)) {
      treffer = erkenne(zeile);
      if (treffer) {
        kopfzeile = zeile;
        break;
      }
    }
  }
  if (!treffer) return null;
  const profilUrl = profilAdresse(mail, treffer.person);
  const beitragUrl = treffer.art === "linkedin_kommentar" ? beitragAdresse(mail) : undefined;
  const auszug = treffer.art === "linkedin_kommentar" ? kommentarAuszug(mail, treffer.person, kopfzeile) : undefined;
  return { art: treffer.art, person: treffer.person, ...(profilUrl ? { profilUrl } : {}), ...(beitragUrl ? { beitragUrl } : {}), ...(auszug ? { auszug } : {}) };
}
