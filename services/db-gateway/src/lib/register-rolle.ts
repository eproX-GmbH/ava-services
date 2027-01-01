// Rolle der Registerpersonen: die EINE Stelle, an der aus dem Klartext der Rolle eine grobe
// Klasse wird (docs/PLAN_KONTAKTSTRECKE.md KS3).
//
// Der strukturierte Registerinhalt nennt je Beteiligung die Rolle als Code der XJustiz-
// Codeliste gds.rollenbezeichnung; der Klartext steht als Kommentar daneben ("Geschäftsführer(in)",
// "Vorstand", "Prokurist(in)"). Die Leser (structured-content-Producer, Paket register-delta)
// liefern Klartext und Code, gespeichert wird beides an ManagingDirector ("rolle", "rollenCode").
// Die Klasse wird nicht gespeichert, sondern beim Lesen hier abgeleitet, und zwar nur aus dem
// Klartext: Es gibt bewusst keine Codeliste aus dem Gedaechtnis.
//
// Die Klassen sind dieselben wie das Amt des chronologischen Abdrucks (Spalte Vertretung,
// Prokura, sonstige; im Producer `CdAmt`), damit sich beide vergleichen lassen.

export const ROLLEN_ARTEN = ["organ", "prokura", "sonstige"] as const;
export type RollenArt = (typeof ROLLEN_ARTEN)[number];

export function istRollenArt(v: unknown): v is RollenArt {
  return typeof v === "string" && (ROLLEN_ARTEN as readonly string[]).includes(v);
}

/** Kleinschreibung ohne Umlaute und Akzente ("Geschäftsführer(in)" → "geschaftsfuhrer(in)"). */
function falten(s: string): string {
  return s
    .toLowerCase()
    .replace(/ae/g, "a")
    .replace(/oe/g, "o")
    .replace(/ue/g, "u")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/ß/g, "ss");
}

/** Vertretungsorgan: Geschaeftsfuehrer, Vorstand, Inhaber, persoenlich haftende Gesellschafter, Liquidator/Abwickler, geschaeftsfuehrende Direktoren. */
const ORGAN_RE = /geschaftsfuhr|vorstand|\binhaber|personlich haftend|liquidator|abwickler/;
const PROKURA_RE = /prokurist/;

/**
 * Grobe Klasse einer Rolle aus ihrem Klartext:
 *   organ     Geschaeftsfuehrer(in), Vorstand, Inhaber(in), persoenlich haftende(r)
 *             Gesellschafter(in), Liquidator(in)/Abwickler(in), geschaeftsfuehrende Direktoren
 *   prokura   Prokurist(in)
 *   sonstige  jede andere genannte Rolle
 *   null      keine Rolle genannt
 * Mehrere Rollen ("Prokurist(in); Geschäftsführer(in)") zaehlen als die staerkste: organ vor
 * prokura vor sonstige.
 */
export function rollenArtAus(rolle: string | null | undefined): RollenArt | null {
  const teile = (rolle ?? "")
    .split(";")
    .map((t) => falten(t).replace(/\s+/g, " ").trim())
    .filter(Boolean);
  if (teile.length === 0) return null;
  if (teile.some((t) => ORGAN_RE.test(t))) return "organ";
  if (teile.some((t) => PROKURA_RE.test(t))) return "prokura";
  return "sonstige";
}

/** Register, deren Leser nur die Leitung uebernehmen (UK: Directors) und keine Rolle mitschreiben. */
const NUR_LEITUNG_RE = /^(UK|AT|CH|NO|FI)_/;

/**
 * Rollenart einer Registerperson: die Rolle laut Registerinhalt, ersatzweise ihr Amt laut
 * chronologischem Abdruck. null heisst "nicht bekannt" und bleibt es bei jedem Leser: Das deutsche
 * Registerblatt fuehrt auch Prokuristen, eine fehlende Rolle ist also kein Geschaeftsfuehrer
 * (PM-2027-0132, PM-2027-0133: ein Prokurist stand so als Geschaeftsfuehrung im Geflecht).
 */
export function rollenArtPerson(p: { rolle?: string | null; bestelltAmt?: unknown }, companyId: string): RollenArt | null {
  return rollenArtAus(p.rolle) ?? (istRollenArt(p.bestelltAmt) ? p.bestelltAmt : NUR_LEITUNG_RE.test(companyId) ? "organ" : null);
}

/**
 * Zwei Rollenangaben derselben Person verbinden (sie steht im Auszug in zwei Beteiligungen,
 * etwa als Prokuristin und als Geschaeftsfuehrerin): Klartexte mit "; ", ohne Doppelte.
 */
export function rollenVerbinden(a: string | null | undefined, b: string | null | undefined): string | null {
  const teile: string[] = [];
  for (const t of `${a ?? ""};${b ?? ""}`.split(";").map((x) => x.replace(/\s+/g, " ").trim())) {
    if (t && !teile.some((x) => x.toLowerCase() === t.toLowerCase())) teile.push(t);
  }
  return teile.length ? teile.join("; ").slice(0, 200) : null;
}

/** Rolle aus einem Ereignis: getrimmt und gekappt; leer oder kein Text → null. */
export function rolleBereinigt(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const t = v.replace(/\s+/g, " ").trim();
  return t ? t.slice(0, 200) : null;
}

/** Rollen-Code aus einem Ereignis: nur Ziffern (bis sechs), sonst null. */
export function rollenCodeBereinigt(v: unknown): string | null {
  if (typeof v !== "string" && typeof v !== "number") return null;
  const t = String(v).trim();
  return /^\d{1,6}$/.test(t) ? t : null;
}

/** Ein Datum des einen Amts darf nicht als Datum des anderen gelten: Organ gegen Prokura. */
export function amtWiderspricht(rollenArt: RollenArt | null | undefined, amt: RollenArt | null | undefined): boolean {
  return (rollenArt === "organ" && amt === "prokura") || (rollenArt === "prokura" && amt === "organ");
}
