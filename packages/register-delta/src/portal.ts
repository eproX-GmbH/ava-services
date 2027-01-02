// Registerportal (handelsregister.de) per Selenium: Erweiterte Suche mit
// exakter Registernummer und die Seite der Registerbekanntmachungen.
// Selektoren aus dem Notebook (JSF-Formular "form:*"). Sicherheitsregeln
// (docs/SICHERHEIT_HINTERGRUND_BROWSER.md): headless, Downloads hart
// gesperrt (download_restrictions 3), keine anderen Domains.
//
// Ausnahme SI (2026-09-17, docs/PLAN_STAMMDATEN_DELTA.md S8): Mit `siDownloads`
// darf der Browser den strukturierten Registerinhalt (XJustiz-XML) laden, so wie
// der structured-content-Producer: nur nach Klick auf "SI" in einer Trefferzeile,
// nur in ein eigenes Temp-Verzeichnis, nur XML bis SI_MAX_BYTES, Datei nach dem
// Lesen geloescht, Verzeichnis beim Schliessen entfernt. Andere Domains werden
// nie angesteuert.

import fs from "node:fs";
import os from "node:os";
import { join } from "node:path";
import { Builder, By, until, type WebDriver } from "selenium-webdriver";
import chrome from "selenium-webdriver/chrome";
import { browserProtokoll, neuesProfilVerzeichnis, profilArgumente, ueberwache } from "./browser-lebenszyklus";
import { NichtImPortal, portalGericht } from "./ids";
import { parseErgebnis, SPERR_RE, trefferzahl, type RohZeile, type Treffer } from "./parser";
import { istSiXml, SI_MAX_BYTES } from "./si-parser";
import { CD_MAX_BYTES, istPdf } from "./cd-text";

export const PORTAL_URL = "https://www.handelsregister.de/rp_web/welcome.xhtml";

export type PortalOptionen = {
  chromeBinaryPath?: string;
  headless?: boolean;
  /** Hook fuer Protokollzeilen (Desktop: Producer-Log). */
  log?: (zeile: string) => void;
  /** SI-Downloads (strukturierter Registerinhalt) erlauben; siehe Kopfkommentar. */
  siDownloads?: boolean;
};

export type Suchergebnis = {
  gesperrt: boolean;
  treffer: Treffer[];
  trefferRoh: number | null;
  dauerMs: number;
};

const CHROME_KANDIDATEN = [
  process.env.CHROME_BIN,
  "/usr/bin/chromium",
  "/usr/bin/google-chrome",
  "/usr/bin/google-chrome-stable",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
].filter(Boolean) as string[];

export function findeChrome(explizit?: string): string | undefined {
  for (const p of [explizit, ...CHROME_KANDIDATEN]) {
    if (!p) continue;
    try {
      if (fs.existsSync(p)) return p;
    } catch {
      /* weiter */
    }
  }
  return undefined;
}

const ZEILEN_SKRIPT = `
  return [...document.querySelectorAll('tr[data-ri]')].map(tr => {
    const head = tr.querySelector('td.fontTableNameSize');
    if (!head) return null;
    const sitz = tr.querySelector('td.sitzSuchErgebnisse');
    const sitzSpans = sitz ? new Set(sitz.querySelectorAll('span')) : new Set();
    const statusTexte = [...tr.querySelectorAll('span.verticalText')].filter(s => !sitzSpans.has(s)).map(s => s.textContent.trim()).filter(Boolean);
    const walker = document.createTreeWalker(tr, NodeFilter.SHOW_TEXT);
    const texte = []; let n;
    while ((n = walker.nextNode())) { const t = n.textContent.replace(/\\s+/g, ' ').trim(); if (t) texte.push(t); }
    const name = tr.querySelector('span.marginLeft20');
    return { kopf: head.textContent, name: name ? name.textContent : null, sitz: sitz ? sitz.textContent : null, statusTexte, texte };
  }).filter(Boolean);`;

