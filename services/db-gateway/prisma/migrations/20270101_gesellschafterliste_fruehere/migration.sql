-- "Gesellschafter seit" (PM-2026-0092, Joyce 2027-01-01): AVA liest von selbst bis zu drei fruehere
-- Gesellschafterlisten je Firma. Hier steht, bei welchen Firmen das erledigt ist, damit dieselben
-- Listen nicht erneut geladen werden. Mit "fehler" war der Versuch technisch gescheitert und wird
-- nach einigen Tagen wiederholt. Nur Firmenkennungen, keine Personen- oder Nutzerdaten.
CREATE TABLE IF NOT EXISTS "GesellschafterlisteFruehere" (
  "companyId" TEXT PRIMARY KEY,
  "geprueftAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "listen" INTEGER NOT NULL DEFAULT 0,
  "fehler" TEXT
);
