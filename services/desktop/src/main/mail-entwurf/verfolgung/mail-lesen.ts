// Kopfzeilen und (fuer ausgewaehlte Mails) Inhalt in eine schlanke Form bringen.
// Gelesen wird mit mailparser wie in mail/imap-client.ts; hier bleibt nichts gespeichert.

import type { AddressObject, ParsedMail } from "mailparser";
import { adresseNormal, idNormal, REF_KOPFZEILE } from "./kennung";

export interface Kopf {
  /** Message-ID ohne spitze Klammern, klein; null, wenn die Mail keine hat. */
  messageId: string | null;
  /** In-Reply-To und References zusammen, ohne Klammern, klein. */
  bezuege: string[];
  /** Absenderadresse, klein. */
  von: string | null;
  vonName: string | null;
  /** To und Cc, klein. */
  an: string[];
  betreff: string;
  datum: Date | null;
  /** Typ der Mail, z. B. "multipart/report". */
  inhaltsTyp: string;
  /** report-type bei multipart/report. */
  berichtsTyp: string | null;
  /** Neutrale Kennung aus X-AVA-Ref, falls vorhanden. */
  ref: string | null;
  /** Rohwert einer Kopfzeile (Name klein), null wenn sie fehlt. */
  wert(name: string): string | null;
}

export interface GeleseneMail {
  kopf: Kopf;
  text: string;
  html: string;
  /** Anhaenge mit Textinhalt (Zustellberichte tragen die Kopfzeilen der Ursprungsmail so). */
  teile: Array<{ typ: string; inhalt: string }>;
}

async function parsen(roh: Buffer): Promise<ParsedMail> {
  const { simpleParser } = (await import("mailparser")) as { simpleParser: (input: Buffer | string) => Promise<ParsedMail> };
  return simpleParser(roh);
}

function adressen(src: AddressObject | AddressObject[] | undefined): string[] {
  if (!src) return [];
  const aus: string[] = [];
  for (const e of Array.isArray(src) ? src : [src]) {
    for (const v of e.value ?? []) {
      const a = adresseNormal(v.address);
      if (a) aus.push(a);
    }
  }
  return aus;
}

function ids(v: string | string[] | undefined): string[] {
  if (!v) return [];
  const teile = (Array.isArray(v) ? v : [v]).flatMap((s) => s.match(/<[^<>\s]+>/g) ?? (s.trim() ? [s] : []));
  return teile.map(idNormal).filter(Boolean);
}

function kopfAus(p: ParsedMail): Kopf {
  const roh = new Map<string, string>();
  for (const h of p.headerLines ?? []) {
    if (roh.has(h.key)) continue;
    const wert = h.line.slice(h.line.indexOf(":") + 1).replace(/\r?\n[ \t]+/g, " ").trim();
    roh.set(h.key.toLowerCase(), wert);
  }
  const ct = p.headers.get("content-type") as { value?: string; params?: Record<string, string> } | undefined;
  const von = p.from?.value?.[0];
  const datum = p.date instanceof Date && Number.isFinite(p.date.getTime()) ? p.date : null;
  return {
    messageId: idNormal(p.messageId) || null,
    bezuege: [...new Set([...ids(p.inReplyTo), ...ids(p.references)])],
    von: adresseNormal(von?.address) || null,
    vonName: von?.name?.trim() || null,
    an: [...new Set([...adressen(p.to), ...adressen(p.cc)])],
    betreff: p.subject ?? "",
    datum,
    inhaltsTyp: (ct?.value ?? "text/plain").toLowerCase(),
    berichtsTyp: ct?.params?.["report-type"]?.toLowerCase() ?? null,
    ref: roh.get(REF_KOPFZEILE.toLowerCase())?.split(/\s+/)[0] || null,
    wert: (name) => roh.get(name.toLowerCase()) ?? null,
  };
}

/** Nur die Kopfzeilen (Block endet mit einer Leerzeile oder nicht, beides geht). */
export async function kopfLesen(roh: Buffer): Promise<Kopf> {
  const mitEnde = roh.subarray(-4).toString() === "\r\n\r\n" ? roh : Buffer.concat([roh, Buffer.from("\r\n\r\n")]);
  return kopfAus(await parsen(mitEnde));
}

/** Eine ganze (ggf. gekuerzte) Mail. */
export async function mailLesen(roh: Buffer): Promise<GeleseneMail> {
  const p = await parsen(roh);
  const teile: GeleseneMail["teile"] = [];
  for (const a of p.attachments ?? []) {
    const typ = (a.contentType ?? "").toLowerCase();
    if (!/^(text\/rfc822-headers|message\/rfc822|message\/delivery-status|message\/global|text\/plain)/.test(typ)) continue;
    if (!Buffer.isBuffer(a.content) || a.content.length > 512 * 1024) continue;
    teile.push({ typ, inhalt: a.content.toString("utf8") });
  }
  return { kopf: kopfAus(p), text: p.text ?? "", html: typeof p.html === "string" ? p.html : "", teile };
}
