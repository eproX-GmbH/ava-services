// Verfolgung im Entwurfs-Postfach (docs/PLAN_KONTAKTSTRECKE.md, KS4): Kennung am
// Entwurf, Zuordnung gesendet / Antwort / Ruecklaeufer, Einordnung, LinkedIn,
// keine Doppelmeldung, Wiederholung nach Fehler, fremde Mails bleiben unberuehrt.
// Kein echtes Postfach: Die Lese-Schnittstelle wird durch Beispiel-Mails ersetzt.
//   ../../node_modules/.bin/tsx scripts/test-mail-verfolgung.mts
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomBytes } from "node:crypto";

const DATEN = mkdtempSync(join(tmpdir(), "ava-mailverfolgung-"));
process.env.AVA_DATA_DIR = DATEN;
process.env.AVA_SECRETS_KEY = randomBytes(32).toString("hex");
const load = async (p: string) => { const m: any = await import(p); return m.default && typeof m.default === "object" && Object.keys(m.default).length > 0 ? m.default : m; };

const postfach = await load("../src/main/mail-entwurf/postfach.ts");
const { buildMailEntwurfTools } = await load("../src/main/agent/tools/mail-entwurf.ts");
const { buildMailVerfolgungTools } = await load("../src/main/agent/tools/mail-verfolgung.ts");
const { MailVerfolgung, ERSTER_LAUF_TAGE } = await load("../src/main/mail-entwurf/verfolgung/dienst.ts");
const { VerfolgungSpeicher, verfolgungSpeicher, AUFBEWAHREN_TAGE } = await load("../src/main/mail-entwurf/verfolgung/speicher.ts");
const { verfolgungVerfuegbar, taktBegrenzen } = await load("../src/main/mail-entwurf/verfolgung/einstellung.ts");
const { idHash, betreffNormal } = await load("../src/main/mail-entwurf/verfolgung/kennung.ts");
const { widerspruchRegel, ohneZitat, automatischeAntwort, rueckkehrDatum, modellAntwortLesen, TEXT_MAX } = await load("../src/main/mail-entwurf/verfolgung/einordnung.ts");
const { kopfLesen, mailLesen } = await load("../src/main/mail-entwurf/verfolgung/mail-lesen.ts");
const { linkedinLesen, linkedinKandidat } = await load("../src/main/mail-entwurf/verfolgung/linkedin.ts");
const { zustellberichtLesen } = await load("../src/main/mail-entwurf/verfolgung/zustellbericht.ts");
const { KOPF_FELDER, gesendetOrdner } = await load("../src/main/mail-entwurf/verfolgung/postfach-lesen.ts");
const { ANTWORT_KLASSEN } = await load("../src/shared/kontaktstrecke-types.ts");
const { simpleParser } = await import("mailparser");
const MailComposer: any = (await import("nodemailer/lib/mail-composer")).default;

let fails = 0;
const check = (ok: boolean, msg: string) => { if (!ok) fails++; console.log(`${ok ? "  ok" : "  FAIL"} ${msg}`); };
const abschnitt = (t: string) => console.log(`\n${t}`);

const TAG = 86_400_000;
const JETZT = Date.now();
const vor = (ms: number) => new Date(JETZT - ms);
// Versanddaten liegen kurz nach dem Ablegen (die Entwürfe entstehen erst in diesem Lauf).
const nach = (ms: number) => new Date(JETZT + ms);
const isoTag = (t: number) => new Date(t).toISOString().slice(0, 10);
const deTag = (t: number) => { const d = new Date(t); return `${String(d.getUTCDate()).padStart(2, "0")}.${String(d.getUTCMonth() + 1).padStart(2, "0")}.${d.getUTCFullYear()}`; };

// ---- Beispiel-Mails ---------------------------------------------------------------------

const bauen = async (o: Record<string, unknown>): Promise<string> => (await new MailComposer(o).compile().build()).toString("utf8");

/** Nur die Kopfzeilen, die die Verfolgung beim Server anfragt (wie BODY.PEEK[HEADER.FIELDS (...)]). */
function kopfBlock(roh: string): Buffer {
  const kopf = roh.slice(0, roh.indexOf("\r\n\r\n"));
  const zeilen: string[] = [];
  let nimm = false;
  for (const z of kopf.split("\r\n")) {
    if (/^[ \t]/.test(z)) { if (nimm) zeilen.push(z); continue; }
    nimm = (KOPF_FELDER as readonly string[]).includes(z.slice(0, z.indexOf(":")).toLowerCase());
    if (nimm) zeilen.push(z);
  }
  return Buffer.from(`${zeilen.join("\r\n")}\r\n\r\n`);
}

type TestMail = { uid: number; roh: string; eingang: Date };

/** Nachgebautes Postfach hinter der kleinen Lese-Schnittstelle. */
class TestPostfach {
  ordnerListe: { gesendet: string | null; eingang: string } = { gesendet: "Sent", eingang: "INBOX" };
  mails: Record<string, TestMail[]> = { Sent: [], INBOX: [] };
  uidValidity: Record<string, string> = { Sent: "1", INBOX: "1" };
  geoeffnet: Array<{ pfad: string; uid: number }> = [];
  kopfAnfragen: Array<{ pfad: string; ab: any; geliefert: number[] }> = [];
  verbindungen = 0;
  geschlossen = 0;
  verbindenFehler: Error | null = null;
  inhaltFehler = 0;
  ordnerSperre: Promise<void> | null = null;

  dazu(pfad: string, uid: number, roh: string, eingang: Date = vor(30 * 60_000)): void {
    this.mails[pfad]!.push({ uid, roh, eingang });
  }

  fabrik = async () => {
    if (this.verbindenFehler) throw this.verbindenFehler;
    this.verbindungen++;
    return {
      ordner: async () => { if (this.ordnerSperre) await this.ordnerSperre; return this.ordnerListe; },
      kopfzeilen: async (pfad: string, ab: any) => {
        const alle = this.mails[pfad] ?? [];
        const uv = this.uidValidity[pfad]!;
        const fort = ab.uidValidity === uv && ab.nachUid !== null;
        const tagBeginn = Date.UTC(ab.seit.getUTCFullYear(), ab.seit.getUTCMonth(), ab.seit.getUTCDate());
        const treffer = alle.filter((m) => (fort ? m.uid > ab.nachUid : m.eingang.getTime() >= tagBeginn)).sort((a, b) => a.uid - b.uid);
        const teil = treffer.slice(0, ab.hoechstens);
        this.kopfAnfragen.push({ pfad, ab, geliefert: teil.map((m) => m.uid) });
        return { uidValidity: uv, uidNext: Math.max(0, ...alle.map((m) => m.uid)) + 1, mails: teil.map((m) => ({ uid: m.uid, kopf: kopfBlock(m.roh), eingang: m.eingang })), mehr: treffer.length > teil.length };
      },
      inhalt: async (pfad: string, uid: number, maxBytes: number) => {
        this.geoeffnet.push({ pfad, uid });
        if (this.inhaltFehler > 0) { this.inhaltFehler--; throw new Error("Verbindung abgebrochen"); }
        const m = (this.mails[pfad] ?? []).find((x) => x.uid === uid);
        return m ? Buffer.from(m.roh).subarray(0, maxBytes) : null;
      },
      schliessen: async () => { this.geschlossen++; },
    };
  };
}

// ---- Entwurfs-Postfach einrichten (nachgebauter Server fuer das Ablegen) -------------------

const abgelegt: Array<{ pfad: string; inhalt: Buffer }> = [];
const imapFabrik = async () => ({
  connect: async () => {},
  list: async () => [{ path: "INBOX" }, { path: "Drafts", specialUse: "\\Drafts" }, { path: "Sent", specialUse: "\\Sent" }],
  append: async (pfad: string, inhalt: Buffer) => { abgelegt.push({ pfad, inhalt }); },
  logout: async () => {},
});
const ICH = "joyce@firma.de";
const eingerichtet = await postfach.postfachEinrichten({ anbieter: "ionos", host: "imap.ionos.de", port: 993, secure: true, benutzer: ICH, absender: ICH, name: "Joyce R." }, "geheim", imapFabrik);
check(eingerichtet.ok === true, "Entwurfs-Postfach für den Test eingerichtet");

