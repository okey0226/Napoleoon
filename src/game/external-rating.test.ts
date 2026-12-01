import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DECLARATION_RATE_TABLE,
  EXTERNAL_RATING_CAP,
  HIGH_BID_BONUS_TABLE,
  computeRoundDeclarationDeltas,
  computeHighBidBonusDeltas,
  detectRoundBlunders,
  projectZeroSumCapped,
  computeExternalMatchRating,
  computeComAbandonRatingChange,
  computeDeclarationBidExpectedRate,
  evaluateRateSafeBidCeiling,
  createSeededRng,
  type PlayAuditStep,
  type RoundRatingRecord,
} from './external-rating.ts';
import { matchRatingChanges } from './constants.ts';
import type { Card, Contract } from './constants.ts';
import { createMatchState, finishRound } from './engine.ts';

const card = (id: string): Card => ({
  suit: id[0] as Card['suit'],
  rank: id.slice(1) as Card['rank'],
  id,
});

test('DECLARATION_RATE_TABLE: every bid 13..20 and lose is strictly zero-sum for both normal and solo', () => {
  for (let bid = 13; bid <= 20; bid++) {
    const normalWin = computeRoundDeclarationDeltas({
      round: 1, nap: 0, deputy: 1, solo: false, bid, suit: '♠', made: true, points: bid,
    });
    assert.equal(normalWin.reduce((a, b) => a + b, 0), 0, `normal win bid ${bid} must sum to 0`);
    assert.equal(normalWin[0], DECLARATION_RATE_TABLE[bid].napoleon);
    assert.equal(normalWin[1], DECLARATION_RATE_TABLE[bid].adjutant);
    assert.equal(normalWin[2], DECLARATION_RATE_TABLE[bid].coalition);

    const soloWin = computeRoundDeclarationDeltas({
      round: 1, nap: 0, deputy: 0, solo: true, bid, suit: '♠', made: true, points: bid,
    });
    assert.equal(soloWin.reduce((a, b) => a + b, 0), 0, `solo win bid ${bid} must sum to 0`);
    assert.equal(soloWin[0], -4 * DECLARATION_RATE_TABLE[bid].coalition);
    assert.equal(soloWin[1], DECLARATION_RATE_TABLE[bid].coalition);
  }

  const normalLose = computeRoundDeclarationDeltas({
    round: 1, nap: 2, deputy: 4, solo: false, bid: 15, suit: '♥', made: false, points: 13,
  });
  assert.equal(normalLose.reduce((a, b) => a + b, 0), 0);
  assert.equal(normalLose[2], -6);
  assert.equal(normalLose[4], -3);
  assert.equal(normalLose[0], 3);

  const soloLose = computeRoundDeclarationDeltas({
    round: 1, nap: 2, deputy: 2, solo: true, bid: 15, suit: '♥', made: false, points: 13,
  });
  assert.equal(soloLose.reduce((a, b) => a + b, 0), 0);
  assert.equal(soloLose[2], -12);
  assert.equal(soloLose[0], 3);
});

test('projectZeroSumCapped enforces exact [-80, +80] bounds and exact integer sum === 0', () => {
  const cases = [
    [391, 119, -170, -170, -170], // 20-bid win explosion
    [665, -165, -165, -165, -170], // 20-bid solo explosion
    [25, 5, 0, -5, -25],
    [12.5, 12.5, -8.33, -8.33, -8.34],
    [-120, 45, 35, 25, 15],
  ];
  for (const arr of cases) {
    const res = projectZeroSumCapped(arr, EXTERNAL_RATING_CAP);
    assert.equal(res.reduce((a, b) => a + b, 0), 0, `projected ${JSON.stringify(arr)} must sum to 0`);
    for (const v of res) {
      assert.ok(Number.isInteger(v), `expected integer, got ${v}`);
      assert.ok(v >= -EXTERNAL_RATING_CAP && v <= EXTERNAL_RATING_CAP, `value ${v} out of bounds`);
    }
  }
});

