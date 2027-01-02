// Kontaktstrecke (docs/PLAN_KONTAKTSTRECKE.md KS1/KS2): mehrstufige Ansprache je Lead.
// Strecke = Einstellung der Organisation (Stufen, Kriterien, Wartezeiten). Lead = Stand
// einer Firma oder einer Person dieser Firma in einer Strecke, je Organisation eindeutig je
// Firma und Person. Zustaendig ist je Firma ein Mitglied. Jede Aktivitaet wird festgehalten
// und schreibt den Stand ihres Leads fort; Sperren gelten ueber alle Kanaele und, wenn sie die
// Firma nennen, fuer alle ihre Personen.
//
//   GET    /v1/kontaktstrecke/strecken
//   POST   /v1/kontaktstrecke/strecken                     anlegen
//   PUT    /v1/kontaktstrecke/strecken/{id}                aendern
//   DELETE /v1/kontaktstrecke/strecken/{id}
//   POST   /v1/kontaktstrecke/strecken/{id}/tagesfreigabe  Vorrat → Strecke bis zum Tagesziel
//   POST   /v1/kontaktstrecke/strecken/{id}/zufuhr         neue Kandidaten aus der Zufuhr der Strecke aufnehmen
//   POST   /v1/kontaktstrecke/leads                        anlegen (gibt es ihn schon → vorhandener Lead)
//   GET    /v1/kontaktstrecke/leads                        eigene; alle nur mit Einsicht
//   GET    /v1/kontaktstrecke/leads/firma/{companyId}      Leads und Verlauf zu einer Firma
//   GET    /v1/kontaktstrecke/leads/{id}
//   PATCH  /v1/kontaktstrecke/leads/{id}
//   POST   /v1/kontaktstrecke/leads/{id}/aktivitaeten      festhalten und Stand fortschreiben
//   POST   /v1/kontaktstrecke/leads/{id}/pruefen           Kriterien pruefen, fehlende Datenquelle anstossen
//   GET    /v1/kontaktstrecke/faellig                      was heute dran ist
//   GET    /v1/kontaktstrecke/sperren
//   POST   /v1/kontaktstrecke/sperren
//   DELETE /v1/kontaktstrecke/sperren/{id}
//   POST   /v1/kontaktstrecke/sperren/pruefen              Sperre und Dublette in einem Aufruf
//   POST   /v1/kontaktstrecke/vorgaenge                    Schutz vor doppeltem Versand
//   GET    /v1/kontaktstrecke/vorgaenge                    offene und gescheiterte
//   PATCH  /v1/kontaktstrecke/vorgaenge/{id}
//   GET    /v1/kontaktstrecke/kennzahlen
//   GET    /v1/kontaktstrecke/einsicht
//   PUT    /v1/kontaktstrecke/einsicht/{actorId}

import { OpenAPIHono, createRoute, z } from "@hono/zod-openapi";
import { HTTPException } from "hono/http-exception";
import { getGatewayPool } from "../../lib/producer-pools";
import { heuteBerlin, pruefeStufen } from "../../lib/kontaktstrecke/logik";
import { pruefeFormel } from "../../lib/kontaktstrecke/ausdruck";
import { FELDER, FELD_STUFEN } from "../../lib/kontaktstrecke/felder";
import { pruefeDefinition } from "../../lib/kontaktstrecke/kriterien";
import { pruefbareLeads, pruefeLead } from "../../lib/kontaktstrecke/pruefung";
import { ladeFelder, ladeZugang } from "../../lib/kontaktstrecke/felder-lader";
import { registerKurzabrufAnstossen } from "../../lib/kontaktstrecke/register-kurzabruf";
import { ZufuhrFehler, firmenImUmkreis, fuelleNach, zufuhrZiele } from "../../lib/kontaktstrecke/zufuhr";
import { findPlacesNearby } from "../../lib/geo-places";
import { getMasterDataPool } from "../../lib/discovery";
import * as store from "../../lib/kontaktstrecke/store";
import { AktivitaetMeldung, AktivitaetShape, LEAD_STATUS, LeadAendern, LeadAnlegen, LeadShape, SperreAnlegen, SperrePruefen, SperreShape, StreckeEingabe, StreckeShape, StufeShape, VORGANG_ZUSTAENDE, VorgangShape, type Lead, type Strecke } from "../../lib/kontaktstrecke/typen";
import { ErrorShape } from "./schemas";

export const kontaktstreckeRouter = new OpenAPIHono();

const json = <T extends z.ZodTypeAny>(schema: T, description = "ok") => ({ content: { "application/json": { schema } }, description });
const rumpf = <T extends z.ZodTypeAny>(schema: T) => ({ body: { content: { "application/json": { schema } } } });
const fehler = { 400: json(ErrorShape, "ungueltig"), 403: json(ErrorShape, "keine Berechtigung"), 404: json(ErrorShape, "nicht gefunden") };
const idParam = z.object({ id: z.string().min(1) });
const TAGS = ["kontaktstrecke"];
const datum = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

type Auth = { tenantId: string; actorId: string };
const auth = (c: { get: (k: "auth") => unknown }): Auth => c.get("auth") as Auth;

async function streckeOder404(tenantId: string, id: string): Promise<Strecke> {
  const s = await store.leseStrecke(getGatewayPool(), tenantId, id);
  if (!s) throw new HTTPException(404, { message: "Strecke nicht gefunden." });
  return s;
}

/** Lead laden; lesen duerfen das Mitglied selbst und wer Einsicht hat, schreiben das Mitglied selbst und Admins. */
async function leadOder404(a: Auth, id: string, zweck: "lesen" | "schreiben"): Promise<Lead> {
  const pool = getGatewayPool();
  const lead = await store.leseLead(pool, a.tenantId, id);
  if (!lead) throw new HTTPException(404, { message: "Lead nicht gefunden." });
  if (lead.zustaendig === a.actorId) return lead;
  const ok = zweck === "lesen" ? await store.darfAlles(pool, a.tenantId, a.actorId) : store.istAdmin(await store.rolleVon(pool, a.tenantId, a.actorId));
  if (!ok) throw new HTTPException(403, { message: "Dieser Lead gehört einem anderen Mitglied." });
  return lead;
}

