// Gemeinsames Abfragebuch fuer handelsregister.de und Vorrang der Importe (PM-2026-0101).
//   ../../node_modules/.bin/tsx scripts/test-portal-buch.mts
// Zaehlen, Sperre und Takt pruefen die Tests in packages/register-delta (portal-buch.test.ts) und
// structured-content (portal-takt.test.ts). Hier: Gleichheit der drei Fassungen, Verdrahtung,
// Anzeige und der Supervisor mit einem echten Kindprozess.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const load = async (p: string) => { const m: any = await import(p); return m.default && typeof m.default === "object" && Object.keys(m.default).length > 0 ? m.default : m; };
const { PortalBuch, PFLEGE_JE_STUNDE, PORTAL_JE_STUNDE } = await load("../src/main/register-delta/portal-buch.ts");
const { portalVerbrauchText } = await load("../src/shared/portal-verbrauch.ts");
const { setPlatform } = await load("../src/core/platform.ts");
const { createNodePlatform } = await load("../src/core/platform-node.ts");
let fails = 0;
const check = (ok: boolean, msg: string) => { if (!ok) fails++; console.log(`${ok ? "  ok" : "  FAIL"} ${msg}`); };
const hier = dirname(fileURLToPath(import.meta.url));
const repo = join(hier, "..", "..", "..");
const lies = (p: string) => readFileSync(join(repo, p), "utf8");

// ---- Drei Fassungen, eine Datei --------------------------------------------
const paket = "packages/register-delta/src/portal-buch.ts";
const desktop = "services/desktop/src/main/register-delta/portal-buch.ts";
const producer = "structured-content/src/infrastructure/utils/portal-buch.ts";
check(lies(desktop) === lies(paket), "Abfragebuch in Desktop und Stammdatenpflege zeichengleich");
if (existsSync(join(repo, "structured-content", "package.json"))) check(lies(producer) === lies(paket), "Abfragebuch in Producer und Stammdatenpflege zeichengleich");
else console.log("  --  Producer nicht ausgecheckt, Vergleich entfaellt");

// ---- Texte nennen die Grenze, die wirklich gilt -----------------------------
for (const p of ["services/desktop/src/renderer/src/routes/settings/MithelfenSection.tsx", "services/desktop/src/core/bootstrap.ts", "services/desktop/src/main/wissen/karten/recherche/stammdaten-mithelfen.md"]) {
  check(lies(p).includes(`höchstens ${PFLEGE_JE_STUNDE} Mal je Stunde`) && !lies(p).includes("höchstens 60 Mal je Stunde"), `${p.split("/").pop()} nennt ${PFLEGE_JE_STUNDE} je Stunde`);
}
for (const k of ["recherche/stammdaten-mithelfen", "firmen/gesellschafterliste-wartet", "firmen/registerportal-zeitueberschreitung"]) {
  const t = lies(`services/desktop/src/main/wissen/karten/${k}.md`);
  check(t.includes(`${PORTAL_JE_STUNDE} Abfragen je Stunde`) && !/(Portal|Registerportal) erlaubt/.test(t), `${k.split("/")[1]} nennt ${PORTAL_JE_STUNDE} als Budget von AVA, nicht als Erlaubnis des Portals`);
}
check(/AVA_PORTAL_BUCH: getSharedDir\("register-portal"\)/.test(lies("services/desktop/src/core/bootstrap.ts")), "Producer bekommt den Ordner des Rechners, nicht des Kontos");

// ---- Anzeige ----------------------------------------------------------------
const leer = { gesamt: 0, grenze: 120, jeZweck: { register: 0, liste: 0, suche: 0, pflege: 0 }, listenWarten: 0, importAktiv: false };
check(portalVerbrauchText(null) === null && portalVerbrauchText(leer) === null, "nichts verbraucht: keine Zeile");
check(
  portalVerbrauchText({ ...leer, gesamt: 34, jeZweck: { register: 12, liste: 18, suche: 1, pflege: 3 } }) ===
    "Registerabfragen in der letzten Stunde: 34 von 120 (Registerblätter deiner Firmen 12, Gesellschafterlisten 18, Live-Suche 1, Stammdatenpflege 3).",
  "Verbrauch je Zweck",
);
check(portalVerbrauchText({ ...leer, gesamt: 134, jeZweck: { ...leer.jeZweck, register: 134 } })!.includes("134, eingeplant sind 120"), "ueber der Grenze nicht '134 von 120'");
check(portalVerbrauchText({ ...leer, listenWarten: 1 }) === "Eine Gesellschafterliste wartet auf freie Abfragen.", "eine wartende Liste");
check(portalVerbrauchText({ ...leer, listenWarten: 4 }) === "4 Gesellschafterlisten warten auf freie Abfragen.", "mehrere wartende Listen");

