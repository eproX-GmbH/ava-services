#!/usr/bin/env node
// 2026-12-13 — Radar-/Workflow-Import ueber die zentrale Register-Zuordnung (decide.ts).
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
const here = dirname(fileURLToPath(import.meta.url));
const r = spawnSync(process.execPath, ["--import", "tsx", join(here, "_test-radar-zuordnung.inner.mjs")], { stdio: "inherit", cwd: join(here, "..") });
process.exit(r.status ?? 1);
