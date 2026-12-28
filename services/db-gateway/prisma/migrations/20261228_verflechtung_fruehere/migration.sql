-- "Frühere Listen lesen" (PM-2026-0092, "Gesellschafter seit"): Der manuelle Start merkt sich, wie
-- viele aeltere Gesellschafterlisten der naechste Lauf zusaetzlich lesen soll. 0 = nur die gueltige.
-- Die Tabelle haelt nur Eintraege der letzten Stunde.
ALTER TABLE "VerflechtungErzwungen" ADD COLUMN IF NOT EXISTS "fruehere" INTEGER NOT NULL DEFAULT 0;