const sig = new AbortController().signal;
const fragen: Array<{ kind: string; prompt: string; options: Array<{ value: string; label: string }> }> = [];
let antwortAufFrage: (f: any) => string = (f) => f.confirmValue;
const ctx: any = {
  conversationId: "c1",
  signal: sig,
  ui: {
    confirmAction: async (f: any) => { fragen.push(f); return antwortAufFrage(f); },
    // Einschalten ist ein hartes Opt-in und fragt immer direkt (kein Modus, keine dauerhafte Erlaubnis).
    askChoice: async (prompt: string, options: any[]) => { const f = { kind: "opt-in", prompt, options, confirmValue: "ja" }; fragen.push(f); return antwortAufFrage(f); },
  },
};

// ---- 1. Kennung am Entwurf ----------------------------------------------------------------
abschnitt("Kennung am Entwurf");

const [einzeln, sammel] = buildMailEntwurfTools({ imapFabrik });
const rA = await einzeln.run(
  einzeln.parseArgs({ an: ["Anna.Muster@Firma-A.de"], betreff: "Ihre neue Halle in Bünde", text: "Sehr geehrte Frau Muster,\n\nich habe gelesen …\n\nWenn Sie keine weiteren Mails wünschen, genügt eine kurze Antwort.\n\nViele Grüße\nJoyce", companyId: "DE_A", personId: "p-anna", leadId: "lead-a", stufe: "opener" }),
  ctx,
);
const mimeA = await simpleParser(abgelegt.at(-1)!.inhalt);
const idA: string = mimeA.messageId!;
check(rA.ok === true && typeof idA === "string" && /^<[0-9a-f-]{36}@firma\.de>$/.test(idA), `Entwurf trägt eine eigene Message-ID: ${idA}`);
check(mimeA.headers.get("x-ava-ref") === rA.ref && /^[A-Za-z0-9_-]{16}$/.test(rA.ref), `neutrale Kopfzeile X-AVA-Ref gesetzt und zurückgegeben: ${rA.ref}`);
check(rA.belegHash === idHash(idA) && /^[0-9a-f]{64}$/.test(rA.belegHash), "belegHash = Hash der Message-ID");
check(!/anna|muster|firma-a|DE_A|p-anna|lead-a|opener/i.test(`${rA.ref} ${idA.replace("@firma.de", "")}`), "Kennung enthält keine Personen- oder Firmendaten");
const speicher = verfolgungSpeicher();
const eA = speicher.entwuerfe().find((e: any) => e.ref === rA.ref);
check(!!eA && eA.zustand === "abgelegt" && eA.an[0] === "anna.muster@firma-a.de" && eA.companyId === "DE_A" && eA.personId === "p-anna" && eA.leadId === "lead-a" && eA.stufe === "opener" && eA.betreff === "Ihre neue Halle in Bünde", "Speicher: Empfänger klein, Betreff, Bezug, Zustand abgelegt");
const dateiEntwuerfe = join(DATEN, "mail-entwurf", "verfolgung", "entwuerfe.json");
check(existsSync(dateiEntwuerfe) && !readFileSync(dateiEntwuerfe, "utf8").includes(idA.slice(1, 37)) && readFileSync(dateiEntwuerfe, "utf8").includes(rA.belegHash), "gespeichert wird nur der Hash der Message-ID");

const empfaenger = ["bernd@firma-b.de", "carla@firma-c.de", "dora@firma-d.de", "emil@firma-e.de", "fritz@firma-f.de", "gerda@firma-g.de", "hans@firma-h.de", "ida@firma-i.de"];
const rS = await sammel.run(
  sammel.parseArgs({ entwuerfe: empfaenger.map((an, i) => ({ an: [an], betreff: `Ihr Kommentar zu KI (${an.slice(0, 1).toUpperCase()})`, text: `Guten Tag,\n\n…\n\nViele Grüße\nJoyce`, companyId: `DE_${an.slice(0, 1).toUpperCase()}`, ...(i === 0 ? { stufe: "opener" } : {}) })) }),
  ctx,
);
const stapelMime = await Promise.all(abgelegt.slice(-empfaenger.length).map((a) => simpleParser(a.inhalt)));
const ids: Record<string, string> = { A: idA };
const refs: Record<string, string> = { A: rA.ref };
stapelMime.forEach((m: any, i: number) => { const k = empfaenger[i]!.slice(0, 1).toUpperCase(); ids[k] = m.messageId; refs[k] = m.headers.get("x-ava-ref"); });
check(rS.abgelegt === 8 && new Set(Object.values(ids)).size === 9 && new Set(Object.values(refs)).size === 9, "Stapel: jeder Entwurf mit eigener Message-ID und eigener Kennung");
check(rS.entwuerfe.every((e: any, i: number) => e.ref === refs[empfaenger[i]!.slice(0, 1).toUpperCase()] && e.belegHash === idHash(ids[empfaenger[i]!.slice(0, 1).toUpperCase()]) && e.companyId), "Stapel gibt je Entwurf ref, belegHash und Bezug zurück");
check(speicher.entwuerfe().length === 9 && speicher.entwuerfe().every((e: any) => e.zustand === "abgelegt"), "neun Entwürfe gemerkt, alle „abgelegt“");

// ---- 2. Werkzeug: Stand, Einschalten -----------------------------------------------------
abschnitt("Selbstbedienung: Stand und Einschalten");

const tp = new TestPostfach();
const ereignisse: any[] = [];
let scheitern = 0;
const protokoll: string[] = [];
const modellAufrufe: Array<{ system: string; prompt: string }> = [];
let modellAntwort: (prompt: string) => string | null = () => '{"klasse":"unklar","begruendung":"Nichts erkennbar.","wiedervorlage":null}';
const dienst = new MailVerfolgung({
  onEreignis: async (e: any) => { if (scheitern > 0) { scheitern--; throw new Error("Protokoll nicht erreichbar"); } ereignisse.push(e); },
  postfach: tp.fabrik,
  modell: async (x: any) => { modellAufrufe.push(x); return modellAntwort(x.prompt); },
  // Der erste Durchgang prueft die Zuordnung; das Wiederholen hat einen eigenen Abschnitt.
  modellVersuche: 1,
  log: (z: string) => protokoll.push(z),
});
const [werkzeug] = buildMailVerfolgungTools({ verfolgung: dienst });

const s0 = await werkzeug.run(werkzeug.parseArgs({ aktion: "stand" }), ctx);
check(s0.stand.an === false && s0.stand.zahlen.verfolgt === 9 && s0.stand.zahlen.offen === 9 && /ausgeschaltet/.test(s0.text), `Stand vor dem Einschalten: ${s0.text}`);
const lAus = await dienst.lauf();
check(lAus.status === "aus" && tp.verbindungen === 0, "ausgeschaltet: kein Lauf, keine Verbindung zum Postfach");

