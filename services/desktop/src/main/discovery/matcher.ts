// Phase 3 Firmen-Discovery (docs/PLAN_FIRMEN_DISCOVERY.md) — ICP-Match.
//
// Laeuft komplett LOKAL (das ICP ist privat, A3/A5):
//   1. Alle offenen Kandidaten lesen (leichte Liste), davon die profilierten
//      ohne Punkte in EINEM der ICP-Gebiete; fuer die naechsten 500 das
//      Mini-Profil samt Embedding nachladen (das Gateway braucht keinen
//      Embedder und keinen ANN-Index). Seit 2026-12-25 (B29): vorher kamen nur
//      die 500 zuletzt geaenderten im Umkreis des ERSTEN Orts, der Rest blieb
//      ohne Punkte.
//   2. ICP-Text lokal einbetten, Kosinus-Vorranking → Top-K.
//   3. LLM-Urteil (guenstiges Producer-Modell) fuer die Top-K in
//      kleinen Batches: Score 0-100 + Ein-Satz-Begruendung, WARUM die
//      Firma zum ICP passt.
//   4. Ergebnisse in den lokalen MatchStore (nutzerbezogen).

import * as yup from "yup";
import type { GatewayClient } from "../agent/gateway-client";
import type { LlmProviderManager } from "../agent/providers";
import type { IcpStore } from "../agent/icp-store";
import { MatchStore, type MatchEntry } from "./match-store";
import type { CustomerProfileStore } from "./customer-profiles";
import { crawlSite, buildProfile, renderProfileText } from "./profiler";
import { offeneKandidaten, type GatewayKandidat } from "./list";
import { rechtsformUrteil, type Rechtsformvorgabe } from "../../shared/rechtsform";
import { imSuchgebiet, suchgebiete } from "./suchgebiet";
import { radarActivity } from "./activity";
import {
  buildMessages,
  parseJsonObject,
  streamToText,
} from "../link-monitor/llm";

const OLLAMA_URL = process.env.OLLAMA_URL ?? "http://127.0.0.1:11434";
// Bis zu 120 je Lauf, die passendsten zuerst; der Rest kommt im naechsten Lauf dran
// (Radar sofort, sonst alle zehn Minuten).
const TOP_K = 120;
/** Fuer so viele wird das Embedding zum Vorsortieren geladen (Grenze des Nachschlags im Gateway). */
const VORRAT = 500;
/** Laesst das Modell eine Firma immer wieder aus, blockiert sie den Vorrat nicht ewig. */
const MAX_VERSUCHE = 3;
const ausgelassen = new Map<string, number>();
const JUDGE_BATCH = 8;

interface ProfiledCandidate {
  discoveryId: string;
  name: string;
  city: string | null;
  category: string | null;
  profileText: string | null;
  embedding: number[] | null;
}

export interface MatchResultRow {
  discoveryId: string;
  name: string;
  ort: string | null;
  score: number;
  begruendung: string;
}

export interface MatchSummary {
  kandidatenMitProfil: number;
  bewertet: number;
  /** So viele profilierte Firmen im Suchgebiet warten nach diesem Lauf noch auf Punkte. */
  wartend: number;
  ergebnisse: MatchResultRow[];
  hinweise: string[];
}

function cosine(a: number[], b: number[]): number {
  const n = Math.min(a.length, b.length);
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < n; i++) {
    dot += a[i]! * b[i]!;
    na += a[i]! * a[i]!;
    nb += b[i]! * b[i]!;
  }
  if (na === 0 || nb === 0) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

async function embedText(text: string): Promise<number[] | null> {
  try {
    const res = await fetch(`${OLLAMA_URL}/api/embed`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: "embeddinggemma:latest", input: [text] }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) return null;
    const json = (await res.json()) as { embeddings?: number[][] };
    return json.embeddings?.[0] ?? null;
  } catch {
    return null;
  }
}

