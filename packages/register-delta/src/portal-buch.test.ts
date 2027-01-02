// Gemeinsames Abfragebuch, Takt der Pflege und Vorrang der Importe (PM-2026-0101).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { GatewayClient, Job } from "./gateway-client";
import { fuehreJobAus, Zurueckgestellt, type PortalSchnittstelle } from "./jobs";
import { ANSPRUCH_GUELTIG_MS, PFLEGE_JE_STUNDE, PORTAL_JE_STUNDE, PORTAL_STUNDE_MS, PortalBuch } from "./portal-buch";
import { GemeinsamerTakt, Taktgeber } from "./takt";
import { RegisterWorker } from "./worker";

const ordner = () => mkdtempSync(join(tmpdir(), "portal-buch-"));
const MIN = 60_000;

/** Uhr, die beim Schlafen vorlaeuft. */
function uhr(start = 1_800_000_000_000) {
  const u = { t: start, jetzt: () => u.t, schlafen: async (ms: number) => void (u.t += ms) };
  return u;
}

test("Buch: zaehlt je Zweck im gleitenden Fenster und ueberlebt einen Neustart", () => {
  const dir = ordner();
  const u = uhr();
  const buch = new PortalBuch(dir, u.jetzt);
  assert.deepEqual(buch.eintraege(), [], "neues Buch ist leer, nicht kaputt");
  assert.equal(buch.buche("register", 2), true);
  u.t += 10 * MIN;
  buch.buche("liste", 3);
  const neu = new PortalBuch(dir, u.jetzt);
  assert.deepEqual(neu.eintraege()!.map((e) => e.zweck), ["register", "register", "liste", "liste", "liste"]);
  u.t += 50 * MIN;
  assert.equal(neu.eintraege()!.length, 3, "nach einer Stunde faellt die aelteste Abfrage heraus");
  neu.buche("suche");
  assert.equal(readFileSync(join(dir, "abfragen.log"), "utf8").trim().split("\n").length, 4, "Altes wird beim Schreiben entfernt");
});

test("Buch: kaputte Zeilen, fremde Zwecke und Zeitpunkte aus der Zukunft zaehlen nicht", () => {
  const dir = ordner();
  const u = uhr();
  writeFileSync(join(dir, "abfragen.log"), `${u.t} pflege\nmuell\n${u.t} firma\n${u.t + 10 * MIN} pflege\n${u.t}\n\0\0\0`);
  const buch = new PortalBuch(dir, u.jetzt);
  assert.equal(buch.eintraege()!.length, 1);
});

test("Buch: reserviere haelt die Grenze, eine veraltete Sperre blockiert nicht", () => {
  const dir = ordner();
  const buch = new PortalBuch(dir);
  assert.equal(buch.reserviere("pflege", 2), true);
  assert.equal(buch.reserviere("pflege", 2), true);
  assert.equal(buch.reserviere("pflege", 2), false);
  const sperre = join(dir, "abfragen.sperre");
  writeFileSync(sperre, "");
  const alt = new Date(Date.now() - 60_000);
  utimesSync(sperre, alt, alt);
  assert.equal(buch.reserviere("pflege", 3), true, "Sperre eines beendeten Prozesses verfaellt");
  assert.equal(existsSync(sperre), false);
  writeFileSync(sperre, "");
  assert.equal(buch.reserviere("pflege", 10), false, "fremde frische Sperre: nichts eintragen");
  assert.equal(buch.buche("register"), true, "Importe zaehlen trotzdem mit");
  assert.equal(buch.eintraege()!.length, 4);
});

test("Buch: nicht beschreibbarer Ordner wirft nicht", () => {
  const datei = join(ordner(), "keinordner");
  writeFileSync(datei, "x");
  const buch = new PortalBuch(join(datei, "unter"));
  assert.equal(buch.nutzbar(), false);
  assert.equal(buch.buche("register"), false);
  assert.equal(buch.reserviere("pflege", 60), false);
  buch.anspruchSetzen({ laeufe: 1, listen: 0 });
  assert.equal(buch.anspruch(), null);
});

test("Buch: vier Prozesse gleichzeitig vergeben genau die Grenze und verlieren keine Buchung", async () => {
  const dir = ordner();
  const modul = join(__dirname, "portal-buch.js");
  const skript = `const { PortalBuch } = require(${JSON.stringify(modul)}); const b = new PortalBuch(${JSON.stringify(dir)}); let n = 0; for (let i = 0; i < 25; i++) { if (b.reserviere("pflege", 40)) n++; b.buche("register", 0); } console.log(n);`;
  const lauf = () =>
    new Promise<number>((resolve, reject) => {
      const k = spawn(process.execPath, ["-e", skript], { stdio: ["ignore", "pipe", "inherit"] });
      let aus = "";
      k.stdout.on("data", (c) => (aus += c));
      k.on("exit", (code) => (code === 0 ? resolve(Number(aus.trim())) : reject(new Error(`code ${code}`))));
    });
  const summe = (await Promise.all([lauf(), lauf(), lauf(), lauf()])).reduce((a, b) => a + b, 0);
  assert.equal(summe, 40);
  assert.equal(new PortalBuch(dir).eintraege()!.length, 40);
});

