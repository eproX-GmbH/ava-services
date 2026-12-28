// Phase 3 Firmen-Discovery — Entscheidungen (Import/Ignorieren).
//
// Gemeinsame Logik fuer das Agent-Tool und die Kandidaten-Tabelle (IPC):
//   1. Entscheidungen ans Gateway (DiscoveryDecision, pro Nutzer) —
//      die Firmen verschwinden damit aus der offenen Liste.
//   2. Fuer "imported": Registerfirma ueber die zentrale Zuordnung des Gateways
//      (POST /v1/companies/zuordnen, seit 2026-12-13), dann EIN Import per
//      Firmen-ID (eine Transaktion, volle Pipeline). Import braucht einen Ort —
//      Kandidaten ohne Ort werden gemeldet statt still verworfen.
//
// A10: Verarbeitung passiert NUR hier — nie automatisch.

import type { GatewayClient } from "../agent/gateway-client";
import { registerTreffer, stufenHinweis } from "./namensabgleich";

/** Obergrenze des Gateways fuer POST /v1/discovery/decisions. */
const DECISIONS_BATCH = 200;
/** Obergrenze des Gateways fuer POST /v1/discovery/candidates/nachschlagen. */
const NACHSCHLAGEN_BATCH = 500;

/** Das Gateway kennt die Route noch nicht (aelterer Stand). */
const unbekannteRoute = (err: unknown): boolean => /^gateway 404\b/.test(err instanceof Error ? err.message : String(err));

export interface DecideInput {
  discoveryId: string;
  decision: "imported" | "dismissed";
  reason?: string | null;
  /** Radar-Tabelle (2026-11-12): Stammdaten gleich mitgeben, dann entfaellt das
   *  Nachladen der Kandidatenliste (bis 500 Zeilen) vor dem Import. */
  kandidat?: { name: string; city: string | null; plz?: string | null; domain?: string | null; country?: string };
}

export interface DecideSummary {
  entschieden: number;
  importiert: number;
  ignoriert: number;
  transactionId: string | null;
  /** Import gewuenscht, aber kein Ort vorhanden → nicht importierbar. */
  ohneOrt: string[];
  unbekannt: string[];
  /** Weder im Register sicher gefunden noch ueber die Website anlegbar → bleibt offen. */
  ohneZuordnung: string[];
  /** Weiche Zuordnungen und Website-Anlagen, zum Pruefen fuer den Nutzer. */
  hinweise: string[];
  /** Dieselben Faelle als discoveryIds (Import-Warteschlange des Radars). */
  ohneOrtIds: string[];
  ohneZuordnungIds: string[];
}

export interface CandidateLookupRow {
  discoveryId: string;
  name: string;
  city: string | null;
  plz?: string | null;
  domain?: string | null;
  country?: string;
}

interface ImportVorschau {
  unmatched?: Array<{ name: string; location: string; candidates?: Array<{ companyId: string; name: string; location: string; score?: number }> }>;
}

