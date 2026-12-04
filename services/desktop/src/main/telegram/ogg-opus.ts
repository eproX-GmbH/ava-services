// Opus-Pakete in eine OGG-Datei verpacken (RFC 3533, RFC 7845).
//
// Gebraucht fuer die Telegram-Sprachantwort: Die Realtime API liefert rohes
// PCM, Telegram zeigt eine Sprachnachricht nur fuer OGG/Opus (oder MP3/M4A)
// an. Das Kodieren uebernimmt Chromium (WebCodecs im versteckten Fenster,
// siehe audio.ts) oder ffmpeg auf dem Server; dieses Modul baut nur den
// Behaelter und hat keine Abhaengigkeiten, damit es ohne Electron pruefbar
// bleibt.

/** Opus rechnet Positionen im Behaelter immer in 48-kHz-Abtastwerten. */
const OPUS_TAKT = 48_000;
/** Vorlauf des Kodierers, falls der Kodierer keinen eigenen Kopf liefert (6,5 ms). */
const VORLAUF_STANDARD = 312;
/** Pakete je Seite: 50 × 20 ms = 1 s; weit unter den 255 Segmenten je Seite. */
const PAKETE_JE_SEITE = 50;

const CRC_TABELLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let r = i << 24;
    for (let j = 0; j < 8; j++) r = r & 0x80000000 ? (r << 1) ^ 0x04c11db7 : r << 1;
    t[i] = r >>> 0;
  }
  return t;
})();

/** OGG-Pruefsumme: CRC-32 mit Polynom 0x04C11DB7, Startwert 0, ungespiegelt. */
export function oggCrc(daten: Uint8Array): number {
  let crc = 0;
  for (let i = 0; i < daten.length; i++) crc = ((crc << 8) ^ CRC_TABELLE[((crc >>> 24) ^ daten[i]!) & 0xff]!) >>> 0;
  return crc >>> 0;
}

function seite(a: { pakete: Uint8Array[]; position: bigint; serie: number; nummer: number; anfang?: boolean; ende?: boolean }): Buffer {
  const segmente: number[] = [];
  for (const p of a.pakete) {
    let rest = p.length;
    while (rest >= 255) { segmente.push(255); rest -= 255; }
    segmente.push(rest);
  }
  if (segmente.length > 255) throw new Error("zu viele Segmente fuer eine OGG-Seite");
  const laenge = a.pakete.reduce((s, p) => s + p.length, 0);
  const buf = Buffer.alloc(27 + segmente.length + laenge);
  buf.write("OggS", 0, "latin1");
  buf[4] = 0;
  buf[5] = (a.anfang ? 0x02 : 0) | (a.ende ? 0x04 : 0);
  buf.writeBigInt64LE(a.position, 6);
  buf.writeUInt32LE(a.serie >>> 0, 14);
  buf.writeUInt32LE(a.nummer >>> 0, 18);
  buf.writeUInt32LE(0, 22);
  buf[26] = segmente.length;
  let o = 27;
  for (const s of segmente) buf[o++] = s;
  for (const p of a.pakete) { buf.set(p, o); o += p.length; }
  buf.writeUInt32LE(oggCrc(buf), 22);
  return buf;
}

function opusKopf(vorlauf: number, rate: number): Buffer {
  const b = Buffer.alloc(19);
  b.write("OpusHead", 0, "latin1");
  b[8] = 1; // Version
  b[9] = 1; // Kanaele
  b.writeUInt16LE(vorlauf, 10);
  b.writeUInt32LE(rate, 12); // Abtastrate der Quelle, nur zur Information
  b.writeInt16LE(0, 16); // Ausgangsverstaerkung
  b[18] = 0; // Kanalzuordnung: mono/stereo
  return b;
}

function opusTags(): Buffer {
  const hersteller = Buffer.from("AVA", "utf8");
  const b = Buffer.alloc(8 + 4 + hersteller.length + 4);
  b.write("OpusTags", 0, "latin1");
  b.writeUInt32LE(hersteller.length, 8);
  hersteller.copy(b, 12);
  b.writeUInt32LE(0, 12 + hersteller.length);
  return b;
}

export interface OggOpusEingabe {
  /** Opus-Pakete in Abspielreihenfolge, eines je Rahmen. */
  pakete: Uint8Array[];
  /** Dauer eines Pakets in Millisekunden (Kodierer-Einstellung). */
  rahmenMs: number;
  /** Laenge des Tons in Abtastwerten der Quelle, zum Abschneiden der Fuellung am Ende. */
  abtastwerte: number;
  /** Abtastrate der Quelle (z. B. 24000). */
  rate: number;
  /** Kopf des Kodierers ("OpusHead…"), falls er einen liefert; sonst wird einer gebaut. */
  kopf?: Uint8Array | null;
}

