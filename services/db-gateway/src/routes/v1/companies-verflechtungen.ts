// Firmen-Verflechtungen (docs/PLAN_VERFLECHTUNGEN.md §5): Gesellschafter der
// neuesten Liste, Beteiligungen und das Netz (Breitensuche) aus master-data,
// fuer den Reiter "Verflechtungen" in den Firmendetails und die Chat-Tools.
// Nur mit Org-Feature `verflechtungen`.

import { OpenAPIHono, createRoute, z } from "@hono/zod-openapi";
import { requireScope } from "../../middleware/auth";
import { callUpstream } from "../../lib/upstream";
import { getGatewayPool } from "../../lib/producer-pools";
import { requireFeature } from "../../lib/policy-guard";
import { ErrorShape, CompanyIdParam } from "./schemas";
import { listeKonzernAngaben } from "../../lib/konzern-angaben";
import { antwortMitAnteilen } from "../../lib/gesellschafter-anteil";
import { antwortMitSeit, VERLAUF_SQL, type VerlaufZeile } from "../../lib/gesellschafter-seit";
import { getMasterDataPool } from "../../lib/discovery";
import { logger } from "../../lib/logger";
import { angestossenOffen, entscheiderAus, LAUF_FRISCH_MINUTEN, lueckenNachLaufStand, type EntscheiderErgebnis } from "../../lib/entscheider";
import { ladeFelder } from "../../lib/kontaktstrecke/felder-lader";

export const companiesVerflechtungenRouter = new OpenAPIHono();
companiesVerflechtungenRouter.use("*", requireScope("company:read"));
const tag = "companies";
const err = {
  401: { content: { "application/json": { schema: ErrorShape } }, description: "unauthenticated" },
  403: { content: { "application/json": { schema: ErrorShape } }, description: "feature disabled" },
  404: { content: { "application/json": { schema: ErrorShape } }, description: "not found" },
};

const shareholdersRoute = createRoute({
  method: "get",
  path: "/companies/{companyId}/shareholders",
  tags: [tag],
  summary: "Gesellschafter (neueste Liste), Stand der Pruefung und Beteiligungen der Firma",
  request: { params: CompanyIdParam },
  responses: { 200: { content: { "application/json": { schema: z.record(z.string(), z.unknown()) } }, description: "Gesellschafter" }, ...err },
});
companiesVerflechtungenRouter.openapi(shareholdersRoute, async (c) => {
  await requireFeature(getGatewayPool(), c.get("auth"), "verflechtungen");
  const { companyId } = c.req.valid("param");
  const u = await callUpstream<Record<string, unknown>>(c, "masterData", `/api/germany/v1/companies/${encodeURIComponent(companyId)}/shareholders`);
  // Quote ausrechnen, wenn die Liste nur Nennbetraege nennt (prozentGerechnet); dazu je Gesellschafter
  // der Beginn der Beteiligung aus allen gelesenen Listen (B34). Ohne Verlauf bleibt die Antwort nutzbar.
  let verlauf: VerlaufZeile[] = [];
  try {
    verlauf = (await getMasterDataPool().query<VerlaufZeile>(VERLAUF_SQL, [[companyId]])).rows;
  } catch (e) {
    logger.warn({ err: e instanceof Error ? e.message : String(e), companyId }, "verflechtungen: Verlauf der Gesellschafterlisten nicht lesbar");
  }
  return c.json(antwortMitSeit(antwortMitAnteilen(u), verlauf), 200);
});

const networkRoute = createRoute({
  method: "get",
  path: "/companies/{companyId}/network",
  tags: [tag],
  summary: "Netz um eine Firma: Beteiligungen in beide Richtungen, Geschaeftsfuehrer, Breitensuche bis tiefe",
  request: { params: CompanyIdParam, query: z.object({ tiefe: z.coerce.number().int().min(1).max(6).default(2), rollen: z.enum(["genau"]).optional() }) },
  responses: { 200: { content: { "application/json": { schema: z.record(z.string(), z.unknown()) } }, description: "Netz" }, ...err },
});
companiesVerflechtungenRouter.openapi(networkRoute, async (c) => {
  await requireFeature(getGatewayPool(), c.get("auth"), "verflechtungen");
  const { companyId } = c.req.valid("param");
  // rollen=genau: Prokura und Personen ohne bekannte Rolle als eigene Kantenarten (PROKURA, REGISTERPERSON).
  // Ohne die Angabe bleibt es fuer aeltere Clients bei GESCHAEFTSFUEHRUNG; die Web-App lehnte neue Arten ab.
  const { tiefe, rollen } = c.req.valid("query");
  const u = await callUpstream<Record<string, unknown>>(c, "masterData", `/api/germany/v1/companies/${encodeURIComponent(companyId)}/network`, { query: { tiefe, ...(rollen ? { rollen } : {}) } });
  return c.json(u, 200);
});

