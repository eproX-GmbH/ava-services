// Heute-Liste im Chat (docs/PLAN_DASHBOARD.md, H1/H6): AVA liest dieselbe Liste,
// die der Nutzer im leeren Chat sieht, nimmt Rueckmeldungen entgegen („den
// zweiten habe ich angerufen“) und aendert die Einstellung der Liste.
// Self-Service-Regel: jede Einstellung hat ein Werkzeug mit Bestaetigung.

import * as yup from "yup";
import { defineTool } from "../define-tool";
import type { Tool } from "../types";
import type { HeuteDienst, HeuteEinstellungenStore } from "../../heute/dienst";
import { workflowLauf } from "../../workflows/lauf-kontext";
import { ZEITRAUM_FELDER, ZEITRAUM_PARAMETER, zeitraumAus } from "../../workflows/zeitraum";
import { inTagenAb, naechsteWocheAb, naechsterWerktagAb, sammelText, terminText } from "../../../shared/heute-termine";
import { angabenTeile } from "../../../shared/person-dauer";
import { HEUTE_VORMERKEN_ABLAUF_TAGE, HEUTE_VORMERKEN_SPERRE_TAGE, type HeuteAblehnGrund, type HeuteAnsicht, type HeuteErgebnis, type HeuteRueckmeldung, type HeuteVerlaufZustand, type HeuteVormerkErgebnis, type HeuteVormerkQuelle, type HeuteVormerkung } from "../../../shared/heute-types";

/**
 * Textfeld aus Chat oder Workflow-Ausdruck: Zahl wird Text, Liste nimmt den ersten Text,
 * leer, null oder undefined heisst „nicht angegeben“ (Ausdruecke wie {{ $json.linkedin }}
 * liefern bei fehlendem Feld undefined oder einen leeren Text).
 */
const textFeld = (max: number) =>
  yup
    .mixed<string>()
    .transform((_wert: unknown, roh: unknown) => {
      const x = Array.isArray(roh) ? roh.find((e) => (typeof e === "string" && e.trim()) || typeof e === "number") : roh;
      const s = typeof x === "number" && Number.isFinite(x) ? String(x) : typeof x === "string" ? x : "";
      const t = s.replace(/\s+/g, " ").trim();
      return t ? t.slice(0, max) : undefined;
    })
    .optional();

const zahlFeld = () =>
  yup
    .mixed<number>()
    .transform((_wert: unknown, roh: unknown) => {
      const n = typeof roh === "number" ? roh : typeof roh === "string" && roh.trim() ? Number(roh) : NaN;
      return Number.isFinite(n) ? Math.round(n) : undefined;
    })
    .optional();

const EINTRAG_FELDER = {
  companyId: textFeld(200),
  companyName: textFeld(240),
  personId: textFeld(120),
  personName: textFeld(160),
  rolle: textFeld(160),
  linkedin: textFeld(400),
  telefon: textFeld(60),
  email: textFeld(200),
  anlass: textFeld(400),
  quelleUrl: textFeld(1000),
  faelligAb: textFeld(40),
  ablaufTage: zahlFeld(),
};

const EINTRAG_PARAMETER = {
  companyId: { type: "string", description: "Pflicht: companyId der Firma (aus Firmensuche, Import oder Workflow-Item), nie raten" },
  companyName: { type: "string", description: "Name der Firma (im Chat immer mitgeben, aus der Firmensuche; im Workflow schlägt AVA ihn sonst in den Stammdaten nach)" },
  personId: { type: "string", description: "Kontakt-ID der Person, wenn bekannt" },
  personName: { type: "string", description: "Vor- und Nachname der Person (ohne personId Pflicht, damit klar ist, wen der Eintrag meint)" },
  rolle: { type: "string", description: "Rolle der Person, z. B. Geschäftsführer" },
  linkedin: { type: "string", description: "LinkedIn-Profiladresse der Person" },
  telefon: { type: "string", description: "Telefonnummer der Person" },
  email: { type: "string", description: "E-Mail-Adresse der Person" },
  anlass: { type: "string", description: "Pflicht: ein Satz, warum der Anruf jetzt dran ist" },
  quelleUrl: { type: "string", description: "Fundstelle zum Anlass (Registerbekanntmachung, Post, Website), wenn es eine gibt" },
  faelligAb: { type: "string", description: "Erst ab diesem Tag auf der Liste, ab 0 Uhr (JJJJ-MM-TT); leer = sofort" },
  ablaufTage: { type: "integer", minimum: 1, maximum: 90, description: `Unbearbeitet nach so vielen Tagen ab Fälligkeit wieder von der Liste (Standard ${HEUTE_VORMERKEN_ABLAUF_TAGE})` },
} as const;

const STATUS_TEXT: Record<HeuteVormerkErgebnis["status"], string> = { angelegt: "neu", aufgefrischt: "aufgefrischt", wieder_offen: "wieder offen", uebersprungen: "übersprungen" };

