// "Gesellschafter seit" (B34, PM-2026-0090 bis 0092): die EINE Berechnung fuer Verflechtungen,
// Entscheider, Heute-Liste und Chat.
//
// Grundlage sind alle gelesenen Gesellschafterlisten einer Firma (Tabelle "Shareholding" je
// "listeDatum"; aeltere Listen bleiben dort stehen). Von der gueltigen Liste rueckwaerts gilt: Solange
// die Person oder Firma in jeder gelesenen Liste steht, war sie beteiligt. Die aelteste dieser
// Listen ist der Nachweis.
//   * Eine geaenderte Quote setzt nichts zurueck, nur eine Liste OHNE sie. Wer ausscheidet und
//     wiederkommt, zaehlt ab der Liste, in der er wieder steht.
//   * Das Ergebnis ist immer "seit mindestens": Eine Liste belegt nur, dass jemand spaetestens an
//     ihrem Tag beteiligt war, und aeltere Listen koennen ungelesen sein.
//   * Zugeordnet wird nur sicher (Kennung, oder Name und Geburtsdatum). In Familienfirmen heissen
//     Vater und Sohn oft gleich; im Zweifel endet die Kette frueher, die Aussage bleibt wahr.
//
// Wer nur in aelteren Listen steht, kommt als `ehemaligeGesellschafter` zurueck (Joyce, 2027-01-01):
// ein eigenes Feld mit eigenem Aufbau, damit niemand sie fuer heutige Gesellschafter haelt. Geflecht,
// Quoten, Entscheider und Wechsel-Meldungen rechnen ausschliesslich mit der gueltigen Liste.

import { zeilenMitAnteil } from "./gesellschafter-anteil";
import { geburtsdatumOderNull, laengstes, namensTeile, namensTeileGeordnet, personenVergleich, personenWiderspruch } from "./personen-regel";
import { falten } from "./stammdaten-vergleich";

/** Beginn einer Rolle oder Beteiligung (Vertrag mit services/desktop/src/shared/person-dauer.ts). */
export interface Beginn {
  /** JJJJ-MM-TT */
  datum: string;
  mindestens: boolean;
  quelle?: string | null;
}

/** Zeile einer Gesellschafterliste, soweit fuer die Dauer noetig. */
export interface VerlaufZeile {
  companyId: string;
  listeDatum?: string | null;
  typ: string;
  personId?: string | null;
  personName?: string | null;
  vorname?: string | null;
  nachname?: string | null;
  geburtsdatum?: string | null;
  personGeburtsdatum?: string | null;
  gesellschafterCompanyId?: string | null;
  gesellschafterFirmaText?: string | null;
  nennbetragEur?: string | number | null;
  prozent?: string | number | null;
}

/** Vertrag mit services/desktop/src/shared/gesellschafter-typen.ts. */
export interface EhemaligerGesellschafter {
  typ: "PERSON" | "FIRMA";
  name: string;
  personId: string | null;
  companyId: string | null;
  zuletztInListeVom: string;
  nichtMehrInListeVom: string;
  damalsProzent: number | null;
}

const TAG_RE = /^\d{4}-\d{2}-\d{2}/;
const tagDe = (iso: string): string => `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}`;

function person(z: VerlaufZeile): { teile: string[]; hauptNach: string; geburtsdatum: string | null } {
  const geordnet = z.nachname ? null : namensTeileGeordnet(z.personName);
  return {
    teile: z.nachname ? namensTeile(z.vorname, z.nachname) : [...(geordnet ?? [])].sort(),
    hauptNach: z.nachname ? laengstes(namensTeile("", z.nachname)) : (geordnet?.[geordnet.length - 1] ?? ""),
    geburtsdatum: geburtsdatumOderNull(z.geburtsdatum) ?? geburtsdatumOderNull(z.personGeburtsdatum),
  };
}

