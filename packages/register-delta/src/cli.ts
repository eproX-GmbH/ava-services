#!/usr/bin/env node
// Betreiber-Fallback-Worker (S5) und lokaler Testlauf.
//   GATEWAY_URL            z. B. https://ava-db-gateway.fly.dev
//   WORKER_ID              eindeutig je Maschine (Default: hostname)
//   INTERNAL_HMAC_SECRET   Betreiber-Worker: HMAC-Kanal /internal/register-jobs/* (Fly) ODER
//   WORKER_TOKEN           statisches Bearer-Token (Testlauf) ODER
//   WORKER_TOKEN_FILE      Datei mit aktuellem Bearer-Token, wird bei jedem Aufruf gelesen (Desktop schreibt sie bei jeder Erneuerung) ODER
//   KEYCLOAK_TOKEN_URL + KEYCLOAK_CLIENT_ID + KEYCLOAK_CLIENT_SECRET  (Dienstkonto, client_credentials) ODER
//   KEYCLOAK_TOKEN_URL + KEYCLOAK_CLIENT_ID + WORKER_REFRESH_TOKEN_FILE (lokaler Lauf mit Nutzer-Sitzung;
//                          die Datei enthaelt den Refresh-Token und wird bei Rotation ueberschrieben)
//   ABFRAGEN_JE_STUNDE     Default 60
//   AVA_PORTAL_BUCH        Ordner des gemeinsamen Abfragebuchs (nur Desktop): Importe dieses Rechners gehen vor,
//                          siehe portal-buch.ts. Ohne Angabe zaehlt der Worker fuer sich.
//   CHROME_BIN             optional
//   REGISTER_DELTA_EINMAL=1  nur einen Job ausfuehren (Smoke-Test)
//   REGISTER_DELTA_ARTEN     z. B. "refresh,front" (Default alle)
//   WORKER_ART               desktop | betreiber (Default betreiber)
//   REGISTER_DELTA_STATUS=1  Zustand als Zeile "__AVA_RD_STATUS__{json}" auf stdout (Desktop-Statuskarte)
//   REGISTER_DELTA_AT=0      Oesterreich-Jobs (JustizOnline, Ediktsdatei) nicht bedienen (Default: an)
//   REGISTER_DELTA_UK=0      UK-Jobs (Companies House, Gazette) nicht bedienen (Default: an)
//   REGISTER_DELTA_CH=0      Schweiz-Jobs (Zefix, LINDAS) nicht bedienen (Default: an, wenn ZEFIX_USER/ZEFIX_PASSWORD gesetzt)
//   ZEFIX_USER / ZEFIX_PASSWORD  Betreiber-Konto beim Bundesamt fuer Justiz (HTTP Basic)
//   REGISTER_DELTA_NO=0      Norwegen-Jobs (Brreg, offen ohne Schluessel) nicht bedienen (Default: an)
//   REGISTER_DELTA_FI=0      Finnland-Jobs (PRH Open Data, offen ohne Schluessel) nicht bedienen (Default: an)
//   REGISTER_DELTA_SI=0      refresh ohne strukturierten Registerinhalt (Default: an, S8)
//   REGISTER_DELTA_CD=0      ohne SI nicht auf den chronologischen Abdruck ausweichen (Default: an, S9)

import fs from "node:fs";
import os from "node:os";
import { GatewayClient, type JobArt } from "./gateway-client";
import { browserProtokoll } from "./browser-lebenszyklus";
import { raeumeLecks, starteWaisenWache } from "./waisen";
import { RegisterPortal } from "./portal";
import { InsolvenzPortal } from "./insolvenz-portal";
import { RegisterWorker } from "./worker";
import { AT_ABFRAGEN_JE_STUNDE, JustizOnlineClient } from "./at-firmenbuch";
import { EDIKTE_ABFRAGEN_JE_STUNDE, EdikteClient } from "./at-edikte";
import { CompaniesHouseClient, UK_ABFRAGEN_JE_STUNDE } from "./uk-companies-house";
import { LindasClient, ZefixClient, ZEFIX_ABFRAGEN_JE_STUNDE } from "./ch-zefix";
import { BrregClient, NO_ABFRAGEN_JE_STUNDE } from "./no-brreg";
import { PrhClient, FI_ABFRAGEN_JE_STUNDE } from "./fi-prh";
import { Taktgeber } from "./takt";
import { PortalBuch } from "./portal-buch";

