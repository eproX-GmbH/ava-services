// Entscheider einer Firma (Umsetzungskatalog 2026-12-13, B11 M8).
//
// Befund Patrick: Ein Workflow "geschaeftsfuehrende Gesellschafter mit LinkedIn-Profil auf die
// Heute-Liste" musste drei Werkzeug-Ergebnisse (Registerblatt, Gesellschafterliste, Kontakte)
// selbst ueber Namen verbinden; das Sprachmodell bekam vom Gesellschafter nur das Geburtsjahr und
// kannte keine Holding. Nur die Kontaktstrecke fuehrte die drei Quellen je Person sauber zusammen.
//
// Diese Datei stellt genau diese Zusammenfuehrung als EIN Ergebnis bereit, fuer Chat, Workflow und
// MCP: je Person des Registerblatts die Rolle, die Beteiligung (unmittelbar, mittelbar ueber eine
// Holding, Quote), der zugeordnete Kontakt (LinkedIn, Mail, Telefon) und wie sicher jede Zuordnung
// ist. Der Abgleich selbst bleibt in lib/kontaktstrecke/felder-lader.ts (eine Regel fuer alle).
// Drei Werte ueberall: true, false oder null = nicht entscheidbar (mit Grund in `hinweise`).

import type { Beginn } from "./gesellschafter-seit";
import type { Abweichung, FeldWert, FeldWerte, FirmenDaten, QuellenStand } from "./kontaktstrecke/felder";

export interface EntscheiderPerson {
  companyId: string;
  firma: string | null;
  /** Kennung der Person in den Stammdaten (verflechtungen_person), wenn bekannt. */
  personId: string | null;
  name: string;
  rolle: string | null;
  /** Geschaeftsfuehrer, Vorstand, Inhaber oder persoenlich haftender Gesellschafter; Prokuristen nicht. */
  istOrgan: boolean | null;
  geburtsjahr: number | null;
  /** Volle Jahre laut Geburtsdatum im Register; null = nicht bekannt. */
  alter: number | null;
  rolleSeitJahre: number | null;
  /** Bestellung in DIESER Gesellschaft (B34); mindestens = belegt ist nur die frueheste Nennung. */
  geschaeftsfuehrerSeit: Beginn | null;
  /** Aelteste Gesellschafterliste, seit der die Person ohne Unterbrechung genannt ist; immer mindestens. */
  gesellschafterSeit: Beginn | null;
  /** Steht selbst in der Gesellschafterliste der Firma. */
  istGesellschafter: boolean | null;
  anteilProzent: number | null;
  /** Haelt ueber eine zwischengeschaltete Firma (Holding). */
  mittelbarBeteiligt: boolean | null;
  anteilMittelbarProzent: number | null;
  /** Unmittelbar oder mittelbar beteiligt. */
  beteiligt: boolean | null;
  anteilGesamtProzent: number | null;
  /** Organ UND beteiligt. null = eine der beiden Angaben ist nicht entscheidbar. */
  geschaeftsfuehrenderGesellschafter: boolean | null;
  /**
   * Haelt unmittelbar und mittelbar zusammen mehr als die Haelfte (B16, Wunsch Patrick). Eine
   * Zusatzangabe: Ob jemand geschaeftsfuehrender Gesellschafter ist, haengt nicht daran.
   * null = beteiligt, aber die Gesamtquote laesst sich nicht durchrechnen, oder nicht entscheidbar.
   */
  beherrschend: boolean | null;
  /** In den Kontaktdaten der Firma ist ein LinkedIn-Profil der Person bekannt; null = Kontakte nicht entscheidbar. */
  linkedinVorhanden: boolean | null;
  /** Adresse des LinkedIn-Profils aus den Kontaktdaten der Firma, sonst null. */
  linkedin: string | null;
  /** true = Bezug des Profils zur Firma geprueft; null = Profil bekannt, Bezug ungeprueft. */
  linkedinSicher: boolean | null;
  email: boolean | null;
  emailStatus: string | null;
  telefon: boolean | null;
  position: string | null;
  /**
   * Die Gesellschafterliste fuehrt vermutlich dieselbe Person mit anderem Namen oder Geburtsdatum
   * (B34, PM-2026-0080). Beteiligung und Quote stehen dann auf null; ein Mensch entscheidet.
   */
  abweichung: Abweichung | null;
  /** Name, unter dem die Person in den Kontaktdaten der Firma steht; null = kein zugeordneter Kontakt. */
  kontaktName: string | null;
  /** Gruende fuer jedes "nicht entscheidbar" und Lesehinweise, in Alltagssprache. */
  hinweise: string[];
}

