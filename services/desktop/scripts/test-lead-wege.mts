// Kontaktstrecke: gespeicherte Kontaktwege zu Leads (PM-2026-0102).
import assert from "node:assert/strict";
import * as W0 from "../src/main/kontaktstrecke/lead-wege.ts";
import * as K0 from "../src/main/contacts/kontakte-lesen.ts";
const K = ((K0 as any).kontakteLesen ? K0 : (K0 as any).default) as typeof import("../src/main/contacts/kontakte-lesen.ts");
const W = ((W0 as any).LeadWege ? W0 : (W0 as any).default) as typeof import("../src/main/kontaktstrecke/lead-wege.ts");
let n = 0;
const fall = async (name: string, fn: () => void | Promise<void>) => { await fn(); n++; console.log(`  ok  ${name}`); };

const kontakte = {
  website: "https://www.firma.example",
  firmenkontakt: { telefon: ["+49 621 100 0"], adressen: ["Hafenstr. 1, 68159 Mannheim"] },
  personen: [
    { personId: "ms", name: "Maximilian Muster", rolle: "Geschäftsführer", telefon: "+49 621 100 12", email: "m.muster@firma.example", emailStatus: "ungeprüft", linkedin: "https://www.linkedin.com/in/max-muster" },
    { personId: "ek", name: "Eva Kern", rolle: "Prokuristin", telefon: "+49 621 100 0" },
  ],
};
const lead = (personName: string | null, personId: string | null = null) => ({ id: "l1", companyId: "F1", personId, personName });

await fall("Registername mit Zweitnamen findet den Kontakt derselben Firma, mit Pruefstand der Mail", () => {
  const w = W.wegeZuLead(lead("Maximilian Thilo Muster"), kontakte);
  assert.deepEqual([w.stand, w.personId, w.kontaktName], ["ok", "ms", "Maximilian Muster"]);
  assert.deepEqual(w.kanaele.map((k) => [k.art, k.pruefung ?? null]), [["durchwahl", null], ["linkedin", null], ["mail", "ungeprüft"]]);
  assert.deepEqual(w.firma, { telefon: "+49 621 100 0", anschrift: "Hafenstr. 1, 68159 Mannheim", website: "https://www.firma.example/" });
  const t = W.wegeText(w) as Record<string, unknown>;
  assert.equal(t.telefonPersoenlich, "+49 621 100 12"); assert.equal(t.telefonZentrale, "+49 621 100 0"); assert.equal(t.email, "m.muster@firma.example (ungeprüft)"); assert.equal(t.ausKontakt, "Maximilian Muster");
});
await fall("Zentralnummer am Kontakt gilt nicht als persoenlich; Fehlendes heisst unbekannt", () => {
  const w = W.wegeZuLead(lead("Eva Kern"), kontakte);
  assert.deepEqual(w.kanaele, [{ art: "zentrale", wert: "+49 621 100 0" }]);
  const t = W.wegeText(w) as Record<string, unknown>;
  assert.deepEqual([t.telefonPersoenlich, t.email, t.linkedin], ["unbekannt", "unbekannt", "unbekannt"]);
});
await fall("Niemand passt: nur die Zentrale, kein fremder Kontakt; ohne Person wird keine vorgeschlagen", () => {
  const w = W.wegeZuLead(lead("Moritz Muster"), kontakte);
  assert.deepEqual([w.personId, w.kontaktName, w.kanaele.map((k) => k.art)], [null, null, ["zentrale"]]);
  const o = W.wegeZuLead(lead(null), kontakte);
  assert.deepEqual([o.personId, o.kanaele.map((k) => k.art)], [null, ["zentrale"]]);
});
await fall("je Firma eine Abfrage, hoechstens vier zugleich, zehn Minuten gueltig; Fehlschlag gilt nicht", async () => {
  let jetzt = 0, laufend = 0, hoechstens = 0;
  const gelesen: string[] = [];
  let antwort: typeof kontakte | null | "nicht_im_bestand" = kontakte;
  const l = new W.LeadWege(async (id) => { gelesen.push(id); laufend++; hoechstens = Math.max(hoechstens, laufend); await new Promise((r) => setTimeout(r, 2)); laufend--; return antwort; }, () => jetzt);
  const leads = Array.from({ length: 20 }, (_, i) => ({ id: `l${i}`, companyId: `F${i % 10}`, personName: "Eva Kern", personId: null }));
  assert.equal(Object.keys(await l.fuer(leads)).length, 20);
  assert.equal(gelesen.length, 10); assert.ok(hoechstens <= 4, String(hoechstens));
  jetzt = 9 * 60_000; await l.fuer(leads); assert.equal(gelesen.length, 10);
  l.vergiss("F3"); await l.fuer(leads); assert.equal(gelesen.length, 11);
  jetzt = 25 * 60_000; antwort = null;
  assert.equal((await l.fuer(leads.slice(0, 1))).l0!.stand, "nicht_abrufbar");
  antwort = "nicht_im_bestand";
  assert.equal((await l.fuer(leads.slice(0, 1))).l0!.stand, "nicht_im_bestand");
});
await fall("Kontakt-Kennung zu einem Namen nur bei eindeutiger Zuordnung", async () => {
  const doppelt = { ...kontakte, personen: [...kontakte.personen, { personId: "m2", name: "Maximilian Muster", linkedin: "https://www.linkedin.com/in/anderer" }] };
  assert.equal(await new W.LeadWege(async () => kontakte).personId("F1", "Maximilian Thilo Muster"), "ms");
  assert.equal(await new W.LeadWege(async () => doppelt).personId("F1", "Maximilian Thilo Muster"), null);
});
await fall("Firma aufgenommen, Recherche laeuft noch (PM-2026-0106): eigener Stand, und beim naechsten Mal neu gelesen", async () => {
  let antwort: any = { firmenkontakt: {}, personen: [], ehemalige: [], nochKeine: true };
  const l = new W.LeadWege(async () => antwort);
  const eva = [{ id: "l", companyId: "F1", personName: "Eva Kern", personId: null }];
  const w = (await l.fuer(eva)).l!;
  assert.equal(w.stand, "noch_keine");
  assert.match(String(W.wegeText(w)), /noch nicht recherchiert/);
  antwort = kontakte;
  assert.equal((await l.fuer(eva)).l!.stand, "ok");
});
await fall("404 vom Gateway: Recherche laeuft, nicht im Bestand, unklar", async () => {
  const lesen = (text: string) => K.kontakteLesen(async () => { throw new Error(text); }, "F1");
  assert.equal(((await lesen("gateway 404: noch_keine_kontakte Nicht gefunden: Die Firma steht in …")) as any).nochKeine, true);
  assert.equal(await lesen("gateway 404: not_found Nicht gefunden: Die Firma ist nicht in deinem Pool"), "nicht_im_bestand");
  assert.equal(await lesen("gateway 404: bestand_unklar Nicht gefunden: …"), null);
  assert.equal(await lesen("Server nicht erreichbar (ECONNRESET)"), null);
});
console.log(`${n} Prüfungen bestanden`);