/** Gemeinsames Abfragebuch dieses Rechners, wenn die Desktop-App eines vorgibt. */
function portalBuch(): PortalBuch | undefined {
  const ordner = process.env.AVA_PORTAL_BUCH?.trim();
  return ordner ? new PortalBuch(ordner) : undefined;
}

function tokenQuelle(): () => Promise<string> {
  if (process.env.WORKER_TOKEN) return async () => process.env.WORKER_TOKEN as string;
  if (process.env.WORKER_TOKEN_FILE) return async () => fs.readFileSync(process.env.WORKER_TOKEN_FILE as string, "utf8").trim();
  const url = process.env.KEYCLOAK_TOKEN_URL;
  const id = process.env.KEYCLOAK_CLIENT_ID;
  const secret = process.env.KEYCLOAK_CLIENT_SECRET;
  const refreshDatei = process.env.WORKER_REFRESH_TOKEN_FILE;
  if (!url || !id || (!secret && !refreshDatei)) throw new Error("WORKER_TOKEN oder KEYCLOAK_TOKEN_URL/CLIENT_ID mit CLIENT_SECRET oder WORKER_REFRESH_TOKEN_FILE setzen");
  let cache: { token: string; bis: number } | null = null;
  return async () => {
    if (cache && cache.bis > Date.now() + 30_000) return cache.token;
    const form = refreshDatei
      ? new URLSearchParams({ grant_type: "refresh_token", client_id: id, refresh_token: fs.readFileSync(refreshDatei, "utf8").trim() })
      : new URLSearchParams({ grant_type: "client_credentials", client_id: id, client_secret: secret as string });
    const res = await fetch(url, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: form });
    if (!res.ok) throw new Error(`Token-Endpunkt ${res.status}`);
    const j = (await res.json()) as { access_token: string; expires_in: number; refresh_token?: string };
    if (refreshDatei && j.refresh_token) fs.writeFileSync(refreshDatei, j.refresh_token, { mode: 0o600 });
    cache = { token: j.access_token, bis: Date.now() + j.expires_in * 1000 };
    return j.access_token;
  };
}

/** Ad-hoc-Namenssuche fuer die Desktop-App: `cli.js suche --name "…" [--ort "…"] [--exakt]`.
 *  Kein Gateway, keine Queue: oeffnet das Portal, sucht, schreibt EINE Zeile
 *  "__AVA_RD_SUCHE__{json}" auf stdout und beendet sich (docs/PLAN_FIRMEN_OHNE_REGISTER.md, F2). */
