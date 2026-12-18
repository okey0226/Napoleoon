import test from 'node:test';
import assert from 'node:assert/strict';

import { SUITS, cardById, defaultStrategy, type Contract, type TrickEntry } from './constants.ts';
import {
  chooseCardToPlay,
  decideNextBid,
  evaluatePlayShard,
} from './ai-tactics.ts';
import {
  getPrunedLegalForMCTS,
  shouldDeputyRevealCalledCard17Plus,
} from './trick-analysis.ts';
import {
  buildBeliefModel,
  grandmasterChooseCard,
  sampleConstrainedWorld,
  solveEndgamePIMC,
} from './ai-superhuman.ts';
import { dealAuctionConditionedFourHands } from './ai-precision.ts';
import {
  evaluateOnlinePlayMultiShard,
  shutdownOnlineBotPool,
  warmupOnlineBotPool,
} from './online-bot-ai.ts';
import {
  PROPAGATED_SWITCH_KEYS,
  applyAllStrictPlayGuards,
  applyStrictFollowGuards,
  applyStrictLeadGuards,
  isCalledAceSame2GuardActive,
  isNTDeputyMightyHoldActive,
  shouldSuppressDeputyRevealForRotationCover,
} from './strict-play-guards.ts';

function withFlags(flags: Record<string, unknown>, fn: () => void) {
  const g = globalThis as Record<string, unknown>;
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

async function withFlagsAsync(flags: Record<string, unknown>, fn: () => Promise<void>) {
  const g = globalThis as Record<string, unknown>;
  const saved: Array<{ key: string; had: boolean; val: unknown }> = [];
  for (const [key, val] of Object.entries(flags)) {
    saved.push({ key, had: Object.prototype.hasOwnProperty.call(g, key), val: g[key] });
    g[key] = val;
  }
  try {
    await fn();
  } finally {
    for (const s of saved) {
      if (s.had) g[s.key] = s.val;
      else delete g[s.key];
    }
  }
}

function cards(ids: string[]) {
  return ids.map(cardById);
}

test('Conditioning Fix1 & Fix2: round isolation ignores stale round bids and void guard never places cards into void suits', () => {
  const staleBids = [
    { seat: 1, num: 15, suit: '♥' as const, intent: 'ROLE_APPEAL', round: 1 },
    { seat: 2, num: 14, suit: '♣' as const, round: 1 },
    { seat: 3, num: 16, suit: '♠' as const, round: 2 },
  ];
  const myHand = cards(['♠A', '♠K', '♠Q', '♥9', '♥4', '♣7', '♣5', '♦6']);
  const played = cards([
    '♦A', '♦K', '♣A', '♣K', '♥A', '♥K', '♠2', '♠3', '♦2', '♦3',
    '♣2', '♣3', '♥2', '♥3', '♠4', '♠5', '♦4', '♦5',
  ]);
  const voids: Array<Record<string, boolean>> = [{}, { '♠': true }, { '♥': true, '♦': true }, { '♣': true }, {}];
  const contract: Contract = { nap: 0, deputy: -1, solo: false, suit: '♠', num: 15, call: cardById('♠J'), revealedCall: false };
  const ctxRound2 = {
    seat: 0,
    hand: myHand,
    playedCards: played,
    discardedKitty: [],
    trick: [],
    trickNo: 4,
    contract,
    bidHistory: staleBids,
    round: 2,
    voids,
    players: Array(5).fill({ handCount: 6 }),
  };
  const belief = buildBeliefModel(ctxRound2);

  // Round-1 ♥ appeal by seat 1 must be ignored when ctx.round === 2
  assert.equal(belief.deputyProbs[0], 0);
  const sumProbs = belief.deputyProbs.reduce((s, x) => s + x, 0);
  assert.ok(Math.abs(sumProbs - 1) < 1e-6);

  // Round 1 vs Round 2 isolation inside dealAuctionConditionedFourHands
  const seen = new Set(myHand.map(c => c.id));
  const pool42 = SUITS.flatMap(s =>
    ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A']
      .map(r => cardById(`${s}${r}`))
      .filter(c => !seen.has(c.id)),
  );
  const pool40 = pool42.slice(0, 40);
  let state = 1234567;
  const rng = () => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return state / 4294967296;
  };
  const dealR2 = dealAuctionConditionedFourHands(pool40, rng, '♠', {
    bidHistory: [{ seat: 1, num: 13, suit: '♥', intent: 'ROLE_APPEAL', round: 1 }],
    napSeat: 0,
    round: 2,
  });
  assert.equal(dealR2.length, 4);
  for (const h of dealR2) assert.equal(h.length, 10);

  // Fix 2: sampleConstrainedWorld never places cards into known void suits across 25 worlds
  for (let i = 0; i < 25; i++) {
    const hands = sampleConstrainedWorld(belief, rng, contract);
    for (const s of [1, 2, 3, 4]) {
      assert.equal(hands[s].length, 6);
      for (const c of hands[s]) {
        assert.equal(!!voids[s]?.[c.suit], false, `Seat ${s} must not receive void suit ${c.suit}`);
      }
    }
  }
});

