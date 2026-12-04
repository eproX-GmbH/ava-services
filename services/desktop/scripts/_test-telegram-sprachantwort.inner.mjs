import assert from "node:assert/strict";
import S from "../src/main/telegram/sprachantwort.ts";
const { parseAntwortSteuerung } = S;
let fehler = 0;
const pruefe = (name, fn) => { try { fn(); console.log(`  ok   ${name}`); } catch (e) { fehler++; console.log(`  FEHL ${name}\n       ${e.message}`); } };
const p = (t) => parseAntwortSteuerung(t);
pruefe("einmal Sprachnachricht", () => {
  const r = p("Wie ist der Umsatz von Strategic IT? Gerne per Sprachnachricht antworten");
  assert.equal(r.modus, "sprache"); assert.equal(r.dauerhaft, false); assert.equal(r.bereinigt, "Wie ist der Umsatz von Strategic IT?");
});
pruefe("immer Sprachnachricht", () => {
  for (const t of ["Ab jetzt immer per Sprachnachricht", "Gerne immer per Sprachnachricht.", "bitte künftig als Sprachnachricht antworten"]) {
    const r = p(t); assert.equal(r.modus, "sprache", t); assert.equal(r.dauerhaft, true, t); assert.equal(r.bereinigt, "", t);
  }
});
pruefe("einmal Text, immer Text", () => {
  const a = p("Was macht die Firma? Gerne per Textnachricht"); assert.equal(a.modus, "text"); assert.equal(a.dauerhaft, false); assert.equal(a.bereinigt, "Was macht die Firma?");
  const b = p("Gerne immer per Textnachricht"); assert.equal(b.modus, "text"); assert.equal(b.dauerhaft, true); assert.equal(b.bereinigt, "");
});
pruefe("keine Anweisung", () => {
  for (const t of ["Schick mir die Kontakte von Betzemeier", "Text der Ausschreibung bitte zusammenfassen", "Wer ist Ansprechpartner?"]) {
    const r = p(t); assert.equal(r.modus, null, t); assert.equal(r.bereinigt, t.trim(), t);
  }
});
pruefe("Anweisung in Klammern und mit Komma", () => {
  const r = p("Zeig mir offene Stellen bei Lufthansa (gerne als Sprachnachricht)"); assert.equal(r.modus, "sprache"); assert.equal(r.bereinigt, "Zeig mir offene Stellen bei Lufthansa");
  const s = p("Umsatz 2024, bitte per Audio"); assert.equal(s.modus, "sprache"); assert.equal(s.bereinigt, "Umsatz 2024");
});

// ---- Umbau 2026-12: Vorlesen ueber die Realtime API, OGG-Verpackung ----------
import V from "../src/main/telegram/vorlesen.ts";
import O from "../src/main/telegram/ogg-opus.ts";
const { sprachantwortErzeugen } = S;
const { vorlesen, wortlautTreue, wortlautPasst, verbrauchAus, VORLESE_RATE } = V;
const { oggOpusVerpacken, oggCrc, oggAusKodierErgebnis, opusKodierSkript } = O;
const pruefeAsync = async (name, fn) => { try { await fn(); console.log(`  ok   ${name}`); } catch (e) { fehler++; console.log(`  FEHL ${name}\n       ${e.message}`); } };

const TEXT = "Die Betzemeier Automotive Software GmbH hat 2024 rund 12,5 Millionen Euro umgesetzt. Geschäftsführer ist Thomas Betzemeier. Soll ich dir die Kontakte dazu heraussuchen?";

