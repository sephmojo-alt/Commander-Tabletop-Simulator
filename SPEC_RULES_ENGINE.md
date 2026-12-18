# Commander Tabletop Simulator — Master Rules Engine & Architecture Spec

## 1. Architecture & Decoupled Layers

Keep the codebase strictly separated into three modules so AI agents (local Ollama models and cloud reviewers) never mix concerns:

1. **`/src/engine` (Deterministic Rules & State Machine)**
   * Pure functions: `(state, action) => { nextState, events, errors }`. Zero DOM/UI imports.
   * Owns: turn/phase/step state machine, priority queue, stack (LIFO), APNAP ordering, continuous effect Layers 1–7, timestamp counter, state-based actions (SBAs), replacement effects, and zone transitions.
2. **`/src/data` (Deck Parser & Card Primitive Pipeline)**
   * Parses Moxfield, Archidekt, and plain-text decklists via Scryfall API payloads.
   * Maps oracle text into structured **card primitives** (e.g., `type: "trigger"`, `event: "ENTERS_BATTLEFIELD"`, `effects: [...]`) rather than hardcoding individual cards.
3. **`/src/ui` (Tabletop Surface & Ergonomics)**
   * Landscape-first layout, zone drawers, stack overlay, context menus, search modals, and Firebase RTDB sync adapter.
   * Dispatches `Action` intents to `/src/engine` and renders derived state only.

---

## 2. The Core Event & Priority Loop (Rule 117)

Every time a player *would* receive priority, the engine must run this exact loop before unlocking any UI buttons:

1. **Check State-Based Actions (SBAs — Rule 704):**
   * Evaluate all SBAs simultaneously (0 or less life, lethal damage, 0 toughness, legend rule, duplicate Auras/unattached Equipment, 21+ combat damage from a single commander, empty-library draw loss, planeswalker 0 loyalty).
   * Apply all applicable SBAs simultaneously. If *any* SBA occurred, **repeat Step 1**.
2. **Collect Pending Triggered Abilities (Rule 603 / APNAP — Rule 101.4):**
   * Gather all abilities that triggered since the last check (including triggers caused by SBAs in Step 1).
   * Sort players in **APNAP order** (Active Player first, then each Non-Active Player in turn order).
   * Prompt each player in order to choose the relative order of *their own* simultaneous triggers and select legal targets/modes.
   * Push those triggers onto the **Stack** (remember: last pushed resolves first, so AP's triggers end up on the bottom and the last NAP's triggers resolve first).
   * If any triggers were added, **go back to Step 1**.
3. **Grant Priority:**
   * If the player just finished resolving a spell/ability or started a step, **Active Player** receives priority.
   * If a player cast a spell, activated an ability, or took a special action, **that same player** retains priority (unless auto-pass is toggled).
4. **All Players Pass in Succession:**
   * If the **Stack is non-empty**: pop and resolve *only* the top object, then return to **Step 1**.
   * If the **Stack is empty**: advance to the next step/phase (or end the turn).

---

## 3. Phase-by-Phase & Step-by-Step Turn Structure

