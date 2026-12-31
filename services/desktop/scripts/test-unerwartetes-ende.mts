// AVA ist weg, ohne dass jemand sie beendet hat (PM-2026-0119): Der Waechter startet sie neu, aber nur
// dann. Dazu die Aufzeichnung der Sitzungen und die Kurzfassung der Absturzberichte.
//
// Der Waechter laeuft hier wirklich, als eigener Prozess mit einem Schein-Hauptprozess. `open`, `ps`
// und `ioreg` sind Attrappen in einem eigenen Ordner: Es wird nichts gestartet und nichts beendet.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as S0 from "../src/main/sitzungen";

// Das Paket uebersetzt nach CommonJS, je nach Node liegen die Exporte am Standard-Export.
const { absturzberichte, letzteSitzung, sitzungenLesen, sitzungNotieren } = ((S0 as unknown as { default?: typeof S0 }).default ?? S0) as typeof S0;

const basis = mkdtempSync(join(tmpdir(), "ava-waechter-"));
const quelle = readFileSync("src/main/watchdog.ts", "utf8");
const m = /WATCHDOG_SOURCE = String\.raw`([\s\S]*?)\n`;/.exec(quelle);
assert.ok(m, "Programmtext des Waechters gefunden");
const programm = join(basis, "waechter.cjs");
writeFileSync(programm, m[1]!);

const schlaf = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function lauf(name: string, o: { marke?: string; bericht?: boolean; idleMs?: number; neustarts?: number[]; update?: boolean; schonWieder?: boolean }): Promise<{ gestartet: boolean; log: string }> {
  const ordner = join(basis, name);
  const bin = join(ordner, "bin");
  const berichte = join(ordner, "berichte");
  mkdirSync(bin, { recursive: true });
  mkdirSync(berichte, { recursive: true });
  const attrappe = (datei: string, text: string) => {
    writeFileSync(join(bin, datei), `#!/bin/sh\n${text}\n`);
    chmodSync(join(bin, datei), 0o755);
  };
  attrappe("open", `echo "$@" > "${ordner}/open.txt"`);
  attrappe("ps", "exit 0");
  attrappe("ioreg", `echo '      "HIDIdleTime" = ${Math.round((o.idleMs ?? 3_600_000) * 1e6)}'`);
  const haupt = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  const hb = join(ordner, "hb.txt");
  const schreibe = (pid: number | undefined, marke = "") => writeFileSync(hb, `${new Date().toISOString()} pid=${pid} v0.1.1031${marke}\n`);
  schreibe(haupt.pid);
  if (o.neustarts) writeFileSync(join(ordner, "neustarts.json"), JSON.stringify(o.neustarts));
  const waechter = spawn(process.execPath, [programm], {
    stdio: "ignore",
    env: {
      PATH: `${bin}:/usr/bin:/bin`,
      AVA_WD_HEARTBEAT: hb, AVA_WD_MAIN_PID: String(haupt.pid), AVA_WD_APP_PATH: "/Applications/AVA.app", AVA_WD_LOG: join(ordner, "log.txt"),
      AVA_WD_UPDATING_FLAG: join(ordner, "update.flag"), AVA_WD_NEUSTARTS: join(ordner, "neustarts.json"), AVA_WD_BERICHTE: berichte,
      AVA_WD_TICK_MS: "150", AVA_WD_NEUSTART_MS: "400",
    },
  });
  const ende = new Promise<void>((r) => waechter.on("exit", () => r()));
  await schlaf(500);
  schreibe(haupt.pid, o.marke);
  haupt.kill("SIGKILL");
  await schlaf(250);
  if (o.bericht) writeFileSync(join(berichte, "AVA-2026-12-31-031500.ips"), "{}\n{}");
  if (o.update) writeFileSync(join(ordner, "update.flag"), "{}");
  if (o.schonWieder) schreibe(999_999);
  await Promise.race([ende, schlaf(8_000).then(() => { waechter.kill("SIGKILL"); throw new Error(`${name}: Waechter endet nicht`); })]);
  const log = readFileSync(join(ordner, "log.txt"), "utf8");
  // macOS prueft eine frisch geschriebene Attrappe beim ersten Aufruf; das kann Sekunden dauern.
  for (let i = 0; i < 40 && !existsSync(join(ordner, "open.txt")) && /relaunching/.test(log); i++) await schlaf(200);
  await schlaf(200);
  return { gestartet: existsSync(join(ordner, "open.txt")), log };
}

