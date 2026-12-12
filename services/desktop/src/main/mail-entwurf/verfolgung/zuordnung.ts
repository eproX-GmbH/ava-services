// Zuordnung von Mails zu abgelegten Entwuerfen (docs/PLAN_KONTAKTSTRECKE.md, KS4).
// Entschieden wird allein an den Kopfzeilen; erst danach wird eine Mail geoeffnet.
//
// Gesendet-Ordner: Treffer ueber die Message-ID oder die neutrale Kennung. Rueckfall,
// weil Mailprogramme beides beim Senden ersetzen koennen: gleiche Empfaengeradresse
// plus gleicher normalisierter Betreff innerhalb eines Zeitfensters nach dem Ablegen.
//
// Posteingang, in dieser Reihenfolge:
//   Zustellbericht → LinkedIn-Benachrichtigung (nur wenn eingeschaltet) →
//   Antwort mit Bezug auf eine bekannte Message-ID → Antwort von einer Adresse,
//   an die ein verfolgter Entwurf ging. Alles andere bleibt ungeoeffnet.

import type { EntwurfBezug } from "../../../shared/mail-verfolgung";
import { betreffNormal, idHash } from "./kennung";
import { istLinkedinAbsender, linkedinKandidat } from "./linkedin";
import type { Kopf } from "./mail-lesen";
import type { VerfolgterEntwurf } from "./speicher";
import { fehlgeschlageneLautKopf, istZustellbericht } from "./zustellbericht";

const TAG_MS = 86_400_000;
/** Rueckfall im Gesendet-Ordner: so lange nach dem Ablegen gilt gleicher Empfaenger plus gleicher Betreff. */
export const RUECKFALL_FENSTER_TAGE = 30;
/** Antworten und Ruecklaeufer nur ueber die Adresse: so lange nach Versand (sonst Ablegen). */
export const ANTWORT_FENSTER_TAGE = 90;
/** Uhren von Rechner und Mailserver laufen nicht gleich. */
const TOLERANZ_MS = 10 * 60_000;

const zeit = (iso: string | undefined): number => {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(t) ? t : 0;
};

export function bezugVon(e: VerfolgterEntwurf): EntwurfBezug {
  return {
    ...(e.companyId ? { companyId: e.companyId } : {}),
    ...(e.personId ? { personId: e.personId } : {}),
    ...(e.leadId ? { leadId: e.leadId } : {}),
    ...(e.stufe ? { stufe: e.stufe } : {}),
  };
}

/** Nachschlagen ueber Hash, Kennung und Adresse. Haelt die Eintraege des Speichers selbst (Zustandswechsel sind sofort sichtbar). */
export class EntwurfIndex {
  private readonly hash = new Map<string, VerfolgterEntwurf>();
  private readonly ref = new Map<string, VerfolgterEntwurf>();
  private readonly adresse = new Map<string, VerfolgterEntwurf[]>();

  constructor(entwuerfe: readonly VerfolgterEntwurf[]) {
    for (const e of entwuerfe) {
      this.hash.set(e.idHash, e);
      for (const h of e.gesendetHashes) this.hash.set(h, e);
      this.ref.set(e.ref, e);
      for (const a of e.an) this.adresse.set(a, [...(this.adresse.get(a) ?? []), e]);
    }
  }

  nachId(messageId: string | null | undefined): VerfolgterEntwurf | undefined {
    const h = idHash(messageId);
    return h ? this.hash.get(h) : undefined;
  }

  nachRef(ref: string | null | undefined): VerfolgterEntwurf | undefined {
    return ref ? this.ref.get(ref) : undefined;
  }

  /** Nach dem Erkennen einer gesendeten Fassung: deren Message-ID fuer Antworten merken. */
  hashMerken(hash: string, e: VerfolgterEntwurf): void {
    if (hash) this.hash.set(hash, e);
  }

  kenntAdresse(a: string | null | undefined): boolean {
    return !!a && this.adresse.has(a);
  }

