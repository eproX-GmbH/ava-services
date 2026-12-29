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
          ? `Keine Nummer bekannt, Mail: ${e.kanal.wert}${e.kanal.pruefung ? ` (${e.kanal.pruefung})` : ""}`
          : e.kanal.art === "linkedin"
            ? `Keine Nummer bekannt, LinkedIn: ${e.kanal.wert}`
            : "Keine Nummer bekannt";
  return `${n}. ${wer}\n${weg}\nAnlass: ${e.grund}`;
}

/** Auf dem Handy bleibt die Nachricht kurz: die wichtigsten fuenf, der Rest als Zahl (die Liste in der App zeigt alle). */
const MORGENTEXT_HOECHSTENS = 5;

/** Der Morgentext; null, wenn nichts auf der Liste steht (dann wird nichts geschickt). */
export function morgentext(liste: HeuteListe): string | null {
  const oben = liste.eintraege.slice(0, MORGENTEXT_HOECHSTENS);
  const n = oben.length;
  if (n === 0) return null;
  const gesamt = Math.max(liste.wartend, liste.eintraege.length);
  const mehr = gesamt - n;
  const kopf = gesamt === 1 ? "Guten Morgen. Heute ist eine Sache dran:" : mehr > 0 ? `Guten Morgen. Heute sind ${gesamt} Dinge dran, die wichtigsten ${n}:` : `Guten Morgen. Heute sind ${n} Dinge dran:`;
  const fuss = [
    mehr > 0 ? (mehr === 1 ? "Ein weiterer Eintrag steht in der Heute-Liste in AVA." : `Die übrigen ${mehr} stehen in der Heute-Liste in AVA.`) : null,
    "Schreib mir, wenn du etwas abhaken oder verschieben willst, zum Beispiel: Den ersten habe ich angerufen.",
  ].filter((x): x is string => x !== null);
  return [kopf, ...oben.map((e, i) => zeile(e, i + 1)), fuss.join(" ")].join("\n\n");
}
