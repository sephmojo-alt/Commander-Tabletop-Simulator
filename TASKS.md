# Commander Tabletop Simulator — Rules Engine Implementation Tasks

> **Source of Truth:** [SPEC_RULES_ENGINE.md](./SPEC_RULES_ENGINE.md) and [src/engine/types.ts](./src/engine/types.ts)  
> **Agent Routing:** Execute **one ticket at a time** using local Ollama (`qwen2.5-coder:7b`) unless flagged for cloud audit.

---

## Global Execution Rules (Apply to Every Ticket)

1. **Strict Module Boundaries:**
   - `/src/engine/*` MUST contain **pure deterministic TypeScript functions only**. Zero DOM, browser, UI, Firebase, or Node filesystem imports.
   - **Never mutate input `GameState`** or nested arrays/records in place; always return new immutable snapshots.
   - Keep `GameState` 100% **JSON-serializable** (no `Map`, `Set`, functions, or `Date` instances).
2. **Untouched Legacy UI Files:**
   - **DO NOT** modify `index.html`, `app.js`, `tabletop.css`, or `firebase-bridge.js`.
   - **IGNORE** everything under `docs/archive/`.
3. **Single-Ticket Scope:**
   - Only create/edit the exact file(s) listed in the active ticket.
   - A ticket is **DONE** only when `npx tsc --noEmit` passes AND the ticket's Vitest suite passes with 0 failures.

---

## Phase 1: Core State, Zones, & Mana/Turn Structure

### Ticket `P1-01` — TypeScript & Vitest Toolchain Bootstrap ✅ DONE
- **Files to Create:** `package.json`, `tsconfig.json`, `vitest.config.ts`
- **Test File to Create:** `tests/engine/types.test.ts`
- **Depends On:** `src/engine/types.ts`
- **Scope:**
  - Configure strict TypeScript (`"strict": true`, `"noUncheckedIndexedAccess": true`, `"moduleResolution": "bundler"`, `"target": "ES2022"`).
  - Add devDependencies: `typescript`, `vitest`, `tsx`, `@types/node`.
  - Add npm scripts: `"typecheck": "tsc --noEmit"`, `"test": "vitest run"`, `"sim": "tsx tests/sim/runner.ts"`, `"autofix": "tsx tests/sim/autofix.ts"`.
- **Pass/Fail Vitest Acceptance Criteria (`npx vitest run tests/engine/types.test.ts`):**
  - [x] `npx tsc --noEmit` exits with code `0` against `src/engine/types.ts`.
  - [x] Enum values (`Zone`, `TurnPhase`, `TurnStep`, `Layer`, `SbaType`, `ActionType`, `EventType`) are defined and JSON-roundtrip cleanly.
  - [x] Existing legacy UI files remain unmodified (`git status` shows no edits to `index.html`, `app.js`, `tabletop.css`, `firebase-bridge.js`).

---

### Ticket `P1-02` — Deterministic Seeded PRNG & Sequence/Timestamp Allocators ✅ DONE
- **File to Create:** `src/engine/rng.ts`
- **Test File to Create:** `tests/engine/rng.test.ts`
- **Depends On:** `P1-01`, `src/engine/types.ts`
- **Required Exports:**
  - `createRngState(seed: number): RngState`
  - `nextRandom(rng: RngState): { readonly value: number; readonly nextRng: RngState }` (Mulberry32 returning `[0, 1)`)
  - `nextRandomInt(rng: RngState, maxExclusive: number): { readonly value: number; readonly nextRng: RngState }`
  - `shuffleArray<T>(items: readonly T[], rng: RngState): { readonly items: readonly T[]; readonly nextRng: RngState }` (Fisher-Yates, non-mutating)
  - `allocateTimestamp(state: GameState): { readonly timestamp: Timestamp; readonly nextState: GameState }`
  - `allocateObjectId(state: GameState): { readonly id: ObjectId; readonly nextState: GameState }`
  - `allocateEventId(state: GameState): { readonly id: EventId; readonly nextState: GameState }`
  - `allocateStackItemId(state: GameState): { readonly id: StackItemId; readonly nextState: GameState }`
  - `allocateEffectId(state: GameState): { readonly id: EffectId; readonly nextState: GameState }`
  - `allocateTriggerId(state: GameState): { readonly id: TriggerId; readonly nextState: GameState }`
  - `allocateChoiceId(state: GameState): { readonly id: ChoiceId; readonly nextState: GameState }`
- **Pass/Fail Vitest Acceptance Criteria (`npx vitest run tests/engine/rng.test.ts`):**
  - [x] Two runs with identical seed produce the exact same 100-number sequence and identical shuffled deck order.
  - [x] Two different seeds produce different permutations on a 60-card array.
  - [x] `shuffleArray` preserves all elements (no duplicates, no drops) and does not mutate the input array.
  - [x] `allocateTimestamp` and ID allocators increment monotonically and never mutate input `GameState`.

---

### Ticket `P1-03` — Initial GameState Factory & APNAP Turn Order Helpers ✅ DONE
- **File to Create:** `src/engine/state.ts`
- **Test File to Create:** `tests/engine/state.test.ts`
- **Depends On:** `P1-02`, `src/engine/types.ts`
- **Required Exports:**
  - `createDefaultConfig(format: GameFormat): GameConfig`
  - `createEmptyManaPool(): ManaPool`
  - `createCardObject(params: { id: ObjectId; cardInstanceKey: CardInstanceKey; cardDefId: CardDefId; ownerId: PlayerId; zone: Zone; base: CardCharacteristics; backFace?: CardCharacteristics; isCommander?: boolean; isToken?: boolean; isEmblem?: boolean; timestamp: Timestamp }): CardObject`
  - `createInitialGameState(decks: readonly PlayerDeckInput[], seed: number, configOverrides?: Partial<GameConfig>): { readonly state: GameState; readonly events: readonly GameEvent[] }`
  - `getActivePlayer(state: GameState): PlayerState`
  - `getAPNAPOrder(state: GameState): readonly PlayerId[]` (living players starting at `activePlayerIndex`, wrapping around `turnOrder`)
  - `getNextLivingPlayerId(state: GameState, fromPlayerId: PlayerId): PlayerId | null`
- **Implementation Notes:**
  - `COMMANDER_4P`: 40 life, `skipFirstTurnDrawForStartingPlayer: false`.
  - `COMMANDER_2P`: 40 life, `skipFirstTurnDrawForStartingPlayer: true`.
  - `STANDARD_2P`: 20 life, `skipFirstTurnDrawForStartingPlayer: true`.
  - Places commanders in `state.command`, shuffles each library via `shuffleArray`, deals `startingHandSize` (7) cards to each player's hand, emits `GAME_STARTED` and `TURN_STARTED`, initializes Turn 1 at `TurnPhase.Beginning` / `TurnStep.Untap`.
- **Pass/Fail Vitest Acceptance Criteria (`npx vitest run tests/engine/state.test.ts`):**
  - [x] 4-player Commander setup initializes 4 players at 40 life, commanders in `state.command`, 7 cards in each hand, remaining cards in library, and `skipFirstTurnDrawForStartingPlayer === false`.
  - [x] 2-player setup sets `skipFirstTurnDrawForStartingPlayer === true`.
  - [x] `getAPNAPOrder` starts with `activePlayerId`, excludes players with `hasLost === true`, and preserves clockwise turn order.
  - [x] Identical seed produces deep-equal `GameState` (`JSON.stringify` byte-identical).

---

