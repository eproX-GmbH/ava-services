#!/usr/bin/env node
// Prueft die Radar-Rangliste: erst alle offenen Kandidaten ordnen, dann kuerzen.
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
const here = dirname(fileURLToPath(import.meta.url));
const res = spawnSync(
  process.execPath,
  ["--import", "tsx", join(here, "_test-radar-rangliste.inner.mjs")],
  { stdio: "inherit", cwd: join(here, "..") },
);
process.exit(res.status ?? 1);
