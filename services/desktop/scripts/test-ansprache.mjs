#!/usr/bin/env node
// Prueft die Ansprache: Aufhaenger und Entwurfspruefung der Erstansprache (docs/PLAN_ERSTANSPRACHE.md),
// dazu die weiteren Entwurfsarten, den Verlauf und den Block ```kopiertext (docs/PLAN_KONTAKTSTRECKE.md).
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
const here = dirname(fileURLToPath(import.meta.url));
let status = 0;
for (const datei of ["_test-ansprache.inner.mjs", "_test-ansprache-arten.inner.mjs"]) {
  const res = spawnSync(process.execPath, ["--import", "tsx", join(here, datei)], { stdio: "inherit", cwd: join(here, "..") });
  if ((res.status ?? 1) !== 0) status = res.status ?? 1;
}
process.exit(status);
