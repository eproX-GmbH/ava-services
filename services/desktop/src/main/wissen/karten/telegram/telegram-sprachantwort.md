---
id: telegram-sprachantwort
titel: AVAs Antworten auf Telegram als Sprachnachricht bekommen
fragen:
  - antworte mir per sprachnachricht
  - lies mir das auf telegram vor
  - antworte immer als sprachnachricht
  - bitte wieder als text antworten
  - kannst du mit stimme antworten
schlagworte: [telegram, sprachantwort, sprachnachricht, vorlesen, stimme, text, textnachricht, openai, tts, antwortmodus, kosten, azure]
aktionen:
  - { art: chat_vorschlag, ziel: "Antworte mir auf Telegram ab jetzt immer per Sprachnachricht.", label: "Sprachantwort einstellen" }
stand: 2026-12-04
---
Ich kann dir auf Telegram auch mit meiner Stimme antworten. Sag es einfach in deiner Nachricht:

- „gerne per Sprachnachricht“ gilt für die nächste Antwort,
- „gerne immer per Sprachnachricht“ stellt den Standard um,
- „gerne per Textnachricht“ oder „gerne immer per Textnachricht“ geht zurück zu Text.

Freier gesagt verstehe ich es meist auch, etwa „ich kann gerade nicht lesen“. Den Standard findest du außerdem unter Einstellungen → Verbindungen → Telegram: „Standardmäßig als Sprachnachricht antworten“.

Die Stimme kommt von OpenAI und braucht einen OpenAI-Zugang, deinen eigenen Schlüssel oder den deiner Organisation. Die Kosten rechnet OpenAI über diesen Zugang ab. Ohne Zugang antworte ich als Text und sage dir, warum; das gilt auch, wenn euer OpenAI über Azure läuft. Gesprochene Antworten halte ich kurz.
