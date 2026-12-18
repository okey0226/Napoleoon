import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildBotPlaySafeContract,
  buildViewerSafeContract,
  computePublicNapPointRange,
  evaluateRoundEarlyFinish,
  getPublicDeputyCandidates,
  isPointsGuaranteedForDeclareWin,
} from './all-last-contract.ts';
import { canDeclareWin } from './ai-tactics.ts';
import { cardById } from './constants.ts';
import type { Card, Contract } from './constants.ts';
import {
  advanceAfterTrick,
  applyPlayCard,
  createMatchState,
  declareEarlyWin,
  finishRound,
  serializePublicStateForSeat,
  type MatchState,
} from './engine.ts';

const SCORES_DIFF = [-14, -4, 6, 6, 6]; // Bottom=Seat0 (-14), 4th=Seat1 (-4), 3rd=Seat2 (+6); bid=15 -> normal=15, teamed=16

function makePlayState(opts: {
  round?: number;
  mult?: number;
  matchScores?: number[];
  contract: Contract;
  hands: Card[][];
  points?: number[];
  allianceKittyPoints?: number;
  discardedKitty?: Card[];
  playedCards?: Array<Card & { seat: number }>;
  voids?: Array<Record<string, boolean>>;
  trickNo?: number;
  activeSeat?: number;
}): MatchState {
  const base = createMatchState(['P0', 'P1', 'P2', 'P3', 'P4'], [false, true, true, true, true]);
  return {
    ...base,
    round: opts.round ?? 1,
    mult: opts.mult ?? 1,
    matchScores: opts.matchScores ? [...opts.matchScores] : [0, 0, 0, 0, 0],
    phase: 'play',
    activeSeat: opts.activeSeat ?? opts.contract.nap,
    trick: [],
    trickNo: opts.trickNo ?? 8,
    contract: { ...opts.contract },
    playedCards: opts.playedCards ?? [],
    discardedKitty: opts.discardedKitty ?? [],
    allianceKittyPoints: opts.allianceKittyPoints ?? 0,
    voids: opts.voids ?? [{}, {}, {}, {}, {}],
    players: base.players.map((p, idx) => ({
      ...p,
      hand: opts.hands[idx] ? [...opts.hands[idx]] : [],
      points: opts.points?.[idx] ?? 0,
    })),
  };
}

// =====================================================================
// Acceptance Test 1: Pre-reveal earlyFinish succeeds for both sides when ALL candidates agree
// =====================================================================
test('Acceptance 1: pre-reveal earlyFinish triggers immediately for both Nap win and Alliance win when all public candidates agree', () => {
  // 1A: Napoleon alone already has 13 pts + kitty=1 (bid=13) -> ALL candidates d∈[0..4] have napPts>=13 & allyPts>=1
  assert.equal(
    evaluateRoundEarlyFinish({
      round: 1,
      mult: 1,
      matchScores: [0, 0, 0, 0, 0],
      contract: { nap: 0, suit: '♠', num: 13, bidNum: 13, solo: false, deputy: 2, revealedCall: false, call: cardById('♥K') },
      playerPoints: [13, 0, 0, 0, 0],
      allianceKittyPoints: 1,
    }),
    true,
  );

  // 1B: Alliance kitty alone = 8 pts (bid=13 -> max Nap total is 12 < 13) -> ALL candidates lose for Nap -> Alliance earlyFinish
  assert.equal(
    evaluateRoundEarlyFinish({
      round: 1,
      mult: 1,
      matchScores: [0, 0, 0, 0, 0],
      contract: { nap: 0, suit: '♠', num: 13, bidNum: 13, solo: false, deputy: 2, revealedCall: false, call: cardById('♥K') },
      playerPoints: [0, 0, 0, 0, 0],
      allianceKittyPoints: 8,
    }),
    true,
  );

  // 1C: Full engine flow (applyPlayCard -> trick-end earlyFinish -> advanceAfterTrick -> round-result) reveals real deputy & points
  const st = makePlayState({
    contract: { nap: 0, suit: '♠', num: 13, bidNum: 13, solo: false, deputy: 2, revealedCall: false, call: cardById('♦K') },
    points: [12, 0, 0, 0, 0],
    allianceKittyPoints: 1,
    hands: [
      [cardById('♠A'), cardById('♣2')],
      [cardById('♠3'), cardById('♣4')],
      [cardById('♠4'), cardById('♦K')],
      [cardById('♠5'), cardById('♣6')],
      [cardById('♠6'), cardById('♣7')],
    ],
    trickNo: 8,
    activeSeat: 0,
  });
  let cur = st;
  // Trick 8 plays non-call cards where Nap wins ♠A (+1 face -> Nap=13, kitty=1, call ♦K still unrevealed!)
  cur = applyPlayCard(cur, 0, '♠A');
  cur = applyPlayCard(cur, 1, '♠3');
  cur = applyPlayCard(cur, 2, '♠4');
  cur = applyPlayCard(cur, 3, '♠5');
  cur = applyPlayCard(cur, 4, '♠6');
  assert.equal(cur.contract?.revealedCall, false);
  assert.equal(cur.phase, 'trick-end');
  assert.equal(cur.earlyFinish, true);

  const settled = advanceAfterTrick(cur);
  assert.equal(settled.phase, 'round-result');
  assert.equal(settled.lastResult?.made, true);
  assert.equal(settled.lastResult?.deputy, 2);
  assert.equal(settled.lastResult?.points, 13);
});