const judgeSchema = yup.array().of(
  yup.object({
    id: yup.string().trim().min(1).required(),
    score: yup.number().min(0).max(100).required(),
    begruendung: yup.string().trim().min(5).max(400).required(),
  }),
);

/** Allgemeines ICP-Urteil fuer beliebige Firmen-Texte (Radar-Kandidaten wie
 *  Bestandsfirmen): score 0-100 + Ein-Satz-Begruendung je id. Wird vom Radar
 *  (judgeBatch) und vom Bestands-Abgleich (icp_bestand_abgleich) geteilt,
 *  damit beide gleich urteilen. */
export async function icpUrteil(
  providers: LlmProviderManager,
  icpText: string,
  items: Array<{ id: string; text: string; hinweis?: string }>,
  feedbackText = "",
  /** Das Modell war nicht erreichbar (anders als: hat geantwortet, aber nicht brauchbar). */
  ausfall: () => void = () => {},
): Promise<Map<string, { score: number; begruendung: string }>> {
  const out = new Map<string, { score: number; begruendung: string }>();
  const system =
    "Du bewertest, wie gut Firmen zum Idealkundenprofil (ICP) eines " +
    "B2B-Vertrieblers passen. Fuer JEDE Firma: score 0-100 (100 = " +
    "perfekter Fit; unter 40 = kein Fit) und EIN kurzer deutscher Satz " +
    "als Begruendung, der konkret benennt, WARUM die Firma (nicht) " +
    "passt — bezogen auf das ICP, nicht generisch. Beruecksichtige " +
    "Ausschluesse im ICP hart (Ausschluss getroffen → score unter 20). " +
    "Falls fruehere Verwerf-Gruende des Nutzers mitgeliefert werden: " +
    "aehnliche Firmen entsprechend niedriger bewerten. " +
    'Antworte NUR als JSON: {"bewertungen": [{"id": "...", "score": 0, ' +
    '"begruendung": "..."}]}';
  const user =
    `ICP:\n${icpText}\n` +
    (feedbackText ? `\nFruehere Verwerf-Gruende des Nutzers:\n${feedbackText}\n` : "") +
    `\nFirmen:\n` +
    items
      .map((c) => `- id: ${c.id}\n  ${c.text.slice(0, 1200)}` + (c.hinweis ? `\n  Hinweis: ${c.hinweis}` : ""))
      .join("\n");
  let raw: string;
  try {
    raw = await streamToText(
      providers,
      buildMessages(system, user, "discmatch"),
      {
        timeoutMs: 90_000,
        ...(providers.getProducerModelOverride()
          ? { modelOverride: providers.getProducerModelOverride() }
          : {}),
      },
    );
  } catch (err) {
    console.warn("[discovery-match] KI-Modell nicht erreichbar:", err);
    ausfall();
    return out;
  }
  try {
    const parsed = parseJsonObject(raw) as { bewertungen?: unknown } | null;
    const rows = judgeSchema.validateSync(parsed?.bewertungen ?? [], {
      abortEarly: true,
    });
    for (const r of rows ?? []) {
      out.set(r.id, { score: Math.round(r.score), begruendung: r.begruendung });
    }
  } catch (err) {
    console.warn("[discovery-match] Antwort unbrauchbar:", err);
  }
  return out;
}

/** Ein Batch Kandidaten gegen das ICP bewerten. */
async function judgeBatch(
  providers: LlmProviderManager,
  icpText: string,
  feedbackText: string,
  batch: ProfiledCandidate[],
  /** I5 — discoveryId → Hinweis-Zeile ("sehr aehnlich zu Bestandskunde X"). */
  hints: Map<string, string>,
  ausfall: () => void,
): Promise<Map<string, { score: number; begruendung: string }>> {
  return icpUrteil(
    providers,
    icpText,
    batch.map((c) => ({ id: c.discoveryId, text: c.profileText ?? c.name, hinweis: hints.get(c.discoveryId) })),
    feedbackText,
    ausfall,
  );
}