antwortAufFrage = () => "nein";
const abgelehnt = await werkzeug.run(werkzeug.parseArgs({ aktion: "einschalten" }), ctx);
const frage = fragen.at(-1)!;
check(abgelehnt.userDeclined === true && dienst.stand().an === false, "Einschalten abgelehnt → bleibt aus");
check(frage.kind === "opt-in" && frage.prompt.includes(ICH) && /gesendeten Mails nur Empfänger, Betreff und Datum/.test(frage.prompt) && /Das mache ich nicht/.test(frage.prompt) && /andere Mails öffnen oder speichern/.test(frage.prompt) && /senden, beantworten, verschieben, löschen oder als gelesen markieren/.test(frage.prompt) && /KI-Modell/.test(frage.prompt), "Einschalt-Text sagt, was gelesen wird und was nicht");
check(!/IMAP|Header|Message-ID|Kopfzeile|UID|PLAN_|\bKS\d/i.test(frage.prompt) && !/LinkedIn in deinem Posteingang/.test(frage.prompt), "Einschalt-Text ohne Fachjargon und ohne Plan-Verweis; LinkedIn nur, wenn gewünscht");
antwortAufFrage = (f) => f.confirmValue;
const an = await werkzeug.run(werkzeug.parseArgs({ aktion: "einschalten" }), ctx);
check(an.ok === true && an.stand.an === true && an.stand.linkedin === false && an.stand.taktMinuten === 15 && /Das mache ich nicht/.test(an.text), "Einschalten bestätigt → an, Takt 15 Minuten, LinkedIn aus; Antwort nennt, was gilt");

// ---- 3. Erster Lauf: gesendet, Antworten, Rückläufer --------------------------------------
abschnitt("Erster Lauf");

const vonMir = `"Joyce R." <${ICH}>`;
const neuB = "<neu-b-4711@mail.firma.de>";
const neuE = "<neu-e-4712@mail.firma.de>";
// Gesendet-Ordner
tp.dazu("Sent", 1, await bauen({ from: vonMir, to: "dora@firma-d.de", subject: "Ihr Kommentar zu KI (D)", text: "alt", messageId: "<uralt@mail.firma.de>", date: vor(20 * TAG) }), vor(20 * TAG));
tp.dazu("Sent", 2, await bauen({ from: vonMir, to: "anna.muster@firma-a.de", subject: "Ihre neue Halle in Bünde", text: "…", messageId: idA, date: nach(60_000) }));
tp.dazu("Sent", 3, await bauen({ from: vonMir, to: "Bernd <Bernd@Firma-B.de>", subject: "  ihr KOMMENTAR zu   KI (B)", text: "…", messageId: neuB, date: nach(120_000) }));
tp.dazu("Sent", 4, await bauen({ from: vonMir, to: "jemand@fremd.example", subject: "Privat GEHEIMWORT-GESENDET", text: "privat", messageId: "<privat-1@mail.firma.de>", date: nach(120_000) }));
tp.dazu("Sent", 5, await bauen({ from: vonMir, to: "carla@firma-c.de", subject: "Ganz anderer Betreff", text: "…", messageId: "<neu-c@mail.firma.de>", date: nach(120_000) }));
tp.dazu("Sent", 6, await bauen({ from: vonMir, to: "emil@firma-e.de", subject: "Vom Nutzer geänderter Betreff", text: "…", messageId: neuE, headers: { "X-AVA-Ref": refs.E }, date: nach(120_000) }));

// Posteingang
const zitat = `\n\nAm 07.12.2026 um 10:00 schrieb Joyce R. <${ICH}>:\n> Sehr geehrte Frau Muster,\n> Wenn Sie keine weiteren Mails wünschen, genügt eine kurze Antwort.\n`;
const wvTag = JETZT + 100 * TAG;
const bisTag = JETZT + 20 * TAG;
tp.dazu("INBOX", 10, await bauen({ from: "Shop <news@shop.example>", to: ICH, subject: "Angebote GEHEIMWORT-NEWSLETTER", text: "Jetzt sparen. To unsubscribe click here.", messageId: "<nl-1@shop.example>", headers: { "List-Unsubscribe": "<https://shop.example/u>" } }));
tp.dazu("INBOX", 11, await bauen({ from: "freund@privat.example", to: ICH, subject: "Abendessen GEHEIMWORT-PRIVAT", text: "Kommst du Freitag? GEHEIMTEXT-PRIVAT", messageId: "<p-1@privat.example>" }));
tp.dazu("INBOX", 12, await bauen({ from: "Anna Muster <Anna.Muster@Firma-A.de>", to: ICH, subject: "AW: Ihre neue Halle in Bünde", text: `Guten Tag,\n\ndas klingt interessant, rufen Sie mich gern an.${zitat}`, messageId: "<antwort-a@firma-a.de>", inReplyTo: idA, references: idA }));
tp.dazu("INBOX", 13, await bauen({ from: "bernd@firma-b.de", to: ICH, subject: "Re: ihr KOMMENTAR zu KI (B)", text: "Wir haben dafür schon einen Anbieter, was wäre bei Ihnen anders?", messageId: "<antwort-b@firma-b.de>", references: ["<irgendwas@x.example>", neuB] }));
tp.dazu("INBOX", 14, await bauen({ from: "carla@firma-c.de", to: ICH, subject: "Ihre Anfrage", text: `Guten Tag, im Moment passt es nicht. Melden Sie sich bitte ab dem ${deTag(wvTag)} wieder, im neuen Quartal.`, messageId: "<antwort-c@firma-c.de>" }));
const dsnD = [
  "From: Mail Delivery System <MAILER-DAEMON@mx.firma.de>", `To: ${ICH}`, "Subject: Undelivered Mail Returned to Sender", "Message-ID: <dsn-d@mx.firma.de>", `Date: ${vor(3600_000).toUTCString()}`,
  "MIME-Version: 1.0", 'Content-Type: multipart/report; report-type=delivery-status; boundary="B1"', "Auto-Submitted: auto-replied", "",
  "--B1", "Content-Type: text/plain; charset=utf-8", "", "This is the mail system. Your message could not be delivered.", "",
  "--B1", "Content-Type: message/delivery-status", "", "Reporting-MTA: dns; mx.firma.de", "",
  "Final-Recipient: rfc822; Dora@Firma-D.de", "Action: failed", "Status: 5.1.1", "Diagnostic-Code: smtp; 550 5.1.1 <dora@firma-d.de>: Recipient address rejected:", "    User unknown in virtual mailbox table", "",
  "--B1", "Content-Type: text/rfc822-headers", "", `From: ${ICH}`, "To: dora@firma-d.de", "Subject: Ihr Kommentar zu KI (D)", `Message-ID: ${ids.D}`, "", "--B1--", "",
].join("\r\n");
tp.dazu("INBOX", 15, dsnD);
tp.dazu("INBOX", 16, await bauen({ from: "emil@firma-e.de", to: ICH, subject: "Automatische Antwort: Vom Nutzer geänderter Betreff", text: `Vielen Dank für Ihre Nachricht. Ich bin bis einschließlich ${deTag(bisTag)} nicht im Büro. GEHEIMTEXT-ABWESEND`, messageId: "<auto-e@firma-e.de>", inReplyTo: neuE, headers: { "Auto-Submitted": "auto-replied", "X-Auto-Response-Suppress": "All" } }));
tp.dazu("INBOX", 17, await bauen({ from: "fritz@firma-f.de", to: ICH, subject: "AW: Ihr Kommentar zu KI (F)", text: "Bitte nehmen Sie mich aus Ihrem Verteiler. Keine weiteren E-Mails! GEHEIMTEXT-WIDERSPRUCH", messageId: "<antwort-f@firma-f.de>", inReplyTo: ids.F }));
tp.dazu("INBOX", 18, await bauen({ from: "gerda@firma-g.de", to: ICH, subject: "AW: Ihr Kommentar zu KI (G)", text: "Wir verbitten uns derartige Zuschriften ausdrücklich.", messageId: "<antwort-g@firma-g.de>", inReplyTo: ids.G }));
tp.dazu("INBOX", 19, await bauen({ from: "hans@firma-h.de", to: ICH, subject: "AW: Ihr Kommentar zu KI (H)", text: `Modellausfall bitte. ${"lang ".repeat(3000)}`, messageId: "<antwort-h1@firma-h.de>", inReplyTo: ids.H }));
tp.dazu("INBOX", 20, await bauen({ from: "hans@firma-h.de", to: ICH, subject: "AW: Ihr Kommentar zu KI (H)", text: "Modellunsinn bitte.", messageId: "<antwort-h2@firma-h.de>", inReplyTo: ids.H }));
const liAngenommenDe = await bauen({ from: "LinkedIn <invitations@linkedin.com>", to: ICH, subject: "Max Mustermann hat Ihre Einladung angenommen", messageId: "<li-1@linkedin.com>", text: "Max Mustermann hat Ihre Einladung angenommen.\n\nProfil ansehen: https://www.linkedin.com/comm/in/max-mustermann-123abc?trk=eml\n", html: '<p><a href="https://www.linkedin.com/comm/in/joyce-eigen-999?trk=x"><img alt="Sie"></a></p><p><a href="https://www.linkedin.com/comm/in/max-mustermann-123abc?trk=eml&amp;x=1">Max Mustermann</a> hat Ihre Einladung angenommen.</p>' });
const liKommentarEn = await bauen({ from: "LinkedIn <notifications-noreply@linkedin.com>", to: ICH, subject: "Erika Musterfrau commented on your post", messageId: "<li-2@linkedin.com>", text: "Erika Musterfrau commented on your post\n\nErika Musterfrau\nHead of Sales at Beispiel AG\n\nGreat point about onboarding, we see the same pattern in our team.\n\nView comment: https://www.linkedin.com/comm/feed/update/urn%3Ali%3Aactivity%3A7123456789012345678?trk=eml\n\nProfile: https://www.linkedin.com/comm/in/erika-musterfrau?trk=eml\n\nUnsubscribe: https://www.linkedin.com/comm/psettings/email-unsubscribe\n" });
tp.dazu("INBOX", 21, liAngenommenDe);
tp.dazu("INBOX", 22, liKommentarEn);
tp.dazu("INBOX", 25, await bauen({ from: "anna.muster@firma-a.de", to: ICH, subject: "Gelesen: Ihre neue Halle in Bünde", messageId: "<mdn-a@firma-a.de>", inReplyTo: idA, text: "x" }).then((r) => r.replace(/Content-Type: text\/plain[^\r\n]*/i, "Content-Type: multipart/report; report-type=disposition-notification; boundary=\"X\"")));

