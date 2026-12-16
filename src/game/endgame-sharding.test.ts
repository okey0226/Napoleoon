import test from 'node:test';
import assert from 'node:assert/strict';

import { cardById, defaultStrategy, type Card, type Contract } from './constants.ts';
import { enumerateEndgameWorlds } from './ai-combinatorics.ts';
import { mergePlayShardResults, solveEndgamePIMC } from './ai-superhuman.ts';
import { evaluatePlayShard } from './ai-tactics.ts';

function localRng(seed = 42): () => number {
  let s = seed | 0;
  return () => {
    s = (s + 0x6D2B79F5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const cards = (ids: string[]): Card[] => ids.map(cardById);

function worldKeyFromHands(hands: Card[][], otherSeats: number[]): string {
  return otherSeats.map(s => hands[s].map(c => c.id).sort().join(',')).join('|');
}

test('enumerateEndgameWorlds serpentine sharding has 0 overlap across 4 and 6 shards in production path', () => {
  const myHand = cards(['♠A', '♦A', '♣2']);
  // 14 unseens, 12 needed (3 each for 4 opponents) -> 2 kitty slots (production path)
  const unseens = cards(['♥Q', '♥K', '♥9', '♥4', '♦K', '♦9', '♦5', '♣A', '♣K', '♣9', '♣4', '♠K', '♠7', '♠5']);
  const voids = [{}, {}, {}, {}, {}];
  const baseInput = {
    mySeat: 0,
    myHand,
    otherSeats: [1, 2, 3, 4],
    handCounts: [3, 3, 3, 3],
    unseens,
    voids,
    suitWeights: Array.from({ length: 5 }, () => ({ '♣': 1, '♦': 1, '♥': 1, '♠': 1 })),
    deputyProbs: [0, 0.2, 0.4, 0.2, 0.2],
    cardSeatBias: { '♥Q': [1, 1.2, 0.5, 1.4, 0.9] },
    callCardId: null,
    callAlreadyRevealed: true,
  };

  for (const shardCount of [4, 6]) {
    const perShardSeen: string[] = [];
    const shardWeights: number[] = [];
    for (let shardIndex = 0; shardIndex < shardCount; shardIndex++) {
      const worlds = enumerateEndgameWorlds(baseInput, 24 * shardCount, 18000, { shardIndex, shardCount });
      assert.ok(worlds && worlds.length >= 10, `Shard ${shardIndex}/${shardCount} returned ${worlds?.length} worlds`);
      let wSum = 0;
      for (const w of worlds!) {
        wSum += w.weight;
        perShardSeen.push(worldKeyFromHands(w.hands, [1, 2, 3, 4]));
      }
      assert.ok(Math.abs(wSum - 1) < 1e-6, `Shard ${shardIndex}/${shardCount} weight sum ${wSum} !== 1`);
      shardWeights.push(worlds!.length);
    }
    const uniqueUnion = new Set(perShardSeen);
    assert.equal(uniqueUnion.size, perShardSeen.length, `Detected duplicate worlds across ${shardCount} shards`);
    const minLen = Math.min(...shardWeights);
    const maxLen = Math.max(...shardWeights);
    assert.ok(maxLen - minLen <= 1, `Unbalanced shard counts (${shardWeights.join(',')}) for ${shardCount} shards`);
  }
});

test('enumerateEndgameWorlds serpentine sharding has 0 overlap in fallback path (kittySlots > 2)', () => {
  const myHand = cards(['♠A', '♦A', '♣2']);
  // 11 unseens, 8 needed (2 each) -> 3 kitty slots (triggers fallback path)
  const unseens = cards(['♥Q', '♥9', '♥4', '♦K', '♦5', '♦3', '♣9', '♣4', '♣3', '♠7', '♠5']);
  const voids: Array<Record<string, boolean>> = [{}, { '♠': true }, {}, {}, {}];
  const baseInput = {
    mySeat: 0,
    myHand,
    otherSeats: [1, 2, 3, 4],
    handCounts: [2, 2, 2, 2],
    unseens,
    voids,
    suitWeights: Array.from({ length: 5 }, () => ({ '♣': 1, '♦': 1, '♥': 1, '♠': 1 })),
    deputyProbs: [0, 0, 1, 0, 0],
    cardSeatBias: {},
    callCardId: null,
    callAlreadyRevealed: true,
  };

  const allKeys: string[] = [];
  for (let shardIndex = 0; shardIndex < 4; shardIndex++) {
    const worlds = enumerateEndgameWorlds(baseInput, 128, 12000, { shardIndex, shardCount: 4 });
    assert.ok(worlds && worlds.length > 0);
    const sum = worlds!.reduce((s, w) => s + w.weight, 0);
    assert.ok(Math.abs(sum - 1) < 1e-6);
    for (const w of worlds!) allKeys.push(worldKeyFromHands(w.hands, [1, 2, 3, 4]));
  }
  assert.equal(new Set(allKeys).size, allKeys.length, 'Fallback path shards must have 0 overlap');
});

test('when total feasible endgame worlds < shardCount, tail shards return empty endgame result without CRN or duplicate fallback', () => {
  // Construct 10-card end position (2 cards each) where strict voids allow only 2 feasible worlds!
  // Seat 1 void in ♥,♦,♣ (must take both ♠); Seat 2 void in ♠,♦,♣ (must take both ♥);
  // Seat 3 void in ♠,♥ (takes 2 of ♦/♣); Seat 4 takes the remaining 2 -> if ♦+♣ = 4 cards, wait:
  // Tighter: ♣2,♣3 unseens only for ♠? Make unseens = ['♠9','♠8','♥9','♥8','♦9','♦8','♣9','♣8']:
  // Seat 1 void ♥♦♣ -> {♠9,♠8} (1 choice)
  // Seat 2 void ♠♦♣ -> {♥9,♥8} (1 choice)
  // Seat 3 void ♠♥♦ -> {♣9,♣8} (1 choice)
  // Seat 4 gets {♦9,♦8} (1 choice) => EXACTLY 1 feasible world!
  const myHand = cards(['♠A', '♦A']);
  const playLegal = myHand;
  const contract: Contract = {
    nap: 0,
    deputy: 2,
    solo: false,
    suit: '♠',
    num: 14,
    call: cardById('♥9'),
    revealedCall: true,
  };
  const liveIds = new Set(['♠A', '♦A', '♠9', '♠8', '♥9', '♥8', '♦9', '♦8', '♣9', '♣8']);
  const playedCards: Card[] = [];
  for (const s of ['♣', '♦', '♥', '♠'] as const) {
    for (const r of ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A'] as const) {
      const id = `${s}${r}`;
      if (!liveIds.has(id)) playedCards.push(cardById(id));
    }
  }
  const baseCtx = {
    seat: 0,
    hand: myHand,
    legal: playLegal,
    trick: [],
    trickNo: 8,
    contract,
    playedCards,
    discardedKitty: [],
    voids: [
      {},
      { '♥': true, '♦': true, '♣': true },
      { '♠': true, '♦': true, '♣': true },
      { '♠': true, '♥': true, '♦': true },
      {},
    ],
    bidHistory: [{ seat: 0, num: 14, suit: '♠' }],
    points: [12, 0, 0, 0, 0],
    allianceKittyPoints: 0,
    players: Array(5).fill({ handCount: 2 }),
    params: { ...defaultStrategy(), maxThinkTimeMs: 400 },
    _shardCount: 4,
  };

  const shards = [0, 1, 2, 3].map(wIdx => evaluatePlayShard({ ...baseCtx, _workerIndex: wIdx }));
  assert.equal(shards[0].mode, 'endgame');
  assert.equal(shards[0].solvedWorlds, 1);
  for (const tailIdx of [1, 2, 3]) {
    assert.equal(shards[tailIdx].mode, 'endgame', `Tail shard ${tailIdx} must stay endgame, got ${shards[tailIdx].mode}`);
    assert.equal(shards[tailIdx].solvedWorlds, 0, `Tail shard ${tailIdx} must solve 0 worlds (not duplicate shard 0)`);
  }
  const merged = mergePlayShardResults(shards, playLegal);
  assert.ok(merged && playLegal.some(c => c.id === merged.id));
});

test('solveEndgamePIMC dynamic candidate scheduling respects tight deadline without starving tail candidates or mis-accounting timeouts', () => {
  const myHand = cards(['♠J', '♠A', '♠K', '♥3', '♦4']);
  const otherCards = cards([
    '♠10', '♠Q', '♥K', '♥9', '♥8',
    '♦A', '♦K', '♣10', '♣8', '♣9',
    '♥7', '♦9', '♦8', '♣7', '♣6',
    '♦7', '♠9', '♠8', '♥6', '♣5',
  ]);
  const live = new Set([...myHand, ...otherCards].map(c => c.id));
  const playedCards: Card[] = [];
  for (const s of ['♣', '♦', '♥', '♠'] as const) {
    for (const r of ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A'] as const) {
      const id = `${s}${r}`;
      if (!live.has(id)) playedCards.push(cardById(id));
    }
  }
  // Trick 5, 25 cards -> tight budget 200ms with 5 candidates tests dynamic per-candidate slice cleanly
  const ctx = {
    seat: 0,
    hand: myHand,
    legal: myHand,
    trick: [],
    trickNo: 5,
    contract: { nap: 0, deputy: 2, solo: false, suit: '♠', num: 15, call: cardById('♠Q'), revealedCall: true },
    playedCards,
    discardedKitty: [],
    voids: [{}, {}, {}, {}, {}],
    bidHistory: [{ seat: 0, num: 15, suit: '♠' }],
    points: [10, 0, 0, 0, 0],
    allianceKittyPoints: 0,
    players: Array(5).fill({ handCount: 5 }),
    params: defaultStrategy(),
    _diag: {} as any,
  };

  const t0 = Date.now();
  const res = solveEndgamePIMC(ctx, myHand, localRng(42), 200);
  const elapsed = Date.now() - t0;

  assert.ok(res && res.solvedWorlds >= 1, 'Expected at least 1 solved world under 200ms minimum floor');
  assert.ok(elapsed <= 280, `Expected tight deadline adherence (<= 280ms), took ${elapsed}ms`);

  // Every committed world evaluates ALL candidates (symmetric pairing, no tail candidate starvation!)
  const totals = myHand.map(c => res!.evMap[c.id].total);
  for (let i = 0; i < totals.length; i++) {
    assert.ok(totals[i] > 0, `Candidate ${myHand[i].id} was starved (total=${totals[i]})`);
  }
  // Minimum weight per world is 0.65 (when timedOut), never 0
  const minTotal = Math.min(...totals);
  const maxTotal = Math.max(...totals);
  assert.ok(minTotal >= maxTotal * 0.60, `Tail candidate weight starved too low vs head (${minTotal} vs ${maxTotal})`);
});
