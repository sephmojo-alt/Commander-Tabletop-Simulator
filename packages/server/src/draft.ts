// ============================================================================
// @mind-sculptor/server — Native Pod Draft (Cube / Set) & Sealed Pool Simulator
// ============================================================================

import { deterministicShuffle } from '@mind-sculptor/engine';

export interface DraftCard {
  id: string;
  name: string;
  manaCost: string;
  typeLine: string;
  img: string;
}

export interface DraftSeat {
  seatIdx: number;
  clientId: string | null;
  name: string;
  isAI: boolean;
  pool: DraftCard[];
  currentPack: DraftCard[];
  pickedThisRound: boolean;
}

export interface DraftPod {
  draftId: string;
  setName: string;
  packNumber: number; // 1..3
  pickNumber: number; // 1..15
  packsPerSeat: number;
  packSize: number;
  status: 'drafting' | 'complete';
  seats: DraftSeat[];
  remainingPacks: DraftCard[][][]; // seatIdx -> packIdx -> cards
  pairings: Array<{ round: number; seatA: number; seatB: number }>;
}

const DEFAULT_CUBE_STAPLES: Array<Omit<DraftCard, 'id'>> = [
  { name: 'Lightning Bolt', manaCost: '{R}', typeLine: 'Instant', img: '' },
  { name: 'Swords to Plowshares', manaCost: '{W}', typeLine: 'Instant', img: '' },
  { name: 'Counterspell', manaCost: '{U}{U}', typeLine: 'Instant', img: '' },
  { name: 'Llanowar Elves', manaCost: '{G}', typeLine: 'Creature — Elf Druid', img: '' },
  { name: 'Dark Ritual', manaCost: '{B}', typeLine: 'Instant', img: '' },
  { name: 'Sol Ring', manaCost: '{1}', typeLine: 'Artifact', img: '' },
  { name: 'Serra Angel', manaCost: '{3}{W}{W}', typeLine: 'Creature — Angel', img: '' },
  { name: 'Rhystic Study', manaCost: '{2}{U}', typeLine: 'Enchantment', img: '' },
  { name: 'Blood Artist', manaCost: '{1}{B}', typeLine: 'Creature — Vampire', img: '' },
  { name: 'Glorious Anthem', manaCost: '{1}{W}{W}', typeLine: 'Enchantment', img: '' },
  { name: 'Skullclamp', manaCost: '{1}', typeLine: 'Artifact — Equipment', img: '' },
  { name: 'Questing Beast', manaCost: '{2}{G}{G}', typeLine: 'Legendary Creature — Beast', img: '' },
  { name: 'Blood Moon', manaCost: '{2}{R}', typeLine: 'Enchantment', img: '' },
  { name: 'Doubling Season', manaCost: '{4}{G}', typeLine: 'Enchantment', img: '' },
  { name: 'Rest in Peace', manaCost: '{1}{W}', typeLine: 'Enchantment', img: '' },
  { name: 'Smothering Tithe', manaCost: '{3}{W}', typeLine: 'Enchantment', img: '' },
  { name: 'Gisela, Blade of Goldnight', manaCost: '{4}{R}{W}{W}', typeLine: 'Legendary Creature — Angel', img: '' },
  { name: 'Monastery Swiftspear', manaCost: '{R}', typeLine: 'Creature — Human Monk', img: '' }
];

