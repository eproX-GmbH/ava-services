// Zeitraum einer Rueckschau (heute_verlauf, workflow_laeufe): entweder die letzten N Tage oder
// von/bis als Kalendertage, jeweils Ortszeit des Rechners. „Letzte 7 Tage“ beginnt um 00:00 Uhr
// des Tages vor sieben Tagen, damit der erste Tag ganz dabei ist.

import * as yup from "yup";
import { inTagenAb } from "../../shared/heute-termine";

const TAG_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
export const ZEITRAUM_TAGE = 7;

export const ZEITRAUM_FELDER = {
  tage: yup.number().integer().min(1).max(365).optional(),
  von: yup.string().trim().matches(TAG_RE, "von im Format JJJJ-MM-TT").optional(),
  bis: yup.string().trim().matches(TAG_RE, "bis im Format JJJJ-MM-TT").optional(),
};

export const ZEITRAUM_PARAMETER = {
  tage: { type: "integer", minimum: 1, maximum: 365, description: `Die letzten N Tage (Standard ${ZEITRAUM_TAGE}); gilt nicht zusammen mit von` },
  von: { type: "string", description: "Erster Tag, JJJJ-MM-TT" },
  bis: { type: "string", description: "Letzter Tag einschließlich, JJJJ-MM-TT; leer = bis jetzt" },
} as const;

function tag(s: string | undefined, plus = 0): number | null {
  const m = TAG_RE.exec(s ?? "");
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + plus, 0, 0, 0, 0).getTime() : null;
}

export function zeitraumAus(a: { tage?: number; von?: string; bis?: string }, jetzt: Date = new Date()): { vonMs: number; bisMs: number } | { error: string } {
  const ende = tag(a.bis, 1);
  const bisMs = ende !== null ? Math.min(ende - 1, jetzt.getTime()) : jetzt.getTime();
  const vonMs = tag(a.von) ?? inTagenAb(-(a.tage ?? ZEITRAUM_TAGE), a.bis ? new Date(bisMs) : jetzt).getTime();
  if (vonMs > bisMs) return { error: "Der Zeitraum ist leer: „von“ liegt nach „bis“ oder in der Zukunft." };
  return { vonMs, bisMs };
}