| Phase | Step | Turn-Based Actions (No Priority) | Priority Window? |
| :--- | :--- | :--- | :--- |
| **Beginning** | **Untap** | Active player phases in/out permanents, then untaps all controlled permanents (unless prevented). | **No** (triggers wait until Upkeep) |
| **Beginning** | **Upkeep** | None. Put "beginning of upkeep" and queued Untap triggers on stack via APNAP. | Yes |
| **Beginning** | **Draw** | Active player draws 1 card (skipped on Turn 1 in 2-player; drawn normally in 4-player Commander). | Yes |
| **Precombat Main** | **Main 1** | Remove Saga lore/advance (after draw). Sorcery-speed spells & land drops legal when stack is empty and player is AP. | Yes |
| **Combat** | **Beginning of Combat** | None. Last chance to tap attackers or flash in blockers before declarations. | Yes |
| **Combat** | **Declare Attackers** | AP chooses legal attackers and targets (player/planeswalker/battle), pays attack costs, taps attackers (unless Vigilance). | Yes |
| **Combat** | **Declare Blockers** | Defending player(s) in APNAP order assign legal blockers. AP orders damage assignment for multi-blocked creatures. | Yes |
| **Combat** | **Combat Damage** | If any creature has First Strike or Double Strike, execute a **First Strike Damage** sub-step (with full priority loop after) before regular damage. Damage is assigned and dealt simultaneously. | Yes |
| **Combat** | **End of Combat** | None. Creatures are still considered "attacking/blocking" until this step ends. | Yes |
| **Postcombat Main** | **Main 2** | Identical timing rules to Main 1. | Yes |
| **Ending** | **End Step** | Put "beginning of end step" triggers on stack. | Yes |
| **Ending** | **Cleanup** | 1) AP discards down to max hand size (7). 2) Simultaneously remove all marked damage and expire "until end of turn" / "this turn" effects. | **Only if** an SBA occurs or a trigger fires (which spawns another Cleanup step afterward) |

---

## 4. Continuous Effects, Layers & Timestamps (Rule 613)

To handle static abilities (like *Blood Moon*, *Humility*, *Dress Down*, clones, or anthem buffs), the engine must **recompute effective characteristics from printed base values** on every state evaluation by passing through Layers 1–7 in exact order:

1. **Layer 1 — Copy (`1a` copy effects, `1b` face-down status)**
   * Produces *copiable values*.
2. **Layer 2 — Control**
3. **Layer 3 — Text-changing**
4. **Layer 4 — Type-changing** (supertypes, card types, subtypes)
5. **Layer 5 — Color-changing**
6. **Layer 6 — Abilities** (adding/removing keywords & abilities; note: removing an ability in Layer 6 stops its effects from applying in Layer 7)
7. **Layer 7 — Power & Toughness**
   * `7a`: Characteristic-defining abilities (e.g., *Tarmogoyf*)
   * `7b`: Effects that set P/T to a specific number (e.g., "becomes a 3/3")
   * `7c`: Effects & counters that modify P/T (`+X/+Y`, `-X/-Y`, `+1/+1` counters)
   * `7d`: Effects that switch P/T

### Timestamp & Dependency Rules (Rule 613.7–613.8)
Maintain a monotonic integer `globalTimestamp` on the game state:
* **Increment & assign a timestamp when:** an object enters a zone (`613.7d`), an Aura/Equipment/Fortification attaches (`613.7e`), a permanent turns face-up/face-down (`613.7f`), a DFC transforms/converts (`613.7g`), or a continuous-effect spell/ability resolves (`613.7b`).
* **Static abilities** share the timestamp of the object they are on (or the effect that created the ability, whichever is later).
* **Simultaneous timestamps** (e.g., mass reanimation) are assigned relative order in **APNAP order** (`613.7m`).
* **Dependencies (`613.8`):** Within each layer/sublayer, sort effects by timestamp—*unless* effect A depends on effect B (meaning B changes the existence of A, what A applies to, or what A does) and there is no dependency cycle. Hold A until after B applies, then re-evaluate remaining dependencies after *each* effect is applied (`613.8c`).

---

## 5. Casting, Activating & Resolving Timing (Rule 601 & 608)

Every spell cast or ability activation follows this exact sequence:
1. **Announce & Move** object to the Stack (assign new Stack ID).
2. **Choose Modes** (modal spells, X values, alternative/additional costs).
3. **Choose Targets** (validate legality against Hexproof/Shroud/Protection).
4. **Divide / Distribute** (if damage/counters are divided among targets).
5. **Calculate Total Cost** (base mana cost + additional costs/taxes like Commander Tax +2 per prior cast from Command Zone - cost reductions, then *Trinisphere*-style minimums).
6. **Activate Mana Abilities** (special window where no priority is held).
7. **Pay Costs** in any order (sacrificing, tapping, discarding, paying mana).
8. **Trigger "When you cast/activate"** events (queued, not yet placed on stack).
9. **Return Priority** to the casting player (after running the SBA/trigger loop).

