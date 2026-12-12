// Texte zum Kopieren (docs/PLAN_KONTAKTSTRECKE.md, KS5/KS8): LinkedIn-Texte und
// Anrufleitfaeden, die der Mensch selbst einfuegt bzw. vor sich hat. AVA sendet sie
// nie selbst. AVA schreibt sie als ```kopiertext-Block; dieses Modul liest den Block.
// Rein (ohne Electron), gemeinsam fuer Oberflaeche und Hauptprozess.
//
// Format:
//
//   ```kopiertext
//   {"titel": "Notiz zur Kontaktanfrage", "kanal": "linkedin", "link": "https://…", "maxZeichen": 300}
//   Guten Tag Frau Muster, …
//   ```
//
// Die Kopfzeile ist EIN JSON-Objekt in der ersten Zeile; alle Felder sind optional, die
// ganze Zeile darf fehlen. Alles danach ist der Text und wird unveraendert kopiert (nur
// Leerzeilen am Rand fallen weg). So muss der Text nicht in JSON verpackt werden: keine
// maskierten Umbrueche, keine maskierten Anfuehrungszeichen.
//
// Geduldet, weil Modelle es so schreiben: eine Kopfzeile ueber mehrere Zeilen, eine
// Leerzeile zwischen Kopf und Text, und die Form von ```mail-entwurf (ein JSON-Objekt,
// das den Text im Feld "text" traegt). Eine kaputte Kopfzeile wird verworfen, nie kopiert.

import * as yup from "yup";

export interface Kopiertext {
  titel: string | null;
  /** Kurzname wie in der Kontaktstrecke: linkedin, telefon, brief, mail; sonst frei. */
  kanal: string | null;
  /** Nur http(s): Profil der Person oder Adresse des Beitrags. */
  link: string | null;
  /** Harte Grenze des Zielfelds (z. B. Notiz zur Kontaktanfrage); die Karte zaehlt dagegen. */
  maxZeichen: number | null;
  text: string;
}

// Der schliessende Zaun darf eingerueckt sein (Modelle ruecken Bloecke in Listen ein).
export const KOPIERTEXT_FENCE_RE = /```kopiertext\s*\n([\s\S]*?)\n[ \t]*```/g;
export const KOPIERTEXT_OPEN_RE = /```kopiertext\b/;

const KANAL_GLEICH: Record<string, string> = { anruf: "telefon", phone: "telefon", telefonat: "telefon", email: "mail", "e-mail": "mail" };
export const KOPIERTEXT_KANAL_TEXT: Record<string, string> = { linkedin: "LinkedIn", telefon: "Telefon", brief: "Brief", mail: "E-Mail" };

const kopfFelder = {
  titel: yup.string().trim().min(1).max(120).required(),
  kanal: yup.string().trim().lowercase().min(1).max(40).matches(/^[a-z0-9_-]+$/).required(),
  link: yup.string().trim().min(8).max(2000).required(),
  maxZeichen: yup.number().integer().min(1).max(100_000).required(),
  text: yup.string().max(20_000).required(),
};

/** Ein Feld der Kopfzeile; ungueltige Werte fallen weg, statt die Karte zu kippen. */
function feld<T>(schema: yup.Schema<T>, wert: unknown): T | null {
  if (wert === undefined || wert === null) return null;
  try {
    return schema.validateSync(wert, { strict: false });
  } catch {
    return null;
  }
}

/** Nur http(s)-Adressen werden zum Knopf; alles andere (javascript:, file:, Text) faellt weg. */
export function kopiertextLink(wert: unknown): string | null {
  const s = feld(kopfFelder.link, wert);
  if (!s) return null;
  try {
    const u = new URL(s);
    return u.protocol === "https:" || u.protocol === "http:" ? u.toString() : null;
  } catch {
    return null;
  }
}

/** Index der schliessenden Klammer zum Objekt, das bei Index 0 beginnt; -1, wenn es nicht schliesst. */
function objektEnde(s: string): number {
  let tiefe = 0;
  let imString = false;
  let escape = false;
  for (let i = 0; i < s.length; i++) {
    const z = s[i];
    if (imString) {
      if (escape) escape = false;
      else if (z === "\\") escape = true;
      else if (z === '"') imString = false;
      continue;
    }
    if (z === '"') imString = true;
    else if (z === "{") tiefe++;
    else if (z === "}") {
      tiefe--;
      if (tiefe === 0) return i;
    }
  }
  return -1;
}

/** Rohe Umbrueche innerhalb von JSON-Strings zu \n (wie beim Mail-Entwurf). */
function umbruecheMaskieren(raw: string): string {
  let aus = "";
  let imString = false;
  let escape = false;
  for (const z of raw) {
    if (imString) {
      if (escape) escape = false;
      else if (z === "\\") escape = true;
      else if (z === '"') imString = false;
      else if (z === "\n") {
        aus += "\\n";
        continue;
      } else if (z === "\r") continue;
      else if (z === "\t") {
        aus += "\\t";
        continue;
      }
    } else if (z === '"') imString = true;
    aus += z;
  }
  return aus;
}

/**
 * Zeichen so, wie ein Eingabefeld mit Laengengrenze sie zaehlt (UTF-16-Einheiten, Umbruch = 1).
 * Emojis zaehlen damit doppelt; das ist die strengere Zaehlung und haelt jede Grenze sicher ein.
 */
export function kopiertextZeichen(text: string): number {
  return text.replace(/\r\n?/g, "\n").trim().length;
}

/** Nimmt eine Einrueckung weg, die ALLE Zeilen tragen (eingerueckter Block); sie wuerde sonst mitkopiert. */
function ausruecken(s: string): string {
  const zeilen = s.split("\n");
  const belegt = zeilen.filter((z) => z.trim());
  const tiefe = Math.min(...belegt.map((z) => /^[ \t]*/.exec(z)?.[0].length ?? 0));
  return tiefe > 0 && Number.isFinite(tiefe) ? zeilen.map((z) => z.slice(Math.min(tiefe, z.length - z.trimStart().length))).join("\n") : s;
}

/** Prueft den Inhalt eines ```kopiertext-Blocks. */
export function kopiertextLesen(raw: unknown): { kopiertext: Kopiertext } | { fehler: string } {
  if (typeof raw !== "string" || !raw.trim()) return { fehler: "Der Block enthält keinen Text." };
  const s = ausruecken(raw.replace(/\r\n?/g, "\n").replace(/^(?:[ \t]*\n)+/, "")).trimStart();
  let kopf: Record<string, unknown> = {};
  let rest = s;
  if (s.startsWith("{")) {
    const ende = objektEnde(s);
    const danach = ende > 0 ? s.slice(ende + 1) : "";
    // Kopfzeile nur, wenn nach der Klammer die Zeile endet; sonst gehoert die Klammer zum Text.
    if (ende > 0 && /^[ \t]*(\n|$)/.test(danach)) {
      rest = danach;
      try {
        const p: unknown = JSON.parse(umbruecheMaskieren(s.slice(0, ende + 1)));
        if (p && typeof p === "object" && !Array.isArray(p)) kopf = p as Record<string, unknown>;
      } catch {
        // Kaputte Kopfzeile: verwerfen. Als Text stehen lassen hiesse, dass sie mitkopiert wird.
      }
    }
  }
  let text = rest.replace(/^(?:[ \t]*\n)+/, "").replace(/\s+$/, "");
  if (!text) text = (feld(kopfFelder.text, kopf["text"]) ?? "").replace(/\r\n?/g, "\n").trim();
  if (!text) return { fehler: "Der Block enthält keinen Text." };

  const kanalRoh = feld(kopfFelder.kanal, kopf["kanal"]);
  const max = feld(kopfFelder.maxZeichen, kopf["maxZeichen"]);
  return {
    kopiertext: {
      titel: feld(kopfFelder.titel, kopf["titel"]),
      kanal: kanalRoh ? (KANAL_GLEICH[kanalRoh] ?? kanalRoh) : null,
      link: kopiertextLink(kopf["link"]),
      maxZeichen: max,
      text,
    },
  };
}

