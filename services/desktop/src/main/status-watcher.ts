// Firmenstatus-Waechter: meldet, wenn eine Firma des Nutzers ("Meine Firmen")
// insolvent wird, geloescht wird, eine Loeschung angekuendigt ist oder in
// Liquidation geht. Quelle: /v1/companies/matrix (registerStatus,
// insolvencyStatus aus master-data). Snapshot je Firma unter
// userData/status-watcher.json; jede Aenderung meldet genau einmal
// (sourceRef = status:<companyId>:<schluessel>). Beim Erstlauf werden
// bestehende Warnungen einmalig gemeldet, damit nichts unbemerkt bleibt.
// Bringt ein Lauf mehr als SAMMELN_AB Warnungen, kommt eine Meldung mit Liste.
//
// B32 (2026-12-25): Bis v0.1.1021 las der Waechter `items` und blaetterte mit `page`;
// die Route liefert `companies` und heisst `pageNumber`. Er pruefte deshalb seit dem
// 15.09. keine einzige Firma, ohne dass es auffiel. Eine Antwort ohne `companies` ist
// jetzt ein Fehler im Protokoll, und jeder Lauf steht dort mit der Zahl der Firmen.

import { paths } from "../core/platform";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Alert } from "../shared/types";
import { firmenStatusWarnungen, landText, type StatusWarnung } from "./firmen-status";
import { featureEnabled } from "./org-policy";

const TICK_MS = 6 * 60 * 60_000;
const FIRST_TICK_MS = 2 * 60_000;
const SEITE = 200;
const SEITEN_MAX = 100; // 20.000 Firmen
/** Mehr Warnungen in einem Lauf kommen als eine Sammelmeldung. */
const SAMMELN_AB = 3;
/** So viele Firmen nennt die Sammelmeldung einzeln (eine Telegram-Nachricht fasst 4.096 Zeichen). */
const SAMMEL_ZEILEN = 25;

type MatrixRow = { companyId: string; name: string; zustand?: "aktiv" | "ruhend"; registerStatus?: string; insolvencyStatus?: string; country?: string; registerType?: string; registerNumber?: string; gesellschafterStand?: string | null };

type Beteiligung = { typ: "PERSON" | "FIRMA"; personName: string | null; gesellschafterFirmaText: string | null; gesellschafterCompanyId: string | null; prozent: number | null };
type Veraenderungen = { vorherigeListeDatum: string; neu: Beteiligung[]; weg: Beteiligung[]; geaendert: Array<{ vorher: Beteiligung; nachher: Beteiligung }> };

export interface StatusWatcherDeps {
  gatewayRequest: <T>(path: string) => Promise<T>;
  isSignedIn: () => boolean;
  tenantId: () => string | null;
  addAlert: (input: { companyId: string; companyName: string; kind: Alert["kind"]; severity: Alert["severity"]; headline: string; rationale: string; sourceRef: string; firmen?: string[] }) => Alert | null;
  notify: (alert: Alert) => void;
  audit: (entry: { summary: string; severity: "info" | "warning"; metadata: Record<string, unknown> }) => void;
}

type Snapshot = Record<string, string>; // companyId → "reg|ins"

export class StatusWatcher {
  private timer: NodeJS.Timeout | null = null;
  private readonly path: string;
  private running = false;