// ---- I5: Top-Kunden-Aehnlichkeit -------------------------------------------

const CUSTOMER_SIM_THRESHOLD = 0.65;

interface CustomerVec {
  name: string;
  embedding: number[];
}

/** Kundenprofile fuer die ICP-K9-Domains sicherstellen: fehlende werden
 *  lazy gecrawlt + profiliert (manuell eingetragene Kunden ohne
 *  Assistent-Analyse). Best-effort — liefert nur, was Embeddings hat. */
async function ensureCustomerVecs(
  providers: LlmProviderManager,
  icp: IcpStore,
  store: CustomerProfileStore,
  hinweise: string[],
): Promise<CustomerVec[]> {
  const beispiele = icp.get().kundenBeispiele;
  const out: CustomerVec[] = [];
  for (const b of beispiele) {
    let profile = store.get(b.domain);
    if (!profile) {
      const siteText = await crawlSite(b.domain);
      if (siteText) {
        const mini = await buildProfile(
          providers,
          { name: b.name ?? b.domain, city: b.ort ?? null, category: null },
          siteText,
        );
        if (mini) {
          const profileText = renderProfileText(b.name ?? b.domain, b.ort ?? null, mini);
          const embedding = await embedText(profileText);
          store.set(b.domain, { profileText, embedding });
          profile = store.get(b.domain);
        }
      }
      if (!profile) {
        hinweise.push(`Top-Kunde ${b.domain} nicht profilierbar — ohne Aehnlichkeits-Signal.`);
        continue;
      }
    }
    if (profile.embedding) {
      out.push({ name: b.name ?? b.domain, embedding: profile.embedding });
    }
  }
  return out;
}

/** v0.1.474 — stabiler Kurz-Hash (djb2) fuer den ICP-Text. */
export function hashText(text: string): string {
  let h = 5381;
  for (let i = 0; i < text.length; i++) {
    h = ((h << 5) + h + text.charCodeAt(i)) | 0;
  }
  return (h >>> 0).toString(36);
}

/**
 * Zu welchem Idealkundenprofil gehoeren die gespeicherten Punkte? Entscheidet allein die Rechtsform,
 * haengen sie nur am Suchgebiet, sonst am Text, ueber den das KI-Modell urteilt.
 */
export function punkteKennung(icp: Pick<IcpStore, "rechtsformvorgabe" | "suchgebiet" | "bewertungsText">): string {
  return hashText(icp.rechtsformvorgabe().allein ? JSON.stringify(icp.suchgebiet()) : icp.bewertungsText());
}

let laufend: Promise<MatchSummary | { error: string }> | null = null;

/**
 * Bewertet offene Kandidaten OHNE Punkte. Aendert sich das ICP, sind alle Punkte wertlos und werden
 * verworfen; damit sind wieder alle offen. Laeuft schon eine Bewertung (Radar-Suche und Profil-Worker
 * stossen sie beide an), bekommt der zweite Aufrufer deren Ergebnis, statt dieselben Firmen doppelt
 * zu bezahlen.
 */
export function runMatch(
  gateway: GatewayClient,
  providers: LlmProviderManager,
  icp: IcpStore,
  matchStore: MatchStore,
  /** I5 — lokale Top-Kunden-Profile fuers Aehnlichkeits-Signal. */
  customerStore?: CustomerProfileStore,
): Promise<MatchSummary | { error: string }> {
  laufend ??= bewerten(gateway, providers, icp, matchStore, customerStore).finally(() => {
    laufend = null;
  });
  return laufend;
}

/**
 * Profilierte Kandidaten ohne Punkte im Suchgebiet, zuletzt gelesene zuerst. Mit einer Vorgabe zur
 * Rechtsform ohne Firmen erkennbar anderer Form. Ist sie das einzige Kriterium, braucht es kein
 * Mini-Profil, aber eine erkennbare Form.
 */
