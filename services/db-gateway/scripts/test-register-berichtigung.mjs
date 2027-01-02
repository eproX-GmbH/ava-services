import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
const here = dirname(fileURLToPath(import.meta.url));
const r = spawnSync(process.execPath, ["--import", "tsx", join(here, "_test-register-berichtigung.inner.mjs")], { stdio: "inherit", cwd: join(here, ".."), env: { ...process.env, TZ: "UTC" } });
process.exit(r.status ?? 1);
