// Zeitplan der Workflows: wann ein Uhrzeit-Termin faellig ist, mit und ohne „nachholen“
// (src/main/workflows/zeitplan.ts), und wie eine Trigger-Aenderung aus dem Chat den
// bestehenden Zeitplan ergaenzt (triggerAenderung in src/main/workflows/store.ts).
//   ../../node_modules/.bin/tsx scripts/test-workflow-zeitplan.mts
//
// Alle Zeiten sind lokal (wie im Planer). Der Tag ist frei gewaehlt; Wochentage werden aus ihm
// abgeleitet, nicht angenommen.

const load = async (p: string) => { const m: any = await import(p); return m.default && typeof m.default === "object" && Object.keys(m.default).length > 0 ? m.default : m; };
const { zeitplanFaellig, naechsterZeitplanStart, heutigerTermin, istLeadPruefung, QUELLE_PAUSE_MS } = await load("../src/main/workflows/zeitplan.ts");
const { portalStandAus } = await load("../src/main/kontaktstrecke/portal-stand.ts");
const { triggerAenderung } = await load("../src/main/workflows/store.ts");

let fails = 0;
const check = (ok: boolean, msg: string) => { if (!ok) fails++; console.log(`${ok ? "  ok" : "  FAIL"} ${msg}`); };

// Donnerstag, 17.12.2026 (lokal); `um(9, 30)` = heute 9:30, `um(9, 30, -1)` = gestern 9:30.
const um = (h: number, m = 0, tag = 0) => new Date(2026, 11, 17 + tag, h, m, 0, 0);
const heute = um(0).getDay();
const iso = (d: Date) => d.toISOString();
const ACHT = { kind: "schedule" as const, at: "08:00" };
const ACHT_NACH = { ...ACHT, nachholen: true };
const gesternGeaendert = iso(um(12, 0, -1));

/** Lage wie im Planer; zaehlt, ob die juengste Ausfuehrung gelesen wurde. */
const lage = (jetzt: Date, o: { letzter?: Date | null; stand?: { termin: string; fertig: boolean; fehlerAt?: string } | null; geaendert?: string } = {}) => {
  const l = { gelesen: 0 };
  return {
    l,
    lage: {
      jetzt,
      letzterStart: () => { l.gelesen++; return o.letzter ? o.letzter.getTime() : 0; },
      stand: o.stand ?? null,
      geaendertAt: o.geaendert ?? gesternGeaendert,
    },
  };
};
const faellig = (t: object, jetzt: Date, o: Parameters<typeof lage>[1] = {}) => zeitplanFaellig(t, lage(jetzt, o).lage);

console.log("Ohne Nachholen: wie bisher nur in den 20 Minuten nach der Uhrzeit");
check(faellig(ACHT, um(8, 5), { letzter: um(8, 0, -1) }).faellig === true, "08:05, letzter Lauf gestern: fällig");
check(faellig(ACHT, um(8, 5), { letzter: um(8, 0, -1) }).nachgeholt !== true, "… und nicht als nachgeholt vermerkt");
check(faellig(ACHT, um(8, 25), { letzter: um(8, 0, -1) }).faellig === false, "08:25: Fenster vorbei, nicht fällig");
check(faellig(ACHT, um(10, 0), { letzter: um(8, 0, -1) }).faellig === false, "10:00: versäumter Termin wird nicht nachgeholt");
check(faellig(ACHT, um(8, 5), { letzter: um(8, 1) }).faellig === false, "08:05, heute schon gelaufen: nicht noch einmal");
check(faellig(ACHT, um(7, 59)).faellig === false, "vor der Uhrzeit: nicht fällig");
check(faellig(ACHT, um(8, 5), { stand: { termin: iso(um(8, 0)), fertig: true } }).faellig === false, "Runde des Termins fertig (z. B. keine Firmen): kein neuer Anlauf jede Minute");

