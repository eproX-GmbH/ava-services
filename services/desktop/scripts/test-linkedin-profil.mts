// linkedin_profil_aktivitaet: einmaliger Abruf einer Person (PM-2026-0104).
import assert from "node:assert/strict";
import * as M0 from "../src/main/agent/tools/linkedin-profil-aktivitaet.ts";
const M = ((M0 as any).buildProfilAktivitaetTools ? M0 : (M0 as any).default) as typeof import("../src/main/agent/tools/linkedin-profil-aktivitaet.ts");
let n = 0;
const fall = async (name: string, fn: () => void | Promise<void>) => { await fn(); n++; console.log(`  ok  ${name}`); };

const PROFIL = "https://www.linkedin.com/in/eva-kern";
const preise = [{ schluessel: "PROFILE_REACTIONS", centsJe1000: 736, centsJeLauf: 0 }, { schluessel: "PROFILE_COMMENTS", centsJe1000: 736, centsJeLauf: 0 }];
const signal = (art: "reaction" | "comment", i: number, x: object = {}) => ({ personProfileUrl: PROFIL, personName: "Eva Kern", activityType: art, reactionType: art === "reaction" ? "LIKE" : null, commentText: art === "comment" ? `Kommentar ${i}` : null, targetPostUrl: `https://www.linkedin.com/posts/${art}-${i}`, targetAuthorName: "Autor", targetAuthorProfileUrl: null, targetSnippet: `Thema ${i}`, observedAtRaw: "2w", observedAtIso: i === 1 ? "2026-12-10T08:00:00.000Z" : null, providerId: "apify", ...x });

function aufbau(o: { stand?: object | null; antwort?: string; liefern?: (art: "reaction" | "comment") => any; zugang?: boolean } = {}) {
  const laeufe: any[] = [];
  const gezaehlt: number[] = [];
  let gefragt = "";
  const [tool] = M.buildProfilAktivitaetTools({
    gateway: { request: async () => { if (o.stand === null) throw new Error("404"); return (o.stand ?? { imVertrag: false, limitCents: 1000, uebrigCents: 500, preise }) as any; } },
    getApifyAccess: async () => (o.zugang === false ? null : ({ quelle: "organisation", base: "x", token: null, headers: {} } as any)),
    getKeyStore: () => ({ getConfig: () => ({ reactionsActorId: "r", commentsActorId: "" }), addMonthItems: (x: number) => void gezaehlt.push(x) }),
    anbieter: (actors) => ({
      fetchActivity: async (_z: any, profile: string[], opt: any) => {
        const art = actors.reactionsActorId ? "reaction" : "comment";
        laeufe.push({ art, actors, profile, max: opt.maxItemsPerProfile });
        return o.liefern ? o.liefern(art) : { signals: [signal(art, 1), signal(art, 2), signal(art, 2)], fehlgeschlagen: [], kosteneinheiten: 3 };
      },
    }),
  });
  const c: any = { signal: new AbortController().signal, ui: { confirmAction: async (x: any) => ((gefragt = x.prompt), o.antwort ?? "abrufen") } };
  return { los: async (a: object): Promise<any> => tool!.run(tool!.parseArgs(a), c), laeufe, gezaehlt, frage: () => gefragt };
}

