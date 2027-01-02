// App-Kanal gegen einen nachgebauten Orchestrator: Abo, Senden, Warteschlange,
// Abbrechen, Gesprächsansicht, Teil-Upload; dazu die echte Anhang-Aufbereitung.
import { EventEmitter } from "node:events";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const load = async (p) => {
  const m = await import(p);
  return m.default && typeof m.default === "object" && Object.keys(m.default).length > 0 ? m.default : m;
};
const { AppKanal, nichtBereitText } = await load("../src/core/relais/app-kanal.ts");
const { AttachmentStore } = await load("../src/main/agent/attachment-store.ts");
const { anhangAufbereiten } = await load("../src/main/app/anhang.ts");
const { bildVerkleinern } = await load("../src/main/app/bild.ts");
const XLSX = (await import("xlsx")).default ?? (await import("xlsx"));

let fehler = 0;
const ok = (b, t) => { console.log(`${b ? "✓" : "✗"} ${t}`); if (!b) fehler++; };

class FakeAgent extends EventEmitter {
  constructor() { super(); this.inFlight = null; this.conv = null; this.gesendet = []; this.antworten = []; this.abgebrochen = []; }
  getStatus() { return { ready: true, model: "m", ollamaHost: null, inFlightRequestId: this.inFlight, inFlightConversationId: this.conv, errorMessage: null }; }
  send(input) { if (this.inFlight) throw new Error("Another request is already in flight."); this.inFlight = `r${this.gesendet.length + 1}`; this.conv = input.conversationId; this.gesendet.push(input); this.emit("status", this.getStatus()); return { requestId: this.inFlight }; }
  fertig() { this.inFlight = null; this.conv = null; this.emit("status", this.getStatus()); }
  abort(id) { this.abgebrochen.push(id); }
  answerChoice(c, v) { this.antworten.push([c, v]); }
  getPendingPrompts() { return []; }
}
const agent = new FakeAgent();
const frames = [];
let heuteEintraege = ["h1", "h2"];
const heuteRueck = [];
let uploadBytes = null;
const bildKanten = [];
let arbeitet = false;
const kanal = new AppKanal({
  agent,
  gespraeche: {
    list: () => [{ conversationId: "c1", modifiedAt: 0, label: "Test" }],
    load: () => [
      { id: "1", role: "user", content: "Hallo", createdAt: 0, images: [{ base64: "AAAA", mimeType: "image/png", filename: "x.png" }] },
      { id: "2", role: "assistant", content: "", createdAt: 1, toolCalls: [{ id: "t", name: "company_search", args: {} }] },
      { id: "3", role: "tool", content: "riesig", createdAt: 2 },
      { id: "4", role: "assistant", content: "Antwort", createdAt: 3 },
    ],
    delete: () => true,
  },
  senden: (f) => frames.push(f),
  instanzName: () => "Test-AVA",
  verarbeitet: () => arbeitet,
  extras: {
    anhang: async (i) => { uploadBytes = i.bytes; return { id: "att-1", marker: "[attachment]" }; },
    bild: (b, kante) => { bildKanten.push(kante); return bildVerkleinern(b, kante); },
    // Heute-Liste (docs/PLAN_DASHBOARD.md, H7): nachgebaut, die echte Logik prueft test-heute.
    heute: {
      liste: () => ({ eintraege: heuteEintraege.map((id) => ({ id })), wartend: heuteEintraege.length, stand: null, startansicht: true }),
      anrufeSpaeter: (e) => (Array.isArray(e.ids) && e.ids.length && e.bis ? { verschoben: e.ids.length, nichtMehrOffen: 0, wiederAb: e.bis, liste: { eintraege: [], wartend: 0 } } : null),
      zuruecknehmen: (schritt) => { heuteRueck.push(["zurueck", schritt]); return { eintraege: [{ id: "h1" }], wartend: 1 }; },
      ansicht: (a) => (a === "karten" || a === "liste" ? { eintraege: [], wartend: 0, ansicht: a } : null),
      rueckmeldung: (id, eingabe) => { heuteRueck.push([id, eingabe]); heuteEintraege = heuteEintraege.filter((x) => x !== id); return { eintraege: heuteEintraege.map((x) => ({ id: x })), wartend: heuteEintraege.length }; },
    },
  },
});

