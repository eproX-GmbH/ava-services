// Ablage erzeugter Dokumente je Konto: userData/dokumente/.
//
//   <id>.pdf    das Dokument
//   <id>.json   kleine Metadatei: Titel, Empfaenger, Pruefsumme, erstellt am, Fassung
//
// Eine Aenderung ueberschreibt nie: jede neue Fassung bekommt eine neue id und
// verweist auf ihren Vorgaenger. Die Pruefsumme (sha256 der PDF-Bytes) weist genau
// eine Fassung aus; `lese` meldet, ob die Datei noch zu ihr passt.

import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import * as yup from "yup";
import { paths } from "../../core/platform";

export interface DokumentMeta {
  id: string;
  titel: string;
  /** Anschriftzeilen des Empfaengers; leer bei Dokumenten ohne Anschrift. */
  empfaenger: string[];
  /** sha256 der PDF-Bytes, hexadezimal. */
  pruefsumme: string;
  erstelltAm: string;
  /** 1 fuer das erste Dokument, 2 fuer die erste Aenderung und so weiter. */
  fassung: number;
  vorgaengerId: string | null;
  seiten: number;
  bytes: number;
  /** Vorlage, aus der das Dokument entstand; null ohne Vorlage. */
  vorlageId: string | null;
}

export interface DokumentAblegen {
  pdf: Uint8Array;
  seiten: number;
  titel: string;
  empfaenger?: string[];
  /** Dokument, das diese Fassung ersetzt. */
  vorgaengerId?: string | null;
  vorlageId?: string | null;
  /** Zeitpunkt der Ablage; Standard jetzt (Tests setzen ihn fest). */
  erstelltAm?: Date;
}

const ID_RE = /^dok-[0-9a-f]{10}$/;

const META_SCHEMA = yup.object({
  id: yup.string().matches(ID_RE).required(),
  titel: yup.string().max(300).required(),
  empfaenger: yup.array().of(yup.string().max(300).defined()).max(12).required(),
  pruefsumme: yup.string().matches(/^[0-9a-f]{64}$/).required(),
  erstelltAm: yup.string().required(),
  fassung: yup.number().integer().min(1).required(),
  vorgaengerId: yup.string().matches(ID_RE).nullable().defined(),
  seiten: yup.number().integer().min(1).required(),
  bytes: yup.number().integer().min(1).required(),
  vorlageId: yup.string().max(60).nullable().defined(),
});