export function zuBewerten(kandidaten: readonly GatewayKandidat[], bewertet: Readonly<Record<string, unknown>>, gebiete: Parameters<typeof imSuchgebiet>[1], vorgabe?: Rechtsformvorgabe): GatewayKandidat[] {
  return kandidaten
    .filter((c) => {
      const form = rechtsformUrteil(c.rechtsform, vorgabe);
      return vorgabe?.allein ? form === "passt" : form !== "andere" && c.profiledAt;
    })
    // Firmen aus beobachteten LinkedIn-Posts bringt der Nutzer selbst mit, egal wo sie sitzen.
    .filter((c) => !(c.discoveryId in bewertet) && (ausgelassen.get(c.discoveryId) ?? 0) < MAX_VERSUCHE && (c.source === "personen-radar" || imSuchgebiet(c, gebiete)))
    .sort((a, b) => ((a.profiledAt ?? "") < (b.profiledAt ?? "") ? 1 : -1));
}

/** Die Rechtsform ist das einzige Kriterium: Sie steht fest, ein KI-Urteil waere geraten und kostete. */
function nachRechtsformBewerten(offen: readonly GatewayKandidat[], kandidatenMitProfil: number, matchStore: MatchStore, icpHash: string, hinweise: string[]): MatchSummary {
  const matchedAt = new Date().toISOString();
  const ergebnisse = offen.map((c) => ({ discoveryId: c.discoveryId, name: c.name, ort: c.city, score: 100, begruendung: `Rechtsform ${c.rechtsform}, wie gewünscht. Weitere Kriterien nennt dein Idealkundenprofil nicht.` }));
  radarActivity.matchStart(offen.length);
  matchStore.setMany(Object.fromEntries(ergebnisse.map((e) => [e.discoveryId, { score: e.score, begruendung: e.begruendung, matchedAt }])));
  matchStore.setIcpHash(icpHash);
  radarActivity.matchBewertet(offen.length);
  radarActivity.matchEnde(`ICP-Match: ${offen.length} Firmen nach Rechtsform bewertet`);
  return { kandidatenMitProfil, bewertet: offen.length, wartend: 0, ergebnisse, hinweise };
}

