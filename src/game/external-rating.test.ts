import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DECLARATION_RATE_TABLE,
  EXTERNAL_RATING_CAP,
  HIGH_BID_BONUS_TABLE,
  PEAK_ADJUTANT_CREDIT,
  PEAK_AXIS_WEIGHT,
  appendMatchEliteTrophy,
  buildPeakTrophyCandidate,
  computeDeputyPeakAxisValue,
  computeNapoleonPeakAxisValue,
  computePeakAxisEvaluation,
  computePeakStandings,
  computeRoundDeclarationDeltas,
  computeHighBidBonusDeltas,
  computeSoloHighBidBonuses,
  detectRoundBlunders,
  formatPeakAxisDisplayText,
  formatPeakDeclarationLabel,
  isElitePeakTrophy,
  normalizeEliteTrophies,
  normalizePeakTrophy,
  projectZeroSumCapped,
  selectCareerEliteTrophies,
  selectCareerPeakTrophy,
  updateMatchPeakTrophy,
  computeExternalMatchRating,
  computeComAbandonRatingChange,
  computeDeclarationBidExpectedRate,
  evaluateRateSafeBidCeiling,
  computeV2MarginalPeakGain,
  computeV2BidRatingEV,
  computeV2PassRatingEV,
  evaluateV2RateSafeBidCeiling,
  createSeededRng,
  type PlayAuditStep,
  type RoundRatingRecord,
} from './external-rating.ts';
import { matchRatingChanges, defaultStrategy } from './constants.ts';
import type { Card, Contract } from './constants.ts';
import { createMatchState, finishRound } from './engine.ts';
import { chooseNapoleonCall, decideNextBid, determineRole } from './ai-tactics.ts';
import { sanitizePastGameForFirestore } from '../utils/profileHelpers.ts';
import { normalizePastGameRecord } from '../utils/durableStorage.ts';
import { parsePastGamePayload } from './game-analysis.ts';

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
  // Round 2 solo 18 bonus: seat 0 (+20), seats 1..4 (-5 each)
  // Peak axis (Napoleon only, NO deputy credit): seat 0 = 24 (+10), seats 1..4 = 12 (-2.5 each)
  const res = computeExternalMatchRating([24, 8, -4, -10, -18], [], { rounds });
  assert.deepEqual(res.map(r => r.baseDelta), [20, 8, 0, -8, -20]);
  assert.deepEqual(res.map(r => r.scoreDelta), [12, 4, -2, -5, -9]);
  assert.deepEqual(res.map(r => r.declarationDelta), [20, -5, -5, -5, -5]);
  assert.deepEqual(res.map(r => r.peakDelta), [10, -2.5, -2.5, -2.5, -2.5]);
  assert.deepEqual(res.map(r => r.delta), [62, 4.5, -9.5, -20.5, -36.5]);
  assert.equal(Math.round(res.reduce((a, r) => a + r.delta, 0) * 10) / 10, 0, 'Exact zero-sum');
  for (const r of res) {
    assert.equal(r.blunderDelta, 0, 'No blunder penalty/compensation');
    assert.equal(r.capAdjustment, 0, 'No cap adjustment');
    assert.deepEqual(r.blunderNotices, []);
    assert.equal(r.breakdown.declarationDelta, r.declarationDelta);
    assert.equal(r.breakdown.peakDelta, r.peakDelta);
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
  // Solo: 14 gives 0, d >= 15 scales via 8 + 4*(d-15) / -2 - (d-15) (0 on fail / allTakeLoss)
  assert.deepEqual(computeHighBidBonusDeltas({ nap: 0, deputy: 0, solo: true, bid: 14, made: true }), [0, 0, 0, 0, 0]);
  for (const bid of [15, 16, 17, 18, 19, 20]) {
    const diff = bid - 15;
    const expectedNap = 8 + 4 * diff;
    const expectedCoalition = -2 - diff;
    assert.deepEqual(
      computeHighBidBonusDeltas({ nap: 0, deputy: 0, solo: true, bid, made: true }),
      [expectedNap, expectedCoalition, expectedCoalition, expectedCoalition, expectedCoalition],
    );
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
  // Expected peak values (number primary, suit secondary): seat0=16.3 (♠16), seat1=12, seat2=17.2 (♥17), seat3=21 (solo♣15), seat4=19.1 (♦19)
  // Expected peakDelta: [-4, -10, 0, +10, +4]
  const scores = [0, 0, 0, 0, 0];
  const extRes = computeExternalMatchRating(scores, [], { rounds });
  const constRes = matchRatingChanges(scores, [], { rounds });
  assert.deepEqual(extRes.map(r => r.declarationDelta), [-2, -7, 0, 5, 4]);
  assert.deepEqual(constRes.map(r => r.declarationDelta), [-2, -7, 0, 5, 4]);
  assert.deepEqual(extRes.map(r => r.peakDelta), [-4, -10, 0, 10, 4]);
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

// =====================================================================
// §5.5 Mandatory Peak Declaration Rating Axis & Trophy Tests (1..12)
// =====================================================================

test('§5.5 (1-3): Peak axis evaluation uses max Nap success only, ignores fail/allTakeLoss, and gives NO deputy credit', () => {
  assert.equal(PEAK_AXIS_WEIGHT, 0.5);
  assert.equal(PEAK_ADJUTANT_CREDIT, 0);

  // 1. Napoleon max success vs fail vs allTakeLoss vs deputy (deputy gets NO peak credit)
  const rounds1: RoundRatingRecord[] = [
    { round: 1, nap: 0, deputy: 1, solo: false, bid: 14, suit: '♠', made: true, points: 14 }, // 14.3
    { round: 2, nap: 0, deputy: 2, solo: false, bid: 17, suit: '♥', made: true, points: 17 }, // 17.2
    { round: 3, nap: 0, deputy: 3, solo: false, bid: 19, suit: '♦', made: false, points: 16 }, // fail -> ignored
    { round: 4, nap: 1, deputy: 2, solo: false, bid: 18, suit: '♣', made: false, points: 20, allTakeLoss: true }, // allTake -> ignored
  ];
  const eval1 = computePeakAxisEvaluation(rounds1);
  assert.equal(eval1[0].peakValue, 17.2); // max of 14.3 (♠14) and 17.2 (♥17), ignoring 19 fail
  assert.equal(eval1[0].peakRole, 'napoleon');
  assert.equal(eval1[1].peakValue, 12); // deputy in round 1 & allTake in round 4 -> no credit (12)
  assert.equal(eval1[1].peakRole, null);
  assert.equal(eval1[2].peakValue, 12); // deputy in round 2 -> no credit (12)
  assert.equal(eval1[2].peakRole, null);
  assert.equal(eval1[3].peakValue, 12); // failed round 3 ignored -> default 12
  assert.equal(eval1[3].peakRole, null);
  assert.equal(eval1[4].peakValue, 12); // no stand -> 12

  // 2. Deputy credit helper returns baseline 12; only own Napoleon win updates Peak (♦15 < ♠15 < ♦16)
  assert.equal(computeDeputyPeakAxisValue(15), 12);
  assert.equal(computeDeputyPeakAxisValue(20), 12);
  const rounds2: RoundRatingRecord[] = [
    { round: 1, nap: 1, deputy: 0, solo: false, bid: 15, suit: '♦', made: true, points: 15 }, // Seat 0 deputy -> NO credit; Seat 1 Nap ♦15 = 15.1
    { round: 2, nap: 0, deputy: 2, solo: false, bid: 15, suit: '♠', made: true, points: 15 }, // Seat 0 Nap ♠15 = 15.3 > ♦15 (15.1)
    { round: 3, nap: 0, deputy: 2, solo: false, bid: 16, suit: '♦', made: true, points: 16 }, // Seat 0 Nap ♦16 = 16.1 > ♠15 (15.3)
    { round: 4, nap: 3, deputy: 4, solo: false, bid: 20, suit: 'NT', made: true, points: 20 }, // Seat 4 deputy -> NO credit; Seat 3 Nap NT20 = 20.4
  ];
  const eval2 = computePeakAxisEvaluation(rounds2);
  assert.equal(eval2[0].peakValue, 16.1); // ♦16 beats ♠15
  assert.equal(eval2[0].displayText, '♦16');
  assert.equal(eval2[0].peakRole, 'napoleon');
  assert.equal(eval2[1].peakValue, 15.1); // ♦15
  assert.equal(eval2[3].peakValue, 20.4); // NT20
  assert.equal(eval2[4].peakValue, 12);
  assert.equal(eval2[4].peakRole, null);

  // 3. No deputy credit occurs when solo === true either
  const soloNoDeputy: RoundRatingRecord[] = [
    { round: 1, nap: 0, deputy: 1, solo: true, bid: 16, suit: '♠', made: true, points: 16 }, // 16 + 6 + 0.3 = 22.3
  ];
  const evalSolo = computePeakAxisEvaluation(soloNoDeputy);
  assert.equal(evalSolo[0].peakValue, 22.3);
  assert.equal(evalSolo[1].peakValue, 12);
  assert.equal(evalSolo[1].peakRole, null);
});

test('§5.5 (4): Peak declaration axis order (♦15 < ♠15 < ♦16, Solo15+ > NT20 > ♠20..♣20) and display labels', () => {
  // User-clarified ordering: ♦15 (15.1) < ♠15 (15.3) < ♦16 (16.1)
  assert.ok(computeNapoleonPeakAxisValue(15, false, '♦') < computeNapoleonPeakAxisValue(15, false, '♠'));
  assert.ok(computeNapoleonPeakAxisValue(15, false, '♠') < computeNapoleonPeakAxisValue(16, false, '♦'));
  assert.equal(computeNapoleonPeakAxisValue(15, false, '♦'), 15.1);
  assert.equal(computeNapoleonPeakAxisValue(15, false, '♠'), 15.3);
  assert.equal(computeNapoleonPeakAxisValue(16, false, '♦'), 16.1);
  // Same-bid suit order: ♣ < ♦ < ♥ < ♠ < NT
  assert.equal(computeNapoleonPeakAxisValue(16, false, '♣'), 16);
  assert.equal(computeNapoleonPeakAxisValue(16, false, '♥'), 16.2);
  assert.equal(computeNapoleonPeakAxisValue(16, false, '♠'), 16.3);
  assert.equal(computeNapoleonPeakAxisValue(16, false, 'NT'), 16.4);
  // 20 ordering + Solo15+ strictly above NT20 (20.4)
  assert.ok(computeNapoleonPeakAxisValue(15, true, '♣') > computeNapoleonPeakAxisValue(20, false, 'NT'));
  assert.ok(computeNapoleonPeakAxisValue(20, false, 'NT') > computeNapoleonPeakAxisValue(20, false, '♠'));
  assert.ok(computeNapoleonPeakAxisValue(20, false, '♠') > computeNapoleonPeakAxisValue(20, false, '♥'));
  assert.ok(computeNapoleonPeakAxisValue(20, false, '♥') > computeNapoleonPeakAxisValue(20, false, '♦'));
  assert.ok(computeNapoleonPeakAxisValue(20, false, '♦') > computeNapoleonPeakAxisValue(20, false, '♣'));
  assert.ok(computeNapoleonPeakAxisValue(15, true, '♠') < computeNapoleonPeakAxisValue(16, true, '♦'));
  assert.equal(computeNapoleonPeakAxisValue(16, true, '♥'), 22.2);
  assert.equal(computeNapoleonPeakAxisValue(17, true, '♥'), 23.2);
  assert.equal(computeNapoleonPeakAxisValue(18, true, '♥'), 24.2);
  assert.equal(computeNapoleonPeakAxisValue(19, true, '♥'), 25.2);
  assert.equal(computeNapoleonPeakAxisValue(20, true, '♥'), 26.2);
  assert.equal(computeNapoleonPeakAxisValue(15, true, 'NT'), 21.4);
  assert.equal(computeNapoleonPeakAxisValue(20, true, 'NT'), 26.4);
  assert.equal(computeNapoleonPeakAxisValue(19, false, 'NT'), 19.4);
  assert.equal(computeNapoleonPeakAxisValue(14, true, '♠'), 14.3);

  assert.equal(formatPeakDeclarationLabel(15, '♠', true), 'ソロ♠15');
  assert.equal(formatPeakDeclarationLabel(15, 'NT', true), 'ソロNT15');
  assert.equal(formatPeakDeclarationLabel(15, null, true), 'ソロ15');
  assert.equal(formatPeakDeclarationLabel(20, 'NT', false), 'NT20');
  assert.equal(formatPeakDeclarationLabel(20, '♠', false), '♠20');
  assert.equal(formatPeakDeclarationLabel(null, null, false), '成功なし');
  assert.equal(
    formatPeakAxisDisplayText({
      peakValue: 12,
      peakDeclaration: 15,
      peakRole: 'deputy',
      peakSolo: false,
      peakSuit: '♠',
    }),
    '成功なし',
  );
});

test('§5.5 (5-9): Tie averaging, strict 0.0 zero-sum across random matches, w=0 compat, matchRatingChanges consistency, and +10/+4/0/-4/-10 ranks', () => {
  // 9. Exact distinct ordering at w=0.5 gives [+10, +4, 0, -4, -10] (♦16 > ♠15 > ♦15)
  const distinctRounds: RoundRatingRecord[] = [
    { round: 1, nap: 0, deputy: 0, solo: false, bid: 16, suit: '♦', made: true, points: 16 }, // 16.1 -> 1st (+10)
    { round: 2, nap: 1, deputy: 2, solo: false, bid: 15, suit: '♠', made: true, points: 15 }, // 15.3 -> 2nd (+4)
    { round: 3, nap: 2, deputy: 3, solo: false, bid: 15, suit: '♦', made: true, points: 15 }, // 15.1 -> 3rd (0)
    { round: 4, nap: 3, deputy: 4, solo: false, bid: 14, suit: '♥', made: true, points: 14 }, // 14.2 -> 4th (-4), seat4 none=12 -> 5th (-10)
  ];
  const distEval = computePeakAxisEvaluation(distinctRounds);
  assert.deepEqual(distEval.map(r => r.peakDelta), [10, 4, 0, -4, -10]);
  assert.deepEqual(distEval.map(r => r.peakRank), [1, 2, 3, 4, 5]);

  // 5. Tie averaging (exact same declaration+suit ♠15=15.3 ties; three tied at bottom -> zero-sum preserved)
  const tieRounds: RoundRatingRecord[] = [
    { round: 1, nap: 0, deputy: 0, solo: false, bid: 15, suit: '♠', made: true, points: 15 }, // 15.3
    { round: 2, nap: 1, deputy: 1, solo: false, bid: 15, suit: '♠', made: true, points: 15 }, // 15.3
  ];
  const tieEval = computePeakAxisEvaluation(tieRounds);
  assert.equal(tieEval[0].peakRank, 1);
  assert.equal(tieEval[1].peakRank, 1);
  assert.equal(tieEval[0].peakDelta, 7); // (20+8)/2 * 0.5 = 7
  assert.equal(tieEval[1].peakDelta, 7);
  // Bottom 3 seats (2,3,4) share (0-8-20)/3 * 0.5 = -4.666... -> 0.1R zero-sum rounding = [-4.7, -4.7, -4.6]
  assert.equal(Math.round(tieEval.reduce((s, r) => s + r.peakDelta, 0) * 10) / 10, 0);

  // 6. Randomized 200 matches zero-sum test
  const rng = createSeededRng('PEAK-AXIS-ZERO-SUM-200');
  const suits = ['♣', '♦', '♥', '♠', 'NT'] as const;
  for (let m = 0; m < 200; m++) {
    const numRounds = Math.floor(rng() * 14);
    const randRounds: RoundRatingRecord[] = [];
    for (let r = 0; r < numRounds; r++) {
      const nap = Math.floor(rng() * 5);
      const solo = rng() < 0.25;
      let deputy = nap;
      if (!solo) {
        deputy = (nap + 1 + Math.floor(rng() * 4)) % 5;
      }
      const bid = 13 + Math.floor(rng() * 8);
      const suit = suits[Math.floor(rng() * suits.length)];
      const made = rng() < 0.6;
      const allTakeLoss = !made && bid < 20 && rng() < 0.1;
      randRounds.push({ round: r + 1, nap, deputy, solo, bid, suit, made, points: made ? bid : 10, allTakeLoss });
    }
    const evalRes = computePeakAxisEvaluation(randRounds);
    const peakSumRaw = Math.round(evalRes.reduce((a, b) => a + b.peakDelta, 0) * 10) / 10;
    const peakSum = peakSumRaw === 0 ? 0 : peakSumRaw;
    assert.equal(peakSum, 0, `Match ${m} peakDelta must be strictly 0`);

    const scores = [30, 10, 0, -10, -30];
    const ext = computeExternalMatchRating(scores, [], { rounds: randRounds });
    const con = matchRatingChanges(scores, [], { rounds: randRounds });
    const totalSumRaw = Math.round(ext.reduce((a, b) => a + b.delta, 0) * 10) / 10;
    const totalSum = totalSumRaw === 0 ? 0 : totalSumRaw;
    assert.equal(totalSum, 0, `Match ${m} total delta must be strictly 0`);
    // 8. Exact match between constants.matchRatingChanges and external-rating.computeExternalMatchRating
    assert.deepEqual(ext, con);

    // 7. Backward compatibility: peakWeight = 0 yields peakDelta = 0 and matches pre-axis rating formula
    const zeroWeight = computeExternalMatchRating(scores, [], { rounds: randRounds, peakWeight: 0 });
    for (let s = 0; s < 5; s++) {
      assert.equal(zeroWeight[s].peakDelta, 0);
      assert.equal(
        zeroWeight[s].delta,
        Math.round((zeroWeight[s].baseDelta + zeroWeight[s].scoreDelta + zeroWeight[s].declarationDelta) * 10) / 10,
      );
    }
  }
});

test('§5.5 (10): Cumulative mid-match peak standings ranking, ties, Napoleon-only counting, solo/NT tiers, and empty round behavior', () => {
  const names = ['Alice', 'Bob', 'Carol', 'Dave', 'Eve'];

  // 0 completed rounds -> all tied 1st at value 12 with provisional 0 delta
  const emptyStandings = computePeakStandings([], names);
  assert.equal(emptyStandings.length, 5);
  assert.ok(emptyStandings.every(s => s.peakValue === 12 && s.peakRank === 1 && s.isTie && s.peakDelta === 0 && s.displayText === '成功なし'));

  // Mid-match with completed rounds (deputy seat 4 receives NO credit -> tied 3rd with seats 1 & 3)
  const partial: RoundRatingRecord[] = [
    { round: 1, nap: 2, deputy: 4, solo: false, bid: 20, suit: 'NT', made: true, points: 20 }, // Carol=20.4(NT20), Eve=12(deputy ignored)
    { round: 2, nap: 0, deputy: 0, solo: true, bid: 15, suit: '♠', made: true, points: 15 },  // Alice=21.3(ソロ♠15)
    { round: 3, nap: 1, deputy: 3, solo: false, bid: 18, suit: '♥', made: false, points: 14 }, // fail -> ignored
  ];
  const mid = computePeakStandings(partial, names);
  assert.deepEqual(mid.map(s => s.seat), [0, 2, 1, 3, 4]);
  assert.equal(mid[0].peakRank, 1);
  assert.equal(mid[0].displayText, 'ソロ♠15');
  assert.equal(mid[1].peakRank, 2);
  assert.equal(mid[1].displayText, 'NT20');
  assert.equal(mid[2].peakRank, 3);
  assert.equal(mid[2].isTie, true);
  assert.equal(mid[2].displayText, '成功なし');
  assert.equal(mid[3].peakRank, 3);
  assert.equal(mid[3].isTie, true);
  assert.equal(mid[4].peakRank, 3);
  assert.equal(mid[4].isTie, true);
  assert.equal(mid[4].displayText, '成功なし');
  assert.equal(Math.round(mid.reduce((s, r) => s + r.peakDelta, 0) * 10) / 10, 0);
});

test('§5.5 (11): Stepped solo high-bid bonus table (14..20) & preserved normal table (16..20), strict zero-sum', () => {
  assert.deepEqual(computeHighBidBonusDeltas({ nap: 0, deputy: 0, solo: true, bid: 14, made: true }), [0, 0, 0, 0, 0]);
  assert.deepEqual(computeHighBidBonusDeltas({ nap: 0, deputy: 0, solo: true, bid: 15, made: true }), [8, -2, -2, -2, -2]);
  assert.deepEqual(computeHighBidBonusDeltas({ nap: 0, deputy: 0, solo: true, bid: 16, made: true }), [12, -3, -3, -3, -3]);
  assert.deepEqual(computeHighBidBonusDeltas({ nap: 0, deputy: 0, solo: true, bid: 17, made: true }), [16, -4, -4, -4, -4]);
  assert.deepEqual(computeHighBidBonusDeltas({ nap: 0, deputy: 0, solo: true, bid: 18, made: true }), [20, -5, -5, -5, -5]);
  assert.deepEqual(computeHighBidBonusDeltas({ nap: 0, deputy: 0, solo: true, bid: 19, made: true }), [24, -6, -6, -6, -6]);
  assert.deepEqual(computeHighBidBonusDeltas({ nap: 0, deputy: 0, solo: true, bid: 20, made: true }), [28, -7, -7, -7, -7]);
  assert.deepEqual(computeSoloHighBidBonuses(20), { napoleon: 28, coalition: -7 });
  for (let b = 13; b <= 20; b++) {
    const d = computeHighBidBonusDeltas({ nap: 2, deputy: 2, solo: true, bid: b, made: true });
    assert.equal(d.reduce((a, x) => a + x, 0), 0);
  }
  assert.deepEqual(computeHighBidBonusDeltas({ nap: 0, deputy: 1, solo: false, bid: 16, made: true }), [3, 0, -1, -1, -1]);
  assert.deepEqual(computeHighBidBonusDeltas({ nap: 0, deputy: 1, solo: false, bid: 17, made: true }), [6, 0, -2, -2, -2]);
  assert.deepEqual(computeHighBidBonusDeltas({ nap: 0, deputy: 1, solo: false, bid: 18, made: true }), [9, 0, -3, -3, -3]);
  assert.deepEqual(computeHighBidBonusDeltas({ nap: 0, deputy: 1, solo: false, bid: 19, made: true }), [9, 0, -3, -3, -3]);
  assert.deepEqual(computeHighBidBonusDeltas({ nap: 0, deputy: 1, solo: false, bid: 20, made: true }), [9, 0, -3, -3, -3]);
});

test('§5.5 (12): PeakTrophy candidate validation, strict > replacement, oldest-tie career selection, and tamper-proof normalization', () => {
  const hand10 = ['♠A', '♠K', '♠Q', '♠J', '♠10', '♥A', '♥K', '♦A', '♣A', '♣2'];
  const hand9 = hand10.slice(0, 9);
  const handDup = [...hand10.slice(0, 9), '♠A'];

  // Reject fail, all-take loss, 9-card hand, duplicate card, and non-Napoleon
  assert.equal(buildPeakTrophyCandidate({ isNapoleon: true, made: false, declaration: 16, suit: '♠', solo: false, hand: hand10, points: 14, round: 1, achievedAt: 1000 }), undefined);
  assert.equal(buildPeakTrophyCandidate({ isNapoleon: true, made: true, allTakeLoss: true, declaration: 16, suit: '♠', solo: false, hand: hand10, points: 20, round: 1, achievedAt: 1000 }), undefined);
  assert.equal(buildPeakTrophyCandidate({ isNapoleon: true, made: true, declaration: 16, suit: '♠', solo: false, hand: hand9, points: 16, round: 1, achievedAt: 1000 }), undefined);
  assert.equal(buildPeakTrophyCandidate({ isNapoleon: true, made: true, declaration: 16, suit: '♠', solo: false, hand: handDup, points: 16, round: 1, achievedAt: 1000 }), undefined);
  assert.equal(buildPeakTrophyCandidate({ isNapoleon: false, made: true, declaration: 16, suit: '♠', solo: false, hand: hand10, points: 16, round: 1, achievedAt: 1000 }), undefined);

  const trump20 = buildPeakTrophyCandidate({ isNapoleon: true, made: true, declaration: 20, suit: '♠', solo: false, callCardId: '♥A', hand: hand10, points: 20, round: 2, achievedAt: 2000, mode: 'com' })!;
  const nt20 = buildPeakTrophyCandidate({ isNapoleon: true, made: true, declaration: 20, suit: 'NT', solo: false, callCardId: '♣2', hand: hand10, points: 20, round: 3, achievedAt: 3000, mode: 'ranked' })!;
  const solo15 = buildPeakTrophyCandidate({ isNapoleon: true, made: true, declaration: 15, suit: '♥', solo: true, callCardId: '♠A', hand: hand10, points: 15, round: 4, achievedAt: 4000, mode: 'friend' })!;
  const solo16Older = buildPeakTrophyCandidate({ isNapoleon: true, made: true, declaration: 16, suit: '♠', solo: true, callCardId: null, hand: hand10, points: 17, round: 5, achievedAt: 1500, mode: 'ranked' })!;
  const solo16SamePeakNewer = buildPeakTrophyCandidate({ isNapoleon: true, made: true, declaration: 16, suit: '♠', solo: true, callCardId: null, hand: hand10, points: 18, round: 6, achievedAt: 5000, mode: 'com' })!;
  const soloNT20 = buildPeakTrophyCandidate({ isNapoleon: true, made: true, declaration: 20, suit: 'NT', solo: true, callCardId: null, hand: hand10, points: 20, round: 7, achievedAt: 6000, mode: 'com' })!;

  assert.equal(solo15.callCardId, null);
  assert.equal(trump20.axisValue, 20.3);
  assert.equal(nt20.axisValue, 20.4);
  assert.equal(solo15.axisValue, 21.2);
  assert.equal(solo16Older.axisValue, 22.3);
  assert.equal(soloNT20.axisValue, 26.4);
  assert.equal(soloNT20.label, 'ソロNT20');
  assert.ok(trump20.axisValue < nt20.axisValue);
  assert.ok(nt20.axisValue < solo15.axisValue);
  assert.ok(solo15.axisValue < solo16Older.axisValue);

  // Strict > update inside match (tie preserves earlier record; first candidate is stored)
  let matchBest = updateMatchPeakTrophy(undefined, trump20);
  assert.equal(matchBest?.round, 2);
  matchBest = updateMatchPeakTrophy(matchBest, trump20); // equal -> ignored
  assert.equal(matchBest?.achievedAt, 2000);
  matchBest = updateMatchPeakTrophy(matchBest, solo16Older); // 22.3 > 20.3 -> replaces
  assert.equal(matchBest?.round, 5);
  matchBest = updateMatchPeakTrophy(matchBest, solo16SamePeakNewer); // 22.3 == 22.3 -> keeps earlier round 5
  assert.equal(matchBest?.round, 5);
  matchBest = updateMatchPeakTrophy(matchBest, solo15); // 21.2 < 22.3 -> keeps round 5
  assert.equal(matchBest?.round, 5);

  // Career selection picks highest axisValue across all modes and breaks ties by oldest achievedAt
  const picked = selectCareerPeakTrophy([
    { mode: 'com', peakTrophy: trump20 },
    { mode: 'com', peakTrophy: solo16SamePeakNewer },
    { mode: 'ranked', peakTrophy: solo16Older },
    { mode: 'friend', peakTrophy: solo15 },
  ]);
  assert.equal(picked?.achievedAt, 1500);
  assert.equal(picked?.mode, 'ranked');

  // Tamper-proof recomputation on normalizePeakTrophy / durableStorage / sanitize / game-analysis
  const forged = { ...trump20, axisValue: 999, label: 'FORGED' };
  const recomputed = normalizePeakTrophy(forged, 'com');
  assert.equal(recomputed?.axisValue, 20.3);
  assert.equal(recomputed?.label, '♠20');

  const rawGame = {
    id: 'test-trophy-1',
    endedAt: 10000,
    mode: 'com',
    scores: [10, 0, 0, 0, -10],
    playerNames: ['P1', 'P2', 'P3', 'P4', 'P5'],
    mySeat: 0,
    myPlacement: 1,
    ratingDelta: 20,
    rounds: [{ round: 1, nap: 0, deputy: 1, num: 20, suit: '♠', solo: false, made: true, points: 20 }],
    peakDeclaration: 20,
    peakDelta: 10,
    ratingFormulaVersion: 2,
    peakTrophy: forged,
  };
  const fromDurable = normalizePastGameRecord(rawGame);
  assert.equal(fromDurable?.peakTrophy?.axisValue, 20.3);
  assert.equal(fromDurable?.peakTrophy?.label, '♠20');
  const fromAnalysis = parsePastGamePayload(rawGame);
  assert.equal(fromAnalysis?.peakTrophy?.axisValue, 20.3);
  assert.equal(fromAnalysis?.peakTrophy?.label, '♠20');
  const forFirestore = sanitizePastGameForFirestore('uid_1', fromDurable!);
  assert.equal((forFirestore.peakTrophy as any).axisValue, 20.3);
  assert.equal((forFirestore.peakTrophy as any).label, '♠20');
  assert.equal(forFirestore.ratingFormulaVersion, 2);
});

test('§5.5 (13): Career elite trophies collect all winning declaration=20 and solo>=15 hands with deduplication, filtering, and persistence', () => {
  const handA = ['♠A', '♠K', '♠Q', '♠J', '♠10', '♥A', '♥K', '♣A', '♦A', '♦2'];
  const handB = ['♥A', '♥K', '♥Q', '♥J', '♥10', '♠A', '♣A', '♣K', '♦A', '♦K'];
  const handC = ['♣A', '♣K', '♣Q', '♣J', '♣10', '♠A', '♥A', '♦A', '♦K', '♦Q'];

  const nonElite19 = buildPeakTrophyCandidate({ isNapoleon: true, made: true, declaration: 19, suit: '♠', solo: false, callCardId: '♥A', hand: handA, points: 19, round: 1, achievedAt: 1000, mode: 'com' })!;
  const nonEliteSolo14 = buildPeakTrophyCandidate({ isNapoleon: true, made: true, declaration: 14, suit: '♥', solo: true, callCardId: null, hand: handB, points: 15, round: 2, achievedAt: 2000, mode: 'com' })!;
  const bid20 = buildPeakTrophyCandidate({ isNapoleon: true, made: true, declaration: 20, suit: '♠', solo: false, callCardId: '♥Q', hand: handA, points: 20, round: 3, achievedAt: 3000, mode: 'com' })!;
  const solo15 = buildPeakTrophyCandidate({ isNapoleon: true, made: true, declaration: 15, suit: '♥', solo: true, callCardId: null, hand: handB, points: 16, round: 5, achievedAt: 5000, mode: 'com' })!;
  const legacySolo17 = buildPeakTrophyCandidate({ isNapoleon: true, made: true, declaration: 17, suit: '♣', solo: true, callCardId: null, hand: handC, points: 18, round: 7, achievedAt: 4000, mode: 'ranked' })!;

  assert.equal(isElitePeakTrophy(nonElite19), false);
  assert.equal(isElitePeakTrophy(nonEliteSolo14), false);
  assert.equal(isElitePeakTrophy(bid20), true);
  assert.equal(isElitePeakTrophy(solo15), true);
  assert.equal(isElitePeakTrophy(legacySolo17), true);

  // Within the same match, both bid20 (round 3) and solo15 (round 5) are preserved without overwriting!
  let matchElites = appendMatchEliteTrophy(undefined, nonElite19);
  matchElites = appendMatchEliteTrophy(matchElites, nonEliteSolo14);
  matchElites = appendMatchEliteTrophy(matchElites, bid20);
  matchElites = appendMatchEliteTrophy(matchElites, bid20); // duplicate round ignored
  matchElites = appendMatchEliteTrophy(matchElites, solo15);
  assert.equal(matchElites.length, 2);

  // Normalization drops non-elite/forged entries and preserves qualifying ones
  const normalizedList = normalizeEliteTrophies([nonElite19, nonEliteSolo14, { ...bid20, axisValue: 99 }, solo15], 'com');
  assert.equal(normalizedList.length, 2);
  assert.equal(normalizedList[0].axisValue, 20.3);
  assert.equal(normalizedList[1].axisValue, 21.2);

  // Career selector merges eliteTrophies + legacy peakTrophy without duplicating solo15 when it's also peakTrophy
  const games = [
    {
      id: 'g-new',
      endedAt: 6000,
      mode: 'com' as const,
      scores: [10, 0, 0, -5, -5],
      playerNames: ['P1', 'P2', 'P3', 'P4', 'P5'],
      mySeat: 0,
      myPlacement: 1,
      ratingDelta: 15,
      rounds: [{ round: 3, nap: 0, deputy: 1, num: 20, suit: '♠' as const, solo: false, made: true, points: 20 }],
      peakTrophy: solo15,
      eliteTrophies: matchElites,
    },
    {
      id: 'g-legacy',
      endedAt: 4500,
      mode: 'ranked' as const,
      scores: [8, 0, 0, -4, -4],
      playerNames: ['P1', 'P2', 'P3', 'P4', 'P5'],
      mySeat: 0,
      myPlacement: 1,
      ratingDelta: 12,
      rounds: [{ round: 7, nap: 0, deputy: 0, num: 17, suit: '♣' as const, solo: true, made: true, points: 18 }],
      peakTrophy: legacySolo17, // legacy record before eliteTrophies existed
    },
    {
      id: 'g-normal',
      endedAt: 7000,
      mode: 'friend' as const,
      scores: [4, 0, 0, -2, -2],
      playerNames: ['P1', 'P2', 'P3', 'P4', 'P5'],
      mySeat: 0,
      myPlacement: 1,
      ratingDelta: 0,
      rounds: [{ round: 1, nap: 0, deputy: 1, num: 19, suit: '♠' as const, solo: false, made: true, points: 19 }],
      peakTrophy: nonElite19,
    },
  ];

  const recentAll = selectCareerEliteTrophies(games, { sortBy: 'recent', category: 'all' });
  assert.equal(recentAll.length, 3);
  assert.deepEqual(recentAll.map(e => e.label), ['ソロ♥15', 'ソロ♣17', '♠20']);

  const axisSorted = selectCareerEliteTrophies(games, { sortBy: 'axis', category: 'all' });
  assert.deepEqual(axisSorted.map(e => e.label), ['ソロ♣17', 'ソロ♥15', '♠20']);

  assert.equal(selectCareerEliteTrophies(games, { category: 'bid20' }).length, 1);
  assert.equal(selectCareerEliteTrophies(games, { category: 'solo15' }).length, 2);

  // Storage + Firestore sanitization keep eliteTrophies intact
  const durable = normalizePastGameRecord(games[0]);
  assert.equal(durable?.eliteTrophies?.length, 2);
  const forFs = sanitizePastGameForFirestore('uid_1', durable!);
  assert.equal(forFs.eliteTrophies?.length, 2);
  const fromAnalysis = parsePastGamePayload(games[0]);
  assert.equal(fromAnalysis?.eliteTrophies?.length, 2);
});

test('§8 (1-3): v2 COM bid EV models score*0.5, +9R normal bonus cap, stepped Solo 15..20 bonus, zero extra fail penalty, and suit/NT Peak edge', () => {
  // Normal 18 vs 19: bonus plateaus at +9R (both get +9R), so identical pMake only adds marginal score/peak
  const ev18 = computeV2BidRatingEV(18, 0.72, { solo: false, suit: '♠', round: 5 });
  const ev19 = computeV2BidRatingEV(19, 0.72, { solo: false, suit: '♠', round: 5 });
  assert.equal(ev18.highWinBonus, 9);
  assert.equal(ev19.highWinBonus, 9);

  // Solo 16 at 85% yields high stepped bonus (+12R) + huge Peak (22.3) vs normal 16 (+3R, Peak 16.3)
  const solo16 = computeV2BidRatingEV(16, 0.85, { solo: true, suit: '♠', round: 5 });
  const norm16 = computeV2BidRatingEV(16, 0.85, { solo: false, suit: '♠', round: 5 });
  assert.equal(solo16.highWinBonus, 12);
  assert.equal(norm16.highWinBonus, 3);
  assert.ok(solo16.ev > norm16.ev, `Expected Solo 16@85% (${solo16.ev.toFixed(2)}) > Normal 16@85% (${norm16.ev.toFixed(2)})`);

  // Suit sub-ordering in Peak EV: ♦15 (15.1) < ♠15 (15.3) < ♦16 (16.1), and NT20 (20.4) > ♠20 (20.3) > ♣20 (20)
  const dm15Peak = computeV2MarginalPeakGain(15, '♦', false, { mySeat: 0, round: 6, matchRatingRounds: [] });
  const sp15Peak = computeV2MarginalPeakGain(15, '♠', false, { mySeat: 0, round: 6, matchRatingRounds: [] });
  const dm16Peak = computeV2MarginalPeakGain(16, '♦', false, { mySeat: 0, round: 6, matchRatingRounds: [] });
  assert.ok(sp15Peak > dm15Peak, `Expected ♠15 peak gain (${sp15Peak.toFixed(2)}) > ♦15 (${dm15Peak.toFixed(2)})`);
  assert.ok(dm16Peak > sp15Peak, `Expected ♦16 peak gain (${dm16Peak.toFixed(2)}) > ♠15 (${sp15Peak.toFixed(2)})`);
  const nt20 = computeV2BidRatingEV(20, 0.7, { solo: false, suit: 'NT', round: 6 });
  const sp20 = computeV2BidRatingEV(20, 0.7, { solo: false, suit: '♠', round: 6 });
  const cl20 = computeV2BidRatingEV(20, 0.7, { solo: false, suit: '♣', round: 6 });
  assert.ok(nt20.marginalPeakGain > sp20.marginalPeakGain, `Expected NT20 peak gain (${nt20.marginalPeakGain.toFixed(2)}) > ♠20 (${sp20.marginalPeakGain.toFixed(2)})`);
  assert.ok(sp20.marginalPeakGain > cl20.marginalPeakGain, `Expected ♠20 peak gain (${sp20.marginalPeakGain.toFixed(2)}) > ♣20 (${cl20.marginalPeakGain.toFixed(2)})`);
  assert.ok(nt20.ev > sp20.ev);

  // Prior higher peak suppresses marginal peak gain on 16, whereas holding no peak (12) retains positive marginal gain & late catch-up
  const roundsWithSp18: RoundRatingRecord[] = [
    { round: 1, nap: 0, deputy: 1, bid: 18, suit: '♠', solo: false, made: true, points: 18 },
  ];
  const marginalWithPeak = computeV2MarginalPeakGain(16, '♥', false, { mySeat: 0, round: 9, matchRatingRounds: roundsWithSp18 });
  const marginalNoPeak = computeV2MarginalPeakGain(16, '♥', false, { mySeat: 2, round: 9, matchRatingRounds: roundsWithSp18 });
  assert.equal(marginalWithPeak, 0);
  assert.ok(marginalNoPeak > 1.5, `Expected late unpeaked seat to have strong marginal peak gain, got ${marginalNoPeak.toFixed(2)}`);
});

test('§8 (4-5): v2 COM handles mult & All-Last exact rank simulation plus Deputy half-credit pass EV', () => {
  // Close chase in All-Last vs comfortably ahead 1st place
  const chaseCtx = { mySeat: 0, round: 10, mult: 2, matchScores: [18, 22, 10, -20, -30] as number[], suit: '♠' as const };
  const safeLeadCtx = { mySeat: 0, round: 10, mult: 1, matchScores: [60, 0, -10, -20, -30] as number[], suit: '♠' as const };
  const evChase = computeV2BidRatingEV(15, 0.65, chaseCtx);
  const evSafeLead = computeV2BidRatingEV(15, 0.65, safeLeadCtx);
  assert.ok(evChase.ev > evSafeLead.ev, `Chasing All-Last 15@65% (${evChase.ev.toFixed(2)}) should offer more rank upside than protecting huge +60 lead (${evSafeLead.ev.toFixed(2)})`);

  // Safe ceiling accepts profitable 16@68% under v2, blocks 19 lottery @ 15%
  const ceiling = evaluateV2RateSafeBidCeiling({
    13: 0.72,
    16: 0.68,
    19: 0.15,
  }, chaseCtx);
  const ev16Eval = ceiling.evaluated.find(e => e.bid === 16);
  const ev19Eval = ceiling.evaluated.find(e => e.bid === 19);
  assert.ok(ev16Eval?.passedFloor, 'Expected 16 @ 68% to pass floor by v2 ceiling');
  assert.equal(ev19Eval?.passedFloor, false, 'Expected 19 @ 15% lottery bid to be blocked by v2 ceiling');

  // Deputy credit is disabled even in v2 marginal peak gain helper
  assert.equal(computeV2MarginalPeakGain(18, '♠', false, { mySeat: 2, round: 9, matchRatingRounds: [] }, true), 0);

  // Pass EV reflects Coalition bonus drag vs zero Deputy peak credit (against strong 72% opp win, Deputy > Coalition)
  const passDeputyLikely = computeV2PassRatingEV(16, 0.72, 0.55, { mySeat: 2, round: 9, matchRatingRounds: [] });
  const passCoalition = computeV2PassRatingEV(16, 0.72, 0.05, { mySeat: 2, round: 9, matchRatingRounds: [] });
  assert.ok(passDeputyLikely > passCoalition, `Deputy-likely seat (${passDeputyLikely.toFixed(2)}) > Coalition-stuck (${passCoalition.toFixed(2)})`);
});

test('§8 (6): decideNextBid forwards v2 match context & chooseNapoleonCall picks intentional Solo only on overwhelming 15+ hands', () => {
  const params = defaultStrategy();
  // Overwhelming 16♠ lock hand (has 正J, 裏J, ♠A, ♠K, ♠Q, ♠10, ♥A, ♥K, ♦A, ♣A)
  const monsterSoloHand = ['♠A', '♠K', '♠Q', '♠J', '♣J', '♠10', '♥A', '♥K', '♦A', '♣A'].map(card);
  const discarded = ['♣3', '♦4'].map(card);

  // decideNextBid accepts mult + matchRatingRounds cleanly
  const role = determineRole(monsterSoloHand, params, []);
  const dec = decideNextBid(monsterSoloHand, { num: 12, suit: '', player: -1 }, role, params, [], {
    mySeat: 0,
    openKitty: discarded,
    round: 8,
    mult: 2,
    matchScores: [0, 10, -5, 5, -10],
    matchRatingRounds: [{ round: 1, nap: 1, deputy: 2, bid: 15, suit: '♠', solo: false, made: true, points: 15 }],
  });
  assert.equal(dec.type, 'BID');
  assert.ok((dec.properBid ?? dec.num) >= 15, `Monster hand should target >= 15 with v2 Peak catch-up, got num=${dec.num}, properBid=${dec.properBid}`);

  // chooseNapoleonCall chooses a card IN own hand (intentional Solo) on monster 17♠ hand
  const soloCallChoice = chooseNapoleonCall(monsterSoloHand, discarded, '♠', 17, params, [], {
    seat: 0,
    round: 5,
    mult: 1,
    matchScores: [0, 0, 0, 0, 0],
    matchRatingRounds: [],
    rolloutBudgetMs: 120,
  });
  assert.ok(
    monsterSoloHand.some(c => c.id === soloCallChoice.id),
    `Expected chooseNapoleonCall on lock 17♠ hand with ♠A+♠J+♣J+3 Aces to pick intentional Solo self-call, got ${soloCallChoice.id}`,
  );

  // Marginal 13♠ hand missing 正J/裏J must NOT pick Solo — picks unseen Deputy call card outside hand & kitty
  const marginalHand = ['♠A', '♠K', '♠8', '♠5', '♥Q', '♥10', '♦K', '♦6', '♣9', '♣4'].map(card);
  const deputyChoice = chooseNapoleonCall(marginalHand, discarded, '♠', 13, params, [], {
    seat: 0,
    round: 5,
    mult: 1,
    matchScores: [0, 0, 0, 0, 0],
    matchRatingRounds: [],
    rolloutBudgetMs: 100,
  });
  assert.ok(
    !marginalHand.some(c => c.id === deputyChoice.id) && !discarded.some(c => c.id === deputyChoice.id),
    `Expected marginal 13♠ hand to pick an unseen Deputy card, got ${deputyChoice.id}`,
  );
});