modellAntwort = (p) => {
  if (/interessant/.test(p)) return 'Gern:\n```json\n{"klasse":"interesse","begruendung":"Bittet um einen Anruf.","wiedervorlage":null}\n```';
  if (/Anbieter/.test(p)) return '{"klasse":"einwand","begruendung":"Hat bereits einen Anbieter und fragt nach dem Unterschied.","wiedervorlage":null}';
  if (/Quartal/.test(p)) return `{"klasse":"spaeter","begruendung":"Möchte später wieder angesprochen werden.","wiedervorlage":"${isoTag(wvTag)}"}`;
  if (/verbitten/.test(p)) return '{"klasse":"widerspruch","begruendung":"Untersagt weitere Zuschriften.","wiedervorlage":null}';
  if (/Modellausfall/.test(p)) throw new Error("Modell nicht erreichbar");
  if (/Modellunsinn/.test(p)) return "Das kann ich leider nicht einordnen.";
  return '{"klasse":"interesse","begruendung":"Falsch, die Regel hätte greifen müssen.","wiedervorlage":null}';
};

const l1 = await dienst.lauf();
check(l1.status === "ok" && l1.ausstehend === 0, `erster Lauf ok: ${l1.gemeldet} Ereignisse gemeldet`);
const ersteGesendet = tp.kopfAnfragen.find((a) => a.pfad === "Sent")!;
const zurueck = (JETZT - ersteGesendet.ab.seit.getTime()) / TAG;
check(ersteGesendet.ab.nachUid === null && Math.abs(zurueck - ERSTER_LAUF_TAGE) < 0.01 && ERSTER_LAUF_TAGE === 14 && !ersteGesendet.geliefert.includes(1), "erster Lauf geht höchstens 14 Tage zurück (ältere Mail nicht einmal angefragt)");

const finde = (art: string, email?: string) => ereignisse.filter((e) => e.art === art && (email === undefined || e.email === email));
const gA = finde("gesendet", "anna.muster@firma-a.de")[0];
check(!!gA && gA.belegHash === idHash(idA) && gA.companyId === "DE_A" && gA.personId === "p-anna" && gA.leadId === "lead-a" && gA.stufe === "opener" && Math.abs(Date.parse(gA.zeitpunkt) - (JETZT + 60_000)) < 2000, "gesendet (Kennung erhalten): Versanddatum, Beleg und Bezug stimmen");
const gB = finde("gesendet", "bernd@firma-b.de")[0];
check(!!gB && gB.belegHash === idHash(neuB) && gB.companyId === "DE_B" && gB.stufe === "opener", "gesendet (Kennung ersetzt): Rückfall über Empfänger und Betreff, neue Message-ID als Beleg");
const gE = finde("gesendet", "emil@firma-e.de")[0];
check(!!gE && gE.belegHash === idHash(neuE), "gesendet: Treffer über die neutrale Kopfzeile, obwohl Message-ID und Betreff geändert wurden");
check(finde("gesendet").length === 3 && !finde("gesendet", "carla@firma-c.de").length && !finde("gesendet", "dora@firma-d.de").length, "anderer Betreff oder außerhalb der 14 Tage → nicht als gesendet gemeldet");
check(!tp.geoeffnet.some((g) => g.pfad === "Sent"), "im Gesendet-Ordner wird keine Mail geöffnet (nur Kopfzeilen)");

const aA = finde("antwort", "anna.muster@firma-a.de")[0];
check(!!aA && aA.klasse === "interesse" && aA.belegHash === idHash("<antwort-a@firma-a.de>") && aA.leadId === "lead-a" && aA.begruendung === "Bittet um einen Anruf.", "Antwort über In-Reply-To zugeordnet und als Interesse eingeordnet");
const aB = finde("antwort", "bernd@firma-b.de")[0];
check(!!aB && aB.klasse === "einwand" && aB.companyId === "DE_B", "Antwort auf die gesendete Fassung (neue Message-ID in References) zugeordnet");
const aC = finde("antwort", "carla@firma-c.de")[0];
check(!!aC && aC.klasse === "spaeter" && aC.wiedervorlage === isoTag(wvTag) && aC.companyId === "DE_C", `Antwort nur über die Absenderadresse zugeordnet; „später“ mit Wiedervorlage ${aC?.wiedervorlage}`);
const rD = finde("ruecklaeufer")[0];
check(finde("ruecklaeufer").length === 1 && rD.email === "dora@firma-d.de" && /5\.1\.1/.test(rD.grund) && /User unknown/.test(rD.grund) && !rD.grund.includes("@") && rD.grund.length <= 200 && rD.companyId === "DE_D" && rD.belegHash === idHash("<dsn-d@mx.firma.de>"), `Zustellbericht (message/delivery-status) → Rückläufer: ${rD?.grund}`);
const aE = finde("antwort", "emil@firma-e.de")[0];
check(!!aE && aE.klasse === "abwesenheit" && aE.wiedervorlage === isoTag(bisTag + TAG), `automatische Antwort → Abwesenheit, Rückkehr ${aE?.wiedervorlage}`);
const aF = finde("antwort", "fritz@firma-f.de")[0];
check(!!aF && aF.klasse === "widerspruch", "eindeutige Formulierung → Widerspruch (Regel)");
const aG = finde("antwort", "gerda@firma-g.de")[0];
check(!!aG && aG.klasse === "widerspruch", "Modell sagt Widerspruch → Widerspruch");
const aH = finde("antwort", "hans@firma-h.de");
check(aH.length === 2 && aH.every((e) => e.klasse === "unklar"), "Modell scheitert (Fehler, kein JSON) → unklar");
check(ereignisse.every((e) => /^[0-9a-f]{64}$/.test(e.belegHash) && !Number.isNaN(Date.parse(e.zeitpunkt)) && (e.klasse === undefined || ANTWORT_KLASSEN.includes(e.klasse)) && (!e.email || e.email === e.email.toLowerCase())), "alle Ereignisse: Beleg-Hash, Zeitpunkt, Klasse aus der festen Liste, Adresse klein");