agent.emit("stream", { kind: "token", requestId: "x", conversationId: "c", messageId: "m", delta: "a" });
ok(frames.length === 0, "ohne Abo keine Frames");
await kanal.anfrage("abo", { an: true });
agent.emit("stream", { kind: "token", requestId: "x", conversationId: "c", messageId: "m", delta: "b" });
ok(frames.length === 1 && frames[0].kanal === "agent", "mit Abo werden Agent-Frames weitergereicht");

ok((await kanal.anfrage("stand", {})).verarbeitet === false, "Stand: keine laufende Verarbeitung");
arbeitet = true;
ok((await kanal.anfrage("stand", {})).verarbeitet === true, "Stand: laufende Verarbeitung wird gemeldet (Bedarfsbetrieb)");
arbeitet = false;
ok(kanal.ungenutzt() === false, "ohne Meldung des Gateways gilt die App als genutzt");
await kanal.anfrage("stand", { ungenutzt: true });
ok(kanal.ungenutzt() === true, "Gateway meldet Leerlauf: eigene Auffrischung setzt aus");
ok(kanal.ungenutzt(Date.now() + 13 * 60_000) === false, "Leerlauf verfällt ohne neue Meldung");
await kanal.anfrage("abo", { an: true });
ok(kanal.ungenutzt() === true, "Abo-Verlängerung zählt nicht als Nutzung");
await kanal.anfrage("stand", {});
ok(kanal.ungenutzt() === false, "jede Anfrage der App hebt den Leerlauf auf");

frames.length = 0;
const r1 = await kanal.anfrage("senden", { conversationId: "conv-123456", nachricht: "Hi" });
ok(r1.status === "gestartet" && agent.gesendet[0].quelle === "app", "Senden startet sofort mit Quelle app");
ok(frames.some((f) => f.kanal === "agent" && f.frame.kind === "user-message" && f.frame.source === "app"), "Nutzernachricht als Frame für alle Oberflächen");
ok(frames.some((f) => f.kanal === "app" && f.ereignis.art === "durchlauf" && f.ereignis.aktiv), "Durchlauf-Beginn gemeldet");

const r2 = await kanal.anfrage("senden", { conversationId: "conv-123456", nachricht: "Zweite" });
ok(r2.status === "wartet" && r2.position === 1, "beschäftigt → Warteschlange");
await kanal.anfrage("senden", { nachricht: "3" });
await kanal.anfrage("senden", { nachricht: "4" });
let voll = false;
try { await kanal.anfrage("senden", { nachricht: "5" }); } catch (e) { voll = e.code === "beschaeftigt"; }
ok(voll, "Warteschlange höchstens 3");

frames.length = 0;
agent.fertig();
ok(agent.gesendet.length === 2 && agent.gesendet[1].message === "Zweite", "nächste Nachricht startet automatisch");
ok(frames.some((f) => f.kanal === "app" && f.ereignis.art === "gestartet" && f.ereignis.warteId === r2.warteId), "Start aus der Warteschlange gemeldet");

const a1 = await kanal.anfrage("abbrechen", { requestId: "fremd" });
const a2 = await kanal.anfrage("abbrechen", { requestId: agent.inFlight });
ok(!a1.abgebrochen && a2.abgebrochen && agent.abgebrochen.length === 1, "Abbrechen nur den genannten Durchlauf");

await kanal.anfrage("antwort", { choiceId: "c", wert: "ja" });
ok(agent.antworten[0][1] === "ja", "Rückfrage-Antwort über answerChoice");

const g = await kanal.anfrage("gespraech", { conversationId: "c1" });
ok(g.nachrichten.length === 3 && !g.nachrichten.some((n) => n.rolle === "tool"), "Gespräch ohne Werkzeug-Rohdaten");
ok(!JSON.stringify(g).includes("AAAA") && g.nachrichten[0].bilder[0].filename === "x.png", "Bilddaten werden nicht übertragen");
ok(g.nachrichten[1].werkzeuge[0] === "company_search", "Werkzeugnamen bleiben sichtbar");