const SUCHE_SKRIPT = `
  const [gericht, art, nummer, geschlossene] = arguments;
  function setSel(id, text){ const s=document.getElementById(id); if(!s) return false; const o=[...s.options].find(o=>o.text.trim()===text); if(!o) return false; s.value=o.value; s.dispatchEvent(new Event('change',{bubbles:true})); return true; }
  const a = setSel('form:registergericht_input', gericht); const b = setSel('form:registerArt_input', art); setSel('form:ergebnisseProSeite_input','100');
  const cb = document.getElementById('form:auchGeloeschte_input'); if (cb && cb.checked !== geschlossene) cb.click();
  const n = document.getElementById('form:registerNummer'); n.value = nummer; n.dispatchEvent(new Event('input',{bubbles:true}));
  if (a && b) document.getElementById('form:btnSuche').click();
  return {gericht: a, art: b};`;

// Normale Suche (Firmenname): Formular der Startseite, dieselbe Treffertabelle
// wie die erweiterte Suche. Option 1 = alle Schlagwoerter enthalten, 3 = exakte
// Firmenbezeichnung (docs/PLAN_FIRMEN_OHNE_REGISTER.md, F2).
const NAME_SUCHE_SKRIPT = `
  const [name, exakt] = arguments;
  function setSel(id, text){ const s=document.getElementById(id); if(!s) return false; const o=[...s.options].find(o=>o.text.trim()===text); if(!o) return false; s.value=o.value; s.dispatchEvent(new Event('change',{bubbles:true})); return true; }
  const feld = document.getElementById('form:schlagwoerter'); if (!feld) return { feld: false };
  feld.value = name; feld.dispatchEvent(new Event('input',{bubbles:true}));
  const opt = [...document.querySelectorAll('input[name="form:schlagwortOptionen"]')].find(i => i.value === (exakt ? '3' : '1'));
  if (opt) opt.click();
  setSel('form:ergebnisseProSeite_input','100');
  const btn = document.getElementById('form:btnSuche'); if (!btn) return { feld: true, knopf: false };
  btn.click(); return { feld: true, knopf: true };`;

export class RegisterPortal {
  private driver: WebDriver | null = null;
  /** Eigenes Profilverzeichnis dieses Browsers (browser-lebenszyklus.ts). */
  private profil = "";
  private downloadDir: string | null = null;
  anfragen = 0;
  private readonly log: (z: string) => void;

  constructor(private readonly opt: PortalOptionen = {}) {
    this.log = opt.log ?? (() => {});
  }

  async oeffnen(): Promise<void> {
    if (this.driver) return;
    this.profil = neuesProfilVerzeichnis();
    const options = new chrome.Options();
    const bin = findeChrome(this.opt.chromeBinaryPath);
    if (bin) options.setChromeBinaryPath(bin);
    if (this.opt.headless !== false) options.addArguments("--headless=new");
    options.addArguments(...profilArgumente(this.profil), "--lang=de-DE", "--window-size=1400,1000", "--disable-gpu", "--disable-dev-shm-usage", "--no-sandbox");
    // Sprache erzwingen: auf Fly (kein Systemlocale) lieferte das Portal Englisch
    // ("Register announcements", Cookie-Knopf "Okay"), die Parser erwarten Deutsch.
    if (this.opt.siDownloads) {
      // Eigenes, leeres Verzeichnis je Browser; wird in schliessen() entfernt.
      this.downloadDir = fs.mkdtempSync(join(os.tmpdir(), "ava-register-delta-si-"));
      options.setUserPreferences({
        "download.default_directory": this.downloadDir,
        "download.prompt_for_download": false,
        "download.directory_upgrade": true,
        // Wie der structured-content-Producer: Safe Browsing haelt die XML-Anhaenge
        // von handelsregister.de sonst zur "Pruefung" zurueck.
        "safebrowsing.enabled": false,
        "intl.accept_languages": "de-DE,de",
      });
    } else {
      options.setUserPreferences({
        download_restrictions: 3,
        "download.prompt_for_download": true,
        "safebrowsing.enabled": true,
        "intl.accept_languages": "de-DE,de",
      });
    }
    try {
      this.driver = ueberwache(await new Builder().forBrowser("chrome").setChromeOptions(options).build(), this.profil);
    } catch (err) {
      // build() gescheitert: Profil und Download-Ordner weg; einen stehengebliebenen
      // chromedriver beendet die Leck-Wache des Workers (waisen.ts, raeumeLecks).
      await this.schliessen();
      fs.rmSync(this.profil, { recursive: true, force: true });
      throw err;
    }
    try {
      await this.oeffnenFertig();
    } catch (err) {
      // Scheitert die Startseite, wuerde der Aufrufer den Browser nie kennen (Leck, 2026-11-25).
      await this.schliessen();
      throw err;
    }
  }