test("Buch: eine Abfrage ohne Antwort wird zurueckgenommen, genau eine und die richtige", () => {
  const dir = ordner();
  const u = uhr();
  const buch = new PortalBuch(dir, u.jetzt);
  buch.buche("liste");
  const erste = u.t;
  u.t += MIN;
  buch.buche("liste");
  buch.buche("register");
  assert.equal(buch.storniere("liste", erste + 3), true, "die zeitlich naechste dieses Zwecks");
  assert.deepEqual(buch.eintraege(), [{ at: u.t, zweck: "liste" }, { at: u.t, zweck: "register" }]);
  assert.equal(buch.storniere("suche"), false, "nichts da: nichts entfernen");
  assert.equal(buch.eintraege()!.length, 2);
});

test("Takt: ohne Antwort zaehlt nichts, der Minutenabstand bleibt", async () => {
  const u = uhr();
  const buch = new PortalBuch(ordner(), u.jetzt);
  for (const takt of [new GemeinsamerTakt(buch, { jetzt: u.jetzt, schlafen: u.schlafen }), new Taktgeber(60, u.jetzt, u.schlafen)]) {
    const beginn = u.t;
    for (let i = 0; i < 10; i++) {
      await takt.warten();
      takt.zurueck();
    }
    assert.equal(takt.verbraucht(), 0);
    assert.ok(u.t - beginn >= 9 * MIN, "ein stummes Portal wird nicht schneller gefragt");
  }
});

test("Jobs: gezaehlt wird, worauf das Portal geantwortet hat", async () => {
  const u = uhr();
  const zaehle = async (portal: PortalSchnittstelle, si = false) => {
    const buch = new PortalBuch(ordner(), u.jetzt);
    const takt = new GemeinsamerTakt(buch, { jetzt: u.jetzt, schlafen: u.schlafen });
    await fuehreJobAus(job("refresh", { firmen: [1, 2].map((nummer) => ({ gericht: "Bad Oeynhausen", art: "HRB", nummer })) }), { workerId: "w", portal, takt, si, cd: false }).catch(() => undefined);
    return buch.eintraege()!.length;
  };
  assert.equal(await zaehle(portalAttrappe()), 2, "zwei beantwortete Suchen");
  assert.equal(await zaehle(portalAttrappe((n) => { if (n === 2) throw new Error("timeout"); })), 1, "die Zeitueberschreitung zaehlt nicht");
  const ohneSi = { ...portalAttrappe(), strukturierterInhalt: async () => { throw new Error("SI: keine XML-Datei innerhalb von 60 s"); } };
  assert.equal(await zaehle(ohneSi, true), 2, "Suchen zaehlen, die gescheiterten SI-Abrufe nicht");
  assert.equal(await zaehle({ ...portalAttrappe(), strukturierterInhalt: async () => null }, true), 2, "ohne SI-Link ging keine Abfrage hinaus");
  assert.equal(await zaehle({ ...portalAttrappe(), suche: async () => ({ gesperrt: true, treffer: [] }) as never }), 0, "eine Sperrseite ist keine Antwort");
});

test("Anspruch: gilt, solange er erneuert wird, und verfaellt nach einem Absturz", () => {
  const dir = ordner();
  const u = uhr();
  const importe = new PortalBuch(dir, u.jetzt);
  const pflege = new PortalBuch(dir, u.jetzt);
  assert.equal(pflege.anspruch(), null);
  importe.anspruchSetzen({ laeufe: 1, listen: 3 });
  assert.deepEqual(pflege.anspruch(), { at: u.t, laeufe: 1, listen: 3 });
  u.t += ANSPRUCH_GUELTIG_MS;
  assert.equal(pflege.anspruch(), null);
  writeFileSync(join(dir, "anspruch.json"), "{kaputt");
  assert.equal(pflege.anspruch(), null);
});

