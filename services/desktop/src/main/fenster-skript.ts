// Skripte in versteckten Fenstern ausfuehren, mit Zeitgrenze.
//
// Electron wartet mit executeJavaScript ohne Grenze: Leitet die Seite gerade auf eine Adresse weiter, die
// nie fertig laedt, oder rechnet ihr eigenes Skript endlos, kommt keine Antwort und auch kein Fehler. Eine
// einzige solche Website haelt dann alles auf, was Seiten nacheinander liest (nachgestellt 2026-12-25).

/** Nur was hier gebraucht wird; das echte BrowserWindow passt darauf. */
type Fenster = { webContents: { executeJavaScript(js: string, geste?: boolean): Promise<unknown> } };

export async function fensterSkript<T>(win: Fenster, js: string, o: { geste?: boolean; ms?: number } = {}): Promise<T> {
  let uhr: ReturnType<typeof setTimeout> | undefined;
  try {
    return (await Promise.race([
      win.webContents.executeJavaScript(js, o.geste ?? false),
      new Promise((_, ab) => { uhr = setTimeout(() => ab(new Error("Seite antwortet nicht")), o.ms ?? 10_000); }),
    ])) as T;
  } finally {
    clearTimeout(uhr);
  }
}
