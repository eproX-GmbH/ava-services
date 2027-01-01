// Position einer Registerperson fuer das CRM (PM-2027-0132): Bis 2027-01-01 wurde jede Person des
// Registerblatts als "Geschäftsführer" uebertragen, auch wer dort nur Prokura hat.

export interface RegisterRolle {
  /** Rolle laut Register im Klartext („Geschäftsführer(in)“, „Prokurist(in)“); null = nicht gelesen. */
  rolle?: string | null;
  rollenArt?: "organ" | "prokura" | "sonstige" | null;
}

/** „Persönlich haftende(r) Gesellschafter(in)“ → „Persönlich haftender Gesellschafter“. */
const ohneKlammern = (t: string): string => t.replace(/haftende\(r\)/gi, "haftender").replace(/\((in|r|e|n)\)/gi, "").replace(/\s+/g, " ").trim();

/**
 * Titel laut Register. null, wenn die Rolle nicht bekannt ist: Dann bleibt die Position im CRM
 * leer, statt geraten zu werden. Kennt AVA nur das Amt (aus dem chronologischen Abdruck), sagt die
 * Rechtsform, wie das Organ heisst; sonst bleibt auch das offen.
 */
export function registerTitel(p: RegisterRolle, rechtsform?: string | null): string | null {
  const teile = [...new Set((p.rolle ?? "").split(";").map(ohneKlammern).filter(Boolean))];
  if (teile.length > 0) return teile.join(", ");
  if (p.rollenArt === "prokura") return "Prokurist";
  if (p.rollenArt !== "organ") return null;
  const r = rechtsform ?? "";
  if (/aktiengesellschaft|\b(ag|se)\b/i.test(r)) return "Vorstand";
  return /beschr(ä|ae|a)nkter haftung|haftungsbeschr|\b(gmbh|ug|limited|ltd)\b/i.test(r) ? "Geschäftsführer" : null;
}