test('Blunder Rule 1: detects face card fed into guaranteed losing trick against confirmed enemy and compensates allies', () => {
  const contract: Contract = { num: 14, suit: '♠', nap: 0, deputy: 1, solo: false, call: card('♠A'), revealedCall: true };
  // Seat 2 (Coalition) is 5th to play; Seat 0 (Napoleon, confirmed enemy) is winning with ♠A
  const trickBefore = [
    { seat: 3, card: card('♥4') },
    { seat: 4, card: card('♥6') },
    { seat: 0, card: card('♠A') },
    { seat: 1, card: card('♥5') },
  ];
  const step: PlayAuditStep = {
    trickNo: 3,
    turnIndex: 4,
    seat: 2,
    card: card('♥K'), // Face card donated!
    legal: [card('♥K'), card('♥3')], // Has low card ♥3!
    trickBefore,
    revealedCallBefore: true,
    alliancePointsBefore: 2,
  };
  const { events, deltas } = detectRoundBlunders({
    round: 2,
    contract,
    made: true,
    steps: [step],
    endingHands: [[], [], [], [], []],
  });
  assert.equal(events.length, 1);
  assert.equal(events[0].type, 'face-feed-losing-trick');
  assert.equal(events[0].seat, 2);
  assert.equal(deltas[2], -4);
  assert.equal(deltas[3], 2);
  assert.equal(deltas[4], 2);
  assert.equal(deltas.reduce((a, b) => a + b, 0), 0);
});

test('Blunder Rule 1 guard: does NOT penalize unrevealed deputy smearing to Napoleon, face-only hand, or all-take avoidance', () => {
  const contract: Contract = { num: 14, suit: '♠', nap: 0, deputy: 1, solo: false, call: card('♠K'), revealedCall: false };
  const trickBefore = [
    { seat: 3, card: card('♥4') },
    { seat: 4, card: card('♥6') },
    { seat: 0, card: card('♠A') },
    { seat: 2, card: card('♥5') },
  ];

  // Deputy (seat 1) feeds ♥K to Napoleon (seat 0) -> valid smearing!
  const smearRes = detectRoundBlunders({
    round: 1,
    contract,
    made: true,
    steps: [{
      trickNo: 2, turnIndex: 4, seat: 1, card: card('♥K'), legal: [card('♥K'), card('♥3')],
      trickBefore, revealedCallBefore: false, alliancePointsBefore: 1,
    }],
    endingHands: [[], [], [], [], []],
  });
  assert.equal(smearRes.events.length, 0);

  // Coalition seat only holds face cards in led suit -> forced, no blunder
  const forcedRes = detectRoundBlunders({
    round: 1,
    contract,
    made: true,
    steps: [{
      trickNo: 2, turnIndex: 4, seat: 2, card: card('♥K'), legal: [card('♥K'), card('♥10')],
      trickBefore: [
        { seat: 3, card: card('♥4') },
        { seat: 4, card: card('♥6') },
        { seat: 0, card: card('♠A') },
        { seat: 1, card: card('♥5') },
      ],
      revealedCallBefore: true,
      alliancePointsBefore: 2,
    }],
    endingHands: [[], [], [], [], []],
  });
  assert.equal(forcedRes.events.length, 0);

  // Napoleon avoiding 20-point All-Take Loss (alliancePointsBefore === 0, num < 20) -> no blunder
  const allTakeGuardRes = detectRoundBlunders({
    round: 1,
    contract: { ...contract, revealedCall: true },
    made: true,
    steps: [{
      trickNo: 7, turnIndex: 4, seat: 0, card: card('♦A'), legal: [card('♦A'), card('♦3')],
      trickBefore: [
        { seat: 2, card: card('♦K') },
        { seat: 3, card: card('♦5') },
        { seat: 4, card: card('♦6') },
        { seat: 1, card: card('♦7') },
      ],
      revealedCallBefore: true,
      alliancePointsBefore: 0,
    }],
    endingHands: [[], [], [], [], []],
  });
  assert.equal(allTakeGuardRes.events.length, 0);
});

