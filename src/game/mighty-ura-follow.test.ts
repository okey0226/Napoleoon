import test from 'node:test';
import assert from 'node:assert/strict';

import { cardById, defaultStrategy, type Contract, type TrickEntry } from './constants.ts';
import { evaluatePlayShard } from './ai-tactics.ts';
import { getPrunedLegalForMCTS } from './trick-analysis.ts';
import { filterDominatedBlunders } from './ai-superhuman.ts';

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

test('__MIGHTY_URA_PRUNE_RESTORE: default all, on (♠A/裏J held), and off rollback behave distinctly', () => {
  // 1) NT Deputy holding [♠A, ♠10, ♠4] on 0-pt follow in ♠ -> stage 1 NT Mighty pruning strips ♠A, leaving [♠10, ♠4] (len=2)
  const ntContract: Contract = {
    nap: 0,
    deputy: 2,
    solo: false,
    suit: 'NT',
    num: 15,
    call: cardById('♠A'),
    revealedCall: true,
  };
  const handSpade = ['♠A', '♠10', '♠4', '♥7', '♥5', '♣8', '♦6', '♦3'].map(cardById);
  const legalSpade = ['♠A', '♠10', '♠4'].map(cardById);
  const trickLowSpade: TrickEntry[] = [{ seat: 1, card: cardById('♠3') }];
  const baseCtxSpade = {
    seat: 2,
    hand: handSpade,
    legal: legalSpade,
    trick: trickLowSpade,
    trickNo: 2,
    contract: ntContract,
    playedCards: ['♦A', '♦K', '♣A', '♣K'].map(cardById),
    discardedKitty: [],
    voids: [{}, {}, {}, {}, {}],
    points: [2, 0, 0, 0, 0],
    allianceKittyPoints: 0,
    players: Array(5).fill({ handCount: 8 }),
    params: { ...defaultStrategy(), maxThinkTimeMs: 120 },
  };
  const stage1 = getPrunedLegalForMCTS(baseCtxSpade);
  const stage2 = filterDominatedBlunders({ ...baseCtxSpade, legal: stage1 }, stage1);
  assert.equal(stage2.some(c => c.id === '♠A'), false, 'Pre-restore pruning strips ♠A');
  assert.ok(stage2.length >= 2, 'Leaves non-Mighty >=2 so __FOLLOW_FORCED_SEARCH does not collapse-trigger');

  // Default ('all'): ♠A is restored!
  const diagAll: Record<string, any> = {};
  const shardAll = evaluatePlayShard({ ...baseCtxSpade, _diag: diagAll });
  assert.ok(shardAll.playableIds.includes('♠A'), 'Default all mode restores pruned ♠A');
  assert.equal(diagAll.mightyUraMode, 'all');
  assert.equal(diagAll.mightyUraTriggered, true);

  // Explicit 'on' (true): ♠A held -> restores ♠A!
  withFlags({ __MIGHTY_URA_PRUNE_RESTORE: 'on', __POSTREVEAL_SPEND: false }, () => {
    const diagOn: Record<string, any> = {};
    const shardOn = evaluatePlayShard({ ...baseCtxSpade, _diag: diagOn });
    assert.ok(shardOn.playableIds.includes('♠A'), "'on' mode restores ♠A when held");
    assert.equal(diagOn.mightyUraMode, 'on');
    assert.equal(diagOn.mightyUraTriggered, true);
  });

  // Explicit 'off' (false): ♠A stays pruned when __POSTREVEAL_SPEND is also off
  withFlags({ __MIGHTY_URA_PRUNE_RESTORE: 'off', __POSTREVEAL_SPEND: false }, () => {
    const diagOff: Record<string, any> = {};
    const shardOff = evaluatePlayShard({ ...baseCtxSpade, _diag: diagOff });
    assert.equal(shardOff.playableIds.includes('♠A'), false, "'off' mode keeps ♠A pruned");
  });
});

