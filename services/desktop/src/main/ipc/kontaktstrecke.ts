// IPC „Kontaktstrecke“ (docs/PLAN_KONTAKTSTRECKE.md KS1/KS2/KS10): duenne Huelle um den
// StreckenClient fuer die Seite „Strecken“, den Workflow-Editor und die Zeitachse der
// Firmenansicht. Stand, Verlauf und Sperren liegen im Gateway; hier wird nichts gerechnet.
//
// Jede Antwort ist `{ daten }` oder `{ error, status? }` mit lesbarem Text
// (StreckenAntwort): Ein abgelehnter Aufruf (z. B. Widerspruch aufheben ohne Admin-Rolle)
// soll in der Oberflaeche als Satz stehen, nicht als „Error invoking remote method“.
// Einrichten und Aendern von Strecken bleibt im Chat (agent/tools/kontaktstrecke.ts).
//
// Die Funktion haengt an der Organisations-Vorgabe „workflows“: abgeschaltet antwortet
// jeder Kanal mit einem Fehler (die Seite selbst ist dann ausgeblendet).
//
// Faellige Schritte laden und einen Schritt festhalten kann auch die Web-App (ueber den
// App-Kanal). Das Gemeinsame steht deshalb in app/strecken.ts: Pruefung der Eingaben,
// Fehlertexte und diese beiden Vorgaenge.

import { ipcMain, shell } from "electron";
import * as yup from "yup";
import type { GatewayClient } from "../agent/gateway-client";
import { datum, fehlerFuerOberflaeche, kennung, kurzname, ohneLeere, pruefe, streckenAntwort, streckenSchritte } from "../app/strecken";
import { DokumentAblage } from "../dokument/ablage";
import { StreckenClient } from "../kontaktstrecke/client";
import { streckeErklaeren } from "../kontaktstrecke/erklaeren";
import type { LeadWege } from "../kontaktstrecke/lead-wege";
import { featureEnabled } from "../org-policy";
import { LEAD_STATUS, SPERR_ARTEN, type KontaktLead, type KontaktSperre, type Kontaktstrecke, type LeadStatus } from "../../shared/kontaktstrecke-types";
import {
  type LeadKontaktwege,
  type StreckenAntwort,
  type StreckenEinsicht,
  type StreckenFaellig,
  type StreckenKennzahlenAntwort,
  type StreckenLeadMitVerlauf,
  type StreckenLeadZuFirma,
  type StreckenMeldeErgebnis,
  type StreckenZaehler,
} from "../../shared/kontaktstrecke-ansicht";

export interface KontaktstreckeIpcDeps {
  gatewayClient: GatewayClient;
  /** Gespeicherte Kontaktwege zu Leads. */
  leadWege: LeadWege;
  /** Nach Aenderungen an Sperren: Zwischenspeicher der Sperr-Abfrage der Werkzeuge leeren (falls angeschlossen). */
  sperrenGeaendert?: () => void;
}

const leadFilterSchema = yup.object({
  streckeId: kennung().optional(),
  status: yup.array().of(yup.string().oneOf([...LEAD_STATUS]).required()).max(LEAD_STATUS.length).optional(),
  mitglied: kennung().optional(),
  limit: yup.number().integer().min(1).max(500).optional(),
  offset: yup.number().integer().min(0).optional(),
});

const wegeSchema = yup
  .array()
  .of(yup.object({ id: kennung().required(), companyId: kennung().required(), personId: yup.string().trim().max(120).nullable().optional(), personName: yup.string().trim().max(240).nullable().optional() }).required())
  .max(200)
  .required();

const DOKUMENT_ID = /^dok-[0-9a-f]{10}$/;

const aenderungSchema = yup.object({
  art: yup.string().oneOf(["pausieren", "stoppen", "aufnehmen", "vorrat", "passt_nicht"]).required(),
  bis: datum().when("art", { is: "pausieren", then: (s) => s.required("Zum Pausieren ein Datum für die Wiedervorlage angeben."), otherwise: (s) => s.optional() }),
  grund: yup.string().trim().max(200).when("art", { is: "stoppen", then: (s) => s.min(1, "Bitte einen Grund angeben.").required("Bitte einen Grund angeben."), otherwise: (s) => s.optional() }),
});