### Ticket `P1-04` — Zone Transitions, Visibility & Rule 400.7 Object Identity ✅ DONE
- **File to Create:** `src/engine/zones.ts`
- **Test File to Create:** `tests/engine/zones.test.ts`
- **Depends On:** `P1-02`, `P1-03`, `src/engine/types.ts`
- **Required Exports:**
  - `ZONE_METADATA: Readonly<Record<Zone, ZoneMetadata>>`
  - `canPlayerSeeObject(state: GameState, objectId: ObjectId, viewerId: PlayerId): boolean`
  - `moveObjectToZone(state: GameState, objectId: ObjectId, destination: Zone, options?: { position?: 'TOP' | 'BOTTOM'; controllerId?: PlayerId; tapped?: boolean; faceDown?: boolean }): { readonly nextState: GameState; readonly newObjectId: ObjectId; readonly events: readonly GameEvent[] }`
  - `drawCards(state: GameState, playerId: PlayerId, count: number): { readonly nextState: GameState; readonly events: readonly GameEvent[] }`
  - `millCards(state: GameState, playerId: PlayerId, count: number): { readonly nextState: GameState; readonly events: readonly GameEvent[] }`
  - `discardCard(state: GameState, playerId: PlayerId, objectId: ObjectId): { readonly nextState: GameState; readonly events: readonly GameEvent[] }`
  - `shuffleLibrary(state: GameState, playerId: PlayerId): { readonly nextState: GameState; readonly events: readonly GameEvent[] }`
- **Implementation Notes:**
  - Per Rule 400.7, moving an object to a new zone creates a **new `ObjectId`**, removes the old `ObjectId` from its prior zone container and `state.objects`, preserves `cardInstanceKey` (for Commander Tax & Commander Damage), resets `damageMarked`, `counters`, `tapped`, `attachedTo`, `attachments`, and assigns a new `globalTimestamp` (Rule 613.7d).
  - Emit `ZONE_CHANGED`, plus `ENTERS_BATTLEFIELD` (when `toZone === Zone.Battlefield`), `LEAVES_BATTLEFIELD` (when `fromZone === Zone.Battlefield`), and `DIED` (when `Battlefield -> Graveyard`).
  - Drawing from an empty library sets `player.hasDrawnFromEmptyLibrary = true` (evaluated later by SBA Rule 704.5b) instead of throwing.
- **Pass/Fail Vitest Acceptance Criteria (`npx vitest run tests/engine/zones.test.ts`):**
  - [x] Moving a card between zones removes old `ObjectId` from source zone and `state.objects`, inserts new `ObjectId` into destination zone, preserves `cardInstanceKey`, and bumps `globalTimestamp`.
  - [x] Moving a creature from Battlefield to Graveyard emits `ZONE_CHANGED`, `LEAVES_BATTLEFIELD`, and `DIED`.
  - [x] `drawCards` from an empty library sets `hasDrawnFromEmptyLibrary = true` without crashing.
  - [x] `shuffleLibrary` uses Fisher-Yates and emits `SHUFFLED`.
  - [x] `canPlayerSeeObject` enforces Library = hidden, Hand = owner-only (unless revealed), Face-down Exile = restricted, Battlefield/Graveyard/Command/Stack = public.

---

### Ticket `P1-05` — Library Search (`EXECUTE_SEARCH`), Scry & Surveil ✅ DONE
- **File to Create:** `src/engine/search.ts`
- **Test File to Create:** `tests/engine/search.test.ts`
- **Depends On:** `P1-04`, `src/engine/types.ts`
- **Required Exports:**
  - `matchesObjectFilter(state: GameState, object: CardObject, filter?: ObjectFilter, contextControllerId?: PlayerId, sourceId?: ObjectId): boolean`
  - `getMatchingLibraryCards(state: GameState, libraryOwnerId: PlayerId, filter?: ObjectFilter): readonly ObjectId[]`
  - `executeSearch(state: GameState, action: Extract<Action, { type: ActionType.ExecuteSearch }>): EngineResult`
  - `resolveScryOrSurveil(state: GameState, action: Extract<Action, { type: ActionType.ResolveScryOrSurveil }>): EngineResult`
- **Implementation Notes:**
  - Follow `SPEC_RULES_ENGINE.md` Section 6 (`EXECUTE_SEARCH`):
    1. Validate `state.pendingChoice?.kind === PendingChoiceKind.SearchLibrary` and `playerId` matches.
    2. Allow **Fail to Find** (`selectedObjectIds: []`) whenever `filter` is defined.
    3. Reject illegal selections that fail `filter` or exceed `maxSelect`.
    4. Emit `CARD_REVEALED` when `revealIfFiltered && filter !== undefined`.
    5. Move selected card(s) to destination zone, clear `pendingChoice`, automatically Fisher-Yates shuffle library, and emit `SEARCH_EXECUTED` + `SHUFFLED`.
- **Pass/Fail Vitest Acceptance Criteria (`npx vitest run tests/engine/search.test.ts`):**
  - [x] Searching for a basic land succeeds when a basic land is selected, reveals it, moves it to destination, and emits `SHUFFLED`.
  - [x] Selecting `[]` (Fail to Find) on a filtered search succeeds and still shuffles the library (`SHUFFLED` emitted).
  - [x] Selecting a non-matching card returns an `EngineError` without mutating state.
  - [x] `resolveScryOrSurveil` places Scry rejects on library bottom and Surveil rejects in graveyard.

---

### Ticket `P1-06` — Mana Pool, Cost Calculation & Payment (Rule 601.2f & 605) ✅ DONE
- **File to Create:** `src/engine/mana.ts`
- **Test File to Create:** `tests/engine/mana.test.ts`
- **Depends On:** `P1-02`, `P1-05`, `src/engine/types.ts`
- **Required Exports:**
  - `parseManaCost(raw: string): ManaCost` (supports `{2}{U}{U}`, `{X}{R}`, `{C}`, `{0}`)
  - `getManaValue(cost: ManaCost | null, xValue?: number): number`
  - `addManaToPool(pool: ManaPool, mana: Partial<Record<ManaType, number>>): ManaPool`
  - `emptyAllManaPools(state: GameState): { readonly nextState: GameState; readonly events: readonly GameEvent[] }`
  - `calculateTotalCost(state: GameState, params: { object: CardObject; casterId: PlayerId; fromZone: Zone; xValue?: number; alternativeCost?: AlternativeCost; additionalCosts?: readonly CostComponent[]; costModifiers?: readonly CostModifier[] }): CalculatedCost`
  - `canPayManaCost(pool: ManaPool, cost: ManaCost): boolean`
  - `payManaCost(pool: ManaPool, cost: ManaCost): ManaPool | null`
  - `activateManaAbility(state: GameState, action: Extract<Action, { type: ActionType.ActivateManaAbility }>): EngineResult`
- **Implementation Notes:**
  - Rule 601.2f exact order: base (or alternative) cost + additional costs + Commander Tax (`+2` generic per prior cast from `Zone.Command`) - cost reductions (generic floor 0), then `MinimumTotal` (Trinisphere-style floor).
  - Mana abilities resolve immediately without using the stack (Rule 605.3), tap source if `TapSource` cost is present, and emit `MANA_ABILITY_ACTIVATED` + `MANA_ADDED`.
- **Pass/Fail Vitest Acceptance Criteria (`npx vitest run tests/engine/mana.test.ts`):**
  - [x] `parseManaCost('{2}{W}{U}')` produces `{ generic: 2, W: 1, U: 1, B: 0, R: 0, G: 0, C: 0, xCount: 0 }`.
  - [x] Casting a commander from `Zone.Command` for the 1st, 2nd, and 3rd time adds `+0`, `+2`, and `+4` generic mana tax respectively.
  - [x] Cost reductions apply before `MinimumTotal` (e.g., 1-mana spell reduced by 1 then Trinisphere minimum 3 => total generic 3).
  - [x] `canPayManaCost` and `payManaCost` pay colored/colorless pips first and spend remaining mana for generic cost deterministically.
  - [x] `activateManaAbility` adds mana and taps a basic land without pushing anything onto `state.stack`.

---

