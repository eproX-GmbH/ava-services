// Eine Website-Adresse ist vollstaendig oder keine (PM-2026-0123, 2027-01-01).
//
// Radar, LinkedIn-Leads und die Web-App legen Firmen ohne Registereintrag mit der nackten Domain
// an ("bk-cad.de"). Die stand so als Website im Bestand und ging so an die Dienste; die
// Kontaktsuche brach daran mit "Invalid URL" ab. Ergaenzt wird beim Schreiben und beim Lesen:
// Damit stimmen auch die schon angelegten Firmen, ohne dass jemand Daten nachzieht.

/** "firma.de" → "https://firma.de"; eine volle Adresse bleibt, wie sie ist; null bei Unsinn. */
export function vollstaendigeAdresse(roh: string | null | undefined): string | null {
  const t = (roh ?? "").trim();
  if (!t) return null;
  const adresse = /^[a-z][a-z0-9+.-]*:\/\//i.test(t) ? t : `https://${t.replace(/^\/+/, "")}`;
  try {
    const u = new URL(adresse);
    // Mit Zugangsteil ("mailto:info@firma.de" wuerde sonst zu einer Adresse) ist es keine Website.
    return /^https?:$/.test(u.protocol) && !u.username && /^[^.]+(\.[^.]+)+$/.test(u.hostname) ? adresse : null;
  } catch {
    return null;
  }
}