test("Takt: die Pflege bleibt unter ihrem Anteil, gemessen an allen Abfragen", async () => {
  const u = uhr();
  const buch = new PortalBuch(ordner(), u.jetzt);
  const takt = new GemeinsamerTakt(buch, { jetzt: u.jetzt, schlafen: u.schlafen });
  buch.buche("register", 20);
  const start = u.t;
  for (let i = 0; i < 25; i++) assert.equal(await takt.warten(), true);
  assert.ok(u.t - start < 25 * MIN, "25 Plaetze frei: eine Abfrage je Minute");
  assert.equal(takt.frei(), 0);
  assert.equal(buch.eintraege()!.length, PFLEGE_JE_STUNDE);
  assert.equal(await takt.warten(), true);
  assert.ok(u.t - start >= PORTAL_STUNDE_MS, "die naechste erst, wenn die Importe aus dem Fenster fallen");
});

test("Takt: ueber acht Stunden nie mehr als der Anteil je Stunde, und fast der ganze Anteil genutzt", async () => {
  const u = uhr();
  const buch = new PortalBuch(ordner(), u.jetzt);
  const takt = new GemeinsamerTakt(buch, { jetzt: u.jetzt, schlafen: u.schlafen });
  const ende = u.t + 8 * PORTAL_STUNDE_MS;
  let anzahl = 0;
  while (u.t < ende) {
    if (takt.dauerFuer(15) > 16 * MIN) {
      u.t += 30_000;
      continue;
    }
    const beginn = u.t;
    for (let i = 0; i < 15; i++) {
      await takt.warten();
      anzahl++;
      assert.ok(buch.eintraege()!.length <= PFLEGE_JE_STUNDE);
    }
    assert.ok(u.t - beginn <= 17 * MIN, `Auftrag passt in die Lease (${Math.round((u.t - beginn) / MIN)} Min.)`);
  }
  assert.ok(anzahl >= 8 * 42, `${anzahl} Abfragen in acht Stunden`);
});

test("Takt: Importe unterbrechen das Warten, ein angefangenes Blatt darf fertig werden", async () => {
  const u = uhr();
  const buch = new PortalBuch(ordner(), u.jetzt);
  let halt = false;
  const takt = new GemeinsamerTakt(buch, { jetzt: u.jetzt, schlafen: u.schlafen, beenden: () => halt });
  assert.equal(await takt.warten(), true);
  buch.anspruchSetzen({ laeufe: 1, listen: 0 });
  assert.equal(takt.importAktiv(), true);
  assert.equal(await takt.warten(), false);
  assert.equal(takt.verbraucht(), 1, "nichts gebucht");
  assert.equal(await takt.warten({ zuEnde: true }), true);
  assert.equal(takt.verbraucht(), 2);
  buch.buche("liste", PORTAL_JE_STUNDE);
  const vorher = u.t;
  assert.equal(await takt.warten({ zuEnde: true }), false, "ist das Portal voll, gibt auch das angefangene Blatt auf");
  assert.ok(u.t - vorher <= 6 * MIN);
  halt = true;
  assert.equal(await takt.warten({ zuEnde: true }), false);
});

const job = (art: Job["art"], payload: Record<string, unknown>): Job => ({ id: "1", art, schluessel: art, payload, prioritaet: 1, leaseUntil: null, versuche: 1, abfragenJeStunde: 60 });
const treffer = (n: number) => ({ kopf: "", kopfGeparst: true, bundesland: "", gericht: "Bad Oeynhausen", art: "HRB", nummer: n, zusatz: "", frueher: "", name: `Firma ${n}`, sitz: "Herford", status: "ACTIVE" as const, statusText: "", historie: [] });
function portalAttrappe(beiSuche: (nummer: number) => void = () => {}): PortalSchnittstelle & { gesucht: number[] } {
  const gesucht: number[] = [];
  return {
    gesucht,
    async suche(_g, _a, n) {
      gesucht.push(Number(n));
      beiSuche(Number(n));
      return { gesperrt: false, treffer: [treffer(Number(n))] as never, trefferRoh: 1, dauerMs: 1 };
    },
    async bekanntmachungenText() {
      return { gesperrt: false, text: "" };
    },
  };
}

test("Auftrag: Import mitten in der Auffrischung gibt die uebrigen Firmen zurueck", async () => {
  let erlaubt = 2;
  const takt = { warten: async () => erlaubt-- > 0, frei: () => 1 };
  const portal = portalAttrappe();
  const firmen = [1, 2, 3, 4].map((nummer) => ({ gericht: "Bad Oeynhausen", art: "HRB", nummer }));
  const e = await fuehreJobAus(job("refresh", { firmen }), { workerId: "w", portal, takt });
  assert.deepEqual(portal.gesucht, [1, 2]);
  assert.deepEqual(e.unbearbeitet!.map((f) => f.nummer), [3, 4]);
  assert.equal(e.treffer.length, 2);
});

