// Echtlauf der Telegram-Sprachantwort gegen OpenAI (kostet wenige Cent).
// Liest OPENAI_API_KEY aus der Umgebung, laesst drei Probetexte ueber die
// Realtime API vorlesen, prueft den Wortlaut und legt je Text eine OGG-Datei
// ab (ffmpeg auf dem PATH noetig). Aufruf in services/desktop:
//   OPENAI_API_KEY=… node scripts/probe-sprachantwort.mjs [Zielordner]
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
const here = dirname(fileURLToPath(import.meta.url));
const r = spawnSync(process.execPath, ["--import", "tsx", join(here, "_probe-sprachantwort.inner.mjs"), ...process.argv.slice(2)], { stdio: "inherit", cwd: join(here, "..") });
process.exit(r.status ?? 1);
