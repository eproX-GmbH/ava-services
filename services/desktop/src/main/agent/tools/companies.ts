import * as yup from "yup";
import { embedQueries } from "./publications";
import { defineTool } from "../define-tool";
import type { GatewayClient } from "../gateway-client";
import type { Tool } from "../types";
import { getDb as getLinkedInDb, signalsForCompany } from "../../linkedin/db";
import { read as readLinkedInSettings } from "../../linkedin/store";
import { landText, statusWarnungText } from "../../firmen-status";
import { suchHinweis, websiteFuerSuche } from "../firmen-suche-hinweis";
import { kompakteKontakte, emailStatus, emailHerkunft, EMAIL_STATUS_HINWEIS } from "./kontakte-kompakt";
import { ladeFirmenliste } from "../real-candidate-source";
import { verarbeitungsstand, type MatrixZeile } from "../verarbeitungsstand";
import { pruefeFirmenDomain } from "../../firmen-web/domain-gate";
import { gateHinweis } from "./firma-finden";
import { isProcessingPaused, PROCESSING_PAUSED_MESSAGE } from "../../processing-control";
import { auswerten, domainVon, namenZerlegen, namensBeleg, suchAnfragen, trefferBewerten, zusatzAnfrage, zusatzAnfrageNoetig, type Fund, type SuchTreffer } from "../person-recherche";
import { ABFRAGE_FEHLER_HOECHSTENS, hatLuecke, NACHFRAGEN_HOECHSTENS, neueLuecke, nochOffen, TAKT_MS, warteFristMs, wartenHinweis, type EntscheiderLuecken } from "../entscheider-warten";
import { workflowLauf } from "../../workflows/lauf-kontext";
import type { EntscheiderPerson, EntscheiderStand, GesellschafterAntwort } from "../../../shared/gesellschafter-typen";
import { altersgrenzeText, inAltersgrenze, type Altersgrenze } from "../../../shared/person-dauer";

/** Person, die eine Altersgrenze nicht erfuellt oder deren Alter dafuer nicht reicht. */
type AltersAuslassung = { person: string; companyId: string; companyName: string | null; status: "uebersprungen"; grund: string; fehlt?: string };

/** Altersgrenze anwenden; niemand faellt ohne Name und Grund heraus. */
export function nachAltersgrenze(personen: EntscheiderPerson[], grenze: Altersgrenze, heute: Date = new Date()): { personen: EntscheiderPerson[]; ausgelassen: AltersAuslassung[] } {
  if (grenze.mindestens == null && grenze.hoechstens == null) return { personen, ausgelassen: [] };
  const ausgelassen: AltersAuslassung[] = [];
  const bleiben = personen.filter((p) => {
    const urteil = inAltersgrenze(p, grenze, heute);
    if (urteil === "ja") return true;
    ausgelassen.push({
      person: p.name,
      companyId: p.companyId,
      companyName: p.firma,
      status: "uebersprungen",
      ...(urteil === "nein"
        ? { grund: `Außerhalb der Altersgrenze (${altersgrenzeText(grenze)}).` }
        : {
            grund: p.geburtsjahr == null ? "Ohne Altersangabe: Im Register steht kein Geburtsdatum." : `Nur das Geburtsjahr ist bekannt, und es reicht für die Altersgrenze (${altersgrenzeText(grenze)}) nicht aus.`,
            fehlt: "alter",
          }),
    });
    return false;
  });
  return { personen: bleiben, ausgelassen };
}

/** P10 — Felder des Steckbriefs (Register-Grunddaten), die auch fuer ruhende Firmen sichtbar sind. */
const STECKBRIEF_FELDER = ["id", "name", "legalName", "legalForm", "registerType", "registerNumber", "districtCourt", "location", "city", "street", "zipCode", "country", "registerStatus", "closedAt", "insolvencyStatus", "insolvencyAt", "uid"] as const;

type ZustandAntwort = {
  aktivModell: boolean;
  zustaende: Array<{ companyId: string; zustand: "aktiv" | "ruhend"; geplant: "aktiv" | "ruhend" | null; geplantAb: string | null }>;
  aktivierung: { moeglich: boolean; ablehnung: Record<string, unknown> | null } | null;
};
let zustandClient: { request: <T>(path: string, init?: Record<string, unknown>) => Promise<T> } | null = null;

/**
 * Liefert null, wenn die Firma fuer den Nutzer aktiv ist (oder das Modell aus ist);
 * sonst Zustand, ob eine Aktivierung jetzt passt, und einen Hinweis fuers Modell.
 */
async function firmenZustand(companyId: string, zeile: MatrixZeile | null, signal: AbortSignal): Promise<{ zustand: "ruhend" | "nicht_in_liste"; aktivierung: unknown; hinweis: string } | null> {
  if (!zustandClient) return null;
  let z: ZustandAntwort;
  try {
    z = await zustandClient.request<ZustandAntwort>("/v1/firmen/zustand", { query: { companyIds: companyId, pruefen: "1" }, signal });
  } catch {
    return null;
  }
  if (!z.aktivModell) return null;
  const eintrag = z.zustaende[0];
  const inListe = zeile !== null;
  const ruhend = eintrag?.zustand === "ruhend";
  if (inListe && !ruhend) return null;
  const abl = z.aktivierung?.ablehnung ?? null;
  const passt = z.aktivierung ? z.aktivierung.moeglich : true;
  const vorgemerkt = eintrag?.geplant === "aktiv" ? ` Sie ist bereits zum Monatswechsel (${eintrag.geplantAb ?? ""}) zur Aktivierung vorgemerkt.` : "";
  const hinweis = !inListe
    ? passt
      ? "Die Firma steht noch nicht in Meine Firmen. Nimm sie SOFORT mit import_companies auf (kein Rueckfragen); danach company_get erneut."
      : "Die Firma steht noch nicht in Meine Firmen und das Kontingent ist voll: Biete die Wege aus `aktivierung.ablehnung` an (Plan wechseln bzw. Admin bitten, ab Monatswechsel aktivieren mit firma_aktivieren ab=monatswechsel). Nicht als 'liegt nicht vor' ausgeben."
    : passt
      ? `Die Firma ruht beim Nutzer: nur Grunddaten, keine Aufbereitung, keine Meldungen.${vorgemerkt} Frage kurz, ob du sie aktivieren sollst (firma_aktivieren), oder tu es, wenn der Nutzer das offensichtlich will.`
      : `Die Firma ruht beim Nutzer und das Kontingent ist voll.${vorgemerkt} Biete die Wege aus \`aktivierung.ablehnung\` an: Plan wechseln (plan_wechseln, nur Owner/Admin; Mitglieder bitten den Admin), ab Monatswechsel aktivieren (firma_aktivieren ab=monatswechsel, optional mit tausch), bei Free: Pro. Nicht als 'liegt nicht vor' ausgeben.`;
  return { zustand: inListe ? "ruhend" : "nicht_in_liste", aktivierung: z.aktivierung ? { moeglich: z.aktivierung.moeglich, ablehnung: abl } : null, hinweis };
}

// Read-only company tools (Phase 8.b).
//
// Each tool wraps one gateway endpoint from /v1/companies. Args are kept
// small — the model picks them, so simpler is better. Previews are short
// strings the renderer can render in a tool-result chip; the full result
// is fed back into the model via the `tool` message in the next loop.

interface Ctx {
  gateway: GatewayClient;
  /** T5 — Firmen des Tenants (aus den eigenen Vorgaengen). Lazy, weil
   *  der Aufruf das Gateway befragt; nur company_tech_stack braucht ihn. */
  getTenantCompanyIds: () => Promise<string[]>;
  /** Kontakte dieser Firma wurden geändert: Dubletten prüfen, Heute-Liste neu lesen. */
  kontakteGeaendert?: (companyId: string) => void;
}

function pickFirst<T>(...vals: T[]): T | undefined {
  for (const v of vals) {
    if (v !== undefined && v !== null && v !== ("" as unknown)) return v;
  }
  return undefined;
}