// ---- Feldkatalog ----------------------------------------------------------

kontaktstreckeRouter.openapi(
  createRoute({
    method: "get", path: "/kontaktstrecke/felder", tags: TAGS,
    summary: "Felder, ueber die Kriterien und Bewertungsformeln sprechen, mit ihrer Datenquelle (Stufe).",
    responses: {
      200: json(z.object({
        stufen: z.array(z.object({ stufe: z.number().int(), id: z.string(), name: z.string(), beschreibung: z.string() })),
        felder: z.array(z.object({ id: z.string(), name: z.string(), typ: z.string(), stufe: z.number().int(), bereich: z.string(), beschreibung: z.string(), werte: z.array(z.string()).optional() })),
        vergleiche: z.array(z.string()),
        funktionen: z.array(z.string()),
      })),
    },
  }),
  async (c) =>
    c.json({
      stufen: FELD_STUFEN.map((s) => ({ ...s })),
      felder: FELDER,
      vergleiche: ["gleich", "ungleich", "mindestens", "hoechstens", "groesser", "kleiner", "enthaelt", "enthaelt_nicht", "in", "nicht_in", "vorhanden"],
      funktionen: ["min(a, b, …)", "max(a, b, …)", "abs(x)", "round(x, stellen)", "clamp(x, von, bis)", "linear(x, von, bis)", "wenn(bedingung, dann, sonst)", "bekannt(feld)", "anteil(feld, feld, …)"],
    }, 200),
);

// ---- Strecken -------------------------------------------------------------

kontaktstreckeRouter.openapi(
  createRoute({ method: "get", path: "/kontaktstrecke/strecken", tags: TAGS, summary: "Strecken der Organisation.", responses: { 200: json(z.object({ items: z.array(StreckeShape) })) } }),
  async (c) => c.json({ items: await store.listeStrecken(getGatewayPool(), auth(c).tenantId) }, 200),
);

function pruefeEingabe(e: z.infer<typeof StreckeEingabe>): void {
  const f = pruefeStufen(e.stufen);
  if (f) throw new HTTPException(400, { message: f });
  const ids = new Set<string>();
  for (const k of e.kriterien ?? []) {
    if (ids.has(k.id)) throw new HTTPException(400, { message: `Kriterium „${k.id}“ kommt doppelt vor.` });
    ids.add(k.id);
  }
  // Kriterien und Formeln muessen zum Feldkatalog passen; sonst liefe die Pruefung spaeter ins Leere.
  const def = pruefeDefinition(e.kriterien ?? [], e.scoring ?? null, pruefeFormel);
  if (def.length > 0) throw new HTTPException(400, { message: def.slice(0, 5).join(" ") });
}

kontaktstreckeRouter.openapi(
  createRoute({ method: "post", path: "/kontaktstrecke/strecken", tags: TAGS, summary: "Strecke anlegen.", request: rumpf(StreckeEingabe), responses: { 200: json(StreckeShape), ...fehler } }),
  async (c) => {
    const a = auth(c);
    const e = c.req.valid("json");
    pruefeEingabe(e);
    return c.json(await store.speichereStrecke(getGatewayPool(), a.tenantId, a.actorId, null, e), 200);
  },
);

async function darfStreckeAendern(a: Auth, s: Strecke): Promise<void> {
  if (s.createdBy === a.actorId) return;
  if (!store.istAdmin(await store.rolleVon(getGatewayPool(), a.tenantId, a.actorId))) throw new HTTPException(403, { message: "Diese Strecke hat ein anderes Mitglied angelegt; ändern dürfen sie nur dieses Mitglied und Admins." });
}

kontaktstreckeRouter.openapi(
  createRoute({ method: "put", path: "/kontaktstrecke/strecken/{id}", tags: TAGS, summary: "Strecke aendern.", request: { params: idParam, ...rumpf(StreckeEingabe) }, responses: { 200: json(StreckeShape), ...fehler } }),
  async (c) => {
    const a = auth(c);
    const s = await streckeOder404(a.tenantId, c.req.valid("param").id);
    await darfStreckeAendern(a, s);
    const e = c.req.valid("json");
    pruefeEingabe(e);
    // Stufen, an denen schon Leads haengen, duerfen nicht verschwinden: ihr Stand waere verwaist.
    const weg = s.stufen.filter((alt) => !e.stufen.some((neu) => neu.id === alt.id)).map((x) => x.id);
    if (weg.length > 0) {
      const r = await getGatewayPool().query<{ n: string }>(`SELECT COUNT(*)::text AS n FROM "KontaktLead" WHERE "tenantId" = $1 AND "streckeId" = $2 AND "stand" ?| $3::text[]`, [a.tenantId, s.id, weg]);
      if (Number(r.rows[0]?.n ?? 0) > 0) throw new HTTPException(400, { message: `Die Stufe „${weg[0]}“ wird von laufenden Leads benutzt und kann nicht entfernt werden. Stattdessen umbenennen oder eine neue Strecke anlegen.` });
    }
    return c.json(await store.speichereStrecke(getGatewayPool(), a.tenantId, a.actorId, s.id, e), 200);
  },
);

kontaktstreckeRouter.openapi(
  createRoute({ method: "delete", path: "/kontaktstrecke/strecken/{id}", tags: TAGS, summary: "Strecke entfernen (Leads und Protokoll bleiben erhalten, es wird nichts mehr faellig).", request: { params: idParam }, responses: { 200: json(z.object({ ok: z.literal(true) })), ...fehler } }),
  async (c) => {
    const a = auth(c);
    const s = await streckeOder404(a.tenantId, c.req.valid("param").id);
    await darfStreckeAendern(a, s);
    await store.loescheStrecke(getGatewayPool(), a.tenantId, s.id);
    return c.json({ ok: true as const }, 200);
  },
);

