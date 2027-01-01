// Gateway-side reconciliation orchestrator for company-contact persist
// events (§8.v3 Phase 3).
//
// The desktop's compute-worker scrapes + LLM-extracts per-page evidence,
// bundles it into a single persist event per (company, source), and
// forwards here. This module:
//
//   1. Builds company-scope observations from the raw extracted fields
//      (emails / phones / addresses / socials) and persists +
//      reconciles them.
//   2. For each detected person, runs the full Person identity-merge,
//      Employment projection, and Signal emission pipeline.
//   3. Optionally runs the cleanup-by-TTL pass when the event is the
//      final one in the dispatch chain.
//
// Reconciliation logic is the original company-contact code vendored
// under `lib/contact-extraction/`; the only edit was repointing
// `PrismaClient` at the gateway-local generated client.

import type { PrismaClient } from "../../generated/company-contact-client";
import { EntityType } from "../../generated/company-contact-client";
import {
  buildPersonObservations,
  emitEmployerChangeSignal,
  persistObservations,
  reconcilePerson,
  upsertPersonByIdentity,
  type EmployeeCandidate,
} from "./contact-extraction/employee-contact";
import {
  cleanupEmploymentsByTTL,
  reconcilePersonAndProjectEmployment,
} from "./contact-extraction/employment";
import { createObservationIdempotent } from "./contact-extraction/observation";
import { istTeilenKnopf } from "./contact-extraction/teilen-knopf";
import { istAusgeschieden } from "./contact-extraction/ausgeschieden";
import { HERVORHEBUNG_FELD, hervorhebungAlsWert } from "./contact-extraction/hervorhebung";
import { emitRemovalsByTTL } from "./contact-extraction/emit-removals-by-ttl";
import { getProducerPool } from "./producer-pools";
import { isPersonTombstoned, stampObservations } from "./person-compliance";
import { sanitizePersonName, sanitizeRole, istBrauchbarerName } from "./contact-extraction/sanitize-person";
import { reconcileEntity } from "./contact-extraction/reconcile-entity";
import type { ApplyObservationPolicy } from "./contact-extraction/observation";
import type { PersistEvent } from "./persist-bus-types";
import { getContactPrismaClient } from "./contact-prisma";
import type { logger as Logger } from "./logger";

/** Wire shape — what the desktop compute-worker emits per (company,
 *  source) extraction batch. Each top-level field is independently
 *  optional; the apply only does work for fields that are present. */
export interface CompanyContactPersistRequest {
  runId: string;
  tenantId: string;
  dispatchedAt: string;
  computedAt: string;
  result: {
    companyId: string;
    /** "agent:website" | "agent:website_people" | "search" | … */
    source: string;
    evidenceUrl: string | null;
    defaultCountryCode?: string;
    /** Company-level facts extracted from a website-contact page or
     *  search result. Each list is independently optional and gets
     *  expanded into individual Observation rows. */
    companyExtracts?: {
      emails?: string[];
      phones?: string[];
      addresses?: string[];
      /** Social profile links keyed by platform slug. */
      socials?: { platform?: string; url: string }[];
      /** 2026-11-02 — Mitarbeiterzahl laut LinkedIn-Firmenprofil (Details-Actor).
       *  Der Kontakt-Producer vergleicht sie beim naechsten Lauf, um den teuren
       *  Mitarbeiter-Abruf zu ueberspringen, wenn sich nichts geaendert hat. */
      linkedinEmployeeCount?: number;
    };
    /** Person candidates from the website-people agent or SERP
     *  extract. Each becomes one upsert + observation set + reconcile
     *  + signal emission. */
    people?: Array<{
      fullName: string;
      title?: string;
      department?: string;
      linkedinUrl?: string;
      xingUrl?: string;
      email?: string;
      phone?: string;
      sourceUrl?: string | null;
      /** Beginn der Beschaeftigung bei dieser Firma, "JJJJ-MM" oder "JJJJ"
       *  (Apify Full-Modus). Wird zum Fakt "employmentSince" und zum
       *  Startdatum der Beschaeftigung. */
      seit?: string;
      /** BC4 — Hervorhebung auf der Seite (nur Website-Quellen): Platz von
       *  oben, Personen auf der Seite, Foto, Zitat. Wird zum Fakt
       *  "websiteHervorhebung" (lib/contact-extraction/hervorhebung.ts). */
      reihenfolge?: number;
      anzahlAufSeite?: number;
      mitFoto?: boolean;
      mitZitat?: boolean;
      /** Ein Satz von der Seite, was die Person bei der Firma tut → Fakt
       *  "websiteBeschreibung" (lib/contact-extraction/employee-contact.ts). */
      beschreibung?: string;
    }>;
    /** When set, run cleanupEmploymentsByTTL after processing. The
     *  compute-worker emits this on the LAST event of a dispatch
     *  chain so we don't TTL-cleanup mid-pipeline (which would
     *  spuriously close employments the next event was about to
     *  reconfirm). */
    /** T2 (v0.1.509) — Anbieter aus der Datenschutzerklaerung. */
    techVendors?: Array<{
      name: string;
      kategorie: string;
      beleg?: string;
    }>;
    /** Kunden/Referenzen/Partner von der Website (docs/PLAN_KUNDEN.md). */
    kunden?: Array<{
      name: string;
      art: string;
      beleg?: string;
      quelle?: string;
      konfidenz?: string;
    }>;
    /** Ergebnisse der lokalen Profil-Pruefung (lib/contact-extraction/profil-pruefung.ts). */
    profilPruefungen?: ProfilPruefung[];
    cleanupTtlMs?: number;
  };
}