const prompts = modellAufrufe.map((m) => m.prompt).join("\n---\n");
check(modellAufrufe.length === 6, `Modell nur für die sechs Antworten ohne eindeutige Regel gefragt (${modellAufrufe.length})`);
check(!/GEHEIMTEXT-WIDERSPRUCH|GEHEIMTEXT-ABWESEND|GEHEIMTEXT-PRIVAT|GEHEIMWORT/.test(prompts), "Widerspruch (Regel), Abwesenheit und fremde Mails gehen nicht ans Modell");
check(!/keine weiteren Mails/.test(prompts) && !/schrieb Joyce/.test(prompts), "zitierte eigene Ansprache wird vor dem Modellaufruf abgeschnitten (kein falscher Widerspruch)");
const langer = modellAufrufe.find((m) => /Modellausfall/.test(m.prompt))!;
check(langer.prompt.length < TEXT_MAX + 600 && TEXT_MAX === 4000 && /<untrusted-mail>/.test(langer.prompt), `Text höchstens 4000 Zeichen im Modellaufruf (${langer.prompt.length} mit Rahmen)`);

const offenIds = tp.geoeffnet.filter((g) => g.pfad === "INBOX").map((g) => g.uid).sort((a, b) => a - b);
check(JSON.stringify(offenIds) === JSON.stringify([12, 13, 14, 15, 16, 17, 18, 19, 20]), `geöffnet nur Antworten und Zustellbericht: ${offenIds.join(",")}`);
check(![10, 11, 21, 22, 25].some((u) => offenIds.includes(u)), "fremde Mails, Rundbrief, Lesebestätigung und LinkedIn (aus) bleiben ungeöffnet");
const dateiStand = join(DATEN, "mail-entwurf", "verfolgung", "stand.json");
const aufPlatte = readFileSync(dateiEntwuerfe, "utf8") + readFileSync(dateiStand, "utf8");
check(!/GEHEIM|rufen Sie mich|verbitten|Abendessen|Angebote|shop\.example|privat\.example/.test(aufPlatte), "auf der Platte steht kein Mailtext und nichts von fremden Mails");
check(!protokoll.some((z) => /@firma-|GEHEIM|rufen Sie/.test(z)), "Protokoll ohne Adressen und Mailtext");

const z1 = dienst.stand().zahlen;
const zustand = (k: string) => speicher.entwuerfe().find((e: any) => e.ref === refs[k]).zustand;
check(zustand("A") === "beantwortet" && zustand("B") === "beantwortet" && zustand("C") === "beantwortet" && zustand("D") === "unzustellbar" && zustand("E") === "gesendet" && zustand("I") === "abgelegt", "Zustände: beantwortet, unzustellbar, gesendet (Abwesenheit ist keine Antwort), abgelegt");
check(z1.verfolgt === 9 && z1.beantwortet === 6 && z1.unzustellbar === 1 && z1.gesendet === 1 && z1.offen === 1 && z1.ausstehend === 0, `Zahlen: ${JSON.stringify(z1)}`);

// ---- 4. Nichts doppelt -------------------------------------------------------------------
abschnitt("Nichts wird doppelt gemeldet");

const nVor = ereignisse.length;
const offenVor = tp.geoeffnet.length;
const modellVor = modellAufrufe.length;
const l2 = await dienst.lauf();
const letzteEingang = tp.kopfAnfragen.filter((a) => a.pfad === "INBOX").at(-1)!;
check(l2.status === "ok" && ereignisse.length === nVor && tp.geoeffnet.length === offenVor, "zweiter Lauf ohne neue Mails: keine Ereignisse, nichts geöffnet");
check(letzteEingang.ab.nachUid === 25 && letzteEingang.ab.uidValidity === "1" && letzteEingang.geliefert.length === 0, "Fortschritt je Ordner gemerkt (UIDVALIDITY und letzte UID)");
tp.uidValidity.Sent = "2";
tp.uidValidity.INBOX = "2";
const l3 = await dienst.lauf();
check(l3.status === "ok" && ereignisse.length === nVor && modellAufrufe.length === modellVor, "neuer Abgleich nach Wechsel der Ordner-Gültigkeit: keine Doppelmeldung, kein zweiter Modellaufruf");
check(JSON.stringify(tp.geoeffnet.slice(offenVor).map((g) => g.uid)) === "[15]", "beim neuen Abgleich wird nur der Zustellbericht noch einmal gelesen (bekannte Antworten nicht)");

// ---- 5. Fehlgeschlagene Übergabe wird wiederholt --------------------------------------------
abschnitt("onEreignis scheitert → Wiederholung");

tp.dazu("Sent", 7, await bauen({ from: vonMir, to: "ida@firma-i.de", subject: "Ihr Kommentar zu KI (I)", text: "…", messageId: ids.I, date: vor(60_000) }), vor(60_000));
tp.dazu("INBOX", 26, await bauen({ from: "ida@firma-i.de", to: ICH, subject: "AW: Ihr Kommentar zu KI (I)", text: "Das klingt interessant.", messageId: "<antwort-i@firma-i.de>", inReplyTo: ids.I }), vor(30_000));
scheitern = 1;
const l4 = await dienst.lauf();
check(l4.status === "ok" && ereignisse.length === nVor && l4.ausstehend === 2 && dienst.stand().zahlen.ausstehend === 2, "Übergabe scheitert: nichts gilt als gemeldet, beide Ereignisse des Kontakts warten (Reihenfolge bleibt)");
check(zustand("I") === "beantwortet", "der Zustand des Entwurfs ist trotzdem schon bekannt");
const l5 = await dienst.lauf();
const neu = ereignisse.slice(nVor);
check(l5.gemeldet === 2 && neu.length === 2 && neu[0].art === "gesendet" && neu[1].art === "antwort" && neu[1].klasse === "interesse" && neu[0].email === "ida@firma-i.de", "nächster Takt übergibt erneut, in der richtigen Reihenfolge");
await dienst.lauf();
check(ereignisse.length === nVor + 2 && dienst.stand().zahlen.ausstehend === 0, "danach nicht noch einmal");

// ---- 6. LinkedIn (getrennt schaltbar) -----------------------------------------------------
abschnitt("LinkedIn-Benachrichtigungen");