// ---- Supervisor mit Kindprozess ---------------------------------------------
const daten = mkdtempSync(join(tmpdir(), "portal-supervisor-"));
process.env.AVA_DATA_DIR = daten;
setPlatform(createNodePlatform());
const { MithelfenSupervisor, MithelfenSettingsStore } = await load("../src/main/register-delta/supervisor.ts");
const ordner = join(daten, "shared", "register-portal");
const cli = join(daten, "resources", "producers", "register-delta", "dist", "cli.js");
mkdirSync(dirname(cli), { recursive: true });
// Attrappe des Workers: meldet wie das Original die Pause, solange der Anspruch der Importe steht.
writeFileSync(
  cli,
  `const fs=require("fs"),p=require("path"),b=process.env.AVA_PORTAL_BUCH;
if(process.argv[2]==="suche"){console.log("__AVA_RD_SUCHE__"+JSON.stringify({fehler:"buch="+b}));process.exit(0);}
let alt;setInterval(()=>{let w=null;try{w=JSON.parse(fs.readFileSync(p.join(b,"anspruch.json"),"utf8")).laeufe>0?"import":null}catch{}
if(w!==alt){alt=w;console.log("__AVA_RD_STATUS__"+JSON.stringify({laeuft:true,aktuellerJob:null,jobsErledigt:0,abfragenLetzteStunde:0,gesperrtBis:null,letzterFehler:null,wartetAuf:w}));}},20);
process.on("SIGTERM",()=>process.exit(0));`,
);
const sup = new MithelfenSupervisor({
  userDataDir: daten,
  resourcesRoot: join(daten, "resources"),
  gatewayUrl: "http://127.0.0.1:1",
  portalBuchOrdner: ordner,
  getAccessToken: async () => "attrappe",
  getActorId: () => "actor-0001",
  settings: new MithelfenSettingsStore(join(daten, "register-delta"), () => true),
});
const bis = async (f: () => boolean) => { const ende = Date.now() + 8_000; while (!f() && Date.now() < ende) await new Promise((r) => setTimeout(r, 25)); return f(); };
sup.setSignedIn(true);
check(await bis(() => sup.status().laeuft), "Mithelfen startet");
check(sup.status().pausenGrund === null, "ohne Import kein Pausengrund");
const pid = (sup as any).child?.pid;
const importe = new PortalBuch(ordner);
importe.buche("register", 2);
importe.buche("liste", 5);
importe.anspruchSetzen({ laeufe: 1, listen: 3 });
check(await bis(() => sup.status().pausenGrund === "import"), "Import laeuft: Pausengrund 'import'");
await sup.abgleichen("test");
check((sup as any).child?.pid === pid, "der Kindprozess bleibt dabei am Leben");
const s = sup.status().portal;
check(s?.gesamt === 7 && s.jeZweck.register === 2 && s.jeZweck.liste === 5 && s.listenWarten === 3 && s.importAktiv === true && s.grenze === PORTAL_JE_STUNDE && PORTAL_JE_STUNDE === 120, "Status traegt den Verbrauch je Zweck");
importe.anspruchSetzen({ laeufe: 0, listen: 0 });
check(await bis(() => sup.status().pausenGrund === null), "nach dem Import geht es weiter");
const suche: any = await sup.sucheLive("Muster GmbH");
check(suche.fehler === `buch=${ordner}`, "Live-Suche bekommt dasselbe Buch");
importe.anspruchSetzen({ laeufe: 1, listen: 0 });
await bis(() => sup.status().pausenGrund === "import");
await sup.stop();
check(sup.status().laeuft === false && (sup as any).zustand.wartetAuf === null, "nach dem Beenden steht kein alter Pausengrund");

if (fails > 0) { console.log(`\n${fails} Fehler`); process.exit(1); }
console.log("\nAbfragebuch ok");
process.exit(0);
