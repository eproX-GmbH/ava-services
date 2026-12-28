// Profile der Firma in sozialen Netzwerken, wie die Firmenwebsite sie verlinkt.

export interface NetzProfil {
  netz: string;
  name: string;
  url: string;
}

/** Reihenfolge der Anzeige: im Vertrieb zuerst die beruflichen Netzwerke. */
const NETZE: Array<[string, string]> = [
  ["linkedin", "LinkedIn"],
  ["xing", "XING"],
  ["facebook", "Facebook"],
  ["instagram", "Instagram"],
  ["youtube", "YouTube"],
  ["x", "X"],
  ["tiktok", "TikTok"],
];

/** Je Netzwerk ein Profil, nur echte Web-Adressen; Unbekanntes am Ende unter seinem eigenen Namen. */
export function netzProfile(links: ReadonlyArray<{ platform?: string | null; url?: string | null }> | null | undefined): NetzProfil[] {
  const je = new Map<string, NetzProfil>();
  for (const l of links ?? []) {
    const roh = (l.platform ?? "").trim().toLowerCase();
    const netz = roh === "twitter" ? "x" : roh;
    const url = (l.url ?? "").trim();
    if (!netz || !/^https?:\/\//i.test(url) || je.has(netz)) continue;
    je.set(netz, { netz, name: NETZE.find(([n]) => n === netz)?.[1] ?? l.platform!.trim(), url });
  }
  const platz = (n: string) => (NETZE.findIndex(([x]) => x === n) + 1 || NETZE.length + 1);
  return [...je.values()].sort((a, b) => platz(a.netz) - platz(b.netz));
}
