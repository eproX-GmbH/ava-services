// Kontaktstrecke KS3: Kriterien pruefen und bewerten (docs/PLAN_KONTAKTSTRECKE.md).
//
// Dreiwertig: erfuellt, nicht erfuellt, unbekannt. Unbekannt qualifiziert nie. Dabei
// wird unterschieden, WARUM etwas unbekannt ist: Die Quelle wurde noch nicht geholt
// (dann ist die Pruefung offen und nennt die naechste Stufe) oder sie liegt vor und
// enthaelt den Wert nicht (dann geht der Lead in die Pruefliste). Geprueft wird von der
// billigsten Stufe zur teuersten; sobald ein MUSS verfehlt ist, wird nichts Teureres
// mehr verlangt.
//
// Allgemein: Welche Felder, Vergleiche, Schwellen und Gewichte gelten, steht in der
// Strecke. Hier steht keine Regel eines einzelnen Kunden.

import { felderIn, rechne, type Wert } from "./ausdruck";
import { feld, type FeldStufe, type FeldWert, type FirmenDaten, type PersonKandidat } from "./felder";
import { findePerson, gleichePerson, type PersonAngabe } from "./lead-person";
import type { Kriterium, KriteriumErgebnis, Strecke } from "./typen";

export type Status = KriteriumErgebnis["status"];

const zahl = (w: unknown): number | null => {
  if (typeof w === "number" && Number.isFinite(w)) return w;
  if (typeof w === "string" && w.trim() !== "" && Number.isFinite(Number(w.replace(",", ".")))) return Number(w.replace(",", "."));
  return null;
};
const wahr = (w: unknown): boolean | null => {
  if (typeof w === "boolean") return w;
  if (typeof w === "string") {
    const s = w.trim().toLowerCase();
    if (["ja", "true", "wahr", "1"].includes(s)) return true;
    if (["nein", "false", "falsch", "0"].includes(s)) return false;
  }
  return null;
};
const text = (w: unknown): string => String(w ?? "").trim().toLowerCase();

/** Vergleicht einen gelesenen Wert mit einem Kriterium. `undefined` = Quelle nicht geholt. */
export function vergleiche(k: Kriterium, w: FeldWert | undefined): Status {
  if (k.vergleich === "vorhanden") {
    if (w === undefined) return "unbekannt";
    const da = w.wert !== null && w.wert !== false && w.wert !== "";
    const soll = k.wert === undefined ? true : (wahr(k.wert) ?? true);
    return da === soll ? "erfuellt" : "nicht_erfuellt";
  }
  if (w === undefined || w.wert === null) return "unbekannt";
  const ist = w.wert;
  const ja = (b: boolean): Status => (b ? "erfuellt" : "nicht_erfuellt");
  switch (k.vergleich) {
    case "gleich":
    case "ungleich": {
      let g: boolean;
      if (typeof ist === "boolean") {
        const soll = wahr(k.wert);
        if (soll === null) return "unbekannt";
        g = ist === soll;
      } else if (typeof ist === "number") {
        const soll = zahl(k.wert);
        if (soll === null) return "unbekannt";
        if (w.grenze) {
          // Eine Grenze belegt nur Ungleichheit (wahrer Wert liegt sicher jenseits des Sollwerts).
          const sicherUngleich = w.grenze === "mindestens" ? ist > soll : ist < soll;
          if (!sicherUngleich) return "unbekannt";
          return k.vergleich === "ungleich" ? "erfuellt" : "nicht_erfuellt";
        }
        g = ist === soll;
      } else g = text(ist) === text(k.wert);
      return ja(k.vergleich === "gleich" ? g : !g);
    }
    case "mindestens":
    case "hoechstens":
    case "groesser":
    case "kleiner": {
      const a = zahl(ist);
      const b = zahl(k.wert);
      if (a === null || b === null) return "unbekannt";
      if (w.grenze) {
        // Nur eine Grenze bekannt: entscheiden, was sie sicher entscheidet, sonst unbekannt.
        const unten = w.grenze === "mindestens"; // wahrer Wert >= a (sonst <= a)
        if (k.vergleich === "mindestens") return unten ? (a >= b ? "erfuellt" : "unbekannt") : a < b ? "nicht_erfuellt" : "unbekannt";
        if (k.vergleich === "groesser") return unten ? (a > b ? "erfuellt" : "unbekannt") : a <= b ? "nicht_erfuellt" : "unbekannt";
        if (k.vergleich === "hoechstens") return unten ? (a > b ? "nicht_erfuellt" : "unbekannt") : a <= b ? "erfuellt" : "unbekannt";
        return unten ? (a >= b ? "nicht_erfuellt" : "unbekannt") : a < b ? "erfuellt" : "unbekannt";
      }
      return ja(k.vergleich === "mindestens" ? a >= b : k.vergleich === "hoechstens" ? a <= b : k.vergleich === "groesser" ? a > b : a < b);
    }
    case "enthaelt":
    case "enthaelt_nicht": {
      const drin = text(ist).includes(text(k.wert));
      return ja(k.vergleich === "enthaelt" ? drin : !drin);
    }
    case "in":
    case "nicht_in": {
      const liste = (Array.isArray(k.wert) ? k.wert : [k.wert]).map(text);
      const drin = liste.includes(text(ist));
      return ja(k.vergleich === "in" ? drin : !drin);
    }
  }
  return "unbekannt";
}

