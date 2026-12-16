import test from 'node:test';
import assert from 'node:assert/strict';

import { buildDeck, cardById, defaultStrategy, legalCardsFor } from './constants.ts';
import type { TrickEntry } from './constants.ts';
import { normalizeBotStrategy } from './ai-self-learn.ts';
import {
  evaluateOnlineBidAsync,
  evaluateOnlineCallAsync,
  evaluateOnlineDiscardAsync,
  evaluateOnlinePlayMultiShard,
  getOnlineBotPoolStats,
  isOnlineSoloForced,
  shutdownOnlineBotPool,
  warmupOnlineBotPool,
} from './online-bot-ai.ts';
import type { RoundTrickLog } from './stats.ts';
import { chooseDeputyCall, chooseDiscard, determineRole } from './ai-tactics.ts';
import {
  createMatchState,
  applyGreenRedraw,
  applyAuctionAction,
  applyDiscard,
  applyDeputyCall,
  applyPlayCard,
  advanceAfterTrick,
  declareEarlyWin,
  isSoloForced,
} from './engine.ts';

test('normalizeBotStrategy restores degraded persisted weights to full search & tactical precision', () => {
  const base = defaultStrategy();
  const degraded = {
    ...base,
    mctsSimulations: 120,
    maxThinkTimeMs: 650,
    bidTimeBudgetMs: 300,
    bidMaxSamples: 40,
    endgameTrickThreshold: 3,
    endgameMaxCombinations: 1000,
    deputyRoleThreshold1: 8.6,
    napRoleThreshold1: 18.0,
    bayesDecay: 0.75,
    deputyOvertrumpPenalty: 1.5,
    goldenFormationBonus: 1.0,
    mctsRave: false,
    bidRolloutRealPolicyRate: 0.2,
  };

  const normalized = normalizeBotStrategy(degraded);
  assert.ok(normalized.mctsSimulations >= 480);
  assert.ok((normalized.mctsNodeBudget ?? 0) >= 60000);
  assert.ok(normalized.maxThinkTimeMs >= 3200);
  assert.ok(normalized.bidTimeBudgetMs >= 1400);
  assert.ok(normalized.bidMaxSamples >= 180);
  assert.ok((normalized.endgameTrickThreshold ?? 0) >= 5);
  assert.ok((normalized.endgameMaxCombinations ?? 0) >= 250000);
  assert.equal(normalized.deputyRoleThreshold1, base.deputyRoleThreshold1);
  assert.equal(normalized.napRoleThreshold1, base.napRoleThreshold1);
  assert.ok((normalized.bayesDecay ?? 0) >= 0.95);
  assert.ok((normalized.deputyOvertrumpPenalty ?? 0) >= 4.0);
  assert.ok((normalized.goldenFormationBonus ?? 0) >= 3.0);
  assert.equal(normalized.mctsRave, true);
  assert.equal(normalized.bidRolloutRealPolicyRate, 1.0);
});

test('isOnlineSoloForced matches engine isSoloForced parity in All-Last', () => {
  // Case A (5th+4th) > 20 BUT Case C (5th+1st/2nd/3rd, gap 50 -> min 21? No, gap 40 -> 19) IS achievable -> solo NOT forced!
  const teamCapableScores = [-120, -80, 50, 75, 75];
  assert.equal(isOnlineSoloForced(teamCapableScores, 1, 10, 0), false);

  // Both Case A and Case C exceed 20 (gap between 5th and 4th = 50 -> 12+ceil(50/6)=21 > 20) -> solo forced!
  const scores = [-60, -10, 20, 25, 25];
  assert.equal(isOnlineSoloForced(scores, 1, 10, 0), true);
  assert.equal(isOnlineSoloForced(scores, 1, 9, 0), false);
  assert.equal(isOnlineSoloForced(scores, 1, 10, 1), false);

  const state = createMatchState(['P0', 'COM1', 'COM2', 'COM3', 'COM4'], [false, true, true, true, true]);
  const s10 = {
    ...state,
    round: 10,
    matchScores: scores,
    contract: {
      nap: 0,
      suit: '♠' as const,
      num: 16,
      call: null,
      solo: false,
      deputy: -1,
      revealedCall: false,
    },
  };
  assert.equal(isOnlineSoloForced(scores, 1, 10, 0), isSoloForced(s10));

  const s10TeamOk = { ...s10, matchScores: teamCapableScores };
  assert.equal(isSoloForced(s10TeamOk), false);
  assert.equal(isOnlineSoloForced(teamCapableScores, 1, 10, 0), isSoloForced(s10TeamOk));
});

