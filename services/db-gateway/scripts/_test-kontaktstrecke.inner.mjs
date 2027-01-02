// Kontaktstrecke: Fortschreibung des Lead-Stands (docs/PLAN_KONTAKTSTRECKE.md KS1/KS2).
// Zwei Strecken mit denselben Bausteinen: eine lange (Mail, LinkedIn nebenher, Brief,
// Anruf) und eine kurze (Mail, Anruf). Die zweite ist die Gegenprobe, dass nichts fest
// auf einen Ablauf verdrahtet ist.

import assert from "node:assert/strict";
import L from "../src/lib/kontaktstrecke/logik.ts";
import T from "../src/lib/kontaktstrecke/typen.ts";
const { aktivieren, arbeitstagePlus, aufwecken, faelligNach, faelligeStufen, fortschreiben, interesseAus, istArbeitstag, naechsterArbeitstag, pruefeStufen, wochentag, heuteBerlin } = L;
const { StreckeEingabe } = T;

let fehler = 0;
function pruefe(name, fn) {
  try { fn(); console.log(`  ok   ${name}`); }
  catch (e) { fehler++; console.log(`  FEHL ${name}\n       ${e.message}`); }
}

const MO_FR = [1, 2, 3, 4, 5];
const lang = {
  arbeitstage: MO_FR, wirkungen: null, abwesenheitTage: null,
  stufen: [
    { id: "opener", name: "Opener-Mail", kanal: "mail", ausfuehrung: "mensch", nach: null, warteTage: 0 },
    { id: "vernetzen", name: "Vernetzen", kanal: "linkedin", ausfuehrung: "mensch", nach: "opener", warteTage: 2, erledigtDurch: ["angefragt"], optional: true },
    { id: "nachricht", name: "Nachricht", kanal: "linkedin", ausfuehrung: "mensch", nach: "vernetzen", warteTage: 1, ausloeser: "angenommen", erledigtDurch: ["gesendet"], optional: true },
    { id: "brief", name: "Brief", kanal: "brief", ausfuehrung: "ava", nach: "opener", warteTage: 5 },
    { id: "anruf", name: "Anruf", kanal: "telefon", ausfuehrung: "mensch", nach: "brief", warteTage: 4 },
  ],
};
const kurz = {
  arbeitstage: MO_FR, wirkungen: { einwand: "nichts" }, abwesenheitTage: 3,
  stufen: [
    { id: "mail", name: "Mail", kanal: "mail", ausfuehrung: "mensch", nach: null, warteTage: 0 },
    { id: "anruf", name: "Anruf", kanal: "telefon", ausfuehrung: "mensch", nach: "mail", warteTage: 3, wiederholungen: 1 },
  ],
};
const neu = () => ({ status: "aktiv", stand: {}, pausiertBis: null, stoppGrund: null });
const schritt = (strecke, lead, m, heute) => { const f = fortschreiben(strecke, lead, m, heute); return { ...f, lead: { status: f.status, stand: f.stand, pausiertBis: f.pausiertBis, stoppGrund: f.stoppGrund } }; };

console.log("Arbeitstage");
pruefe("Wochentag: 2026-12-14 ist Montag, 2026-12-13 Sonntag", () => { assert.equal(wochentag("2026-12-14"), 1); assert.equal(wochentag("2026-12-13"), 7); });
pruefe("Samstag ist kein Arbeitstag, der naechste ist Montag", () => { assert.equal(istArbeitstag("2026-12-12", MO_FR), false); assert.equal(naechsterArbeitstag("2026-12-12", MO_FR), "2026-12-14"); });
pruefe("Freitag + 1 Arbeitstag = Montag; + 5 = naechster Freitag", () => { assert.equal(arbeitstagePlus("2026-12-11", 1, MO_FR), "2026-12-14"); assert.equal(arbeitstagePlus("2026-12-11", 5, MO_FR), "2026-12-18"); });
pruefe("0 Arbeitstage: das Datum selbst bzw. der naechste Arbeitstag", () => { assert.equal(arbeitstagePlus("2026-12-14", 0, MO_FR), "2026-12-14"); assert.equal(arbeitstagePlus("2026-12-13", 0, MO_FR), "2026-12-14"); });
pruefe("heuteBerlin liefert JJJJ-MM-TT, auch kurz nach Mitternacht deutscher Zeit", () => { assert.equal(heuteBerlin(new Date("2026-12-14T23:30:00Z")), "2026-12-15"); });

