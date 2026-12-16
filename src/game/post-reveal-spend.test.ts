import test from 'node:test';
import assert from 'node:assert/strict';

import { cardById, defaultStrategy, type Contract } from './constants.ts';
import { evaluatePlayShard } from './ai-tactics.ts';
import { getPrunedLegalForMCTS } from './trick-analysis.ts';
import { filterDominatedBlunders } from './ai-superhuman.ts';
import {
  applyPostRevealSpendRestoration,
  selectPostRevealSpendRepresentatives,
} from './post-reveal-spend.ts';

function withFlags(flags: Record<string, unknown>, fn: () => void) {
  const g = globalThis as any;
  const saved: Array<{ key: string; had: boolean; val: unknown }> = [];
  for (const [key, val] of Object.entries(flags)) {
    saved.push({ key, had: Object.prototype.hasOwnProperty.call(g, key), val: g[key] });
    g[key] = val;
  }
  try {
    fn();
  } finally {
    for (const s of saved) {
      if (s.had) g[s.key] = s.val;
      else delete g[s.key];
    }
  }
}

const revSpadeContract: Contract = {
  nap: 0,
  deputy: 2,
  solo: false,
  suit: '♠',
  num: 15,
  call: cardById('♠K'),
  revealedCall: true,
};

test('__POSTREVEAL_SPEND restores up to 2 S representatives (cheapest S + highest S) from S-protection-pre-applied pruned set', () => {
  // Revealed Deputy void in ♥ on Nap's ♥A; holding 3 S-cards (♠A, ♣J, ♦A) + 2 non-S spots (♦5, ♦3)
  const hand = ['♠A', '♣J', '♦A', '♦5', '♦3'].map(cardById);
  const trick = [{ seat: 0, card: cardById('♥A') }];
  const ctx = {
    seat: 2,
    hand,
    legal: hand,
    trick,
    trickNo: 2,
    contract: revSpadeContract,
    playedCards: [],
    discardedKitty: [],
    voids: [{}, {}, { '♥': true }, {}, {}] as Array<Record<string, boolean>>,
    points: [2, 0, 0, 0, 0],
    allianceKittyPoints: 0,
    players: Array(5).fill({ handCount: 5 }),
    params: { ...defaultStrategy(), maxThinkTimeMs: 120 },
  };

  const s1 = getPrunedLegalForMCTS(ctx);
  const s2 = filterDominatedBlunders({ ...ctx, legal: s1 }, s1);
  // Confirm S-protection eliminated all S-class cards (♠A, ♣J, ♦A), leaving non-S spots
  assert.deepEqual(s2.map(c => c.id), ['♦5', '♦3']);

  const reps = selectPostRevealSpendRepresentatives(['♠A', '♣J', '♦A'].map(cardById), revSpadeContract);
  assert.deepEqual(reps.map(c => c.id), ['♦A', '♠A'], 'Cheapest S (♦A) + Highest S (♠A) selected, omitting middle ♣J');

  const spend = applyPostRevealSpendRestoration(ctx, hand, s2, s2);
  assert.equal(spend.conditionMet, true);
  assert.equal(spend.triggered, true);
  assert.deepEqual(spend.restoredIds.sort(), ['♠A', '♦A']);
  assert.ok(!spend.candidates.some(c => c.id === '♣J'), 'Middle S card (♣J) must NOT be restored when 3+ S cards eliminated');

  // Also verify via evaluatePlayShard when __MIGHTY_URA_PRUNE_RESTORE is 'off'
  withFlags({ __MIGHTY_URA_PRUNE_RESTORE: 'off', __FOLLOW_FORCED_SEARCH: false }, () => {
    // Give 2 non-S cards [♦6, ♦3] with unseen ♦4 gap so stage1/2 keep >=2 non-S without collapsing
    const twoNonSHand = ['♠A', '♣J', '♦A', '♦6', '♦3'].map(cardById);
    const diag: Record<string, any> = {};
    const shard = evaluatePlayShard({
      ...ctx,
      hand: twoNonSHand,
      legal: twoNonSHand,
      _diag: diag,
    });
    assert.equal(diag.postRevealTriggered, true);
    assert.equal(shard.playableIds.length, 4); // ♦6, ♦3 + cheapest S (♦A) + highest S (♠A)
    assert.ok(shard.playableIds.includes('♦A'));
    assert.ok(shard.playableIds.includes('♠A'));
    assert.equal(shard.playableIds.includes('♣J'), false);
  });

  // Rollback check: __POSTREVEAL_SPEND = false suppresses restoration
  withFlags({ __POSTREVEVEAL_SPEND: false, __POSTREVEAL_SPEND: false }, () => {
    const resOff = applyPostRevealSpendRestoration(ctx, hand, s2, s2);
    assert.equal(resOff.triggered, false);
    assert.deepEqual(resOff.candidates.map(c => c.id), s2.map(c => c.id));
  });
});

test('__POSTREVEAL_SPEND non-firing guards: unrevealed Deputy, Napoleon, Alliance, solo, lead, or S still remaining', () => {
  const hand = ['♦A', '♣K', '♦6', '♦3'].map(cardById);
  const sPruned = ['♦6', '♦3'].map(cardById);
  const baseTrick = [{ seat: 0, card: cardById('♥A') }];

  // 1) Unrevealed Deputy
  assert.equal(
    applyPostRevealSpendRestoration(
      { seat: 2, hand, legal: hand, trick: baseTrick, contract: { ...revSpadeContract, revealedCall: false } },
      hand, sPruned, sPruned,
    ).triggered,
    false,
  );

  // 2) Napoleon seat
  assert.equal(
    applyPostRevealSpendRestoration(
      { seat: 0, hand, legal: hand, trick: baseTrick, contract: revSpadeContract },
      hand, sPruned, sPruned,
    ).triggered,
    false,
  );

  // 3) Alliance seat
  assert.equal(
    applyPostRevealSpendRestoration(
      { seat: 1, hand, legal: hand, trick: baseTrick, contract: revSpadeContract },
      hand, sPruned, sPruned,
    ).triggered,
    false,
  );

  // 4) Solo contract
  assert.equal(
    applyPostRevealSpendRestoration(
      { seat: 2, hand, legal: hand, trick: baseTrick, contract: { ...revSpadeContract, solo: true } },
      hand, sPruned, sPruned,
    ).triggered,
    false,
  );

  // 5) Lead (trick.length === 0)
  assert.equal(
    applyPostRevealSpendRestoration(
      { seat: 2, hand, legal: hand, trick: [], contract: revSpadeContract },
      hand, sPruned, sPruned,
    ).triggered,
    false,
  );

  // 6) S-class card already survived in sProtectedPruned -> non-firing
  assert.equal(
    applyPostRevealSpendRestoration(
      { seat: 2, hand, legal: hand, trick: baseTrick, contract: revSpadeContract },
      hand, ['♦A', '♦6', '♦3'].map(cardById), ['♦A', '♦6', '♦3'].map(cardById),
    ).triggered,
    false,
  );

  // 7) No non-S card in legal -> non-firing
  const allS = ['♠A', '♠J', '♣J'].map(cardById);
  assert.equal(
    applyPostRevealSpendRestoration(
      { seat: 2, hand: allS, legal: allS, trick: baseTrick, contract: revSpadeContract },
      allS, ['♣J'].map(cardById), ['♣J'].map(cardById),
    ).triggered,
    false,
  );
});