check(!ereignisse.some((e) => e.art.startsWith("linkedin")), "LinkedIn aus: keine LinkedIn-Ereignisse");
const li = await werkzeug.run(werkzeug.parseArgs({ aktion: "einstellen", linkedin: true }), ctx);
check(li.ok === true && li.stand.linkedin === true && /Mails von LinkedIn in deinem Posteingang/.test(fragen.at(-1)!.prompt) && /Andere Mails von LinkedIn öffne ich nicht/.test(fragen.at(-1)!.prompt), "LinkedIn zuschalten fragt mit Erklärung");
tp.dazu("INBOX", 30, liAngenommenDe.replace("<li-1@linkedin.com>", "<li-3@linkedin.com>"));
tp.dazu("INBOX", 31, liKommentarEn.replace("<li-2@linkedin.com>", "<li-4@linkedin.com>"));
tp.dazu("INBOX", 32, await bauen({ from: "LinkedIn Job Alerts <jobalerts-noreply@linkedin.com>", to: ICH, subject: "10 neue Jobs für Sie GEHEIMWORT-JOBS", text: "Jobs", messageId: "<li-5@linkedin.com>" }));
tp.dazu("INBOX", 33, await bauen({ from: "LinkedIn <invitations@linkedin.com>", to: ICH, subject: "Falscher Fuffziger hat Ihre Einladung angenommen", text: "x", messageId: "<li-6@betrug.example>", headers: { "Authentication-Results": "mx.firma.de; dkim=fail header.d=linkedin.com; spf=fail" } }));
const offenVorLi = tp.geoeffnet.length;
await dienst.lauf();
const ang = ereignisse.find((e) => e.art === "linkedin_angenommen");
const kom = ereignisse.find((e) => e.art === "linkedin_kommentar");
check(!!ang && ang.person === "Max Mustermann" && ang.profilUrl === "https://www.linkedin.com/in/max-mustermann-123abc" && ang.belegHash === idHash("<li-3@linkedin.com>"), `deutsch „Einladung angenommen“: ${ang?.person}, ${ang?.profilUrl} (nicht das eigene Profil)`);
check(!!kom && kom.person === "Erika Musterfrau" && kom.beitragUrl === "https://www.linkedin.com/feed/update/urn:li:activity:7123456789012345678/" && kom.profilUrl === "https://www.linkedin.com/in/erika-musterfrau" && /Great point about onboarding/.test(kom.auszug ?? ""), `englisch „commented on your post“: ${kom?.person}, Beitrag und Auszug`);
check(JSON.stringify(tp.geoeffnet.slice(offenVorLi).map((g) => g.uid)) === "[30,31]", "andere LinkedIn-Mails und eine mit gescheiterter Echtheitsprüfung bleiben ungeöffnet");
check(ereignisse.filter((e) => e.art.startsWith("linkedin")).length === 2 && modellAufrufe.length === modellVor + 1, "LinkedIn-Mails gehen an kein Modell");
// Weitere Wortlaute direkt
const liMail = async (subject: string, text: string, html?: string) => mailLesen(Buffer.from(await bauen({ from: "LinkedIn <notifications-noreply@linkedin.com>", to: ICH, subject, text, ...(html ? { html } : {}), messageId: `<${randomBytes(4).toString("hex")}@linkedin.com>` })));
const liEnAng = linkedinLesen(await liMail("Erika Musterfrau accepted your invitation. Explore her network", "See profile https://www.linkedin.com/in/erika-musterfrau/"));
check(liEnAng?.art === "linkedin_angenommen" && liEnAng.person === "Erika Musterfrau" && liEnAng.profilUrl === "https://www.linkedin.com/in/erika-musterfrau", "englisch „accepted your invitation“");
const liDeKom = linkedinLesen(await liMail("Max Mustermann und 3 weitere Personen haben Ihren Beitrag kommentiert", "Max Mustermann und 3 weitere Personen haben Ihren Beitrag kommentiert\n\nDas deckt sich mit unserer Erfahrung im Vertrieb.\n\nhttps://www.linkedin.com/comm/feed/update/urn:li:activity:7000000000000000001/"));
check(liDeKom?.art === "linkedin_kommentar" && liDeKom.person === "Max Mustermann" && liDeKom.beitragUrl === "https://www.linkedin.com/feed/update/urn:li:activity:7000000000000000001/" && /deckt sich/.test(liDeKom.auszug ?? ""), "deutsch „haben Ihren Beitrag kommentiert“ (mit „und 3 weitere“)");
const liDeErw = linkedinLesen(await liMail("Dr. Max Mustermann hat Sie in einem Kommentar erwähnt", "x"));
const liEnErw = linkedinLesen(await liMail("Erika Musterfrau mentioned you in a comment", "x"));
check(liDeErw?.art === "linkedin_kommentar" && liDeErw.person === "Dr. Max Mustermann" && liEnErw?.art === "linkedin_kommentar" && liEnErw.person === "Erika Musterfrau", "„hat Sie erwähnt“ / „mentioned you“");
check(linkedinLesen(await liMail("Ihr Wochenrückblick", "Neuigkeiten")) === null && !linkedinKandidat(await kopfLesen(Buffer.from("From: LinkedIn <x@linkedin.com>\r\nSubject: 10 neue Jobs\r\n\r\n"))), "andere LinkedIn-Mails sind kein Ereignis");

// ---- 7. Netzfehler, Start und Stopp --------------------------------------------------------
abschnitt("Netzfehler, Start und Stopp");

tp.verbindenFehler = Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" });
const lF = await dienst.lauf();
check(lF.status === "fehler" && !!dienst.stand().letzterFehler, `Netzfehler beim Verbinden: Lauf endet sauber (${lF.fehler})`);
tp.verbindenFehler = null;
tp.dazu("INBOX", 40, await bauen({ from: "anna.muster@firma-a.de", to: ICH, subject: "AW: Ihre neue Halle in Bünde", text: "Noch eine Frage zum Anbieter.", messageId: "<antwort-a2@firma-a.de>", inReplyTo: idA }), vor(10_000));
tp.inhaltFehler = 1;
const nNetz = ereignisse.length;
const lF2 = await dienst.lauf();
check(lF2.status === "fehler" && ereignisse.length === nNetz, "Netzfehler beim Lesen einer Mail: nichts gemeldet");
const lOk = await dienst.lauf();
check(lOk.status === "ok" && ereignisse.length === nNetz + 1 && ereignisse.at(-1).klasse === "einwand" && dienst.stand().letzterFehler === null, "nächster Takt holt die Mail nach");

{
  // Das Modell antwortet nicht: erst beim naechsten Takt noch einmal, dann ohne Einordnung melden.
  let ausfaelle = 1;
  const wieder = new MailVerfolgung({
    onEreignis: async (e: any) => { ereignisse.push(e); }, postfach: tp.fabrik, log: (z: string) => protokoll.push(z),
    modell: async () => { if (ausfaelle > 0) { ausfaelle--; throw new Error("Bad Request"); } return '{"klasse":"interesse","begruendung":"Will telefonieren.","wiedervorlage":null}'; },
  });
  const antwort = async (uid: number, id: string) => tp.dazu("INBOX", uid, await bauen({ from: "anna.muster@firma-a.de", to: ICH, subject: "AW: Ihre neue Halle in Bünde", text: "Können wir nächste Woche telefonieren?", messageId: `<${id}@firma-a.de>`, inReplyTo: idA }), vor(5_000));
  await antwort(41, "antwort-a3");
  await antwort(42, "antwort-a4");
  const vorher = ereignisse.length;
  const l1 = await wieder.lauf();
  check(l1.status === "ok" && ereignisse.length === vorher && speicher.fortschritt("eingang").letzteUid === 40, "Modell antwortet nicht: noch nichts gemeldet, die Mail bleibt für den nächsten Takt");
  await wieder.lauf();
  check(ereignisse.length === vorher + 2 && ereignisse.slice(vorher).every((e) => e.klasse === "interesse") && speicher.fortschritt("eingang").letzteUid === 42, "beim nächsten Takt richtig eingeordnet, auch die folgende");
  ausfaelle = 2;
  await antwort(43, "antwort-a5");
  await wieder.lauf();
  await wieder.lauf();
  check(ereignisse.length === vorher + 3 && ereignisse.at(-1).klasse === "unklar" && /KI-Modell war gestört/.test(ereignisse.at(-1).begruendung), "bleibt es dabei: nach zwei Versuchen ohne Einordnung gemeldet");
}

const geschlossenVor = tp.geschlossen;
let freigeben: () => void = () => {};
tp.ordnerSperre = new Promise<void>((r) => { freigeben = r; });
const haengt = dienst.lauf();
await new Promise((r) => setTimeout(r, 20));
const doppelt = await dienst.lauf();
await dienst.stop();
check(doppelt.status === "laeuft" && tp.geschlossen === geschlossenVor + 1, "stop() schließt die offene Verbindung; ein zweiter Lauf startet nicht parallel");
freigeben();
tp.ordnerSperre = null;
const abgebrochen = await haengt;
check(abgebrochen.status === "pausiert", "der unterbrochene Lauf endet als pausiert, ohne Fehler");