console.log("Definition");
pruefe("gueltige Stufen", () => { assert.equal(pruefeStufen(lang.stufen), null); assert.equal(pruefeStufen(kurz.stufen), null); });
pruefe("unbekannter Vorgaenger, Dopplung, Kreis, kein Anfang", () => {
  assert.match(pruefeStufen([{ ...lang.stufen[0] }, { ...lang.stufen[3], nach: "gibtsnicht" }]), /unbekannte/);
  assert.match(pruefeStufen([{ ...lang.stufen[0] }, { ...lang.stufen[0] }]), /doppelt/);
  assert.match(pruefeStufen([{ ...kurz.stufen[0], nach: "anruf" }, { ...kurz.stufen[1] }]), /Kreis|Vorgänger/);
});
pruefe("Eingabe-Schema: nimmt die Strecke an, lehnt Grossbuchstaben im Kurznamen ab", () => {
  assert.equal(StreckeEingabe.safeParse({ name: "Test", stufen: lang.stufen }).success, true);
  assert.equal(StreckeEingabe.safeParse({ name: "Test", stufen: [{ ...lang.stufen[0], id: "Opener Mail" }] }).success, false);
});

console.log("Lange Strecke");
pruefe("Aufnahme am Samstag: Opener ab Montag faellig, sonst nichts", () => {
  const stand = aktivieren(lang, {}, "2026-12-12");
  assert.deepEqual(Object.keys(stand), ["opener"]);
  assert.equal(stand.opener.faelligAb, "2026-12-14");
  assert.equal(faelligeStufen(lang, { status: "aktiv", stand }, "2026-12-13").length, 0);
  assert.deepEqual(faelligeStufen(lang, { status: "aktiv", stand }, "2026-12-14").map((f) => [f.stufe.id, f.zustand]), [["opener", "vorbereiten"]]);
});
let l = { ...neu(), stand: aktivieren(lang, {}, "2026-12-14") };
pruefe("Entwurf: Stufe wartet auf den Menschen, Nachfolger noch nicht faellig", () => {
  const f = schritt(lang, l, { kanal: "mail", ereignis: "entwurf" }, "2026-12-14"); l = f.lead;
  assert.equal(f.stufe, "opener");
  assert.deepEqual(faelligeStufen(lang, l, "2026-12-14").map((x) => [x.stufe.id, x.zustand]), [["opener", "warten"]]);
  assert.equal(l.stand.brief, undefined);
});
pruefe("Gesendet am Dienstag: Opener erledigt, Vernetzen ab Donnerstag, Brief nach 5 Arbeitstagen, Nachricht haengt am Ausloeser", () => {
  const f = schritt(lang, l, { kanal: "mail", ereignis: "gesendet", zeitpunkt: "2026-12-15T09:00:00+01:00" }, "2026-12-15"); l = f.lead;
  assert.equal(l.stand.opener.erledigtAm, "2026-12-15");
  assert.equal(l.stand.vernetzen.faelligAb, "2026-12-17");
  assert.equal(l.stand.brief.faelligAb, "2026-12-22");
  assert.equal(l.stand.nachricht, undefined);
  assert.equal(l.status, "aktiv");
});
pruefe("LinkedIn laeuft nebenher: Anfrage gesendet erledigt nur Vernetzen", () => {
  const f = schritt(lang, l, { kanal: "linkedin", ereignis: "angefragt" }, "2026-12-17"); l = f.lead;
  assert.equal(f.stufe, "vernetzen");
  assert.equal(l.stand.vernetzen.erledigtAm, "2026-12-17");
  assert.equal(l.stand.nachricht, undefined, "Nachricht erst nach Annahme");
});
pruefe("Annahme macht die Nachricht einen Arbeitstag spaeter faellig", () => {
  const f = schritt(lang, l, { kanal: "linkedin", ereignis: "angenommen" }, "2026-12-18"); l = f.lead;
  assert.equal(l.stand.nachricht.faelligAb, "2026-12-21");
});
pruefe("Abwesenheit verschiebt offene, faellige Stufen und stoppt nichts", () => {
  const f = schritt(lang, l, { kanal: "mail", ereignis: "antwort", klasse: "abwesenheit", wiedervorlage: "2026-12-28" }, "2026-12-21"); l = f.lead;
  assert.equal(f.wirkung, "verschieben");
  assert.equal(l.status, "aktiv");
  assert.equal(l.stand.brief.faelligAb, "2026-12-28");
  assert.equal(l.stand.nachricht.faelligAb, "2026-12-28");
  assert.equal(l.stand.opener.erledigtAm, "2026-12-15", "Erledigtes bleibt");
});
pruefe("Brief: Entwurf, Uebergabe erledigt, Anruf nach 4 Arbeitstagen", () => {
  l = schritt(lang, l, { kanal: "brief", ereignis: "entwurf" }, "2026-12-28").lead;
  l = schritt(lang, l, { kanal: "brief", ereignis: "freigegeben" }, "2026-12-28").lead;
  assert.equal(l.stand.brief.erledigtAm, undefined, "Freigabe allein erledigt nicht");
  l = schritt(lang, l, { kanal: "brief", ereignis: "uebergeben", beleg: "v-1" }, "2026-12-28").lead;
  assert.equal(l.stand.brief.erledigtAm, "2026-12-28");
  assert.equal(l.stand.anruf.faelligAb, "2027-01-01");
});
pruefe("Anruf nicht erreicht: zweimal neu faellig, beim dritten Mal erledigt", () => {
  let f = schritt(lang, l, { kanal: "telefon", ereignis: "ergebnis", ergebnis: "nicht_erreicht" }, "2027-01-04"); l = f.lead;
  assert.equal(l.stand.anruf.versuche, 1); assert.equal(l.stand.anruf.faelligAb, "2027-01-06"); assert.match(f.hinweis, /Versuch 1 von 3/);
  l = schritt(lang, l, { kanal: "telefon", ereignis: "ergebnis", ergebnis: "nicht_erreicht" }, "2027-01-06").lead;
  f = schritt(lang, l, { kanal: "telefon", ereignis: "ergebnis", ergebnis: "nicht_erreicht" }, "2027-01-08"); l = f.lead;
  assert.equal(l.stand.anruf.erledigtAm, "2027-01-08"); assert.equal(l.stand.anruf.grund, "nicht erreicht");
});
pruefe("Offene Nachricht (Ausloeser kam) haelt den Lead aktiv; nach dem Senden ist er durchlaufen", () => {
  assert.equal(l.status, "aktiv");
  const f = schritt(lang, l, { kanal: "linkedin", ereignis: "gesendet" }, "2027-01-08"); l = f.lead;
  assert.equal(f.stufe, "nachricht");
  assert.equal(l.status, "abgeschlossen"); assert.equal(f.wirkung, "durchlaufen");
});
pruefe("Nie angenommene Anfrage blockiert den Abschluss nicht", () => {
  let x = { ...neu(), stand: aktivieren(lang, {}, "2026-12-14") };
  for (const m of [{ kanal: "mail", ereignis: "gesendet" }, { kanal: "linkedin", ereignis: "angefragt" }, { kanal: "brief", ereignis: "uebergeben" }, { kanal: "telefon", ereignis: "ergebnis", ergebnis: "erreicht" }]) x = schritt(lang, x, m, "2026-12-14").lead;
  assert.equal(x.status, "abgeschlossen");
});

