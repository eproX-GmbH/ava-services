// Verwaiste Producer (Befund 2026-12-18): Waechter und Start-Absage im Supervisor.
//   ../../node_modules/.bin/tsx scripts/test-producer-waechter.mts
//
// Teil 1: Ein Producer-artiger Kindprozess mit dem Fehler-Handler der echten Producer
// (uncaughtException → console.error) endet mit Waechter, sobald der Elternprozess weg ist, ob er
// schreibt oder nicht. Ohne Waechter dreht er in der EPIPE-Schleife weiter (Gegenprobe).
// Teil 2: Der echte ProducerSupervisor. Wird ein Producer neu gestartet, waehrend er noch hochfaehrt
// (16.12.: Zugangsdaten wechseln beim Start), entsteht genau ein Prozess, nicht zwei.
import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const load = async (p: string) => { const m: any = await import(p); return m.default && typeof m.default === "object" && Object.keys(m.default).length > 0 ? m.default : m; };
const { producerWaechterDatei, WAECHTER_TAKT_MS } = await load("../src/main/producer-waechter.ts");

let fails = 0;
const check = (ok: boolean, msg: string) => { if (!ok) fails++; console.log(`${ok ? "  ok" : "  FAIL"} ${msg}`); };
const schlaf = (ms: number) => new Promise((r) => setTimeout(r, ms));
const lebt = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };

const dir = mkdtempSync(join(tmpdir(), "ava-producer-waechter-test-"));
const waechter = producerWaechterDatei(dir);
check(!!waechter && existsSync(waechter), "Waechter-Datei wird geschrieben");
check(producerWaechterDatei(dir) === waechter, "gleicher Inhalt, gleiche Datei");

// Kind wie die Producer: haelt sich am Leben und schreibt Fehler nach stderr.
writeFileSync(join(dir, "schreibt.cjs"), `
process.on("uncaughtException", (err) => { console.error("[producer] uncaughtException (kept alive):", err); });
setInterval(() => console.log("lebenszeichen", Date.now()), 300);
`);
writeFileSync(join(dir, "still.cjs"), `
process.on("uncaughtException", (err) => { console.error("[producer] uncaughtException (kept alive):", err); });
setInterval(() => {}, 1000);
`);
// Elternprozess: startet das Kind mit Pipes (wie der Supervisor) und endet hart, ohne es zu stoppen.
writeFileSync(join(dir, "eltern.cjs"), `
const { spawn } = require("node:child_process");
const kind = spawn(process.execPath, process.argv.slice(2), { stdio: ["ignore", "pipe", "pipe"] });
kind.stdout.on("data", () => {}); kind.stderr.on("data", () => {});
require("node:fs").writeFileSync(__dirname + "/kind.pid", String(kind.pid));
setTimeout(() => process.exit(0), 800);
`);
const elternLauf = async (args: string[]): Promise<number> => {
  await new Promise<void>((r) => spawn(process.execPath, [join(dir, "eltern.cjs"), ...args], { stdio: "ignore", cwd: dir }).on("exit", () => r()));
  return Number(readFileSync(join(dir, "kind.pid"), "utf8"));
};

console.log("Waechter: Producer endet mit der App");
for (const kind of ["schreibt.cjs", "still.cjs"]) {
  const pid = await elternLauf(["--require", waechter!, join(dir, kind)]);
  const bis = Date.now() + WAECHTER_TAKT_MS * 3;
  while (lebt(pid) && Date.now() < bis) await schlaf(200);
  const weg = !lebt(pid);
  if (!weg) process.kill(pid, "SIGKILL");
  check(weg, `${kind === "schreibt.cjs" ? "schreibendes" : "stilles"} Kind endet nach dem Ende des Elternprozesses`);
}
{
  // Gegenprobe ohne Waechter: der Befund (Kind dreht weiter).
  const pid = await elternLauf([join(dir, "schreibt.cjs")]);
  await schlaf(WAECHTER_TAKT_MS * 2);
  const nochDa = lebt(pid);
  if (nochDa) process.kill(pid, "SIGKILL");
  check(nochDa, "Gegenprobe: ohne Waechter laeuft das Kind verwaist weiter");
}
{
  // Solange der Elternprozess lebt, laeuft das Kind.
  const kind = spawn(process.execPath, ["--require", waechter!, join(dir, "schreibt.cjs")], { stdio: ["ignore", "pipe", "pipe"] });
  let zeilen = 0;
  kind.stdout.on("data", (b) => { zeilen += String(b).split("\n").filter(Boolean).length; });
  kind.stderr.on("data", () => {});
  await schlaf(WAECHTER_TAKT_MS * 2);
  check(kind.exitCode === null && zeilen > 3, "mit lebendem Elternprozess laeuft das Kind weiter");
  kind.kill("SIGKILL");
}

