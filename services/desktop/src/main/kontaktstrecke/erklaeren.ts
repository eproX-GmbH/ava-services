// Kontaktstrecke: Texte in Alltagssprache. Kein Modellaufruf; alles folgt aus der
// Einstellung der Strecke und dem Stand des Leads.

import { ERLEDIGT_SONST, ERLEDIGT_STANDARD, WIRKUNG_STANDARD, type AntwortKlasse, type KontaktLead, type Kontaktstrecke, type StreckenKriterium, type StreckenStufe, type StreckenZufuhr, type Wirkung } from "../../shared/kontaktstrecke-types";
import { STATUS_TEXT, ereignisName, kanalName, klasseName } from "../../shared/kontaktstrecke-ansicht";

// Die Namen fuer Kanal, Stand, Ereignis und Antwortklasse stehen an einer Stelle (auch fuer die Oberflaeche).
export { STATUS_TEXT, ereignisName, kanalName, klasseName };

const WOCHENTAG = ["", "Mo", "Di", "Mi", "Do", "Fr", "Sa", "So"];

const WIRKUNG: Record<Wirkung, string> = {
  nichts: "die Strecke läuft weiter",
  stoppen: "die Strecke endet für diesen Lead auf allen Kanälen",
  pausieren: "der Lead ruht bis zur Wiedervorlage",
  verschieben: "offene Schritte werden verschoben",
  pruefliste: "der Lead kommt zu dir in die Prüfliste",
  sperren: "Kontaktsperre für Firma und Person, die Strecke endet",
};

const VERGLEICH: Record<string, string> = {
  gleich: "ist",
  ungleich: "ist nicht",
  mindestens: "mindestens",
  hoechstens: "höchstens",
  groesser: "über",
  kleiner: "unter",
  enthaelt: "enthält",
  enthaelt_nicht: "enthält nicht",
  in: "eines von",
  nicht_in: "keines von",
  vorhanden: "ist bekannt",
};

export function kriteriumText(k: StreckenKriterium): string {
  if (k.name) return k.name;
  const wert = Array.isArray(k.wert) ? k.wert.join(", ") : k.wert === undefined ? "" : String(k.wert);
  return `${k.feld} ${VERGLEICH[k.vergleich] ?? k.vergleich}${wert ? ` ${wert}` : ""}`;
}

function wartezeit(s: Pick<StreckenStufe, "warteTage" | "warteArt">): string {
  const n = s.warteTage;
  if (n === 0) return "sofort";
  const tag = s.warteArt === "kalendertage" ? "Kalendertag" : "Arbeitstag";
  return n === 1 ? `einen ${tag} später` : `${n} ${tag}e später`;
}

/** Was geschieht, wenn eine benoetigte Angabe fehlt; die aeltere Angabe `optional` gilt weiter. */
export const ohneAngabe = (s: Pick<StreckenStufe, "ohneAngabe" | "optional">): "pruefliste" | "auslassen" | "warten" => s.ohneAngabe ?? (s.optional ? "auslassen" : "pruefliste");

function erledigt(s: StreckenStufe): string {
  const ev = s.erledigtDurch && s.erledigtDurch.length > 0 ? s.erledigtDurch : (ERLEDIGT_STANDARD[s.kanal] ?? ERLEDIGT_SONST);
  return ev.map(ereignisName).join(" oder ");
}

/** Was wann passiert, als kurzer Text fuer den Nutzer. */
const LAND: Record<string, string> = { DE: "Handelsregister", AT: "Firmenbuch (Österreich)", CH: "Handelsregister (Schweiz)" };

/** Woher neue Kandidaten kommen, in einem Satz. */
export function zufuhrText(z: StreckenZufuhr): string {
  return `Neue Kandidaten suche ich selbst: Firmen aus dem ${LAND[z.country] ?? "Register"} mit Sitz im Umkreis von ${z.radiusKm} km um ${z.near}. Ich nehme nur so viele auf, wie für den Vorrat nötig sind, und nur Firmen, die noch kein Lead deiner Organisation und nicht gesperrt sind.`;
}