// =====================================================================
// Acceptance Test 2: Candidate-split non-termination + Deputy/Solo swap invariance
// =====================================================================
test('Acceptance 2: earlyFinish, public point range, and outsider serialized views are 100% invariant to swapping secret deputy/solo', () => {
  const buildForSecret = (deputy: number, solo: boolean) => {
    const base = makePlayState({
      round: 1,
      matchScores: [0, 0, 0, 0, 0],
      contract: {
        nap: 0,
        suit: '♠',
        num: 13,
        bidNum: 13,
        effectiveNum: 13,
        solo,
        deputy,
        revealedCall: false,
        call: cardById('♦2'),
      },
      points: [6, 8, 0, 0, 0], // Nap=6, Seat1=8 -> under d=1 Nap has 14 (win); under d=2/solo Nap has 6 (ongoing)
      allianceKittyPoints: 1,
      hands: [
        [cardById('♠A'), solo ? cardById('♦2') : cardById('♣3')],
        [cardById('♠2'), deputy === 1 && !solo ? cardById('♦2') : cardById('♣4')],
        [cardById('♠3'), deputy === 2 && !solo ? cardById('♦2') : cardById('♣5')],
        [cardById('♠4'), cardById('♣6')],
        [cardById('♠5'), cardById('♣7')],
      ],
    });
    // Play a trick where Nap=0 wins nothing extra (all low cards, call ♦2 still unrevealed)
    let cur = applyPlayCard(base, 0, '♠A');
    cur = applyPlayCard(cur, 1, '♠2');
    cur = applyPlayCard(cur, 2, '♠3');
    cur = applyPlayCard(cur, 3, '♠4');
    cur = applyPlayCard(cur, 4, '♠5');
    return cur;
  };

  const sDep1 = buildForSecret(1, false);
  const sDep2 = buildForSecret(2, false);
  const sSolo = buildForSecret(0, true);

  for (const s of [sDep1, sDep2, sSolo]) {
    assert.equal(s.contract?.revealedCall, false);
    assert.equal(s.earlyFinish, false, 'Split across candidates must NOT earlyFinish regardless of who is actual deputy');
  }

  const range1 = computePublicNapPointRange({
    round: sDep1.round,
    mult: sDep1.mult,
    matchScores: sDep1.matchScores,
    contract: sDep1.contract!,
    phase: sDep1.phase,
    playerPoints: sDep1.players.map(p => p.points),
    allianceKittyPoints: sDep1.allianceKittyPoints,
    voids: sDep1.voids,
    playerHandCounts: sDep1.players.map(p => p.hand.length),
  });
  const range2 = computePublicNapPointRange({
    round: sDep2.round,
    mult: sDep2.mult,
    matchScores: sDep2.matchScores,
    contract: sDep2.contract!,
    phase: sDep2.phase,
    playerPoints: sDep2.players.map(p => p.points),
    allianceKittyPoints: sDep2.allianceKittyPoints,
    voids: sDep2.voids,
    playerHandCounts: sDep2.players.map(p => p.hand.length),
  });
  const rangeSolo = computePublicNapPointRange({
    round: sSolo.round,
    mult: sSolo.mult,
    matchScores: sSolo.matchScores,
    contract: sSolo.contract!,
    phase: sSolo.phase,
    playerPoints: sSolo.players.map(p => p.points),
    allianceKittyPoints: sSolo.allianceKittyPoints,
    voids: sSolo.voids,
    playerHandCounts: sSolo.players.map(p => p.hand.length),
  });

  // All 3 produce byte-identical range (7..15 after +1 face for ♠A)
  assert.deepEqual(range1, range2);
  assert.deepEqual(range1, rangeSolo);
  assert.equal(range1.minNapPts, 7);
  assert.equal(range1.maxNapPts, 15);

  // Public views for outsiders (seats 3 & 4) AND Napoleon (seat 0 without solo card) are identical between dep1 and dep2
  assert.deepEqual(serializePublicStateForSeat(sDep1, 3), serializePublicStateForSeat(sDep2, 3));
  assert.deepEqual(serializePublicStateForSeat(sDep1, 4), serializePublicStateForSeat(sDep2, 4));
  assert.deepEqual(serializePublicStateForSeat(sDep1, 0), serializePublicStateForSeat(sDep2, 0));
  // Outsiders (3 & 4) also get identical views even when Nap went solo (same play sequence)
  assert.deepEqual(serializePublicStateForSeat(sDep1, 3), serializePublicStateForSeat(sSolo, 3));
  assert.deepEqual(serializePublicStateForSeat(sDep1, 4), serializePublicStateForSeat(sSolo, 4));
});