test('evaluateOnlinePlayMultiShard runs multi-shard search ignoring stale experience cache', async () => {
  const hand = ['♠A', '♠K', '♠Q', '♥A', '♥9', '♣K', '♣7', '♦8'].map(cardById);
  const trick = [
    { seat: 2, card: cardById('♥10') },
    { seat: 3, card: cardById('♥4') },
    { seat: 4, card: cardById('♥5') },
    { seat: 0, card: cardById('♥Q') },
  ];
  const legal = legalCardsFor(hand, trick, 2);
  const poisonedExperience = {
    stateCache: {
      fake: { card_win_rates: JSON.stringify({ '♥9': 0.99 }), samples: 999, generation: 99 },
    },
  };

  const chosen = await evaluateOnlinePlayMultiShard(
    {
      hand,
      legal,
      trick,
      trickNo: 2,
      contract: {
        nap: 0,
        suit: '♠',
        num: 14,
        call: cardById('♣J'),
        solo: false,
        deputy: 2,
        revealedCall: true,
      },
      playedCards: [],
      voids: [{}, {}, {}, {}, {}],
      bidHistory: [],
      seat: 1,
      deputy: -1,
      openKitty: [],
      discardedKitty: [],
      isMySideNap: false,
      isCurrentNapWinning: true,
      isRevealed: true,
      isNapLeading: false,
      lastSeat: true,
      params: defaultStrategy(),
      call: cardById('♣J'),
      points: [2, 0, 0, 0, 0],
      allianceKittyPoints: 0,
      currentNapPoints: 2,
      experience: poisonedExperience,
      players: [{ handCount: 8 }, { handCount: 8 }, { handCount: 7 }, { handCount: 7 }, { handCount: 7 }],
      round: 1,
      matchScores: [0, 0, 0, 0, 0],
    },
    { shards: 3, perShardMs: 120, maxTotalMs: 450, yieldBetweenShards: true },
  );

  assert.ok(chosen);
  assert.ok(legal.some(c => c.id === chosen.id));
  // 5th seat Alliance holding ♥A and ♥9 against Napoleon's ♥Q + ♥10 wins 2 faces cleanly with ♥A
  assert.equal(chosen.id, '♥A');
});

test('engine records exact per-trick roundTrickLogs in play order and stops cleanly on declareEarlyWin', () => {
  const deck = buildDeck();
  let state = createMatchState(['P0', 'COM1', 'COM2', 'COM3', 'COM4'], [false, true, true, true, true]);
  // Re-deal deterministic non-green deck (buildDeck order guarantees faces in every seat)
  state = applyGreenRedraw({ ...state, phase: 'green-prompt', greenRedraws: 0, mult: 1 }, true, deck);
  if (state.phase === 'green-prompt') {
    state = applyGreenRedraw(state, false);
  }
  state = applyAuctionAction(state, 0, { type: 'bid', num: 13, suit: '♠', solo: false });
  for (const seat of [1, 2, 3, 4, 0]) {
    state = applyAuctionAction(state, seat, { type: 'approve' });
  }
  const napHand = state.players[0].hand;
  state = applyDiscard(state, 0, [napHand[napHand.length - 1].id, napHand[napHand.length - 2].id]);
  const callCard = state.players[1].hand[0];
  state = applyDeputyCall(state, 0, callCard);

  // Play 2 full tricks
  for (let t = 0; t < 2; t++) {
    for (let k = 0; k < 5; k++) {
      const seat = state.activeSeat;
      const legal = legalCardsFor(state.players[seat].hand, state.trick, state.trickNo);
      state = applyPlayCard(state, seat, legal[0].id);
    }
    assert.equal(state.phase, 'trick-end');
    if (t === 0) {
      state = advanceAfterTrick(state);
      assert.equal(state.phase, 'play');
    } else {
      // Simulate early win right after advancing to trick 3
      state = advanceAfterTrick(state);
      state = declareEarlyWin(state, state.activeSeat);
    }
  }

  assert.equal(state.phase, 'round-result');
  assert.ok(state.lastResult);
  const trickLogs: RoundTrickLog[] = state.lastResult.roundTrickLogs ?? [];
  assert.equal(trickLogs.length, 2);
  for (let i = 0; i < 2; i++) {
    const trickLog: RoundTrickLog = trickLogs[i];
    assert.equal(trickLog.trickNo, i);
    assert.equal(trickLog.plays.length, 5);
    assert.equal(trickLog.leadSeat, trickLog.plays[0].seat);
    assert.ok(trickLog.plays.some((p: TrickEntry) => p.seat === trickLog.winner));
  }
  assert.equal(state.lastResult.roundHands?.length, 5);
});

