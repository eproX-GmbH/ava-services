// T1 (PLAN_TENANT_MULTI_ACCOUNT.md) — Account-Spaces: ein lokales
// Datenverzeichnis je angemeldetem Keycloak-User.
//
// Grundidee: Der Account-Space IST das `userData` der laufenden
// Instanz. `initAccountSpace()` laeuft beim Modul-Load, BEVOR irgendein
// Store konstruiert wird (dasselbe Muster wie der Werksreset), und setzt
// `app.setPath("userData", …)`. Alle bestehenden `app.getPath("userData")`-
// Aufrufer bleiben damit unveraendert korrekt; auch die Chromium-Session
// haengt am selben Pfad und ist pro Account getrennt.
//
// Layout unter dem Basis-userData (Electron-Default, z. B.
// ~/Library/Application Support/@ava/desktop):
//   accounts.json             Registry: bekannte Accounts + aktiver
//   shared/                   geraetweit: ollama-managed, whisper
//   accounts/<sub>/           Space eines Users (sub = Keycloak-UUID)
//   accounts/_pending/        Space vor der ersten Anmeldung; wird beim
//                             ersten Login per Rename dem User zugeordnet
//
// Kontowechsel = Neustart. PGlite, Producer, AMQP-Queues, Telegram-
// Polling und LinkedIn-Browser haengen alle am Account; ein Laufzeit-
// Wechsel waere der teuerste und fehleranfaelligste Weg.
//
// Migration (einmalig): existiert noch kein accounts/, wandert der
// komplette bisherige userData-Inhalt per Rename nach accounts/_pending
// (Sekundenbruchteile, keine Kopie) und wird beim naechsten Login dem
// angemeldeten User zugeordnet. Entscheidungen 2026-09-03: ein Tenant je
// User; _pending wird vom ERSTEN Login uebernommen; ein Login mit einem
// anderen sub im Space eines Users bekommt einen frischen Space (der
// fremde Space bleibt unangetastet, wird aber nie sichtbar).

import { app } from "electron";
import { neuStarten } from "./neustart";
import { paths } from "../core/platform";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

export interface AccountIdentity {
  sub: string;
  email: string | null;
  name: string | null;
  tenantId: string | null;
  tenantName?: string | null;
}

export interface AccountRecord extends AccountIdentity {
  lastUsedAt: string;
  /** v0.1.536 — Verzeichnisname des Spaces, falls (noch) nicht = sub.
   *  Nach einer Adoption von _pending bleibt der Space bis zum naechsten
   *  Start unter "_pending" liegen (Stores haben ihn offen); der Boot
   *  benennt ihn dann VOR dem Oeffnen der Stores um. */
  dir?: string;
}

interface Registry {
  version: 1;
  active: string | null;
  accounts: Record<string, AccountRecord>;
  /** Konto geloescht/deaktiviert (docs/PLAN_KONTO_LOESCHEN.md): Spaces, die beim
   *  naechsten Start VOR dem Oeffnen der Stores entfernt werden. */
  entfernen?: Array<{ sub: string; dir: string }>;
}

const PENDING = "_pending";
// 2026-11-06 (Joyce): Chrome for Testing geraeteweit statt je Konto — vorher hielt
// jedes Konto eine eigene Kopie (je rund 380 MB) in einer anderen Fassung.
// "logos": Zwischenspeicher der Firmenlogos (logo-cache.ts), fuer alle Konten des Geraets gleich.
// "register-portal": Abfragebuch fuer handelsregister.de; die Grenze gilt je Anschluss, nicht je Konto.
const SHARED_DIRS = ["ollama-managed", "whisper", "chrome-for-testing", "logos", "register-portal"] as const;
const MIGRATION_MARKER = ".accounts-migrated";
/** Eigene Dateien/Verzeichnisse im Basis-userData, die NICHT verschoben werden. */
const BASE_OWN = new Set(["accounts", "shared", "accounts.json", MIGRATION_MARKER]);

let baseDir = "";
let activeId = PENDING;
let initialized = false;

function log(msg: string): void {
  console.log(`[account-space] ${msg}`);
}