kontaktstreckeRouter.openapi(
  createRoute({
    method: "post", path: "/kontaktstrecke/strecken/{id}/tagesfreigabe", tags: TAGS,
    summary: "Qualifizierte Leads aus dem Vorrat in die Strecke geben, bis das Tagesziel des Mitglieds fuer heute erreicht ist.",
    request: { params: idParam },
    responses: { 200: json(z.object({ freigegeben: z.number().int(), heuteGesamt: z.number().int(), vorrat: z.number().int(), arbeitstag: z.boolean(), tagesziel: z.number().int().nullable() })), ...fehler },
  }),
  async (c) => {
    const a = auth(c);
    const s = await streckeOder404(a.tenantId, c.req.valid("param").id);
    const r = await store.tagesfreigabe(getGatewayPool(), a.tenantId, a.actorId, s);
    return c.json({ ...r, tagesziel: s.tagesziel }, 200);
  },
);

const ZUFUHR_FEHLER: Record<ZufuhrFehler["code"], string> = {
  keine_zufuhr: "Für diese Strecke ist nicht festgelegt, woher neue Kandidaten kommen (Ort und Umkreis fehlen).",
  ort_unbekannt: "Der Ort der Zufuhr ist nicht bekannt. Bitte den Ort an der Strecke prüfen.",
  strecke_angehalten: "Die Strecke ist angehalten; es werden keine neuen Kandidaten aufgenommen.",
};

kontaktstreckeRouter.openapi(
  createRoute({
    method: "post", path: "/kontaktstrecke/strecken/{id}/zufuhr", tags: TAGS,
    summary: "Neue Kandidaten aus der Zufuhr der Strecke aufnehmen (Registerfirmen im Umkreis), vorgefiltert ueber die Kriterien, die sich aus den Stammdaten entscheiden lassen.",
    request: {
      params: idParam,
      body: {
        content: {
          "application/json": {
            schema: z.object({
              limit: z.number().int().min(1).max(200).optional().openapi({ description: "So viele aufnehmen; ohne Angabe nur auffuellen, solange der Vorrat nicht reicht" }),
              vorschau: z.boolean().optional().openapi({ description: "true = nichts aufnehmen, nur zeigen, was aufgenommen wuerde" }),
              neuBeginnen: z.boolean().optional().openapi({ description: "true = den Umkreis von vorn durchsehen" }),
            }),
          },
        },
        required: false,
      },
    },
    responses: {
      200: json(
        z.object({
          aufgenommen: z.array(z.object({ companyId: z.string(), name: z.string(), ort: z.string().nullable(), leadId: z.string().optional() })),
          angesehen: z.number().int(),
          verworfen: z.record(z.string(), z.number().int()),
          schonLead: z.number().int(),
          gesperrt: z.number().int(),
          nichtAktiv: z.number().int(),
          erschoepft: z.boolean(),
          grund: z.enum(["aufgenommen", "vorrat_voll", "genug_in_pruefung", "erschoepft", "nichts_gefunden"]),
          inPruefung: z.number().int(),
          vorrat: z.number().int(),
          bedarf: z.number().int(),
          ziele: z.object({ inPruefung: z.number().int(), vorrat: z.number().int() }),
        }),
      ),
      ...fehler,
    },
  }),
  async (c) => {
    const a = auth(c);
    const s = await streckeOder404(a.tenantId, c.req.valid("param").id);
    const b = c.req.valid("json") ?? {};
    const pool = getGatewayPool();
    try {
      const r = await fuelleNach(pool, a, s, { ...(b.limit ? { limit: b.limit } : {}), vorschau: b.vorschau === true, neuBeginnen: b.neuBeginnen === true }, {
        orte: async (near, radiusKm, country) => {
          const geo = await findPlacesNearby(pool, near, radiusKm, country as "DE" | "AT" | "CH");
          return geo ? geo.places.map((p) => p.name) : null;
        },
        firmen: (country, orte, nach, limit) => firmenImUmkreis(getMasterDataPool(), country, orte, nach, limit),
        ladeFelder,
        jetzt: () => new Date(),
      });
      return c.json({ ...r, ziele: zufuhrZiele(s) }, 200);
    } catch (e) {
      if (e instanceof ZufuhrFehler) throw new HTTPException(409, { message: ZUFUHR_FEHLER[e.code] });
      throw e;
    }
  },
);

// ---- Leads ----------------------------------------------------------------

const LeadKurz = LeadShape.pick({ id: true, status: true, zustaendig: true, zustaendigName: true, streckeId: true, stoppGrund: true, pausiertBis: true });
const kurz = (l: Lead): z.infer<typeof LeadKurz> => ({ id: l.id, status: l.status, zustaendig: l.zustaendig, zustaendigName: l.zustaendigName, streckeId: l.streckeId, stoppGrund: l.stoppGrund, pausiertBis: l.pausiertBis });
const PERSON_VERGEBEN = "Für diese Person läuft bei der Firma schon ein Lead. Den vorhandenen Lead verwenden oder ihn zuerst beenden.";