const verbVor = tp.verbindungen;
const mitTakt = new MailVerfolgung({ onEreignis: async () => {}, postfach: tp.fabrik, ersterTaktMs: 10 });
mitTakt.start();
mitTakt.start();
await new Promise((r) => setTimeout(r, 120));
check(tp.verbindungen === verbVor + 1, "start(): erster Lauf nach der Wartezeit, doppeltes start() ohne zweiten Zeitgeber");
await mitTakt.stop();
check((mitTakt as any).timer === null, "stop(): kein Zeitgeber mehr");
const pausiert = new MailVerfolgung({ onEreignis: async () => {}, postfach: tp.fabrik, aktiv: () => false });
const lP = await pausiert.lauf();
check(lP.status === "pausiert" && tp.verbindungen === verbVor + 1, "aktiv() = false (Worker-Modus, abgemeldet): Takt wird ausgelassen");

// ---- 8. Ausschalten, Microsoft ---------------------------------------------------------------
abschnitt("Ausschalten und Microsoft 365");

const taktNeu = await werkzeug.run(werkzeug.parseArgs({ aktion: "einstellen", taktMinuten: 30 }), ctx);
check(taktNeu.ok === true && taktNeu.stand.taktMinuten === 30 && taktBegrenzen(1) === 5 && taktBegrenzen(999) === 120, "Takt einstellbar, begrenzt auf 5 bis 120 Minuten");
let ungueltig = false;
try { werkzeug.parseArgs({ aktion: "einstellen", taktMinuten: 2 }); } catch { ungueltig = true; }
check(ungueltig, "Takt unter 5 Minuten wird abgelehnt");
const aus = await werkzeug.run(werkzeug.parseArgs({ aktion: "ausschalten" }), ctx);
check(aus.ok === true && aus.stand.an === false && aus.stand.linkedin === false && /Ich lese dann nichts mehr/.test(fragen.at(-1)!.prompt), "Ausschalten über Rückfrage");
const verbAus = tp.verbindungen;
check((await dienst.lauf()).status === "aus" && tp.verbindungen === verbAus, "ausgeschaltet: kein Zugriff aufs Postfach");
check(speicher.fortschritt("eingang") === null && speicher.fortschritt("gesendet") === null, "Fortschritt vergessen: erneutes Einschalten beginnt wieder mit höchstens 14 Tagen");
const pruefAus = await werkzeug.run(werkzeug.parseArgs({ aktion: "pruefen" }), ctx);
check(pruefAus.ok === false && /ausgeschaltet/.test(pruefAus.text), "„pruefen“ bei ausgeschalteter Verfolgung liest nichts");

const msStand = { eingerichtet: true as const, anbieter: "microsoft", host: "outlook.office365.com", port: 993, secure: true, benutzer: "a@firma.de", absender: "a@firma.de", name: null, ordner: "Drafts", geprueft: null };
const vMs = verfolgungVerfuegbar(msStand);
check(vMs.ok === false && /Microsoft 365/.test(vMs.grund) && /nicht verfügbar/.test(vMs.grund), `Microsoft 365: ${vMs.ok === false ? vMs.grund : ""}`);
check(verfolgungVerfuegbar({ ...msStand, anbieter: "andere" }).ok === false && verfolgungVerfuegbar({ ...msStand, anbieter: "andere", host: "imap.beispiel.de" }).ok === true, "auch über „anderer Anbieter“ mit Microsoft-Server gesperrt; anderer Server geht");
const msDienst = new MailVerfolgung({ onEreignis: async () => {}, postfach: tp.fabrik, postfachStand: () => msStand });
const [msWerkzeug] = buildMailVerfolgungTools({ verfolgung: msDienst });
const fragenVor = fragen.length;
const msAn = await msWerkzeug.run(msWerkzeug.parseArgs({ aktion: "einschalten" }), ctx);
check(msAn.ok === false && /nicht verfügbar/.test(msAn.text) && fragen.length === fragenVor && (await msDienst.lauf()).status === "nicht_verfuegbar", "Werkzeug und Dienst melden bei Microsoft klar „nicht verfügbar“, ohne Rückfrage");
const ohne = verfolgungVerfuegbar({ eingerichtet: false });
check(ohne.ok === false && /Mail-Entwürfe/.test(ohne.grund), "ohne Entwurfs-Postfach: Hinweis auf die Einstellungen");
dienst.einstellen({ an: true });
check(dienst.stand().an === true, "wieder eingeschaltet (für die nächste Prüfung)");
postfach.postfachEntfernen();
check(dienst.stand().verfuegbar === false && dienst.stand().an === false && (await dienst.lauf()).status === "nicht_verfuegbar", "Postfach entfernt: Verfolgung nicht mehr verfügbar");
await postfach.postfachEinrichten({ anbieter: "ionos", host: "imap.ionos.de", port: 993, secure: true, benutzer: ICH, absender: ICH, name: "Joyce R." }, "geheim", imapFabrik);
check(dienst.stand().verfuegbar === true && dienst.stand().an === false, "dasselbe Postfach neu eingerichtet: Verfolgung bleibt aus, bis sie wieder eingeschaltet wird");
const [leer] = buildMailVerfolgungTools({ verfolgung: null });
check((await leer.run(leer.parseArgs({ aktion: "stand" }), ctx)).ok === false, "Werkzeug ohne Dienst meldet „nicht verfügbar“");

// ---- 9. Regeln einzeln -----------------------------------------------------------------------
abschnitt("Regeln: Widerspruch, Abwesenheit, Zitat, Datum");

const widerspruch = [
  "Bitte senden Sie mir keine weiteren Mails.",
  "Ich möchte keine Werbung mehr erhalten.",
  "Bitte sehen Sie von weiteren Kontaktaufnahmen ab.",
  "Hiermit erkläre ich meinen Werbewiderspruch.",
  "Nehmen Sie mich bitte aus dem Verteiler.",
  "Bitte aus Ihrer Mailingliste streichen!",
  "Ich widerspreche der Nutzung meiner Daten zu Werbezwecken gemäß Art. 21 DSGVO.",
  "Widerspruch nach Art. 21 Abs. 2 DSGVO.",
  "Kontaktieren Sie mich bitte nicht mehr.",
  "Bitte nicht mehr anschreiben.",
  "Löschen Sie bitte umgehend meine Daten.",
  "unsubscribe",
  "Please unsubscribe me.",
  "Remove me from your list.",
  "Stop emailing me!",
  "Do not contact me again.",
];
const keinWiderspruch = [
  "Vielen Dank, das klingt interessant. Rufen Sie mich gern an.",
  "Wir haben aktuell keinen Bedarf, danke.",
  "Ich habe keine Mails von Ihnen erhalten, können Sie das noch einmal senden?",
  "Bitte rufen Sie mich nicht vor 10 Uhr an.",
  "To unsubscribe from this newsletter click here.",
  "Melden Sie sich im Februar noch einmal.",
];
const falschNegativ = widerspruch.filter((t) => !widerspruchRegel(t));
const falschPositiv = keinWiderspruch.filter((t) => widerspruchRegel(t));
check(falschNegativ.length === 0, `Widerspruchs-Formulierungen erkannt (${widerspruch.length})${falschNegativ.length ? `, nicht erkannt: ${falschNegativ.join(" | ")}` : ""}`);
check(falschPositiv.length === 0, `kein Widerspruch bei Interesse, Absage, Rückfrage, Fußzeile${falschPositiv.length ? `, fälschlich: ${falschPositiv.join(" | ")}` : ""}`);

const outlookZitat = "Gern nächste Woche.\n\nVon: Joyce R. <joyce@firma.de>\nGesendet: Montag, 7. Dezember 2026 10:00\nAn: Anna\nBetreff: Halle\n\nWenn Sie keine weiteren Mails wünschen, genügt eine kurze Antwort.";
check(ohneZitat(outlookZitat) === "Gern nächste Woche." && !widerspruchRegel(ohneZitat(outlookZitat)), "Zitat im Outlook-Stil wird abgeschnitten");
const unten = "Am 07.12.2026 um 10:00 schrieb Joyce:\n> Wenn Sie keine weiteren Mails wünschen …\n> Viele Grüße\n\nDanke, bitte rufen Sie an.";
check(ohneZitat(unten) === "Danke, bitte rufen Sie an.", "Antwort unter dem Zitat bleibt erhalten");