console.log("Supervisor: Neustart waehrend des Hochfahrens");
{
  process.env.AVA_DATA_DIR = mkdtempSync(join(tmpdir(), "ava-producer-waechter-daten-"));
  const { setPlatform } = await load("../src/core/platform.ts");
  const { createNodePlatform } = await load("../src/core/platform-node.ts");
  setPlatform(createNodePlatform());
  const { ProducerSupervisor } = await load("../src/main/producer-supervisor.ts");
  // Producer-Ersatz: lauscht auf PORT und vermerkt seine Prozessnummer.
  const produzent = mkdtempSync(join(tmpdir(), "ava-producer-ersatz-"));
  const pidListe = join(produzent, "pids.txt");
  writeFileSync(join(produzent, "server.js"), `
require("node:fs").appendFileSync(${JSON.stringify(pidListe)}, process.pid + "\\n");
require("node:http").createServer((q, a) => a.end("ok")).listen(Number(process.env.PORT), "127.0.0.1");
`);
  const port = 56000 + Math.floor(Math.random() * 800);
  const sup = new ProducerSupervisor({
    config: { name: "test-producer", entry: "server.js", databaseName: null, port, llmOptional: true },
    databaseUrl: async () => null,
    amqpUrl: async () => "amqp://test",
    jwksUri: "http://127.0.0.1/jwks",
    llmConfig: async () => null,
    getAccessToken: async () => null,
    getUserId: async () => "u1",
  });
  const s = sup as any;
  s.resolveProducerDir = () => produzent;
  // Wie beim echten Start: der Aufbau der Umgebung braucht einen Moment.
  s.buildEnv = async () => { await schlaf(400); return { ...process.env, PORT: String(port) }; };
  const pids = (): number[] => (existsSync(pidListe) ? readFileSync(pidListe, "utf8").split("\n").filter(Boolean).map(Number) : []);

  const ersterStart = sup.start();
  await schlaf(50);
  await sup.stop(); // Zugangsdaten wechseln, waehrend der erste Start noch die Umgebung baut
  await sup.start();
  await ersterStart;
  await schlaf(600);
  const gestartet = pids();
  check(gestartet.length === 1, `genau ein Prozess gestartet (${gestartet.length})`);
  check(sup.getStatus().state === "ready", `Zustand bereit (${sup.getStatus().state})`);
  await sup.stop();
  await schlaf(300);
  check(gestartet.every((p) => !lebt(p)), "nach stop() laeuft kein Prozess mehr");
  for (const p of gestartet) if (lebt(p)) process.kill(p, "SIGKILL");

  // forceKill waehrend des Hochfahrens sagt den Start ab und sperrt den naechsten nicht.
  const vorher = pids().length;
  const start2 = sup.start();
  await schlaf(50);
  sup.forceKill();
  await start2;
  await schlaf(200);
  check(pids().length === vorher, "forceKill waehrend des Hochfahrens: kein Prozess entsteht");
  check(sup.getStatus().state === "idle", `danach idle (${sup.getStatus().state})`);
  await sup.start();
  check(pids().length === vorher + 1 && sup.getStatus().state === "ready", "der naechste Start laeuft normal");
  await sup.stop();
  for (const p of pids()) if (lebt(p)) process.kill(p, "SIGKILL");
}

console.log(fails ? `\n${fails} Fehler.` : "\nAlles gruen.");
process.exit(fails ? 1 : 0);
