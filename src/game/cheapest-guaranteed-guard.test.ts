import test from 'node:test';
import assert from 'node:assert/strict';

import { cardById, defaultStrategy, type Contract, type TrickEntry } from './constants.ts';
import { applyCheapestGuaranteedFollowGuard } from './ai-superhuman.ts';
import { evaluatePlayShard, chooseCardWithMCTS } from './ai-tactics.ts';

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

const spadeContract: Contract = {
  nap: 0,
  deputy: 2,
  solo: false,
  suit: '♠',
  num: 15,
  call: cardById('♠A'),
  revealedCall: true,
};

test('__CHEAPEST_GUARANTEED_GUARD enforces cheapest guaranteed winner on Deputy ♣J / Napoleon ♠K / NT ♦Q regressions', () => {
  // 1) Deputy aggressive feeding regression #4: [♠J, ♣J, ♠7] -> removes ♠J, preserves cheapest guaranteed ♣J (and ♠7)
  const handTwoJacks = ['♠J', '♣J', '♠7', '♦4', '♣3'].map(cardById);
  const legalTwoJacks = ['♠J', '♣J', '♠7'].map(cardById);
  const ctxCritTwoJacks = {
    seat: 2,
    hand: handTwoJacks,
    legal: legalTwoJacks,
    trick: [{ seat: 1, card: cardById('♠Q') }, { seat: 0, card: cardById('♠8') }],
    trickNo: 5,
    contract: spadeContract,
    playedCards: ['♠2', '♦A', '♦K', '♥A', '♥K', '♣A', '♣K'].map(cardById),
    discardedKitty: [],
    voids: [{}, {}, {}, {}, {}],
    points: [9, 3, 1, 2, 0],
    allianceKittyPoints: 0,
    players: Array(5).fill({ handCount: 5 }),
    params: { ...defaultStrategy(), maxThinkTimeMs: 140 },
  };
  const res1 = applyCheapestGuaranteedFollowGuard(ctxCritTwoJacks, legalTwoJacks);
  assert.equal(res1.triggered, true);
  assert.deepEqual(res1.removedIds, ['♠J']);
  assert.deepEqual(res1.candidates.map(c => c.id), ['♣J', '♠7']);
  assert.equal(chooseCardWithMCTS(ctxCritTwoJacks)?.id, '♣J');

  // 2) Deputy/Napoleon regression #5: [♠J, ♣J, ♠K, ♠4] -> removes ♠J & ♣J, preserves cheapest guaranteed ♠K (and ♠4)
  const handNapK = ['♠J', '♣J', '♠K', '♠4', '♦3'].map(cardById);
  const legalNapK = ['♠J', '♣J', '♠K', '♠4'].map(cardById);
  const ctxNapCritK = {
    ...ctxCritTwoJacks,
    seat: 0,
    hand: handNapK,
    legal: legalNapK,
    trick: [{ seat: 1, card: cardById('♠Q') }],
    playedCards: ['♠A', '♠2', '♦A', '♦K', '♥A', '♥K', '♣A', '♣K'].map(cardById),
  };
  const res2 = applyCheapestGuaranteedFollowGuard(ctxNapCritK, legalNapK);
  assert.equal(res2.triggered, true);
  assert.deepEqual(res2.removedIds.sort(), ['♠J', '♣J'].sort());
  assert.deepEqual(res2.candidates.map(c => c.id), ['♠K', '♠4']);
  assert.equal(chooseCardWithMCTS(ctxNapCritK)?.id, '♠K');

  // 3) NT critical follow [♦A, ♦K, ♦Q] -> removes ♦A & ♦K, leaves ♦Q!
  const ntContract: Contract = {
    nap: 0,
    deputy: 2,
    solo: false,
    suit: 'NT',
    num: 14,
    call: cardById('♣A'),
    revealedCall: true,
  };
  const ctxNtAKQ = {
    seat: 0,
    hand: ['♦A', '♦K', '♦Q', '♥3'].map(cardById),
    legal: ['♦A', '♦K', '♦Q'].map(cardById),
    trick: [{ seat: 1, card: cardById('♦8') }],
    trickNo: 6,
    contract: ntContract,
    playedCards: ['♦2', '♦J', '♦10', '♥A', '♣A', '♠K'].map(cardById),
    discardedKitty: [],
    voids: [{}, {}, {}, {}, {}],
    points: [9, 3, 2, 2, 1],
    allianceKittyPoints: 0,
    players: Array(5).fill({ handCount: 4 }),
    params: { ...defaultStrategy(), maxThinkTimeMs: 140 },
  };
  const res3 = applyCheapestGuaranteedFollowGuard(ctxNtAKQ, ctxNtAKQ.legal);
  assert.equal(res3.triggered, true);
  assert.deepEqual(res3.candidates.map(c => c.id), ['♦Q']);
  assert.equal(chooseCardWithMCTS(ctxNtAKQ)?.id, '♦Q');

  // 3b) NT critical [♠A, ♠K, ♠4] with ♥Q unseen -> strips ♠A even though ♥Q is unseen, saving Mighty!
  const ctxNtAKUnseenHQ = {
    seat: 2,
    hand: ['♠A', '♠K', '♠4', '♦5', '♣3'].map(cardById),
    legal: ['♠A', '♠K', '♠4'].map(cardById),
    trick: [{ seat: 1, card: cardById('♠Q') }],
    trickNo: 5,
    contract: { ...ntContract, call: cardById('♠A') },
    playedCards: ['♠2', '♦A', '♦K', '♥A', '♥K', '♣A', '♣K'].map(cardById),
    discardedKitty: [],
    voids: [{}, {}, {}, {}, {}],
    points: [9, 3, 1, 2, 0],
    allianceKittyPoints: 0,
    players: Array(5).fill({ handCount: 5 }),
    params: { ...defaultStrategy(), maxThinkTimeMs: 140 },
  };
  const res3b = applyCheapestGuaranteedFollowGuard(ctxNtAKUnseenHQ, ctxNtAKUnseenHQ.legal);
  assert.equal(res3b.triggered, true);
  assert.deepEqual(res3b.removedIds, ['♠A']);
  assert.deepEqual(res3b.candidates.map(c => c.id), ['♠K', '♠4']);
  assert.equal(chooseCardWithMCTS(ctxNtAKUnseenHQ)?.id, '♠K');

  // 4) Explicit disable rollback stops cheapest-guaranteed guard filtering
  withFlag('__CHEAPEST_GUARANTEED_GUARD', false, () => {
    const resOff = applyCheapestGuaranteedFollowGuard(ctxCritTwoJacks, legalTwoJacks);
    assert.equal(resOff.triggered, false);
    assert.deepEqual(resOff.candidates.map(c => c.id), ['♠J', '♣J', '♠7']);
    const shardOff = evaluatePlayShard(ctxCritTwoJacks);
    assert.deepEqual(shardOff.playableIds.sort(), ['♠7', '♠J', '♣J'].sort());
  });
});

