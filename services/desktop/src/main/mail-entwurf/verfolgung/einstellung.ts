// Einstellung der Verfolgung (docs/PLAN_KONTAKTSTRECKE.md, E3): Opt-in je Konto.
// userData/mail-entwurf/verfolgung/einstellung.json; im Chat ueber das Werkzeug
// mail_verfolgung aenderbar. Standard ist aus.

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as yup from "yup";
import { paths } from "../../../core/platform";
import type { PostfachStand } from "../../../shared/mail-entwurf";
import { VERFOLGUNG_TAKT, type VerfolgungEinstellung } from "../../../shared/mail-verfolgung";
import { POSTFACH_ANBIETER } from "../postfach";

const STANDARD: VerfolgungEinstellung = { an: false, linkedin: false, taktMinuten: VERFOLGUNG_TAKT.standard, konto: null, eingeschaltetAm: null };

const SCHEMA = yup
  .object({
    an: yup.boolean().default(false),
    linkedin: yup.boolean().default(false),
    taktMinuten: yup.number().min(VERFOLGUNG_TAKT.min).max(VERFOLGUNG_TAKT.max).default(VERFOLGUNG_TAKT.standard),
    konto: yup.string().max(600).nullable().default(null),
    eingeschaltetAm: yup.string().max(40).nullable().default(null),
  })
  .noUnknown(true);

/** Takt in die erlaubte Spanne bringen (5 bis 120 Minuten). */
export function taktBegrenzen(minuten: number): number {
  if (!Number.isFinite(minuten)) return VERFOLGUNG_TAKT.standard;
  return Math.min(VERFOLGUNG_TAKT.max, Math.max(VERFOLGUNG_TAKT.min, Math.round(minuten)));
}

export class VerfolgungEinstellungen {
  private readonly pfad: string;

  constructor(private readonly dir: string) {
    this.pfad = join(dir, "einstellung.json");
  }

  lesen(): VerfolgungEinstellung {
    try {
      if (!existsSync(this.pfad)) return { ...STANDARD };
      const e = SCHEMA.validateSync(JSON.parse(readFileSync(this.pfad, "utf8")), { stripUnknown: true });
      return { an: e.an, linkedin: e.linkedin, taktMinuten: taktBegrenzen(e.taktMinuten), konto: e.konto, eingeschaltetAm: e.eingeschaltetAm };
    } catch {
      // Unlesbar heisst aus: Lesen im Postfach braucht eine eindeutige Zustimmung.
      return { ...STANDARD };
    }
  }

  schreiben(patch: Partial<VerfolgungEinstellung>): VerfolgungEinstellung {
    const alt = this.lesen();
    const neu: VerfolgungEinstellung = {
      an: patch.an ?? alt.an,
      linkedin: patch.linkedin ?? alt.linkedin,
      taktMinuten: taktBegrenzen(patch.taktMinuten ?? alt.taktMinuten),
      konto: patch.konto !== undefined ? patch.konto : alt.konto,
      eingeschaltetAm: patch.eingeschaltetAm !== undefined ? patch.eingeschaltetAm : alt.eingeschaltetAm,
    };
    mkdirSync(this.dir, { recursive: true });
    const tmp = `${this.pfad}.tmp`;
    writeFileSync(tmp, JSON.stringify(neu, null, 2), { encoding: "utf8", mode: 0o600 });
    renameSync(tmp, this.pfad);
    return neu;
  }
}

/** Einstellung des angemeldeten Kontos. */
export function verfolgungEinstellungen(): VerfolgungEinstellungen {
  return new VerfolgungEinstellungen(join(paths().get("userData"), "mail-entwurf", "verfolgung"));
}

const MICROSOFT_HOST_RE = /(^|\.)(office365\.com|outlook\.com|hotmail\.com|live\.com|outlook\.de)$/i;

export const NICHT_VERFUEGBAR_MICROSOFT = "Für Microsoft 365 und Outlook.com ist die Verfolgung nicht verfügbar.";
export const NICHT_VERFUEGBAR_OHNE_POSTFACH =
  "Die Verfolgung braucht das Entwurfs-Postfach. Richte es zuerst in den Einstellungen unter „Mail-Entwürfe“ ein. " + NICHT_VERFUEGBAR_MICROSOFT;

/**
 * Geht die Verfolgung mit diesem Entwurfs-Postfach? `konto` bindet Zustimmung und
 * Fortschritt an genau dieses Postfach.
 */
export function verfolgungVerfuegbar(stand: PostfachStand): { ok: true; konto: string } | { ok: false; grund: string } {
  if (!stand.eingerichtet) return { ok: false, grund: NICHT_VERFUEGBAR_OHNE_POSTFACH };
  const anbieter = POSTFACH_ANBIETER.find((a) => a.id === stand.anbieter);
  if (anbieter?.gesperrt || MICROSOFT_HOST_RE.test(stand.host.trim())) return { ok: false, grund: NICHT_VERFUEGBAR_MICROSOFT };
  return { ok: true, konto: `${stand.benutzer.trim().toLowerCase()}|${stand.host.trim().toLowerCase()}` };
}