/**
 * Was fuer ein Urteil noch fehlt und sich nachholen laesst (B16). Die Leseroute nennt es nur;
 * angestossen wird es ueber lib/entscheider-nachholen.ts.
 */
export interface EntscheiderLuecken {
  /** Registerblatt nie gelesen, oder der gespeicherte Abruf nennt die Rollen noch nicht. */
  register: boolean;
  /** Gesellschafterliste der Firma nie gelesen oder Lesung gescheitert. */
  gesellschafterliste: boolean;
  /** Firmen der Beteiligungskette (Holdings) ohne gelesene Liste. */
  kette: Array<{ companyId: string; name: string }>;
  /** Fuer Register oder Liste der Firma ist ein Abruf unterwegs. */
  laeuft: boolean;
  /** Firmen aus `kette`, deren Registerlauf gerade offen ist (setzt die Route, nicht diese Datei). */
  ketteLaeuft?: string[];
}

export interface EntscheiderErgebnis {
  companyId: string;
  name: string | null;
  /** Was vorliegt: da, laeuft (Abruf unterwegs), fehlt (nie abgerufen), nicht_moeglich. */
  stand: { register: QuellenStand; gesellschafterliste: QuellenStand; kontakte: QuellenStand };
  gesellschafterliste: { gelesen: boolean | null; gesellschafter: number | null; quelle: string | null; hinweis: string | null };
  personen: EntscheiderPerson[];
  luecken: EntscheiderLuecken;
  /** Hinweise zur Firma: was noch laeuft oder fehlt und was als Naechstes sinnvoll ist. */
  hinweise: string[];
}

/**
 * So lange gilt ein offener Registerlauf ohne neues Zeichen noch als unterwegs. Der Felder-Lader
 * nennt einen Lauf bis zu sieben Tage "laeuft" (richtig fuer die Lead-Pruefung, die taeglich
 * wiederkommt). Fuer das Nachholen waere das zu lang: Ein abgebrochener Lauf hielte das Werkzeug
 * tagelang vom Anstossen ab und liesse jeden Workflow-Schritt bis zur Frist warten.
 */
export const LAUF_FRISCH_MINUTEN = 45;

/**
 * Luecken nach dem tatsaechlichen Stand der Registerlaeufe (B16). `frischOffen` = Firmen mit
 * einem offenen Registerlauf, der sich in den letzten LAUF_FRISCH_MINUTEN gemeldet hat.
 *   * Meldet der Stand "laeuft", ohne dass ein frischer Lauf offen ist, gilt die Quelle als
 *     fehlend: Sie wird nachgeholt statt abgewartet.
 *   * `ketteLaeuft` nennt die Firmen der Kette mit frischem Lauf.
 */
export function lueckenNachLaufStand(e: EntscheiderErgebnis, frischOffen: ReadonlySet<string>, angestossen: ReadonlySet<string> = new Set()): EntscheiderLuecken {
  const ketteLaeuft = e.luecken.kette.map((k) => k.companyId).filter((id) => frischOffen.has(id) || angestossen.has(id));
  // Eben angestossen und seither kein Lauf zu Ende: Der Abruf laeuft, auch wenn der Stand der
  // Quellen ihn (noch) nicht zeigt (angestossenOffen).
  if (angestossen.has(e.companyId)) return { ...e.luecken, laeuft: true, ketteLaeuft };
  if (frischOffen.has(e.companyId)) return { ...e.luecken, ketteLaeuft };
  return {
    ...e.luecken,
    register: e.luecken.register || e.stand.register === "laeuft",
    gesellschafterliste: e.luecken.gesellschafterliste || e.stand.gesellschafterliste === "laeuft",
    laeuft: false,
    ketteLaeuft,
  };
}

/** So lange gilt ein Anstoss ohne sichtbares Ende als laufender Abruf. */
export const ANSTOSS_GILT_MINUTEN = 20;

