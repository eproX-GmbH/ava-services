// Heute-Liste als Textnachricht (docs/PLAN_DASHBOARD.md, H7): der Morgentext fuer
// Telegram. Reiner Text ohne Markdown, kurze Zeilen, Nummern zum Antippen;
// Telegram macht aus einer Nummer von selbst einen Anruf-Link.

import type { HeuteEintrag, HeuteListe } from "../../shared/heute-types";

function zeile(e: HeuteEintrag, n: number): string {
  if (e.art !== "anruf") return `${n}. ${e.grund}`;
  const wer = e.person ? `${e.person.name}${e.person.rolle ? ` (${e.person.rolle})` : ""}, ${e.companyName}` : e.companyName;
  const weg =
    e.kanal.art === "durchwahl"
      ? `Tel. ${e.kanal.wert}`
      : e.kanal.art === "zentrale"
        ? `Zentrale ${e.kanal.wert}${e.person ? `, nach ${e.person.name} fragen` : ""}`
        : e.kanal.art === "mail"
          ? `Keine Nummer bekannt, Mail: ${e.kanal.wert}`
          : e.kanal.art === "linkedin"
            ? `Keine Nummer bekannt, LinkedIn: ${e.kanal.wert}`
            : "Keine Nummer bekannt";
  return `${n}. ${wer}\n${weg}\nAnlass: ${e.grund}`;
}

/** Der Morgentext; null, wenn nichts auf der Liste steht (dann wird nichts geschickt). */
export function morgentext(liste: HeuteListe): string | null {
  const n = liste.eintraege.length;
  if (n === 0) return null;
  const kopf = n === 1 ? "Guten Morgen. Heute ist eine Sache dran:" : `Guten Morgen. Heute sind ${n} Dinge dran:`;
  const mehr = liste.wartend - n;
  const fuss = [
    mehr > 0 ? (mehr === 1 ? "Dahinter wartet ein weiterer Eintrag." : `Dahinter warten ${mehr} weitere.`) : null,
    "Schreib mir, wenn du etwas abhaken oder verschieben willst, zum Beispiel: Den ersten habe ich angerufen.",
  ].filter((x): x is string => x !== null);
  return [kopf, ...liste.eintraege.map((e, i) => zeile(e, i + 1)), fuss.join(" ")].join("\n\n");
}