const personRoute = createRoute({
  method: "get",
  path: "/verflechtungen/personen/{id}",
  tags: [tag],
  summary: "Person aus Gesellschafterlisten und Geschaeftsfuehrung: Rollen und Beteiligungen (Personenseite)",
  request: { params: z.object({ id: z.string().min(3).max(60) }) },
  responses: { 200: { content: { "application/json": { schema: z.record(z.string(), z.unknown()) } }, description: "Person" }, ...err },
});
companiesVerflechtungenRouter.openapi(personRoute, async (c) => {
  await requireFeature(getGatewayPool(), c.get("auth"), "verflechtungen");
  const { id } = c.req.valid("param");
  const u = await callUpstream<Record<string, unknown>>(c, "masterData", `/api/germany/v1/persons/${encodeURIComponent(id)}`);
  return c.json(u, 200);
});

// Entscheider einer Firma (Umsetzungskatalog 2026-12-13, B11): Registerblatt, Gesellschafterliste
// (unmittelbar und ueber Holdings) und Kontakte je Person zusammengefuehrt, mit derselben Regel
// wie die Kontaktstrecke. Organisationsvorgaben (verflechtungen, kontakte) wirken im Lader: ist
// eine Funktion abgeschaltet, bleiben ihre Felder leer mit Grund. Ohne eigene Sperre, wie die
// Geschwister-Routen /shareholders und /contacts.
const entscheiderRoute = createRoute({
  method: "get",
  path: "/companies/{companyId}/entscheider",
  tags: [tag],
  summary: "Entscheider: Personen des Registerblatts mit Rolle, Beteiligung (unmittelbar, mittelbar) und zugeordnetem Kontakt",
  request: { params: CompanyIdParam },
  responses: { 200: { content: { "application/json": { schema: z.record(z.string(), z.unknown()) } }, description: "Entscheider" }, 401: err[401], 404: err[404] },
});
companiesVerflechtungenRouter.openapi(entscheiderRoute, async (c) => {
  const { companyId } = c.req.valid("param");
  const a = c.get("auth") as { actorId: string; tenantId: string };
  // rolleNachholen wirkt hier nur auf die Auskunft: Fehlt allen Personen die Rolle und laesst
  // sie sich neu holen, meldet der Stand das Registerblatt als offen (B16). Angestossen wird
  // nichts; das tut die Route darunter.
  const daten = (await ladeFelder([companyId], { bisStufe: 4, actorId: a.actorId, tenantId: a.tenantId, rolleNachholen: true })).get(companyId);
  if (!daten) return c.json({ error: "not_found", message: "Die Firma ist nicht bekannt." }, 404);
  return c.json((await mitLaufStand(entscheiderAus(daten), a.actorId)) as unknown as Record<string, unknown>, 200);
});

/** Anstoesse der Route je Nutzer und Firma: Sperre gegen Wiederholung und Zeichen fuer einen laufenden Abruf. */
const gedaechtnisNachholen: import("../../lib/gesellschafterliste-nachholung").Gedaechtnis = new Map();

/**
 * Gleicht die Luecken mit dem tatsaechlichen Stand der Registerlaeufe ab (B16): fuer die Firma
 * selbst und die Firmen der Kette je ein frischer offener Lauf oder keiner. Daran entscheidet
 * sich, ob nachgeholt wird und ob sich Warten lohnt. Dieselbe Abfrageform wie im Felder-Lader,
 * hoechstens ein paar Firmen; ein Fehler hier laesst das Ergebnis unveraendert.
 */
async function mitLaufStand(e: EntscheiderErgebnis, actorId: string): Promise<EntscheiderErgebnis> {
  const ids = [e.companyId, ...e.luecken.kette.map((k) => k.companyId).slice(0, 20)];
  try {
    const r = await getGatewayPool().query<{ companyId: string; offen: boolean | null; ende: Date | string | null }>(
      `SELECT "companyId",
              (MAX("updatedAt") FILTER (WHERE state IN ('pending', 'in_progress')) > NOW() - ($2::int * INTERVAL '1 minute')
               AND COALESCE(MAX("updatedAt") FILTER (WHERE state IN ('pending', 'in_progress')) >= MAX("updatedAt") FILTER (WHERE state IN ('completed', 'skipped', 'failed')), TRUE)) AS offen,
              MAX("updatedAt") FILTER (WHERE state IN ('completed', 'skipped', 'failed')) AS ende
         FROM "EntityProgress"
        WHERE "companyId" = ANY($1::text[]) AND producer = 'structured-content'
        GROUP BY "companyId"`,
      [ids, LAUF_FRISCH_MINUTEN],
    );
    const ende = new Map(r.rows.map((z) => [z.companyId, z.ende === null ? null : new Date(z.ende).getTime()]));
    // Was dieser Nutzer eben angestossen hat, gilt als laufender Abruf, bis ein Lauf danach endet
    // (lib/entscheider.ts, angestossenOffen). Das Gedaechtnis lebt im Prozess: Nach einem
    // Neustart zaehlt wieder nur der sichtbare Stand der Laeufe.
    const angestossen = angestossenOffen({
      ids,
      angestossenAm: (id) => gedaechtnisNachholen.get(`${actorId}|${id}`)?.am,
      endeAm: (id) => ende.get(id) ?? null,
      jetzt: Date.now(),
    });
    return { ...e, luecken: lueckenNachLaufStand(e, new Set(r.rows.filter((z) => z.offen === true).map((z) => z.companyId)), angestossen) };
  } catch {
    return e;
  }
}

