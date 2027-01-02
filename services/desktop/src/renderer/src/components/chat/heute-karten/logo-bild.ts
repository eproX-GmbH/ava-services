// Firmenlogo als Kartenbild: leere Raender der Datei abschneiden, damit das sichtbare Logo mittig
// sitzt, und die kraeftigste Farbe des Logos fuer den Hintergrund nehmen. Gerechnet wird einmal je
// Bild im Fenster; klappt es nicht (Bild nicht lesbar), bleibt das Logo, wie es ist.
// Derselbe Ordner wie in der Web-App (siehe ablauf.ts).

import { useEffect, useState } from "react";

export interface LogoBild {
  src: string;
  /** Kraeftigste Farbe, z. B. „rgb(214, 31, 60)“; null = Logo ohne Farbe. */
  farbe: string | null;
  /** Fast weisses Logo auf durchsichtigem Grund: braucht eine dunkle Platte. */
  hell: boolean;
}

/** Bildpunkte auswerten (RGBA): sichtbarer Ausschnitt, kraeftigste Farbe, helles Logo. */
export function auswerten(d: ArrayLike<number>, w: number, h: number): { ausschnitt: { x: number; y: number; w: number; h: number } | null; farbe: string | null; hell: boolean } {
  let sichtbar = 0;
  let weiss = 0;
  const toepfe = new Map<number, [number, number, number, number]>();
  const rand = { alles: [w, h, -1, -1], bunt: [w, h, -1, -1] };
  const dehne = (r: number[], x: number, y: number): void => {
    if (x < r[0]!) r[0] = x;
    if (y < r[1]!) r[1] = y;
    if (x > r[2]!) r[2] = x;
    if (y > r[3]!) r[3] = y;
  };
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = (y * w + x) * 4;
      if (d[p + 3]! <= 20) continue;
      const [r, g, b] = [d[p]!, d[p + 1]!, d[p + 2]!];
      sichtbar += 1;
      dehne(rand.alles, x, y);
      if (r > 247 && g > 247 && b > 247) {
        weiss += 1;
        continue;
      }
      dehne(rand.bunt, x, y);
      const max = Math.max(r, g, b);
      const n = max - Math.min(r, g, b);
      if (d[p + 3]! < 128 || n < 40) continue;
      const ton = Math.round((((max === r ? (g - b) / n + 6 : max === g ? (b - r) / n + 2 : (r - g) / n + 4) % 6) * 2));
      const t = toepfe.get(ton) ?? [0, 0, 0, 0];
      toepfe.set(ton, [t[0] + r, t[1] + g, t[2] + b, t[3] + 1]);
    }
  }
  // Durchsichtiger Grund und fast nur Weiss: Das Weiss ist das Logo, nicht der Rand.
  const hell = sichtbar > 0 && sichtbar < w * h * 0.85 && weiss / sichtbar > 0.85;
  const [x0, y0, x1, y1] = (hell ? rand.alles : rand.bunt) as [number, number, number, number];
  const staerkster = [...toepfe.values()].sort((a, b) => b[3] - a[3])[0];
  // Ein paar bunte Randpunkte machen noch keine Hausfarbe.
  const farbe = staerkster && staerkster[3] > sichtbar * 0.01 ? `rgb(${staerkster.slice(0, 3).map((v) => Math.round(v / staerkster[3])).join(", ")})` : null;
  return { ausschnitt: x1 < x0 || y1 < y0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 }, farbe, hell };
}

const fertig = new Map<string, Promise<LogoBild>>();

function laden(src: string, breite: number, hoehe: number): Promise<LogoBild> {
  return new Promise((gut) => {
    const roh: LogoBild = { src, farbe: null, hell: false };
    const b = new Image();
    b.crossOrigin = "anonymous";
    b.onerror = () => gut(roh);
    b.onload = () => {
      try {
        const [nw, nh] = [b.naturalWidth || breite || 240, b.naturalHeight || hoehe || 240];
        // Kleine Vektorbilder groesser zeichnen, riesige Dateien kleiner.
        const mass = Math.min(4, Math.max(0.05, 560 / Math.max(nw, nh)));
        const [w, h] = [Math.max(1, Math.round(nw * mass)), Math.max(1, Math.round(nh * mass))];
        const c = document.createElement("canvas");
        c.width = w;
        c.height = h;
        const ctx = c.getContext("2d", { willReadFrequently: true });
        if (!ctx) return gut(roh);
        ctx.drawImage(b, 0, 0, w, h);
        const r = auswerten(ctx.getImageData(0, 0, w, h).data, w, h);
        if (!r.ausschnitt) return gut({ ...roh, farbe: r.farbe });
        const z = document.createElement("canvas");
        z.width = r.ausschnitt.w;
        z.height = r.ausschnitt.h;
        z.getContext("2d")!.drawImage(c, -r.ausschnitt.x, -r.ausschnitt.y);
        gut({ src: z.toDataURL("image/png"), farbe: r.farbe, hell: r.hell });
      } catch {
        gut(roh);
      }
    };
    b.src = src;
  });
}

/** null, solange gerechnet wird oder kein Logo bekannt ist. */
export function useLogoBild(logo: { src: string; breite: number; hoehe: number } | null): LogoBild | null {
  const [stand, setStand] = useState<{ von: string; bild: LogoBild } | null>(null);
  const src = logo?.src ?? null;
  const breite = logo?.breite ?? 0;
  const hoehe = logo?.hoehe ?? 0;
  useEffect(() => {
    if (!src) return;
    let lebt = true;
    let p = fertig.get(src);
    if (!p) {
      p = laden(src, breite, hoehe);
      fertig.set(src, p);
    }
    void p.then((bild) => {
      if (lebt) setStand({ von: src, bild });
    });
    return () => {
      lebt = false;
    };
  }, [src, breite, hoehe]);
  return stand && stand.von === src ? stand.bild : null;
}