/**
 * Firmen, deren Abruf dieser Nutzer eben angestossen hat und fuer die seither kein Lauf geendet
 * hat (Pruefung 2026-12-15, Nachtrag zu B16). Der Stand der Laeufe allein genuegt nicht:
 *   * Der Producer meldet "laeuft" erst, wenn er den Auftrag annimmt; ist er beschaeftigt
 *     (frischer Import, Portalfenster voll), vergeht mehr als der Anlauf des Werkzeugs.
 *   * Ein zweiter Lauf derselben Firma im selben Vorgang (Monats-Vorgang der Nachholung) bleibt
 *     unsichtbar, weil ein Endzustand nicht auf "laeuft" zurueckgesetzt wird (event-bus.ts).
 * `endeAm` = juengster Endzustand eines Registerlaufs der Firma. Liegt er nach dem Anstoss,
 * ist der Abruf zu Ende, wie auch immer er ausging.
 */
export function angestossenOffen(a: {
  ids: readonly string[];
  angestossenAm: (id: string) => number | undefined;
  endeAm: (id: string) => number | null | undefined;
  jetzt: number;
}): Set<string> {
  const out = new Set<string>();
  for (const id of a.ids) {
    const am = a.angestossenAm(id);
    if (am === undefined || am > a.jetzt || a.jetzt - am >= ANSTOSS_GILT_MINUTEN * 60_000) continue;
    const ende = a.endeAm(id);
    if (typeof ende === "number" && ende > am) continue;
    out.add(id);
  }
  return out;
}

/** Mehr als die Haelfte der Anteile; false bei 50 % und darunter, null ohne Gesamtquote. */
export function beherrschendAus(beteiligt: boolean | null, anteilGesamtProzent: number | null): boolean | null {
  if (beteiligt === false) return false;
  if (beteiligt !== true || anteilGesamtProzent === null) return null;
  return anteilGesamtProzent > 50;
}

function wert<T extends string | number | boolean>(w: FeldWerte, id: string, typ: "string" | "number" | "boolean"): T | null {
  const v = w[id]?.wert;
  return typeof v === typ ? (v as T) : null;
}

function hinweisVon(w: FeldWerte, ...ids: string[]): string[] {
  const aus: string[] = [];
  for (const id of ids) {
    const h = (w[id] as FeldWert | undefined)?.hinweis?.trim();
    if (h && !aus.includes(h)) aus.push(h);
  }
  return aus;
}