kontaktstreckeRouter.openapi(
  createRoute({
    method: "post", path: "/kontaktstrecke/leads", tags: TAGS,
    summary: "Lead anlegen, eindeutig je Firma und Person. Mit Person: gibt es sie bei der Firma schon als Lead oder liegt die Firma bei einem anderen Mitglied, kommt der vorhandene zurueck (neu=false). Ohne Person: hat die Firma schon einen Lead, kommt dieser zurueck. uebernommen=true: der wartende Firmen-Lead ohne Ansprechpartner gilt jetzt dieser Person.",
    request: rumpf(LeadAnlegen),
    responses: { 200: json(z.object({ neu: z.boolean(), uebernommen: z.boolean(), lead: LeadShape.nullable(), vorhanden: LeadKurz.nullable(), gesperrt: z.array(SperreShape) })), ...fehler },
  }),
  async (c) => {
    const a = auth(c);
    const e = c.req.valid("json");
    const pool = getGatewayPool();
    const s = await streckeOder404(a.tenantId, e.streckeId);
    const sperren = await store.aktiveSperren(pool, a.tenantId, { companyId: e.companyId, ...(e.personId ? { personId: e.personId } : {}) });
    const ueberAlles = sperren.filter((x) => !x.kanal);
    if (ueberAlles.length > 0) return c.json({ neu: false, uebernommen: false, lead: null, vorhanden: null, gesperrt: ueberAlles }, 200);
    const r = await store.legeLeadAn(pool, a.tenantId, a.actorId, s, e);
    if (r.neu || r.uebernommen) return c.json({ neu: r.neu, uebernommen: r.uebernommen, lead: r.lead, vorhanden: r.neu ? null : kurz(r.lead), gesperrt: [] }, 200);
    // Fremder Lead: nur die Kurzform (wer, welcher Stand), keine Einzelheiten.
    const eigen = r.lead.zustaendig === a.actorId;
    return c.json({ neu: false, uebernommen: false, lead: eigen ? r.lead : null, vorhanden: kurz(r.lead), gesperrt: [] }, 200);
  },
);

kontaktstreckeRouter.openapi(
  createRoute({
    method: "get", path: "/kontaktstrecke/leads", tags: TAGS, summary: "Leads: die eigenen; mit Einsicht auch die anderer Mitglieder.",
    request: {
      query: z.object({
        streckeId: z.string().optional(),
        status: z.string().optional().openapi({ description: "Kommagetrennt, z. B. aktiv,pausiert" }),
        mitglied: z.string().optional().openapi({ description: "ich (Standard), alle oder eine actorId; alles ausser ich braucht Einsicht" }),
        limit: z.coerce.number().int().min(1).max(500).default(100),
        offset: z.coerce.number().int().min(0).default(0),
      }),
    },
    responses: { 200: json(z.object({ items: z.array(LeadShape), gesamt: z.number().int() })), ...fehler },
  }),
  async (c) => {
    const a = auth(c);
    const q = c.req.valid("query");
    const pool = getGatewayPool();
    const wer = q.mitglied ?? "ich";
    if (wer !== "ich" && wer !== a.actorId && !(await store.darfAlles(pool, a.tenantId, a.actorId))) throw new HTTPException(403, { message: "Die Leads anderer Mitglieder sehen nur Admins und Mitglieder mit Einsicht." });
    const status = (q.status ?? "").split(",").map((x) => x.trim()).filter((x): x is Lead["status"] => (LEAD_STATUS as readonly string[]).includes(x));
    const r = await store.listeLeads(pool, a.tenantId, { ...(q.streckeId ? { streckeId: q.streckeId } : {}), status, ...(wer === "alle" ? {} : { zustaendig: wer === "ich" ? a.actorId : wer }), limit: q.limit, offset: q.offset });
    return c.json(r, 200);
  },
);

kontaktstreckeRouter.openapi(
  createRoute({
    method: "get", path: "/kontaktstrecke/leads/firma/{companyId}", tags: TAGS,
    summary: "Lead und Verlauf zu einer Firma. Haben mehrere Personen einen eigenen Lead, stehen die uebrigen mit ihrem Verlauf unter weitere. Fremde Leads nur als Kurzform ohne Verlauf.",
    request: { params: z.object({ companyId: z.string().min(1) }) },
    responses: {
      200: json(z.object({
        lead: LeadShape.nullable(), vorhanden: LeadKurz.nullable(), aktivitaeten: z.array(AktivitaetShape), strecke: StreckeShape.nullable(),
        weitere: z.array(z.object({ lead: LeadShape, aktivitaeten: z.array(AktivitaetShape), strecke: StreckeShape.nullable() })),
      })),
    },
  }),
  async (c) => {
    const a = auth(c);
    const pool = getGatewayPool();
    const leads = await store.leseLeadsZuFirma(pool, a.tenantId, c.req.valid("param").companyId);
    if (leads.length === 0) return c.json({ lead: null, vorhanden: null, aktivitaeten: [], strecke: null, weitere: [] }, 200);
    const alle = leads.every((l) => l.zustaendig === a.actorId) || (await store.darfAlles(pool, a.tenantId, a.actorId));
    const sichtbar = alle ? leads : leads.filter((l) => l.zustaendig === a.actorId);
    if (sichtbar.length === 0) return c.json({ lead: null, vorhanden: kurz(leads[0]!), aktivitaeten: [], strecke: null, weitere: [] }, 200);
    const strecken = new Map<string, Promise<Strecke | null>>();
    const streckeZu = (id: string): Promise<Strecke | null> => {
      if (!strecken.has(id)) strecken.set(id, store.leseStrecke(pool, a.tenantId, id));
      return strecken.get(id)!;
    };
    const [erster, ...weitere] = await Promise.all(sichtbar.map(async (lead) => ({ lead, aktivitaeten: await store.listeAktivitaeten(pool, a.tenantId, lead.id), strecke: await streckeZu(lead.streckeId) })));
    return c.json({ ...erster!, vorhanden: kurz(erster!.lead), weitere }, 200);
  },
);

kontaktstreckeRouter.openapi(
  createRoute({ method: "get", path: "/kontaktstrecke/leads/{id}", tags: TAGS, summary: "Lead mit Verlauf.", request: { params: idParam }, responses: { 200: json(z.object({ lead: LeadShape, aktivitaeten: z.array(AktivitaetShape), strecke: StreckeShape.nullable() })), ...fehler } }),
  async (c) => {
    const a = auth(c);
    const lead = await leadOder404(a, c.req.valid("param").id, "lesen");
    const pool = getGatewayPool();
    const [aktivitaeten, strecke] = await Promise.all([store.listeAktivitaeten(pool, a.tenantId, lead.id), store.leseStrecke(pool, a.tenantId, lead.streckeId)]);
    return c.json({ lead, aktivitaeten, strecke }, 200);
  },
);

