// Verfolgung im Entwurfs-Postfach als Selbstbedienung im Chat
// (docs/PLAN_KONTAKTSTRECKE.md, E3 und KS4): Stand zeigen, ein- und ausschalten,
// LinkedIn-Benachrichtigungen und Takt einstellen, sofort pruefen.
//
// Einschalten ist ein Opt-in je Postfach. Die Rueckfrage sagt in Alltagssprache,
// was AVA dann liest und was nicht. Zugangsdaten gibt es hier nie; das Postfach
// richtet der Nutzer in den Einstellungen ein.

import * as yup from "yup";
import { defineTool, userDeclined } from "../define-tool";
import type { Tool } from "../types";
import type { MailVerfolgungSteuerung } from "../../mail-entwurf/verfolgung/dienst";
import { VERFOLGUNG_TAKT, type VerfolgungLauf, type VerfolgungStand } from "../../../shared/mail-verfolgung";

export interface MailVerfolgungToolDeps {
  /** Der Dienst entsteht nach der Werkzeugliste; deshalb auch als Abruf moeglich. */
  verfolgung: MailVerfolgungSteuerung | null | undefined | (() => MailVerfolgungSteuerung | null);
}

const AKTIONEN = ["stand", "einschalten", "ausschalten", "einstellen", "pruefen"] as const;

const NICHT_BEREIT = "Die Verfolgung ist in dieser AVA gerade nicht verfügbar.";

const LINKEDIN_ZEILE = "• Benachrichtigungen von LinkedIn in deinem Posteingang: „Kontaktanfrage angenommen“ und „hat kommentiert“ oder „hat dich erwähnt“";

/** Rueckfrage beim Einschalten: was gelesen wird und was nicht. */
export function einschaltText(postfach: string, taktMinuten: number, linkedin: boolean): string {
  return [
    `Soll ich im Postfach ${postfach} verfolgen, was aus den Entwürfen wird, die ich dir dort ablege?`,
    "",
    `Dann sehe ich alle ${taktMinuten} Minuten nach und lese:`,
    "• bei deinen gesendeten Mails nur Empfänger, Betreff und Datum, um zu erkennen, welchen meiner Entwürfe du abgeschickt hast",
    "• im Posteingang von jeder neuen Mail zuerst nur Absender, Betreff, Datum und worauf sie sich bezieht, nicht den Inhalt",
    "• den Inhalt nur von: Antworten auf diese Entwürfe, Mails von den Adressen, an die sie gingen, und Meldungen, dass eine Adresse nicht erreichbar ist",
    ...(linkedin ? [LINKEDIN_ZEILE] : []),
    "",
    "Das mache ich nicht:",
    "• andere Mails öffnen oder speichern",
    "• Mails senden, beantworten, verschieben, löschen oder als gelesen markieren",
    ...(linkedin ? [] : ["• Benachrichtigungen von LinkedIn auswerten (das kannst du getrennt dazuschalten)"]),
    "",
    "Den Text einer Antwort gebe ich einmal an dein KI-Modell, damit es sie einordnet (zum Beispiel Interesse, Absage, Abwesenheit). Sonst bleibt er auf deinem Gerät. Du kannst das jederzeit wieder ausschalten.",
  ].join("\n");
}

