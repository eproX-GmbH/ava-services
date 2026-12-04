// v0.1.417 — Gegenrichtung: Nachrichten AUS dem Telegram-Chat lesen und
// von AVA beantworten lassen.
//
// Spiegelt bewusst den Mail-Weg (mail/agent-bridge.ts):
// `orchestrator.startAutonomousConversation(...)` — also derselbe
// autonome Modus, den die Mail-Triage nutzt.
//
// SICHERHEIT — bewusste Entscheidungen:
//
//  * NUR der verknüpfte Chat wird akzeptiert. Jeder, der den Bot-Namen
//    kennt, kann ihm schreiben; alles außerhalb der konfigurierten
//    chatId wird verworfen und protokolliert.
//  * Eingehender Text ist NICHT vertrauenswürdig (Prompt-Injection).
//    Schutz ist der autonome Modus selbst: `askChoice` wirft dort
//    (ui-bridge.ts), d. h. alle Tools mit Bestätigungs-Dialog — allen
//    voran destruktive CRM-Operationen — können aus Telegram heraus
//    NICHT ausgeführt werden. Es fällt geschlossen aus.
//  * Standardmäßig AUS (`inboundEnabled`), muss aktiv eingeschaltet werden.
//  * Durchsatzbremse gegen Schleifen/Flut.
//
// Kein Webhook: Ein Desktop-Rechner hat keine öffentliche Adresse.
// Deshalb Long-Polling über getUpdates.

import type { AgentOrchestrator } from "../agent/orchestrator";
import { claimsWriteAction, isWriteTool } from "../agent/write-claim";
import type { RemoteAskHandler } from "../agent/ui-bridge";
import type {
  AgentChoiceOption,
  AgentStreamFrame,
} from "../../shared/types";
import {
  downloadFile,
  escapeHtml,
  getUpdates,
  redactToken,
  sendMessage,
  sendVoice,
} from "./client";
import { markdownZuText } from "./text";
import { antwortSteuerungErmitteln, sprachantwortErzeugen, type AntwortModus } from "./sprachantwort";
import type { LlmProviderManager } from "../agent/providers/manager";
import { decodeToWav16k, pcmNachOggOpus } from "./audio";
import type { TelegramStore } from "./store";
import type { AgentMessageImage } from "../../shared/types";

/** Long-Poll-Fenster; bleibt unter dem 20-s-Request-Timeout des Clients. */
const LONG_POLL_SECONDS = 15;
/** Pause nach einem Fehler, damit wir die API nicht hämmern. */
const ERROR_BACKOFF_MS = 30_000;
/**
 * v0.1.419 — Mindestabstand zwischen zwei verarbeiteten Nachrichten.
 * Ersetzt die alte harte Obergrenze (30/Stunde): Ein RÜCKSTAU nach einer
 * Offline-Phase ist kein Missbrauch — er darf nicht abgewiesen, sondern nur
 * entzerrt werden. Sonst gingen genau die Anweisungen verloren, die
 * unterwegs diktiert wurden.
 */
const MIN_GAP_MS = 1_500;
/** So lange warten wir höchstens darauf, dass der Agent frei wird. */
const WAIT_FOR_AGENT_MS = 5 * 60_000;
/**
 * v0.1.420 — Kommen ZUERST Bilder, warten wir auf die Erklärung dazu.
 * Bewusst großzügig: In der Praxis schickt man erst die Fotos und spricht
 * danach eine längere Sprachnachricht ein — 5–10 Sekunden wären dafür viel
 * zu knapp. Kommt in dieser Zeit nichts, werden die Bilder allein verarbeitet.
 */
const MEDIA_WAIT_MS = 5 * 60_000;
/** Nach so langer Funkstille beginnt ein neuer Gesprächsfaden. */
const CONVERSATION_IDLE_MS = 6 * 60 * 60_000;
/** Ab so vielen Nachrichten im Faden wird neu begonnen (Kontextgrenze). */
const MAX_THREAD_MESSAGES = 60;
/** So lange warten wir höchstens auf die Antwort des Agenten. */
const REPLY_TIMEOUT_MS = 5 * 60_000;
/**
 * v0.1.459 — T6: Rückfragen aufs Handy. So lange darf eine Antwort auf
 * eine askChoice/askText-Rückfrage ausbleiben, bevor die Aktion
 * abgebrochen wird (fail-closed wie bisher).
 */
const ASK_TIMEOUT_MS = 3 * 60_000;
/** Poll-Fenster WÄHREND einer offenen Rückfrage (kurz, damit Timeout
 *  und Abort zeitnah greifen). */
const ASK_POLL_SECONDS = 10;

// v0.1.465 — Write-Claim-Logik nach agent/write-claim.ts umgezogen:
// der Orchestrator nutzt sie jetzt als Post-Turn-Audit für ALLE
// autonomen Kanäle (M3); dieser Guard hier bleibt der einzige, der
// die Antwort auch noch KORRIGIEREN kann (sie ist noch nicht raus).