const sperreSchema = yup
  .object({
    companyId: kennung().optional(),
    companyName: yup.string().trim().max(240).optional(),
    personId: kennung().optional(),
    personName: yup.string().trim().max(160).optional(),
    art: yup.string().oneOf([...SPERR_ARTEN]).required(),
    kanal: kurzname().optional(),
    bis: datum().optional(),
    grund: yup.string().trim().max(400).optional(),
  })
  .test("ziel", "Firma oder Person angeben.", (s) => Boolean(s.companyId || s.personId))
  .test("pause", "Eine Pause braucht ein Datum, bis wann sie gilt.", (s) => s.art !== "pause" || Boolean(s.bis));

const zeitraumSchema = yup.object({ von: datum().optional(), bis: datum().optional() });

// Fehler als Satz fuer die Oberflaeche: steht jetzt beim Gemeinsamen, bleibt von hier aus erreichbar.
export { fehlerFuerOberflaeche };

export function registerKontaktstreckeIpc(deps: KontaktstreckeIpcDeps): void {
  const client = new StreckenClient(deps.gatewayClient);
  const schritte = streckenSchritte(client, deps);

  /** Organisations-Vorgabe pruefen, ausfuehren, Fehler in Text wandeln. */
  const antwort = <T>(fn: () => Promise<T>): Promise<StreckenAntwort<T>> => streckenAntwort(() => featureEnabled("workflows"), fn);

  ipcMain.handle("kontaktstrecke:strecken", () => antwort<Kontaktstrecke[]>(() => client.strecken()));

  ipcMain.handle("kontaktstrecke:erklaeren", (_e, streckeId: unknown) =>
    antwort<{ text: string }>(async () => {
      const s = await client.strecke(pruefe(kennung().required(), streckeId));
      if (!s) throw new Error("Strecke nicht gefunden.");
      return { text: streckeErklaeren(s) };
    }),
  );

  ipcMain.handle("kontaktstrecke:leads", (_e, filter: unknown) =>
    antwort<{ items: KontaktLead[]; gesamt: number }>(() => {
      const f = pruefe(leadFilterSchema, filter ?? {});
      return client.leads({
        ...(f.streckeId ? { streckeId: f.streckeId } : {}),
        ...(f.status && f.status.length > 0 ? { status: f.status as LeadStatus[] } : {}),
        ...(f.mitglied ? { mitglied: f.mitglied } : {}),
        limit: f.limit ?? 100,
        ...(f.offset ? { offset: f.offset } : {}),
      });
    }),
  );

  // Zahl der Leads je Stand (fuer die Filter-Chips). Das Gateway zaehlt; je Stand eine
  // kleine Abfrage, hoechstens vier gleichzeitig.
  ipcMain.handle("kontaktstrecke:leadZaehler", (_e, filter: unknown) =>
    antwort<StreckenZaehler>(async () => {
      const f = pruefe(leadFilterSchema, filter ?? {});
      const basis = { ...(f.streckeId ? { streckeId: f.streckeId } : {}), ...(f.mitglied ? { mitglied: f.mitglied } : {}), limit: 1 };
      const zaehler: StreckenZaehler = {};
      for (let i = 0; i < LEAD_STATUS.length; i += 4) {
        await Promise.all(
          LEAD_STATUS.slice(i, i + 4).map(async (s) => {
            zaehler[s] = (await client.leads({ ...basis, status: [s] })).gesamt;
          }),
        );
      }
      return zaehler;
    }),
  );

  ipcMain.handle("kontaktstrecke:lead", (_e, leadId: unknown) => antwort<StreckenLeadMitVerlauf>(() => client.lead(pruefe(kennung().required(), leadId))));

  // Telefon, Mail und LinkedIn zu diesen Leads aus den gespeicherten Kontakten; die Liste laedt sie nach.
  ipcMain.handle("kontaktstrecke:leadWege", (_e, leads: unknown) => antwort<Record<string, LeadKontaktwege>>(() => deps.leadWege.fuer(pruefe(wegeSchema, leads))));

  ipcMain.handle("kontaktstrecke:leadZuFirma", (_e, companyId: unknown) => antwort<StreckenLeadZuFirma>(() => client.leadZuFirma(pruefe(kennung().required(), companyId))));

  // Was heute dran ist; fuer Zeilen, die auf den Menschen warten, mit dem Vorbereiteten
  // (Text zum Kopieren, Link, Dokument). Derselbe Vorgang wie in der Web-App.
  ipcMain.handle("kontaktstrecke:faellig", (_e, filter: unknown) => antwort<StreckenFaellig>(() => schritte.faellig(filter)));

  // Erzeugtes Dokument (z. B. ein vorbereiteter Brief) mit dem Programm des Systems oeffnen.
  // Angenommen wird nur die Kennung; der Pfad entsteht hier, nie in der Oberflaeche.
  ipcMain.handle("kontaktstrecke:dokumentOeffnen", (_e, dokumentId: unknown) =>
    antwort<{ ok: true }>(async () => {
      const id = typeof dokumentId === "string" ? dokumentId.trim() : "";
      const ablage = new DokumentAblage();
      if (!DOKUMENT_ID.test(id) || !ablage.meta(id)) throw new Error("Dieses Dokument liegt auf diesem Gerät nicht (mehr) vor.");
      const fehler = await shell.openPath(ablage.pfad(id));
      if (fehler) throw new Error("Das Dokument ließ sich nicht öffnen.");
      return { ok: true as const };
    }),
  );

  // Schritt festhalten: Bestaetigung aus der Oberflaeche, immer als Mitglied erfasst.
  ipcMain.handle("kontaktstrecke:melden", (_e, leadId: unknown, meldung: unknown) => antwort<StreckenMeldeErgebnis>(() => schritte.melden(leadId, meldung)));

  ipcMain.handle("kontaktstrecke:leadAendern", (_e, leadId: unknown, aenderung: unknown) =>
    antwort<KontaktLead>(() => {
      const id = pruefe(kennung().required(), leadId);
      const a = pruefe(aenderungSchema, ohneLeere((aenderung ?? {}) as Record<string, unknown>));
      switch (a.art) {
        case "pausieren":
          return client.leadAendern(id, { status: "pausiert", pausiertBis: a.bis! });
        case "stoppen":
          return client.leadAendern(id, { status: "gestoppt", pausiertBis: null, stoppGrund: a.grund! });
        case "vorrat":
          return client.leadAendern(id, { status: "bereit", pausiertBis: null, stoppGrund: null });
        case "passt_nicht":
          return client.leadAendern(id, { status: "ausgeschieden", pausiertBis: null, stoppGrund: a.grund || "Von Hand aussortiert" });
        default:
          // (Wieder) in die Strecke; das Gateway lehnt ab, solange eine Kontaktsperre besteht.
          return client.leadAendern(id, { status: "aktiv" });
      }
    }),
  );

  ipcMain.handle("kontaktstrecke:sperren", (_e, limit: unknown) => antwort<KontaktSperre[]>(() => client.sperren(pruefe(yup.number().integer().min(1).max(1000).required(), limit ?? 200))));

  ipcMain.handle("kontaktstrecke:sperreSetzen", (_e, eingabe: unknown) =>
    antwort<KontaktSperre>(async () => {
      const s = pruefe(sperreSchema, ohneLeere((eingabe ?? {}) as Record<string, unknown>));
      const r = await client.sperre({
        ...(s.companyId ? { companyId: s.companyId } : {}),
        ...(s.companyName ? { companyName: s.companyName } : {}),
        ...(s.personId ? { personId: s.personId } : {}),
        ...(s.personName ? { personName: s.personName } : {}),
        art: s.art as (typeof SPERR_ARTEN)[number],
        ...(s.kanal ? { kanal: s.kanal } : {}),
        ...(s.bis ? { bis: s.bis } : {}),
        ...(s.grund ? { grund: s.grund } : {}),
        quelle: "app",
      });
      deps.sperrenGeaendert?.();
      return r;
    }),
  );

  ipcMain.handle("kontaktstrecke:sperreAufheben", (_e, sperrId: unknown) =>
    antwort<{ ok: true }>(async () => {
      const r = await client.sperreAufheben(pruefe(kennung().required(), sperrId));
      deps.sperrenGeaendert?.();
      return r;
    }),
  );

  ipcMain.handle("kontaktstrecke:kennzahlen", (_e, zeitraum: unknown) =>
    antwort<StreckenKennzahlenAntwort>(() => {
      const z = pruefe(zeitraumSchema, ohneLeere((zeitraum ?? {}) as Record<string, unknown>));
      return client.kennzahlen({ ...(z.von ? { von: z.von } : {}), ...(z.bis ? { bis: z.bis } : {}) });
    }),
  );

  ipcMain.handle("kontaktstrecke:einsicht", () => antwort<StreckenEinsicht>(() => client.einsicht()));
}
