// Kontaktstrecke KS2: Aus den Stufen einer Strecke entstehen gewoehnliche Workflows, die
// der Nutzer sehen und aendern kann (docs/PLAN_KONTAKTSTRECKE.md). Je Stufe ein Ablauf,
// der regelmaessig die Leads holt, fuer die diese Stufe vorzubereiten ist, und je Lead:
// Stand pruefen → Daten sammeln → Text schreiben → ablegen → festhalten.
//
// Nichts hier kennt eine bestimmte Strecke. Was vorbereitet wird, folgt aus dem Kanal der
// Stufe; ein unbekannter Kanal bekommt einen Ablauf, der die Stufe nur als „dran“ meldet.
// Die Ablaeufe versenden nichts: Ausfuehren und Bestaetigen bleibt beim Menschen.

import type { WorkflowConnections, WorkflowDefinition, WorkflowNode } from "../../shared/workflow-types";
import { DEFAULT_WORKFLOW_SETTINGS } from "../../shared/workflow-types";
import { ERLEDIGT_STANDARD, type Kontaktstrecke, type StreckenStufe } from "../../shared/kontaktstrecke-types";
import { kanalName } from "./erklaeren";

/** Heutiges Datum in Deutschland als JJJJ-MM-TT (wie im Gateway). */
export function heuteBerlin(jetzt: Date = new Date()): string {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Berlin", year: "numeric", month: "2-digit", day: "2-digit" }).format(jetzt);
}

export type Entwurfsart = "mail" | "linkedin_vernetzung" | "linkedin_nachricht" | "brief" | "anruf" | null;

/** Welche Art Entwurf eine Stufe braucht; null = kein Text, die Stufe wird nur gemeldet. */
export function entwurfsart(stufe: StreckenStufe): Entwurfsart {
  if (stufe.kanal === "mail") return "mail";
  if (stufe.kanal === "brief") return "brief";
  if (stufe.kanal === "telefon") return "anruf";
  if (stufe.kanal === "linkedin") {
    const erledigt = stufe.erledigtDurch && stufe.erledigtDurch.length > 0 ? stufe.erledigtDurch : (ERLEDIGT_STANDARD.linkedin ?? []);
    // Wird die Stufe durch die gesendete Kontaktanfrage erledigt, ist es die Notiz zur Anfrage; sonst eine Nachricht.
    return erledigt.includes("angefragt") && !stufe.ausloeser ? "linkedin_vernetzung" : "linkedin_nachricht";
  }
  return null;
}

type Knoten = Omit<WorkflowNode, "id" | "position">;

const kette = (namen: string[]): WorkflowConnections => {
  const c: WorkflowConnections = {};
  for (let i = 0; i < namen.length - 1; i++) c[namen[i]!] = { main: [[{ node: namen[i + 1]!, index: 0 }]] };
  return c;
};

const BEGINN = "Stufe beginnen";
const VORB = "Ansprache vorbereiten";
const beginn = (feld: string): string => `$('${BEGINN}').first().json.${feld}`;
const vorb = (feld: string): string => `$('${VORB}').first().json.${feld}`;

/** Was jeder Text-Schritt aus der Vorbereitung bekommt. */
const DATEN =
  `Empfänger: {{ ${vorb("empfaenger")} }}\n` +
  `Firma: {{ ${vorb("firma")} }}\n` +
  `Anlässe (nur diese Fakten verwenden, nichts erfinden): {{ ${vorb("aufhaenger")} }}\n` +
  `Eigenes Angebot: {{ ${vorb("angebot")} }}\n` +
  `Stil des Nutzers: {{ ${vorb("stil")} ?? 'keine Vorgabe' }}\n` +
  `Bisherige Kontakte: {{ ${vorb("verlauf")} ?? 'keine' }}\n` +
  `Regeln für diese Art: {{ ${vorb("regeln")} }}`;

