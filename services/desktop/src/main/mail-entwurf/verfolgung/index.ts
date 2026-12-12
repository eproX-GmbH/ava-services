// Verfolgung im Entwurfs-Postfach (docs/PLAN_KONTAKTSTRECKE.md, KS4): oeffentliche Teile.
// Den Modellaufruf (`verfolgungModell`) bitte direkt aus ./modell holen; er zieht den
// Modell-Stapel nach und steht deshalb nicht in dieser Sammeldatei.

export type { EntwurfBezug, EntwurfKennung, EntwurfZustand, VerfolgungEinstellung, VerfolgungEreignis, VerfolgungLauf, VerfolgungStand, VerfolgungZahlen } from "../../../shared/mail-verfolgung";
export { MailVerfolgung, ERSTER_LAUF_TAGE, type MailVerfolgungSteuerung, type VerfolgungDeps } from "./dienst";
export { antwortEinordnen, automatischeAntwort, ohneZitat, rueckkehrDatum, widerspruchRegel, type AntwortEinordnung, type ModellAufruf } from "./einordnung";
export { verfolgungEinstellungen, verfolgungVerfuegbar, VerfolgungEinstellungen } from "./einstellung";
export { idHash, neueKennung, REF_KOPFZEILE } from "./kennung";
export { imapVerfolgungPostfach, KOPF_FELDER, type KopfAbruf, type KopfAnfrage, type KopfAntwort, type VerfolgungPostfach, type VerfolgungPostfachFabrik } from "./postfach-lesen";
export { AUFBEWAHREN_TAGE, verfolgungSpeicher, VerfolgungSpeicher, type VerfolgterEntwurf } from "./speicher";
