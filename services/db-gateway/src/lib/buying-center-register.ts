// Register-Personen fuer das Buying Center: eingetragene Geschaeftsfuehrer
// (structured-content, fuer praktisch jede Firma vorhanden) und natuerliche
// Gesellschafter der aktuellen Gesellschafterliste (master-data, nur mit
// Orga-Feature `verflechtungen` und nach Abruf ueber den DK-Knopf).
//
// Reines Laden und Zusammenfuehren; was daraus im Buying Center wird, steht
// in routes/v1/buying-center.ts (registerNachziehen) und die Vorschlaege in
// lib/buying-center-vorschlag.ts.

import type { Context } from "hono";
import { getGatewayPool, getProducerPool } from "./producer-pools";
import { callUpstream } from "./upstream";
import { loadFeatures } from "./policy-guard";
import { logger } from "./logger";
import { type RegisterPerson } from "./buying-center-vorschlag";
import { geburtsjahrOderNull, gleicherName } from "./personen-regel";
import { rollenArtPerson } from "./register-rolle";
import { istKeinePerson } from "./stammdaten-vergleich";
import { zeilenMitAnteil } from "./gesellschafter-anteil";

interface Gesellschafter { typ: "PERSON" | "FIRMA"; personName: string | null; prozent: number | null; nennbetragEur?: number | null; geburtsjahr?: number | null; listeDatum: string }

/** Gleicher Name UND kein Widerspruch im Geburtsjahr (Vater und Sohn heissen oft gleich). */
function selbePerson(a: { name: string; jahr: number | null }, b: { name: string; jahr: number | null }): boolean {
  if (!gleicherName(a.name, b.name)) return false;
  return !(a.jahr !== null && b.jahr !== null && a.jahr !== b.jahr);
}

export async function registerPersonenLaden(c: Context | null, tenantId: string, companyId: string): Promise<RegisterPerson[]> {
  const aus: Array<RegisterPerson & { jahr: number | null }> = [];
  const md = await getProducerPool("structured-content").query<{ firstName: string; lastName: string; birthDay: Date | string | null; rolle: string | null; bestelltAmt: string | null }>(
    `SELECT "firstName", "lastName", "birthDay", "rolle", "bestelltAmt" FROM "ManagingDirector" WHERE "companyId" = $1 ORDER BY id`,
    [companyId],
  );
  for (const r of md.rows) {
    if (istKeinePerson({ firstName: r.firstName, lastName: r.lastName })) continue;
    // Das Registerblatt fuehrt auch Prokuristen; als "Geschaeftsfuehrer" zaehlt nur, wer ein Organ
    // ist. Wessen Rolle nicht bekannt ist, steht mit genau dieser Angabe da, ohne Vorschlag "Entscheider".
    const art = rollenArtPerson(r, companyId);
    if (art === "prokura" || art === "sonstige") continue;
    const name = `${r.firstName ?? ""} ${r.lastName ?? ""}`.replace(/\s+/g, " ").trim();
    const jahr = geburtsjahrOderNull(r.birthDay);
    if (!name || aus.some((x) => selbePerson(x, { name, jahr }))) continue;
    aus.push({ name, geschaeftsfuehrer: art === "organ", ...(art === null ? { rolleOffen: true } : {}), gesellschafter: null, jahr });
  }

  // Gesellschafter nur mit Feature — und nie ein Fehler nach aussen: Ohne
  // Liste gibt es eben nur die Geschaeftsfuehrer.
  if (c) {
    try {
      const feats = await loadFeatures(getGatewayPool(), tenantId);
      if (feats["verflechtungen"] !== false) {
        // `gesellschafter` = wer die Firma haelt. (Bis 2026-12-13 las diese Stelle `beteiligungen`,
        // also die Firmen, an denen die Firma selbst beteiligt ist; natuerliche Gesellschafter
        // kamen deshalb nie im Buying Center an.)
        const u = await callUpstream<{ gesellschafter?: Gesellschafter[]; stand?: { ergebnis?: string; stammkapitalEur?: number | null } | null }>(
          c,
          "masterData",
          `/api/germany/v1/companies/${encodeURIComponent(companyId)}/shareholders`,
        );
        const zeilen = !u.stand || u.stand.ergebnis === "LISTE" ? zeilenMitAnteil(u.gesellschafter ?? [], u.stand?.stammkapitalEur) : [];
        for (const b of zeilen) {
          if (b.typ !== "PERSON" || !b.personName?.trim()) continue;
          const name = b.personName.replace(/\s+/g, " ").trim();
          const jahr = geburtsjahrOderNull(b.geburtsjahr ?? null);
          const prozent = typeof b.prozent === "number" ? b.prozent : null;
          const vorhanden = aus.find((x) => selbePerson(x, { name, jahr }));
          if (vorhanden) {
            // Mehrere Zeilen derselben Person (mehrere Geschaeftsanteile): Quoten addieren.
            if (vorhanden.gesellschafter) {
              const alt = vorhanden.gesellschafter.prozent;
              vorhanden.gesellschafter.prozent = alt !== null && prozent !== null ? Math.round((alt + prozent) * 100) / 100 : null;
            } else vorhanden.gesellschafter = { prozent, listeDatum: b.listeDatum ?? null };
          } else aus.push({ name, geschaeftsfuehrer: false, gesellschafter: { prozent, listeDatum: b.listeDatum ?? null }, jahr });
        }
      }
    } catch (err) {
      logger.warn({ err: err instanceof Error ? err.message : String(err), companyId }, "buying-center: gesellschafterliste nicht lesbar");
    }
  }
  return aus.map(({ jahr: _jahr, ...rest }) => rest);
}
