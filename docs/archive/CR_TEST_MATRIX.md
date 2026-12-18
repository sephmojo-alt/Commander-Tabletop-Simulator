# Adversarial Comprehensive Rules (CR) Test Matrix

Track unit test coverage for critical MTG & Commander edge cases across Phases 2-5:

## Phase 2: Object Identity, LKI & Hidden Info
- [ ] CR 400.7 Flicker Reset: Creature with +1/+1 counters, damage, and targeted spell is exiled and returns -> becomes new object, counters/damage cleared, spell fizzles.
- [ ] CR 608.2h LKI on LTB: Creature buffed to 5/5 dies -> deals damage equal to its LKI power (5), not printed power.
- [ ] CR 111.7 Token Zone Entry: Token dies -> triggers Whenever a creature dies (using LKI) before ceasing to exist via SBA.
- [ ] CR 903.3 Commander Persistence: Commander turned face-down still deals Commander damage; Clone of a Commander does NOT deal Commander damage.
- [ ] CR 400.2 getPlayerView Sanitization: Player A reveals 1 card via Thoughtseize -> Player A sees that card, Player B still sees masked card-backs for Player C hand and all libraries.
- [ ] Top-of-Library Reveal Sync: With Courser of Kruphix active, drawing a card immediately updates knownByPlayers for the new top card without leaking the second card.

## Phase 3: Layer System, Timestamps & Dependencies (Carbon)
- [ ] CR 613.8 Dependency (Blood Moon + Urborg, Tomb of Yawgmoth): Regardless of timestamp order, Blood Moon applies before Urborg in Layer 4, making Urborg a nonbasic Mountain with no Swamp-granting ability.
- [ ] Layer 4 + Layer 6 Interaction (Blood Moon + Humility): Blood Moon turns nonbasic lands into Mountains in Layer 4; Humility removes abilities in Layer 6, leaving nonbasic lands as Mountains without {T}: Add {R}.
- [ ] Layer 4 + Layer 6 + Layer 7b (Humility + Opalescence): Timestamp order determines whether Opalescence (Layer 4/7b) or Humility (Layer 6/7b) sets P/T (1/1 vs. CMC/CMC), while Humility always removes Opalescence ability in Layer 6.
- [ ] Layer 7a -> 7b -> 7c -> 7d Pipeline: Tarmogoyf (7a CDA) + Scale Up (7b sets 6/4) + two +1/+1 counters (7c -> 8/6) + Inside Out (7d switch -> 6/8).
- [ ] Attachment Timestamp Refresh: Moving an Equipment/Aura from Creature A to Creature B assigns a new timestamp for Layer 6/7 ordering.

## Phase 4: Casting, Priority Loop, SBAs & Replacements
- [ ] CR 601.2f Total Cost & Trinisphere: Commander with 1 prior cast (+2 tax) + Ruby Medallion (-1) + Trinisphere -> total cost locks at 3 mana minimum.
- [ ] CR 101.2 Can't Beats Can: Teferi, Time Raveler prevents casting off Cascade / Discover during spell resolution.
- [ ] Simultaneous SBA Chain: Legend Rule + 0-toughness creature + +1/+1 and -1/-1 counter annihilation resolve simultaneously before any triggers stack.
- [ ] CR 903.9a vs 903.9b Commander Zone Rules: Commander dying triggers Blood Artist before moving to Command Zone (SBA); Commander bounced by Cyclonic Rift goes to Command Zone instead of hand (Replacement - never enters hand).
- [ ] CR 616.1 Replacement Ordering: Self-replacement (Walking Ballista entering with counters) applies before Doubling Season; affected controller chooses order between Rest in Peace and Kalitas.
- [ ] CR 800.4a Multiplayer Elimination: Eliminated player Act of Treason / Control Magic ends immediately, returning stolen creatures to prior controllers.

## Phase 5: Triggers, APNAP & Reflexive Triggers
- [ ] CR 603.3 4-Player APNAP Batching: Board wipe triggers Active Player and Non-Active Players simultaneously -> AP stacks & locks targets first, NAPs stack in turn order, NAP triggers resolve first.
- [ ] CR 603.4 Intervening If Clause: Trigger queues when condition is true, survives temporary false state before stacking, and fizzles on resolution if false again.
- [ ] Cascading Trigger (Ward): Triggered ability targets opponent Ward creature -> Ward triggers while stacking and resolves before the original trigger.
- [ ] CR 603.12 Reflexive Trigger: You may sacrifice a creature. When you do, destroy target creature -> target is chosen after sacrifice during resolution, not on initial cast.
