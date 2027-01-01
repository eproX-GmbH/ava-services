// O3 (docs/PLAN_ORGANISATIONEN.md) — Organisationsvorgaben im Hauptprozess.
//
// Quelle: /v1/whoami → policy (organisation.ts holt sie nach Anmeldung,
// alle 10 Minuten und auf Anforderung). Persistiert je Konto-Space in
// org-policy.json, damit die Gates schon beim Boot greifen (Mail, Telegram,
// Scheduler starten VOR dem ersten whoami). Persoenliche Tenants haben
// keine Vorgaben → alles erlaubt.

import { paths, platform, windows } from "../core/platform";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { OrgPolicy, OrgFeatureKey } from "../shared/types";

export const DEFAULT_ORG_POLICY: OrgPolicy = {
  // Ohne ausdrueckliche Vorgabe darf der eigene Apify-Token den der
  // Organisation ueberschreiben (Verhalten vor dieser Vorgabe).
  apifyEigenerErlaubt: true,
  features: {},
  providerLock: false,
  chatModel: null,
  producerModel: null,
  researchModel: null,
  promptAudit: false,
};

type Listener = (neu: OrgPolicy, alt: OrgPolicy) => void;

let aktuell: OrgPolicy = DEFAULT_ORG_POLICY;
let geladen = false;
const listeners = new Set<Listener>();

function pfad(): string {
  return join(paths().get("userData"), "org-policy.json");
}

function lade(): void {
  if (geladen) return;
  geladen = true;
  try {
    const p = pfad();
    if (!existsSync(p)) return;
    const raw = JSON.parse(readFileSync(p, "utf8")) as Partial<OrgPolicy>;
    aktuell = normalisiere(raw);
  } catch (err) {
    console.warn("[org-policy] org-policy.json nicht lesbar:", err);
  }
}

function normalisiere(raw: Partial<OrgPolicy> | null | undefined): OrgPolicy {
  const feats: Record<string, boolean> = {};
  if (raw?.features && typeof raw.features === "object") {
    for (const [k, v] of Object.entries(raw.features)) feats[k] = v !== false;
  }
  return {
    features: feats,
    providerLock: raw?.providerLock === true,
    chatModel: typeof raw?.chatModel === "string" ? raw.chatModel : null,
    producerModel: typeof raw?.producerModel === "string" ? raw.producerModel : null,
    researchModel: typeof raw?.researchModel === "string" ? raw.researchModel : null,
    promptAudit: raw?.promptAudit === true,
    // Fehlt die Angabe (aeltere Organisation, aelteres Gateway), gilt "erlaubt":
    // das entspricht dem Verhalten vor dieser Vorgabe.
    apifyEigenerErlaubt: raw?.apifyEigenerErlaubt !== false,
    // Ebenso: fehlende Angabe heisst "Mitglied darf selbst entscheiden"
    // bzw. "Aggregat sichtbar". Beides ist der Standard.
    relevanzSelbstbestimmt: raw?.relevanzSelbstbestimmt !== false,
    relevanzThemaSichtbar: raw?.relevanzThemaSichtbar !== false,
  };
}

export function getOrgPolicy(): OrgPolicy {
  lade();
  return aktuell;
}

export function featureEnabled(key: OrgFeatureKey): boolean {
  // Der LinkedIn-Beobachter braucht ein Browserfenster mit der LinkedIn-Anmeldung
  // der Person; auf dem Server ist er nie verfuegbar (docs/PLAN_AVA_CLOUD.md §13,
  // Vorgabe des Operators 2026-10-10). Watchlist und Personen-Radar laufen ueber
  // Apify ohne Anmeldung und bleiben erlaubt.
  if (key === "linkedin.beobachter" && platform().kind !== "electron") return false;
  lade();
  return aktuell.features[key] !== false;
}

/** Vom whoami-Abgleich: speichern, bei Aenderung Gates + Renderer informieren. */
export function applyOrgPolicy(raw: Partial<OrgPolicy> | null | undefined): boolean {
  lade();
  const neu = normalisiere(raw);
  const alt = aktuell;
  if (JSON.stringify(neu) === JSON.stringify(alt)) return false;
  aktuell = neu;
  try {
    writeFileSync(pfad(), JSON.stringify(neu, null, 2), { mode: 0o600 });
  } catch (err) {
    console.warn("[org-policy] org-policy.json nicht schreibbar:", err);
  }
  const aus = Object.entries(neu.features).filter(([, v]) => v === false).map(([k]) => k);
  console.log(`[org-policy] Vorgaben aktualisiert — abgeschaltet: ${aus.length ? aus.join(", ") : "nichts"}; providerLock=${neu.providerLock}, eigener Apify-Token ${neu.apifyEigenerErlaubt === false ? "gesperrt" : "erlaubt"}`);
  for (const l of listeners) {
    try {
      l(neu, alt);
    } catch (err) {
      console.warn("[org-policy] Listener-Fehler:", err);
    }
  }
  windows().broadcast("org:policyChanged", neu);
  return true;
}

export function onOrgPolicyChange(l: Listener): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}

/** Feature, das ein Chat-Tool voraussetzt (undefined = immer verfuegbar). */
export function featureOfTool(name: string): OrgFeatureKey | undefined {
  if (name.startsWith("mail_")) return "mail";
  if (name.startsWith("personen_radar_")) return "linkedin.radar";
  if (name.startsWith("linkedin_watchlist_") || name === "linkedin_profil_aktivitaet") return "linkedin.watchlist";
  if (name.startsWith("linkedin_") || name === "company_linkedin_signals") return "linkedin.beobachter";
  if (name === "contact_linkedin_lookup" || name === "company_contacts") return "kontakte";
  if (name.startsWith("register_delta_")) return "stammdaten.mithelfen";
  if (name === "company_shareholders" || name === "company_network" || name === "company_network_deepen" || name.startsWith("verflechtungen_")) return "verflechtungen";
  if (name.startsWith("buying_center_")) return "buyingcenter";
  if (name.startsWith("sprachmodus_")) return "sprachmodus";
  if (name === "dienste_liste" || name === "dienst_umbenennen" || name === "dienst_entfernen" || name === "dienst_rueckkanal") return "mcp.dienste";
  return undefined;
}

/** true, wenn das Tool nach Vorgabe gesperrt ist. */
export function toolGesperrt(name: string): boolean {
  const f = featureOfTool(name);
  return f !== undefined && !featureEnabled(f);
}