export function pruefsummeVon(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export class DokumentAblage {
  private readonly ordnerQuelle: () => string;
  private readonly gemeldet = new Set<string>();

  /** Ohne Angabe liegt die Ablage im Konto-Ordner (userData/dokumente). */
  constructor(ordner?: string | (() => string)) {
    this.ordnerQuelle = typeof ordner === "function" ? ordner : () => ordner ?? join(paths().get("userData"), "dokumente");
  }

  private ordner(): string {
    const o = this.ordnerQuelle();
    mkdirSync(o, { recursive: true });
    return o;
  }

  /** Absoluter Pfad der PDF-Datei zu einer id (auch wenn es sie nicht gibt). */
  pfad(id: string): string {
    return join(this.ordner(), `${id.replace(/[^a-z0-9-]/g, "")}.pdf`);
  }

  private metaPfad(id: string): string {
    return join(this.ordner(), `${id.replace(/[^a-z0-9-]/g, "")}.json`);
  }

  private leseMeta(pfad: string): DokumentMeta | null {
    try {
      const roh: unknown = JSON.parse(readFileSync(pfad, "utf8"));
      return META_SCHEMA.validateSync(roh, { stripUnknown: true }) as DokumentMeta;
    } catch (err) {
      // Je Datei nur einmal melden: die Liste wird bei jedem Werkzeugaufruf gelesen.
      if (!this.gemeldet.has(pfad)) {
        this.gemeldet.add(pfad);
        console.warn(`[dokument] Ablage: ${basename(pfad)} übersprungen: ${err instanceof Error ? err.message : String(err)}`);
      }
      return null;
    }
  }

  meta(id: string): DokumentMeta | null {
    if (!ID_RE.test(id)) return null;
    const p = this.metaPfad(id);
    if (!existsSync(p) || !existsSync(this.pfad(id))) return null;
    return this.leseMeta(p);
  }

  /** Alle abgelegten Dokumente, neueste zuerst. */
  liste(): DokumentMeta[] {
    const o = this.ordner();
    const out: DokumentMeta[] = [];
    for (const f of readdirSync(o)) {
      if (!f.endsWith(".json")) continue;
      const m = this.leseMeta(join(o, f));
      if (m && `${m.id}.json` === f && existsSync(this.pfad(m.id))) out.push(m);
    }
    return out.sort((a, b) => (a.erstelltAm === b.erstelltAm ? b.fassung - a.fassung || a.id.localeCompare(b.id) : a.erstelltAm < b.erstelltAm ? 1 : -1));
  }

  /** Dokument samt Bytes. `unveraendert` ist false, wenn die Datei nicht mehr zur Pruefsumme passt. */
  lese(id: string): { meta: DokumentMeta; pdf: Buffer; pfad: string; unveraendert: boolean } | null {
    const meta = this.meta(id);
    if (!meta) return null;
    try {
      const pdf = readFileSync(this.pfad(id));
      return { meta, pdf, pfad: this.pfad(id), unveraendert: pruefsummeVon(pdf) === meta.pruefsumme };
    } catch {
      return null;
    }
  }

  /** Legt ein Dokument ab. Mit `vorgaengerId` entsteht die naechste Fassung; der Vorgaenger bleibt erhalten. */
  ablegen(eintrag: DokumentAblegen): DokumentMeta {
    if (eintrag.pdf.byteLength === 0) throw new Error("Das Dokument ist leer und wird nicht abgelegt.");
    let fassung = 1;
    const vorgaengerId = eintrag.vorgaengerId ?? null;
    if (vorgaengerId) {
      const vor = this.meta(vorgaengerId);
      if (!vor) throw new Error(`Das Dokument „${vorgaengerId}“, das ersetzt werden soll, gibt es nicht.`);
      fassung = vor.fassung + 1;
    }
    let id = "";
    do id = `dok-${randomUUID().replace(/-/g, "").slice(0, 10)}`;
    while (existsSync(this.metaPfad(id)) || existsSync(this.pfad(id)));

    const meta: DokumentMeta = {
      id,
      titel: eintrag.titel.trim().slice(0, 300) || "Dokument",
      empfaenger: (eintrag.empfaenger ?? []).map((z) => z.trim().slice(0, 300)).filter((z) => z.length > 0).slice(0, 12),
      pruefsumme: pruefsummeVon(eintrag.pdf),
      erstelltAm: (eintrag.erstelltAm ?? new Date()).toISOString(),
      fassung,
      vorgaengerId,
      seiten: Math.max(1, Math.trunc(eintrag.seiten)),
      bytes: eintrag.pdf.byteLength,
      vorlageId: eintrag.vorlageId ?? null,
    };
    // Erst das Dokument, dann die Metadatei: ohne Metadatei gilt es als nicht abgelegt.
    const ziel = this.pfad(id);
    writeFileSync(`${ziel}.tmp`, eintrag.pdf);
    renameSync(`${ziel}.tmp`, ziel);
    const metaZiel = this.metaPfad(id);
    writeFileSync(`${metaZiel}.tmp`, JSON.stringify(meta, null, 2));
    renameSync(`${metaZiel}.tmp`, metaZiel);
    return meta;
  }

  /** Alle Fassungen bis zu dieser, aelteste zuerst (folgt den Verweisen auf den Vorgaenger). */
  verlauf(id: string): DokumentMeta[] {
    const kette: DokumentMeta[] = [];
    const gesehen = new Set<string>();
    let aktuell: string | null = id;
    while (aktuell && !gesehen.has(aktuell)) {
      gesehen.add(aktuell);
      const m = this.meta(aktuell);
      if (!m) break;
      kette.unshift(m);
      aktuell = m.vorgaengerId;
    }
    return kette;
  }

  /** Loescht genau diese Fassung; andere Fassungen bleiben. */
  loesche(id: string): boolean {
    if (!ID_RE.test(id)) return false;
    const da = existsSync(this.metaPfad(id)) || existsSync(this.pfad(id));
    rmSync(this.metaPfad(id), { force: true });
    rmSync(this.pfad(id), { force: true });
    return da;
  }
}