// =====================================================================
// Acceptance Test 3: Instant judgment on the exact trick where call is played
// =====================================================================
test('Acceptance 3: playing the call card settles earlyFinish immediately on that exact trick', () => {
  const st = makePlayState({
    contract: { nap: 0, suit: '♠', num: 13, bidNum: 13, solo: false, deputy: 1, revealedCall: false, call: cardById('♥K') },
    points: [5, 8, 0, 0, 0], // Under d=1 Nap has 13, under d=2 Nap has 5 -> ambiguous pre-reveal!
    allianceKittyPoints: 2,
    hands: [
      [cardById('♥2'), cardById('♣2')],
      [cardById('♥K'), cardById('♣3')],
      [cardById('♥3'), cardById('♣4')],
      [cardById('♥4'), cardById('♣5')],
      [cardById('♥5'), cardById('♣6')],
    ],
    trickNo: 8,
    activeSeat: 0,
  });

  // Pre-reveal before this trick: ambiguous -> false
  assert.equal(
    evaluateRoundEarlyFinish({
      round: st.round,
      mult: st.mult,
      matchScores: st.matchScores,
      contract: st.contract!,
      playerPoints: st.players.map(p => p.points),
      allianceKittyPoints: st.allianceKittyPoints,
    }),
    false,
  );

  // Play trick where Seat 1 plays call ♥K
  let cur = applyPlayCard(st, 0, '♥2');
  cur = applyPlayCard(cur, 1, '♥K'); // revealedCall flips true mid-trick
  assert.equal(cur.contract?.revealedCall, true);
  cur = applyPlayCard(cur, 2, '♥3');
  cur = applyPlayCard(cur, 3, '♥4');
  cur = applyPlayCard(cur, 4, '♥5');

  // MUST earlyFinish on this exact trick with zero extra trick delay!
  assert.equal(cur.phase, 'trick-end');
  assert.equal(cur.earlyFinish, true);
  const done = advanceAfterTrick(cur);
  assert.equal(done.phase, 'round-result');
  assert.equal(done.lastResult?.made, true);
  assert.equal(done.lastResult?.deputy, 1);
  assert.equal(done.lastResult?.points, 14);
});

