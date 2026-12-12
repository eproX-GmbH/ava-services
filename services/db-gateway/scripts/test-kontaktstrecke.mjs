import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
const here = dirname(fileURLToPath(import.meta.url));
let status = 0;
for (const f of ["_test-kontaktstrecke.inner.mjs", "_test-kontaktstrecke-kriterien.inner.mjs", "_test-kontaktstrecke-db.inner.mjs"]) {
  const r = spawnSync(process.execPath, ["--import", "tsx", join(here, f)], { stdio: "inherit", cwd: join(here, "..") });
  status = status || (r.status ?? 1);
}
process.exit(status);