pruefe("Wortlaut: wortgetreu, Zahlen ausgesprochen", () => {
  const g = "Die Betzemeier Automotive Software GmbH hat zweitausendvierundzwanzig rund zwölf Komma fünf Millionen Euro umgesetzt. Geschäftsführer ist Thomas Betzemeier. Soll ich dir die Kontakte dazu heraussuchen?";
  const t = wortlautTreue(TEXT, g);
  assert.ok(t.deckung >= 0.95, `Deckung ${t.deckung}`); assert.equal(wortlautPasst(TEXT, g), true);
});
pruefe("Wortlaut: beantwortet statt vorgelesen", () => {
  assert.equal(wortlautPasst(TEXT, "Ja gerne, ich suche dir die Kontakte heraus. Einen Moment bitte."), false);
});
pruefe("Wortlaut: gekürzt", () => {
  assert.equal(wortlautPasst(TEXT, "Die Betzemeier Automotive Software GmbH hat rund zwölf Millionen Euro umgesetzt."), false);
});
pruefe("Wortlaut: mit Einleitung und Nachsatz zu lang", () => {
  const g = "Natürlich, hier ist der Text, den du mir geschickt hast, ich lese ihn dir jetzt gerne einmal komplett vor. " + TEXT + " Das war der ganze Text, sag mir gern Bescheid, wenn ich noch etwas anderes für dich vorlesen oder heraussuchen soll.";
  assert.equal(wortlautPasst(TEXT, g), false);
});
pruefe("Wortlaut: ohne Mitschrift oder zu kurz kein Urteil", () => {
  assert.equal(wortlautTreue(TEXT, ""), null); assert.equal(wortlautPasst(TEXT, ""), true);
  assert.equal(wortlautTreue("Ja, gern.", "Nein."), null);
});
pruefe("Verbrauch aus response.done", () => {
  const u = verbrauchAus({ input_tokens: 120, output_tokens: 640, input_token_details: { text_tokens: 120, audio_tokens: 0, cached_tokens_details: { text_tokens: 10 } }, output_token_details: { text_tokens: 40, audio_tokens: 600 } });
  assert.deepEqual(u, { inputTokens: 120, outputTokens: 640, inputTextTokens: 120, inputAudioTokens: 0, outputTextTokens: 40, outputAudioTokens: 600, cachedTextTokens: 10, cachedAudioTokens: 0 });
  assert.equal(verbrauchAus(null), null);
});

// Nachgestellte Realtime-Sitzung: Server-Ereignisse in der dokumentierten Reihenfolge.
function falscherSocket(drehbuch) {
  const gesendet = [];
  let url = null, kopf = null;
  const fabrik = (u, h) => {
    url = u; kopf = h;
    const hoerer = { open: [], message: [], error: [], close: [] };
    const melde = (e) => setTimeout(() => hoerer.message.forEach((f) => f({ data: JSON.stringify(e) })), 0);
    setTimeout(() => melde({ type: "session.created" }), 0);
    return {
      send: (roh) => { const e = JSON.parse(roh); gesendet.push(e); for (const antwort of drehbuch(e) ?? []) melde(antwort); },
      close: () => { setTimeout(() => hoerer.close.forEach((f) => f({ code: 1000 })), 0); },
      addEventListener: (art, fn) => hoerer[art].push(fn),
    };
  };
  return { fabrik, gesendet, url: () => url, kopf: () => kopf };
}
const ton = (sek) => Buffer.alloc(VORLESE_RATE * 2 * sek, 1).toString("base64");
const praegeFetch = (aufrufe, status = 200) => async (u, init) => { aufrufe.push({ u, init }); return new Response(status === 200 ? JSON.stringify({ value: "ek_probe", expires_at: 1 }) : "nein", { status }); };
const zugang = { apiKey: "sk-probe", baseURL: "https://api.openai.com/v1/" };