// Bilder einzeln nachladen (ohne Electron: Original)
const b1 = await kanal.anfrage("bild", { conversationId: "c1", messageId: "1", index: 0 });
ok(b1.base64 === "AAAA" && b1.mimeType === "image/png" && bildKanten[0] === 800, "Bild nachladen: Vorschau-Kante 800, ohne Electron das Original");
await kanal.anfrage("bild", { conversationId: "c1", messageId: "1", index: 0, gross: true });
ok(bildKanten[1] === 2048, "Großansicht fragt mit Kante 2048");
let ng = null;
try { await kanal.anfrage("bild", { conversationId: "c1", messageId: "1", index: 3 }); } catch (e) { ng = e.code; }
ok(ng === "nicht_gefunden", "unbekanntes Bild → nicht_gefunden");
let zg = null;
try { bildVerkleinern({ base64: "A".repeat(5_000_000), mimeType: "image/png" }, 800); } catch (e) { zg = e.message; }
ok(zg?.includes("zu groß"), "zu großes Original ohne Electron → Fehler statt Relais-Abbruch");

const daten = Buffer.from("Hallo Welt, das ist ein Test.".repeat(50));
const t1 = daten.subarray(0, 700).toString("base64");
const t2 = daten.subarray(700).toString("base64");
await kanal.anfrage("anhang_teil", { uploadId: "upload-123", index: 1, base64: t2 });
await kanal.anfrage("anhang_teil", { uploadId: "upload-123", index: 0, base64: t1 });
await kanal.anfrage("anhang_fertig", { uploadId: "upload-123", teile: 2, filename: "a.txt" });
ok(uploadBytes && Buffer.from(uploadBytes).equals(daten), "Teil-Upload wird in richtiger Reihenfolge zusammengesetzt");

let nv = false;
try { await kanal.anfrage("meldungen", {}); } catch (e) { nv = e.code === "nicht_verfuegbar"; }
ok(nv, "fehlende Fähigkeit → nicht_verfuegbar");

// Echte Anhang-Aufbereitung
const store = new AttachmentStore(mkdtempSync(join(tmpdir(), "ava-anhang-")));
const csv = await anhangAufbereiten(store, { filename: "firmen.csv", bytes: new Uint8Array(Buffer.from("Name;Ort\nHettich;Kirchlengern\nMiele;Gütersloh\n")) });
ok(csv.typ === "tabelle" && csv.marker.includes("Columns:") && csv.marker.includes(`id: ${csv.id}`), "CSV → Tabellen-Marker mit Handle");
const wb = XLSX.utils.book_new();
XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([["Firma", "Stadt"], ["A GmbH", "Bielefeld"]]), "Liste");
const xlsx = await anhangAufbereiten(store, { filename: "liste.xlsx", bytes: new Uint8Array(XLSX.write(wb, { type: "buffer", bookType: "xlsx" })) });
ok(xlsx.marker.includes('Sheet "Liste" (1 data row)') && xlsx.marker.includes('"A GmbH"'), "Excel → Blatt, Spalten, Musterzeile");
const txt = await anhangAufbereiten(store, { filename: "notiz.md", bytes: new Uint8Array(Buffer.from("# Notiz\nWichtiger Kunde")) });
ok(txt.typ === "text" && txt.marker.includes("Kurzansicht:"), "Text → Kurzansicht");
ok(store.get(txt.id)?.seiten?.[0]?.includes("Wichtiger Kunde"), "Datei-Handle für datei_lesen abgelegt");