  /** Profil- und Download-Verzeichnis des offenen Browsers (Leck-Wache). */
  belegtePfade(): string[] {
    return this.driver ? [this.profil, this.downloadDir ?? ""].filter(Boolean) : [];
  }

  private async oeffnenFertig(): Promise<void> {
    if (!this.driver) return;
    await this.driver.manage().setTimeouts({ pageLoad: 45_000 });
    if (this.downloadDir) {
      // Headless-Chromium ignoriert die Download-Einstellungen des Profils und
      // verwirft Anhaenge stillschweigend; erst dieser DevTools-Befehl erlaubt
      // sie und legt das Zielverzeichnis fest. Ohne ihn kam das SI-XML auf Fly
      // weder als Datei noch als Fenster an (2026-09-17).
      try {
        // setDownloadPath gibt es nur auf dem Chromium-Treiber, nicht im WebDriver-Typ.
        await (this.driver as unknown as { setDownloadPath(p: string): Promise<void> }).setDownloadPath(this.downloadDir);
      } catch (err) {
        this.log(`SI: Download-Freigabe ueber DevTools fehlgeschlagen: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    await this.startseite();
  }

  private async startseite(): Promise<void> {
    const d = this.d();
    await d.get(PORTAL_URL);
    await this.pruefeStoerung();
    try {
      const btn = await d.wait(
        until.elementLocated(By.xpath("//button[contains(., 'Verstanden') or contains(., 'Okay')] | //a[contains(., 'Verstanden') or contains(., 'Okay')]")),
        6_000,
      );
      await btn.click();
      await schlafen(500);
    } catch {
      /* kein Cookie-Hinweis */
    }
    await this.erzwingeDeutsch();
  }

  /** Zeigt das Portal Englisch, auf den Sprachumschalter "DE" klicken. */
  private async erzwingeDeutsch(): Promise<void> {
    const d = this.d();
    const englisch = (await d.executeScript("return /Common register portal|Register announcements|Advanced search/.test(document.body.innerText)")) as boolean;
    if (!englisch) return;
    const geklickt = (await d.executeScript(`const el=[...document.querySelectorAll('a,button,span,li')].find(e=>e.children.length===0 && e.textContent.trim()==='DE'); if(!el) return false; el.click(); return true;`)) as boolean;
    this.log(`Portal auf Englisch, Umschalter DE ${geklickt ? "geklickt" : "nicht gefunden"}`);
    await schlafen(1500);
    const nochEnglisch = (await d.executeScript("return /Common register portal|Register announcements/.test(document.body.innerText)")) as boolean;
    if (nochEnglisch) throw new Error("Portal bleibt auf Englisch, Sprachumschalter wirkungslos");
  }

  private d(): WebDriver {
    if (!this.driver) throw new Error("Portal nicht geoeffnet");
    return this.driver;
  }

  /** Wartet auf eine Bedingung; bei Zeitueberschreitung Titel und Textanfang der Seite im Fehler (Diagnose auf Fly). */
  private async warteAuf(bedingung: () => Promise<boolean>, timeoutMs: number, was: string): Promise<void> {
    const d = this.d();
    try {
      await d.wait(bedingung, timeoutMs);
    } catch (err) {
      let title = "";
      let text = "";
      try {
        title = await d.getTitle();
        text = ((await d.executeScript("return document.body ? document.body.innerText : ''")) as string).replace(/\s+/g, " ").slice(0, 300);
      } catch {
        /* Browser weg */
      }
      throw new Error(`${was}: ${err instanceof Error ? err.message : String(err)} | Titel: "${title}" | Text: "${text}"`);
    }
  }

  /** Fehlertitel oder fehlende Suche = Stoerung; ein Statushinweis "Wartungsarbeiten" allein nicht (structured-content v1.2.2). */
  private async pruefeStoerung(): Promise<void> {
    const title = await this.d().getTitle();
    if (/nicht erreichbar|vorübergehend nicht|temporarily unavailable|Service Unavailable|Gateway Time-?out|\b50[234]\b/i.test(title)) {
      throw new PortalStoerung(`Portal meldet Stoerung: ${title}`);
    }
  }

  private async erweiterteSuche(): Promise<void> {
    const d = this.d();
    await d.executeScript(`const a=[...document.querySelectorAll('a')].find(x=>/erweiterteSucheLink/.test(x.getAttribute('onclick')||''));
      if(!a) throw new Error('erweiterteSucheLink fehlt'); a.click();`);
    await this.warteAuf(async () => (await d.findElements(By.id("form:registerNummer"))).length > 0, 20_000, "Erweiterte Suche");
  }

  private async normaleSuche(): Promise<void> {
    const d = this.d();
    if ((await d.findElements(By.id("form:schlagwoerter"))).length > 0) return;
    await d.executeScript(`const a=[...document.querySelectorAll('a')].find(x=>/normaleSucheLink/.test(x.getAttribute('onclick')||''));
      if(!a) throw new Error('normaleSucheLink fehlt'); a.click();`);
    await this.warteAuf(async () => (await d.findElements(By.id("form:schlagwoerter"))).length > 0, 20_000, "Normale Suche");
  }

  /**
   * Namenssuche (Normale Suche): alle Schlagwoerter muessen vorkommen, bei
   * `exakt` die genaue Firmenbezeichnung. Treffer wie bei der Nummernsuche;
   * ein Ort wird NICHT im Portal gefiltert (der Aufrufer sortiert nach Sitz).
   */
  async sucheName(name: string, exakt = false): Promise<Suchergebnis> {
    const d = this.d();
    const t0 = Date.now();
    const begriff = name.replace(/\s+/g, " ").trim();
    if (begriff.length < 2) throw new Error("Suchbegriff zu kurz");
    try {
      await this.normaleSuche();
    } catch {
      await this.startseite();
      await this.normaleSuche();
    }
    const ok = (await d.executeScript(NAME_SUCHE_SKRIPT, begriff, exakt)) as { feld: boolean; knopf?: boolean };
    if (!ok.feld || !ok.knopf) throw new Error(`Suchformular unvollstaendig (Feld ${ok.feld}, Knopf ${ok.knopf ?? false})`);
    this.anfragen++;
    await this.warteAuf(async () => {
      const title = await d.getTitle();
      if (title.includes("Suchergebnis")) return true;
      const text = (await d.executeScript("return document.body.innerText")) as string;
      return SPERR_RE.test(text) || /keine Treffer|Es wurden keine/i.test(text);
    }, 40_000, `Namenssuche ${begriff}`);
    await schlafen(800);
    const title = await d.getTitle();
    const text = (await d.executeScript("return document.body.innerText")) as string;
    if (!title.includes("Suchergebnis") && SPERR_RE.test(text)) {
      this.log(`SPERRE nach ${this.anfragen} Anfragen: Namenssuche ${begriff}`);
      return { gesperrt: true, treffer: [], trefferRoh: null, dauerMs: Date.now() - t0 };
    }
    const zeilen = (await d.executeScript(ZEILEN_SKRIPT)) as RohZeile[];
    return { gesperrt: false, treffer: parseErgebnis(zeilen).filter((t) => t.kopfGeparst), trefferRoh: trefferzahl(text), dauerMs: Date.now() - t0 };
  }

  /** Exakte Nummernsuche; mit "auch geloeschte" kommen alle Zusatz- und Altgerichts-Varianten mit. */
  async suche(gericht: string, art: string, nummer: number | string, auchGeschlossene = true): Promise<Suchergebnis> {
    const d = this.d();
    const t0 = Date.now();
    try {
      await this.erweiterteSuche();
    } catch {
      await this.startseite();
      await this.erweiterteSuche();
    }
    const ok = (await d.executeScript(SUCHE_SKRIPT, portalGericht(gericht), art, String(nummer), auchGeschlossene)) as { gericht: boolean; art: boolean };
    if (!ok.gericht || !ok.art) throw new NichtImPortal(`Gericht/Art nicht im Portal-Select: ${gericht} / ${art}`);
    this.anfragen++;
    await this.warteAuf(async () => {
      const title = await d.getTitle();
      if (title.includes("Suchergebnis")) return true;
      const text = (await d.executeScript("return document.body.innerText")) as string;
      return SPERR_RE.test(text);
    }, 40_000, `Suche ${gericht} ${art} ${nummer}`);
    await schlafen(800);
    const title = await d.getTitle();
    const text = (await d.executeScript("return document.body.innerText")) as string;
    if (!title.includes("Suchergebnis") && SPERR_RE.test(text)) {
      this.log(`SPERRE nach ${this.anfragen} Anfragen: ${gericht} ${art} ${nummer}`);
      return { gesperrt: true, treffer: [], trefferRoh: null, dauerMs: Date.now() - t0 };
    }
    const zeilen = (await d.executeScript(ZEILEN_SKRIPT)) as RohZeile[];
    return { gesperrt: false, treffer: parseErgebnis(zeilen), trefferRoh: trefferzahl(text), dauerMs: Date.now() - t0 };
  }

  /**
   * Strukturierter Registerinhalt (SI) der Trefferzeile `zeile` (Index wie in
   * Suchergebnis.treffer) der zuletzt geladenen Ergebnisseite. Klickt "SI",
   * wartet auf die XML-Datei im eigenen Download-Verzeichnis, liest und loescht
   * sie. null = die Zeile hat keinen SI-Link (z. B. Altgericht, geloeschtes
   * Blatt). Wirft bei Download-/Portalfehlern; der Aufrufer isoliert das je Firma.
   */
  async strukturierterInhalt(zeile: number): Promise<string | null> {
    const d = this.d();
    const dir = this.downloadDir;
    if (!dir) throw new Error("SI-Downloads nicht freigegeben");
    const vorher = new Set(fs.readdirSync(dir));
    const fensterVorher = await d.getAllWindowHandles();
    // Der Klick laeuft entkoppelt (setTimeout): executeScript kehrt zurueck, bevor
    // der JSF-Link die Antwort (Download) anstoesst. Sonst wartete chromedriver auf
    // das Laden der Seite und meldete auf Fly "Timed out receiving message from
    // renderer: 45.000" (Befund 2026-10-12, auch nach dem Takt-Fix).
    const geklickt = (await d.executeScript(
      `const tr=[...document.querySelectorAll('tr[data-ri]')][arguments[0]]; if(!tr) return 'zeile';
       const a=[...tr.querySelectorAll('a')].find(a=>(a.textContent||'').trim()==='SI'); if(!a) return 'link';
       setTimeout(() => a.click(), 0); return 'ok';`,
      zeile,
    )) as "ok" | "zeile" | "link";
    if (geklickt === "zeile") throw new Error(`SI: Trefferzeile ${zeile} nicht mehr auf der Seite`);
    if (geklickt === "link") return null;
    this.anfragen++;
    // Zwei Wege wie im structured-content-Producer: das Portal liefert den SI je
    // nach Antwort-Kopf entweder als Datei (Download) oder zeigt das XML in einem
    // neuen Fenster an. Beide Wege werden abwechselnd geprueft, der erste gewinnt.
    // 25 s statt 60: ein Auszug ist wenige hundert Kilobyte gross. Kommt bis dahin
    // nichts an, liefert das Portal ihn fuer dieses Blatt nicht, und jede weitere
    // Wartezeit geht vom Abfragebudget des Jobs ab.
    const frist = Date.now() + 25_000;
    let datei: string | null = null;
    let ausFenster: string | null = null;
    let kostenhinweisBestaetigt = false;
    while (Date.now() < frist && !datei && !ausFenster) {
      await schlafen(300);
      // Manche Blaetter fuehren erst auf "Registerportal | Kostenhinweis" (Fly,
      // 2026-10-12, Duesseldorf HRB 106077): dort einmal bestaetigen, dann kommt der Auszug.
      if (!kostenhinweisBestaetigt) kostenhinweisBestaetigt = await this.kostenhinweisBestaetigen();
      const jetzt = fs.readdirSync(dir).filter((n) => !vorher.has(n));
      if (jetzt.some((n) => n.endsWith(".crdownload") || n.startsWith(".com.google"))) continue;
      const xml = jetzt.filter((n) => n.toLowerCase().endsWith(".xml"));
      if (xml.length > 0) {
        datei = xml[0];
        break;
      }
      if (jetzt.length > 0) {
        // Etwas anderes als XML: nicht anfassen, sofort loeschen. Das Portal
        // liefert hier gelegentlich seine eigene Startseite (welcome.xhtml),
        // wenn die Sitzung abgelaufen ist. Das ist kein Fehler dieser Firma,
        // sondern schlicht kein Auszug; deshalb wie ein fehlender SI-Link
        // behandeln und zur naechsten Firma weitergehen.
        const namen = [...jetzt];
        for (const n of namen) fs.rmSync(join(dir, n), { force: true });
        if (namen.every((n) => /\.x?html?$/i.test(n))) {
          // 2026-10-12: nicht mehr als "kein Link" werten — die Sitzung ist weg,
          // der Aufrufer sucht erneut und versucht es einmal wieder.
          throw new SitzungAbgelaufen(`SI: Portal lieferte eine Seite statt eines Auszugs (${namen.join(", ")})`);
        }
        throw new Error(`SI: unerwarteter Download (${namen.join(", ")})`);
      }
      ausFenster = await this.xmlAusNeuemFenster(fensterVorher);
    }
    if (ausFenster) return ausFenster;
    if (!datei) {
      // Der Renderer kann nach dem Klick haengen (Fly, Chromium 149): dann darf
      // die Diagnose selbst nicht 45 s blockieren.
      let text = "";
      try {
        await d.manage().setTimeouts({ pageLoad: 8_000, script: 8_000 });
        text = ((await d.executeScript("return document.body ? document.body.innerText : ''")) as string).replace(/\s+/g, " ");
      } catch (err) {
        throw new Error(`SI: weder Datei noch XML-Fenster innerhalb von 25 s, Seite antwortet nicht (${err instanceof Error ? err.message.split("\n")[0] : String(err)})`);
      } finally {
        await d.manage().setTimeouts({ pageLoad: 45_000, script: 30_000 }).catch(() => undefined);
      }
      if (SPERR_RE.test(text)) throw new PortalStoerung("SI: Portal gesperrt");
      // Diagnose fuer Fly: was liegt im Ordner, welche Seite, wie viele Fenster.
      let titel = "?";
      let fenster = 0;
      try {
        titel = await d.getTitle();
        fenster = (await d.getAllWindowHandles()).length;
      } catch {
        /* egal */
      }
      const ordner = fs.readdirSync(dir).filter((n) => !vorher.has(n));
      let knoepfe = "";
      try {
        knoepfe = String(await d.executeScript("return [...document.querySelectorAll('button, input[type=submit], a.ui-commandlink')].map(b=>(b.textContent||b.value||'').trim()).filter(Boolean).slice(0,12).join(' | ')"));
      } catch {
        /* egal */
      }
      throw new Error(`SI: weder Datei noch XML-Fenster innerhalb von 25 s (Titel "${titel}", ${fenster} Fenster, Ordner: ${ordner.join(", ") || "leer"}, Knoepfe: "${knoepfe.slice(0, 300)}", Text: "${text.slice(0, 400)}")`);
    }
    const pfad = join(dir, datei);
    try {
      const groesse = fs.statSync(pfad).size;
      if (groesse > SI_MAX_BYTES) throw new Error(`SI: Datei zu gross (${groesse} Bytes)`);
      const text = fs.readFileSync(pfad, "utf8");
      if (!istSiXml(text)) throw new Error("SI: Datei ist kein XJustiz-XML");
      return text;
    } finally {
      for (const n of fs.readdirSync(dir).filter((n) => !vorher.has(n))) fs.rmSync(join(dir, n), { force: true });
    }
  }

  /**
   * Chronologischer Abdruck (CD) der Trefferzeile als PDF (Fallback, wenn es
   * keinen SI gibt; docs/PLAN_STAMMDATEN_DELTA.md S9). Klickt "CD", wartet auf
   * die PDF im Download-Verzeichnis, liest und loescht sie. null = kein CD-Link.
   */
  async chronologischerAbdruck(zeile: number): Promise<Buffer | null> {
    const d = this.d();
    const dir = this.downloadDir;
    if (!dir) throw new Error("Downloads nicht freigegeben");
    const vorher = new Set(fs.readdirSync(dir));
    const geklickt = (await d.executeScript(
      `const tr=[...document.querySelectorAll('tr[data-ri]')][arguments[0]]; if(!tr) return 'zeile';
       const a=[...tr.querySelectorAll('a')].find(a=>(a.textContent||'').trim()==='CD'); if(!a) return 'link';
       setTimeout(() => a.click(), 0); return 'ok';`,
      zeile,
    )) as "ok" | "zeile" | "link";
    if (geklickt === "zeile") throw new Error(`CD: Trefferzeile ${zeile} nicht mehr auf der Seite`);
    if (geklickt === "link") return null;
    this.anfragen++;
    const frist = Date.now() + 30_000;
    let datei: string | null = null;
    while (Date.now() < frist && !datei) {
      await schlafen(300);
      const jetzt = fs.readdirSync(dir).filter((n) => !vorher.has(n));
      if (jetzt.some((n) => n.endsWith(".crdownload") || n.startsWith(".com.google"))) continue;
      const pdf = jetzt.find((n) => n.toLowerCase().endsWith(".pdf"));
      if (pdf) {
        datei = pdf;
        break;
      }
      if (jetzt.length > 0) {
        for (const n of jetzt) fs.rmSync(join(dir, n), { force: true });
        if (jetzt.every((n) => /\.x?html?$/i.test(n))) throw new SitzungAbgelaufen(`CD: Portal lieferte eine Seite statt eines Abdrucks (${jetzt.join(", ")})`);
        throw new Error(`CD: unerwarteter Download (${jetzt.join(", ")})`);
      }
    }
    if (!datei) {
      let text = "";
      try {
        await d.manage().setTimeouts({ pageLoad: 8_000, script: 8_000 });
        text = ((await d.executeScript("return document.body ? document.body.innerText : ''")) as string).replace(/\s+/g, " ");
      } catch {
        throw new Error("CD: keine PDF innerhalb von 30 s, Seite antwortet nicht");
      } finally {
        await d.manage().setTimeouts({ pageLoad: 45_000, script: 30_000 }).catch(() => undefined);
      }
      if (SPERR_RE.test(text)) throw new PortalStoerung("CD: Portal gesperrt");
      throw new Error("CD: keine PDF innerhalb von 30 s");
    }
    const pfad = join(dir, datei);
    try {
      const groesse = fs.statSync(pfad).size;
      if (groesse > CD_MAX_BYTES) throw new Error(`CD: Datei zu gross (${groesse} Bytes)`);
      const daten = fs.readFileSync(pfad);
      if (!istPdf(daten)) throw new Error("CD: Datei ist keine PDF");
      return daten;
    } finally {
      for (const n of fs.readdirSync(dir).filter((n) => !vorher.has(n))) fs.rmSync(join(dir, n), { force: true });
    }
  }

  /**
   * Zeigt das Portal einen Kostenhinweis (Titel "Kostenhinweis"), den Weiter-Knopf
   * druecken. true = bestaetigt (oder kein Hinweis mehr noetig).
   */
  private async kostenhinweisBestaetigen(): Promise<boolean> {
    const d = this.d();
    let titel = "";
    try {
      titel = await d.getTitle();
    } catch {
      return false;
    }
    if (!/Kostenhinweis|Hinweis/i.test(titel)) return false;
    try {
      const geklickt = (await d.executeScript(`
        const k=[...document.querySelectorAll('button, input[type=submit], a.ui-commandlink, a[onclick]')]
          .find(b=>/weiter|best[äa]tigen|zustimmen|abrufen|fortfahren|akzeptieren|^ok$/i.test((b.textContent||b.value||'').trim()));
        if(!k) return [...document.querySelectorAll('button, input[type=submit], a.ui-commandlink')].map(b=>(b.textContent||b.value||'').trim()).filter(Boolean).slice(0,10).join(' | ');
        setTimeout(()=>k.click(),0); return 'ok';`)) as string;
      this.log(geklickt === "ok" ? `Kostenhinweis bestaetigt ("${titel}")` : `Kostenhinweis ohne bekannten Knopf ("${titel}": ${geklickt})`);
      return geklickt === "ok";
    } catch (err) {
      this.log(`Kostenhinweis: Klick fehlgeschlagen (${err instanceof Error ? err.message.split("\n")[0] : String(err)})`);
      return false;
    }
  }

  /**
   * Lebenszeichen an den Treiber. Befund 2026-10-12: ohne Aufrufe starb die
   * Browser-Sitzung im Leerlauf des Takts (60 s) zwischen Suche und SI-Klick.
   */
  async lebenszeichen(): Promise<void> {
    try {
      await this.d().getTitle();
    } catch {
      /* der naechste richtige Aufruf meldet den Fehler */
    }
  }

  /**
   * Zeigt das Portal das SI-XML in einem neuen Fenster an (statt es als Datei zu
   * liefern), den Text dort lesen. Das Fenster wird immer geschlossen und der
   * Treiber kehrt zum Suchergebnis zurueck, sonst laufen die naechsten Firmen ins Leere.
   */
  private async xmlAusNeuemFenster(fensterVorher: string[]): Promise<string | null> {
    const d = this.d();
    let neu: string | undefined;
    try {
      const jetzt = await d.getAllWindowHandles();
      neu = jetzt.find((h) => !fensterVorher.includes(h));
    } catch {
      return null;
    }
    if (!neu) return null;
    const zurueck = fensterVorher[fensterVorher.length - 1];
    try {
      await d.switchTo().window(neu);
      const text = (await d.executeScript("return document.body ? document.body.innerText : ''")) as string;
      if (!text || !istSiXml(text)) return null;
      if (Buffer.byteLength(text, "utf8") > SI_MAX_BYTES) throw new Error("SI: Fensterinhalt zu gross");
      return text;
    } finally {
      try {
        await d.close();
      } catch {
        /* Fenster schon zu */
      }
      try {
        if (zurueck) await d.switchTo().window(zurueck);
      } catch {
        /* Suchergebnis weg; die naechste Suche oeffnet die Seite neu */
      }
    }
  }

  /** Seitentext der Registerbekanntmachungen (alle Tage des Fensters, ein Aufruf). */
  async bekanntmachungenText(): Promise<{ gesperrt: boolean; text: string }> {
    const d = this.d();
    await this.startseite();
    // Grosse Seite (fast 2 MB Text): auf kleinen Maschinen (Fly shared-cpu)
    // dauert das Rendern laenger als die 45 s Standard-Ladezeit.
    await d.manage().setTimeouts({ pageLoad: 180_000 });
    try {
      await d.executeScript(`const a=document.querySelector('[id$="bekanntmachungenLink"]'); if(!a) throw new Error('bekanntmachungenLink fehlt'); a.click();`);
      this.anfragen++;
      await this.warteAuf(async () => (await d.getTitle()).includes("Registerbekanntmachungen"), 150_000, "Bekanntmachungen");
      await schlafen(2000);
    } finally {
      await d.manage().setTimeouts({ pageLoad: 45_000 }).catch(() => undefined);
    }
    const text = (await d.executeScript("return document.body.innerText")) as string;
    if (SPERR_RE.test(text) && text.length < 2000) return { gesperrt: true, text: "" };
    return { gesperrt: false, text };
  }

  async schliessen(): Promise<void> {
    const d = this.driver;
    this.driver = null;
    if (d) {
      try {
        await d.quit();
      } catch {
        /* egal */
      }
    }
    if (this.downloadDir) {
      fs.rmSync(this.downloadDir, { recursive: true, force: true });
      this.downloadDir = null;
    }
  }
}

export class PortalStoerung extends Error {}
/** Die Portal-Sitzung ist abgelaufen (Antwort war die Startseite); neu suchen und einmal wiederholen. */
export class SitzungAbgelaufen extends Error {}

function schlafen(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