await pruefeAsync("Vorlesen: Sitzung, Ereignisfolge, Ton und Mitschrift", async () => {
  const aufrufe = [];
  const s = falscherSocket((e) => {
    if (e.type === "session.update") return [{ type: "session.updated" }];
    if (e.type === "response.create") return [
      { type: "response.output_audio.delta", delta: ton(1) }, { type: "response.output_audio.delta", delta: ton(1) },
      { type: "response.output_audio_transcript.done", transcript: "Hallo Joyce." },
      { type: "response.done", response: { status: "completed", usage: { input_tokens: 50, output_tokens: 200 } } },
    ];
  });
  const r = await vorlesen({ text: "Hallo Joyce.", zugang, stimme: "marin", sicherheitsKennung: "abc", fetchImpl: praegeFetch(aufrufe), socket: s.fabrik });
  assert.equal(aufrufe[0].u, "https://api.openai.com/v1/realtime/client_secrets");
  const body = JSON.parse(aufrufe[0].init.body);
  assert.equal(body.session.type, "realtime"); assert.equal(body.session.model, "gpt-realtime-2.1-mini"); assert.equal(body.session.audio.output.voice, "marin");
  assert.equal(aufrufe[0].init.headers.authorization, "Bearer sk-probe"); assert.equal(aufrufe[0].init.headers["OpenAI-Safety-Identifier"], "abc");
  assert.equal(s.url(), "wss://api.openai.com/v1/realtime?model=gpt-realtime-2.1-mini"); assert.equal(s.kopf().authorization, "Bearer ek_probe");
  assert.deepEqual(s.gesendet.map((e) => e.type), ["session.update", "conversation.item.create", "response.create"]);
  assert.equal(s.gesendet[0].session.audio.input.turn_detection, null); assert.deepEqual(s.gesendet[0].session.audio.output.format, { type: "audio/pcm", rate: 24000 });
  assert.match(s.gesendet[1].item.content[0].text, /Hallo Joyce\.$/); assert.deepEqual(s.gesendet[2].response.output_modalities, ["audio"]);
  assert.equal(r.pcm.length, VORLESE_RATE * 2 * 2); assert.equal(r.gesprochen, "Hallo Joyce."); assert.equal(r.model, "gpt-realtime-2.1-mini"); assert.equal(r.usage.output_tokens, 200);
});
await pruefeAsync("Vorlesen: Mini abgelehnt (HTTP 400) → großes Modell", async () => {
  const aufrufe = [];
  let n = 0;
  const f = async (u, init) => { aufrufe.push(JSON.parse(init.body).session.model); n += 1; return new Response(n === 1 ? "model not found" : JSON.stringify({ value: "ek" }), { status: n === 1 ? 400 : 200 }); };
  const s = falscherSocket((e) => e.type === "session.update" ? [{ type: "session.updated" }] : e.type === "response.create" ? [{ type: "response.output_audio.delta", delta: ton(1) }, { type: "response.done", response: { status: "completed" } }] : []);
  const r = await vorlesen({ text: "Test", zugang, stimme: "marin", fetchImpl: f, socket: s.fabrik });
  assert.deepEqual(aufrufe, ["gpt-realtime-2.1-mini", "gpt-realtime-2.1"]); assert.equal(r.model, "gpt-realtime-2.1");
});
await pruefeAsync("Vorlesen: Fehler-Ereignis, leerer Ton, Schlüssel abgelehnt", async () => {
  const s1 = falscherSocket((e) => e.type === "session.update" ? [{ type: "error", error: { message: "invalid session" } }] : []);
  await assert.rejects(vorlesen({ text: "x", zugang, stimme: "marin", fetchImpl: praegeFetch([]), socket: s1.fabrik }), /invalid session/);
  const s2 = falscherSocket((e) => e.type === "session.update" ? [{ type: "session.updated" }] : e.type === "response.create" ? [{ type: "response.done", response: { status: "completed" } }] : []);
  await assert.rejects(vorlesen({ text: "x", zugang, stimme: "marin", fetchImpl: praegeFetch([]), socket: s2.fabrik }), /ohne Ton/);
  await assert.rejects(vorlesen({ text: "x", zugang, stimme: "marin", fetchImpl: praegeFetch([], 401), socket: s2.fabrik }), /HTTP 401/);
});

await pruefeAsync("Sprachantwort: abweichender Wortlaut → zweiter Versuch, Verbrauch für beide", async () => {
  const gemeldet = [];
  let n = 0;
  const lesen = async () => { n += 1; return { pcm: Buffer.alloc(4800), rate: 24000, gesprochen: n === 1 ? "Ja klar, mache ich sofort für dich." : TEXT, model: "gpt-realtime-2.1-mini", latencyMs: 5, usage: { input_tokens: 10, output_tokens: 20 } }; };
  const ogg = await sprachantwortErzeugen(TEXT, { zugang, kodieren: async (pcm, rate) => Buffer.from(`ogg:${pcm.length}:${rate}`), verbrauchMelden: (v) => { gemeldet.push(v); }, vorlesenImpl: lesen });
  assert.equal(ogg.toString(), "ogg:4800:24000"); assert.equal(n, 2); assert.equal(gemeldet.length, 2); assert.equal(gemeldet[0].usage.outputTokens, 20);
});
await pruefeAsync("Sprachantwort: zweimal abweichend oder Kodieren scheitert → Fehler (Aufrufer schickt Text)", async () => {
  const falsch = async () => ({ pcm: Buffer.alloc(4800), rate: 24000, gesprochen: "Das beantworte ich dir gern ganz anders.", model: "m", latencyMs: 1, usage: null });
  await assert.rejects(sprachantwortErzeugen(TEXT, { zugang, kodieren: async () => Buffer.from("x"), vorlesenImpl: falsch }), /nicht wortgetreu/);
  const richtig = async () => ({ pcm: Buffer.alloc(4800), rate: 24000, gesprochen: TEXT, model: "m", latencyMs: 1, usage: null });
  await assert.rejects(sprachantwortErzeugen(TEXT, { zugang, kodieren: async () => null, vorlesenImpl: richtig }), /nicht kodiert/);
  await assert.rejects(sprachantwortErzeugen("   ", { zugang, kodieren: async () => Buffer.from("x"), vorlesenImpl: richtig }), /leerer Text/);
});