test('chooseDeputyCall avoids ♥Q yoromeki on 13-16 bids when missing 正J/裏J and prioritizes missing Mighty/Trump-J', () => {
  // Missing 裏J (♠J) & 表A (♣A) on 13♣ while holding ♠A+♣J -> must call ♠J, never ♥Q
  const hand13Club = ['♠A', '♣J', '♣Q', '♣7', '♣4', '♠Q', '♠10', '♠4', '♦2', '♥2'].map(cardById);
  const call13Club = chooseDeputyCall(hand13Club, ['♦3', '♥5'].map(cardById), '♣', 3, 13, defaultStrategy(), null, []);
  assert.equal(call13Club.id, '♠J', `13♣ missing ♠J must not call ♥Q (got ${call13Club.id})`);

  // Missing ♠J & ♣J on 16♠ while holding ♠A -> must call ♠J (not ♠2/♠K/♥Q)
  const hand16Spade = ['♠A', '♠Q', '♠10', '♣K', '♣6', '♣2', '♥Q', '♥9', '♥3', '♦2'].map(cardById);
  const call16Spade = chooseDeputyCall(hand16Spade, ['♦3', '♦4'].map(cardById), '♠', 3, 16, defaultStrategy(), null, []);
  assert.equal(call16Spade.id, '♠J', `16♠ missing ♠J must call ♠J (got ${call16Spade.id})`);

  // Missing ♠A (Mighty) & ♦J (正J) on 14♦ -> must call ♠A or ♦J, never low EV K/2/♥Q
  const hand14Dia = ['♦K', '♦8', '♦3', '♠9', '♠3', '♣Q', '♣7', '♣6', '♥2', '♥Q'].map(cardById);
  const call14Dia = chooseDeputyCall(hand14Dia, ['♥5', '♥8'].map(cardById), '♦', 3, 14, defaultStrategy(), null, []);
  assert.ok(call14Dia.id === '♠A' || call14Dia.id === '♦J', `14♦ missing ♠A & ♦J must call ♠A or ♦J (got ${call14Dia.id})`);
});

test('maxed 6-shard friend-match search and deep discard/call rolloutBudgetMs produce legal high-precision choices', async () => {
  const hand12 = ['♠A', '♠J', '♣J', '♠K', '♠Q', '♠8', '♠4', '♥A', '♥3', '♦K', '♦4', '♣5'].map(cardById);
  const drop = chooseDiscard(hand12, '♠', { num: 16, params: defaultStrategy(), rolloutBudgetMs: 360 });
  assert.equal(drop.length, 2);
  for (const core of ['♠A', '♠J', '♣J', '♥A']) {
    assert.ok(!drop.some(c => c.id === core), `Deep discard must never drop ${core}`);
  }
  const keep10 = hand12.filter(c => !drop.some(d => d.id === c.id));
  const call = chooseDeputyCall(keep10, drop, '♠', 3, 16, defaultStrategy(), null, [], { seat: 0, rolloutBudgetMs: 320 });
  assert.ok(call && !keep10.some(c => c.id === call.id) && !drop.some(d => d.id === call.id));

  // Endgame 6-shard convergence check (Trick 7, 15 cards left -> exact enumerator finishes fast across all 6 shards)
  const playHand = ['♠J', '♠A', '♥3'].map(cardById);
  const played = [
    '♣3','♣4','♣5','♣6','♣7','♣8','♣9','♣10','♣Q','♣K','♣A','♣J',
    '♦3','♦5','♦6','♦7','♦8','♦9','♦10','♦J','♦Q','♦K','♦A','♦2',
    '♥4','♥5','♥6','♥7','♥8','♥9','♥10','♥J','♥Q','♠2','♠3','♠4','♠5',
  ].map(cardById);
  const chosen = await evaluateOnlinePlayMultiShard(
    {
      hand: playHand,
      legal: playHand,
      trick: [],
      trickNo: 7,
      contract: { nap: 0, suit: '♠', num: 15, call: cardById('♠K'), solo: false, deputy: 2, revealedCall: true },
      playedCards: played,
      discardedKitty: ['♣2', '♦4'].map(cardById),
      voids: [{}, {}, {}, {}, {}],
      bidHistory: [],
      seat: 0,
      deputy: 2,
      openKitty: [],
      isMySideNap: true,
      isCurrentNapWinning: false,
      isRevealed: true,
      isNapLeading: true,
      lastSeat: false,
      params: defaultStrategy(),
      call: cardById('♠K'),
      points: [14, 0, 0, 0, 0],
      allianceKittyPoints: 0,
      currentNapPoints: 14,
      players: [{ handCount: 3 }, { handCount: 3 }, { handCount: 3 }, { handCount: 3 }, { handCount: 3 }],
      round: 1,
      matchScores: [0, 0, 0, 0, 0],
    },
    { shards: 6, perShardMs: 750, maxTotalMs: 4800, yieldBetweenShards: true },
  );
  assert.ok(chosen && playHand.some(c => c.id === chosen.id));
});

