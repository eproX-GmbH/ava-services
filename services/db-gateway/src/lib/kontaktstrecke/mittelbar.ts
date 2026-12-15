// Mittelbare Beteiligung (Umsetzungskatalog 2026-12-13, B11 M7; Befund Patrick: Der
// Geschaeftsfuehrer haelt die Firma ueber seine Holding und galt als "nicht beteiligt").
//
// Die Gesellschafterliste der Zielfirma nennt dann eine Firma (Holding). Deren eigene Liste nennt
// die Person. Hier wird die Kette Firma ← Firmen-Gesellschafter ← Person durchgerechnet, hoechstens
// drei zwischengeschaltete Firmen tief, die Quoten multipliziert. Reine Funktion ohne Datenbank.
//
// Ergebnis in drei Werten, damit nichts geraten wird:
//   true  = die Person steht mit sicherem Abgleich (Kennung oder Name plus Geburtsdatum) in der
//           gelesenen Liste einer zwischengeschalteten Firma
//   false = alle Ketten sind vollstaendig gelesen und die Person steht in keiner
//   null  = nicht entscheidbar: eine Liste der Kette ist noch nicht gelesen, ein Firmen-
//           Gesellschafter liess sich keiner Registerfirma zuordnen, oder nur der Name passt

import { anteilBasis } from "../gesellschafter-anteil";

export interface KettenZeile {
  typ: string;
  personId?: string | null;
  personName?: string | null;
  gesellschafterCompanyId?: string | null;
  gesellschafterFirmaText?: string | null;
  nennbetragEur?: string | number | null;
  prozent?: string | number | null;
}

export interface KettenStand {
  ergebnis: string;
  stammkapitalEur?: string | number | null;
}

export interface MittelbarErgebnis {
  beteiligt: boolean | null;
  /** Durchgerechnete Quote in Prozent; null, wenn eine Quote der Kette fehlt oder nichts entschieden ist. */
  anteilProzent: number | null;
  /** Firmen-Gesellschafter der Zielfirma, ueber die die Person haelt. */
  ueber: string[];
  /** Firmen der Kette, deren Liste fehlt oder die keiner Registerfirma zugeordnet sind. */
  offen: string[];
  /**
   * Teilmenge von `offen`, die sich nachholen laesst (Umsetzungskatalog 2026-12-13, B16): eine
   * zugeordnete Registerfirma innerhalb der Tiefe, deren Liste nie gelesen wurde oder deren
   * Lesung gescheitert ist. Nicht darin: Firmen ohne Zuordnung, Listen mit endgueltigem Urteil
   * (keine Liste im Registerordner, verworfen) und alles jenseits der Tiefe.
   */
  offenFirmen?: Array<{ companyId: string; name: string }>;
  /** In einer Liste der Kette steht jemand gleichen Namens, ein Geburtsdatum zum Abgleich fehlt. */
  moeglich: boolean;
}

/** Hoechstens so viele zwischengeschaltete Firmen werden verfolgt. */
export const KETTEN_TIEFE = 3;

function zahl(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

/** Quote einer Zeile: aus der Liste, sonst aus Nennbetrag und Stammkapital gerechnet. */
export function quoteDerZeile(z: KettenZeile, alleZeilen: ReadonlyArray<KettenZeile>, stand: KettenStand | undefined): number | null {
  const p = zahl(z.prozent);
  if (p !== null) return p;
  const n = zahl(z.nennbetragEur);
  const basis = anteilBasis(alleZeilen, stand?.stammkapitalEur);
  return n !== null && basis !== null && basis > 0 ? (n / basis) * 100 : null;
}

/** Firmen mit Gesellschafterliste im Registerordner (wie in der Nachholung). */
const HRB = /^[A-Z0-9]+_HRB_/;

export function mittelbareBeteiligung(a: {
  companyId: string;
  /** Zeilen der gueltigen Liste einer Firma (wer haelt sie); leer, wenn keine gelesen ist. */
  zeilenVon: (companyId: string) => ReadonlyArray<KettenZeile>;
  standVon: (companyId: string) => KettenStand | undefined;
  /** Ist diese Personen-Zeile die gesuchte Person? */
  istPerson: (z: KettenZeile) => "sicher" | "moeglich" | "nein";
  maxTiefe?: number;
}): MittelbarErgebnis {
  const maxTiefe = a.maxTiefe ?? KETTEN_TIEFE;
  let gefunden = false;
  let moeglich = false;
  let summe: number | null = 0;
  const ueber = new Set<string>();
  const offen = new Set<string>();
  const offenFirmen = new Map<string, string>();
  const aufPfad = new Set<string>([a.companyId]);

  const gehe = (firmaId: string, faktor: number | null, tiefe: number, erste: string | null): void => {
    const zeilen = a.zeilenVon(firmaId);
    const stand = a.standVon(firmaId);
    for (const z of zeilen) {
      if (z.typ === "PERSON") {
        // Unmittelbare Gesellschafter der Zielfirma prueft der Aufrufer selbst.
        if (tiefe === 0) continue;
        const wie = a.istPerson(z);
        if (wie === "sicher") {
          gefunden = true;
          if (erste) ueber.add(erste);
          const q = quoteDerZeile(z, zeilen, stand);
          const teil = faktor !== null && q !== null ? (faktor * q) / 100 : null;
          summe = summe !== null && teil !== null ? summe + teil : null;
        } else if (wie === "moeglich") moeglich = true;
        continue;
      }
      const name = (z.gesellschafterFirmaText ?? "").replace(/\s+/g, " ").trim() || z.gesellschafterCompanyId || "eine Firma";
      const h = z.gesellschafterCompanyId;
      if (!h) {
        offen.add(name);
        continue;
      }
      if (aufPfad.has(h)) continue; // Ringbeteiligung
      const hStand = a.standVon(h);
      if (tiefe >= maxTiefe || !hStand || hStand.ergebnis !== "LISTE") {
        offen.add(name);
        // Nachholbar ist nur, was eine Gesellschafterliste im Registerordner haben kann (HRB). Eine
        // KG (HRA) stand sonst bei jeder Abfrage als Luecke da, wurde nie gelesen und belegte einen
        // der Plaetze der Kette.
        if (tiefe < maxTiefe && HRB.test(h) && (!hStand || (hStand.ergebnis ?? "").toUpperCase() === "FEHLER")) offenFirmen.set(h, name);
        continue;
      }
      if (a.zeilenVon(h).length === 0) {
        // Stand LISTE ohne Zeilen (unvollstaendiger Bestand): nicht als "niemand beteiligt" lesen.
        offen.add(name);
        continue;
      }
      const q = quoteDerZeile(z, zeilen, stand);
      aufPfad.add(h);
      gehe(h, faktor !== null && q !== null ? (faktor * q) / 100 : null, tiefe + 1, erste ?? name);
      aufPfad.delete(h);
    }
  };
  gehe(a.companyId, 100, 0, null);

  const nachholbar = [...offenFirmen].map(([companyId, name]) => ({ companyId, name }));
  if (gefunden) return { beteiligt: true, anteilProzent: summe === null ? null : Math.round(summe * 100) / 100, ueber: [...ueber], offen: [...offen], offenFirmen: nachholbar, moeglich };
  if (moeglich || offen.size > 0) return { beteiligt: null, anteilProzent: null, ueber: [], offen: [...offen], offenFirmen: nachholbar, moeglich };
  return { beteiligt: false, anteilProzent: 0, ueber: [], offen: [], offenFirmen: [], moeglich: false };
}