kontaktstreckeRouter.openapi(
  createRoute({ method: "patch", path: "/kontaktstrecke/leads/{id}", tags: TAGS, summary: "Lead aendern (Status, Pause, Zustaendigkeit, Person, Pruefergebnis, Kontaktgrundlage). Eine neue Zustaendigkeit gilt fuer alle Leads der Firma; eine genannte Person bindet den Lead an sie.", request: { params: idParam, ...rumpf(LeadAendern) }, responses: { 200: json(LeadShape), ...fehler } }),
  async (c) => {
    const a = auth(c);
    const lead = await leadOder404(a, c.req.valid("param").id, "schreiben");
    const e = c.req.valid("json");
    const pool = getGatewayPool();
    const s = await streckeOder404(a.tenantId, lead.streckeId);
    if (e.zustaendig && e.zustaendig !== lead.zustaendig) {
      if (!(await store.rolleVon(pool, a.tenantId, e.zustaendig))) throw new HTTPException(400, { message: "Das Mitglied gehört nicht zur Organisation." });
    }
    if (e.status === "aktiv" && lead.status !== "aktiv") {
      const sperren = (await store.aktiveSperren(pool, a.tenantId, { companyId: lead.companyId, ...(lead.personId ? { personId: lead.personId } : {}) })).filter((x) => !x.kanal);
      if (sperren.length > 0) throw new HTTPException(400, { message: "Für diese Firma oder Person besteht eine Kontaktsperre. Erst die Sperre aufheben." });
    }
    if (e.status === "pausiert" && !e.pausiertBis && !lead.pausiertBis) throw new HTTPException(400, { message: "Zum Pausieren ein Datum für die Wiedervorlage angeben." });
    try {
      return c.json(await store.aendereLead(pool, a.tenantId, s, lead, e), 200);
    } catch (err) {
      if (err instanceof store.PersonVergebenFehler) throw new HTTPException(409, { message: PERSON_VERGEBEN });
      throw err;
    }
  },
);

kontaktstreckeRouter.openapi(
  createRoute({
    method: "post", path: "/kontaktstrecke/leads/{id}/aktivitaeten", tags: TAGS,
    summary: "Aktivitaet festhalten; der Stand des Leads wird fortgeschrieben (Stufe erledigt, Stopp, Pause, Sperre).",
    request: { params: idParam, ...rumpf(AktivitaetMeldung) },
    responses: {
      200: json(z.object({ aktivitaet: AktivitaetShape, lead: LeadShape, neu: z.boolean(), fortschritt: z.object({ stufe: z.string().nullable(), wirkung: z.string().nullable(), hinweis: z.string().nullable(), gesperrt: z.boolean() }) })),
      409: json(z.object({ error: z.literal("gesperrt"), message: z.string(), sperren: z.array(SperreShape) }), "Kontaktsperre"),
      ...fehler,
    },
  }),
  async (c) => {
    const a = auth(c);
    const lead = await leadOder404(a, c.req.valid("param").id, "schreiben");
    const s = await streckeOder404(a.tenantId, lead.streckeId);
    try {
      return c.json(await store.meldeAktivitaet(getGatewayPool(), a.tenantId, a.actorId, s, lead, c.req.valid("json")), 200);
    } catch (e) {
      if (e instanceof store.GesperrtFehler) return c.json({ error: "gesperrt" as const, message: "Für diese Firma oder Person besteht eine Kontaktsperre. Es wird nichts vorbereitet oder versendet.", sperren: e.sperren }, 409);
      throw e;
    }
  },
);

/** Abfragebuch des Rechners: freie und schon anstehende Abfragen am Registerportal. */
const PortalStand = z.object({ frei: z.coerce.number().int().min(0).max(1000), offen: z.coerce.number().int().min(0).max(100_000) });

kontaktstreckeRouter.openapi(
  createRoute({
    method: "get", path: "/kontaktstrecke/pruefbar", tags: TAGS,
    summary: "Eigene Leads in Pruefung, die jetzt weiterkommen: Daten eingetroffen, naechste Quelle faellig oder neu. Registerabrufe nur, soweit das Portal gerade Platz hat.",
    request: {
      query: z.object({
        streckeId: z.string(),
        limit: z.coerce.number().int().min(1).max(100).default(100),
        portalFrei: PortalStand.shape.frei.optional().openapi({ description: "Freie Registerabfragen laut Abfragebuch des Rechners; ohne Angabe schaetzt das Gateway" }),
        portalOffen: PortalStand.shape.offen.optional(),
      }),
    },
    responses: { 200: json(z.object({ items: z.array(z.object({ leadId: z.string(), companyId: z.string(), companyName: z.string().nullable() })), inPruefung: z.number().int() })), ...fehler },
  }),
  async (c) => {
    const a = auth(c);
    const q = c.req.valid("query");
    const pool = getGatewayPool();
    const s = await streckeOder404(a.tenantId, q.streckeId);
    const r = await store.listeLeads(pool, a.tenantId, { streckeId: s.id, status: ["pruefung"], zustaendig: a.actorId, limit: 500, offset: 0 });
    const alle = await store.leseLeadsZuFirmen(pool, a.tenantId, [...new Set(r.items.map((l) => l.companyId))]);
    const dran = await pruefbareLeads(
      a,
      s,
      { pruefen: r.items, alle },
      { limit: q.limit, ...(q.portalFrei !== undefined ? { portal: { frei: q.portalFrei, offen: q.portalOffen ?? 0 } } : {}), rolleNachholen: process.env.KONTAKTSTRECKE_ROLLE_NACHHOLEN !== "0" },
      {
        ladeFelder,
        jetzt: () => new Date(),
        portalLast: (tenantId, actorId, jetzt) => store.portalLastLetzteStunde(pool, tenantId, actorId, jetzt),
        portalOffen: (tenantId, actorId, jetzt) => store.portalOffenUnterwegs(pool, tenantId, actorId, jetzt),
      },
    );
    return c.json({ items: dran.map((l) => ({ leadId: l.id, companyId: l.companyId, companyName: l.companyName ?? null })), inPruefung: r.gesamt }, 200);
  },
);