/** Felder, die zu einer Person gehoeren (alles andere gehoert zur Firma). */
export function istPersonenFeld(id: string): boolean {
  return id.startsWith("person.") || (id.startsWith("kontakt.") && id !== "firma.website");
}

function ergebnis(k: Kriterium, w: FeldWert | undefined, status: Status, heute: string, hinweis?: string): KriteriumErgebnis {
  return {
    id: k.id,
    feld: k.feld,
    ...(k.name ? { name: k.name } : feld(k.feld) ? { name: feld(k.feld)!.name } : {}),
    muss: k.muss,
    status,
    ...(w ? { wert: w.wert } : {}),
    ...(w?.quelle ? { quelle: w.quelle } : {}),
    ...(w?.quelleUrl ? { quelleUrl: w.quelleUrl } : {}),
    ...(w?.geschaeftsjahr ? { geschaeftsjahr: w.geschaeftsjahr } : {}),
    geprueftAm: heute,
    ...((hinweis ?? w?.hinweis) ? { hinweis: (hinweis ?? w?.hinweis)!.slice(0, 400) } : {}),
    ...(w?.grenze && w.wert !== null ? { grenze: w.grenze } : {}),
  };
}

export interface ScoreDetail {
  id: string;
  name: string;
  gewicht: number;
  /** 0 bis 1; null = aus den vorliegenden Daten nicht bestimmbar (zaehlt als 0). */
  wert: number | null;
}

export interface PruefErgebnis {
  ergebnisse: KriteriumErgebnis[];
  /**
   * erfuellt      alle MUSS belegt (und Mindestwert der Bewertung erreicht)
   * ausgeschieden ein MUSS ist verfehlt (oder die Bewertung liegt unter dem Mindestwert)
   * pruefliste    ein MUSS ist unbekannt, obwohl die Quelle vorliegt: ein Mensch muss entscheiden
   * offen         es fehlt noch eine Datenquelle; `naechsteStufe` sagt, welche
   */
  urteil: "erfuellt" | "ausgeschieden" | "pruefliste" | "offen";
  /** Gewaehlter Ansprechpartner (aus der Geschaeftsfuehrung), falls Kriterien eine Person betreffen. */
  person: PersonKandidat | null;
  /** Guenstigste Stufe, deren Quelle noch zu holen ist (nur bei „offen“). */
  naechsteStufe: FeldStufe | null;
  /** true = der Abruf dieser Stufe laeuft schon; nicht erneut anstossen. */
  wartet: boolean;
  score: number | null;
  scoreDetails: ScoreDetail[];
  /** Ein Satz, warum das Urteil so ist. */
  begruendung: string;
}