test('Blunder Rule 2: detects 5th-seat overtrumping a confirmed ally win, and skips when deputy is unrevealed', () => {
  const revealedContract: Contract = { num: 14, suit: '♠', nap: 0, deputy: 1, solo: false, call: card('♠K'), revealedCall: true };
  // Seat 2 (ally) is winning with ♥A, Seat 4 (5th, confirmed ally) unnecessarily cuts with ♠8 instead of ♥3
  const trickBefore = [
    { seat: 0, card: card('♥7') },
    { seat: 1, card: card('♥9') },
    { seat: 2, card: card('♥A') },
    { seat: 3, card: card('♥4') },
  ];
  const step: PlayAuditStep = {
    trickNo: 4,
    turnIndex: 4,
    seat: 4,
    card: card('♠8'),
    legal: [card('♠8'), card('♦3')],
    trickBefore,
    revealedCallBefore: true,
    alliancePointsBefore: 3,
  };
  const res = detectRoundBlunders({
    round: 3,
    contract: revealedContract,
    made: false,
    steps: [step],
    endingHands: [[], [], [], [], []],
  });
  assert.equal(res.events.length, 1);
  assert.equal(res.events[0].type, 'overtrump-ally-win');
  assert.equal(res.deltas[4], -4);
  assert.equal(res.deltas[2], 2);
  assert.equal(res.deltas[3], 2);

  // Same trick when deputy is UNREVEALED: seat 2 might be deputy, so NOT a confirmed ally blunder!
  const unrevealedRes = detectRoundBlunders({
    round: 3,
    contract: { ...revealedContract, revealedCall: false },
    made: false,
    steps: [{ ...step, revealedCallBefore: false }],
    endingHands: [[], [], [], [], []],
  });
  assert.equal(unrevealedRes.events.length, 0);
});

test('Blunder Rule 3: detects unplayed ♠A held by losing defender when legal winning play existed, excludes ♥Q alone', () => {
  const contract: Contract = { num: 13, suit: '♥', nap: 0, deputy: 1, solo: false, call: card('♥J'), revealedCall: true };
  const steps: PlayAuditStep[] = [
    {
      trickNo: 5,
      turnIndex: 2,
      seat: 3,
      card: card('♣4'),
      legal: [card('♣4'), card('♠A')], // Had legal winning chance with ♠A!
      trickBefore: [{ seat: 0, card: card('♣K') }, { seat: 1, card: card('♣9') }],
      revealedCallBefore: true,
    },
  ];
  const res = detectRoundBlunders({
    round: 4,
    contract,
    made: true,
    steps,
    endingHands: [[], [], [], [card('♠A')], [card('♥Q')]], // Seat 3 held ♠A, Seat 4 held ♥Q alone
  });
  assert.equal(res.events.length, 1);
  assert.equal(res.events[0].type, 'unplayed-boss-card');
  assert.equal(res.events[0].seat, 3);
  assert.equal(res.deltas[3], -4);
  assert.equal(res.deltas[2], 2);
  assert.equal(res.deltas[4], 2);
});