### Ticket `P1-07` — Turn, Phase & Step State Machine (Section 3) ✅ DONE
- **File to Create:** `src/engine/turn.ts`
- **Test File to Create:** `tests/engine/turn.test.ts`
- **Depends On:** `P1-03`, `P1-04`, `P1-06`, `src/engine/types.ts`
- **Required Exports:**
  - `getPhaseForStep(step: TurnStep): TurnPhase`
  - `getNextStep(state: GameState): TurnStep | 'NEXT_TURN'`
  - `hasPriorityWindow(state: GameState, step: TurnStep): boolean`
  - `performTurnBasedActions(state: GameState): { readonly nextState: GameState; readonly events: readonly GameEvent[] }`
  - `advanceStep(state: GameState): { readonly nextState: GameState; readonly events: readonly GameEvent[] }`
  - `advanceTurn(state: GameState): { readonly nextState: GameState; readonly events: readonly GameEvent[] }`
  - `playLand(state: GameState, action: Extract<Action, { type: ActionType.PlayLand }>): EngineResult`
- **Implementation Notes:**
  - Implements the exact 13-step table from `SPEC_RULES_ENGINE.md` Section 3.
  - **Untap:** Phases in/out active player's permanents, untaps controlled permanents, clears `summoningSick` on active player's permanents; **no priority window**.
  - **Draw:** Active player draws 1 card, skipped ONLY on Turn 1 for starting player when `config.skipFirstTurnDrawForStartingPlayer === true`.
  - **FirstStrikeDamage:** Included only when `state.combat?.firstStrikeStepNeeded === true`.
  - **Cleanup:** If active player hand size > `maxHandSize`, sets `PendingChoiceKind.DiscardToHandSize`; simultaneously clears `damageMarked`/`deathtouchDamageMarked` on all permanents and removes `EffectDuration.UntilEndOfTurn` effects; if `cleanupRetryNeeded` is set by an SBA or trigger, grants priority and loops back into another Cleanup step (Rule 514.3a).
  - **Play Land:** Special action legal only during active player's Main 1 / Main 2 with empty stack and `landsPlayedThisTurn < maxLandsPerTurn`.
- **Pass/Fail Vitest Acceptance Criteria (`npx vitest run tests/engine/turn.test.ts`):**
  - [x] Full step sequence cycles from `Untap` through `Cleanup` and advances `turnNumber` and `activePlayerId`.
  - [x] Turn 1 Draw is skipped in 2-player config and executed normally in 4-player Commander config.
  - [x] Untap step untaps active player's permanents, clears summoning sickness, and skips priority straight to Upkeep.
  - [x] Cleanup clears marked damage, expires `UntilEndOfTurn` continuous effects, and creates a `DiscardToHandSize` choice when hand > 7.
  - [x] `playLand` succeeds once in Main 1 with empty stack and returns `LandLimitReached` on a second land drop.

---

## Phase 2: Stack, Priority (APNAP), & Resolution

### Ticket `P2-01` — Target Validation & Hexproof / Shroud / Protection Checks ✅ DONE
- **File to Create:** `src/engine/targeting.ts`
- **Test File to Create:** `tests/engine/targeting.test.ts`
- **Depends On:** `P1-05`, `src/engine/types.ts`
- **Required Exports:**
  - `hasKeyword(object: CardObject, keyword: Keyword): boolean`
  - `isProtectedFrom(target: CardObject, source: CardObject): boolean`
  - `isLegalTarget(state: GameState, target: TargetRef, spec: TargetSpec, sourceId: ObjectId, controllerId: PlayerId): boolean`
  - `getLegalTargets(state: GameState, spec: TargetSpec, sourceId: ObjectId, controllerId: PlayerId): readonly TargetRef[]`
  - `validateTargetSelection(state: GameState, targets: readonly TargetRef[], specs: readonly TargetSpec[], sourceId: ObjectId, controllerId: PlayerId): EngineError | null`
  - `validateTargetDivisions(targets: readonly TargetRef[], divisions?: readonly TargetDivision[]): EngineError | null`
  - `hasAnyLegalTarget(state: GameState, item: StackItem): boolean`
- **Pass/Fail Vitest Acceptance Criteria (`npx vitest run tests/engine/targeting.test.ts`):**
  - [x] Hexproof blocks opponent targeting but allows controller targeting.
  - [x] Shroud blocks both controller and opponent targeting.
  - [x] Protection from Red blocks targeting by a Red source.
  - [x] Division validation rejects any target allocated `< 1` or sum != `totalAmount` (Rule 601.2d).

---

### Ticket `P2-02` — Casting Spells & Activating Abilities (Rule 601 & 602) ✅ DONE
- **File to Create:** `src/engine/casting.ts`
- **Test File to Create:** `tests/engine/casting.test.ts`
- **Depends On:** `P1-04`, `P1-06`, `P2-01`, `src/engine/types.ts`
- **Required Exports:**
  - `canCastSpell(state: GameState, playerId: PlayerId, objectId: ObjectId, fromZone: Zone): EngineError | null`
  - `castSpell(state: GameState, action: Extract<Action, { type: ActionType.CastSpell }>): EngineResult`
  - `canActivateAbility(state: GameState, playerId: PlayerId, sourceId: ObjectId, abilityId: AbilityId): EngineError | null`
  - `activateAbility(state: GameState, action: Extract<Action, { type: ActionType.ActivateAbility }>): EngineResult`
- **Implementation Notes:**
  - Follows Rule 601 steps 1–9 from `SPEC_RULES_ENGINE.md` Section 5: announce & move to Stack -> choose modes & X -> validate targets -> validate divisions -> calculate total cost (including Commander Tax if cast from `Zone.Command`) -> pay mana & non-mana costs -> emit `SPELL_CAST` & `STACK_ITEM_PUSHED` -> retain priority for casting player (unless `autoPassPriority`).
  - Enforces sorcery speed (active player, Main 1/2, empty stack) vs. instant speed (Instants or `Keyword.Flash`).
  - Increments `player.commanderCastsFromCommandZone[cardInstanceKey]` when casting a commander from `Zone.Command`.
- **Pass/Fail Vitest Acceptance Criteria (`npx vitest run tests/engine/casting.test.ts`):**
  - [x] Sorcery cannot be cast during opponent's turn or while stack is non-empty; Instant and Flash creature can.
  - [x] Casting a spell moves it to `Zone.Stack`, deducts mana, pushes a `StackItem`, emits `SPELL_CAST`, and keeps `priorityPlayerId === casterId`.
  - [x] Casting a commander from `Zone.Command` increments `commanderCastsFromCommandZone` and applies `+2` Commander Tax on the second cast.
  - [x] Insufficient mana or illegal target returns an error and leaves input `GameState` unchanged.

---

### Ticket `P2-03` — Stack LIFO Operations & Primitive Effect Resolution (Rule 608) ✅ DONE
- **File to Create:** `src/engine/stack.ts`
- **Test File to Create:** `tests/engine/stack.test.ts`
- **Depends On:** `P1-04`, `P1-05`, `P1-06`, `P2-01`, `src/engine/types.ts`
- **Required Exports:**
  - `pushStackItem(state: GameState, item: StackItem): { readonly nextState: GameState; readonly events: readonly GameEvent[] }`
  - `counterStackItem(state: GameState, stackItemId: StackItemId): { readonly nextState: GameState; readonly events: readonly GameEvent[] }`
  - `copyStackItem(state: GameState, stackItemId: StackItemId, newControllerId: PlayerId, newTargets?: readonly TargetRef[]): { readonly nextState: GameState; readonly events: readonly GameEvent[] }`
  - `executeEffectPrimitive(state: GameState, effect: EffectPrimitive, context: { sourceId: ObjectId; controllerId: PlayerId; ownerId: PlayerId; targets: readonly TargetRef[]; xValue: number; divisions?: readonly TargetDivision[] }): { readonly nextState: GameState; readonly events: readonly GameEvent[] }`
  - `resolveTopOfStack(state: GameState): { readonly nextState: GameState; readonly events: readonly GameEvent[] }`