console.log("Mit Nachholen: versäumter Termin am selben Tag");
const zehn = faellig(ACHT_NACH, um(10, 0), { letzter: um(8, 0, -1) });
check(zehn.faellig === true && zehn.nachgeholt === true, "AVA erst um 10:00 geöffnet: fällig, als nachgeholt vermerkt");
check(zehn.termin?.getHours() === 8 && zehn.termin?.getMinutes() === 0 && zehn.termin?.getDate() === 17, "… Termin ist heute 08:00");
check(faellig(ACHT_NACH, um(23, 59), { letzter: um(8, 0, -1) }).faellig === true, "23:59 desselben Tages: noch fällig");
check(faellig(ACHT_NACH, um(0, 30, 1), { letzter: um(8, 0, -1) }).faellig === false, "nächster Tag 00:30: der Termin von gestern wird nicht nachgeholt (Cut-off Mitternacht)");
const imFenster = faellig(ACHT_NACH, um(8, 5), { letzter: um(8, 0, -1) });
check(imFenster.faellig === true && imFenster.nachgeholt !== true, "08:05: normaler Lauf, kein Nachholen");
check(faellig(ACHT_NACH, um(10, 0), { letzter: um(8, 0) }).faellig === false, "heute um 08:00 schon gelaufen: nicht noch einmal");
check(faellig(ACHT_NACH, um(7, 0), { letzter: um(8, 0, -1) }).faellig === false, "vor der Uhrzeit: nicht fällig");
const andereTage = [0, 1, 2, 3, 4, 5, 6].filter((d) => d !== heute);
check(faellig({ ...ACHT_NACH, weekdays: andereTage }, um(10, 0), { letzter: um(8, 0, -1) }).faellig === false, "heute ist kein eingestellter Wochentag: nichts nachzuholen");
check(faellig({ ...ACHT_NACH, weekdays: [heute] }, um(10, 0), { letzter: um(8, 0, -1) }).faellig === true, "heute ist ein eingestellter Wochentag: fällig");

console.log("Nur Termine, zu denen der Workflow schon so eingestellt war");
check(faellig(ACHT_NACH, um(10, 0), { geaendert: iso(um(9, 0)) }).faellig === false, "um 09:00 angelegt oder geändert: der 08:00-Termin löst nicht sofort aus");
check(faellig(ACHT_NACH, um(10, 0), { geaendert: iso(um(7, 30)) }).faellig === true, "vor dem Termin geändert: wird nachgeholt");
check(faellig(ACHT_NACH, um(8, 5), { geaendert: iso(um(8, 2)) }).faellig === true, "im 20-Minuten-Fenster gilt die alte Regel, auch nach einer Änderung");

console.log("Unterbrochene Runde und Fehler der Firmenquelle");
const runde = { termin: iso(um(8, 0)), fertig: false };
const weiter = faellig(ACHT_NACH, um(10, 0), { letzter: um(8, 30), stand: runde });
check(weiter.faellig === true && weiter.nachgeholt === true, "App mitten in der Runde beendet: die Runde läuft am selben Tag weiter");
check(faellig(ACHT_NACH, um(10, 0), { letzter: um(8, 30), stand: runde, geaendert: iso(um(9, 0)) }).faellig === true, "… auch wenn der Workflow danach geändert wurde");
check(faellig(ACHT, um(10, 0), { letzter: um(8, 30), stand: runde }).faellig === false, "ohne Nachholen läuft eine unterbrochene Runde nicht weiter (wie bisher)");
check(faellig(ACHT_NACH, um(10, 0), { stand: { termin: iso(um(8, 0)), fertig: true } }).faellig === false, "Runde fertig: nicht noch einmal");
check(faellig(ACHT_NACH, um(10, 0), { letzter: um(8, 0, -1), stand: { termin: iso(um(8, 0, -1)), fertig: true } }).faellig === true, "fertige Runde von gestern zählt nicht für heute");
check(faellig(ACHT_NACH, um(0, 30, 1), { stand: { termin: iso(um(8, 0)), fertig: false } }).faellig === false, "unterbrochene Runde von gestern: nach Mitternacht nicht mehr");
const fehler = { termin: iso(um(8, 0)), fertig: false, fehlerAt: iso(um(9, 55)) };
check(faellig(ACHT_NACH, um(10, 0), { stand: fehler }).faellig === false, "Firmenquelle vor 5 Minuten nicht lesbar: Pause");
check(faellig(ACHT_NACH, new Date(um(9, 55).getTime() + QUELLE_PAUSE_MS), { stand: fehler }).faellig === true, "nach der Pause: neuer Versuch");

console.log("Intervall bleibt, wie es war");
const STUNDE = { kind: "schedule" as const, intervalMinutes: 60, nachholen: true };
check(faellig(STUNDE, um(10, 0), { letzter: um(9, 0) }).faellig === true, "60 Minuten seit dem letzten Lauf: fällig");
check(faellig(STUNDE, um(10, 0), { letzter: um(9, 30) }).faellig === false, "30 Minuten: nicht fällig");
check(faellig(STUNDE, um(10, 0)).faellig === true, "noch nie gelaufen: fällig");
check(heutigerTermin(STUNDE, um(10, 0)) === null, "Intervall hat keinen Uhrzeit-Termin");