test('__SAME2_ROLECARD_GUARD: excludes exact role cards & Aces onto ally live Same-2, keeps general faces allowed, respects rollback & rescue', () => {
  const contract: Contract = {
    nap: 0,
    deputy: 2,
    solo: false,
    suit: '♠',
    num: 15,
    call: cardById('♥Q'),
    revealedCall: true,
  };
  // Seat 2 (Deputy) following Nap's live ♥2 on trickNo=2, holding ♥Q (role), ♥A (Ace), ♥K (general face), ♥7 (spot)
  const hand = cards(['♥Q', '♥A', '♥K', '♥7', '♣5', '♦6']);
  const legal = cards(['♥Q', '♥A', '♥K', '♥7']);
  const trick: TrickEntry[] = [{ seat: 0, card: cardById('♥2') }];
  const ctx = {
    seat: 2,
    hand,
    legal,
    trick,
    trickNo: 2,
    contract,
    playedCards: [],
    discardedKitty: [],
    voids: [{}, {}, {}, {}, {}],
    points: [2, 0, 0, 0, 0],
    allianceKittyPoints: 0,
    players: Array(5).fill({ handCount: 6 }),
    params: { ...defaultStrategy(), maxThinkTimeMs: 120 },
  };

  // Strict guard removes ♥Q & ♥A while keeping ♥K (general face -> stays OFF/unblocked!) & ♥7
  const filtered = applyStrictFollowGuards(ctx, legal);
  assert.deepEqual(filtered.map(c => c.id), ['♥K', '♥7']);

  // Stage 1 and Live shard (with Candidate-preservation A active) must NOT restore ♥Q or ♥A
  const stage1 = getPrunedLegalForMCTS(ctx);
  assert.equal(stage1.some(c => c.id === '♥Q' || c.id === '♥A'), false);

  const shard = evaluatePlayShard(ctx);
  assert.equal(shard.playableIds.includes('♥Q'), false);
  assert.equal(shard.playableIds.includes('♥A'), false);
  assert.ok(shard.playableIds.includes('♥K') || shard.playableIds.includes('♥7'));

  // Even when only ♥Q + ♥7 exist (candidate preservation A tries to restore collapsed single move), ♥Q stays excluded
  const twoCtx = { ...ctx, legal: cards(['♥Q', '♥7']), hand: cards(['♥Q', '♥7', '♣5', '♦6']) };
  const twoShard = evaluatePlayShard(twoCtx);
  assert.equal(twoShard.mode, 'forced');
  assert.equal(twoShard.cardId, '♥7');

  // Fallback & Rollouts never pick ♥Q / ♥A
  assert.notEqual(chooseCardToPlay(twoCtx)?.id, '♥Q');
  assert.notEqual(
    grandmasterChooseCard(2, twoCtx.hand, twoCtx.legal, trick, 2, contract, [2, 0, 0, 0, 0], 0, twoCtx.voids, null).id,
    '♥Q',
  );
  assert.notEqual(
    grandmasterChooseCard(2, twoCtx.hand, twoCtx.legal, trick, 2, contract, [2, 0, 0, 0, 0], 0, twoCtx.voids, null, undefined, undefined, true).id,
    '♥Q',
  );

  // Rescue condition (trickPts >= 2 && behind void in ♥) allows role/Ace rescue
  const rescueCtx = {
    ...twoCtx,
    trick: [{ seat: 0, card: cardById('♥2') }, { seat: 1, card: cardById('♥K') }, { seat: 3, card: cardById('♥J') }],
    voids: [{}, {}, {}, {}, { '♥': true }] as Array<Record<string, boolean>>,
  };
  assert.equal(applyStrictFollowGuards(rescueCtx, twoCtx.legal).length, 2);

  // Rollback __SAME2_ROLECARD_GUARD = false re-allows ♥Q in playableIds
  withFlags({ __SAME2_ROLECARD_GUARD: false }, () => {
    const offFiltered = applyStrictFollowGuards(twoCtx, twoCtx.legal);
    assert.deepEqual(offFiltered.map(c => c.id), ['♥Q', '♥7']);
    const offShard = evaluatePlayShard(twoCtx);
    assert.deepEqual(offShard.playableIds.sort(), ['♥7', '♥Q']);
  });
});