  /**
   * Juengster Entwurf an diese Adresse, zu dem eine Mail vom `am` passen kann:
   * nach dem Ablegen und hoechstens ANTWORT_FENSTER_TAGE nach Versand (sonst Ablegen).
   */
  fuerAdresse(a: string | null | undefined, am: number): VerfolgterEntwurf | undefined {
    if (!a) return undefined;
    let bester: VerfolgterEntwurf | undefined;
    for (const e of this.adresse.get(a) ?? []) {
      const ab = zeit(e.abgelegtAm);
      const bis = (zeit(e.gesendetAm) || ab) + ANTWORT_FENSTER_TAGE * TAG_MS;
      if (am < ab - TOLERANZ_MS || am > bis) continue;
      if (!bester || ab > zeit(bester.abgelegtAm)) bester = e;
    }
    return bester;
  }

  /** Rueckfall im Gesendet-Ordner: noch nicht als gesendet erkannter Entwurf an diese Adresse mit diesem Betreff. */
  rueckfall(a: string, betreff: string, am: number): VerfolgterEntwurf | undefined {
    const b = betreffNormal(betreff);
    let bester: VerfolgterEntwurf | undefined;
    for (const e of this.adresse.get(a) ?? []) {
      if (e.zustand !== "abgelegt" || betreffNormal(e.betreff) !== b) continue;
      const ab = zeit(e.abgelegtAm);
      if (am < ab - TOLERANZ_MS || am > ab + RUECKFALL_FENSTER_TAGE * TAG_MS) continue;
      if (!bester || ab > zeit(bester.abgelegtAm)) bester = e;
    }
    return bester;
  }
}

export interface GesendetTreffer {
  entwurf: VerfolgterEntwurf;
  ueber: "kennung" | "rueckfall";
  /** Adresse des Kontakts, an den die Mail ging. */
  email: string | undefined;
}

/** Gehoert eine Mail aus dem Gesendet-Ordner zu einem abgelegten Entwurf? */
export function gesendetZuordnen(k: Kopf, index: EntwurfIndex, eingang: Date | null): GesendetTreffer | null {
  const empfaenger = (e: VerfolgterEntwurf) => e.an.find((a) => k.an.includes(a)) ?? e.an[0];
  const direkt = index.nachId(k.messageId) ?? index.nachRef(k.ref);
  if (direkt) return { entwurf: direkt, ueber: "kennung", email: empfaenger(direkt) };
  const am = (k.datum ?? eingang ?? new Date()).getTime();
  for (const a of k.an) {
    const e = index.rueckfall(a, k.betreff, am);
    if (e) return { entwurf: e, ueber: "rueckfall", email: a };
  }
  return null;
}

export type EingangWahl =
  | { art: "zustellbericht" }
  | { art: "linkedin" }
  | { art: "antwort"; entwurf: VerfolgterEntwurf; ueber: "bezug" | "adresse" };

function massenmail(k: Kopf): boolean {
  return k.wert("list-id") !== null || k.wert("list-unsubscribe") !== null || /\b(?:bulk|list|junk)\b/i.test(k.wert("precedence") ?? "");
}

/**
 * Soll eine Mail aus dem Posteingang geoeffnet werden, und als was? null = nein.
 * `eigene` sind die Adressen des Nutzers.
 */
export function eingangEinordnen(k: Kopf, index: EntwurfIndex, opts: { linkedin: boolean; eigene: Set<string>; eingang: Date | null }): EingangWahl | null {
  // Die verfolgte Mail selbst (an die eigene Adresse geschickt) ist keine Antwort.
  if (index.nachId(k.messageId)) return null;

  if (k.inhaltsTyp === "multipart/report" || istZustellbericht(k)) {
    // Lesebestaetigungen und andere Berichte sind keine Zustellberichte.
    if (!istZustellbericht(k)) return null;
    const laut = fehlgeschlageneLautKopf(k);
    if (laut.length > 0 && !laut.some((a) => index.kenntAdresse(a))) return null;
    return { art: "zustellbericht" };
  }

  if (istLinkedinAbsender(k)) return opts.linkedin && linkedinKandidat(k) ? { art: "linkedin" } : null;

  for (const id of k.bezuege) {
    const e = index.nachId(id);
    if (e) return { art: "antwort", entwurf: e, ueber: "bezug" };
  }

  // Nur ueber die Adresse: keine Rundbriefe, keine Mail von sich selbst.
  if (!k.von || opts.eigene.has(k.von) || massenmail(k)) return null;
  const am = (k.datum ?? opts.eingang ?? new Date()).getTime();
  const e = index.fuerAdresse(k.von, am);
  return e ? { art: "antwort", entwurf: e, ueber: "adresse" } : null;
}