const festhalten = (stufe: StreckenStufe, extra: Record<string, unknown>): Knoten => ({
  name: "Festhalten",
  type: "tool",
  mode: "perItem",
  confirmed: true,
  parameters: { tool: "strecke_schritt_melden", args: { leadId: `{{ ${beginn("leadId")} }}`, kanal: stufe.kanal, ereignis: "entwurf", stufe: stufe.id, ...extra } },
});

const auslassen = (stufe: StreckenStufe, grund: string): Knoten => ({
  name: "Auslassen",
  type: "tool",
  mode: "perItem",
  parameters: { tool: "strecke_stufe_auslassen", args: { companyId: "{{ $company.companyId }}", leadId: `{{ ${beginn("leadId")} }}`, stufe: stufe.id, grund } },
});

export interface AblaufPlan {
  /** Stufe, zu der der Ablauf gehoert; null = Ablauf der ganzen Strecke (Tagesfreigabe, Pruefung). */
  stufe: string | null;
  def: Pick<WorkflowDefinition, "name" | "description" | "nodes" | "connections" | "trigger" | "variables" | "settings" | "origin">;
  /** Was der Nutzer wissen sollte (z. B. fehlendes Werkzeug). */
  hinweis?: string;
}

function definition(name: string, description: string, knoten: Knoten[], connections: WorkflowConnections, trigger: WorkflowDefinition["trigger"], scope: "company" | "none"): AblaufPlan["def"] {
  return {
    name,
    description,
    nodes: knoten.map((n, i) => ({ ...n, id: `n${i}`, position: [80 + i * 260, 120] as [number, number] })),
    connections,
    variables: {},
    // Still: Die Heute-Liste zeigt, was auf den Menschen wartet; ein fertiger Lauf ist keine Meldung.
    settings: { ...DEFAULT_WORKFLOW_SETTINGS, scope, notifyOnFinish: false },
    origin: { kind: "assistant" },
    trigger,
  };
}