export function buildHeuteTools(deps: { get: () => HeuteDienst | null; settings: () => HeuteEinstellungenStore | null; erlaubt: () => boolean }): Tool[] {
  const gesperrt = { error: "Die Heute-Liste ist in dieser Organisation abgeschaltet." };

  const liste = defineTool({
    name: "heute_liste",
    summary: "Was heute dran ist: alle Handlungen nach Rang, Anrufe mit Person, Nummer oder Zentrale, Anlass und Quelle, dazu wartende Entscheidungen.",
    category: "heute liste dashboard naechste handlung anrufen wen anrufen was steht an tagesliste prioritaet anlass telefon freigabe leads radar",
    description:
      "Liefert die Heute-Liste des Nutzers: ALLE Handlungen, die JETZT dran sind, nach Rang (das Wichtigste zuerst, keine Obergrenze). Sind es viele, nenne im Gespraech zuerst die obersten und sag, wie viele es insgesamt sind. " +
      "art 'anruf': Firma (companyId), Person mit Rolle (falls bekannt), bester Weg (durchwahl, zentrale, mail, linkedin oder keiner) mit Nummer bzw. Adresse, " +
      "der Anlass als ein Satz (grund), die Einordnung der Meldung (einordnung) und die Quellen. " +
      "angaben nennt zur Person, was belegt ist: Alter, Dauer als Gesellschafter und als Geschaeftsfuehrer, Beteiligung; was fehlt, ist nicht bekannt (nie schaetzen), 'seit mindestens' heisst: nur bis dahin nachgewiesen. " +
      "signalArt 'vorgemerkt' heisst: ein Workflow oder der Nutzer im Chat hat diesen Anruf ausdruecklich auf die Liste gesetzt (heute_vormerken); einordnung nennt, wer. " +
      "art 'freigabe', 'lead', 'radar': eine Entscheidung, die schon wartet (offene Workflow-Freigabe, LinkedIn-Leads, heisse Radar-Treffer) mit Anzahl und der Seite, auf der entschieden wird (ziel). " +
      "`wartend` nennt, wie viele offene Handlungen es insgesamt gibt; `einstellungen` zeigt, was der Nutzer eingestellt hat; `heuteGeschafft` nennt, was heute schon bearbeitet ist und wie viele Tage in Folge der Nutzer etwas bearbeitet hat. " +
      "`ablaeufe` zeigt, was AVA selbst gerade tut: Workflows, die in den naechsten 30 Minuten starten (anstehend), die laufen oder auf Firmendaten bzw. eine Freigabe warten (laufend, mit Schritt und Fortschritt) " +
      "und die in den letzten 30 Minuten endeten (kuerzlich, ergebnis erfolg oder fehler mit Schritt und Ursache). Nutze es bei 'laeuft gerade ein Workflow', 'ist der Ablauf durch', 'warum ist der Workflow gescheitert'. " +
      "Nutze es bei 'was steht heute an', 'wen soll ich anrufen', 'was ist als naechstes dran' und wenn der Nutzer sich auf einen Eintrag der Liste bezieht ('der zweite', 'der Anruf bei X'). " +
      "Bei kanal.art 'zentrale' ist die Nummer die Zentrale der Firma: sag dem Nutzer, nach wem er fragen soll. Erfinde keine Durchwahl. " +
      "weitereKanaele nennt die uebrigen gespeicherten Wege; pruefung 'ungeprüft' oder 'wahrscheinlich' an einer Mail heisst: abgeleitet, nicht bestaetigt, das immer dazusagen. firma nennt Telefon, Anschrift und Website der FIRMA, nie als persoenliche Angaben ausgeben. " +
      "vielleicht nennt Kontakte, die dieselbe Person sein koennten: nicht gleichsetzen, dem Nutzer zum Pruefen nennen. " +
      "Die Liste kennt nur, was JETZT dran ist. Fragt der Nutzer, was in den letzten Tagen auf die Liste kam oder was daraus wurde, nimm heute_verlauf. " +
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
      const { tag, ...l } = dienst.liste();
      return {
        ...l,
        heuteGeschafft: { bearbeitet: tag.schritte.reduce((n, s) => n + (s.art === "spaeter" ? 0 : s.anzahl), 0), termine: tag.schritte.filter((s) => s.art === "termin").length, aufSpaeter: tag.schritte.reduce((n, s) => n + (s.art === "spaeter" ? s.anzahl : 0), 0), tageInFolge: tag.serie },
        eintraege: l.eintraege.map((e) => {
          const angaben = angabenTeile(e.angaben).map((t) => t.text);
          return { ...e, angaben: angaben.length > 0 ? angaben : undefined };
        }),
        ablaeufe: dienst.ablaeufe(),
        einstellungen: deps.settings()?.get() ?? null,
      };
    },
  });

  const rueckmeldung = defineTool({
    name: "heute_rueckmeldung",
    summary: "Einen Eintrag der Heute-Liste abhaken, zurückstellen oder als unpassend ablehnen, alle Anrufe auf einmal zurückstellen oder den letzten Schritt zurücknehmen (mit Bestätigung).",
    category: "heute liste alle anrufe auf morgen verschieben auf einmal erledigt angerufen abhaken spaeter zurueckstellen passt nicht falsche person ablehnen rueckmeldung rueckgaengig zuruecknehmen versehentlich weggewischt",
    description:
      "Gibt Rueckmeldung zu einem Eintrag der Heute-Liste, wenn der Nutzer es sagt ('den zweiten habe ich angerufen', 'den Anruf bei X auf naechste Woche', 'die Firma passt nicht'). " +
      "Eintrag ueber `nummer` (Platz in der Liste, 1 = oben) oder `id` aus heute_liste; rufe heute_liste vorher auf, wenn du die Liste nicht frisch kennst. " +
      "art: erledigt (optional ergebnis: erreicht, nicht_erreicht, termin; 'nicht_erreicht' legt den Anruf auf den naechsten Werktag, Montag bis Freitag, Feiertage kennt AVA nicht), " +
      "spaeter (wann: morgen, naechster_werktag oder naechste_woche = kommender Montag; oder tage: in wie vielen Kalendertagen; ohne Angabe morgen). Der Eintrag steht immer ab 0 Uhr Ortszeit dieses Tages wieder auf der Liste, das Ergebnis nennt den Tag (wiederAb). " +
      "passt_nicht (grund: person = falsche Person, dann schlaegt AVA die naechste vor; anlass = dieser Anlass ist uninteressant; kontakt = schon in Kontakt; firma = Firma passt nicht, sie ruht dann 90 Tage). " +
      "zuruecknehmen (ohne nummer und id) macht den letzten Schritt von heute rueckgaengig, z. B. bei 'das war ein Versehen' oder 'hol die letzte Karte zurueck': Der Eintrag steht dann wieder da wie zuvor. " +
      "Entscheidungen (Freigabe, Leads, Radar) lassen sich nur zurueckstellen; entschieden wird auf ihrer Seite. " +
      "alleAnrufe: true (nur mit art spaeter, ohne nummer und id) stellt ALLE Anrufe der Liste mit EINER Bestaetigung zurueck, z. B. bei 'alle Anrufe auf morgen' oder 'heute schaffe ich keinen Anruf mehr'; nie stattdessen jeden Anruf einzeln melden. Freigaben, Leads und Radar bleiben dabei stehen. Gib danach `text` wieder: wie viele verschoben sind und ab wann sie wieder auf der Liste stehen.",
    parameters: {
      type: "object",
      required: ["art"],
      properties: {
        alleAnrufe: { type: "boolean", description: "Nur bei spaeter: alle Anrufe der Liste auf einmal zurueckstellen" },
        nummer: { type: "integer", minimum: 1, description: "Platz in der Liste, 1 = oben" },
        id: { type: "string" },
        art: { type: "string", enum: ["erledigt", "spaeter", "passt_nicht", "zuruecknehmen"] },
        ergebnis: { type: "string", enum: ["erreicht", "nicht_erreicht", "termin"] },
        grund: { type: "string", enum: ["person", "anlass", "kontakt", "firma"] },
        wann: { type: "string", enum: ["morgen", "naechster_werktag", "naechste_woche"], description: "Nur bei spaeter; geht vor tage" },
        tage: { type: "integer", minimum: 1, maximum: 60, description: "Nur bei spaeter: in so vielen Kalendertagen" },
      },
    },
    schema: yup
      .object({
        alleAnrufe: yup.boolean().optional(),
        nummer: yup.number().integer().min(1).optional(),
        id: yup.string().trim().optional(),
        art: yup.string().oneOf(["erledigt", "spaeter", "passt_nicht", "zuruecknehmen"]).required(),
        ergebnis: yup.string().oneOf(["erreicht", "nicht_erreicht", "termin"]).optional(),
        grund: yup.string().oneOf(["person", "anlass", "kontakt", "firma"]).optional(),
        wann: yup.string().oneOf(["morgen", "naechster_werktag", "naechste_woche"]).optional(),
        tage: yup.number().integer().min(1).max(60).optional(),
      })
      .noUnknown(true),
    preview: (r: Record<string, any>) => (r.error ? r.error : typeof r.text === "string" ? r.text : r.gemeldet ? "Rückmeldung zur Heute-Liste gespeichert" : "Keine Änderung"),
    run: async (args, c) => {
      const dienst = deps.get();
      if (!dienst) return { error: "Heute-Liste noch nicht bereit." };
      if (!deps.erlaubt()) return gesperrt;
      const { tag, ...l } = dienst.liste();
      const melden = (r: ReturnType<typeof dienst.liste>): Omit<typeof r, "tag"> => {
        const { tag: _tag, ...rest } = r;
        return rest;
      };
      if (args.art === "zuruecknehmen") {
        if (args.id || args.nummer || args.alleAnrufe) return { error: "Zurücknehmen lässt sich nur der letzte Schritt; id, nummer und alleAnrufe gehören nicht dazu." };
        if (!tag.zurueck) return { error: "Heute gibt es keinen Schritt, der sich zurücknehmen lässt." };
        const ja = await c.ui.confirmAction(
          { kind: "additive", prompt: `Heute-Liste: den letzten Schritt zurücknehmen und „${tag.zurueck.name}“ wieder auf die Liste setzen?`, confirmValue: "ja", options: [{ value: "ja", label: "Ja" }, { value: "nein", label: "Abbrechen" }] },
          c.signal,
        );
        if (ja !== "ja") return { gemeldet: false, abgebrochen: true };
        const z = dienst.zuruecknehmen(tag.zurueck.schritt);
        if (!z.zurueck) return { error: "Inzwischen kam ein anderer Schritt dazu. Rufe heute_liste auf und versuche es noch einmal." };
        return { gemeldet: true, text: `„${z.zurueck}“ steht wieder auf der Liste.`, ...melden(z.liste) };
      }
      const wiederAb = args.wann === "naechste_woche" ? naechsteWocheAb() : args.wann === "naechster_werktag" ? naechsterWerktagAb() : inTagenAb(args.wann === "morgen" ? 1 : (args.tage ?? 1));
      if (args.alleAnrufe === true) {
        if (args.art !== "spaeter") return { error: "Alle Anrufe auf einmal lassen sich nur zurückstellen (art: spaeter). Abhaken oder ablehnen geht je Eintrag." };
        if (args.id || args.nummer) return { error: "Entweder ein Eintrag (id oder nummer) oder alleAnrufe, nicht beides." };
        const anrufe = l.eintraege.filter((x) => x.art === "anruf");
        if (anrufe.length === 0) return { gemeldet: false, verschoben: 0, text: "Auf der Heute-Liste steht gerade kein Anruf." };
        const namen = anrufe.slice(0, 8).map((x) => `- ${x.person ? `${x.person.name}, ` : ""}${x.companyName}`);
        const mehr = anrufe.length - namen.length;
        const bleibt = l.eintraege.length - anrufe.length;
        const ja = await c.ui.confirmAction(
          {
            kind: "additive",
            prompt: `Heute-Liste: ${anrufe.length === 1 ? "Den einen Anruf" : `Alle ${anrufe.length} Anrufe`} zurückstellen (wieder auf der Liste ${terminText(wiederAb)})?\n\n${namen.join("\n")}${mehr > 0 ? `\n… und ${mehr} weitere` : ""}${bleibt > 0 ? "\n\nFreigaben, Leads und Radar bleiben stehen." : ""}`,
            confirmValue: "ja",
            options: [{ value: "ja", label: "Ja" }, { value: "nein", label: "Abbrechen" }],
          },
          c.signal,
        );
        if (ja !== "ja") return { gemeldet: false, abgebrochen: true };
        const s = dienst.anrufeSpaeter(anrufe.map((x) => x.id), wiederAb.toISOString());
        const text = sammelText(s);
        if (s.fehler) return { error: text };
        return { gemeldet: s.verschoben > 0, verschoben: s.verschoben, nichtMehrOffen: s.nichtMehrOffen, wiederAb: terminText(new Date(s.wiederAb)), text, ...melden(s.liste) };
      }
      const e = args.id ? l.eintraege.find((x) => x.id === args.id) : args.nummer ? l.eintraege[args.nummer - 1] : undefined;
      if (!e) return { error: "Diesen Eintrag gibt es auf der Heute-Liste nicht. Rufe heute_liste auf und nimm id oder nummer von dort." };
      if (e.art !== "anruf" && args.art !== "spaeter") return { error: `Über „${e.grund}“ wird auf der Seite ${e.ziel} entschieden; hier lässt sich der Eintrag nur zurückstellen (art: spaeter).` };
      const wer = e.art === "anruf" ? `${e.person?.name ?? e.companyName}${e.person ? ` (${e.companyName})` : ""}` : e.grund;
      const r: HeuteRueckmeldung =
        args.art === "erledigt"
          ? { art: "erledigt", ...(args.ergebnis ? { ergebnis: args.ergebnis as HeuteErgebnis } : {}) }
          : args.art === "spaeter"
            ? { art: "spaeter", bis: wiederAb.toISOString() }
            : { art: "passt_nicht", ...(args.grund ? { grund: args.grund as HeuteAblehnGrund } : {}) };
      const was =
        r.art === "erledigt"
          ? r.ergebnis === "nicht_erreicht" ? `als nicht erreicht vermerken und zurückstellen (wieder auf der Liste ${terminText(naechsterWerktagAb())})` : "als erledigt abhaken"
          : r.art === "spaeter"
            ? `zurückstellen (wieder auf der Liste ${terminText(wiederAb)})`
            : r.grund === "person" ? "als falsche Person ablehnen" : r.grund === "firma" ? "ablehnen und die Firma 90 Tage ruhen lassen" : "von der Liste nehmen";
      const value = await c.ui.confirmAction(
        { kind: "additive", prompt: `Heute-Liste: „${wer}“ ${was}?`, confirmValue: "ja", options: [{ value: "ja", label: "Ja" }, { value: "nein", label: "Abbrechen" }] },
        c.signal,
      );
      if (value !== "ja") return { gemeldet: false, abgebrochen: true };
      const zurueck = r.art === "spaeter" ? wiederAb : r.art === "erledigt" && r.ergebnis === "nicht_erreicht" ? naechsterWerktagAb() : null;
      return { gemeldet: true, ...(zurueck ? { wiederAb: terminText(zurueck) } : {}), ...melden(dienst.rueckmeldung(e.id, r)) };
    },
  });

  const einstellen = defineTool({
    name: "heute_einstellen",
    summary: "Heute-Liste ein- oder ausschalten, als Liste oder Karten zum Wischen zeigen, Startansicht und Arten der Einträge einstellen (mit Bestätigung).",
    category: "heute liste karten wischen swipen ansicht umschalten einstellung startansicht start chat letzte unterhaltung arten anrufe freigaben leads radar vorgemerkt ausschalten",
    description:
      "Liest oder aendert die persoenliche Einstellung der Heute-Liste. Ohne Argumente: aktuelle Werte. " +
      "an = Liste insgesamt zeigen; startansicht = beim Start von AVA mit der Liste beginnen, wenn etwas wartet (aus = wie frueher mit der letzten Unterhaltung); " +
      "ansicht = 'liste' (untereinander) oder 'karten' (ein Kartenstapel zum Wischen: rechts Kontakt aufnehmen, links passt nicht, hoch morgen wieder), gilt am Rechner und in der Web-App; " +
      "anrufe, freigaben, leads, radar, vorgemerkt = welche Arten von Eintraegen erscheinen (anrufe = Anrufe aus Meldungen, vorgemerkt = Anrufe, die Workflows oder der Chat mit heute_vormerken auf die Liste gesetzt haben). Eine Obergrenze gibt es nicht: die Liste zeigt immer alle Eintraege. " +
      "telegram = die Liste werktags morgens als Textnachricht per Telegram schicken (nur wenn Telegram verbunden ist), uhrzeit = wann, im Format HH:MM (Standard 07:30); an Tagen ohne Eintrag kommt keine Nachricht. " +
      "Schaltet die Organisation die Heute-Liste ab, gilt das vorrangig.",
    parameters: {
      type: "object",
      properties: {
        an: { type: "boolean" },
        startansicht: { type: "boolean" },
        ansicht: { type: "string", enum: ["liste", "karten"] },
        anrufe: { type: "boolean" },
        freigaben: { type: "boolean" },
        leads: { type: "boolean" },
        radar: { type: "boolean" },
        vorgemerkt: { type: "boolean", description: "Vorgemerkte Anrufe (aus Workflows und Chat)" },
        telegram: { type: "boolean", description: "Morgentext per Telegram" },
        uhrzeit: { type: "string", description: "Uhrzeit des Morgentexts, HH:MM" },
      },
    },
    schema: yup
      .object({
        an: yup.boolean().optional(),
        startansicht: yup.boolean().optional(),
        ansicht: yup.string().oneOf(["liste", "karten"]).optional(),
        anrufe: yup.boolean().optional(),
        freigaben: yup.boolean().optional(),
        leads: yup.boolean().optional(),
        radar: yup.boolean().optional(),
        vorgemerkt: yup.boolean().optional(),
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
      if (args.ansicht !== undefined) teile.push(`Ansicht → ${args.ansicht === "karten" ? "Karten zum Wischen" : "Liste"}`);
      if (args.anrufe !== undefined) teile.push(`Anrufe → ${anAus(args.anrufe)}`);
      if (args.freigaben !== undefined) teile.push(`Freigaben → ${anAus(args.freigaben)}`);
      if (args.leads !== undefined) teile.push(`LinkedIn-Leads → ${anAus(args.leads)}`);
      if (args.radar !== undefined) teile.push(`Radar-Treffer → ${anAus(args.radar)}`);
      if (args.vorgemerkt !== undefined) teile.push(`Vorgemerkte Anrufe → ${anAus(args.vorgemerkt)}`);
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
        ...(args.ansicht !== undefined ? { ansicht: args.ansicht as HeuteAnsicht } : {}),
        arten: {
          ...(args.anrufe !== undefined ? { anruf: args.anrufe } : {}),
          ...(args.freigaben !== undefined ? { freigabe: args.freigaben } : {}),
          ...(args.leads !== undefined ? { lead: args.leads } : {}),
          ...(args.radar !== undefined ? { radar: args.radar } : {}),
          ...(args.vorgemerkt !== undefined ? { vorgemerkt: args.vorgemerkt } : {}),
        },
        telegram: { ...(args.telegram !== undefined ? { an: args.telegram } : {}), ...(args.uhrzeit !== undefined ? { uhrzeit: args.uhrzeit } : {}) },
      });
      deps.get()?.einstellungGeaendert();
      return { geaendert: true, ...next };
    },
  });

  const vormerken = defineTool({
    name: "heute_vormerken",
    summary: "Personen oder Firmen als einzelne Anrufe auf die Heute-Liste setzen, je Person ein abhakbarer Eintrag (im Chat mit Bestätigung, im Workflow ohne).",
    category: "heute liste auf die heute-liste setzen vormerken anrufen merken wiedervorlage person firma workflow ergebnis ansprechpartner geschaeftsfuehrer",
    description:
      "Setzt Anrufe auf die Heute-Liste des Nutzers: je Eintrag genau EINE Person einer Firma (oder nur die Firma) als eigener, einzeln abhakbarer Eintrag der Art 'anruf'. " +
      "„Auf die Heute-Liste“, „auf meine Liste für heute“, „merk mir zum Anrufen vor“ meint IMMER dieses Werkzeug, nicht eine Sammelfreigabe. Mehrere Personen derselben Firma = mehrere Einträge. " +
      "Je Eintrag: companyId (Pflicht, aus der Firmensuche oder dem Workflow-Item, nie raten), Person über personId oder personName mit rolle, Weg über linkedin, telefon oder email " +
      "(ohne Nummer nimmt AVA wie bei jedem Anruf Durchwahl oder Zentrale aus den Firmendaten), anlass als EIN Satz (Pflicht), optional quelleUrl (Fundstelle), faelligAb (JJJJ-MM-TT) und ablaufTage " +
      `(Standard ${HEUTE_VORMERKEN_ABLAUF_TAGE}). Ein Eintrag direkt in den Feldern oder mehrere unter eintraege (höchstens 200). ` +
      `Je Person und Firma gibt es höchstens einen offenen Eintrag: Erneutes Vormerken frischt ihn auf, statt ihn doppelt anzulegen. Was ein Workflow schon erledigt oder abgelehnt hat, setzt er ${HEUTE_VORMERKEN_SPERRE_TAGE} Tage nicht wieder auf die Liste. ` +
      "Firmen, die der Nutzer abgelehnt hat oder die nicht in Meine Firmen stehen, sowie als falsch abgelehnte Personen werden übersprungen (mit Grund im Ergebnis). " +
      "Im Workflow als Schritt im Modus perItem (je Item ein Eintrag), läuft ohne Freigabe; im Trockenlauf wird nur gezeigt, was entstünde. Abhaken, verschieben oder ablehnen danach mit heute_rueckmeldung.",
    parameters: {
      type: "object",
      properties: {
        ...EINTRAG_PARAMETER,
        eintraege: { type: "array", maxItems: 200, description: "Mehrere Einträge auf einmal, je Eintrag dieselben Felder wie oben", items: { type: "object", required: ["companyId", "anlass"], properties: EINTRAG_PARAMETER } },
      },
    },
    schema: yup
      .object({
        ...EINTRAG_FELDER,
        eintraege: yup.array().of(yup.object(EINTRAG_FELDER)).max(200).optional(),
      })
      .noUnknown(true),
    preview: (r: Record<string, any>) => {
      if (r.error) return r.error;
      if (r.abgebrochen) return "Nicht vorgemerkt";
      const teile = [r.angelegt ? `${r.angelegt} neu` : null, r.aufgefrischt ? `${r.aufgefrischt} aufgefrischt` : null, r.wiederOffen ? `${r.wiederOffen} wieder offen` : null, r.uebersprungen ? `${r.uebersprungen} übersprungen` : null].filter(Boolean);
      return `${r.vorschau ? "Vorschau Heute-Liste" : "Heute-Liste"}: ${teile.join(", ") || "nichts geändert"}`;
    },
    run: async (args, c) => {
      const dienst = deps.get();
      if (!dienst) return { error: "Heute-Liste noch nicht bereit." };
      if (!deps.erlaubt()) return gesperrt;
      const { eintraege: liste, ...einzeln } = args;
      const roh = liste && liste.length > 0 ? liste : einzeln.companyId || einzeln.anlass || einzeln.personName ? [einzeln] : [];
      if (roh.length === 0) return { error: "Nichts zum Vormerken: companyId und anlass fehlen (oder eintraege ist leer)." };
      const ohne = roh.filter((x) => !x.companyId || !x.anlass);
      if (ohne.length === roh.length) return { error: "Jeder Eintrag braucht companyId und anlass (ein Satz, warum der Anruf jetzt dran ist)." };

      const lauf = workflowLauf(c);
      const quelle: HeuteVormerkQuelle = lauf ? { art: "workflow", workflowId: lauf.workflowId, workflowName: lauf.workflowName, executionId: lauf.executionId } : { art: "chat" };
      // Firmenname: mitgegeben, sonst im Lauf aus den Stammdaten (sonst kennt ihn der Dienst aus Meldungen).
      const eingaben: HeuteVormerkung[] = [];
      for (const x of roh) {
        let companyName = x.companyName ?? null;
        if (!companyName && x.companyId && lauf?.firmenName) companyName = await lauf.firmenName(x.companyId).catch(() => null);
        eingaben.push({
          companyId: x.companyId ?? "",
          companyName,
          personId: x.personId ?? null,
          personName: x.personName ?? null,
          rolle: x.rolle ?? null,
          linkedin: x.linkedin ?? null,
          telefon: x.telefon ?? null,
          email: x.email ?? null,
          anlass: x.anlass ?? "",
          quelleUrl: x.quelleUrl ?? null,
          faelligAb: x.faelligAb ?? null,
          ablaufTage: x.ablaufTage ?? null,
        });
      }

      // Trockenlauf eines Workflows: nur zeigen, was entstuende; nichts speichern.
      if (lauf?.dryRun) {
        const vorschau = await dienst.vormerken(eingaben, quelle, { nurVorschau: true });
        return zusammenfassen(vorschau, { vorschau: true, ausgeblendet: dienst.vorgemerktAusgeblendet() });
      }
      // Im Chat fragt AVA vorher; im Workflow hat der Nutzer den Schritt selbst eingerichtet (lokale,
      // mit einem Klick rueckgaengig zu machende Wirkung), deshalb ohne Freigabe dazwischen (PM-2026-0068).
      if (!lauf) {
        const wer = eingaben
          .slice(0, 6)
          .map((x) => `${x.personName ?? x.companyName ?? x.companyId}${x.personName && (x.companyName ?? x.companyId) ? ` (${x.companyName ?? x.companyId})` : ""}`)
          .join(", ");
        const value = await c.ui.confirmAction(
          {
            kind: "additive",
            prompt: `Auf die Heute-Liste setzen: ${eingaben.length === 1 ? "1 Anruf" : `${eingaben.length} Anrufe`}, ${wer}${eingaben.length > 6 ? " …" : ""}?`,
            confirmValue: "ja",
            options: [{ value: "ja", label: "Vormerken" }, { value: "nein", label: "Abbrechen" }],
          },
          c.signal,
        );
        if (value !== "ja") return { abgebrochen: true, angelegt: 0, aufgefrischt: 0, wiederOffen: 0, uebersprungen: 0, eintraege: [] };
      }
      const ergebnisse = await dienst.vormerken(eingaben, quelle);
      return zusammenfassen(ergebnisse, { vorschau: false, ausgeblendet: dienst.vorgemerktAusgeblendet() });
    },
  });

  const verlauf = defineTool({
    name: "heute_verlauf",
    summary: "Rückschau: welche Personen in einem Zeitraum auf die Heute-Liste kamen, aus welchem Workflow-Lauf, neu, aufgefrischt oder übersprungen, und wie es heute um sie steht.",
    category: "heute liste verlauf historie rueckschau letzte tage woche uebergeben workflow lauf erledigt verschoben entfernt doppelt uebersprungen wer kam auf die liste",
    description:
      "Liefert den Verlauf der Übergaben an die Heute-Liste in einem Zeitraum (Standard: die letzten 7 Tage), neueste zuerst. Je Übergabe: Zeitpunkt (am), Person, Firma, Workflow und Lauf (oder Chat), " +
      "status (angelegt = neu, aufgefrischt = stand schon offen auf der Liste, also kein Doppel, wieder_offen, uebersprungen mit grund) und der heutige Stand (heute, heuteText): offen, spaeter, erledigt, verworfen, abgelaufen, entfallen, ausgeblendet, unbekannt; " +
      "auch Personen, die längst abgehakt, verschoben oder entfernt sind. `zaehler` und `jeLauf` fassen alles im Zeitraum zusammen, auch wenn ergebnisse gekürzt ist (gesamt nennt die volle Zahl). " +
      "Nutze es bei „wer kam letzte Woche auf die Liste“, „was wurde aus den Kandidaten von Montag“, „welche Personen hat der Workflow übergeben“, „warum fehlt X auf der Liste“ (suche). " +
      "Übersprungene mit dem Grund „Die Firma steht nicht in „Meine Firmen““ können bis Version 0.1.1030 zu Unrecht ausgelassen worden sein, weil die Kontaktrecherche noch lief: Will der Nutzer sie nachholen, setze sie mit heute_vormerken auf die Liste (Anlass aus dem Lauf); Doppel erkennt das Werkzeug selbst. " +
      "Läufe ohne Übergabe stehen hier nicht; die zeigt workflow_laeufe. Die Heute-Liste selbst (heute_liste) kennt nur, was jetzt dran ist.",
    parameters: {
      type: "object",
      properties: {
        ...ZEITRAUM_PARAMETER,
        workflow: { type: "string", description: "Nur Übergaben dieses Workflows (id oder Teil des Namens)" },
        executionId: { type: "string", description: "Nur Übergaben dieses Laufs" },
        status: { type: "string", enum: ["angelegt", "aufgefrischt", "wieder_offen", "uebersprungen"] },
        heute: { type: "string", enum: ["offen", "spaeter", "erledigt", "verworfen", "abgelaufen", "entfallen", "ausgeblendet", "unbekannt"], description: "Nur Übergaben mit diesem heutigen Stand" },
        suche: { type: "string", description: "Teil des Namens der Person oder Firma" },
        limit: { type: "integer", minimum: 1, maximum: 500, description: "Höchstens so viele Zeilen (Standard 200)" },
      },
    },
    schema: yup
      .object({
        ...ZEITRAUM_FELDER,
        workflow: yup.string().trim().optional(),
        executionId: yup.string().trim().optional(),
        status: yup.string().oneOf(["angelegt", "aufgefrischt", "wieder_offen", "uebersprungen"]).optional(),
        heute: yup.string().oneOf(["offen", "spaeter", "erledigt", "verworfen", "abgelaufen", "entfallen", "ausgeblendet", "unbekannt"]).optional(),
        suche: yup.string().trim().optional(),
        limit: yup.number().integer().min(1).max(500).optional(),
      })
      .noUnknown(true),
    preview: (r: Record<string, any>) => (r.error ? r.error : `${r.gesamt ?? 0} Übergaben an die Heute-Liste`),
    run: async (args) => {
      const dienst = deps.get();
      if (!dienst) return { error: "Heute-Liste noch nicht bereit." };
      if (!deps.erlaubt()) return gesperrt;
      const z = zeitraumAus(args);
      if ("error" in z) return z;
      const v = dienst.verlauf(z.vonMs, z.bisMs);
      const enthaelt = (text: string | null | undefined, q: string): boolean => (text ?? "").toLowerCase().includes(q.toLowerCase());
      const zeilen = v.zeilen.filter(
        (x) =>
          (!args.workflow || (x.quelle.art === "workflow" && (x.quelle.workflowId === args.workflow || enthaelt(x.quelle.workflowName, args.workflow)))) &&
          (!args.executionId || (x.quelle.art === "workflow" && x.quelle.executionId === args.executionId)) &&
          (!args.status || x.status === args.status) &&
          (!args.heute || x.heute === args.heute) &&
          (!args.suche || enthaelt(x.person, args.suche) || enthaelt(x.companyName, args.suche)),
      );
      const zaehle = (liste: typeof zeilen): Record<HeuteVormerkErgebnis["status"], number> => {
        const n = { angelegt: 0, aufgefrischt: 0, wieder_offen: 0, uebersprungen: 0 };
        for (const x of liste) n[x.status]++;
        return n;
      };
      const stand: Partial<Record<HeuteVerlaufZustand, number>> = {};
      // Je Eintrag einmal: Eine Person, die drei Laeufe aufgefrischt haben, steht nur einmal auf der Liste.
      const gezaehlt = new Set<string>();
      for (const x of zeilen) {
        if (!x.eintragId || gezaehlt.has(x.eintragId)) continue;
        gezaehlt.add(x.eintragId);
        stand[x.heute] = (stand[x.heute] ?? 0) + 1;
      }
      const jeLauf = new Map<string, typeof zeilen>();
      for (const x of zeilen) {
        const k = x.quelle.art === "workflow" ? x.quelle.executionId : "chat";
        jeLauf.set(k, [...(jeLauf.get(k) ?? []), x]);
      }
      const limit = args.limit ?? 200;
      return {
        zeitraum: { von: v.von, bis: v.bis },
        gesamt: zeilen.length,
        personenAufDerListe: gezaehlt.size,
        zaehler: zaehle(zeilen),
        standHeute: stand,
        jeLauf: Object.fromEntries(
          [...jeLauf].map(([k, liste]) => {
            const q = liste[0]!.quelle;
            return [k, { quelle: q.art === "workflow" ? q.workflowName : "Chat", ...(q.art === "workflow" ? { workflowId: q.workflowId } : {}), zuletzt: liste[0]!.am, ...zaehle(liste) }];
          }),
        ),
        ...(zeilen.length > limit ? { hinweis: `Gekürzt auf ${limit} von ${zeilen.length} Übergaben; für alle den Zeitraum teilen oder limit erhöhen.` } : {}),
        ergebnisse: zeilen.slice(0, limit).map(({ quelle: q, eintragId, ...x }) => ({
          ...x,
          statusText: STATUS_TEXT[x.status],
          workflow: q.art === "workflow" ? q.workflowName : "Chat",
          ...(q.art === "workflow" ? { workflowId: q.workflowId, executionId: q.executionId } : {}),
          ...(eintragId ? { id: eintragId } : {}),
        })),
      };
    },
  });

  return [liste, rueckmeldung, einstellen, vormerken, verlauf];
}