console.log("Kalendertage, Annahme, fehlende Angaben (PM-2027-0137)");
// Erst vernetzen; nach sieben Kalendertagen ohne Annahme kommen die anderen Kanaele dran.
const vernetzt = {
  arbeitstage: MO_FR, wirkungen: null, abwesenheitTage: null, optionen: { annahmeHaeltAn: true },
  stufen: [
    { id: "vernetzen", name: "Vernetzen", kanal: "linkedin", ausfuehrung: "mensch", nach: null, warteTage: 0, erledigtDurch: ["angefragt"], ohneAngabe: "warten" },
    { id: "brief", name: "Brief", kanal: "brief", ausfuehrung: "ava", nach: "vernetzen", warteTage: 7, warteArt: "kalendertage" },
    { id: "anruf", name: "Anruf", kanal: "telefon", ausfuehrung: "mensch", nach: "brief", warteTage: 4 },
  ],
};
const mitNachricht = { ...vernetzt, stufen: [...vernetzt.stufen, { id: "nachricht", name: "Nachricht", kanal: "linkedin", ausfuehrung: "mensch", nach: "vernetzen", warteTage: 1, ausloeser: "angenommen", erledigtDurch: ["gesendet"] }] };
const angefragt = (s = vernetzt) => schritt(s, { ...neu(), stand: aktivieren(s, {}, "2026-12-14") }, { kanal: "linkedin", ereignis: "angefragt" }, "2026-12-14").lead;
pruefe("Sieben Kalendertage zaehlen ab dem Versand; endet die Frist am Wochenende, am naechsten Arbeitstag", () => {
  assert.equal(angefragt().stand.brief.faelligAb, "2026-12-21");
  assert.equal(faelligNach("2026-12-14", { warteTage: 7 }, MO_FR), "2026-12-23", "ohne Angabe: Arbeitstage");
  assert.equal(faelligNach("2026-12-12", { warteTage: 7, warteArt: "kalendertage" }, MO_FR), "2026-12-21", "Samstag + 7 = Samstag, also Montag");
  // Der Dienst meldet spaeter, was vor acht Tagen gesendet wurde: Die Frist laeuft ab dem Versand.
  const f = schritt(vernetzt, { ...neu(), stand: aktivieren(vernetzt, {}, "2026-12-14") }, { kanal: "linkedin", ereignis: "angefragt", zeitpunkt: "2026-12-14T09:00:00Z" }, "2026-12-22");
  assert.equal(f.lead.stand.brief.faelligAb, "2026-12-21");
  assert.deepEqual(faelligeStufen(vernetzt, f.lead, "2026-12-22").map((x) => x.stufe.id), ["brief"]);
});
pruefe("Annahme haelt die anderen Kanaele an; nichts mehr offen, also abgeschlossen mit diesem Grund", () => {
  const f = schritt(vernetzt, angefragt(), { kanal: "linkedin", ereignis: "angenommen" }, "2026-12-16");
  assert.equal(f.wirkung, "kanaele_angehalten"); assert.equal(f.hinweis, "Angehalten: „Brief“, „Anruf“.");
  assert.deepEqual([f.lead.status, f.lead.stoppGrund], ["abgeschlossen", "Kontaktanfrage angenommen"]);
  assert.deepEqual(f.lead.stand.brief, { faelligAb: "2026-12-21", uebersprungenAm: "2026-12-16", grund: "Kontaktanfrage angenommen" });
  assert.equal(f.lead.stand.anruf.faelligAb, undefined, "angehalten, nicht nachgerueckt");
  assert.equal(f.lead.stand.vernetzen.erledigtAm, "2026-12-14", "der Verlauf bleibt");
});
pruefe("Der eigene Kanal laeuft nach der Annahme weiter", () => {
  let f = schritt(mitNachricht, angefragt(mitNachricht), { kanal: "linkedin", ereignis: "angenommen" }, "2026-12-16");
  assert.equal(f.lead.status, "aktiv"); assert.equal(f.lead.stand.nachricht.faelligAb, "2026-12-17"); assert.ok(f.lead.stand.brief.uebersprungenAm);
  f = schritt(mitNachricht, f.lead, { kanal: "linkedin", ereignis: "gesendet" }, "2026-12-17");
  assert.deepEqual([f.lead.status, f.lead.stoppGrund], ["abgeschlossen", "Alle Stufen durchlaufen"]);
});
pruefe("Im selben Kanal rueckt nach, was auf einen angehaltenen Schritt gewartet hat", () => {
  const s = { ...vernetzt, stufen: [...vernetzt.stufen, { id: "inmail", name: "InMail", kanal: "linkedin", ausfuehrung: "mensch", nach: "brief", warteTage: 2, erledigtDurch: ["gesendet"] }] };
  const f = schritt(s, angefragt(s), { kanal: "linkedin", ereignis: "angenommen" }, "2026-12-16");
  assert.equal(f.lead.status, "aktiv"); assert.equal(f.lead.stand.inmail.faelligAb, "2026-12-18");
});
pruefe("Spaete Annahme, der Brief ist raus und der Anruf vorbereitet: Erledigtes bleibt, der Anruf entfaellt mit Hinweis", () => {
  let l = schritt(vernetzt, angefragt(), { kanal: "brief", ereignis: "uebergeben" }, "2026-12-21").lead;
  l = schritt(vernetzt, l, { kanal: "telefon", ereignis: "entwurf" }, "2026-12-25").lead;
  const f = schritt(vernetzt, l, { kanal: "linkedin", ereignis: "angenommen" }, "2026-12-28");
  assert.equal(f.lead.stand.brief.erledigtAm, "2026-12-21"); assert.equal(f.lead.stand.anruf.uebersprungenAm, "2026-12-28");
  assert.match(f.hinweis, /Schon vorbereitet und nicht mehr auszuführen: „Anruf“/);
  assert.deepEqual(faelligeStufen(vernetzt, f.lead, "2026-12-28"), []);
});
pruefe("Ohne den Zusatz laufen die anderen Kanaele weiter wie bisher", () => {
  const ohne = { ...vernetzt, optionen: {} };
  const f = schritt(ohne, angefragt(ohne), { kanal: "linkedin", ereignis: "angenommen" }, "2026-12-16");
  assert.deepEqual([f.wirkung, f.lead.status, f.lead.stand.brief.uebersprungenAm], [null, "aktiv", undefined]);
});
pruefe("Annahme ohne gemeldeten Versand belegt die Anfrage", () => {
  const f = schritt(vernetzt, { ...neu(), stand: aktivieren(vernetzt, {}, "2026-12-14") }, { kanal: "linkedin", ereignis: "angenommen" }, "2026-12-16");
  assert.equal(f.lead.stand.vernetzen.erledigtAm, "2026-12-16"); assert.equal(f.lead.status, "abgeschlossen");
  const ohne = { ...vernetzt, optionen: {} };
  assert.equal(schritt(ohne, { ...neu(), stand: aktivieren(ohne, {}, "2026-12-14") }, { kanal: "linkedin", ereignis: "angenommen" }, "2026-12-14").lead.stand.brief.faelligAb, "2026-12-21");
});
pruefe("Stand der Lead wegen des Briefs in der Pruefliste, erledigt die Annahme auch das; eine unklare Antwort bleibt dort", () => {
  const liste = (grund) => ({ ...angefragt(), status: "pruefliste", stoppGrund: grund });
  assert.equal(schritt(vernetzt, liste("Brief: Keine vollständige Anschrift der Firma bekannt."), { kanal: "linkedin", ereignis: "angenommen" }, "2026-12-22").lead.status, "abgeschlossen");
  const f = schritt(vernetzt, liste("Antwort: unklar"), { kanal: "linkedin", ereignis: "angenommen" }, "2026-12-22").lead;
  assert.deepEqual([f.status, f.stoppGrund, Boolean(f.stand.brief.uebersprungenAm)], ["pruefliste", "Antwort: unklar", true]);
});
pruefe("Annahme waehrend der Pause: Nach der Pause ist der Lead fertig statt fuer immer offen", () => {
  const f = schritt(vernetzt, { ...angefragt(), status: "pausiert", pausiertBis: "2027-01-11", stoppGrund: "Antwort: spaeter" }, { kanal: "linkedin", ereignis: "angenommen" }, "2026-12-16").lead;
  assert.equal(f.status, "pausiert");
  assert.equal(aufwecken(vernetzt, f, "2027-01-11").status, "abgeschlossen");
});
pruefe("Beendeter Lead: Die Annahme aendert nichts; wartet noch die Nachricht darauf, geht es weiter", () => {
  const ende = { ...angefragt(), status: "gestoppt", stoppGrund: "Antwort: absage" };
  assert.equal(schritt(vernetzt, ende, { kanal: "linkedin", ereignis: "angenommen" }, "2026-12-28").lead.status, "gestoppt");
  const fertig = (s, grund) => { let l = angefragt(s); l = schritt(s, l, { kanal: "brief", ereignis: "uebergeben" }, "2026-12-21").lead; l = schritt(s, l, { kanal: "telefon", ereignis: "ergebnis", ergebnis: "erreicht" }, "2026-12-28").lead; assert.equal(l.status, "abgeschlossen"); return grund ? { ...l, stoppGrund: grund } : l; };
  const f = schritt(mitNachricht, fertig(mitNachricht), { kanal: "linkedin", ereignis: "angenommen" }, "2027-01-04").lead;
  assert.deepEqual([f.status, f.stoppGrund, f.stand.nachricht.faelligAb], ["aktiv", null, "2027-01-05"]);
  assert.equal(schritt(mitNachricht, fertig(mitNachricht, "Termin vereinbart"), { kanal: "linkedin", ereignis: "angenommen" }, "2027-01-04").lead.status, "abgeschlossen");
  assert.equal(schritt(vernetzt, fertig(vernetzt), { kanal: "linkedin", ereignis: "angenommen" }, "2027-01-04").lead.status, "abgeschlossen");
});
pruefe("Fehlt das Profil, wartet der Lead: taeglich einmal nachsehen, dann geht es normal weiter", () => {
  const warten = { kanal: "linkedin", ereignis: "wartet", stufe: "vernetzen", notiz: "Kein LinkedIn-Profil bekannt." };
  let l = schritt(vernetzt, { ...neu(), stand: aktivieren(vernetzt, {}, "2026-12-14") }, warten, "2026-12-14").lead;
  assert.equal(l.status, "aktiv"); assert.deepEqual(l.stand.vernetzen, { faelligAb: "2026-12-14", wartetSeit: "2026-12-14", geprueftAm: "2026-12-14", grund: "Kein LinkedIn-Profil bekannt." });
  assert.equal(l.stand.brief, undefined, "die anderen Kanaele beginnen nicht");
  assert.deepEqual(faelligeStufen(vernetzt, l, "2026-12-14"), []); assert.equal(faelligeStufen(vernetzt, l, "2026-12-15").length, 1);
  l = schritt(vernetzt, l, warten, "2026-12-15").lead;
  assert.deepEqual([l.stand.vernetzen.wartetSeit, l.stand.vernetzen.geprueftAm], ["2026-12-14", "2026-12-15"]);
  l = schritt(vernetzt, l, { kanal: "linkedin", ereignis: "entwurf", stufe: "vernetzen" }, "2026-12-16").lead;
  assert.deepEqual(l.stand.vernetzen, { faelligAb: "2026-12-14", vorbereitetAm: "2026-12-16" });
  l = schritt(vernetzt, l, warten, "2026-12-17").lead;
  assert.equal(l.stand.vernetzen.wartetSeit, undefined, "Vorbereitetes wartet nicht mehr auf Angaben");
  assert.equal(schritt(vernetzt, l, { kanal: "linkedin", ereignis: "angefragt" }, "2026-12-17").lead.stand.brief.faelligAb, "2026-12-24");
});

