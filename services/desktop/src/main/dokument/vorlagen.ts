// Speicher fuer Dokument-Vorlagen je Konto: userData/dokument-vorlagen/.
//
//   <id>.json         Vorlage: Gestaltung, Rechenblaetter, Angaben zum Briefbogen
//   <id>.briefbogen   der Briefbogen selbst (PDF, PNG oder JPG; der Typ steht in der Vorlage)
//
// Ablage wie bei den festen Mail-Anhaengen (mail-entwurf/feste-anhaenge.ts): eine
// Klasse ueber einem Ordner, ohne Electron, laeuft auch im Server. Alles, was von
// der Platte oder von aussen kommt, wird mit yup geprueft; eine kaputte Datei
// blendet nur diese eine Vorlage aus.

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, isAbsolute, join } from "node:path";
import * as yup from "yup";
import { PDFDocument } from "pdf-lib";
import { paths } from "../../core/platform";
import { briefbogenTypErkennen } from "./erzeugen";
import { rechenblattPruefen } from "./rechenblatt";
import {
  BRIEFBOGEN_SEITEN,
  BRIEFBOGEN_TYPEN,
  GESTALTUNG_SCHEMA,
  RECHENBLATT_SCHEMA,
  STANDARD_GESTALTUNG,
  type BenanntesRechenblatt,
  type BriefbogenSeiten,
  type BriefbogenTyp,
  type VorlageFuerErzeugung,
  type VorlagenGestaltung,
} from "./typen";

export const VORLAGEN_MAX = 30;
export const BRIEFBOGEN_MAX_BYTES = 10 * 1024 * 1024;

export interface BriefbogenAngabe {
  typ: BriefbogenTyp;
  seiten: BriefbogenSeiten;
  /** Dateiname, unter dem der Nutzer den Briefbogen hinterlegt hat. */
  name: string;
  bytes: number;
  pruefsumme: string;
}

export interface DokumentVorlage extends VorlagenGestaltung {
  id: string;
  name: string;
  beschreibung: string | null;
  briefbogen: BriefbogenAngabe | null;
  rechenblaetter: BenanntesRechenblatt[];
  angelegt: string;
  geaendert: string;
}

/** Briefbogen beim Speichern: aus einer Datei auf der Platte oder aus Bytes (Chat-Anhang). */
export type BriefbogenQuelle = { pfad: string } | { bytes: Uint8Array; name: string };

export interface VorlageSpeichern extends Partial<VorlagenGestaltung> {
  /** Vorhandene Vorlage aendern; ohne id wird eine neue angelegt. */
  id?: string;
  name?: string;
  beschreibung?: string | null;
  rechenblaetter?: BenanntesRechenblatt[];
  /** Neuer Briefbogen; null entfernt den vorhandenen; ohne Angabe bleibt er. */
  briefbogen?: BriefbogenQuelle | null;
  briefbogenSeiten?: BriefbogenSeiten;
}

const BRIEFBOGEN_SCHEMA = yup.object({
  typ: yup.string().oneOf([...BRIEFBOGEN_TYPEN]).required(),
  seiten: yup.string().oneOf([...BRIEFBOGEN_SEITEN]).required(),
  name: yup.string().max(200).required(),
  bytes: yup.number().integer().min(1).required(),
  pruefsumme: yup.string().matches(/^[0-9a-f]{64}$/).required(),
});

export const VORLAGE_SCHEMA = GESTALTUNG_SCHEMA.concat(
  yup.object({
    id: yup.string().matches(/^[a-z0-9][a-z0-9-]{0,59}$/).required(),
    name: yup.string().trim().min(1).max(80).required(),
    beschreibung: yup.string().trim().max(300).nullable().defined(),
    briefbogen: BRIEFBOGEN_SCHEMA.nullable().defined(),
    rechenblaetter: yup.array().of(RECHENBLATT_SCHEMA.required()).max(20).required(),
    angelegt: yup.string().required(),
    geaendert: yup.string().required(),
  }),
);

