// Phase 3 Firmen-Discovery (docs/PLAN_FIRMEN_DISCOVERY.md) — ICP-Store.
//
// Das Idealkundenprofil (ICP) ist die Match-Grundlage des Radars:
// Freitext + strukturierte Felder, gespeichert als
// userData/agent/icp.json (Muster profile-store.ts). Das ICP ist
// PRIVAT — es verlaesst die Nutzer-Maschine nie; der Match laeuft
// lokal (Embedding-Vergleich + LLM-Urteil), nur Entscheidungen gehen
// ans Gateway.
//
// Befuellt wird es typischerweise ueber das icp_set-Tool — z. B. wenn
// der Nutzer die ICP-Frage aus der Welcome-Message beantwortet.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { paths } from "../../core/platform";
import { rechtsformenOrdnen, type Rechtsform, type Rechtsformvorgabe } from "../../shared/rechtsform";

export interface IcpKundenBeispiel {
  /** Normierte Kern-Domain des Bestandskunden. */
  domain: string;
  name?: string;
  ort?: string;
}

export interface IcpProfile {
  /** Freitext: "Welche Firmen sind die perfekten Kunden?" (K-Synthese) */
  beschreibung: string;
  /** K1 — eigenes Angebot (Produkte/Leistungen). */
  angebot: string;
  /** K2 — geloestes Problem / Nutzenversprechen. */
  nutzen: string;
  /** K4 — Zielbranchen. */
  branchen: string[];
  /** K3/K6 — Heimat-Orte fuer den Radar (z. B. ["Hannover"]). */
  orte: string[];
  radiusKm: number;
  /** K5 — Groessen-Praeferenz als Freitext ("10-200 Mitarbeiter", "KMU"). */
  groesse: string;
  /** Nur diese Rechtsformen (B33); leer = alle. Feste Regel, geht nicht ins KI-Urteil. */
  rechtsformen: Rechtsform[];
  /** K7 — weitere Merkmale eines perfekten Kunden. */
  merkmale: string[];
  /** K8 — harte Ausschluesse ("keine Agenturen", "kein Einzelhandel"). */
  ausschluesse: string;
  /** K9 — beste Bestandskunden (bleiben LOKAL — Entscheidung B1). */
  kundenBeispiele: IcpKundenBeispiel[];
  /** Wie das ICP entstand — fuers UI ("per Assistent erstellt"). */
  /** start-analyse = einmalig aus der Website-Analyse bei der Registrierung (Onboarding O2). */
  quelle: "assistent" | "manuell" | "chat" | "dokument" | "start-analyse" | null;
  updatedAt: string | null;
}

const DEFAULT_ICP: IcpProfile = {
  beschreibung: "",
  angebot: "",
  nutzen: "",
  branchen: [],
  orte: [],
  radiusKm: 50,
  groesse: "",
  rechtsformen: [],
  merkmale: [],
  ausschluesse: "",
  kundenBeispiele: [],
  quelle: null,
  updatedAt: null,
};

function clampList(v: unknown, maxItems: number, maxLen: number): string[] {
  if (!Array.isArray(v)) return [];
  return v
    .filter((s): s is string => typeof s === "string")
    .map((s) => s.trim().slice(0, maxLen))
    .filter((s) => s.length > 0)
    .slice(0, maxItems);
}

function clampStr(v: unknown, max: number): string {
  return typeof v === "string" ? v.trim().slice(0, max) : "";
}

function normalise(p: Partial<IcpProfile>): IcpProfile {
  const kunden = Array.isArray(p.kundenBeispiele)
    ? p.kundenBeispiele
        .filter(
          (k): k is IcpKundenBeispiel =>
            !!k && typeof k === "object" && typeof k.domain === "string" && k.domain.length >= 4,
        )
        .map((k) => ({
          domain: k.domain.trim().toLowerCase().slice(0, 100),
          ...(k.name ? { name: clampStr(k.name, 200) } : {}),
          ...(k.ort ? { ort: clampStr(k.ort, 80) } : {}),
        }))
        .slice(0, 5)
    : [];
  return {
    beschreibung: clampStr(p.beschreibung, 2000),
    angebot: clampStr(p.angebot, 600),
    nutzen: clampStr(p.nutzen, 600),
    branchen: clampList(p.branchen, 12, 60),
    orte: clampList(p.orte, 5, 80),
    radiusKm:
      typeof p.radiusKm === "number" && Number.isFinite(p.radiusKm)
        ? Math.min(200, Math.max(1, Math.round(p.radiusKm)))
        : 50,
    groesse: clampStr(p.groesse, 200),
    rechtsformen: rechtsformenOrdnen(Array.isArray(p.rechtsformen) ? p.rechtsformen : []),
    merkmale: clampList(p.merkmale, 10, 120),
    ausschluesse: clampStr(p.ausschluesse, 500),
    kundenBeispiele: kunden,
    quelle:
      p.quelle === "assistent" || p.quelle === "manuell" || p.quelle === "chat" || p.quelle === "dokument" || p.quelle === "start-analyse"
        ? p.quelle
        : null,
    updatedAt: typeof p.updatedAt === "string" ? p.updatedAt : null,
  };
}

