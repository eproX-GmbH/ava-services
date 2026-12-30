// Phase 3 Firmen-Discovery — Kandidatenliste mit lokalen Match-Scores.
//
// Gemeinsame Logik fuer das Agent-Tool (discovery_candidates) und die
// Kandidaten-Tabelle (IPC): offene Kandidaten vom Gateway + Merge der
// nutzerlokalen Match-Scores (ICP ist privat), heisseste zuerst.

import type { GatewayClient } from "../agent/gateway-client";
import type { MatchStore } from "./match-store";
import { sanitizeCategory } from "./category";
import { rechtsformenAbgleich, rechtsformUrteil, type Rechtsformvorgabe } from "../../shared/rechtsform";
import { keineOhnePunkte, rechtsformStandText, type OhnePunkte, type RechtsformStand } from "../../shared/radar-ziel";
import { imSuchgebiet, type Suchgebiet } from "./suchgebiet";
import { OffeneZuordnungen, type Vermerk } from "./offene-zuordnungen";

export interface CandidateListRow {
  discoveryId: string;
  name: string;
  /** docs/PLAN_RADAR_LAENDER.md: DE | AT | CH | UK. */
  land: string;
  ort: string | null;
  plz: string | null;
  website: string;
  kategorie: string | null;
  quelle: string;
  /**
   * Die Firma steht schon in „Meine Firmen“ (gleich `inMeinerListe`). Umsetzungskatalog
   * 2026-12-13 (B6): Frueher hiess das Feld so, bedeutete aber „im Register zugeordnet“;
   * alle Vorlagen, Beispiele und gespeicherten Workflows meinten „schon in meiner Liste“.
   * Der Name bleibt, damit gespeicherte Bedingungen wie `!$json.bereitsInAva` ohne
   * Aenderung richtig werden.
   */
  bereitsInAva: boolean;
  /** Die Registerfirma des Treffers steht in „Meine Firmen“ (Importe der Organisation). */
  inMeinerListe: boolean;
  /** Das Radar hat den Treffer einer Registerfirma zugeordnet (sagt nichts ueber „Meine Firmen“). */
  registerZugeordnet: boolean;
  profiliert: boolean;
  matchScore: number | null;
  matchBegruendung: string | null;
  /** null = hat Punkte. */
  ohnePunkte: OhnePunkte | null;
  ohnePunkteGrund: string | null;
  /**
   * Rechtsform (shared/rechtsform.ts: "GmbH", "GmbH & Co. KG", "SE" …), aus dem Namen der
   * zugeordneten Registerfirma, sonst aus dem Namen des Treffers. null = nicht erkennbar
   * (kein Registereintrag zugeordnet und keine Rechtsform im Namen) oder aelterer Gateway.
   */
  rechtsform: string | null;
  /** Das Idealkundenprofil verlangt eine Rechtsform, die dieser Firma steht nicht fest (B33). */
  rechtsformOffen: boolean;
  /** Wie weit ihre Pruefung ist (PM-2026-0085); unabhaengig davon, ob das Profil eine verlangt. */
  rechtsformStand: RechtsformStand;
  /** Nur bei nicht_pruefbar: warum. */
  rechtsformGrund: string | null;
  /** Warum sich keine Firma dazu bestimmen liess (offene-zuordnungen.ts); null = noch nicht versucht oder zuordenbar. */
  zuordnungOffen: string | null;
  /** HRB, HRA … der zugeordneten Registerfirma; null ohne Zuordnung. */
  registerart: string | null;
  /** Name der zugeordneten Registerfirma, wenn der Gateway ihn mitliefert. */
  registerName?: string;
}

/** So viele Kandidaten holt der Desktop je Seite (Obergrenze der Gateway-Route). */
export const RANGLISTE_SEITE = 500;

/**
 * So viele offene Kandidaten holt die Rangliste hoechstens vom Gateway, seitenweise. Der Score
 * ist nutzerlokal (das ICP ist privat), also muss der Desktop alle offenen sehen, um sie zu
 * ordnen. Umsetzungskatalog 2026-12-13 (B7): Frueher kamen nur die 500 zuletzt geaenderten;
 * aeltere Treffer fehlten in der Rangliste, ohne dass es jemand merkte.
 */