function ablaufFuerStufe(s: Kontaktstrecke, stufe: StreckenStufe, takt: number, werkzeugDa: (n: string) => boolean): AblaufPlan {
  const art = entwurfsart(stufe);
  const trigger: WorkflowDefinition["trigger"] = { kind: "schedule", intervalMinutes: takt, companySource: { kind: "strecke", streckeId: s.id, stufe: stufe.id, limit: 100 } };
  const name = `${s.name}: ${stufe.name} vorbereiten`;
  const start: Knoten = { name: "Start", type: "trigger", parameters: {} };
  const beginnen: Knoten = { name: BEGINN, type: "tool", mode: "allItems", parameters: { tool: "strecke_stufe_beginnen", args: { companyId: "{{ $company.companyId }}", stufe: stufe.id, streckeId: s.id } } };
  const dran: Knoten = { name: "Nur wenn dran", type: "filter", parameters: { condition: "{{ $json.weiter === true }}" } };
  const vorbereiten = (a: string): Knoten => ({
    name: VORB,
    type: "tool",
    mode: "perItem",
    parameters: { tool: "ansprache_vorbereiten", args: { companyId: `{{ ${beginn("companyId")} }}`, art: a, empfaenger: `{{ ${beginn("person")} ?? undefined }}`, personId: `{{ ${beginn("personId")} ?? undefined }}` } },
  });
  const wer = stufe.ausfuehrung === "ava" ? "Ausgeführt wird erst nach deiner Freigabe dieser einen Fassung." : "Ausführen und bestätigen bleibt bei dir.";
  const beschreibung = (was: string): string => `Bereitet für jeden Lead der Strecke „${s.name}“, bei dem „${stufe.name}“ dran ist, ${was} vor und hält das fest. ${wer} Versendet wird hier nichts.`;

  if (art === "mail") {
    const knoten: Knoten[] = [
      start,
      beginnen,
      dran,
      vorbereiten("mail"),
      { name: "Adresse vorhanden", type: "if", parameters: { condition: "{{ !!$json.empfaenger && !!$json.empfaenger.email && $json.empfaenger.emailStatus !== 'abgelehnt' }}" } },
      {
        name: "Mail schreiben",
        type: "ai",
        mode: "perItem",
        parameters: {
          prompt: `Schreib die E-Mail für diesen Schritt der Ansprache („${stufe.name}“). Halte dich genau an die Regeln, verwende nur die genannten Fakten, mit Anrede und Grußformel, ohne Signatur.\n\n${DATEN}`,
          outputSchema: { type: "object", required: ["betreff", "text"], properties: { betreff: { type: "string" }, text: { type: "string" } } },
        },
      },
      {
        name: "Entwurf ablegen",
        type: "tool",
        mode: "perItem",
        confirmed: true,
        parameters: {
          tool: "mail_entwurf_ablegen",
          args: { an: [`{{ ${vorb("empfaenger.email")} }}`], betreff: "{{ $json.betreff }}", text: "{{ $json.text }}", companyId: `{{ ${beginn("companyId")} }}`, leadId: `{{ ${beginn("leadId")} }}`, stufe: stufe.id },
        },
      },
      festhalten(stufe, { beleg: "{{ $json.belegHash ?? undefined }}" }),
      auslassen(stufe, "Für die Person ist keine nutzbare Mail-Adresse bekannt."),
    ];
    return {
      stufe: stufe.id,
      def: definition(name, beschreibung("einen Mail-Entwurf in deinem Postfach"), knoten, {
        ...kette(["Start", BEGINN, "Nur wenn dran", VORB, "Adresse vorhanden"]),
        "Adresse vorhanden": { main: [[{ node: "Mail schreiben", index: 0 }], [{ node: "Auslassen", index: 0 }]] },
        ...kette(["Mail schreiben", "Entwurf ablegen", "Festhalten"]),
      }, trigger, "company"),
      ...(werkzeugDa("mail_entwurf_ablegen") ? {} : { hinweis: "Für Mail-Entwürfe muss das Entwurfs-Postfach eingerichtet sein." }),
    };
  }

  if (art === "linkedin_vernetzung" || art === "linkedin_nachricht") {
    const was = art === "linkedin_vernetzung" ? "die Notiz zur Kontaktanfrage" : "die Nachricht";
    const knoten: Knoten[] = [
      start,
      beginnen,
      dran,
      vorbereiten(art),
      { name: "Profil vorhanden", type: "if", parameters: { condition: "{{ !!$json.empfaenger && !!$json.empfaenger.linkedin }}" } },
      {
        name: "Text schreiben",
        type: "ai",
        mode: "perItem",
        parameters: {
          prompt: `Schreib ${was} auf LinkedIn für diesen Schritt („${stufe.name}“). Halte dich genau an die Regeln (Länge!), verwende nur die genannten Fakten. Der Mensch kopiert den Text und sendet selbst; gib nur den Text zurück.\n\n${DATEN}`,
          outputSchema: { type: "object", required: ["text"], properties: { text: { type: "string" } } },
        },
      },
      festhalten(stufe, { entwurf: "{{ $json.text }}", link: `{{ ${vorb("empfaenger.linkedin")} }}` }),
      auslassen(stufe, "Für die Person ist kein LinkedIn-Profil bekannt."),
    ];
    return {
      stufe: stufe.id,
      def: definition(name, beschreibung(`${was} auf LinkedIn zum Kopieren`), knoten, {
        ...kette(["Start", BEGINN, "Nur wenn dran", VORB, "Profil vorhanden"]),
        "Profil vorhanden": { main: [[{ node: "Text schreiben", index: 0 }], [{ node: "Auslassen", index: 0 }]] },
        ...kette(["Text schreiben", "Festhalten"]),
      }, trigger, "company"),
    };
  }

  // Der Dienst verschickt einen dort angelegten Brief: nichts zu schreiben, nur zur Freigabe stellen.
  if (art === "brief" && stufe.dienstVorlageId) {
    const knoten: Knoten[] = [
      start,
      beginnen,
      dran,
      festhalten(stufe, { entwurf: `Der Brief ist beim Versanddienst angelegt (Kennung ${stufe.dienstVorlageId}). Nach deiner Freigabe geht er an:\n\n{{ ($json.anschrift ?? []).join('\\n') }}` }),
    ];
    return { stufe: stufe.id, def: definition(name, `Stellt für jeden Lead der Strecke „${s.name}“, bei dem „${stufe.name}“ dran ist, den beim Versanddienst angelegten Brief zur Freigabe. Versendet wird hier nichts.`, knoten, kette(knoten.map((k) => k.name)), trigger, "company") };
  }

  if (art === "brief") {
    const dokument = werkzeugDa("dokument_erzeugen");
    const knoten: Knoten[] = [
      start,
      beginnen,
      dran,
      vorbereiten("brief"),
      {
        name: "Brief schreiben",
        type: "ai",
        mode: "perItem",
        parameters: {
          prompt: `Schreib den Brief für diesen Schritt („${stufe.name}“): Betreff, persönliche Anrede, Absätze, Grußformel. Halte dich genau an die Regeln, verwende nur die genannten Fakten und Zahlen, rechne nichts selbst.\n\n${DATEN}`,
          outputSchema: { type: "object", required: ["betreff", "anrede", "absaetze", "grussformel"], properties: { betreff: { type: "string" }, anrede: { type: "string" }, absaetze: { type: "array", items: { type: "string" } }, grussformel: { type: "string" } } },
        },
      },
      ...(dokument
        ? [
            {
              name: "Dokument erzeugen",
              type: "tool" as const,
              mode: "perItem" as const,
              confirmed: true,
              parameters: {
                tool: "dokument_erzeugen",
                args: { empfaenger: `{{ ${beginn("anschrift")} }}`, betreff: "{{ $json.betreff }}", anrede: "{{ $json.anrede }}", text: "{{ $json.absaetze.join('\\n\\n') }}", grussformel: "{{ $json.grussformel }}", titel: `{{ 'Brief an ' + (${beginn("person")} ?? ${beginn("firma")}) }}` },
              },
            },
            festhalten(stufe, { dokumentId: "{{ $json.dokumentId ?? undefined }}", beleg: "{{ $json.pruefsumme ?? undefined }}", entwurf: "{{ $('Brief schreiben').first().json.betreff }}" }),
          ]
        : [festhalten(stufe, { entwurf: "{{ $json.betreff + '\\n\\n' + $json.anrede + '\\n\\n' + $json.absaetze.join('\\n\\n') + '\\n\\n' + $json.grussformel }}" })]),
    ];
    return {
      stufe: stufe.id,
      def: definition(name, beschreibung(dokument ? "einen Brief als fertiges Dokument" : "einen Brief als Text"), knoten, kette(knoten.map((k) => k.name)), trigger, "company"),
      ...(dokument ? {} : { hinweis: "Das Werkzeug für Dokumente steht nicht bereit; der Brief wird als Text vorbereitet." }),
    };
  }

  if (art === "anruf") {
    const knoten: Knoten[] = [
      start,
      beginnen,
      dran,
      vorbereiten("anruf"),
      {
        name: "Leitfaden schreiben",
        type: "ai",
        mode: "perItem",
        parameters: {
          prompt:
            `Schreib den Leitfaden für den Anruf („${stufe.name}“) in Stichpunkten: Einstieg mit Bezug auf die bisherigen Kontakte, Fragen, Nutzen in einem Satz, Einwände mit Antwort, Ziel des Gesprächs, Text für die Mailbox. Halte dich genau an die Regeln, verwende nur die genannten Fakten.\n\n${DATEN}\n\n` +
            `Erreichbarkeit laut Daten: {{ ${vorb("empfaenger")} }}`,
          outputSchema: { type: "object", required: ["leitfaden"], properties: { leitfaden: { type: "string", description: "Der Leitfaden als Text mit Zwischenüberschriften und Stichpunkten, ohne Markdown-Zeichen" } } },
        },
      },
      festhalten(stufe, { entwurf: "{{ $json.leitfaden }}" }),
    ];
    return { stufe: stufe.id, def: definition(name, beschreibung("einen Leitfaden für den Anruf"), knoten, kette(knoten.map((k) => k.name)), trigger, "company") };
  }

  // Unbekannter Kanal: nichts zu schreiben, aber der Mensch soll sehen, dass der Schritt dran ist.
  const knoten: Knoten[] = [start, beginnen, dran, festhalten(stufe, { entwurf: `Der Schritt „${stufe.name}“ (${kanalName(stufe.kanal)}) ist dran.` })];
  return { stufe: stufe.id, def: definition(name, `Meldet für jeden Lead der Strecke „${s.name}“, bei dem „${stufe.name}“ dran ist, dass der Schritt auf dich wartet.`, knoten, kette(knoten.map((k) => k.name)), trigger, "company") };
}