function registryPath(): string {
  return join(baseDir, "accounts.json");
}

function readRegistry(): Registry {
  try {
    if (existsSync(registryPath())) {
      const raw = JSON.parse(readFileSync(registryPath(), "utf8")) as Partial<Registry>;
      return {
        version: 1,
        active: typeof raw.active === "string" ? raw.active : null,
        accounts: raw.accounts && typeof raw.accounts === "object" ? raw.accounts : {},
      };
    }
  } catch (err) {
    console.warn("[account-space] accounts.json unlesbar, Defaults:", err);
  }
  return { version: 1, active: null, accounts: {} };
}

function writeRegistry(r: Registry): void {
  const tmp = `${registryPath()}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(r, null, 2), { mode: 0o600 });
  renameSync(tmp, registryPath());
}

function spaceDir(id: string): string {
  return join(baseDir, "accounts", id);
}

/** Verzeichnis eines Kontos: registriertes `dir` oder sub. */
function dirOf(sub: string, reg?: Registry): string {
  const r = reg ?? readRegistry();
  return spaceDir(r.accounts[sub]?.dir ?? sub);
}

/** Einmalige Migration des flachen Alt-Layouts nach accounts/_pending. */
function migrateLegacyLayout(): void {
  if (existsSync(join(baseDir, MIGRATION_MARKER))) return;
  if (existsSync(join(baseDir, "accounts"))) {
    writeFileSync(join(baseDir, MIGRATION_MARKER), new Date().toISOString());
    return;
  }
  const entries = existsSync(baseDir) ? readdirSync(baseDir) : [];
  const zuVerschieben = entries.filter((e) => !BASE_OWN.has(e));
  mkdirSync(join(baseDir, "shared"), { recursive: true });
  mkdirSync(spaceDir(PENDING), { recursive: true });
  let moved = 0;
  let sharedMoved = 0;
  for (const e of zuVerschieben) {
    const from = join(baseDir, e);
    const to = (SHARED_DIRS as readonly string[]).includes(e)
      ? join(baseDir, "shared", e)
      : join(spaceDir(PENDING), e);
    try {
      renameSync(from, to);
      if ((SHARED_DIRS as readonly string[]).includes(e)) sharedMoved++;
      else moved++;
    } catch (err) {
      console.warn(`[account-space] Migration: ${e} konnte nicht verschoben werden:`, err);
    }
  }
  writeFileSync(join(baseDir, MIGRATION_MARKER), new Date().toISOString());
  log(
    `Alt-Layout migriert: ${moved} Eintraege → accounts/_pending, ${sharedMoved} → shared (Zuordnung zum Konto beim naechsten Login)`,
  );
}

/**
 * BEIM MODUL-LOAD aufrufen, vor jedem Store. Waehlt den Space und
 * biegt userData/sessionData darauf um.
 */
export function initAccountSpace(): void {
  if (initialized) return;
  initialized = true;
  baseDir = app.getPath("userData");
  try {
    mkdirSync(baseDir, { recursive: true });
    migrateLegacyLayout();
    const reg = readRegistry();
    // Konto geloescht/deaktiviert: vorgemerkte Spaces jetzt entfernen (noch keine Stores offen).
    if (reg.entfernen?.length) {
      for (const e of reg.entfernen) {
        try {
          if (e.dir && existsSync(e.dir)) rmSync(e.dir, { recursive: true, force: true });
          log(`Space von ${e.sub} entfernt (Konto geloescht/deaktiviert)`);
        } catch (err) {
          console.warn("[account-space] Space nicht entfernt:", err);
        }
      }
      delete reg.entfernen;
      writeRegistry(reg);
    }
    // Befund Joyce 2026-11-08: Zwei Konten zeigten auf DENSELBEN Space "_pending"
    // (Konto angelegt → ohne Neustart "Konto hinzufuegen" → das neue Konto uebernahm
    // den noch nicht umbenannten Space des ersten, samt Schluesseln, ICP und Radar).
    // Darum jetzt vor allem anderen: Jeder Eintrag mit dir "_pending" bekommt seinen
    // eigenen Ordner, nicht nur der aktive. Beanspruchen mehrere Konten "_pending",
    // gehoert er dem zuerst angelegten (aeltestes lastUsedAt); die anderen bekommen
    // einen frischen Space und richten sich neu ein.
    {
      const anspruch = Object.values(reg.accounts)
        .filter((a) => a.dir === PENDING)
        .sort((a, b) => (a.lastUsedAt < b.lastUsedAt ? -1 : 1));
      if (anspruch.length > 0) {
        const [eigner, ...andere] = anspruch;
        const nach = spaceDir(eigner!.sub);
        if (existsSync(spaceDir(PENDING)) && !existsSync(nach)) {
          try {
            renameSync(spaceDir(PENDING), nach);
            log(`_pending → accounts/${eigner!.sub} (Umbenennung nachgeholt, ${eigner!.email ?? "ohne E-Mail"})`);
          } catch (err) {
            console.warn("[account-space] Umbenennung von _pending fehlgeschlagen:", err);
          }
        }
        // Befund Joyce 2026-11-09: _pending war laengst weg (strategic-it-Konto seit
        // 12.10. auf "_pending"), dann blieb der Eintrag fuer immer haengen und der
        // Kontowechsel brach wortlos ab. Fehlt der Ordner, frischer eigener Space.
        if (!existsSync(spaceDir(PENDING)) && !existsSync(nach)) {
          mkdirSync(nach, { recursive: true });
          log(`_pending von ${eigner!.email ?? eigner!.sub} fehlte → frischer Space accounts/${eigner!.sub}`);
        }
        if (existsSync(nach)) delete reg.accounts[eigner!.sub]!.dir;
        for (const a of andere) {
          delete reg.accounts[a.sub]!.dir;
          if (!existsSync(spaceDir(a.sub))) mkdirSync(spaceDir(a.sub), { recursive: true });
          log(`Konto ${a.email ?? a.sub} teilte sich _pending mit ${eigner!.email ?? eigner!.sub} → eigener, frischer Space`);
        }
        writeRegistry(reg);
      }
    }
    // v0.1.536 — aufgeschobene Umbenennung: Space liegt noch unter
    // "_pending" (Adoption ohne Neustart) → jetzt, vor allen Stores,
    // nach accounts/<sub> verschieben.
    const aktiv = reg.active ? reg.accounts[reg.active] : undefined;
    if (reg.active && aktiv?.dir && aktiv.dir !== reg.active) {
      const von = spaceDir(aktiv.dir);
      const nach = spaceDir(reg.active);
      if (existsSync(von) && !existsSync(nach)) {
        try {
          renameSync(von, nach);
          delete aktiv.dir;
          writeRegistry(reg);
          log(`Space ${aktiv.dir ?? "_pending"} → accounts/${reg.active} umbenannt (aufgeschobene Adoption)`);
        } catch (err) {
          console.warn("[account-space] aufgeschobene Umbenennung fehlgeschlagen:", err);
        }
      } else if (existsSync(nach)) {
        delete aktiv.dir;
        writeRegistry(reg);
      }
    }
    if (reg.active && existsSync(dirOf(reg.active, reg))) {
      activeId = reg.active;
    } else {
      activeId = PENDING;
      if (reg.active) {
        log(`aktiver Account ${reg.active} hat keinen Space mehr → _pending`);
        reg.active = null;
        writeRegistry(reg);
      }
    }
    mkdirSync(activeId === PENDING ? spaceDir(PENDING) : dirOf(activeId), { recursive: true });
    for (const s of SHARED_DIRS) mkdirSync(join(baseDir, "shared", s), { recursive: true });
  } catch (err) {
    console.warn("[account-space] Init fehlgeschlagen, bleibe im Basis-userData:", err);
    return;
  }
  const dir = activeId === PENDING ? spaceDir(PENDING) : dirOf(activeId);
  app.setPath("userData", dir);
  app.setPath("sessionData", dir);
  log(`aktiver Space: ${activeId === PENDING ? "_pending (nicht angemeldet)" : activeId} → ${dir}`);
}

/** Space-Verzeichnis eines Kontos (auch wenn es nicht aktiv ist). */
export function spaceDirFor(sub: string): string {
  return dirOf(sub);
}

/** Basis-userData (Electron-Default), unabhaengig vom aktiven Space. */
function getBaseUserData(): string {
  // Server (Node-Plattform): kein Space-Wechsel, Basis ist AVA_DATA_DIR.
  return baseDir || paths().get("userData");
}

/** Geraeteweites Verzeichnis (ollama-managed, whisper). */
export function getSharedDir(name: (typeof SHARED_DIRS)[number]): string {
  return join(getBaseUserData(), "shared", name);
}

export function getActiveSpaceId(): string {
  return activeId;
}


export function listAccounts(): { active: string | null; accounts: AccountRecord[] } {
  const reg = readRegistry();
  return {
    active: activeId === PENDING ? null : activeId,
    accounts: Object.values(reg.accounts).sort((a, b) => b.lastUsedAt.localeCompare(a.lastUsedAt)),
  };
}

function writeIdentity(id: AccountIdentity): void {
  try {
    writeFileSync(
      join(dirOf(id.sub), "identity.json"),
      JSON.stringify({ ...id, lastSignInAt: new Date().toISOString() }, null, 2),
      { mode: 0o600 },
    );
  } catch (err) {
    console.warn("[account-space] identity.json nicht schreibbar:", err);
  }
}

/** O2 — Tenant in identity.json + Registry nachziehen (Wechsel erkannt). */
export function updateIdentityTenant(tenantId: string | null, tenantName: string | null): void {
  const id = readIdentity();
  if (!id) return;
  writeIdentity({ ...id, tenantId, tenantName });
  try {
    const reg = readRegistry();
    const acc = reg.accounts[id.sub];
    if (acc) {
      acc.tenantId = tenantId;
      acc.tenantName = tenantName;
      writeRegistry(reg);
    }
  } catch (err) {
    console.warn("[account-space] Registry-Tenant nicht aktualisiert:", err);
  }
}

export function readIdentity(): (AccountIdentity & { lastSignInAt?: string }) | null {
  if (activeId === PENDING) return null;
  try {
    const p = join(dirOf(activeId), "identity.json");
    if (!existsSync(p)) return null;
    return JSON.parse(readFileSync(p, "utf8")) as AccountIdentity & { lastSignInAt?: string };
  } catch {
    return null;
  }
}

function relaunch(): void {
  neuStarten();
}

/**
 * Nach erfolgreicher Anmeldung aufrufen. Entscheidet:
 *   - aktiver Space ist _pending      → per Rename dem User zuordnen, Neustart
 *   - aktiver Space gehoert diesem sub → Identitaet/Registry aktualisieren
 *   - aktiver Space gehoert einem ANDEREN sub → Identitaets-Sperre: neuen
 *     Space registrieren, Neustart hinein (fremder Space bleibt unberuehrt)
 * Liefert "relaunching", wenn ein Neustart ausgeloest wird (Aufrufer
 * sollte dann nichts mehr tun).
 */
export function handleSignedIn(id: AccountIdentity, opts: { relaunchDelayMs?: number } = {}): "ok" | "relaunching" {
  const reg = readRegistry();
  const now = new Date().toISOString();

  if (activeId === id.sub) {
    // O2/O5 (2026-09-04) — Der Tenant in identity.json kommt vom Gateway-
    // Abgleich (organisation.ts). Ein Token ohne tenant_id-Claim darf ihn
    // nicht auf null zuruecksetzen, sonst meldet der naechste Abgleich
    // wieder einen „Wechsel" → Neustart-Schleife.
    const alt = readIdentity();
    const merged: AccountIdentity = {
      ...id,
      tenantId: id.tenantId ?? alt?.tenantId ?? null,
      tenantName: id.tenantName ?? alt?.tenantName ?? null,
    };
    reg.accounts[id.sub] = { ...merged, lastUsedAt: now };
    reg.active = id.sub;
    writeRegistry(reg);
    writeIdentity(merged);
    return "ok";
  }
  reg.accounts[id.sub] = { ...id, lastUsedAt: now };

  // _pending gehoert schon einem anderen Konto (Umbenennung steht noch aus)? Dann
  // nie uebernehmen, sondern eigener Space + Neustart (Befund 2026-11-08).
  const pendingBelegt = Object.values(reg.accounts).some((a) => a.sub !== id.sub && a.dir === PENDING);
  if (activeId === PENDING && !pendingBelegt) {
    const ziel = spaceDir(id.sub);
    if (!existsSync(ziel)) {
      // v0.1.536 — Adoption OHNE Neustart (User-Befund: nach der
      // Registrierung startete AVA neu). Die Stores haben _pending offen,
      // ein Rename jetzt waere unsicher — also nur die Zuordnung in die
      // Registry schreiben; der naechste Start benennt um.
      reg.accounts[id.sub] = { ...reg.accounts[id.sub]!, dir: PENDING };
      reg.active = id.sub;
      writeRegistry(reg);
      activeId = id.sub;
      writeIdentity(id);
      log(`_pending diesem Konto zugeordnet (${id.email ?? "ohne E-Mail"}) — kein Neustart, Umbenennung beim naechsten Start`);
      return "ok";
    }
    // Der User hat schon einen Space (z. B. nach "Konto hinzufuegen" doch
    // das alte gewaehlt): _pending bleibt liegen, Neustart in den Space.
    log(`accounts/${id.sub} existiert bereits, _pending bleibt unbenutzt → Neustart`);
  } else {
    log(`Identitaets-Sperre: Space ${activeId} gehoert nicht zu ${id.sub}${pendingBelegt ? " (_pending gehoert einem anderen Konto)" : ""} → eigener Space, Neustart`);
    mkdirSync(spaceDir(id.sub), { recursive: true });
    // v0.1.535 — ein fremdes Token darf im Space des anderen Kontos nicht
    // liegen bleiben (sonst Endlosschleife: Wechsel → stille Anmeldung
    // als falsches Konto → Sperre → zurueck). Der Space meldet sich beim
    // naechsten Wechsel einmal ueber das vorbefuellte Formular neu an.
    try {
      rmSync(join(spaceDir(activeId), "auth.bin"), { force: true });
      log(`fremdes auth.bin aus Space ${activeId} entfernt`);
    } catch {
      /* best-effort */
    }
  }
  reg.active = id.sub;
  writeRegistry(reg);
  // identity.json in den ZIEL-Space schreiben (activeId zeigt noch auf den alten).
  try {
    writeFileSync(
      join(spaceDir(id.sub), "identity.json"),
      JSON.stringify({ ...id, lastSignInAt: now }, null, 2),
      { mode: 0o600 },
    );
  } catch {
    /* best-effort */
  }
  setTimeout(relaunch, opts.relaunchDelayMs ?? 800);
  return "relaunching";
}

/** Zu einem bekannten Account wechseln (Neustart). */
export function switchAccount(sub: string): boolean {
  const reg = readRegistry();
  if (!reg.accounts[sub]) return false;
  if (sub === activeId) return true;
  // Fehlt der Space (z. B. haengender "_pending"-Eintrag), nicht wortlos abbrechen:
  // frischer eigener Space, das Konto meldet sich dort einmal neu an (Befund 2026-11-09).
  if (!existsSync(dirOf(sub, reg))) {
    if (!/^[A-Za-z0-9._-]+$/.test(sub)) return false;
    delete reg.accounts[sub]!.dir;
    mkdirSync(spaceDir(sub), { recursive: true });
    log(`Space von ${reg.accounts[sub]!.email ?? sub} fehlte → frischer Space`);
  }
  reg.active = sub;
  reg.accounts[sub] = { ...reg.accounts[sub], lastUsedAt: new Date().toISOString() };
  writeRegistry(reg);
  log(`Wechsel zu ${sub} → Neustart`);
  setTimeout(relaunch, 300);
  return true;
}

/** "Anderes Konto hinzufuegen": frischen _pending-Space aktivieren und
 *  neu starten; die Anmeldung dort ordnet ihn dem neuen User zu. */
export function startNewAccount(): void {
  const reg = readRegistry();
  reg.active = null;
  writeRegistry(reg);
  mkdirSync(spaceDir(PENDING), { recursive: true });
  // Merker fuer auth: beim naechsten Login prompt=login erzwingen, damit
  // Keycloak nicht stillschweigend die bestehende SSO-Session nimmt.
  try {
    writeFileSync(join(spaceDir(PENDING), ".force-login-prompt"), "1");
  } catch {
    /* best-effort */
  }
  log("neues Konto: _pending aktiviert → Neustart");
  setTimeout(relaunch, 300);
}

/**
 * T2 — Konto samt lokalem Space vom Geraet entfernen. Nur fuer NICHT
 * aktive Konten (der aktive Space hat offene PGlite-/Datei-Handles).
 * Loescht Keys, Chats, Profil, Integrationen dieses Kontos endgueltig;
 * Remote-Daten bleiben unberuehrt.
 */
export function removeAccount(sub: string): { ok: boolean; grund?: string } {
  if (sub === activeId) return { ok: false, grund: "aktives Konto kann nicht entfernt werden" };
  if (sub === PENDING || !/^[A-Za-z0-9._-]+$/.test(sub)) return { ok: false, grund: "ungueltige Konto-ID" };
  const reg = readRegistry();
  try {
    const d = dirOf(sub, reg);
    if (existsSync(d)) rmSync(d, { recursive: true, force: true });
  } catch (err) {
    return { ok: false, grund: err instanceof Error ? err.message : String(err) };
  }
  delete reg.accounts[sub];
  if (reg.active === sub) reg.active = null;
  writeRegistry(reg);
  log(`Konto ${sub} vom Geraet entfernt`);
  return { ok: true };
}

/**
 * Konto geloescht oder deaktiviert (docs/PLAN_KONTO_LOESCHEN.md): Space beim
 * naechsten Start entfernen, Konto aus der Liste nehmen und neu starten. Funktioniert
 * auch fuer das AKTIVE Konto (removeAccount nicht, weil dessen Dateien offen sind).
 */
export function kontoNachLoeschungEntfernen(sub: string): { ok: boolean; grund?: string } {
  if (sub === PENDING || !/^[A-Za-z0-9._-]+$/.test(sub)) return { ok: false, grund: "ungueltige Konto-ID" };
  const reg = readRegistry();
  const dir = dirOf(sub, reg);
  reg.entfernen = [...(reg.entfernen ?? []).filter((e) => e.sub !== sub), { sub, dir }];
  delete reg.accounts[sub];
  const warAktiv = reg.active === sub || activeId === sub;
  if (reg.active === sub) reg.active = null;
  writeRegistry(reg);
  log(`Konto ${sub} zum Entfernen vorgemerkt${warAktiv ? " (aktiv → Neustart)" : ""}`);
  if (warAktiv) setTimeout(relaunch, 300);
  else {
    // Nicht aktiv: sofort loeschen geht (keine offenen Dateien).
    try {
      if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
      const r2 = readRegistry();
      r2.entfernen = (r2.entfernen ?? []).filter((e) => e.sub !== sub);
      writeRegistry(r2);
    } catch {
      /* dann beim naechsten Start */
    }
  }
  return { ok: true };
}

export function consumeForceLoginPrompt(): boolean {
  const p = join(spaceDir(activeId), ".force-login-prompt");
  if (!existsSync(p)) return false;
  try {
    renameSync(p, `${p}.used`);
  } catch {
    /* ignore */
  }
  return true;
}

/**
 * Alte Konto-Kopien eines geraeteweiten Verzeichnisses entfernen (z. B.
 * chrome-for-testing je Konto aus Fassungen vor 2026-11-06). Best-effort.
 */
export async function raeumeKontoKopien(name: (typeof SHARED_DIRS)[number]): Promise<number> {
  const { rm, readdir } = await import("node:fs/promises");
  const basis = getBaseUserData();
  let n = 0;
  let konten: string[] = [];
  try {
    konten = await readdir(join(basis, "accounts"));
  } catch {
    return 0;
  }
  for (const k of konten) {
    const ziel = join(basis, "accounts", k, name);
    if (!existsSync(ziel)) continue;
    await rm(ziel, { recursive: true, force: true }).then(() => { n += 1; }).catch(() => undefined);
  }
  return n;
}