export const RANGLISTE_ABRUF_MAX = 5000;

export interface KandidatenRangliste {
  /** Die besten Kandidaten nach ICP-Match-Score, hoechstens `limit`. */
  rows: CandidateListRow[];
  /** Nur mit Filter nach Rechtsform: so viele offene Kandidaten fielen heraus, weil ihre Rechtsform nicht erkennbar ist. */
  ohneRechtsform?: number;
  /** Nur mit Filter nach Rechtsform: so viele fielen heraus, weil sie eine andere Rechtsform haben. */
  andereRechtsform?: number;
  /** Alle offenen Kandidaten, aus denen die Rangliste gebildet wurde. */
  gesamtOffen: number;
  /** Davon mit ICP-Match-Score. */
  bewertet: number;
  /** Die uebrigen nach Grund; zusammen mit `bewertet` ergibt das `gesamtOffen`. */
  ohnePunkte: Record<OhnePunkte, number>;
  /** Hoechster Score ueber ALLE offenen Kandidaten (nicht nur die gelieferten). */
  hoechsterScore: number | null;
  /** true: die Obergrenze des Abrufs ist erreicht, es gibt weitere offene Kandidaten. */
  unvollstaendig: boolean;
}

/** Rangfolge: Score absteigend, Kandidaten ohne Score zuletzt. Reine Funktion (Test). */
export function rangliste(rows: CandidateListRow[], limit: number, abrufMax = RANGLISTE_ABRUF_MAX, weitereOffen?: boolean): KandidatenRangliste {
  const sortiert = [...rows].sort((a, b) => (b.matchScore ?? -1) - (a.matchScore ?? -1));
  const bewertet = sortiert.filter((r) => r.matchScore !== null).length;
  const ohnePunkte = keineOhnePunkte();
  for (const r of sortiert) if (r.ohnePunkte) ohnePunkte[r.ohnePunkte]++;
  return {
    rows: sortiert.slice(0, Math.max(1, limit)),
    gesamtOffen: sortiert.length,
    bewertet,
    ohnePunkte,
    hoechsterScore: bewertet > 0 ? sortiert[0]!.matchScore : null,
    unvollstaendig: weitereOffen ?? sortiert.length >= abrufMax,
  };
}

/** Eine Zeile, wie der Gateway sie liefert (GET /v1/discovery/candidates). */
export interface GatewayKandidat {
  discoveryId: string;
  name: string;
  country?: string;
  city: string | null;
  plz: string | null;
  lat?: number | null;
  lon?: number | null;
  domain: string;
  category: string | null;
  source: string;
  masterCompanyId: string | null;
  profiledAt: string | null;
  /** Warum es kein Mini-Profil gibt; fehlt bei aelteren Gateways. */
  profilFehler?: string | null;
  /** Nur mit meineListe=1; fehlt bei aelteren Gateways oder wenn der Bestand nicht lesbar war. */
  inMeinerListe?: boolean;
  /** Nur mit rechtsform=1; fehlen bei aelteren Gateways oder wenn die Stammdaten nicht lesbar waren. */
  rechtsform?: string | null;
  registerart?: string | null;
  registerName?: string;
  /** Impressum gelesen? null = noch nicht geprueft; fehlt bei aelteren Gateways. */
  impressumGelesen?: boolean | null;
  impressumGrund?: string;
}

/**
 * Kandidaten auf die gewuenschten Rechtsformen einschraenken (Umsetzungskatalog 2026-12-13,
 * B21: "nur GmbHs verarbeiten"). Kandidaten ohne erkennbare Rechtsform fallen heraus und
 * werden gezaehlt: lieber einer weniger als eine KG in einer Liste "nur GmbHs". Reine Funktion (Test).
 */
