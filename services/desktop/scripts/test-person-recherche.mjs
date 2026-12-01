#!/usr/bin/env node
// Gezielte Recherche nach einer Person (PM-2026-0061).
// Auswahl fuer die quadratische Flaeche (src/renderer/src/components/FirmenLogo.tsx).
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
const here = dirname(fileURLToPath(import.meta.url));
const res = spawnSync(process.execPath, ["--import", "tsx", join(here, "_test-person-recherche.inner.mjs")], { stdio: "inherit", cwd: join(here, "..") });
process.exit(res.status ?? 1);