kontaktstreckeRouter.openapi(
  createRoute({
    method: "post", path: "/kontaktstrecke/leads/{id}/pruefen", tags: TAGS,
    summary: "Lead gegen die Kriterien der Strecke pruefen: je Kriterium erfuellt, nicht erfuellt oder unbekannt, mit Quelle. Fehlt eine Datenquelle, wird die guenstigste angestossen.",
    request: { params: idParam, ...rumpf(z.object({ anstossen: z.boolean().default(true), portal: PortalStand.optional() })) },
    responses: {
      200: json(z.object({
        urteil: z.enum(["erfuellt", "ausgeschieden", "pruefliste", "offen"]),
        begruendung: z.string(),
        fehlt: z.string().nullable(),
        angestossen: z.enum(["register", "gesellschafter"]).nullable(),
        verlangt: z.enum(["aufbereiten"]).nullable(),
        imBestand: z.boolean().nullable().openapi({ description: "Nur bei erfuellt: steht die Firma im Bestand des Mitglieds? null = nicht feststellbar" }),
        ruhend: z.boolean(),
        wartet: z.boolean(),
        hinweis: z.string().nullable(),
        score: z.number().nullable(),
        scoreDetails: z.array(z.object({ id: z.string(), name: z.string(), gewicht: z.number(), wert: z.number().nullable() })),
        person: z.object({ name: z.string(), personId: z.string().optional() }).nullable(),
        lead: LeadShape,
      })),
      ...fehler,
    },
  }),
  async (c) => {
    const a = auth(c);
    const lead = await leadOder404(a, c.req.valid("param").id, "schreiben");
    const s = await streckeOder404(a.tenantId, lead.streckeId);
    // Die Rolle in einem frischen Registerabruf eigens nachzuholen heisst, die Frische-Markierung
    // der Registerstufe zu loeschen. Das ist sonst dem Betreiber vorbehalten (Z10, lib/rollen.ts).
    // Ausnahme mit Joyces Entscheidung vom 2026-12-12: Die Lead-Pruefung darf es, begrenzt auf die
    // Registerstufe und einmal in 30 Tagen je Firma. Abschalten: KONTAKTSTRECKE_ROLLE_NACHHOLEN=0.
    const { anstossen, portal } = c.req.valid("json");
    const r = await pruefeLead(getGatewayPool(), a, s, lead, { anstossen, ...(portal ? { portal } : {}), rolleNachholen: process.env.KONTAKTSTRECKE_ROLLE_NACHHOLEN !== "0" }, {
      ladeFelder,
      kurzabruf: (k) => registerKurzabrufAnstossen(k),
      speichere: store.speicherePruefung,
      jetzt: () => new Date(),
      geschwister: async (tenantId, companyId, leadId) => (await store.leseLeadsZuFirma(getGatewayPool(), tenantId, companyId)).filter((l) => l.id !== leadId),
      portalLast: (tenantId, actorId, jetzt) => store.portalLastLetzteStunde(getGatewayPool(), tenantId, actorId, jetzt),
      portalOffen: (tenantId, actorId, jetzt) => store.portalOffenUnterwegs(getGatewayPool(), tenantId, actorId, jetzt),
    });
    // Wer alle Pflichtkriterien erfuellt, soll vollstaendig aufbereitet werden (Profil, Website,
    // Kontakte), sonst fehlt der Ansprache die Grundlage. Die AVA des Nutzers stoesst das an;
    // hier steht nur, ob die Firma schon in seinem Bestand ist.
    let imBestand: boolean | null = null;
    let ruhend = false;
    if (r.urteil === "erfuellt") {
      try {
        const z = await ladeZugang([lead.companyId], { actorId: a.actorId, tenantId: a.tenantId });
        imBestand = !z.nichtImBestand.includes(lead.companyId);
        ruhend = z.ruhend.includes(lead.companyId);
      } catch {
        imBestand = null;
      }
    }
    return c.json({ ...r, imBestand, ruhend }, 200);
  },
);

// ---- Faelligkeit ----------------------------------------------------------

kontaktstreckeRouter.openapi(
  createRoute({
    method: "get", path: "/kontaktstrecke/faellig", tags: TAGS, summary: "Was fuer das Mitglied heute dran ist, je Lead und Stufe.",
    request: {
      query: z.object({
        streckeId: z.string().optional(),
        stufe: z.string().optional(),
        zustand: z.enum(["vorbereiten", "warten"]).optional().openapi({ description: "vorbereiten = AVA ist dran; warten = vorbereitet, der Mensch ist dran" }),
        limit: z.coerce.number().int().min(1).max(500).default(100),
        mitEntwurf: z.enum(["true", "false"]).optional().openapi({ description: "true = wartende Schritte tragen, was zuletzt fuer sie vorbereitet wurde" }),
      }),
    },
    responses: {
      200: json(
        z.object({
          heute: datum,
          items: z.array(
            z.object({
              lead: LeadShape,
              stufe: StufeShape,
              zustand: z.enum(["vorbereiten", "warten"]),
              faelligAb: datum,
              entwurf: z.object({ zeitpunkt: z.string(), daten: z.record(z.string(), z.unknown()).nullable() }).nullable().optional(),
            }),
          ),
        }),
      ),
      ...fehler,
    },
  }),
  async (c) => {
    const a = auth(c);
    const q = c.req.valid("query");
    const pool = getGatewayPool();
    const strecken = q.streckeId ? [await streckeOder404(a.tenantId, q.streckeId)] : await store.listeStrecken(pool, a.tenantId);
    const items = await store.faellig(pool, a.tenantId, a.actorId, strecken, { ...(q.stufe ? { stufe: q.stufe } : {}), ...(q.zustand ? { zustand: q.zustand } : {}), limit: q.limit, mitEntwurf: q.mitEntwurf === "true" });
    return c.json({ heute: heuteBerlin(), items }, 200);
  },
);

