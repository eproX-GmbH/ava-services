// Personenbezug einer Meldung aus dem Heartbeat-Kandidaten (docs/PLAN_DASHBOARD.md §3.2).
// Die Meldung selbst traegt nur Text; die Heute-Liste muss aber wissen, WER
// gemeint ist und ob die Person gekommen, geblieben oder gegangen ist. Der
// Kandidat kennt das strukturiert, also wird es beim Anlegen mitgeschrieben.

import type { AlertBezug } from "../../shared/heute-types";

const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

export function bezugAusKandidat(payload: Record<string, unknown>): AlertBezug | null {
  const personen: AlertBezug["personen"] = [];
  // Geschaeftsfuehrer-Wechsel laut Register oder Konzernabschluss.
  if (payload["aenderung"] === "managing-directors") {
    const offen = Array.isArray(payload["rolleOffen"]) ? payload["rolleOffen"] : [];
    const rolle = (name: unknown): string | null => (offen.includes(name) ? null : "Geschäftsführung");
    for (const n of Array.isArray(payload["added"]) ? payload["added"] : []) if (str(n)) personen.push({ name: str(n)!, rolle: rolle(n), richtung: "neu" });
    for (const n of Array.isArray(payload["removed"]) ? payload["removed"] : []) if (str(n)) personen.push({ name: str(n)!, rolle: rolle(n), richtung: "weg" });
  }
  const typ = str(payload["typ"]);
  const person = str(payload["person"]);
  if (typ === "job-changed" && person) personen.push({ name: person, rolle: str(payload["nachher"]) ?? str(payload["title"]), richtung: "wechsel" });
  if (typ === "employer-changed" && person) personen.push({ name: person, rolle: str(payload["title"]), richtung: "weg" });
  if (typ === "new-contacts" && Array.isArray(payload["personen"])) {
    for (const p of payload["personen"] as Array<Record<string, unknown>>) {
      const name = str(p?.["name"]);
      if (name) personen.push({ name, rolle: str(p?.["title"]), richtung: "neu" });
    }
  }
  return personen.length > 0 ? { personen: personen.slice(0, 12) } : null;
}
