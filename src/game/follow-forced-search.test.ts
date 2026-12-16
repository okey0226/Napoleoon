import test from 'node:test';
import assert from 'node:assert/strict';

import { cardById, defaultStrategy, type Contract, type TrickEntry } from './constants.ts';
import { evaluatePlayShard, chooseCardWithMCTS } from './ai-tactics.ts';
import { getPrunedLegalForMCTS } from './trick-analysis.ts';
import { filterDominatedBlunders } from './ai-superhuman.ts';

function withFlag(key: string, val: unknown, fn: () => void) {
  const g = globalThis as any;
  const had = Object.prototype.hasOwnProperty.call(g, key);
  const prev = g[key];
  g[key] = val;
  try {
    fn();
  } finally {
    if (had) g[key] = prev;
    else delete g[key];
  }
}

const baseContract: Contract = {
  nap: 0,
  deputy: 2,
  solo: false,
  suit: '♠',
  num: 15,
  call: cardById('♥Q'),
  revealedCall: true,
};

test('__FOLLOW_FORCED_SEARCH default ON bypasses Stage 1, Stage 2, and Same-2 follow collapses and restores full legal', () => {
  // 1) Stage 1 collapse: getPrunedLegalForMCTS collapses [♠J, ♠4] -> [♠4] onto Nap ♠A;
  //    with __FOLLOW_FORCED_SEARCH default ON, evaluatePlayShard searches both instead of returning forced!
  const napLead: TrickEntry[] = [{ seat: 0, card: cardById('♠A') }];
  const hand = ['♠J', '♠4', '♦5', '♦6', '♣5', '♣7', '♥4', '♥7'].map(cardById);
  const legal = ['♠J', '♠4'].map(cardById);
  const stage1Pruned = getPrunedLegalForMCTS({
    seat: 2,
    hand,
    legal,
    trick: napLead,
    trickNo: 1,
    contract: baseContract,
    playedCards: [],
    discardedKitty: [],
    voids: [{}, {}, {}, {}, {}],
    points: [2, 0, 0, 0, 0],
    allianceKittyPoints: 0,
  });
  assert.deepEqual(stage1Pruned.map(c => c.id), ['♠4']);

  const diag1: Record<string, any> = {};
  const shard1 = evaluatePlayShard({
    seat: 2,
    hand,
    legal,
    trick: napLead,
    trickNo: 1,
    contract: baseContract,
    playedCards: [],
    discardedKitty: [],
    voids: [{}, {}, {}, {}, {}],
    points: [2, 0, 0, 0, 0],
    allianceKittyPoints: 0,
    players: Array(5).fill({ handCount: 8 }),
    params: { ...defaultStrategy(), maxThinkTimeMs: 120 },
    _diag: diag1,
  });
  assert.notEqual(shard1.mode, 'forced');
  assert.equal(diag1.followForcedRestored, 'stage1');
  assert.deepEqual(shard1.playableIds.sort(), ['♠4', '♠J']);

  // Explicit disable restores Stage 1 forced collapse
  withFlag('__FOLLOW_FORCED_SEARCH', false, () => {
    const diagOff: Record<string, any> = {};
    const shardOff = evaluatePlayShard({
      seat: 2,
      hand,
      legal,
      trick: napLead,
      trickNo: 1,
      contract: baseContract,
      playedCards: [],
      discardedKitty: [],
      voids: [{}, {}, {}, {}, {}],
      points: [2, 0, 0, 0, 0],
      allianceKittyPoints: 0,
      players: Array(5).fill({ handCount: 8 }),
      params: { ...defaultStrategy(), maxThinkTimeMs: 120 },
      _diag: diagOff,
    });
    assert.equal(shardOff.mode, 'forced');
    assert.equal(shardOff.cardId, '♠4');
    assert.equal(diagOff.collapseStage, 'stage1_forced');
  });

  // 2) Stage 2 collapse: filterDominatedBlunders collapses [♦K, ♦4] -> [♦4] while rawPlayableLegal stays length 2
  const stage2Hand = ['♦K', '♦4', '♣8', '♣3', '♥Q', '♥4', '♠5', '♠3'].map(cardById);
  const stage2Legal = ['♦K', '♦4'].map(cardById);
  const stage2Ctx = {
    seat: 1,
    hand: stage2Hand,
    legal: stage2Legal,
    trick: [{ seat: 0, card: cardById('♦A') }],
    trickNo: 2,
    contract: { nap: 0, deputy: 1, solo: false, suit: '♥' as const, num: 15, call: cardById('♥Q'), revealedCall: false },
    playedCards: ['♥A', '♥K'].map(cardById),
    discardedKitty: [],
    voids: [{}, {}, {}, {}, {}],
    points: [2, 0, 1, 0, 0],
    allianceKittyPoints: 0,
    players: Array(5).fill({ handCount: 8 }),
    params: { ...defaultStrategy(), maxThinkTimeMs: 120 },
  };
  const raw2 = getPrunedLegalForMCTS(stage2Ctx);
  assert.equal(raw2.length, 2);
  const after2 = filterDominatedBlunders({ ...stage2Ctx, legal: raw2 }, raw2);
  assert.deepEqual(after2.map(c => c.id), ['♦4']);

  const diag2: Record<string, any> = {};
  const shard2 = evaluatePlayShard({ ...stage2Ctx, _diag: diag2 });
  assert.notEqual(shard2.mode, 'forced');
  assert.equal(diag2.followForcedRestored, 'stage2');
  assert.deepEqual(shard2.playableIds.sort(), ['♦4', '♦K']);

  withFlag('__FOLLOW_FORCED_SEARCH', false, () => {
    const diag2Off: Record<string, any> = {};
    const shard2Off = evaluatePlayShard({ ...stage2Ctx, _diag: diag2Off });
    assert.equal(shard2Off.mode, 'forced');
    assert.equal(shard2Off.cardId, '♦4');
    assert.equal(diag2Off.collapseStage, 'stage2_forced');
  });

  // 3) Same-2 safe follow collapse: enemy leads ♦2 on trickNo >= 1 -> bypassed when default ON, forced when OFF
  const sameTwoHand = ['♦9', '♦4', '♣5', '♣6', '♥4', '♥7', '♠5', '♠6'].map(cardById);
  const sameTwoLegal = ['♦9', '♦4'].map(cardById);
  const sameTwoTrick: TrickEntry[] = [{ seat: 0, card: cardById('♦2') }];
  const sameTwoCtx = {
    seat: 3,
    hand: sameTwoHand,
    legal: sameTwoLegal,
    trick: sameTwoTrick,
    trickNo: 2,
    contract: baseContract,
    playedCards: [],
    discardedKitty: [],
    voids: [{}, {}, {}, {}, {}],
    points: [2, 0, 1, 0, 0],
    allianceKittyPoints: 0,
    players: Array(5).fill({ handCount: 8 }),
    params: { ...defaultStrategy(), maxThinkTimeMs: 120 },
  };
  const diagS2: Record<string, any> = {};
  const shardS2 = evaluatePlayShard({ ...sameTwoCtx, _diag: diagS2 });
  assert.notEqual(shardS2.mode, 'forced');
  assert.equal(diagS2.followForcedRestored, 'same_two');
  assert.deepEqual(shardS2.playableIds.sort(), ['♦4', '♦9']);

  withFlag('__FOLLOW_FORCED_SEARCH', false, () => {
    const diagS2Off: Record<string, any> = {};
    const shardS2Off = evaluatePlayShard({ ...sameTwoCtx, _diag: diagS2Off });
    assert.equal(shardS2Off.mode, 'forced');
    assert.equal(diagS2Off.collapseStage, 'same_two_forced');
  });
});

