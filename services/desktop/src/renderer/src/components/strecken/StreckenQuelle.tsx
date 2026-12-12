// Workflow-Editor, Firmenquelle „Kontaktstrecke“: Strecke wählen, dann entweder einen
// Schritt (Leads, für die er heute vorzubereiten ist) oder einen Stand (z. B. „wird
// geprüft“). Schritte und Namen kommen aus der gewählten Strecke.

import type { JSX } from "react";
import type { WorkflowCompanySource } from "../../../../shared/workflow-types";
import { gross, kanalName, statusText } from "../../../../shared/kontaktstrecke-ansicht";
import { hole, useAbruf } from "./gemeinsam";

type Quelle = Extract<WorkflowCompanySource, { kind: "strecke" }>;
type Stand = NonNullable<Quelle["status"]>;
const STAENDE: Stand[] = ["pruefung", "pruefliste", "bereit"];

export function StreckenQuelle({ quelle, onChange }: { quelle: Quelle; onChange: (q: Quelle) => void }): JSX.Element {
  const abruf = useAbruf(() => hole(window.api.kontaktstrecke.strecken()), []);
  const strecken = abruf.daten ?? [];
  const strecke = strecken.find((s) => s.id === quelle.streckeId) ?? null;
  const wahl = quelle.stufe ? `stufe:${quelle.stufe}` : `status:${quelle.status ?? "pruefung"}`;
  const stufeFehlt = Boolean(quelle.stufe && strecke && !strecke.stufen.some((s) => s.id === quelle.stufe));
  const basis = (streckeId: string): Quelle => ({ kind: "strecke", streckeId, ...(quelle.limit ? { limit: quelle.limit } : {}) });

  return (
    <>
      <label className="field">
        <span>Strecke</span>
        <select value={quelle.streckeId} disabled={!abruf.daten} onChange={(e) => onChange({ ...basis(e.target.value), status: "pruefung" })}>
          <option value="">{abruf.laedt && !abruf.daten ? "Strecken laden …" : "Bitte wählen"}</option>
          {quelle.streckeId && abruf.daten && !strecke && <option value={quelle.streckeId}>Strecke nicht mehr vorhanden</option>}
          {strecken.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
              {s.aktiv ? "" : " (angehalten)"}
            </option>
          ))}
        </select>
        {abruf.fehler && <small className="muted">Die Strecken konnten nicht geladen werden: {abruf.fehler}</small>}
        {abruf.daten && strecken.length === 0 && <small className="muted">Noch keine Strecke eingerichtet. Bitte AVA im Chat, eine anzulegen.</small>}
      </label>
      {quelle.streckeId && (
        <label className="field">
          <span>Welche Leads</span>
          <select
            value={wahl}
            onChange={(e) => {
              const v = e.target.value;
              onChange(v.startsWith("stufe:") ? { ...basis(quelle.streckeId), stufe: v.slice(6) } : { ...basis(quelle.streckeId), status: v.slice(7) as Stand });
            }}
          >
            <optgroup label="Schritt: heute vorzubereiten">
              {(strecke?.stufen ?? []).map((s) => (
                <option key={s.id} value={`stufe:${s.id}`}>
                  {s.name} ({kanalName(s.kanal)})
                </option>
              ))}
              {quelle.stufe && (!strecke || stufeFehlt) && <option value={`stufe:${quelle.stufe}`}>{abruf.daten ? "Schritt nicht mehr vorhanden" : "Schritt wird geladen …"}</option>}
            </optgroup>
            <optgroup label="Stand: alle eigenen Leads darin">
              {STAENDE.map((s) => (
                <option key={s} value={`status:${s}`}>
                  {gross(statusText(s))}
                </option>
              ))}
            </optgroup>
          </select>
          <small className="muted">Je Lead ein Lauf. Was heute liegen bleibt, kommt beim nächsten Lauf wieder.</small>
        </label>
      )}
      {quelle.streckeId && (
        <label className="field">
          <span>Höchstens je Lauf</span>
          <input
            type="number"
            min={1}
            max={500}
            placeholder="100"
            value={quelle.limit ?? ""}
            onChange={(e) => {
              const n = Math.trunc(Number(e.target.value));
              const { limit: _alt, ...rest } = quelle;
              onChange(e.target.value !== "" && Number.isFinite(n) && n >= 1 ? { ...rest, limit: Math.min(500, n) } : rest);
            }}
          />
        </label>
      )}
    </>
  );
}