/** Kennung aus dem Namen: klein, ohne Umlaute und Sonderzeichen ("Brief Köln" → "brief-koeln"). */
export function vorlagenKennung(name: string): string {
  const s = name
    .toLowerCase()
    .replace(/ä/g, "ae")
    .replace(/ö/g, "oe")
    .replace(/ü/g, "ue")
    .replace(/ß/g, "ss")
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/g, "");
  return s || "vorlage";
}

/** Prueft, dass sich die Datei wirklich als Hintergrund verwenden laesst. */
async function briefbogenPruefen(bytes: Uint8Array, typ: BriefbogenTyp): Promise<void> {
  try {
    if (typ === "pdf") {
      const quelle = await PDFDocument.load(bytes, { updateMetadata: false });
      if (quelle.getPageCount() === 0) throw new Error("leer");
      return;
    }
    const probe = await PDFDocument.create({ updateMetadata: false });
    if (typ === "png") await probe.embedPng(bytes);
    else await probe.embedJpg(bytes);
  } catch (err) {
    const grund = err instanceof Error ? err.message : String(err);
    throw new Error(
      /encrypt/i.test(grund)
        ? "Der Briefbogen ist mit einem Kennwort geschützt. Bitte eine ungeschützte Fassung verwenden."
        : "Die Datei lässt sich nicht als Briefbogen verwenden. Bitte eine PDF-, PNG- oder JPG-Datei nehmen.",
    );
  }
}

export class DokumentVorlagen {
  private readonly ordnerQuelle: () => string;
  private readonly gemeldet = new Set<string>();

  /** Ohne Angabe liegt der Speicher im Konto-Ordner (userData/dokument-vorlagen). */
  constructor(ordner?: string | (() => string)) {
    this.ordnerQuelle = typeof ordner === "function" ? ordner : () => ordner ?? join(paths().get("userData"), "dokument-vorlagen");
  }

  private ordner(): string {
    const o = this.ordnerQuelle();
    mkdirSync(o, { recursive: true });
    return o;
  }

  private datei(id: string): string {
    return join(this.ordner(), `${id.replace(/[^a-z0-9-]/g, "")}.json`);
  }

  private bogenDatei(id: string): string {
    return join(this.ordner(), `${id.replace(/[^a-z0-9-]/g, "")}.briefbogen`);
  }

  private leseDatei(pfad: string): DokumentVorlage | null {
    try {
      const roh: unknown = JSON.parse(readFileSync(pfad, "utf8"));
      const v = VORLAGE_SCHEMA.validateSync(roh, { stripUnknown: true }) as DokumentVorlage;
      // Fehlt die Datei zum Briefbogen, gilt die Vorlage als ohne Briefbogen.
      if (v.briefbogen && !existsSync(this.bogenDatei(v.id))) v.briefbogen = null;
      return v;
    } catch (err) {
      // Je Datei nur einmal melden: die Liste wird bei jedem Werkzeugaufruf gelesen.
      if (!this.gemeldet.has(pfad)) {
        this.gemeldet.add(pfad);
        console.warn(`[dokument] Vorlage ${basename(pfad)} übersprungen: ${err instanceof Error ? err.message : String(err)}`);
      }
      return null;
    }
  }

  liste(): DokumentVorlage[] {
    const o = this.ordner();
    const out: DokumentVorlage[] = [];
    for (const f of readdirSync(o)) {
      if (!f.endsWith(".json")) continue;
      const v = this.leseDatei(join(o, f));
      if (v && `${v.id}.json` === f) out.push(v);
    }
    return out.sort((a, b) => a.name.localeCompare(b.name, "de"));
  }

  /** Kennung oder Name (Gross-/Kleinschreibung egal); null, wenn es die Vorlage nicht gibt. */
  lese(idOderName: string): DokumentVorlage | null {
    const a = idOderName.trim();
    if (!a) return null;
    if (/^[a-z0-9][a-z0-9-]{0,59}$/.test(a) && existsSync(this.datei(a))) {
      const v = this.leseDatei(this.datei(a));
      if (v) return v;
    }
    const klein = a.toLowerCase();
    return this.liste().find((v) => v.name.toLowerCase() === klein || v.id === vorlagenKennung(a)) ?? null;
  }

