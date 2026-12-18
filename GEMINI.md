# Commander Tabletop Simulator — Agent Routing Rules

## 1. Architecture Boundaries (Strict)
- \/src/engine\: Pure deterministic MTG rules functions (Rule 117 Priority, Rule 613 Layers 1-7, APNAP, SBAs). Zero DOM/UI imports.
- \/src/data\: Decklist parser (Moxfield/Archidekt/text) and Scryfall card-primitive mapping.
- \/src/ui\: Tabletop UI, context menus, zone drawers. Dispatches actions only; never mutates GameState directly.

## 2. Local-First Routing (RTX 2070 Super + Ollama)
- Offload single-function drafting, boilerplate, unit tests, and log parsing to local Ollama (\qwen2.5-coder:7b\) via MCP tools whenever available.
- Reserve cloud reasoning (Gemini 4 Neon/Argon) for architecture contracts, Layer 1-7 dependency audits, and APNAP/SBA edge-case reviews.

## 3. Source of Truth
- Follow \SPEC_RULES_ENGINE.md\ in the root directory. Ignore files inside \/docs/archive\.