- **Implementation Notes:**
  - LIFO: `stack[stack.length - 1]` resolves first.
  - Rule 608.2b: If the item had targets and **all** targets are now illegal, fizzle it (`STACK_ITEM_FIZZLED`, spell card goes to owner's graveyard, no effects execute). If *some* targets remain legal, resolve skipping illegal targets.
  - Permanent spells resolve onto `Zone.Battlefield`; non-permanent spells (Instants/Sorceries) move to owner's `Zone.Graveyard`; copies cease to exist upon resolution/countering.
- **Pass/Fail Vitest Acceptance Criteria (`npx vitest run tests/engine/stack.test.ts`):**
  - [x] Two spells pushed in order A then B resolve B first, then A (LIFO).
  - [x] Spell whose sole target left the battlefield fizzles (`STACK_ITEM_FIZZLED`) without dealing damage or drawing cards.
  - [x] `counterStackItem` removes item from stack, moves spell card to graveyard, and emits `STACK_ITEM_COUNTERED`.
  - [x] Resolving a creature spell places it on `state.battlefield` with `summoningSick: true` (unless Haste) and `enteredBattlefieldTurn: state.turnNumber`.
  - [x] Resolving `DealDamage`, `GainLife`, `LoseLife`, `Draw`, `Destroy`, `Exile`, `CreateToken`, and `AddCounter` primitives updates state deterministically.

---

### Ticket `P2-04` — Core Priority Loop, APNAP Passing & Master Action Dispatcher (Rule 117) ✅ DONE
- **File to Create:** `src/engine/priority.ts`
- **Test File to Create:** `tests/engine/priority.test.ts`
- **Depends On:** `P1-07`, `P2-02`, `P2-03`, `src/engine/types.ts` (uses pluggable/injected or imported hooks for Phase 3 SBAs & Phase 4 triggers/combat/replacements so Phase 2 tests run cleanly before Phase 3/4 exist)
- **Required Exports:**
  - `interface PriorityLoopHooks { readonly runSbaLoop?: (state: GameState) => { readonly nextState: GameState; readonly sbasApplied: number; readonly events: readonly GameEvent[] }; readonly flushTriggers?: (state: GameState) => { readonly nextState: GameState; readonly triggersAdded: number; readonly events: readonly GameEvent[] }; readonly evaluateLayers?: (state: GameState) => GameState; readonly resolveCombatAction?: (state: GameState, action: Action) => EngineResult; readonly resolveReplacementAction?: (state: GameState, action: Action) => EngineResult; readonly resolveTriggerOrderAction?: (state: GameState, action: Action) => EngineResult; }`
  - `runPriorityLoop(state: GameState, grantToPlayerId: PlayerId, hooks?: PriorityLoopHooks): { readonly nextState: GameState; readonly events: readonly GameEvent[] }`
  - `passPriority(state: GameState, playerId: PlayerId, hooks?: PriorityLoopHooks): EngineResult`
  - `applySandboxOverride(state: GameState, action: Extract<Action, { type: ActionType.SandboxOverride }>): EngineResult`
  - `dispatchAction(state: GameState, action: Action, hooks?: PriorityLoopHooks): EngineResult`
- **Implementation Notes:**
  - Implements exact 4-step loop from `SPEC_RULES_ENGINE.md` Section 2:
    1. Re-evaluate layers & run SBA loop until quiescent (or `pendingChoice` / `gameOver`).
    2. Flush pending triggers in APNAP order; if any triggers were added, loop back to Step 1.
    3. Grant priority to `grantToPlayerId` (clearing `passedPriorityPlayerIds` when stack changes or step starts).
    4. When all living players pass in succession: if `stack.length > 0`, resolve top item and return to Step 1 granting priority to `activePlayerId`; if `stack.length === 0`, advance step/turn.
  - Enforces `config.maxActionsPerStep` watchdog returning `EngineErrorCode.InfiniteLoopDetected`.
  - Supports `SANDBOX_OVERRIDE` only when `config.sandboxModeEnabled === true`, logging `SANDBOX_OVERRIDE_APPLIED`.
- **Pass/Fail Vitest Acceptance Criteria (`npx vitest run tests/engine/priority.test.ts`):**
  - [x] Passing priority cycles through all living players in APNAP order.
  - [x] When all players pass with non-empty stack, only the TOP stack item resolves and active player regains priority.
  - [x] When all players pass with empty stack, game advances to next step.
  - [x] When mock `runSbaLoop` or `flushTriggers` reports activity, `runPriorityLoop` repeats Step 1 before granting priority.
  - [x] `SANDBOX_OVERRIDE` fails with `SandboxDisabled` when disabled, and succeeds + emits `SANDBOX_OVERRIDE_APPLIED` when enabled.

---

### Ticket `P2-05` — Legal Action Enumerator (`getLegalActions`) ✅ DONE
- **File to Create:** `src/engine/legalActions.ts`
- **Test File to Create:** `tests/engine/legalActions.test.ts`
- **Depends On:** `P1-05`, `P1-06`, `P1-07`, `P2-01`, `P2-02`, `src/engine/types.ts`
- **Required Exports:**
  - `getLegalActions(state: GameState, playerId: PlayerId): readonly LegalAction[]`
- **Implementation Notes:**
  - Deterministic ordering (never relies on unordered iteration).
  - If `state.gameOver`, returns `[]`.
  - If `state.pendingChoice` exists: returns `[]` for other players, and valid choice actions (`OrderTriggers`, `ChooseReplacement`, `DiscardCards`, `ExecuteSearch`, `OrderBlockers`, `AssignCombatDamage`, `ResolveScryOrSurveil`, `ChooseLegendToKeep`) for `pendingChoice.playerId`.
  - If in `DeclareAttackers` (before attackers declared) and `playerId === activePlayerId`: returns legal `DeclareAttackers` options (always including empty attack `declarations: []`).
  - If in `DeclareBlockers` and `playerId` is next in `defendersPendingBlockDeclaration`: returns legal `DeclareBlockers` options (always including empty block `declarations: []`).
  - If `state.priorityPlayerId === playerId`: always includes `PassPriority`, plus all legal `PlayLand`, `ActivateManaAbility`, `CastSpell` (from Hand, Command Zone, and playable Exile), and `ActivateAbility` actions with legal targets.
- **Pass/Fail Vitest Acceptance Criteria (`npx vitest run tests/engine/legalActions.test.ts`):**
  - [x] Returns `[]` when `state.gameOver === true` or when `playerId` has neither priority nor a pending choice.
  - [x] Every action returned by `getLegalActions(state, playerId)` succeeds with `errors.length === 0` when passed to `dispatchAction`.
  - [x] Includes `PlayLand` only during active player's Main phase with empty stack and land drops remaining.
  - [x] Includes `PassPriority` whenever `state.priorityPlayerId === playerId` and no `pendingChoice` is blocking.

---

## Phase 3: State-Based Actions (SBAs) & Layer 1–7 Continuous Effects

### Ticket `P3-01` — Continuous Effect Dependency Graph & Topological Sorter (Rule 613.7–613.8)
- **File to Create:** `src/engine/dependencies.ts`
- **Test File to Create:** `tests/engine/dependencies.test.ts`
- **Depends On:** `P1-05`, `src/engine/types.ts`
- **Required Exports:**
  - `doesEffectDependOn(state: GameState, effectA: ContinuousEffect, effectB: ContinuousEffect, applyPreview: (state: GameState, effect: ContinuousEffect) => GameState): boolean`
  - `sortEffectsInLayer(state: GameState, effects: readonly ContinuousEffect[], applyPreview: (state: GameState, effect: ContinuousEffect) => GameState): readonly ContinuousEffect[]`
- **Implementation Notes:**
  - Implements Rule 613.8a–c: Effect A depends on Effect B in the same layer/sublayer if applying B changes (1) the existence of A, (2) the set of objects A applies to, or (3) what A does to any object.
  - Sorts by ascending `timestamp` by default; holds dependent effect A until after B applies; re-evaluates dependencies among remaining effects after **each** applied effect (Rule 613.8c); breaks dependency cycles strictly by `timestamp`.
  - **Cloud Audit Recommended:** Diff review by Gemini 4 Neon/Argon after local implementation.
- **Pass/Fail Vitest Acceptance Criteria (`npx vitest run tests/engine/dependencies.test.ts`):**
  - [ ] Independent effects in the same layer sort strictly by ascending `timestamp`.
  - [ ] *Blood Moon* + *Urborg, Tomb of Yawgmoth* test: regardless of timestamp order, *Urborg* depends on *Blood Moon* (since *Blood Moon* removes *Urborg*'s ability if nonbasic), so *Blood Moon* applies first.
  - [ ] Mutual dependency cycle (A depends on B and B depends on A) falls back deterministically to timestamp order without infinite recursion.

---

### Ticket `P3-02` — Continuous Effects Layers 1–5 (Copy, Control, Text, Type, Color)
- **File to Create:** `src/engine/layers1to5.ts`
- **Test File to Create:** `tests/engine/layers1to5.test.ts`
- **Depends On:** `P1-05`, `P3-01`, `src/engine/types.ts`
- **Required Exports:**
  - `applyLayer1aCopy(state: GameState, effects: readonly ContinuousEffect[]): GameState`
  - `applyLayer1bFaceDown(state: GameState, effects: readonly ContinuousEffect[]): GameState`
  - `applyLayer2Control(state: GameState, effects: readonly ContinuousEffect[]): GameState`
  - `applyLayer3Text(state: GameState, effects: readonly ContinuousEffect[]): GameState`
  - `applyLayer4Type(state: GameState, effects: readonly ContinuousEffect[]): GameState`
  - `applyLayer5Color(state: GameState, effects: readonly ContinuousEffect[]): GameState`
- **Implementation Notes:**
  - Always begins from `object.base` (or `object.backFace` when `isTransformed === true`) — never compounds on prior computed results.
  - Records `copiable` snapshot right after Layer 1b and appends `LayerApplicationRecord` entries for UI Layer Breakdown inspection.
  - Layer 4 supports `isBasicLandTypeOverride: true` (Rule 305.7: *Blood Moon* sets nonbasic land subtype to `Mountain`, removes other land subtypes, and strips printed land abilities except `{T}: Add {R}`).
- **Pass/Fail Vitest Acceptance Criteria (`npx vitest run tests/engine/layers1to5.test.ts`):**
  - [ ] Layer 1a Clone copies target's copiable values; Layer 1b face-down turns permanent into a colorless 2/2 nameless creature with no abilities.
  - [ ] Layer 2 Control change updates `computed.controllerId` using timestamp order (later control effect wins).
  - [ ] Layer 4 *Blood Moon* turns nonbasic lands into Mountains while leaving basic lands untouched.
  - [ ] Layer 5 color-changing effect overrides/adds colors without mutating `object.base.colors`.

---

### Ticket `P3-03` — Continuous Effects Layers 6–7 & Master Layer Evaluator (Rule 613)
- **File to Create:** `src/engine/layers.ts`
- **Test File to Create:** `tests/engine/layers.test.ts`
- **Depends On:** `P3-01`, `P3-02`, `src/engine/types.ts`
- **Required Exports:**
  - `gatherActiveContinuousEffects(state: GameState): readonly ContinuousEffect[]` (merges `state.continuousEffects` + static abilities of permanents on battlefield)
  - `applyLayer6Abilities(state: GameState, effects: readonly ContinuousEffect[]): GameState`
  - `applyLayer7PT(state: GameState, effects: readonly ContinuousEffect[]): GameState` (`7a` CDA -> `7b` set P/T -> `7c` modify P/T + `+1/+1` & `-1/-1` counters -> `7d` switch P/T)
  - `evaluateAllCharacteristics(state: GameState): GameState`
  - `evaluateObjectCharacteristics(state: GameState, objectId: ObjectId): ComputedCharacteristics | null`
  - `expireContinuousEffects(state: GameState, duration: EffectDuration): { readonly nextState: GameState; readonly events: readonly GameEvent[] }`
- **Implementation Notes:**
  - Rule 613.6: If Layer 6 (`removeAllAbilities: true`, e.g., *Humility* or *Dress Down*) removes an object's ability, any Layer 7 effect generated by that removed ability (`sourceAbilityId`) MUST NOT apply.
  - Rule 613.4c: `+1/+1` and `-1/-1` counters are applied in sublayer `7c`, strictly after `7b` P/T-setting effects and before `7d` P/T-switching effects.
- **Pass/Fail Vitest Acceptance Criteria (`npx vitest run tests/engine/layers.test.ts`):**
  - [ ] Creature with `7b` "becomes 1/1" and two `+1/+1` counters computes as `3/3` (counters apply in `7c`).
  - [ ] Creature with `2/5` base, `+1/+0` (`7c`), and P/T switch (`7d`) computes as `5/3`.
  - [ ] *Humility* (`Layer 6` remove all abilities + `Layer 7b` set 1/1) applied to a creature with a static `+2/+2` ability strips the ability in Layer 6 so it does NOT apply in Layer 7c.
  - [ ] Calling `evaluateAllCharacteristics` twice in a row is strictly idempotent (never double-applies buffs or counters).

---

### Ticket `P3-04` — State-Based Actions Evaluator (Rule 704 & Commander 903.9–903.10)
- **File to Create:** `src/engine/sba.ts`
- **Test File to Create:** `tests/engine/sba.test.ts`
- **Depends On:** `P1-04`, `P3-03`, `src/engine/types.ts`
- **Required Exports:**
  - `detectPendingSBAs(state: GameState): readonly SbaApplication[]`
  - `applySBAsOnce(state: GameState): { readonly nextState: GameState; readonly applied: readonly SbaApplication[]; readonly events: readonly GameEvent[] }`
  - `applySBAsLoop(state: GameState): { readonly nextState: GameState; readonly sbasApplied: number; readonly events: readonly GameEvent[] }`
- **Implementation Notes:**
  - Re-evaluates Layers 1–7 before each SBA check pass.
  - Simultaneously checks & applies all SBAs per `SPEC_RULES_ENGINE.md` Section 2:
    1. Player life `<= 0` (704.5a)
    2. Player `hasDrawnFromEmptyLibrary` (704.5b)
    3. Player poison `>= config.poisonLossThreshold` (704.5c)
    4. Player took `>= config.commanderDamageThreshold` (21) combat damage from a single commander `CardInstanceKey` (704.6c / 903.10a)
    5. Tokens outside `Battlefield` / copies outside `Stack` or `Battlefield` cease to exist (704.5d–e)
    6. Creature toughness `<= 0` -> Graveyard (ignores Indestructible, 704.5f)
    7. Creature with `damageMarked >= effective.toughness` (if toughness > 0) or `deathtouchDamageMarked` -> Destroy (respects Indestructible, 704.5g–h)
    8. Planeswalker with 0 loyalty counters -> Graveyard (704.5i)
    9. Legend Rule: controller controls 2+ Legendary permanents with identical name -> creates `ChooseLegendToKeep` choice (or auto-resolves via choice action, 704.5j)
    10. Illegal/unattached Aura -> Graveyard (704.5m); illegal Equipment/Fortification -> unattach (704.5n)
    11. `+1/+1` and `-1/-1` counter mutual annihilation (704.5q)
    12. Saga with Lore counters `>= sagaFinalChapter` and no chapter ability on stack -> Sacrifice (704.5s)
  - Sets `state.gameOver = true` and `winnerId` (or `isDraw = true`) when `<= 1` living players remain.
  - Repeats until quiescent (capped at `config.maxSbaIterations`). Sets `cleanupRetryNeeded = true` if any SBA occurred during `TurnStep.Cleanup`.
- **Pass/Fail Vitest Acceptance Criteria (`npx vitest run tests/engine/sba.test.ts`):**
  - [ ] Creature with 0 toughness dies even if it has `Keyword.Indestructible`; creature with lethal damage survives if Indestructible.
  - [ ] Creature with 1 deathtouch damage dies regardless of toughness (unless Indestructible).
  - [ ] Player reaching 21 combat damage from a single commander loses the game (`SbaType.CommanderCombatDamage`); 15 from Commander A + 15 from Commander B does NOT cause loss.
  - [ ] `+1/+1` (3) and `-1/-1` (2) counters annihilate to `+1/+1` (1) and `-1/-1` (0).
  - [ ] Two same-name Legendary permanents controlled by one player trigger `SbaType.LegendRule`.
  - [ ] Simultaneous SBA chain (e.g., anthem creature dies to lethal damage -> another creature drops to 0 toughness) resolves cleanly across two SBA loop iterations.

---

## Phase 4: Triggers, Replacement Effects, & Combat

### Ticket `P4-01` — Replacement Effects Engine & Commander Zone-Change Choice (Rule 614 & 903.9)
- **File to Create:** `src/engine/replacement.ts`
- **Test File to Create:** `tests/engine/replacement.test.ts`
- **Depends On:** `P1-04`, `P1-05`, `src/engine/types.ts`
- **Required Exports:**
  - `findApplicableReplacements(state: GameState, event: { type: EventType; objectId?: ObjectId; fromZone?: Zone; toZone?: Zone; amount?: number }, alreadyAppliedIds: readonly EffectId[]): readonly ReplacementEffect[]`
  - `applyReplacementEffects(state: GameState, event: { type: EventType; objectId?: ObjectId; playerId?: PlayerId; fromZone?: Zone; toZone?: Zone; amount?: number }, alreadyAppliedIds?: readonly EffectId[]): { readonly nextState: GameState; readonly modifiedEvent: { type: EventType; objectId?: ObjectId; playerId?: PlayerId; fromZone?: Zone; toZone?: Zone; amount?: number; skipped?: boolean }; readonly awaitingChoice: boolean; readonly events: readonly GameEvent[] }`
  - `resolveReplacementChoice(state: GameState, action: Extract<Action, { type: ActionType.ChooseReplacement }>): EngineResult`
- **Implementation Notes:**
  - Rule 614.5: Track `alreadyAppliedIds` so a replacement effect can never apply twice to the same event (prevents infinite loops).
  - Rule 614.15: Apply `SelfReplacement` effects before other replacement effects.
  - Rule 616.1: When 2+ non-self replacement effects apply, prompt the affected object's controller (or affected player) via `PendingChoiceKind.ChooseReplacement`.
  - Rule 903.9a–b: Built-in optional Commander zone-change replacement/SBA choice allowing the owner to redirect their Commander moving to Graveyard, Exile, Hand, or Library into `Zone.Command`.
  - **Cloud Audit Recommended:** Diff review by Gemini 4 Neon/Argon for 614.5/616.1 edge cases.
- **Pass/Fail Vitest Acceptance Criteria (`npx vitest run tests/engine/replacement.test.ts`):**
  - [ ] Commander moving to Graveyard/Exile prompts owner with optional `RedirectToCommandZone`; accepting moves it to `Zone.Command`, declining leaves it in Graveyard/Exile.
  - [ ] Two competing replacement effects (e.g., *Rest in Peace* exile vs. Commander Command Zone) emit `PendingChoiceKind.ChooseReplacement` for the affected object's controller.
  - [ ] A replacement effect never applies more than once to the same event (`alreadyAppliedIds` guard).
  - [ ] `EnterTapped` and `MultiplyCounters` replacement effects modify ETB/counter events accurately.

---

### Ticket `P4-02` — Triggered Abilities Queue & APNAP Stack Placement (Rule 603 & 101.4)
- **File to Create:** `src/engine/triggers.ts`
- **Test File to Create:** `tests/engine/triggers.test.ts`
- **Depends On:** `P1-03`, `P2-01`, `P2-03`, `P3-03`, `src/engine/types.ts`
- **Required Exports:**
  - `checkInterveningIf(state: GameState, condition: InterveningIfCondition, controllerId: PlayerId, sourceId: ObjectId): boolean`
  - `collectTriggersForEvents(state: GameState, events: readonly GameEvent[]): { readonly nextState: GameState; readonly events: readonly GameEvent[] }`
  - `flushTriggersToStack(state: GameState): { readonly nextState: GameState; readonly triggersAdded: number; readonly events: readonly GameEvent[] }`
  - `resolveTriggerOrderChoice(state: GameState, action: Extract<Action, { type: ActionType.OrderTriggers }>): EngineResult`
  - `auditMissedTriggers(state: GameState, events: readonly GameEvent[]): readonly GameEvent[]` (emits `EventType.MissedTrigger` if a mandatory trigger condition matched an event and was never queued)
- **Implementation Notes:**
  - Untap-step triggers are queued with `delayedUntilUpkeep: true` and flushed during Upkeep (Rule 502.4).
  - `flushTriggersToStack` processes players in **APNAP order** (`getAPNAPOrder`):
    - If a player has 1 trigger with no target/mode choices, push it automatically.
    - If a player has 2+ triggers (or target/mode choices), suspend with `PendingChoiceKind.OrderTriggers` so that player picks their relative stack order and targets.
    - Because Stack is LIFO, AP's triggers are pushed first (bottom) and the last NAP's triggers are pushed last (top -> resolve first).
  - Sets `cleanupRetryNeeded = true` if any trigger is queued during `TurnStep.Cleanup`.
- **Pass/Fail Vitest Acceptance Criteria (`npx vitest run tests/engine/triggers.test.ts`):**
  - [ ] Simultaneous ETB triggers controlled by Active Player and Non-Active Player are placed on the stack with AP on bottom and NAP on top (NAP resolves first).
  - [ ] Player with 2 simultaneous triggers receives `PendingChoiceKind.OrderTriggers`; submitting `OrderTriggers` pushes them in exact chosen order.
  - [ ] Trigger with `interveningIf` does not trigger if false when event happens, and does nothing on resolution if false when resolving (Rule 603.4).
  - [ ] Triggers fired during Untap are held until Upkeep, then pushed onto the stack.

---

### Ticket `P4-03` — Combat Phase: Attackers, Blockers, First Strike & Simultaneous Damage (Rule 506–511)
- **File to Create:** `src/engine/combat.ts`
- **Test File to Create:** `tests/engine/combat.test.ts`
- **Depends On:** `P1-04`, `P2-01`, `P3-03`, `src/engine/types.ts`
- **Required Exports:**
  - `canCreatureAttack(state: GameState, creatureId: ObjectId, defender: CombatDefender): EngineError | null`
  - `canCreatureBlock(state: GameState, blockerId: ObjectId, attackerId: ObjectId): EngineError | null`
  - `declareAttackers(state: GameState, action: Extract<Action, { type: ActionType.DeclareAttackers }>): EngineResult`
  - `declareBlockers(state: GameState, action: Extract<Action, { type: ActionType.DeclareBlockers }>): EngineResult`
  - `orderBlockers(state: GameState, action: Extract<Action, { type: ActionType.OrderBlockers }>): EngineResult`
  - `assignCombatDamage(state: GameState, action: Extract<Action, { type: ActionType.AssignCombatDamage }>): EngineResult`
  - `resolveCombatDamageStep(state: GameState, isFirstStrike: boolean): { readonly nextState: GameState; readonly events: readonly GameEvent[] }`
  - `endCombat(state: GameState): { readonly nextState: GameState; readonly events: readonly GameEvent[] }`
- **Implementation Notes:**
  - Attack legality: controlled by AP, Creature type, untapped, not `Defender`, not `summoningSick` (unless `Haste`). Taps attackers unless `Vigilance`. Sets `firstStrikeStepNeeded = true` if any combatant has `FirstStrike` or `DoubleStrike`.
  - Block legality: controlled by attacked defender (multiplayer defenders declare in APNAP order), Creature type, untapped, `Flying` only blocked by `Flying`/`Reach`, `Menace` requires 0 or >= 2 blockers.
  - Multi-blocked attackers require `OrderBlockers` choice by AP (Rule 509.2).
  - Combat damage deals simultaneously: updates `damageMarked`, `deathtouchDamageMarked`, player `life`, `Lifelink` life gain, `Trample` excess damage to defender, and increments `commanderDamageReceived[attacker.cardInstanceKey]` whenever an attacking Commander deals combat damage to a player.
- **Pass/Fail Vitest Acceptance Criteria (`npx vitest run tests/engine/combat.test.ts`):**
  - [ ] Summoning-sick creature without Haste cannot attack; creature with Haste can; Vigilance attacker remains untapped.
  - [ ] Flying creature cannot be blocked by ground creature without Reach; Menace creature blocked by only 1 creature is rejected.
  - [ ] First Strike attacker kills non-First-Strike blocker in `FirstStrikeDamage` sub-step before regular `CombatDamage` occurs (via SBA check between sub-steps).
  - [ ] Double Strike creature deals combat damage in both `FirstStrikeDamage` and `CombatDamage`.
  - [ ] Commander dealing combat damage to a player increments `player.commanderDamageReceived[cardInstanceKey]` and emits `COMMANDER_DAMAGE_DEALT`.
  - [ ] Trample + Deathtouch assigns 1 lethal damage to blocker and tramples the remainder to defending player; Lifelink gains controller equal life.

---

### Ticket `P4-04` — Engine Barrel Export & Wired End-to-End Integration Suite
- **File to Create:** `src/engine/index.ts`
- **Test File to Create:** `tests/engine/integration.test.ts`
- **Depends On:** All Phase 1–4 tickets (`P1-01`..`P4-03`)
- **Required Exports:**
  - Re-exports all types from `./types.ts`.
  - Exports default wired `dispatchAction(state: GameState, action: Action): EngineResult` (wiring `applySBAsLoop`, `flushTriggersToStack`, `evaluateAllCharacteristics`, `combat`, `replacement`, and `triggers` into `priority.ts` automatically).
  - Exports `createInitialGameState`, `createDefaultConfig`, `getLegalActions`, `evaluateAllCharacteristics`, `detectPendingSBAs`.
- **Pass/Fail Vitest Acceptance Criteria (`npx vitest run tests/engine/integration.test.ts`):**
  - [ ] End-to-end 2-player game: land drop -> mana tap -> cast creature -> pass turn -> attack & block -> lethal damage SBA -> creature dies -> ETB/death triggers resolve in APNAP order.
  - [ ] End-to-end 4-player Commander game: Commander cast from Command Zone -> dies -> owner chooses Command Zone -> recast with `+2` Commander Tax -> deals 21 combat damage -> target player loses via SBA.
  - [ ] End-to-end Layer 6/7 + Cleanup test: temporary pump spell expires at Cleanup; SBA triggered in Cleanup spawns a second Cleanup step.
  - [ ] Entire unit test suite (`npx vitest run tests/engine`) passes with 0 failures and `npx tsc --noEmit` exits `0`.

---

## Phase 5: Automated QA & Self-Healing Harness

### Ticket `P5-01` — Headless Bot Policies (`HeuristicBot` + `RandomFuzzBot`) ✅ DONE
- **File to Create:** `tests/sim/botPolicies.ts`
- **Test File to Create:** `tests/sim/botPolicies.test.ts`
- **Depends On:** `P4-04`
- **Required Exports:**
  - `interface BotPolicy { readonly name: string; chooseAction(state: GameState, playerId: PlayerId, rng: RngState): { readonly action: Action | null; readonly nextRng: RngState }; }`
  - `createRandomFuzzBot(): BotPolicy`
  - `createHeuristicBot(): BotPolicy`
- **Implementation Notes:**
  - Both bots MUST strictly consume `getLegalActions(state, playerId)` and NEVER construct synthetic/illegal actions.
  - `RandomFuzzBot`: selects uniformly at random from legal actions using deterministic `nextRandomInt`.
  - `HeuristicBot`: deterministic priority scoring:
    1. Resolve any `CHOICE` action immediately (preferring Commander to Command Zone, keeping highest-value Legend, discarding highest mana-value / excess lands).
    2. Play lands (`LAND`) during Main phase.
    3. Tap mana abilities (`MANA`) when a castable spell/ability becomes affordable.
    4. Cast spells (`SPELL`) prioritizing highest mana-value playable permanent/threat.
    5. Combat (`COMBAT`): attack with profitable/unblocked creatures; block lethal/favorable attackers.
    6. Otherwise `PassPriority` (`PRIORITY`).
- **Pass/Fail Vitest Acceptance Criteria (`npx vitest run tests/sim/botPolicies.test.ts`):**
  - [x] Both `RandomFuzzBot` and `HeuristicBot` always return an action strictly contained in `getLegalActions(state, playerId)` (or `null` iff `getLegalActions` is empty).
  - [x] Given identical `GameState` and `RngState`, both bots return the exact same action across repeated runs.
  - [x] `HeuristicBot` chooses `PlayLand` over `PassPriority` in Main 1 when holding a land.

---

### Ticket `P5-02` — Simulation Invariants & Watchdogs ✅ DONE
- **File to Create:** `tests/sim/invariants.ts`
- **Test File to Create:** `tests/sim/invariants.test.ts`
- **Depends On:** `P4-04`
- **Required Exports:**
  - `interface InvariantViolation { readonly code: 'ZONE_UNIQUENESS' | 'SBA_UNRESOLVED' | 'NAN_VALUE' | 'INFINITE_LOOP' | 'MISSED_TRIGGER'; readonly message: string; readonly details: Readonly<Record<string, unknown>>; }`
  - `assertZoneUniqueness(state: GameState): readonly InvariantViolation[]`
  - `assertSbaQuiescence(state: GameState): readonly InvariantViolation[]`
  - `assertNoNaNValues(state: GameState): readonly InvariantViolation[]`
  - `assertNoInfiniteLoop(state: GameState, history: { readonly stepActionCount: number; readonly repeatedStateHashes: Readonly<Record<string, number>>; readonly maxRepeatedStates: number; readonly maxStepActions: number }): readonly InvariantViolation[]`
  - `assertNoMissedTriggers(events: readonly GameEvent[]): readonly InvariantViolation[]`
  - `assertAllInvariants(state: GameState, recentEvents: readonly GameEvent[], loopContext: { readonly stepActionCount: number; readonly repeatedStateHashes: Readonly<Record<string, number>>; readonly maxRepeatedStates?: number; readonly maxStepActions?: number }): readonly InvariantViolation[]`
- **Implementation Notes:**
  - **Zone-Uniqueness:** Every `ObjectId` in `state.objects` MUST appear in **exactly one** zone container (`player.library`, `player.hand`, `player.graveyard`, `state.battlefield`, `state.exile`, `state.command`, or as a spell `sourceId` in `state.stack`), with zero dangling IDs and exact match to `object.zone`.
  - **SBA Quiescence:** Whenever `state.priorityPlayerId !== null && state.pendingChoice === null && !state.gameOver`, `detectPendingSBAs(state)` MUST be empty.
  - **NaN / Infinity Check:** Recursively verifies no `NaN`, `Infinity`, or `-Infinity` exists in life, poison, commander damage, mana pools, counters, damageMarked, effective P/T, or timestamps.
  - **Infinite-Loop Watchdog:** Flags violations if `stepActionCount > maxStepActions` or identical normalized state hash repeats `> maxRepeatedStates`.
  - **Missed Trigger Check:** Flags any `EventType.MissedTrigger` event in `recentEvents`.
- **Pass/Fail Vitest Acceptance Criteria (`npx vitest run tests/sim/invariants.test.ts`):**
  - [x] Clean initial game state returns `[]` from `assertAllInvariants`.
  - [x] Deliberately duplicating an `ObjectId` across Hand and Battlefield triggers `ZONE_UNIQUENESS`.
  - [x] Deliberately leaving a 0-toughness creature on Battlefield while a player holds priority triggers `SBA_UNRESOLVED`.
  - [x] Deliberately injecting `NaN` into player life or mana pool triggers `NAN_VALUE`.
  - [x] Repeating the same state hash past threshold triggers `INFINITE_LOOP`.
  - [x] Passing a `GameEvent` with `type: EventType.MissedTrigger` triggers `MISSED_TRIGGER`.

---

### Ticket `P5-03` — Seeded Headless CLI Simulation Runner ✅ DONE
- **File to Create:** `tests/sim/runner.ts`
- **Test File to Create:** `tests/sim/runner.test.ts`
- **Depends On:** `P5-01`, `P5-02`
- **Required Exports:**
  - `interface SimRunOptions { readonly mode: '2p' | '4p'; readonly seed: number; readonly bot: 'heuristic' | 'fuzz' | 'mixed'; readonly maxTurns: number; readonly failureOutputDir?: string; }`
  - `interface SimFailureDump { readonly seed: number; readonly mode: '2p' | '4p'; readonly bot: 'heuristic' | 'fuzz' | 'mixed'; readonly maxTurns: number; readonly failedAtActionIndex: number; readonly violations: readonly InvariantViolation[]; readonly actionTrace: readonly Action[]; readonly finalState: GameState; }`
  - `interface SimRunSummary { readonly seed: number; readonly passed: boolean; readonly turnsPlayed: number; readonly actionsExecuted: number; readonly winnerId: PlayerId | null; readonly isDraw: boolean; readonly failureFilePath?: string; readonly violations: readonly InvariantViolation[]; }`
  - `createStarterTestDecks(mode: '2p' | '4p'): readonly PlayerDeckInput[]` (rich deterministic decks containing basic lands, vanilla & keyword creatures with Flying/First Strike/Deathtouch/Lifelink/Vigilance/Trample, instants/sorceries, ETB/death triggers, +1/+1 anthems, auras, and Legendary Commanders)
  - `runSeededSimulation(options: SimRunOptions): SimRunSummary`
  - CLI entrypoint (`if` invoked directly via `tsx tests/sim/runner.ts`): parses `--mode=2p|4p`, `--seeds=1..20` (or single `--seed=42`), `--bot=heuristic|fuzz|mixed`, `--max-turns=50`; dumps any failing seed to `tests/sim/failures/seed-<N>.json`; prints summary table; exits `1` if any seed failed, `0` otherwise.
- **Pass/Fail Vitest Acceptance Criteria (`npx vitest run tests/sim/runner.test.ts`):**
  - [x] Running 5 deterministic seeds in `2p` mode and 5 seeds in `4p` mode with `heuristic` bot completes cleanly with `passed: true` and `violations: []`.
  - [x] Running 5 deterministic seeds with `fuzz` bot completes cleanly without throwing uncaught exceptions or violating invariants.
  - [x] When an invariant failure is injected in a unit test, `runSeededSimulation` writes a valid JSON file at `<dir>/seed-<N>.json` containing `seed`, `actionTrace`, `violations`, and `finalState`.

---

### Ticket `P5-04` — Local Ollama Self-Healing Autofix Loop ✅ DONE
- **File to Create:** `tests/sim/autofix.ts`
- **Test File to Create:** `tests/sim/autofix.test.ts`
- **Depends On:** `P5-03`
- **Required Exports:**
  - `interface AutofixDeps { readonly execGit: (args: readonly string[]) => { readonly ok: boolean; readonly stdout: string; readonly stderr: string }; readonly callOllama: (prompt: string, model: string) => Promise<string>; readonly runSeed: (dump: SimFailureDump) => SimRunSummary; readonly runVitest: () => { readonly ok: boolean; readonly output: string }; readonly readFile: (path: string) => string; readonly writeFile: (path: string, content: string) => void; }`
  - `interface AutofixResult { readonly seed: number; readonly branchName: string; readonly fixed: boolean; readonly attempts: number; readonly committedHash?: string; readonly reverted: boolean; readonly error?: string; }`
  - `runAutofix(failureFilePath: string, options?: { readonly model?: string; readonly maxRetries?: number; readonly ollamaUrl?: string }, deps?: Partial<AutofixDeps>): Promise<AutofixResult>`
- **Implementation Notes:**
  - Strict safety & workflow contract:
    1. Load & validate `tests/sim/failures/seed-<N>.json`.
    2. Verify clean working tree, then create/checkout isolated branch `autofix/seed-<N>`.
    3. Loop up to `maxRetries` (**hard-capped at 3**):
       - Build a focused prompt containing the failure violation, minimized action trace, and target `/src/engine/*.ts` file content.
       - Call local Ollama (`qwen2.5-coder:7b` via `http://localhost:11434/api/chat` or `process.env.OLLAMA_URL`).
       - Parse structured file patch strictly restricted to paths matching `^src/engine/.+\.ts$` (reject any patch touching UI files, tests, or outside `src/engine/`).
       - Re-run the exact failing seed via `runSeededSimulation` AND run full `npx vitest run`.
       - If BOTH pass: `git add src/engine` + `git commit -m "autofix(engine): resolve seed-<N> invariant violation"` and return `{ fixed: true, attempts, committedHash, reverted: false }`.
       - If failed: feed failure output into next retry attempt (up to 3 total).
    4. If all 3 attempts fail: revert all working-tree changes (`git reset --hard HEAD` and return to original branch), returning `{ fixed: false, attempts: 3, reverted: true }`.
- **Pass/Fail Vitest Acceptance Criteria (`npx vitest run tests/sim/autofix.test.ts`):**
  - [x] Mocked success on attempt 2: creates branch `autofix/seed-42`, calls Ollama (`qwen2.5-coder:7b`) twice, verifies seed + vitest pass, commits on branch, and returns `{ fixed: true, attempts: 2, reverted: false }`.
  - [x] Mocked failure across all retries: stops strictly at **3 attempts**, reverts working tree cleanly, never commits, and returns `{ fixed: false, attempts: 3, reverted: true }`.
  - [x] Patch path sanitizer rejects any Ollama output attempting to modify `index.html`, `app.js`, `tabletop.css`, `firebase-bridge.js`, or any file outside `src/engine/*.ts`.

---

## Recommended Execution Order for Local Ollama (`qwen2.5-coder:7b`)

1. Run **Phase 1** sequentially (`P1-01` → `P1-07`), verifying `npx vitest run` after each ticket.
2. Run **Phase 2** sequentially (`P2-01` → `P2-05`).
3. Run **Phase 3** sequentially (`P3-01` → `P3-04`). Pause for a brief cloud review on `P3-01` (`dependencies.ts`) and `P3-03` (`layers.ts`).
4. Run **Phase 4** sequentially (`P4-01` → `P4-04`). Pause for a brief cloud review on `P4-01` (`replacement.ts`) and `P4-02` (`triggers.ts`).
5. Run **Phase 5** sequentially (`P5-01` → `P5-04`), then execute `npm run sim -- --mode=4p --seeds=1..20 --bot=fuzz` to fuzz-test the entire engine and exercise `autofix.ts` on any discovered seeds.
