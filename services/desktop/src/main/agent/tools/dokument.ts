// Dokument aus Vorlage: Werkzeuge fuer den Chat.
//
//   dokument_erzeugen   PDF aus Vorlage und Inhalt erzeugen und ablegen
//   dokument_vorlagen   Vorlagen zeigen, anlegen, aendern, loeschen
//   dokumente_liste     abgelegte Dokumente und ihre Fassungen
//
// Erzeugen schreibt nur eine Datei in die eigene Ablage und geht nicht nach aussen,
// darum ohne Rueckfrage. Vorlagen sind Einstellungen: jede Aenderung laeuft ueber
// confirmAction mit ihrer Wirkungsklasse. Die erzeugte Datei geht denselben Weg
// an den Nutzer wie der Import-Report: Pfad im Ergebnis, im Chat als avafile-Link.

import { copyFileSync, mkdirSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import * as yup from "yup";
import { paths } from "../../../core/platform";
import { defineTool, userDeclined } from "../define-tool";
import type { Tool, ToolContext } from "../types";
import type { AttachmentStore } from "../attachment-store";
import { DokumentAblage, type DokumentMeta } from "../../dokument/ablage";
import { dokumentErzeugen } from "../../dokument/erzeugen";
import { RechenblattFehler, rechenblattAuswerten, rechenblattEingangsgroessen } from "../../dokument/rechenblatt";
import { BRIEFBOGEN_MAX_BYTES, DokumentVorlagen, type BriefbogenQuelle, type DokumentVorlage, type VorlageSpeichern } from "../../dokument/vorlagen";
import {
  BRIEFBOGEN_SEITEN,
  RECHENBLATT_SCHEMA,
  RECHEN_FORMATE,
  SCHRIFTARTEN,
  absaetzeAusText,
  type Baustein,
  type BenanntesRechenblatt,
  type RechenEingaben,
  type VorlageFuerErzeugung,
} from "../../dokument/typen";

export interface DokumentToolDeps {
  /** Chat-Uploads: der Briefbogen kann eine im Chat angehaengte Datei sein. */
  attachments?: AttachmentStore;
  /** Speicher der Vorlagen; Standard: userData/dokument-vorlagen. */
  vorlagen?: DokumentVorlagen;
  /** Ablage der Dokumente; Standard: userData/dokumente. */
  ablage?: DokumentAblage;
}

const KATEGORIE = "dokument brief anschreiben pdf vorlage briefbogen serienbrief angebot qr tabelle berechnung";

// ---- Hilfen -----------------------------------------------------------------

/** Zeilen aus einem Text mit Umbruechen oder aus einer Liste; leere Zeilen am Rand fallen weg. */
function zeilenAus(wert: unknown, max: number): string[] {
  const roh = Array.isArray(wert) ? wert : typeof wert === "string" ? [wert] : [];
  const zeilen = roh.flatMap((z) => (typeof z === "string" || typeof z === "number" ? String(z).split(/\r?\n/) : [])).map((z) => z.trim());
  while (zeilen.length > 0 && !zeilen[0]) zeilen.shift();
  while (zeilen.length > 0 && !zeilen[zeilen.length - 1]) zeilen.pop();
  return zeilen.slice(0, max);
}

/** Feld, das eine Zeile oder mehrere Zeilen tragen darf (Text oder Liste). */
const ZEILEN_FELD = yup.mixed<string | string[]>().test("zeilen", "Erwartet wird Text oder eine Liste von Zeilen.", (v) => v == null || typeof v === "string" || (Array.isArray(v) && v.every((z) => typeof z === "string" || typeof z === "number")));

const ZEILEN_PARAM = (beschreibung: string) => ({ type: "array", items: { type: "string" }, description: beschreibung });

/** So gibt der Chat eine lokale Datei an den Nutzer: Link mit dem Schema avafile. */
function dateiLink(beschriftung: string, pfad: string): string {
  const text = beschriftung.replace(/[[\]]/g, "");
  return /[\s()<>]/.test(pfad) ? `[${text}](<avafile:${pfad}>)` : `[${text}](avafile:${pfad})`;
}

function dateinameAus(titel: string, id: string): string {
  const sauber = titel
    .replace(/[^\p{L}\p{N}_-]+/gu, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 60);
  return `${sauber || "Dokument"}-${id}.pdf`;
}

function fehlerText(err: unknown): string {
  if (err instanceof yup.ValidationError) return err.errors.join("; ");
  return err instanceof Error ? err.message : String(err);
}

function vorlageKurz(v: DokumentVorlage) {
  return {
    id: v.id,
    name: v.name,
    beschreibung: v.beschreibung,
    briefbogen: v.briefbogen ? `${v.briefbogen.name} (${v.briefbogen.seiten === "alle" ? "auf jeder Seite" : "nur erste Seite"})` : null,
    rechenblaetter: v.rechenblaetter.map((b) => b.name),
    geaendert: v.geaendert,
  };
}

function vorlageVoll(v: DokumentVorlage) {
  return {
    id: v.id,
    name: v.name,
    beschreibung: v.beschreibung,
    ruecksendeangabe: v.ruecksendeangabe,
    absenderblock: v.absenderblock,
    fusszeile: v.fusszeile,
    schrift: v.schrift,
    marken: v.marken,
    randObenFolgeseitenMm: v.randObenFolgeseitenMm,
    randUntenMm: v.randUntenMm,
    briefbogen: v.briefbogen ? { name: v.briefbogen.name, typ: v.briefbogen.typ, seiten: v.briefbogen.seiten, kb: Math.round(v.briefbogen.bytes / 1024) } : null,
    // eingangsgroessen: was ein rechenblatt-Baustein in `eingaben` braucht.
    rechenblaetter: v.rechenblaetter.map((b) => ({ ...b, eingangsgroessen: rechenblattEingangsgroessen(b.zeilen) })),
    angelegt: v.angelegt,
    geaendert: v.geaendert,
  };
}

function dokumentKurz(m: DokumentMeta, ablage: DokumentAblage) {
  const pfad = ablage.pfad(m.id);
  return {
    dokumentId: m.id,
    titel: m.titel,
    empfaenger: m.empfaenger,
    fassung: m.fassung,
    vorgaengerId: m.vorgaengerId,
    erstelltAm: m.erstelltAm,
    seiten: m.seiten,
    pruefsumme: m.pruefsumme,
    vorlage: m.vorlageId,
    pfad,
    link: dateiLink(`📄 ${m.titel} öffnen`, pfad),
  };
}

// ---- Schemata ---------------------------------------------------------------

const INHALT_SCHEMA = yup.object({
  art: yup.string().oneOf(["absatz", "tabelle", "qr", "trennlinie", "rechenblatt"]).required(),
  text: yup.string().max(100_000).optional(),
  fett: yup.boolean().optional(),
  titel: yup.string().max(300).nullable().optional(),
  kopf: yup.array().of(yup.string().max(300).defined()).max(8).optional(),
  zeilen: yup.array().of(yup.array().of(yup.string().max(2000).defined()).max(8).required()).max(500).optional(),
  rechtsbuendig: yup.array().of(yup.number().integer().min(0).max(7).required()).max(8).optional(),
  inhalt: yup.string().max(2000).optional(),
  beschriftung: yup.string().max(600).nullable().optional(),
  groesseMm: yup.number().min(15).max(80).optional(),
  name: yup.string().trim().max(60).optional(),
  eingaben: yup.mixed().optional(),
});
type InhaltRoh = yup.InferType<typeof INHALT_SCHEMA>;

const SCHRIFT_PARAM = {
  type: "object",
  properties: {
    art: { type: "string", enum: [...SCHRIFTARTEN], description: "helvetica (serifenlos), times (mit Serifen) oder courier (Schreibmaschine)" },
    groesse: { type: "number", description: "Schriftgröße des Textes in Punkt, 8 bis 14; üblich ist 11" },
  },
};

const RECHENBLATT_PARAM = {
  type: "array",
  description:
    "Benannte Rechenblätter der Vorlage (ersetzt beim Ändern die ganze Liste). Jede Zeile hat id (Name für spätere Zeilen), bezeichnung (Text in der Tabelle), formel und format. " +
    "Formeln rechnen mit den Eingangsgrößen und den Zeilen darüber, z. B. `beitrag * 12` oder `jahresbeitrag * (1 - nachlass)`; erlaubt sind + - * / ( ), Vergleiche, `bedingung ? a : b` und Math.round/min/max. " +
    "Format prozent zeigt 0.035 als 3,5 %. Mit ausblenden=true wird eine Zeile nur als Zwischenwert gerechnet.",
  items: {
    type: "object",
    properties: {
      name: { type: "string", description: "Name des Rechenblatts, z. B. Modellrechnung" },
      titel: { type: "string", description: "Überschrift der Tabelle im Dokument" },
      zeilen: {
        type: "array",
        items: {
          type: "object",
          properties: {
            id: { type: "string" },
            bezeichnung: { type: "string" },
            formel: { type: "string" },
            format: { type: "string", enum: [...RECHEN_FORMATE] },
            ausblenden: { type: "boolean" },
          },
          required: ["id", "bezeichnung", "formel", "format"],
        },
      },
    },
    required: ["name", "zeilen"],
  },
};

// ---- Werkzeuge --------------------------------------------------------------

export function buildDokumentTools(deps: DokumentToolDeps = {}): Tool[] {
  const vorlagen = deps.vorlagen ?? new DokumentVorlagen();
  const ablage = deps.ablage ?? new DokumentAblage();

  /** Briefbogen: im Chat angehaengte Datei (Handle, Name, Namensteil) oder vollstaendiger Pfad. */
  const briefbogenAufloesen = (angabe: string, ctx: ToolContext): { quelle: BriefbogenQuelle; anzeige: string } | { error: string; kandidaten?: string[] } => {
    let a = angabe.trim();
    if (a.startsWith("~/")) a = join(paths().get("home"), a.slice(2));
    if (isAbsolute(a)) return { quelle: { pfad: a }, anzeige: a };
    if (!deps.attachments) return { error: "Angehängte Dateien sind hier nicht verfügbar. Nenne den vollständigen Pfad der Datei." };
    const r = deps.attachments.aufloesen(ctx.conversationId, a);
    if ("fehler" in r) return { error: r.fehler, kandidaten: r.kandidaten };
    if (r.datei.sizeBytes > BRIEFBOGEN_MAX_BYTES) return { error: "Der Briefbogen ist größer als 10 MB. Bitte eine kleinere Datei verwenden." };
    return { quelle: { bytes: r.datei.bytes, name: r.datei.filename }, anzeige: r.datei.filename };
  };

  // ----- dokument_erzeugen ---------------------------------------------------
  const erzeugen = defineTool({
    name: "dokument_erzeugen",
    summary: "Brief oder ähnliches Dokument als PDF erzeugen (Vorlage, Anschrift im Fensterfeld, Text, Tabelle, QR-Code) und ablegen",
    category: KATEGORIE,
    description:
      "Erzeugt ein PDF im Format A4 nach DIN 5008 (Anschrift passend zum Fensterkuvert, Falz- und Lochmarken, Seitenzahl ab zwei Seiten) und legt es in der Dokument-Ablage ab. " +
      "Gestaltung (Rücksendeangabe, Absenderblock, Fußzeile, Schrift, Briefbogen) kommt aus einer Vorlage, siehe `dokument_vorlagen`. Ohne `vorlage` gilt die einzige vorhandene Vorlage; gibt es mehrere, nenne eine; `vorlage: \"keine\"` erzeugt ein schlichtes Dokument. " +
      "Inhalt: entweder `text` (Absätze durch Leerzeile getrennt) oder `inhalt` als Liste von Bausteinen in der Reihenfolge, in der sie im Dokument stehen: absatz, tabelle, qr, trennlinie, rechenblatt. " +
      "Ein rechenblatt-Baustein rechnet ein benanntes Rechenblatt der Vorlage mit den mitgegebenen `eingaben` und setzt das Ergebnis als Tabelle ein; fehlt eine Angabe, gibt es einen Fehler mit ihrem Namen. Rate dann nie einen Wert, sondern beschaffe ihn oder frag nach. " +
      "Zahlen in Tabellen schreibst du fertig formatiert (1.250,00 €). Zeilen- und Seitenumbruch macht das Werkzeug; Zeichen, die die Schrift nicht kennt, werden ersetzt und in `ersetzteZeichen` genannt. " +
      "Gib Ort und Datum immer mit, außer der Nutzer will keines. " +
      "Ergebnis: dokumentId, Seiten, Prüfsumme, Fassung, pfad und `link`. Zeig dem Nutzer den Link aus `link` unverändert, damit er das Dokument öffnen kann. " +
      "Ändert der Nutzer etwas an einem vorhandenen Dokument, gib dessen dokumentId in `ersetzt` mit: es entsteht eine neue Fassung, die alte bleibt erhalten. Gleicher Inhalt ergibt dieselbe Prüfsumme.",
    parameters: {
      type: "object",
      properties: {
        vorlage: { type: "string", description: "Kennung oder Name der Vorlage; \"keine\" für ein Dokument ohne Vorlage" },
        empfaenger: ZEILEN_PARAM("Anschrift im Fensterfeld, eine Zeile je Eintrag (Firma, Name, Straße, PLZ Ort); höchstens 9 Zeilen. Leer = Dokument ohne Anschriftfeld."),
        vermerke: ZEILEN_PARAM("Zusätze über der Anschrift, z. B. Einschreiben oder Persönlich; höchstens 3"),
        ortDatum: { type: "string", description: "Ort und Datum, z. B. Köln, 12. Dezember 2026" },
        betreff: { type: "string", description: "Betreffzeile (ohne das Wort Betreff)" },
        anrede: { type: "string", description: "z. B. Sehr geehrte Frau Beispiel," },
        text: { type: "string", description: "Fließtext; Absätze durch eine Leerzeile getrennt. Alternative zu `inhalt`." },
        inhalt: {
          type: "array",
          description: "Bausteine in der Reihenfolge des Dokuments. Steht zusätzlich `text` da, kommt der Text zuerst.",
          items: {
            type: "object",
            properties: {
              art: { type: "string", enum: ["absatz", "tabelle", "qr", "trennlinie", "rechenblatt"] },
              text: { type: "string", description: "absatz: der Text" },
              fett: { type: "boolean", description: "absatz: fett setzen" },
              titel: { type: "string", description: "tabelle, rechenblatt: Überschrift über der Tabelle" },
              kopf: { type: "array", items: { type: "string" }, description: "tabelle: Kopfzeile" },
              zeilen: { type: "array", items: { type: "array", items: { type: "string" } }, description: "tabelle: Zeilen mit ihren Zellen" },
              rechtsbuendig: { type: "array", items: { type: "integer" }, description: "tabelle: Spalten (ab 0), die rechtsbündig stehen; ohne Angabe alle Spalten, die nur Zahlen tragen" },
              inhalt: { type: "string", description: "qr: was der Code enthält, z. B. eine Adresse im Netz" },
              beschriftung: { type: "string", description: "qr: Text neben dem Code" },
              groesseMm: { type: "number", description: "qr: Kantenlänge in mm, Standard 30" },
              name: { type: "string", description: "rechenblatt: Name des Rechenblatts der Vorlage" },
              eingaben: { type: "object", description: "rechenblatt: Eingangsgrößen als Name → Wert, Zahlen als Zahlen (1250.5, nicht \"1.250,50\")" },
            },
            required: ["art"],
          },
        },
        grussformel: { type: "string", description: "z. B. Mit freundlichen Grüßen" },
        unterschrift: ZEILEN_PARAM("Zeile(n) unter dem Platz für die Unterschrift, z. B. Name und Funktion"),
        titel: { type: "string", description: "Titel in der Ablage; Standard ist der Betreff" },
        ersetzt: { type: "string", description: "dokumentId der Fassung, die dieses Dokument ersetzt (neue Fassung)" },
        inDownloads: { type: "boolean", description: "Zusätzlich eine Kopie mit lesbarem Namen in den Downloads-Ordner legen, wenn der Nutzer die Datei weitergeben oder drucken will" },
      },
    },
    schema: yup.object({
      vorlage: yup.string().trim().max(80).optional(),
      empfaenger: ZEILEN_FELD.optional(),
      vermerke: ZEILEN_FELD.optional(),
      ortDatum: yup.string().trim().max(200).optional(),
      betreff: yup.string().trim().max(500).optional(),
      anrede: yup.string().trim().max(300).optional(),
      text: yup.string().max(200_000).optional(),
      inhalt: yup.array().of(INHALT_SCHEMA.required()).max(400).optional(),
      grussformel: yup.string().trim().max(300).optional(),
      unterschrift: ZEILEN_FELD.optional(),
      titel: yup.string().trim().max(300).optional(),
      ersetzt: yup.string().trim().max(40).optional(),
      inDownloads: yup.boolean().optional(),
    }),
    run: async (args, ctx) => {
      // Vorlage bestimmen.
      let vorlage: DokumentVorlage | null = null;
      const gewuenscht = args.vorlage?.trim();
      if (gewuenscht && !/^(keine|ohne|-)$/i.test(gewuenscht)) {
        vorlage = vorlagen.lese(gewuenscht);
        if (!vorlage) return { ok: false as const, error: `Die Vorlage „${gewuenscht}“ gibt es nicht.`, vorlagen: vorlagen.liste().map((v) => v.name) };
      } else if (!gewuenscht) {
        const alle = vorlagen.liste();
        if (alle.length === 1) vorlage = alle[0]!;
        else if (alle.length > 1) return { ok: false as const, error: "Es gibt mehrere Vorlagen. Nenne die gewünschte in `vorlage` oder \"keine\" für ein Dokument ohne Vorlage.", vorlagen: alle.map((v) => v.name) };
      }
      const gestaltung: VorlageFuerErzeugung | null = vorlage ? vorlagen.fuerErzeugung(vorlage.id) : null;

      // Bausteine zusammenstellen; Rechenblaetter werden hier gerechnet.
      const bausteine: Baustein[] = args.text ? absaetzeAusText(args.text) : [];
      for (const [i, b] of (args.inhalt ?? []).entries()) {
        const nr = i + 1;
        const roh = b as InhaltRoh;
        if (roh.art === "absatz") {
          if (typeof roh.text !== "string") return { ok: false as const, error: `Baustein ${nr} (absatz) braucht \`text\`.` };
          for (const a of absaetzeAusText(roh.text)) bausteine.push(roh.fett ? { ...a, fett: true } : a);
        } else if (roh.art === "tabelle") {
          if (!Array.isArray(roh.zeilen)) return { ok: false as const, error: `Baustein ${nr} (tabelle) braucht \`zeilen\`.` };
          bausteine.push({ art: "tabelle", titel: roh.titel ?? null, ...(roh.kopf && roh.kopf.length > 0 ? { kopf: roh.kopf } : {}), zeilen: roh.zeilen, ...(roh.rechtsbuendig ? { rechtsbuendig: roh.rechtsbuendig } : {}) });
        } else if (roh.art === "qr") {
          if (!roh.inhalt?.trim()) return { ok: false as const, error: `Baustein ${nr} (qr) braucht \`inhalt\`.` };
          bausteine.push({ art: "qr", inhalt: roh.inhalt, beschriftung: roh.beschriftung ?? null, ...(roh.groesseMm ? { groesseMm: roh.groesseMm } : {}) });
        } else if (roh.art === "trennlinie") {
          bausteine.push({ art: "trennlinie" });
        } else {
          const blaetter: BenanntesRechenblatt[] = vorlage?.rechenblaetter ?? [];
          if (!vorlage) return { ok: false as const, error: `Baustein ${nr} (rechenblatt): Rechenblätter gehören zu einer Vorlage, dieses Dokument hat keine.` };
          const name = (roh.name ?? "").toLowerCase();
          const blatt = name ? blaetter.find((x) => x.name.toLowerCase() === name) : blaetter.length === 1 ? blaetter[0] : undefined;
          if (!blatt) return { ok: false as const, error: `Baustein ${nr}: Das Rechenblatt „${roh.name ?? ""}“ gibt es in der Vorlage „${vorlage.name}“ nicht.`, rechenblaetter: blaetter.map((x) => x.name) };
          let eingaben: unknown = roh.eingaben ?? {};
          if (typeof eingaben === "string") {
            try {
              eingaben = JSON.parse(eingaben);
            } catch {
              return { ok: false as const, error: `Baustein ${nr}: \`eingaben\` muss ein Objekt aus Name und Wert sein.` };
            }
          }
          if (!eingaben || typeof eingaben !== "object" || Array.isArray(eingaben)) return { ok: false as const, error: `Baustein ${nr}: \`eingaben\` muss ein Objekt aus Name und Wert sein.` };
          try {
            bausteine.push(rechenblattAuswerten(blatt.zeilen, eingaben as RechenEingaben, { titel: roh.titel ?? blatt.titel ?? null }));
          } catch (err) {
            if (err instanceof RechenblattFehler) {
              return {
                ok: false as const,
                error: `Rechenblatt „${blatt.name}“: ${err.message}`,
                ...(err.fehlend.length > 0 ? { fehlendeAngaben: err.fehlend, hinweis: "Diese Angaben nicht schätzen. Beschaffe sie aus den Daten oder frag den Nutzer." } : {}),
              };
            }
            throw err;
          }
        }
      }

      const empfaenger = zeilenAus(args.empfaenger, 12).filter((z) => z.length > 0);
      const titel = args.titel || args.betreff || "Dokument";

      // Vorgaenger pruefen, bevor gerechnet wird.
      const vorgaenger = args.ersetzt ? ablage.meta(args.ersetzt) : null;
      if (args.ersetzt && !vorgaenger) return { ok: false as const, error: `Das Dokument „${args.ersetzt}“ gibt es nicht. Mit \`dokumente_liste\` findest du die richtige Kennung.` };

      let ergebnis: Awaited<ReturnType<typeof dokumentErzeugen>>;
      try {
        ergebnis = await dokumentErzeugen({
          vorlage: gestaltung,
          empfaenger,
          vermerke: zeilenAus(args.vermerke, 3).filter((z) => z.length > 0),
          ortDatum: args.ortDatum ?? null,
          betreff: args.betreff ?? null,
          anrede: args.anrede ?? null,
          inhalt: bausteine,
          grussformel: args.grussformel ?? null,
          unterschrift: zeilenAus(args.unterschrift, 6),
          titel,
        });
      } catch (err) {
        return { ok: false as const, error: fehlerText(err) };
      }

      // Unveraendert gegenueber dem Vorgaenger: keine neue Fassung.
      if (vorgaenger && vorgaenger.pruefsumme === ergebnis.pruefsumme) {
        return { ok: true as const, unveraendert: true, hinweis: "Der Inhalt ist derselbe wie in der vorhandenen Fassung; es wurde keine neue angelegt.", ...dokumentKurz(vorgaenger, ablage) };
      }

      let meta: DokumentMeta;
      try {
        meta = ablage.ablegen({ pdf: ergebnis.pdf, seiten: ergebnis.seiten, titel, empfaenger, vorgaengerId: vorgaenger?.id ?? null, vorlageId: vorlage?.id ?? null });
      } catch (err) {
        return { ok: false as const, error: `Das Dokument konnte nicht abgelegt werden: ${fehlerText(err)}` };
      }
      ctx.log(`dokument_erzeugen: ${meta.id} (${meta.seiten} Seiten, Fassung ${meta.fassung}) → ${ablage.pfad(meta.id)}`);

      let download: { downloadPfad: string; downloadLink: string } | { downloadFehler: string } | null = null;
      if (args.inDownloads) {
        try {
          const ordner = paths().get("downloads");
          mkdirSync(ordner, { recursive: true });
          const ziel = join(ordner, dateinameAus(titel, meta.id));
          copyFileSync(ablage.pfad(meta.id), ziel);
          download = { downloadPfad: ziel, downloadLink: dateiLink(`📄 ${titel} (Downloads) öffnen`, ziel) };
        } catch (err) {
          download = { downloadFehler: `Die Kopie in den Downloads-Ordner ist nicht gelungen: ${fehlerText(err)}` };
        }
      }

      return {
        ok: true as const,
        ...dokumentKurz(meta, ablage),
        dateiname: `${meta.id}.pdf`,
        ...(download ?? {}),
        ...(ergebnis.ersetzteZeichen.length > 0 ? { ersetzteZeichen: ergebnis.ersetzteZeichen, hinweis: "Einige Zeichen kennt die Schrift nicht; sie wurden ersetzt. Sag dem Nutzer, welche." } : {}),
      };
    },
    preview: (r) => {
      const e = r as { ok: boolean; error?: string; dokumentId?: string; seiten?: number; fassung?: number; unveraendert?: boolean };
      if (!e.ok) return `Fehler: ${e.error ?? "unbekannt"}`;
      return e.unveraendert ? `unverändert (${e.dokumentId})` : `${e.dokumentId}: ${e.seiten} ${e.seiten === 1 ? "Seite" : "Seiten"}, Fassung ${e.fassung}`;
    },
  });

  // ----- dokument_vorlagen ---------------------------------------------------
  const vorlagenTool = defineTool({
    name: "dokument_vorlagen",
    summary: "Vorlagen für Briefe und Dokumente zeigen, anlegen, ändern, löschen (Absender, Fußzeile, Schrift, Briefbogen, Rechenblätter)",
    category: `${KATEGORIE} einstellung absender fusszeile schrift formel rechenblatt`,
    description:
      "Verwaltet die Vorlagen für `dokument_erzeugen`. Eine Vorlage legt die Gestaltung fest: Rücksendeangabe (kleine Absenderzeile über der Anschrift), Absenderblock (Zeilen rechts neben der Anschrift), Fußzeile (bis zu vier Spalten mit Zeilen), Schrift, Falz- und Lochmarken, optional ein Briefbogen als Hintergrund und benannte Rechenblätter (feste Formeln, z. B. eine Modellrechnung). " +
      "aktion=zeigen listet alle Vorlagen, mit `vorlage` eine einzelne samt allen Angaben. anlegen, aendern und loeschen fragen den Nutzer vor dem Speichern. Beim Ändern gibst du nur die Felder mit, die sich ändern. " +
      "Der Briefbogen ist eine PDF-, PNG- oder JPG-Datei im Format A4: entweder eine im Chat angehängte Datei (Handle att-…, Dateiname oder eindeutiger Namensteil) oder der vollständige Pfad einer Datei auf diesem Rechner. Bei einer PDF-Datei mit zwei Seiten liegt Seite 1 hinter der ersten und Seite 2 hinter den folgenden Seiten.",
    parameters: {
      type: "object",
      properties: {
        aktion: { type: "string", enum: ["zeigen", "anlegen", "aendern", "loeschen"] },
        vorlage: { type: "string", description: "Kennung oder Name der Vorlage (zeigen einzeln, aendern, loeschen)" },
        name: { type: "string", description: "Name der Vorlage (anlegen; beim Ändern: neuer Name)" },
        beschreibung: { type: "string", description: "Wofür die Vorlage gedacht ist" },
        ruecksendeangabe: { type: "string", description: "Eine Zeile, z. B. Firma · Straße · PLZ Ort; leer = keine" },
        absenderblock: ZEILEN_PARAM("Zeilen rechts neben der Anschrift (Firma, Anschrift, Telefon, E-Mail); leere Einträge ergeben eine Leerzeile"),
        fusszeile: { type: "array", items: { type: "array", items: { type: "string" } }, description: "Spalten der Fußzeile, jede Spalte eine Liste kurzer Zeilen; höchstens 4 Spalten" },
        schrift: SCHRIFT_PARAM,
        marken: { type: "boolean", description: "Falz- und Lochmarken am linken Rand zeichnen (Standard ja; aus, wenn der Briefbogen sie schon trägt)" },
        randObenFolgeseitenMm: { type: "number", description: "Oberer Rand ab Seite 2 in mm (Standard 25); größer, wenn der Briefbogen dort einen Kopf hat" },
        randUntenMm: { type: "number", description: "Unterer Rand in mm (Standard 20); größer, wenn der Briefbogen unten bedruckt ist" },
        briefbogen: { type: "string", description: "Angehängte Datei (Handle, Dateiname, Namensteil) oder vollständiger Pfad einer PDF-, PNG- oder JPG-Datei" },
        briefbogenSeiten: { type: "string", enum: [...BRIEFBOGEN_SEITEN], description: "alle = hinter jeder Seite, erste = nur hinter der ersten" },
        briefbogenEntfernen: { type: "boolean", description: "Den hinterlegten Briefbogen entfernen" },
        rechenblaetter: RECHENBLATT_PARAM,
      },
      required: ["aktion"],
    },
    schema: yup.object({
      aktion: yup.string().oneOf(["zeigen", "anlegen", "aendern", "loeschen"]).required(),
      vorlage: yup.string().trim().max(80).optional(),
      name: yup.string().trim().max(80).optional(),
      beschreibung: yup.string().trim().max(300).optional(),
      ruecksendeangabe: yup.string().trim().max(200).optional(),
      absenderblock: ZEILEN_FELD.optional(),
      fusszeile: yup.array().of(yup.array().of(yup.string().max(120).defined()).max(8).required()).max(4).optional(),
      schrift: yup.object({ art: yup.string().oneOf([...SCHRIFTARTEN]).optional(), groesse: yup.number().min(8).max(14).optional() }).optional().default(undefined),
      marken: yup.boolean().optional(),
      randObenFolgeseitenMm: yup.number().min(10).max(80).optional(),
      randUntenMm: yup.number().min(10).max(80).optional(),
      briefbogen: yup.string().trim().max(1000).optional(),
      briefbogenSeiten: yup.string().oneOf([...BRIEFBOGEN_SEITEN]).optional(),
      briefbogenEntfernen: yup.boolean().optional(),
      rechenblaetter: yup.array().of(RECHENBLATT_SCHEMA.required()).max(20).optional(),
    }),
    run: async (args, ctx) => {
      if (args.aktion === "zeigen") {
        if (args.vorlage) {
          const v = vorlagen.lese(args.vorlage);
          if (!v) return { ok: false as const, error: `Die Vorlage „${args.vorlage}“ gibt es nicht.`, vorlagen: vorlagen.liste().map((x) => x.name) };
          return { ok: true as const, vorlage: vorlageVoll(v) };
        }
        const alle = vorlagen.liste();
        return { ok: true as const, anzahl: alle.length, vorlagen: alle.map(vorlageKurz), ...(alle.length === 0 ? { hinweis: "Noch keine Vorlage. Mit aktion=anlegen richtest du eine ein; ohne Vorlage entstehen schlichte Dokumente." } : {}) };
      }

      const alt = args.aktion !== "anlegen" && args.vorlage ? vorlagen.lese(args.vorlage) : null;
      if (args.aktion !== "anlegen" && !alt) {
        return { ok: false as const, error: args.vorlage ? `Die Vorlage „${args.vorlage}“ gibt es nicht.` : "Nenne die Vorlage in `vorlage`.", vorlagen: vorlagen.liste().map((x) => x.name) };
      }
      if (args.briefbogenSeiten && !args.briefbogen && !alt?.briefbogen) {
        return { ok: false as const, error: "Die Vorlage hat keinen Briefbogen. Gib die Datei in `briefbogen` mit." };
      }

      if (args.aktion === "loeschen") {
        const v = alt!;
        const antwort = await ctx.ui.confirmAction(
          {
            kind: "destructive",
            prompt: `Vorlage „${v.name}“ löschen?\n\nBereits erzeugte Dokumente bleiben erhalten.${v.briefbogen ? `\nDer hinterlegte Briefbogen (${v.briefbogen.name}) wird mit gelöscht.` : ""}`,
            confirmValue: "ja",
            options: [
              { value: "ja", label: "Löschen" },
              { value: "nein", label: "Abbrechen" },
            ],
          },
          ctx.signal,
        );
        if (antwort !== "ja") return userDeclined("Vorlage löschen");
        return { ok: vorlagen.loesche(v.id), geloescht: v.name };
      }

      if (args.aktion === "anlegen" && !args.name) return { ok: false as const, error: "Zum Anlegen braucht die Vorlage einen Namen (`name`)." };

      // Briefbogen aufloesen, bevor gefragt wird: die Rueckfrage nennt die Datei.
      let bogen: { quelle: BriefbogenQuelle; anzeige: string } | null = null;
      if (args.briefbogen) {
        const r = briefbogenAufloesen(args.briefbogen, ctx);
        if ("error" in r) return { ok: false as const, error: r.error, ...(r.kandidaten ? { kandidaten: r.kandidaten } : {}) };
        bogen = r;
      }
      const grundSchrift = alt?.schrift ?? { art: "helvetica" as const, groesse: 11 };
      const eingabe: VorlageSpeichern = {
        ...(args.aktion === "aendern" ? { id: alt!.id } : {}),
        ...(args.name ? { name: args.name } : {}),
        ...(args.beschreibung !== undefined ? { beschreibung: args.beschreibung || null } : {}),
        ...(args.ruecksendeangabe !== undefined ? { ruecksendeangabe: args.ruecksendeangabe || null } : {}),
        ...(args.absenderblock !== undefined && args.absenderblock !== null ? { absenderblock: zeilenAus(args.absenderblock, 14) } : {}),
        ...(args.fusszeile ? { fusszeile: args.fusszeile } : {}),
        ...(args.schrift && (args.schrift.art || args.schrift.groesse) ? { schrift: { art: args.schrift.art ?? grundSchrift.art, groesse: args.schrift.groesse ?? grundSchrift.groesse } } : {}),
        ...(args.marken !== undefined ? { marken: args.marken } : {}),
        ...(args.randObenFolgeseitenMm !== undefined ? { randObenFolgeseitenMm: args.randObenFolgeseitenMm } : {}),
        ...(args.randUntenMm !== undefined ? { randUntenMm: args.randUntenMm } : {}),
        ...(args.rechenblaetter ? { rechenblaetter: args.rechenblaetter as BenanntesRechenblatt[] } : {}),
        ...(bogen ? { briefbogen: bogen.quelle } : args.briefbogenEntfernen ? { briefbogen: null } : {}),
        ...(args.briefbogenSeiten ? { briefbogenSeiten: args.briefbogenSeiten } : {}),
      };

      const punkte: string[] = [];
      if (eingabe.name && eingabe.name !== alt?.name) punkte.push(`Name: ${eingabe.name}`);
      if (eingabe.beschreibung !== undefined) punkte.push(`Beschreibung: ${eingabe.beschreibung ?? "keine"}`);
      if (eingabe.ruecksendeangabe !== undefined) punkte.push(`Rücksendeangabe: ${eingabe.ruecksendeangabe ?? "keine"}`);
      if (eingabe.absenderblock) punkte.push(`Absenderblock:\n${eingabe.absenderblock.map((z) => `  ${z}`).join("\n") || "  (leer)"}`);
      if (eingabe.fusszeile) punkte.push(`Fußzeile: ${eingabe.fusszeile.length === 0 ? "keine" : eingabe.fusszeile.map((s) => s.join(" / ")).join("  |  ")}`);
      if (eingabe.schrift) punkte.push(`Schrift: ${eingabe.schrift.art}, ${eingabe.schrift.groesse} Punkt`);
      if (eingabe.marken !== undefined) punkte.push(`Falz- und Lochmarken: ${eingabe.marken ? "ja" : "nein"}`);
      if (eingabe.randObenFolgeseitenMm !== undefined) punkte.push(`Oberer Rand ab Seite 2: ${eingabe.randObenFolgeseitenMm} mm`);
      if (eingabe.randUntenMm !== undefined) punkte.push(`Unterer Rand: ${eingabe.randUntenMm} mm`);
      if (bogen) punkte.push(`Briefbogen: ${bogen.anzeige} (${(args.briefbogenSeiten ?? alt?.briefbogen?.seiten ?? "alle") === "alle" ? "hinter jeder Seite" : "nur hinter der ersten Seite"})`);
      else if (args.briefbogenEntfernen) punkte.push("Briefbogen: entfernen");
      else if (args.briefbogenSeiten) punkte.push(`Briefbogen: ${args.briefbogenSeiten === "alle" ? "hinter jeder Seite" : "nur hinter der ersten Seite"}`);
      if (eingabe.rechenblaetter) punkte.push(`Rechenblätter: ${eingabe.rechenblaetter.length === 0 ? "keine" : eingabe.rechenblaetter.map((b) => `${b.name} (${b.zeilen.length} Zeilen)`).join(", ")}`);
      if (args.aktion === "aendern" && punkte.length === 0) return { ok: false as const, error: "Es wurde nichts angegeben, das sich ändern soll." };

      const anlegen = args.aktion === "anlegen";
      const antwort = await ctx.ui.confirmAction(
        {
          kind: anlegen ? "additive" : "mutating",
          prompt: `${anlegen ? `Vorlage „${eingabe.name}“ anlegen?` : `Vorlage „${alt!.name}“ ändern?`}\n\n${punkte.join("\n")}`,
          confirmValue: "ja",
          options: [
            { value: "ja", label: anlegen ? "Anlegen" : "Ändern" },
            { value: "nein", label: "Abbrechen" },
          ],
        },
        ctx.signal,
      );
      if (antwort !== "ja") return userDeclined(anlegen ? "Vorlage anlegen" : "Vorlage ändern");
      try {
        const v = await vorlagen.speichere(eingabe);
        return { ok: true as const, vorlage: vorlageVoll(v) };
      } catch (err) {
        return { ok: false as const, error: fehlerText(err) };
      }
    },
    preview: (r) => {
      const e = r as { ok?: boolean; error?: string; anzahl?: number; vorlage?: { name: string }; geloescht?: string; userDeclined?: boolean };
      if (e.userDeclined) return "abgelehnt";
      if (e.ok === false) return `Fehler: ${e.error ?? "unbekannt"}`;
      if (e.geloescht) return `gelöscht: ${e.geloescht}`;
      if (e.vorlage) return `Vorlage ${e.vorlage.name}`;
      return `${e.anzahl ?? 0} Vorlagen`;
    },
  });

  // ----- dokumente_liste -----------------------------------------------------
  const liste = defineTool({
    name: "dokumente_liste",
    summary: "Erzeugte Dokumente (Briefe, Anschreiben) mit Empfänger, Fassung, Prüfsumme und Link zum Öffnen",
    category: `${KATEGORIE} ablage liste fassung fassungen`,
    description:
      "Listet die erzeugten Dokumente, neueste zuerst: Titel, Empfänger, Fassung, Seiten, Prüfsumme, erstellt am und `link` zum Öffnen. " +
      "Mit `suche` nach Titel oder Empfänger filtern. Mit `dokumentId` kommt ein einzelnes Dokument samt seinen früheren Fassungen. " +
      "Zeig dem Nutzer den Link aus `link` unverändert.",
    parameters: {
      type: "object",
      properties: {
        suche: { type: "string", description: "Teil des Titels oder des Empfängers" },
        dokumentId: { type: "string", description: "Ein einzelnes Dokument mit seinen Fassungen" },
        limit: { type: "integer", description: "Anzahl, Standard 20, höchstens 100" },
      },
    },
    schema: yup.object({
      suche: yup.string().trim().max(120).optional(),
      dokumentId: yup.string().trim().max(40).optional(),
      limit: yup.number().integer().min(1).max(100).optional(),
    }),
    run: async (args) => {
      if (args.dokumentId) {
        const d = ablage.lese(args.dokumentId);
        if (!d) return { ok: false as const, error: `Das Dokument „${args.dokumentId}“ gibt es nicht.` };
        const fassungen = ablage.verlauf(d.meta.id);
        return {
          ok: true as const,
          dokument: dokumentKurz(d.meta, ablage),
          ...(d.unveraendert ? {} : { warnung: "Die Datei passt nicht mehr zu ihrer Prüfsumme; sie wurde nach dem Erzeugen verändert." }),
          fruehereFassungen: fassungen.filter((f) => f.id !== d.meta.id).map((f) => dokumentKurz(f, ablage)),
        };
      }
      const such = args.suche?.toLowerCase();
      const alle = ablage.liste().filter((m) => !such || m.titel.toLowerCase().includes(such) || m.empfaenger.some((z) => z.toLowerCase().includes(such)));
      const grenze = args.limit ?? 20;
      return { ok: true as const, anzahl: alle.length, dokumente: alle.slice(0, grenze).map((m) => dokumentKurz(m, ablage)), ...(alle.length > grenze ? { hinweis: `${alle.length - grenze} weitere; mit \`suche\` eingrenzen oder \`limit\` erhöhen.` } : {}) };
    },
    preview: (r) => {
      const e = r as { ok: boolean; error?: string; anzahl?: number; dokument?: { titel: string } };
      if (!e.ok) return `Fehler: ${e.error ?? "unbekannt"}`;
      return e.dokument ? `Dokument ${e.dokument.titel}` : `${e.anzahl ?? 0} Dokumente`;
    },
  });

  return [erzeugen, vorlagenTool, liste];
}
