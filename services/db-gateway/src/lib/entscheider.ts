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

import type { FeldWert, FeldWerte, FirmenDaten, QuellenStand } from "./kontaktstrecke/felder";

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
  rolleSeitJahre: number | null;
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
  /** Gruende fuer jedes "nicht entscheidbar" und Lesehinweise, in Alltagssprache. */
  hinweise: string[];
}

export interface EntscheiderErgebnis {
  companyId: string;
  name: string | null;
  /** Was vorliegt: da, laeuft (Abruf unterwegs), fehlt (nie abgerufen), nicht_moeglich. */
  stand: { register: QuellenStand; gesellschafterliste: QuellenStand; kontakte: QuellenStand };
  gesellschafterliste: { gelesen: boolean | null; gesellschafter: number | null; quelle: string | null; hinweis: string | null };
  personen: EntscheiderPerson[];
  /** Hinweise zur Firma: was noch laeuft oder fehlt und was als Naechstes sinnvoll ist. */
  hinweise: string[];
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
      rolleSeitJahre: wert<number>(w, "person.rolleSeitJahre", "number"),
      istGesellschafter: wert<boolean>(w, "person.istGesellschafter", "boolean"),
      anteilProzent: wert<number>(w, "person.anteilProzent", "number"),
      mittelbarBeteiligt: wert<boolean>(w, "person.mittelbarBeteiligt", "boolean"),
      anteilMittelbarProzent: wert<number>(w, "person.anteilMittelbarProzent", "number"),
      beteiligt,
      anteilGesamtProzent: wert<number>(w, "person.anteilGesamtProzent", "number"),
      geschaeftsfuehrenderGesellschafter: istOrgan === true && beteiligt === true ? true : istOrgan === false || beteiligt === false ? false : null,
      linkedinVorhanden: linkedinDa,
      linkedin: linkedinDa === true ? ((w["kontakt.linkedin"]?.quelleUrl ?? "").trim() || null) : null,
      linkedinSicher: wert<boolean>(w, "kontakt.linkedinSicher", "boolean"),
      email: wert<boolean>(w, "kontakt.email", "boolean"),
      emailStatus: wert<string>(w, "kontakt.emailStatus", "string"),
      telefon: wert<boolean>(w, "kontakt.telefon", "boolean"),
      position: wert<string>(w, "person.position", "string"),
      hinweise,
    };
  });

  const stand = { register: d.stand[1], gesellschafterliste: d.stand[2], kontakte: d.stand[4] };
  const hinweise: string[] = [];
  if (stand.register === "laeuft") hinweise.push("Das Registerblatt wird gerade gelesen. Die Personen folgen, sobald der Abruf fertig ist.");
  else if (stand.register === "fehlt") hinweise.push("Das Registerblatt ist noch nicht gelesen. Die Firma zuerst aufnehmen bzw. neu verarbeiten.");
  if (stand.gesellschafterliste === "laeuft") hinweise.push("Die Gesellschafterliste wird gerade gelesen. Die Beteiligungen folgen, sobald sie da ist.");
  else if (stand.gesellschafterliste === "fehlt") hinweise.push("Die Gesellschafterliste ist noch nicht gelesen. AVA holt sie mit dem Registerabruf der Firma nach.");
  if (stand.kontakte === "fehlt") hinweise.push("Die Kontakte der Firma sind noch nicht verarbeitet (ohne gefundene Website startet die Kontaktsuche nicht). LinkedIn-Profile lassen sich je Person gezielt suchen.");
  else if (stand.kontakte === "laeuft") hinweise.push("Die Kontakte der Firma werden gerade verarbeitet. LinkedIn-Profile und Adressen folgen.");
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
    hinweise,
  };
}