/** Mono-Opus-Pakete zu einer abspielbaren OGG-Datei zusammensetzen. */
export function oggOpusVerpacken(e: OggOpusEingabe): Buffer {
  if (e.pakete.length === 0) throw new Error("keine Opus-Pakete");
  if (!(e.rahmenMs > 0) || !(e.rate > 0)) throw new Error("ungueltige Rahmendauer oder Abtastrate");
  const kopfVomKodierer = e.kopf && e.kopf.length >= 19 && Buffer.from(e.kopf.subarray(0, 8)).toString("latin1") === "OpusHead" ? Buffer.from(e.kopf) : null;
  const kopf = kopfVomKodierer ?? opusKopf(VORLAUF_STANDARD, e.rate);
  const vorlauf = kopf.readUInt16LE(10);
  const jePaket = Math.round((OPUS_TAKT * e.rahmenMs) / 1000);
  const gesamt = BigInt(vorlauf) + BigInt(Math.round((e.abtastwerte * OPUS_TAKT) / e.rate));
  const serie = (Date.now() ^ (e.pakete.length * 2654435761)) >>> 0;

  const teile: Buffer[] = [];
  let nummer = 0;
  teile.push(seite({ pakete: [kopf], position: 0n, serie, nummer: nummer++, anfang: true }));
  teile.push(seite({ pakete: [opusTags()], position: 0n, serie, nummer: nummer++ }));
  let position = 0n;
  for (let i = 0; i < e.pakete.length; i += PAKETE_JE_SEITE) {
    const gruppe = e.pakete.slice(i, i + PAKETE_JE_SEITE);
    position += BigInt(jePaket * gruppe.length);
    const letzte = i + PAKETE_JE_SEITE >= e.pakete.length;
    // Die letzte Seite traegt die wahre Laenge; Abspieler schneiden damit die Fuellung des letzten Rahmens ab.
    const pos = letzte && gesamt < position ? gesamt : position;
    teile.push(seite({ pakete: gruppe, position: pos, serie, nummer: nummer++, ende: letzte }));
  }
  return Buffer.concat(teile);
}

/** Rahmendauer, mit der das versteckte Fenster kodiert. */
export const OPUS_RAHMEN_MS = 20;

/**
 * Skript fuer das versteckte Fenster: PCM (16 Bit, mono, little-endian,
 * base64) mit Chromiums Opus-Kodierer (WebCodecs) in Pakete wandeln.
 * Ergebnis: { b64, laengen, kopf, fehler } — alle Pakete hintereinander als
 * base64, ihre Laengen, der Kopf des Kodierers (base64 oder null).
 * WebCodecs gibt es nur in sicherem Kontext: die Seite muss per file:// oder
 * https geladen sein, eine data:-Seite reicht nicht.
 */
export function opusKodierSkript(pcmB64: string, rate: number): string {
  return `(async () => {
    try {
      if (typeof AudioEncoder !== "function") return { fehler: "WebCodecs nicht verfuegbar" };
      const bin = atob(${JSON.stringify(pcmB64)});
      const bytes = new Uint8Array(bin.length - (bin.length % 2));
      for (let i = 0; i < bytes.length; i++) bytes[i] = bin.charCodeAt(i);
      const pcm = new Int16Array(bytes.buffer);
      const rate = ${Math.round(rate)};
      const cfg = { codec: "opus", sampleRate: rate, numberOfChannels: 1, bitrate: 32000, opus: { frameDuration: ${OPUS_RAHMEN_MS * 1000}, application: "voip" } };
      if (!(await AudioEncoder.isConfigSupported(cfg)).supported) return { fehler: "Opus mit " + rate + " Hz nicht unterstuetzt" };
      const pakete = [];
      let kopf = null;
      let fehler = null;
      const enc = new AudioEncoder({
        output: (chunk, meta) => {
          const b = new Uint8Array(chunk.byteLength);
          chunk.copyTo(b);
          pakete.push(b);
          const d = meta && meta.decoderConfig && meta.decoderConfig.description;
          if (d && !kopf) kopf = new Uint8Array(d instanceof ArrayBuffer ? d : d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength));
        },
        error: (e) => { fehler = String(e && e.message || e); },
      });
      enc.configure(cfg);
      const STUECK = rate; // eine Sekunde je AudioData
      for (let i = 0; i < pcm.length; i += STUECK) {
        const teil = pcm.subarray(i, Math.min(pcm.length, i + STUECK));
        const data = new AudioData({ format: "s16", sampleRate: rate, numberOfFrames: teil.length, numberOfChannels: 1, timestamp: Math.round((i / rate) * 1e6), data: teil });
        enc.encode(data);
        data.close();
      }
      await enc.flush();
      enc.close();
      if (fehler) return { fehler };
      const b64 = (u8) => { let s = ""; const CH = 0x8000; for (let i = 0; i < u8.length; i += CH) s += String.fromCharCode.apply(null, u8.subarray(i, i + CH)); return btoa(s); };
      const gesamt = new Uint8Array(pakete.reduce((n, p) => n + p.length, 0));
      let o = 0;
      for (const p of pakete) { gesamt.set(p, o); o += p.length; }
      return { b64: b64(gesamt), laengen: pakete.map((p) => p.length), kopf: kopf ? b64(kopf) : null, fehler: null };
    } catch (e) {
      return { fehler: String(e && e.message || e) };
    }
  })()`;
}

/** Ergebnis von `opusKodierSkript` zu einer OGG-Datei zusammensetzen. */
export function oggAusKodierErgebnis(r: unknown, abtastwerte: number, rate: number): Buffer {
  const e = (r ?? {}) as { b64?: unknown; laengen?: unknown; kopf?: unknown; fehler?: unknown };
  if (typeof e.fehler === "string" && e.fehler) throw new Error(e.fehler);
  if (typeof e.b64 !== "string" || !Array.isArray(e.laengen) || e.laengen.length === 0) throw new Error("Kodierer lieferte keine Pakete");
  const alle = Buffer.from(e.b64, "base64");
  const pakete: Uint8Array[] = [];
  let o = 0;
  for (const l of e.laengen) {
    if (typeof l !== "number" || !Number.isInteger(l) || l <= 0 || o + l > alle.length) throw new Error("Paketlaengen passen nicht zu den Daten");
    pakete.push(alle.subarray(o, o + l));
    o += l;
  }
  return oggOpusVerpacken({ pakete, rahmenMs: OPUS_RAHMEN_MS, abtastwerte, rate, kopf: typeof e.kopf === "string" ? Buffer.from(e.kopf, "base64") : null });
}