test('__CALLED_ACE_SAME2_GUARD: triggers strictly for contract.num <= 14 and NEVER for >= 15', () => {
  const c14: Contract = {
    nap: 0,
    deputy: 2,
    solo: false,
    suit: '♠',
    num: 14,
    call: cardById('♦A'),
    revealedCall: false,
  };
  const hand = cards(['♦A', '♦5', '♣8', '♥6', '♠7']);
  const legal = cards(['♦A', '♦5']);
  const trick: TrickEntry[] = [{ seat: 1, card: cardById('♦4') }];
  const ctx14 = {
    seat: 2,
    hand,
    legal,
    trick,
    trickNo: 2,
    contract: c14,
    playedCards: [],
    discardedKitty: [],
    voids: [{}, {}, {}, {}, {}],
    points: [1, 0, 0, 0, 0],
    allianceKittyPoints: 0,
    players: Array(5).fill({ handCount: 5 }),
    params: { ...defaultStrategy(), maxThinkTimeMs: 120 },
  };

  assert.equal(isCalledAceSame2GuardActive(ctx14, legal), true);
  assert.equal(shouldDeputyRevealCalledCard17Plus(ctx14, legal), null);
  assert.deepEqual(getPrunedLegalForMCTS(ctx14).map(c => c.id), ['♦5']);
  assert.equal(evaluatePlayShard(ctx14).cardId, '♦5');
  assert.equal(chooseCardToPlay(ctx14)?.id, '♦5');
  assert.equal(grandmasterChooseCard(2, hand, legal, trick, 2, c14, [1, 0, 0, 0, 0], 0, ctx14.voids, null).id, '♦5');
  assert.equal(grandmasterChooseCard(2, hand, legal, trick, 2, c14, [1, 0, 0, 0, 0], 0, ctx14.voids, null, undefined, undefined, true).id, '♦5');

  // Contract.num === 15: guard MUST NOT trigger
  const c15: Contract = { ...c14, num: 15 };
  const ctx15 = { ...ctx14, contract: c15 };
  assert.equal(isCalledAceSame2GuardActive(ctx15, legal), false);
  assert.equal(shouldDeputyRevealCalledCard17Plus(ctx15, legal)?.id, '♦A');

  // Rollback __CALLED_ACE_SAME2_GUARD = false disables guard on <= 14
  withFlags({ __CALLED_ACE_SAME2_GUARD: false }, () => {
    assert.equal(isCalledAceSame2GuardActive(ctx14, legal), false);
    assert.equal(shouldDeputyRevealCalledCard17Plus(ctx14, legal)?.id, '♦A');
  });
});

