# Phased Rules Hardening Plan (Commander Tabletop Simulator)

Execution Rule: Complete one phase at a time. Run existing tests + write new adversarial unit tests for every item in the phase. Commit to GitHub after each green phase before advancing.

- [ ] Phase 1 [Model: Neon]: Codebase Reconnaissance & Gap Analysis
  - Inspect repository structure, state models, layer/modifier pipeline, event bus, stack/priority loop, Commander rules, and UI serialization.
  - Run existing test suite to establish a green baseline.
  - Populate AUDIT_REPORT.md mapping existing code against GEMINI.md Mandates 1-5 (what works, specific bugs/race conditions/mutations, and file-by-file refactoring targets).
  - Map existing and missing test files in CR_TEST_MATRIX.md.
  - Constraint: Do NOT modify engine or UI code in Phase 1.

- [ ] Phase 2 [Model: Neon]: Object Identity, LKI, Commander Zone Rules & Hidden Info Sanitization
  - Enforce CR 400.7 zone-change object ID resets (preserving flicker tracking, stack-to-battlefield cast choices, and CR 903.3 Commander identity).
  - Implement immutable LKI snapshots on zone departure/ceasing-to-exist for LTB/dies triggers and resolving spells.
  - Implement per-player visibility (knownByPlayers), dynamic top-of-library reveal tracking, and getPlayerView(gameState, viewerPlayerId) hidden-zone masking + computed UI visual fields.
  - Verify existing tests pass + add Phase 2 adversarial unit tests in CR_TEST_MATRIX.md.

- [ ] Phase 3 [Model: Carbon]: Dynamic Layer System (1-7d), Timestamps & CR 613.8 Dependencies
  - Refactor/verify getCharacteristics(objectId) to compute live characteristics dynamically through Layers 1a, 1b, 2, 3, 4, 5, 6, 7a, 7b, 7c, 7d without mutating base card objects.
  - Implement strict Timestamp assignment (ETB, static source inheritance, resolution, Aura/Equipment re-attachment) and CR 613.8 Dependency resolution with circular dependency loop fallback.
  - Verify existing tests pass + add Phase 3 adversarial unit tests (Blood Moon + Urborg, Humility + Opalescence, Layer 7a-7d ordering, attachment timestamp refresh).

- [ ] Phase 4 [Model: Neon]: Casting Pipeline (CR 601.2), Golden Priority Loop, SBAs & Replacement Effects
  - Enforce atomic CR 601.2a-i casting steps (modes, X, targets, Commander tax + cost increases/reductions + Trinisphere minimum lock, mana abilities, cast triggers).
  - Harden the Golden Priority Loop (simultaneous SBAs -> Commander graveyard/exile SBA -> APNAP trigger flush -> loop until clean -> priority pass) + multiplayer player elimination cleanup (CR 800.4a).
  - Harden Replacement Effects (single-application guard, self-replacement first CR 616.1a, affected controller choice CR 616.1, Commander hand/library replacement CR 903.9b).
  - Verify existing tests pass + add Phase 4 adversarial unit tests.

- [ ] Phase 5 [Model: Neon]: Simultaneous Triggers (APNAP), Intervening If, Cascading & Reflexive Triggers
  - Harden TriggerManager for 4-player APNAP sequential batching (Active Player orders & locks targets before Non-Active Players).
  - Enforce CR 603.4 intervening if dual validation (on event AND resolution, without premature queue eviction).
  - Enforce cascading triggers (Ward triggering off trigger placement) and CR 603.12 reflexive triggers (When you do).
  - Verify existing tests pass + add Phase 5 adversarial unit tests.
