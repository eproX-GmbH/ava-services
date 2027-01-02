// Öffnet die eingebetteten Datenbanken mit kleinem Seitenpuffer. Der PGlite-Standard (128 MB)
// wird beim Start vollständig belegt und bleibt je Datenbank dauerhaft im Speicher; bei sechs
// Datenbanken war das rund 1 GB im Hauptprozess (gemessen 2027-01-02: vier Datenbanken 744 MB,
// mit 16 MB Puffer 277 MB, beim Öffnen und Schreiben nicht langsamer).

const SEITENPUFFER = "16MB";

type PGliteKlasse<T> = new (verzeichnis: string, optionen?: { startParams?: string[] }) => T;

export function oeffnePGlite<T>(PGlite: new (verzeichnis: string) => T, verzeichnis: string): T {
  const standard = (PGlite as unknown as { defaultStartParams?: string[] }).defaultStartParams;
  if (!standard) return new PGlite(verzeichnis);
  return new (PGlite as PGliteKlasse<T>)(verzeichnis, { startParams: [...standard, "-c", `shared_buffers=${SEITENPUFFER}`] });
}
