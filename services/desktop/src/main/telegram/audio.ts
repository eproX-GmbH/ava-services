// v0.1.419 — Sprachnachrichten von Telegram für Whisper aufbereiten.
//
// Telegram liefert OGG/Opus. Whisper (`whisper-cli`) erwartet 16-bit-PCM-WAV
// mit 16 kHz. `ffmpeg` ist bewusst NICHT im Bundle — der Sprachaufnahme-Pfad
// im Renderer vermeidet es ebenfalls und rechnet stattdessen selbst um
// (siehe renderer/src/lib/recordVoice.ts).
//
// Denselben Weg gehen wir hier: Chromium kann Opus von Haus aus dekodieren.
// Wir öffnen ein verstecktes Fenster, lassen dort `decodeAudioData` laufen,
// rechnen über einen OfflineAudioContext auf 16 kHz mono um und bauen ein
// WAV daraus. Damit bleibt die Transkription vollständig auf dem Rechner —
// kein Cloud-Dienst, kein zusätzliches Binary.

import { appWirdBeendet } from "../file-logger";
import { hardenBackgroundWindow } from "../download-guard";
import { app, BrowserWindow } from "electron";
import { spawn } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { platform } from "../../core/platform";
import { oggAusKodierErgebnis, opusKodierSkript } from "./ogg-opus";

/**
 * R4 (docs/PLAN_AVA_CLOUD.md §12): Ohne Fenster (Server) wandelt ffmpeg. Die
 * Programmdatei kommt aus `AVA_FFMPEG_BIN` oder vom PATH; im Container ist sie
 * installiert, auf dem Desktop wird sie nicht vorausgesetzt (Fenster-Weg).
 */
function ffmpegBin(): string {
  return process.env.AVA_FFMPEG_BIN?.trim() || "ffmpeg";
}

async function decodeMitFfmpeg(input: Buffer): Promise<Buffer | null> {
  return new Promise((resolve) => {
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(ffmpegBin(), ["-hide_banner", "-loglevel", "error", "-i", "pipe:0", "-ar", "16000", "-ac", "1", "-f", "wav", "pipe:1"], {
        stdio: ["pipe", "pipe", "pipe"],
      });
    } catch {
      resolve(null);
      return;
    }
    const out: Buffer[] = [];
    let fehler = "";
    child.stdout?.on("data", (d: Buffer) => out.push(d));
    child.stderr?.on("data", (d: Buffer) => (fehler += d.toString("utf8")));
    child.on("error", (err) => {
      console.warn("[telegram] ffmpeg nicht startbar:", err instanceof Error ? err.message : String(err));
      resolve(null);
    });
    child.on("close", (code) => {
      if (code !== 0) {
        console.warn("[telegram] ffmpeg fehlgeschlagen:", code, fehler.slice(0, 300));
        resolve(null);
        return;
      }
      resolve(Buffer.concat(out));
    });
    child.stdin?.on("error", () => {});
    child.stdin?.end(input);
  });
}

/** Obergrenze, damit eine Monster-Datei nicht den Speicher sprengt. */
const MAX_INPUT_BYTES = 12 * 1024 * 1024;

/**
 * OGG/Opus (oder jedes von Chromium unterstützte Format) nach
 * 16-kHz-mono-WAV wandeln. Gibt null zurück, wenn die Dekodierung
 * scheitert — der Aufrufer meldet das dem Nutzer.
 */