/** Ist das in zwei Listen DERSELBEN Firma derselbe Gesellschafter? Nur sichere Treffer. */
export function gleicherGesellschafter(a: VerlaufZeile, b: VerlaufZeile): boolean {
  if ((a.typ === "PERSON") !== (b.typ === "PERSON")) return false;
  if (a.typ !== "PERSON") {
    if (a.gesellschafterCompanyId && b.gesellschafterCompanyId) return a.gesellschafterCompanyId === b.gesellschafterCompanyId;
    const [x, y] = [falten(a.gesellschafterFirmaText ?? ""), falten(b.gesellschafterFirmaText ?? "")];
    return x.length >= 3 && x === y;
  }
  if (a.personId && a.personId === b.personId) return true;
  const [p, q] = [person(a), person(b)];
  // Gleiches Geburtsdatum und fast gleicher Name: in Listen derselben Firma ein Lese- oder Tippfehler.
  return personenVergleich(p, q) === "sicher" || personenWiderspruch(p, q) === "schreibweise";
}

/**
 * Seit wann `gesucht` ohne Unterbrechung in den Listen der Firma steht, gerechnet von der
 * gueltigen Liste (`bis`) rueckwaerts. null, wenn sie in der gueltigen Liste nicht steht.
 */
export function gesellschafterSeit(gesucht: (z: VerlaufZeile) => boolean, verlauf: ReadonlyArray<VerlaufZeile>, bis: string | null | undefined): Beginn | null {
  const grenze = (bis ?? "").slice(0, 10);
  if (!TAG_RE.test(grenze)) return null;
  const jeListe = new Map<string, VerlaufZeile[]>();
  for (const z of verlauf) {
    const d = (z.listeDatum ?? "").slice(0, 10);
    if (TAG_RE.test(d) && d <= grenze) jeListe.set(d, [...(jeListe.get(d) ?? []), z]);
  }
  let datum: string | null = null;
  let ohne: string | null = null;
  for (const d of [...jeListe.keys()].sort().reverse()) {
    if (!jeListe.get(d)!.some(gesucht)) {
      ohne = d;
      break;
    }
    datum = d;
  }
  if (!datum || !jeListe.get(grenze)?.some(gesucht)) return null;
  return { datum, mindestens: true, quelle: `Gesellschafterliste vom ${tagDe(datum)}${ohne ? `; in der Liste vom ${tagDe(ohne)} noch nicht genannt` : ""}` };
}

/** Beginn je Zeile der gueltigen Liste. */
export function seitJeZeile<T extends VerlaufZeile>(zeilen: ReadonlyArray<T>, verlauf: ReadonlyArray<VerlaufZeile>, bis: string | null | undefined): Array<Beginn | null> {
  return zeilen.map((z) => gesellschafterSeit((v) => gleicherGesellschafter(z, v), verlauf, bis));
}

/** Daten aller gelesenen Listen, neueste zuerst. */
export function listenDaten(verlauf: ReadonlyArray<VerlaufZeile>): string[] {
  return [...new Set(verlauf.map((z) => (z.listeDatum ?? "").slice(0, 10)).filter((d) => TAG_RE.test(d)))].sort().reverse();
}

/**
 * Koennte das derselbe Gesellschafter sein? Weiter gefasst als `gleicherGesellschafter`: Fehlt ein
 * Geburtsdatum oder weicht die Schreibweise ab, gilt er hier als derselbe. Wer vielleicht noch dabei
 * ist, darf nicht als ausgeschieden erscheinen.
 */
function vielleichtDerselbe(a: VerlaufZeile, b: VerlaufZeile): boolean {
  if (gleicherGesellschafter(a, b)) return true;
  if ((a.typ === "PERSON") !== (b.typ === "PERSON")) return false;
  if (a.typ !== "PERSON") {
    const [x, y] = [falten(a.gesellschafterFirmaText ?? ""), falten(b.gesellschafterFirmaText ?? "")];
    return x.length >= 3 && x === y;
  }
  const [p, q] = [person(a), person(b)];
  return personenVergleich(p, q) !== "nein" || personenWiderspruch(p, q) !== null;
}