console.log("Antworten und Stopp");
const mitten = () => schritt(lang, { ...neu(), stand: aktivieren(lang, {}, "2026-12-14") }, { kanal: "mail", ereignis: "gesendet" }, "2026-12-14").lead;
pruefe("Interesse stoppt die ganze Strecke: nichts mehr faellig, auf keinem Kanal", () => {
  const f = schritt(lang, mitten(), { kanal: "mail", ereignis: "antwort", klasse: "interesse" }, "2026-12-16");
  assert.equal(f.lead.status, "gestoppt"); assert.equal(f.wirkung, "stoppen");
  assert.equal(faelligeStufen(lang, f.lead, "2027-01-30").length, 0);
});
pruefe("Widerspruch sperrt und stoppt; auch ein schon beendeter Lead wird gesperrt", () => {
  const f = schritt(lang, mitten(), { kanal: "mail", ereignis: "antwort", klasse: "widerspruch" }, "2026-12-16");
  assert.equal(f.lead.status, "gestoppt"); assert.deepEqual(f.sperre, { art: "widerspruch", grund: "Antwort: widerspruch" });
  const g = schritt(lang, { ...f.lead, status: "abgeschlossen" }, { kanal: "telefon", ereignis: "ergebnis", ergebnis: "widerspruch" }, "2026-12-20");
  assert.equal(g.sperre?.art, "widerspruch"); assert.equal(g.lead.status, "gestoppt");
});
pruefe("Widerspruch laesst sich je Strecke nicht abschwaechen", () => {
  const f = schritt({ ...lang, wirkungen: { widerspruch: "nichts" } }, mitten(), { kanal: "mail", ereignis: "antwort", klasse: "widerspruch" }, "2026-12-16");
  assert.equal(f.sperre?.art, "widerspruch");
});
pruefe("Spaeter pausiert bis zum genannten Datum; Aufwecken macht wieder aktiv und schiebt Faelligkeiten auf heute", () => {
  const f = schritt(lang, mitten(), { kanal: "mail", ereignis: "antwort", klasse: "spaeter", wiedervorlage: "2027-03-01" }, "2026-12-16");
  assert.equal(f.lead.status, "pausiert"); assert.equal(f.lead.pausiertBis, "2027-03-01");
  assert.equal(aufwecken(lang, f.lead, "2027-02-28"), null);
  const w = aufwecken(lang, f.lead, "2027-03-01");
  assert.equal(w.status, "aktiv"); assert.equal(w.stand.brief.faelligAb, "2027-03-01");
});
pruefe("Termin schliesst ab, egal ueber welchen Kanal", () => {
  assert.equal(schritt(lang, mitten(), { kanal: "linkedin", ereignis: "termin" }, "2026-12-16").lead.status, "abgeschlossen");
  assert.equal(schritt(lang, mitten(), { kanal: "telefon", ereignis: "ergebnis", ergebnis: "termin" }, "2026-12-16").lead.status, "abgeschlossen");
});
pruefe("Ruecklaeufer: Hinweis, Stufe markiert, Strecke laeuft weiter", () => {
  const f = schritt(lang, mitten(), { kanal: "mail", ereignis: "ruecklaeufer" }, "2026-12-15");
  assert.equal(f.lead.status, "aktiv"); assert.match(f.hinweis, /Adresse prüfen/);
});
pruefe("Einwand und Unklar gehen in die Pruefliste", () => {
  assert.equal(schritt(lang, mitten(), { kanal: "mail", ereignis: "antwort", klasse: "einwand" }, "2026-12-16").lead.status, "pruefliste");
  assert.equal(schritt(lang, mitten(), { kanal: "mail", ereignis: "antwort" }, "2026-12-16").lead.status, "pruefliste");
});
pruefe("Uebersprungene Stufe gibt den Nachfolger frei", () => {
  const f = schritt(lang, { ...neu(), stand: aktivieren(lang, {}, "2026-12-14") }, { kanal: "mail", ereignis: "uebersprungen", notiz: "keine Kontaktgrundlage" }, "2026-12-14");
  assert.equal(f.lead.stand.opener.uebersprungenAm, "2026-12-14"); assert.equal(f.lead.stand.brief.faelligAb, "2026-12-21");
});

