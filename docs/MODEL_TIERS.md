# Model Tiers

> Quality buckets for the LLMs AVA can route to. Used by the multi-tenant
> persist-bus to decide when an incoming write should overwrite an
> existing one (a tier-S verdict must not be replaced by a tier-C verdict
> just because tier-C ran 5 minutes later).

## Tier numerics

| Tier | # | Meaning |
|---|---|---|
| **S** | 4 | Premium / frontier reasoning. Best quality on German B2B extraction, structured-JSON adherence, multi-step reasoning. |
| **A** | 3 | High. Last-gen frontier flagships, current strong "default" hosted models, the largest local models we ship. |
| **B** | 2 | Mid. Reliable but visibly lower quality on multi-step extraction. Usable as a starter; should never overwrite an A or S. |
| **C** | 1 | Small / local-default. Free Ollama tier. Good first-launch experience, but never overwrites better data. |

Numeric is what the comparison logic uses; letters are for humans.

## Decision matrix at write time

For LLM-driven persist (company-profile, contact, website-judge, evaluation):

```
existing row absent           → WRITE
incoming.tier > existing.tier → WRITE  (upgrade)
incoming.tier = existing.tier → WRITE only if existing.updatedAt > 30 days
incoming.tier < existing.tier → SKIP   (would downgrade)
```

For non-LLM stages (structured-content, publication, raw SERP):

```
existing row absent           → WRITE
existing.updatedAt > 30 days  → WRITE  (refresh)
existing.updatedAt ≤ 30 days  → SKIP   (fresh)
```

## Current classifications

These are the source of truth for adding new entries — copy the closest
peer's tier when you add a model. **Every catalog entry must have a tier.**
TypeScript enforces this on `CatalogEntry`; CI fails if you forget.

### Tier S — premium

- `gpt-6.3-astra` (neu 2026-12-30), `gpt-6.2-astra`, `gpt-6.2-sol`, `gpt-6-astra`, `gpt-6.1-sol`, `gpt-6-sol`, `gpt-5.6-sol`, `gpt-5.6-terra`, `gpt-5.5-pro`, `gpt-5.5`, `gpt-5.4-pro`, `gpt-5.4` (OpenAI)
- `claude-fable-5-2`, `claude-fable-5-1`, `claude-fable-5`, `claude-opus-5-6` (neu 2026-12-30), `claude-opus-5-5`, `claude-opus-5`, `claude-sonnet-5-6` (Empfehlung seit 2026-12-30), `claude-sonnet-5-5`, `claude-sonnet-5`, `claude-opus-4-8`, `claude-opus-4-7`, `claude-opus-4-6`, `claude-opus-4-5` (endet 2027-01-22) (Anthropic)
- `gemini-4-carbon`, `gemini-3.1-pro-preview` (Google)
- `grok-4.7` (Empfehlung seit 2026-12-04), `grok-4.6` (xAI), `qwen4-max` (Empfehlung seit 2026-12-04), `qwen3.8-max` (Qwen)

### Tier A — high

- `gpt-6-luna` (Empfehlung seit 2026-09-25), `gpt-6.1-terra`, `gpt-5.6-luna`, `gpt-4.1`, `gpt-4o` (beide enden 2027-01-14) (OpenAI)
- `claude-sonnet-4-6` (Anthropic)
- `gemini-helium` (Empfehlung seit 2026-12-30), `gemini-4-hydrogen`, `gemini-4-neon`, `gemini-3.8-flash`, `gemini-3.6-flash`, `gemini-3-flash-preview` (Google)
- `deepseek-v4-pro` (DeepSeek), `grok-4.5` (xAI)
- `mistral-large-latest` (= Mistral Large 4 seit 2026-10), `mistral-medium-latest` (laeuft aus, Ende 2027-04-30) (Mistral)
- `gemma4:26b`, `gemma4:12b`, `qwen3:30b`, `qwen3:14b` (Ollama, local; `gemma4:31b` und `llama3.3:70b` stehen im Katalog auf S)

### Tier B — mid

