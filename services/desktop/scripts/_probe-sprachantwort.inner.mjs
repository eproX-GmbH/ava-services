import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import V from "../src/main/telegram/vorlesen.ts";
const { vorlesen, wortlautTreue, wortlautPasst, verbrauchAus } = V;

const key = process.env.OPENAI_API_KEY;
if (!key) { console.error("OPENAI_API_KEY fehlt in der Umgebung."); process.exit(2); }
const ziel = resolve(process.argv[2] ?? join(tmpdir(), "ava-sprachantwort-probe"));
mkdirSync(ziel, { recursive: true });

const TEXTE = [
  ["kurz", "Klar, mache ich. Die Liste ist in zwei Minuten fertig."],
  ["zahlen", "Die Betzemeier Automotive Software GmbH hat 2024 rund 12,5 Millionen Euro umgesetzt, 8 Prozent mehr als im Vorjahr. Geschäftsführer ist seit dem 1. März 2021 Thomas Betzemeier."],
  ["frage", "Ich habe drei passende Firmen gefunden. Soll ich sie in deine Firmenliste übernehmen? Wie viele Kontakte brauchst du je Firma?"],
];
let fehler = 0;
for (const [name, text] of TEXTE) {
  try {
    const r = await vorlesen({ text, zugang: { apiKey: key, baseURL: process.env.OPENAI_BASE_URL ?? "https://api.openai.com/v1" }, stimme: "marin" });
    const t = wortlautTreue(text, r.gesprochen);
    const datei = join(ziel, `${name}.ogg`);
    const ff = spawnSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-f", "s16le", "-ar", String(r.rate), "-ac", "1", "-i", "pipe:0", "-c:a", "libopus", "-b:a", "32k", "-application", "voip", "-f", "ogg", datei], { input: r.pcm });
    if (ff.status !== 0) writeFileSync(join(ziel, `${name}.pcm`), r.pcm);
    console.log(`\n== ${name} (${r.model}, ${(r.pcm.length / 2 / r.rate).toFixed(1)} s, ${r.latencyMs} ms)`);
    console.log(`Text:       ${text}`);
    console.log(`Gesprochen: ${r.gesprochen || "(keine Mitschrift)"}`);
    console.log(`Wortlaut:   ${t ? `Deckung ${t.deckung.toFixed(2)}, Länge ${t.laenge.toFixed(2)}` : "kein Urteil"} → ${wortlautPasst(text, r.gesprochen) ? "passt" : "WEICHT AB"}`);
    console.log(`Verbrauch:  ${JSON.stringify(verbrauchAus(r.usage))}`);
    console.log(`Datei:      ${ff.status === 0 ? datei : `ffmpeg fehlt, PCM unter ${join(ziel, `${name}.pcm`)}`}`);
  } catch (e) {
    fehler += 1;
    console.log(`\n== ${name}: FEHLER ${e instanceof Error ? e.message : String(e)}`);
  }
}
process.exit(fehler === 0 ? 0 : 1);