test('__CHEAPEST_GUARANTEED_GUARD non-firing conditions: non-critical, ally winning, Alliance seat, 5th seat, 1 guaranteed, or unrevealed call', () => {
  const baseHand = ['♠J', '♣J', '♠7'].map(cardById);
  const trick: TrickEntry[] = [{ seat: 1, card: cardById('♠Q') }, { seat: 0, card: cardById('♠8') }];
  const played = ['♠2', '♦A', '♦K', '♥A', '♥K', '♣A', '♣K'].map(cardById);

  // 1) Non-critical (ally points well below threshold)
  const nonCrit = applyCheapestGuaranteedFollowGuard({
    seat: 2,
    hand: baseHand,
    legal: baseHand,
    trick,
    trickNo: 5,
    contract: spadeContract,
    playedCards: played,
    points: [9, 0, 1, 0, 0],
    allianceKittyPoints: 0,
    voids: [{}, {}, {}, {}, {}],
  }, baseHand);
  assert.equal(nonCrit.triggered, false);

  // 2) Ally already winning critical trick (Napoleon played ♠K and sits behind nobody winning)
  const allyWin = applyCheapestGuaranteedFollowGuard({
    seat: 2,
    hand: baseHand,
    legal: baseHand,
    trick: [{ seat: 1, card: cardById('♠Q') }, { seat: 0, card: cardById('♠J') }],
    trickNo: 5,
    contract: spadeContract,
    playedCards: played,
    points: [9, 3, 1, 2, 0],
    allianceKittyPoints: 0,
    voids: [{}, {}, {}, {}, {}],
  }, baseHand);
  assert.equal(allyWin.triggered, false);

  // 3) Alliance seat -> never fires
  const alliance = applyCheapestGuaranteedFollowGuard({
    seat: 1,
    hand: baseHand,
    legal: baseHand,
    trick: [{ seat: 0, card: cardById('♠Q') }],
    trickNo: 5,
    contract: spadeContract,
    playedCards: played,
    points: [9, 3, 1, 2, 0],
    allianceKittyPoints: 0,
    voids: [{}, {}, {}, {}, {}],
  }, baseHand);
  assert.equal(alliance.triggered, false);

  // 4) 5th seat (enemiesBehind.length === 0) -> never fires
  const fifthSeat = applyCheapestGuaranteedFollowGuard({
    seat: 2,
    hand: baseHand,
    legal: baseHand,
    trick: [
      { seat: 3, card: cardById('♠5') },
      { seat: 4, card: cardById('♠6') },
      { seat: 0, card: cardById('♠8') },
      { seat: 1, card: cardById('♠Q') },
    ],
    trickNo: 5,
    contract: spadeContract,
    playedCards: played,
    points: [9, 3, 1, 2, 0],
    allianceKittyPoints: 0,
    voids: [{}, {}, {}, {}, {}],
  }, baseHand);
  assert.equal(fifthSeat.triggered, false);

  // 5) Cheapest guaranteed winner is unrevealed called card -> skipped for stealth safety
  const unrevCallCheapest = applyCheapestGuaranteedFollowGuard({
    seat: 2,
    hand: baseHand,
    legal: baseHand,
    trick,
    trickNo: 5,
    contract: { ...spadeContract, call: cardById('♣J'), revealedCall: false },
    playedCards: played,
    points: [9, 3, 1, 2, 0],
    allianceKittyPoints: 0,
    voids: [{}, {}, {}, {}, {}],
  }, baseHand);
  assert.equal(unrevCallCheapest.triggered, false);

  // 6) Only 1 guaranteed winner ([♠J, ♠9, ♠7] when ♣J unseen) -> does not fire
  const oneGuar = applyCheapestGuaranteedFollowGuard({
    seat: 2,
    hand: ['♠J', '♠9', '♠7'].map(cardById),
    legal: ['♠J', '♠9', '♠7'].map(cardById),
    trick,
    trickNo: 5,
    contract: spadeContract,
    playedCards: played,
    points: [9, 3, 1, 2, 0],
    allianceKittyPoints: 0,
    voids: [{}, {}, {}, {}, {}],
  }, ['♠J', '♠9', '♠7'].map(cardById));
  assert.equal(oneGuar.triggered, false);
});