export function nachRechtsform(rows: CandidateListRow[], rechtsformen: readonly string[]): { rows: CandidateListRow[]; ohneRechtsform: number; andereRechtsform: number } {
  const wunsch = new Set<string>(rechtsformenAbgleich(rechtsformen).bekannt);
  let ohneRechtsform = 0;
  let andereRechtsform = 0;
  const behalten = rows.filter((r) => {
    if (!r.rechtsform) {
      ohneRechtsform++;
      return false;
    }
    if (!wunsch.has(r.rechtsform)) {
      andereRechtsform++;
      return false;
    }
    return true;
  });
  return { rows: behalten, ohneRechtsform, andereRechtsform };
}

type FormUrteil = ReturnType<typeof rechtsformUrteil>;

/** Ein Aussetzer des KI-Modells sagt nichts ueber die Website: Sie kommt von selbst wieder dran. */
const websiteFehler = (c: GatewayKandidat): string | null => (!c.profiledAt && c.profilFehler && !/^KI\b/.test(c.profilFehler) ? c.profilFehler : null);

/** „nicht erkennbar“ nur mit gelesenem Impressum; sonst steht die Pruefung aus oder sie ging nicht. */
function formPruefung(c: GatewayKandidat): Pick<CandidateListRow, "rechtsformStand" | "rechtsformGrund"> {
  if (c.rechtsform) return { rechtsformStand: "bekannt", rechtsformGrund: null };
  const fehler = websiteFehler(c) ?? (c.profiledAt && c.impressumGelesen === false ? (c.impressumGrund ?? "das Impressum ist nicht lesbar") : null);
  if (fehler) return { rechtsformStand: "nicht_pruefbar", rechtsformGrund: fehler };
  return { rechtsformStand: c.profiledAt && c.impressumGelesen ? "nicht_erkennbar" : "ausstehend", rechtsformGrund: null };
}

function grundOhnePunkte(c: GatewayKandidat, bewertet: boolean, gebiete: readonly Suchgebiet[], form: FormUrteil, vorgabe: Rechtsformvorgabe | null): Pick<CandidateListRow, "ohnePunkte" | "ohnePunkteGrund"> {
  if (form === "andere") return { ohnePunkte: "andere_rechtsform", ohnePunkteGrund: c.rechtsform ?? null };
  if (bewertet) return { ohnePunkte: null, ohnePunkteGrund: null };
  if (!imSuchgebiet(c, gebiete)) return { ohnePunkte: "ausserhalb", ohnePunkteGrund: null };
  if (vorgabe?.allein && form === "offen") {
    const p = formPruefung(c);
    return p.rechtsformStand === "ausstehend" ? { ohnePunkte: "rechtsform_ausstehend", ohnePunkteGrund: null } : { ohnePunkte: "rechtsform_offen", ohnePunkteGrund: rechtsformStandText(p.rechtsformStand, p.rechtsformGrund) };
  }
  if (c.profiledAt) return { ohnePunkte: "wird_bewertet", ohnePunkteGrund: null };
  const fehler = websiteFehler(c);
  return fehler ? { ohnePunkte: "nicht_lesbar", ohnePunkteGrund: fehler } : { ohnePunkte: "wird_gelesen", ohnePunkteGrund: null };
}

