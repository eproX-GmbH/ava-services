// Begrenztes Lesen im Entwurfs-Postfach (docs/PLAN_KONTAKTSTRECKE.md, E3 und KS4).
//
// Die Verfolgung spricht nur ueber diese kleine Schnittstelle mit dem Postfach:
// Kopfzeilen neuer Mails eines Ordners holen und einzelne, vorher ausgewaehlte
// Mails ganz lesen. Mehr kann sie nicht: kein Senden, kein Verschieben, kein
// Loeschen, kein Aendern von Markierungen. Die Ordner werden nur lesend geoeffnet
// (EXAMINE), imapflow holt Inhalte mit BODY.PEEK, eine Mail gilt danach also
// nicht als gelesen.
//
// Tests ersetzen die Schnittstelle durch Beispiel-Mails (scripts/test-mail-verfolgung.mts).

import { imapFehlerText } from "../../mail/imap-fehler";
import { postfachZugang } from "../postfach";

/** Kopfzeilen, die die Verfolgung liest. Alles andere bleibt auf dem Server. */
export const KOPF_FELDER = [
  "message-id",
  "in-reply-to",
  "references",
  "from",
  "to",
  "cc",
  "subject",
  "date",
  "content-type",
  "auto-submitted",
  "x-autoreply",
  "x-autorespond",
  "x-auto-response-suppress",
  "precedence",
  "x-failed-recipients",
  "list-id",
  "list-unsubscribe",
  "authentication-results",
  "x-ava-ref",
] as const;

export interface KopfAbruf {
  uid: number;
  /** Kopfzeilen-Block (nur die Felder aus KOPF_FELDER). */
  kopf: Buffer;
  /** Eingangsdatum laut Server. */
  eingang: Date | null;
}

export interface KopfAnfrage {
  /** Stand des letzten Laufs; passt die Gueltigkeit nicht mehr, wird wie beim ersten Lauf gelesen. */
  uidValidity: string | null;
  nachUid: number | null;
  /** Erster Lauf: nur Mails ab diesem Tag. */
  seit: Date;
  /** Hoechstens so viele Mails je Abruf (aelteste zuerst). */
  hoechstens: number;
}

export interface KopfAntwort {
  uidValidity: string;
  /** Naechste Nummer, die der Server vergibt. */
  uidNext: number;
  mails: KopfAbruf[];
  /** true = es gibt mehr als `hoechstens`; der naechste Abruf setzt fort. */
  mehr: boolean;
}

export interface VerfolgungPostfach {
  /** Pfade der beiden Ordner; `gesendet` ist null, wenn keiner gefunden wird. */
  ordner(): Promise<{ gesendet: string | null; eingang: string }>;
  /** Nur Kopfzeilen, aufsteigend nach Nummer. */
  kopfzeilen(pfad: string, ab: KopfAnfrage): Promise<KopfAntwort>;
  /** Eine ausgewaehlte Mail, gekuerzt auf `maxBytes`. null = gibt es nicht mehr. */
  inhalt(pfad: string, uid: number, maxBytes: number): Promise<Buffer | null>;
  schliessen(): Promise<void>;
}

export type VerfolgungPostfachFabrik = () => Promise<VerfolgungPostfach>;

type OrdnerEintrag = { path: string; specialUse?: string; flags?: Set<string> | string[] };

/** Gesendet-Ordner finden: RFC 6154 \Sent, sonst uebliche Namen (wie mail/imap-client.ts findFolder). */
export function gesendetOrdner(liste: OrdnerEintrag[]): string | null {
  for (const m of liste) {
    const flags = Array.isArray(m.flags) ? m.flags : m.flags ? [...m.flags] : [];
    if (m.specialUse === "\\Sent" || flags.includes("\\Sent")) return m.path;
  }
  const nachName = new Map(liste.map((m) => [m.path.toLowerCase(), m.path]));
  for (const k of [
    "Sent",
    "Gesendet",
    "Gesendete Elemente",
    "Gesendete Objekte",
    "Gesendete Nachrichten",
    "Sent Items",
    "Sent Messages",
    "Sent Mail",
    "INBOX.Sent",
    "INBOX/Sent",
    "INBOX.Gesendet",
    "INBOX/Gesendet",
    "INBOX.Gesendete Objekte",
    "INBOX.Sent Messages",
    "[Gmail]/Sent Mail",
    "[Gmail]/Gesendet",
    "[Google Mail]/Gesendet",
  ]) {
    const t = nachName.get(k.toLowerCase());
    if (t) return t;
  }
  return null;
}

/** Posteingang: INBOX in der Schreibweise des Servers. */
export function eingangOrdner(liste: OrdnerEintrag[]): string {
  return liste.find((m) => m.path.toUpperCase() === "INBOX")?.path ?? "INBOX";
}