test('__NAP_URAJACK_LEAD_GUARD (§3.1): suppresses Napoleon 裏J lead in Color trickNo <= 5 unless exempted or rolled back', () => {
  const colorContract: Contract = {
    nap: 0,
    deputy: 2,
    solo: false,
    suit: '♠',
    num: 15,
    call: cardById('♥Q'),
    revealedCall: false,
  };
  const hand = cards(['♣J', '♠7', '♦6', '♥5', '♣4']);
  const legal = cards(['♣J', '♠7']);
  const ctx = {
    seat: 0,
    hand,
    legal,
    trick: [],
    trickNo: 2,
    contract: colorContract,
    playedCards: [],
    discardedKitty: [],
    voids: [{}, {}, {}, {}, {}],
    points: [2, 0, 0, 0, 0],
    allianceKittyPoints: 0,
    players: Array(5).fill({ handCount: 5 }),
    params: { ...defaultStrategy(), maxThinkTimeMs: 120 },
  };

  assert.deepEqual(applyStrictLeadGuards(ctx, legal).map(c => c.id), ['♠7']);
  assert.deepEqual(getPrunedLegalForMCTS(ctx).map(c => c.id), ['♠7']);
  const shard = evaluatePlayShard(ctx);
  assert.equal(shard.cardId, '♠7');
  assert.equal(chooseCardToPlay(ctx)?.id, '♠7');
  assert.equal(grandmasterChooseCard(0, hand, legal, [], 2, colorContract, [2, 0, 0, 0, 0], 0, ctx.voids, null).id, '♠7');
  assert.equal(grandmasterChooseCard(0, hand, legal, [], 2, colorContract, [2, 0, 0, 0, 0], 0, ctx.voids, null, undefined, undefined, true).id, '♠7');

  // Legal list never empties when ♣J is sole card
  assert.deepEqual(applyStrictLeadGuards(ctx, cards(['♣J'])).map(c => c.id), ['♣J']);

  // Exemptions: trickNo >= 6, NT contract, avoidAllTake, isTrapped, seen/held 正J, and false rollback
  assert.equal(applyStrictLeadGuards({ ...ctx, trickNo: 6 }, legal).length, 2);
  assert.equal(applyStrictLeadGuards({ ...ctx, contract: { ...colorContract, suit: 'NT' } }, legal).length, 2);
  assert.equal(applyStrictLeadGuards({ ...ctx, points: [16, 0, 0, 0, 0] }, legal).length, 2);
  assert.equal(applyStrictLeadGuards({ ...ctx, isTrapped: true }, legal).length, 2);
  assert.equal(applyStrictLeadGuards({ ...ctx, playedCards: cards(['♠J']) }, legal).length, 2);
  withFlags({ __NAP_URAJACK_LEAD_GUARD: false }, () => {
    assert.equal(applyStrictLeadGuards(ctx, legal).length, 2);
  });
});