export interface TelegramInboundDeps {
  store: TelegramStore;
  orchestrator: AgentOrchestrator;
  /** v0.1.419 — lokale Transkription von Sprachnachrichten (Whisper). */
  transcribe?: (wav: Uint8Array) => Promise<{ text: string }>;
  onAudit?: (entry: {
    severity: "info" | "warning" | "error";
    summary: string;
    metadata: Record<string, unknown>;
  }) => void;
  /** W4 — Workflow-Freigaben per Telegram (lazy). */
  getWorkflows?: () => import("../workflows").WorkflowService | null;
  /** Sprachantwort (docs/PLAN_TELEGRAM_SPRACHANTWORT.md): OpenAI-Zugang fuer
   *  die Stimme; null = kein Schluessel → Text mit Hinweis. */
  openaiZugang?: () => Promise<{ apiKey: string; baseURL: string } | null>;
  /** Laeuft OpenAI ueber Azure? Dann gibt es keine Stimme (Realtime nur direkt bei OpenAI). */
  openaiUeberAzure?: () => boolean;
  /** Verbrauch der Stimme ans Gateway melden (nur Organisationsschluessel). */
  sprachVerbrauch?: (v: { model: string; latencyMs: number; usage: Record<string, number> }) => void | Promise<void>;
  /** Gehashte Nutzerkennung fuer OpenAIs Missbrauchsschutz. */
  sicherheitsKennung?: () => string | null;
  /** Modell des Nutzers fuer das Urteil "Text oder Sprache?" bei freien Formulierungen. */
  providers?: LlmProviderManager;
}

export class TelegramInbound {
  private readonly store: TelegramStore;
  private readonly orchestrator: AgentOrchestrator;
  private readonly onAudit?: TelegramInboundDeps["onAudit"];
  private readonly transcribe?: TelegramInboundDeps["transcribe"];
  private readonly openaiZugang?: TelegramInboundDeps["openaiZugang"];
  private readonly openaiUeberAzure?: TelegramInboundDeps["openaiUeberAzure"];
  private readonly sprachVerbrauch?: TelegramInboundDeps["sprachVerbrauch"];
  private readonly sicherheitsKennung?: TelegramInboundDeps["sicherheitsKennung"];
  private readonly providers?: LlmProviderManager;
  /** Modus fuer die Antwort auf die gerade laufende Nachricht. */
  private antwortModus: AntwortModus = "text";
  private readonly getWorkflows?: TelegramInboundDeps["getWorkflows"];

  private running = false;
  /** 409 von Telegram: Ein anderer Abholer (andere AVA-Instanz mit demselben Bot, Webhook) holt die Nachrichten (§13.2). */
  private konfliktSeit: number | null = null;
  private loopHandle: Promise<void> | null = null;
  private lastHandledAt = 0;
  /** v0.1.420 — laufender Gesprächsfaden (wie ein normaler AVA-Chat). */
  private conversationId: string | null = null;
  private lastActivityAt = 0;
  private threadMessages = 0;
  /** Gepufferte Bilder, die auf eine Erklärung warten. */
  private pendingImages: AgentMessageImage[] = [];
  private pendingCaptions: string[] = [];
  private mediaTimer: NodeJS.Timeout | null = null;

  constructor(deps: TelegramInboundDeps) {
    this.store = deps.store;
    this.orchestrator = deps.orchestrator;
    this.onAudit = deps.onAudit;
    this.transcribe = deps.transcribe;
    this.openaiZugang = deps.openaiZugang;
    this.openaiUeberAzure = deps.openaiUeberAzure;
    this.sprachVerbrauch = deps.sprachVerbrauch;
    this.sicherheitsKennung = deps.sicherheitsKennung;
    this.providers = deps.providers;
    this.getWorkflows = deps.getWorkflows;
  }

  /**
   * 2026-11-11: Abgemeldet (auch: Zugang vom AVA-Team gesperrt) nimmt AVA keine
   * Telegram-Nachrichten an. Vorher lief das Long-Polling weiter und AVA antwortete
   * mit eigenem KI-Schluessel, ohne an Daten zu kommen. Beim Anmelden ruft der
   * Aufrufer wieder sync() (dort haengt auch die Organisationsvorgabe).
   */
  private angemeldet = true;
  setAngemeldet(an: boolean): void {
    this.angemeldet = an;
    if (!an) this.stop();
  }

  /** Startet/stoppt anhand der aktuellen Konfiguration. Idempotent. */
  sync(): void {
    const cfg = this.store.getConfig();
    const should = this.angemeldet && cfg.inboundEnabled && cfg.chatId !== null;
    if (should && !this.running) this.start();
    else if (!should && this.running) this.stop();
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    console.log("[telegram] Eingang aktiviert — Long-Polling läuft");
    this.loopHandle = this.loop();
  }

  /** Seit wann ein anderer Abholer den Bot belegt; null = kein Konflikt. */
  konflikt(): number | null {
    return this.konfliktSeit;
  }

  /** Meldet Beginn/Ende eines Abhol-Konflikts (fuer die Instanzenliste). */
  onKonflikt: ((aktiv: boolean) => void) | null = null;

  stop(): void {
    if (!this.running) return;
    this.running = false;
    if (this.mediaTimer) {
      clearTimeout(this.mediaTimer);
      this.mediaTimer = null;
    }
    console.log("[telegram] Eingang deaktiviert");
  }

  // ---- intern -------------------------------------------------------------

