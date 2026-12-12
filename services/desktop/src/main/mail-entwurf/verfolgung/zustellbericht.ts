// Zustellberichte (RFC 3464): multipart/report mit message/delivery-status. Ausgewertet
// werden je Empfaenger Final-Recipient, Action und Status, dazu die Message-ID der
// Ursprungsmail aus dem angehaengten Kopf. Wo ein Server keinen maschinenlesbaren
// Bericht schickt, greift der Muster-Rueckfall aus contacts/email-muster/rueckmeldung.ts.

import { bounceAdressen } from "../../contacts/email-muster/rueckmeldung";
import { adresseNormal, idNormal, REF_KOPFZEILE } from "./kennung";
import type { GeleseneMail, Kopf } from "./mail-lesen";

const ABSENDER_RE = /^(mailer-daemon|postmaster|mail-daemon|bounces?|no-?reply\.bounce)@/i;
const BETREFF_RE = /(undeliver|unzustellbar|delivery (status|failure)|delivery has failed|mail delivery failed|returned mail|nicht zugestellt|zustellung fehlgeschlagen|failure notice|nicht zustellbar)/i;
const ADRESSE_RE = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi;

export interface Unzustellbar {
  /** Adresse, die nicht erreicht wurde (klein). */
  email: string;
  /** Statuscode und Text, gekuerzt. */
  grund: string;
}

export interface Zustellbericht {
  unzustellbar: Unzustellbar[];
  /** Message-IDs der Ursprungsmail, soweit der Bericht sie nennt (ohne Klammern, klein). */
  ursprungIds: string[];
  /** Neutrale Kennung der Ursprungsmail, falls der Bericht ihre Kopfzeilen traegt. */
  ursprungRef: string | null;
}

const SYSTEM_ABSENDER_RE = /^[^@]*(daemon|postmaster|bounce|mailer|no-?reply|system|admin|exchange)[^@]*@/i;

/**
 * Sieht die Mail nach ihren Kopfzeilen wie ein Zustellbericht aus? Der Betreff allein
 * reicht nicht (sonst wuerde jede Mail mit „Delivery Status“ im Betreff geoeffnet):
 * er zaehlt nur zusammen mit einem Systemabsender oder dem Vermerk „automatisch erzeugt“.
 */
export function istZustellbericht(k: Kopf): boolean {
  if (k.inhaltsTyp === "multipart/report") return k.berichtsTyp === null || k.berichtsTyp === "delivery-status";
  if (ABSENDER_RE.test(k.von ?? "")) return true;
  if (!BETREFF_RE.test(k.betreff)) return false;
  const auto = (k.wert("auto-submitted") ?? "").trim().toLowerCase();
  return SYSTEM_ABSENDER_RE.test(k.von ?? "") || (auto !== "" && !auto.startsWith("no"));
}

/** Adressen aus X-Failed-Recipients; leer, wenn die Kopfzeile fehlt. */
export function fehlgeschlageneLautKopf(k: Kopf): string[] {
  return (k.wert("x-failed-recipients") ?? "").split(/[\s,;]+/).map(adresseNormal).filter((a) => a.includes("@"));
}

