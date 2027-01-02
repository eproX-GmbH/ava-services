// Konfetti fuer einen Termin und fuer den geschafften Stapel. Kein festes Hoch und Runter, sondern
// Flug mit Schwerkraft und Luftwiderstand: Jeder Schnipsel ist anders schwer, dreht sich im Raum,
// gleitet je nach Lage zur Seite und faellt schneller, wenn er hochkant steht.
// Derselbe Ordner wie in der Web-App (siehe ablauf.ts).

interface Schnipsel {
  x: number;
  y: number;
  vx: number;
  vy: number;
  /** Drehung in der Bildebene und Kippen um die Querachse. */
  dreh: number;
  drehTempo: number;
  kipp: number;
  kippTempo: number;
  breite: number;
  hoehe: number;
  rund: boolean;
  widerstand: number;
  /** Wie stark ein schraeger Schnipsel seitlich gleitet. */
  gleiten: number;
  farbe: [string, string];
  start: number;
  ende: number;
}

/** Vorder- und Rueckseite; die Rueckseite liegt im Schatten. */
const FARBEN: Array<[string, string]> = [
  ["#00c0a7", "#008a78"],
  ["#fbbf24", "#c98a06"],
  ["#22d3ee", "#0e8fa8"],
  ["#fb7185", "#c93a55"],
  ["#a78bfa", "#7357d6"],
  ["#f8fafc", "#b6c2d1"],
];
const SCHWERKRAFT = 1080;
const zufall = (von: number, bis: number): number => von + Math.random() * (bis - von);

let flaeche: HTMLCanvasElement | null = null;
let schnipsel: Schnipsel[] = [];
let bild = 0;
let letzte = 0;

/** Ein Zeitschritt; getrennt vom Zeichnen, damit er sich pruefen laesst. */
export function schritt(s: Pick<Schnipsel, "x" | "y" | "vx" | "vy" | "kipp" | "kippTempo" | "dreh" | "drehTempo" | "widerstand" | "gleiten">, dt: number): void {
  const flach = Math.abs(Math.cos(s.kipp));
  // Flach liegend bremst die Luft staerker als hochkant: So entsteht das Flattern.
  const bremse = s.widerstand * (0.55 + 0.9 * flach);
  s.vx += (-s.vx * s.widerstand * 0.8 + Math.sin(s.kipp) * s.gleiten * Math.max(0, s.vy)) * dt;
  s.vy += (SCHWERKRAFT - s.vy * bremse) * dt;
  s.x += s.vx * dt;
  s.y += s.vy * dt;
  s.kipp += s.kippTempo * dt;
  s.dreh += s.drehTempo * dt;
}

function zeichne(jetzt: number): void {
  const ctx = flaeche?.getContext("2d");
  if (!flaeche || !ctx) return;
  const dt = Math.min(1 / 30, (jetzt - letzte) / 1000);
  letzte = jetzt;
  const mass = flaeche.width / window.innerWidth;
  ctx.setTransform(mass, 0, 0, mass, 0, 0);
  ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);
  schnipsel = schnipsel.filter((s) => jetzt < s.ende && s.y < window.innerHeight + 30);
  for (const s of schnipsel) {
    if (jetzt < s.start) continue;
    schritt(s, dt);
    const kipp = Math.cos(s.kipp);
    ctx.save();
    ctx.globalAlpha = Math.min(1, (s.ende - jetzt) / 450);
    ctx.translate(s.x, s.y);
    ctx.rotate(s.dreh);
    ctx.scale(1, Math.max(0.08, Math.abs(kipp)));
    ctx.fillStyle = s.farbe[kipp > 0 ? 0 : 1];
    if (s.rund) {
      ctx.beginPath();
      ctx.arc(0, 0, s.breite / 2, 0, Math.PI * 2);
      ctx.fill();
    } else ctx.fillRect(-s.breite / 2, -s.hoehe / 2, s.breite, s.hoehe);
    ctx.restore();
  }
  if (schnipsel.length > 0) bild = window.requestAnimationFrame(zeichne);
  else raeumeAuf();
}

function raeumeAuf(): void {
  window.cancelAnimationFrame(bild);
  flaeche?.remove();
  flaeche = null;
  schnipsel = [];
}

/** Zwei Faecher aus den unteren Ecken des Ankers, schraeg nach oben und leicht zueinander. */
export function konfetti(anker: Element | null, menge: number): void {
  if (!anker || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const r = anker.getBoundingClientRect();
  const jetzt = window.performance.now();
  if (!flaeche) {
    flaeche = document.createElement("canvas");
    flaeche.setAttribute("aria-hidden", "true");
    flaeche.style.cssText = "position:fixed;inset:0;width:100vw;height:100vh;pointer-events:none;z-index:900";
    const mass = Math.min(2, window.devicePixelRatio || 1);
    flaeche.width = Math.round(window.innerWidth * mass);
    flaeche.height = Math.round(window.innerHeight * mass);
    document.body.append(flaeche);
    letzte = jetzt;
    bild = window.requestAnimationFrame(zeichne);
  }
  // Auf einem niedrigen Bildschirm fliegt alles etwas flacher, sonst verschwindet es oben hinaus.
  const kraft = Math.sqrt(Math.min(1.15, Math.max(0.55, r.bottom / 640)));
  for (let i = 0; i < menge; i++) {
    const links = i % 2 === 0;
    const winkel = ((links ? 1 : -1) * zufall(4, 46) * Math.PI) / 180;
    const tempo = zufall(620, 1420) * kraft;
    const start = jetzt + zufall(0, 170);
    const groesse = zufall(6, 11);
    schnipsel.push({
      x: links ? r.left + r.width * 0.12 : r.right - r.width * 0.12,
      y: r.top + r.height * 0.86,
      vx: Math.sin(winkel) * tempo,
      vy: -Math.cos(winkel) * tempo,
      dreh: zufall(0, Math.PI * 2),
      drehTempo: zufall(-5, 5),
      kipp: zufall(0, Math.PI * 2),
      kippTempo: zufall(5, 15) * (Math.random() < 0.5 ? -1 : 1),
      breite: groesse,
      hoehe: groesse * zufall(0.9, 1.7),
      rund: Math.random() < 0.18,
      widerstand: zufall(0.9, 2.4),
      gleiten: zufall(1.2, 4.5),
      farbe: FARBEN[i % FARBEN.length]!,
      start,
      ende: start + zufall(2600, 4200),
    });
  }
}