  private async loop(): Promise<void> {
    while (this.running) {
      try {
        const cfg = this.store.getConfig();
        const token = await this.store.getToken();
        if (!token || !cfg.chatId || !cfg.inboundEnabled) {
          this.running = false;
          break;
        }
        const offset =
          cfg.lastUpdateId !== null ? cfg.lastUpdateId + 1 : undefined;
        const updates = await getUpdates(token, offset, LONG_POLL_SECONDS);
        if (!this.running) break;
        if (this.konfliktSeit !== null) {
          this.konfliktSeit = null;
          this.onKonflikt?.(false);
        }

        for (const u of updates) {
          // Offset IMMER fortschreiben — auch für verworfene Nachrichten,
          // sonst holen wir sie endlos erneut.
          this.store.setConfig({ lastUpdateId: u.updateId });

          if (u.chat.chatId !== cfg.chatId) {
            console.warn(
              `[telegram] Nachricht aus fremdem Chat ${u.chat.chatId} verworfen`,
            );
            this.onAudit?.({
              severity: "warning",
              summary:
                "Telegram-Nachricht aus einem nicht verknüpften Chat verworfen",
              metadata: { fromChatId: u.chat.chatId },
            });
            continue;
          }
          const text = u.chat.text.trim();
          const hasMedia = Boolean(u.chat.photoFileId || u.chat.voiceFileId);
          if (!text && !hasMedia) continue;
          if (text === "/neu" || text === "/reset") {
            this.resetThread();
            await this.reply("Alles klar — ich fange einen neuen Faden an.");
            continue;
          }
          if (text === "/start") {
            await this.reply(
              "Hi! Ich bin verbunden. Schreib mir einfach, was du wissen willst.",
            );
            continue;
          }
          // W4 — Workflow-Freigaben: /freigaben, /ja <id>, /immer <id>, /nein <id>
          if (/^\/(freigaben|ja|nein|immer)\b/i.test(text)) {
            await this.handleWorkflowCommand(text);
            continue;
          }
          await this.pace();
          if (u.chat.photoFileId) {
            // Bild: sammeln und auf die Erklärung warten.
            await this.bufferPhoto(u.chat.photoFileId, u.chat.caption ?? "");
          } else if (u.chat.voiceFileId) {
            // Sprachnachricht: transkribieren und ZUSAMMEN mit evtl.
            // wartenden Bildern als EINE Anfrage verarbeiten.
            await this.handleVoice(u.chat.voiceFileId);
          } else {
            await this.handleMessage(text);
          }
        }
      } catch (err) {
        if (!this.running) break;
        const msg = err instanceof Error ? redactToken(err.message) : String(err);
        if ((err as { status?: number }).status === 409) {
          // Telegram laesst je Bot nur EINEN Abholer zu. Meist laeuft derselbe Bot in
          // einer zweiten AVA (Desktop und Server); seltener ist ein Webhook gesetzt.
          if (this.konfliktSeit === null) {
            this.konfliktSeit = Date.now();
            console.warn("[telegram] Eingang: Ein anderer Abholer nutzt diesen Bot (409). Fuer jede AVA-Instanz einen eigenen Bot anlegen.");
            this.onAudit?.({ severity: "warning", summary: "Telegram-Bot wird von einer anderen Stelle abgeholt (409)", metadata: {} });
            this.onKonflikt?.(true);
          }
          await sleep(5 * 60_000);
          continue;
        }
        console.warn("[telegram] Eingang-Schleife:", msg);
        await sleep(ERROR_BACKOFF_MS);
      }
    }
  }

  /** W4 — Offene Workflow-Freigaben lesen und entscheiden. */
  private async handleWorkflowCommand(text: string): Promise<void> {
    const svc = this.getWorkflows?.() ?? null;
    if (!svc) {
      await this.reply("Workflows sind gerade nicht verfügbar.");
      return;
    }
    const m = /^\/(freigaben|ja|nein|immer)\b\s*(\S+)?\s*([\s\S]*)$/i.exec(text);
    const cmd = (m?.[1] ?? "").toLowerCase();
    if (cmd === "freigaben") {
      const offen = svc.approvals("open");
      if (offen.length === 0) {
        await this.reply("Keine offenen Freigaben.");
        return;
      }
      await this.reply(
        offen
          .slice(0, 10)
          .map((a) => `• ${a.workflowName} · „${a.nodeName}“: ${a.prompt}\n  /ja ${a.id}${a.immerMoeglich ? `  ·  /immer ${a.id}` : ""}  oder  /nein ${a.id}`)
          .join("\n\n"),
      );
      return;
    }
    const id = m?.[2];
    if (!id) {
      await this.reply(`Bitte die Freigabe-ID angeben, z. B. „/${cmd} ap_abc123“. Liste: /freigaben`);
      return;
    }
    const approved = cmd === "ja" || cmd === "immer";
    const immer = cmd === "immer";
    const ok = svc.decideApproval(id, approved, m?.[3]?.trim() || undefined, immer);
    await this.reply(
      ok
        ? immer
          ? `✅ Immer freigegeben (${id}) — der Workflow läuft weiter, dieser Schritt fragt künftig nicht mehr.`
          : approved
            ? `✅ Freigegeben (${id}) — der Workflow läuft weiter.`
            : `⛔ Abgelehnt (${id}) — der Workflow-Lauf wird abgebrochen.`
        : `Freigabe ${id} nicht gefunden oder bereits entschieden.`,
    );
    this.onAudit?.({ severity: "info", summary: `Telegram: Workflow-Freigabe ${id} ${immer ? "dauerhaft erteilt" : approved ? "erteilt" : "abgelehnt"}`, metadata: { approvalId: id, approved, immer } });
  }

  /** Entzerrt aufeinanderfolgende Anfragen, ohne welche zu verwerfen. */
  private async pace(): Promise<void> {
    const since = Date.now() - this.lastHandledAt;
    if (since < MIN_GAP_MS) await sleep(MIN_GAP_MS - since);
    this.lastHandledAt = Date.now();
  }