console.log("Gegenprobe: kurze Strecke mit eigenen Einstellungen");
pruefe("Mail, dann Anruf nach 3 Arbeitstagen; Einwand wirkt hier nicht; Abwesenheit 3 Tage; ein Wiederholungsversuch", () => {
  let k = { ...neu(), stand: aktivieren(kurz, {}, "2026-12-14") };
  k = schritt(kurz, k, { kanal: "mail", ereignis: "gesendet" }, "2026-12-14").lead;
  assert.equal(k.stand.anruf.faelligAb, "2026-12-17");
  let f = schritt(kurz, k, { kanal: "mail", ereignis: "antwort", klasse: "einwand" }, "2026-12-15"); k = f.lead;
  assert.equal(f.wirkung, "nichts"); assert.equal(k.status, "aktiv");
  k = schritt(kurz, k, { kanal: "mail", ereignis: "antwort", klasse: "abwesenheit" }, "2026-12-17").lead;
  assert.equal(k.stand.anruf.faelligAb, "2026-12-22");
  k = schritt(kurz, k, { kanal: "telefon", ereignis: "ergebnis", ergebnis: "nicht_erreicht" }, "2026-12-22").lead;
  assert.equal(k.stand.anruf.versuche, 1); assert.equal(k.status, "aktiv");
  f = schritt(kurz, k, { kanal: "telefon", ereignis: "ergebnis", ergebnis: "nicht_erreicht" }, "2026-12-28"); k = f.lead;
  assert.equal(k.status, "abgeschlossen");
});
pruefe("Unbekannter Kanal aendert den Stand nicht, wird aber nicht zum Fehler", () => {
  const f = schritt(kurz, { ...neu(), stand: aktivieren(kurz, {}, "2026-12-14") }, { kanal: "messe", ereignis: "notiz" }, "2026-12-14");
  assert.equal(f.stufe, null); assert.equal(f.lead.status, "aktiv");
});

console.log("Interesse");
pruefe("Punkte aus dem Protokoll, gedeckelt auf 100", () => {
  assert.equal(interesseAus([]), 0);
  assert.equal(interesseAus([{ ereignis: "angenommen" }, { ereignis: "kommentar" }]), 20);
  assert.equal(interesseAus([{ ereignis: "antwort", klasse: "interesse" }, { ereignis: "termin" }, { ereignis: "angenommen" }]), 100);
});

if (fehler > 0) { console.log(`\n${fehler} Fehler`); process.exit(1); }
console.log("\nKontaktstrecke-Logik ok");