export function buildCompanyTools(ctx: Ctx): Tool[] {
  const { gateway } = ctx;
  zustandClient = gateway;

  const search = defineTool({
    name: "company_search",
    description:
      "Fuzzy-search companies by name (Deutschland, Oesterreich, Schweiz, Norwegen, Finnland seit Oktober 2026, Vereinigtes Koenigreich). Returns up to `limit` candidate matches (id, name, location, country DE | AT | CH | UK, registerStatus: ACTIVE | CLOSED = Registerblatt geschlossen/geloescht | LOESCHUNG_ANGEKUENDIGT = Loeschung angekuendigt; nenne dem Nutzer geloeschte oder in Loeschung befindliche Firmen ausdruecklich). Treffer ausserhalb Deutschlands tragen ein Feld `land` (z. B. \"Österreich, Firmenbuch FN 56247t\"): nenne das Land, wenn es fuer den Nutzer nicht offensichtlich ist, und gib beim Import (import_companies) dieses `country` je Zeile mit. Use this first when the user mentions a company by name. Nennt der Nutzer eine Website oder Domain (auch frueher im Gespraech, z. B. \"nexburg (nexburg.com)\"), gib sie IMMER als `website` mit: Firmen mit genau dieser Website kommen zuerst (`websiteTreffer: true`) und sind die gemeinte Firma, egal was die Namenssuche sonst liefert. Genau EIN passender Treffer heisst nur dann \"nicht nachfragen, direkt company_get\", wenn er ein websiteTreffer ist, in Deutschland liegt oder der Nutzer sein Land genannt hat; beachte immer das Feld `hinweis`. Mit gruendungVon/gruendungBis/sortierung laesst sich nach dem Gruendungsjahr filtern und sortieren; das Jahr ist nur fuer Firmen bekannt, deren Registerinhalt schon abgerufen wurde, und der Name wird dann woertlich gesucht.",
    parameters: {
      type: "object",
      properties: {
        q: { type: "string", description: "Company name (partial OK)." },
        website: { type: "string", description: "Website oder Domain, die der Nutzer zur Firma genannt hat (z. B. nexburg.com)." },
        limit: {
          type: "integer",
          description: "Max matches to return.",
          minimum: 1,
          maximum: 25,
          default: 10,
        },
        gruendungVon: { type: "integer", description: "Nur Firmen, die in diesem Jahr oder spaeter gegruendet wurden.", minimum: 1000, maximum: 2100 },
        gruendungBis: { type: "integer", description: "Nur Firmen, die in diesem Jahr oder frueher gegruendet wurden.", minimum: 1000, maximum: 2100 },
        sortierung: { type: "string", description: "Nach Gruendungsjahr sortieren: gruendung_auf (aelteste zuerst) oder gruendung_ab (juengste zuerst).", enum: ["gruendung_auf", "gruendung_ab"] },
      },
      required: ["q"],
    },
    schema: yup.object({
      q: yup.string().trim().min(1).required(),
      website: yup.string().trim().max(300).optional(),
      limit: yup.number().integer().min(1).max(25).default(10),
      gruendungVon: yup.number().integer().min(1000).max(2100).optional(),
      gruendungBis: yup.number().integer().min(1000).max(2100).optional(),
      sortierung: yup.string().oneOf(["gruendung_auf", "gruendung_ab"]).optional(),
    }),
    run: async (args, c) => {
      // Gruendungsjahr-Filter: Das Jahr kommt aus dem strukturierten
      // Registerinhalt, den nur abgerufene Firmen haben. Mit Filter sucht das
      // Gateway den Namensteil woertlich statt unscharf.
      const gruendung = {
        ...(args.gruendungVon !== undefined ? { gruendungVon: args.gruendungVon } : {}),
        ...(args.gruendungBis !== undefined ? { gruendungBis: args.gruendungBis } : {}),
        ...(args.sortierung ? { sortierung: args.sortierung } : {}),
      };
      // PM-2026-0059: genannte Website zuerst (Argument, Domain als Suchbegriff oder
      // genau eine Domain in der letzten Nutzernachricht).
      const such = websiteFuerSuche({ q: args.q, website: args.website }, c.nutzerText);
      if (such.website && such.quelle !== "argument") c.log(`website ${such.website} aus ${such.quelle}`);
      const data = await gateway.request<{
        items?: Array<Record<string, unknown>>;
        total?: number;
      }>("/v1/companies/search", {
        query: { q: such.q, limit: args.limit, ...(such.website ? { website: such.website } : {}), ...gruendung },
        signal: c.signal,
      });
      // Statuswarnung je Treffer (Insolvenz, Loeschung, Liquidation) an erster Stelle.
      // Treffer ueber die Website setzt das Gateway vorn an, auch ueber `limit` hinaus. Das
      // verlangte Limit gilt trotzdem: Ein Workflow mit limit 1 bekam sonst bis zu 23 Firmen
      // je Kandidat (PM-2026-0067).
      const items = (data.items ?? []).slice(0, args.limit).map((it) => {
        const w = statusWarnungText(it as never);
        const l = (it as { country?: string }).country && (it as { country?: string }).country !== "DE" ? landText(it as never) : null;
        // K2: Suchscore und Normalwerte (keine Insolvenz, Land DE) tragen
        // dem Modell nichts; 13.600 Aufrufe in 14 Tagen.
        const { score: _score, insolvencyStatus, country, ...rest } = it as { score?: number; insolvencyStatus?: string; country?: string };
        return {
          ...(w ? { statusWarnung: w } : {}),
          ...(l ? { land: l } : {}),
          ...rest,
          ...(insolvencyStatus && insolvencyStatus !== "NONE" ? { insolvencyStatus } : {}),
          ...(country && country !== "DE" ? { country } : {}),
        };
      });
      const mitWarnung = items.filter((it) => (it as { statusWarnung?: string }).statusWarnung).length;
      const hinweise = [
        suchHinweis({ q: such.q, website: such.website, items }),
        mitWarnung > 0 ? `${mitWarnung} Treffer mit Statuswarnung (statusWarnung): dem Nutzer ausdruecklich nennen.` : null,
      ].filter(Boolean);
      return {
        items,
        total: data.total ?? 0,
        ...(such.website ? { website: such.website } : {}),
        ...(hinweise.length > 0 ? { hinweis: hinweise.join(" ") } : {}),
      };
    },
    preview: (r) =>
      r.total === 0
        ? "no matches"
        : `${r.total} match${r.total === 1 ? "" : "es"}${(r as { hinweis?: string }).hinweis ? ", mit Statuswarnung" : ""}`,
  });


  // Firmen-Verflechtungen (docs/PLAN_VERFLECHTUNGEN.md §5, V7): Gesellschafter,
  // Netz und tieferer Lauf. Nur deutsche Firmen (HRB), Org-Feature verflechtungen.
  const shareholders = defineTool({
    name: "company_shareholders",
    description:
      "Gesellschafter einer deutschen Firma aus der neuesten Gesellschafterliste des Handelsregisters (Personen mit Geburtsjahr und Wohnort, Firmen mit Registerangabe, Nennbetrag, Prozent; `prozentGerechnet` = die Liste nennt nur Nennbetraege, die Quote ist aus Nennbetrag und Stammkapital gerechnet) " +
      "sowie Beteiligungen der Firma an anderen Firmen (`companyName` = Name der gehaltenen Firma). `stand` sagt, ob und wann die Liste gelesen wurde (LISTE, KEINE = keine Liste im Registerordner, UNSICHER/FEHLER = Lesung verworfen oder gescheitert, mit Grund in `fehler`; AVA versucht es nach einigen Stunden von selbst erneut). " +
      "Bei LISTE oder KEINE mit `fehler` ist nur ein spaeterer Leseversuch gescheitert, die Liste bleibt gueltig. Kein `stand` bei einer HRB-Firma = noch nicht gelesen, AVA holt es im Hintergrund nach. " +
      "`seit` je Gesellschafter = Datum der aeltesten gelesenen Liste, seit der er ohne Luecke genannt ist; `mindestens: true` heisst, der wirkliche Beginn kann frueher liegen (so sagen: 'seit mindestens …', nie als Eintrittsdatum). `gelesenListen` nennt die Daten aller gelesenen Listen; " +
      "bis zu drei fruehere Listen liest AVA im Hintergrund von selbst nach; will der Nutzer weiter zurueck oder nicht warten, bietet company_network_deepen mit `fruehereListen` die aelteren an. " +
      "`ehemaligeGesellschafter` stehen nur in frueheren Listen und sind HEUTE NICHT MEHR beteiligt (`zuletztInListeVom` = juengste gelesene Liste mit ihnen, `nichtMehrInListeVom` = naechste Liste ohne sie, `damalsProzent`): immer ausdruecklich als frueher nennen ('war bis mindestens … Gesellschafter'), nie zu den Gesellschaftern, Quoten oder Entscheidern zaehlen. " +
      "Nur fuer HRB-Firmen; HRA-Firmen haben keine Gesellschafterliste. Wer von den Geschaeftsfuehrern beteiligt ist (auch ueber eine Holding) und welches LinkedIn-Profil dazugehoert, liefert company_entscheider fertig zusammengefuehrt.",
    parameters: { type: "object", properties: { companyId: { type: "string" } }, required: ["companyId"] },
    schema: yup.object({ companyId: yup.string().trim().min(1).required() }).noUnknown(true),
    run: async (args, c) =>
      gateway.request<GesellschafterAntwort>(`/v1/companies/${encodeURIComponent(args.companyId)}/shareholders`, { signal: c.signal }),
    preview: (r) => `${(r.gesellschafter ?? []).length} Gesellschafter, Stand ${r.stand?.ergebnis ?? "ungeprueft"}`,
  });

  // Entscheider (Umsetzungskatalog 2026-12-13, B11): Registerblatt, Gesellschafterliste (auch ueber
  // Holdings) und Kontakte je Person fertig zusammengefuehrt, mit derselben Regel wie die
  // Kontaktstrecke. Vorher verband das Sprachmodell drei Werkzeug-Ergebnisse selbst ueber Namen.
  const entscheider = defineTool({
    name: "company_entscheider",
    description:
      "Entscheider einer Firma in EINEM Ergebnis: jede Person des Registerblatts mit Rolle (`istOrgan` = Geschaeftsfuehrer, Vorstand, Inhaber; Prokuristen nicht), " +
      "Beteiligung laut Gesellschafterliste (`istGesellschafter` und `anteilProzent` = selbst eingetragen; `mittelbarBeteiligt` und `anteilMittelbarProzent` = ueber eine zwischengeschaltete Firma wie eine Holding, deren Liste AVA durchrechnet; `beteiligt` und `anteilGesamtProzent` = beides zusammen) " +
      "und dem zugeordneten Kontakt (`linkedin` = Profiladresse, `linkedinSicher`, `email` mit `emailStatus`, `telefon`, `position`). `geschaeftsfuehrenderGesellschafter` = Organ UND beteiligt; `beherrschend` = haelt zusammen mehr als die Haelfte (Zusatzangabe, kein Teil des Urteils). " +
      "`alter` = volle Jahre laut Register (null, wenn das Register kein volles Geburtsdatum nennt; `geburtsjahr` kann trotzdem bekannt sein); `geschaeftsfuehrerSeit` und `gesellschafterSeit` = Beginn in DIESER Gesellschaft (`mindestens: true` = nur so weit zurueck belegt, 'seit mindestens' sagen). " +
      "`abweichung` = die Gesellschafterliste nennt vermutlich dieselbe Person mit anderem Namen oder Geburtsdatum (`registerName`, `listenName`); dann sind Beteiligung und Quote null: beide Namen nennen und den Nutzer entscheiden lassen, nie selbst gleichsetzen. " +
      "Fehlt fuer das Urteil etwas (Registerblatt ohne Rollen, Gesellschafterliste der Firma oder einer Holding nie gelesen), holt das Werkzeug es SELBST nach und wartet auf das Ergebnis: im Chat kurz, im Workflow-Lauf bis zu 5 Minuten je Firma (`warteMinuten` aendert das, 0 = nicht warten; `nachholen: false` = nur lesen; im Trockenlauf eines Workflows wird nie etwas angestossen). " +
      "`nachgeholt` nennt, was angestossen und was ausgelassen wurde (mit Grund), `wartet` sagt, wenn der Abruf noch laeuft; dann spaeter erneut fragen. Mit `nur: 'ggf'` und ohne Treffer nennt `hinweis`, ob niemand geschaeftsfuehrender Gesellschafter ist oder ob das Urteil noch aussteht. Nur Firmen aus dem Bestand des Nutzers werden nachgeholt. " +
      "Jede Angabe ist true, false oder null; null heisst nicht entscheidbar, der Grund steht in `hinweise` der Person (z. B. Liste der Holding noch nicht gelesen, Geburtsdatum fehlt, Kontakte nicht verarbeitet). Nie aus null ein Nein machen. " +
      "`stand` sagt, ob Register, Gesellschafterliste und Kontakte da sind, laufen oder fehlen; `hinweise` der Firma nennt den naechsten Schritt. " +
      "Fuer Fragen und Workflows zu geschaeftsfuehrenden Gesellschaftern, Inhabern oder 'wer entscheidet und haelt Anteile' IMMER dieses Werkzeug nehmen, statt Register, company_shareholders und company_contacts selbst ueber Namen zu verbinden. " +
      "`nur`: 'ggf' = nur geschaeftsfuehrende Gesellschafter, 'organe' = nur Geschaeftsleitung, sonst alle Personen des Registerblatts. " +
      "ALTERSGRENZE: `alterMindestens` und `alterHoechstens` (volle Jahre, einschliesslich) statt eines eigenen Filters auf `alter`: Ist nur das Geburtsjahr bekannt, zaehlt es, wenn es fuer die Grenze eindeutig reicht. Wer herausfaellt, steht mit Name und Grund in `ausgelassen`; Personen ohne Altersangabe dem Nutzer nennen. " +
      "Fehlt nur das LinkedIn-Profil einer Person, person_recherche mit ihrem Namen und DIESER Firma aufrufen (nicht mit der Holding: die Person arbeitet bei dieser Firma). Nur deutsche Registerfirmen; die Beteiligung gibt es nur bei HRB-Firmen mit freigeschalteten Verflechtungen.",
    parameters: {
      type: "object",
      properties: {
        companyId: { type: "string" },
        nur: { type: "string", enum: ["alle", "organe", "ggf"], description: "Standard alle" },
        alterMindestens: { type: "integer", minimum: 0, maximum: 120, description: "Nur Personen ab diesem Alter (volle Jahre)" },
        alterHoechstens: { type: "integer", minimum: 0, maximum: 120, description: "Nur Personen bis einschliesslich dieses Alters, z. B. 59 fuer 'juenger als 60'" },
        nachholen: { type: "boolean", description: "Standard true: fehlende Registerdaten selbst abrufen. false = nur lesen." },
        warteMinuten: { type: "number", minimum: 0, maximum: 60, description: "So lange auf nachgeholte Daten warten. Standard: im Chat 1,5, im Workflow-Lauf 5." },
      },
      required: ["companyId"],
    },
    schema: yup
      .object({
        companyId: yup.string().trim().min(1).required(),
        nur: yup.string().oneOf(["alle", "organe", "ggf"]).optional(),
        alterMindestens: yup.number().integer().min(0).max(120).optional(),
        alterHoechstens: yup.number().integer().min(0).max(120).optional(),
        nachholen: yup.boolean().optional(),
        warteMinuten: yup.number().min(0).max(60).optional(),
      })
      .noUnknown(true),
    run: async (args, c) => {
      type Antwort = { companyId: string; name: string | null; stand: EntscheiderStand; gesellschafterliste: { gelesen: boolean | null; gesellschafter: number | null; quelle: string | null; hinweis: string | null }; personen?: EntscheiderPerson[]; luecken?: EntscheiderLuecken; hinweise: string[] };
      if (args.alterMindestens != null && args.alterHoechstens != null && args.alterMindestens > args.alterHoechstens) return { error: "Altersgrenze: alterMindestens ist groesser als alterHoechstens." };
      const pfad = `/v1/companies/${encodeURIComponent(args.companyId)}/entscheider`;
      let r = await gateway.request<Antwort>(pfad, { signal: c.signal });

      // Umsetzungskatalog 2026-12-13 (B16): Fehlendes selbst nachholen und darauf warten. Vorher
      // kam bei Firmen aus dem Altbestand sofort "nicht entscheidbar" zurueck (Liste nie gelesen,
      // Registerabruf ohne Rollen, Liste der Holding fehlt), und der Workflow lief damit weiter.
      type Nachgeholt = { angestossen: string[]; ausgelassen: Array<{ companyId: string; grund: string; hinweis?: string }> };
      // Zuweisung geschieht in `hole` (Closure); die Zusicherung haelt den Typ fuer die Stellen danach offen.
      let nachgeholt = null as Nachgeholt | null;
      let unterwegs = false;
      // Im Workflow-Lauf darf der Schritt laenger warten; im Trockenlauf stoesst er nichts an (er
      // gilt dort als lesend, ein Anstoss loest aber echte Registerabrufe beim Nutzer aus).
      const lauf = workflowLauf(c);
      const darfNachholen = args.nachholen !== false && lauf?.dryRun !== true;
      if (darfNachholen && (hatLuecke(r.luecken) || r.luecken?.laeuft === true)) {
        const angestossen = new Set<string>();
        // Wofuer dieser Aufruf das Nachholen schon versucht hat (angestossen oder vom Gateway ausgelassen).
        const versucht = new Set<string>();
        let letzterAnstoss = Date.now();
        const hole = async (): Promise<void> => {
          const offen = [args.companyId, ...(r.luecken?.kette ?? []).map((k) => k.companyId)];
          try {
            const n = await gateway.request<{ angestossen?: string[]; ausgelassen?: Array<{ companyId: string; grund: string; hinweis?: string }>; ergebnis?: Antwort }>(`${pfad}/nachholen`, { method: "POST", signal: c.signal });
            const neu = (n.angestossen ?? []).filter((id) => !angestossen.has(id));
            const aus = n.ausgelassen ?? [];
            nachgeholt = {
              angestossen: [...(nachgeholt?.angestossen ?? []), ...neu],
              ausgelassen: [...(nachgeholt?.ausgelassen ?? []).filter((x) => !aus.some((y) => y.companyId === x.companyId) && !neu.includes(x.companyId)), ...aus],
            };
            for (const id of n.angestossen ?? []) { angestossen.add(id); versucht.add(id); }
            for (const x of aus) versucht.add(x.companyId);
            if (neu.length > 0) letzterAnstoss = Date.now();
            if (n.ergebnis) r = n.ergebnis;
          } catch (err) {
            // Aelterer Gateway ohne die Route oder fehlendes Recht: es bleibt beim Leseergebnis.
            // Die Luecken gelten als versucht, sonst fragte die Schleife jedes Mal neu.
            for (const id of offen) versucht.add(id);
            c.log(`company_entscheider: Nachholen nicht moeglich (${err instanceof Error ? err.message : String(err)})`);
          }
        };
        if (hatLuecke(r.luecken)) await hole();
        const start = Date.now();
        // Steht noch jemand ohne Urteil oder ohne Rolle da? Nach einem Anstoss wegen fehlender Rollen
        // ist das im Anlauf der einzige Hinweis, dass der Abruf noch aussteht (entscheider-warten.ts).
        const unentschieden = (a: Antwort): boolean => (a.personen ?? []).some((p) => p.istOrgan === null || (p.istOrgan !== false && p.geschaeftsfuehrenderGesellschafter === null));
        // Lange warten nur im echten Workflow-Lauf. Chat, Telegram, Fernbedienung und Aufgaben
        // bekommen die kurze Frist mit dem Hinweis auf den laufenden Abruf (dort bricht die
        // Verbindung nach wenigen Minuten ohne Antwort ab).
        const bis = start + warteFristMs(args.warteMinuten, lauf === null);
        let nachfragen = 0;
        let abfrageFehler = 0;
        while (nochOffen(r.luecken, args.companyId, angestossen, Date.now() - letzterAnstoss, unentschieden(r)) && Date.now() < bis && !c.signal.aborted) {
          await new Promise<void>((weiter) => {
            const zeit = setTimeout(weiter, TAKT_MS);
            c.signal.addEventListener("abort", () => { clearTimeout(zeit); weiter(); }, { once: true });
          });
          if (c.signal.aborted) break;
          try {
            r = await gateway.request<Antwort>(pfad, { signal: c.signal });
            abfrageFehler = 0;
          } catch (err) {
            // Ein einzelner Fehler (Gateway startet neu, 5xx) beendet weder das Werkzeug noch den
            // Workflow-Lauf: mit dem letzten Stand weiter, nach mehreren in Folge aufhoeren.
            if (c.signal.aborted) break;
            abfrageFehler++;
            c.log(`company_entscheider: Abfrage beim Warten gescheitert (${abfrageFehler}/${ABFRAGE_FEHLER_HOECHSTENS}): ${err instanceof Error ? err.message : String(err)}`);
            if (abfrageFehler >= ABFRAGE_FEHLER_HOECHSTENS) break;
            continue;
          }
          // Neue Luecke sichtbar (z. B. nennt erst die eben gelesene Liste die Holding): nachstossen.
          if (nachfragen < NACHFRAGEN_HOECHSTENS && neueLuecke(r.luecken, args.companyId, versucht)) {
            nachfragen++;
            await hole();
          }
        }
        unterwegs = nochOffen(r.luecken, args.companyId, angestossen, Date.now() - letzterAnstoss, unentschieden(r));
      }

      const alle = r.personen ?? [];
      const gewaehlt = args.nur === "ggf" ? alle.filter((p) => p.geschaeftsfuehrenderGesellschafter === true) : args.nur === "organe" ? alle.filter((p) => p.istOrgan === true) : alle;
      const { personen, ausgelassen } = nachAltersgrenze(gewaehlt, { mindestens: args.alterMindestens, hoechstens: args.alterHoechstens });
      // Wer nicht entscheidbar ist, faellt bei 'ggf' nicht still weg: die Zahl steht daneben.
      const offen = alle.filter((p) => p.istOrgan !== false && p.geschaeftsfuehrenderGesellschafter === null).length;
      const wartet = darfNachholen ? wartenHinweis(r.luecken, unterwegs) : null;
      // Mit nur: 'ggf' und ohne Treffer sagt `hinweis`, warum die Liste leer ist. Ein Workflow
      // schreibt ihn ins Protokoll des Schritts (runner-items.ts); vorher fiel die Firma still
      // heraus, und "noch nicht entscheidbar" sah aus wie "kein geschaeftsfuehrender Gesellschafter".
      const hinweis =
        ausgelassen.length > 0 && personen.length === 0
          ? `${gewaehlt.length === 1 ? "Die gefundene Person fällt" : `Alle ${gewaehlt.length} gefundenen Personen fallen`} wegen der Altersgrenze (${altersgrenzeText({ mindestens: args.alterMindestens, hoechstens: args.alterHoechstens })}) heraus.`
          : args.nur === "ggf" && personen.length === 0
          ? wartet
            ? `Noch kein Urteil: ${wartet}`
            : offen > 0
              ? `Bei ${offen} Person${offen === 1 ? "" : "en"} ist nicht entscheidbar, ob sie geschäftsführende Gesellschafter sind. Die Gründe stehen in den Hinweisen der Firma und der Personen.`
              : alle.length === 0
                ? "Das Registerblatt nennt keine Personen; ein Urteil ist nicht möglich."
                : "Keine der Personen des Registerblatts ist geschäftsführender Gesellschafter."
          : null;
      return {
        ...r,
        personen,
        ...(hinweis ? { hinweis } : {}),
        // Eigene Liste mit Name und Grund; der Workflow schreibt sie ins Protokoll (runner-items.ts).
        ...(ausgelassen.length > 0 ? { ausgelassen } : {}),
        ...(args.nur === "ggf" && offen > 0 ? { nichtEntscheidbar: offen } : {}),
        ...(nachgeholt && (nachgeholt.angestossen.length > 0 || nachgeholt.ausgelassen.length > 0) ? { nachgeholt } : {}),
        ...(wartet ? { wartet } : {}),
      };
    },
    preview: (r) => {
      const x = r as { personen?: Array<{ geschaeftsfuehrenderGesellschafter?: boolean | null }>; nichtEntscheidbar?: number; nachgeholt?: { angestossen?: string[] }; wartet?: string };
      const p = x.personen ?? [];
      const ggf = p.filter((q) => q.geschaeftsfuehrenderGesellschafter === true).length;
      const geholt = x.nachgeholt?.angestossen?.length ?? 0;
      return `${p.length} Person${p.length === 1 ? "" : "en"}, ${ggf} geschäftsführende Gesellschafter${x.nichtEntscheidbar ? `, ${x.nichtEntscheidbar} nicht entscheidbar` : ""}${geholt ? `, Registerdaten für ${geholt} Firma${geholt === 1 ? "" : "en"} nachgeholt` : ""}${x.wartet ? ", Abruf läuft noch" : ""}`;
    },
  });

  const network = defineTool({
    name: "company_network",
    description:
      "Firmengeflecht um eine deutsche Firma: Knoten (Firmen, Personen) und Kanten (BETEILIGUNG mit Prozent, GESCHAEFTSFUEHRUNG, PROKURA, REGISTERPERSON = im Registerblatt eingetragen, Rolle nicht bekannt, ADRESSE) per Breitensuche bis `tiefe` (1 bis 6, Standard 2). " +
      "Zeigt, wer die Firma haelt, woran sie beteiligt ist und welche Personen mehrere Firmen verbinden. `abgeschnitten` = mehr als 300 Knoten.",
    parameters: {
      type: "object",
      properties: { companyId: { type: "string" }, tiefe: { type: "integer", minimum: 1, maximum: 6 } },
      required: ["companyId"],
    },
    schema: yup.object({ companyId: yup.string().trim().min(1).required(), tiefe: yup.number().integer().min(1).max(6).optional() }).noUnknown(true),
    run: async (args, c) =>
      gateway.request<Record<string, unknown>>(`/v1/companies/${encodeURIComponent(args.companyId)}/network`, { query: { tiefe: args.tiefe ?? 2, rollen: "genau" }, signal: c.signal }),
    preview: (r) => `${((r as { knoten?: unknown[] }).knoten ?? []).length} Knoten, ${((r as { kanten?: unknown[] }).kanten ?? []).length} Kanten`,
  });

  const networkDeepen = defineTool({
    name: "company_network_deepen",
    description:
      "Firmengeflecht ab einer deutschen HRB-Firma tiefer verfolgen: AVA liest die Gesellschafterliste der Firma und rekursiv die ihrer Firmen-Gesellschafter (Standard bis Tiefe 6, hoechstens 200 Firmen je Lauf). " +
      "Laeuft im Hintergrund auf diesem Rechner mit dem eigenen KI-Modell (Bild-Modell ab Stufe A noetig) und legt den Vorgang 'Verflechtungen <Firma>' an. " +
      "`ohneBremse` hebt Tiefen- und Firmengrenze auf (grosse Konstrukte) und wird vom Nutzer bestaetigt. Der Standardlauf ohne Aufruf liest automatisch eine Ebene. " +
      "maxTiefe 1 = nur die Gesellschafterliste DIESER Firma jetzt neu lesen (z. B. 'lies die Gesellschafterliste jetzt' oder nach einem Fehler beim Lesen); das hebt die Wartezeit zwischen zwei Lesungen einmalig auf. " +
      "`fruehereListen` (1 bis 8) liest zusaetzlich aeltere Gesellschafterlisten DIESER Firma, um zu belegen, seit wann jemand beteiligt ist; dafuer maxTiefe 1. Jede kostet mehrere Registerabfragen und eine Lesung, deshalb nur auf Wunsch des Nutzers. Das Ergebnis steht danach in `seit` von company_shareholders. " +
      "HRA-Firmen (KG, GmbH & Co. KG, OHG, e. K.) haben keine Gesellschafterliste, dafuer nicht aufrufen.",
    parameters: {
      type: "object",
      properties: {
        companyId: { type: "string" },
        name: { type: "string", description: "Firmenname fuer den Vorgangsnamen" },
        maxTiefe: { type: "integer", minimum: 1, maximum: 12 },
        ohneBremse: { type: "boolean" },
        fruehereListen: { type: "integer", minimum: 0, maximum: 8, description: "Zusaetzlich so viele aeltere Listen dieser Firma lesen. Standard 0." },
      },
      required: ["companyId"],
    },
    schema: yup
      .object({
        companyId: yup.string().trim().min(1).required(),
        name: yup.string().trim().max(200).optional(),
        maxTiefe: yup.number().integer().min(1).max(12).optional(),
        ohneBremse: yup.boolean().optional(),
        fruehereListen: yup.number().integer().min(0).max(8).optional(),
      })
      .noUnknown(true),
    run: async (args, c) => {
      if (!/^[A-Z0-9]+_HRB_/.test(args.companyId)) return { error: "Nur deutsche HRB-Firmen haben eine Gesellschafterliste." };
      const fruehere = args.fruehereListen ?? 0;
      // Wer nur weiter zurueck will, meint diese eine Firma, nicht das ganze Geflecht.
      const tiefe = args.maxTiefe ?? (fruehere > 0 ? 1 : 6);
      const nurListe = tiefe === 1 && !args.ohneBremse;
      const value = await c.ui.confirmAction(
        {
          kind: "additive",
          prompt:
            (nurListe
              ? `Gesellschafterliste von ${args.name ?? args.companyId} ${fruehere > 0 ? "und frühere Listen " : ""}jetzt lesen?\n\n`
              : `Firmengeflecht ab ${args.name ?? args.companyId} tiefer verfolgen?\n\n`) +
            (nurListe
              ? fruehere > 0
                ? `Bis zu ${fruehere} ältere Listen dieser Firma. Jede braucht mehrere Registerabfragen und eine Lesung mit deinem KI-Modell.`
                : `Nur diese Firma: ein Registerabruf und zwei Modell-Lesungen.`
              : args.ohneBremse
                ? `OHNE Notbremse: unbegrenzte Tiefe und Firmenzahl. Bei großen Konstrukten können Hunderte Registerabrufe und Modellaufrufe entstehen.`
                : `Bis Tiefe ${tiefe}, höchstens 200 Firmen. Jede Firma kostet einen Registerabruf und zwei Modell-Lesungen.${fruehere > 0 ? ` Dazu bis zu ${fruehere} ältere Listen der ersten Firma.` : ""}`),
          confirmValue: "start",
          options: [
            { value: "start", label: "Starten", description: "Vorgang 'Verflechtungen' anlegen" },
            { value: "cancel", label: "Abbrechen" },
          ],
        },
        c.signal,
      );
      if (value !== "start") return { abgebrochen: true };
      return gateway.request<Record<string, unknown>>("/v1/verflechtungen/kontexte", {
        method: "POST",
        body: { companyId: args.companyId, name: args.name, maxTiefe: tiefe, ohneBremse: args.ohneBremse === true, ...(fruehere > 0 ? { fruehere } : {}) },
        signal: c.signal,
      });
    },
    preview: (r) => {
      const x = r as { abgebrochen?: boolean; error?: string; kontext?: string; unbekannt?: boolean };
      if (x.error) return x.error;
      if (x.abgebrochen) return "abgebrochen";
      return x.unbekannt ? "Firma noch nicht in den Stammdaten, wird nachgezogen" : `Lauf gestartet (${x.kontext ?? ""})`;
    },
  });

  const verflechtungenPerson = defineTool({
    name: "verflechtungen_person",
    description:
      "Person aus Gesellschafterlisten und Geschaeftsfuehrung (Id aus company_network oder company_shareholders, Feld personId): Name, Geburtsjahr, Wohnort, Rollen je Firma (GESCHAEFTSFUEHRER, GESELLSCHAFTER, PROKURIST, REGISTERPERSON = Rolle nicht bekannt, nicht als Geschaeftsfuehrung nennen; mit von/bis) und Beteiligungen mit Quote. " +
      "Zeigt, in welchen Firmen dieselbe Person steckt. Beteiligungen mit `aktuell: false` stammen aus aelteren Listen; gibt es zur selben Firma keine mit `aktuell: true`, ist die Person dort HEUTE NICHT MEHR beteiligt (als frueher nennen). Rollen mit `bis` sind beendet.",
    parameters: { type: "object", properties: { personId: { type: "string" } }, required: ["personId"] },
    schema: yup.object({ personId: yup.string().trim().min(3).required() }).noUnknown(true),
    run: async (args, c) => gateway.request<Record<string, unknown>>(`/v1/verflechtungen/personen/${encodeURIComponent(args.personId)}`, { signal: c.signal }),
    preview: (r) => {
      const p = r as { vorname?: string; nachname?: string; rollen?: unknown[]; beteiligungen?: unknown[] };
      return `${p.vorname ?? ""} ${p.nachname ?? ""}: ${(p.rollen ?? []).length} Rollen, ${(p.beteiligungen ?? []).length} Beteiligungen`;
    },
  });

  // Insolvenz-Delta — Status und Veroeffentlichungen des Insolvenzportals; Pruefung anfordern.
  const insolvency = defineTool({
    name: "company_insolvency",
    description:
      "Insolvenzstatus einer Firma (NONE, VERDACHT, SICHERUNG = vorlaeufiger Insolvenzverwalter, EROEFFNET, ABGEWIESEN mangels Masse, AUFGEHOBEN) " +
      "mit den gespeicherten Veroeffentlichungen (Datum, Aktenzeichen, Gegenstand, Text; quelle insolvenzportal = Deutschland, ediktsdatei = Oesterreich). Mit pruefen=true wird eine neue " +
      "Abfrage fuer diese Firma eingereiht (Insolvenzportal bei deutschen, Ediktsdatei bei oesterreichischen Firmen AT_FN..., SHAB/Zefix bei Schweizer Firmen CH_CHE..., Enhetsregisteret bei norwegischen Firmen NO_..., PRH bei finnischen Firmen FI_..., Companies House bei UK_...; laeuft im Hintergrund ueber die Register-Worker, Ergebnis nach einigen Minuten bis Stunden).",
    parameters: {
      type: "object",
      properties: { companyId: { type: "string" }, pruefen: { type: "boolean", description: "neue Pruefung im Insolvenzportal anfordern" } },
      required: ["companyId"],
    },
    schema: yup.object({ companyId: yup.string().trim().min(1).required(), pruefen: yup.boolean().optional() }).noUnknown(true),
    run: async (args, c) => {
      const daten = await gateway.request<Record<string, unknown>>(`/v1/companies/${encodeURIComponent(args.companyId)}/insolvency-events`, { signal: c.signal });
      let eingereiht: unknown = null;
      if (args.pruefen === true) {
        // Oesterreich: Ediktsdatei und Firmenbuch-Detail ueber die AT-Route; Schweiz: Zefix-Detail
        // (Konkurs steht im SHAB-Tagesabzug, Status im Detail); UK: Companies House; sonst Insolvenzportal.
        const route = /^AT_FN/.test(args.companyId) ? "/v1/register-jobs/at" : /^CH_CHE/.test(args.companyId) ? "/v1/register-jobs/ch" : /^NO_/.test(args.companyId) ? "/v1/register-jobs/no" : /^FI_/.test(args.companyId) ? "/v1/register-jobs/fi" : /^UK_/.test(args.companyId) ? "/v1/register-jobs/uk" : "/v1/register-jobs/insolvenz";
        eingereiht = await gateway.request<Record<string, unknown>>(route, { method: "POST", body: { companyIds: [args.companyId], grund: "chat" }, signal: c.signal });
      }
      return { ...daten, pruefungEingereiht: eingereiht };
    },
    preview: (r) => {
      const s = (r as { insolvencyStatus?: string }).insolvencyStatus ?? "NONE";
      const n = ((r as { events?: unknown[] }).events ?? []).length;
      return `Insolvenzstatus ${s}, ${n} Veroeffentlichungen`;
    },
  });

  // Kunden/Referenzen (docs/PLAN_KUNDEN.md): von der Website erkannt,
  // mit Stammdaten-Treffer. Kompakt — Belege nur mit ansicht "voll".
  const kunden = defineTool({
    name: "company_kunden",
    description:
      "Kunden, Partner, Referenzprojekte, Technologiepartner (Herstellerprogramme wie SAP/Microsoft-Partner) und Zertifikate/Siegel " +
      "(ISO, TUEV, Auszeichnungen), die eine Firma auf ihrer Website nennt (Referenzseiten, Logowaende, Fallstudien), " +
      "je mit Stammdaten-Treffer (companyId, Name, Ort, stufe: sicher = eindeutiger Namenstreffer, unsicher = bester Treffer bei mehreren passenden Firmen wie Konzern und Toechter — vor dem Uebernehmen nennen). " +
      "Ein Treffer laesst sich mit import_companies uebernehmen. Dazu fuer den Vertriebsblick: `gemeinsameKunden` (Kunden dieser Firma, " +
      "die auch andere eigene Firmen nennen: Wettbewerber oder Partner bedienen denselben Kunden), `wirdGenanntVon` (eigene Firmen, die " +
      "diese Firma als Kunden/Partner nennen) und `inMeinenFirmen` je Kunde. Hinweis fuer die Antwort: Das sind Selbstauskuenfte der Firma; " +
      "konfidenz 'mittel' heisst nur ein Logo ohne Kontext.",
    parameters: {
      type: "object",
      properties: {
        companyId: { type: "string" },
        ansicht: { type: "string", enum: ["kompakt", "voll"], description: "voll = mit Beleg und Quelle je Eintrag" },
      },
      required: ["companyId"],
    },
    schema: yup
      .object({ companyId: yup.string().trim().min(1).required(), ansicht: yup.string().oneOf(["kompakt", "voll"]).optional() })
      .noUnknown(true),
    run: async (args, c) => {
      const r = await gateway.request<{
        items: Array<{
          name: string;
          art: string;
          beleg: string | null;
          quelle: string | null;
          konfidenz: string | null;
          match: { companyId: string; name: string; location: string | null; stufe?: "sicher" | "unsicher" } | null;
        }>;
      }>(`/v1/companies/${encodeURIComponent(args.companyId)}/kunden`, { signal: c.signal });
      const voll = args.ansicht === "voll";
      // Vertriebsblick (docs/PLAN_KUNDEN.md): Bezug zur eigenen Firmenliste —
      // gemeinsame Kunden und eigene Firmen, die diese Firma nennen. Beides
      // best-effort; ohne Firmenliste bleibt es bei der reinen Kundenliste.
      let firmen = new Map<string, string>();
      try { firmen = await ladeFirmenliste(gateway); } catch { /* ohne Bezug */ }
      const ids = [...firmen.keys()];
      type Gemeinsam = { name: string; art: string; match: { companyId: string; name: string; location: string | null; stufe?: "sicher" | "unsicher" } | null; firmen: Array<{ companyId: string; name: string; art: string }> };
      type Nennung = { companyId: string; name: string; art: string };
      const gemeinsam: Gemeinsam[] = [];
      const genanntVon: Nennung[] = [];
      for (let i = 0; i < ids.length; i += 500) {
        const teil = ids.slice(i, i + 500);
        if (r.items.length > 0) {
          try {
            const g = await gateway.request<{ items: Gemeinsam[] }>("/v1/kunden/gemeinsam", {
              method: "POST", body: { companyId: args.companyId, companyIds: teil }, signal: c.signal,
            });
            gemeinsam.push(...g.items);
          } catch { /* best-effort */ }
        }
        try {
          const n = await gateway.request<{ items: Nennung[] }>("/v1/kunden/suche", {
            method: "POST", body: { companyIds: teil, zielCompanyId: args.companyId }, signal: c.signal,
          });
          genanntVon.push(...n.items);
        } catch { /* best-effort */ }
      }
      return {
        anzahl: r.items.length,
        kunden: r.items.map((k) => ({
          name: k.name,
          art: k.art,
          ...(k.konfidenz === "mittel" ? { konfidenz: "mittel" } : {}),
          ...(k.match ? { stammdaten: k.match } : {}),
          ...(k.match && firmen.has(k.match.companyId) ? { inMeinenFirmen: true } : {}),
          ...(voll ? { beleg: k.beleg, quelle: k.quelle } : {}),
        })),
        ...(gemeinsam.length > 0
          ? {
              gemeinsameKunden: gemeinsam.map((g) => ({
                kunde: g.name,
                ...(g.match ? { stammdaten: g.match } : {}),
                auchGenanntVon: g.firmen.map((f) => ({ companyId: f.companyId, firma: firmen.get(f.companyId) ?? f.companyId, art: f.art })),
              })),
            }
          : {}),
        ...(genanntVon.length > 0
          ? {
              wirdGenanntVon: genanntVon.map((n) => ({ companyId: n.companyId, firma: firmen.get(n.companyId) ?? n.companyId, als: n.art, genannt: n.name })),
            }
          : {}),
      };
    },
    preview: (r) => `${(r as { anzahl?: number }).anzahl ?? 0} Kunden/Partner`,
  });

  // Umkehrsuche (docs/PLAN_KUNDEN.md): Welche meiner Firmen nennen X als
  // Kunden, Partner oder Referenz? Laeuft ueber die eigene Firmenliste.
  const kundenUmkehrsuche = defineTool({
    name: "kunden_umkehrsuche",
    summary: "Welche eigenen Firmen nennen eine bestimmte Firma als Kunde, Partner oder Referenz auf ihrer Website?",
    category: "firmen kunden referenzen",
    description:
      "Umkehrsuche ueber die Kunden-/Referenznennungen aller eigenen Firmen: Wer nennt X als Kunden, Partner oder Referenzprojekt? " +
      "Suche per `name` (Teiltreffer auf den genannten Namen, z. B. 'Audi') oder per `companyId` der gesuchten Firma " +
      "(trifft ueber den Stammdaten-Abgleich). Ergebnis je nennender Firma mit Art und Beleg. " +
      "Vertrieblich: Wettbewerber oder Partner, die denselben Kunden bedienen; Referenzkunden einer Branche. " +
      "Selbstauskuenfte der Websites, keine bestaetigten Geschaeftsbeziehungen.",
    parameters: {
      type: "object",
      properties: {
        name: { type: "string", description: "Firmenname oder Teil davon, wie er auf Websites stehen koennte" },
        companyId: { type: "string", description: "companyId der gesuchten Firma (Stammdaten-Treffer)" },
      },
    },
    schema: yup
      .object({ name: yup.string().trim().min(2).max(120).optional(), companyId: yup.string().trim().min(1).optional() })
      .noUnknown(true)
      .test("eins", "name oder companyId angeben", (v) => Boolean(v?.name || v?.companyId)),
    run: async (args, c) => {
      const firmen = await ladeFirmenliste(gateway);
      const ids = [...firmen.keys()];
      if (ids.length === 0) return { nennungen: [], hinweis: "Noch keine eigenen Firmen — erst Firmen importieren und verarbeiten lassen." };
      type Zeile = {
        companyId: string; name: string; art: string; beleg: string | null; quelle: string | null;
        konfidenz: string | null; zuletztGesehen: string;
        match: { companyId: string; name: string; location: string | null; stufe?: "sicher" | "unsicher" } | null;
      };
      const alle: Zeile[] = [];
      for (let i = 0; i < ids.length; i += 500) {
        const r = await gateway.request<{ items: Zeile[] }>("/v1/kunden/suche", {
          method: "POST",
          body: { companyIds: ids.slice(i, i + 500), ...(args.name ? { name: args.name } : {}), ...(args.companyId ? { zielCompanyId: args.companyId } : {}) },
          signal: c.signal,
        });
        alle.push(...r.items);
      }
      const jeFirma = new Map<string, { companyId: string; firma: string; nennungen: Array<Record<string, unknown>> }>();
      for (const z of alle) {
        let g = jeFirma.get(z.companyId);
        if (!g) {
          g = { companyId: z.companyId, firma: firmen.get(z.companyId) ?? z.companyId, nennungen: [] };
          jeFirma.set(z.companyId, g);
        }
        g.nennungen.push({
          genannt: z.name,
          art: z.art,
          ...(z.konfidenz === "mittel" ? { konfidenz: "mittel" } : {}),
          ...(z.match ? { stammdaten: z.match } : {}),
          ...(z.beleg ? { beleg: z.beleg } : {}),
          ...(z.quelle ? { quelle: z.quelle } : {}),
          zuletztGesehen: z.zuletztGesehen.slice(0, 10),
        });
      }
      return { anzahlFirmen: jeFirma.size, nennungen: [...jeFirma.values()] };
    },
    preview: (r) => `${(r as { anzahlFirmen?: number }).anzahlFirmen ?? 0} nennende Firmen`,
  });

  const profile = defineTool({
    name: "company_profile",
    description:
      "Get the LLM-derived profile for a company (corporate purpose, summary, headcount, market positioning).",
    parameters: {
      type: "object",
      properties: { companyId: { type: "string" } },
      required: ["companyId"],
    },
    schema: yup.object({ companyId: yup.string().trim().min(1).required() }),
    run: async (args, c) =>
      gateway.request<Record<string, unknown>>(
        `/v1/companies/${encodeURIComponent(args.companyId)}/profile`,
        { signal: c.signal },
      ),
    preview: () => "profile fetched",
  });

  const keywords = defineTool({
    name: "company_keywords",
    description:
      "List extracted keywords/tags for a company (industries, products, themes).",
    parameters: {
      type: "object",
      properties: { companyId: { type: "string" } },
      required: ["companyId"],
    },
    schema: yup.object({ companyId: yup.string().trim().min(1).required() }),
    run: async (args, c) => {
      const data = await gateway.request<{ items?: unknown[] }>(
        `/v1/companies/${encodeURIComponent(args.companyId)}/keywords`,
        { signal: c.signal },
      );
      return { items: data.items ?? [] };
    },
    preview: (r) => `${r.items.length} keywords`,
  });

  const website = defineTool({
    name: "company_website",
    description:
      "Get the crawled website summary for a company (homepage URL, scraped sections, last crawl).",
    parameters: {
      type: "object",
      properties: { companyId: { type: "string" } },
      required: ["companyId"],
    },
    schema: yup.object({ companyId: yup.string().trim().min(1).required() }),
    run: async (args, c) => {
      // Firmenlogos (Pruefsummen und Masse) sind fuer die Oberflaeche, nicht fuer das Modell.
      const { logos: _logos, ...rest } = await gateway.request<Record<string, unknown>>(
        `/v1/companies/${encodeURIComponent(args.companyId)}/website`,
        { signal: c.signal },
      );
      return rest;
    },
    preview: (r) => {
      const url = pickFirst(
        (r as { url?: string }).url,
        (r as { homepageUrl?: string }).homepageUrl,
      );
      return url ? `website: ${url}` : "website fetched";
    },
  });

  // K2 (docs/PLAN_CHAT_DATEIEN_KONTEXT.md): Standard kompakt, voll nur
  // ausdruecklich. Messung 2026-09-30: zweitgroesstes Werkzeugergebnis
  // (12,8 KB je Aufruf) wegen Lagebericht-Listen je Jahr.
  const publications = defineTool({
    name: "company_publications",
    description:
      "Jahresabschluesse und Konzernabschluesse einer Firma: je Jahr Name, art (einzel | konzern), Mitarbeiterzahl, Umsatz, Bilanzsumme, Kernaussagen des Lageberichts und Kennzahlen (kompakt, neueste 8 Jahre). " +
      "WICHTIG bei art konzern: Mitarbeiter/Umsatz sind die Angaben zur Muttergesellschaft selbst (nicht konsolidiert); Konzernsummen stehen nur in Kernaussagen/Kennzahlen mit Vorsatz 'Konzern:' und gelten fuer den gesamten Konzern inkl. Toechter — in der Antwort immer so benennen. " +
      "ansicht: 'voll' nur, wenn der Nutzer ausdruecklich nach Prognose, Chancen/Risiken, Zeitraeumen oder allen Jahren fragt.",
    parameters: {
      type: "object",
      properties: {
        companyId: { type: "string" },
        ansicht: { type: "string", enum: ["kompakt", "voll"], description: "Standard kompakt." },
      },
      required: ["companyId"],
    },
    schema: yup.object({ companyId: yup.string().trim().min(1).required(), ansicht: yup.string().oneOf(["kompakt", "voll"]).optional() }),
    run: async (args, c) => {
      const data = await gateway.request<{ items?: Array<Record<string, unknown>> }>(
        `/v1/companies/${encodeURIComponent(args.companyId)}/publications`,
        { signal: c.signal },
      );
      const items = data.items ?? [];
      if (args.ansicht === "voll") return { items, anzahlGesamt: items.length };
      const betrag = (v: unknown) => {
        const x = v as { value?: number; currency?: string } | null;
        return x && typeof x.value === "number" ? `${Math.round(x.value).toLocaleString("de-DE")} ${x.currency === "EURO" ? "EUR" : (x.currency ?? "")}`.trim() : null;
      };
      // Geprueft gelesene Kopfzahlen vom Gateway. salesVolume traegt im Bestand haeufig eine
      // falsche 0, revenueVolume ist das Jahresergebnis und nie der Umsatz.
      type Kopfzahl = { wert: number; vorjahr: number | null } | null;
      const euro = (z: Kopfzahl | undefined) => (z ? `${Math.round(z.wert).toLocaleString("de-DE")} EUR` : null);
      const kompakt = items.slice(0, 8).map((it) => {
        const kz = (it["kennzahlen"] ?? {}) as { umsatz?: Kopfzahl; jahresergebnis?: Kopfzahl; bilanzsumme?: Kopfzahl; eigenkapitalquote?: Kopfzahl };
        const soa = it["stateOfAffairs"] as { topic?: string; bullets?: string[]; kpis?: Array<{ name: string; value: string; period?: string }> } | null;
        return {
          jahr: it["year"] ?? null,
          name: it["name"] ?? null,
          art: it["art"] ?? "einzel",
          mitarbeiter: it["employeeCount"] ?? null,
          umsatz: euro(kz.umsatz),
          jahresergebnis: euro(kz.jahresergebnis),
          bilanzsumme: euro(kz.bilanzsumme) ?? betrag(it["totalAssetsVolume"]),
          ...(kz.eigenkapitalquote ? { eigenkapitalquote: `${kz.eigenkapitalquote.wert.toLocaleString("de-DE")} %` } : {}),
          ...(soa && soa.topic && soa.topic !== "NOTHING" ? { lage: soa.topic } : {}),
          ...(soa?.bullets?.length ? { kernaussagen: soa.bullets.slice(0, 5).map((b) => String(b).slice(0, 200)) } : {}),
          ...(soa?.kpis?.length ? { kennzahlen: soa.kpis.slice(0, 10).map((k) => `${k.name}: ${k.value}${k.period ? ` (${k.period})` : ""}`) } : {}),
        };
      });
      return { items: kompakt, anzahlGesamt: items.length, ...(items.length > 8 ? { hinweis: `Nur die neuesten 8 von ${items.length} Jahren; alle mit ansicht: 'voll'.` } : {}) };
    },
    preview: (r) => `${(r as { anzahlGesamt: number }).anzahlGesamt} Publikationen`,
  });

  const contacts = defineTool({
    name: "company_contacts",
    description:
      "Kontakte einer Firma, kompakt: Firmen-E-Mails/-Telefon/-Adresse und je Person Name, Rolle, Abteilung, E-Mail, Telefon, Profil-URLs, seit wann dabei, Kurzbeschreibung und Quelle (LinkedIn, Firmenwebsite, Websuche). Ausgeschiedene sind nicht enthalten. " +
      EMAIL_STATUS_HINWEIS + " emailAbgelehnt = einzige bekannte Adresse, vom Mailserver abgelehnt: nicht verwenden, nur auf Nachfrage nennen. " +
      "Belegketten (einzelne Beobachtungen mit Fundstelle) und den Verlauf (Signale, fruehere Stationen) NUR laden, wenn der Nutzer ausdruecklich nach Belegen, Herkunft oder Verlauf fragt: dann ansicht: 'voll'. Das ist bei grossen Firmen sehr umfangreich.",
    parameters: {
      type: "object",
      properties: {
        companyId: { type: "string" },
        ansicht: { type: "string", enum: ["kompakt", "voll"], description: "Standard kompakt. 'voll' nur auf ausdrueckliche Nachfrage nach Belegen/Herkunft/Verlauf." },
      },
      required: ["companyId"],
    },
    schema: yup.object({ companyId: yup.string().trim().min(1).required(), ansicht: yup.string().oneOf(["kompakt", "voll"]).optional(), mitBelegen: yup.boolean().optional() }),
    run: async (args, c) => {
      const roh = await gateway.request<Record<string, unknown>>(
        `/v1/companies/${encodeURIComponent(args.companyId)}/contacts`,
        { signal: c.signal },
      );
      // `mitBelegen` (v0.1.737) bleibt als Alias.
      return args.ansicht === "voll" || args.mitBelegen === true ? roh : kompakteKontakte(roh);
    },
    preview: (r) => {
      const x = r as { anzahlPersonen?: number };
      return typeof x.anzahlPersonen === "number" ? `${x.anzahlPersonen} Personen (kompakt)` : "Kontakte mit Belegen geladen";
    },
  });

  // PM-2026-0009 (Patrick 2026-11-08): "E-Mail von Fabian Toelle bei Brinkmann in
  // Lemgo" lief ueber Firmensuche + Rueckfrage und kam nie beim Kontakt an. Die
  // Personensuche geht direkt ueber die AVA-Kontakte, firmenuebergreifend.
  const kontaktSuchen = defineTool({
    name: "kontakt_suchen",
    summary: "Ansprechpartner nach Name finden, firmenuebergreifend in den AVA-Kontakten (mit Firma, Ort, Rolle und vorhandener E-Mail samt Status und Herkunft).",
    category: "kontakte ansprechpartner person suchen name email",
    description:
      "Sucht Personen nach Name in den Kontakten aller eigenen Firmen (Meine Firmen), ohne vorher eine Firma zu bestimmen. Schreibweisen mit Umlaut (Tölle/Toelle) werden gefunden. " +
      "PFLICHT als ERSTER Schritt, sobald der Nutzer eine Person nennt ('E-Mail von X', 'Kontakt X bei Y', 'wer ist X'): firma und ort nur als Filter mitgeben. Erst ohne Treffer company_search/company_contacts, CRM oder Web — und dann mit dem Nutzer abstimmen. " +
      "Treffer: personId, name, rolle, companyId, firma, ort, email, emailStatus, emailHerkunft. Mehrere Treffer → Tabelle Name | Rolle | Firma | Ort | E-Mail | Herkunft und nach der richtigen Person fragen. " +
      EMAIL_STATUS_HINWEIS + " Keine E-Mail vorhanden → das sagen; selbst keine Adresse bilden oder raten. " +
      "bereich 'pool' NUR auf ausdrueckliche Nachfrage nach Personen AUSSERHALB der Firmenliste: hoechstens 5 Treffer mit Name, Firma und Ort, ohne Rolle und ohne E-Mail; mehr erst nach Aufnahme der Firma (import_companies mit companyIds, nur auf Wunsch).",
    parameters: {
      type: "object",
      required: ["name"],
      properties: {
        name: { type: "string", description: "Name der Person, Vor- und/oder Nachname" },
        firma: { type: "string", description: "Firmenname als Filter (Teiltreffer)" },
        ort: { type: "string", description: "Ort der Firma als Filter" },
        bereich: { type: "string", enum: ["bestand", "pool"], description: "bestand (Standard) = eigene Firmen; pool = ausserhalb, nur Name/Firma/Ort" },
        limit: { type: "integer", description: "Treffer, Standard 5, hoechstens 10" },
      },
    },
    schema: yup
      .object({
        name: yup.string().trim().min(2).max(120).required(),
        firma: yup.string().trim().max(120).optional(),
        ort: yup.string().trim().max(80).optional(),
        bereich: yup.string().oneOf(["bestand", "pool"]).optional(),
        limit: yup.number().integer().min(1).max(10).optional(),
      })
      .noUnknown(true),
    run: async (args, c) => {
      const r = await gateway.request<{ bereich: string; anzahl: number; gesamt: number; bestand?: number; hinweis?: string; treffer: Array<Record<string, unknown>> }>("/v1/persons/suche", {
        method: "POST",
        body: { name: args.name, ...(args.firma ? { firma: args.firma } : {}), ...(args.ort ? { ort: args.ort } : {}), bereich: args.bereich ?? "bestand", limit: args.limit ?? 5 },
        signal: c.signal,
      });
      return {
        ...r,
        treffer: r.treffer.map((t) => {
          // emailAbgeleitet faellt weg: „abgeleitet“ klang wie „unsicher“, auch bei
          // einer vom Mailserver bestaetigten Adresse. Der Status sagt es genau.
          const { emailQuelle, emailKonfidenz, emailAbgeleitet, ...rest } = t as { emailQuelle?: string | null; emailKonfidenz?: number | null; emailAbgeleitet?: boolean };
          return { ...rest, ...(t.email ? { emailStatus: emailStatus(emailQuelle), emailHerkunft: emailHerkunft(emailQuelle) } : {}) };
        }),
        ...(r.anzahl === 0 && r.bereich === "bestand" ? { hinweis: "Keine Person dieses Namens in den eigenen Firmen. Mit dem Nutzer den naechsten Suchweg abstimmen (Firma suchen und verarbeiten, CRM, Personen ausserhalb der Firmenliste)." } : {}),
      };
    },
    preview: (r) => {
      const x = r as { anzahl?: number; gesamt?: number };
      return `${x.anzahl ?? 0} von ${x.gesamt ?? 0} Personen`;
    },
  });

  // T5 (v0.1.510) — firmenuebergreifend: "Welche meiner Firmen nutzen
  // HubSpot?" Quelle sind die tech:<kategorie>-Fakten aus der
  // Datenschutzerklaerung. Read-only, daher ohne confirmAction.
  const techStack = defineTool({
    name: "company_tech_stack",
    summary:
      "Eingesetzte Systeme der eigenen Firmen (CRM, Hosting, Marketing) — optional nach Anbieter oder Kategorie filtern.",
    category: "firmen systeme technologie",
    description:
      "Listet die eingesetzten Systeme der verarbeiteten Firmen. Quelle ist " +
      "ausschliesslich die Datenschutzerklaerung der jeweiligen Website — dort " +
      "muessen Auftragsverarbeiter benannt werden. Mit `vendor` nach einem " +
      "Anbieter filtern (Teiltreffer, z. B. 'hubspot'), mit `kategorie` nach " +
      "crm | erp | buchhaltung | marketing | analytics | support | shop | hosting | " +
      "kommunikation | produktivitaet | hr | zahlung | consent. WICHTIG fuer die Antwort: eine Nennung belegt " +
      "eine Geschaeftsbeziehung, NICHT zwingend den aktiven Betrieb — solche " +
      "Seiten sind oft veraltet oder aus Vorlagen erzeugt. Sag das dazu, wenn " +
      "du daraus Schluesse ziehst.",
    parameters: {
      type: "object",
      properties: {
        vendor: { type: "string", description: "Anbieter-Teiltreffer, z. B. 'hubspot'." },
        kategorie: { type: "string", description: "Kategorie-Filter, z. B. 'crm'." },
      },
    },
    schema: yup.object({
      vendor: yup.string().trim().min(2).max(80).optional(),
      kategorie: yup.string().trim().min(2).max(40).optional(),
    }),
    preview: (r) => {
      const n = (r as { treffer?: unknown[] })?.treffer?.length ?? 0;
      return `${n} Treffer`;
    },
    run: async (args, c) => {
      const companyIds = await ctx.getTenantCompanyIds();
      if (companyIds.length === 0) {
        return {
          treffer: [],
          hinweis:
            "Noch keine verarbeiteten Firmen gefunden — erst Firmen importieren und verarbeiten lassen.",
        };
      }
      const res = await gateway.request<{
        items: Array<{
          companyId: string;
          companyName: string | null;
          kategorie: string;
          vendor: string;
          evidenceUrl: string | null;
        }>;
      }>("/v1/companies/tech-stack", {
        method: "POST",
        body: {
          companyIds: companyIds.slice(0, 300),
          ...(args.vendor ? { vendor: args.vendor } : {}),
          ...(args.kategorie ? { kategorie: args.kategorie } : {}),
        },
        signal: c.signal,
      });
      return {
        treffer: res.items,
        durchsuchteFirmen: Math.min(companyIds.length, 300),
        hinweis:
          "Quelle ist die Datenschutzerklaerung: eine Nennung belegt eine Geschaeftsbeziehung, nicht zwingend den aktiven Betrieb.",
      };
    },
  });

  const structuredContent = defineTool({
    name: "company_structured_content",
    description:
      "Get extracted structured content (facts, observations, signals) the cascade has stored for a company.",
    parameters: {
      type: "object",
      properties: { companyId: { type: "string" } },
      required: ["companyId"],
    },
    schema: yup.object({ companyId: yup.string().trim().min(1).required() }),
    run: async (args, c) =>
      gateway.request<Record<string, unknown>>(
        `/v1/companies/${encodeURIComponent(args.companyId)}/structured-content`,
        { signal: c.signal },
      ),
    preview: () => "structured content fetched",
  });

  // v0.1.65 — per-stage LLM provenance for the agent's reliability
  // hints. Returns one row per stage with `llmTier` (1..4 = C..S; null
  // for non-LLM scrape stages) and `llmModel` (e.g. "gpt-4o",
  // "qwen2.5:7b"; null on non-LLM or pre-tracking writes). The agent
  // is expected to soft-warn when answering with data sourced from
  // tier-B/C cells — see system-prompt update.
  const dataQuality = defineTool({
    name: "company_data_quality",
    description:
      "Get per-stage LLM provenance for a company: which model produced each cell, what tier (S/A/B/C reliability), and when. Use this to qualify your answer when the user asks about company facts — soft-warn on tier-B/C sources, especially Tier C (small local models can hallucinate).",
    parameters: {
      type: "object",
      properties: { companyId: { type: "string" } },
      required: ["companyId"],
    },
    schema: yup.object({ companyId: yup.string().trim().min(1).required() }),
    run: async (args, c) =>
      gateway.request<{
        companyId: string;
        stages: Record<
          string,
          {
            updatedAt: string | null;
            llmTier: number | null;
            llmModel: string | null;
          }
        >;
      }>(
        `/v1/companies/${encodeURIComponent(args.companyId)}/state`,
        { signal: c.signal },
      ),
    preview: (r) => {
      const llmStages = Object.values(r.stages).filter(
        (s) => s.llmTier != null,
      );
      if (llmStages.length === 0) return "no LLM data yet";
      const worst = Math.min(
        ...llmStages.map((s) => s.llmTier as number),
      );
      const letter = ({ 4: "S", 3: "A", 2: "B", 1: "C" } as const)[
        worst as 1 | 2 | 3 | 4
      ];
      return `worst tier across ${llmStages.length} stages: ${letter}`;
    },
  });

  // L6 — agent-facing window into the LinkedIn-Beobachter signals for a
  // company. Stays main-side (no gateway round-trip) because the data
  // lives in the local linkedin DB. Returns nothing when the master
  // switch is off so the tool degrades gracefully.
  const linkedInSignals = defineTool({
    name: "company_linkedin_signals",
    description:
      "Liefert die letzten LinkedIn-Signale für eine Firma. Zeigt Beitrag, Signal-Art, Stärke, gematchte Personen und kurze Zusammenfassung. Nutze das Tool, wenn der Nutzer fragt 'was tut sich bei <Firma> auf LinkedIn?' oder eine Status-Übersicht möchte.",
    parameters: {
      type: "object",
      properties: {
        companyId: { type: "string" },
        limit: {
          type: "integer",
          description: "Max signals to return.",
          minimum: 1,
          maximum: 50,
          default: 10,
        },
      },
      required: ["companyId"],
    },
    schema: yup.object({
      companyId: yup.string().trim().min(1).required(),
      limit: yup.number().integer().min(1).max(50).default(10),
    }),
    run: async (args) => {
      const settings = readLinkedInSettings();
      if (!settings.enabled) {
        return {
          enabled: false,
          items: [] as Array<Record<string, unknown>>,
          note: "LinkedIn-Beobachter ist deaktiviert.",
        };
      }
      const db = await getLinkedInDb();
      const rows = await signalsForCompany(db, args.companyId, args.limit);
      return {
        enabled: true,
        items: rows.map((r) => ({
          postUrn: r.postUrn,
          postedAt: r.postedAt,
          authorName: r.authorDisplayName,
          signalKind: r.signalKind,
          signalStrength: r.signalStrength,
          summary: r.summary,
          permalink: r.permalink,
        })),
      };
    },
    preview: (r) => {
      if (!r.enabled) return "linkedin disabled";
      return `${r.items.length} linkedin signal${r.items.length === 1 ? "" : "s"}`;
    },
  });

  // Workstream C — CRM-context fan-out.
  //
  // Wraps GET /v1/companies/:id/crm/details. Returns enriched payloads
  // for every CRM the company is linked to. Cheap when the cache row
  // is < 6h old (DB-only); a stale cache or `refresh=true` triggers a
  // fresh CRM-side fetch in the gateway (HubSpot today; Salesforce /
  // Dynamics surface `notConfigured: true`).
  //
  // Companies with no CRM links return `{ details: [] }` — the agent
  // should treat that as "no CRM context to report" and omit the
  // CRM-Kontext subsection from its summary.
  const crmSummary = defineTool({
    name: "company_crm_summary",
    description:
      "Pulls CRM-side context for an AVA company: open deals, recent contacts, " +
      "last activity. Use this when the user asks for an overview / status of a " +
      "specific company they've imported from a CRM (HubSpot today). Returns " +
      "empty when the company has no CRM link. Cheap to call when cached " +
      "(no CRM API hit for up to 6h); safe to include in the default fan-out " +
      "for open company questions without burning quota.",
    parameters: {
      type: "object",
      required: ["companyId"],
      properties: {
        companyId: { type: "string", description: "AVA master-data companyId." },
        refresh: {
          type: "boolean",
          description:
            "Force a fresh CRM-side fetch even if a cached payload < 6h old exists. Default false.",
        },
      },
    },
    schema: yup
      .object({
        companyId: yup.string().trim().min(1).required(),
        refresh: yup.boolean().optional(),
      })
      .noUnknown(true),
    preview: (r: {
      details?: Array<{
        crmType?: string;
        deals?: unknown[];
        contacts?: unknown[];
        notConfigured?: boolean;
      }>;
    }) => {
      const details = r.details ?? [];
      if (details.length === 0) return "no CRM link";
      const dealCount = details.reduce(
        (n, d) => n + (Array.isArray(d.deals) ? d.deals.length : 0),
        0,
      );
      const contactCount = details.reduce(
        (n, d) => n + (Array.isArray(d.contacts) ? d.contacts.length : 0),
        0,
      );
      return `${dealCount} deals · ${contactCount} contacts across ${details.length} CRM(s)`;
    },
    run: async (args, c) =>
      gateway.request<{
        details: Array<{
          crmType: string;
          fetchedAt: string;
          notConfigured?: boolean;
          contacts?: unknown[];
          deals?: unknown[];
          notes?: unknown[];
          lastActivity?: string | null;
        }>;
      }>(
        `/v1/companies/${encodeURIComponent(args.companyId)}/crm/details`,
        { query: { refresh: args.refresh ? "true" : "false" }, signal: c.signal },
      ),
  });

  // ---- contact_linkedin_lookup (v0.1.476, WL0-Konsequenz 3) ---------------
  //
  // Gezielter LinkedIn-Profil-Nachschlag fuer einen bekannten Kontakt:
  // SERP-Suche (site:linkedin.com/in "<Name>" "<Firma>") ueber den
  // Gateway-Proxy, dann Slug≈Name-Plausibilitaetscheck (WL0 hat gezeigt,
  // dass der Slug bei echten Treffern den Namen traegt). Persist NUR
  // ueber die Nadeloehr-Route (POST …/contacts/linkedin-url) — mit
  // confirmAction (Klasse A: legt Neues an, ueberschreibt nichts).

  const foldName = (v: string): string =>
    v
      .toLowerCase()
      .normalize("NFD")
      .replace(/\p{M}+/gu, "")
      .replace(/ae/g, "a")
      .replace(/oe/g, "o")
      .replace(/ue/g, "u")
      .replace(/ss/g, "s")
      .replace(/[^a-z0-9]+/g, "-");

  const profileFromSerpUrl = (raw: string | undefined): string | null => {
    if (!raw) return null;
    try {
      const u = new URL(raw);
      const host = u.hostname.toLowerCase();
      if (host !== "linkedin.com" && !host.endsWith(".linkedin.com")) return null;
      const m = /^\/in\/([^/]+)/.exec(u.pathname);
      if (!m?.[1]) return null;
      const slug = decodeURIComponent(m[1]).trim().toLowerCase();
      return slug ? `https://www.linkedin.com/in/${encodeURIComponent(slug)}` : null;
    } catch {
      return null;
    }
  };

  // K5 / W1 (docs/PLAN_WERKZEUGE_ZUSAMMENLEGEN.md, 2026-09-30): EIN Aufruf
  // statt fuenf. Der Betzemeier-Test lud website, structured_content,
  // keywords, crm_summary und data_quality einzeln (tool_search + tool_load
  // + fuenf Aufrufe). `bereiche` holt die Abschnitte in einem Zug; jeder
  // Abschnitt scheitert fuer sich (fehler je Bereich, nie der ganze Aufruf).
  // K4 (docs/PLAN_KONZERNABSCHLUSS.md): Toechter und Konzernmutter laut
  // juengstem Konzernabschluss (ohne Geschaeftsfuehrung: die steht im Register). Kein eigenes
  // Werkzeug (docs/PLAN_WERKZEUGE_ZUSAMMENLEGEN.md), nur als Bereich.
  const konzern = {
    run: async (args: { companyId: string }, c: { signal?: AbortSignal }) => {
      type Zeile = { name: string; sitz: string | null; land: string | null; anteilProzent: number | null; verbundenSeit: string | null; kerngeschaeft: string | null; match: { companyId: string; name: string; location: string | null; stufe?: string } | null };
      const r = await gateway.request<{ quelle: string | null; jahr: number | null; toechter: Zeile[]; konzernmutter: Zeile | null }>(
        `/v1/companies/${encodeURIComponent(args.companyId)}/konzern-angaben`, { signal: c.signal },
      );
      if (!r.quelle) return { hinweis: "Kein Konzernabschluss verarbeitet (Firma stellt keinen auf oder noch nicht gelesen)." };
      return {
        quelle: r.quelle,
        jahr: r.jahr,
        hinweis: "Angaben der Firma selbst im Konzernabschluss. `stammdaten` ist ein Stufe-0-Treffer (nur eindeutiger Name); Toechter lassen sich mit import_companies uebernehmen.",
        ...(r.konzernmutter ? { konzernmutter: { name: r.konzernmutter.name, ...(r.konzernmutter.sitz ? { ort: r.konzernmutter.sitz } : {}) } } : {}),
        toechter: r.toechter.map((t) => ({
          name: t.name,
          ...(t.sitz ? { sitz: t.sitz } : {}),
          ...(t.land ? { land: t.land } : {}),
          ...(t.anteilProzent != null ? { anteilProzent: t.anteilProzent } : {}),
          ...(t.verbundenSeit ? { verbundenSeit: t.verbundenSeit } : {}),
          ...(t.kerngeschaeft ? { kerngeschaeft: t.kerngeschaeft } : {}),
          ...(t.match ? { stammdaten: t.match } : {}),
        })),
      };
    },
  };

  // Firmenhistorie H4: Fluktuation der Leitung als Bereich (kein eigenes Werkzeug).
  const fluktuationBereich = {
    run: async (args: { companyId: string }, c: { signal?: AbortSignal }) => {
      const r = await gateway.request<{
        fensterMonate: number; beobachtetSeit: string | null; hinweise: string[];
        gruppen: Array<{ label: string; zugaenge: number; abgaenge: number }>;
        leitungVerweildauer: { medianMonate: number; anzahl: number } | null;
      }>(`/v1/companies/${encodeURIComponent(args.companyId)}/fluktuation`, { signal: c.signal });
      return {
        zeitraumMonate: r.fensterMonate,
        hinweise: r.hinweise,
        leitung: r.gruppen.map((g) => ({ bereich: g.label, neu: g.zugaenge, ausgeschieden: g.abgaenge })),
        ...(r.leitungVerweildauer ? { verweildauerLeitungMonate: r.leitungVerweildauer.medianMonate, verweildauerBasis: r.leitungVerweildauer.anzahl } : {}),
        ...(r.beobachtetSeit ? { personenBeobachtetSeit: r.beobachtetSeit.slice(0, 10) } : {}),
        hinweisFuerAntwort: "Zugaenge mit Profildatum reichen weiter zurueck als die Beobachtung; Abgaenge sieht AVA erst ab personenBeobachtetSeit. Einzelne Personen liefert firmen_ereignisse.",
      };
    },
  };

  // Stellen und Expansionen als Bereiche von company_get (docs/PLAN_RECHERCHE_PERSIST.md R4):
  // kompakt, mit Quelle je Eintrag — keine eigenen Werkzeugnamen.
  type WebsiteAntwort = {
    jobPostings?: Array<{ title?: string; location?: string | null; workingModel?: string | null; releaseDate?: string | null; sourceUrl?: string; benefits?: string[]; technologies?: string[] }>;
    deepResearches?: Array<{ type?: string; title?: string; company?: string | null; country?: string | null; date?: string | null; value?: string | null; url?: string; citations?: string[] }>;
    karriere?: { benefits: string[]; quelleUrl: string | null; updatedAt: string } | null;
    themen?: Array<{ schluessel: string; name: string; status: string; zitat: string | null; quelleUrl: string | null; ueberschrift: string | null; begruendung: string | null; updatedAt: string }>;
  };
  const ladeWebsite = (companyId: string, signal: AbortSignal) =>
    gateway.request<WebsiteAntwort>(`/v1/companies/${encodeURIComponent(companyId)}/website`, { signal });
  const stellen = defineTool({
    name: "company_stellen",
    description: "Stellenanzeigen einer Firma und Leistungen laut Karriereseite.",
    parameters: { type: "object", properties: { companyId: { type: "string" } }, required: ["companyId"] },
    schema: yup.object({ companyId: yup.string().trim().min(1).required() }),
    run: async (args, c) => {
      const w = await ladeWebsite(args.companyId, c.signal);
      const jobs = w.jobPostings ?? [];
      return {
        anzahl: jobs.length,
        leistungenLautKarriereseite: w.karriere?.benefits ?? [],
        karriereseite: w.karriere?.quelleUrl ?? null,
        stellen: jobs.slice(0, 25).map((j) => ({
          titel: j.title ?? "",
          ...(j.location ? { ort: j.location } : {}),
          ...(j.workingModel ? { modell: j.workingModel } : {}),
          ...(j.releaseDate ? { datum: j.releaseDate.slice(0, 10) } : {}),
          quelle: j.sourceUrl ?? null,
          ...((j.benefits ?? []).length ? { leistungen: j.benefits } : {}),
          ...((j.technologies ?? []).length ? { technologien: j.technologies } : {}),
        })),
        ...(jobs.length === 0 && !(w.karriere?.benefits ?? []).length
          ? { hinweis: "Keine Stellen gespeichert. Ein Lauf laesst sich mit research_run (feature jobs) anstossen." }
          : {}),
      };
    },
    preview: (r) => `${r.anzahl} Stellen`,
  });
  const urlNormal = (u: string) => u.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/+$/, "");
  const belegeOhneQuelle = (citations: string[] | undefined, url: string | undefined) =>
    (citations ?? []).filter((c, i, arr) => c && !(url && urlNormal(c) === urlNormal(url)) && arr.findIndex((x) => urlNormal(x) === urlNormal(c)) === i);
  const expansion = defineTool({
    name: "company_expansion",
    description: "Expansionsankuendigungen, Ausschreibungen und Beschaffungsmeldungen einer Firma laut Recherche.",
    parameters: { type: "object", properties: { companyId: { type: "string" } }, required: ["companyId"] },
    schema: yup.object({ companyId: yup.string().trim().min(1).required() }),
    run: async (args, c) => {
      const w = await ladeWebsite(args.companyId, c.signal);
      const ART: Record<string, string> = { EXPANSION: "Expansion", TENDER: "Ausschreibung", PROCUREMENT: "Beschaffung" };
      const items = (w.deepResearches ?? []).filter((d) => (d.type ?? "").toUpperCase() !== "NONE");
      return {
        anzahl: items.length,
        eintraege: items.slice(0, 25).map((d) => ({
          art: ART[(d.type ?? "").toUpperCase()] ?? d.type ?? "Sonstiges",
          titel: d.title ?? "",
          ...(d.company ? { firma: d.company } : {}),
          ...(d.country ? { land: d.country } : {}),
          ...(d.date ? { datum: d.date } : {}),
          ...(d.value ? { wert: d.value } : {}),
          quelle: d.url ?? null,
          ...(belegeOhneQuelle(d.citations, d.url).length ? { belege: belegeOhneQuelle(d.citations, d.url).slice(0, 3) } : {}),
        })),
        ...(items.length === 0 ? { hinweis: "Keine Eintraege gespeichert. Ein Lauf laesst sich mit research_run (feature expansion) anstossen." } : {}),
      };
    },
    preview: (r) => `${r.anzahl} Eintraege`,
  });

  // Bestandssuche (docs/PLAN_BESTANDSSUCHE.md S1): Volltext ueber die Belege
  // ALLER eigenen Firmen. Antwort auf "welche meiner Firmen bieten bAV?"
  // (Patrick 2026-11-04): vorher gab es nur Werkzeuge je Firma.
  const bestandSuchen = defineTool({
    name: "bestand_suchen",
    summary: "Welche eigenen Firmen bieten, nutzen, suchen oder nennen X? Volltext ueber die Belege aller Firmen in Meine Firmen (Stellen, Karriere, Themen, Referenzen, Profil, Abschluss).",
    description:
      "Durchsucht die Belege ALLER eigenen Firmen (Meine Firmen) per Volltext: Stellenanzeigen, Karriereseite, Fokus-Themen, Referenzen/Partner, Firmenprofil, Jahresabschluesse. " +
      "PFLICHT bei jeder Frage ueber den Bestand ('gibt es Firmen, die …', 'welche meiner Firmen bieten/nutzen/suchen/haben …', 'wer von meinen Firmen …'): SOFORT aufrufen, keine Rueckfrage, keine Antwort aus Allgemeinwissen. " +
      "bereich 'pool' NUR, wenn der Nutzer ausdruecklich Firmen AUSSERHALB seiner Firmenliste verlangt — nie von selbst, nie bei null Treffern im Bestand: durchsucht die Belege aller von AVA verarbeiteten Firmen ohne die eigenen; liefert hoechstens 5 Kandidaten mit Name und Ort — ohne Auszug, ohne Quelle, ohne Zusammenhang. Kandidaten haben keine Firmenseite: nicht verlinken, nichts dazuerfinden; mehr gibt es erst nach der Aufnahme in die Firmenliste (import_companies mit companyIds, nur auf Wunsch). " +
      "begriffe: IMMER mehrere Schreibweisen und Synonyme mitgeben (z. B. 'betriebliche Altersvorsorge', 'bAV', 'Altersvorsorge', 'Pensionskasse'); keine einzelnen Allerweltswoerter wie 'Remote', 'OEM', 'E-Bike', 'CO2' (treffen Fremdes), lieber zusammengesetzte Begriffe. " +
      "quellen nach Frageart waehlen: 'bietet Mitarbeitenden X' → karriere, thema, stelle; 'sucht/stellt ein' → stelle; 'nutzt/setzt ein (Technologie)' → stelle, profil; 'beliefert Branche/hat Kunden in' → kunde, profil; 'zertifiziert nach' → kunde, profil, thema; 'Zahlen/Lage' → abschluss; unklar → alle. " +
      "Belege IMMER lesen und einordnen: ein Treffer bei einer Referenz ('SAP' als Partner) heisst nicht, dass die Firma SAP nutzt. " +
      "Es kommen nur Firmen zurueck, deren Belege einen der Begriffe enthalten; jede mit bis zu drei Belegen (Auszug, Quelle, URL). " +
      "limit: Standard 5 Firmen; will der Nutzer mehr ('zeig mir 50'), limit entsprechend setzen (hoechstens 100). gesamtTreffer sagt, wie viele Firmen insgesamt passen. " +
      "frage: die Frage des Nutzers in einem Satz — sie wird lokal als Vektor gerechnet und sortiert die Treffer semantisch nach (Volltext-Treffer bleibt Pflicht).",
    parameters: {
      type: "object",
      properties: {
        bereich: { type: "string", enum: ["bestand", "pool"], description: "bestand (Standard) = eigene Firmen; pool = alle verarbeiteten Firmen ausserhalb des Bestands, nur Kandidaten" },
        begriffe: { type: "array", items: { type: "string" }, description: "Suchbegriffe, Synonyme und Abkuerzungen (1-12)" },
        frage: { type: "string", description: "Frage des Nutzers in einem Satz (fuer die semantische Nachsortierung)" },
        quellen: { type: "array", items: { type: "string", enum: ["stelle", "karriere", "thema", "kunde", "profil", "abschluss"] }, description: "Nur diese Quellen durchsuchen (leer = alle)" },
        limit: { type: "integer", description: "Anzahl Firmen im Ergebnis, Standard 5, hoechstens 100" },
        companyIds: { type: "array", items: { type: "string" }, description: "Optional: nur diese Firmen (Teilmenge des Bestands)" },
      },
      required: ["begriffe"],
    },
    schema: yup.object({
      bereich: yup.string().oneOf(["bestand", "pool"]).optional(),
      begriffe: yup.array().of(yup.string().trim().min(2).max(60).required()).min(1).max(12).required(),
      frage: yup.string().trim().max(300).optional(),
      quellen: yup.array().of(yup.string().oneOf(["stelle", "karriere", "thema", "kunde", "profil", "abschluss"]).required()).max(6).optional(),
      limit: yup.number().integer().min(1).max(100).optional(),
      companyIds: yup.array().of(yup.string().trim().min(1).required()).max(5000).optional(),
    }),
    run: async (args, c) => {
      // S3: Frage (oder die Begriffe) lokal einbetten; ohne Ollama bleibt es bei BM25.
      const frageText = (args.frage && args.frage.trim()) || args.begriffe.join(" ");
      const vektoren = await embedQueries([frageText]).catch(() => null);
      const frageEmbedding = vektoren?.[0] && vektoren[0].length >= 64 ? vektoren[0] : undefined;
      const pool = args.bereich === "pool";
      const r = await gateway.request<{
        bereich?: "bestand" | "pool"; anzahl: number; gesamtTreffer: number; limit: number; bestand: number; quellen: string[]; begriffe: string[];
        firmen: Array<{ companyId: string; name: string | null; ort?: string | null; rang: number; quellen: string[]; belege: Array<{ quelle: string; titel: string; auszug: string; url: string | null; datum: string | null }> }>;
        semantik?: { aktiv: boolean; kandidaten: number; mitVektor: number };
      }>("/v1/companies/bestand/suche", {
        method: "POST",
        body: { bereich: pool ? "pool" : "bestand", begriffe: args.begriffe, ...(args.quellen?.length ? { quellen: args.quellen } : {}), limit: args.limit ?? 5, ...(args.companyIds?.length && !pool ? { companyIds: args.companyIds } : {}), ...(frageEmbedding ? { frageEmbedding } : {}) },
        signal: c.signal,
      });
      const QUELLE: Record<string, string> = { stelle: "Stellenanzeige", karriere: "Karriereseite", thema: "Fokus-Thema", kunde: "Referenz/Partner", profil: "Firmenprofil", abschluss: "Jahresabschluss" };
      return {
        bereich: pool ? "pool" : "bestand",
        anzahl: r.anzahl,
        gesamtTreffer: r.gesamtTreffer,
        bestand: r.bestand,
        begriffe: r.begriffe,
        sortierung: r.semantik?.aktiv ? `Volltext plus semantische Nachsortierung (${r.semantik.mitVektor} von ${r.semantik.kandidaten} Belegen mit Vektor)` : "Volltext (BM25)",
        firmen: r.firmen.map((f) => ({
          companyId: f.companyId,
          name: f.name,
          ...(pool ? { ort: f.ort ?? null, stand: "Nicht in der Firmenliste. Zusammenhang und Details erst nach der Aufnahme." } : {}),
          belege: f.belege.map((b) => ({ art: QUELLE[b.quelle] ?? b.quelle, titel: b.titel, auszug: b.auszug, ...(b.url ? { quelle: b.url } : {}), ...(b.datum ? { datum: b.datum } : {}) })),
        })),
        ...(pool ? { hinweisPool: "Kandidaten ausserhalb der Firmenliste: nicht verlinken, keinen Zusammenhang und keine Details nennen (liegen nicht vor). Aufnahme nur auf Wunsch des Nutzers per import_companies mit companyIds (kostenpflichtig je Firma)." } : {}),
        ...(r.gesamtTreffer > r.anzahl ? { hinweis: pool ? `${r.gesamtTreffer - r.anzahl} weitere Kandidaten; hoechstens 5 auf einmal, naechste nach Aufnahme oder mit anderen Begriffen.` : `${r.gesamtTreffer - r.anzahl} weitere Firmen passen; mit limit bis 100 abrufbar.` } : {}),
        ...(r.gesamtTreffer === 0 ? { hinweis: pool ? `Keine Belege zu ${r.begriffe.join(", ")} bei anderen verarbeiteten Firmen. Andere Begriffe versuchen; fuer neue Firmen in einer Region den Radar anbieten (discovery_scan).` : `Keine Belege zu ${r.begriffe.join(", ")} in ${r.bestand} Firmen. Andere Schreibweisen/Synonyme versuchen oder Fokus-Thema anlegen (themen_set) und pruefen lassen (research_run feature themen).` } : {}),
      };
    },
    preview: (r) => (r.bereich === "pool" ? `${r.anzahl} von ${r.gesamtTreffer} Kandidaten ausserhalb des Bestands` : `${r.anzahl} von ${r.gesamtTreffer} Firmen mit Belegen`),
  });

  const fokus = defineTool({
    name: "company_fokus",
    description: "Befund der Fokus-Themen des Nutzers bei einer Firma (gefunden / nicht gefunden / unklar, je mit Zitat und Quelle).",
    parameters: { type: "object", properties: { companyId: { type: "string" } }, required: ["companyId"] },
    schema: yup.object({ companyId: yup.string().trim().min(1).required() }),
    run: async (args, c) => {
      const w = await ladeWebsite(args.companyId, c.signal);
      const items = w.themen ?? [];
      return {
        anzahl: items.length,
        gefunden: items.filter((t) => t.status === "gefunden").length,
        themen: items.map((t) => ({
          thema: t.name,
          status: t.status,
          ...(t.zitat ? { zitat: t.zitat } : {}),
          ...(t.begruendung ? { begruendung: t.begruendung } : {}),
          quelle: t.quelleUrl,
          ...(t.ueberschrift ? { abschnitt: t.ueberschrift } : {}),
          geprueftAm: t.updatedAt.slice(0, 10),
        })),
        ...(items.length === 0 ? { hinweis: "Noch nicht geprueft. Fokus-Themen des Nutzers: themen_get; Pruefung anstossen: research_run (feature themen)." } : {}),
      };
    },
    preview: (r) => `${r.gefunden} von ${r.anzahl} Fokus-Themen gefunden`,
  });

  const BEREICHE = {
    profil: profile,
    website,
    stellen,
    expansion,
    fokus,
    register: structuredContent,
    stichworte: keywords,
    publikationen: publications,
    kontakte: contacts,
    crm: crmSummary,
    datenqualitaet: dataQuality,
    technik: techStack,
    insolvenz: insolvency,
    linkedin: linkedInSignals,
    gesellschafter: shareholders,
    kunden,
    konzern,
    fluktuation: fluktuationBereich,
  } as const;
  type Bereich = keyof typeof BEREICHE;
  const BEREICH_NAMEN = Object.keys(BEREICHE) as Bereich[];

  const get = defineTool({
    name: "company_get",
    description:
      "Stammdaten einer Firma (Name, Register, Anschrift, Land, Rechtsform, USt-Id; `statusWarnung` bei Insolvenz/Loeschung/Liquidation; `land` fasst Land und Register zusammen). " +
      "Mit `bereiche` holst du in DEMSELBEN Aufruf weitere Abschnitte, statt einzelne company_*-Werkzeuge zu laden: " +
      "profil (Kurzprofil, Branche), website (Website-Fakten), register (Registerinhalt: Geschaeftsfuehrer, Kapital, Gegenstand), stichworte, publikationen (Jahresabschluesse, kompakt), kontakte (Personen, kompakt), crm (HubSpot-Stand), datenqualitaet, technik (Tech-Stack), insolvenz, linkedin (Signale), gesellschafter (nur DE/HRB), kunden (Kunden/Partner laut Website mit Stammdaten-Treffer), konzern (Toechter und Konzernmutter laut juengstem Konzernabschluss), stellen (Stellenanzeigen + Leistungen laut Karriereseite, je mit Quelle), expansion (Expansionen, Ausschreibungen, Beschaffung laut Recherche, je mit Quelle), fokus (Befund der Fokus-Themen des Nutzers auf der Website: gefunden/unklar/nicht gefunden mit Zitat und Quelle), fluktuation (Zu- und Abgaenge der Leitung je Bereich in 24 Monaten, Verweildauer der Leitung). " +
      "Fuer eine Firmenfrage: EIN company_get mit den passenden Bereichen, nicht mehrere Einzelaufrufe. Bei oesterreichischen Firmen gibt es keinen kostenlosen Vollauszug. " +
      "`verarbeitung` sagt, ob die Firma im Bestand des Nutzers aufbereitet ist (stand fehlt | laeuft | unvollstaendig | vollstaendig, fehlende Stufen, transactionId) und was zu tun ist: bei fehlt SOFORT import_companies, bei unvollstaendig retry_stage, ohne Rueckfrage. Leere Bereiche einer nicht aufbereiteten Firma sind kein Befund.",
    parameters: {
      type: "object",
      properties: {
        companyId: { type: "string" },
        bereiche: { type: "array", items: { type: "string", enum: BEREICH_NAMEN }, description: "Zusaetzliche Abschnitte, z. B. [\"profil\", \"register\", \"kontakte\"]." },
        ansicht: { type: "string", enum: ["kompakt", "voll"], description: "Gilt fuer publikationen und kontakte. Standard kompakt." },
      },
      required: ["companyId"],
    },
    schema: yup.object({
      companyId: yup.string().trim().min(1).required(),
      bereiche: yup.array().of(yup.string().oneOf(BEREICH_NAMEN).required()).max(BEREICH_NAMEN.length).optional(),
      ansicht: yup.string().oneOf(["kompakt", "voll"]).optional(),
    }),
    run: async (args, c) => {
      const r = await gateway.request<Record<string, unknown>>(
        `/v1/companies/${encodeURIComponent(args.companyId)}`,
        { signal: c.signal },
      );
      // Status zuerst: Insolvenz, Loeschung, Liquidation muessen den Kontext dominieren.
      const warnung = statusWarnungText(r as never);
      const l = landText(r as never);
      // Verarbeitungsstand aus Meine Firmen: ist die Firma aufbereitet? Ohne
      // diesen Block musste das Modell aus leeren Bereichen raten und
      // antwortete dann "dazu liegt nichts vor" statt zu verarbeiten.
      let zeile: MatrixZeile | null = null;
      try {
        const m = await gateway.request<{ companies?: MatrixZeile[] }>("/v1/companies/matrix", {
          query: { companyId: args.companyId, pageNumber: 1, pageSize: 1 },
          signal: c.signal,
        });
        zeile = (m.companies ?? []).find((z) => z.companyId === args.companyId) ?? null;
      } catch {
        zeile = null;
      }
      const verarbeitung = verarbeitungsstand(args.companyId, zeile);
      // P10 (docs/PLAN_PRICING_TIERS.md): ruhende Firmen und Firmen ausserhalb der Liste
      // liefern nur den Steckbrief (Grunddaten), kein Ergebnis — in jedem Plan.
      const zust = await firmenZustand(args.companyId, zeile, c.signal);
      if (zust) {
        const steckbrief: Record<string, unknown> = {};
        for (const k of STECKBRIEF_FELDER) if (r[k] !== undefined) steckbrief[k] = r[k];
        return {
          companyId: args.companyId,
          ...(warnung ? { statusWarnung: warnung } : {}),
          ...(l ? { land: l } : {}),
          zustand: zust.zustand,
          steckbrief,
          aktivierung: zust.aktivierung,
          hinweis: zust.hinweis,
        };
      }
      const stamm = { companyId: args.companyId, ...(warnung ? { statusWarnung: warnung } : {}), ...(l ? { land: l } : {}), verarbeitung, ...r };
      const gewuenscht = [...new Set(args.bereiche ?? [])] as Bereich[];
      if (gewuenscht.length === 0) return stamm;
      const ergebnisse = await Promise.all(
        gewuenscht.map(async (b) => {
          const tool = BEREICHE[b] as { run: (a: Record<string, unknown>, ctx: typeof c) => Promise<unknown> };
          try {
            return await tool.run({ companyId: args.companyId, ...(args.ansicht ? { ansicht: args.ansicht } : {}) }, c);
          } catch (err) {
            return { fehler: err instanceof Error ? err.message : String(err) };
          }
        }),
      );
      // In der angefragten Reihenfolge, nicht in der Reihenfolge des Eintreffens.
      const abschnitte: Record<string, unknown> = {};
      gewuenscht.forEach((b, i) => { abschnitte[b] = ergebnisse[i]; });
      return { ...stamm, bereiche: abschnitte };
    },
    preview: (r) => {
      const name = pickFirst(
        (r as { name?: string }).name,
        (r as { legalName?: string }).legalName,
      );
      const w = (r as { statusWarnung?: string }).statusWarnung;
      const b = (r as { bereiche?: Record<string, unknown> }).bereiche;
      const v = (r as { verarbeitung?: { stand?: string } }).verarbeitung?.stand;
      const teile = b ? ` (+ ${Object.keys(b).join(", ")})` : "";
      return `${name ? `company: ${name}` : "company record"}${teile}${v && v !== "vollstaendig" ? ` — Verarbeitung ${v}` : ""}${w ? ` — ${w.slice(0, 60)}` : ""}`;
    },
  });

  const linkedinLookup = defineTool({
    name: "contact_linkedin_lookup",
    summary:
      "LinkedIn-Profil-URL fuer einen bekannten Kontakt per SERP-Suche finden und (nach Plausibilitaetscheck) am Kontakt speichern.",
    category: "kontakte linkedin",
    description:
      "Sucht die LinkedIn-Profil-URL einer Person (site:linkedin.com/in " +
      "Suche via SERP), prueft ob der Profil-Slug plausibel zum Namen " +
      "passt, und speichert den besten Treffer am Kontakt der Firma " +
      "(companyId + fullName noetig; Firmenname verbessert die Suche). " +
      "Bei mehreren plausiblen Treffern werden die Kandidaten " +
      "zurueckgegeben — dann per ask_user_choice klaeren lassen und mit " +
      "chosenUrl erneut aufrufen. Kostet 1 SERP-Abfrage, bei mehreren " +
      "Vornamen hoechstens 2. Zweitvornamen aus dem Register werden " +
      "beruecksichtigt: Fuehrt das Profil nur ersten Vornamen und Nachnamen " +
      "(\"Markus Hemmen\" zu \"Markus Heinrich Hemmen\"), zaehlt es als Treffer " +
      "(`nameVoll: false`); ein Profil mit nur einem anderen Vornamen " +
      "(`andererVorname`) wird nie von selbst gespeichert. Ist das Profil " +
      "schon bekannt (der Nutzer hat es genannt): direkt mit chosenUrl " +
      "aufrufen, optional `title` fuer die Rolle; die Person wird dann als " +
      "Kontakt angelegt, auch wenn sie noch nicht an der Firma steht.",
    parameters: {
      type: "object",
      required: ["companyId", "fullName"],
      properties: {
        companyId: { type: "string", description: "AVA-companyId der Firma." },
        fullName: { type: "string", description: "Voller Personenname." },
        companyName: {
          type: "string",
          description: "Firmenname fuer die Suche (empfohlen).",
        },
        chosenUrl: {
          type: "string",
          description:
            "Bereits geklaerte Profil-URL — ueberspringt die Suche und speichert direkt.",
        },
        title: { type: "string", description: "Rolle der Person, falls bekannt (wird mit gespeichert)." },
      },
    },
    schema: yup
      .object({
        companyId: yup.string().trim().min(2).required(),
        fullName: yup.string().trim().min(3).max(200).required(),
        companyName: yup.string().trim().max(200).optional(),
        chosenUrl: yup.string().trim().max(500).optional(),
        title: yup.string().trim().max(200).optional(),
      })
      .noUnknown(true),
    preview: (r) => {
      const res = r as { saved?: boolean; kandidaten?: unknown[]; error?: string };
      if (res.error) return res.error;
      if (res.saved) return "Profil-URL gespeichert";
      if (res.kandidaten?.length) return `${res.kandidaten.length} Kandidaten — Auswahl noetig`;
      return "Kein plausibles Profil gefunden";
    },
    run: async (args, c) => {
      const persist = async (url: string): Promise<Record<string, unknown>> => {
        const value = await c.ui.confirmAction(
          {
            kind: "additive",
            prompt:
              `LinkedIn-Profil am Kontakt speichern?\n\n` +
              `${args.fullName} (${args.companyName ?? args.companyId})\n${url}`,
            confirmValue: "save",
            options: [
              { value: "save", label: "Speichern", description: "POST ans Gateway" },
              { value: "cancel", label: "Verwerfen" },
            ],
          },
          c.signal,
        );
        if (value !== "save") return { saved: false, abgebrochen: true };
        const res = await gateway.request<{
          saved: boolean;
          personId: string;
          normalizedUrl: string;
        }>(
          `/v1/companies/${encodeURIComponent(args.companyId)}/contacts/linkedin-url`,
          {
            method: "POST",
            body: { fullName: args.fullName, linkedinUrl: url, ...(args.title ? { title: args.title } : {}) },
            signal: c.signal,
          },
        );
        if (res.saved) ctx.kontakteGeaendert?.(args.companyId);
        return { saved: res.saved, url: res.normalizedUrl, personId: res.personId };
      };

      if (args.chosenUrl) {
        const norm = profileFromSerpUrl(args.chosenUrl);
        if (!norm) {
          return { error: "chosenUrl ist keine LinkedIn-Profil-URL (linkedin.com/in/…)." };
        }
        return persist(norm);
      }

      // Plausibilitaet: Nachname und ERSTER Vorname (Teile >=3 Zeichen)
      // muessen im gefalteten Slug vorkommen (WL0-Befund: bei echten
      // Treffern traegt der Slug den Namen; Umlaut-/ae-ue-Falten
      // beidseitig). Zweitvornamen aus dem Register fehlen im Profil
      // meist ("Markus Heinrich Hemmen" → markus-hemmen): keine Pflicht,
      // `nameVoll` haelt fest, ob sie dastehen. Steht nur ein ANDERER
      // Vorname im Slug (heinrich-hemmen, vielleicht der Vater), ist das
      // kein Treffer: nur zur Auswahl, nie von selbst gespeichert.
      const z = namenZerlegen(args.fullName);
      const lang = (teile: string[]) => teile.map(foldName).filter((t) => t.length >= 3);
      const teile = { nachnameTeile: lang(z.nachnameTeile), vornamenTeile: z.vornamenTeile.map(lang) };
      const pflicht = teile.nachnameTeile.length + (teile.vornamenTeile[0]?.length ?? 0);
      type Profil = { url: string; titel: string | null; nameVoll: boolean; andererVorname?: true };
      const seen = new Set<string>();
      const plausibel: Profil[] = [];
      const fraglich: Profil[] = [];
      const suchen = async (name: string): Promise<void> => {
        const q = args.companyName
          ? `site:linkedin.com/in "${name}" "${args.companyName}"`
          : `site:linkedin.com/in "${name}"`;
        const body = await gateway.request<{
          organic_results?: Array<{ link?: string; title?: string }>;
        }>("/v1/proxy/valueserp", {
          method: "POST",
          body: { q, num: 10 },
          signal: c.signal,
        });
        for (const r of body.organic_results ?? []) {
          const url = profileFromSerpUrl(r.link);
          if (!url || seen.has(url)) continue;
          seen.add(url);
          const slugFold = foldName(decodeURIComponent(url.split("/in/")[1] ?? ""));
          const beleg = pflicht > 0 ? namensBeleg(teile, (t) => slugFold.includes(t)) : null;
          if (beleg === "anderer_vorname") fraglich.push({ url, titel: r.title ?? null, nameVoll: false, andererVorname: true });
          else if (beleg) plausibel.push({ url, titel: r.title ?? null, nameVoll: beleg === "voll" });
        }
      };

      await suchen(args.fullName);
      // Zweite Abfrage nur bei mehreren Vornamen und nur, wenn der volle
      // Name nichts Passendes brachte: erster Vorname + Nachname.
      if (plausibel.length === 0 && z.vornamen.length > 1) await suchen(z.kurzname);

      // Voller Name hat Vorrang vor Rufname + Nachname.
      const voll = plausibel.filter((p) => p.nameVoll);
      const beste = voll.length > 0 ? voll : plausibel;
      if (beste.length === 1) {
        const treffer = beste[0]!;
        return {
          ...(await persist(treffer.url)),
          nameVoll: treffer.nameVoll,
          ...(treffer.nameVoll ? {} : { namensHinweis: `Das Profil führt nur „${z.kurzname}“ (erster Vorname und Nachname), nicht den vollen Namen „${args.fullName}“. Dem Nutzer so nennen.` }),
        };
      }
      if (beste.length === 0 && fraglich.length === 0) {
        return {
          saved: false,
          hinweis:
            "Kein Profil gefunden, dessen Slug plausibel zum Namen passt — nichts gespeichert (kein Raten).",
        };
      }
      if (beste.length === 0) {
        return {
          saved: false,
          kandidaten: fraglich,
          hinweis:
            `Kein Profil mit dem ersten Vornamen gefunden. Die Profile unter kandidaten tragen nur einen anderen Vornamen aus „${args.fullName}“ (möglicherweise ein Verwandter) — nichts gespeichert. ` +
            "Den Nutzer fragen, ob eines davon die Person ist; nur dann mit chosenUrl erneut aufrufen.",
        };
      }
      return {
        saved: false,
        kandidaten: [...voll, ...plausibel.filter((p) => !p.nameVoll), ...fraglich],
        hinweis:
          "Mehrere plausible Profile — lass den Nutzer per ask_user_choice waehlen und rufe das Tool mit chosenUrl erneut auf." +
          (fraglich.length > 0 ? " Einträge mit andererVorname tragen nur einen anderen Vornamen (möglicherweise ein Verwandter)." : ""),
      };
    },
  });

  // PM-2026-0061 — gezielte Recherche nach EINER Person (Logik in ../person-recherche.ts):
  // suchen, Name UND Firma pruefen, als Kontakt anlegen. Kein Neustart der Firmen-Recherche.
  const personRecherche = defineTool({
    name: "person_recherche",
    summary:
      "EINE Person gezielt recherchieren (Name + Firma): LinkedIn, XING, Firmenwebsite und Web durchsuchen, Zugehoerigkeit pruefen, als Kontakt anlegen.",
    category: "kontakte person recherche suchen finden linkedin xing einzelperson ansprechpartner",
    description:
      "Sucht gezielt nach einer einzelnen Person bei einer Firma (hoechstens 4 Suchabfragen, 5 bei mehreren Vornamen) und zaehlt nur Treffer, in denen Name UND Firma belegt sind. " +
      "Genau ein Profil oder nur Fundstellen → legt die Person nach Bestaetigung als Kontakt an (Rolle, Profil, Beleg). Mehrere Profile → `kandidaten`: per ask_user_choice " +
      "waehlen lassen und mit `linkedinUrl` erneut aufrufen. Nichts gefunden → ehrlich sagen, mit `geprueft`. " +
      "IMMER dieses Werkzeug, wenn der Nutzer nach EINER Person fragt, die nicht unter den Kontakten steht; dafuer NIE die Ansprechpartner-Recherche der ganzen Firma " +
      "(retry_stage company-contact, firma_neu_verarbeiten) starten. Ist das Profil schon bekannt, `linkedinUrl` mitgeben: dann ohne Suche anlegen. " +
      "E-Mail: `email` im Ergebnis ist eine VEROEFFENTLICHTE Adresse. Fehlt sie, danach `email_muster_vorschau` (abgeleitete Adresse der Person) und `email_adresse_pruefen` " +
      "(Pruefung beim Mail-Server); abgeleitet, bestaetigt und veroeffentlicht getrennt nennen, ein Catch-all ist keine Bestaetigung.",
    parameters: {
      type: "object",
      required: ["companyId", "fullName"],
      properties: {
        companyId: { type: "string", description: "AVA-companyId der Firma." },
        fullName: { type: "string", description: "Voller Name der Person." },
        title: { type: "string", description: "Rolle, falls der Nutzer sie genannt hat." },
        linkedinUrl: { type: "string", description: "Bekanntes oder ausgewaehltes LinkedIn-Profil: ueberspringt die Suche." },
      },
    },
    schema: yup
      .object({
        companyId: yup.string().trim().min(2).required(),
        fullName: yup.string().trim().min(3).max(200).required(),
        title: yup.string().trim().max(200).optional(),
        linkedinUrl: yup.string().trim().max(500).optional(),
      })
      .noUnknown(true),
    preview: (r) => {
      const res = r as { angelegt?: boolean; stand?: string; kandidaten?: unknown[]; error?: string; abgebrochen?: boolean };
      if (res.error) return res.error;
      if (res.angelegt) return "Kontakt angelegt";
      if (res.abgebrochen) return "Nicht angelegt";
      if (res.kandidaten?.length) return `${res.kandidaten.length} Profile — Auswahl nötig`;
      return res.stand === "nicht_gefunden" ? "Nicht gefunden" : "Recherche fertig";
    },
    run: async (args, c) => {
      const cid = encodeURIComponent(args.companyId);
      const firma = await gateway.request<{ name?: string | null; location?: string | null }>(`/v1/companies/${cid}`, { signal: c.signal }).catch(() => null);
      if (!firma?.name) return { error: "Firma nicht gefunden." };
      const [profil, website] = await Promise.all([
        gateway.request<{ url?: string | null }>(`/v1/companies/${cid}/profile`, { signal: c.signal }).catch(() => null),
        gateway.request<{ companySerp?: { url?: string | null } | null }>(`/v1/companies/${cid}/website`, { signal: c.signal }).catch(() => null),
      ]);
      const domain = domainVon(profil?.url ?? website?.companySerp?.url ?? null);

      const anlegen = async (a: { linkedinUrl: string | null; xingUrl: string | null; belegUrl: string | null; rolle: string | null }): Promise<{ angelegt: boolean; abgebrochen?: boolean; personId?: string; neu?: boolean; speicherFehler?: string }> => {
        const wo = a.linkedinUrl ?? a.xingUrl ?? a.belegUrl ?? "";
        const value = await c.ui.confirmAction(
          {
            kind: "additive",
            prompt: `Als Kontakt bei ${firma.name} anlegen?\n\n${args.fullName}${a.rolle ? `, ${a.rolle}` : ""}\n${wo}`,
            confirmValue: "save",
            options: [
              { value: "save", label: "Anlegen", description: "Person als Kontakt speichern" },
              { value: "cancel", label: "Verwerfen" },
            ],
          },
          c.signal,
        );
        if (value !== "save") return { angelegt: false, abgebrochen: true };
        try {
          const res = await gateway.request<{ personId: string; created: boolean }>(`/v1/companies/${cid}/contacts/person`, {
            method: "POST",
            body: {
              fullName: args.fullName,
              ...(a.rolle ? { title: a.rolle } : {}),
              ...(a.linkedinUrl ? { linkedinUrl: a.linkedinUrl } : {}),
              ...(a.xingUrl ? { xingUrl: a.xingUrl } : {}),
              ...(a.belegUrl ? { evidenceUrl: a.belegUrl } : {}),
            },
            signal: c.signal,
          });
          ctx.kontakteGeaendert?.(args.companyId);
          return { angelegt: true, personId: res.personId, neu: res.created };
        } catch (e) {
          // Der Fund bleibt im Ergebnis: Der Nutzer bekommt Profil und Beleg auch, wenn das Speichern scheitert.
          return { angelegt: false, speicherFehler: `Der Fund ließ sich nicht als Kontakt speichern (${e instanceof Error ? e.message.slice(0, 160) : String(e)}). Nenne dem Nutzer den Fund trotzdem und biete an, es später erneut zu versuchen.` };
        }
      };

      // Profil schon bekannt oder aus der Auswahl: ohne Suche anlegen.
      if (args.linkedinUrl) {
        const norm = profileFromSerpUrl(args.linkedinUrl);
        if (!norm) return { error: "linkedinUrl ist keine LinkedIn-Profil-URL (linkedin.com/in/…)." };
        return { stand: "eindeutig", linkedinUrl: norm, ...(await anlegen({ linkedinUrl: norm, xingUrl: null, belegUrl: null, rolle: args.title ?? null })) };
      }

      const ziel = { name: args.fullName, firma: firma.name, domain };
      const zusatz = zusatzAnfrage(ziel);
      const alle = suchAnfragen({ ...ziel, ort: firma.location ?? null });
      const anfragen: string[] = [];
      const treffer: SuchTreffer[] = [];
      let gescheitert = 0;
      for (const q of alle) {
        // Erster Vorname + Nachname kostet nur dann eine Abfrage, wenn der volle Name kein LinkedIn-Profil brachte.
        if (q === zusatz && !zusatzAnfrageNoetig(trefferBewerten(treffer, ziel))) continue;
        anfragen.push(q);
        try {
          // Frist je Suche: Eine haengende Abfrage beim Suchdienst darf den Chat nicht blockieren.
          const frist = AbortSignal.timeout(25_000);
          const body = await gateway.request<{ organic_results?: SuchTreffer[] }>("/v1/proxy/valueserp", { method: "POST", body: { q, num: 10 }, signal: c.signal ? AbortSignal.any([c.signal, frist]) : frist });
          treffer.push(...(body.organic_results ?? []));
        } catch {
          gescheitert++;
        }
      }
      const a = auswerten(trefferBewerten(treffer, ziel));
      // nameVoll false = Profil fuehrt nur ersten Vornamen + Nachname; andererVorname = nur ein anderer Vorname, nie zugeordnet.
      const zurWahl = (k: Fund) => ({ url: k.url, titel: k.titel, rolle: k.rolle, nameVoll: k.nameVoll, ...(k.andererVorname ? { andererVorname: true } : {}) });
      const andere = a.kandidaten.filter((k) => k.andererVorname).length;
      const geprueft = `${anfragen.length - gescheitert} von ${anfragen.length} Suchen (LinkedIn, XING${domain ? `, ${domain}` : ""}, Web), ${treffer.length} Treffer gelesen`;
      const belege = a.belege.map((b) => ({ art: b.art, url: b.url, titel: b.titel }));
      if (gescheitert === anfragen.length) return { error: "Die Suche ist gerade nicht erreichbar. Bitte in ein paar Minuten erneut versuchen." };
      if (a.stand === "nicht_gefunden") {
        return { stand: a.stand, angelegt: false, geprueft, hinweis: `Kein Treffer, der ${args.fullName} UND ${firma.name} belegt. Nichts angelegt. Hat der Nutzer ein Profil oder eine Fundstelle, mit linkedinUrl erneut aufrufen.` };
      }
      if (a.stand === "mehrdeutig") {
        const hinweis =
          andere === a.kandidaten.length
            ? `Kein Profil mit dem ersten Vornamen gefunden. Die Profile unter kandidaten gehören zu ${firma.name}, tragen aber nur einen anderen Vornamen aus „${args.fullName}“ (möglicherweise ein Verwandter). Nichts angelegt, nichts zuordnen: den Nutzer fragen, ob eines davon die Person ist, erst dann mit linkedinUrl erneut aufrufen.`
            : "Mehrere Profile passen zu Name und Firma: per ask_user_choice waehlen lassen, dann mit linkedinUrl erneut aufrufen. Nichts automatisch zuordnen." +
              (andere > 0 ? " Einträge mit andererVorname tragen nur einen anderen Vornamen (möglicherweise ein Verwandter)." : "");
        return { stand: a.stand, angelegt: false, geprueft, kandidaten: a.kandidaten.map(zurWahl), hinweis };
      }
      const rolle = args.title ?? a.rolle;
      const ergebnis = await anlegen({ linkedinUrl: a.linkedinUrl, xingUrl: a.xingUrl, belegUrl: a.belegUrl, rolle });
      return {
        stand: a.stand,
        ...ergebnis,
        linkedinUrl: a.linkedinUrl,
        xingUrl: a.xingUrl,
        ...(a.nameVoll === null ? {} : { nameVoll: a.nameVoll }),
        ...(a.nameVoll === false ? { namensHinweis: `Das Profil führt nur „${namenZerlegen(args.fullName).kurzname}“ (erster Vorname und Nachname), nicht den vollen Namen „${args.fullName}“; die Firma ist belegt. Dem Nutzer so nennen.` } : {}),
        ...(a.kandidaten.length > 0
          ? {
              unsichereProfile: a.kandidaten.map(zurWahl),
              unsichereProfileHinweis: "Diese Profile gehören zur Firma, tragen aber nur einen anderen Vornamen (möglicherweise ein Verwandter). Nicht zugeordnet: nur nach Rückfrage beim Nutzer mit linkedinUrl nachtragen.",
            }
          : {}),
        rolle,
        ...(a.email ? { email: a.email, emailHerkunft: "veröffentlicht (im Suchtreffer genannt)" } : {}),
        belege,
        geprueft,
        ...(a.email ? {} : { naechsterSchritt: "Keine veröffentlichte Adresse gefunden: email_muster_vorschau für diese Firma, dann email_adresse_pruefen für den Lokalteil der Person." }),
      };
    },
  });

  // C1 — Personen: Herkunft, Art.-14-Hinweis, Informiert am, Loeschung.
  const personHerkunft = defineTool({
    name: "person_herkunft",
    summary: "Herkunftsnachweis einer Person (Art. 15): alle Angaben mit Quelle, Beleg, Zeitpunkt, erhebender Organisation.",
    category: "person kontakt herkunft auskunft dsgvo artikel 15 beleg quelle",
    description:
      "Liefert den vollstaendigen Herkunftsnachweis einer Person (personId aus company_contacts, Feld personId/entityId der " +
      "Personen-Fakten): Fakten, Beobachtungen mit Quelle/Beleg-URL/Zeitpunkt/Lauf/erhebendem Tenant, Beschaeftigungen, " +
      "Information-nach-Art.-14-Vermerke. format 'markdown' = druckbarer Bericht fuer ein Auskunftsersuchen.",
    parameters: { type: "object", required: ["personId"], properties: { personId: { type: "string" }, format: { type: "string", enum: ["json", "markdown"] } } },
    schema: yup.object({ personId: yup.string().trim().min(4).required(), format: yup.string().oneOf(["json", "markdown"]).optional() }).noUnknown(true),
    preview: (r: { person?: { fullName?: string }; markdown?: string }) => `Herkunft: ${r.person?.fullName ?? (r.markdown ? "Bericht" : "?")}`,
    run: async (args) => {
      if (args.format === "markdown") {
        const md = await gateway.request<string>(`/v1/persons/${encodeURIComponent(args.personId)}/herkunft?format=markdown`, { method: "GET" });
        return { markdown: md };
      }
      return gateway.request<Record<string, unknown>>(`/v1/persons/${encodeURIComponent(args.personId)}/herkunft`, { method: "GET" });
    },
  });

  const personHinweis = defineTool({
    name: "person_hinweis",
    summary: "Vorformulierten Hinweistext nach Art. 14 DSGVO fuer eine Person liefern.",
    category: "person kontakt information artikel 14 hinweis dsgvo",
    description: "Liefert den Hinweistext (Quelle, Zweck, Speicherdauer, Rechte, Kontakt) fuer die Information der Person nach Art. 14. Optional kontaktEmail der Organisation.",
    parameters: { type: "object", required: ["personId"], properties: { personId: { type: "string" }, kontaktEmail: { type: "string" } } },
    schema: yup.object({ personId: yup.string().trim().min(4).required(), kontaktEmail: yup.string().trim().email().optional() }).noUnknown(true),
    preview: () => "Art.-14-Hinweistext",
    run: async (args) =>
      gateway.request<{ text: string }>(`/v1/persons/${encodeURIComponent(args.personId)}/hinweis${args.kontaktEmail ? `?kontaktEmail=${encodeURIComponent(args.kontaktEmail)}` : ""}`, { method: "GET" }),
  });

  const personInformed = defineTool({
    name: "person_informed",
    summary: "Dokumentieren, dass eine Person nach Art. 14 informiert wurde (Informiert am).",
    category: "person kontakt informiert artikel 14 dokumentation",
    description: "Setzt fuer meine Organisation den Vermerk 'Informiert am' an der Person (Kanal optional, z. B. 'E-Mail'). Fragt vor der Ausfuehrung nach.",
    parameters: { type: "object", required: ["personId"], properties: { personId: { type: "string" }, kanal: { type: "string" } } },
    schema: yup.object({ personId: yup.string().trim().min(4).required(), kanal: yup.string().trim().max(60).optional() }).noUnknown(true),
    preview: (r: { ok?: boolean; abgebrochen?: boolean }) => (r.abgebrochen ? "abgebrochen" : "als informiert markiert"),
    run: async (args, c) => {
      const value = await c.ui.confirmAction(
        { kind: "additive", prompt: `Person ${args.personId.slice(0, 8)}… als nach Art. 14 informiert markieren${args.kanal ? ` (${args.kanal})` : ""}?`, confirmValue: "ja", options: [{ value: "ja", label: "Markieren" }, { value: "nein", label: "Abbrechen" }] },
        c.signal,
      );
      if (value !== "ja") return { ok: false, abgebrochen: true };
      await gateway.request(`/v1/persons/${encodeURIComponent(args.personId)}/informed`, { method: "POST", body: { channel: args.kanal ?? "chat" } });
      return { ok: true };
    },
  });

  const personDelete = defineTool({
    name: "person_delete",
    summary: "Person global loeschen (Loeschwunsch, Art. 17) — Tombstone sperrt die Wiedererfassung.",
    category: "person kontakt loeschen loeschwunsch artikel 17 dsgvo widerspruch",
    description:
      "Loescht eine Person im gesamten geteilten Bestand (alle Organisationen) und sperrt die erneute Erfassung ueber Namens- und " +
      "Profil-Kennung. Nur fuer Organisationen, die die Person erhoben haben. Irreversibel; fragt IMMER nach. Grund optional.",
    parameters: { type: "object", required: ["personId"], properties: { personId: { type: "string" }, grund: { type: "string" } } },
    schema: yup.object({ personId: yup.string().trim().min(4).required(), grund: yup.string().trim().max(500).optional() }).noUnknown(true),
    preview: (r: { ok?: boolean; abgebrochen?: boolean; fullName?: string | null }) => (r.abgebrochen ? "abgebrochen" : `geloescht: ${r.fullName ?? "?"}`),
    run: async (args, c) => {
      const value = await c.ui.confirmAction(
        {
          kind: "destructive",
          prompt: `Person ${args.personId.slice(0, 8)}… im GESAMTEN Bestand loeschen und gegen erneute Erfassung sperren? Das gilt fuer alle Organisationen und ist nicht umkehrbar.`,
          confirmValue: "loeschen",
          options: [{ value: "loeschen", label: "Loeschen" }, { value: "nein", label: "Abbrechen" }],
        },
        c.signal,
      );
      if (value !== "loeschen") return { ok: false, abgebrochen: true };
      return gateway.request<{ ok: boolean; fullName: string | null; tombstones: number }>(`/v1/persons/${encodeURIComponent(args.personId)}`, { method: "DELETE", body: { reason: args.grund ?? "Loeschwunsch (Chat)" } });
    },
  });

  const personEmailSetzen = defineTool({
    name: "person_email_setzen",
    summary: "E-Mail-Adresse einer Person setzen, wenn der Nutzer sie kennt — ersetzt abgeleitete Adressen und wird Beleg fuer das Adressmuster der Firma.",
    category: "person kontakt email adresse korrigieren setzen falsch richtig muster",
    description:
      "Nutze es, wenn der Nutzer sagt, die angezeigte (abgeleitete) Adresse sei falsch und die richtige nennt. Die Angabe ersetzt abgeleitete oder zugeordnete Adressen dieser Person in dieser Firma, " +
      "bleibt als 'vom Nutzer angegeben' nachvollziehbar und dient beim naechsten Kontaktlauf als Beleg: AVA leitet daraus das Adressmuster der Domain fuer die uebrigen Personen ab. " +
      "Gefundene oder verifizierte Adressen werden nicht entfernt. Fragt vorher nach.",
    parameters: { type: "object", required: ["personId", "companyId", "email"], properties: { personId: { type: "string" }, companyId: { type: "string" }, email: { type: "string" }, hinweis: { type: "string", description: "Woher der Nutzer die Adresse kennt (optional)" } } },
    schema: yup.object({ personId: yup.string().trim().min(4).required(), companyId: yup.string().trim().min(1).required(), email: yup.string().trim().email().required(), hinweis: yup.string().trim().max(300).optional() }).noUnknown(true),
    preview: (r: { abgebrochen?: boolean; ersetzt?: string[]; domainPasst?: boolean | null }) => (r.abgebrochen ? "abgebrochen" : `gesetzt${r.ersetzt?.length ? `, ersetzt ${r.ersetzt.join(", ")}` : ""}${r.domainPasst === false ? " (Domain passt nicht zur Firmenwebsite)" : ""}`),
    run: async (args, c) => {
      const value = await c.ui.confirmAction(
        {
          kind: "mutating",
          prompt: `${args.email} als E-Mail-Adresse dieser Person speichern? Abgeleitete Adressen werden ersetzt; die Angabe gilt als Beleg fuer das Adressmuster der Firma.`,
          confirmValue: "setzen",
          options: [{ value: "setzen", label: "Speichern" }, { value: "nein", label: "Abbrechen" }],
        },
        c.signal,
      );
      if (value !== "setzen") return { ok: false, abgebrochen: true };
      const r = await gateway.request<{ factId: string; ersetzt: string[]; domainPasst: boolean | null }>(`/v1/persons/${encodeURIComponent(args.personId)}/email`, { method: "POST", body: { companyId: args.companyId, email: args.email.toLowerCase(), ...(args.hinweis ? { hinweis: args.hinweis } : {}) } });
      return { ok: true, ...r, hinweis: "Die Angabe wird beim naechsten Kontaktlauf der Firma als Beleg fuer das Adressmuster genutzt (retry_stage companyEmail)." };
    },
  });

  // PM-2026-0045 (Patrick, TMS Turnkey Manufacturing Solutions, Linz): die Suche fand nur
  // Drittseiten, weil die Firma unter dem Namen ihrer Gruppe auftritt (valianttms.com).
  // Der Nutzer kennt die Website: festlegen, Website-Stufe neu laufen lassen.
  const websiteFestlegen = defineTool({
    name: "company_website_festlegen",
    summary: "Website einer Firma festlegen, wenn AVA keine oder die falsche gefunden hat und der Nutzer die richtige kennt; die Website-Stufe läuft danach neu.",
    category: "firma website homepage domain festlegen setzen korrigieren falsch fehlt nicht gefunden",
    description:
      "Nutze es, wenn der Nutzer sagt, AVA habe die Website einer Firma nicht gefunden oder eine falsche, und die richtige Adresse nennt (\"die Website ist valianttms.com\"). " +
      "Prueft die Adresse (erreichbar, eigene Domain, kein Verzeichnis), fragt nach, speichert sie als Vorgabe fuer alle kuenftigen Laeufe und laesst die Website-Stufe neu laufen; " +
      "Profil, Kontakte und E-Mail-Adressen folgen danach von selbst. companyId vorher per company_search aufloesen. " +
      "entfernen=true nimmt eine frueher festgelegte Website zurueck (AVA sucht dann wieder selbst).",
    parameters: {
      type: "object",
      required: ["companyId"],
      properties: {
        companyId: { type: "string" },
        website: { type: "string", description: "Adresse oder Domain der Firmen-Website, z. B. valianttms.com" },
        entfernen: { type: "boolean", description: "true = festgelegte Website zuruecknehmen" },
      },
    },
    schema: yup
      .object({
        companyId: yup.string().trim().min(1).required(),
        website: yup.string().trim().max(300).optional(),
        entfernen: yup.boolean().optional(),
      })
      .noUnknown(true),
    preview: (r: { abgebrochen?: boolean; abgelehnt?: string; domain?: string; entfernt?: boolean; neuLauf?: boolean }) =>
      r.abgebrochen ? "abgebrochen" : r.abgelehnt ? `abgelehnt: ${r.abgelehnt}` : r.entfernt !== undefined ? (r.entfernt ? "Vorgabe entfernt" : "keine Vorgabe vorhanden") : `${r.domain ?? "?"} festgelegt${r.neuLauf ? ", Website-Stufe läuft neu" : ""}`,
    run: async (args, c) => {
      if (args.entfernen) {
        const value = await c.ui.confirmAction(
          {
            kind: "mutating",
            prompt: "Die festgelegte Website dieser Firma zurücknehmen? AVA sucht die Website beim nächsten Lauf wieder selbst.",
            confirmValue: "entfernen",
            options: [{ value: "entfernen", label: "Zurücknehmen" }, { value: "nein", label: "Abbrechen" }],
          },
          c.signal,
        );
        if (value !== "entfernen") return { ok: false, abgebrochen: true };
        const r = await gateway.request<{ entfernt: boolean }>(`/v1/companies/${encodeURIComponent(args.companyId)}/website-vorgabe`, { method: "DELETE", signal: c.signal });
        return { ok: true, entfernt: r.entfernt };
      }
      if (!args.website) return { ok: false, abgelehnt: "keine Adresse", hinweis: "Den Nutzer nach der Adresse der Firmen-Website fragen." };
      const gate = await pruefeFirmenDomain(args.website);
      if (!gate.ok) return { ok: false, abgelehnt: gate.grund ?? "abgelehnt", hinweis: gateHinweis(gate.grund) };
      const domain = gate.domain ?? args.website;
      const value = await c.ui.confirmAction(
        {
          kind: "mutating",
          prompt: `${domain} als Website dieser Firma festlegen${gate.titel ? ` („${gate.titel.slice(0, 80)}“)` : ""}? AVA liest dann diese Website und nutzt sie auch bei allen späteren Läufen.`,
          confirmValue: "festlegen",
          options: [{ value: "festlegen", label: "Festlegen" }, { value: "nein", label: "Abbrechen" }],
        },
        c.signal,
      );
      if (value !== "festlegen") return { ok: false, abgebrochen: true };
      await gateway.request(`/v1/companies/${encodeURIComponent(args.companyId)}/website-vorgabe`, { method: "PUT", body: { url: gate.url ?? args.website }, signal: c.signal });
      // Website-Stufe im juengsten Vorgang der Firma neu anstossen (die Vorgabe hat die
      // Frische der Stufe geloescht, der Lauf wird also nicht als "frisch" uebersprungen).
      let transactionId: string | null = null;
      try {
        const m = await gateway.request<{ companies?: MatrixZeile[] }>("/v1/companies/matrix", { query: { companyId: args.companyId, pageNumber: 1, pageSize: 1 }, signal: c.signal });
        transactionId = verarbeitungsstand(args.companyId, (m.companies ?? []).find((z) => z.companyId === args.companyId) ?? null).transactionId;
      } catch {
        transactionId = null;
      }
      if (!transactionId || isProcessingPaused()) {
        return { ok: true, domain, neuLauf: false, hinweis: isProcessingPaused() ? PROCESSING_PAUSED_MESSAGE : "Festgelegt. Die Firma ist noch nicht aufbereitet: mit import_companies aufnehmen, dann nutzt AVA diese Website." };
      }
      try {
        await gateway.request(`/v1/transactions/${encodeURIComponent(transactionId)}/entities/${encodeURIComponent(args.companyId)}/retry`, { method: "POST", body: { stage: "website" }, signal: c.signal });
        return { ok: true, domain, neuLauf: true, transactionId, hinweis: "Dem Nutzer sagen, dass AVA die Website jetzt liest und sich meldet; mit aufgabe_beobachten(transactionId) dranbleiben." };
      } catch (err) {
        return { ok: true, domain, neuLauf: false, hinweis: `Festgelegt, der Neustart der Website-Stufe schlug fehl (${err instanceof Error ? err.message.slice(0, 120) : String(err)}); retry_stage website mit transactionId ${transactionId} versuchen.` };
      }
    },
  });

  // Firmenhistorie (docs/PLAN_FIRMEN_HISTORIE.md, H2): Personalwechsel aus den
  // zentralen Daten aller eigenen Firmen, nicht aus den lokalen Meldungen.
  const GRUPPEN = ["geschaeftsfuehrung", "aufsicht", "vertrieb", "marketing", "einkauf", "it", "personal", "finanzen", "technik", "service"] as const;
  const ARTEN = ["neu", "verlassen", "wechsel", "geschaeftsfuehrung"] as const;
  const firmenEreignisse = defineTool({
    name: "firmen_ereignisse",
    summary: "Personalwechsel bei meinen Firmen: neue Vertriebsleiter, Abgänge, Aufstiege, Geschäftsführerwechsel, ohne Zeitgrenze.",
    category: "firmen personal historie",
    description:
      "Firmenhistorie: Personal- und Geschaeftsfuehrungswechsel bei ALLEN Firmen des Nutzers (Firmenliste der Organisation) oder bei einzelnen Firmen (`companyIds`), " +
      "aus den zentralen Daten (Profile, Website, Register), unabhaengig davon, ob dazu eine Meldung kam. " +
      "Fuer „Welche neuen Vertriebsleiter gab es in letzter Zeit?“, „Wo hat die Geschaeftsfuehrung gewechselt?“, „Wer hat bei X die IT verlassen?“, „Personalwechsel bei X seit Januar“. " +
      "Arten: neu (Person neu in der Rolle), verlassen (nicht mehr bei der Firma), wechsel (Aufstieg oder anderer Bereich; reine Umformulierungen zaehlen nicht), " +
      "geschaeftsfuehrung (Bestellung/Abberufung laut Register; zu Geschaeftsfuehrern und Gesellschaftern gibt es nur diese Art, denn darueber entscheidet allein das Handelsregister). `gruppen` = Rollenbereiche, `ebene` leitung = Leiter/Head/Director/Chief/VP/Geschaeftsfuehrer. " +
      "Je Ereignis: person, rolleVorher/rolle, firma (companyId), zeitpunkt mit zeitpunktArt: laut_profil = Datum aus dem Profil; erstmals_gesehen/festgestellt = wann AVA es bemerkt hat " +
      "(kann Wochen nach dem echten Wechsel liegen); register = Registerangabe. Beleg in url.",
    parameters: {
      type: "object",
      properties: {
        companyIds: { type: "array", items: { type: "string" }, description: "Nur diese Firmen; ohne Angabe alle Firmen des Nutzers" },
        gruppen: { type: "array", items: { type: "string", enum: [...GRUPPEN] }, description: "Rollenbereiche, z. B. ['vertrieb']" },
        ebene: { type: "string", enum: ["leitung", "mitarbeit"] },
        arten: { type: "array", items: { type: "string", enum: [...ARTEN] }, description: "Ohne Angabe alle" },
        seitTage: { type: "integer", minimum: 1, maximum: 3650, description: "Zeitraum in Tagen zurueck; Standard 90 („in letzter Zeit“), „dieses Jahr“ = seit 1. Januar" },
        limit: { type: "integer", minimum: 1, maximum: 500, description: "Standard 50" },
      },
    },
    schema: yup
      .object({
        companyIds: yup.array().of(yup.string().trim().min(1).required()).max(1000).optional(),
        gruppen: yup.array().of(yup.string().oneOf([...GRUPPEN]).required()).optional(),
        ebene: yup.string().oneOf(["leitung", "mitarbeit"]).optional(),
        arten: yup.array().of(yup.string().oneOf([...ARTEN]).required()).optional(),
        seitTage: yup.number().integer().min(1).max(3650).optional(),
        limit: yup.number().integer().min(1).max(500).optional(),
      })
      .noUnknown(true),
    run: async (args, c) => {
      const tage = args.seitTage ?? 90;
      const query: Record<string, string | number> = {
        seit: new Date(Date.now() - tage * 86_400_000).toISOString(),
        limit: args.limit ?? 50,
      };
      if (args.companyIds && args.companyIds.length > 0) query.companyIds = args.companyIds.join(",");
      else query.meine = "1";
      if (args.gruppen?.length) query.gruppen = args.gruppen.join(",");
      if (args.arten?.length) query.arten = args.arten.join(",");
      if (args.ebene) query.ebene = args.ebene;
      const r = await gateway.request<{
        firmen: number;
        items: Array<{
          art: string; companyId: string; firma: string | null; person: string | null; rolleVorher: string | null; rolle: string | null;
          gruppeLabel: string; ebene: string; zeitpunkt: string; zeitpunktArt: string; quelle: string | null; url: string | null;
          neuBestellt?: string[]; ausgeschieden?: string[];
        }>;
      }>("/v1/firmen-ereignisse", { query, signal: c.signal });
      return {
        zeitraumTage: tage,
        firmenGeprueft: r.firmen,
        anzahl: r.items.length,
        ereignisse: r.items.map((e) => ({
          art: e.art,
          firma: e.firma ?? e.companyId,
          companyId: e.companyId,
          ...(e.person ? { person: e.person } : {}),
          ...(e.rolleVorher ? { rolleVorher: e.rolleVorher } : {}),
          ...(e.rolle ? { rolle: e.rolle } : {}),
          bereich: `${e.gruppeLabel}${e.ebene === "leitung" ? " (Leitung)" : ""}`,
          zeitpunkt: e.zeitpunkt.slice(0, 10),
          zeitpunktArt: e.zeitpunktArt,
          ...(e.quelle ? { quelle: e.quelle } : {}),
          ...(e.url ? { url: e.url } : {}),
          ...(e.neuBestellt?.length ? { neuBestellt: e.neuBestellt } : {}),
          ...(e.ausgeschieden?.length ? { ausgeschieden: e.ausgeschieden } : {}),
        })),
      };
    },
    preview: (r) => `${(r as { anzahl?: number }).anzahl ?? 0} Personalereignisse`,
  });

  return [
    websiteFestlegen,
    personHerkunft,
    personHinweis,
    personInformed,
    personEmailSetzen,
    personDelete,
    search,
    get,
    // Bestandssuche (docs/PLAN_BESTANDSSUCHE.md). Bis v0.1.926 stand sie
    // versehentlich nur in BEREICHE und war damit nie registriert.
    bestandSuchen,
    kontaktSuchen,
    insolvency,
    profile,
    keywords,
    website,
    publications,
    contacts,
    structuredContent,
    dataQuality,
    linkedInSignals,
    crmSummary,
    linkedinLookup,
    personRecherche,
    techStack,
    kunden,
    kundenUmkehrsuche,
    firmenEreignisse,
    shareholders,
    entscheider,
    network,
    networkDeepen,
    verflechtungenPerson,
  ];
}
