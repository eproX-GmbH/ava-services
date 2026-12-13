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

interface CandidateLookupRow {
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
      const r = await gateway.request<{ candidates: CandidateLookupRow[] }>(
        "/v1/discovery/candidates?limit=500&includeDecided=true",
      );
      byId = new Map(r.candidates.map((c) => [c.discoveryId, c]));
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
  if (persist.length > 0) {
    try {
      for (let i = 0; i < persist.length; i += DECISIONS_BATCH) {
        const batch = persist.slice(i, i + DECISIONS_BATCH);
        const r = await gateway.request<{ saved: number }>(
          "/v1/discovery/decisions",
          {
            method: "POST",
            body: {
              decisions: batch.map((d) => ({
                discoveryId: d.discoveryId,
                decision: d.decision,
                reason: d.reason ?? null,
              })),
            },
          },
        );
        saved += r.saved;
      }
    } catch (err) {
      return {
        error: `Entscheidungen speichern fehlgeschlagen: ${err instanceof Error ? err.message : String(err)}${transactionId ? ` (Import ${transactionId} laeuft bereits)` : ""}`,
      };
    }
  }

  return {
    entschieden: saved,
    importiert: importiertIds.size,
    ignoriert: valid.filter((d) => d.decision === "dismissed").length,
    transactionId,
    ohneOrt,
    unbekannt,
    ohneZuordnung,
    hinweise,
    ohneOrtIds,
    ohneZuordnungIds,
  };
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

interface ZentraleZuordnung {
  companyId: string | null;
  name: string | null;
  ort: string | null;
  stufe: string | null;
  mehrdeutig: Array<{ companyId: string; name: string; ort: string | null }>;
  hinweis: string | null;
  fehler?: string;
}

/** Hoechstens so viele Firmen je Zuordnungs-Anfrage (Grenze des Gateways). */
const ZUORDNEN_BATCH = 50;

/**
 * Umsetzungskatalog 2026-12-13 (B3): Zuordnung ueber das Gateway (POST /v1/companies/zuordnen),
 * also dieselbe Stammdaten-Suche, die der Nutzer im Suchfeld sieht, mit festen Stufen.
 *   - sichere Stufe → Import per Firmen-ID, der Radar-Eintrag merkt sich die Registerfirma
 *     (damit findet auch die Website-Stufe die Radar-Website);
 *   - mehrere passende Registerfirmen → bleibt offen, mit Auswahl im Hinweis (nie mehr eine
 *     Firma ohne Registereintrag, nur weil die Wahl nicht eindeutig war);
 *   - Suchfehler → bleibt offen (nie stilles „nicht gefunden“);
 *   - gar kein Namensbezug im Register → Firma ohne Registereintrag ueber die Website
 *     (das Gateway prueft dabei noch einmal gegen das Register).
 * null = Gateway kennt die Zuordnung noch nicht (aelterer Stand) → alter Abgleich.
 */
async function zentralZuordnenUndImportieren(
  gateway: GatewayClient,
  zeilen: Array<{ d: DecideInput; c: CandidateLookupRow }>,
  opts: { startpaket?: boolean },
): Promise<{ transactionId: string | null; hinweise: string[]; ohneZuordnung: string[]; ohneZuordnungIds: string[]; importiertIds: string[] } | null> {
  const ergebnisse: ZentraleZuordnung[] = [];
  for (let i = 0; i < zeilen.length; i += ZUORDNEN_BATCH) {
    const teil = zeilen.slice(i, i + ZUORDNEN_BATCH);
    try {
      const r = await gateway.request<{ ergebnisse: ZentraleZuordnung[] }>("/v1/companies/zuordnen", {
        method: "POST",
        body: {
          firmen: teil.map(({ d, c }) => ({
            name: c.name,
            ort: (c.city ?? "").trim() || null,
            land: c.country ?? "DE",
            website: c.domain ?? (d.discoveryId.includes(".") ? d.discoveryId : null),
            discoveryId: d.discoveryId,
          })),
        },
      });
      ergebnisse.push(...r.ergebnisse);
    } catch (err) {
      if (i === 0 && /^gateway 404\b/.test(err instanceof Error ? err.message : String(err))) return null;
      throw err;
    }
  }

  const hinweise: string[] = [];
  const ohneZuordnung: string[] = [];
  const ohneZuordnungIds: string[] = [];
  const importiertIds: string[] = [];
  const perId: Array<{ discoveryId: string; companyId: string }> = [];
  const ueberWebsite: Array<{ d: DecideInput; c: CandidateLookupRow; domain: string }> = [];

  zeilen.forEach(({ d, c }, i) => {
    const z = ergebnisse[i];
    if (!z || z.fehler) {
      ohneZuordnung.push(c.name);
      ohneZuordnungIds.push(d.discoveryId);
      hinweise.push(`„${c.name}“: Abgleich mit dem Register gerade nicht möglich, bleibt offen.`);
      return;
    }
    if (z.companyId) {
      perId.push({ discoveryId: d.discoveryId, companyId: z.companyId });
      if (z.hinweis) hinweise.push(z.hinweis);
      return;
    }
    if (z.mehrdeutig.length > 0) {
      ohneZuordnung.push(c.name);
      ohneZuordnungIds.push(d.discoveryId);
      hinweise.push(`„${c.name}“: mehrere passende Firmen im Register (${z.mehrdeutig.slice(0, 3).map((k) => `${k.name}${k.ort ? `, ${k.ort}` : ""}`).join("; ")}). Welche ist es? Bleibt bis dahin offen.`);
      return;
    }
    const domain = c.domain ?? d.discoveryId;
    if (domain && domain.includes(".")) ueberWebsite.push({ d, c, domain });
    else {
      ohneZuordnung.push(c.name);
      ohneZuordnungIds.push(d.discoveryId);
    }
  });

  const web = await Promise.all(
    ueberWebsite.map(async ({ c, domain }) => {
      try {
        return await gateway.request<{ companyId: string; neu: boolean; konflikt?: Array<{ companyId: string; name: string | null }>; zuordnung?: { stufe: string; hinweis: string | null } }>("/v1/companies/web", {
          method: "POST",
          body: { name: c.name, website: domain, ort: (c.city ?? "").trim(), ...(c.plz ? { plz: c.plz } : {}), ...(c.country ? { land: c.country } : {}) },
        });
      } catch {
        return null;
      }
    }),
  );
  ueberWebsite.forEach(({ d, c, domain }, i) => {
    const w = web[i];
    if (!w) {
      ohneZuordnung.push(c.name);
      ohneZuordnungIds.push(d.discoveryId);
      return;
    }
    const companyId = w.konflikt?.[0]?.companyId ?? w.companyId;
    perId.push({ discoveryId: d.discoveryId, companyId });
    hinweise.push(
      w.zuordnung?.hinweis
        ? w.zuordnung.hinweis
        : w.konflikt?.length
          ? `„${c.name}“: Website gehört zur Register-Firma ${w.konflikt[0]!.name ?? w.konflikt[0]!.companyId}.`
          : `„${c.name}“: nicht im Register gefunden, über die Website ${domain} angelegt.`,
    );
  });

  let transactionId: string | null = null;
  if (perId.length > 0) {
    const ids = [...new Set(perId.map((p) => p.companyId))];
    const r = await gateway.request<{ transactionId: string }>("/v1/imports/by-ids", {
      method: "POST",
      body: {
        companyIds: ids,
        transactionName: `Discovery-Import: ${ids.length} ${ids.length === 1 ? "Firma" : "Firmen"}`,
        discoveryIds: perId.filter((p) => !p.companyId.startsWith("WEB_")),
        ...(opts.startpaket ? { startpaket: true } : {}),
      },
    });
    transactionId = r.transactionId;
    importiertIds.push(...perId.map((p) => p.discoveryId));
  }
  return { transactionId, hinweise, ohneZuordnung, ohneZuordnungIds, importiertIds };
}