type Log = typeof Logger;

/** Single-entry orchestrator the persist-bus calls. */
import { behandleFirmenwert } from "./contact-extraction/firmenname-filter";
import { darfBeendetWerden } from "./register-leitung";
import { schreibeKunden } from "./kunden";
import { findePerson, pruefungVermerken, websiteGegenbeleg, wechselVerbuchen, type ProfilPruefung } from "./contact-extraction/profil-pruefung";

export async function applyCompanyContactPersist(
  data: PersistEvent<CompanyContactPersistRequest["result"]>,
  log: Log,
): Promise<void> {
  const { result, runId, tenantId } = data;
  // C1 — erhebender Nutzer (AVA_USER_ID); Alt-Clients liefern nichts.
  const actorId = (data as { actorId?: string | null }).actorId ?? null;
  const contactPool = getProducerPool("company-contact");
  if (!result?.companyId) throw new Error("missing result.companyId");
  if (!result.source) throw new Error("missing result.source");

  const prisma = getContactPrismaClient();
  const companyId = result.companyId;
  const evidenceUrl = result.evidenceUrl ?? null;
  const source = result.source;

  // Ensure the parent Company row exists. The reconciliation logic
  // inside `reconcileEntity` relies on the Company FK being valid.
  await prisma.company.upsert({
    where: { id: companyId },
    update: {},
    create: { id: companyId },
  });
  // v0.1.497 — Firmenname fuer den Abteilungs-/Titel-Filter (Zwilling
  // des Producer-Filters; schuetzt Altversionen + alle Quellen).
  const companyNameRow = await prisma.company.findUnique({
    where: { id: companyId },
    select: { name: true },
  });
  const eventName =
    typeof (result as { companyName?: unknown }).companyName === "string"
      ? ((result as { companyName?: string }).companyName as string)
      : null;
  const bekannterFirmenname = eventName ?? companyNameRow?.name ?? null;
  // Backfill: die Company-Zeile entsteht hier oft nur als {id} —
  // ohne Namen greift kein Firmennamen-Filter und die UI zeigt ids.
  if (eventName && !companyNameRow?.name) {
    await prisma.company.update({
      where: { id: companyId },
      data: { name: eventName },
    });
  }

  let observationsCreated = 0;

  // Mirrors the policy the legacy `runWebsiteContactAgent` used —
  // company contact fields are change-tracked (a new observed value
  // replaces the prior fact), and adding a new email/phone/address
  // marks the prior one inactive (single-source-of-truth per field).
  // phone/email sind MULTI-VALUE: Firmen haben legitim Zentrale + Fax +
  // Support-Nummer und mehrere Adressen-Postfaecher. Die alte
  // Single-Value-Policy setzte bei jeder neu gesehenen Nummer ALLE
  // anderen auf INACTIVE — pro Crawl ein Flapping aus falschen
  // "Telefon geaendert"-Signalen. Adresse bleibt Single-Value
  // (Sitz-Wechsel ist ein echtes Signal).
  // T2 (v0.1.509) — tech:<kategorie> ist MULTI-VALUE: eine Firma nennt
  // legitim mehrere Systeme je Kategorie (z. B. zwei Analytics-Dienste).
  // Ohne das wuerde jeder neue Treffer die anderen auf INACTIVE setzen
  // und pro Lauf ein Flapping erzeugen — derselbe Fehler, der bei
  // Telefonnummern schon einmal auftrat.
  const TECH_KATEGORIEN = [
    "crm",
    "erp",
    "buchhaltung",
    "marketing",
    "analytics",
    "support",
    "shop",
    "hosting",
    "kommunikation",
    "produktivitaet",
    "hr",
    "zahlung",
    "consent",
  ];
  const COMPANY_POLICY: ApplyObservationPolicy = {
    multiValueFields: new Set<string>([
      "phone",
      "email",
      ...TECH_KATEGORIEN.map((k) => `tech:${k}`),
    ]),
    changeFields: new Set<string>(["address", "websiteUrl"]),
    inactiveOnNewForFields: new Set<string>(["address"]),
  };

  // ---- 1. Company-scope facts ----------------------------------------------
  if (result.companyExtracts) {
    const ce = result.companyExtracts;
    const companyObs: Array<{
      field: string;
      value: string;
    }> = [
      ...(ce.emails ?? []).map((v) => ({ field: "email", value: v })),
      ...(ce.phones ?? []).map((v) => ({ field: "phone", value: v })),
      ...(ce.addresses ?? []).map((v) => ({ field: "address", value: v })),
      ...(typeof ce.linkedinEmployeeCount === "number" && Number.isFinite(ce.linkedinEmployeeCount) && ce.linkedinEmployeeCount >= 0
        ? [{ field: "linkedin:employeeCount", value: String(Math.round(ce.linkedinEmployeeCount)) }]
        : []),
      // Teilen-Knoepfe sind keine Profile der Firma: Ein
      // "facebook.com/sharer/sharer.php?u=…" aus der Teilen-Leiste der
      // Website landete bisher als vermeintliches Facebook-Profil in der
      // Firmenansicht und fuehrte niemanden irgendwohin.
      ...(ce.socials ?? [])
        .filter((s) => !istTeilenKnopf(s.url))
        .map((s) => ({
          field: `social:${(s.platform ?? "unknown").toLowerCase()}`,
          value: s.url,
        })),
    ];

    for (const o of companyObs) {
      const created = await createObservationIdempotent(prisma, {
        entityType: EntityType.COMPANY,
        entityId: companyId,
        companyId,
        field: o.field,
        value: o.value,
        source,
        evidenceUrl,
        evidence: null,
        runId,
        defaultCountryCode: result.defaultCountryCode,
      });
      if (created?.id) observationsCreated += 1;
    }

    if (companyObs.length > 0) {
      await reconcileEntity(prisma, {
        entityType: EntityType.COMPANY,
        entityId: companyId,
        companyId,
        runId,
        observedAfter: null,
        policy: COMPANY_POLICY,
      });
    }
  }

  // ---- 1b. Eingesetzte Systeme (T2, v0.1.509) ------------------------------
  //
  // Anbieter aus der Datenschutzerklaerung. Eigener Block statt in
  // companyExtracts, weil die Belegstelle (Textausschnitt) mitwandert:
  // sie landet in Observation.evidence und macht jeden Treffer
  // nachpruefbar, ohne die Seite erneut zu laden.
  if (result.techVendors && result.techVendors.length > 0) {
    let techObs = 0;
    for (const v of result.techVendors) {
      const name = (v.name ?? "").trim();
      const kat = (v.kategorie ?? "").trim().toLowerCase();
      if (!name || !TECH_KATEGORIEN.includes(kat)) continue;
      const created = await createObservationIdempotent(prisma, {
        entityType: EntityType.COMPANY,
        entityId: companyId,
        companyId,
        field: `tech:${kat}`,
        value: name,
        source,
        evidenceUrl,
        evidence: v.beleg ? v.beleg.slice(0, 500) : null,
        runId,
      });
      if (created?.id) {
        observationsCreated += 1;
        techObs += 1;
      }
    }
    if (techObs > 0) {
      await reconcileEntity(prisma, {
        entityType: EntityType.COMPANY,
        entityId: companyId,
        companyId,
        runId,
        observedAfter: null,
        policy: COMPANY_POLICY,
      });
    }
  }

  // ---- Kunden/Referenzen (docs/PLAN_KUNDEN.md): eigene Tabelle in der
  //      Gateway-DB, Abgleich gegen Stammdaten beim Lesen. Best-effort.
  if (result.kunden && result.kunden.length > 0) {
    await schreibeKunden(log, companyId, result.kunden);
  }

  // ---- 2. Per-person upsert + reconciliation -------------------------------
  let personsTouched = 0;
  for (const p of result.people ?? []) {
    // Kandidat EINMAL zentral bereinigen: Rollen-Sanitization (Titel-
    // Split, Rechtsfloskel-Blacklist — "Inhaltlich Verantwortliche
    // gemäß § 10 Abs. 3 MDStV" ist keine Position) + Namens-Cleanup.
    // Der bereinigte Kandidat geht auch in die Observations (vorher
    // floss dort das rohe `p` ein — latenter Drift zum Identity-Pfad).
    const rohTitle = sanitizeRole(p.title) ?? undefined;
    // Nicht mehr beschaeftigt ("Retired", "ehemaliger …", "i. R.") —
    // gehoert nicht in die Kontaktliste, aus keiner Quelle.
    if (istAusgeschieden(p.title)) {
      log.info({ runId, companyId, name: p.fullName ?? null, title: p.title }, "person ausgeschieden — uebersprungen");
      continue;
    }
    const candidate: EmployeeCandidate = {
      fullName: sanitizePersonName(p.fullName),
      // v0.1.497 — Firmenname ist kein Titel und keine Abteilung;
      // Werte, die ihn nur ENTHALTEN, werden gestutzt statt gedroppt.
      title: behandleFirmenwert(rohTitle, bekannterFirmenname),
      department: behandleFirmenwert(p.department, bekannterFirmenname),
      linkedinUrl: p.linkedinUrl,
      xingUrl: p.xingUrl,
      email: p.email,
      phone: p.phone,
      seit: p.seit,
      beschreibung: p.beschreibung,
      source: source,
      sourceUrl: p.sourceUrl ?? evidenceUrl ?? undefined,
    };
    // Ein Eintrag ohne brauchbaren Namen hilft niemandem: Man kann ihn weder
    // anschreiben noch zuordnen, und in der Firmenansicht stand dafuer
    // "Unbekannte Person". Betrifft auch die Platzhalter, die LinkedIn und
    // XING fuer nicht einsehbare Profile ausgeben (Befund 2026-09-19).
    if (!istBrauchbarerName(candidate.fullName)) {
      log.info({ runId, companyId, name: p.fullName ?? null }, "person ohne brauchbaren namen — uebersprungen");
      continue;
    }
    // C1 — Wiedererfassungs-Sperre (Personen-Tombstone).
    if (await isPersonTombstoned(contactPool, { fullName: candidate.fullName, linkedinUrl: candidate.linkedinUrl, xingUrl: candidate.xingUrl })) {
      log.info({ runId, companyId, name: candidate.fullName }, "person tombstoned — skipped (C1)");
      continue;
    }
    const up = await upsertPersonByIdentity(prisma, { companyId, candidate });
    const obs = buildPersonObservations({
      personId: up.personId,
      identityKey: up.identityKey,
      companyId,
      candidate,
      source,
      evidenceUrl: evidenceUrl ?? undefined,
      defaultCountryCode: result.defaultCountryCode,
    });
    // BC4 — Hervorhebung auf der Seite als eigener Fakt je Person und
    // Seite. Bewusst ohne Abloesung: "Platz 1 von 12" und spaeter "Platz 1
    // von 13" sind zwei Fakten, und wer sie liest (das Buying Center), haelt
    // sich an lastSeen. Kein Signal — eine Team-Seite ist kein Ereignis.
    if (
      Number.isInteger(p.reihenfolge) &&
      Number.isInteger(p.anzahlAufSeite) &&
      (p.reihenfolge as number) >= 1
    ) {
      obs.push({
        entityType: EntityType.PERSON,
        entityId: up.personId,
        personId: up.personId,
        companyId,
        field: HERVORHEBUNG_FELD,
        value: hervorhebungAlsWert({
          platz: p.reihenfolge as number,
          von: p.anzahlAufSeite as number,
          foto: p.mitFoto === true,
          zitat: p.mitZitat === true,
        }),
        source,
        evidenceUrl: candidate.sourceUrl ?? evidenceUrl ?? null,
        evidence: null,
      });
    }
    const obsIds = await persistObservations(prisma, { runId, observations: obs });
    await stampObservations(contactPool, obsIds, tenantId && tenantId !== "pilot" ? tenantId : null, actorId).catch((err: unknown) =>
      log.warn({ err: err instanceof Error ? err.message : String(err) }, "observation stamp failed"),
    );
    await reconcilePerson(prisma, {
      runId,
      personId: up.personId,
    });
    await reconcilePersonAndProjectEmployment(prisma, {
      runId,
      personId: up.personId,
      companyId,
      source,
      evidenceUrl: evidenceUrl ?? undefined,
    });
    await emitEmployerChangeSignal(prisma, {
      runId,
      personId: up.personId,
      source,
      evidenceUrl: evidenceUrl ?? undefined,
    });
    personsTouched += 1;
  }

  // ---- 2b. Lokale Profil-Pruefung (oeffentliche LinkedIn-Profile) ----------
  for (const p of result.profilPruefungen ?? []) {
    try {
      const am = new Date(data.computedAt ?? Date.now());
      const quelle = p.quelle ?? source;
      if (p.ergebnis === "bestaetigt" && p.fullName) {
        // Wie ein Website-Fund: Identitaet, Beobachtungen, Reconcile, Beschaeftigung.
        const r = await applySingleEmployeeCandidate({
          companyId,
          candidate: { fullName: p.fullName, title: p.titel, linkedinUrl: p.linkedinUrl, sourceUrl: p.evidenceUrl ?? p.linkedinUrl },
          source: quelle,
          evidenceUrl: p.evidenceUrl ?? p.linkedinUrl,
          runId,
        });
        await pruefungVermerken(prisma, { runId, personId: r.personId, companyId, p, am });
        personsTouched += 1;
        continue;
      }
      const person = await findePerson(prisma, companyId, p);
      if (!person) {
        log.info({ runId, companyId, url: p.linkedinUrl, ergebnis: p.ergebnis }, "profil-pruefung: Person nicht zugeordnet — uebersprungen");
        continue;
      }
      if (p.ergebnis === "gewechselt") {
        // Abgang oder zusaetzliche Rolle? Fuehrt die Website der Firma die Person noch, ist
        // der Wechsel unklar: nichts deaktivieren, nichts melden, beim naechsten Lauf erneut.
        // Und wer die Firma laut Handelsregister leitet, geht nie durch ein LinkedIn-Profil (PM-2027-0135).
        const imRegister = !(await darfBeendetWerden(companyId, person.fullName));
        const gegenbeleg = imRegister ? null : await websiteGegenbeleg(prisma, { personId: person.id, companyId, am });
        if (imRegister || gegenbeleg) {
          log.info({ runId, companyId, personId: person.id, nach: p.arbeitgeber, imRegister, websiteGesehenAm: gegenbeleg?.toISOString() ?? null }, "profil-pruefung: Wechsel unklar (Register oder Website fuehrt die Person noch) — nicht verbucht");
          await pruefungVermerken(prisma, { runId, personId: person.id, companyId, p: { ...p, ergebnis: "unklar" }, am });
          personsTouched += 1;
          continue;
        }
        await wechselVerbuchen(prisma, log, { runId, personId: person.id, companyId, companyName: bekannterFirmenname ?? null, p, am });
      }
      await pruefungVermerken(prisma, { runId, personId: person.id, companyId, p, am });
      personsTouched += 1;
    } catch (err) {
      log.warn({ runId, companyId, url: p.linkedinUrl, err: err instanceof Error ? err.message : String(err) }, "profil-pruefung fehlgeschlagen");
    }
  }

  if ((result.profilPruefungen ?? []).length > 0) {
    await contactPool
      .query(
        `UPDATE "Observation" SET "actorId" = COALESCE("actorId", $2), "tenantId" = COALESCE("tenantId", $3)
          WHERE "runId" = $1 AND field IN ('linkedin:pruefung', 'linkedin:arbeitgeber')`,
        [runId, actorId, tenantId && tenantId !== "pilot" ? tenantId : null],
      )
      .catch((err: unknown) => log.warn({ err: err instanceof Error ? err.message : String(err) }, "profil-pruefung: Stempel fehlgeschlagen"));
  }

  // ---- 3. Optional TTL cleanup (last event in chain) -----------------------
  if (typeof result.cleanupTtlMs === "number" && result.cleanupTtlMs > 0) {
    await cleanupEmploymentsByTTL(prisma, {
      runId,
      ttlMs: result.cleanupTtlMs,
      companyId,
      emitSignals: true,
    });
    // Firmen-Kontaktdaten altern jetzt ebenfalls: Nummern/Mails, die
    // seit Ablauf der TTL auf keiner gecrawlten Seite mehr auftauchen,
    // gehen auf INACTIVE (+ REMOVED-Signal). Vorher lag der Helper
    // ungenutzt im Gateway — veraltete Kontakte blieben ewig ACTIVE.
    for (const field of ["phone", "email"]) {
      await emitRemovalsByTTL(prisma, {
        entityType: EntityType.COMPANY,
        entityId: companyId,
        companyId,
        field,
        ttlMs: result.cleanupTtlMs,
        runId,
        source,
      });
    }
  }

  log.info(
    {
      runId,
      tenantId,
      companyId,
      source,
      observationsCreated,
      personsTouched,
      ttlCleanup: result.cleanupTtlMs ?? null,
    },
    "company-contact persist ✓",
  );
}