// Umsetzungskatalog 2026-12-13 (B16): Was fuer das Urteil "geschaeftsfuehrender Gesellschafter"
// fehlt, gezielt nachholen: Registerblatt oder Rollen, die Gesellschafterliste der Firma, die
// Listen der Firmen in der Beteiligungskette. Regeln und Bremsen in lib/entscheider-nachholen.ts.
// Die Antwort nennt, was angestossen und was ausgelassen wurde, dazu den Stand danach.
// Stoesst Registerlaeufe an, braucht also dasselbe Recht wie ein Import.
companiesVerflechtungenRouter.use("/companies/:companyId/entscheider/nachholen", requireScope("import:write"));
const entscheiderNachholenRoute = createRoute({
  method: "post",
  path: "/companies/{companyId}/entscheider/nachholen",
  tags: [tag],
  summary: "Entscheider: fehlendes Registerblatt, Rollen und Gesellschafterlisten (auch der Holdings) nachholen",
  request: { params: CompanyIdParam },
  responses: { 200: { content: { "application/json": { schema: z.record(z.string(), z.unknown()) } }, description: "Angestossen und ausgelassen, Stand danach" }, 401: err[401], 404: err[404] },
});
companiesVerflechtungenRouter.openapi(entscheiderNachholenRoute, async (c) => {
  const { companyId } = c.req.valid("param");
  const a = c.get("auth") as { actorId: string; tenantId: string };
  const lade = async () => (await ladeFelder([companyId], { bisStufe: 4, actorId: a.actorId, tenantId: a.tenantId, rolleNachholen: true })).get(companyId);
  const vorher = await lade();
  if (!vorher) return c.json({ error: "not_found", message: "Die Firma ist nicht bekannt." }, 404);
  const { entscheiderNachholen, ausgelassenText } = await import("../../lib/entscheider-nachholen");
  const { bestandDesNutzers, offeneListenAusMasterData } = await import("../../lib/gesellschafterliste-nachholung");
  const { registerKurzabrufAnstossen } = await import("../../lib/kontaktstrecke/register-kurzabruf");
  const { masterData } = await import("../../lib/register-jobs");
  const pool = getGatewayPool();
  const r = await entscheiderNachholen(a, companyId, (await mitLaufStand(entscheiderAus(vorher), a.actorId)).luecken, {
    bestand: async () =>
      new Set(await bestandDesNutzers(pool, a.actorId, async (userIds) => (await masterData<{ rows?: Array<{ userId: string; companyId: string }> }>("POST", "/internal/transactions/companies-by-users", { userIds })).rows ?? [])),
    offeneListen: (ids) => offeneListenAusMasterData(ids, true),
    anstossen: (e) => registerKurzabrufAnstossen(e),
    gedaechtnis: gedaechtnisNachholen,
  });
  // Nach einem Anstoss neu lesen: Der Stand zeigt dann den laufenden Abruf.
  const danach = r.angestossen.length > 0 ? ((await lade()) ?? vorher) : vorher;
  return c.json(
    {
      angestossen: r.angestossen,
      ausgelassen: r.ausgelassen.map((x) => ({ ...x, hinweis: ausgelassenText(x.grund) })),
      ergebnis: await mitLaufStand(entscheiderAus(danach), a.actorId),
    } as unknown as Record<string, unknown>,
    200,
  );
});

// K4 (docs/PLAN_KONZERNABSCHLUSS.md): Toechter und Konzernmutter laut
// juengstem Konzernabschluss (geschaeftsfuehrung bleibt leer: darueber
// entscheidet allein das Handelsregister, PM-2027-0135). Oeffentliche
// Bundesanzeiger-Daten, daher ohne Org-Feature (nur company:read).
const konzernRoute = createRoute({
  method: "get",
  path: "/companies/{companyId}/konzern-angaben",
  tags: [tag],
  summary: "Tochtergesellschaften und Konzernmutter laut juengstem Konzernabschluss",
  request: { params: CompanyIdParam },
  responses: { 200: { content: { "application/json": { schema: z.record(z.string(), z.unknown()) } }, description: "Konzernangaben (quelle null = keine)" }, 401: err[401] },
});
companiesVerflechtungenRouter.openapi(konzernRoute, async (c) => {
  const { companyId } = c.req.valid("param");
  return c.json(await listeKonzernAngaben(companyId), 200);
});
