// Kontaktstrecke, Zusatz „Leads auf LinkedIn beobachten“: Abgleich der Watchlist mit den
// Leads laufender Strecken. Aufruf in services/desktop:
//   ../../node_modules/.bin/tsx scripts/test-strecken-beobachtung.mts
const load = async (p: string) => { const m: any = await import(p); return m.default && typeof m.default === "object" && Object.keys(m.default).length > 0 ? m.default : m; };
const { StreckenBeobachtung, gleichePerson, namensWoerter, BEOBACHTUNG_MAX } = await load("../src/main/kontaktstrecke/beobachtung.ts");

let fails = 0;
const check = (ok: boolean, msg: string) => { if (!ok) fails++; console.log(`${ok ? "  ok" : "  FAIL"} ${msg}`); };

console.log("Namen");
check(gleichePerson("Dr. Anna Becker", "Anna Becker") && gleichePerson("Becker, Anna", "Anna Maria Becker") && !gleichePerson("Anna Becker", "Anna Beckmann") && !gleichePerson("Becker", "Anna Becker"), "alle Namensteile des Leads müssen beim Kontakt vorkommen; ein einzelner Name reicht nicht");
check(namensWoerter("Prof. Dr. Jürgen Müller").join(" ") === "jurgen muller", "Titel fallen weg, Umlaute werden gefaltet");

console.log("Abgleich");
type Eintrag = { profileUrl: string; label: string; quelle: string; companyId: string | null; aktiv: boolean; fokus: boolean; addedAt: string; lastCheckedAt: string | null };
let liste: Eintrag[] = [];
let addFehler: string | null = null;
const watchlist = {
  list: async () => liste.map((e) => ({ ...e })),
  add: async (e: any) => {
    if (addFehler) return { error: addFehler };
    const neu = { profileUrl: e.profileUrl, label: e.label ?? "", quelle: e.quelle ?? "manuell", companyId: e.companyId ?? null, aktiv: true, fokus: false, addedAt: "", lastCheckedAt: null };
    liste.push(neu);
    return neu;
  },
  remove: async (url: string) => { const n = liste.length; liste = liste.filter((e) => e.profileUrl !== url); return liste.length < n; },
};
let strecken: any[] = [];
let leads: Record<string, any[]> = {};
let profilAufrufe = 0;
const profile: Record<string, string | null> = { "DE_A|Ada A": "https://www.linkedin.com/in/ada-a", "DE_B|Ben B": "https://www.linkedin.com/in/ben-b/", "DE_C|Cy C": null };
let erlaubt = true;
const neu = () => new StreckenBeobachtung({
  client: () => ({ strecken: async () => strecken, leads: async (f: any) => ({ items: leads[f.streckeId] ?? [], gesamt: (leads[f.streckeId] ?? []).length }) }),
  watchlist: () => watchlist,
  profil: async (companyId: string, name: string) => { profilAufrufe++; return profile[`${companyId}|${name}`] ?? null; },
  erlaubt: () => erlaubt,
});
const lead = (id: string, companyId: string, personName: string | null) => ({ id, streckeId: "ks_1", companyId, companyName: `${companyId} GmbH`, personName, status: "aktiv" });

let b = neu();
strecken = [{ id: "ks_1", aktiv: true, optionen: {} }];
leads = { ks_1: [lead("l1", "DE_A", "Ada A")] };
let r = await b.abgleichen();
check(r.aufgenommen === 0 && liste.length === 0 && profilAufrufe === 0, "Zusatz aus (Standard): nichts wird eingetragen und nichts nachgeschlagen");

strecken = [{ id: "ks_1", aktiv: true, optionen: { linkedinBeobachten: true } }];
leads = { ks_1: [lead("l1", "DE_A", "Ada A"), lead("l2", "DE_B", "Ben B"), lead("l3", "DE_C", "Cy C"), lead("l4", "DE_D", null)] };
r = await b.abgleichen();
check(r.aufgenommen === 2 && r.ohneProfil === 1 && liste.every((e) => e.quelle === "strecke") && liste[0]!.label === "Ada A (DE_A GmbH)", "Zusatz an: Leads mit Profil kommen mit Herkunft „strecke“ in die Watchlist; ohne Profil kein Eintrag");
const vorher = profilAufrufe;
r = await b.abgleichen();
check(r.aufgenommen === 0 && r.entfernt === 0 && profilAufrufe === vorher, "zweiter Lauf: nichts zu tun, Profile werden nicht erneut nachgeschlagen");

leads = { ks_1: [lead("l2", "DE_B", "Ben B")] };
r = await b.abgleichen();
check(r.entfernt === 1 && liste.length === 1 && liste[0]!.profileUrl.includes("ben-b"), "Lead nicht mehr in der Strecke: sein Profil kommt wieder heraus");

liste.push({ profileUrl: "https://www.linkedin.com/in/ada-a", label: "Ada", quelle: "manuell", companyId: null, aktiv: true, fokus: true, addedAt: "", lastCheckedAt: null });
leads = { ks_1: [lead("l1", "DE_A", "Ada A")] };
r = await b.abgleichen();
check(r.aufgenommen === 0 && r.entfernt === 1 && liste.length === 1 && liste[0]!.quelle === "manuell" && liste[0]!.fokus === true, "vom Nutzer selbst eingetragenes Profil wird weder überschrieben noch entfernt");
leads = { ks_1: [] };
r = await b.abgleichen();
check(liste.length === 1 && liste[0]!.quelle === "manuell", "auch wenn der Lead die Strecke verlässt, bleibt der eigene Eintrag des Nutzers");

