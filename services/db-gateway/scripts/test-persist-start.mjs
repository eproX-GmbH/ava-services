#!/usr/bin/env node
// Start des Persist-Bus mit Wiederholung (src/lib/persist-start.ts).
// Ohne Netz: Verbindung, Uhr und Meldungen sind nachgebaut.
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
const here = dirname(fileURLToPath(import.meta.url));
const r = spawnSync(process.execPath, ["--import", "tsx", join(here, "_test-persist-start.inner.mjs")], { stdio: "inherit", cwd: join(here, "..") });
process.exit(r.status ?? 1);
