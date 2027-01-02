import type { WorkflowNode } from "../../shared/workflow-types";

/** Schritte ohne brauchbare Position in ein Raster legen; vorhandene Positionen bleiben. */
export function autoLayoutRaster(nodes: WorkflowNode[]): WorkflowNode[] {
  const ok = (p: unknown): boolean => Array.isArray(p) && p.length === 2 && p.every((x) => typeof x === "number" && Number.isFinite(x));
  return nodes.map((n, i) => (ok(n.position) ? n : { ...n, position: [80 + (i % 6) * 260, 120 + Math.floor(i / 6) * 180] as [number, number] }));
}