test('online friend-match bot enforces 17+ 1st-round called-suit reveal and near-critical Deputy intervention', async () => {
  // 1) 18-bid 1st round of called suit (♠A called): Deputy reveals ♠A immediately even with unseen ♥Q
  const depHand18 = ['♠A', '♠5', '♣8', '♦4', '♥7', '♣4'].map(cardById);
  const reveal18 = await evaluateOnlinePlayMultiShard(
    {
      hand: depHand18,
      legal: ['♠A', '♠5'].map(cardById),
      trick: [{ seat: 1, card: cardById('♠4') }],
      trickNo: 1,
      contract: { nap: 0, suit: '♠', num: 18, call: cardById('♠A'), solo: false, deputy: -1, revealedCall: false },
      playedCards: [],
      discardedKitty: [],
      voids: [{}, {}, {}, {}, {}],
      bidHistory: [],
      seat: 2,
      deputy: 2,
      openKitty: [],
      isMySideNap: true,
      isCurrentNapWinning: false,
      isRevealed: false,
      isNapLeading: false,
      lastSeat: false,
      params: defaultStrategy(),
      call: cardById('♠A'),
      points: [0, 0, 0, 0, 0],
      allianceKittyPoints: 0,
      currentNapPoints: 0,
      players: Array(5).fill({ handCount: 6 }),
      round: 1,
      matchScores: [0, 0, 0, 0, 0],
    },
    { shards: 2, perShardMs: 120, maxTotalMs: 400, yieldBetweenShards: true },
  );
  assert.equal(reveal18?.id, '♠A', `Online bot must reveal called ♠A on 1st round of ♠ under 18-bid (got ${reveal18?.id})`);

  // 2) Near-critical trailing-face defeat (副官→ナポレオン): Bid 15, allyPts=3, trickPts=1, 2 trailing seats -> ♠J
  const depNearHand = ['♠J', '♠7', '♣4', '♥5'].map(cardById);
  const stopNear = await evaluateOnlinePlayMultiShard(
    {
      hand: depNearHand,
      legal: depNearHand,
      trick: [{ seat: 1, card: cardById('♦K') }, { seat: 4, card: cardById('♦6') }],
      trickNo: 4,
      contract: { nap: 0, suit: '♠', num: 15, call: cardById('♠J'), solo: false, deputy: -1, revealedCall: false },
      playedCards: ['♠2', '♦2', '♣2', '♥2'].map(cardById),
      discardedKitty: [],
      voids: [{}, {}, { '♦': true }, {}, {}],
      bidHistory: [],
      seat: 2,
      deputy: 2,
      openKitty: [],
      isMySideNap: true,
      isCurrentNapWinning: false,
      isRevealed: false,
      isNapLeading: false,
      lastSeat: false,
      params: defaultStrategy(),
      call: cardById('♠J'),
      points: [4, 2, 0, 1, 0],
      allianceKittyPoints: 0,
      currentNapPoints: 4,
      players: Array(5).fill({ handCount: 4 }),
      round: 1,
      matchScores: [0, 0, 0, 0, 0],
    },
    { shards: 2, perShardMs: 120, maxTotalMs: 400, yieldBetweenShards: true },
  );
  assert.equal(stopNear?.id, '♠J', `Online bot Deputy on near-critical trick must step in solidly with ♠J (got ${stopNear?.id})`);
});

