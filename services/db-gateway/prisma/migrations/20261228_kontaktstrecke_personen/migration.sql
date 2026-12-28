-- Kontaktstrecke: mehrere Personen einer Firma mit je eigenem Lead (PM-2026-0095/0096).
-- Bisher war eine Firma je Organisation hoechstens einmal Lead. Neu ist der Lead eindeutig je
-- Firma UND Person. Leer ('') heisst "Firmen-Lead": davon gibt es weiter hoechstens einen je
-- Firma, und alle vorhandenen Zeilen sind genau das. Es wird nichts geloescht oder umgeschrieben.
--
-- Die Tabelle ist klein (Leads von Kontaktstrecken); die Spalte mit festem Standardwert schreibt
-- keine Zeilen neu, der neue Index entsteht in Millisekunden.
--
-- Der alte Schluessel je Firma bleibt hier stehen: Der Kandidat wendet diese Migration an, waehrend
-- Prod noch den Code faehrt, der ihn braucht. Er faellt erst im freigegebenen Prod-Gateway
-- (src/lib/kontaktstrecke/firmenschluessel.ts).

ALTER TABLE "KontaktLead" ADD COLUMN IF NOT EXISTS "personSchluessel" TEXT NOT NULL DEFAULT '';

-- staging: bewusst (kleine Tabelle)
CREATE UNIQUE INDEX IF NOT EXISTS "KontaktLead_tenant_company_person_key"
  ON "KontaktLead" ("tenantId", "companyId", "personSchluessel");