/** Grund fuer das Protokoll: ohne Adressen (die steht im Ereignis), Leerraum zusammengezogen, gekuerzt. */
function kurz(s: string, max = 200): string {
  const t = s
    .replace(/<?[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}>?:?/gi, "")
    .replace(/\s+/g, " ")
    .trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

/** Felder eines Blocks „Name: Wert“ mit Fortsetzungszeilen. */
function felder(block: string): Map<string, string> {
  const aus = new Map<string, string>();
  let name: string | null = null;
  for (const zeile of block.split(/\r?\n/)) {
    const m = /^([A-Za-z][A-Za-z0-9-]*):\s*(.*)$/.exec(zeile);
    if (m) {
      name = m[1]!.toLowerCase();
      if (!aus.has(name)) aus.set(name, m[2]!.trim());
      else name = null;
    } else if (name && /^[ \t]+\S/.test(zeile)) {
      aus.set(name, `${aus.get(name) ?? ""} ${zeile.trim()}`);
    }
  }
  return aus;
}

function adresseAus(wert: string | undefined): string {
  if (!wert) return "";
  const nach = wert.includes(";") ? wert.slice(wert.indexOf(";") + 1) : wert;
  return adresseNormal(nach.match(ADRESSE_RE)?.[0] ?? "");
}

/**
 * Wertet einen Zustellbericht aus. `eigene` = Adressen des Nutzers (werden nie als
 * unzustellbar gemeldet). Liefert nur endgueltige Fehlschlaege (Action: failed),
 * keine Verzoegerungen.
 */
export function zustellberichtLesen(mail: GeleseneMail, eigene: Set<string> = new Set()): Zustellbericht {
  const alles = [mail.text, ...mail.teile.map((t) => t.inhalt)].join("\n\n");
  const unzustellbar = new Map<string, string>();

  // 1. Maschinenlesbar: Bloecke mit Final-Recipient.
  for (const block of alles.split(/\r?\n[ \t]*\r?\n/)) {
    if (!/^(final|original)-recipient:/im.test(block)) continue;
    const f = felder(block);
    const email = adresseAus(f.get("final-recipient")) || adresseAus(f.get("original-recipient"));
    const aktion = (f.get("action") ?? "").toLowerCase();
    if (!email || eigene.has(email) || !aktion.startsWith("fail")) continue;
    const status = f.get("status")?.match(/\d\.\d{1,3}\.\d{1,3}/)?.[0] ?? "";
    const diagnose = (f.get("diagnostic-code") ?? "").replace(/^[a-z0-9-]+;\s*/i, "");
    // Der Text des Servers nennt oft den Status noch einmal; dann nicht doppelt.
    const grund = diagnose ? (status && !diagnose.includes(status) ? `${status} ${diagnose}` : diagnose) : status;
    if (!unzustellbar.has(email)) unzustellbar.set(email, kurz(grund || "Zustellung fehlgeschlagen"));
  }

  // 2. Rueckfall ueber Absender- und Betreffmuster, wenn der Bericht nichts Maschinenlesbares traegt.
  if (unzustellbar.size === 0 && !/^action:\s*(delayed|delivered|relayed|expanded)/im.test(alles)) {
    const laut = fehlgeschlageneLautKopf(mail.kopf).filter((a) => !eigene.has(a));
    const muster = bounceAdressen({ from: { address: mail.kopf.von ?? "", name: mail.kopf.vonName }, subject: mail.kopf.betreff, bodyText: mail.text }, eigene);
    const code = mail.text.match(/\b[45]\.\d{1,3}\.\d{1,3}\b/)?.[0] ?? mail.text.match(/\b5[0-5]\d\b/)?.[0] ?? "";
    for (const email of [...laut, ...muster]) {
      if (!unzustellbar.has(email)) unzustellbar.set(email, kurz([code, mail.kopf.betreff].filter(Boolean).join(" ")));
    }
  }

  // Ursprungsmail: Message-ID und Kennung aus den angehaengten Kopfzeilen (nicht aus dem Kopf des Berichts).
  const ursprungIds = new Set<string>();
  for (const m of alles.matchAll(/^message-id:\s*(<[^<>\s]+>)/gim)) ursprungIds.add(idNormal(m[1]));
  const eigeneId = mail.kopf.messageId;
  if (eigeneId) ursprungIds.delete(eigeneId);
  const refTreffer = new RegExp(`^${REF_KOPFZEILE}:\\s*(\\S+)`, "im").exec(alles);

  return {
    unzustellbar: [...unzustellbar].map(([email, grund]) => ({ email, grund })),
    ursprungIds: [...ursprungIds],
    ursprungRef: refTreffer?.[1] ?? null,
  };
}