console.log("Lead-Prüfung einer Strecke wartet nicht auf den Takt");
const LEADS = { kind: "schedule" as const, intervalMinutes: 60, companySource: { kind: "strecke" as const, streckeId: "ks_1", status: "pruefung" as const, limit: 100 } };
check(istLeadPruefung(LEADS) === true, "der Ablauf „Leads prüfen“ sieht öfter nach");
check(istLeadPruefung({ ...LEADS, companySource: { kind: "strecke", streckeId: "ks_1", stufe: "opener", limit: 100 } }) === false, "Stufen vorbereiten behält den Takt");
check(istLeadPruefung({ ...LEADS, companySource: { kind: "strecke", streckeId: "ks_1", status: "aktiv" } }) === false, "andere Leads auch");
check(istLeadPruefung({ ...LEADS, intervalMinutes: 240 }) === false && istLeadPruefung({ ...LEADS, weekdays: [1] }) === false, "bewusst seltener oder nur an Wochentagen: bleibt so");
check(istLeadPruefung(STUNDE) === false && istLeadPruefung({ kind: "manual" }) === false, "andere Abläufe unberührt");
check(JSON.stringify(portalStandAus({ gesamt: 90, grenze: 120, laeufe: 3, listen: 2 })) === JSON.stringify({ frei: 30, offen: 18 }), "Spielraum am Portal aus dem Abfragebuch");
check(portalStandAus({ gesamt: 130, grenze: 120, laeufe: 0, listen: 0 }).frei === 0, "über der Grenze: nichts frei");

console.log("Nächster Start (Workflow-Karte, Heute-Liste)");
const n = (t: object, jetzt: Date, o: Parameters<typeof lage>[1] = {}) => naechsterZeitplanStart(t, lage(jetzt, o).lage);
check(n(ACHT_NACH, um(10, 0), { letzter: um(8, 0, -1) }) === iso(um(10, 0)), "ausstehendes Nachholen: startet jetzt");
check(n(ACHT, um(10, 0), { letzter: um(8, 0, -1) }) === iso(um(8, 0, 1)), "ohne Nachholen: morgen 08:00");
check(n(ACHT_NACH, um(10, 0), { letzter: um(8, 0) }) === iso(um(8, 0, 1)), "heute schon gelaufen: morgen 08:00");
check(n(ACHT, um(7, 0)) === iso(um(8, 0)), "vor der Uhrzeit: heute 08:00");
const nurMorgenNicht = [0, 1, 2, 3, 4, 5, 6].filter((d) => d !== um(0, 0, 1).getDay());
check(n({ ...ACHT, weekdays: nurMorgenNicht }, um(10, 0), { letzter: um(8, 0) }) === iso(um(8, 0, 2)), "morgen kein eingestellter Tag: übermorgen 08:00");
check(n(STUNDE, um(10, 0), { letzter: um(9, 30) }) === iso(um(10, 30)), "Intervall: letzter Lauf plus 60 Minuten");
const vorher = lage(um(7, 0));
naechsterZeitplanStart(ACHT_NACH, vorher.lage);
check(vorher.l.gelesen === 0, "vor dem Termin werden keine Ausführungen gelesen (Heute-Liste fragt oft)");

console.log("Trigger-Änderung aus dem Chat");
const plan = { kind: "schedule" as const, at: "08:00", weekdays: [1, 2, 3, 4, 5], companySource: { kind: "radarHot" as const, minScore: 70 } };
const mitNach = triggerAenderung(plan, { nachholen: true }).trigger as any;
check(mitNach.kind === "schedule" && mitNach.nachholen === true, "{ nachholen: true } schaltet Nachholen ein");
check(mitNach.at === "08:00" && mitNach.companySource?.kind === "radarHot" && mitNach.weekdays?.length === 5, "… Uhrzeit, Wochentage und Firmenquelle bleiben");
const neueZeit = triggerAenderung(plan, { at: "09:30" }).trigger as any;
check(neueZeit.at === "09:30" && neueZeit.companySource?.minScore === 70, "{ at } ändert nur die Uhrzeit");
const ersetzt = triggerAenderung(plan, { kind: "schedule", intervalMinutes: 60 }).trigger as any;
check(ersetzt.intervalMinutes === 60 && ersetzt.at === undefined && ersetzt.companySource === undefined, "mit kind wird der Trigger ersetzt (wie bisher)");
check((triggerAenderung({ kind: "manual" }, { at: "08:00" }).trigger as any).kind === "schedule", "manueller Workflow mit { at }: wird Zeitplan (wie bisher)");

console.log(fails === 0 ? "\nalle Fälle bestanden" : `\n${fails} Fall/Fälle fehlgeschlagen`);
process.exit(fails === 0 ? 0 : 1);