async function sucheAdHoc(argv: string[]): Promise<void> {
  const arg = (k: string): string | undefined => {
    const i = argv.indexOf(k);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const name = arg("--name")?.trim();
  const ort = arg("--ort")?.trim().toLowerCase() ?? "";
  const exakt = argv.includes("--exakt");
  const log = (z: string) => console.error(`${new Date().toISOString()} ${z}`);
  const antwort = (o: Record<string, unknown>) => console.log(`__AVA_RD_SUCHE__${JSON.stringify(o)}`);
  if (!name) {
    antwort({ fehler: "--name fehlt" });
    process.exit(2);
  }
  browserProtokoll(log);
  const portal = new RegisterPortal({ chromeBinaryPath: process.env.CHROME_BIN, log });
  // Die Suche fragt der Nutzer selbst an: sie zaehlt mit, wartet aber nie. Ohne Antwort zaehlt sie nicht.
  const buch = portalBuch();
  let offen = false;
  const ohneAntwort = () => {
    if (offen) buch?.storniere("suche");
    offen = false;
  };
  const t = setTimeout(() => {
    ohneAntwort();
    antwort({ fehler: "Zeitueberschreitung (120 s)" });
    void portal.schliessen().finally(() => process.exit(3));
  }, 120_000);
  try {
    await portal.oeffnen();
    offen = buch?.buche("suche") === true;
    const e = await portal.sucheName(name, exakt);
    if (e.gesperrt) ohneAntwort();
    offen = false;
    const treffer = e.treffer.map((x) => ({ ...x, ortTreffer: ort ? x.sitz.toLowerCase().includes(ort) : null }));
    antwort({ gesperrt: e.gesperrt, trefferRoh: e.trefferRoh, dauerMs: e.dauerMs, treffer });
  } catch (err) {
    ohneAntwort();
    antwort({ fehler: err instanceof Error ? err.message : String(err) });
  } finally {
    clearTimeout(t);
    await portal.schliessen().catch(() => undefined);
  }
  process.exit(0);
}

async function main() {
  if (process.argv[2] === "suche") return sucheAdHoc(process.argv.slice(3));
  const baseUrl = process.env.GATEWAY_URL;
  if (!baseUrl) throw new Error("GATEWAY_URL fehlt");
  const log = (z: string) => console.log(`${new Date().toISOString()} ${z}`);
  // Der Lebenszyklus der Browser meldet ueber dasselbe Protokoll.
  browserProtokoll(log);
  // Verwaiste Browser frueherer Laeufe beenden (Start + alle 30 Min.), sonst
  // fressen sie auf der 1-GB-Maschine den Speicher jedes neuen Chromium.
  starteWaisenWache(log);
  const si = process.env.REGISTER_DELTA_SI !== "0";
  const worker = new RegisterWorker({
    workerId: process.env.WORKER_ID ?? `betreiber-${os.hostname()}`,
    workerArt: process.env.WORKER_ART === "desktop" ? "desktop" : "betreiber",
    gateway: process.env.INTERNAL_HMAC_SECRET ? new GatewayClient({ baseUrl, hmacSecret: process.env.INTERNAL_HMAC_SECRET }) : new GatewayClient({ baseUrl, token: tokenQuelle() }),
    portal: async () => {
      const p = new RegisterPortal({ chromeBinaryPath: process.env.CHROME_BIN, log, siDownloads: si });
      await p.oeffnen();
      return p;
    },
    si,
    lecksRaeumen: (offenePfade) => raeumeLecks(log, offenePfade),
    cd: process.env.REGISTER_DELTA_CD !== "0",
    insolvenz: async () => {
      const p = new InsolvenzPortal({ chromeBinaryPath: process.env.CHROME_BIN, log });
      await p.oeffnen();
      return p;
    },
    at:
      process.env.REGISTER_DELTA_AT === "0"
        ? undefined
        : {
            firmenbuch: new JustizOnlineClient({ log }),
            edikte: new EdikteClient({ log }),
            taktFirmenbuch: new Taktgeber(AT_ABFRAGEN_JE_STUNDE),
            taktEdikte: new Taktgeber(EDIKTE_ABFRAGEN_JE_STUNDE),
          },
    uk: process.env.REGISTER_DELTA_UK === "0" ? undefined : { companiesHouse: new CompaniesHouseClient({ log }), takt: new Taktgeber(UK_ABFRAGEN_JE_STUNDE) },
    ch:
      process.env.REGISTER_DELTA_CH === "0" || !process.env.ZEFIX_USER || !process.env.ZEFIX_PASSWORD
        ? undefined
        : {
            zefix: new ZefixClient({ user: process.env.ZEFIX_USER, passwort: process.env.ZEFIX_PASSWORD, log }),
            lindas: new LindasClient({ log }),
            takt: new Taktgeber(ZEFIX_ABFRAGEN_JE_STUNDE),
          },
    no: process.env.REGISTER_DELTA_NO === "0" ? undefined : { brreg: new BrregClient({ log }), takt: new Taktgeber(NO_ABFRAGEN_JE_STUNDE) },
    fi: process.env.REGISTER_DELTA_FI === "0" ? undefined : { prh: new PrhClient({ log }), takt: new Taktgeber(FI_ABFRAGEN_JE_STUNDE) },
    abfragenJeStunde: Number(process.env.ABFRAGEN_JE_STUNDE ?? 60),
    portalBuch: portalBuch(),
    arten: process.env.REGISTER_DELTA_ARTEN ? (process.env.REGISTER_DELTA_ARTEN.split(",").map((a) => a.trim()) as JobArt[]) : undefined,
    log,
    onZustand: (z) => {
      if (process.env.REGISTER_DELTA_STATUS === "1") console.log(`__AVA_RD_STATUS__${JSON.stringify(z)}`);
    },
    onJob: (job, antwort) => {
      log(`erledigt ${job.id} ${job.art}: ${JSON.stringify(antwort)}`);
      if (process.env.REGISTER_DELTA_STATUS === "1") console.log(`__AVA_RD_JOB__${JSON.stringify({ id: job.id, art: job.art, schluessel: job.schluessel, payload: job.payload, antwort, at: new Date().toISOString() })}`);
      if (process.env.REGISTER_DELTA_EINMAL === "1") void worker.stop();
    },
  });
  const stop = () => {
    log("stop");
    void worker.stop().then(() => process.exit(0));
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  worker.start();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