test('__ROTATION_COVER_GUARD (§3.2): suppresses unrevealed Deputy reveal when Nap led side-suit Ace != ♠A, never K/Q, trickNo <= 7', () => {
  const c18: Contract = {
    nap: 0,
    deputy: 2,
    solo: false,
    suit: '♠',
    num: 18,
    call: cardById('♦K'),
    revealedCall: false,
  };
  const hand = cards(['♦K', '♦5', '♣8', '♥6', '♠7']);
  const legal = cards(['♦K', '♦5']);
  const ctxAce = {
    seat: 2,
    hand,
    legal,
    trick: [{ seat: 0, card: cardById('♦A') }, { seat: 1, card: cardById('♦3') }],
    trickNo: 3,
    contract: c18,
    playedCards: [],
    discardedKitty: [],
    voids: [{}, {}, {}, {}, {}],
    points: [2, 0, 0, 0, 0],
    allianceKittyPoints: 0,
    players: Array(5).fill({ handCount: 5 }),
    params: { ...defaultStrategy(), maxThinkTimeMs: 120 },
  };

  assert.equal(shouldSuppressDeputyRevealForRotationCover(ctxAce, legal), true);
  assert.equal(shouldDeputyRevealCalledCard17Plus(ctxAce, legal), null);
  assert.deepEqual(getPrunedLegalForMCTS(ctxAce).map(c => c.id), ['♦5']);
  assert.equal(evaluatePlayShard(ctxAce).cardId, '♦5');
  assert.equal(chooseCardToPlay(ctxAce)?.id, '♦5');
  assert.equal(grandmasterChooseCard(2, hand, legal, ctxAce.trick, 3, c18, [2, 0, 0, 0, 0], 0, ctxAce.voids, null).id, '♦5');
  assert.equal(grandmasterChooseCard(2, hand, legal, ctxAce.trick, 3, c18, [2, 0, 0, 0, 0], 0, ctxAce.voids, null, undefined, undefined, true).id, '♦5');

  // Never triggers on K/Q leads, ♠A lead, trickNo >= 8, revealed Deputy, or false rollback
  assert.equal(shouldSuppressDeputyRevealForRotationCover({ ...ctxAce, trick: [{ seat: 0, card: cardById('♦K') }] }, legal), false);
  assert.equal(shouldSuppressDeputyRevealForRotationCover({ ...ctxAce, trick: [{ seat: 0, card: cardById('♦Q') }] }, legal), false);
  assert.equal(shouldSuppressDeputyRevealForRotationCover({
    ...ctxAce,
    contract: { ...c18, call: cardById('♠K') },
    hand: cards(['♠K', '♠5']),
    legal: cards(['♠K', '♠5']),
    trick: [{ seat: 0, card: cardById('♠A') }],
  }, cards(['♠K', '♠5'])), false);
  assert.equal(shouldSuppressDeputyRevealForRotationCover({ ...ctxAce, trickNo: 8 }, legal), false);
  assert.equal(shouldSuppressDeputyRevealForRotationCover({ ...ctxAce, contract: { ...c18, revealedCall: true } }, legal), false);
  withFlags({ __ROTATION_COVER_GUARD: false }, () => {
    assert.equal(shouldSuppressDeputyRevealForRotationCover(ctxAce, legal), false);
  });
});

test('__NT_DEPUTY_MIGHTY_HOLD: holds ♠A on NT ♠A-call num<=16 trickNo<=5 & unseen ♥Q, preserves Nap-shadow rescue & Color', () => {
  const nt16: Contract = {
    nap: 0,
    deputy: 2,
    solo: false,
    suit: 'NT',
    num: 16,
    call: cardById('♠A'),
    revealedCall: false,
  };
  const hand = cards(['♠A', '♠8', '♥6', '♦7', '♣5']);
  const followLegal = cards(['♠A', '♠8']);
  const followCtx = {
    seat: 2,
    hand,
    legal: followLegal,
    trick: [{ seat: 1, card: cardById('♠4') }],
    trickNo: 2,
    contract: nt16,
    playedCards: [],
    discardedKitty: [],
    voids: [{}, {}, {}, {}, {}],
    points: [1, 0, 0, 0, 0],
    allianceKittyPoints: 0,
    players: Array(5).fill({ handCount: 5 }),
    params: { ...defaultStrategy(), maxThinkTimeMs: 120 },
  };
  assert.equal(isNTDeputyMightyHoldActive(followCtx, followLegal), true);
  assert.equal(shouldDeputyRevealCalledCard17Plus(followCtx, followLegal), null);
  // Candidate-preservation A (evaluatePlayShard postRestoreOnly) still keeps ♠A suppressed on <=16 unrevealed early ♠A call!
  assert.equal(evaluatePlayShard(followCtx).cardId, '♠8');
  assert.equal(chooseCardToPlay(followCtx)?.id, '♠8');

  // Lead also suppresses ♠A
  const leadCtx = { ...followCtx, legal: hand, trick: [] };
  assert.equal(applyStrictLeadGuards(leadCtx, hand).some(c => c.id === '♠A'), false);

  // Rescuing Napoleon's losing ♥Q overrides NT mighty hold cleanly
  const shadowSaveCtx = {
    ...followCtx,
    trick: [{ seat: 1, card: cardById('♠K') }, { seat: 0, card: cardById('♥Q') }],
  };
  assert.equal(isNTDeputyMightyHoldActive(shadowSaveCtx, followLegal), false);

  // Color contract and 17-20 high-bid unrevealed ♠A call unaffected
  assert.equal(isNTDeputyMightyHoldActive({ ...followCtx, contract: { ...nt16, suit: '♠' } }, followLegal), false);
  assert.equal(isNTDeputyMightyHoldActive({ ...followCtx, contract: { ...nt16, num: 17 } }, followLegal), false);

  // Explicit false rollback disables guard
  withFlags({ __NT_DEPUTY_MIGHTY_HOLD: false }, () => {
    assert.equal(isNTDeputyMightyHoldActive(followCtx, followLegal), false);
  });
});