**On Resolution (Rule 608):** Re-check target legality; if *all* targets are illegal, the spell fizzles (goes to graveyard). Otherwise follow instructions in written order, applying **Replacement Effects** (Rule 614, e.g., Commander zone-change choice to Command Zone vs. graveyard/exile) as each event occurs.

---

## 6. Zones, Accessibility, Searches & UI Context Menus

### Zone Visibility & Access Matrix
| Zone | Ordered? | Visibility | Engine Operations |
| :--- | :--- | :--- | :--- |
| **Library** | Yes | Hidden (all) unless "Reveal Top" / "Play with top revealed" active | Draw, Mill, Scry/Surveil N, Search (triggers Shuffle), Put Top/Bottom |
| **Hand** | No | Owner only (unless revealed) | Play Land, Cast, Discard, Reveal, Put onto Battlefield |
| **Battlefield** | No | Public | Tap/Untap, Attach, Add/Remove Counters, Copy Token, Change Control, Return/Destroy/Exile |
| **Graveyard** | Yes | Public (top-to-bottom order preserved) | Exile, Reanimate, Return to Hand, Flashback/Escape Cast |
| **Exile** | No | Public (unless marked `faceDown: true`, where only permitted viewers see it) | Return, Cast (if tagged playable), Track Linked Imprint/Adventure |
| **Command Zone** | No | Public | Track Commander Tax, Cast Commander, Move Partner/Background/Emblems |
| **Stack** | Yes (LIFO) | Public | Highlight Targets, Resolve Top, Counter, Copy, Redirect |

### Library Search Flow (`EXECUTE_SEARCH`)
1. Open modal showing owner's library (filtered by optional Scryfall/engine query tag like `type:land` or `basic`).
2. Highlight legal matches; allow **Fail to Find** whenever the search specifies criteria (e.g., "search for a basic land").
3. Reveal selected card(s) if the effect specifies a characteristic (so opponents can verify legality).
4. Move card(s) to destination zone, then **automatically trigger a Fisher-Yates shuffle** on the library and emit a `SHUFFLED` event (so triggers like *Psychogenic Probe* / *Cosi's Trickster* fire).

### UI Context Menu Spec (Right-Click / Long-Press)
* **On Battlefield Card:** Tap/Untap · Add/Remove Counter (+1/+1, -1/-1, Loyalty, Charge, Custom) · Create Token Copy · Attach To... · Change Controller · Send To (Graveyard / Exile / Hand / Library Top / Bottom / Command Zone) · Inspect Layer Breakdown (shows computed P/T, types, timestamps).
* **On Hand Card:** Cast (auto-checks timing & mana) · Cast with Alternate Cost (Commander Tax / Flashback / Overload) · Play as Land · Discard · Reveal to Table.
* **On Stack Item:** Hold Priority · Pass Priority · Resolve Top (Sandbox override) · Target Line Highlighting (SVG arrow to target permanent/player).
* **Sandbox Mode Override:** Because Commander tables often play socially or resolve unusual cards manually, keep a toggleable **Manual Sandbox Override** that bypasses strict legality checks while logging the manual adjustment to the game replay feed.

---

## 7. Implementation Workflow Rules
* **Source of Truth:** All agents (cloud and local) must treat this file as the contract for types, state transitions, and timing.
* **Cloud (Gemini 4 Argon / Neon):** Generate `/src/engine/types.ts`, define `TASKS.md`, and audit diffs for Layer 1–7 dependencies, APNAP ordering, and replacement-effect edge cases.
* **Local (Ollama `qwen2.5-coder:7b`):** Implement single-function tickets against `/src/engine/types.ts`, write Vitest unit tests, and build scoped `/src/ui` components without modifying unrelated modules.