interface PersonBewertung {
  person: PersonKandidat;
  ergebnisse: Array<{ k: Kriterium; status: Status; w: FeldWert | undefined }>;
  mussVerfehlt: number;
  mussUnbekannt: number;
  kannErfuellt: number;
}

function bewertePerson(p: PersonKandidat, kriterien: Kriterium[]): PersonBewertung {
  const ergebnisse = kriterien.map((k) => {
    const w = p.werte[k.feld];
    return { k, status: vergleiche(k, w), w };
  });
  return {
    person: p,
    ergebnisse,
    mussVerfehlt: ergebnisse.filter((e) => e.k.muss && e.status === "nicht_erfuellt").length,
    mussUnbekannt: ergebnisse.filter((e) => e.k.muss && e.status === "unbekannt").length,
    kannErfuellt: ergebnisse.filter((e) => !e.k.muss && e.status === "erfuellt").length,
  };
}

/** Liegt die Quelle einer Stufe vor (oder ist sie grundsaetzlich nicht zu bekommen)? */
function quelleKlar(daten: FirmenDaten, stufe: FeldStufe): boolean {
  const s = daten.stand[stufe];
  return s === "da" || s === "nicht_moeglich";
}

/** Warum die Personen-Kriterien trotz vorliegender Quelle offen sind. */
function keinePersonText(ausKontakten: boolean, gemeint: string | null, andereDa: boolean): string {
  if (gemeint) return ausKontakten ? `${gemeint} steht nicht in den aktuellen Kontaktdaten der Firma.` : `${gemeint} steht nicht in der Geschäftsführung laut Register.`;
  if (andereDa) return ausKontakten ? "Alle aktuellen Kontakte der Firma haben schon einen eigenen Lead." : "Alle Personen der Geschäftsführung haben schon einen eigenen Lead.";
  return ausKontakten ? "In den Kontaktdaten der Firma steht keine aktuelle Person mit Position." : "Im Register ist keine Geschäftsführung eingetragen, die sich zuordnen lässt.";
}

export interface PruefOptionen {
  personId?: string | null;
  personName?: string | null;
  /**
   * true = der Lead gilt genau dieser Person: geprueft wird nur sie. Steht sie nicht in der Quelle,
   * bleiben die Personen-Kriterien unbekannt, statt still auf jemand anderen auszuweichen.
   */
  nurDiesePerson?: boolean;
  /** Personen mit eigenem Lead bei dieser Firma; ein Firmen-Lead waehlt sie nicht. */
  ohnePersonen?: PersonAngabe[];
  heute: string;
}