  /** Bytes des Briefbogens einer Vorlage; null, wenn sie keinen hat. */
  briefbogenBytes(id: string): Uint8Array | null {
    try {
      const p = this.bogenDatei(id);
      return existsSync(p) ? new Uint8Array(readFileSync(p)) : null;
    } catch {
      return null;
    }
  }

  /** Vorlage in der Form, die `dokumentErzeugen` erwartet (Gestaltung plus Briefbogen-Bytes). */
  fuerErzeugung(idOderName: string): VorlageFuerErzeugung | null {
    const v = this.lese(idOderName);
    if (!v) return null;
    const bytes = v.briefbogen ? this.briefbogenBytes(v.id) : null;
    return {
      ruecksendeangabe: v.ruecksendeangabe,
      absenderblock: v.absenderblock,
      fusszeile: v.fusszeile,
      schrift: v.schrift,
      marken: v.marken,
      randObenFolgeseitenMm: v.randObenFolgeseitenMm,
      randUntenMm: v.randUntenMm,
      briefbogen: v.briefbogen && bytes ? { bytes, typ: v.briefbogen.typ, seiten: v.briefbogen.seiten } : null,
    };
  }

  /**
   * Legt eine Vorlage an (ohne id) oder aendert eine vorhandene (mit id). Beim Aendern
   * bleiben alle Felder, die nicht mitgegeben werden, wie sie sind.
   */
  async speichere(eingabe: VorlageSpeichern): Promise<DokumentVorlage> {
    const jetzt = new Date().toISOString();
    const alle = this.liste();
    let alt: DokumentVorlage | null = null;
    if (eingabe.id) {
      alt = alle.find((v) => v.id === eingabe.id) ?? null;
      if (!alt) throw new Error(`Die Vorlage „${eingabe.id}“ gibt es nicht.`);
    }
    const name = (eingabe.name ?? alt?.name ?? "").trim();
    if (!name) throw new Error("Die Vorlage braucht einen Namen.");
    const gleichName = alle.find((v) => v.name.toLowerCase() === name.toLowerCase() && v.id !== alt?.id);
    if (gleichName) throw new Error(`Eine Vorlage mit dem Namen „${gleichName.name}“ gibt es schon. Ändere sie oder wähle einen anderen Namen.`);
    if (!alt && alle.length >= VORLAGEN_MAX) throw new Error(`Höchstens ${VORLAGEN_MAX} Vorlagen. Bitte erst eine löschen.`);

    let id = alt?.id ?? vorlagenKennung(name);
    if (!alt) {
      const belegt = new Set(alle.map((v) => v.id));
      const grund = id;
      for (let n = 2; belegt.has(id); n++) id = `${grund.slice(0, 36)}-${n}`;
    }

    // Briefbogen: neu lesen und pruefen, entfernen oder behalten.
    let bogen: BriefbogenAngabe | null = alt?.briefbogen ?? null;
    let bogenBytes: Uint8Array | null = null;
    if (eingabe.briefbogen === null) bogen = null;
    else if (eingabe.briefbogen) {
      const gelesen = briefbogenLesen(eingabe.briefbogen);
      const typ = briefbogenTypErkennen(gelesen.bytes);
      if (!typ) throw new Error("Der Briefbogen muss eine PDF-, PNG- oder JPG-Datei sein.");
      await briefbogenPruefen(gelesen.bytes, typ);
      bogenBytes = gelesen.bytes;
      bogen = {
        typ,
        seiten: eingabe.briefbogenSeiten ?? alt?.briefbogen?.seiten ?? "alle",
        name: basename(gelesen.name).slice(0, 200) || "Briefbogen",
        bytes: gelesen.bytes.byteLength,
        pruefsumme: createHash("sha256").update(gelesen.bytes).digest("hex"),
      };
    }
    if (bogen && eingabe.briefbogenSeiten) bogen = { ...bogen, seiten: eingabe.briefbogenSeiten };

    const grundlage: VorlagenGestaltung = alt ?? STANDARD_GESTALTUNG;
    const entwurf = {
      id,
      name,
      beschreibung: eingabe.beschreibung !== undefined ? eingabe.beschreibung : (alt?.beschreibung ?? null),
      ruecksendeangabe: eingabe.ruecksendeangabe !== undefined ? eingabe.ruecksendeangabe : grundlage.ruecksendeangabe,
      absenderblock: eingabe.absenderblock ?? grundlage.absenderblock,
      fusszeile: eingabe.fusszeile ?? grundlage.fusszeile,
      schrift: eingabe.schrift ?? grundlage.schrift,
      marken: eingabe.marken ?? grundlage.marken,
      randObenFolgeseitenMm: eingabe.randObenFolgeseitenMm ?? grundlage.randObenFolgeseitenMm,
      randUntenMm: eingabe.randUntenMm ?? grundlage.randUntenMm,
      briefbogen: bogen,
      rechenblaetter: eingabe.rechenblaetter ?? alt?.rechenblaetter ?? [],
      angelegt: alt?.angelegt ?? jetzt,
      geaendert: jetzt,
    };
    let vorlage: DokumentVorlage;
    try {
      vorlage = VORLAGE_SCHEMA.validateSync(entwurf, { stripUnknown: true, abortEarly: false }) as DokumentVorlage;
    } catch (err) {
      if (err instanceof yup.ValidationError) throw new Error(`Die Vorlage ist nicht vollständig oder enthält ungültige Angaben: ${err.errors.join("; ")}`);
      throw err;
    }
    if (vorlage.ruecksendeangabe === "") vorlage.ruecksendeangabe = null;
    if (vorlage.beschreibung === "") vorlage.beschreibung = null;

    // Rechenblaetter: Namen eindeutig, Formeln lesbar.
    const namen = new Set<string>();
    for (const blatt of vorlage.rechenblaetter) {
      const schluessel = blatt.name.toLowerCase();
      if (namen.has(schluessel)) throw new Error(`Das Rechenblatt „${blatt.name}“ kommt doppelt vor.`);
      namen.add(schluessel);
      const probleme = rechenblattPruefen(blatt.zeilen);
      if (probleme.length > 0) throw new Error(`Rechenblatt „${blatt.name}“: ${probleme.join(" ")}`);
    }

    if (bogenBytes) writeFileSync(this.bogenDatei(id), bogenBytes);
    else if (!bogen) rmSync(this.bogenDatei(id), { force: true });
    const ziel = this.datei(id);
    const tmp = `${ziel}.tmp`;
    writeFileSync(tmp, JSON.stringify(vorlage, null, 2));
    renameSync(tmp, ziel);
    return vorlage;
  }

