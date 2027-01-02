// v0.1.646 (docs/PLAN_CHAT_VORSCHLAEGE.md, V1) — Verdichtete Faehigkeitsliste
// (Variante B): rund 35 Gruppen mit je einem Satz statt 240 Tool-Zeilen.
// Das erzeugende Modell sieht NUR diese Liste, damit es keine Funktionen
// erfindet ("Mit Facebook verbinden"). Der Code prueft Chips spaeter gegen
// die Gruppen-IDs (harte Schranke).
//
// Pflege: neue Tool-Datei → neue Gruppe oder bestehende ergaenzen. Der Test
// scripts/test-suggestions.mjs meldet Tools, die keiner Gruppe zugeordnet
// sind.

import type { Faehigkeit } from "../../shared/nutzerstand-types";

export const FAEHIGKEITEN: Faehigkeit[] = [
  { id: "firmen", text: "Firmen suchen; Profil, Website, Register, Publikationen, Kennzahlen, Tech-Stack, Stellen, Arbeitgeberleistungen, Referenzen, Datenqualitaet; eine Webseite als Text lesen", tools: ["company_*", "kunden_*", "seite_lesen"] },
  { id: "personalwechsel", text: "Personal- und Geschaeftsfuehrungswechsel bei den eigenen Firmen (wer ist neu, wer ist weg, wer ist aufgestiegen)", tools: ["firmen_ereignisse"] },
  { id: "ansprache", text: "Ansprache an eine Firma oder Person vorbereiten: Mail, LinkedIn-Nachricht, Brief oder Anrufleitfaden mit aktuellem Anlass", tools: ["ansprache_*"] },
  { id: "sprachmodus", text: "Sprachmodus (mit AVA sprechen) ein-/ausschalten, Stimme und Ruhezeit einstellen", tools: ["sprachmodus_*"], feature: "sprachmodus" },
  { id: "heute", text: "Heute-Liste: wen heute anrufen, mit Durchwahl oder Zentrale, Anlass und Quelle", tools: ["heute_*"], feature: "heute" },
  { id: "themen", text: "Fokus-Themen festlegen: wonach AVA auf jeder Firmen-Website zusaetzlich sucht (mit Zitat und Quelle)", tools: ["themen_*"] },
  { id: "recherche_lauf", text: "Stellenanzeigen, Ausschreibungen/Expansion oder Fokus-Themen fuer EINE Firma jetzt gezielt suchen", tools: ["research_run"] },
  { id: "verflechtungen", text: "Verflechtungen (DE): Gesellschafter, Beteiligungen, Netz", tools: ["company_shareholders", "company_network", "company_network_deepen", "verflechtungen_*"], feature: "verflechtungen" },
  { id: "kontakte", text: "Personen nach Name finden, Kontakte je Firma mit Herkunft, Art.-14-Hinweis, loeschen, Dubletten zusammenfuehren", tools: ["kontakt_suchen", "contact_linkedin_lookup", "person_*"], feature: "kontakte" },
  { id: "email_ableitung", text: "E-Mail-Adressen nach dem Adressmuster der Firma ableiten und per Mail-Server pruefen (Stufe E-Mail, Einstellungen, Vorschau)", tools: ["email_muster_*", "email_adresse_pruefen"], feature: "kontakte" },
  { id: "import", text: "Excel-Listen oder CRM-Firmen importieren; Importstand, Fehler, Wiederholung je Schritt", tools: ["import_*", "resolve_import_matches", "retry_stage", "firma_neu_verarbeiten", "verarbeitung_steuern", "transactions_list", "transaction_get", "transaction_entities", "transaction_errors", "transaction_pipeline"] },
  { id: "teilen", text: "Recherchen und Radar-Firmen mit der Organisation teilen oder von Kollegen uebernehmen", tools: ["transaction_share", "transaction_adopt", "radar_share", "workflow_share", "workflow_org_list", "workflow_adopt", "workflow_export", "workflow_import"] },
  { id: "icp", text: "Idealkundenprofil (ICP) festlegen, aus Website-URLs ableiten, aus einem bestehenden ICP-Dokument uebernehmen oder anpassen", tools: ["icp_*", "start_analyse_website", "onboarding_startliste"] },
  { id: "firma_finden", text: "Firmen finden, die nicht in den Stammdaten stehen: live im Handelsregister suchen oder per Google-Eintrag mit eigener Website anlegen", tools: ["register_live_suche", "firma_finden"] },
  { id: "abrechnung", text: "Plan, Aufnahmen nach Stufe, Kosten und Ausgabenlimit nachsehen oder setzen; Firmen ruhen lassen oder aktivieren", tools: ["abrechnung_status", "abrechnung_limit_setzen", "linkedin_limit_setzen", "plan_wechseln", "payg_freigeben", "firma_aktivieren", "firma_ruhen_lassen"] },
  { id: "bestandssuche", text: "Welche eigenen Firmen bieten, nutzen oder suchen etwas (bAV, SAP, Vertriebler): Suche ueber alle Belege mit Zitat", tools: ["bestand_suchen"] },
  { id: "icp_abgleich", text: "Welche Firmen aus dem eigenen Bestand passen am besten zum ICP oder zu einer konkreten Anfrage (Rangliste mit Begruendung)", tools: ["icp_bestand_abgleich"] },
  { id: "radar", text: "Firmen-Radar: Scan in einer Region, Kandidaten mit Mini-Profil und ICP-Score, importieren oder verwerfen, an- und ausschalten, Ziel an passenden Firmen", tools: ["discovery_*", "radar_config", "radar_activity", "geo_places_nearby"] },
  { id: "publikationen", text: "Jahresabschluesse und Publikationen einer Firma durchsuchen", tools: ["publication_search"] },
  { id: "hubspot", text: "HubSpot oder Close verbinden: Firmen, Kontakte, Deals, Aufgaben, Notizen lesen, anlegen, aktualisieren, mit AVA-Firmen verknuepfen", tools: ["crm_*", "connect_crm", "disconnect_crm"] },
  { id: "strecke", text: "Kontaktstrecken: mehrstufige Ansprache je Lead ueber mehrere Kanaele (z. B. Mail, LinkedIn, Brief, Anruf) mit Wartezeiten, Pflichtkriterien, Tagesziel, Verlauf je Lead, Kontaktsperren und Kennzahlen je Mitglied", tools: ["strecken", "strecke_*", "kontakt_pruefen", "kontakt_sperren", "kontakt_sperren_liste", "kontakt_sperre_aufheben"] },
  { id: "dokument", text: "Dokumente als PDF erzeugen (Brief nach DIN 5008 auf eigenem Briefbogen, Tabellen, QR-Code, Rechenblatt aus hinterlegten Formeln), Vorlagen verwalten", tools: ["dokument_erzeugen", "dokument_vorlagen", "dokumente_liste"] },
  { id: "dienste", text: "Weitere Dienste und Agenten (z. B. Close, CompLeadly) verbinden, umbenennen und entfernen, ihre Werkzeuge nutzen, Rueckkanal einrichten und Ereignisse lesen", tools: ["mcp_*", "a2a_*", "dienst_ereignisse", "dienst_ereignis_zuordnen", "dienste_liste", "dienst_umbenennen", "dienst_entfernen", "dienst_rueckkanal"] },
  { id: "notion", text: "Notion verbinden, Datenbanken und Seiten lesen, anlegen, aktualisieren", tools: ["notion_*"] },
  { id: "obsidian", text: "Obsidian verbinden, Notizen lesen, anlegen, aendern, Tags und Ordner", tools: ["obsidian_*"] },
  { id: "linkedin_beobachter", text: "LinkedIn-Beobachter: eigenes Konto verbinden, Feed-Signale zu Firmen (Personalwechsel, Produkte, Messen) erkennen und bewerten", tools: ["linkedin_status", "linkedin_connect", "linkedin_disconnect", "linkedin_scan_cancel", "linkedin_signals_cancel", "linkedin_killswitch", "linkedin_beobachter"], feature: "linkedin.beobachter" },
  { id: "watchlist", text: "Personen-Watchlist: oeffentliche LinkedIn-Aktivitaet einzelner Ansprechpartner beobachten; oder einmalig nachsehen, was eine Person zuletzt geliked und kommentiert hat", tools: ["linkedin_watchlist_*", "linkedin_profil_aktivitaet"], feature: "linkedin.watchlist" },
  { id: "personen_radar", text: "Beobachtete LinkedIn-Posts: Automatik, Intervall und Apify-Budget des Personen-Radars einstellen", tools: ["personen_radar_*"], feature: "linkedin.radar" },
  { id: "linkedin_leads", text: "LinkedIn-Leads: wer auf beobachtete Posts reagiert oder kommentiert hat (Firma, Anlass, Kommentar), Lead uebernehmen (Firma + Kontakt), ignorieren, Posts beobachten", tools: ["linkedin_leads", "linkedin_lead_*", "linkedin_posts_beobachten", "linkedin_post_nachladen"], feature: "linkedin.leads" },
  { id: "link_monitor", text: "Website-Ueberwachung: beliebige URL beobachten und bei Aenderung melden", tools: ["link_monitor_*"] },
  { id: "meldungen", text: "Meldungen (Alerts) ansehen, verwerfen, Einstellungen fuer Benachrichtigungen; Neuigkeiten per E-Mail bestellen oder abbestellen", tools: ["alerts_*", "neuigkeiten_mail"] },
  { id: "watches", text: "Beobachtungsregeln (Watches) mit eigener Bewertungsvorschrift anlegen und verwalten", tools: ["watch_*"] },
  { id: "buying_center", text: "Buying Center (Power Map nach Sieck) zu einer Firma erarbeiten: Personen mit Rolle, Einstellung, Kontaktintensitaet, Einfluss, Beziehungen; Karte im Chat; die Firma wird Fokuskunde", tools: ["buying_center_*"], feature: "buyingcenter" },
  { id: "relevanz", text: "Relevanz: wie nah du an einer Firma oder Person dran bist (1-10), was AVA als naechstes beobachtet, welche Firmen im Team gerade Thema sind, Erfassung ein- und ausschalten oder loeschen", tools: ["relevanz_*"], feature: "relevanz" },
  { id: "mail", text: "Mail-Postfach verbinden, Posteingang lesen, antworten, weiterleiten (auch mit Chat-Dateien), archivieren, Mail-Triage; Entwuerfe in den Entwuerfe-Ordner legen (auch aus Workflows)", tools: ["mail_*"], feature: "mail" },
  { id: "hintergrundaufgaben", text: "Laufende Verarbeitungen im Chat verfolgen und automatisch melden, sobald sie fertig sind", tools: ["aufgabe_beobachten", "aufgaben_liste"] },
  { id: "dateien", text: "Im Chat hochgeladene Dateien (PDF, Word, Text, Tabellen) gezielt lesen und durchsuchen, ohne sie ganz in den Kontext zu laden", tools: ["datei_*"] },
  { id: "telegram", text: "Telegram verbinden: Meldungen, Kurzprofile und Freigaben aufs Handy, Nachrichten senden", tools: ["telegram_*"], feature: "telegram" },
  { id: "workflows", text: "Workflows: Ablaeufe aus dem Gespraech speichern, mit Zeitplan oder Ereignis ausfuehren, Freigaben, Vorlagen, Laufhistorie", tools: ["workflow_*"], feature: "workflows" },
  { id: "skills", text: "Skills: wiederverwendbare Routinen per Slash-Befehl anlegen und nutzen", tools: ["skill_*"] },
  { id: "zeitplan", text: "Erinnerungen und wiederkehrende Mail-Schleifen planen", tools: ["schedule_*"] },
  { id: "gedaechtnis", text: "Sich Dinge merken und spaeter abrufen (Gedaechtnis ueber Gespraeche hinweg)", tools: ["recall_memory", "remember", "forget_memory"] },
  { id: "profil", text: "Eigenes Nutzerprofil (Rolle, Branchen, Regionen) pflegen", tools: ["profile_*"] },
  { id: "aktualitaet", text: "Aktualitaet der Firmendaten: Auffrischen, Firmen priorisieren", tools: ["freshness_*"] },
  { id: "chatverlauf", text: "Fruehere Gespraeche auflisten, laden, loeschen", tools: ["chat_history_*"] },
  { id: "navigation", text: "Seiten der App oeffnen, Rueckfragen stellen, Hinweise anzeigen", tools: ["navigate", "app_oeffnen", "zugang_anfordern", "notify", "ask_user_choice", "ask_user_text"] },
  { id: "lokales_modell", text: "Lokales KI-Modell (Ollama) laden, Status, neu starten", tools: ["ollama_*"] },
  { id: "sprache", text: "Spracheingabe: Whisper-Modell installieren", tools: ["voice_*"] },
  // ---- Verwaltung: nie auf der Startseite ----
  { id: "einstellungen", text: "KI-Anbieter, Schluessel, Modell, Token-Limit einstellen; OpenAI ueber Azure OpenAI; festlegen, wo Mail-Entwuerfe geoeffnet werden (Mail-Programm, Outlook, Gmail, Outlook im Web)", tools: ["settings_*"], verwaltung: true },
  { id: "organisation", text: "Organisation verwalten: Mitglieder, Vorgaben, Anbieter-Sperre, Limits, Verbrauch, Abrechnung", tools: ["org_*"], verwaltung: true },
  { id: "konto", text: "Kontoinformationen; ein Problem an den Betreiber melden; dauerhafte Erlaubnisse zeigen und zuruecknehmen", tools: ["account_info", "problem_melden", "erlaubnisse"], verwaltung: true },
  { id: "instanzen", text: "AVA auf Desktop und Server: welche Instanz laeuft, welcher Telegram-Bot und welches Radar wo, MCP-Schalter und Name dieser Instanz, Umzug zwischen Desktop und Server", tools: ["ava_instanz*", "ava_umzug", "server_stand"], verwaltung: true },
  { id: "stammdaten", text: "Stammdaten mitpflegen: Register-Jobs auf diesem Rechner abarbeiten (Status, ein-/ausschalten)", tools: ["register_delta_*"], feature: "stammdaten.mithelfen", verwaltung: true },
  { id: "system", text: "Producer-Status und -Logs, Erreichbarkeit, Browser der Hintergrundverarbeitung, Updates, Selbstkorrektur, Tool-Suche", tools: ["producers_*", "reachability_*", "browser_status", "updater_*", "report_self_correction", "tool_search", "tool_load", "vorschlaege_status", "vorschlaege_config"], verwaltung: true },
];

function passt(muster: string, name: string): boolean {
  return muster.endsWith("*") ? name.startsWith(muster.slice(0, -1)) : name === muster;
}

/** Gruppen, die mit den geladenen Tools und der Policy tatsaechlich verfuegbar sind. */
export function verfuegbareFaehigkeiten(toolNamen: string[], gesperrteModule: string[], opts: { mitVerwaltung?: boolean } = {}): Faehigkeit[] {
  return FAEHIGKEITEN.filter((f) => {
    if (f.verwaltung && !opts.mitVerwaltung) return false;
    if (f.feature && gesperrteModule.includes(f.feature)) return false;
    return f.tools.some((m) => toolNamen.some((n) => passt(m, n)));
  });
}

/** Prompt-Zeilen: "- id: text". */
export function faehigkeitenText(faehigkeiten: Faehigkeit[]): string {
  return faehigkeiten.map((f) => `- ${f.id}: ${f.text}`).join("\n");
}

/** Tool-Namen, die keiner Gruppe zugeordnet sind (Pflege-Hinweis, Test). */
export function nichtZugeordnet(toolNamen: string[]): string[] {
  return toolNamen.filter((n) => !FAEHIGKEITEN.some((f) => f.tools.some((m) => passt(m, n))));
}