test('worker_threads pool keeps event loop responsive, respects maxTotalMs, supports async bid/discard/call, and sequential fallback works', async () => {
  const ready = await warmupOnlineBotPool();
  const stats = getOnlineBotPoolStats();
  assert.ok(ready >= 1 && !stats.workersDisabled && stats.poolSize >= 1, `Expected active worker pool, got ${JSON.stringify(stats)}`);

  const hand = ['♠A', '♠K', '♠9', '♠4', '♥A', '♥8', '♦Q', '♦6', '♣K'].map(cardById);
  const midCtx = {
    hand,
    legal: hand,
    trick: [],
    trickNo: 1,
    contract: { nap: 0, suit: '♠', num: 14, call: cardById('♣J'), solo: false, deputy: -1, revealedCall: false },
    playedCards: [],
    discardedKitty: [],
    voids: [{}, {}, {}, {}, {}],
    bidHistory: [{ seat: 0, num: 14, suit: '♠' }],
    seat: 1,
    deputy: -1,
    openKitty: [],
    isMySideNap: false,
    isCurrentNapWinning: false,
    isRevealed: false,
    isNapLeading: false,
    lastSeat: false,
    params: defaultStrategy(),
    call: cardById('♣J'),
    points: [0, 0, 0, 0, 0],
    allianceKittyPoints: 0,
    currentNapPoints: 0,
    players: Array(5).fill({ handCount: 9 }),
    round: 1,
    matchScores: [0, 0, 0, 0, 0],
  };

  // Measure main-thread event-loop block while 4 parallel worker shards run
  let maxGapMs = 0;
  let lastTick = performance.now();
  const probe = setInterval(() => {
    const now = performance.now();
    const gap = now - lastTick - 10;
    if (gap > maxGapMs) maxGapMs = gap;
    lastTick = now;
  }, 10);

  const t0 = Date.now();
  const chosenWorker = await evaluateOnlinePlayMultiShard(midCtx, {
    shards: 4,
    perShardMs: 350,
    maxTotalMs: 1200,
    yieldBetweenShards: true,
    useWorkers: true,
  });
  const wallMs = Date.now() - t0;
  clearInterval(probe);

  assert.ok(chosenWorker && hand.some(c => c.id === chosenWorker.id));
  assert.ok(wallMs <= 1350, `Expected parallel wall-clock <= 1350ms, got ${wallMs}ms`);
  assert.ok(maxGapMs < 180, `Expected non-blocking event loop (maxGap < 180ms vs 350ms/shard sync), got ${maxGapMs.toFixed(1)}ms`);

  // Verify async bid/discard/call off-thread helpers produce valid choices
  const hand12 = ['♠A', '♠J', '♣J', '♠K', '♠Q', '♠8', '♥A', '♥4', '♦K', '♦5', '♣7', '♣3'].map(cardById);
  const hand10 = hand12.slice(0, 10);
  const role = determineRole(hand10, defaultStrategy(), []);
  const [discarded, called, bidDec] = await Promise.all([
    evaluateOnlineDiscardAsync(hand12, '♠', { num: 15, params: defaultStrategy(), seat: 0, rolloutBudgetMs: 180 }),
    evaluateOnlineCallAsync(hand10, hand12.slice(10), '♠', 15, defaultStrategy(), [], { seat: 0, rolloutBudgetMs: 150 }),
    evaluateOnlineBidAsync(hand10, { num: 12, suit: '', player: -1, solo: false }, role, defaultStrategy(), [], { bidHistory: [], mySeat: 0, round: 1, minBid: 13 }),
  ]);
  assert.equal(discarded.length, 2);
  assert.ok(called && called.id);
  assert.ok(bidDec && (bidDec.type === 'BID' || bidDec.type === 'PASS'));

  // Verify sequential fallback (useWorkers: false) respects maxTotalMs & returns legal card
  const seqChosen = await evaluateOnlinePlayMultiShard(midCtx, {
    shards: 4,
    perShardMs: 120,
    maxTotalMs: 300,
    yieldBetweenShards: true,
    useWorkers: false,
  });
  assert.ok(seqChosen && hand.some(c => c.id === seqChosen.id));

  await shutdownOnlineBotPool();
});