async function bewerten(
  gateway: GatewayClient,
  providers: LlmProviderManager,
  icp: IcpStore,
  matchStore: MatchStore,
  customerStore?: CustomerProfileStore,
): Promise<MatchSummary | { error: string }> {
  if (!icp.isSet()) {
    return {
      error:
        "Kein ICP hinterlegt. Bitte zuerst das Idealkundenprofil festlegen (icp_set / Frage aus der Begruessung beantworten).",
    };
  }
  await icp.sitzKlaeren();
  const vorgabe = icp.rechtsformvorgabe();
  const suchgebiet = icp.suchgebiet();
  if (vorgabe.allein && suchgebiet.orte.length === 0) {
    return { error: "Im Idealkundenprofil fehlt ein Ort: Sonst passte jede Firma dieser Rechtsform, egal wo sie sitzt." };
  }
  const hinweise: string[] = [];
  const icpText = icp.bewertungsText();

  // v0.1.474 — ICP-Drift erkennen: Scores gehoeren immer zu GENAU
  // einem ICP-Stand. Weicht der Hash ab, sind alle alten Scores
  // wertlos → verwerfen und voll neu bewerten.
  const icpHash = punkteKennung(icp);
  if (matchStore.getIcpHash() !== icpHash) {
    matchStore.clear();
    matchStore.setIcpHash(icpHash);
    ausgelassen.clear();
    hinweise.push("ICP hat sich geaendert — alle Kandidaten werden neu bewertet.");
  }

  const gebiete = await suchgebiete(gateway, suchgebiet);
  if (gebiete.length === 0 && suchgebiet.orte.length > 0) {
    if (vorgabe.allein) return { error: `Ort nicht auflösbar (${suchgebiet.orte.join(", ")}), deshalb keine Bewertung nach Rechtsform.` };
    hinweise.push(`ICP-Orte (${suchgebiet.orte.join(", ")}) nicht aufloesbar — Bewertung ohne Eingrenzung auf das Suchgebiet.`);
  }

  let gesamtMitProfil: number;
  let offen: GatewayKandidat[];
  let candidates: ProfiledCandidate[];
  try {
    const { kandidaten } = await offeneKandidaten(gateway, vorgabe.formen.length > 0 ? { rechtsform: "1" } : {});
    gesamtMitProfil = kandidaten.filter((c) => c.profiledAt).length;
    offen = zuBewerten(kandidaten, matchStore.getAll(), gebiete, vorgabe);
    if (vorgabe.allein && offen.length > 0) return nachRechtsformBewerten(offen, gesamtMitProfil, matchStore, icpHash, hinweise);
    if (offen.length === 0) {
      return {
        kandidatenMitProfil: gesamtMitProfil,
        bewertet: 0,
        wartend: 0,
        ergebnisse: [],
        hinweise: [
          ...hinweise,
          gesamtMitProfil === 0
            ? "Keine profilierten offenen Kandidaten — erst discovery_scan und discovery_profile_run laufen lassen."
            : "Keine neuen Kandidaten zu bewerten.",
        ],
      };
    }
    const r = await gateway.request<{ candidates: ProfiledCandidate[] }>("/v1/discovery/candidates/nachschlagen", {
      method: "POST",
      body: { discoveryIds: offen.slice(0, VORRAT).map((c) => c.discoveryId), mitProfil: true },
    });
    candidates = r.candidates;
  } catch (err) {
    return {
      error: `Kandidaten-Abruf fehlgeschlagen: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  const formOffen = new Set(offen.filter((c) => rechtsformUrteil(c.rechtsform, vorgabe) === "offen").map((c) => c.discoveryId));

  // I5 — Top-Kunden-Vektoren (best-effort, lazy nachprofiliert).
  const kundenVecs = customerStore
    ? await ensureCustomerVecs(providers, icp, customerStore, hinweise)
    : [];

  // Kosinus-Vorranking (lokal): ICP-Naehe + Aehnlichkeit zum naechsten
  // Top-Kunden (I5). Ohne Embedder: Reihenfolge unveraendert.
  let ranked = candidates;
  const nearestCustomer = new Map<string, { name: string; sim: number }>();
  const icpVec = await embedText(icpText);
  if (icpVec) {
    ranked = candidates
      .map((c) => {
        const cosIcp = c.embedding ? cosine(icpVec, c.embedding) : -1;
        let best: { name: string; sim: number } | null = null;
        if (c.embedding) {
          for (const k of kundenVecs) {
            const sim = cosine(k.embedding, c.embedding);
            if (!best || sim > best.sim) best = { name: k.name, sim };
          }
        }
        if (best) nearestCustomer.set(c.discoveryId, best);
        const sim =
          best && kundenVecs.length > 0
            ? 0.6 * cosIcp + 0.4 * best.sim
            : cosIcp;
        return { c, sim };
      })
      .sort((a, b) => b.sim - a.sim)
      .map((x) => x.c);
  } else {
    hinweise.push(
      "Lokales Embedding nicht verfuegbar (Ollama/embeddinggemma) — LLM-Urteil ohne Vorranking.",
    );
  }
  const topK = ranked.slice(0, TOP_K);
  radarActivity.matchStart(topK.length);

  // Feedback-Loop (Phase 4): juengste Verwerf-Gruende als Praeferenz-
  // Signal in den Urteils-Prompt. Best-effort.
  let feedbackText = "";
  try {
    const fb = await gateway.request<{
      dismissals: Array<{ name: string; reason: string }>;
    }>("/v1/discovery/dismissals?limit=10");
    feedbackText = fb.dismissals
      .map((d) => `- ${d.name}: ${d.reason}`)
      .join("\n");
  } catch {
    /* Feedback ist optional */
  }

  // I5 — Aehnlichkeits-Hinweise fuers Urteil (nur bei starker Naehe).
  const hints = new Map<string, string>();
  for (const [id, best] of nearestCustomer) {
    if (best.sim >= CUSTOMER_SIM_THRESHOLD) {
      hints.set(id, `Profil sehr aehnlich zu Bestandskunde "${best.name}".`);
    }
  }

  // LLM-Urteil in Batches.
  const judged = new Map<string, { score: number; begruendung: string }>();
  let ausfaelle = 0;
  for (let i = 0; i < topK.length; i += JUDGE_BATCH) {
    // Inzwischen gilt ein anderes Idealkundenprofil: Diese Punkte braucht niemand mehr.
    if (punkteKennung(icp) !== icpHash) {
      radarActivity.matchEnde("ICP-Match: Idealkundenprofil geändert, es wird neu bewertet");
      return { kandidatenMitProfil: gesamtMitProfil, bewertet: 0, wartend: offen.length, ergebnisse: [], hinweise };
    }
    const charge = topK.slice(i, i + JUDGE_BATCH);
    radarActivity.matchBatch(charge.map((c) => c.name));
    const vorher = ausfaelle;
    const part = await judgeBatch(
      providers,
      icpText,
      feedbackText,
      charge,
      hints,
      () => ausfaelle++,
    );
    for (const [k, v] of part) judged.set(k, v);
    // Modell weg: nicht 15-mal in dieselbe Zeitgrenze laufen.
    if (ausfaelle >= 2) break;
    if (ausfaelle === vorher) for (const c of charge) if (!part.has(c.discoveryId)) ausgelassen.set(c.discoveryId, (ausgelassen.get(c.discoveryId) ?? 0) + 1);
    radarActivity.matchBewertet(part.size);
  }
  if (judged.size === 0 && ausfaelle > 0) {
    radarActivity.fehler("ICP-Match: KI-Urteil fehlgeschlagen");
    radarActivity.matchEnde("ICP-Match abgebrochen");
    return {
      error:
        "Das KI-Modell war für die Bewertung nicht erreichbar.",
    };
  }

  const now = new Date().toISOString();
  const entries: Record<string, MatchEntry> = {};
  const ergebnisse: MatchResultRow[] = [];
  for (const c of topK) {
    const j = judged.get(c.discoveryId);
    if (!j) continue;
    // I5 — Aehnlichkeit sichtbar machen, falls das Urteil sie nicht
    // schon selbst erwaehnt.
    const near = nearestCustomer.get(c.discoveryId);
    let begruendung = j.begruendung;
    if (
      near &&
      near.sim >= CUSTOMER_SIM_THRESHOLD &&
      !begruendung.toLowerCase().includes(near.name.toLowerCase())
    ) {
      begruendung = `${begruendung} Ähnelt deinem Bestandskunden ${near.name}.`;
    }
    entries[c.discoveryId] = {
      score: j.score,
      begruendung,
      matchedAt: now,
    };
    // Steht die verlangte Rechtsform nicht fest, ist es noch kein Treffer: bewertet, aber nicht gemeldet.
    if (formOffen.has(c.discoveryId)) continue;
    ergebnisse.push({
      discoveryId: c.discoveryId,
      name: c.name,
      ort: c.city,
      score: j.score,
      begruendung,
    });
  }
  matchStore.setMany(entries);
  matchStore.setIcpHash(icpHash);
  ergebnisse.sort((a, b) => b.score - a.score);

  const bewertet = Object.keys(entries).length;
  radarActivity.matchEnde(`ICP-Match: ${bewertet} Firmen bewertet`);
  return {
    kandidatenMitProfil: gesamtMitProfil,
    bewertet,
    wartend: Math.max(0, offen.length - bewertet),
    ergebnisse,
    hinweise,
  };
}