try {
  if (process.platform === "darwin") {
    const jetzt = Date.now();
    const [absturz, speicher, ruhe, beendet, vonHand, zuOft, update, wieder] = await Promise.all([
      lauf("absturz", { bericht: true, idleMs: 500 }),
      lauf("speichermangel-nachts", { idleMs: 5 * 3_600_000 }),
      lauf("im-ruhezustand", { marke: " suspend" }),
      lauf("beendet", { marke: " quit" }),
      lauf("von-hand", { idleMs: 500 }),
      lauf("zu-oft", { bericht: true, neustarts: [jetzt - 60_000, jetzt - 120_000] }),
      lauf("update", { bericht: true, update: true }),
      lauf("schon-wieder-offen", { bericht: true, schonWieder: true }),
    ]);
    assert.ok(absturz.gestartet, "Absturz mit Bericht: neu starten, auch wenn jemand am Mac sitzt");
    assert.match(absturz.log, /UNERWARTETES ENDE/);
    assert.ok(speicher.gestartet, "ohne Bericht und niemand da: neu starten");
    assert.ok(ruhe.gestartet, "im Ruhezustand verschwunden: neu starten");
    assert.ok(!beendet.gestartet && !/UNERWARTET/.test(beendet.log), "regulaer beendet: bleibt zu");
    assert.ok(!vonHand.gestartet && /von Hand beendet/.test(vonHand.log), "sofort beendet: bleibt zu");
    assert.ok(!zuOft.gestartet && /schon 2 Mal/.test(zuOft.log), "keine Neustart-Schleife");
    assert.ok(!update.gestartet, "waehrend eines Updates nie");
    assert.ok(!wieder.gestartet && /laeuft bereits wieder/.test(wieder.log));
  }

  // Aufzeichnung der Sitzungen
  assert.deepEqual(letzteSitzung("2026-12-31T02:14:08.112Z pid=4711 v0.1.1030"), { zuletzt: "2026-12-31T02:14:08.112Z", pid: 4711, version: "0.1.1030", ende: "unerwartet" });
  assert.equal(letzteSitzung("2026-12-31T02:14:08.112Z pid=4711 v0.1.1030 quit")?.ende, "beendet");
  assert.equal(letzteSitzung("2026-12-31T02:14:08.112Z pid=4711 v0.1.1030 suspend")?.ende, "im Ruhezustand");
  assert.equal(letzteSitzung("kaputt"), null);
  const so = join(basis, "sitzungen");
  mkdirSync(so);
  for (let i = 0; i < 305; i++) sitzungNotieren(so, { version: "0.1.1031", pid: i, lebenszeichen: "2026-12-31T02:14:08.112Z pid=4711 v0.1.1030" }, new Date("2026-12-31T07:00:00Z"));
  const zeilen = sitzungenLesen(so).trim().split("\n");
  assert.equal(zeilen.length, 300);
  assert.equal(zeilen.at(-1), "2026-12-31T07:00:00.000Z Start v0.1.1031 pid=304; davor v0.1.1030 pid=4711, zuletzt aktiv 2026-12-31T02:14:08.112Z, Ende: unerwartet");
  sitzungNotieren(join(basis, "gibt-es-nicht"), { version: "x", pid: 1, lebenszeichen: null }); // wirft nicht

  // Absturzberichte: das Wesentliche, nichts aus dem Speicher und keine Pfade
  const bo = join(basis, "ips");
  mkdirSync(bo);
  const bericht = (datei: string, koerper: unknown, alterTage = 0) => {
    writeFileSync(join(bo, datei), `{"app_name":"x"}\n${typeof koerper === "string" ? koerper : JSON.stringify(koerper)}`);
    const am = new Date(Date.now() - alterTage * 86_400_000);
    utimesSync(join(bo, datei), am, am);
  };
  bericht("AVA-2026-12-31-031412.ips", { captureTime: "2026-12-31 03:14:08 +0100", procLaunch: "2026-12-30 22:01:00 +0100", procPath: "/Users/geheim/AVA.app", exception: { type: "EXC_BREAKPOINT", signal: "SIGTRAP" }, termination: { namespace: "SIGNAL", code: 5, indicator: "Trace/BPT trap: 5" } });
  bericht("JetsamEvent-2026-12-31-020000.ips", { processes: [{ name: "AVA Helper", reason: "vm-pageshortage" }, { name: "Safari", reason: "vm-pageshortage" }] }, 1);
  bericht("JetsamEvent-2026-12-30-020000.ips", { processes: [{ name: "Safari", reason: "vm-pageshortage" }] }, 2);
  bericht("AVA-2026-12-20-031412.ips", {}, 11);
  bericht("Safari-2026-12-31-031412.ips", {});
  bericht("AVA Helper (Renderer)-2026-12-31-1.ips", "{ halb", 3);
  const liste = absturzberichte(Date.now() - 7 * 86_400_000, [bo, join(basis, "fehlt")]);
  assert.equal(liste.length, 4, liste.join("\n"));
  assert.match(liste[0]!, /EXC_BREAKPOINT SIGTRAP; SIGNAL 5 Trace\/BPT trap: 5; gestartet 2026-12-30/);
  assert.match(liste[1]!, /macOS beendete AVA Helper \(vm-pageshortage\)/);
  assert.match(liste[2]!, /AVA nicht beendet/);
  assert.match(liste[3]!, /nicht lesbar/);
  assert.ok(!liste.join("\n").includes("geheim"));
  console.log("Unerwartetes-Ende-Tests ok");
} finally {
  rmSync(basis, { recursive: true, force: true });
}
