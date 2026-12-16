// Ziele eines Stufen-Neustarts (POST /v1/transactions/:tid/entities/:cid/retry) und was aus
// dem Versand folgt. Ohne Datenbank und Netz, damit die Regeln pruefbar bleiben
// (scripts/test-retry-ziele.mjs).
//
// Grundsatz: Eine Stufe gilt erst als "laeuft", wenn ein Ausloeser gesendet wurde, den ein
// Dienst auch empfaengt.
//
// Befund 2026-12-16 (AFS Holding GmbH, eine Holding ohne Website): Der Neustart des
// Firmenprofils sendete zwei Ausloeser. Der eine haengt an der Website und scheitert ohne
// Website mit 404. Der andere (structuredContent.createCompanyProfile, Profil aus dem
// Unternehmensgegenstand) hat seit dem 2026-05-04 keinen Empfaenger mehr; der Profil-Dienst
// hoert nur noch auf den Website-Ausloeser. Weil der zweite Versand "gelang", setzte die Route
// die Stufe auf "laeuft". Nach 30 Minuten machte der Zeitwaechter daraus "fehlgeschlagen",
// der Heartbeat der App stiess sie beim naechsten Takt wieder an, und so weiter ohne Ende:
// Die Firma stand abwechselnd mit "Profil laeuft" und "Profil fehlt" im Bestand, ohne dass
// je ein Dienst einen Auftrag bekam.
//
// Deshalb: Das Firmenprofil hat nur noch den Website-Ausloeser. Gibt es keine Website, kann
// die Stufe (wie die Kontakte) nicht laufen; sie ist dann uebersprungen, nicht gescheitert
// und nicht in Arbeit. Das entspricht der Ableitung, die Pipeline-Ansicht, Firmenmatrix und
// Fortschritt fuer wartende Zeilen laengst treffen (Website ohne Ergebnis → uebersprungen).

import type { UpstreamName } from "./upstream";

/** Stufen, die sich einzeln neu starten lassen (wie RetryStage in routes/v1/schemas.ts). */
export type RetryStufe =
  | "structuredContent"
  | "companyPublication"
  | "website"
  | "companyProfile"
  | "companyContact"
  | "companyEmail"
  | "deepResearch"
  | "jobPostings";

// Jedes Ziel ist entweder
//   - kind="upstream": der Stammdatendienst sendet den Ausloeser (Register, Jahresabschluesse),
//   - kind="gateway": das Gateway sendet ihn selbst ueber lib/retry-publish.ts.
export type RetryTarget =
  | { kind: "upstream"; upstream: UpstreamName; stage: string }
  | {
      kind: "gateway";
      producer: "structured-content" | "website" | "company-email";
      stage: string;
    };

export const RETRY_DISPATCH: Record<RetryStufe, RetryTarget[]> = {
  // Master-data owns both downstream-of-master-data slices.
  structuredContent: [{ kind: "upstream", upstream: "masterData", stage: "structuredContent" }],
  companyPublication: [{ kind: "upstream", upstream: "masterData", stage: "companyPublication" }],
  // Structured-content drives website. Now gateway-side via retry-publish.
  website: [{ kind: "gateway", producer: "structured-content", stage: "website" }],
  // v0.1.243 — Stellenanzeigen + Ausschreibungen sind Sub-Pipelines des
  // Website-Producers, die im AMQP-Compute-Worker mit-laufen. Wir re-triggern
  // sie über denselben structured-content-Republish wie `website` — der
  // Producer macht intern alles in einem Schritt.
  deepResearch: [{ kind: "gateway", producer: "structured-content", stage: "website" }],
  jobPostings: [{ kind: "gateway", producer: "structured-content", stage: "website" }],
  // Das Firmenprofil entsteht aus der Website. Den zweiten Ausloeser aus dem
  // Unternehmensgegenstand empfaengt niemand mehr (siehe Kopf); er steht hier nicht mehr.
  companyProfile: [{ kind: "gateway", producer: "website", stage: "companyProfile" }],
  // company-contact is fed by website only.
  companyContact: [{ kind: "gateway", producer: "website", stage: "companyContact" }],
  // E-Mail-Stufe: Trigger des Contact-Producers direkt neu senden (der
  // Kontaktlauf selbst muss dafuer nicht wiederholt werden).
  companyEmail: [{ kind: "gateway", producer: "company-email", stage: "companyEmail" }],
};

// Stufe → Dienstname, wie er in EntityProgress.producer und im Fortschritts-Ereignis steht.
// Kommt eine Stufe dazu, muss auch SERVICE_TO_STAGE im Renderer der App sie kennen.
export const STAGE_TO_SERVICE: Record<RetryStufe, string> = {
  structuredContent: "structured-content",
  companyPublication: "company-publication",
  website: "website",
  companyProfile: "company-profile",
  companyContact: "company-contact",
  companyEmail: "company-email",
  // v0.1.243 — beide Stages laufen IM Website-Producer; das
  // ContentFreshness-Clear muss den Website-Producer-Slice
  // invalidieren, damit das tier-Gate beim nächsten Persist die
  // frischen Werte durchlässt.
  deepResearch: "website",
  jobPostings: "website",
};

/** Grund eines gescheiterten Versands: Fuer die Firma ist keine Website bekannt. */
export const GRUND_KEINE_WEBSITE = "keine_website";

/** Ergebnis je Ziel, soweit es fuer die Folgerung zaehlt. */
export interface RetryVersand {
  ok: boolean;
  status?: number;
  grund?: string;
}

export type RetryAusgang =
  /** Mindestens ein Ausloeser ist unterwegs: Die Stufe laeuft. */
  | { art: "angestossen" }
  /** Die Stufe braucht die Website, und es gibt keine: uebersprungen. */
  | { art: "ohne_website"; meldung: string }
  /** Kein Ausgangsdatensatz (alle Ziele 404): automatische Wiederholung beenden. */
  | { art: "aussichtslos"; hinweis: string }
  /** Netz oder Dienst gestoert: spaeter erneut. */
  | { art: "spaeter"; hinweis: string };

// Der Text steht als Begruendung an der uebersprungenen Stufe und geht an den Aufrufer.
const OHNE_WEBSITE: Partial<Record<RetryStufe, string>> = {
  companyProfile: "Für diese Firma ist keine Website bekannt. Das Firmenprofil entsteht aus der Website; der Schritt ist übersprungen.",
  companyContact: "Für diese Firma ist keine Website bekannt. Die Kontaktsuche beginnt auf der Website; der Schritt ist übersprungen.",
};

export function retryAusgang(stage: RetryStufe, versand: RetryVersand[]): RetryAusgang {
  if (versand.some((v) => v.ok)) return { art: "angestossen" };
  const alle404 = versand.length > 0 && versand.every((v) => v.status === 404);
  const meldung = OHNE_WEBSITE[stage];
  if (meldung && alle404 && versand.every((v) => v.grund === GRUND_KEINE_WEBSITE)) return { art: "ohne_website", meldung };
  if (alle404) return { art: "aussichtslos", hinweis: "Nicht angestoßen: Zu diesem Schritt liegt kein Ausgangsdatensatz vor." };
  return { art: "spaeter", hinweis: "Nicht angestoßen: Ein Dienst war gerade nicht erreichbar. Bitte später erneut versuchen." };
}