export async function decideCandidates(
  gateway: GatewayClient,
  decisions: DecideInput[],
  /** Onboarding O4: Import des Start-Workflows zaehlt als Startpaket nicht aufs Kontingent. */
  opts: { startpaket?: boolean } = {},
): Promise<DecideSummary | { error: string }> {
  if (decisions.length === 0) {
    return { error: "Keine Entscheidungen uebergeben." };
  }

  // v0.1.575 — Kandidaten nur fuer den IMPORT-Pfad aufloesen (Name + Ort).
  // Ignorieren braucht keine Stammdaten; vorher scheiterte "alle 300
  // ignorieren" zusaetzlich daran, dass die Nachschlag-Liste (limit=500,
  // inkl. bereits entschiedener) irgendwann nicht mehr alle IDs enthielt.
  const brauchtLookup = decisions.some((d) => d.decision === "imported" && !d.kandidat);
  let byId = new Map<string, CandidateLookupRow>();
  if (brauchtLookup) {
    try {
      byId = await kandidatenNachschlagen(gateway, decisions.filter((d) => d.decision === "imported" && !d.kandidat).map((d) => d.discoveryId));
    } catch (err) {
      return {
        error: `Kandidaten-Abruf fehlgeschlagen: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }

  for (const d of decisions) {
    if (d.decision === "imported" && d.kandidat) byId.set(d.discoveryId, { discoveryId: d.discoveryId, ...d.kandidat });
  }

  const unbekannt = decisions
    .filter((d) => d.decision === "imported" && !byId.has(d.discoveryId))
    .map((d) => d.discoveryId);
  const valid = decisions.filter(
    (d) => d.decision === "dismissed" || byId.has(d.discoveryId),
  );
  if (valid.length === 0) {
    return { error: `Keine der IDs ist bekannt (${unbekannt.join(", ")}).` };
  }

  const toImport = valid.filter((d) => d.decision === "imported");
  const importable = toImport.filter((d) => {
    const c = byId.get(d.discoveryId)!;
    return (c.city ?? "").trim().length > 0;
  });
  const ohneOrtIds = toImport
    .filter((d) => !(byId.get(d.discoveryId)!.city ?? "").trim())
    .map((d) => d.discoveryId);
  const ohneOrt = ohneOrtIds.map((id) => byId.get(id)!.name);

  // 1. Import ZUERST — schlaegt er fehl, bleiben die Firmen offen
  //    (keine Entscheidung gespeichert) statt still zu verschwinden.
  //    Zuordnung in Stufen (2026-11-09): exakt (Name + Ort im Register) →
  //    gleicher Kernname am Ort → aehnlicher Name am Ort (beides mit Hinweis) →
  //    ueber die Website als Firma ohne Registereintrag. Nie mehr der erste
  //    unscharfe Elastic-Treffer (isFuzzy), der nur ueber Ort oder „GmbH“ passte.
  let transactionId: string | null = null;
  // Gezaehlt werden Firmen, nicht Treffer: zwei Treffer koennen dieselbe Firma sein (B30).
  let firmen: number | null = null;
  const hinweise: string[] = [];
  const ohneZuordnung: string[] = [];
  const ohneZuordnungIds: string[] = [];
  const importiertIds = new Set<string>();
  if (importable.length > 0) {
    try {
      const neu = await zentralZuordnenUndImportieren(gateway, importable.map((d) => ({ d, c: byId.get(d.discoveryId)! })), opts);
      if (neu === null) {
        transactionId = await alterAbgleich(gateway, importable, byId, opts, { hinweise, ohneZuordnung, ohneZuordnungIds, importiertIds });
      } else {
        transactionId = neu.transactionId;
        firmen = neu.firmen;
        hinweise.push(...neu.hinweise);
        ohneZuordnung.push(...neu.ohneZuordnung);
        ohneZuordnungIds.push(...neu.ohneZuordnungIds);
        for (const id of neu.importiertIds) importiertIds.add(id);
      }
    } catch (err) {
      return {
        error: `Import fehlgeschlagen — Entscheidungen NICHT gespeichert: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }

  // 2. Entscheidungen speichern: dismissed alle, imported nur die
  //    tatsaechlich importierten (ohne Ort → bleibt offen).
  const persist = valid.filter(
    (d) =>
      d.decision === "dismissed" ||
      importiertIds.has(d.discoveryId),
  );
  // v0.1.575 — Das Gateway nimmt hoechstens DECISIONS_BATCH Entscheidungen
  // je Anfrage an (zod max 200). "Alle 300 ignorieren" lief vorher in
  // einen 400er und die Tabelle blieb unveraendert. Jetzt in Haeppchen.
  let saved = 0;
  try {
    saved = await entscheidungenSpeichern(gateway, persist);
  } catch (err) {
    return {
      error: `Entscheidungen speichern fehlgeschlagen: ${err instanceof Error ? err.message : String(err)}${transactionId ? ` (Import ${transactionId} laeuft bereits)` : ""}`,
    };
  }

  const ignoriert = persist.filter((d) => d.decision === "dismissed").map((d) => d.discoveryId);
  if (ignoriert.length > 0) zuletztIgnoriert = ignoriert;

  return {
    entschieden: saved,
    importiert: firmen ?? importiertIds.size,
    ignoriert: ignoriert.length,
    transactionId,
    ohneOrt,
    unbekannt,
    ohneZuordnung,
    hinweise,
    ohneOrtIds,
    ohneZuordnungIds,
  };
}

/** Stammdaten zu genau diesen Kandidaten. Frueher kamen die 500 zuletzt geaenderten; aeltere Treffer galten als unbekannt. */
async function kandidatenNachschlagen(gateway: GatewayClient, ids: string[]): Promise<Map<string, CandidateLookupRow>> {
  const out = new Map<string, CandidateLookupRow>();
  for (let i = 0; i < ids.length; i += NACHSCHLAGEN_BATCH) {
    try {
      const r = await gateway.request<{ candidates: CandidateLookupRow[] }>("/v1/discovery/candidates/nachschlagen", { method: "POST", body: { discoveryIds: ids.slice(i, i + NACHSCHLAGEN_BATCH), mitProfil: false } });
      for (const c of r.candidates) out.set(c.discoveryId, c);
    } catch (err) {
      if (!unbekannteRoute(err)) throw err;
      // Aelteres Gateway ohne diese Route.
      const r = await gateway.request<{ candidates: CandidateLookupRow[] }>("/v1/discovery/candidates?limit=500&includeDecided=true");
      return new Map(r.candidates.map((c) => [c.discoveryId, c]));
    }
  }
  return out;
}

/** Zuletzt Ignorierte, egal ob auf der Radar-Seite oder im Chat; bis AVA beendet wird. */
let zuletztIgnoriert: string[] = [];
export const letzteIgnorierte = (): readonly string[] => zuletztIgnoriert;

/** Grenze des Gateways fuer POST /v1/discovery/decisions/zuruecknehmen. */
const ZURUECK_BATCH = 500;

/** „Ignorieren“ zuruecknehmen (PM-2026-0079): Die Firmen sind wieder offen. Liefert, wie viele es waren. */
export async function ignorierteZurueckholen(gateway: GatewayClient, ids: readonly string[]): Promise<number> {
  let n = 0;
  for (let i = 0; i < ids.length; i += ZURUECK_BATCH) {
    n += (await gateway.request<{ zurueckgeholt: number }>("/v1/discovery/decisions/zuruecknehmen", { method: "POST", body: { discoveryIds: ids.slice(i, i + ZURUECK_BATCH) } })).zurueckgeholt;
  }
  const weg = new Set(ids);
  zuletztIgnoriert = zuletztIgnoriert.filter((id) => !weg.has(id));
  return n;
}

/** Entscheidungen in Haeppchen speichern (Obergrenze des Gateways je Anfrage); liefert die Zahl der gespeicherten. */
export async function entscheidungenSpeichern(gateway: GatewayClient, decisions: Array<Pick<DecideInput, "discoveryId" | "decision" | "reason">>): Promise<number> {
  let saved = 0;
  for (let i = 0; i < decisions.length; i += DECISIONS_BATCH) {
    const r = await gateway.request<{ saved: number }>("/v1/discovery/decisions", {
      method: "POST",
      body: { decisions: decisions.slice(i, i + DECISIONS_BATCH).map((d) => ({ discoveryId: d.discoveryId, decision: d.decision, reason: d.reason ?? null })) },
    });
    saved += r.saved;
  }
  return saved;
}

/**
 * Bisheriger Abgleich (bis v0.1.1006): exakter Trockenlauf + weiche Stufen am Ort, sonst
 * Firma ohne Registereintrag ueber die Website. Nur noch Rueckfall, wenn das Gateway die
 * zentrale Zuordnung (POST /v1/companies/zuordnen) noch nicht kennt.
 */
async function alterAbgleich(
  gateway: GatewayClient,
  importable: DecideInput[],
  byId: Map<string, CandidateLookupRow>,
  opts: { startpaket?: boolean },
  out: { hinweise: string[]; ohneZuordnung: string[]; ohneZuordnungIds: string[]; importiertIds: Set<string> },
): Promise<string | null> {
  const { hinweise, ohneZuordnung, ohneZuordnungIds, importiertIds } = out;
  let transactionId: string | null = null;
  // docs/PLAN_RADAR_LAENDER.md (L6): Abgleich je Land, also eine
  // Transaktion je Land (fast immer genau eine).
  const nachLand = new Map<string, typeof importable>();
  for (const d of importable) {
    const land = byId.get(d.discoveryId)!.country ?? "DE";
    nachLand.set(land, [...(nachLand.get(land) ?? []), d]);
  }
  for (const [land, teil] of nachLand) {
    const zeilen = teil.map((d) => ({ d, c: byId.get(d.discoveryId)! }));
    const vorschau = await gateway.request<ImportVorschau>("/v1/imports/from-list", {
      method: "POST",
      body: { companies: zeilen.map(({ c }) => ({ name: c.name, city: (c.city ?? "").trim() })), dryRun: true, isFuzzy: false, country: land },
    });
    const offen = new Map((vorschau.unmatched ?? []).map((u) => [`${u.name.trim().toLowerCase()}|${u.location.trim().toLowerCase()}`, u]));
    const exakt: Array<{ name: string; city: string }> = [];
    const perId: string[] = [];
    const ueberWebsite: Array<{ d: DecideInput; c: CandidateLookupRow; city: string; domain: string; mehrdeutig: Array<{ name: string }> }> = [];
    for (const { d, c } of zeilen) {
      const city = (c.city ?? "").trim();
      const u = offen.get(`${c.name.trim().toLowerCase()}|${city.toLowerCase()}`);
      if (!u) {
        exakt.push({ name: c.name, city });
        importiertIds.add(d.discoveryId);
        continue;
      }
      const t = registerTreffer({ name: c.name, ort: city }, u.candidates ?? []);
      if (t.kandidat) {
        // Exakter Registername + Sitz → master-data findet ihn ohne Unschaerfe.
        exakt.push({ name: t.kandidat.name, city: t.kandidat.location });
        importiertIds.add(d.discoveryId);
        hinweise.push(stufenHinweis(c.name, t.kandidat, t.stufe));
        continue;
      }
      const domain = c.domain ?? d.discoveryId;
      if (domain && domain.includes(".")) {
        ueberWebsite.push({ d, c, city, domain, mehrdeutig: t.mehrdeutig });
        continue;
      }
      ohneZuordnung.push(c.name);
      ohneZuordnungIds.push(d.discoveryId);
    }
    // Website-Zuordnungen parallel statt nacheinander (2026-11-12, Radar „anklicken, weg, fertig“).
    const webErgebnisse = await Promise.all(
      ueberWebsite.map(async ({ c, city, domain }) => {
        try {
          return await gateway.request<{ companyId: string; neu: boolean; konflikt?: Array<{ companyId: string; name: string | null }> }>("/v1/companies/web", {
            method: "POST",
            body: { name: c.name, website: domain, ort: city, ...(c.plz ? { plz: c.plz } : {}) },
          });
        } catch {
          return null;
        }
      }),
    );
    ueberWebsite.forEach(({ d, c, domain, mehrdeutig }, i) => {
      const w = webErgebnisse[i];
      if (!w) {
        ohneZuordnung.push(c.name);
        ohneZuordnungIds.push(d.discoveryId);
        return;
      }
      perId.push(w.konflikt?.[0]?.companyId ?? w.companyId);
      importiertIds.add(d.discoveryId);
      hinweise.push(
        w.konflikt?.length
          ? `„${c.name}“: Website gehört zur Register-Firma ${w.konflikt[0]!.name ?? w.konflikt[0]!.companyId}.`
          : `„${c.name}“: ${mehrdeutig.length > 1 ? `mehrere ähnliche Register-Firmen am Ort (${mehrdeutig.map((k) => k.name).slice(0, 3).join(", ")})` : "nicht im Register gefunden"}, über die Website ${domain} angelegt.`,
      );
    });
    if (exakt.length > 0) {
      const r = await gateway.request<{ transactionId: string }>("/v1/imports/from-list", {
        method: "POST",
        body: {
          ...(opts.startpaket ? { startpaket: true } : {}),
          companies: exakt,
          transactionName: `Discovery-Import: ${exakt.length} Firmen${land !== "DE" ? ` (${land})` : ""}`,
          isFuzzy: false,
          country: land,
        },
      });
      transactionId = transactionId ?? r.transactionId;
    }
    if (perId.length > 0) {
      const r = await gateway.request<{ transactionId: string }>("/v1/imports/by-ids", {
        method: "POST",
        body: { companyIds: [...new Set(perId)], transactionName: `Discovery-Import über Website: ${perId.length} Firmen` },
      });
      transactionId = transactionId ?? r.transactionId;
    }
  }
  return transactionId;
}

/** Antwort des Gateways je Firma (POST /v1/companies/zuordnen). */
interface ZentraleZuordnung {
  companyId: string | null;
  name: string | null;
  ort: string | null;
  stufe: string | null;
  mehrdeutig: Array<{ companyId: string; name: string; ort: string | null }>;
  hinweis: string | null;
  /** Aus dem Registernamen; fehlt bei aelteren Gateways. */
  rechtsform?: string | null;
  /** Steht schon in „Meine Firmen“; fehlt bei aelteren Gateways. */
  inMeinerListe?: boolean;
  fehler?: string;
}

/** Ein Treffer nach der Zuordnung: eine Firma, oder ein Grund, warum er offen bleibt. */
export type Zugeordnet =
  | { companyId: string; name: string; ort: string | null; hinweis: string | null; offen?: undefined }
  | {
      companyId: null;
      /** Kurzer Grund fuer Listen („mehrere passende Firmen im Register (…)“). */
      offen: string;
      hinweis: string | null;
      /** false = voruebergehend (Dienst nicht erreichbar), ein neuer Versuch lohnt sich. */
      dauerhaft: boolean;
    };

/** Hoechstens so viele Firmen je Zuordnungs-Anfrage (Grenze des Gateways). */
export const ZUORDNEN_BATCH = 50;

/**
 * Umsetzungskatalog 2026-12-13 (B3): Zuordnung ueber das Gateway (POST /v1/companies/zuordnen),
 * also dieselbe Stammdaten-Suche, die der Nutzer im Suchfeld sieht, mit festen Stufen.
 * Antwort in der Reihenfolge der Anfrage; null = Gateway kennt die Zuordnung noch nicht.
 */
export async function imRegisterSuchen(gateway: GatewayClient, zeilen: CandidateLookupRow[]): Promise<Array<ZentraleZuordnung | undefined> | null> {
  const ergebnisse: Array<ZentraleZuordnung | undefined> = [];
  for (let i = 0; i < zeilen.length; i += ZUORDNEN_BATCH) {
    const teil = zeilen.slice(i, i + ZUORDNEN_BATCH);
    try {
      const r = await gateway.request<{ ergebnisse: ZentraleZuordnung[] }>("/v1/companies/zuordnen", {
        method: "POST",
        body: {
          firmen: teil.map((c) => ({
            name: c.name,
            ort: (c.city ?? "").trim() || null,
            land: c.country ?? "DE",
            website: c.domain ?? (c.discoveryId.includes(".") ? c.discoveryId : null),
            discoveryId: c.discoveryId,
          })),
        },
      });
      for (let k = 0; k < teil.length; k++) ergebnisse.push(r.ergebnisse[k]);
    } catch (err) {
      if (i === 0 && unbekannteRoute(err)) return null;
      throw err;
    }
  }
  return ergebnisse;
}

/**
 * Aus der Antwort des Registers wird eine Firma oder ein Grund:
 *   - sichere Stufe → Registerfirma;
 *   - mehrere passende Registerfirmen → bleibt offen, mit Auswahl im Hinweis (nie mehr eine
 *     Firma ohne Registereintrag, nur weil die Wahl nicht eindeutig war);
 *   - Suchfehler → bleibt offen (nie stilles „nicht gefunden“);
 *   - gar kein Namensbezug im Register → Firma ohne Registereintrag ueber die Website
 *     (das Gateway prueft dabei noch einmal gegen das Register). Das LEGT die Firma AN, also
 *     erst aufrufen, wenn sie wirklich uebernommen werden soll.
 */
export async function firmaBestimmen(gateway: GatewayClient, c: CandidateLookupRow, z: ZentraleZuordnung | undefined): Promise<Zugeordnet> {
  if (!z || z.fehler) return { companyId: null, dauerhaft: false, offen: "Abgleich mit dem Register gerade nicht möglich", hinweis: `„${c.name}“: Abgleich mit dem Register gerade nicht möglich, bleibt offen.` };
  if (z.companyId) return { companyId: z.companyId, name: z.name ?? c.name, ort: z.ort ?? c.city, hinweis: z.hinweis };
  if (z.mehrdeutig.length > 0) {
    const auswahl = z.mehrdeutig.slice(0, 3).map((k) => `${k.name}${k.ort ? `, ${k.ort}` : ""}`).join("; ");
    return { companyId: null, dauerhaft: true, offen: `mehrere passende Firmen im Register (${auswahl})`, hinweis: `„${c.name}“: mehrere passende Firmen im Register (${auswahl}). Welche ist es? Bleibt bis dahin offen.` };
  }
  const domain = c.domain ?? c.discoveryId;
  if (!domain.includes(".")) return { companyId: null, dauerhaft: true, offen: "nicht im Register gefunden, keine Website bekannt", hinweis: null };
  try {
    const w = await gateway.request<{ companyId: string; neu: boolean; konflikt?: Array<{ companyId: string; name: string | null }>; zuordnung?: { stufe: string; hinweis: string | null } }>("/v1/companies/web", {
      method: "POST",
      body: { name: c.name, website: domain, ort: (c.city ?? "").trim(), ...(c.plz ? { plz: c.plz } : {}), ...(c.country ? { land: c.country } : {}) },
    });
    const konflikt = w.konflikt?.[0];
    return {
      companyId: konflikt?.companyId ?? w.companyId,
      name: konflikt?.name ?? c.name,
      ort: c.city,
      hinweis: w.zuordnung?.hinweis
        ? w.zuordnung.hinweis
        : konflikt
          ? `„${c.name}“: Website gehört zur Register-Firma ${konflikt.name ?? konflikt.companyId}.`
          : `„${c.name}“: nicht im Register gefunden, über die Website ${domain} angelegt.`,
    };
  } catch (err) {
    // 4xx = das Gateway lehnt diese Website ab; alles andere ist ein Aussetzer.
    const abgelehnt = /^gateway 4(?!0[128]|29)\d\d\b/.test(err instanceof Error ? err.message : String(err));
    return { companyId: null, dauerhaft: abgelehnt, offen: "nicht im Register gefunden und über die Website nicht anlegbar", hinweis: null };
  }
}

/** EIN Vorgang fuer alle Firmen; der Radar-Eintrag merkt sich seine Registerfirma (damit findet auch die Website-Stufe die Radar-Website). */
export async function firmenImportieren(
  gateway: GatewayClient,
  paare: Array<{ discoveryId: string; companyId: string }>,
  opts: { startpaket?: boolean } = {},
): Promise<{ transactionId: string; firmen: number; nichtGefunden: string[]; ruhend: number }> {
  const ids = [...new Set(paare.map((p) => p.companyId))];
  const r = await gateway.request<{ transactionId: string; nichtGefunden?: string[]; ruhend?: number | null }>("/v1/imports/by-ids", {
    method: "POST",
    body: {
      companyIds: ids,
      transactionName: `Discovery-Import: ${ids.length} ${ids.length === 1 ? "Firma" : "Firmen"}`,
      discoveryIds: paare.filter((p) => !p.companyId.startsWith("WEB_")),
      ...(opts.startpaket ? { startpaket: true } : {}),
    },
  });
  const nichtGefunden = r.nichtGefunden ?? [];
  return { transactionId: r.transactionId, firmen: ids.length - nichtGefunden.length, nichtGefunden, ruhend: r.ruhend ?? 0 };
}

/** Zuordnen und importieren. null = Gateway kennt die Zuordnung noch nicht (aelterer Stand) → alter Abgleich. */
async function zentralZuordnenUndImportieren(
  gateway: GatewayClient,
  zeilen: Array<{ d: DecideInput; c: CandidateLookupRow }>,
  opts: { startpaket?: boolean },
): Promise<{ transactionId: string | null; firmen: number; hinweise: string[]; ohneZuordnung: string[]; ohneZuordnungIds: string[]; importiertIds: string[] } | null> {
  const treffer = await imRegisterSuchen(gateway, zeilen.map(({ c }) => c));
  if (treffer === null) return null;
  const bestimmt = await Promise.all(zeilen.map(({ c }, i) => firmaBestimmen(gateway, c, treffer[i])));
  const hinweise = bestimmt.flatMap((b) => (b.hinweis ? [b.hinweis] : []));
  const offen = zeilen.filter((_, i) => bestimmt[i]!.companyId === null);
  const paare = zeilen.flatMap(({ d }, i) => {
    const companyId = bestimmt[i]!.companyId;
    return companyId ? [{ discoveryId: d.discoveryId, companyId }] : [];
  });
  const r = paare.length > 0 ? await firmenImportieren(gateway, paare, opts) : null;
  return {
    transactionId: r?.transactionId ?? null,
    firmen: r?.firmen ?? 0,
    hinweise,
    ohneZuordnung: offen.map(({ c }) => c.name),
    ohneZuordnungIds: offen.map(({ d }) => d.discoveryId),
    importiertIds: paare.map((p) => p.discoveryId),
  };
}