  /** Eine Nachricht an den Agenten geben und die Antwort zurückschicken. */
  private async handleMessage(
    text: string,
    images?: AgentMessageImage[],
    opts?: { sprachnachricht?: boolean },
  ): Promise<void> {
    // v0.1.419 — Der Orchestrator verarbeitet immer nur EINE Anfrage. War er
    // beschäftigt, meldete der Empfänger früher "bin beschäftigt" und die
    // Antwort ging verloren (der Orchestrator reiht intern zwar ein, aber
    // ohne dass wir das Ergebnis noch zuordnen könnten). Jetzt warten wir,
    // bis er frei ist — genau das braucht der Rückstau nach einer
    // Offline-Phase.
    const freeAt = Date.now() + WAIT_FOR_AGENT_MS;
    while (
      this.orchestrator.getStatus().inFlightRequestId !== null &&
      Date.now() < freeAt &&
      this.running
    ) {
      await sleep(2_000);
    }
    if (!this.running) return;

    // Antwortform (docs/PLAN_TELEGRAM_SPRACHANTWORT.md): Anweisung in der
    // Nachricht schlaegt den Standard; "immer" stellt den Standard um.
    const steuerung = await antwortSteuerungErmitteln(text, this.providers);
    if (steuerung.dauerhaft && steuerung.modus) {
      this.store.setConfig({ antwortModus: steuerung.modus });
      this.onAudit?.({ severity: "info", summary: `Telegram-Antwortmodus auf ${steuerung.modus === "sprache" ? "Sprachnachricht" : "Text"} umgestellt`, metadata: {} });
    }
    this.antwortModus = steuerung.modus ?? this.store.getConfig().antwortModus ?? "text";
    if (steuerung.modus && !steuerung.bereinigt && (images?.length ?? 0) === 0 && this.bufferedImagesLeer()) {
      // Nur die Anweisung, kein Auftrag: bestaetigen, kein Agenten-Zug.
      const wie = steuerung.modus === "sprache" ? "per Sprachnachricht" : "per Textnachricht";
      await this.antworten(steuerung.dauerhaft ? `Alles klar, ab jetzt antworte ich hier ${wie}.` : `Alles klar, die nächste Antwort kommt ${wie}.`);
      return;
    }
    text = steuerung.bereinigt || text;

    // v0.1.420 — Wartende Bilder gehören zu DIESER Anweisung.
    const buffered = this.takeBufferedImages();
    const allImages = [...(buffered.images ?? []), ...(images ?? [])];
    const withCaptions =
      buffered.captions.length > 0
        ? `${buffered.captions.join("\n")}\n\n${text}`
        : text;

    // v0.1.459 — T6: Sind Rückfragen aufs Handy erlaubt (Opt-in), bekommt
    // die Konversation einen RemoteAsk-Kanal und der Hinweis-Text ändert
    // sich entsprechend. Der Nutzer sitzt ja gerade am Handy.
    const confirmEnabled = this.store.getConfig().inboundConfirmEnabled;
    // Der Nutzer liest die Antwort als Textnachricht auf dem Handy: kein
    // Markdown (Telegram zeigt ** und # als Zeichen), wenige Saetze, keine
    // Zwischenueberschriften. Das Sicherheitsnetz in reply() entfernt
    // Formatierung trotzdem noch einmal.
    const form = this.antwortModus === "sprache"
      ? `Deine Antwort wird dem Nutzer als SPRACHNACHRICHT vorgelesen: ` +
        `Sprich wie in einem Gespraech, kurze Saetze, hoechstens etwa sechs ` +
        `Saetze, das Wichtigste zuerst. KEIN Markdown, keine Aufzaehlungen, ` +
        `keine Tabellen, keine Links oder Kennungen vorlesen, Zahlen gerundet ` +
        `mit Einheit. `
      : `Das ist eine TEXTNACHRICHT auf dem Handy: KEIN Markdown (keine **, ` +
        `#, Tabellen, Codebloecke, Aufzaehlungszeichen), keine ` +
        `Zwischenueberschriften, keine Emojis als Gliederung. Hoechstens ` +
        `wenige kurze Saetze, Links nackt. `;
    const hint = confirmEnabled
      ? `[Hinweis: ${form}Wenn eine Aktion ` +
        `eine Bestätigung oder Auswahl braucht, nutze ask_user_choice/` +
        `ask_user_text — die Rückfrage wird dem Nutzer direkt in Telegram ` +
        `gestellt.]`
      : `[Hinweis: ${form}Es gibt hier keinen ` +
        `Bestätigungsdialog — Aktionen, die eine Rückfrage brauchen, kannst ` +
        `du nicht ausführen; sag in dem Fall, dass es am Rechner erledigt ` +
        `werden muss.]`;
    const kopf = opts?.sprachnachricht
      ? "[Nachricht des Nutzers über Telegram (Sprachnachricht, transkribiert)]"
      : "[Nachricht des Nutzers über Telegram]";
    const started = this.orchestrator.startAutonomousConversation({
      conversationId: this.threadId(),
      source: "telegram",
      initialMessage: `${kopf}\n\n${withCaptions}\n\n${hint}`,
      ...(allImages.length > 0 ? { images: allImages } : {}),
      ...(confirmEnabled ? { remoteAsk: this.buildRemoteAsk() } : {}),
    });

    if (!started) {
      await this.reply(
        "Ich konnte das gerade nicht verarbeiten — mein Modell ist offenbar " +
          "nicht bereit. Schreib mir die Anweisung bitte gleich nochmal.",
      );
      return;
    }

    this.onAudit?.({
      severity: "info",
      summary: `Telegram-Anfrage verarbeitet: ${text.slice(0, 80)}`,
      metadata: { conversationId: started.conversationId },
    });

    const first = await this.awaitAnswer(started.requestId);
    let finalText =
      first.text && first.text.trim().length > 0
        ? first.text
        : "Ich konnte dazu leider keine Antwort erzeugen.";
    let writesExecuted = first.writesExecuted;

    // v0.1.464 — Write-Claim-Guard: Behauptet die Antwort Vollzug,
    // obwohl im Turn KEIN Schreib-Tool erfolgreich lief? Reine
    // Trace-Prüfung, kein LLM — kann selbst nicht halluzinieren.
    //
    // v0.1.472 — Auto-Retry: Statt dem Nutzer nur die Warnung zu
    // schicken (worauf er selbst "bitte wirklich anlegen" sagen
    // musste), bekommt der Agent GENAU EINE automatische
    // Korrektur-Runde im selben Gesprächsfaden: Aktion jetzt wirklich
    // ausführen ODER ehrlich zurückrudern. Erst wenn auch die zweite
    // Runde Vollzug ohne Write behauptet, geht die ⚠️-Warnung raus.
    if (writesExecuted === 0 && claimsWriteAction(finalText)) {
      this.onAudit?.({
        severity: "info",
        summary:
          "Write-Claim-Guard: Vollzugs-Behauptung ohne Schreib-Tool — automatische Korrektur-Runde gestartet",
        metadata: {
          conversationId: started.conversationId,
          preview: finalText.slice(0, 300),
        },
      });
      // Nur bei FREIEM Orchestrator: Ein belegter würde die Runde
      // einreihen und später unbeobachtet ausführen — die Antwort
      // ginge nie nach Telegram, schlimmstenfalls liefe die Aktion
      // NACH unserer "nichts ausgeführt"-Warnung noch still los.
      const orchestratorFree =
        this.orchestrator.getStatus().inFlightRequestId === null;
      const retry = !orchestratorFree
        ? null
        : this.orchestrator.startAutonomousConversation({
        conversationId: started.conversationId,
        initialMessage:
          "[Automatische Systemprüfung — kein Nutzertext]\n\n" +
          "Deine letzte Antwort behauptet eine ausgeführte Aktion, aber " +
          "in diesem Durchlauf lief KEIN Schreib-Tool (kein crm_*, " +
          "mail_*, notion_* Write). Zwei erlaubte Wege:\n" +
          "1. Führe die zugesagte Aktion JETZT wirklich aus — rufe die " +
          "nötigen Tools auf und berichte danach das echte Ergebnis.\n" +
          "2. Oder antworte ehrlich, dass die Aktion NICHT ausgeführt " +
          "wurde und warum.\n" +
          "Behaupte unter keinen Umständen erneut einen Vollzug ohne " +
          "Tool-Call. Antworte knapp und handyfreundlich.",
        ...(confirmEnabled ? { remoteAsk: this.buildRemoteAsk() } : {}),
      });
      if (retry) {
        const second = await this.awaitAnswer(retry.requestId);
        if (second.text && second.text.trim().length > 0) {
          finalText = second.text;
          writesExecuted = second.writesExecuted;
        }
      }
    }

    // Behauptet auch die Korrektur-Runde Vollzug ohne Write (oder kam
    // kein Retry zustande), bleibt die ehrliche Warnung der Endzustand.
    if (writesExecuted === 0 && claimsWriteAction(finalText)) {
      finalText +=
        "\n\n⚠️ Automatischer Hinweis: In diesem Durchlauf wurde " +
        "tatsächlich KEINE Schreib-Aktion ausgeführt (kein CRM-/Mail-/" +
        "Notiz-Tool gelaufen). Falls oben etwas anderes steht, stimmt " +
        "es nicht — bitte am Rechner prüfen oder erneut beauftragen.";
      this.onAudit?.({
        severity: "warning",
        summary:
          "Write-Claim-Guard: Antwort behauptete Vollzug ohne Schreib-Tool (auch nach Korrektur-Runde)",
        metadata: {
          conversationId: started.conversationId,
          preview: finalText.slice(0, 300),
        },
      });
    }
    await this.antworten(finalText);
  }