// Lauf aus der App ohne Abo (Abo-Meldung des Gateways blieb aus, z. B. direkt nach dem
// Neuverbinden des Relais): Frames DIESES Laufs gehen trotzdem raus, fremde nicht.
agent.fertig(); agent.fertig(); agent.fertig(); // Warteschlange ("3", "4") abarbeiten
ok(agent.inFlight === null, "Warteschlange leer");
await kanal.anfrage("abo", { an: false });
frames.length = 0;
const r0 = await kanal.anfrage("senden", { conversationId: "conv-123456", nachricht: "Ohne Abo" });
ok(frames.some((f) => f.kanal === "agent" && f.frame.kind === "user-message"), "Anfrage der App verlängert das Abo: Nutzernachricht kommt an");
await kanal.anfrage("abo", { an: false });
frames.length = 0;
agent.emit("stream", { kind: "token", requestId: r0.requestId, conversationId: "conv-123456", messageId: "m", delta: "x" });
agent.emit("stream", { kind: "token", requestId: "fremd", conversationId: "c", messageId: "m2", delta: "y" });
ok(frames.length === 1 && frames[0].frame.requestId === r0.requestId, "ohne Abo: Frames des App-Laufs ja, fremde nein");
frames.length = 0;
agent.fertig();
ok(frames.some((f) => f.kanal === "app" && f.ereignis.art === "durchlauf" && !f.ereignis.aktiv), "ohne Abo: Ende des App-Laufs gemeldet");

// Nicht bereit: nie die technische Meldung des Anbieters (Befund 2026-11-24, „Ollama is starting.“).
{
  const server = nichtBereitText("Ollama is starting.", "server");
  ok(server.code === "kein_modell" && /Modell wählen/.test(server.text) && !/Ollama/.test(server.text), "Server ohne Modell: Hinweis auf „Modell wählen“, kein Ollama-Text");
  const desktop = nichtBereitText("Ollama is starting.", "desktop");
  ok(desktop.code === "startet" && /startet noch/.test(desktop.text), "Desktop: lokales Modell startet noch");
  const ohne = nichtBereitText("OpenAI API key not set.", "desktop");
  ok(ohne.code === "kein_modell" && /KI & Kosten/.test(ohne.text) && !/API key/.test(ohne.text), "Desktop ohne Zugang: Hinweis auf die Einstellungen, kein englischer Text");
}

{
  // Heute-Liste ueber den App-Kanal: Liste lesen, Rueckmeldung geben, Ereignis bei Aenderung.
  await kanal.anfrage("abo", { an: true });
  const l = await kanal.anfrage("heute", {});
  ok(l.wartend === 2 && l.eintraege.length === 2, "Heute-Liste: Anfrage liefert die Liste");
  const nach = await kanal.anfrage("heute_rueckmeldung", { id: "h1", rueckmeldung: { art: "erledigt" } });
  ok(nach.wartend === 1 && heuteRueck.length === 1 && heuteRueck[0][0] === "h1" && heuteRueck[0][1].art === "erledigt", "Heute-Liste: Rückmeldung kommt mit Eintrag und Art an");
  const vorher = frames.length;
  const alle = await kanal.anfrage("heute_anrufe_spaeter", { ids: ["h1", "h2"], bis: "2027-01-02T00:00:00.000Z" });
  ok(alle.verschoben === 2 && alle.liste.wartend === 0, "Heute-Liste: alle Anrufe auf morgen mit einer Anfrage");
  const leer = await kanal.anfrage("heute_anrufe_spaeter", {}).then(() => null, (e) => e);
  ok(leer?.code === "ungueltig", "Heute-Liste: Verschieben ohne Anrufe wird abgelehnt");
  const karten = await kanal.anfrage("heute_ansicht", { ansicht: "karten" });
  ok(karten.ansicht === "karten", "Heute-Liste: Ansicht umstellen");
  const falsch = await kanal.anfrage("heute_ansicht", { ansicht: "kreis" }).then(() => null, (e) => e);
  ok(falsch?.code === "ungueltig", "Heute-Liste: unbekannte Ansicht wird abgelehnt");
  const zurueck = await kanal.anfrage("heute_zuruecknehmen", { schritt: "s1" });
  ok(zurueck.wartend === 1 && heuteRueck.at(-1)[1] === "s1", "Heute-Liste: letzten Schritt zurücknehmen");
  kanal.heuteGeaendert();
  const ereignis = frames.slice(vorher).find((f) => f.kanal === "app" && f.ereignis.art === "heute");
  ok(ereignis && ereignis.ereignis.wartend === 1, "Heute-Liste: Ereignis mit der Zahl der wartenden Einträge");
}

console.log(fehler ? `\n${fehler} Fehler` : "\nAlle Prüfungen grün.");
process.exit(fehler ? 1 : 0);
