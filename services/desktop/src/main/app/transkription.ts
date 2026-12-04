// Diktat aus der AVA-App (docs/PLAN_APP_PWA.md §3.6, P4): WAV 16 kHz mono.
// Lokal mit Whisper, wenn bereit; sonst OpenAI-Transkription über den
// OpenAI-Zugang dieser AVA (eigener Schlüssel, Organisation oder Azure-Brücke).

/** Reihenfolge der OpenAI-Transkriptionsmodelle; das zweite ist der Rueckfall. */
export const TRANSKRIPTION_MODELLE: ReadonlyArray<{ id: string; sprachfeld: string }> = [
  { id: "gpt-transcribe", sprachfeld: "languages[]" },
  { id: "gpt-4o-transcribe", sprachfeld: "language" },
];

export interface TranskriptionDeps {
  whisper: { bereit: () => boolean; transkribieren: (wav: Uint8Array) => Promise<{ text: string }> };
  openaiZugang: () => Promise<{ apiKey: string; baseURL: string } | null>;
}

export async function transkribieren(deps: TranskriptionDeps, wav: Uint8Array): Promise<{ text: string; quelle: "whisper" | "openai" }> {
  if (wav.byteLength < 2000) return { text: "", quelle: "whisper" };
  if (deps.whisper.bereit()) {
    return { text: (await deps.whisper.transkribieren(wav)).text.trim(), quelle: "whisper" };
  }
  const z = await deps.openaiZugang();
  if (!z) throw new Error("Diktat braucht das lokale Sprachmodell (Whisper) oder einen OpenAI-Zugang.");
  // 2026-12-04: gpt-transcribe ist der Nachfolger; gpt-4o-transcribe wird am
  // 2027-02-26 abgeschaltet und bleibt bis dahin Rueckfall bei HTTP 400/404
  // (z. B. Azure ohne passendes Deployment). gpt-transcribe nimmt die Sprache
  // als Liste (`languages`), der Vorgaenger als einzelnes Feld (`language`).
  const url = `${z.baseURL.replace(/\/+$/, "")}/audio/transcriptions`;
  let status = 0;
  for (const modell of TRANSKRIPTION_MODELLE) {
    const form = new FormData();
    form.append("file", new Blob([new Uint8Array(wav)], { type: "audio/wav" }), "diktat.wav");
    form.append("model", modell.id);
    form.append(modell.sprachfeld, "de");
    const res = await fetch(url, {
      method: "POST",
      headers: { authorization: `Bearer ${z.apiKey}`, "x-ava-llm-channel": "chat", "x-ava-llm-quelle": "diktat" },
      body: form,
    });
    if (res.ok) {
      const j = (await res.json()) as { text?: string };
      return { text: (j.text ?? "").trim(), quelle: "openai" };
    }
    status = res.status;
    if (status !== 400 && status !== 404) break;
    const text = await res.text().catch(() => "");
    console.warn(`[diktat] ${modell.id} abgelehnt (HTTP ${status})${text ? `: ${text.slice(0, 200)}` : ""}`);
  }
  throw new Error(`Transkription fehlgeschlagen (${status}).`);
}