// OGG-Datei in Seiten zerlegen und pruefen.
function seiten(ogg) {
  const aus = [];
  let o = 0;
  while (o < ogg.length) {
    assert.equal(ogg.subarray(o, o + 4).toString("latin1"), "OggS", `Seite bei ${o}`);
    const nSeg = ogg[o + 26];
    const laenge = [...ogg.subarray(o + 27, o + 27 + nSeg)].reduce((a, b) => a + b, 0);
    const ende = o + 27 + nSeg + laenge;
    const kopie = Buffer.from(ogg.subarray(o, ende));
    const crc = kopie.readUInt32LE(22); kopie.writeUInt32LE(0, 22);
    assert.equal(oggCrc(kopie), crc, "Prüfsumme");
    aus.push({ typ: ogg[o + 5], position: ogg.readBigInt64LE(o + 6), nummer: ogg.readUInt32LE(o + 18), segmente: nSeg, daten: ogg.subarray(o + 27 + nSeg, ende) });
    o = ende;
  }
  return aus;
}
pruefe("OGG: Prüfsumme nach RFC 3533", () => {
  // Bekannter Wert: CRC-32/MPEG-2-Polynom ohne Spiegelung und Startwert 0 ueber "123456789".
  assert.equal(oggCrc(Buffer.from("123456789")), 0x89a1897f);
});
pruefe("OGG: Kopf, Tags, Seiten, Positionen, Ende", () => {
  const pakete = Array.from({ length: 120 }, (_, i) => Uint8Array.from([0xf8, i & 0xff, 7]));
  const abtastwerte = 24000 * 2 + 300; // 2,0125 s → 101 Rahmen noetig, 120 geliefert: Position wird am Ende gekappt
  const ogg = oggOpusVerpacken({ pakete, rahmenMs: 20, abtastwerte, rate: 24000 });
  const s = seiten(ogg);
  assert.equal(s.length, 2 + 3); assert.deepEqual(s.map((x) => x.nummer), [0, 1, 2, 3, 4]);
  assert.equal(s[0].typ, 0x02); assert.equal(s[0].daten.subarray(0, 8).toString("latin1"), "OpusHead"); assert.equal(s[0].daten.length, 19);
  assert.equal(s[0].daten[9], 1); assert.equal(s[0].daten.readUInt16LE(10), 312); assert.equal(s[0].daten.readUInt32LE(12), 24000);
  assert.equal(s[1].daten.subarray(0, 8).toString("latin1"), "OpusTags");
  assert.equal(s[2].segmente, 50); assert.equal(s[2].position, 48000n); assert.equal(s[3].position, 96000n);
  assert.equal(s[4].typ, 0x04); assert.equal(s[4].segmente, 20); assert.equal(s[4].position, BigInt(312 + (abtastwerte * 2)));
  assert.equal(s[2].daten.length, 150);
});
pruefe("OGG: Kopf des Kodierers wird übernommen, große Pakete in Segmente geteilt", () => {
  const kopf = Buffer.from("4f7075734865616401019c00c05d0000000000", "hex");
  const gross = new Uint8Array(600).fill(9);
  const s = seiten(oggOpusVerpacken({ pakete: [gross, Uint8Array.from([0xf8])], rahmenMs: 20, abtastwerte: 960, rate: 24000, kopf }));
  assert.equal(s[0].daten.toString("hex"), kopf.toString("hex")); assert.equal(s[2].segmente, 4); assert.equal(s[2].position, 1920n);
  assert.throws(() => oggOpusVerpacken({ pakete: [], rahmenMs: 20, abtastwerte: 1, rate: 24000 }), /keine Opus-Pakete/);
});
pruefe("OGG: Ergebnis des Fenster-Skripts", () => {
  const a = Uint8Array.from([0xf8, 1, 2]), b = Uint8Array.from([0xf8, 3]);
  const r = { b64: Buffer.concat([a, b]).toString("base64"), laengen: [3, 2], kopf: null, fehler: null };
  const s = seiten(oggAusKodierErgebnis(r, 960, 24000));
  assert.equal(s[2].daten.toString("hex"), "f80102f803");
  assert.throws(() => oggAusKodierErgebnis({ fehler: "WebCodecs nicht verfuegbar" }, 1, 24000), /WebCodecs/);
  assert.throws(() => oggAusKodierErgebnis({ b64: "AAAA", laengen: [9] }, 1, 24000), /passen nicht/);
  assert.match(opusKodierSkript("AAAA", 24000), /sampleRate: rate/);
});

console.log(fehler === 0 ? "Telegram-Sprachantwort-Tests ok" : `${fehler} Fehler`);
process.exit(fehler === 0 ? 0 : 1);
