-- docs/PLAN_KONTAKTSTRECKE.md KS1/KS2 — mehrstufige Ansprache je Lead: Strecke (Einstellung),
-- Lead (Stand je Firma, eindeutig je Organisation), Protokoll, Sperre, Vorgangsschutz, Einsicht.
-- Nur additiv; keine Aenderung an bestehenden Tabellen.

CREATE TABLE IF NOT EXISTS "KontaktStrecke" (
  "id"              TEXT PRIMARY KEY,
  "tenantId"        TEXT NOT NULL,
  "name"            TEXT NOT NULL,
  "beschreibung"    TEXT,
  "aktiv"           BOOLEAN NOT NULL DEFAULT TRUE,
  "stufen"          JSONB NOT NULL DEFAULT '[]'::jsonb,
  "kriterien"       JSONB NOT NULL DEFAULT '[]'::jsonb,
  "scoring"         JSONB,
  "tagesziel"       INTEGER,
  "arbeitstage"     INTEGER[] NOT NULL DEFAULT ARRAY[1,2,3,4,5],
  "wirkungen"       JSONB,
  "abwesenheitTage" INTEGER,
  -- Woher neue Kandidaten kommen (z. B. Registerfirmen im Umkreis eines Orts) und wie weit die
  -- Suche dort gekommen ist.
  "zufuhr"          JSONB,
  "zufuhrStand"     JSONB,
  -- Woher die Ansprechpartner kommen: 'register' (Personen des Registerblatts) oder 'kontakte'.
  "ansprechpartner" TEXT NOT NULL DEFAULT 'register',
  -- Zuschaltbare Zusaetze je Strecke (z. B. LinkedIn-Beobachtung der Leads); Standard: keiner.
  "optionen"        JSONB NOT NULL DEFAULT '{}'::jsonb,
  "createdBy"       TEXT NOT NULL,
  "createdAt"       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  "updatedAt"       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  "geloeschtAt"     TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS "KontaktStrecke_tenant_idx" ON "KontaktStrecke" ("tenantId");

CREATE TABLE IF NOT EXISTS "KontaktLead" (
  "id"               TEXT PRIMARY KEY,
  "tenantId"         TEXT NOT NULL,
  "streckeId"        TEXT NOT NULL REFERENCES "KontaktStrecke"("id") ON DELETE CASCADE,
  "companyId"        TEXT NOT NULL,
  "companyName"      TEXT,
  "personId"         TEXT,
  "personName"       TEXT,
  "zustaendig"       TEXT NOT NULL,
  "status"           TEXT NOT NULL DEFAULT 'pruefung',
  "stand"            JSONB NOT NULL DEFAULT '{}'::jsonb,
  "pausiertBis"      DATE,
  "stoppGrund"       TEXT,
  "pruefung"         JSONB,
  -- Verlauf der Pruefung: wann welche Datenquelle angestossen wurde (damit nichts doppelt abgerufen wird).
  "pruefStand"       JSONB,
  "score"            DOUBLE PRECISION,
  "interesse"        DOUBLE PRECISION,
  "kontaktgrundlage" JSONB,
  "aktivAb"          DATE,
  "createdAt"        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  "updatedAt"        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  -- Eine Firma ist je Organisation hoechstens einmal Lead (Dubletten-Schutz ueber alle Mitglieder).
  CONSTRAINT "KontaktLead_tenant_company_key" UNIQUE ("tenantId", "companyId")
);
CREATE INDEX IF NOT EXISTS "KontaktLead_strecke_status_idx" ON "KontaktLead" ("streckeId", "status");
CREATE INDEX IF NOT EXISTS "KontaktLead_zustaendig_status_idx" ON "KontaktLead" ("tenantId", "zustaendig", "status");

CREATE TABLE IF NOT EXISTS "KontaktAktivitaet" (
  "id"         TEXT PRIMARY KEY,
  "tenantId"   TEXT NOT NULL,
  "leadId"     TEXT NOT NULL REFERENCES "KontaktLead"("id") ON DELETE CASCADE,
  "companyId"  TEXT NOT NULL,
  "personId"   TEXT,
  "kanal"      TEXT NOT NULL,
  "ereignis"   TEXT NOT NULL,
  "stufe"      TEXT,
  "klasse"     TEXT,
  "ergebnis"   TEXT,
  "zeitpunkt"  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  "erfasstVon" TEXT NOT NULL DEFAULT 'ava',
  "actorId"    TEXT NOT NULL,
  "beleg"      TEXT,
  "notiz"      TEXT,
  "daten"      JSONB,
  "createdAt"  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS "KontaktAktivitaet_lead_zeit_idx" ON "KontaktAktivitaet" ("leadId", "zeitpunkt");
CREATE INDEX IF NOT EXISTS "KontaktAktivitaet_tenant_zeit_idx" ON "KontaktAktivitaet" ("tenantId", "zeitpunkt");
CREATE INDEX IF NOT EXISTS "KontaktAktivitaet_tenant_company_idx" ON "KontaktAktivitaet" ("tenantId", "companyId", "zeitpunkt");
-- Derselbe Beleg (z. B. dieselbe Mail) wird je Lead und Ereignis nur einmal festgehalten.
CREATE UNIQUE INDEX IF NOT EXISTS "KontaktAktivitaet_beleg_key" ON "KontaktAktivitaet" ("leadId", "kanal", "ereignis", "beleg") WHERE "beleg" IS NOT NULL;

CREATE TABLE IF NOT EXISTS "KontaktSperre" (
  "id"            TEXT PRIMARY KEY,
  "tenantId"      TEXT NOT NULL,
  "companyId"     TEXT,
  "companyName"   TEXT,
  "personId"      TEXT,
  "personName"    TEXT,
  -- Nur der Hash der klein geschriebenen Adresse: die Sperre ueberdauert eine Loeschung der Person.
  "adressHash"    TEXT,
  "art"           TEXT NOT NULL,
  "kanal"         TEXT,
  "bis"           DATE,
  "grund"         TEXT,
  "quelle"        TEXT,
  "actorId"       TEXT NOT NULL,
  "createdAt"     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  "aufgehobenAt"  TIMESTAMPTZ,
  "aufgehobenVon" TEXT
);
CREATE INDEX IF NOT EXISTS "KontaktSperre_tenant_company_idx" ON "KontaktSperre" ("tenantId", "companyId") WHERE "aufgehobenAt" IS NULL;
CREATE INDEX IF NOT EXISTS "KontaktSperre_tenant_person_idx" ON "KontaktSperre" ("tenantId", "personId") WHERE "aufgehobenAt" IS NULL;
CREATE INDEX IF NOT EXISTS "KontaktSperre_tenant_adresse_idx" ON "KontaktSperre" ("tenantId", "adressHash") WHERE "aufgehobenAt" IS NULL;

-- Schutz vor doppelter Ausfuehrung fuer alles, was nach aussen geht (Brief ueber einen Dienst).
CREATE TABLE IF NOT EXISTS "KontaktVorgang" (
  "id"         TEXT PRIMARY KEY,
  "tenantId"   TEXT NOT NULL,
  "actorId"    TEXT NOT NULL,
  "leadId"     TEXT,
  "companyId"  TEXT,
  "kanal"      TEXT NOT NULL,
  "schluessel" TEXT NOT NULL,
  "zustand"    TEXT NOT NULL DEFAULT 'freigegeben',
  "beleg"      TEXT,
  "fehler"     TEXT,
  "createdAt"  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  "updatedAt"  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT "KontaktVorgang_schluessel_key" UNIQUE ("tenantId", "kanal", "schluessel")
);

-- Vorpruefung eines Kandidaten (nur Register, Gesellschafterliste, Abdruck): zaehlt nicht als
-- aktive Firma, wird aber je Organisation und Monat gezaehlt und gedeckelt.
CREATE TABLE IF NOT EXISTS "KontaktVorpruefung" (
  "tenantId"  TEXT NOT NULL,
  "monat"     TEXT NOT NULL,
  "companyId" TEXT NOT NULL,
  "actorId"   TEXT,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY ("tenantId", "monat", "companyId")
);

-- Mitglieder, die die Strecken aller Mitglieder einsehen duerfen (Controlling), ohne Admin zu sein.
CREATE TABLE IF NOT EXISTS "KontaktEinsicht" (
  "tenantId"  TEXT NOT NULL,
  "actorId"   TEXT NOT NULL,
  "createdBy" TEXT NOT NULL,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY ("tenantId", "actorId")
);