await fall("genau ein Profil, je Art ein Lauf, getrennt aufgefuehrt, mit Thema, Link und Datum", async () => {
  const a = aufbau();
  const r = await a.los({ profileUrl: "linkedin.com/in/Eva-Kern/?locale=de", name: "Eva Kern", anzahl: 5 });
  assert.deepEqual(a.laeufe.map((l) => [l.art, l.profile, l.max]).sort(), [["comment", [PROFIL], 5], ["reaction", [PROFIL], 5]]);
  assert.equal(a.laeufe.find((l) => l.art === "comment").actors.commentsActorId, "harvestapi~linkedin-profile-comments");
  assert.deepEqual(r.reaktionen, [{ reaktion: "LIKE", beitragVon: "Autor", beitrag: "Thema 1", url: "https://www.linkedin.com/posts/reaction-1", beitragVom: "2026-12-10" }, { reaktion: "LIKE", beitragVon: "Autor", beitrag: "Thema 2", url: "https://www.linkedin.com/posts/reaction-2", beitragVom: "2w" }]);
  assert.deepEqual(r.kommentare.map((k: any) => k.kommentar), ["Kommentar 1", "Kommentar 2"]);
  assert.equal(r.watchlist, "unverändert"); assert.match(r.grenzen, /Ausschnitt/); assert.deepEqual(a.gezaehlt, [6]);
});
await fall("Rueckfrage nennt Hoechstpreis und Rest; Ablehnen kostet nichts", async () => {
  const a = aufbau({ antwort: "nein" });
  await a.los({ profileUrl: PROFIL });
  assert.match(a.frage(), /höchstens 10 je Art/); assert.match(a.frage(), /geschätzt höchstens 0,16\s€, abgerechnet wird nach Verbrauch, übrig im Monatslimit sind 5,00\s€/); assert.match(a.frage(), /nicht auf die Watchlist/);
  assert.deepEqual([a.laeufe.length, a.gezaehlt.length], [0, 0]);
});
await fall("nur Likes gefragt: nur dieser Lauf; eigener Beitrag gekennzeichnet", async () => {
  const a = aufbau({ liefern: (art) => ({ signals: [signal(art, 1, { targetAuthorProfileUrl: PROFIL })], fehlgeschlagen: [], kosteneinheiten: 1 }) });
  const r = await a.los({ profileUrl: PROFIL, arten: ["reaktionen"] });
  assert.deepEqual(a.laeufe.map((l) => l.art), ["reaction"]); assert.equal("kommentare" in r, false); assert.equal(r.reaktionen[0].eigenerBeitragDerPerson, true);
});
await fall("Limit reicht nicht: vorher gesagt, nichts abgerufen; im Vertrag enthalten zaehlt es nicht", async () => {
  const a = aufbau({ stand: { imVertrag: false, limitCents: 100, uebrigCents: 10, preise } });
  assert.match((await a.los({ profileUrl: PROFIL })).error, /reicht nicht: übrig sind 0,10/); assert.equal(a.laeufe.length, 0); assert.equal(a.frage(), "");
  const v = aufbau({ stand: { imVertrag: true, limitCents: 100, uebrigCents: 0, preise } });
  assert.equal((await v.los({ profileUrl: PROFIL })).reaktionen.length, 2);
});
await fall("Preis nicht abrufbar: ehrlich gesagt, der Abruf geht trotzdem", async () => {
  const a = aufbau({ stand: null });
  const r = await a.los({ profileUrl: PROFIL });
  assert.match(a.frage(), /Preis ist gerade nicht abrufbar/); assert.equal(r.reaktionen.length, 2); assert.equal("kosten" in r.verbrauch, false);
});
await fall("PM-2026-0111: Kosten sind als Schaetzung gekennzeichnet und nachrechenbar", async () => {
  // Patricks Fall: 0,002 USD je Eintrag ohne Startgebuehr, 0,92 EUR/USD, Kundenpreis = 4 x Anbieterkosten.
  const zimmer = [{ schluessel: "PROFILE_REACTIONS", centsJe1000: 736, centsJeLauf: 0 }, { schluessel: "PROFILE_COMMENTS", centsJe1000: 736, centsJeLauf: 0 }];
  const a = aufbau({ stand: { imVertrag: false, limitCents: null, uebrigCents: null, preise: zimmer }, liefern: (art) => ({ signals: [signal(art, 1)], fehlgeschlagen: [], kosteneinheiten: art === "comment" ? 4 : 10 }) });
  const k = (await a.los({ profileUrl: PROFIL })).verbrauch.kosten;
  assert.match(a.frage(), /geschätzt höchstens 0,16\s€, abgerechnet wird nach Verbrauch/);
  assert.match(k.geschaetzterPreis, /^0,11\s€$/);
  assert.equal(k.berechnung.length, 2);
  assert.match(k.berechnung.join(" "), /10 gelieferte Einträge .* 4 gelieferte Einträge/); assert.doesNotMatch(k.berechnung.join(" "), /je Abruf/);
  assert.match(k.hinweis, /noch nicht der abgerechnete Betrag.*Plan & Abrechnung/);
  const v = aufbau({ stand: { imVertrag: true, limitCents: 100, uebrigCents: 0, preise: zimmer } });
  const rv = await v.los({ profileUrl: PROFIL });
  assert.match(v.frage(), /im Vertrag deiner Organisation enthalten/); assert.equal("geschaetzterPreis" in rv.verbrauch.kosten, false);
});
await fall("ein Lauf scheitert: das andere Ergebnis bleibt; beide: klarer Fehler", async () => {
  const eins = aufbau({ liefern: (art) => { if (art === "comment") throw new Error("LINKEDIN_LIMIT:linkedin_limit_erreicht: Das Monatslimit ist erreicht."); return { signals: [signal(art, 1)], fehlgeschlagen: [], kosteneinheiten: 1 }; } });
  const r = await eins.los({ profileUrl: PROFIL });
  assert.equal(r.reaktionen.length, 1); assert.equal("kommentare" in r, false); assert.deepEqual(r.hinweise, ["Kommentare nicht abrufbar: Das Monatslimit ist erreicht."]);
  const alle = aufbau({ liefern: () => { throw new Error("APIFY_CREDITS: leer"); } });
  assert.match((await alle.los({ profileUrl: PROFIL })).error, /Guthaben beim Anbieter/); assert.equal(alle.gezaehlt.length, 0);
  const http = aufbau({ liefern: (art) => ({ signals: [], fehlgeschlagen: [{ profileUrl: PROFIL, grund: `${art}: Apify r: HTTP 500 x` }], kosteneinheiten: 0 }) });
  assert.match((await http.los({ profileUrl: PROFIL })).error, /^Reaktionen nicht abrufbar: Apify r: HTTP 500/);
});
await fall("nichts gefunden heisst nicht: nichts getan", async () => {
  const a = aufbau({ liefern: () => ({ signals: [], fehlgeschlagen: [{ profileUrl: PROFIL, grund: "keine oeffentliche Aktivitaet gefunden (privat, leer oder von LinkedIn gekuerzt)" }], kosteneinheiten: 0 }) });
  const r = await a.los({ profileUrl: PROFIL });
  assert.deepEqual([r.reaktionen, r.kommentare], [[], []]); assert.match(r.hinweise[0], /heißt nicht, dass die Person nichts getan hat/);
});
await fall("Firmenseite, Kurzlink, zu viele Eintraege, kein Zugang: abgewiesen", async () => {
  assert.match((await aufbau().los({ profileUrl: "https://www.linkedin.com/company/zimmer" })).error, /keine Adresse eines LinkedIn-Profils/);
  await assert.rejects(async () => aufbau().los({ profileUrl: PROFIL, anzahl: 500 }));
  assert.match((await aufbau({ zugang: false }).los({ profileUrl: PROFIL })).error, /nicht erreichbar/);
});
console.log(`${n} Prüfungen bestanden`);
