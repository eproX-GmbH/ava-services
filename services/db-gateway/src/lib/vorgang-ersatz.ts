// Neustart einer Stufe, wenn der genannte Vorgang gelöscht ist oder einem anderen Konto gehört:
// Die Firmenliste nennt je Stufe den zuletzt schreibenden Vorgang, und der kann beides sein
// (Befund 2027-01-02: drei Firmen wurden deshalb nie aufgefrischt, obwohl der Nutzer eigene
// Vorgänge dazu hatte). Genommen wird der jüngste eigene Vorgang derselben Firma.

const SEITEN_HOECHSTENS = 20;

export async function juengsterEigenerVorgang(
  vorgaengeDerFirma: string[],
  eigeneSeite: (seite: number, groesse: number) => Promise<string[]>,
  groesse = 50,
): Promise<string | null> {
  if (vorgaengeDerFirma.length === 0) return null;
  const eigene = new Set<string>();
  for (let seite = 1; seite <= SEITEN_HOECHSTENS; seite++) {
    const ids = await eigeneSeite(seite, groesse);
    for (const id of ids) eigene.add(id);
    if (eigene.has(vorgaengeDerFirma[0]!) || ids.length < groesse) break;
  }
  return vorgaengeDerFirma.find((id) => eigene.has(id)) ?? null;
}