liste = [{ profileUrl: "https://www.linkedin.com/in/ben-b", label: "Ben B", quelle: "strecke", companyId: "DE_B", aktiv: true, fokus: false, addedAt: "", lastCheckedAt: null }];
strecken = [{ id: "ks_1", aktiv: true, optionen: {} }];
leads = { ks_1: [lead("l2", "DE_B", "Ben B")] };
r = await b.abgleichen();
check(r.entfernt === 1 && liste.length === 0, "Zusatz wieder ausgeschaltet: Einträge der Strecke werden entfernt");

liste = [{ profileUrl: "https://www.linkedin.com/in/ben-b", label: "Ben B", quelle: "strecke", companyId: "DE_B", aktiv: true, fokus: false, addedAt: "", lastCheckedAt: null }];
strecken = [{ id: "ks_1", aktiv: true, optionen: { linkedinBeobachten: true } }];
erlaubt = false;
r = await b.abgleichen();
check(r.grund === "nicht_erlaubt" && r.entfernt === 1 && liste.length === 0, "Organisation hat die Watchlist abgeschaltet: nichts Neues, vorhandene Einträge der Strecke weg");
erlaubt = true;

b = neu();
liste = [];
addFehler = "Watchlist voll";
leads = { ks_1: [lead("l1", "DE_A", "Ada A"), lead("l2", "DE_B", "Ben B")] };
r = await b.abgleichen();
check(r.aufgenommen === 0 && liste.length === 0, "Watchlist lehnt ab (z. B. Plan-Deckel): Abbruch statt Versuch für jede Person");
addFehler = null;

b = new StreckenBeobachtung({ client: () => null, watchlist: () => watchlist, profil: async () => null, erlaubt: () => true });
r = await b.abgleichen();
check(r.grund === "nicht_bereit", "ohne Verbindung passiert nichts");
check(BEOBACHTUNG_MAX === 500, "Obergrenze der Profile aus Strecken");

console.log("Profil aus den Kontaktdaten und Auslöser");
const { profilAusKontakten, starteStreckenBeobachtung } = await load("../src/main/kontaktstrecke/beobachtung-start.ts");
const fakt = (pid: string, field: string, value: string) => ({ entityType: "PERSON", entityId: pid, field, value, status: "ACTIVE" });
const kontakteRoh = (fakten: any[]) => ({ companyFacts: fakten, companyObservations: [], employments: [] });
const gw = (fakten: any[]): any => ({ request: async (pfad: string) => { if (!pfad.endsWith("/contacts")) throw new Error(`unbekannt ${pfad}`); return kontakteRoh(fakten); } });
check((await profilAusKontakten(gw([fakt("k1", "fullName", "Dr. Ada Alt"), fakt("k1", "linkedinUrl", "https://www.linkedin.com/in/ada-alt")]), "DE_A", "Ada Alt")) === "https://www.linkedin.com/in/ada-alt", "Profil der Person mit passendem Namen");
check((await profilAusKontakten(gw([fakt("k1", "fullName", "Ada Alt")]), "DE_A", "Ada Alt")) === null, "Person ohne Profil: null");
check((await profilAusKontakten(gw([fakt("k1", "fullName", "Ada Alt"), fakt("k1", "linkedinUrl", "https://www.linkedin.com/in/ada-1"), fakt("k2", "fullName", "Ada Alt"), fakt("k2", "linkedinUrl", "https://www.linkedin.com/in/ada-2")]), "DE_A", "Ada Alt")) === null, "zwei verschiedene Profile zum selben Namen: nicht raten");
check((await profilAusKontakten(gw([fakt("k9", "fullName", "Ben Neu"), fakt("k9", "linkedinUrl", "https://www.linkedin.com/in/ben-neu")]), "DE_A", "Ada Alt")) === null, "anderer Name: null");
{
  liste = [];
  let bereit = false;
  const gwStart: any = { request: async (pfad: string, o: any = {}) => {
    if (pfad === "/v1/kontaktstrecke/strecken") return { items: [{ id: "ks_1", aktiv: true, optionen: { linkedinBeobachten: true } }] };
    if (pfad === "/v1/kontaktstrecke/leads") return { items: [lead("l1", "DE_A", "Ada Alt")], gesamt: 1 };
    if (pfad.endsWith("/contacts")) return kontakteRoh([fakt("k1", "fullName", "Ada Alt"), fakt("k1", "linkedinUrl", "https://www.linkedin.com/in/ada-alt")]);
    throw new Error(`unbekannt ${o.method ?? "GET"} ${pfad}`);
  } };
  const s = starteStreckenBeobachtung({ gateway: gwStart, watchlist: () => watchlist, erlaubt: () => true, bereit: () => bereit, zeiten: { ersterLauf: 20, buendeln: 20 } });
  await new Promise((r) => setTimeout(r, 60));
  check(liste.length === 0, "nicht angemeldet oder im Worker-Modus: der Abgleich läuft nicht");
  bereit = true;
  s.anstossen(); s.anstossen(); s.anstossen();
  await new Promise((r) => setTimeout(r, 80));
  check(liste.length === 1 && liste[0]!.quelle === "strecke" && liste[0]!.profileUrl.includes("ada-alt"), "nach einer Aktivität: gebündelter Abgleich trägt das Profil ein");
  s.stop();
  liste = [];
  s.anstossen();
  await new Promise((r) => setTimeout(r, 60));
  check(liste.length === 0, "nach dem Stopp läuft nichts mehr");
}

if (fails > 0) { console.log(`\n${fails} Fehler`); process.exit(1); }
console.log("\nStrecken-Beobachtung ok");