  /**
   * Antwort in der gewuenschten Form: Text, oder Sprachnachricht ueber die
   * OpenAI-Stimme. Ohne Schluessel oder bei einem Fehler der Stimme kommt
   * Text mit einem kurzen Hinweis — die Antwort geht nie verloren.
   */
  private async antworten(text: string): Promise<void> {
    if (this.antwortModus !== "sprache") { await this.reply(text); return; }
    const cfg = this.store.getConfig();
    const token = await this.store.getToken();
    if (!token || !cfg.chatId) return;
    const gesprochen = markdownZuText(text).replace(/https?:\/\/\S+/g, "").replace(/\s+/g, " ").trim();
    try {
      if (this.openaiUeberAzure?.()) throw new Error("Azure OpenAI");
      const zugang = (await this.openaiZugang?.()) ?? null;
      if (!zugang) throw new Error("kein OpenAI-Schlüssel");
      const ogg = await sprachantwortErzeugen(gesprochen, {
        zugang,
        kodieren: pcmNachOggOpus,
        verbrauchMelden: this.sprachVerbrauch,
        sicherheitsKennung: this.sicherheitsKennung?.() ?? null,
      });
      await sendVoice(token, cfg.chatId, ogg);
    } catch (err) {
      const grund = err instanceof Error ? redactToken(err.message) : String(err);
      console.warn("[telegram] Sprachantwort fehlgeschlagen, sende Text:", grund);
      this.onAudit?.({ severity: "warning", summary: `Telegram-Sprachantwort fehlgeschlagen: ${grund.slice(0, 120)}`, metadata: {} });
      await this.reply(`${text}\n\n(Sprachnachricht nicht möglich: ${grund.includes("kein OpenAI-Schlüssel") ? "kein OpenAI-Schlüssel hinterlegt" : grund.includes("Azure") ? "mit Azure OpenAI gibt es keine Stimme" : "Stimme gerade nicht erreichbar"}.)`);
    }
  }

