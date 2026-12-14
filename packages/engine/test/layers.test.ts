import { describe, expect, it } from 'vitest';
import { createInitialGameState, reduce } from '../src/index.js';

function spawnBf(state: ReturnType<typeof createInitialGameState>, seat: number, card: Parameters<typeof reduce>[1] extends infer A ? Extract<A, { type: 'SPAWN_SANDBOX_CARD' }>['card'] : never) {
  return reduce(state, {
    type: 'SPAWN_SANDBOX_CARD',
    seatIdx: seat,
    targetSeat: seat,
    zone: 'battlefield',
    card
  }).state;
}

describe('Pipeline 2 — CR 613 Layers & CR 613.8 Dependency Graph', () => {
  it('resolves Blood Moon + Urborg, Tomb of Yawgmoth via CR 613.8 dependency regardless of timestamp order', () => {
    const urborg = {
      name: 'Urborg, Tomb of Yawgmoth',
      manaCost: '',
      manaValue: 0,
      typeLine: 'Legendary Land',
      oracleText: 'Each land is a Swamp in addition to its other land types.',
      colors: [],
      colorIdentity: [],
      basePower: '',
      baseToughness: '',
      baseLoyalty: '',
      keywords: [],
      img: '',
      activeFaceIndex: 0,
      isToken: false,
      isCommander: false,
      tapped: false,
      summoningSick: false,
      faceDown: false,
      faceDownKind: '' as const,
      counters: {},
      damage: 0,
      attachedTo: null,
      noUntap: false,
      ptMod: ''
    };
    const bloodMoon = {
      ...urborg,
      name: 'Blood Moon',
      manaCost: '{2}{R}',
      manaValue: 3,
      typeLine: 'Enchantment',
      oracleText: 'Nonbasic lands are Mountains.',
      colors: ['R' as const],
      colorIdentity: ['R' as const]
    };
    const steamVents = {
      ...urborg,
      name: 'Steam Vents',
      typeLine: 'Land — Island Mountain',
      oracleText: '({T}: Add {U} or {R}.)'
    };

    // Order A: Blood Moon enters first, Urborg enters second (Urborg has LATER timestamp!)
    let sA = createInitialGameState({ format: 'MODERN' });
    sA = spawnBf(sA, 0, bloodMoon);
    sA = spawnBf(sA, 0, steamVents);
    sA = spawnBf(sA, 1, urborg);
    const ventsIdA = sA.players[0].zones.battlefield[1];
    const urborgIdA = sA.players[1].zones.battlefield[0];
    // Urborg depends on Blood Moon -> Blood Moon applies first -> Urborg becomes a Mountain & loses its ability!
    expect(sA.derived.byCardId[urborgIdA].typeLine).toBe('Land — Mountain');
    expect(sA.derived.byCardId[urborgIdA].abilitiesRemoved).toBe(true);
    expect(sA.derived.byCardId[ventsIdA].typeLine).toBe('Land — Mountain');
    expect(sA.derived.byCardId[ventsIdA].typeLine).not.toContain('Swamp');

    // Order B: Urborg enters first, Blood Moon enters second
    let sB = createInitialGameState({ format: 'MODERN' });
    sB = spawnBf(sB, 1, urborg);
    sB = spawnBf(sB, 0, steamVents);
    sB = spawnBf(sB, 0, bloodMoon);
    const ventsIdB = sB.players[0].zones.battlefield[0];
    expect(sB.derived.byCardId[ventsIdB].typeLine).toBe('Land — Mountain');
    expect(sB.derived.byCardId[ventsIdB].typeLine).not.toContain('Swamp');
  });

  it('resolves Opalescence + Humility strictly by timestamp in Layer 7b', () => {
    const base = {
      manaCost: '{2}{W}{W}',
      manaValue: 4,
      typeLine: 'Enchantment',
      colors: ['W' as const],
      colorIdentity: ['W' as const],
      basePower: '',
      baseToughness: '',
      baseLoyalty: '',
      keywords: [],
      img: '',
      activeFaceIndex: 0,
      isToken: false,
      isCommander: false,
      tapped: false,
      summoningSick: false,
      faceDown: false,
      faceDownKind: '' as const,
      counters: {},
      damage: 0,
      attachedTo: null,
      noUntap: false,
      ptMod: ''
    };
    const opalescence = {
      ...base,
      name: 'Opalescence',
      oracleText: 'Each other non-Aura enchantment is a creature in addition to its other types and has base power and base toughness each equal to its mana value.'
    };
    const humility = {
      ...base,
      name: 'Humility',
      oracleText: 'All creatures lose all abilities and have base power and toughness 1/1.'
    };

    // Case 1: Opalescence enters FIRST, Humility enters SECOND -> Humility is a 1/1 creature!
    let s1 = createInitialGameState({ format: 'LEGACY' });
    s1 = spawnBf(s1, 0, opalescence);
    s1 = spawnBf(s1, 0, humility);
    const humId1 = s1.players[0].zones.battlefield[1];
    expect(s1.derived.byCardId[humId1].isCreature).toBe(true);
    expect(s1.derived.byCardId[humId1].power).toBe(1);
    expect(s1.derived.byCardId[humId1].toughness).toBe(1);

    // Case 2: Humility enters FIRST, Opalescence enters SECOND -> Humility is a 4/4 creature!
    let s2 = createInitialGameState({ format: 'LEGACY' });
    s2 = spawnBf(s2, 0, humility);
    s2 = spawnBf(s2, 0, opalescence);
    const humId2 = s2.players[0].zones.battlefield[0];
    expect(s2.derived.byCardId[humId2].isCreature).toBe(true);
    expect(s2.derived.byCardId[humId2].power).toBe(4);
    expect(s2.derived.byCardId[humId2].toughness).toBe(4);
  });

  it('enforces CR 613.6 (Humility silences Elesh Norn but not Glorious Anthem) + Hybrid Override toggle', () => {
    const empty = {
      manaCost: '',
      manaValue: 3,
      colors: ['W' as const],
      colorIdentity: ['W' as const],
      basePower: '',
      baseToughness: '',
      baseLoyalty: '',
      keywords: [],
      img: '',
      activeFaceIndex: 0,
      isToken: false,
      isCommander: false,
      tapped: false,
      summoningSick: false,
      faceDown: false,
      faceDownKind: '' as const,
      counters: {},
      damage: 0,
      attachedTo: null,
      noUntap: false,
      ptMod: ''
    };
    let s = createInitialGameState({ format: 'COMMANDER_1V1' });
    s = spawnBf(s, 0, {
      ...empty,
      name: 'Serra Angel',
      typeLine: 'Creature — Angel',
      basePower: '4',
      baseToughness: '4',
      keywords: ['Flying', 'Vigilance'],
      oracleText: 'Flying, vigilance',
      counters: { '+1/+1': 1 }
    });
    s = spawnBf(s, 0, {
      ...empty,
      name: 'Glorious Anthem',
      typeLine: 'Enchantment',
      oracleText: 'Creatures you control get +1/+1.'
    });
    s = spawnBf(s, 0, {
      ...empty,
      name: 'Humility',
      typeLine: 'Enchantment',
      oracleText: 'All creatures lose all abilities and have base power and toughness 1/1.'
    });
    s = spawnBf(s, 1, {
      ...empty,
      name: 'Elesh Norn, Grand Cenobite',
      typeLine: 'Legendary Creature — Phyrexian Praetor',
      basePower: '4',
      baseToughness: '7',
      keywords: ['Vigilance'],
      oracleText: 'Vigilance\nOther creatures you control get +2/+2.\nCreatures your opponents control get -2/-2.'
    });

    const serraId = s.players[0].zones.battlefield[0];
    // 1/1 (Humility) + 1/1 (Anthem) + 1/1 (counter) = 3/3; Elesh Norn silenced in Layer 6!
    expect(s.derived.byCardId[serraId].power).toBe(3);
    expect(s.derived.byCardId[serraId].toughness).toBe(3);
    expect(s.derived.byCardId[serraId].keywords).toEqual([]);

    // Disable Humility L6 & L7b via Hybrid Override -> Elesh Norn reactivates (-2/-2) -> 4 + 1 + 1 - 2 = 4/4!
    const humEffs = s.derived.activeEffects.filter(e => e.sourceName === 'Humility');
    for (const he of humEffs) {
      s = reduce(s, { type: 'TOGGLE_CONTINUOUS_EFFECT', seatIdx: 0, effectId: he.id }).state;
    }
    expect(s.derived.byCardId[serraId].power).toBe(4);
    expect(s.derived.byCardId[serraId].toughness).toBe(4);
    expect(s.derived.byCardId[serraId].keywords).toContain('Flying');
  });
});