export async function decodeToWav16k(input: Buffer): Promise<Buffer | null> {
  if (input.byteLength === 0 || input.byteLength > MAX_INPUT_BYTES) return null;
  if (appWirdBeendet()) return null;
  // Server oder ausdrücklich gesetztes ffmpeg: ohne Fenster wandeln.
  if (platform().kind !== "electron" || process.env.AVA_FFMPEG_BIN) {
    return decodeMitFfmpeg(input);
  }

  const win = new BrowserWindow({
    show: false,
    width: 320,
    height: 240,
    webPreferences: {
      offscreen: false,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  });
  // v0.1.481 — Helfer-Fenster nie im macOS-Fenster-/Dock-Menue listen.
  win.excludedFromShownWindowsMenu = true;
  hardenBackgroundWindow(win);

  try {
    // Leere Seite laden — wir brauchen nur eine JS-Umgebung mit WebAudio.
    await win.loadURL("data:text/html,<!doctype html><meta charset=utf-8>");

    const b64 = input.toString("base64");
    const js = `(async () => {
      const bin = atob(${JSON.stringify(b64)});
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);

      const ctx = new AudioContext();
      let decoded;
      try {
        decoded = await ctx.decodeAudioData(bytes.buffer);
      } finally {
        ctx.close();
      }

      // Auf 16 kHz mono umrechnen (Whisper-Eingabeformat).
      const target = 16000;
      const frames = Math.max(1, Math.ceil(decoded.duration * target));
      const off = new OfflineAudioContext(1, frames, target);
      const src = off.createBufferSource();
      src.buffer = decoded;
      src.connect(off.destination);
      src.start();
      const rendered = await off.startRendering();
      const samples = rendered.getChannelData(0);

      // 16-bit-PCM-WAV bauen (44-Byte-Header + Daten).
      const dataSize = samples.length * 2;
      const buf = new ArrayBuffer(44 + dataSize);
      const view = new DataView(buf);
      const ascii = (off2, s) => {
        for (let i = 0; i < s.length; i++) view.setUint8(off2 + i, s.charCodeAt(i));
      };
      ascii(0, "RIFF");
      view.setUint32(4, 36 + dataSize, true);
      ascii(8, "WAVE");
      ascii(12, "fmt ");
      view.setUint32(16, 16, true);
      view.setUint16(20, 1, true);          // PCM
      view.setUint16(22, 1, true);          // mono
      view.setUint32(24, target, true);
      view.setUint32(28, target * 2, true); // byte rate
      view.setUint16(32, 2, true);          // block align
      view.setUint16(34, 16, true);         // bits per sample
      ascii(36, "data");
      view.setUint32(40, dataSize, true);
      let o = 44;
      for (let i = 0; i < samples.length; i++, o += 2) {
        const s = Math.max(-1, Math.min(1, samples[i]));
        view.setInt16(o, s < 0 ? s * 0x8000 : s * 0x7fff, true);
      }

      // Als base64 zurueckgeben (IPC-freundlich).
      let out = "";
      const u8 = new Uint8Array(buf);
      const CH = 0x8000;
      for (let i = 0; i < u8.length; i += CH) {
        out += String.fromCharCode.apply(null, u8.subarray(i, i + CH));
      }
      return btoa(out);
    })()`;

    const wavB64 = (await win.webContents.executeJavaScript(js, false)) as
      | string
      | null;
    if (!wavB64) return null;
    return Buffer.from(wavB64, "base64");
  } catch (err) {
    console.warn("[telegram] Audio-Dekodierung fehlgeschlagen:", err);
    return null;
  } finally {
    try {
      if (!win.isDestroyed()) win.destroy();
    } catch {
      /* ignore */
    }
  }
}

// ---- Sprachantwort: PCM → OGG/Opus (docs/PLAN_TELEGRAM_SPRACHANTWORT.md) ----
//
// Die Realtime API liefert rohes PCM; Telegram zeigt eine Sprachnachricht nur
// fuer OGG/Opus (oder MP3/M4A) an. Auf dem Desktop kodiert Chromium (WebCodecs
// im versteckten Fenster), den Behaelter baut ogg-opus.ts. Ohne Fenster
// (Server) oder mit gesetztem AVA_FFMPEG_BIN wandelt ffmpeg.

/** Fuenf Minuten bei 24 kHz, 16 Bit, mono — mehr spricht eine Antwort nie. */
const MAX_PCM_BYTES = 5 * 60 * 24_000 * 2;

async function kodiereMitFfmpeg(pcm: Buffer, rate: number): Promise<Buffer | null> {
  return new Promise((resolve) => {
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(
        ffmpegBin(),
        ["-hide_banner", "-loglevel", "error", "-f", "s16le", "-ar", String(rate), "-ac", "1", "-i", "pipe:0", "-c:a", "libopus", "-b:a", "32k", "-application", "voip", "-f", "ogg", "pipe:1"],
        { stdio: ["pipe", "pipe", "pipe"] },
      );
    } catch {
      resolve(null);
      return;
    }
    const out: Buffer[] = [];
    let fehler = "";
    child.stdout?.on("data", (d: Buffer) => out.push(d));
    child.stderr?.on("data", (d: Buffer) => (fehler += d.toString("utf8")));
    child.on("error", (err) => {
      console.warn("[telegram] ffmpeg nicht startbar:", err instanceof Error ? err.message : String(err));
      resolve(null);
    });
    child.on("close", (code) => {
      if (code !== 0) {
        console.warn("[telegram] ffmpeg (Opus) fehlgeschlagen:", code, fehler.slice(0, 300));
        resolve(null);
        return;
      }
      resolve(Buffer.concat(out));
    });
    child.stdin?.on("error", () => {});
    child.stdin?.end(pcm);
  });
}

/**
 * Leere Seite fuer das Kodier-Fenster. WebCodecs gibt es nur in sicherem
 * Kontext; eine data:-Seite (wie beim Dekodieren) reicht dafuer nicht, eine
 * lokale Datei schon.
 */
async function leereSeite(): Promise<string> {
  const ordner = join(app.getPath("userData"), "hilfsseiten");
  await mkdir(ordner, { recursive: true });
  const pfad = join(ordner, "leer.html");
  await writeFile(pfad, "<!doctype html><meta charset=utf-8>");
  return pfad;
}

/**
 * Rohes PCM (16 Bit, mono, little-endian) nach OGG/Opus wandeln. Gibt null
 * zurueck, wenn das Kodieren scheitert — der Aufrufer faellt dann auf die
 * Textantwort zurueck.
 */
export async function pcmNachOggOpus(pcm: Buffer, rate: number): Promise<Buffer | null> {
  if (pcm.byteLength < 2 || pcm.byteLength > MAX_PCM_BYTES) return null;
  if (appWirdBeendet()) return null;
  if (platform().kind !== "electron" || process.env.AVA_FFMPEG_BIN) {
    return kodiereMitFfmpeg(pcm, rate);
  }

  const win = new BrowserWindow({
    show: false,
    width: 320,
    height: 240,
    webPreferences: {
      offscreen: false,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  });
  win.excludedFromShownWindowsMenu = true;
  hardenBackgroundWindow(win);

  try {
    await win.loadFile(await leereSeite());
    const ergebnis = (await win.webContents.executeJavaScript(opusKodierSkript(pcm.toString("base64"), rate), false)) as unknown;
    return oggAusKodierErgebnis(ergebnis, Math.floor(pcm.byteLength / 2), rate);
  } catch (err) {
    console.warn("[telegram] Opus-Kodierung fehlgeschlagen:", err instanceof Error ? err.message : String(err));
    return null;
  } finally {
    try {
      if (!win.isDestroyed()) win.destroy();
    } catch {
      /* ignore */
    }
  }
}