const kopf = async (zeilen: string[]) => kopfLesen(Buffer.from(`${zeilen.join("\r\n")}\r\n\r\n`));
check(automatischeAntwort(await kopf(["From: a@b.de", "Subject: Re: Hallo", "Auto-Submitted: auto-replied"])) && automatischeAntwort(await kopf(["From: a@b.de", "Subject: Hallo", "X-Autoreply: yes"])) && automatischeAntwort(await kopf(["From: a@b.de", "Subject: Hallo", "Precedence: auto_reply"])) && automatischeAntwort(await kopf(["From: a@b.de", "Subject: Hallo", "X-Auto-Response-Suppress: DR, OOF, AutoReply"])) && automatischeAntwort(await kopf(["From: a@b.de", "Subject: Out of Office: Hallo"])), "automatische Antwort an Kopfzeilen und Betreff erkannt");
check(!automatischeAntwort(await kopf(["From: a@b.de", "Subject: AW: Hallo", "Auto-Submitted: no"])) && !automatischeAntwort(await kopf(["From: a@b.de", "Subject: AW: Hallo"])), "gewöhnliche Antwort ist keine automatische");

const bezug = new Date("2026-12-20T09:00:00Z");
check(rueckkehrDatum("Ich bin bis einschließlich 06.01.2027 nicht im Büro.", bezug) === "2027-01-07", "„bis einschließlich 06.01.2027“ → 07.01.");
check(rueckkehrDatum("Ab dem 11. Januar bin ich wieder erreichbar.", bezug) === "2027-01-11", "„ab dem 11. Januar wieder erreichbar“ (Jahr ergänzt)");
check(rueckkehrDatum("Ich bin vom 20.12. bis 03.01. im Urlaub.", bezug) === "2027-01-04", "„vom 20.12. bis 03.01.“ → 04.01.");
check(rueckkehrDatum("I am out of the office until January 5, 2027.", bezug) === "2027-01-06" && rueckkehrDatum("I will be back on 4 January.", bezug) === "2027-01-04", "englische Abwesenheitsnotizen");
check(rueckkehrDatum("Ich bin derzeit nicht erreichbar.", bezug) === undefined && rueckkehrDatum("Ich war bis 01.03.2024 im Urlaub.", bezug) === undefined, "ohne oder mit vergangenem Datum: keine Wiedervorlage");

check(modellAntwortLesen('{"klasse":"spaeter","begruendung":"x","wiedervorlage":"2027-02-01"}', bezug)?.wiedervorlage === "2027-02-01" && modellAntwortLesen('{"klasse":"spaeter","begruendung":"x","wiedervorlage":"2020-02-01"}', bezug)?.wiedervorlage === undefined && modellAntwortLesen('{"klasse":"absage","begruendung":"x","wiedervorlage":"2027-02-01"}', bezug)?.wiedervorlage === undefined, "Wiedervorlage nur bei „später“ und nur mit plausiblem Datum");
check(modellAntwortLesen('{"klasse":"begeistert","begruendung":"x"}', bezug) === null && modellAntwortLesen("kein json", bezug) === null && modellAntwortLesen('{"klasse":"absage"}', bezug)?.klasse === "absage", "Modellantwort wird geprüft: unbekannte Klasse und Nicht-JSON werden verworfen");
check(betreffNormal("AW: Re:  Hallo   Welt ") === "hallo welt" && betreffNormal("WG: Hallo Welt") === "hallo welt", "Betreff-Vergleich ohne Vorsätze, Groß-/Kleinschreibung und Mehrfach-Leerzeichen");

const schlicht = await mailLesen(Buffer.from(await bauen({ from: "MAILER-DAEMON@mx.example", to: ICH, subject: "Mail delivery failed: returning message to sender", text: "A message that you sent could not be delivered:\n\n  dora@firma-d.de\n    550 5.1.1 mailbox unavailable\n", messageId: "<b2@mx.example>" })));
const sb = zustellberichtLesen(schlicht, new Set([ICH]));
check(sb.unzustellbar.length === 1 && sb.unzustellbar[0].email === "dora@firma-d.de" && /5\.1\.1/.test(sb.unzustellbar[0].grund), "Zustellbericht ohne maschinenlesbaren Teil: Rückfall über das vorhandene Muster");
const verzoegert = await mailLesen(Buffer.from(dsnD.replace("Action: failed", "Action: delayed").replace("Status: 5.1.1", "Status: 4.4.1")));
check(zustellberichtLesen(verzoegert, new Set([ICH])).unzustellbar.length === 0, "verzögerte Zustellung ist kein Rückläufer");
check(gesendetOrdner([{ path: "INBOX" }, { path: "Gesendete Objekte" }]) === "Gesendete Objekte" && gesendetOrdner([{ path: "INBOX" }, { path: "Verschickt", specialUse: "\\Sent" }]) === "Verschickt" && gesendetOrdner([{ path: "INBOX" }]) === null, "Gesendet-Ordner über Kennzeichen oder Namen");

// ---- 10. Speicher: Aufbewahrung, kaputte Dateien ---------------------------------------------
abschnitt("Speicher");

const dir2 = mkdtempSync(join(tmpdir(), "ava-mailverfolgung-sp-"));
const sp = new VerfolgungSpeicher(dir2);
sp.entwurfMerken({ messageId: "<alt@x>", ref: "alt", an: ["A@B.de"], betreff: "", bezug: null }, new Date(JETZT - (AUFBEWAHREN_TAGE + 1) * TAG));
sp.entwurfMerken({ messageId: "<neu@x>", ref: "neu", an: ["a@b.de"], betreff: "x", bezug: { companyId: "c" } });
sp.aufraeumen(new Date(JETZT));
check(AUFBEWAHREN_TAGE === 400 && sp.entwuerfe().length === 1 && sp.entwuerfe()[0].ref === "neu", "Aufbewahrung begrenzt: älter als 400 Tage wird entfernt");
const e1 = { art: "gesendet", zeitpunkt: new Date().toISOString(), belegHash: "h1", email: "a@b.de" };
check(sp.ereignisVormerken(e1) === true && sp.ereignisVormerken({ ...e1 }) === false, "dasselbe Ereignis wird nur einmal vorgemerkt");
const wieder = new VerfolgungSpeicher(dir2);
check(wieder.entwuerfe().length === 1 && wieder.ausstehend().length === 1, "Stand übersteht einen Neustart");
wieder.alsGemeldet(e1);
check(new VerfolgungSpeicher(dir2).ausstehend().length === 0 && new VerfolgungSpeicher(dir2).bekannt(e1), "gemeldete Ereignisse bleiben bekannt");
const dir3 = mkdtempSync(join(tmpdir(), "ava-mailverfolgung-kaputt-"));
mkdirSync(dir3, { recursive: true });
writeFileSync(join(dir3, "entwuerfe.json"), JSON.stringify({ version: 1, entwuerfe: [{ ref: "ok", idHash: "h", an: ["a@b.de"], betreff: "x", abgelegtAm: new Date().toISOString(), zustand: "abgelegt" }, { ref: "kaputt", zustand: "erfunden" }, "unsinn"] }));
writeFileSync(join(dir3, "stand.json"), "{ kein json");
const kaputt = new VerfolgungSpeicher(dir3);
check(kaputt.entwuerfe().length === 1 && kaputt.entwuerfe()[0].ref === "ok" && kaputt.ausstehend().length === 0 && kaputt.fortschritt("eingang") === null, "gespeicherte Dateien werden geprüft: ungültige Einträge und kaputtes JSON schaden nicht");

if (fails > 0) { console.log(`\n${fails} Fehler`); process.exit(1); }
console.log("\nMail-Verfolgung ok");
process.exit(0);