/** Gateway-Zeile und lokaler Score zu einer Zeile der Rangliste. Reine Funktion (Test). */
export function zeileAusKandidat(
  c: GatewayKandidat,
  m: { score: number; begruendung?: string | null } | undefined,
  gebiete: readonly Suchgebiet[] = [],
  vorgabe: Rechtsformvorgabe | null = null,
  vermerk?: Pick<Vermerk, "grund">,
): CandidateListRow {
  const form = rechtsformUrteil(c.rechtsform, vorgabe ?? undefined);
  // Punkte aus der Zeit vor dieser Vorgabe bleiben gespeichert und gelten wieder, wenn sie wegfaellt.
  const punkte = form === "andere" ? undefined : m;
  const registerZugeordnet = c.masterCompanyId !== null && c.masterCompanyId !== undefined;
  // Liefert der Gateway die Angabe nicht (aeltere Version, Bestand gerade nicht lesbar), bleibt
  // es bei der bisherigen Bedeutung: lieber wie bisher als jede zugeordnete Firma fuer neu halten.
  const inMeinerListe = typeof c.inMeinerListe === "boolean" ? c.inMeinerListe : registerZugeordnet;
  return {
    discoveryId: c.discoveryId,
    name: c.name,
    land: c.country ?? "DE",
    ort: c.city,
    plz: c.plz,
    website: c.domain,
    // Sanitizing auch beim Lesen: Bestandsdaten mit Roh-Tags
    // ("yes", "construction_company") erscheinen sauber, ohne
    // DB-Migration (COALESCE-Upsert ueberschreibt Altwerte nicht).
    kategorie: sanitizeCategory(c.category),
    quelle: c.source,
    bereitsInAva: inMeinerListe,
    inMeinerListe,
    registerZugeordnet,
    profiliert: c.profiledAt !== null,
    matchScore: punkte?.score ?? null,
    matchBegruendung: punkte?.begruendung ?? null,
    ...grundOhnePunkte(c, punkte !== undefined, gebiete, form, vorgabe),
    rechtsform: c.rechtsform ?? null,
    rechtsformOffen: form === "offen",
    ...formPruefung(c),
    zuordnungOffen: inMeinerListe ? null : (vermerk?.grund ?? null),
    registerart: c.registerart ?? null,
    ...(c.registerName ? { registerName: c.registerName } : {}),
  };
}

/**
 * Offene Kandidaten als Rangliste. ERST alle holen und nach Score ordnen, DANN kuerzen.
 *
 * Befund 2026-12-03 (Patrick): Frueher ging `limit` an den Gateway, der die zuletzt GEAENDERTEN
 * Kandidaten liefert. Mit limit 5 kamen fuenf beliebige Kandidaten zurueck, untereinander nach
 * Score sortiert und als "heisseste zuerst" ausgewiesen. AVA meldete "hoechster Score 86", ein
 * Workflow mit limit 60 "kein Kandidat ab 90 Punkten", obwohl es welche gab.
 *
 * Umsetzungskatalog 2026-12-13 (B7): seitenweise ueber alle offenen Kandidaten bis
 * RANGLISTE_ABRUF_MAX. Ein Gateway ohne Seitenabruf (keine `naechsteSeite` in der Antwort)
 * liefert wie bisher eine Seite; die Rangliste gilt dann als unvollstaendig, wenn sie voll ist.
 */
export async function kandidatenRangliste(
  gateway: GatewayClient,
  matchStore: MatchStore,
  /**
   * `vorgabe`: Rechtsformen aus dem Idealkundenprofil (icp.rechtsformvorgabe()); null = ohne sie.
   * `rechtsformen`: ausdruecklicher Wunsch im Chat oder Workflow; er geht der Vorgabe vor, soweit es
   * schon Punkte gibt. `gebiete`: Suchgebiete, damit fremde Gegenden als solche erkennbar sind.
   */
  opts: { vorgabe: Rechtsformvorgabe | null; limit?: number; rechtsformen?: readonly string[]; gebiete?: readonly Suchgebiet[]; /** Ordner der Merkliste (Test). */ dir?: string },
): Promise<KandidatenRangliste> {
  // docs/PLAN_LINKEDIN_LEADS.md L2: Firmen aus beobachteten Posts leben im Bereich
  // LinkedIn-Leads, nicht in der Radar-Liste (ihr Mini-Profil entsteht trotzdem).
  const { kandidaten, weitereOffen } = await offeneKandidaten(gateway, { ohneQuelle: "personen-radar", meineListe: "1", rechtsform: "1" });
  const matches = matchStore.getAll();
  const vermerkt = nichtZuordenbar(opts.dir);
  const wunsch = (opts.rechtsformen ?? []).length > 0;
  const rows = kandidaten.map((c) => {
    const m = matches[c.discoveryId];
    return zeileAusKandidat(c, m, opts.gebiete, wunsch && m ? null : opts.vorgabe, vermerkt.get(c.discoveryId));
  });
  // Erst filtern, dann ordnen und kuerzen: "die besten 10 GmbHs", nicht "die GmbHs unter den besten 10".
  if (wunsch) {
    const f = nachRechtsform(rows, opts.rechtsformen!);
    return { ...rangliste(f.rows, opts.limit ?? 200, RANGLISTE_ABRUF_MAX, weitereOffen), ohneRechtsform: f.ohneRechtsform, andereRechtsform: f.andereRechtsform };
  }
  return rangliste(rows, opts.limit ?? 200, RANGLISTE_ABRUF_MAX, weitereOffen);
}