test('__TWO_ROLE_AUCTION_APPEAL: ON by default in decideNextBid, disabled cleanly when set to false', () => {
  const twoRoleHand = cards(['♣J', '♠J', '♠A', '♠K', '♠Q', '♠9', '♠7', '♠5', '♦A', '♥K']);
  const defBid = decideNextBid(twoRoleHand, null, null, defaultStrategy(), [], { bidHistory: [], mySeat: 0 });
  assert.equal(defBid.type, 'BID');
  assert.equal(defBid.intent, 'ROLE_APPEAL');

  withFlags({ __TWO_ROLE_AUCTION_APPEAL: false }, () => {
    const offBid = decideNextBid(twoRoleHand, null, null, defaultStrategy(), [], { bidHistory: [], mySeat: 0 });
    assert.equal(offBid.type, 'BID');
    assert.notEqual(offBid.intent, 'ROLE_APPEAL');
  });
});

test('Worker propagation, __ENUM_SHARD_SPLIT, __ENDGAME_DEADLINE_DYN, and OFF-maintained guards check', async () => {
  // Confirm OFF-maintained features are absent/inactive in PROPAGATED_SWITCH_KEYS & strict guards
  const switchSet = new Set<string>(PROPAGATED_SWITCH_KEYS);
  assert.equal(switchSet.has('__STRICT_TRUMP_EXHAUST_GUARD'), false);
  assert.equal(switchSet.has('__DISCARD_V2'), false);
  assert.equal(switchSet.has('__TWO_ROLE_EARLY_REVEAL'), false);

  // Endgame shard splitting (__ENUM_SHARD_SPLIT ON vs false) with 12 unseen cards (<= 14 ceiling)
  const endHand = cards(['♠A', '♦A', '♥9']);
  const endCtx = {
    seat: 0,
    hand: endHand,
    legal: endHand,
    trick: [],
    trickNo: 7,
    contract: { nap: 0, deputy: 2, solo: false, suit: '♠' as const, num: 14, call: cardById('♥Q'), revealedCall: true },
    playedCards: cards([
      '♣A', '♣K', '♣Q', '♣J', '♣10', '♣9', '♣8', '♣7', '♣6',
      '♦K', '♦Q', '♦J', '♦10', '♦9', '♦8', '♦7', '♦6',
      '♥A', '♥K', '♥10', '♥8', '♥7', '♥6', '♥4', '♥3', '♥2',
      '♠K', '♠Q', '♠J', '♠10', '♠9', '♠8', '♠7', '♠6', '♠2',
    ]),
    discardedKitty: cards(['♣2', '♦2']),
    voids: [{}, {}, {}, {}, {}],
    points: [10, 2, 1, 1, 0],
    allianceKittyPoints: 0,
    players: Array(5).fill({ handCount: 3 }),
    params: { ...defaultStrategy(), maxThinkTimeMs: 350 },
  };
  let sSeed = 42;
  const makeTestRng = () => () => { sSeed = (sSeed * 1664525 + 1013904223) >>> 0; return sSeed / 4294967296; };
  const diag0: Record<string, any> = { solvedWorldKeys: [] };
  const diag1: Record<string, any> = { solvedWorldKeys: [] };
  solveEndgamePIMC({ ...endCtx, _workerIndex: 0, _shardCount: 4, _diag: diag0 }, endHand, makeTestRng(), 250);
  solveEndgamePIMC({ ...endCtx, _workerIndex: 1, _shardCount: 4, _diag: diag1 }, endHand, makeTestRng(), 250);
  assert.ok(diag0.solvedWorldKeys.length > 0 && diag1.solvedWorldKeys.length > 0);
  const overlapSplit = diag0.solvedWorldKeys.filter((k: string) => diag1.solvedWorldKeys.includes(k));
  assert.equal(overlapSplit.length, 0, 'With __ENUM_SHARD_SPLIT ON, distinct shards enumerate disjoint worlds');

  const diagOff0: Record<string, any> = { solvedWorldKeys: [] };
  const diagOff1: Record<string, any> = { solvedWorldKeys: [] };
  solveEndgamePIMC({ ...endCtx, __ENUM_SHARD_SPLIT: false, __ENDGAME_DEADLINE_DYN: false, _workerIndex: 0, _shardCount: 4, _diag: diagOff0 }, endHand, makeTestRng(), 250);
  solveEndgamePIMC({ ...endCtx, __ENUM_SHARD_SPLIT: false, __ENDGAME_DEADLINE_DYN: false, _workerIndex: 1, _shardCount: 4, _diag: diagOff1 }, endHand, makeTestRng(), 250);
  assert.deepEqual(diagOff0.solvedWorldKeys, diagOff1.solvedWorldKeys, 'With __ENUM_SHARD_SPLIT false, shards enumerate identical world list');

  // Worker propagation check: explicit __CALLED_ACE_SAME2_GUARD = false crosses worker boundary!
  await warmupOnlineBotPool();
  const c14: Contract = {
    nap: 0,
    deputy: 2,
    solo: false,
    suit: '♠',
    num: 14,
    call: cardById('♦A'),
    revealedCall: false,
  };
  const wHand = cards(['♦A', '♦5', '♣8', '♥6', '♠7']);
  const wLegal = cards(['♦A', '♦5']);
  const wCtx = {
    seat: 2,
    hand: wHand,
    legal: wLegal,
    trick: [{ seat: 1, card: cardById('♦4') }],
    trickNo: 2,
    contract: c14,
    playedCards: [],
    discardedKitty: [],
    voids: [{}, {}, {}, {}, {}],
    points: [1, 0, 0, 0, 0],
    allianceKittyPoints: 0,
    players: Array(5).fill({ handCount: 5 }),
    params: { ...defaultStrategy(), maxThinkTimeMs: 220 },
  };
  const wDefault = await evaluateOnlinePlayMultiShard(wCtx, { shards: 2, perShardMs: 220, maxTotalMs: 700, useWorkers: true });
  assert.equal(wDefault?.id, '♦5', 'Worker default keeps __CALLED_ACE_SAME2_GUARD ON');

  await withFlagsAsync({ __CALLED_ACE_SAME2_GUARD: false }, async () => {
    const wRollback = await evaluateOnlinePlayMultiShard(wCtx, { shards: 2, perShardMs: 220, maxTotalMs: 700, useWorkers: true });
    assert.equal(wRollback?.id, '♦A', 'Explicit false propagates cleanly to worker threads');
  });

  // Worker deadlineExpired non-retry fallback: tight maxTotalMs completes cleanly without stalling on sequential shard retries
  const deadlineStart = Date.now();
  const tightResult = await evaluateOnlinePlayMultiShard(wCtx, { shards: 4, perShardMs: 1300, maxTotalMs: 5, useWorkers: true });
  const deadlineElapsed = Date.now() - deadlineStart;
  assert.ok(tightResult && wLegal.some(c => c.id === tightResult.id), 'Tight deadline returns valid legal card');
  assert.equal(tightResult?.id, '♦5', 'Fast fallback preserves strict guard');
  assert.ok(deadlineElapsed < 600, `Tight deadline fallback must not retry full shards sequentially (took ${deadlineElapsed}ms)`);

  // Defensive parity sanity via applyAllStrictPlayGuards
  assert.ok(applyAllStrictPlayGuards(wCtx, wLegal).length >= 1);
  await shutdownOnlineBotPool();
});