export function createDraftPod(opts: {
  draftId: string;
  setName?: string;
  seatCount?: number;
  packSize?: number;
  packsPerSeat?: number;
  humanSeats?: Array<{ clientId: string; name: string }>;
  customCube?: Array<Omit<DraftCard, 'id'>>;
  seed?: number;
}): DraftPod {
  const seatCount = Math.max(2, Math.min(8, opts.seatCount ?? 4));
  const packSize = Math.max(3, Math.min(15, opts.packSize ?? 15));
  const packsPerSeat = Math.max(1, Math.min(3, opts.packsPerSeat ?? 3));
  const sourcePool = opts.customCube && opts.customCube.length ? opts.customCube : DEFAULT_CUBE_STAPLES;

  const totalNeeded = seatCount * packSize * packsPerSeat;
  const expanded: DraftCard[] = [];
  for (let i = 0; i < totalNeeded; i++) {
    const base = sourcePool[i % sourcePool.length];
    expanded.push({ ...base, id: `dr_${opts.draftId}_${i}` });
  }
  const shuffled = deterministicShuffle(expanded, opts.seed ?? Date.now()).items;

  const remainingPacks: DraftCard[][][] = [];
  let cursor = 0;
  for (let s = 0; s < seatCount; s++) {
    const seatPacks: DraftCard[][] = [];
    for (let p = 0; p < packsPerSeat; p++) {
      seatPacks.push(shuffled.slice(cursor, cursor + packSize));
      cursor += packSize;
    }
    remainingPacks.push(seatPacks);
  }

  const humans = opts.humanSeats || [];
  const seats: DraftSeat[] = Array.from({ length: seatCount }, (_, idx) => {
    const h = humans[idx];
    return {
      seatIdx: idx,
      clientId: h ? h.clientId : null,
      name: h ? h.name : `AI Drafter ${idx + 1}`,
      isAI: !h,
      pool: [],
      currentPack: remainingPacks[idx].shift() || [],
      pickedThisRound: false
    };
  });

  return {
    draftId: opts.draftId,
    setName: opts.setName || 'Vintage Cube',
    packNumber: 1,
    pickNumber: 1,
    packsPerSeat,
    packSize,
    status: 'drafting',
    seats,
    remainingPacks,
    pairings: []
  };
}

function generateRoundRobinPairings(seatCount: number): Array<{ round: number; seatA: number; seatB: number }> {
  const pairings: Array<{ round: number; seatA: number; seatB: number }> = [];
  for (let i = 0; i < seatCount; i += 2) {
    if (i + 1 < seatCount) {
      pairings.push({ round: 1, seatA: i, seatB: i + 1 });
    }
  }
  return pairings;
}

export function submitDraftPick(pod: DraftPod, seatIdx: number, cardId: string): boolean {
  if (pod.status !== 'drafting') return false;
  const seat = pod.seats[seatIdx];
  if (!seat || seat.pickedThisRound) return false;
  const idx = seat.currentPack.findIndex(c => c.id === cardId);
  if (idx === -1) return false;

  const [picked] = seat.currentPack.splice(idx, 1);
  seat.pool.push(picked);
  seat.pickedThisRound = true;

  // Auto-pick for all AI seats in the same round!
  for (const s of pod.seats) {
    if (s.isAI && !s.pickedThisRound && s.currentPack.length > 0) {
      const [aiPick] = s.currentPack.splice(0, 1);
      s.pool.push(aiPick);
      s.pickedThisRound = true;
    }
  }

  // If every seat has picked, pass packs (Pack 1/3 left, Pack 2 right)
  if (pod.seats.every(s => s.pickedThisRound)) {
    const anyLeftInPack = pod.seats.some(s => s.currentPack.length > 0);
    if (anyLeftInPack) {
      const dir = pod.packNumber % 2 === 1 ? 1 : -1;
      const packsSnapshot = pod.seats.map(s => s.currentPack);
      const n = pod.seats.length;
      for (let i = 0; i < n; i++) {
        const nextIdx = (i + dir + n) % n;
        pod.seats[nextIdx].currentPack = packsSnapshot[i];
        pod.seats[nextIdx].pickedThisRound = false;
      }
      pod.pickNumber += 1;
    } else if (pod.packNumber < pod.packsPerSeat) {
      pod.packNumber += 1;
      pod.pickNumber = 1;
      for (let i = 0; i < pod.seats.length; i++) {
        pod.seats[i].currentPack = pod.remainingPacks[i].shift() || [];
        pod.seats[i].pickedThisRound = false;
      }
    } else {
      pod.status = 'complete';
      pod.pairings = generateRoundRobinPairings(pod.seats.length);
    }
  }

  return true;
}

export function projectDraftForSeat(pod: DraftPod, seatIdx: number) {
  const me = pod.seats[seatIdx] || pod.seats[0];
  return {
    draftId: pod.draftId,
    setName: pod.setName,
    packNumber: pod.packNumber,
    pickNumber: pod.pickNumber,
    status: pod.status,
    seats: pod.seats.map(s => ({ seatIdx: s.seatIdx, name: s.name, pickedCount: s.pool.length })),
    currentPack: me.pickedThisRound ? [] : me.currentPack,
    myPool: me.pool,
    pairings: pod.pairings
  };
}
