// Ziehen einer Karte mit Maus oder Finger. Haengt direkt am Element, damit jede Bewegung ohne
// Neuzeichnen von React ankommt. Das Loslassen kann verloren gehen (Maus ausserhalb des Fensters,
// Fensterwechsel); deshalb endet das Ziehen auch am Fensterrand, bei der ersten Bewegung ohne
// gedrueckte Taste und wenn das Fenster den Fokus verliert. Sonst bliebe die Karte schief haengen.
// Derselbe Ordner wie in der Web-App (siehe ablauf.ts).

import { stempelStaerke, wertung, type Richtung } from "./ablauf";

export interface Ziehen {
  /** false = diese Karte laesst sich gerade nicht ziehen. */
  frei: () => boolean;
  /** Die Karte zeigt ihre Rueckseite: Dort wird senkrecht gerollt statt nach oben gewischt. */
  um: () => boolean;
  fertig: (wertung: Richtung | "tipp") => void;
}

export function ziehbar(el: HTMLElement, z: Ziehen): () => void {
  let s: { id: number; x: number; y: number; t: number; dx: number; dy: number; dreh: number } | null = null;
  const buehne = el.closest<HTMLElement>("[data-hk-buehne]");

  const zeige = (dx: number, dy: number): void => {
    const st = stempelStaerke(dx, dy);
    for (const r of ["rechts", "links", "hoch"] as const) el.style.setProperty(`--hk-${r}`, String(st[r]));
    if (buehne) buehne.dataset.zug = !s ? "" : st.rechts > 0.5 ? "rechts" : st.links > 0.5 ? "links" : "ja";
  };
  const ende = (gewertet: boolean): void => {
    if (!s) return;
    const { dx, dy, t } = s;
    s = null;
    el.removeAttribute("data-zieht");
    // Ab hier bestimmt wieder das Stylesheet den Platz; der Uebergang dorthin ist weich.
    el.style.transform = "";
    zeige(0, 0);
    const w = gewertet ? wertung({ dx, dy, ms: performance.now() - t, um: z.um() }) : "zurueck";
    if (w !== "zurueck") z.fertig(w);
  };
  const runter = (e: PointerEvent): void => {
    if (s || e.button !== 0 || !z.frei() || (e.target as Element).closest("button, a")) return;
    const r = el.getBoundingClientRect();
    s = { id: e.pointerId, x: e.clientX, y: e.clientY, t: performance.now(), dx: 0, dy: 0, dreh: e.clientY < r.top + r.height / 2 ? 1 : -1 };
    try {
      el.setPointerCapture(e.pointerId);
    } catch {
      // Zeiger schon wieder weg; das Ende kommt dann ueber die anderen Wege.
    }
    el.setAttribute("data-zieht", "");
    zeige(0, 0);
  };
  const bewegt = (e: PointerEvent): void => {
    if (!s || e.pointerId !== s.id) return;
    const maus = e.pointerType !== "touch";
    if (maus && !(e.buttons & 1)) return ende(true);
    s.dx = e.clientX - s.x;
    s.dy = z.um() ? 0 : Math.min(40, e.clientY - s.y);
    el.style.transform = `translate(${s.dx}px, ${s.dy}px) rotate(${Math.max(-16, Math.min(16, s.dx / 18)) * s.dreh}deg)`;
    zeige(s.dx, s.dy);
    if (maus && (e.clientX <= 1 || e.clientY <= 1 || e.clientX >= window.innerWidth - 1 || e.clientY >= window.innerHeight - 1)) ende(true);
  };
  const los = (e: PointerEvent): void => {
    if (s && e.pointerId === s.id) ende(e.type !== "pointercancel");
  };
  const weg = (): void => ende(false);
  const raus = (): void => ende(true);

  el.addEventListener("pointerdown", runter);
  el.addEventListener("pointermove", bewegt);
  for (const t of ["pointerup", "pointercancel", "lostpointercapture"] as const) el.addEventListener(t, los);
  window.addEventListener("blur", weg);
  document.documentElement.addEventListener("mouseleave", raus);
  return () => {
    weg();
    el.removeEventListener("pointerdown", runter);
    el.removeEventListener("pointermove", bewegt);
    for (const t of ["pointerup", "pointercancel", "lostpointercapture"] as const) el.removeEventListener(t, los);
    window.removeEventListener("blur", weg);
    document.documentElement.removeEventListener("mouseleave", raus);
  };
}

/** Waehrend des Tippens gehoeren die Tasten dem Textfeld; im leeren Feld duerfen die Pfeile wirken. */
export function tasteFrei(e: KeyboardEvent): boolean {
  if (e.defaultPrevented || e.repeat || e.altKey || e.shiftKey) return false;
  const pfeil = e.key.startsWith("Arrow");
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() !== "z") return false;
  if (document.querySelector('[aria-modal="true"]')) return false;
  const t = e.target instanceof HTMLElement ? e.target : null;
  if (!t) return true;
  if (t.closest('select, [role="menu"], [role="listbox"], [role="tablist"], [role="radiogroup"]')) return false;
  if (t.isContentEditable) return pfeil && !t.textContent;
  if (t instanceof HTMLTextAreaElement || (t instanceof HTMLInputElement && !["button", "checkbox", "radio", "submit"].includes(t.type))) return pfeil && !t.value;
  // Leertaste auf einem Knopf oder Link drueckt diesen.
  return !(e.key === " " && t.closest("button, a"));
}