/** Reine Abbildung der Felder einer Firma auf das Entscheider-Ergebnis. */
export function entscheiderAus(d: FirmenDaten): EntscheiderErgebnis {
  const personen: EntscheiderPerson[] = d.personen.map((p) => {
    const w = p.werte;
    const istOrgan = wert<boolean>(w, "person.istOrgan", "boolean");
    const beteiligt = wert<boolean>(w, "person.beteiligt", "boolean");
    const linkedinDa = wert<boolean>(w, "kontakt.linkedin", "boolean");
    const anteilGesamt = wert<number>(w, "person.anteilGesamtProzent", "number");
    const hinweise = hinweisVon(
      w,
      "person.istOrgan",
      "person.rolle",
      "person.istGesellschafter",
      "person.anteilProzent",
      "person.mittelbarBeteiligt",
      "person.beteiligt",
      "kontakt.linkedin",
      "kontakt.linkedinSicher",
      "kontakt.email",
    );
    return {
      companyId: d.companyId,
      firma: d.name,
      personId: p.personId ?? null,
      name: p.name,
      rolle: wert<string>(w, "person.rolle", "string"),
      istOrgan,
      geburtsjahr: wert<number>(w, "person.geburtsjahr", "number"),
      // Nur aus dem vollen Geburtsdatum: mit dem Jahr allein kann das Alter um eins falsch sein.
      alter: w["person.alter"]?.hinweis?.startsWith("Nur das Geburtsjahr") ? null : wert<number>(w, "person.alter", "number"),
      rolleSeitJahre: wert<number>(w, "person.rolleSeitJahre", "number"),
      geschaeftsfuehrerSeit: p.seit?.geschaeftsfuehrer ?? null,
      gesellschafterSeit: p.seit?.gesellschafter ?? null,
      istGesellschafter: wert<boolean>(w, "person.istGesellschafter", "boolean"),
      anteilProzent: wert<number>(w, "person.anteilProzent", "number"),
      mittelbarBeteiligt: wert<boolean>(w, "person.mittelbarBeteiligt", "boolean"),
      anteilMittelbarProzent: wert<number>(w, "person.anteilMittelbarProzent", "number"),
      beteiligt,
      anteilGesamtProzent: anteilGesamt,
      geschaeftsfuehrenderGesellschafter: istOrgan === true && beteiligt === true ? true : istOrgan === false || beteiligt === false ? false : null,
      beherrschend: beherrschendAus(beteiligt, anteilGesamt),
      linkedinVorhanden: linkedinDa,
      linkedin: linkedinDa === true ? ((w["kontakt.linkedin"]?.quelleUrl ?? "").trim() || null) : null,
      linkedinSicher: wert<boolean>(w, "kontakt.linkedinSicher", "boolean"),
      email: wert<boolean>(w, "kontakt.email", "boolean"),
      emailStatus: wert<string>(w, "kontakt.emailStatus", "string"),
      telefon: wert<boolean>(w, "kontakt.telefon", "boolean"),
      position: wert<string>(w, "person.position", "string"),
      abweichung: p.abweichung ?? null,
      kontaktName: p.kontakt?.name ?? null,
      hinweise,
    };
  });

  const stand = { register: d.stand[1], gesellschafterliste: d.stand[2], kontakte: d.stand[4] };
  const hinweise: string[] = [];
  if (stand.register === "laeuft") hinweise.push("Das Registerblatt wird gerade gelesen. Die Personen folgen, sobald der Abruf fertig ist.");
  else if (stand.register === "fehlt")
    hinweise.push(
      personen.length > 0
        ? "Der gespeicherte Registerabruf nennt die Rollen der Personen noch nicht. AVA holt ihn neu, sobald danach gefragt wird."
        : "Das Registerblatt ist noch nicht gelesen. Die Firma zuerst aufnehmen bzw. neu verarbeiten.",
    );
  if (stand.gesellschafterliste === "laeuft") hinweise.push("Die Gesellschafterliste wird gerade gelesen. Die Beteiligungen folgen, sobald sie da ist.");
  else if (stand.gesellschafterliste === "fehlt") hinweise.push("Die Gesellschafterliste ist noch nicht gelesen. AVA holt sie nach, sobald danach gefragt wird.");
  const kette = d.ketteOffen ?? [];
  if (kette.length > 0)
    hinweise.push(`Für die mittelbare Beteiligung fehlt die Gesellschafterliste von ${kette.map((k) => k.name).slice(0, 3).join(", ")}${kette.length > 3 ? ` und ${kette.length - 3} weiteren` : ""}.`);
  if (stand.kontakte === "fehlt") hinweise.push("Die Kontakte der Firma sind noch nicht verarbeitet (ohne gefundene Website startet die Kontaktsuche nicht). LinkedIn-Profile lassen sich je Person gezielt suchen.");
  else if (stand.kontakte === "laeuft") hinweise.push("Die Kontakte der Firma werden gerade verarbeitet. LinkedIn-Profile und Adressen folgen.");
  const zuPruefen = personen.filter((p) => p.abweichung !== null && p.istOrgan !== false);
  if (zuPruefen.length > 0) hinweise.push(`Bitte prüfen: ${zuPruefen.map((p) => `${p.abweichung!.registerName} (Registerblatt) und ${p.abweichung!.listenName} (Gesellschafterliste)`).join("; ")} sind vermutlich dieselbe Person. Bis dahin gilt die Beteiligung als nicht entscheidbar.`);
  const ohneProfil = personen.filter((p) => p.geschaeftsfuehrenderGesellschafter === true && !p.linkedin).map((p) => p.name);
  if (ohneProfil.length > 0 && stand.kontakte !== "laeuft")
    hinweise.push(`Ohne LinkedIn-Profil in den Kontaktdaten: ${ohneProfil.join(", ")}. Gezielt suchen mit Name und dieser Firma (nicht mit der Holding).`);
  const listeHinweis = hinweisVon(d.werte, "firma.gesellschafterlisteSicher", "firma.gesellschafter")[0] ?? null;

  return {
    companyId: d.companyId,
    name: d.name,
    stand,
    gesellschafterliste: {
      gelesen: wert<boolean>(d.werte, "firma.gesellschafterlisteSicher", "boolean"),
      gesellschafter: wert<number>(d.werte, "firma.gesellschafter", "number"),
      quelle: d.werte["firma.gesellschafterlisteSicher"]?.quelle ?? d.werte["firma.gesellschafter"]?.quelle ?? null,
      hinweis: listeHinweis,
    },
    personen,
    luecken: {
      register: stand.register === "fehlt",
      gesellschafterliste: stand.gesellschafterliste === "fehlt",
      kette,
      laeuft: stand.register === "laeuft" || stand.gesellschafterliste === "laeuft",
    },
    hinweise,
  };
}