// =====================================================================
// Acceptance Test 4: 20-pt All-Take Loss earlyFinish (pre-reveal & revealed) & non-premature guard
// =====================================================================
test('Acceptance 4: 20-pt All-Take Loss triggers earlyFinish pre-reveal and post-reveal, while remaining open when allyPts === 0 and < 20', () => {
  // Pre-reveal 20-pt all-take: bid=15, Nap=20, kitty=0, Round 1 (all candidates d∈[0..4] have num_d=15<20 and napPts=20)
  assert.equal(
    evaluateRoundEarlyFinish({
      round: 1,
      mult: 1,
      matchScores: [0, 0, 0, 0, 0],
      contract: { nap: 0, suit: '♠', num: 15, bidNum: 15, solo: false, deputy: 2, revealedCall: false, call: cardById('♣2') },
      playerPoints: [20, 0, 0, 0, 0],
      allianceKittyPoints: 0,
    }),
    true,
  );

  // Revealed 20-pt all-take: bid=15, Nap+Deputy=20
  assert.equal(
    evaluateRoundEarlyFinish({
      round: 1,
      mult: 1,
      matchScores: [0, 0, 0, 0, 0],
      contract: { nap: 0, suit: '♠', num: 15, bidNum: 15, solo: false, deputy: 2, revealedCall: true, call: cardById('♣2') },
      playerPoints: [16, 0, 4, 0, 0],
      allianceKittyPoints: 0,
    }),
    true,
  );

  // Non-termination guard: bid=15, Nap=16, kitty=0, allyPts=0 (4 faces left: Alliance could take >=1 -> Nap wins; or Nap takes all 4 -> All-take loss!)
  assert.equal(
    evaluateRoundEarlyFinish({
      round: 1,
      mult: 1,
      matchScores: [0, 0, 0, 0, 0],
      contract: { nap: 0, suit: '♠', num: 15, bidNum: 15, solo: false, deputy: 2, revealedCall: true, call: cardById('♣2') },
      playerPoints: [16, 0, 0, 0, 0],
      allianceKittyPoints: 0,
    }),
    false,
  );

  // bid=20 with 20 pts -> Napoleon wins immediately (NOT all-take loss)
  assert.equal(
    evaluateRoundEarlyFinish({
      round: 1,
      mult: 1,
      matchScores: [0, 0, 0, 0, 0],
      contract: { nap: 0, suit: '♠', num: 20, bidNum: 20, solo: false, deputy: 2, revealedCall: false, call: cardById('♣2') },
      playerPoints: [20, 0, 0, 0, 0],
      allianceKittyPoints: 0,
    }),
    true,
  );

  // Verify finishRound settles pre-reveal 20-pt all-take as allTakeLoss = true, made = false
  const st = makePlayState({
    round: 1,
    contract: { nap: 0, suit: '♠', num: 15, bidNum: 15, solo: false, deputy: 2, revealedCall: false, call: cardById('♣2') },
    points: [20, 0, 0, 0, 0],
    hands: [[], [], [], [], []],
  });
  const ended = finishRound(st);
  assert.equal(ended.lastResult?.allTakeLoss, true);
  assert.equal(ended.lastResult?.made, false);
});