test("Auftrag: Nummernfront behaelt ungepruefte Luecken; ohne eine Abfrage geht sie zurueck", async () => {
  let erlaubt = 1;
  const takt = { warten: async () => erlaubt-- > 0, frei: () => 1 };
  const portal = portalAttrappe();
  const front = job("front", { gericht: "Bad Oeynhausen", art: "HRB", abNummer: 100, offeneLuecken: [91, 95, 97] });
  const e = await fuehreJobAus(front, { workerId: "w", portal, takt });
  assert.deepEqual(portal.gesucht, [91]);
  assert.deepEqual(e.front, { maxNummer: 99, offeneLuecken: [95, 97], zusaetze: undefined });
  await assert.rejects(() => fuehreJobAus(front, { workerId: "w", portal, takt: { warten: async () => false, frei: () => 0 } }), Zurueckgestellt);
  await assert.rejects(() => fuehreJobAus(job("bekanntmachungen", { tag: "2026-12-28" }), { workerId: "w", portal, takt: { warten: async () => false, frei: () => 0 } }), Zurueckgestellt);
});

const bis = async (was: string, f: () => boolean) => {
  const ende = Date.now() + 8_000;
  while (!f()) {
    if (Date.now() > ende) throw new Error(`Zeit abgelaufen: ${was}`);
    await new Promise((r) => setTimeout(r, 20));
  }
};

test("Worker: leiht waehrend eines Imports nichts, schliesst den Browser und macht danach weiter", async () => {
  const dir = ordner();
  const buch = new PortalBuch(dir);
  const importe = new PortalBuch(dir);
  let geliehen = 0;
  let geschlossen = 0;
  const ergebnisse: Array<{ treffer: unknown[] }> = [];
  const gateway = {
    lease: async () => (geliehen++ < 2 ? job("refresh", { firmen: [{ gericht: "Bad Oeynhausen", art: "HRB", nummer: geliehen }] }) : null),
    ergebnis: async (_id: string, e: { treffer: unknown[] }) => (ergebnisse.push(e), {}),
    fehler: async () => {},
  } as unknown as GatewayClient;
  // Nach der ersten Firma beginnt ein Import.
  const portal = portalAttrappe(() => importe.anspruchSetzen({ laeufe: 1, listen: 2 }));
  const w = new RegisterWorker({ workerId: "w", workerArt: "desktop", gateway, portal: async () => ({ ...portal, schliessen: async () => void geschlossen++ }), portalBuch: buch, pauseBlickMs: 30, leerlaufMs: 30 });
  w.start();
  await bis("Pause", () => w.zustand().wartetAuf === "import");
  assert.equal(ergebnisse.length, 1);
  assert.equal(geliehen, 1, "kein weiterer Auftrag waehrend des Imports");
  await bis("Browser zu", () => geschlossen === 1);
  // Anspruch verfaellt: als waere der letzte Lauf zwei Minuten her.
  writeFileSync(join(dir, "anspruch.json"), JSON.stringify({ at: Date.now() - ANSPRUCH_GUELTIG_MS - 1, laeufe: 0, listen: 0 }));
  await bis("weiter", () => geliehen >= 2 && w.zustand().wartetAuf === null);
  await w.stop();
  assert.equal(buch.eintraege()!.filter((e) => e.zweck === "pflege").length, 1, "die zweite Firma wartet noch auf ihren Minutenabstand");
});

test("Worker: Anteil aufgebraucht → nur noch andere Quellen; ohne Abfragebuch bleibt alles beim Alten", async () => {
  const buch = new PortalBuch(ordner());
  buch.buche("register", PFLEGE_JE_STUNDE);
  const gefragt: string[][] = [];
  const gateway = { lease: async (_w: string, _a: string, arten: string[]) => (gefragt.push(arten), null) } as unknown as GatewayClient;
  const w = new RegisterWorker({ workerId: "w", workerArt: "desktop", gateway, portal: async () => ({ ...portalAttrappe(), schliessen: async () => {} }), insolvenz: async () => { throw new Error("unbenutzt"); }, portalBuch: buch, pauseBlickMs: 30, leerlaufMs: 30 });
  w.start();
  await bis("Leihe", () => gefragt.length > 0);
  assert.equal(w.zustand().wartetAuf, "platz");
  await w.stop();
  assert.deepEqual(gefragt[0], ["insolvenz"]);

  const server: string[][] = [];
  const s = new RegisterWorker({ workerId: "s", workerArt: "betreiber", gateway: { lease: async (_w: string, _a: string, arten: string[]) => (server.push(arten), null) } as unknown as GatewayClient, portal: async () => ({ ...portalAttrappe(), schliessen: async () => {} }), leerlaufMs: 30 });
  s.start();
  await bis("Leihe Server", () => server.length > 0);
  await s.stop();
  assert.deepEqual(server[0], ["front", "bekanntmachungen", "refresh"]);
  assert.equal(s.zustand().wartetAuf, null);
});