/** Ergebnis fuer Chat und Workflow: Zaehler, Hinweise und je Eintrag eine Zeile (wird im Workflow zu Items). */
function zusammenfassen(ergebnisse: HeuteVormerkErgebnis[], opt: { vorschau: boolean; ausgeblendet: boolean }) {
  const zahl = (s: HeuteVormerkErgebnis["status"]): number => ergebnisse.filter((x) => x.status === s).length;
  const hinweise: string[] = [];
  if (opt.vorschau) hinweise.push("Trockenlauf: Es wurde nichts auf die Heute-Liste gesetzt. So sähe es im echten Lauf aus.");
  if (opt.ausgeblendet) hinweise.push("Vorgemerkte Anrufe sind in den Einstellungen der Heute-Liste ausgeblendet; die Einträge sind gespeichert, erscheinen aber erst, wenn „Vorgemerkte Anrufe“ wieder an ist.");
  const ohneWeg = ergebnisse.filter((x) => x.status !== "uebersprungen" && !x.kanal).length;
  if (ohneWeg > 0 && !opt.vorschau) hinweise.push(`${ohneWeg === 1 ? "Ein Eintrag erscheint" : `${ohneWeg} Einträge erscheinen`}, sobald die Kontakte der Firma gelesen sind.`);
  return {
    ...(opt.vorschau ? { vorschau: true } : {}),
    angelegt: zahl("angelegt"),
    aufgefrischt: zahl("aufgefrischt"),
    wiederOffen: zahl("wieder_offen"),
    uebersprungen: zahl("uebersprungen"),
    ...(hinweise.length > 0 ? { hinweise } : {}),
    eintraege: ergebnisse.map((x) => ({ ...x, statusText: STATUS_TEXT[x.status] })),
  };
}