/** Ohne Merkliste (Test ohne App-Ordner) gilt jeder Treffer als zuordenbar. */
function nichtZuordenbar(dir?: string): Map<string, Vermerk> {
  try {
    return new OffeneZuordnungen(dir).lesen();
  } catch {
    return new Map();
  }
}

/** Alle offenen Kandidaten seitenweise, ohne Punkte (Rangliste und Bewertung). `zusatz` geht als Parameter mit. */
export async function offeneKandidaten(gateway: GatewayClient, zusatz: Record<string, string> = {}): Promise<{ kandidaten: GatewayKandidat[]; weitereOffen: boolean }> {
  const roh: GatewayKandidat[] = [];
  const gesehen = new Set<string>();
  let nach = "";
  let weitereOffen = false;
  for (;;) {
    const qs = new URLSearchParams({ limit: String(RANGLISTE_SEITE), nach, ...zusatz });
    const r = await gateway.request<{ candidates: GatewayKandidat[]; naechsteSeite?: string | null }>(`/v1/discovery/candidates?${qs.toString()}`);
    for (const c of r.candidates) {
      if (gesehen.has(c.discoveryId)) continue;
      gesehen.add(c.discoveryId);
      roh.push(c);
    }
    if (r.naechsteSeite === undefined) {
      // Aelterer Gateway ohne Seitenabruf: eine Seite, neueste zuerst.
      weitereOffen = r.candidates.length >= RANGLISTE_SEITE;
      break;
    }
    if (!r.naechsteSeite || r.naechsteSeite === nach) break;
    if (roh.length >= RANGLISTE_ABRUF_MAX) {
      weitereOffen = true;
      break;
    }
    nach = r.naechsteSeite;
  }
  return { kandidaten: roh, weitereOffen };
}

/** Die besten offenen Kandidaten nach Score (Kandidaten-Tabelle, Zaehler, Workflows). */
export async function listCandidatesWithMatches(
  gateway: GatewayClient,
  matchStore: MatchStore,
  opts: { vorgabe: Rechtsformvorgabe | null; limit?: number },
): Promise<CandidateListRow[]> {
  return (await kandidatenRangliste(gateway, matchStore, opts)).rows;
}

/** Free-Plan: so viele echte Radar-Treffer verlassen den Hauptprozess (Tabelle und Chat). */
export const FREE_SICHTBARE_TREFFER = 2;

/** Nur bezahlte Plaene sehen die ganze Liste; unbekannter Plan zaehlt als Free. */
export function istVollzugriff(tier: string | null | undefined): boolean {
  return tier === "starter" || tier === "pro" || tier === "enterprise";
}

/**
 * 2026-11-20 (Joyce): Im Free-Plan gehen NIE mehr als die ersten beiden Treffer an die
 * Oberflaeche oder den Chat. Der Rest wird nicht verdeckt, sondern gar nicht erst
 * geliefert; die Tabelle zeigt stattdessen eine kurze Platzhalterliste ohne echte Daten.
 */
export function freePlanAusschnitt<T>(tier: string | null | undefined, rows: T[]): { rows: T[]; weitere: number } {
  if (istVollzugriff(tier)) return { rows, weitere: 0 };
  return { rows: rows.slice(0, FREE_SICHTBARE_TREFFER), weitere: Math.max(0, rows.length - FREE_SICHTBARE_TREFFER) };
}

/** Plan frisch vom Gateway; offline gilt der zuletzt bekannte Wert (null = wie Free). */
export async function aktuellerTier(gateway: GatewayClient, zuletzt: string | null = null): Promise<string | null> {
  try {
    const u = await gateway.request<{ tier?: string }>("/v1/usage");
    return u.tier ?? zuletzt;
  } catch {
    return zuletzt;
  }
}