export function pruefe(strecke: Pick<Strecke, "kriterien" | "scoring">, daten: FirmenDaten, opts: PruefOptionen): PruefErgebnis {
  const heute = opts.heute;
  const firmenK = strecke.kriterien.filter((k) => !istPersonenFeld(k.feld));
  const personenK = strecke.kriterien.filter((k) => istPersonenFeld(k.feld));
  const ergebnisse: KriteriumErgebnis[] = [];
  /** Stufen, deren Quelle fuer ein noch unbekanntes Kriterium fehlt. */
  const fehlendeStufen = new Set<FeldStufe>();
  let mussVerfehlt: KriteriumErgebnis | null = null;
  let mussUnbekannt = 0;

  const merke = (k: Kriterium, status: Status, e: KriteriumErgebnis): void => {
    ergebnisse.push(e);
    if (status === "nicht_erfuellt" && k.muss && !mussVerfehlt) mussVerfehlt = e;
    if (status === "unbekannt") {
      const st = feld(k.feld)?.stufe;
      if (st !== undefined && !quelleKlar(daten, st)) fehlendeStufen.add(st);
      else if (k.muss) mussUnbekannt++;
    }
  };

  for (const k of firmenK) {
    if (!feld(k.feld)) {
      merke(k, "unbekannt", ergebnis(k, undefined, "unbekannt", heute, `Das Feld „${k.feld}“ gibt es nicht.`));
      continue;
    }
    const w = daten.werte[k.feld];
    const status = vergleiche(k, w);
    merke(k, status, ergebnis(k, w, status, heute));
  }

  // Ansprechpartner: die Person des Leads, sonst wer die Personen-Kriterien am besten erfuellt.
  let person: PersonKandidat | null = null;
  const ausKontakten = daten.personenAus === "kontakte";
  /** Stufe, deren Quelle die moeglichen Ansprechpartner liefert. */
  const personenStufe: FeldStufe = ausKontakten ? 4 : 1;
  const gebunden = opts.nurDiesePerson === true;
  const moeglich = gebunden || !opts.ohnePersonen?.length ? daten.personen : daten.personen.filter((p) => !opts.ohnePersonen!.some((o) => gleichePerson(o, { personId: p.personId, personName: p.name })));
  const genannt = gebunden ? findePerson(daten.personen, opts) : undefined;
  if (gebunden) person = genannt ?? null;
  if (personenK.length > 0) {
    const kandidaten = (gebunden ? (genannt ? [genannt] : []) : moeglich).map((p) => bewertePerson(p, personenK));
    const fest = gebunden ? kandidaten[0] : opts.personId ? kandidaten.find((x) => x.person.personId === opts.personId) : undefined;
    const beste = fest ?? [...kandidaten].sort((a, b) => a.mussVerfehlt - b.mussVerfehlt || a.mussUnbekannt - b.mussUnbekannt || b.kannErfuellt - a.kannErfuellt)[0];
    if (!beste) {
      // Keine Person bekannt: liegt die Quelle der Personen vor (Registerabruf oder Kontaktdaten),
      // ist das ein echter Befund, sonst fehlt nur die Quelle.
      for (const k of personenK) {
        const st = feld(k.feld)?.stufe ?? personenStufe;
        const hinweis = quelleKlar(daten, personenStufe) ? keinePersonText(ausKontakten, gebunden ? (opts.personName?.trim() || "Die Person dieses Leads") : null, daten.personen.length > 0) : undefined;
        const e = ergebnis(k, undefined, "unbekannt", heute, hinweis);
        ergebnisse.push(e);
        if (!quelleKlar(daten, personenStufe)) fehlendeStufen.add(personenStufe);
        else if (!quelleKlar(daten, st)) fehlendeStufen.add(st);
        else if (k.muss) mussUnbekannt++;
      }
    } else {
      person = beste.person;
      const andere = kandidaten.length - 1;
      for (const x of beste.ergebnisse) {
        const zusatz = x.status === "nicht_erfuellt" && x.k.muss && !fest && andere > 0 ? `Geprüft: ${kandidaten.length} ${ausKontakten ? "Kontakte der Firma" : "Personen der Geschäftsführung"}; keine erfüllt dieses Kriterium zusammen mit den übrigen.` : undefined;
        merke(x.k, x.status, ergebnis(x.k, x.w, x.status, heute, zusatz));
      }
    }
  }

  // Bewertung: gewichtete Summe; eine nicht bestimmbare Dimension zaehlt 0 und wird ausgewiesen.
  const nach = (id: string): Wert => {
    const w = istPersonenFeld(id) ? person?.werte[id] : daten.werte[id];
    return w === undefined ? null : w.wert;
  };
  const scoreDetails: ScoreDetail[] = [];
  let score: number | null = null;
  if (strecke.scoring && strecke.scoring.dimensionen.length > 0) {
    let summe = 0;
    let gewichte = 0;
    for (const d of strecke.scoring.dimensionen) {
      let wert: number | null = null;
      try {
        const r = rechne(d.formel, nach);
        wert = typeof r === "number" ? Math.min(1, Math.max(0, r)) : typeof r === "boolean" ? (r ? 1 : 0) : null;
      } catch {
        wert = null;
      }
      scoreDetails.push({ id: d.id, name: d.name, gewicht: d.gewicht, wert });
      summe += d.gewicht * (wert ?? 0);
      gewichte += d.gewicht;
      // Jede Quelle, die eine Formel braucht, wird geholt, auch wenn die Formel einen Ersatzwert
      // fuer „unbekannt“ hat: Der Ersatz gilt fuer „abgerufen und nicht enthalten“, nicht fuer
      // „noch nicht abgerufen“. Sonst bekaeme ein Lead eine Bewertung aus halben Daten.
      for (const id of felderIn(d.formel)) {
        const st = feld(id)?.stufe;
        if (st !== undefined && !quelleKlar(daten, st)) fehlendeStufen.add(st);
      }
    }
    score = gewichte > 0 ? Math.round((summe / gewichte) * 1000) / 10 : null;
  }

  const basis = { ergebnisse, person, score, scoreDetails };
  if (mussVerfehlt) {
    const e = mussVerfehlt as KriteriumErgebnis;
    return { ...basis, urteil: "ausgeschieden", naechsteStufe: null, wartet: false, begruendung: `Nicht erfüllt: ${e.name ?? e.feld}${e.wert != null ? ` (${String(e.wert)})` : ""}.` };
  }
  if (fehlendeStufen.size > 0) {
    const naechste = [...fehlendeStufen].sort((a, b) => a - b)[0]!;
    const wartet = daten.stand[naechste] === "laeuft";
    return { ...basis, urteil: "offen", naechsteStufe: naechste, wartet, begruendung: wartet ? "Die nächste Datenquelle wird gerade abgerufen." : "Es fehlt noch eine Datenquelle." };
  }
  if (mussUnbekannt > 0) {
    const offen = ergebnisse.filter((e) => e.muss && e.status === "unbekannt").map((e) => e.name ?? e.feld);
    return { ...basis, urteil: "pruefliste", naechsteStufe: null, wartet: false, begruendung: `Nicht belegt: ${offen.join(", ")}.` };
  }
  const min = strecke.scoring?.mindestScore;
  if (min != null && score != null && score < min) {
    return { ...basis, urteil: "ausgeschieden", naechsteStufe: null, wartet: false, begruendung: `Bewertung ${score} unter dem Mindestwert ${min}.` };
  }
  return { ...basis, urteil: "erfuellt", naechsteStufe: null, wartet: false, begruendung: "Alle Pflichtkriterien sind belegt." };
}