export function streckeErklaeren(s: Kontaktstrecke): string {
  const zeilen: string[] = [];
  const tage = s.arbeitstage.length === 5 && [1, 2, 3, 4, 5].every((t) => s.arbeitstage.includes(t)) ? "montags bis freitags" : s.arbeitstage.map((t) => WOCHENTAG[t]).join(", ");
  zeilen.push(`„${s.name}“${s.aktiv ? "" : " (angehalten)"}: gearbeitet wird ${tage}.${s.tagesziel ? ` Jeden Arbeitstag gehen bis zu ${s.tagesziel} neue, geprüfte Leads in die Strecke; was darüber hinaus qualifiziert ist, wartet im Vorrat.` : " Jeder geprüfte Lead geht sofort in die Strecke."}`);
  zeilen.push(s.zufuhr ? zufuhrText(s.zufuhr) : "Neue Leads kommen nur aus einem Workflow oder von Hand; die Strecke sucht nicht selbst.");
  zeilen.push("Jeder Lead steht für sich: Nimmst du mehrere Personen einer Firma auf, hat jede ihren eigenen Verlauf und eigene Aufgaben, und jede zählt einzeln für das Tagesziel.");
  const name = (id: string | null): string => (id ? (s.stufen.find((x) => x.id === id)?.name ?? id) : "");
  zeilen.push("");
  zeilen.push("Schritte:");
  s.stufen.forEach((st, i) => {
    const wann = st.ausloeser
      ? `${wartezeit(st)} nach „${ereignisName(st.ausloeser)}“`
      : st.nach === null
        ? st.warteTage === 0 ? "gleich nach der Aufnahme" : `${wartezeit(st)} nach der Aufnahme`
        : `${wartezeit(st)} nach „${name(st.nach)}“`;
    const wer = st.ausfuehrung === "mensch" ? "Ich bereite vor, du führst aus und bestätigst es mir" : "Ich bereite vor und führe aus, sobald du diese eine Fassung freigegeben hast";
    const extras = [
      st.braucht && st.braucht.length > 0 ? `braucht ${st.braucht.map((b) => ({ email: "eine geprüfte Mail-Adresse", linkedin: "ein LinkedIn-Profil", telefon: "eine Telefonnummer", anschrift: "eine Anschrift" })[b]).join(" und ")}` : "",
      st.dienstVorlageId ? `verschickt wird der beim Dienst angelegte Brief (Kennung ${st.dienstVorlageId}), kein Text aus AVA` : "",
      st.grundlagePflicht ? "nur mit dokumentierter Kontaktgrundlage" : "",
      ohneAngabe(st) === "auslassen" ? "wird ausgelassen, wenn etwas davon fehlt" : ohneAngabe(st) === "warten" ? "fehlt eine Angabe, wartet der Lead hier; ich sehe jeden Arbeitstag nach und mache weiter, sobald sie da ist" : "",
    ].filter(Boolean);
    zeilen.push(`${i + 1}. ${st.name} (${kanalName(st.kanal)}), ${wann}. ${wer}. Erledigt mit: ${erledigt(st)}.${extras.length ? ` Hinweis: ${extras.join("; ")}.` : ""}`);
  });
  const parallel = s.stufen.filter((a) => a.nach !== null && s.stufen.some((b) => b.id !== a.id && b.nach === a.nach && !b.ausloeser && !a.ausloeser));
  if (parallel.length > 0) zeilen.push(`Die Schritte ${[...new Set(parallel.map((p) => `„${p.name}“`))].join(" und ")} laufen nebeneinander und halten sich nicht gegenseitig auf.`);
  if (s.kriterien.length > 0) {
    zeilen.push("");
    const muss = s.kriterien.filter((k) => k.muss);
    const kann = s.kriterien.filter((k) => !k.muss);
    if (muss.length > 0) zeilen.push(`Pflicht für jeden Lead: ${muss.map(kriteriumText).join("; ")}. Ist etwas davon nicht belegt, kommt der Lead in deine Prüfliste statt in die Ansprache.`);
    if (kann.length > 0) zeilen.push(`Bevorzugt: ${kann.map(kriteriumText).join("; ")}.`);
    if (s.ansprechpartner === "kontakte") zeilen.push("Den Ansprechpartner wähle ich aus den aktuellen Kontakten der Firma (nach Position), nicht aus der Geschäftsführung laut Register. Dafür muss die Firma vollständig aufbereitet sein.");
  }
  if (s.scoring && s.scoring.dimensionen.length > 0) {
    zeilen.push(`Bewertung: ${s.scoring.dimensionen.map((d) => `${d.name} ${d.gewicht} %`).join(", ")}${s.scoring.mindestScore != null ? `; Mindestwert ${s.scoring.mindestScore} von 100` : ""}.`);
  }
  zeilen.push("");
  zeilen.push("Was eine Antwort bewirkt:");
  for (const k of Object.keys(WIRKUNG_STANDARD) as AntwortKlasse[]) {
    const w: Wirkung = k === "widerspruch" ? "sperren" : (s.wirkungen?.[k] ?? WIRKUNG_STANDARD[k]);
    zeilen.push(`- ${klasseName(k)}: ${WIRKUNG[w]}.`);
  }
  zeilen.push("- Termin vereinbart: der Lead ist abgeschlossen, nichts Weiteres geht raus.");
  if (s.stufen.some((st) => st.warteArt === "kalendertage")) zeilen.push("", "Endet eine Frist in Kalendertagen an einem freien Tag, ist der Schritt am nächsten Arbeitstag dran.");
  if (s.optionen?.annahmeHaeltAn) {
    zeilen.push("");
    zeilen.push("Nimmt die Person deine Kontaktanfrage an, auch später noch, halte ich die offenen Schritte der anderen Kanäle für sie an. Schritte im selben Kanal laufen weiter; gibt es keine, ist der Lead damit abgeschlossen. Was schon erledigt ist, bleibt im Verlauf.");
  }
  if (s.optionen?.linkedinBeobachten) {
    zeilen.push("");
    zeilen.push("Solange ein Lead in der Strecke ist, steht sein LinkedIn-Profil in deiner Watchlist: Ich melde neue Beiträge und Kommentare. Mit dem Ende der Strecke nehme ich das Profil wieder heraus. Das läuft nur mit gesetztem Monatslimit für die LinkedIn-Beobachtung.");
  }
  zeilen.push("");
  zeilen.push("Vor jedem Schritt prüfe ich Kontaktsperren. Es läuft, solange AVA läuft; was an einem Tag liegen bleibt, ist am nächsten Arbeitstag weiter fällig.");
  return zeilen.join("\n");
}

