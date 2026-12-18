// Waechter fuer die lokalen Producer-Prozesse (Befund 2026-12-18).
//
// Ein Producer (company-publication) der installierten AVA lief zwei Tage verwaist weiter, nachdem
// die App beendet war: Elternprozess weg, keine Netzverbindung, 99 % einer CPU, SIGTERM wirkungslos.
// Ursache im Producer: Jeder Producer haelt sich mit `process.on("uncaughtException", ...)` am Leben
// und schreibt den Fehler nach stderr. Ist die App weg, ist die Ausgabe eine geschlossene Pipe; jedes
// Schreiben wirft EPIPE, das als nicht gefangener Fehler wieder beim Handler landet, der wieder
// schreibt. Eine Endlosschleife ueber setImmediate (Stapelprobe: CheckImmediate →
// TriggerUncaughtException).
//
// Die App laedt deshalb vor jedem Producer diese kleine Datei (`--require`), gleich welcher
// Producer, ohne die Producer selbst zu aendern:
//   - Fehler auf stdout/stderr (EPIPE, zerstoerter Strom) beenden den Prozess, statt als Ausnahme
//     zu kreisen.
//   - Alle zwei Sekunden: Lebt der Prozess noch, der ihn gestartet hat? Wenn nicht, endet er. Offene
//     Nachrichten im Bus bestaetigt er dann nicht; der Broker stellt sie dem naechsten Producer zu.
//
// Die Datei wird zur Laufzeit ins Temp-Verzeichnis geschrieben (Name mit Inhalts-Pruefsumme), damit
// sie in der verpackten App, im Entwicklungsstand und im Server-Image gleich vorhanden ist.

import { createHash } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Pruefabstand fuer den Elternprozess. */
export const WAECHTER_TAKT_MS = 2000;

export const PRODUCER_WAECHTER_QUELLE = `"use strict";
// AVA: Producer endet mit der App (siehe services/desktop/src/main/producer-waechter.ts).
(() => {
  const eltern = process.ppid;
  let fertig = false;
  const ende = () => {
    if (fertig) return;
    fertig = true;
    process.exit(0);
  };
  const rohrZu = (e) => !!e && (e.code === "EPIPE" || e.code === "ERR_STREAM_DESTROYED" || e.code === "ERR_STREAM_WRITE_AFTER_END");
  for (const s of [process.stdout, process.stderr]) {
    try {
      s.on("error", (e) => {
        if (rohrZu(e)) ende();
      });
    } catch {
      /* Strom fehlt */
    }
  }
  const pruefen = () => {
    if (process.ppid !== eltern) return ende();
    try {
      process.kill(eltern, 0);
    } catch (e) {
      if (e && e.code === "ESRCH") ende();
    }
  };
  const t = setInterval(pruefen, ${WAECHTER_TAKT_MS});
  if (t.unref) t.unref();
})();
`;

/**
 * Pfad der Waechter-Datei; schreibt sie, wenn sie fehlt. null, wenn das Temp-Verzeichnis nicht
 * beschreibbar ist (dann startet der Producer ohne Waechter, wie bisher).
 */
export function producerWaechterDatei(verzeichnis: string = tmpdir()): string | null {
  try {
    const summe = createHash("sha1").update(PRODUCER_WAECHTER_QUELLE).digest("hex").slice(0, 12);
    const pfad = join(verzeichnis, `ava-producer-waechter-${summe}.cjs`);
    if (!existsSync(pfad)) writeFileSync(pfad, PRODUCER_WAECHTER_QUELLE, "utf8");
    return pfad;
  } catch {
    return null;
  }
}