/** Sitz der eigenen Firma, Ausgangspunkt der Suche ohne Ort im Profil (discovery/firmensitz.ts). */
export interface EigenerSitz {
  ort(): string | null;
  ermitteln(): Promise<string | null>;
}

/** Laenger wartet niemand auf den Firmensitz; gemerkt wird er trotzdem, sobald er da ist. */
const SITZ_WARTEN_MS = 8_000;

export class IcpStore {
  readonly path: string;
  private readonly dir: string;
  private cache: IcpProfile | null = null;
  private readonly beiAenderung = new Set<() => void>();

  constructor(
    dir?: string,
    private readonly sitz: EigenerSitz | null = null,
  ) {
    this.dir = dir ?? join(paths().get("userData"), "agent");
    this.path = join(this.dir, "icp.json");
  }

  get(): IcpProfile {
    if (this.cache !== null) return this.cache;
    if (!existsSync(this.path)) {
      this.cache = { ...DEFAULT_ICP };
      return this.cache;
    }
    try {
      this.cache = normalise(JSON.parse(readFileSync(this.path, "utf8")));
    } catch (err) {
      console.warn("[icp] read failed; defaults:", err);
      this.cache = { ...DEFAULT_ICP };
    }
    return this.cache;
  }

  /** Es gibt mindestens ein Kriterium, nach dem sich Firmen unterscheiden lassen (B33). Ort und
   *  Umkreis zaehlen nicht (sie sagen nur, wo gesucht wird), Ausschluesse allein auch nicht. */
  isSet(): boolean {
    const p = this.get();
    return p.beschreibung.length >= 10 || p.angebot.length > 0 || p.branchen.length > 0 || p.groesse.length > 0 || p.merkmale.length > 0 || p.rechtsformen.length > 0;
  }

  /** Orte, an denen gesucht wird: die aus dem Profil, sonst der Sitz der eigenen Firma. */
  suchOrte(): string[] {
    const { orte } = this.get();
    if (orte.length > 0) return orte;
    const sitz = this.sitz?.ort() ?? null;
    return sitz ? [sitz] : [];
  }

  suchgebiet(): { orte: string[]; radiusKm: number } {
    return { orte: this.suchOrte(), radiusKm: this.get().radiusKm };
  }

  /** Ohne Ort im Profil den Firmensitz ermitteln, bevor jemand danach sucht. Sonst sofort fertig. */
  async sitzKlaeren(hoechstensMs = SITZ_WARTEN_MS): Promise<void> {
    if (!this.sitz || this.suchOrte().length > 0) return;
    let zeiger: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([this.sitz.ermitteln(), new Promise((r) => (zeiger = setTimeout(r, hoechstensMs)))]);
    clearTimeout(zeiger);
  }

  rechtsformvorgabe(): Rechtsformvorgabe {
    const { rechtsformen } = this.get();
    return { formen: rechtsformen, allein: rechtsformen.length > 0 && this.bewertungsText() === "" };
  }

  /**
   * Was dem Firmen-Radar noch fehlt, als Satzteile fuer den Nutzer. Seit B33 (2026-12-26) genuegt ein
   * Kriterium; vorher waren Ort, Branchen und Beschreibung Pflicht (v0.1.574). Ganz ohne Kriterium
   * wuerde eine Suche bis zu 300 beliebige Firmen in die Liste spuelen.
   */
  fehlendeFelder(): string[] {
    return [
      ...(this.isSet() ? [] : ["mindestens ein Kriterium (z. B. Branche, Größe, Rechtsform oder eine Beschreibung)"]),
      ...(this.suchOrte().length > 0 ? [] : ["ein Ort für die Suche, weil dein Firmensitz nicht bekannt ist"]),
    ];
  }