// =====================================================================
// Acceptance Test 5: canDeclareWin pre-reveal, 20-card accounting, All-Take guard & COM/Online parity
// =====================================================================
test('Acceptance 5: canDeclareWin works pre-reveal for both sides when all candidates win, blocks splits & all-take, and matches 20-face accounting', () => {
  // Build a complete 45 played + 2 discarded + 5 in-hand trick-9 snapshot where Seat 0 (Nap) holds ♠A (master, ♠2 already played!)
  const playedAllButLast5: Card[] = [];
  const handCards = [cardById('♠A'), cardById('♣3'), cardById('♦3'), cardById('♥3'), cardById('♠3')];
  const kittyCards = [cardById('♣4'), cardById('♦4')]; // 0 faces in kitty
  const excluded = new Set([...handCards.map(c => c.id), ...kittyCards.map(c => c.id)]);
  for (const s of ['♣', '♦', '♥', '♠'] as const) {
    for (const r of ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A'] as const) {
      const id = `${s}${r}`;
      if (!excluded.has(id)) playedAllButLast5.push(cardById(id));
    }
  }
  assert.equal(playedAllButLast5.length, 45);

  // 5A: Nap (Seat 0) holds master ♠A (worth +1 face!). points=[14, 1, 1, 1, 2] -> sum=19, kitty=0, remaining=1 (♠A in Seat 0's own hand!)
  // Wait: Seat 4 has 2 pts, others have >=1 -> for ANY candidate d∈[1,2,3,4], remaining Ally >= 19-14-2 = 3 (max Nap = 14+2+1 = 17 < 20 and >= 13)!
  const contract5A: Contract = {
    nap: 0,
    suit: '♠',
    num: 13,
    bidNum: 13,
    solo: false,
    deputy: 2,
    revealedCall: false,
    call: cardById('♣2'), // non-face held by Seat 1 (never leaks to Seat 0!)
  };
  const safeNap = buildBotPlaySafeContract({ contract: contract5A, seat: 0, hand: [cardById('♠A')], round: 1, mult: 1, matchScores: [0, 0, 0, 0, 0] });
  const viewerNap = buildViewerSafeContract({ contract: contract5A, viewerSeat: 0, viewerHand: [cardById('♠A')], phase: 'play', round: 1, mult: 1, matchScores: [0, 0, 0, 0, 0] });
  const sharedCtxNap = {
    hand: [cardById('♠A')],
    trick: [],
    trickNo: 9,
    round: 1,
    mult: 1,
    matchScores: [0, 0, 0, 0, 0],
    playedCards: playedAllButLast5,
    discardedKitty: kittyCards,
    voids: [{}, {}, {}, {}, {}],
    seat: 0,
    players: [{ handCount: 1 }, { handCount: 1 }, { handCount: 1 }, { handCount: 1 }, { handCount: 1 }],
    points: [14, 1, 1, 1, 2], // Total = 19, remaining = 1 (♠A itself!)
    allianceKittyPoints: 0,
  };
  assert.equal(canDeclareWin({ ...sharedCtxNap, contract: safeNap.contract }), true);
  assert.equal(canDeclareWin({ ...sharedCtxNap, contract: viewerNap }), true);

  // Settle via declareEarlyWin and verify 100% win with 14+1+1 = 16 pts
  const stWinNap = makePlayState({
    contract: contract5A,
    hands: [[cardById('♠A')], [cardById('♣2')], [cardById('♦2')], [cardById('♥2')], [cardById('♠2')]],
    points: [14, 1, 1, 1, 2],
    discardedKitty: kittyCards,
    playedCards: playedAllButLast5.map(c => ({ ...c, seat: 0 })),
    trickNo: 9,
    activeSeat: 0,
  });
  const settledNap = declareEarlyWin(stWinNap, 0);
  assert.equal(settledNap.lastResult?.made, true);
  assert.equal(settledNap.lastResult?.allTakeLoss, false);

  // 5B: Block when ONE candidate triggers 20-pt All-Take Loss!
  // Seat 0=14, Seat 1=5, Seat 2=0, Seat 3=0, Seat 4=0 (sum=19, remaining=1 from ♠A).
  // If d=1 were deputy, Nap+Dep = 14+5+1 = 20 -> 20-pt All-Take Loss! Even if actual deputy is Seat 2, Seat 0 CANNOT distinguish Seat 1 from Seat 2 pre-reveal!
  assert.equal(
    canDeclareWin({ ...sharedCtxNap, contract: safeNap.contract, points: [14, 5, 0, 0, 0] }),
    false,
  );

  // 5C: Block when ONE candidate leaves Nap < bid (Seat 0=12, Seat 1=4, Seat 2=0, Seat 3=2, Seat 4=1 -> d=2 gives only 12+0+1=13? Say bid=14: d=1 wins 17, d=2 loses 13 < 14 -> MUST block!)
  assert.equal(
    canDeclareWin({
      ...sharedCtxNap,
      contract: { ...safeNap.contract, num: 14, bidNum: 14 },
      points: [12, 4, 0, 2, 1],
    }),
    false,
  );

  // 5D: Alliance pre-reveal canDeclareWin when ALL candidates lose for Nap (Seat 3 leads master ♠A, kitty=7, Nap=12, sum=19, remaining=1 -> Alliance has >= 7+1 = 8 > 20-13=7 under ALL candidates!)
  const stAlly = {
    hand: [cardById('♠A')],
    trick: [],
    trickNo: 9,
    round: 1,
    mult: 1,
    matchScores: [0, 0, 0, 0, 0],
    playedCards: playedAllButLast5,
    discardedKitty: [], // Seat 3 doesn't see non-face kitty, faces in kitty would be visible, assume kitty had 7? Use standard 2 kitty cards: say Seat 3 has ♥3? Actually test kitty=3 + points=[12,0,0,4,0] (sum=19: 12+4+3=19, Seat 3 already has 4, Nap has 12, Seat 1/2/4 have 0; R=1 -> Ally under ALL d∈[0,1,2,4] has kitty(3)+Seat3(4)+R(1) = 8 > 20-13=7!)
    voids: [{}, {}, {}, {}, {}],
    seat: 3,
    players: [{ handCount: 1 }, { handCount: 1 }, { handCount: 1 }, { handCount: 1 }, { handCount: 1 }],
    points: [12, 0, 0, 4, 0],
    allianceKittyPoints: 3,
  };
  const safeAlly = buildBotPlaySafeContract({ contract: contract5A, seat: 3, hand: [cardById('♠A')], round: 1, mult: 1, matchScores: [0, 0, 0, 0, 0] });
  const viewerAlly = buildViewerSafeContract({ contract: contract5A, viewerSeat: 3, viewerHand: [cardById('♠A')], phase: 'play', round: 1, mult: 1, matchScores: [0, 0, 0, 0, 0] });
  assert.equal(canDeclareWin({ ...stAlly, contract: safeAlly.contract }), true);
  assert.equal(canDeclareWin({ ...stAlly, contract: viewerAlly }), true);

  // If Seat 2 had 5 pts and kitty=0 (points=[12,0,5,2,0], kitty=0, R=1): if d=2 is Deputy, Ally ends with 2+1 = 3 <= 7 -> MUST block!
  assert.equal(
    canDeclareWin({ ...stAlly, contract: safeAlly.contract, points: [12, 0, 5, 2, 0], allianceKittyPoints: 0 }),
    false,
  );
});