test('computeExternalMatchRating computes linear Mahjong-style zero-sum rating + high-declaration win bonuses', () => {
  const rounds: RoundRatingRecord[] = [
    { round: 1, nap: 0, deputy: 1, solo: false, bid: 14, suit: '♠', made: true, points: 14, blunderDeltas: [-4, 4, 0, 0, 0] },
    { round: 2, nap: 0, deputy: 0, solo: true, bid: 18, suit: '♥', made: true, points: 18 },
    { round: 3, nap: 2, deputy: 3, solo: false, bid: 16, suit: '♣', made: false, points: 14 }, // Failed 16 -> 0 penalty
  ];

  // Even scores: [24, 8, -4, -10, -18] -> placement [+20, +8, 0, -8, -20] + score*0.5 [+12, +4, -2, -5, -9]
  // Plus round 2 solo 18 win bonus: seat 0 (+8), seats 1..4 (-2 each)
  const res = computeExternalMatchRating([24, 8, -4, -10, -18], [], { rounds });
  assert.deepEqual(res.map(r => r.baseDelta), [20, 8, 0, -8, -20]);
  assert.deepEqual(res.map(r => r.scoreDelta), [12, 4, -2, -5, -9]);
  assert.deepEqual(res.map(r => r.declarationDelta), [8, -2, -2, -2, -2]);
  assert.deepEqual(res.map(r => r.delta), [40, 10, -4, -15, -31]);
  assert.equal(Math.round(res.reduce((a, r) => a + r.delta, 0) * 10) / 10, 0, 'Exact zero-sum');
  for (const r of res) {
    assert.equal(r.blunderDelta, 0, 'No blunder penalty/compensation');
    assert.equal(r.capAdjustment, 0, 'No cap adjustment');
    assert.deepEqual(r.blunderNotices, []);
    assert.equal(r.breakdown.declarationDelta, r.declarationDelta);
  }
  assert.equal(res[0].stands, 2);
  assert.equal(res[0].standWins, 2);
  assert.equal(res[2].standLosses, 1);

  // Odd scores: exact 0.5 linearity and strict zero-sum
  const odd = computeExternalMatchRating([15, 5, 0, -5, -15]);
  assert.deepEqual(odd.map(r => r.scoreDelta), [7.5, 2.5, 0, -2.5, -7.5]);
  assert.deepEqual(odd.map(r => r.delta), [27.5, 10.5, 0, -10.5, -27.5]);
  assert.equal(Math.round(odd.reduce((a, r) => a + r.delta, 0) * 10) / 10, 0);

  // Uncapped large scores: no cap applied
  const big = computeExternalMatchRating([200, 10, 0, -10, -200]);
  assert.deepEqual(big.map(r => r.delta), [120, 13, 0, -13, -120]);
  assert.equal(big[0].capAdjustment, 0);

  // Exact tie averaging on placement points + linear score
  const tied = computeExternalMatchRating([10, 10, 0, -10, -10]);
  assert.deepEqual(tied.map(r => r.baseDelta), [14, 14, 0, -14, -14]);
  assert.deepEqual(tied.map(r => r.delta), [19, 19, 0, -19, -19]);
  assert.equal(Math.round(tied.reduce((a, r) => a + r.delta, 0) * 10) / 10, 0);

  // Abandonment penalty applies cleanly outside the zero-sum pool
  const ab = computeExternalMatchRating([20, 4, 0, -4, -20], [4]);
  assert.equal(ab[4].baseDelta, -20);
  assert.equal(ab[4].scoreDelta, -10);
  assert.equal(ab[4].abandonPenalty, -30);
  assert.equal(ab[4].delta, -60);
});

test('Anti-lottery bid ceiling: prefers 14 @ 45% over 13 @ 65%, but blocks 18-20 lottery bids @ 10%', () => {
  // Confirm user's exponential table property: 14 @ 45% > 13 @ 65%
  const ev13Safe = computeDeclarationBidExpectedRate(13, 0.65);
  const ev14Push = computeDeclarationBidExpectedRate(14, 0.45);
  assert.ok(ev14Push > ev13Safe, `Expected 14@45% (${ev14Push}) > 13@65% (${ev13Safe})`);

  // Confirm dual-gate blocks lottery 18-20 bids even though raw EV at 10% would be positive
  const ceiling = evaluateRateSafeBidCeiling({
    13: 0.65,
    14: 0.45,
    15: 0.30,
    16: 0.20,
    17: 0.14,
    18: 0.12,
    19: 0.10,
    20: 0.08,
  });
  assert.equal(ceiling.bestBid, 14, 'Should pick 14@45% over 13@65% and reject 15..20 lottery bids');
  assert.equal(ceiling.maxSafeBid, 14);
});

