// Side-effect-only: Einzelinstanz-Sperre. Muss das ERSTE Modul sein, das
// main/index.ts importiert — vor file-logger-init und account-space-init,
// also bevor irgendetwas den Datenordner oder die Logdatei anfasst.
//
// Befund 2026-12-04: Am 2026-11-27 liefen mehrfach zwei AVA-Prozesse
// gleichzeitig auf demselben Datenordner (Dev-Build neben der installierten
// App, zwei Kandidaten nebeneinander). Die eingebetteten Datenbanken sind
// Ein-Schreiber; der zweite Prozess zerschrieb Audit- und Verbrauchsspeicher
// ("could not locate a valid checkpoint record"), beide blieben eine Woche
// unbemerkt defekt. Dazu teilen sich zwei Prozesse Producer-Ports und den
// Telegram-Empfang.
//
// Electron haengt die Sperre an den Datenordner (userData). Der ist hier noch
// der gemeinsame Basisordner und fuer installierte App und Dev-Build
// derselbe; erst account-space-init stellt auf den Konto-Ordner um. Die
// Sperre gilt damit ueber alle Konten und ueber beide Startarten.
//
// Die zweite Instanz beendet sich sofort und hart (process.exit): app.exit()
// liefe erst nach diesem Modul-Durchlauf, die folgenden Importe wuerden dann
// noch Log und Datenordner anfassen. Die erste Instanz bekommt das Ereignis
// `second-instance` und holt ihr Fenster nach vorn (main/index.ts); Windows
// und Linux reichen darueber auch ava://-Links weiter (main/billing.ts).
//
// Abgestuerzte oder vom Watchdog beendete Vorgaenger blockieren nicht: Die
// Sperre gehoert einem Prozess, und Electron uebernimmt sie, wenn der nicht
// mehr lebt. Neustarts laufen ueber app.relaunch() und warten auf das Ende
// des alten Prozesses.
import { app } from "electron";
import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";

if (!app.requestSingleInstanceLock()) {
  try {
    // Der Datei-Logger laeuft noch nicht (und soll es hier auch nicht): eine
    // Zeile von Hand in dieselbe Datei, damit der abgewiesene Start auffindbar ist.
    const ordner = app.getPath("logs");
    mkdirSync(ordner, { recursive: true });
    appendFileSync(join(ordner, "ava-main.log"), `${new Date().toISOString()} WARN  [start] AVA läuft bereits (pid=${process.pid} v${app.getVersion()} abgewiesen) → beende mich sofort\n`);
  } catch {
    /* nur Komfort */
  }
  process.exit(0);
}