- `gpt-5.4-mini`, `gpt-4.1-mini`, `gpt-4o-mini` (beide enden 2027-01-14) (OpenAI)
- `claude-haiku-5-5`, `claude-haiku-4-5` (Anthropic)
- `gemini-3.5-flash-lite`, `gemini-3.1-flash-lite`, `gemini-2.5-flash-lite` (Google)
- `mistral-small-latest`, `ministral-14b-latest` (Mistral)
- `deepseek-flash` (Empfehlung seit 2026-12-04; alter Name `deepseek-v4-flash`) (DeepSeek), `qwen3.7-plus` (neu 2026-12-30), `qwen3.8-flash` (Qwen)
- `gemma4:e4b`, `qwen3:8b` (Ollama, local)

### Tier C — small / local-default

- `gpt-5.4-nano` (laeuft aus, Ende 2027-04-01) (OpenAI)
- `ministral-8b-latest`, `ministral-3b-latest` (Mistral)
- `qwen4-35b-a3b` (neu 2026-12-30, vorsichtig eingestuft) (Qwen)
- `gemma4:e2b` (Ollama, local)

Bewusst nicht im Katalog (Stand 2026-12-30): `mistral-5-flash` und
`mistral-5-nano`. Beide sind Public Preview ohne Widerspruch gegen die
Datensammlung; erst mit der allgemeinen Freigabe aufnehmen.

`@ai-sdk/anthropic` nicht unter 2.0.118 und `@ai-sdk/google` nicht unter
2.0.117 setzen: Aeltere Fassungen kennen die Claude-5-Reihe bzw. Gemini
Helium nicht (Antworten enden bei 4.096 Token, strukturierte Antworten
scheitern mit 400). Bei jedem neuen Modell pruefen, ob das SDK es kennt.

Stand der Listen: Rundumschlag 2026-12-30. Abgeschaltete Modelle sind aus
Katalog und Listen entfernt (OpenAI gpt-5-Reihe, o3, o3-mini, o4-mini,
gpt-4.1-nano; Claude Sonnet 4.5, Opus 4.1; Gemini 2.0 Flash, 2.5 Pro/Flash,
3 Pro Preview, 3.5 Flash, 3.7 Flash; Pixtral Large, Devstral, Codestral).

## Rubric for adding a new model

1. **What's it best benchmarked at?** German extraction tasks + structured JSON
   are the primary axes. Reasoning depth is secondary.
2. **Is it a vendor's current flagship or "default"?** Flagship → A or S.
3. **Is it a "mini" / "haiku" / "flash" / "small" variant?** Almost always B.
4. **Local model parameter count:**
   - ≥30 B parameters and instruction-tuned → A
   - 7–14 B → B
   - ≤4 B → C
5. **MoE local models** (Mixtral, Gemma 4 26B): rate by quality, not active
   parameter count. Gemma 4 26B is A despite ~4 B active params.
6. **Reasoning models** (o1/o3/o4 family): default A. Bump to S only if its
   default mode (not "thinking" mode) outperforms current S models on AVA's
   tasks — verify before promoting.

## When to update this file

- Add the model to the right `Tier X` list above
- Set `tier: <1|2|3|4>` on its `CatalogEntry`
- If unsure, default conservative (one tier lower than your best guess)
- Re-evaluate annually as benchmarks shift

## Gate: Firmen-Verflechtungen (2026-09-16)

Gesellschafterlisten (docs/PLAN_VERFLECHTUNGEN.md) werden nur mit einem
Bild-Modell **ab Tier A** ausgewertet (`pruefeVerflechtungenModell` in
`@ava/ai-provider`). Darunter blockiert der structured-content-Producer
den Schritt komplett (kein Download, kein Modellaufruf); die App zeigt in
Einstellungen → Modelle den Grund. `gpt-5.6-luna` wurde dafür von B auf A
gehoben (Budget-Stufe der aktuellen Frontier-Generation, liest gescannte
Listen im Test sauber). Hintergrund: Tier-B-Modelle lieferten im Live-Test
plausible, aber falsche Namen, die keine Summenprüfung erkennt.