/** Prueft die Kriterien und Formeln einer Strecke gegen den Katalog. Liefert Fehlertexte fuer den Nutzer. */
export function pruefeDefinition(kriterien: Kriterium[], scoring: Strecke["scoring"], pruefeFormel: (f: string) => string | null): string[] {
  const fehler: string[] = [];
  for (const k of kriterien) {
    const d = feld(k.feld);
    if (!d) { fehler.push(`Kriterium „${k.id}“: Das Feld „${k.feld}“ gibt es nicht.`); continue; }
    if (k.vergleich !== "vorhanden" && k.wert === undefined) fehler.push(`Kriterium „${k.id}“: Für „${k.vergleich}“ fehlt der Vergleichswert.`);
    if (["mindestens", "hoechstens", "groesser", "kleiner"].includes(k.vergleich) && d.typ !== "zahl") fehler.push(`Kriterium „${k.id}“: „${d.name}“ ist keine Zahl und lässt sich nicht mit „${k.vergleich}“ vergleichen.`);
  }
  for (const d of scoring?.dimensionen ?? []) {
    const f = pruefeFormel(d.formel);
    if (f) { fehler.push(`Bewertung „${d.name}“: ${f}`); continue; }
    for (const id of felderIn(d.formel)) if (!feld(id)) fehler.push(`Bewertung „${d.name}“: Das Feld „${id}“ gibt es nicht.`);
  }
  return fehler;
}
