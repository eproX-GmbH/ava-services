#!/usr/bin/env node
// Seiten von „Meine Firmen“ (src/lib/meine-firmen-seite.ts): geloeschte und ruhende Firmen
// werden vor dem Blaettern abgezogen (B31, PM-2026-0072).
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
const here = dirname(fileURLToPath(import.meta.url));
const r = spawnSync(process.execPath, ["--import", "tsx", join(here, "_test-meine-firmen.inner.mjs")], { stdio: "inherit", cwd: join(here, "..") });
process.exit(r.status ?? 1);
