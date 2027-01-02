/** So gibt der Chat eine lokale Datei an den Nutzer: Link mit dem Schema avafile. */
export function dateiLink(beschriftung: string, pfad: string): string {
  const text = beschriftung.replace(/[[\]]/g, "");
  return /[\s()<>]/.test(pfad) ? `[${text}](<avafile:${pfad}>)` : `[${text}](avafile:${pfad})`;
}