/** Wer in einer frueheren Liste stand und in der gueltigen (`bis`) nicht mehr; zuletzt Ausgeschiedene zuerst. */
export function ehemaligeGesellschafter(verlauf: ReadonlyArray<VerlaufZeile>, bis: string | null | undefined): EhemaligerGesellschafter[] {
  const grenze = (bis ?? "").slice(0, 10);
  const von = (d: string) => verlauf.filter((z) => (z.listeDatum ?? "").slice(0, 10) === d);
  const listen = listenDaten(verlauf).filter((d) => d <= grenze);
  if (listen[0] !== grenze) return [];
  const gesehen: VerlaufZeile[] = [...von(grenze)];
  const out: EhemaligerGesellschafter[] = [];
  for (let i = 1; i < listen.length; i++) {
    const neu: VerlaufZeile[] = [];
    // Mit ausgerechneter Quote, wo die Liste nur Nennbetraege nennt (wie bei der gueltigen).
    for (const z of zeilenMitAnteil(von(listen[i]!))) {
      const name = ((z.typ === "PERSON" ? z.personName : z.gesellschafterFirmaText) ?? "").trim();
      if (!name || gesehen.some((g) => vielleichtDerselbe(g, z)) || neu.some((g) => vielleichtDerselbe(g, z))) continue;
      neu.push(z);
      const prozent = z.prozent === null || z.prozent === undefined ? NaN : Number(z.prozent);
      out.push({
        typ: z.typ === "PERSON" ? "PERSON" : "FIRMA",
        name,
        personId: z.typ === "PERSON" ? (z.personId ?? null) : null,
        companyId: z.typ === "PERSON" ? null : (z.gesellschafterCompanyId ?? null),
        zuletztInListeVom: listen[i]!,
        nichtMehrInListeVom: listen[i - 1]!,
        damalsProzent: Number.isFinite(prozent) ? prozent : null,
      });
    }
    gesehen.push(...neu);
  }
  return out;
}

/** Alle Zeilen aller gelesenen Listen der Firmen (Index companyId + listeDatum). */
export const VERLAUF_SQL = `SELECT b."companyId", to_char(b."listeDatum", 'YYYY-MM-DD') AS "listeDatum", b.typ, b."personId", b."personName",
       to_char(b.geburtsdatum, 'YYYY-MM-DD') AS geburtsdatum, p.vorname, p.nachname,
       to_char(p.geburtsdatum, 'YYYY-MM-DD') AS "personGeburtsdatum",
       b."gesellschafterCompanyId", b."gesellschafterFirmaText",
       b."nennbetragEur"::text AS "nennbetragEur", b.prozent::text AS prozent, b.unsicher
  FROM "Shareholding" b
  LEFT JOIN "Person" p ON p.id = b."personId"
 WHERE b."companyId" = ANY($1::text[])
 ORDER BY b."companyId", b."listeDatum" DESC, b.id`;

/**
 * Antwort von master-data (`/companies/:id/shareholders`) um "seit" je Gesellschafter und die
 * gelesenen Listen ergaenzen. Der Verlauf traegt je Zeile dieselben Kennungen wie die Antwort;
 * die Antwort nennt nur das Geburtsjahr, deshalb wird die Zeile zuerst im Verlauf gesucht.
 */
export function antwortMitSeit<T extends Record<string, unknown>>(antwort: T, verlauf: ReadonlyArray<VerlaufZeile>): T {
  const zeilen = (antwort as { gesellschafter?: unknown }).gesellschafter;
  const stand = (antwort as { stand?: { ergebnis?: unknown; listeDatum?: unknown } | null }).stand;
  const bis = typeof stand?.listeDatum === "string" ? stand.listeDatum.slice(0, 10) : null;
  const listen = listenDaten(verlauf);
  if (!Array.isArray(zeilen) || zeilen.length === 0 || !bis || stand?.ergebnis !== "LISTE") return { ...antwort, gelesenListen: listen };
  const gueltig = verlauf.filter((v) => (v.listeDatum ?? "").slice(0, 10) === bis);
  const mitSeit = (zeilen as VerlaufZeile[]).map((z) => {
    const selbe = gueltig.filter((v) => v.typ === z.typ && (z.typ === "PERSON" ? (z.personId ? v.personId === z.personId : (v.personName ?? "") === (z.personName ?? "")) : z.gesellschafterCompanyId ? v.gesellschafterCompanyId === z.gesellschafterCompanyId : (v.gesellschafterFirmaText ?? "") === (z.gesellschafterFirmaText ?? "")));
    return { ...z, seit: selbe.length > 0 ? gesellschafterSeit((v) => selbe.some((s) => s === v || gleicherGesellschafter(s, v)), verlauf, bis) : null };
  });
  const ehemalige = ehemaligeGesellschafter(verlauf, bis);
  return { ...antwort, gesellschafter: mitSeit, gelesenListen: listen, ...(ehemalige.length > 0 ? { ehemaligeGesellschafter: ehemalige } : {}) };
}
