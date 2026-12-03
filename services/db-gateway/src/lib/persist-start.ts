// Start des Persist-Bus mit Wiederholung (eigene Datei, damit die Logik ohne Netz und ohne die
// Abhaengigkeiten des Persist-Bus pruefbar ist: scripts/test-persist-start.mjs).
// Der Logger wird erst beim Aufruf geladen (er prueft die Umgebung), der Test bringt einen eigenen mit.

/** Wie WATCHDOG_EXIT_MS im Persist-Bus: so lange darf der Start dauern. */
const START_FRIST_MS = 5 * 60_000;

export interface StartOptionen {
  verbinden: () => Promise<void>;
  vollstaendig: () => boolean;
  /** Pausen zwischen den Versuchen; die letzte gilt fuer alle weiteren. */
  pausenMs: number[];
  /** Nach dieser Zeit ohne Erfolg endet der Prozess. */
  fristMs: number;
  warte: (ms: number) => Promise<void>;
  jetzt: () => number;
  melden: (text: string) => Promise<unknown>;
  ende: () => void;
  log: { warn: (o: object, m: string) => void; error: (o: object, m: string) => void; fatal: (o: object, m: string) => void };
}

/** Verbindungsaufbau mit Wiederholung; ohne Netz pruefbar (scripts/test-persist-start.mjs). */
export async function busStarten(a: Partial<StartOptionen> & Pick<StartOptionen, "verbinden" | "vollstaendig">): Promise<"verbunden" | "aufgegeben"> {
  const pausen = a.pausenMs ?? [5_000, 15_000, 30_000, 60_000];
  const frist = a.fristMs ?? START_FRIST_MS;
  const warte = a.warte ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const jetzt = a.jetzt ?? (() => Date.now());
  const melden = a.melden ?? (async (text: string) => (await import("./problem-meldungen")).betreiberBenachrichtigen(text));
  const ende = a.ende ?? (() => setTimeout(() => process.exit(1), 500));
  const logger = a.log ?? (await import("./logger")).logger;
  const beginn = jetzt();
  for (let versuch = 0; ; versuch++) {
    let fehler = "nicht alle Bindungen verbunden";
    try {
      await a.verbinden();
      if (a.vollstaendig()) {
        if (versuch > 0) {
          logger.warn({ versuch: versuch + 1 }, "persist-bus: nach Wiederholung verbunden");
          await melden(`AVA-Gateway: Speichern der Producer-Ergebnisse läuft wieder (nach ${versuch + 1} Versuchen).`).catch(() => undefined);
        }
        return "verbunden";
      }
    } catch (err) {
      fehler = err instanceof Error ? err.message : String(err);
    }
    logger.error({ versuch: versuch + 1, err: fehler }, "persist-bus: Start fehlgeschlagen, neuer Versuch folgt");
    if (versuch === 0) await melden(`AVA-Gateway: Der Speicher-Bus verbindet sich nicht (${fehler.slice(0, 200)}). Ich versuche es weiter; Producer-Ergebnisse bleiben solange in der Warteschlange.`).catch(() => undefined);
    if (jetzt() - beginn >= frist) {
      logger.fatal({ versuche: versuch + 1, err: fehler }, "persist-bus: Start in der Frist nicht gelungen, Prozess endet fuer einen sauberen Neustart");
      await melden(`AVA-Gateway: Speicher-Bus nach ${versuch + 1} Versuchen nicht verbunden, das Gateway startet neu. Bitte /health/persist prüfen.`).catch(() => undefined);
      ende();
      return "aufgegeben";
    }
    await warte(pausen[Math.min(versuch, pausen.length - 1)]!);
  }
}
