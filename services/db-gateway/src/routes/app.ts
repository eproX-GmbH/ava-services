// App-Kanal (docs/PLAN_APP_PWA.md §3.2): die AVA-App (app.ava.bi) spricht über
// diese Routen mit der laufenden AVA des Nutzers.
//
//   GET  /v1/app/strom          Server-Sent Events: Frames der AVA (Last-Event-ID)
//   POST /v1/app/anfrage/{art}  Anfrage an die AVA (Chat senden, Gespräche, Rückfragen …)
//
// Die AVA wählt der Gateway wie bei MCP (Server vor Desktop), überschreibbar mit
// ?instanz=<id>. Ohne verbundene AVA: 409 ava_offline.

import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { authMiddleware } from "../middleware/auth";
import { AppStrom } from "../lib/app-strom";
import { kopfRelais } from "../lib/kopf-relais";
import { logger } from "../lib/logger";
import { getGatewayPool } from "../lib/producer-pools";
import { vermerkeNutzung } from "../lib/nutzer-aktivitaet";
import { cloudAufwachenAbwarten, cloudNutzungMelden } from "../lib/cloud/betrieb";

/** Erlaubte Anfragen und ihre Frist. */
const ARTEN: Record<string, number> = {
  stand: 10_000,
  senden: 20_000,
  abbrechen: 10_000,
  warteschlange_entfernen: 10_000,
  antwort: 10_000,
  offene_fragen: 10_000,
  gespraeche: 15_000,
  gespraech: 30_000,
  gespraech_loeschen: 15_000,
  bild: 30_000,
  mail_eml: 30_000,
  mail_postfach: 45_000,
  mail_stand: 10_000,
  einstellungen: 10_000,
  anhang_teil: 30_000,
  anhang_fertig: 90_000,
  transkribieren: 120_000,
  sprache_stand: 10_000,
  sprache_einschalten: 10_000,
  sprache_sitzung: 30_000,
  sprache_live: 30_000,
  sprache_auftrag: 20_000,
  sprache_rueckfrage: 10_000,
  sprache_abbrechen: 10_000,
  sprache_verbrauch: 10_000,
  meldungen: 15_000,
  meldung_status: 10_000,
  // Heute-Liste (docs/PLAN_DASHBOARD.md, H7)
  heute: 15_000,
  heute_rueckmeldung: 10_000,
  heute_anrufe_spaeter: 10_000,
  heute_zuruecknehmen: 10_000,
  heute_ansicht: 10_000,
  // Kontaktstrecke: wartende Schritte sehen und bestaetigen (docs/PLAN_KONTAKTSTRECKE.md)
  strecken_faellig: 30_000,
  strecken_melden: 15_000,
  strecken_auslassen: 15_000,
  push_schluessel: 10_000,
  push_abo: 10_000,
  push_test: 20_000,
};

const AUFWACHEN_FRIST_MS = 50_000;

/**
 * Abo an die AVAs des Nutzers melden. An ALLE verbundenen Instanzen, nicht nur
 * die Standard-AVA: die App kann jede davon wählen (?instanz=), und jede muss
 * dann ihre Frames schicken.
 */
function aboMelden(actorId: string, an: boolean, nurInstanz?: string): void {
  const ziele = nurInstanz ? [nurInstanz] : kopfRelais.instanzen(actorId).filter((i) => i.verbunden).map((i) => i.id);
  for (const instanzId of ziele) void kopfRelais.appAnfrage(actorId, "abo", { an }, { instanzId, timeoutMs: 5_000 });
}
export const appStrom = new AppStrom((actorId, an) => aboMelden(actorId, an));
// Verbindet sich eine AVA (neu), während eine App lauscht, bekommt sie das Abo
// sofort und nicht erst im nächsten Minutentakt: sonst fehlen die Frames eines
// kurz nach dem Neuverbinden gestarteten Durchlaufs (kein done, Chat „lädt“ ewig).
kopfRelais.onInstanzVerbunden((actorId, instanzId) => {
  if (appStrom.lauscht(actorId)) aboMelden(actorId, true, instanzId);
});
kopfRelais.onAppFrame((actorId, instanzId, frame) => appStrom.veroeffentlichen(actorId, { instanz: instanzId, ...(frame as Record<string, unknown>) }));