// =====================================================================
// Acceptance Test 6: All-Last conditional effectiveNum across candidates
// =====================================================================
test('Acceptance 6: All-Last conditional targets apply consistently per candidate in earlyFinish, canDeclareWin, and HUD point range', () => {
  const cAllLast: Contract = {
    nap: 0,
    suit: '♠',
    num: 15,
    bidNum: 15,
    effectiveNum: 16, // Secret teamed value for d=1 — MUST BE IGNORED pre-reveal!
    solo: false,
    deputy: 1,
    revealedCall: false,
    call: cardById('♥K'),
  };

  // Pre-reveal HUD range: Nap=15, Seat1=1 (4th), others=0, kitty=1
  const range = computePublicNapPointRange({
    round: 10,
    mult: 1,
    matchScores: SCORES_DIFF,
    contract: cAllLast,
    phase: 'play',
    playerPoints: [15, 1, 0, 0, 0],
    allianceKittyPoints: 1,
  });
  assert.equal(range.minNapPts, 15);
  assert.equal(range.maxNapPts, 16);
  assert.equal(range.minTargetNum, 15);
  assert.equal(range.maxTargetNum, 16);

  // With Nap=15, Seat1=1, kitty=1:
  // d=1 (4th): napPts=16 >= 16 (win), ally=1
  // d∈{0,2,3,4}: napPts=15 >= 15 (win), ally>=1
  // Every candidate wins under its OWN condition -> earlyFinish MUST be TRUE pre-reveal!
  assert.equal(
    evaluateRoundEarlyFinish({
      round: 10,
      mult: 1,
      matchScores: SCORES_DIFF,
      contract: cAllLast,
      playerPoints: [15, 1, 0, 0, 0],
      allianceKittyPoints: 1,
    }),
    true,
  );

  // Whereas with Nap=15, Seat1=0, Seat2=1, kitty=1:
  // d=1 (4th): napPts=15 < 16 (ongoing!), d=2 (3rd): napPts=15 >= 15 (win) -> MUST NOT earlyFinish!
  assert.equal(
    evaluateRoundEarlyFinish({
      round: 10,
      mult: 1,
      matchScores: SCORES_DIFF,
      contract: cAllLast,
      playerPoints: [15, 0, 1, 0, 0],
      allianceKittyPoints: 1,
    }),
    false,
  );

  // All-Last All-Take vs 20-bid edge: if gap raises teamed target to 20 (S5=-48, S4=0, S3=48? Check S3-S5=48 -> 12+ceil(48/6)=20; Seat 4=S4, Seat 0=S5)
  // [-48, -48 + 48? Let's make S5=-48, S4=0, S3=48? S5=-48, S4=-30 (diff 18->15 normal), S3=0 (S3-S5=48->6m=6->12+8=20)]
  // With scores [-48, -30, 0, 39, 39]: normal=15, teamed (0+1)=max(20, 12+ceil(30/4)=20)=20!
  const scores20 = [-48, -30, 0, 39, 39];
  const c20: Contract = {
    nap: 0,
    suit: '♠',
    num: 15,
    bidNum: 15,
    solo: false,
    deputy: 2,
    revealedCall: false,
    call: cardById('♥K'),
  };
  // Even if Nap=20, under d=1 target=20 (Nap wins!), under d=2 target=15 (Nap loses by All-Take!) -> candidates disagree -> FALSE!
  assert.equal(
    evaluateRoundEarlyFinish({
      round: 10,
      mult: 1,
      matchScores: scores20,
      contract: c20,
      playerPoints: [20, 0, 0, 0, 0],
      allianceKittyPoints: 0,
    }),
    false,
  );
  // Once voids prove Seat 1 CANNOT hold ♥K (only d∈{0,2,3,4}), target is 15<20 for all remaining candidates -> returns TRUE (All-Take Loss)!
  assert.equal(
    evaluateRoundEarlyFinish({
      round: 10,
      mult: 1,
      matchScores: scores20,
      contract: c20,
      playerPoints: [20, 0, 0, 0, 0],
      allianceKittyPoints: 0,
      voids: [{}, { '♥': true }, {}, {}, {}],
    }),
    true,
  );
});

