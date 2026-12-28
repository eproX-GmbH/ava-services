---
id: workflow-heute-liste
titel: Ergebnisse eines Workflows auf die Heute-Liste setzen
fragen:
  - setz die geschäftsführer aus dem workflow auf meine heute liste
  - workflow soll kandidaten auf die heute seite stellen
  - qualifizierte personen einzeln auf die heute liste
  - kann ein workflow anrufe für mich vormerken
  - ava sagt die funktion heute liste gibt es im workflow nicht
  - auf der heute liste fehlt das linkedin profil obwohl der kontakt eins hat
schlagworte: [workflow, heute, heute-liste, vormerken, vorgemerkt, anrufen, kandidaten, personen, geschäftsführer, linkedin, einzeln abhaken, ergebnis, auf die liste]
aktionen:
  - { art: chat_vorschlag, ziel: "Baue meinen Workflow so um, dass die qualifizierten Personen am Ende einzeln auf meiner Heute-Liste stehen.", label: "Auf die Heute-Liste setzen" }
  - { art: app_oeffnen, ziel: workflows, label: "Workflows öffnen" }
gilt_fuer: [desktop]
stand: 2026-12-28
---
Ein Workflow kann seine Ergebnisse direkt auf deine Heute-Liste setzen. Sag mir zum Beispiel „Setz am Ende alle geschäftsführenden Gesellschafter mit eindeutigem LinkedIn-Profil auf meine Heute-Liste“, dann baue ich den Schritt „Auf die Heute-Liste“ ein.

Wer geschäftsführender Gesellschafter ist, ermittle ich in einem eigenen Schritt aus Registerblatt, Gesellschafterliste und Kontakten, auch wenn jemand über eine Holding beteiligt ist. Der Schritt wartet, bis diese Daten zur Firma fertig sind.

Jede Person steht als eigener Eintrag da, auch mehrere aus derselben Firma, mit Firma, Rolle und einem Satz zum Anlass. Über „Lauf“ kommst du zum Workflow-Lauf, aus dem der Eintrag stammt. Du hakst jede Person einzeln ab; die anderen bleiben stehen.

Neben der Nummer stehen alle bekannten Wege zur Person: E-Mail und LinkedIn als beschriftete Knöpfe, und ein Klick auf den Namen öffnet das LinkedIn-Profil. Die Wege suche ich in den Kontakten der Firma, auch wenn die Person dort doppelt angelegt ist, anders geschrieben wird oder ihr Profil einen anderen Arbeitgeber nennt, etwa die Betriebsfirma statt der Holding. Fehlt das Profil noch, sehe ich stündlich nach, ob es inzwischen gefunden wurde.

Der Schritt braucht keine Freigabe und legt keine Doppel an: Läuft der Workflow erneut, frische ich einen offenen Eintrag auf, statt einen zweiten anzulegen. Was du erledigt oder als unpassend abgelehnt hast, setzt derselbe Workflow 90 Tage nicht wieder auf die Liste. Ein Eintrag bleibt 14 Tage stehen, wenn der Workflow nichts anderes vorgibt. Es kommen nur Firmen aus „Meine Firmen“ auf die Liste; was ich auslasse, nenne ich im Lauf mit Grund. Der Trockenlauf zeigt nur die Vorschau und legt nichts an.

Ein vorgemerkter Eintrag trägt Person, Kontaktwege und Anlass selbst. Er bleibt deshalb stehen, auch wenn du die Firma danach ruhen lässt oder aus „Meine Firmen“ nimmst. Beides kann der Workflow am Ende für die neu importierten Firmen übernehmen.

Ob vorgemerkte Anrufe auf der Liste erscheinen, stellst du unter Einstellungen → Meldungen → „Heute-Liste“ ein. Du kannst mich auch direkt im Chat bitten, eine Person für heute vorzumerken.