  /** Sammelt die Antwort des Agenten aus den Stream-Frames — plus die
   *  Zahl der ERFOLGREICH gelaufenen Schreib-Tools (Write-Claim-Guard). */
  /**
   * Hintergrundaufgaben (docs/PLAN_HINTERGRUNDAUFGABEN.md, Stufe 2): Ein ueber
   * Telegram gestarteter Import ist fertig oder abgebrochen. Der Abschluss-
   * Zug laeuft in derselben Telegram-Unterhaltung, die Antwort geht als
   * Nachricht (oder Sprachnachricht, je nach Antwortform) aufs Handy. Den
   * Fortschritt bekommt Telegram bewusst nicht, nur das Ergebnis.
   * false = Telegram nicht verbunden oder Modell nicht bereit (Waechter
   * versucht es spaeter erneut).
   */
  meldeHintergrundaufgabe(conversationId: string, notiz: string): boolean {
    const cfg = this.store.getConfig();
    if (!cfg.chatId) return false;
    const confirmEnabled = cfg.inboundConfirmEnabled;
    this.antwortModus = cfg.antwortModus ?? "text";
    const form = this.antwortModus === "sprache"
      ? "Deine Antwort wird dem Nutzer als SPRACHNACHRICHT vorgelesen: kurze Saetze, hoechstens etwa sechs, kein Markdown, keine Links oder Kennungen. "
      : "Das ist eine TEXTNACHRICHT auf dem Handy: KEIN Markdown, keine Aufzaehlungszeichen, wenige kurze Saetze. ";
    const started = this.orchestrator.startAutonomousConversation({
      conversationId,
      source: "aufgabe",
      initialMessage: `${notiz}\n\n[Hinweis: Der Nutzer hat diese Verarbeitung ueber Telegram gestartet; deine Antwort geht als Telegram-Nachricht an ihn. ${form}]`,
      ...(confirmEnabled ? { remoteAsk: this.buildRemoteAsk() } : {}),
    });
    if (!started) return false;
    void (async () => {
      const r = await this.awaitAnswer(started.requestId);
      if (r.text && r.text.trim()) await this.antworten(r.text);
    })().catch((err) => console.warn("[telegram] Aufgaben-Meldung fehlgeschlagen:", err instanceof Error ? err.message : err));
    return true;
  }