// =====================================================================
// Bonus Test 7: Public voids narrowing accelerates sound judgment without secret access
// =====================================================================
test('Test 7: public voids[s][call.suit] narrows candidate set D cleanly without reading secret deputy', () => {
  const contract: Contract = {
    nap: 0,
    suit: '♠',
    num: 13,
    bidNum: 13,
    solo: false,
    deputy: 1,
    revealedCall: false,
    call: cardById('♥K'),
  };
  // Nap=5, Seat1=8, others=0, kitty=1. Without voids, d∈[0..4] splits -> false.
  assert.equal(
    evaluateRoundEarlyFinish({
      round: 1,
      mult: 1,
      matchScores: [0, 0, 0, 0, 0],
      contract,
      playerPoints: [5, 8, 0, 0, 0],
      allianceKittyPoints: 1,
    }),
    false,
  );

  // Public off-suit voids prove Seats 0, 2, 3, 4 are ALL void in ♥ (cannot hold ♥K) -> D = [1]!
  const publicVoids: Array<Record<string, boolean>> = [{ '♥': true }, {}, { '♥': true }, { '♥': true }, { '♥': true }];
  assert.deepEqual(
    getPublicDeputyCandidates({
      round: 1,
      mult: 1,
      matchScores: [0, 0, 0, 0, 0],
      contract,
      voids: publicVoids,
    }),
    [1],
  );
  assert.equal(
    evaluateRoundEarlyFinish({
      round: 1,
      mult: 1,
      matchScores: [0, 0, 0, 0, 0],
      contract,
      playerPoints: [5, 8, 0, 0, 0],
      allianceKittyPoints: 1,
      voids: publicVoids,
    }),
    true,
  );

  // Point range narrows to deterministic [13..13] purely from public voids
  const narrowedRange = computePublicNapPointRange({
    round: 1,
    mult: 1,
    matchScores: [0, 0, 0, 0, 0],
    contract,
    phase: 'play',
    playerPoints: [5, 8, 0, 0, 0],
    allianceKittyPoints: 1,
    voids: publicVoids,
  });
  assert.equal(narrowedRange.minNapPts, 13);
  assert.equal(narrowedRange.maxNapPts, 13);

  // isPointsGuaranteedForDeclareWin respects public voids too
  assert.equal(
    isPointsGuaranteedForDeclareWin({
      round: 1,
      mult: 1,
      matchScores: [0, 0, 0, 0, 0],
      contract,
      seat: 0,
      hand: [cardById('♠A')],
      points: [5, 7, 0, 0, 0],
      allianceKittyPoints: 1,
      remainingPoints: 1,
      voids: publicVoids,
    }),
    true,
  );
});
