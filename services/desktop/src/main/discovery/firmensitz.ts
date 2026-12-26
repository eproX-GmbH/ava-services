// Sitz der eigenen Firma: Dort sucht der Radar, wenn im Idealkundenprofil kein Ort steht (B33).
//
// Quelle ist das Impressum der eigenen Website, ohne KI. Welche Website das ist, weiss die
// Start-Analyse (dort nennt sie auch, wer sich mit Gmail angemeldet hat), sonst die Domain der
// Anmelde-Adresse. Den Ortsnamen liefert die Postleitzahl: Aus dem Fliesstext gelesen wird
// „32545 Bad Oeynhausen“ zu „Bad“. Ohne eindeutigen Ort bleibt der Sitz unbekannt, und das Radar
// fragt nach einem; raten wuerde in der falschen Gegend suchen.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { paths } from "../../core/platform";
import type { GatewayClient } from "../agent/gateway-client";
import type { EigenerSitz } from "../agent/icp-store";
import { istFreemail } from "../../shared/freemail";
import { keineFirmenDomain } from "./keine-firmenseite";
import { ortMitLandText, type RadarLand } from "./land";
import { ortAusImpressum } from "./ort-impressum";
import { domainFromUrl } from "./scan";

/** Firmen ziehen selten um: so lange gilt ein gelesener Sitz, danach wird im Hintergrund nachgesehen. */
const GILT_MS = 30 * 24 * 3600_000;
/** Kein Impressum gefunden oder offline: nicht bei jedem Takt neu versuchen. */
const NEUER_VERSUCH_MS = 3600_000;

const LAND_VIERSTELLIG: Readonly<Record<string, RadarLand>> = { at: "AT", ch: "CH", no: "NO" };

export interface FirmensitzDeps {
  gateway: Pick<GatewayClient, "request">;
  /** Anmelde-Adresse; null = nicht angemeldet. */
  email: () => string | null;
  /** Im Test ersetzbar. */
  impressum?: typeof ortAusImpressum;
  dir?: string;
}

export class Firmensitz implements EigenerSitz {
  private readonly datei: string;
  private stand: { ort: string; am: string } | null | undefined;
  private laufend: Promise<string | null> | null = null;
  private versucht = 0;

  constructor(private readonly deps: FirmensitzDeps) {
    this.datei = join(deps.dir ?? join(paths().get("userData"), "discovery"), "firmensitz.json");
  }

  ort(): string | null {
    if (this.stand === undefined) {
      try {
        const roh = JSON.parse(readFileSync(this.datei, "utf8")) as { ort?: unknown; am?: unknown };
        this.stand = typeof roh.ort === "string" && roh.ort.trim() && typeof roh.am === "string" ? { ort: roh.ort.trim(), am: roh.am } : null;
      } catch {
        this.stand = null;
      }
    }
    return this.stand?.ort ?? null;
  }

  /** Bekannter Sitz sofort, sonst jetzt nachlesen. Wirft nie. */
  ermitteln(jetzt = Date.now()): Promise<string | null> {
    if (this.laufend) return this.laufend;
    const alt = this.ort();
    if ((alt && jetzt - Date.parse(this.stand!.am) < GILT_MS) || jetzt - this.versucht < NEUER_VERSUCH_MS || !this.deps.email()) return Promise.resolve(alt);
    this.versucht = jetzt;
    this.laufend = this.nachlesen()
      .then((ort) => {
        if (ort) this.merken(ort, jetzt);
        return ort ?? alt;
      })
      .catch((err) => {
        console.warn("[radar] Firmensitz nicht ermittelt:", err instanceof Error ? err.message : err);
        return alt;
      })
      .finally(() => (this.laufend = null));
    return alt ? Promise.resolve(alt) : this.laufend;
  }

  private merken(ort: string, jetzt: number): void {
    this.stand = { ort, am: new Date(jetzt).toISOString() };
    try {
      mkdirSync(dirname(this.datei), { recursive: true });
      writeFileSync(this.datei, JSON.stringify(this.stand), "utf8");
    } catch (err) {
      console.warn("[radar] Firmensitz nicht gespeichert:", err);
    }
  }

  private async nachlesen(): Promise<string | null> {
    const domain = await this.eigeneWebsite();
    if (!domain) return null;
    const treffer = await (this.deps.impressum ?? ortAusImpressum)(domain);
    if (!treffer) return null;
    const endung = domain.slice(domain.lastIndexOf(".") + 1);
    const land: RadarLand | undefined = treffer.plz.length === 5 ? (endung === "fi" ? "FI" : "DE") : LAND_VIERSTELLIG[endung];
    if (!land) return null;
    // Name und Postleitzahl zusammen sind sicher; sonst gilt die Postleitzahl, zuletzt der Name allein.
    const nachName = await this.nachschlagen(treffer.ort, land);
    const ort =
      nachName && !nachName.plz.includes(treffer.plz) ? ((await this.nachschlagen(treffer.plz, land)) ?? nachName) : (nachName ?? (await this.nachschlagen(treffer.plz, land)));
    return ort ? ortMitLandText(ort.name, land) : null;
  }

  private async eigeneWebsite(): Promise<string | null> {
    const start = await this.deps.gateway
      .request<{ stand: { website?: string | null; domain?: string | null } | null }>("/v1/onboarding/start")
      .then((r) => r.stand)
      .catch(() => null);
    for (const x of [start?.website, start?.domain, this.deps.email()?.split("@")[1]]) {
      const d = domainFromUrl(x);
      if (d && !istFreemail(d) && !keineFirmenDomain(d)) return d;
    }
    return null;
  }

  /** Ortsname oder Postleitzahl im Ortsverzeichnis; null, wenn es sie so nicht kennt (ein Namensanfang genuegt nicht). */
  private async nachschlagen(gesucht: string, land: RadarLand): Promise<{ name: string; plz: string[] } | null> {
    try {
      const qs = new URLSearchParams({ near: gesucht, radiusKm: "1", country: land });
      const { origin } = await this.deps.gateway.request<{ origin: { name: string; plz?: string[] } }>(`/v1/geo/places?${qs.toString()}`);
      const plz = origin.plz ?? [];
      return plz.includes(gesucht) || origin.name.toLowerCase() === gesucht.toLowerCase() ? { name: origin.name, plz } : null;
    } catch {
      return null;
    }
  }
}