function datumText(iso: string | null): string {
  if (!iso) return "noch nie";
  const d = new Date(iso);
  return Number.isFinite(d.getTime()) ? d.toLocaleString("de-DE", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "unbekannt";
}

/** Stand in einem Satz, fuer die Vorschau und als Text an das Modell. */
export function standText(s: VerfolgungStand): string {
  if (!s.verfuegbar) return s.grund ?? "Die Verfolgung ist hier nicht verfügbar.";
  const z = s.zahlen;
  const zahlen = `${z.verfolgt} Entwürfe abgelegt, davon ${z.gesendet} gesendet, ${z.beantwortet} beantwortet, ${z.unzustellbar} unzustellbar, ${z.offen} noch nicht abgeschickt`;
  if (!s.an) return `Die Verfolgung ist ausgeschaltet (${s.postfach ?? "Entwurfs-Postfach"}). ${zahlen}.`;
  return (
    `Die Verfolgung ist eingeschaltet (${s.postfach ?? "Entwurfs-Postfach"}, alle ${s.taktMinuten} Minuten, LinkedIn-Benachrichtigungen ${s.linkedin ? "an" : "aus"}). ` +
    `Zuletzt nachgesehen: ${datumText(s.letzterLauf)}. ${zahlen}.` +
    (s.letzterFehler ? ` Letzter Versuch ohne Erfolg: ${s.letzterFehler}` : "") +
    (s.hinweis ? ` ${s.hinweis}` : "") +
    (z.ausstehend > 0 ? ` ${z.ausstehend} erkannte Ereignisse sind noch nicht verbucht.` : "")
  );
}

function laufText(l: VerfolgungLauf): string {
  switch (l.status) {
    case "ok":
      return l.gemeldet > 0 ? `Nachgesehen: ${l.gemeldet} ${l.gemeldet === 1 ? "neues Ereignis" : "neue Ereignisse"}.` : "Nachgesehen: nichts Neues.";
    case "laeuft":
      return "Ich sehe gerade schon nach; das Ergebnis kommt gleich.";
    case "aus":
      return "Die Verfolgung ist ausgeschaltet.";
    case "pausiert":
      return "Die Verfolgung pausiert gerade.";
    case "nicht_verfuegbar":
      return l.fehler ?? "Die Verfolgung ist hier nicht verfügbar.";
    default:
      return `Nachsehen hat nicht geklappt: ${l.fehler ?? "unbekannter Fehler"}`;
  }
}

type Ergebnis = { ok: boolean; text: string; stand?: VerfolgungStand; error?: string } | ReturnType<typeof userDeclined>;

export function buildMailVerfolgungTools(deps: MailVerfolgungToolDeps): Tool[] {
  const werkzeug = defineTool({
    name: "mail_verfolgung",
    summary: "Verfolgung der Mail-Entwürfe: zeigt, ob Entwürfe gesendet, beantwortet oder unzustellbar sind; ein- und ausschalten.",
    category: "mail entwurf entwuerfe verfolgung verfolgen antwort antworten gesendet abgeschickt unzustellbar ruecklaeufer bounce postfach linkedin benachrichtigung einstellungen",
    description:
      "AVA legt Mail-Entwürfe ins Postfach des Nutzers, der sie selbst abschickt. Mit der Verfolgung erkennt AVA danach, ob ein Entwurf abgeschickt wurde, " +
      "ob eine Antwort kam (eingeordnet als Interesse, Einwand, später, Absage, Widerspruch, Abwesenheit oder unklar) und ob eine Adresse unzustellbar ist. " +
      "Dafür liest AVA eng begrenzt im Entwurfs-Postfach; gesendet oder beantwortet wird darüber nie. Standard ist aus. `aktion`:\n" +
      "- 'stand': an oder aus, letzter Lauf, Zahlen (abgelegt, gesendet, beantwortet, unzustellbar).\n" +
      "- 'einschalten': fragt den Nutzer mit einer Erklärung, was gelesen wird. Optional `linkedin` (Benachrichtigungen von LinkedIn mit auswerten) und `taktMinuten` (5 bis 120, Standard 15). " +
      "NUR aufrufen, wenn der Nutzer das Einschalten ausdrücklich möchte; nie von dir aus und nie als Nebenschritt einer anderen Aufgabe. Danach dem Nutzer in eigenen Worten sagen, was gelesen wird und was nicht (`text` der Antwort).\n" +
      "- 'ausschalten': AVA liest nichts mehr im Postfach; Entwürfe ablegen geht weiter.\n" +
      "- 'einstellen' mit `linkedin` und/oder `taktMinuten`: bei eingeschalteter Verfolgung ändern.\n" +
      "- 'pruefen': sofort nachsehen statt auf den nächsten Takt zu warten.\n" +
      "Braucht das eingerichtete Entwurfs-Postfach (Einstellungen → Mail-Entwürfe; Zugangsdaten nie im Chat). Für Microsoft 365 und Outlook.com ist die Verfolgung nicht verfügbar.",
    parameters: {
      type: "object",
      required: ["aktion"],
      properties: {
        aktion: { type: "string", enum: [...AKTIONEN] },
        linkedin: { type: "boolean", description: "Benachrichtigungen von LinkedIn im Posteingang mit auswerten (Kontaktanfrage angenommen, Kommentar, Erwähnung)." },
        taktMinuten: { type: "number", description: "Abstand zwischen zwei Durchgängen in Minuten, 5 bis 120." },
      },
    },
    schema: yup
      .object({
        aktion: yup.string().oneOf([...AKTIONEN]).required(),
        linkedin: yup.boolean().optional(),
        taktMinuten: yup.number().integer().min(VERFOLGUNG_TAKT.min).max(VERFOLGUNG_TAKT.max).optional(),
      })
      .noUnknown(true),
    preview: (r: Ergebnis) => ("userDeclined" in r ? "abgebrochen" : r.error ? `Fehler: ${r.error}` : r.text),
    run: async (args, c): Promise<Ergebnis> => {
      const dienst = typeof deps.verfolgung === "function" ? deps.verfolgung() : deps.verfolgung;
      if (!dienst) return { ok: false, text: NICHT_BEREIT, error: NICHT_BEREIT };
      const stand = dienst.stand();
      const mitStand = (text: string, s: VerfolgungStand = dienst.stand()): Ergebnis => ({ ok: true, text, stand: s });
      const fehler = (text: string): Ergebnis => ({ ok: false, text, error: text, stand: dienst.stand() });
      const bestaetigt = async (prompt: string, label: string) =>
        (await c.ui.confirmAction(
          { kind: "mutating", prompt, confirmValue: "ja", options: [{ value: "ja", label }, { value: "nein", label: "Abbrechen" }] },
          c.signal,
        )) === "ja";

      if (args.aktion === "stand") return mitStand(standText(stand), stand);

      if (args.aktion === "pruefen") {
        if (!stand.verfuegbar) return fehler(stand.grund ?? NICHT_BEREIT);
        if (!stand.an) return fehler("Die Verfolgung ist ausgeschaltet. Mit aktion 'einschalten' kann der Nutzer sie einschalten.");
        const l = await dienst.lauf();
        return l.status === "fehler" || l.status === "nicht_verfuegbar" ? fehler(laufText(l)) : mitStand(`${laufText(l)} ${standText(dienst.stand())}`);
      }

      if (args.aktion === "ausschalten") {
        if (!stand.an) return mitStand("Die Verfolgung ist schon ausgeschaltet.", stand);
        if (!(await bestaetigt(`Verfolgung für ${stand.postfach ?? "dein Postfach"} ausschalten?\n\nIch lese dann nichts mehr in deinem Postfach und erkenne nicht mehr, ob Entwürfe abgeschickt oder beantwortet wurden. Entwürfe lege ich weiter ab.`, "Ausschalten"))) {
          return userDeclined("Verfolgung ausschalten");
        }
        return mitStand("Die Verfolgung ist ausgeschaltet. Ich lese nichts mehr im Postfach.", dienst.einstellen({ an: false }));
      }

      if (!stand.verfuegbar) return fehler(stand.grund ?? NICHT_BEREIT);

      if (args.aktion === "einschalten") {
        const linkedin = args.linkedin ?? (stand.an ? stand.linkedin : false);
        const takt = args.taktMinuten ?? stand.taktMinuten;
        if (stand.an && linkedin === stand.linkedin && takt === stand.taktMinuten) return mitStand(`Die Verfolgung ist schon eingeschaltet. ${standText(stand)}`, stand);
        const erklaerung = einschaltText(stand.postfach ?? "dein Postfach", takt, linkedin);
        // Hartes Opt-in: Das Lesen im Postfach schaltet nur der Mensch selbst ein. Kein Modus und keine
        // dauerhafte Erlaubnis ersetzt diese eine Frage (askChoice statt confirmAction).
        const ja = await c.ui.askChoice(erklaerung, [{ value: "ja", label: "Verfolgung einschalten" }, { value: "nein", label: "Abbrechen" }], c.signal);
        if (ja !== "ja") return userDeclined("Verfolgung einschalten");
        try {
          const neu = dienst.einstellen({ an: true, linkedin, taktMinuten: takt });
          return mitStand(`Die Verfolgung ist eingeschaltet. Das gilt jetzt:\n\n${erklaerung.split("\n").slice(2).join("\n")}`, neu);
        } catch (err) {
          return fehler(err instanceof Error ? err.message : String(err));
        }
      }

      // einstellen
      if (args.linkedin === undefined && args.taktMinuten === undefined) return fehler("Für 'einstellen' fehlt `linkedin` oder `taktMinuten`.");
      if (!stand.an) return fehler("Die Verfolgung ist ausgeschaltet. Mit aktion 'einschalten' kann der Nutzer sie einschalten.");
      const teile: string[] = [];
      if (args.linkedin !== undefined && args.linkedin !== stand.linkedin) {
        teile.push(
          args.linkedin
            ? `Benachrichtigungen von LinkedIn mit auswerten: Ich lese dann zusätzlich die Mails von LinkedIn in deinem Posteingang, die „Kontaktanfrage angenommen“, „hat kommentiert“ oder „hat dich erwähnt“ melden. Andere Mails von LinkedIn öffne ich nicht.`
            : "Benachrichtigungen von LinkedIn nicht mehr auswerten.",
        );
      }
      if (args.taktMinuten !== undefined && args.taktMinuten !== stand.taktMinuten) teile.push(`Künftig alle ${args.taktMinuten} Minuten nachsehen (bisher alle ${stand.taktMinuten}).`);
      if (teile.length === 0) return mitStand(`Das ist schon so eingestellt. ${standText(stand)}`, stand);
      if (!(await bestaetigt(`Verfolgung für ${stand.postfach ?? "dein Postfach"} ändern?\n\n${teile.join("\n")}`, "Speichern"))) return userDeclined("Verfolgung ändern");
      try {
        const neu = dienst.einstellen({ ...(args.linkedin !== undefined ? { linkedin: args.linkedin } : {}), ...(args.taktMinuten !== undefined ? { taktMinuten: args.taktMinuten } : {}) });
        return mitStand(`Gespeichert. ${standText(neu)}`, neu);
      } catch (err) {
        return fehler(err instanceof Error ? err.message : String(err));
      }
    },
  });

  return [werkzeug];
}
