#!/usr/bin/env node
// S1 — Standalone smoke test for the skills loader.
//
// AVA does not yet have a unit-test runner. This script invokes Node
// with the `tsx` ESM loader (hoisted from the workspace root) so we
// can import the TypeScript source directly without a build step.
// Asserts the six fixture skills behave as expected:
//   - 2 valid skills loaded with correct fields + hash
//   - 4 skills skipped with German error logs (missing-scope,
//     bad-scope, invalid YAML, gated-needs-hubspot)

import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { createRequire } from "node:module";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const inner = join(here, "_test-workflows.inner.mjs");
const require = createRequire(import.meta.url);
// `--import tsx` resolves the workspace-hoisted tsx CLI shim and
// registers its ESM loader; works whether tsx is hoisted to the
// repo root or installed directly under services/desktop.
try {
  require.resolve("tsx");
} catch (err) {
  console.error(
    "[test:workflows] 'tsx' nicht auflösbar — bitte `pnpm install` im Repo-Root ausführen",
  );
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
}

const res = spawnSync(
  process.execPath,
  ["--import", "tsx", inner],
  { stdio: "inherit", cwd: root },
);
if ((res.status ?? 1) !== 0) process.exit(res.status ?? 1);

// v0.1.601 — End-to-End-Test der Engine mit Stub-Tools.
// Ergebnisfelder aus den Typen: veraltet heisst, AVA kennt neue Felder beim Bauen nicht.
const felder = spawnSync(process.execPath, [join(here, "generate-ergebnisfelder.mjs"), "--check"], { stdio: "inherit", cwd: root });
if ((felder.status ?? 1) !== 0) process.exit(felder.status ?? 1);
const angaben = spawnSync(process.execPath, ["--import", "tsx", join(here, "_test-workflows-felder.inner.mjs")], { stdio: "inherit", cwd: root });
if ((angaben.status ?? 1) !== 0) process.exit(angaben.status ?? 1);

const engine = spawnSync(
  process.execPath,
  ["--import", "tsx", join(here, "_test-workflows-engine.inner.mjs")],
  { stdio: "inherit", cwd: root },
);
if ((engine.status ?? 1) !== 0) process.exit(engine.status ?? 1);

// Neue Firmen am Ende aufraeumen und die Rueckschau ueber Laeufe (PM-2026-0093/0097).
const aufraeumen = spawnSync(
  process.execPath,
  ["--import", "tsx", join(here, "_test-workflows-aufraeumen.inner.mjs")],
  { stdio: "inherit", cwd: root },
);
if ((aufraeumen.status ?? 1) !== 0) process.exit(aufraeumen.status ?? 1);

// Weitergeben als JSON-Datei: Export, Pruefung fremder Dateien, Import.
const datei = spawnSync(process.execPath, ["--import", "tsx", join(here, "_test-workflow-datei.inner.mjs")], { stdio: "inherit", cwd: root });
process.exit(datei.status ?? 1);