// ---- Sperren --------------------------------------------------------------

kontaktstreckeRouter.openapi(
  createRoute({ method: "get", path: "/kontaktstrecke/sperren", tags: TAGS, summary: "Kontaktsperren der Organisation.", request: { query: z.object({ limit: z.coerce.number().int().min(1).max(1000).default(200) }) }, responses: { 200: json(z.object({ items: z.array(SperreShape) })) } }),
  async (c) => c.json({ items: await store.listeSperren(getGatewayPool(), auth(c).tenantId, c.req.valid("query").limit) }, 200),
);

kontaktstreckeRouter.openapi(
  createRoute({ method: "post", path: "/kontaktstrecke/sperren", tags: TAGS, summary: "Kontaktsperre setzen (Firma, Person oder Adresse); laufende Leads werden angehalten.", request: rumpf(SperreAnlegen), responses: { 200: json(SperreShape), ...fehler } }),
  async (c) => {
    const a = auth(c);
    const e = c.req.valid("json");
    if (e.art === "pause" && !e.bis) throw new HTTPException(400, { message: "Eine Pause braucht ein Datum, bis wann sie gilt." });
    return c.json(await store.legeSperreAn(getGatewayPool(), a.tenantId, a.actorId, e), 200);
  },
);

kontaktstreckeRouter.openapi(
  createRoute({ method: "delete", path: "/kontaktstrecke/sperren/{id}", tags: TAGS, summary: "Kontaktsperre aufheben. Einen Widerspruch heben nur Admins auf.", request: { params: idParam }, responses: { 200: json(z.object({ ok: z.literal(true) })), ...fehler } }),
  async (c) => {
    const a = auth(c);
    const pool = getGatewayPool();
    const { id } = c.req.valid("param");
    const r = await pool.query<{ art: string; actorId: string }>(`SELECT "art", "actorId" FROM "KontaktSperre" WHERE "tenantId" = $1 AND "id" = $2 AND "aufgehobenAt" IS NULL`, [a.tenantId, id]);
    const s = r.rows[0];
    if (!s) throw new HTTPException(404, { message: "Sperre nicht gefunden." });
    const admin = store.istAdmin(await store.rolleVon(pool, a.tenantId, a.actorId));
    if (s.art === "widerspruch" && !admin) throw new HTTPException(403, { message: "Einen Widerspruch kann nur ein Admin der Organisation aufheben." });
    if (s.actorId !== a.actorId && !admin) throw new HTTPException(403, { message: "Diese Sperre hat ein anderes Mitglied gesetzt." });
    await store.hebeSperreAuf(pool, a.tenantId, a.actorId, id);
    return c.json({ ok: true as const }, 200);
  },
);

kontaktstreckeRouter.openapi(
  createRoute({
    method: "post", path: "/kontaktstrecke/sperren/pruefen", tags: TAGS,
    summary: "Vor jeder Ansprache: besteht eine Sperre, und ist die Firma schon Lead eines Mitglieds?",
    request: rumpf(SperrePruefen),
    responses: { 200: json(z.object({ gesperrt: z.boolean(), sperren: z.array(SperreShape.pick({ id: true, art: true, kanal: true, bis: true, grund: true })), lead: LeadKurz.nullable() })) },
  }),
  async (c) => {
    const a = auth(c);
    const e = c.req.valid("json");
    const pool = getGatewayPool();
    const [sperren, leads] = await Promise.all([store.aktiveSperren(pool, a.tenantId, e), e.companyId ? store.leseLeadsZuFirma(pool, a.tenantId, e.companyId) : Promise.resolve([])]);
    const lead = store.leadDerPerson(leads, { ...(e.personId ? { personId: e.personId } : {}) });
    return c.json({ gesperrt: sperren.length > 0, sperren: sperren.map((s) => ({ id: s.id, art: s.art, kanal: s.kanal, bis: s.bis, grund: s.grund })), lead: lead ? kurz(lead) : null }, 200);
  },
);

// ---- Vorgangsschutz -------------------------------------------------------

kontaktstreckeRouter.openapi(
  createRoute({
    method: "post", path: "/kontaktstrecke/vorgaenge", tags: TAGS,
    summary: "Vorgang reservieren, bevor etwas nach aussen geht. Gibt es den Schluessel schon, kommt der vorhandene Vorgang zurueck (neu=false): dann nicht erneut senden.",
    request: rumpf(z.object({ leadId: z.string().optional(), companyId: z.string().optional(), kanal: z.string().trim().min(1).max(40), schluessel: z.string().trim().min(8).max(200) })),
    responses: { 200: json(z.object({ vorgang: VorgangShape, neu: z.boolean() })), ...fehler },
  }),
  async (c) => {
    const a = auth(c);
    const e = c.req.valid("json");
    const pool = getGatewayPool();
    if (e.leadId || e.companyId) {
      // Nur mit der Firma ist offen, welche ihrer Personen gemeint ist, wenn sie mehrere Leads hat.
      const leads = e.leadId ? [await store.leseLead(pool, a.tenantId, e.leadId)] : await store.leseLeadsZuFirma(pool, a.tenantId, e.companyId!);
      const lead = leads.length === 1 ? leads[0] : null;
      const sperren = await store.aktiveSperren(pool, a.tenantId, { ...(lead ? { companyId: lead.companyId, ...(lead.personId ? { personId: lead.personId } : {}) } : e.companyId ? { companyId: e.companyId } : {}), kanal: e.kanal });
      if (sperren.length > 0) throw new HTTPException(400, { message: "Für diese Firma oder Person besteht eine Kontaktsperre. Es wird nichts versendet." });
    }
    return c.json(await store.reserviereVorgang(pool, a.tenantId, a.actorId, e), 200);
  },
);