/**
 * v0.1.476 — Einzel-Kandidat durchs volle Sanitierungs-Nadeloehr
 * (WL0-Konsequenz 3: gezielter LinkedIn-URL-Nachschlag aus dem
 * Desktop). Spiegelt exakt die Schritte des Producer-Persist-Pfads
 * oben — Identitaet, Observations, Reconcile, Employment-Projektion —
 * fuer genau EINEN Kandidaten. Persist-Logik bleibt damit
 * ausschliesslich hier im Gateway (Architektur-Invariante).
 */
export async function applySingleEmployeeCandidate(args: {
  companyId: string;
  candidate: EmployeeCandidate;
  source: string;
  evidenceUrl?: string | null;
  runId: string;
  /** Wer erhoben hat (C1). Fehlt es, bleibt die Beobachtung ohne Herkunftsstempel. */
  herkunft?: { tenantId: string | null; actorId: string | null };
}): Promise<{ personId: string; created: boolean }> {
  const prisma = getContactPrismaClient();
  const candidate: EmployeeCandidate = {
    ...args.candidate,
    fullName: sanitizePersonName(args.candidate.fullName),
    title: sanitizeRole(args.candidate.title) ?? undefined,
    source: args.source,
    sourceUrl: args.candidate.sourceUrl ?? args.evidenceUrl ?? undefined,
  };
  if (!candidate.fullName) throw new Error("leerer Personenname");
  // 2026-10-31 (Feedback Patrick): Die Lead-Uebernahme legt die Person an, BEVOR der
  // Kontakt-Producer die Firma je gesehen hat. Ohne Firmenzeile scheitert die
  // Employment-Projektion am Fremdschluessel (500 "Kontakt nicht angelegt"; in Prod
  // 9 von 10 uebernommenen Leads ohne Person). Gleiche Vorkehrung wie im Producer-Pfad.
  await prisma.company.upsert({
    where: { id: args.companyId },
    update: {},
    create: { id: args.companyId },
  });
  const up = await upsertPersonByIdentity(prisma, {
    companyId: args.companyId,
    candidate,
  });
  const obs = buildPersonObservations({
    personId: up.personId,
    identityKey: up.identityKey,
    companyId: args.companyId,
    candidate,
    source: args.source,
    evidenceUrl: args.evidenceUrl ?? undefined,
  });
  const obsIds = await persistObservations(prisma, { runId: args.runId, observations: obs });
  if (args.herkunft) {
    await stampObservations(getProducerPool("company-contact"), obsIds, args.herkunft.tenantId, args.herkunft.actorId).catch(() => undefined);
  }
  await reconcilePerson(prisma, { runId: args.runId, personId: up.personId });
  await reconcilePersonAndProjectEmployment(prisma, {
    runId: args.runId,
    personId: up.personId,
    companyId: args.companyId,
    source: args.source,
    evidenceUrl: args.evidenceUrl ?? undefined,
  });
  return { personId: up.personId, created: up.created };
}
