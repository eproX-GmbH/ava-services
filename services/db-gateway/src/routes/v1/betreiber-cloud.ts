// Betreiber: Kunden-Instanzen von Hand anlegen, stoppen, starten, ruhen lassen, löschen
// (docs/PLAN_CLOUD_SELBSTBEDIENUNG.md Z1). Nur Betreiber (sonst 404). Ab Z2/Z3 steuern
// Abgleicher und Abrechnung dieselben Abläufe; diese Routen bleiben als Werkzeug.

import { OpenAPIHono, createRoute, z } from "@hono/zod-openapi";
import { HTTPException } from "hono/http-exception";
import { getGatewayPool } from "../../lib/producer-pools";
import { logger } from "../../lib/logger";
import { istBetreiber } from "../../middleware/auth";
import { flyKundenEingerichtet } from "../../lib/cloud/fly-maschinen";
import { pgRepo } from "../../lib/cloud/instanzen";
import { cloudAbgleich, cloudBetrieb, cloudNutzungMelden, letzterAbgleich } from "../../lib/cloud/betrieb";
import { pgRollouts, updatesLaufend } from "../../lib/cloud/rollout";
import { ErrorShape } from "./schemas";

export const betreiberCloudRouter = new OpenAPIHono();

const Antwort = z.object({}).passthrough();
const fehler404 = { 404: { content: { "application/json": { schema: ErrorShape } }, description: "kein Betreiber / nicht gefunden" } };

function nurBetreiber(c: { get: (k: "auth") => unknown }) {
  if (!istBetreiber(c.get("auth") as Parameters<typeof istBetreiber>[0])) throw new HTTPException(404, { message: "not_found" });
  if (!flyKundenEingerichtet()) throw new HTTPException(503, { message: "Cloud-Betrieb nicht eingerichtet (FLY_KUNDEN_TOKEN fehlt)." });
}

const meldung = (err: unknown) => (err instanceof Error ? err.message : String(err));

betreiberCloudRouter.openapi(
  createRoute({
    method: "get",
    path: "/betreiber/cloud/instanzen",
    tags: ["betreiber"],
    summary: "Betreiber: alle Kunden-Instanzen (Datensatz; mit live=1 zusätzlich Fly-Zustand)",
    request: { query: z.object({ live: z.enum(["0", "1"]).default("0") }) },
    responses: { 200: { content: { "application/json": { schema: Antwort } }, description: "Liste" }, ...fehler404 },
  }),
  async (c) => {
    nurBetreiber(c);
    const b = cloudBetrieb();
    const liste = await pgRepo(getGatewayPool()).liste();
    const instanzen = c.req.valid("query").live === "1"
      ? await Promise.all(liste.map((i) => b.stand(i.id).catch(() => ({ ...i, fly: null }))))
      : liste;
    return c.json({ instanzen, letzterAbgleich: letzterAbgleich() }, 200);
  },
);

betreiberCloudRouter.openapi(
  createRoute({
    method: "post",
    path: "/betreiber/cloud/abgleich",
    tags: ["betreiber"],
    summary: "Betreiber: Abgleich sofort ausführen (alle oder eine Instanz)",
    request: { body: { content: { "application/json": { schema: z.object({ instanzId: z.string().min(1).max(80).optional() }) } } } },
    responses: { 200: { content: { "application/json": { schema: Antwort } }, description: "Bericht" }, ...fehler404 },
  }),
  async (c) => {
    nurBetreiber(c);
    return c.json({ bericht: await cloudAbgleich(c.req.valid("json").instanzId) }, 200);
  },
);

betreiberCloudRouter.openapi(
  createRoute({
    method: "post",
    path: "/betreiber/cloud/instanzen",
    tags: ["betreiber"],
    summary: "Betreiber: Instanz für ein Mitglied anlegen (läuft im Hintergrund weiter)",
    request: {
      body: { content: { "application/json": { schema: z.object({
        actorId: z.string().min(1).max(80),
        tenantId: z.string().min(1).max(80).optional(),
        groesse: z.enum(["standard", "gross"]).default("standard"),
        betriebsart: z.enum(["dauer", "bedarf"]).default("dauer"),
      }) } } },
    },
    responses: {
      202: { content: { "application/json": { schema: Antwort } }, description: "angelegt bzw. vorhanden" },
      409: { content: { "application/json": { schema: ErrorShape } }, description: "kein eindeutiges Mitglied" },
      ...fehler404,
    },
  }),
  async (c) => {
    nurBetreiber(c);
    const { actorId, groesse, betriebsart } = c.req.valid("json");
    let { tenantId } = c.req.valid("json");
    if (!tenantId) {
      const r = await getGatewayPool().query<{ tenantId: string }>(`SELECT "tenantId" FROM "TenantMember" WHERE "actorId" = $1 AND status = 'aktiv'`, [actorId]);
      if (r.rows.length !== 1) throw new HTTPException(409, { message: `Mitglied in ${r.rows.length} Organisationen; tenantId angeben.` });
      tenantId = r.rows[0]!.tenantId;
    }
    const b = cloudBetrieb();
    const z0 = await b.anlegen({ tenantId, actorId, groesse, betriebsart, quelle: "betreiber" });
    if (z0.zustand === "wird_angelegt" && !b.beschaeftigt(z0.id)) {
      void b.fortsetzen(z0.id, "betreiber").catch((err) => logger.warn({ id: z0.id, err: meldung(err) }, "[cloud] Anlegen abgebrochen"));
    }
    return c.json({ instanz: z0 }, 202);
  },
);