test('createSeededRng is deterministic for Phase 2 Duplicate Mode seed sharing', () => {
  const r1 = createSeededRng('DUP-SEED-1024');
  const r2 = createSeededRng('DUP-SEED-1024');
  const seq1 = Array.from({ length: 10 }, () => r1());
  const seq2 = Array.from({ length: 10 }, () => r2());
  assert.deepEqual(seq1, seq2);
});

test('computeComAbandonRatingChange always deducts at least 30R and caps at -120R', () => {
  assert.deepEqual(computeComAbandonRatingChange([0, 0, 0, 0, 0], 0), { delta: -30, placement: 5 });
  // Leading by +100 must NOT allow farming positive COM rating by quitting
  assert.deepEqual(computeComAbandonRatingChange([100, -25, -25, -25, -25], 0), { delta: -30, placement: 5 });
  // Losing by -60 in 5th place: -20 (placement) - 30 (0.5 * -60) - 30 (abandon) = -80
  assert.deepEqual(computeComAbandonRatingChange([-60, 15, 15, 15, 15], 0), { delta: -80, placement: 5 });
  // Extreme deficit caps at -120
  assert.deepEqual(computeComAbandonRatingChange([-200, 50, 50, 50, 50], 0), { delta: -120, placement: 5 });
});

test('High-declaration win bonus applies +3/-1 (16), +6/-2 (17), +9/-3 (18-20), 0 on fail/allTakeLoss across all rating calculators', () => {
  assert.equal(HIGH_BID_BONUS_TABLE[15], undefined);
  assert.deepEqual(computeHighBidBonusDeltas({ nap: 0, deputy: 1, solo: false, bid: 15, made: true }), [0, 0, 0, 0, 0]);
  assert.deepEqual(computeHighBidBonusDeltas({ nap: 0, deputy: 1, solo: false, bid: 16, made: true }), [3, 0, -1, -1, -1]);
  assert.deepEqual(computeHighBidBonusDeltas({ nap: 2, deputy: 4, solo: false, bid: 17, made: true }), [-2, -2, 6, -2, 0]);
  for (const bid of [18, 19, 20]) {
    assert.deepEqual(computeHighBidBonusDeltas({ nap: 1, deputy: 3, solo: false, bid, made: true }), [-3, 9, -3, 0, -3]);
  }
  // Failure / 20-pt all-take bust incurs zero penalty
  for (const bid of [16, 17, 18, 19, 20]) {
    assert.deepEqual(computeHighBidBonusDeltas({ nap: 0, deputy: 1, solo: false, bid, made: false }), [0, 0, 0, 0, 0]);
    assert.deepEqual(computeHighBidBonusDeltas({ nap: 0, deputy: 1, solo: false, bid, made: true, allTakeLoss: true }), [0, 0, 0, 0, 0]);
  }
  // Solo: 14 gives 0, 15..20 uniformly give Nap +8 and all other 4 players -2 each (0 on fail)
  assert.deepEqual(computeHighBidBonusDeltas({ nap: 0, deputy: 0, solo: true, bid: 14, made: true }), [0, 0, 0, 0, 0]);
  for (const bid of [15, 16, 17, 18, 19, 20]) {
    assert.deepEqual(computeHighBidBonusDeltas({ nap: 0, deputy: 0, solo: true, bid, made: true }), [8, -2, -2, -2, -2]);
    assert.deepEqual(computeHighBidBonusDeltas({ nap: 0, deputy: 0, solo: true, bid, made: false }), [0, 0, 0, 0, 0]);
    assert.deepEqual(computeHighBidBonusDeltas({ nap: 0, deputy: 0, solo: true, bid, made: true, allTakeLoss: true }), [0, 0, 0, 0, 0]);
  }

  // Multi-round match checks consistency between computeExternalMatchRating & constants.matchRatingChanges
  const rounds: RoundRatingRecord[] = [
    { round: 1, nap: 0, deputy: 1, solo: false, bid: 16, suit: '♠', made: true, points: 16 },  // [+3, 0, -1, -1, -1]
    { round: 2, nap: 2, deputy: 0, solo: false, bid: 17, suit: '♥', made: true, points: 17 },  // [0, -2, +6, -2, -2]
    { round: 3, nap: 4, deputy: 3, solo: false, bid: 19, suit: '♦', made: true, points: 19 },  // [-3, -3, -3, 0, +9]
    { round: 4, nap: 1, deputy: 2, solo: false, bid: 20, suit: 'NT', made: false, points: 15 }, // fail -> 0 penalty
    { round: 5, nap: 3, deputy: 3, solo: true, bid: 15, suit: '♣', made: true, points: 15 },   // [-2, -2, -2, +8, -2]
  ];
  // Expected sum declarationDelta: [-2, -7, 0, +5, +4]
  const scores = [0, 0, 0, 0, 0];
  const extRes = computeExternalMatchRating(scores, [], { rounds });
  const constRes = matchRatingChanges(scores, [], { rounds });
  assert.deepEqual(extRes.map(r => r.declarationDelta), [-2, -7, 0, 5, 4]);
  assert.deepEqual(constRes.map(r => r.declarationDelta), [-2, -7, 0, 5, 4]);
  assert.deepEqual(extRes.map(r => r.delta), constRes.map(r => r.delta));
  assert.equal(extRes.reduce((s, r) => s + r.delta, 0), 0);
});