/** Kurzfassung eines Leads fuer das Modell und fuer Listen. */
export function leadKurz(l: KontaktLead, strecke?: Kontaktstrecke | null): Record<string, unknown> {
  const stufen = strecke?.stufen ?? [];
  const stand = stufen
    .map((s) => {
      const st = l.stand?.[s.id];
      if (!st) return null;
      const z = st.erledigtAm ? `erledigt am ${st.erledigtAm}` : st.uebersprungenAm ? `ausgelassen am ${st.uebersprungenAm}` : st.vorbereitetAm ? `vorbereitet am ${st.vorbereitetAm}, wartet auf dich` : st.wartetSeit ? `wartet seit ${st.wartetSeit} auf eine Angabe` : st.faelligAb ? `fällig ab ${st.faelligAb}` : "offen";
      return `${s.name}: ${z}${st.grund ? ` (${st.grund})` : ""}${st.versuche ? `, ${st.versuche} Versuch(e)` : ""}`;
    })
    .filter(Boolean);
  const offen = (l.pruefung ?? []).filter((p) => p.status !== "erfuellt");
  return {
    leadId: l.id,
    companyId: l.companyId,
    ...(l.companyName ? { firma: l.companyName } : {}),
    ...(l.personName ? { person: l.personName } : {}),
    ...(l.personId ? { personId: l.personId } : {}),
    status: l.status,
    statusText: STATUS_TEXT[l.status],
    ...(l.zustaendigName ? { zustaendig: l.zustaendigName } : {}),
    ...(l.pausiertBis ? { pausiertBis: l.pausiertBis } : {}),
    ...(l.stoppGrund ? { grund: l.stoppGrund } : {}),
    ...(l.score != null ? { score: l.score } : {}),
    ...(l.interesse ? { interesse: l.interesse } : {}),
    ...(stand.length > 0 ? { stand } : {}),
    ...(offen.length > 0 ? { offeneKriterien: offen.map((p) => `${p.name ?? p.feld}: ${p.status === "unbekannt" ? "unbekannt" : "nicht erfüllt"}${p.hinweis ? ` (${p.hinweis})` : ""}`) } : {}),
    ...(l.kontaktgrundlage ? { kontaktgrundlage: l.kontaktgrundlage } : {}),
  };
}