kontaktstreckeRouter.openapi(
  createRoute({
    method: "get", path: "/kontaktstrecke/vorgaenge", tags: TAGS,
    summary: "Vorgaenge, die einen Menschen brauchen: offen mit ungewissem Ausgang oder gescheitert.",
    request: { query: z.object({ zustand: z.string().optional().openapi({ description: "Kommagetrennt; Standard freigegeben,fehler" }), limit: z.coerce.number().int().min(1).max(200).default(50) }) },
    responses: { 200: json(z.object({ items: z.array(VorgangShape) })) },
  }),
  async (c) => {
    const q = c.req.valid("query");
    const zustand = (q.zustand ?? "").split(",").map((x) => x.trim()).filter((x) => (VORGANG_ZUSTAENDE as readonly string[]).includes(x));
    return c.json({ items: await store.listeVorgaenge(getGatewayPool(), auth(c).tenantId, { zustand, limit: q.limit }) }, 200);
  },
);

kontaktstreckeRouter.openapi(
  createRoute({
    method: "patch", path: "/kontaktstrecke/vorgaenge/{id}", tags: TAGS, summary: "Stand eines Vorgangs festhalten.",
    request: { params: idParam, ...rumpf(z.object({ zustand: z.enum(VORGANG_ZUSTAENDE.filter((x) => x !== "freigegeben") as ["uebergeben", "bestaetigt", "fehler"]), beleg: z.string().trim().max(300).optional(), fehler: z.string().trim().max(600).optional() })) },
    responses: { 200: json(VorgangShape), ...fehler },
  }),
  async (c) => {
    const v = await store.aendereVorgang(getGatewayPool(), auth(c).tenantId, c.req.valid("param").id, c.req.valid("json"));
    if (!v) throw new HTTPException(404, { message: "Vorgang nicht gefunden." });
    return c.json(v, 200);
  },
);

// ---- Kennzahlen und Einsicht ----------------------------------------------

kontaktstreckeRouter.openapi(
  createRoute({
    method: "get", path: "/kontaktstrecke/kennzahlen", tags: TAGS,
    summary: "Kennzahlen je Mitglied: Leads nach Status, Aktivitaeten je Kanal, Antworten nach Klasse, Termine. Ohne Einsicht nur die eigenen.",
    request: { query: z.object({ von: datum.optional(), bis: datum.optional() }) },
    responses: {
      200: json(z.object({
        von: datum, bis: datum, alle: z.boolean(),
        mitglieder: z.array(z.object({ actorId: z.string(), name: z.string().nullable(), leads: z.record(z.string(), z.number()), aktivitaeten: z.record(z.string(), z.number()), antworten: z.record(z.string(), z.number()), termine: z.number() })),
        vorpruefungen: z.object({ monat: z.string(), anzahl: z.number().int(), limit: z.number().int() }).optional().openapi({ description: "Nur fuer Mitglieder mit Sicht auf alle: Vorpruefungen der Organisation im laufenden Monat (zaehlen nicht als aktive Firma)" }),
      })),
    },
  }),
  async (c) => {
    const a = auth(c);
    const q = c.req.valid("query");
    const pool = getGatewayPool();
    const bis = q.bis ?? heuteBerlin();
    const von = q.von ?? `${bis.slice(0, 8)}01`;
    const alle = await store.darfAlles(pool, a.tenantId, a.actorId);
    const k = await store.kennzahlen(pool, a.tenantId, { von, bis, ...(alle ? {} : { actorId: a.actorId }) });
    if (!alle) return c.json({ ...k, alle }, 200);
    const monat = store.vorpruefungMonat();
    return c.json({ ...k, alle, vorpruefungen: { monat, anzahl: await store.zaehleVorpruefungen(pool, a.tenantId, monat), limit: store.VORPRUEFUNG_MONATSLIMIT } }, 200);
  },
);

kontaktstreckeRouter.openapi(
  createRoute({ method: "get", path: "/kontaktstrecke/einsicht", tags: TAGS, summary: "Mitglieder mit Einsicht in die Strecken aller Mitglieder (neben den Admins).", responses: { 200: json(z.object({ items: z.array(z.object({ actorId: z.string(), name: z.string().nullable() })), ich: z.boolean() })) } }),
  async (c) => {
    const a = auth(c);
    const pool = getGatewayPool();
    return c.json({ items: await store.listeEinsicht(pool, a.tenantId), ich: await store.darfAlles(pool, a.tenantId, a.actorId) }, 200);
  },
);

kontaktstreckeRouter.openapi(
  createRoute({
    method: "put", path: "/kontaktstrecke/einsicht/{actorId}", tags: TAGS, summary: "Einsicht fuer ein Mitglied setzen oder entziehen (nur Admins).",
    request: { params: z.object({ actorId: z.string().min(1) }), ...rumpf(z.object({ einsicht: z.boolean() })) },
    responses: { 200: json(z.object({ ok: z.literal(true) })), ...fehler },
  }),
  async (c) => {
    const a = auth(c);
    const pool = getGatewayPool();
    if (!store.istAdmin(await store.rolleVon(pool, a.tenantId, a.actorId))) throw new HTTPException(403, { message: "Einsicht vergeben nur Admins der Organisation." });
    await store.setzeEinsicht(pool, a.tenantId, c.req.valid("param").actorId, a.actorId, c.req.valid("json").einsicht);
    return c.json({ ok: true as const }, 200);
  },
);