test('engine.finishRound applies high-declaration win bonuses and tracks played/unplayed roundHands', () => {
  const base = createMatchState(['P1', 'P2', 'P3', 'P4', 'P5'], [false, true, true, true, true]);
  const playedCard0 = base.players[0].hand[0];
  const unplayedCard0 = base.players[0].hand[1];
  const winState = {
    ...base,
    round: 10,
    mult: 1,
    matchScores: [10, 5, 0, -5, -10],
    contract: { num: 17, suit: '♠' as const, nap: 0, deputy: 2, solo: false, call: card('♠A'), revealedCall: true },
    playedCards: [{ ...playedCard0, seat: 0 }],
    players: base.players.map((p, i) => ({
      ...p,
      points: i === 0 ? 12 : i === 2 ? 5 : 1,
    })),
  };
  const endedWin = finishRound(winState);
  assert.equal(endedWin.lastResult?.made, true);
  assert.deepEqual(endedWin.lastResult?.declarationDeltas, [6, -2, 0, -2, -2]);
  assert.deepEqual(endedWin.lastResult?.ratingChanges.map(r => r.declarationDelta), [6, -2, 0, -2, -2]);
  assert.equal(Math.round((endedWin.lastResult?.ratingChanges.reduce((s, r) => s + r.delta, 0) ?? 0) * 10) / 10, 0);
  assert.equal(endedWin.lastResult?.roundHands?.length, 5);
  const p0Cards = endedWin.lastResult?.roundHands?.[0].cards ?? [];
  assert.equal(p0Cards.find(c => c.id === playedCard0.id)?.played, true);
  assert.equal(p0Cards.find(c => c.id === unplayedCard0.id)?.played, false);

  // Failed 17 bid -> zero penalty on declarationDelta
  const loseState = {
    ...base,
    round: 10,
    mult: 1,
    matchScores: [10, 5, 0, -5, -10],
    contract: { num: 17, suit: '♠' as const, nap: 0, deputy: 2, solo: false, call: card('♠A'), revealedCall: true },
    players: base.players.map((p, i) => ({
      ...p,
      points: i === 0 ? 10 : i === 2 ? 4 : 2,
    })),
  };
  const endedLose = finishRound(loseState);
  assert.equal(endedLose.lastResult?.made, false);
  assert.deepEqual(endedLose.lastResult?.declarationDeltas, [0, 0, 0, 0, 0]);
  assert.deepEqual(endedLose.lastResult?.ratingChanges.map(r => r.declarationDelta), [0, 0, 0, 0, 0]);
});