export const appRouter = new Hono();
appRouter.use("/v1/app/*", authMiddleware);

appRouter.get("/v1/app/strom", (c) => {
  const auth = c.get("auth");
  const letzte = Number(c.req.header("last-event-id") ?? c.req.query("seit") ?? NaN);
  return streamSSE(c, async (stream) => {
    const warte: Array<{ id: number; daten: string }> = [];
    let wecken: (() => void) | null = null;
    const ab = appStrom.abonnieren(auth.actorId, Number.isFinite(letzte) ? letzte : null, (e) => {
      warte.push({ id: e.id, daten: e.daten });
      wecken?.();
    });
    let offen = true;
    stream.onAbort(() => {
      offen = false;
      wecken?.();
    });
    // Erster Stand, damit die App sofort weiß, ob eine AVA da ist.
    await stream.writeSSE({ event: "stand", data: JSON.stringify({ verbunden: kopfRelais.instanzen(auth.actorId).some((i) => i.verbunden) }) });
    const ping = setInterval(() => {
      void stream.writeSSE({ event: "ping", data: "" }).catch(() => undefined);
    }, 20_000);
    try {
      while (offen) {
        while (warte.length) {
          const e = warte.shift()!;
          await stream.writeSSE({ id: String(e.id), event: "frame", data: e.daten });
        }
        await new Promise<void>((r) => {
          wecken = r;
          setTimeout(r, 25_000);
        });
        wecken = null;
      }
    } finally {
      clearInterval(ping);
      ab();
    }
  });
});

appRouter.post("/v1/app/anfrage/:art", async (c) => {
  const auth = c.get("auth");
  const art = c.req.param("art");
  const frist = ARTEN[art];
  if (!frist) return c.json({ code: "unbekannt", message: `Unbekannte Anfrage: ${art}` }, 404);
  let daten: Record<string, unknown> = {};
  try {
    const roh = await c.req.json();
    if (roh && typeof roh === "object") daten = roh as Record<string, unknown>;
  } catch {
    /* leerer Body */
  }
  // Konsole „Aktive Nutzer“: eine Chat-Nachricht aus der App ist Nutzung (Abrufe wie stand/gespraeche nicht).
  if (art === "senden" || art === "bild") vermerkeNutzung(getGatewayPool(), { actorId: auth.actorId, tenantId: auth.tenantId ?? null, art: "Chat (App)" });
  void cloudNutzungMelden(auth.actorId);
  const fragen = () => kopfRelais.appAnfrage(auth.actorId, art, daten, { instanzId: c.req.query("instanz") ?? null, timeoutMs: frist });
  let r = await fragen();
  if (!r) {
    const stand = await cloudAufwachenAbwarten(auth.actorId, AUFWACHEN_FRIST_MS);
    if (stand === "wach") r = await fragen();
    else if (stand === "wacht_auf") return c.json({ code: "ava_startet", message: "Deine AVA wacht gerade auf. Das dauert etwa eine Minute, versuch es gleich noch einmal." }, 409);
  }
  if (!r) return c.json({ code: "ava_offline", message: "Deine AVA ist gerade nicht verbunden (Desktop-App oder Server läuft nicht)." }, 409);
  let inhalt: unknown;
  try {
    inhalt = JSON.parse(r.text);
  } catch {
    inhalt = { message: r.text };
  }
  if (r.isError) {
    const code = (inhalt as { code?: string })?.code ?? "fehler";
    const status = code === "zeitueberschreitung" ? 504 : code === "beschaeftigt" ? 429 : code === "nicht_verfuegbar" ? 501 : 400;
    logger.info({ actorId: auth.actorId, art, code }, "[app] Anfrage abgelehnt");
    return c.json({ ...(inhalt as object), instanz: r.instanz }, status);
  }
  return c.json({ ergebnis: inhalt, instanz: r.instanz });
});
