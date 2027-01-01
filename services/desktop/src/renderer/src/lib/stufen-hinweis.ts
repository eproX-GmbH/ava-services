/**
 * Registerstufe fertig, aber die Gesellschafterliste fehlt (PM-2027-0134): Das Registerportal hat auch
 * nach mehreren Versuchen nicht geantwortet. Der Punkt wird orange statt gruen; den Grund nennt der
 * Vermerk des Gateways (listenHinweis in persist-bus.ts), und AVA holt die Liste spaeter nach.
 */
export function listeFehlt(state: string, vermerk: string | null | undefined): boolean {
  return state === "completed" && (vermerk ?? "").startsWith("Gesellschafterliste nicht gelesen");
}