  constructor(private readonly deps: StatusWatcherDeps, dir?: string) {
    this.path = join(dir ?? paths().get("userData"), "status-watcher.json");
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    setTimeout(() => void this.tick(), FIRST_TICK_MS);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Manuell (Chat-Tool, Einstellungen). */
  async pruefeJetzt(): Promise<{ geprueft: number; gemeldet: number }> {
    return this.tick(true);
  }

  private load(): Snapshot {
    try {
      return existsSync(this.path) ? (JSON.parse(readFileSync(this.path, "utf8")) as Snapshot) : {};
    } catch {
      return {};
    }
  }

  private persist(s: Snapshot): void {
    try {
      writeFileSync(this.path, JSON.stringify(s), "utf8");
    } catch {
      /* best-effort */
    }
  }

  /** Alle Firmen des Nutzers. Wirft, wenn eine Seite fehlt: Ein halber Stand wuerde Wechsel verschlucken. */
  private async ladeFirmen(): Promise<MatrixRow[]> {
    const rows: MatrixRow[] = [];
    for (let seite = 1; seite <= SEITEN_MAX; seite++) {
      const r = await this.deps.gatewayRequest<{ companies?: MatrixRow[] }>(`/v1/companies/matrix?pageNumber=${seite}&pageSize=${SEITE}`);
      if (!Array.isArray(r?.companies)) throw new Error("Antwort ohne Firmenliste");
      rows.push(...r.companies);
      if (r.companies.length < SEITE) break;
    }
    return rows;
  }

  private async tick(manuell = false): Promise<{ geprueft: number; gemeldet: number }> {
    if (this.running || !this.deps.isSignedIn()) return { geprueft: 0, gemeldet: 0 };
    this.running = true;
    try {
      const alt = this.load();
      const erstlauf = Object.keys(alt).length === 0;
      let rows: MatrixRow[];
      try {
        rows = await this.ladeFirmen();
      } catch (err) {
        const grund = err instanceof Error ? err.message : String(err);
        this.deps.audit({ summary: "Firmenstatus nicht geprüft: Firmenliste nicht geladen", severity: "warning", metadata: { grund } });
        return { geprueft: 0, gemeldet: 0 };
      }
      const neu: Snapshot = {};
      let gemeldet = 0;
      const faellig: Array<{ row: MatrixRow; warnungen: StatusWarnung[] }> = [];
      for (const row of rows) {
        // P10: ruhende Firmen melden nichts.
        if (!row.companyId || row.zustand === "ruhend") continue;
        const warnungen = firmenStatusWarnungen({ name: row.name, registerStatus: row.registerStatus, insolvencyStatus: row.insolvencyStatus, country: row.country });
        neu[row.companyId] = warnungen.map((w) => w.schluessel).join(",") || "ok";
        // Nur neue Schluessel melden. Entwarnung: still (Status in der App sichtbar).
        const vorher = new Set((alt[row.companyId] ?? "").split(","));
        const frisch = warnungen.filter((w) => !vorher.has(w.schluessel));
        if (frisch.length > 0) faellig.push({ row, warnungen: frisch });
      }
      if (faellig.length > SAMMELN_AB) {
        if (this.meldeGesammelt(faellig)) gemeldet += faellig.length;
      } else {
        for (const f of faellig) if (this.melde(f.row, f.warnungen)) gemeldet++;
      }
      // Firmen-Verflechtungen (docs/PLAN_VERFLECHTUNGEN.md §7 V7): Gesellschafterwechsel.
      // Der Schluessel "<listeDatum>|<Hash>" kommt aus master-data; aendert er sich,
      // holen wir die Veraenderungen (neu, weggefallen, andere Quote) und melden einmal.
      if (featureEnabled("verflechtungen")) {
        for (const row of rows) {
          if (!row.companyId || row.zustand === "ruhend") continue;
          const gk = `g:${row.companyId}`;
          const stand = row.gesellschafterStand ?? "";
          neu[gk] = stand;
          if (!stand || alt[gk] === stand) continue;
          if (!alt[gk]) continue; // erste Liste ist kein Wechsel
          // Dieselbe Liste neu gelesen oder nur aeltere Listen dazugekommen: kein Wechsel. Gemeldet wird
          // erst eine Liste mit neuerem Datum (Schluessel "<listeDatum>|<Hash>").
          if (stand.split("|")[0]! <= alt[gk]!.split("|")[0]!) continue;
          if (await this.meldeGesellschafterwechsel(row)) gemeldet++;
        }
      }
      this.persist(neu);
      this.deps.audit({ summary: `Firmenstatus geprüft: ${rows.length} Firmen, ${gemeldet} mit neuer Warnung oder neuen Gesellschaftern`, severity: "info", metadata: { firmen: rows.length, gemeldet, erstlauf, manuell } });
      return { geprueft: rows.length, gemeldet };
    } finally {
      this.running = false;
    }
  }

  private async meldeGesellschafterwechsel(row: MatrixRow): Promise<boolean> {
    let v: Veraenderungen | null = null;
    try {
      const r = await this.deps.gatewayRequest<{ veraenderungen?: Veraenderungen | null }>(`/v1/companies/${encodeURIComponent(row.companyId)}/shareholders`);
      v = r.veraenderungen ?? null;
    } catch {
      return false;
    }
    if (!v || (v.neu.length === 0 && v.weg.length === 0 && v.geaendert.length === 0)) return false;
    const nenne = (b: Beteiligung) => `${b.typ === "FIRMA" ? (b.gesellschafterFirmaText ?? b.gesellschafterCompanyId ?? "Firma") : (b.personName ?? "Person")}${b.prozent != null ? ` (${b.prozent.toLocaleString("de-DE", { maximumFractionDigits: 1 })} %)` : ""}`;
    const zeilen = [
      ...v.neu.map((b) => `- Neu: ${nenne(b)}`),
      ...v.weg.map((b) => `- Ausgeschieden: ${nenne(b)}`),
      ...v.geaendert.map((g) => `- Geändert: ${nenne(g.nachher)}, vorher ${g.vorher.prozent != null ? `${g.vorher.prozent.toLocaleString("de-DE", { maximumFractionDigits: 1 })} %` : "ohne Quote"}`),
    ];
    const alert = this.deps.addAlert({
      companyId: row.companyId,
      companyName: row.name,
      kind: "profile-change",
      severity: v.weg.length > 0 ? "warn" : "info",
      headline: `Gesellschafterwechsel: ${row.name}`.slice(0, 120),
      rationale: [
        `**${row.name}** (${row.companyId})`,
        "",
        `Neue Gesellschafterliste im Handelsregister (vorher Liste vom ${new Date(v.vorherigeListeDatum).toLocaleDateString("de-DE")}).`,
        "",
        ...zeilen,
        "",
        "Quelle: Gesellschafterliste aus dem Registerordner, gelesen mit deinem KI-Modell. Details im Reiter Verflechtungen der Firma.",
      ].join("\n"),
      sourceRef: `gesellschafter:${row.companyId}:${row.gesellschafterStand ?? ""}`,
    });
    if (!alert) return false;
    this.deps.notify(alert);
    return true;
  }

  /** Eine Meldung fuer viele Firmen: beim ersten Lauf und nach einem groesseren Import. */
  private meldeGesammelt(faellig: Array<{ row: MatrixRow; warnungen: StatusWarnung[] }>): boolean {
    const dringend = (f: { warnungen: StatusWarnung[] }): boolean => f.warnungen[0]?.stufe === "urgent";
    const sortiert = [...faellig].sort((a, b) => Number(dringend(b)) - Number(dringend(a)) || a.row.name.localeCompare(b.row.name, "de"));
    const zeilen = sortiert.slice(0, SAMMEL_ZEILEN).map((f) => `- [${f.row.name.replace(/[[\]]/g, "")}](company:${f.row.companyId}): ${f.warnungen.map((w) => w.kurz).join(", ")}`);
    const rest = sortiert.length - zeilen.length;
    const schluessel = sortiert.map((f) => `${f.row.companyId}:${f.warnungen.map((w) => w.schluessel).join(",")}`).sort().join("|");
    const alert = this.deps.addAlert({
      companyId: "",
      companyName: "",
      kind: "status",
      severity: sortiert.some(dringend) ? "urgent" : "warn",
      headline: `Firmenstatus: Warnungen bei ${sortiert.length} deiner Firmen`,
      rationale: [
        "Bei diesen Firmen steht im Register oder in den Insolvenzbekanntmachungen etwas, das du vor einer Ansprache wissen solltest:",
        "",
        ...zeilen,
        ...(rest > 0 ? ["", `Dazu ${rest} weitere. Der Status steht auch in „Meine Firmen“ an jeder Firma.`] : []),
        "",
        "Das kann auch schon länger zurückliegen. Ab jetzt melde ich jede neue Änderung.",
      ].join("\n"),
      sourceRef: `status-sammlung:${createHash("sha1").update(schluessel).digest("hex").slice(0, 16)}`,
      firmen: sortiert.map((f) => f.row.companyId),
    });
    if (!alert) return false;
    this.deps.notify(alert);
    return true;
  }

  private melde(row: MatrixRow, warnungen: StatusWarnung[]): boolean {
    const schwerste = warnungen[0];
    if (!schwerste) return false;
    const severity: Alert["severity"] = schwerste.stufe === "urgent" ? "urgent" : "warn";
    const headline = `${schwerste.kurz.charAt(0).toUpperCase()}${schwerste.kurz.slice(1)}: ${row.name}`.slice(0, 120);
    const land = landText(row);
    const quelle =
      row.country === "AT"
        ? "Quelle: Firmenbuch (JustizOnline) und Ediktsdatei über das Register-Delta."
        : row.country === "CH"
          ? "Quelle: Handelsregister (Zefix) und Schweizerisches Handelsamtsblatt über das Register-Delta."
          : row.country === "NO"
            ? "Quelle: Enhetsregisteret (Brønnøysundregistrene) über das Register-Delta."
          : row.country === "FI"
            ? "Quelle: Kaupparekisteri (PRH Open Data) über das Register-Delta."
          : row.country === "UK"
            ? "Quelle: Companies House und The Gazette über das Register-Delta."
            : "Quelle: Handelsregister und Insolvenzbekanntmachungen über das Register-Delta.";
    const rationale = [
      `**${row.name}** (${row.companyId})`,
      ...(land ? [land] : []),
      "",
      ...warnungen.map((w) => `- ${w.text}`),
      "",
      `${quelle} Prüfe vor Ansprache, Angebot oder größerem Projekt die Details in den Firmendetails.`,
    ].join("\n");
    const alert = this.deps.addAlert({
      companyId: row.companyId,
      companyName: row.name,
      kind: "status",
      severity,
      headline,
      rationale,
      sourceRef: `status:${row.companyId}:${warnungen.map((w) => w.schluessel).join(",")}`,
    });
    if (!alert) return false;
    this.deps.notify(alert);
    return true;
  }
}