/** Ueberschrift der Karte: der Titel aus der Kopfzeile, sonst nach Kanal. */
export function kopiertextTitel(k: Pick<Kopiertext, "titel" | "kanal">): string {
  if (k.titel) return k.titel;
  if (k.kanal === "linkedin") return "Text für LinkedIn";
  if (k.kanal === "telefon") return "Leitfaden für den Anruf";
  if (k.kanal === "brief") return "Brief";
  if (k.kanal === "mail") return "Text für die E-Mail";
  return "Text zum Kopieren";
}

/** Wohin der Link fuehrt; bestimmt die Beschriftung des Knopfs. */
export function kopiertextLinkArt(link: string): "profil" | "beitrag" | "link" {
  let u: URL;
  try {
    u = new URL(link);
  } catch {
    return "link";
  }
  const host = u.hostname.toLowerCase();
  if (!/(^|\.)linkedin\.com$/.test(host)) return "link";
  if (/^\/(in|company|school|showcase)\//i.test(u.pathname)) return "profil";
  if (/^\/(posts|pulse)\/|^\/feed\/update\//i.test(u.pathname)) return "beitrag";
  return "link";
}

export const KOPIERTEXT_LINK_TEXT: Record<"profil" | "beitrag" | "link", string> = {
  profil: "Profil öffnen",
  beitrag: "Beitrag öffnen",
  link: "Link öffnen",
};

/** Baut einen Block (Kopfzeile in einer Zeile, dann der Text); Gegenstueck zu kopiertextLesen. */
export function kopiertextBlock(k: { titel?: string | null; kanal?: string | null; link?: string | null; maxZeichen?: number | null; text: string }): string {
  const kopf: Record<string, unknown> = {};
  if (k.titel) kopf["titel"] = k.titel;
  if (k.kanal) kopf["kanal"] = k.kanal;
  if (k.link) kopf["link"] = k.link;
  if (k.maxZeichen) kopf["maxZeichen"] = k.maxZeichen;
  const kopfzeile = Object.keys(kopf).length ? `${JSON.stringify(kopf)}\n` : "";
  // Ein Zaun im Text wuerde den Block vorzeitig schliessen.
  const text = k.text.replace(/\r\n?/g, "\n").replace(/```/g, "'''").trim();
  return `\`\`\`kopiertext\n${kopfzeile}${text}\n\`\`\``;
}

/** Lesbarer Text fuer Kanaele ohne Karte (Telegram, Sprache): Titel, Text, Link. */
export function kopiertextAlsText(k: Kopiertext): string {
  const link = k.link ? `\n\n${KOPIERTEXT_LINK_TEXT[kopiertextLinkArt(k.link)].replace(" öffnen", "")}: ${k.link}` : "";
  return `${kopiertextTitel(k)}\n\n${k.text}${link}`;
}

/** Ersetzt alle Bloecke in einem Antworttext (fuer Kanaele ohne Karte). */
export function kopiertexteErsetzen(md: string, ersatz: (k: Kopiertext | null, raw: string) => string): string {
  return md.replace(KOPIERTEXT_FENCE_RE, (_m, raw: string) => {
    const r = kopiertextLesen(raw);
    return ersatz("kopiertext" in r ? r.kopiertext : null, raw);
  });
}