/** Alle Ablaeufe einer Strecke: Pruefung neuer Leads, Tagesfreigabe, je Stufe die Vorbereitung. */
export function ablaeufeFuerStrecke(s: Kontaktstrecke, o: { takt: number; werkzeugDa: (name: string) => boolean }): AblaufPlan[] {
  const plan: AblaufPlan[] = [];
  if (s.zufuhr && o.werkzeugDa("strecke_kandidaten")) {
    const knoten: Knoten[] = [
      { name: "Start", type: "trigger", parameters: {} },
      { name: "Kandidaten nachfüllen", type: "tool", mode: "allItems", confirmed: true, parameters: { tool: "strecke_kandidaten", args: { streckeId: s.id } } },
    ];
    plan.push({
      stufe: null,
      def: definition(
        `${s.name}: Kandidaten nachfüllen`,
        `Sucht neue Kandidaten für die Strecke „${s.name}“ (Registerfirmen im Umkreis von ${s.zufuhr.radiusKm} km um ${s.zufuhr.near}) und nimmt so viele auf, wie für den Vorrat nötig sind. Reicht der Vorrat, passiert nichts.`,
        knoten,
        kette(knoten.map((k) => k.name)),
        { kind: "schedule", intervalMinutes: Math.max(o.takt, 60) },
        "none",
      ),
    });
  }
  if (s.kriterien.length > 0 && o.werkzeugDa("strecke_lead_pruefen")) {
    const knoten: Knoten[] = [
      { name: "Start", type: "trigger", parameters: {} },
      { name: "Kriterien prüfen", type: "tool", mode: "allItems", confirmed: true, parameters: { tool: "strecke_lead_pruefen", args: { companyId: "{{ $company.companyId }}" } } },
    ];
    plan.push({
      stufe: null,
      def: definition(
        `${s.name}: Leads prüfen`,
        `Prüft neue Leads der Strecke „${s.name}“ gegen die Kriterien, von der günstigsten Datenquelle zur teuersten. Was alle Pflichtkriterien belegt, kommt in den Vorrat; was eines verfehlt, scheidet aus; Unbelegtes kommt in die Prüfliste.`,
        knoten,
        kette(knoten.map((k) => k.name)),
        { kind: "schedule", intervalMinutes: o.takt, companySource: { kind: "strecke", streckeId: s.id, status: "pruefung", limit: 100 } },
        "company",
      ),
    });
  }
  {
    const knoten: Knoten[] = [
      { name: "Start", type: "trigger", parameters: {} },
      { name: "Tagesfreigabe", type: "tool", mode: "allItems", confirmed: true, parameters: { tool: "strecke_tagesfreigabe", args: { streckeId: s.id } } },
    ];
    plan.push({
      stufe: null,
      def: definition(
        `${s.name}: Tagesfreigabe`,
        `Gibt an jedem Arbeitstag qualifizierte Leads aus dem Vorrat in die Strecke „${s.name}“${s.tagesziel ? `, bis ${s.tagesziel} für den Tag erreicht sind` : ""}. Mehrere Läufe am selben Tag geben nicht mehr frei.`,
        knoten,
        kette(knoten.map((k) => k.name)),
        { kind: "schedule", intervalMinutes: o.takt },
        "none",
      ),
    });
  }
  for (const stufe of s.stufen) plan.push(ablaufFuerStufe(s, stufe, o.takt, o.werkzeugDa));
  return plan;
}