/** Schmale Sicht auf imapflow: nur, was das Lesen braucht. */
interface LeseClient {
  connect(): Promise<void>;
  on(ereignis: "error", fn: (err: Error) => void): unknown;
  list(): Promise<OrdnerEintrag[]>;
  getMailboxLock(pfad: string, opts?: { readOnly?: boolean }): Promise<{ release(): void }>;
  mailbox: false | { uidValidity: bigint; uidNext: number };
  search(frage: Record<string, unknown>, opts?: { uid?: boolean }): Promise<number[] | false>;
  fetch(bereich: string, frage: Record<string, unknown>, opts?: { uid?: boolean }): AsyncIterable<{ uid: number; headers?: Buffer; internalDate?: Date | string }>;
  fetchOne(nr: string, frage: Record<string, unknown>, opts?: { uid?: boolean }): Promise<false | { source?: Buffer }>;
  logout(): Promise<void>;
  close(): void;
}

function alsDatum(v: Date | string | undefined): Date | null {
  if (!v) return null;
  const d = v instanceof Date ? v : new Date(v);
  return Number.isFinite(d.getTime()) ? d : null;
}

/** Umsetzung ueber IMAP mit den Zugangsdaten des Entwurfs-Postfachs. Eine Verbindung je Lauf. */
export const imapVerfolgungPostfach: VerfolgungPostfachFabrik = async () => {
  const z = postfachZugang();
  if (!z) throw new Error("Das Entwurfs-Postfach ist nicht eingerichtet oder das Passwort ist nicht lesbar.");
  const { ImapFlow } = (await import("imapflow")) as unknown as { ImapFlow: new (o: Record<string, unknown>) => LeseClient };
  // disableAutoIdle: Die Verbindung lebt nur fuer einen Durchgang und wartet nicht auf neue Mails.
  const c = new ImapFlow({ host: z.host, port: z.port, secure: z.secure, auth: { user: z.user, pass: z.pass }, logger: false, emitLogs: false, socketTimeout: 60_000, disableAutoIdle: true });
  // Ohne Zuhoerer wuerde ein Verbindungsfehler den Prozess beenden; der laufende Befehl scheitert ohnehin.
  c.on("error", () => undefined);
  const lesbar = (err: unknown) => new Error(imapFehlerText(err, z.host));
  try {
    await c.connect();
  } catch (err) {
    throw lesbar(err);
  }
  let zu = false;

  const imOrdner = async <T>(pfad: string, fn: (mb: { uidValidity: string; uidNext: number }) => Promise<T>): Promise<T> => {
    let sperre: { release(): void } | null = null;
    try {
      sperre = await c.getMailboxLock(pfad, { readOnly: true });
      const mb = c.mailbox;
      if (!mb) throw new Error(`Ordner ${pfad} lässt sich nicht öffnen.`);
      return await fn({ uidValidity: String(mb.uidValidity), uidNext: Number(mb.uidNext) || 1 });
    } catch (err) {
      throw lesbar(err);
    } finally {
      sperre?.release();
    }
  };

  return {
    async ordner() {
      try {
        const liste = await c.list();
        return { gesendet: gesendetOrdner(liste), eingang: eingangOrdner(liste) };
      } catch (err) {
        throw lesbar(err);
      }
    },

    kopfzeilen: (pfad, ab) =>
      imOrdner(pfad, async (mb) => {
        const fortsetzen = ab.uidValidity === mb.uidValidity && ab.nachUid !== null;
        const gefunden = fortsetzen ? await c.search({ uid: `${(ab.nachUid ?? 0) + 1}:*` }, { uid: true }) : await c.search({ since: ab.seit }, { uid: true });
        // „n:*“ liefert immer mindestens die letzte Mail, auch wenn sie aelter ist.
        const alle = (gefunden || []).filter((u) => !fortsetzen || u > (ab.nachUid ?? 0)).sort((a, b) => a - b);
        const uids = alle.slice(0, Math.max(1, ab.hoechstens));
        const mails: KopfAbruf[] = [];
        if (uids.length > 0) {
          const gewollt = new Set(uids);
          // Als Bereich abrufen (eine lange Nummernliste sprengt bei manchen Servern die Zeilenlaenge).
          for await (const m of c.fetch(`${uids[0]}:${uids[uids.length - 1]}`, { uid: true, internalDate: true, headers: [...KOPF_FELDER] }, { uid: true })) {
            if (!gewollt.has(m.uid) || !m.headers) continue;
            mails.push({ uid: m.uid, kopf: m.headers, eingang: alsDatum(m.internalDate) });
          }
          mails.sort((a, b) => a.uid - b.uid);
        }
        return { uidValidity: mb.uidValidity, uidNext: mb.uidNext, mails, mehr: alle.length > uids.length };
      }),

    inhalt: (pfad, uid, maxBytes) =>
      imOrdner(pfad, async () => {
        const m = await c.fetchOne(String(uid), { uid: true, source: { start: 0, maxLength: maxBytes } }, { uid: true });
        return m && m.source ? m.source : null;
      }),

    async schliessen() {
      if (zu) return;
      zu = true;
      let zeiger: NodeJS.Timeout | undefined;
      try {
        await Promise.race([
          c.logout(),
          new Promise<void>((fertig) => {
            zeiger = setTimeout(fertig, 2000);
            zeiger.unref?.();
          }),
        ]);
      } catch {
        /* Verbindung war schon weg */
      } finally {
        if (zeiger) clearTimeout(zeiger);
        try {
          c.close();
        } catch {
          /* schon geschlossen */
        }
      }
    },
  };
};