betreiberCloudRouter.openapi(
  createRoute({
    method: "get",
    path: "/betreiber/cloud/instanzen/{id}",
    tags: ["betreiber"],
    summary: "Betreiber: eine Instanz mit Fly-Zustand und letzten Ereignissen",
    request: { params: z.object({ id: z.string().min(1).max(80) }) },
    responses: { 200: { content: { "application/json": { schema: Antwort } }, description: "Instanz" }, ...fehler404 },
  }),
  async (c) => {
    nurBetreiber(c);
    const { id } = c.req.valid("param");
    try {
      const stand = await cloudBetrieb().stand(id);
      const ereignisse = await pgRepo(getGatewayPool()).ereignisse(id, 30);
      return c.json({ instanz: stand, ereignisse }, 200);
    } catch (err) {
      throw new HTTPException(404, { message: meldung(err) });
    }
  },
);

betreiberCloudRouter.openapi(
  createRoute({
    method: "post",
    path: "/betreiber/cloud/instanzen/{id}/aktion",
    tags: ["betreiber"],
    summary: "Betreiber: fortsetzen | stoppen | starten | ruhen | dauerbetrieb | bedarfsbetrieb | loeschen (loeschen braucht bestaetigen=true)",
    request: {
      params: z.object({ id: z.string().min(1).max(80) }),
      body: { content: { "application/json": { schema: z.object({
        aktion: z.enum(["fortsetzen", "stoppen", "starten", "ruhen", "dauerbetrieb", "bedarfsbetrieb", "loeschen"]),
        bestaetigen: z.boolean().optional(),
      }) } } },
    },
    responses: {
      200: { content: { "application/json": { schema: Antwort } }, description: "neuer Stand" },
      409: { content: { "application/json": { schema: ErrorShape } }, description: "nicht möglich" },
      ...fehler404,
    },
  }),
  async (c) => {
    nurBetreiber(c);
    const { id } = c.req.valid("param");
    const { aktion, bestaetigen } = c.req.valid("json");
    const b = cloudBetrieb();
    try {
      let instanz;
      if (aktion === "fortsetzen") instanz = await b.fortsetzen(id, "betreiber");
      else if (aktion === "stoppen") instanz = await b.stoppen(id, "betreiber", "betreiber", { absicht: true });
      else if (aktion === "starten") {
        instanz = await b.starten(id, "betreiber", { absicht: true });
        void cloudNutzungMelden(instanz.actorId);
      } else if (aktion === "dauerbetrieb") instanz = await b.betriebsartSetzen(id, "dauer", "betreiber");
      else if (aktion === "bedarfsbetrieb") instanz = await b.betriebsartSetzen(id, "bedarf", "betreiber");
      else if (aktion === "ruhen") instanz = await b.ruhen(id, "betreiber");
      else {
        if (bestaetigen !== true) throw new Error("Löschen braucht bestaetigen=true.");
        instanz = await b.loeschen(id, "betreiber");
      }
      logger.info({ id, aktion }, "[cloud] Betreiber-Aktion");
      return c.json({ instanz }, 200);
    } catch (err) {
      throw new HTTPException(409, { message: meldung(err) });
    }
  },
);

// ---- Z7: Updates in Wellen ------------------------------------------------------------

betreiberCloudRouter.openapi(
  createRoute({
    method: "get",
    path: "/betreiber/cloud/rollout",
    tags: ["betreiber"],
    summary: "Betreiber: Update-Wellen je Server-Version (Phase, Erfolge, Fehler, Hinweis)",
    responses: { 200: { content: { "application/json": { schema: Antwort } }, description: "Liste" }, ...fehler404 },
  }),
  async (c) => {
    nurBetreiber(c);
    return c.json({ rollouts: await pgRollouts(getGatewayPool()).liste(), laufend: updatesLaufend() }, 200);
  },
);

betreiberCloudRouter.openapi(
  createRoute({
    method: "post",
    path: "/betreiber/cloud/rollout",
    tags: ["betreiber"],
    summary: "Betreiber: Hinweis für Mail M6 setzen, Welle anhalten, fortsetzen oder Phase setzen",
    request: {
      body: { content: { "application/json": { schema: z.object({
        version: z.string().regex(/^\d+\.\d+\.\d+$/),
        aktion: z.enum(["hinweis", "anhalten", "fortsetzen", "phase"]),
        hinweis: z.string().max(600).nullable().optional(),
        phase: z.enum(["betreiber", "welle", "alle", "fertig"]).optional(),
      }) } } },
    },
    responses: { 200: { content: { "application/json": { schema: Antwort } }, description: "Stand" }, ...fehler404 },
  }),
  async (c) => {
    nurBetreiber(c);
    const { version, aktion, hinweis, phase } = c.req.valid("json");
    const repo = pgRollouts(getGatewayPool());
    await repo.anlegen(version);
    if (aktion === "hinweis") await repo.hinweis(version, hinweis?.trim() || null);
    else if (aktion === "anhalten") await repo.phase(version, "angehalten", "vom Betreiber angehalten");
    else if (aktion === "fortsetzen") {
      // Zähler zurück, sonst hält die Fehlerquote die Welle sofort wieder an. Gescheiterte
      // Instanzen bleiben markiert (updateFehler) und werden nicht erneut versucht.
      await getGatewayPool().query(`UPDATE "CloudRollout" SET erfolge = 0, fehler = 0 WHERE version = $1`, [version]);
      await repo.phase(version, phase ?? "welle", null);
    }
    else await repo.phase(version, phase ?? "alle", null);
    logger.info({ version, aktion, phase }, "[cloud-update] Betreiber-Aktion");
    return c.json({ rollout: await repo.holen(version) }, 200);
  },
);
