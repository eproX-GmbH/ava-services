import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
const here = dirname(fileURLToPath(import.meta.url));
const r = spawnSync(process.execPath, ["--import", "tsx", join(here, "_test-gesellschafterliste.inner.mjs")], { stdio: "inherit", /* Serverzeit: Zeitspalten ohne Zone */ env: { ...process.env, TZ: "UTC" }, cwd: join(here, "..") });
process.exit(r.status ?? 1);
