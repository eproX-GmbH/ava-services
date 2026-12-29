// Gemeinsame Teile der Personenkarten im Reiter „Personen“. Jede Person bekommt dieselbe Karte:
// Kreis mit Initialen, Name, Einordnung, Rolle, Registerzeile, Alter und Dauer (PM-2026-0082 und
// 0091). Wer nur aus dem Register bekannt ist, bekommt keine kleinere Karte, sondern einen Satz dazu.
import { useState } from "react";
import { geburtText, initialen, kartenTeile, personRang, rolleText, type FirmenPerson, type KartenAngaben, type Registerperson } from "../../lib/firma-personen";
import { RANG_TITEL } from "../../routes/kontakt-rang";

export function Initialen({ name }: { name: string }) {
  return (
    <div className="pc__avatar" aria-hidden="true">
      {initialen(name) || "?"}
    </div>
  );
}

/** Einordnung ueber der Rolle; „Weitere“ bleibt weg, das sagt nichts. */
export function RangMarke({ rang }: { rang: number }) {
  if (rang === 0) return null;
  return (
    <span className="pc__rang" title="Nach Rolle eingeordnet, bestimmt die Reihenfolge der Karten">
      {RANG_TITEL[rang]}
    </span>
  );
}

/** „Handelsregister: Geschäftsführer:in · Berlin · geboren am 29.02.1964“; die Rolle nur, wenn sie nicht schon darueber steht. */
export function RegisterZeile({ register, registerAls, ohneRolle }: { register: Registerperson; registerAls: string; ohneRolle?: boolean }) {
  const teile = [ohneRolle ? null : (rolleText(register) ?? "eingetragen"), register.city, geburtText(register.birthDay, registerAls)].filter(Boolean);
  if (teile.length === 0) return null;
  return (
    <p className="pc__role pc__register">
      {registerAls}: {teile.join(" · ")}
    </p>
  );
}

/** Alter, Dauer und Anteil; Unbekanntes fehlt einzeln, der Beleg steht im Tooltip. */
export function AngabenZeile({ angaben, rolle }: { angaben: KartenAngaben | null | undefined; rolle: string | null }) {
  const teile = kartenTeile(angaben, rolle);
  if (teile.length === 0) return null;
  return (
    <p className="pc__angaben">
      {teile.map((t) => (
        <span key={t.art} title={t.beleg ?? undefined}>
          {t.text}
        </span>
      ))}
    </p>
  );
}

/** Dieselben Angaben unter „Datenschutz & Herkunft“, je mit ihrer Quelle. */
export function AngabenBelege({ angaben, rolle }: { angaben: KartenAngaben | null | undefined; rolle: string | null }) {
  const teile = kartenTeile(angaben, rolle).filter((t) => t.beleg);
  if (teile.length === 0) return null;
  return (
    <ul className="pc__belege">
      {teile.map((t) => (
        <li key={t.art}>
          {t.text}: <span className="muted">{t.beleg}</span>
        </li>
      ))}
    </ul>
  );
}

/**
 * Hinweis auf Kontakte, die dieselbe Person sein koennten (PM-2026-0098). AVA ordnet sie nicht von
 * selbst zu: „Florian“ kann „T. Florian“ sein oder der Sohn. Zusammenfuehren geht nur zwischen
 * zwei gespeicherten Kontakten und laesst sich im Chat zuruecknehmen.
 */
export function PruefHinweis({ p, onZusammenfuehren }: { p: FirmenPerson; onZusammenfuehren: (kontaktId: string, andere: { id: string; name: string }) => Promise<void> }) {
  const [laeuft, setLaeuft] = useState(false);
  const [fehler, setFehler] = useState<string | null>(null);
  if (p.pruefen.length === 0) return null;
  const zusammen = async (x: { id: string; name: string }): Promise<void> => {
    if (!window.confirm(`Sind „${p.name}“ und „${x.name}“ dieselbe Person? AVA führt beide Einträge zusammen. Rückgängig machen kannst du das im Chat.`)) return;
    setLaeuft(true);
    setFehler(null);
    try {
      await onZusammenfuehren(p.kontaktId!, x);
    } catch (e) {
      setFehler(e instanceof Error ? e.message : String(e));
    } finally {
      setLaeuft(false);
    }
  };
  return (
    <div className="pc__pruefen">
      {p.pruefen.map((x) => (
        <p key={x.id}>
          <span>
            Vielleicht dieselbe Person: <strong>{x.name}</strong> (eigene Karte auf dieser Seite)
          </span>
          {p.kontaktId && (
            <button type="button" className="link" disabled={laeuft} onClick={() => void zusammen(x)}>
              Zusammenführen
            </button>
          )}
        </p>
      ))}
      {fehler && <p className="error">Nicht zusammengeführt: {fehler}</p>}
    </div>
  );
}

/** Person, zu der AVA nur den Registereintrag kennt. */
export function RegisterKarte({ p, registerAls, angaben, kontakteGesucht, hervor }: { p: FirmenPerson; registerAls: string; angaben: KartenAngaben | null | undefined; kontakteGesucht: boolean; hervor?: boolean }) {
  const rolle = p.register ? rolleText(p.register) : null;
  return (
    <article className={`panel pc${hervor ? " pc--hervor" : ""}`} data-person={p.schluessel}>
      <header className="pc__head">
        <Initialen name={p.name} />
        <div className="pc__ident">
          <h4 className="pc__name">{p.name}</h4>
          <RangMarke rang={personRang(p.titel, p.register)} />
          {rolle && <p className="pc__role">{rolle}</p>}
          {p.register && <RegisterZeile register={p.register} registerAls={registerAls} ohneRolle />}
          <AngabenZeile angaben={angaben} rolle={rolle} />
        </div>
      </header>
      <p className="muted small">
        Nur laut {registerAls} bekannt.{kontakteGesucht && p.pruefen.length === 0 && " Kontaktdaten hat AVA zu dieser Person bisher nicht gefunden."}
      </p>
      <PruefHinweis p={p} onZusammenfuehren={async () => undefined} />
      <footer className="pc__foot">
        <details className="pc__more">
          <summary>Datenschutz &amp; Herkunft</summary>
          <ul className="pc__belege">
            <li>
              {["Name", rolle && "Rolle", p.register?.city && "Wohnort", p.register?.birthDay && "Geburtsdatum"].filter(Boolean).join(", ")}: <span className="muted">{registerAls}</span>
            </li>
          </ul>
          <AngabenBelege angaben={angaben} rolle={rolle} />
        </details>
      </footer>
    </article>
  );
}