  loesche(id: string): boolean {
    const v = this.liste().find((x) => x.id === id);
    if (!v) return false;
    rmSync(this.datei(v.id), { force: true });
    rmSync(this.bogenDatei(v.id), { force: true });
    return true;
  }
}

function briefbogenLesen(quelle: BriefbogenQuelle): { bytes: Uint8Array; name: string } {
  if ("bytes" in quelle) {
    if (quelle.bytes.byteLength === 0) throw new Error("Die Datei für den Briefbogen ist leer.");
    if (quelle.bytes.byteLength > BRIEFBOGEN_MAX_BYTES) throw new Error("Der Briefbogen ist größer als 10 MB. Bitte eine kleinere Datei verwenden.");
    return { bytes: quelle.bytes, name: quelle.name };
  }
  const pfad = quelle.pfad.trim();
  if (!isAbsolute(pfad)) throw new Error("Für den Briefbogen brauche ich den vollständigen Pfad der Datei.");
  let groesse: number;
  try {
    const s = statSync(pfad);
    if (!s.isFile()) throw new Error("keine Datei");
    groesse = s.size;
  } catch {
    throw new Error(`Die Datei „${pfad}“ gibt es nicht oder sie lässt sich nicht lesen.`);
  }
  if (groesse === 0) throw new Error("Die Datei für den Briefbogen ist leer.");
  if (groesse > BRIEFBOGEN_MAX_BYTES) throw new Error("Der Briefbogen ist größer als 10 MB. Bitte eine kleinere Datei verwenden.");
  return { bytes: new Uint8Array(readFileSync(pfad)), name: basename(pfad) };
}