  /**
   * Wird gerufen, wenn sich aendert, wonach oder wo gesucht wird, egal auf welchem Weg (Formular, Chat,
   * Start-Analyse). PM-2026-0084: Nur das Formular stiess bisher etwas an, und auch das nicht den Radar.
   */
  onChange(fn: () => void): () => void {
    this.beiAenderung.add(fn);
    return () => void this.beiAenderung.delete(fn);
  }

  /** Alles, wovon Suche und Bewertung abhaengen. Das Suchgebiet eigens: In renderText() fehlt es, wenn
   *  nur eine Rechtsform verlangt ist, und dort steht auch kein Firmensitz. */
  suchKennung(): string {
    return JSON.stringify([this.renderText(), this.suchgebiet()]);
  }

  isComplete(): boolean {
    return this.fehlendeFelder().length === 0;
  }

  set(patch: Partial<IcpProfile>): IcpProfile {
    const current = this.get();
    const vorher = this.suchKennung();
    const merged = normalise({
      beschreibung: patch.beschreibung ?? current.beschreibung,
      angebot: patch.angebot ?? current.angebot,
      nutzen: patch.nutzen ?? current.nutzen,
      branchen: patch.branchen ?? current.branchen,
      orte: patch.orte ?? current.orte,
      radiusKm: patch.radiusKm ?? current.radiusKm,
      groesse: patch.groesse ?? current.groesse,
      rechtsformen: patch.rechtsformen ?? current.rechtsformen,
      merkmale: patch.merkmale ?? current.merkmale,
      ausschluesse: patch.ausschluesse ?? current.ausschluesse,
      kundenBeispiele: patch.kundenBeispiele ?? current.kundenBeispiele,
      quelle: patch.quelle ?? current.quelle,
      updatedAt: new Date().toISOString(),
    });
    this.cache = merged;
    try {
      mkdirSync(this.dir, { recursive: true });
      writeFileSync(this.path, JSON.stringify(merged, null, 2), "utf8");
    } catch (err) {
      console.warn("[icp] persist failed:", err);
    }
    if (this.suchKennung() !== vorher) {
      for (const fn of this.beiAenderung) {
        try {
          fn();
        } catch (err) {
          console.warn("[icp] Folge der Aenderung fehlgeschlagen:", err);
        }
      }
    }
    return merged;
  }

  /**
   * Worueber das KI-Modell urteilt (Embedding, Bewertung, Suchanfragen); "" = dafuer gibt es nichts.
   * Die Rechtsform steht bewusst nicht darin: Sie ist eine feste Regel, und Bewertungen haengen an
   * genau diesem Text. Sonst verwuerfe jedes Haekchen alle Punkte und bezahlte sie neu.
   */
  bewertungsText(): string {
    const p = this.get();
    const inhalt = [p.beschreibung, p.angebot, p.nutzen, p.groesse, p.ausschluesse, ...p.branchen, ...p.merkmale];
    if (!inhalt.some(Boolean)) return "";
    const lines: string[] = [];
    if (p.beschreibung) lines.push(p.beschreibung);
    if (p.angebot) lines.push(`Eigenes Angebot: ${p.angebot}.`);
    if (p.nutzen) lines.push(`Nutzenversprechen: ${p.nutzen}.`);
    if (p.branchen.length > 0) lines.push(`Branchen: ${p.branchen.join(", ")}.`);
    if (p.groesse) lines.push(`Groesse: ${p.groesse}.`);
    if (p.merkmale.length > 0) lines.push(`Merkmale: ${p.merkmale.join("; ")}.`);
    if (p.orte.length > 0) {
      lines.push(`Region: ${p.orte.join(", ")} (Umkreis ${p.radiusKm} km).`);
    }
    if (p.ausschluesse) lines.push(`Ausschluesse: ${p.ausschluesse}.`);
    return lines.join("\n");
  }

  /** Das ganze Profil als Text, mit Rechtsform (Chat, Abgleich mit Meine Firmen). */
  renderText(): string {
    const { rechtsformen } = this.get();
    return [this.bewertungsText(), rechtsformen.length > 0 ? `Nur diese Rechtsformen: ${rechtsformen.join(", ")}.` : ""].filter(Boolean).join("\n");
  }
}