test('__MIGHTY_URA_PRUNE_RESTORE: 裏J (same-color J) in Color contract vs non-Mighty/non-Ura hand', () => {
  // 2) Alliance holding 裏J (♣J in ♠ trump) alongside [♣6, ♣4] on locked Nap trick -> pruning strips ♣J leaving [♣6, ♣4]
  const colorContract: Contract = {
    nap: 0,
    deputy: 2,
    solo: false,
    suit: '♠',
    num: 15,
    call: cardById('♠A'),
    revealedCall: true,
  };
  const handClub = ['♣J', '♣6', '♣4', '♦7', '♥5', '♦4'].map(cardById);
  const legalClub = ['♣J', '♣6', '♣4'].map(cardById);
  const trickAllyWin = [{ seat: 3, card: cardById('♠A') }];
  const ctxUra = {
    seat: 1,
    hand: handClub,
    legal: legalClub,
    trick: trickAllyWin,
    trickNo: 2,
    contract: colorContract,
    playedCards: [],
    discardedKitty: [],
    voids: [{}, { '♠': true }, {}, {}, {}] as Array<Record<string, boolean>>,
    points: [2, 0, 0, 0, 0],
    allianceKittyPoints: 0,
    players: Array(5).fill({ handCount: 6 }),
    params: { ...defaultStrategy(), maxThinkTimeMs: 120 },
  };
  const afterStage2 = filterDominatedBlunders({ ...ctxUra, legal: getPrunedLegalForMCTS(ctxUra) }, getPrunedLegalForMCTS(ctxUra));
  assert.equal(afterStage2.some(c => c.id === '♣J'), false);

  withFlags({ __MIGHTY_URA_PRUNE_RESTORE: true }, () => {
    const shardOn = evaluatePlayShard(ctxUra);
    assert.ok(shardOn.playableIds.includes('♣J'), 'true/on restores pruned 裏J (♣J)');
  });
  withFlags({ __MIGHTY_URA_PRUNE_RESTORE: false }, () => {
    const shardOff = evaluatePlayShard(ctxUra);
    assert.equal(shardOff.playableIds.includes('♣J'), false, 'false/off keeps 裏J (♣J) pruned');
  });

  // 3) Non-♠A / non-裏J pruned card (♦A pruned leaving [♦6, ♦4]): 'on' does NOT restore ♦A, while 'all' DOES!
  const handNoMightyUra = ['♦A', '♦6', '♦4', '♣5', '♥5', '♠8'].map(cardById);
  const legalDia = ['♦A', '♦6', '♦4'].map(cardById);
  const ctxNoMighty = {
    seat: 1, // Alliance (not revealed Deputy)
    hand: handNoMightyUra,
    legal: legalDia,
    trick: [{ seat: 0, card: cardById('♦K') }, { seat: 2, card: cardById('♦10') }], // Nap + Deputy vs Alliance loser
    trickNo: 2,
    contract: colorContract,
    playedCards: ['♦Q'].map(cardById),
    discardedKitty: [],
    voids: [{}, {}, {}, {}, {}],
    points: [2, 0, 0, 0, 0],
    allianceKittyPoints: 0,
    players: Array(5).fill({ handCount: 6 }),
    params: { ...defaultStrategy(), maxThinkTimeMs: 120 },
  };
  // Force Guard 4 scenario: Nap leads ♠A, seat 1 Alliance follows with [♦A, ♦6, ♦4] (void in ♠)
  const ctxVoidGuard4 = {
    ...ctxNoMighty,
    trick: [{ seat: 0, card: cardById('♠A') }],
    voids: [{}, { '♠': true }, {}, {}, {}] as Array<Record<string, boolean>>,
  };
  const g4Stage2 = filterDominatedBlunders({ ...ctxVoidGuard4, legal: getPrunedLegalForMCTS(ctxVoidGuard4) }, getPrunedLegalForMCTS(ctxVoidGuard4));
  assert.equal(g4Stage2.some(c => c.id === '♦A'), false);

  withFlags({ __MIGHTY_URA_PRUNE_RESTORE: 'on' }, () => {
    const shardOnNo = evaluatePlayShard(ctxVoidGuard4);
    assert.equal(shardOnNo.playableIds.includes('♦A'), false, "'on' must NOT restore ♦A when neither ♠A nor 裏J is held");
  });

  const shardAllDefault = evaluatePlayShard(ctxVoidGuard4);
  assert.ok(shardAllDefault.playableIds.includes('♦A'), "default 'all' restores pruned ♦A even without ♠A/裏J");
});