  private awaitAnswer(
    requestId: string,
  ): Promise<{ text: string; writesExecuted: number }> {
    return new Promise((resolve) => {
      let buf = "";
      let settled = false;
      let writesExecuted = 0;
      const toolNameById = new Map<string, string>();
      const finish = (v: string): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.orchestrator.off("stream", onFrame);
        resolve({ text: v, writesExecuted });
      };
      const onFrame = (frame: AgentStreamFrame): void => {
        if (frame.requestId !== requestId) return;
        // v0.1.459 — T6: Aktivität verlängert das Zeitfenster. Eine
        // offene Telegram-Rückfrage kann allein 3 Minuten dauern; ein
        // fixer Timer würde die Antwort danach verwerfen.
        refresh();
        if (frame.kind === "token" && frame.delta) buf += frame.delta;
        else if (frame.kind === "tool-call") {
          toolNameById.set(frame.toolCall.id, frame.toolCall.name);
        } else if (frame.kind === "tool-result") {
          const name = toolNameById.get(frame.toolCallId);
          if (frame.ok && name && isWriteTool(name)) {
            writesExecuted++;
          }
        } else if (frame.kind === "done") finish(buf);
        else if (frame.kind === "error") {
          finish(buf || `Fehler: ${frame.message}`);
        }
      };
      let timer = setTimeout(
        () => finish(buf || "Zeitüberschreitung bei der Antwort."),
        REPLY_TIMEOUT_MS,
      );
      const refresh = (): void => {
        if (settled) return;
        clearTimeout(timer);
        timer = setTimeout(
          () => finish(buf || "Zeitüberschreitung bei der Antwort."),
          REPLY_TIMEOUT_MS,
        );
      };
      this.orchestrator.on("stream", onFrame);
    });
  }

  /**
   * v0.1.419 — Sprachnachricht: lokal per Whisper transkribieren und wie
   * eine getippte Anweisung behandeln. Die Transkription wird VORHER
   * zurückgeschickt, damit erkennbar ist, worauf AVA gleich handelt —
   * Namen und Zahlen verhört man leicht, und daraus wird womöglich ein
   * CRM-Eintrag.
   */
  private async handleVoice(fileId: string): Promise<void> {
    if (!this.transcribe) {
      await this.reply(
        "Ich kann Sprachnachrichten gerade nicht auswerten — die lokale " +
          "Spracherkennung ist nicht bereit (Einstellungen → KI & Kosten → Spracherkennung).",
      );
      return;
    }
    const cfg = this.store.getConfig();
    const token = await this.store.getToken();
    if (!token || !cfg.chatId) return;

    const file = await downloadFile(token, fileId);
    if (!file) {
      await this.reply("Die Sprachnachricht konnte ich nicht laden.");
      return;
    }
    const wav = await decodeToWav16k(file.bytes);
    if (!wav) {
      await this.reply("Die Sprachnachricht konnte ich nicht dekodieren.");
      return;
    }
    let text = "";
    try {
      const r = await this.transcribe(wav);
      text = r.text.trim();
    } catch (err) {
      await this.reply(
        "Die Spracherkennung ist fehlgeschlagen: " +
          (err instanceof Error ? err.message : String(err)),
      );
      return;
    }
    if (!text) {
      await this.reply("Ich habe in der Sprachnachricht nichts verstanden.");
      return;
    }
    await this.reply(`🎙️ Verstanden: „${text}"`);
    this.onAudit?.({
      severity: "info",
      summary: `Telegram-Sprachnachricht transkribiert: ${text.slice(0, 80)}`,
      metadata: { chars: text.length },
    });
    await this.handleMessage(text, undefined, { sprachnachricht: true });
  }

  /**
   * v0.1.420 — Foto NICHT sofort verarbeiten, sondern sammeln: In der Praxis
   * kommen erst die Bilder und danach die Erklärung (oft als längere
   * Sprachnachricht). Erst wenn für MEDIA_WAIT_MS nichts mehr folgt, werden
   * die Bilder für sich ausgewertet. Eine Bildunterschrift zählt bereits als
   * Erklärung und löst sofort aus.
   */
  private async bufferPhoto(fileId: string, caption: string): Promise<void> {
    const token = await this.store.getToken();
    if (!token) return;
    const file = await downloadFile(token, fileId);
    if (!file) {
      await this.reply("Das Bild konnte ich nicht laden.");
      return;
    }
    this.pendingImages.push({
      base64: file.bytes.toString("base64"),
      mimeType: file.mimeHint.startsWith("image/")
        ? file.mimeHint
        : "image/jpeg",
      filename: `telegram-foto-${this.pendingImages.length + 1}.jpg`,
    });
    if (caption.trim()) this.pendingCaptions.push(caption.trim());

    // Bildunterschrift = Erklärung liegt vor → direkt verarbeiten.
    if (caption.trim()) {
      await this.handleMessage(caption.trim());
      return;
    }

    // Sonst: Sammelfenster (neu) starten.
    if (this.mediaTimer) clearTimeout(this.mediaTimer);
    this.mediaTimer = setTimeout(() => {
      this.mediaTimer = null;
      void this.flushImagesAlone();
    }, MEDIA_WAIT_MS);
    console.log(
      `[telegram] ${this.pendingImages.length} Bild(er) gepuffert — warte auf Erläuterung`,
    );
  }

  /** Gepufferte Bilder entnehmen (und das Sammelfenster beenden). */
  private bufferedImagesLeer(): boolean {
    return this.pendingImages.length === 0 && this.pendingCaptions.length === 0;
  }

  private takeBufferedImages(): {
    images: AgentMessageImage[];
    captions: string[];
  } {
    if (this.mediaTimer) {
      clearTimeout(this.mediaTimer);
      this.mediaTimer = null;
    }
    const images = this.pendingImages;
    const captions = this.pendingCaptions;
    this.pendingImages = [];
    this.pendingCaptions = [];
    return { images, captions };
  }

  /** Sammelfenster abgelaufen — Bilder ohne Erläuterung auswerten. */
  private async flushImagesAlone(): Promise<void> {
    if (!this.running || this.pendingImages.length === 0) return;
    await this.handleMessage(
      "Zu diesen Bildern kam keine weitere Erläuterung. Beschreibe kurz, " +
        "was darauf zu sehen ist, und halte fest, was für den Vertrieb " +
        "relevant sein könnte.",
    );
  }

  /**
   * v0.1.420 — ID des laufenden Gesprächsfadens. Der Telegram-Chat verhält
   * sich damit wie ein normaler AVA-Chat: Folgefragen ("und das bitte auch
   * bei Kunde Y") kennen den Zusammenhang. Nach langer Funkstille oder bei
   * zu vielen Nachrichten beginnt ein frischer Faden, damit der Kontext
   * nicht unbegrenzt wächst.
   */
  private threadId(): string {
    const now = Date.now();
    const stale =
      this.conversationId === null ||
      now - this.lastActivityAt > CONVERSATION_IDLE_MS ||
      this.threadMessages >= MAX_THREAD_MESSAGES;
    if (stale) {
      this.conversationId = `telegram-${now.toString(36)}`;
      this.threadMessages = 0;
    }
    this.lastActivityAt = now;
    this.threadMessages += 1;
    // Nach dem stale-Zweig ist die ID immer gesetzt.
    return this.conversationId as string;
  }

  /** Faden bewusst neu beginnen (/neu im Chat). */
  private resetThread(): void {
    this.conversationId = null;
    this.threadMessages = 0;
    this.takeBufferedImages();
  }

  // ---- T6: Rückfragen aufs Handy (v0.1.459) -------------------------------
  //
  // Warum die Rückfrage SELBST pollt: Die Haupt-Long-Poll-Schleife wartet
  // in handleMessage auf die Agenten-Antwort und liest währenddessen keine
  // Updates. Es gibt also genau EINEN getUpdates-Konsumenten zur Zeit —
  // erst die Schleife, während einer offenen Rückfrage dieser Poller.
  //
  // Sicherheit: nur der verknüpfte Chat zählt (wie überall), Timeout
  // 3 Minuten → Abbruch (fail-closed, exakt das bisherige Verhalten),
  // „abbrechen" lehnt die Aktion explizit ab.

  private askActive = false;

  private buildRemoteAsk(): RemoteAskHandler {
    return {
      askChoice: (prompt, options, signal) =>
        this.remoteAskPrompt(prompt, options, signal),
      askText: (prompt, opts, signal) =>
        this.remoteAskPrompt(prompt, null, signal, opts.optional === true),
    };
  }

  private async remoteAskPrompt(
    prompt: string,
    options: AgentChoiceOption[] | null,
    signal: AbortSignal,
    optional = false,
  ): Promise<string> {
    if (this.askActive) {
      throw new Error("Es ist bereits eine Rückfrage in Telegram offen.");
    }
    const cfg = this.store.getConfig();
    if (!cfg.inboundConfirmEnabled || !cfg.chatId) {
      throw new Error(
        "Rückfragen über Telegram sind nicht (mehr) aktiviert.",
      );
    }
    this.askActive = true;
    try {
      const lines = [`❓ ${prompt}`];
      if (options) {
        options.forEach((o, i) => {
          lines.push(
            `${i + 1}) ${o.label}${o.description ? ` — ${o.description}` : ""}`,
          );
        });
        lines.push(
          `\nAntworte mit der Nummer (1–${options.length}) oder „abbrechen".`,
        );
      } else {
        lines.push(
          optional
            ? `\nAntworte als Text, „-" zum Überspringen oder „abbrechen".`
            : `\nAntworte als Text oder mit „abbrechen".`,
        );
      }
      await this.reply(lines.join("\n"));
      this.onAudit?.({
        severity: "info",
        summary: `Telegram-Rückfrage gestellt: ${prompt.slice(0, 80)}`,
        metadata: { options: options?.length ?? 0 },
      });

      const deadline = Date.now() + ASK_TIMEOUT_MS;
      while (Date.now() < deadline && this.running) {
        if (signal.aborted) throw new Error("aborted");
        const token = await this.store.getToken();
        const cur = this.store.getConfig();
        if (!token || !cur.chatId) break;
        const offset =
          cur.lastUpdateId !== null ? cur.lastUpdateId + 1 : undefined;
        const updates = await getUpdates(token, offset, ASK_POLL_SECONDS);
        for (const u of updates) {
          this.store.setConfig({ lastUpdateId: u.updateId });
          if (u.chat.chatId !== cur.chatId) continue;
          const text = u.chat.text.trim();
          if (!text) {
            // Bild/Sprachnachricht während einer Rückfrage: nicht
            // interpretierbar — kurz sagen, was gebraucht wird.
            await this.reply(`Bitte als Text antworten (oder „abbrechen").`);
            continue;
          }
          const answer = this.parseAskAnswer(text, options, optional);
          if (answer.kind === "cancel") {
            await this.reply("Okay, abgebrochen.");
            throw new Error(
              "Der Nutzer hat die Rückfrage in Telegram abgebrochen.",
            );
          }
          if (answer.kind === "invalid") {
            await this.reply(
              options
                ? `Das konnte ich keiner Option zuordnen — bitte eine Nummer von 1 bis ${options.length} schicken (oder „abbrechen").`
                : `Das konnte ich nicht verwerten — bitte als Text antworten (oder „abbrechen").`,
            );
            continue;
          }
          this.onAudit?.({
            severity: "info",
            summary: "Telegram-Rückfrage beantwortet",
            metadata: { prompt: prompt.slice(0, 80) },
          });
          return answer.value;
        }
      }
      await this.reply(
        "⏱️ Keine Antwort erhalten — ich habe die Aktion abgebrochen.",
      );
      throw new Error(
        "Keine Antwort auf die Telegram-Rückfrage innerhalb von 3 Minuten — " +
          "Aktion abgebrochen. Wähle einen Pfad ohne Bestätigung oder " +
          "verweise auf den Rechner.",
      );
    } finally {
      this.askActive = false;
    }
  }

  /** Antworttext einer Rückfrage auswerten. */
  private parseAskAnswer(
    text: string,
    options: AgentChoiceOption[] | null,
    optional: boolean,
  ):
    | { kind: "value"; value: string }
    | { kind: "cancel" }
    | { kind: "invalid" } {
    const t = text.trim();
    const lower = t.toLowerCase();
    if (["abbrechen", "abbruch", "cancel", "stop", "/abbrechen"].includes(lower)) {
      return { kind: "cancel" };
    }
    if (!options) {
      if (optional && (t === "-" || lower === "überspringen" || lower === "skip")) {
        return { kind: "value", value: "" };
      }
      return { kind: "value", value: t };
    }
    const num = /^\d{1,2}$/.test(t) ? Number(t) : NaN;
    if (Number.isInteger(num) && num >= 1 && num <= options.length) {
      const opt = options[num - 1];
      if (opt) return { kind: "value", value: opt.value };
    }
    const byLabel = options.find(
      (o) =>
        o.label.trim().toLowerCase() === lower ||
        o.value.trim().toLowerCase() === lower,
    );
    if (byLabel) return { kind: "value", value: byLabel.value };
    return { kind: "invalid" };
  }

  private async reply(text: string): Promise<void> {
    // v0.1.465 — M2 Zuverlässigkeit: Vorher schluckte ein Sendefehler
    // die Antwort komplett (nur console.warn) — der Agent "hatte
    // geantwortet", der Nutzer sah nichts. Jetzt: 3 Versuche mit
    // Backoff; endgültiger Verlust landet im Audit-Trail.
    const cfg = this.store.getConfig();
    const token = await this.store.getToken();
    if (!token || !cfg.chatId) return;
    // Sicherheitsnetz: Formatierung raus, auch wenn der Prompt darum bat.
    const payload = escapeHtml(markdownZuText(text)).slice(0, 3900);
    const delays = [0, 2_000, 5_000];
    let lastErr = "";
    for (let attempt = 0; attempt < delays.length; attempt++) {
      const delay = delays[attempt] ?? 0;
      if (delay > 0) await sleep(delay);
      try {
        await sendMessage(token, cfg.chatId, payload);
        return;
      } catch (err) {
        lastErr = err instanceof Error ? redactToken(err.message) : String(err);
        console.warn(
          `[telegram] Antwort senden fehlgeschlagen (Versuch ${attempt + 1}/${delays.length}):`,
          lastErr,
        );
      }
    }
    this.onAudit?.({
      severity: "error",
      summary:
        "Telegram-Antwort nach 3 Versuchen NICHT zugestellt — Nachricht verloren",
      metadata: { error: lastErr, preview: text.slice(0, 200) },
    });
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
