// Gesellschafterliste uebernehmen (tenant.persist.shareholders.v1, Firmen-Verflechtungen):
// structured-content hat die Liste beim Nutzer gelesen und mit seinem LLM ausgewertet; hier geht
// das Ergebnis an master-data, wo der Qualitaetsfilter erneut laeuft und Personen zusammengefuehrt
// werden. Danach schliesst nachListe den Besuch und stoesst die Firmen-Gesellschafter an.
//
// Befund 2026-12-13 (Patrick: "Noch keine Gesellschafterliste gelesen" bei rund der Haelfte):
//   * Der Producer meldet jetzt jeden Abbruch als FEHLER mit Grund. Der wird als Stand gespeichert
//     (master-data laesst einen vorhandenen LISTE- oder KEINE-Stand stehen und vermerkt den
//     Fehler nur) und schliesst einen offenen Besuch der Rekursion.
//   * Scheitert das Speichern einer gelesenen Liste (master-data 400/500), wurde das bisher nur
//     protokolliert und die Registerzelle des Vorgangs rot gefaerbt. Jetzt entsteht ein Stand
//     FEHLER "Speichern fehlgeschlagen …", den der Reiter zeigt und die Nachholung aufgreift.
//     Nur wenn auch das scheitert, geht der Fehler an den Bus (Protokoll, Vorgang).
//
// Eigene Datei mit uebergebenen Abhaengigkeiten, damit sich der Ablauf ohne Bus und Netz pruefen
// laesst (scripts/test-gesellschafterliste.mjs).

import { loeseFirmenAuf, type Firma } from "./verflechtungen";

export type ListenErgebnisArt = "LISTE" | "KEINE" | "UNSICHER" | "FEHLER";

export interface ListenPersistAbhaengigkeiten {
  masterData: <T>(method: "POST" | "PUT", path: string, body?: unknown) => Promise<T>;
  /** Abschluss eines Auftrags fuer fruehere Listen festhalten (lib/fruehere-listen.ts). */
  fruehereGeprueft?: (p: { companyId: string; listen: number; fehler: string | null }) => Promise<void>;
  nachListe: (p: { tenantId: string; companyId: string; ursprungName: string | null; quelleTransactionId: string | null; firmen: Firma[]; ergebnis: ListenErgebnisArt; fehler?: string | null }) => Promise<void>;
  log: { info: (o: object, m?: string) => void; warn: (o: object, m?: string) => void; error: (o: object, m?: string) => void };
}

type Ereignis = { transaction?: unknown; data?: unknown };
type Ergebnis = {
  companyId: string;
  ergebnis?: unknown;
  /** Fruehere Liste (B34, PM-2026-0092): nur Zeilen unter ihrem Datum, der gueltige Stand bleibt. */
  historisch?: unknown;
  fehler?: unknown;
  listeDatum?: string;
  format?: string;
  liste?: Record<string, unknown> | null;
  gruende?: string[];
  /** Abschluss der frueheren Listen (ergebnis GEPRUEFT): so viele wurden gespeichert. */
  listen?: unknown;
  dokument?: Record<string, unknown>;
};

const PFAD = "/internal/companies/shareholders";

/** Ereignis einer frueheren Liste: ohne Vorgang, ohne Rekursion, ohne Einfluss auf Stufen und Stand. */
export function istFruehereListe(event: unknown): boolean {
  return (event as { data?: { result?: { historisch?: unknown } } } | undefined)?.data?.result?.historisch === true;
}

/** "master-data POST /internal/… → 400 {…}" in einen lesbaren Grund fuer den Stand fassen. */
export function speicherFehlerText(err: unknown): string {
  const roh = err instanceof Error ? err.message : String(err ?? "");
  const status = /→\s*(\d{3})/.exec(roh)?.[1];
  const rest = roh.replace(/^master-data\s+\S+\s+\S+\s*→\s*\d{3}\s*/, "").replace(/\s+/g, " ").trim();
  return `Speichern fehlgeschlagen${status ? ` (Stammdatendienst antwortet ${status})` : ""}${rest ? `: ${rest}` : ""}`.slice(0, 400);
}

