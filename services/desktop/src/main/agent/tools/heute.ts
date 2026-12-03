// Heute-Liste im Chat (docs/PLAN_DASHBOARD.md, H1/H6): AVA liest dieselbe Liste,
// die der Nutzer im leeren Chat sieht, nimmt Rueckmeldungen entgegen („den
// zweiten habe ich angerufen“) und aendert die Einstellung der Liste.
// Self-Service-Regel: jede Einstellung hat ein Werkzeug mit Bestaetigung.

import * as yup from "yup";
import { defineTool } from "../define-tool";
import type { Tool } from "../types";
import type { HeuteDienst, HeuteEinstellungenStore } from "../../heute/dienst";
import type { HeuteAblehnGrund, HeuteErgebnis, HeuteRueckmeldung } from "../../../shared/heute-types";

const TAG_MS = 86_400_000;

export function buildHeuteTools(deps: { get: () => HeuteDienst | null; settings: () => HeuteEinstellungenStore | null; erlaubt: () => boolean }): Tool[] {
  const gesperrt = { error: "Die Heute-Liste ist in dieser Organisation abgeschaltet." };

  const liste = defineTool({
    name: "heute_liste",
    summary: "Was heute dran ist: höchstens fünf Handlungen, Anrufe mit Person, Nummer oder Zentrale, Anlass und Quelle, dazu wartende Entscheidungen.",
    category: "heute liste dashboard naechste handlung anrufen wen anrufen was steht an tagesliste prioritaet anlass telefon freigabe leads radar",
    description:
      "Liefert die Heute-Liste des Nutzers: hoechstens fuenf Handlungen, die JETZT dran sind, nach Rang. " +
      "art 'anruf': Firma (companyId), Person mit Rolle (falls bekannt), bester Weg (durchwahl, zentrale, mail, linkedin oder keiner) mit Nummer bzw. Adresse, " +
      "der Anlass als ein Satz (grund), die Einordnung der Meldung (einordnung) und die Quellen. " +
      "art 'freigabe', 'lead', 'radar': eine Entscheidung, die schon wartet (offene Workflow-Freigabe, LinkedIn-Leads, heisse Radar-Treffer) mit Anzahl und der Seite, auf der entschieden wird (ziel). " +
      "`wartend` nennt, wie viele offene Handlungen es insgesamt gibt; `einstellungen` zeigt, was der Nutzer eingestellt hat. " +
      "`ablaeufe` zeigt, was AVA selbst gerade tut: Workflows, die in den naechsten 30 Minuten starten (anstehend), die laufen oder auf Firmendaten bzw. eine Freigabe warten (laufend, mit Schritt und Fortschritt) " +
      "und die in den letzten 30 Minuten endeten (kuerzlich, ergebnis erfolg oder fehler mit Schritt und Ursache). Nutze es bei 'laeuft gerade ein Workflow', 'ist der Ablauf durch', 'warum ist der Workflow gescheitert'. " +
      "Nutze es bei 'was steht heute an', 'wen soll ich anrufen', 'was ist als naechstes dran' und wenn der Nutzer sich auf einen Eintrag der Liste bezieht ('der zweite', 'der Anruf bei X'). " +
      "Bei kanal.art 'zentrale' ist die Nummer die Zentrale der Firma: sag dem Nutzer, nach wem er fragen soll. Erfinde keine Durchwahl. " +
      "Ist die Liste leer, liegt heute nichts vor; fuelle nicht mit eigenen Vorschlaegen auf, sondern sag das und biete an, Radar-Treffer oder Meldungen zu zeigen.",
    parameters: { type: "object", properties: { frisch: { type: "boolean", description: "Erst mit den Meldungen abgleichen, dann antworten" } } },
    schema: yup.object({ frisch: yup.boolean().optional() }).noUnknown(true),
    preview: (r: Record<string, any>) => (r.error ? r.error : `${r.eintraege?.length ?? 0} Einträge heute, ${r.wartend ?? 0} offen`),
    run: async (args) => {
      const dienst = deps.get();
      if (!dienst) return { error: "Heute-Liste noch nicht bereit." };
      if (!deps.erlaubt()) return gesperrt;
      if (args.frisch === true) {
        dienst.anstossen({ entscheidungen: true });
        await dienst.fertig();
      }
      return { ...dienst.liste(), ablaeufe: dienst.ablaeufe(), einstellungen: deps.settings()?.get() ?? null };
    },
  });

  const rueckmeldung = defineTool({
    name: "heute_rueckmeldung",
    summary: "Einen Eintrag der Heute-Liste abhaken, zurückstellen oder als unpassend ablehnen (mit Bestätigung).",
    category: "heute liste erledigt angerufen abhaken spaeter zurueckstellen passt nicht falsche person ablehnen rueckmeldung",
    description:
      "Gibt Rueckmeldung zu einem Eintrag der Heute-Liste, wenn der Nutzer es sagt ('den zweiten habe ich angerufen', 'den Anruf bei X auf naechste Woche', 'die Firma passt nicht'). " +
      "Eintrag ueber `nummer` (Platz in der Liste, 1 = oben) oder `id` aus heute_liste; rufe heute_liste vorher auf, wenn du die Liste nicht frisch kennst. " +
      "art: erledigt (optional ergebnis: erreicht, nicht_erreicht, termin; 'nicht_erreicht' legt den Anruf auf morgen), spaeter (tage: in wie vielen Tagen wieder, Standard 1), " +
      "passt_nicht (grund: person = falsche Person, dann schlaegt AVA die naechste vor; anlass = dieser Anlass ist uninteressant; kontakt = schon in Kontakt; firma = Firma passt nicht, sie ruht dann 90 Tage). " +
      "Entscheidungen (Freigabe, Leads, Radar) lassen sich nur zurueckstellen; entschieden wird auf ihrer Seite.",
    parameters: {
      type: "object",
      required: ["art"],
      properties: {
        nummer: { type: "integer", minimum: 1, maximum: 5, description: "Platz in der Liste, 1 = oben" },
        id: { type: "string" },
        art: { type: "string", enum: ["erledigt", "spaeter", "passt_nicht"] },
        ergebnis: { type: "string", enum: ["erreicht", "nicht_erreicht", "termin"] },
        grund: { type: "string", enum: ["person", "anlass", "kontakt", "firma"] },
        tage: { type: "integer", minimum: 1, maximum: 60 },
      },
    },
    schema: yup
      .object({
        nummer: yup.number().integer().min(1).max(5).optional(),
        id: yup.string().trim().optional(),
        art: yup.string().oneOf(["erledigt", "spaeter", "passt_nicht"]).required(),
        ergebnis: yup.string().oneOf(["erreicht", "nicht_erreicht", "termin"]).optional(),
        grund: yup.string().oneOf(["person", "anlass", "kontakt", "firma"]).optional(),
        tage: yup.number().integer().min(1).max(60).optional(),
      })
      .noUnknown(true),
    preview: (r: Record<string, any>) => (r.error ? r.error : r.gemeldet ? "Rückmeldung zur Heute-Liste gespeichert" : "Keine Änderung"),
    run: async (args, c) => {
      const dienst = deps.get();
      if (!dienst) return { error: "Heute-Liste noch nicht bereit." };
      if (!deps.erlaubt()) return gesperrt;
      const l = dienst.liste();
      const e = args.id ? l.eintraege.find((x) => x.id === args.id) : args.nummer ? l.eintraege[args.nummer - 1] : undefined;
      if (!e) return { error: "Diesen Eintrag gibt es auf der Heute-Liste nicht. Rufe heute_liste auf und nimm id oder nummer von dort." };
      if (e.art !== "anruf" && args.art !== "spaeter") return { error: `Über „${e.grund}“ wird auf der Seite ${e.ziel} entschieden; hier lässt sich der Eintrag nur zurückstellen (art: spaeter).` };
      const wer = e.art === "anruf" ? `${e.person?.name ?? e.companyName}${e.person ? ` (${e.companyName})` : ""}` : e.grund;
      const r: HeuteRueckmeldung =
        args.art === "erledigt"
          ? { art: "erledigt", ...(args.ergebnis ? { ergebnis: args.ergebnis as HeuteErgebnis } : {}) }
          : args.art === "spaeter"
            ? { art: "spaeter", bis: new Date(Date.now() + (args.tage ?? 1) * TAG_MS).toISOString() }
            : { art: "passt_nicht", ...(args.grund ? { grund: args.grund as HeuteAblehnGrund } : {}) };
      const was =
        r.art === "erledigt"
          ? r.ergebnis === "nicht_erreicht" ? "als nicht erreicht vermerken und auf morgen legen" : "als erledigt abhaken"
          : r.art === "spaeter"
            ? `um ${args.tage ?? 1} ${(args.tage ?? 1) === 1 ? "Tag" : "Tage"} zurückstellen`
            : r.grund === "person" ? "als falsche Person ablehnen" : r.grund === "firma" ? "ablehnen und die Firma 90 Tage ruhen lassen" : "von der Liste nehmen";
      const value = await c.ui.confirmAction(
        { kind: "additive", prompt: `Heute-Liste: „${wer}“ ${was}?`, confirmValue: "ja", options: [{ value: "ja", label: "Ja" }, { value: "nein", label: "Abbrechen" }] },
        c.signal,
      );
      if (value !== "ja") return { gemeldet: false, abgebrochen: true };
      return { gemeldet: true, ...dienst.rueckmeldung(e.id, r) };
    },
  });

  const einstellen = defineTool({
    name: "heute_einstellen",
    summary: "Heute-Liste ein- oder ausschalten, Startansicht, Höchstzahl und Arten der Einträge einstellen (mit Bestätigung).",
    category: "heute liste einstellung startansicht start chat letzte unterhaltung hoechstzahl anzahl arten anrufe freigaben leads radar ausschalten",
    description:
      "Liest oder aendert die persoenliche Einstellung der Heute-Liste. Ohne Argumente: aktuelle Werte. " +
      "an = Liste insgesamt zeigen; startansicht = beim Start von AVA mit der Liste beginnen, wenn etwas wartet (aus = wie frueher mit der letzten Unterhaltung); " +
      "hoechstens = Obergrenze der Eintraege (1 bis 5); anrufe, freigaben, leads, radar = welche Arten von Eintraegen erscheinen. " +
      "telegram = die Liste werktags morgens als Textnachricht per Telegram schicken (nur wenn Telegram verbunden ist), uhrzeit = wann, im Format HH:MM (Standard 07:30); an Tagen ohne Eintrag kommt keine Nachricht. " +
      "Schaltet die Organisation die Heute-Liste ab, gilt das vorrangig.",
    parameters: {
      type: "object",
      properties: {
        an: { type: "boolean" },
        startansicht: { type: "boolean" },
        hoechstens: { type: "integer", minimum: 1, maximum: 5 },
        anrufe: { type: "boolean" },
        freigaben: { type: "boolean" },
        leads: { type: "boolean" },
        radar: { type: "boolean" },
        telegram: { type: "boolean", description: "Morgentext per Telegram" },
        uhrzeit: { type: "string", description: "Uhrzeit des Morgentexts, HH:MM" },
      },
    },
    schema: yup
      .object({
        an: yup.boolean().optional(),
        startansicht: yup.boolean().optional(),
        hoechstens: yup.number().integer().min(1).max(5).optional(),
        anrufe: yup.boolean().optional(),
        freigaben: yup.boolean().optional(),
        leads: yup.boolean().optional(),
        radar: yup.boolean().optional(),
        telegram: yup.boolean().optional(),
        uhrzeit: yup
          .string()
          .trim()
          .matches(/^([01]?\d|2[0-3]):[0-5]\d$/, "Uhrzeit im Format HH:MM")
          .optional(),
      })
      .noUnknown(true),
    preview: (r: Record<string, any>) => (r.error ? r.error : r.geaendert ? "Einstellung der Heute-Liste geändert" : "Einstellung der Heute-Liste gelesen"),
    run: async (args, c) => {
      const store = deps.settings();
      if (!store) return { error: "Einstellungen noch nicht initialisiert." };
      if (!deps.erlaubt()) return gesperrt;
      const teile: string[] = [];
      const anAus = (v: boolean): string => (v ? "an" : "aus");
      if (args.an !== undefined) teile.push(`Heute-Liste → ${anAus(args.an)}`);
      if (args.startansicht !== undefined) teile.push(`mit der Liste starten → ${anAus(args.startansicht)}`);
      if (args.hoechstens !== undefined) teile.push(`höchstens ${args.hoechstens} ${args.hoechstens === 1 ? "Eintrag" : "Einträge"}`);
      if (args.anrufe !== undefined) teile.push(`Anrufe → ${anAus(args.anrufe)}`);
      if (args.freigaben !== undefined) teile.push(`Freigaben → ${anAus(args.freigaben)}`);
      if (args.leads !== undefined) teile.push(`LinkedIn-Leads → ${anAus(args.leads)}`);
      if (args.radar !== undefined) teile.push(`Radar-Treffer → ${anAus(args.radar)}`);
      if (args.telegram !== undefined) teile.push(`Morgentext per Telegram → ${anAus(args.telegram)}`);
      if (args.uhrzeit !== undefined) teile.push(`Morgentext um ${args.uhrzeit} Uhr`);
      if (teile.length === 0) return { geaendert: false, ...store.get() };
      const value = await c.ui.confirmAction(
        { kind: "additive", prompt: `Einstellung der Heute-Liste ändern: ${teile.join(", ")}?`, confirmValue: "ja", options: [{ value: "ja", label: "Ändern" }, { value: "nein", label: "Abbrechen" }] },
        c.signal,
      );
      if (value !== "ja") return { geaendert: false, abgebrochen: true };
      const next = store.set({
        ...(args.an !== undefined ? { an: args.an } : {}),
        ...(args.startansicht !== undefined ? { startansicht: args.startansicht } : {}),
        ...(args.hoechstens !== undefined ? { hoechstens: args.hoechstens } : {}),
        arten: {
          ...(args.anrufe !== undefined ? { anruf: args.anrufe } : {}),
          ...(args.freigaben !== undefined ? { freigabe: args.freigaben } : {}),
          ...(args.leads !== undefined ? { lead: args.leads } : {}),
          ...(args.radar !== undefined ? { radar: args.radar } : {}),
        },
        telegram: { ...(args.telegram !== undefined ? { an: args.telegram } : {}), ...(args.uhrzeit !== undefined ? { uhrzeit: args.uhrzeit } : {}) },
      });
      deps.get()?.einstellungGeaendert();
      return { geaendert: true, ...next };
    },
  });

  return [liste, rueckmeldung, einstellen];
}