test('__FOLLOW_FORCED_SEARCH does not fire on lead (trick.length === 0) or single-legal plays', () => {
  const hand = ['♦A', '♦K', '♣4'].map(cardById);
  const diagLead: Record<string, any> = {};
  const shardLead = evaluatePlayShard({
    seat: 1,
    hand,
    legal: ['♦A', '♣4'].map(cardById),
    trick: [],
    trickNo: 1,
    contract: baseContract,
    playedCards: [],
    discardedKitty: [],
    voids: [{}, {}, {}, {}, {}],
    points: [2, 0, 1, 0, 0],
    allianceKittyPoints: 0,
    players: Array(5).fill({ handCount: 3 }),
    params: { ...defaultStrategy(), maxThinkTimeMs: 120 },
    _diag: diagLead,
  });
  // Lead does not activate follow-only restoration
  assert.equal(diagLead.followForcedRestored, undefined);
  assert.ok(shardLead.playableIds.length >= 1);

  const single = chooseCardWithMCTS({
    seat: 1,
    hand: ['♣4'].map(cardById),
    legal: ['♣4'].map(cardById),
    trick: [{ seat: 0, card: cardById('♣A') }],
    trickNo: 5,
    contract: baseContract,
    playedCards: [],
    voids: [{}, {}, {}, {}, {}],
    points: [0, 0, 0, 0, 0],
  });
  assert.equal(single?.id, '♣4');
});