export async function gesellschafterlisteUebernehmen(event: Ereignis, d: ListenPersistAbhaengigkeiten): Promise<void> {
  const data = event.data as { tenantId?: string; computedAt?: string; result?: Ergebnis } | undefined;
  if (!data?.result || typeof data.result.companyId !== "string") throw new Error("missing result.companyId");
  const r = data.result;
  const tenantId = String(data.tenantId ?? "");
  const gesehenAt = data.computedAt;
  const quelleTransactionId = typeof event.transaction === "string" ? event.transaction : null;
  const rekursion = async (firmen: Firma[], ergebnis: ListenErgebnisArt, ursprungName: string | null, fehler: string | null = null) => {
    try {
      await d.nachListe({ tenantId, companyId: r.companyId, ursprungName, quelleTransactionId, firmen, ergebnis, ...(fehler ? { fehler } : {}) });
    } catch (err) {
      d.log.warn({ companyId: r.companyId, err: (err as Error).message }, "[verflechtungen] Rekursion fehlgeschlagen");
    }
  };
  const fehlerSpeichern = (fehler: string) =>
    d.masterData("POST", PFAD, {
      companyId: r.companyId,
      ergebnis: "FEHLER",
      fehler: fehler.slice(0, 500),
      listeDatum: r.listeDatum ?? null,
      format: r.format,
      gesehenAt,
    });

  if (istFruehereListe(event)) {
    if (r.ergebnis === "GEPRUEFT") {
      const fehler = typeof r.fehler === "string" && r.fehler.trim() ? r.fehler.trim().slice(0, 300) : null;
      await d.fruehereGeprueft?.({ companyId: r.companyId, listen: Number(r.listen) || 0, fehler });
      return d.log.info({ companyId: r.companyId, listen: r.listen, fehler }, "[verflechtungen] fruehere Listen geprueft");
    }
    if (r.ergebnis !== "LISTE" || !r.liste) return d.log.warn({ companyId: r.companyId, listeDatum: r.listeDatum, ergebnis: r.ergebnis }, "[verflechtungen] fruehere Liste ohne Inhalt, verworfen");
    try {
      const { liste } = loeseFirmenAuf(r.liste as { gesellschafter?: Array<Record<string, unknown>> });
      const a = await d.masterData<{ gespeichert?: boolean; zeilen?: number; grund?: string }>("POST", `${PFAD}/historisch`, { liste: { ...liste, companyId: r.companyId } });
      d.log.info({ companyId: r.companyId, listeDatum: r.listeDatum, ...a }, "[verflechtungen] fruehere Liste");
    } catch (err) {
      // Aelterer Stammdatendienst ohne diesen Weg: Die Liste entfaellt, sonst nichts. Alles andere an den Bus.
      if (!/→\s*404\b/.test((err as Error).message)) throw err;
      d.log.warn({ companyId: r.companyId, listeDatum: r.listeDatum }, "[verflechtungen] master-data kennt fruehere Listen noch nicht");
    }
    return;
  }

  if (r.ergebnis === "KEINE") {
    await d.masterData("POST", PFAD, { companyId: r.companyId, ergebnis: "KEINE", gesehenAt });
    await rekursion([], "KEINE", null);
    return;
  }

  if (r.ergebnis === "LISTE" && r.liste) {
    // Firmen-Gesellschafter zur companyId aufloesen (Original-Regel), master-data zieht die Kanten.
    const { liste, firmen } = loeseFirmenAuf(r.liste as { gesellschafter?: Array<Record<string, unknown>> });
    let antwort: { ergebnis: string; unbekannteFirmen?: string[]; firmenIds?: string[]; gruende?: string[] };
    try {
      antwort = await d.masterData("POST", PFAD, { liste: { ...liste, companyId: r.companyId }, format: r.format, dokument: r.dokument, gesehenAt });
    } catch (err) {
      const grund = speicherFehlerText(err);
      d.log.error({ companyId: r.companyId, err: (err as Error).message }, "[verflechtungen] Liste nicht gespeichert, Stand FEHLER");
      try {
        await fehlerSpeichern(grund);
      } catch (err2) {
        // Nicht einmal der Fehler laesst sich vermerken: an den Bus weitergeben (Protokoll, Vorgang).
        throw new Error(`${(err as Error).message}; Stand FEHLER ebenfalls nicht gespeichert: ${(err2 as Error).message}`);
      }
      await rekursion([], "FEHLER", null, grund);
      return;
    }
    d.log.info({ companyId: r.companyId, ergebnis: antwort.ergebnis, firmen: firmen.length, unbekannt: antwort.unbekannteFirmen?.length ?? 0, gruende: antwort.gruende }, "[verflechtungen] Liste uebernommen");
    const firmaName = (liste as { firma?: { name?: unknown } }).firma?.name;
    // Kinder: von master-data aufgeloeste Firmen (auch per Namenshistorie) plus die per
    // Registerangabe abgeleiteten, die master-data noch nicht kennt (Register-Refresh).
    const bekannt = new Set(antwort.firmenIds ?? []);
    const kinder = [
      ...firmen.filter((f) => !bekannt.has(f.companyId) && (antwort.unbekannteFirmen ?? []).includes(f.companyId)),
      ...[...bekannt].map((id) => firmen.find((f) => f.companyId === id) ?? { companyId: id, gericht: "", art: "", nummer: "", zusatz: "", name: "" }),
    ];
    await rekursion(kinder, antwort.ergebnis === "LISTE" ? "LISTE" : "UNSICHER", typeof firmaName === "string" ? firmaName : null);
    return;
  }

  if (r.ergebnis === "FEHLER") {
    const fehler = typeof r.fehler === "string" && r.fehler.trim() ? r.fehler.trim() : "Lesen fehlgeschlagen (ohne Angabe eines Grundes)";
    await fehlerSpeichern(fehler);
    d.log.info({ companyId: r.companyId, fehler }, "[verflechtungen] Liste nicht gelesen, Stand FEHLER");
    await rekursion([], "FEHLER", null, fehler);
    return;
  }

  if (r.ergebnis === "UNSICHER") {
    // Bewusst als FEHLER mit Praefix: so versteht es auch ein master-data-Stand ohne eigenes
    // UNSICHER im Eingang; die Nachholung laesst diese Faelle aus (gleiche Liste, gleiches Urteil).
    await fehlerSpeichern(`UNSICHER: ${(r.gruende ?? []).join("; ").slice(0, 400)}`);
    d.log.info({ companyId: r.companyId, gruende: r.gruende }, "[verflechtungen] Liste unsicher, verworfen");
    await rekursion([], "UNSICHER", null);
    return;
  }

  // LISTE ohne Inhalt oder unbekanntes Ergebnis (neuerer Producer?): als Fehler sichtbar machen.
  const grund = r.ergebnis === "LISTE" ? "Liste ohne Inhalt übermittelt" : `Unbekanntes Ergebnis vom Leser: ${String(r.ergebnis).slice(0, 40)}`;
  await fehlerSpeichern(grund);
  d.log.warn({ companyId: r.companyId, ergebnis: r.ergebnis }, "[verflechtungen] Ergebnis nicht verwertbar, Stand FEHLER");
  await rekursion([], "FEHLER", null);
}
