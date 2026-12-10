import test from 'node:test';
import assert from 'node:assert/strict';
import type { BidSuit, Card, Contract, Suit, TrickEntry } from './constants.ts';
import {
  computeAllFourFollowProb,
  isMasterVulnerableToSameTwo,
  analyzeSameTwoVoidInteraction,
  evaluateColorTrumpVsSideTwo,
  computeBehindHeartQRisk,
  evaluateColorOverruffRisk,
  evaluateSecretDeputyRevealCost,
  evaluateMidGameAllTakePlan,
  computeNextLeadPositionScore,
  selectGuaranteedOrSafeEndgameMove,
  dealAuctionConditionedFourHands,
  evaluateSameTwoAllyFeed,
  analyzeAllianceEndgameGuardPlan,
  type EndgameCandidateStats,
} from './ai-precision.ts';
import {
  buildBeliefModel,
  sampleConstrainedWorld,
  filterDominatedBlunders,
  grandmasterChooseCard,
  verifyBidWithGrandmasterRollout,
} from './ai-superhuman.ts';
import { defaultStrategy, FACE, SUITS, RANKS } from './constants.ts';
import { analyzeHandForBid, computeOptimalBidStrategy } from './bid-strategy.ts';
import { computeProperBid, decideNextBid, determineRole, chooseCardToPlay, chooseDiscard, canSendS1, canSendS3, chooseCardWithMCTS } from './ai-tactics.ts';
import { isCurrentWinnerLocked, analyzeNTMightyPlan } from './trick-analysis.ts';
import { createMatchState, dealRound, enterPrepOrAuction, applyAuctionAction } from './engine.ts';

function c(id: string): Card {
  return { suit: id[0] as Suit, rank: id.slice(1) as any, id };
}

function makeRng(seed = 1234567): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6D2B79F5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ============================================================================
// 1. Same-2 Exact Edge Cases
// ============================================================================

test('1a. Any-seat (2nd/3rd seat) enemy Same-2 is void-broken by non-trump off-suit to rescue ally Ace', () => {
  const contract: Contract = {
    nap: 0, deputy: 2, solo: false, suit: '♠', num: 14,
    call: c('♠A'), revealedCall: true,
  };
  // Seat 1 (Ally) leads ♣A, Seat 2 (Deputy/Enemy) plays ♣2 (2nd-seat Same-2!), Seat 3 (Ally, void in ♣) acts 3rd
  const trick: TrickEntry[] = [
    { seat: 1, card: c('♣A') },
    { seat: 2, card: c('♣2') },
  ];
  const hand = [c('♦4'), c('♥K'), c('♠9'), c('♥5')];
  const voids: Array<Record<string, boolean>> = [{}, {}, {}, { '♣': true }, {}];
  const seen = new Set(['♣A', '♣2']);

  const picked = grandmasterChooseCard(
    3, hand, hand, trick, 2, contract, [2, 2, 0, 0, 0], 0, voids, null, seen,
  );
  assert.equal(picked.id, '♦4', `Expected cheap non-trump void-break ♦4 to cancel 2nd-seat enemy ♣2 without wasting trump ♠9, got ${picked.id}`);
});

test('1b. Ally Same-2 void self-destruction: void teammate refuses to smear face card onto doomed ally 2', () => {
  const contract: Contract = {
    nap: 0, deputy: 4, solo: false, suit: 'NT', num: 14,
    call: c('♠A'), revealedCall: true,
  };
  // Seat 0 (Napoleon) leads ♦A, Seat 1 (Ally) plays ♦2 (provisional Same-2!), Seat 2 (Ally, void in ♦) acts 3rd
  const trick: TrickEntry[] = [
    { seat: 0, card: c('♦A') },
    { seat: 1, card: c('♦2') },
  ];
  const hand = [c('♣K'), c('♣4'), c('♥5')];
  const voids: Array<Record<string, boolean>> = [{}, {}, { '♦': true }, {}, {}];
  const seen = new Set(['♦A', '♦2']);

  // Verify filterDominatedBlunders removes ♣K smear
  const filtered = filterDominatedBlunders({
    seat: 2, hand, trick, trickNo: 2, contract,
    points: [2, 2, 0, 0, 0], allianceKittyPoints: 0, voids, playedCards: [], discardedKitty: [],
  }, hand);
  assert.ok(!filtered.some(x => x.id === '♣K'), 'Must filter out ♣K smear because void play collapses ally ♦2 and resurrects Napoleon ♦A');

  const picked = grandmasterChooseCard(
    2, hand, hand, trick, 2, contract, [2, 2, 0, 0, 0], 0, voids, null, seen,
  );
  assert.notEqual(picked.id, '♣K', `Must NOT smear ♣K onto doomed ally ♦2, got ${picked.id}`);
  assert.ok(picked.id === '♣4' || picked.id === '♥5');
});

test('1c. Promoted master K (when A is seen & 2 unseen) is flagged vulnerable to Same-2', () => {
  const contract: Contract = {
    nap: 0, deputy: 1, solo: false, suit: 'NT', num: 14, call: c('♠A'), revealedCall: true,
  };
  const hand = [c('♦K'), c('♦5'), c('♣6')];
  const seen = new Set(['♦A']); // ♦A already played (1 card < 4 => firstRound), ♦2 still unseen!
  const voids = [{}, {}, {}, {}, {}];

  const vuln = isMasterVulnerableToSameTwo(c('♦K'), 0, hand, [], 2, contract, voids, seen);
  assert.equal(vuln.vulnerable, true);
  assert.equal(vuln.isPromotedNonAce, true);
  assert.equal(vuln.firstRound, true);

  const filtered = filterDominatedBlunders({
    seat: 0, hand, trick: [], trickNo: 2, contract,
    points: [2, 0, 2, 0, 0], allianceKittyPoints: 0, voids, playedCards: [c('♦A')], discardedKitty: [],
  }, hand);
  assert.ok(!filtered.some(x => x.id === '♦K'), 'Promoted ♦K must be guarded from Same-2 ambush when safe leads exist');
});

// ============================================================================
// 2. Color Contract: Trump-Pull vs Side-Suit-2 Exact 6-Pattern Sequencing
// ============================================================================

test('2a. Exact all-4-follow probability matches hypergeometric combinatorics', () => {
  const p12 = computeAllFourFollowProb(12, 10, 0, 0);
  const p11 = computeAllFourFollowProb(11, 10, 0, 0);
  const p9 = computeAllFourFollowProb(9, 10, 0, 0);
  const pVoid = computeAllFourFollowProb(12, 10, 1, 0);
  assert.ok(p12 > 0.92 && p12 < 0.96, `R=12 should be ~93.9%, got ${p12}`);
  assert.ok(p11 > 0.89 && p11 < 0.93, `R=11 should be ~90.6%, got ${p11}`);
  assert.ok(p9 > 0.77 && p9 < 0.82, `R=9 should be ~79.5%, got ${p9}`);
  assert.equal(pVoid, 0, 'Any known void makes Same-2 follow probability 0');
});

test('2b. Trick 0 with ♦A + ♦2: Napoleon protects ♦A+♦2 by pulling Trump Round 1 instead of cashing ♦A', () => {
  const contract: Contract = {
    nap: 0, deputy: -1, solo: false, suit: '♠', num: 14, call: c('♠A'), revealedCall: false,
  };
  const hand = [c('♠J'), c('♠K'), c('♠9'), c('♠6'), c('♦A'), c('♦2'), c('♥7'), c('♥5'), c('♣8'), c('♣4')];
  const seen = new Set(['♥3', '♣3']); // Napoleon's 2 discarded kitty cards (no ♦ discarded => trueR = 11!)
  const voids = [{}, {}, {}, {}, {}];

  const seq = evaluateColorTrumpVsSideTwo({
    seat: 0, hand, contract, trickNo: 0, voids, seenIds: seen,
    isNap: true, isDeputy: false, myTrumpCount: 4, unseenTrumps: 9,
    hasTrumpJ: true, hasSameColorJ: false, hasTrumpA: false, sideMasters: 1,
    napNeed: 14, suitCounts: { '♠': 4, '♦': 2, '♥': 2, '♣': 2 }, unknownKittyCount: 0,
  });
  assert.equal(seq['♦']?.pattern, 'TRICK0_PROTECT_A_PLUS_2');
  assert.ok((seq['♦']?.sameSuitAceTrick0Adj ?? 0) < -30);

  const lead = grandmasterChooseCard(0, hand, hand, [], 0, contract, [0, 0, 0, 0, 0], 0, voids, null, seen);
  assert.equal(lead.suit, '♠', `Trick 0 must pull Trump Round 1 to preserve ♦A+♦2 for Trick 1, got ${lead.id}`);
});

test('2c. Trick 1 Golden Window with ♦A + ♦2 (after Trump R1): Napoleon fires ♦2 BEFORE Trump Round 2!', () => {
  const contract: Contract = {
    nap: 0, deputy: -1, solo: false, suit: '♠', num: 14, call: c('♠A'), revealedCall: false,
  };
  // Trick 0 was ♠J pulling ♠4, ♠5, ♠7, ♠8 (4 enemy trumps seen => trumpsPlayed = 5, before Round-2 discard cliff!)
  const hand = [c('♠K'), c('♠9'), c('♠6'), c('♦A'), c('♦2'), c('♥8'), c('♥5'), c('♣8'), c('♣4')];
  const seen = new Set(['♥3', '♣3', '♠J', '♠4', '♠5', '♠7', '♠8']);
  const voids = [{}, {}, {}, {}, {}];

  const seq = evaluateColorTrumpVsSideTwo({
    seat: 0, hand, contract, trickNo: 1, voids, seenIds: seen,
    isNap: true, isDeputy: false, myTrumpCount: 3, unseenTrumps: 5,
    hasTrumpJ: false, hasSameColorJ: false, hasTrumpA: false, sideMasters: 1,
    napNeed: 13, suitCounts: { '♠': 3, '♦': 2, '♥': 2, '♣': 2 }, unknownKittyCount: 0,
  });
  assert.equal(seq['♦']?.pattern, 'GOLDEN_WINDOW_A_PLUS_2');
  assert.ok((seq['♦']?.sideTwoLeadAdj ?? 0) >= 40);

  const lead = grandmasterChooseCard(0, hand, hand, [], 1, contract, [1, 0, 0, 0, 0], 0, voids, null, seen);
  assert.equal(lead.id, '♦2', `Trick 1 Golden Window with ♦A+♦2 must fire ♦2 before Trump Round 2, got ${lead.id}`);
});

test('2d. Killer-blocked same-color ♣2 (裏J unseen), R<=9 long suit, and rock-solid trump sweep all prefer Trump over Side-2', () => {
  const contract: Contract = {
    nap: 0, deputy: -1, solo: false, suit: '♠', num: 14, call: c('♠A'), revealedCall: false,
  };
  const voids = [{}, {}, {}, {}, {}];

  // Case 1: Trump=♠, holding ♣2 while ♣J (裏J) is unseen -> KILLER_BLOCKED!
  const handKiller = [c('♠J'), c('♠K'), c('♠9'), c('♠6'), c('♣2'), c('♥8'), c('♥5'), c('♦7'), c('♦4')];
  const seenKiller = new Set(['♥3', '♦3', '♠Q', '♠4', '♠5', '♠7', '♠8']);
  const seqKiller = evaluateColorTrumpVsSideTwo({
    seat: 0, hand: handKiller, contract, trickNo: 1, voids, seenIds: seenKiller,
    isNap: true, isDeputy: false, myTrumpCount: 4, unseenTrumps: 4,
    hasTrumpJ: true, hasSameColorJ: false, hasTrumpA: false, sideMasters: 0,
    napNeed: 13, suitCounts: { '♠': 4, '♣': 1, '♥': 2, '♦': 2 }, unknownKittyCount: 0,
  });
  assert.equal(seqKiller['♣']?.pattern, 'KILLER_BLOCKED');
  assert.equal(seqKiller['♣']?.killerThreat, 'URA_J');

  // Case 2: Holding 4 cards in ♦ (♦K, ♦Q, ♦7, ♦2 => R=9, void risk >= 20%) -> LOW_R_OR_POST_ROUND2_SKIP!
  const handLong = [c('♠J'), c('♠K'), c('♠9'), c('♠6'), c('♦K'), c('♦Q'), c('♦7'), c('♦2'), c('♥5')];
  const seqLong = evaluateColorTrumpVsSideTwo({
    seat: 0, hand: handLong, contract, trickNo: 1, voids, seenIds: seenKiller,
    isNap: true, isDeputy: false, myTrumpCount: 4, unseenTrumps: 4,
    hasTrumpJ: true, hasSameColorJ: false, hasTrumpA: false, sideMasters: 0,
    napNeed: 13, suitCounts: { '♠': 4, '♦': 4, '♥': 1, '♣': 0 }, unknownKittyCount: 0,
  });
  assert.equal(seqLong['♦']?.pattern, 'LOW_R_OR_POST_ROUND2_SKIP');

  // Case 3: Rock-solid trump sweep (6 trumps + 正J + 裏J + ♥A) -> ROCK_SOLID_TRUMP_SWEEP!
  const handSweep = [c('♠J'), c('♣J'), c('♠K'), c('♠Q'), c('♠10'), c('♠9'), c('♠6'), c('♥A'), c('♦2')];
  const seqSweep = evaluateColorTrumpVsSideTwo({
    seat: 0, hand: handSweep, contract, trickNo: 1, voids, seenIds: seenKiller,
    isNap: true, isDeputy: false, myTrumpCount: 6, unseenTrumps: 2,
    hasTrumpJ: true, hasSameColorJ: true, hasTrumpA: false, sideMasters: 1,
    napNeed: 13, suitCounts: { '♠': 6, '♣': 1, '♥': 1, '♦': 1 }, unknownKittyCount: 0,
  });
  assert.equal(seqSweep['♦']?.pattern, 'ROCK_SOLID_TRUMP_SWEEP');

  // Case 4: Thin-trump Napoleon (3 low trumps, 8 unseen trumps) with singleton ♦2 (R=12) -> GOLDEN_WINDOW_THIN_TRUMP!
  const handThin = [c('♠K'), c('♠9'), c('♠6'), c('♦2'), c('♥8'), c('♥5'), c('♥4'), c('♣8'), c('♣4')];
  const seenThin = new Set(['♥3', '♣3', '♠Q', '♠5', '♠7', '♠8', '♠4']);
  const seqThin = evaluateColorTrumpVsSideTwo({
    seat: 0, hand: handThin, contract, trickNo: 1, voids, seenIds: seenThin,
    isNap: true, isDeputy: false, myTrumpCount: 3, unseenTrumps: 5,
    hasTrumpJ: false, hasSameColorJ: false, hasTrumpA: false, sideMasters: 0,
    napNeed: 13, suitCounts: { '♠': 3, '♦': 1, '♥': 3, '♣': 2 }, unknownKittyCount: 0,
  });
  assert.equal(seqThin['♦']?.pattern, 'GOLDEN_WINDOW_THIN_TRUMP');
});

// ============================================================================
// 3. Yoromeki (♥Q) × Mighty (♠A) Behind-Seats-Only Risk & Sole-Guard Protection
// ============================================================================

test('3a. Behind-seats-only ♥Q risk: ♠A is 100% safe when only enemy behind is ♥-void', () => {
  const trick: TrickEntry[] = [
    { seat: 0, card: c('♦A') },
    { seat: 1, card: c('♦7') },
    { seat: 2, card: c('♦10') },
  ];
  const hand = [c('♠A'), c('♣4'), c('♥5')];
  // Only Seat 4 sits behind Seat 3, and Seat 4 is known ♥-void -> 0% ♥Q snipe risk!
  const voidsSafe: Array<Record<string, boolean>> = [{}, {}, {}, {}, { '♥': true }];
  const riskSafe = computeBehindHeartQRisk({
    seat: 3, hand, trick, voids: voidsSafe, seenIds: new Set(['♦A', '♦7', '♦10']),
    isTeammateSeat: s => s === 3 || s === 1,
  });
  assert.equal(riskSafe.mightySafeThisTrick, true);
  assert.equal(riskSafe.enemyBehindRisk, 0);

  // Contrast: Seat 4 is NOT ♥-void -> risk > 0, not safe!
  const riskUnsafe = computeBehindHeartQRisk({
    seat: 3, hand, trick, voids: [{}, {}, {}, {}, {}], seenIds: new Set(['♦A', '♦7', '♦10']),
    isTeammateSeat: s => s === 3 || s === 1,
  });
  assert.equal(riskUnsafe.mightySafeThisTrick, false);
  assert.ok(riskUnsafe.enemyBehindRisk > 0.2);
});

test('3b. Sole-guard ♥ protection: holding ♥Q + ♥4 while ♠A is unseen never pitches ♥4 on off-suit discard', () => {
  const contract: Contract = {
    nap: 0, deputy: 1, solo: false, suit: 'NT', num: 14, call: c('♦A'), revealedCall: true,
  };
  const trick: TrickEntry[] = [
    { seat: 0, card: c('♣A') },
    { seat: 1, card: c('♣10') },
  ];
  const hand = [c('♥Q'), c('♥4'), c('♦6'), c('♠5')];
  const voids: Array<Record<string, boolean>> = [{}, {}, { '♣': true }, {}, {}];

  const filtered = filterDominatedBlunders({
    seat: 2, hand, trick, trickNo: 2, contract,
    points: [3, 0, 1, 0, 0], allianceKittyPoints: 0, voids, playedCards: [], discardedKitty: [],
  }, hand);
  assert.ok(!filtered.some(x => x.id === '♥4'), 'Guard 5 must protect sole guard heart ♥4 while ♥Q is held and ♠A is unseen');

  const picked = grandmasterChooseCard(
    2, hand, hand, trick, 2, contract, [3, 0, 1, 0, 0], 0, voids, null, new Set(['♣A', '♣10']),
  );
  assert.notEqual(picked.id, '♥4', `Must not pitch sole guard ♥4, got ${picked.id}`);
  assert.notEqual(picked.id, '♥Q', `Must not pitch ♥Q, got ${picked.id}`);
});

// ============================================================================
// 4. Color Overruff Filter, Secret Deputy Stealth & Mid-Game All-Take Reserve
// ============================================================================

test('4a. Color overruff filter: Alliance does NOT waste 裏J on a 1pt trick right before Napoleon (♦-void, 正J unseen)', () => {
  const contract: Contract = {
    nap: 4, deputy: 1, solo: false, suit: '♠', num: 14, call: c('♠A'), revealedCall: true,
  };
  // Seat 0 leads ♦5, Seat 1 (Deputy) ruffs with ♠8 (1pt trick via ♦10 from Seat 2), Seat 3 (Alliance) sits right before Napoleon (Seat 4)!
  const trick: TrickEntry[] = [
    { seat: 0, card: c('♦5') },
    { seat: 1, card: c('♠8') },
    { seat: 2, card: c('♦10') },
  ];
  const hand = [c('♣J'), c('♥4'), c('♥7')]; // ♣J is 裏J!
  const voids: Array<Record<string, boolean>> = [{}, { '♦': true }, {}, { '♦': true }, { '♦': true }]; // Napoleon (Seat 4) is also ♦-void!
  const seen = new Set(['♦5', '♠8', '♦10']);

  const overruff = evaluateColorOverruffRisk({
    card: c('♣J'), seat: 3, hand, trick, contract, curWinPow: 5006,
    allyWinning: false, trickPts: 1, voids, seenIds: seen, seatsBehind: [4],
    isTeammateSeat: s => s === 0 || s === 2 || s === 3, onNapSide: false,
  });
  assert.equal(overruff.enemyCanOverOverruffBehind, true);
  assert.ok(overruff.overruffPenalty >= 400, `Expected steep overruff penalty >= 400, got ${overruff.overruffPenalty}`);

  const picked = grandmasterChooseCard(
    3, hand, hand, trick, 3, contract, [0, 2, 0, 2, 4], 0, voids, null, seen,
  );
  assert.equal(picked.id, '♥4', `Alliance must duck ♥4 and save 裏J ♣J instead of feeding Napoleon behind on 1pt trick, got ${picked.id}`);
});

test('4b. Secret Deputy stealth: stays stealth when Napoleon sits behind & can ruff, reveals when Napoleon already played & lost', () => {
  const contract: Contract = {
    nap: 4, deputy: 2, solo: false, suit: '♠', num: 14, call: c('♠A'), revealedCall: false,
  };
  const trickNapBehind: TrickEntry[] = [
    { seat: 0, card: c('♦A') },
    { seat: 1, card: c('♦10') },
  ];
  // Napoleon (Seat 4) sits behind and is ♦-void with trumps left -> stay stealth!
  const costHold = evaluateSecretDeputyRevealCost({
    contract, trick: trickNapBehind, trickNo: 2, trickPts: 2,
    curWinPow: 3012, allyWinning: false, seatsBehind: [3, 4],
    voids: [{}, {}, {}, {}, { '♦': true }], unseenTrumps: 6,
  });
  assert.ok(costHold > 100, `Secret deputy should stay stealth when Napoleon can ruff behind, got ${costHold}`);

  // Contrast: Napoleon (Seat 4) already played & lost -> rescue immediately!
  const trickNapPlayed: TrickEntry[] = [
    { seat: 4, card: c('♦5') },
    { seat: 0, card: c('♦A') },
    { seat: 1, card: c('♦10') },
  ];
  const costReveal = evaluateSecretDeputyRevealCost({
    contract, trick: trickNapPlayed, trickNo: 2, trickPts: 2,
    curWinPow: 3012, allyWinning: false, seatsBehind: [3],
    voids: [{}, {}, {}, {}, {}], unseenTrumps: 6,
  });
  assert.ok(costReveal < -80, `Secret deputy should reveal & rescue 2pt trick after Napoleon already lost, got ${costReveal}`);
});

test('4c. Mid-game 20pt all-take prophylaxis reserves Napoleon’s sole low loser card at trick 4', () => {
  const contract: Contract = {
    nap: 0, deputy: 2, solo: false, suit: '♠', num: 14, call: c('♠K'), revealedCall: true,
  };
  const hand = [c('♠A'), c('♠J'), c('♣J'), c('♠Q'), c('♥A'), c('♦4')];
  const plan = evaluateMidGameAllTakePlan({
    hand, contract, trickNo: 4, onNapSide: true,
    napPts: 10, allyPts: 0, allyNeed: 7, seenIds: new Set(['♠K']), unseenFaces: 6,
  });
  assert.equal(plan.reserveLoserMode, true);
  assert.equal(plan.reservedLoserCardId, '♦4', 'Must reserve ♦4 as guaranteed safety loser against 20pt all-take bust');
});

// ============================================================================
// 5. Next-Trick Lead-Seat Tempo Geometry
// ============================================================================

test('5. Next-trick lead-seat tempo strictly favors Napoleon 上家 (pos 4) over 下家 (pos 1)', () => {
  const contract: Contract = {
    nap: 2, deputy: 4, solo: false, suit: '♠', num: 14, call: c('♠A'), revealedCall: true,
  };
  const kamichaScore = computeNextLeadPositionScore(1, contract, false, 3); // (1-2+5)%5 = 4 (上家)
  const shimochaScore = computeNextLeadPositionScore(3, contract, false, 3); // (3-2+5)%5 = 1 (下家)
  assert.ok(kamichaScore > 10, `上家 score should be strongly positive, got ${kamichaScore}`);
  assert.ok(shimochaScore < -5, `下家 score should be negative, got ${shimochaScore}`);
  assert.ok(kamichaScore > shimochaScore + 20);
});

// ============================================================================
// 6. Endgame 100% Guaranteed-Win Proof & Risk-Averse CVaR Selection
// ============================================================================

test('6. Endgame selector strictly prefers 100% guaranteed-win move over higher-margin 90% gamble', () => {
  const gamble = c('♣K');
  const guaranteed = c('♠A');
  const stats: Record<string, EndgameCandidateStats> = {
    '♣K': {
      wins: 9.36, total: 10, exactWins: 9, exactLosses: 1,
      worldScores: [1.04, 1.04, 1.04, 1.04, 1.04, 1.04, 1.04, 1.04, 1.04, 0.0],
    },
    '♠A': {
      wins: 10.0, total: 10, exactWins: 10, exactLosses: 0,
      worldScores: [1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0],
    },
  };
  const chosen = selectGuaranteedOrSafeEndgameMove([gamble, guaranteed], stats, 10);
  assert.equal(chosen.id, '♠A', 'Must pick 100% guaranteed winner ♠A over risky gamble ♣K');

  // Also verify CVaR risk aversion when neither is 100% guaranteed:
  // volatile has slightly higher mean (0.80 vs 0.79) but catastrophic 0.0 tail vs safe's 0.65 floor
  const volatileCard = c('♦Q');
  const steadyCard = c('♥A');
  const statsCvar: Record<string, EndgameCandidateStats> = {
    '♦Q': {
      wins: 8.0, total: 10, exactWins: 8, exactLosses: 2,
      worldScores: [1, 1, 1, 1, 1, 1, 1, 1, 0, 0],
    },
    '♥A': {
      wins: 7.9, total: 10, exactWins: 8, exactLosses: 2,
      worldScores: [0.85, 0.85, 0.85, 0.85, 0.85, 0.85, 0.8, 0.7, 0.65, 0.65],
    },
  };
  const chosenCvar = selectGuaranteedOrSafeEndgameMove([volatileCard, steadyCard], statsCvar, 10);
  assert.equal(chosenCvar.id, '♥A', 'CVaR tail blend must prefer steady floor ♥A over volatile 0.0-tail ♦Q');
});

// ============================================================================
// 7. Max-Rank Elimination Inference & Realistic Unseen Kitty Prior
// ============================================================================

test('7a. Max-Rank elimination drops unseen ♦K/♦Q/♦A likelihood when enemy followed ♦5 under ♦9 on a 2pt trick', () => {
  const contract: Contract = {
    nap: 0, deputy: 4, solo: false, suit: 'NT', num: 14, call: c('♠A'), revealedCall: true,
  };
  // Trick 0: Seat 0 (Nap) led ♦9, Seat 1 played ♦10 (Nap didn't win, wait -> let Nap win with ♦9? Make Seat 0 play ♦J, Seat 1 ♦10, Seat 2 ♦5!)
  const playedCards = [
    { ...c('♦J'), seat: 0 },
    { ...c('♦10'), seat: 1 },
    { ...c('♦5'), seat: 2 },
    { ...c('♦4'), seat: 3 },
    { ...c('♦6'), seat: 4 },
  ];
  const belief = buildBeliefModel({
    seat: 1,
    hand: [c('♣A'), c('♣K'), c('♥A'), c('♥K'), c('♠K'), c('♠Q'), c('♠9'), c('♣7'), c('♥7')],
    contract,
    playedCards,
    discardedKitty: [],
    trick: [],
    trickNo: 1,
    voids: [{}, {}, {}, {}, {}],
    bidHistory: [],
  });
  // Seat 2 (Alliance) followed ♦5 under Napoleon's ♦J on a 2pt trick -> ♦K, ♦Q, ♦A bias for Seat 2 must drop well below 1.0!
  assert.ok((belief.cardSeatBias['♦K']?.[2] ?? 1) < 0.4, `Expected ♦K bias for seat 2 < 0.4, got ${belief.cardSeatBias['♦K']?.[2]}`);
  assert.ok((belief.cardSeatBias['♦A']?.[2] ?? 1) < 0.4, `Expected ♦A bias for seat 2 < 0.4, got ${belief.cardSeatBias['♦A']?.[2]}`);
});

test('7b. Unseen Napoleon kitty sampler strongly avoids putting ♠A / 正J / trumps into hidden kitty', () => {
  const contract: Contract = {
    nap: 0, deputy: 4, solo: false, suit: '♠', num: 15, call: c('♣A'), revealedCall: true,
  };
  const myHand = [c('♦A'), c('♦K'), c('♦Q'), c('♦9'), c('♦7'), c('♥K'), c('♥9'), c('♥7'), c('♣9'), c('♣7')];
  const belief = buildBeliefModel({
    seat: 1, hand: myHand, contract, playedCards: [], discardedKitty: [], trick: [], trickNo: 0,
    voids: [{}, {}, {}, {}, {}], bidHistory: [],
  });
  const rng = makeRng(20261125);
  let roleOrTrumpInKitty = 0;
  let lowNonTrumpInKitty = 0;
  const trials = 160;
  for (let i = 0; i < trials; i++) {
    const hands = sampleConstrainedWorld(belief, rng, contract);
    const dealt = new Set<string>();
    for (const h of hands) for (const card of h) dealt.add(card.id);
    for (const u of belief.unseens) {
      if (!dealt.has(u.id)) {
        if (u.id === '♠A' || u.id === '♠J' || u.id === '♣J' || u.suit === '♠') roleOrTrumpInKitty++;
        else if (!['10', 'J', 'Q', 'K', 'A'].includes(u.rank)) lowNonTrumpInKitty++;
      }
    }
  }
  assert.ok(
    lowNonTrumpInKitty > roleOrTrumpInKitty * 4,
    `Hidden kitty must heavily favor low non-trumps (${lowNonTrumpInKitty}) over trumps/roles (${roleOrTrumpInKitty})`,
  );
});

// ============================================================================
// 8. Auction-Conditioned Opponent Hand Sampler
// ============================================================================

test('8. Auction-conditioned dealer concentrates ♥ length & ♥J into opponent seat that bid ♥15', () => {
  const napHand = [c('♠A'), c('♠J'), c('♠K'), c('♠Q'), c('♠9'), c('♠7'), c('♣J'), c('♣A'), c('♦A'), c('♦4')];
  const discard = [c('♣3'), c('♦3')];
  const excl = new Set([...napHand.map(x => x.id), ...discard.map(x => x.id)]);
  const pool40: Card[] = [];
  for (const s of ['♣', '♦', '♥', '♠'] as Suit[]) {
    for (const r of ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A']) {
      const id = `${s}${r}`;
      if (!excl.has(id)) pool40.push(c(id));
    }
  }
  const rng = makeRng(7777);
  let seat1Hearts = 0;
  let otherAvgHearts = 0;
  let seat1HeartJ = 0;
  const trials = 200;
  for (let i = 0; i < trials; i++) {
    const deals = dealAuctionConditionedFourHands(pool40, rng, '♠', {
      napSeat: 0,
      bidHistory: [
        { seat: 1, num: 15, suit: '♥', action: 'bid' },
        { seat: 2, num: 0, suit: 'PASS', action: 'approve' },
        { seat: 3, num: 0, suit: 'PASS', action: 'approve' },
        { seat: 4, num: 0, suit: 'PASS', action: 'approve' },
      ],
    });
    assert.equal(deals.length, 4);
    assert.equal(deals[0].length, 10);
    seat1Hearts += deals[0].filter(x => x.suit === '♥').length;
    if (deals[0].some(x => x.id === '♥J')) seat1HeartJ++;
    otherAvgHearts += (deals[1].filter(x => x.suit === '♥').length + deals[2].filter(x => x.suit === '♥').length + deals[3].filter(x => x.suit === '♥').length) / 3;
  }
  const avg1 = seat1Hearts / trials;
  const avgOther = otherAvgHearts / trials;
  assert.ok(avg1 > avgOther + 1.0, `Seat 1 (bid ♥15) avg ♥ (${avg1.toFixed(2)}) must clearly exceed passive seats (${avgOther.toFixed(2)})`);
  assert.ok(seat1HeartJ / trials > 0.45, `Seat 1 (bid ♥15) ♥J share (${(seat1HeartJ / trials).toFixed(2)}) must clearly exceed uniform 0.25`);
});

// ============================================================================
// 9. High-Bid (16+) Rollout Non-Truncation & Partner Synergy Calibration
// ============================================================================

test('9a. Bid rollout plays full 10 tricks without 14-point truncation so monster hands evaluate properBid >= 17', () => {
  const monsterHand = ['♠A', '♠J', '♣J', '♠K', '♠Q', '♠10', '♠9', '♦A', '♥A', '♣A'].map(c);
  const openKitty = ['♠8', '♦K'].map(c);
  const params = defaultStrategy();
  const analysis = analyzeHandForBid(monsterHand, '♠', {
    params,
    openKitty,
    playRolloutFn: chooseCardToPlay,
    sampleCount: 10,
  });
  const maxSample = Math.max(...((analysis.rollout?.sampleScores as number[]) || [0]));
  assert.ok(maxSample >= 17, `Full-round rollout must reach >=17 points on monster hand (got max=${maxSample})`);
  assert.ok((analysis.bidOutcome?.pMake?.[16] ?? 0) >= 0.48, `Expected blended pMake[16] >= 0.48, got ${analysis.bidOutcome?.pMake?.[16]}`);

  const res = computeProperBid(monsterHand, '♠', params, 0, [], null, openKitty, [], [{}, {}, {}, {}, {}], [], 1, null, {
    skipPlan: true,
    useRollout: true,
  });
  assert.ok(res.properBid >= 17, `Expected monster hand live properBid >= 17, got ${res.properBid}`);

  const gmVerify = verifyBidWithGrandmasterRollout(monsterHand, openKitty, '♠', 45, 17);
  assert.ok(gmVerify.rateSafeCeiling >= 17, `Expected Grandmaster verify ceiling >= 17, got ${gmVerify.rateSafeCeiling}`);
});

test('9b. Partner synergy S1/S2 signals scale to 16 for genuine 2-role deputy support while capping thin support at 15', () => {
  const params = defaultStrategy();
  // Strong 2-role deputy support for ♠ (♠A + ♣J + side Aces) over 15♠ -> S1 16♠ allowed
  const strongDeputyHand = ['♠A', '♣J', '♠9', '♦A', '♥A', '♦8', '♦6', '♥7', '♣6', '♣4'].map(c);
  const strongRole = determineRole(strongDeputyHand, params, []);
  const strongDec: any = decideNextBid(
    strongDeputyHand,
    { num: 15, suit: '♠', player: 0 },
    strongRole,
    { ...params, disableBidRollout: true } as any,
    [],
    { bidHistory: [{ seat: 0, round: 1, num: 15, suit: '♠' }], mySeat: 1, openKitty: [], round: 1, minBid: 13 },
  );
  assert.equal(strongDec.type, 'BID', `Strong 2-role deputy should bid 16 support over 15♠, got ${strongDec.type} (${strongDec.reason})`);
  assert.ok(strongDec.num >= 15 && (strongDec.num === 16 || strongDec.suit === 'NT'), `Expected 16♠ or 15NT/16NT signal, got ${strongDec.num}${strongDec.suit}`);

  // Thin 1-role support (only ♣J + middling cards) over 15♠ -> must PASS (stay capped at 15)
  const thinDeputyHand = ['♣J', '♠8', '♠5', '♦9', '♦6', '♦4', '♥9', '♥6', '♣7', '♣3'].map(c);
  const thinRole = determineRole(thinDeputyHand, params, []);
  const thinDec: any = decideNextBid(
    thinDeputyHand,
    { num: 15, suit: '♠', player: 0 },
    thinRole,
    { ...params, disableBidRollout: true } as any,
    [],
    { bidHistory: [{ seat: 0, round: 1, num: 15, suit: '♠' }], mySeat: 1, openKitty: [], round: 1, minBid: 13 },
  );
  assert.equal(thinDec.type, 'PASS', `Thin 1-role support must NOT push 15♠ to 16, got ${thinDec.type} ${thinDec.num}${thinDec.suit}`);
});

test('9c. Dominant powerhouse hand executes EV-optimal POWER_JUMP (>=16) over opponent 13♥ instead of creeping at 13♠', () => {
  const monsterHand = ['♠A', '♠J', '♣J', '♠K', '♠Q', '♠10', '♠9', '♦A', '♥A', '♣A'].map(c);
  const openKitty = ['♠8', '♦K'].map(c);
  const params = defaultStrategy();
  const role = determineRole(monsterHand, params, openKitty);
  const dec: any = decideNextBid(
    monsterHand,
    { num: 13, suit: '♥', player: 0 },
    role,
    params,
    [],
    { bidHistory: [{ seat: 0, round: 1, num: 13, suit: '♥' }], mySeat: 1, openKitty, round: 1, minBid: 13 },
  );
  assert.equal(dec.type, 'BID');
  assert.equal(dec.suit, '♠');
  assert.ok(dec.num >= 16, `Powerhouse hand should jump to >=16♠ for Keiteki (bid-12) EV, got ${dec.num}${dec.suit}`);
  assert.equal(dec.intent, 'POWER_JUMP');
});

test('9d. 20 all-take god hand evaluates true pMake[20] without avoidAllTake self-sabotage, bids 20 on clean kitty, and NEVER bids 20 if forced to discard a face card', () => {
  const godHand = ['♠A', '♠J', '♣J', '♠K', '♠Q', '♠10', '♠9', '♥A', '♦A', '♣A'].map(c);
  const cleanKitty = ['♣3', '♦4'].map(c);
  const params = defaultStrategy();

  // Clean non-face kitty -> rollout must measure true 20 sweep rate (not ducking at 19!)
  const properClean = computeProperBid(godHand, '♠', params, 0, [], null, cleanKitty, [], [{}, {}, {}, {}, {}], [], 1, null, {
    skipPlan: true,
    useRollout: true,
  });
  assert.ok((properClean.analysis?.rollout?.pMake?.[20] ?? 0) >= 0.60, `Clean-kitty god hand rollout pMake[20] must be >= 0.60, got ${properClean.analysis?.rollout?.pMake?.[20]}`);

  const roleClean = determineRole(godHand, params, cleanKitty);
  const openDec: any = decideNextBid(
    godHand,
    { num: 12, suit: '', player: -1 },
    roleClean,
    params,
    [],
    { bidHistory: [], mySeat: 0, openKitty: cleanKitty, round: 1, minBid: 13 },
  );
  assert.equal(openDec.type, 'BID');
  assert.equal(openDec.suit, '♠');
  assert.equal(openDec.num, 20, `God hand with clean kitty should open directly at 20♠, got ${openDec.num}${openDec.suit}`);

  const over19Dec: any = decideNextBid(
    godHand,
    { num: 19, suit: '♥', player: 1 },
    roleClean,
    params,
    [],
    { bidHistory: [{ seat: 1, round: 1, num: 19, suit: '♥' }], mySeat: 0, openKitty: cleanKitty, round: 1, minBid: 13 },
  );
  assert.equal(over19Dec.type, 'BID');
  assert.equal(over19Dec.suit, '♠');
  assert.equal(over19Dec.num, 20, `God hand with clean kitty must overcall 19♥ with 20♠ (not pass), got ${over19Dec.num}${over19Dec.suit}`);

  // All-face hand + face kitty (11 face cards in 12 -> at least 1 face MUST go to kitty -> 20 is mathematically impossible!)
  const allFaceHand = ['♠A', '♠J', '♣J', '♠K', '♠Q', '♠10', '♥A', '♦A', '♣A', '♥Q'].map(c);
  const faceKitty = ['♦K', '♣K'].map(c);
  const verifyImpossible = verifyBidWithGrandmasterRollout(allFaceHand, faceKitty, '♠', 45, 20);
  assert.equal(verifyImpossible.pMake[20], 0, `20 must be strictly 0% when forced to discard face cards, got ${verifyImpossible.pMake[20]}`);
  const roleFace = determineRole(allFaceHand, params, faceKitty);
  const over19Face: any = decideNextBid(
    allFaceHand,
    { num: 19, suit: '♠', player: 1 },
    roleFace,
    params,
    [],
    { bidHistory: [{ seat: 1, round: 1, num: 19, suit: '♠' }], mySeat: 0, openKitty: faceKitty, round: 1, minBid: 13 },
  );
  assert.notEqual(over19Face.num, 20, `Must NEVER bid 20 when forced to discard face cards into kitty`);
});

test('9e. Keiteki 18/19 sweep-kitty alignment: 1-face kitty sweep bids 19 & discards 1 face; 2-face kitty sweep bids 18 & discards 2 faces', () => {
  const params = defaultStrategy();
  // True 10-trick sweep core (♠A, ♠J, ♣J, ♠K, ♠Q, ♠10, ♠9, ♥A, ♦A, ♣A)
  const sweepCore = ['♠A', '♠J', '♣J', '♠K', '♠Q', '♠10', '♠9', '♥A', '♦A', '♣A'].map(c);

  // 1-face kitty sweep: must discard ♣Q + ♦4 (1 face) -> exact 19 sweep with 0% all-take bust
  const kitty1Face = ['♣Q', '♦4'].map(c);
  const v19 = verifyBidWithGrandmasterRollout(sweepCore, kitty1Face, '♠', 60, 0);
  assert.equal(v19.kittyFacesByBid[19], 1, `Expected 1-face kitty plan for 19 sweep, got ${v19.kittyFacesByBid[19]}`);
  assert.equal(v19.pMake[20], 0, `1-face kitty cannot make 20`);
  assert.ok(v19.pMake[19] >= 0.70, `Expected 1-face 19-sweep pMake[19] >= 0.70, got ${v19.pMake[19]}`);
  const role19 = determineRole(sweepCore, params, kitty1Face);
  const dec19: any = decideNextBid(
    sweepCore,
    { num: 12, suit: '', player: -1 },
    role19,
    params,
    [],
    { bidHistory: [], mySeat: 0, openKitty: kitty1Face, round: 1, minBid: 13 },
  );
  assert.equal(dec19.type, 'BID');
  assert.equal(dec19.num, 19, `10-trick sweep with 1 kitty face must stand at 19♠, got ${dec19.num}${dec19.suit}`);
  const disc19 = chooseDiscard([...sweepCore, ...kitty1Face], '♠', { num: 19, params });
  const disc19Faces = disc19.filter(card => FACE.includes(card.rank)).length;
  assert.equal(disc19Faces, 1, `On a 19 contract, sweep hand should discard exactly 1 face card (0% all-take bust), got ${disc19.map(x => x.id).join(',')}`);

  // 2-face kitty sweep: must discard ♣Q + ♦10 (2 faces) -> exact 18 sweep with 0% all-take bust
  const kitty2Face = ['♣Q', '♦10'].map(c);
  const v18 = verifyBidWithGrandmasterRollout(sweepCore, kitty2Face, '♠', 60, 0);
  assert.equal(v18.kittyFacesByBid[18], 2, `Expected 2-face kitty plan for 18 sweep, got ${v18.kittyFacesByBid[18]}`);
  assert.equal(v18.pMake[19], 0, `2-face kitty cannot make 19`);
  assert.equal(v18.pMake[20], 0, `2-face kitty cannot make 20`);
  assert.ok(v18.pMake[18] >= 0.70, `Expected 2-face 18-sweep pMake[18] >= 0.70, got ${v18.pMake[18]}`);
  const role18 = determineRole(sweepCore, params, kitty2Face);
  const dec18: any = decideNextBid(
    sweepCore,
    { num: 12, suit: '', player: -1 },
    role18,
    params,
    [],
    { bidHistory: [], mySeat: 0, openKitty: kitty2Face, round: 1, minBid: 13 },
  );
  assert.equal(dec18.type, 'BID');
  assert.equal(dec18.num, 18, `10-trick sweep with 2 kitty faces must stand at 18♠, got ${dec18.num}${dec18.suit}`);
  const disc18 = chooseDiscard([...sweepCore, ...kitty2Face], '♠', { num: 18, params });
  const disc18Faces = disc18.filter(card => FACE.includes(card.rank)).length;
  assert.equal(disc18Faces, 2, `On an 18 sweep contract with 2 off-suit faces, should discard both faces cleanly, got ${disc18.map(x => x.id).join(',')}`);
});

// ============================================================================
// 10. Auction Accuracy, Same-Color Pile-On Prevention & Signal Discipline
// ============================================================================

test('10a. Red openKitty does not inflate weak hands into NAP or allow 3+ seats to pile onto ♥/♦', () => {
  const params = { ...defaultStrategy(), disableBidRollout: true, bidTimeBudgetMs: 0 } as any;
  const redKitty = ['♥K', '♥Q'].map(c);

  const weakHand = ['♥9', '♥6', '♦7', '♦4', '♣K', '♣8', '♣3', '♠9', '♠6', '♠2'].map(c);
  const weakRole = determineRole(weakHand, params, redKitty);
  assert.notEqual(weakRole.role, 'NAP', `Weak red hand boosted only by openKitty must not become NAP (got ${weakRole.role}, nScore=${weakRole.nScore.toFixed(1)})`);

  // Already 2 seats staked red (Seat 0: 13♦, Seat 1: 13♥ S2) -> weak/mediocre red seats 2, 3, 4 must PASS
  const thirdRedMediocre = ['♥J', '♥8', '♥4', '♦9', '♦5', '♣Q', '♣7', '♣2', '♠10', '♠4'].map(c);
  const thirdRole = determineRole(thirdRedMediocre, params, redKitty);
  const history = [
    { seat: 0, round: 1, num: 13, suit: '♦' },
    { seat: 1, round: 1, num: 13, suit: '♥' },
  ];
  const dec: any = decideNextBid(
    thirdRedMediocre,
    { num: 13, suit: '♥', player: 1 },
    thirdRole,
    params,
    [],
    { bidHistory: history, mySeat: 2, openKitty: redKitty, round: 1, minBid: 13 },
  );
  assert.equal(dec.type, 'PASS', `Third weak/mediocre seat must NOT pile onto ♥/♦ after 2 red bidders, got ${dec.num}${dec.suit} (${dec.intent}: ${dec.reason})`);
});

test('10b. Opener protects partner S2 at 13 without weak 13NT hijack, and opposite-color rival never sends S4 to competitor', () => {
  const params = { ...defaultStrategy(), disableBidRollout: true, bidTimeBudgetMs: 0 } as any;

  // Case A: Seat 0 opened 13♣, partner Seat 1 replied 13♠ (S2). Seat 0 with marginal 13 hand must not hijack with weak 13NT or over-push to 14♣.
  const openerHand = ['♣A', '♣K', '♣9', '♣5', '♣3', '♠9', '♠4', '♦Q', '♥8', '♥4'].map(c);
  const openerRole = determineRole(openerHand, params, []);
  const decA: any = decideNextBid(
    openerHand,
    { num: 13, suit: '♠', player: 1 },
    openerRole,
    params,
    [],
    {
      bidHistory: [
        { seat: 0, round: 1, num: 13, suit: '♣' },
        { seat: 1, round: 1, num: 13, suit: '♠' },
      ],
      mySeat: 0,
      openKitty: [],
      round: 1,
      minBid: 13,
    },
  );
  if (decA.type === 'BID') {
    assert.notEqual(decA.suit, 'NT', `Opener must not hijack partner 13♠ (S2) with weak 13NT`);
    assert.ok(!(decA.num === 14 && (decA.properBid ?? 0) < 14), `Must not push partner 13♠ to 14 on sub-14 hand`);
  }

  // Case B: Seat 4 opened 13♥, rival Seat 0 overcalled 13♠. Seat 4 holds ♠A but cannot beat 13♠ with ♥ -> must PASS, never send S4 13NT to support Seat 0's 13♠.
  const rivalOpenerHand = ['♠A', '♠6', '♥K', '♥Q', '♥8', '♥4', '♣K', '♣7', '♦9', '♦3'].map(c);
  const rivalRole = determineRole(rivalOpenerHand, params, []);
  const decB: any = decideNextBid(
    rivalOpenerHand,
    { num: 13, suit: '♠', player: 0 },
    rivalRole,
    params,
    [],
    {
      bidHistory: [
        { seat: 4, round: 1, num: 13, suit: '♥' },
        { seat: 0, round: 1, num: 13, suit: '♠' },
      ],
      mySeat: 4,
      openKitty: [],
      round: 1,
      minBid: 13,
    },
  );
  assert.notEqual(decB.intent, 'S4', `Prior ♥ opener must NOT emit S4 support signal for competing ♠ bidder`);
  assert.equal(decB.type, 'PASS', `Prior ♥ opener without 14♥ overcall strength should PASS vs competing 13♠, got ${decB.num}${decB.suit} (${decB.intent})`);
});

test('10c. Signal & defense anti-inflation: S3/S1/S4 reject thin hands, and trump-without-stoppers / NT-without-Mighty are penalized', () => {
  const params = { ...defaultStrategy(), disableBidRollout: true, bidTimeBudgetMs: 0 } as any;

  // Bare off-suit red Aces without ♣/♠J must fail canSendS3 for highSuit='♠'
  const offSuitAceHand = ['♥A', '♦A', '♥K', '♥7', '♦8', '♦5', '♠8', '♠4', '♥4', '♦3'].map(c);
  assert.equal(canSendS3(offSuitAceHand, params, '♠'), false, 'Off-suit red Aces with 0 clubs/Jacks must not trigger S3 for ♠');

  // Bare ♦J + three 2s/low cards without Aces/K/Q must not S1 14♥ over 13♥
  const bareJackS1Hand = ['♦J', '♥6', '♥4', '♥2', '♣7', '♣2', '♦9', '♦5', '♠8', '♠3'].map(c);
  assert.equal(canSendS1(bareJackS1Hand, '♥', params), true);
  const bareRole = determineRole(bareJackS1Hand, params, []);
  const s1Dec: any = decideNextBid(
    bareJackS1Hand,
    { num: 13, suit: '♥', player: 0 },
    bareRole,
    params,
    [],
    { bidHistory: [{ seat: 0, round: 1, num: 13, suit: '♥' }], mySeat: 2, openKitty: [], round: 1, minBid: 13 },
  );
  assert.equal(s1Dec.type, 'PASS', `Bare ♦J without Aces/K/Q must PASS over 13♥ instead of pushing S1 to 14♥, got ${s1Dec.num}${s1Dec.suit}`);

  // Bare ♠A with zero side Aces must not send S4 13NT over 13♥
  const bareMightyHand = ['♠A', '♠5', '♠3', '♣K', '♣8', '♣4', '♦9', '♦6', '♥7', '♥2'].map(c);
  const mightyRole = determineRole(bareMightyHand, params, []);
  const s4Dec: any = decideNextBid(
    bareMightyHand,
    { num: 13, suit: '♥', player: 0 },
    mightyRole,
    params,
    [],
    { bidHistory: [{ seat: 0, round: 1, num: 13, suit: '♥' }], mySeat: 1, openKitty: [], round: 1, minBid: 13 },
  );
  assert.notEqual(s4Dec.intent, 'S4', `Bare ♠A without side Aces must not send S4 13NT`);

  // Defense checks: NO_SIDE_STOPPERS in Color and NT_NO_MIGHTY in NT keep weak stoppers from overbidding
  const noStopperSpade = ['♠K', '♠10', '♠6', '♠5', '♥K', '♥Q', '♣J', '♣4', '♦8', '♦3'].map(c);
  const colorAnal = analyzeHandForBid(noStopperSpade, '♠', { params, sampleCount: 0 });
  assert.ok(colorAnal.defensive.losses.some((l: any) => l.type === 'NO_SIDE_STOPPERS'), 'Color hand missing ♠A & all side Aces must flag NO_SIDE_STOPPERS');

  const noMightyNT = ['♥A', '♥K', '♣A', '♣Q', '♦K', '♦Q', '♦9', '♠K', '♠J', '♠4'].map(c);
  const ntAnal = analyzeHandForBid(noMightyNT, 'NT', { params, sampleCount: 0 });
  assert.ok(ntAnal.defensive.losses.some((l: any) => l.type === 'NT_NO_MIGHTY'), 'NT hand missing ♠A must flag NT_NO_MIGHTY');
  const ntStrat = computeOptimalBidStrategy(noMightyNT, 'NT', { params, mySeat: 0 });
  assert.ok((ntStrat.maxProfitableBid ?? 0) <= 14, `NT without ♠A should not rate >=15 profitable, got ${ntStrat.maxProfitableBid}`);
});

test('10d. 45-deal live 52-card engine auction stress invariant: zero 4-5 seat same-color pile-ons and healthy bidder density', () => {
  const fastParams = { ...defaultStrategy(), disableBidRollout: true, bidTimeBudgetMs: 0 } as any;
  const makeShuffled52 = (seed: number) => {
    const rng = makeRng(seed);
    const deck: Card[] = [];
    for (const s of SUITS) for (const r of RANKS) deck.push({ suit: s, rank: r, id: `${s}${r}` });
    for (let i = deck.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [deck[i], deck[j]] = [deck[j], deck[i]];
    }
    return deck;
  };

  let stood = 0;
  let totalBidders = 0;
  let fiveTotal = 0;
  let fiveSame = 0;
  let fourSame = 0;
  for (let d = 0; d < 45; d++) {
    let st = createMatchState(['C0', 'C1', 'C2', 'C3', 'C4'], [true, true, true, true, true]);
    st = dealRound(st, makeShuffled52(5151 + d * 7919));
    st = enterPrepOrAuction(st);
    let seatCursor = d % 5;
    let safety = 0;
    while (st.phase === 'auction' && safety++ < 60) {
      let anyBid = false;
      for (let k = 0; k < 5 && st.phase === 'auction'; k++) {
        const seat = (seatCursor + k) % 5;
        if (st.auction!.approved[seat]) continue;
        const h = st.players[seat].hand;
        const role = determineRole(h, fastParams, st.openKitty);
        const dec = decideNextBid(h, st.auction!.high, role, fastParams, [], {
          bidHistory: st.bidHistory,
          mySeat: seat,
          openKitty: st.openKitty,
          matchScores: st.matchScores,
          round: st.round,
          minBid: st.auction!.minBid,
        });
        if (dec.type === 'BID') {
          st = applyAuctionAction(st, seat, { type: 'bid', num: dec.num, suit: dec.suit as BidSuit, intent: dec.intent });
          seatCursor = (seat + 1) % 5;
          anyBid = true;
          break;
        }
        st = applyAuctionAction(st, seat, { type: 'approve' });
      }
      if (!anyBid && st.phase === 'auction') {
        for (let s = 0; s < 5 && st.phase === 'auction'; s++) {
          if (!st.auction!.approved[s]) st = applyAuctionAction(st, s, { type: 'approve' });
        }
      }
    }
    if (!st.contract) continue;
    stood++;
    const realBids = st.bidHistory.filter((b: any) => (b.num || 0) >= 13);
    const uniqueSeats = new Set(realBids.map((b: any) => b.seat));
    totalBidders += uniqueSeats.size;
    if (uniqueSeats.size >= 5) fiveTotal++;
    for (const [s1, s2] of [['♠', '♣'], ['♥', '♦']] as const) {
      const sameColorSeats = new Set(realBids.filter((b: any) => b.suit === s1 || b.suit === s2).map((b: any) => b.seat)).size;
      if (sameColorSeats >= 5) fiveSame++;
      else if (sameColorSeats >= 4) fourSame++;
    }
  }
  const avgBidders = totalBidders / Math.max(1, stood);
  assert.equal(fiveSame, 0, `Expected 0 deals where all 5 seats bid same color, got ${fiveSame}`);
  assert.equal(fourSame, 0, `Expected 0 deals where 4+ seats bid same color, got ${fourSame}`);
  assert.equal(fiveTotal, 0, `Expected 0 deals where all 5 seats bid, got ${fiveTotal}`);
  assert.ok(stood >= 40, `Expected >=40/45 deals to find a Napoleon, got ${stood}`);
  assert.ok(avgBidders < 2.8, `Expected avg unique bidders < 2.8, got ${avgBidders.toFixed(2)}`);
});

// ============================================================================
// 11. Regression Suite: Strategic Bug Fixes Across Play, Bidding & Rollout
// ============================================================================

test('11a. Provisional Same-2 at trick.length < 4: 2nd-seat Enemy 2 is not ally-locked and Ally Ace cannot assume it beats led 2', () => {
  const contract: Contract = {
    nap: 0, deputy: 4, solo: false, suit: '♠', num: 14, call: c('♣J'), revealedCall: true,
  };
  // Ally (seat 1) leads ♦A, Enemy Napoleon (seat 0) plays ♦2 at trick.length === 2. Seat 2 (Ally) acts 3rd.
  const lockCheck = isCurrentWinnerLocked({
    hand: [c('♠8'), c('♥4')],
    legal: [c('♠8'), c('♥4')],
    trick: [{ seat: 1, card: c('♦A') }, { seat: 0, card: c('♦2') }],
    trickNo: 2,
    contract,
    playedCards: [],
    voids: [{}, {}, { '♦': true }, {}, {}],
    seat: 2,
    deputy: 4,
    params: defaultStrategy(),
    points: [0, 0, 0, 0, 0],
    discardedKitty: [],
  });
  assert.equal(lockCheck.winnerEntry?.seat, 0, 'At trick.length === 2, ♦2 provisionally leads over ♦A');
  assert.equal(lockCheck.locked, false, '2nd-seat provisional ♦2 must NOT lock ♦A as winner nor be immutable before remaining seats follow');

  // Seat 1 (Ally) leads ♦2 on trick 2; Seat 2 (Ally) holds [♦A, ♦4]: ♦A must NOT score as winning ♦2!
  const trickWithTwo: TrickEntry[] = [{ seat: 1, card: c('♦2') }];
  const followOnTwo = chooseCardToPlay({
    hand: [c('♦A'), c('♦4'), c('♥7')],
    legal: [c('♦A'), c('♦4')],
    trick: trickWithTwo,
    trickNo: 2,
    contract,
    playedCards: [],
    voids: [{}, {}, {}, {}, {}],
    seat: 2,
    deputy: 4,
    isMySideNap: false,
    isCurrentNapWinning: false,
    isRevealed: true,
    isNapLeading: false,
    lastSeat: false,
    params: defaultStrategy(),
    points: [2, 2, 0, 0, 0],
    discardedKitty: [],
  });
  assert.equal(followOnTwo?.id, '♦4', `Must feed ♦4 (not waste ♦A thinking ♦A beats ally ♦2), got ${followOnTwo?.id}`);
});

test('11b. NT Deputy discipline: never wastes losing called card onto Enemy ♣A, ducks 0-pt 5th-seat non-critical, and obeys napStrongLeadHold', () => {
  const contract: Contract = {
    nap: 0, deputy: -1, solo: false, suit: 'NT', num: 15, call: c('♣J'), revealedCall: false,
  };
  // 1) Seat 1 (Enemy) leads ♣A on Trick 2; Seat 2 (2nd-seat Deputy) holds [♣J, ♣4]. ♣J loses to ♣A -> never blind-throw called ♣J!
  const avoidLosingReveal = chooseCardToPlay({
    hand: [c('♣J'), c('♣4'), c('♥9'), c('♦6')],
    legal: [c('♣J'), c('♣4')],
    trick: [{ seat: 1, card: c('♣A') }],
    trickNo: 2,
    contract,
    playedCards: [],
    voids: [{}, {}, {}, {}, {}],
    seat: 2,
    deputy: 2,
    isMySideNap: true,
    isCurrentNapWinning: false,
    isRevealed: false,
    isNapLeading: false,
    lastSeat: false,
    params: defaultStrategy(),
    points: [2, 0, 0, 0, 0],
    discardedKitty: [],
    call: c('♣J'),
    players: Array(5).fill({ handCount: 8 }),
  });
  assert.equal(avoidLosingReveal?.id, '♣4', `2nd-seat NT Deputy must not waste losing called ♣J onto Enemy ♣A, got ${avoidLosingReveal?.id}`);

  // 2) Seat 4 (5th-seat Deputy) facing Enemy ♣6 winning 0-pt trick, non-critical (allyPts=0, margin=6): ducks 0-pt trick with ♣4
  const duckZeroPtLast = chooseCardToPlay({
    hand: [c('♣J'), c('♣4'), c('♥9'), c('♦6')],
    legal: [c('♣J'), c('♣4')],
    trick: [
      { seat: 1, card: c('♣6') },
      { seat: 2, card: c('♣5') },
      { seat: 3, card: c('♣3') },
      { seat: 0, card: c('♥4') },
    ],
    trickNo: 1,
    contract: { ...contract, call: c('♣J') },
    playedCards: [],
    voids: [{ '♣': true }, {}, {}, {}, {}],
    seat: 4,
    deputy: 4,
    isMySideNap: true,
    isCurrentNapWinning: false,
    isRevealed: false,
    isNapLeading: false,
    lastSeat: true,
    params: defaultStrategy(),
    points: [2, 0, 0, 0, 0],
    discardedKitty: [],
    call: c('♣J'),
    players: Array(5).fill({ handCount: 9 }),
  });
  assert.equal(duckZeroPtLast?.id, '♣4', `5th-seat NT Deputy must duck non-critical 0-pt trick instead of exposing ♣J, got ${duckZeroPtLast?.id}`);

  // 3) Napoleon leads ♣2 (strong live Same-2 lead) with ♣A unseen/Nap side, 2nd-seat NT Deputy holds [♣J, ♣4] -> napStrongLeadHold stays hidden!
  const holdStrongLead = chooseCardToPlay({
    hand: [c('♣J'), c('♣4'), c('♥9'), c('♦6')],
    legal: [c('♣J'), c('♣4')],
    trick: [{ seat: 0, card: c('♣2') }],
    trickNo: 2,
    contract,
    playedCards: [c('♣A')],
    voids: [{}, {}, {}, {}, {}],
    seat: 2,
    deputy: 2,
    isMySideNap: true,
    isCurrentNapWinning: true,
    isRevealed: false,
    isNapLeading: true,
    lastSeat: false,
    params: defaultStrategy(),
    points: [3, 0, 0, 0, 0],
    discardedKitty: [],
    call: c('♣J'),
    players: Array(5).fill({ handCount: 8 }),
  });
  assert.equal(holdStrongLead?.id, '♣4', `NT Deputy must stay hidden under isNapStrongLeadHold when Napoleon leads live Same-2, got ${holdStrongLead?.id}`);
});

test('11c. Alliance follow conserves unseen-♠A ♥Q / 正J on routine 1pt tricks, picks cheapest winner, and snipes enemy ♠A with ♥Q in Color & NT', () => {
  const colorContract: Contract = {
    nap: 0, deputy: 2, solo: false, suit: '♠', num: 14, call: c('♣J'), revealedCall: true,
  };
  const ntContract: Contract = {
    nap: 0, deputy: 2, solo: false, suit: 'NT', num: 14, call: c('♣J'), revealedCall: true,
  };

  // 1) Ally seat 1 winning trick cleanly (♥A) -> Seat 3 (5th seat Alliance) holds [♥Q, ♥10, ♥4]: must NOT feed unseen-♠A ♥Q onto 1-pt trick!
  const conserveShadow = chooseCardToPlay({
    hand: [c('♥Q'), c('♥10'), c('♥4')],
    legal: [c('♥Q'), c('♥10'), c('♥4')],
    trick: [
      { seat: 1, card: c('♥A') },
      { seat: 2, card: c('♥5') },
      { seat: 4, card: c('♥6') },
      { seat: 0, card: c('♥3') },
    ],
    trickNo: 2,
    contract: ntContract,
    playedCards: [], // ♠A still unseen!
    voids: [{}, {}, {}, {}, {}],
    seat: 3,
    deputy: 2,
    isMySideNap: false,
    isCurrentNapWinning: false,
    isRevealed: true,
    isNapLeading: false,
    lastSeat: true,
    params: defaultStrategy(),
    points: [2, 1, 0, 0, 0],
    discardedKitty: [],
    players: Array(5).fill({ handCount: 8 }),
  });
  assert.notEqual(conserveShadow?.id, '♥Q', `Must conserve ♥Q while ♠A is unseen instead of smearing onto Ally trick (got ${conserveShadow?.id})`);

  // 2) Enemy Deputy (seat 2) plays ♠A on ♥ trick in Color & NT -> 5th-seat Alliance holds [♥Q, ♥K, ♥4] -> must snipe enemy ♠A with ♥Q!
  for (const [label, ctt] of [['Color', colorContract], ['NT', ntContract]] as const) {
    const snipe = chooseCardToPlay({
      hand: [c('♥Q'), c('♥K'), c('♥4')],
      legal: [c('♥Q'), c('♥K'), c('♥4')],
      trick: [
        { seat: 0, card: c('♥3') },
        { seat: 1, card: c('♥5') },
        { seat: 2, card: c('♠A') },
        { seat: 4, card: c('♥7') },
      ],
      trickNo: 3,
      contract: ctt,
      playedCards: [],
      voids: [{}, {}, { '♥': true }, {}, {}],
      seat: 3,
      deputy: 2,
      isMySideNap: false,
      isCurrentNapWinning: true,
      isRevealed: true,
      isNapLeading: false,
      lastSeat: true,
      params: defaultStrategy(),
      points: [2, 0, 0, 0, 0],
      discardedKitty: [],
      players: Array(5).fill({ handCount: 7 }),
    });
    assert.equal(snipe?.id, '♥Q', `${label} Alliance 5th seat must snipe enemy ♠A with ♥Q (got ${snipe?.id})`);
  }

  // 3) 5th-seat Color Alliance facing Enemy winning 1-pt trick [♦10, ♦4, ♦6, ♦7], holding [♠J (正J), ♠9 (cheap trump)]: picks cheapest winning trump ♠9!
  const cheapestTrumpWin = chooseCardToPlay({
    hand: [c('♠J'), c('♠9'), c('♣4')],
    legal: [c('♠J'), c('♠9'), c('♣4')],
    trick: [
      { seat: 0, card: c('♦10') },
      { seat: 1, card: c('♦4') },
      { seat: 2, card: c('♦6') },
      { seat: 4, card: c('♦7') },
    ],
    trickNo: 3,
    contract: colorContract,
    playedCards: [],
    voids: [{}, {}, {}, { '♦': true }, {}],
    seat: 3,
    deputy: 2,
    isMySideNap: false,
    isCurrentNapWinning: true,
    isRevealed: true,
    isNapLeading: false,
    lastSeat: true,
    params: defaultStrategy(),
    points: [2, 0, 0, 0, 0],
    discardedKitty: [],
    players: Array(5).fill({ handCount: 7 }),
  });
  assert.equal(cheapestTrumpWin?.id, '♠9', `5th-seat Alliance must win with cheapest trump ♠9 instead of burning 正J ♠J (got ${cheapestTrumpWin?.id})`);
});

test('11d. S4 over 13♦ with ♠A+♥J never emits higher-suit 13♥ overtake as ROLE_APPEAL, and bare ♠A+♠J without side Aces never forces 13NT', () => {
  const params = { ...defaultStrategy(), disableBidRollout: true, bidTimeBudgetMs: 0 } as any;

  // Seat 1 holds ♠A + ♥J + ♦A + ♣A over Seat 0's 13♦: ♥ > ♦ so 13♥ would be an 'overtake' (not 'signal'),
  // meaning S4 must emit 13NT directly instead of hijacking 13♥ as a ROLE_APPEAL!
  const s4Hand = ['♠A', '♥J', '♦A', '♣A', '♠9', '♠6', '♥7', '♣7', '♣4', '♦5'].map(c);
  const s4Role = determineRole(s4Hand, params, []);
  const s4Dec = decideNextBid(
    s4Hand,
    { num: 13, suit: '♦', player: 0, solo: false },
    s4Role,
    params,
    [],
    { bidHistory: [{ seat: 0, round: 1, num: 13, suit: '♦' }], mySeat: 1, openKitty: [], round: 1, minBid: 13 },
  );
  if (s4Dec.type === 'BID' && s4Dec.num === 13 && s4Dec.intent === 'ROLE_APPEAL') {
    assert.notEqual(s4Dec.suit, '♥', `Must NEVER emit overtaking 13♥ over 13♦ as S4 ROLE_APPEAL`);
  }

  // Unplayable NT hand with ♠A + ♠J + NO side Aces/stoppers: must NOT force 13NT just via structural shortcut
  const bareSpadeNt = ['♠A', '♠J', '♠7', '♠5', '♠3', '♣8', '♣4', '♦6', '♥5', '♥3'].map(c);
  const bareRole = determineRole(bareSpadeNt, params, []);
  const bareSeq: Array<{ suit: string; intent: string }> = [];
  const hist: any[] = [];
  let high: any = { num: 12, suit: '', player: -1, solo: false };
  for (let i = 0; i < 4; i++) {
    const d = decideNextBid(bareSpadeNt, high, bareRole, params, [], {
      bidHistory: hist, mySeat: 1, openKitty: [], round: 1, minBid: 13,
    });
    if (d.type !== 'BID') break;
    bareSeq.push({ suit: d.suit, intent: d.intent });
    hist.push({ seat: 1, round: 1, num: d.num, suit: d.suit, intent: d.intent });
    high = { num: d.num, suit: d.suit, player: 1, solo: false };
    if (d.intent !== 'ROLE_APPEAL') break;
  }
  assert.ok(!bareSeq.some(s => s.suit === 'NT'), `Bare ♠A+♠J without side Aces must NOT appeal/force 13NT (got ${JSON.stringify(bareSeq)})`);
});

test('11e. computeOptimalBidStrategy recommended.type strictly matches effectiveShouldBid', () => {
  const params = { ...defaultStrategy(), disableBidRollout: true, bidTimeBudgetMs: 0 } as any;
  const hands = [
    ['♠A', '♠J', '♣J', '♠K', '♠Q', '♠10', '♥A', '♦A', '♣4', '♦3'],
    ['♠A', '♠7', '♣9', '♣4', '♦8', '♦5', '♦3', '♥7', '♥4', '♥2'],
    ['♦A', '♦K', '♦Q', '♦J', '♦9', '♠A', '♥K', '♣K', '♣6', '♥5'],
  ];
  for (const hIds of hands) {
    const hand = hIds.map(c);
    for (const suit of ['♣', '♦', '♥', '♠', 'NT'] as BidSuit[]) {
      const res = computeOptimalBidStrategy(hand, suit, { params, mySeat: 0 });
      assert.equal(
        res.recommended.type === 'BID',
        Boolean(res.shouldBid),
        `recommended.type (${res.recommended.type}) must match shouldBid (${res.shouldBid}) on ${suit}`,
      );
    }
  }
});

test('11f. Connected NT runout plan (♠A,K,Q,J,10,9 + 2 planned losers) treats all 6 top spades as cashers and holds ♠A over losers', () => {
  const ntContract: Contract = {
    nap: 0, deputy: 2, solo: false, suit: 'NT', num: 15, call: c('♣A'), revealedCall: true,
  };
  const hand = ['♠A', '♠K', '♠Q', '♠J', '♠10', '♠9', '♥6', '♦4'].map(c);
  const plan = analyzeNTMightyPlan({
    hand,
    legal: hand,
    trick: [],
    trickNo: 2,
    contract: ntContract,
    playedCards: [c('♥Q')],
    voids: [{}, {}, {}, {}, {}],
    seat: 0,
    deputy: 2,
    discardedKitty: [],
    points: [3, 0, 0, 0, 0],
    allianceKittyPoints: 0,
  });
  assert.equal(plan.cashableWinners.filter(card => card.suit === '♠').length, 5, 'All 5 non-♠A connected top spades ♠K..♠9 must be classified as cashable');
  assert.equal(plan.phase, 'CONCEDE_LOSERS', 'Must concede planned losers ♥6/♦4 before cashing runout spades');

  const tacConcede = chooseCardToPlay({
    hand,
    legal: hand,
    trick: [],
    trickNo: 2,
    contract: ntContract,
    playedCards: [c('♥Q')],
    voids: [{}, {}, {}, {}, {}],
    seat: 0,
    deputy: 2,
    discardedKitty: [],
    points: [3, 0, 0, 0, 0],
    allianceKittyPoints: 0,
    params: defaultStrategy(),
  });
  assert.ok(tacConcede && (tacConcede.id === '♥6' || tacConcede.id === '♦4'), `Tactics with 2 losers must concede ♥6 or ♦4 instead of cashing/leading ♠A (got ${tacConcede?.id})`);

  const chosen = chooseCardWithMCTS({
    hand,
    legal: hand,
    trick: [],
    trickNo: 2,
    contract: ntContract,
    playedCards: [c('♥Q')],
    voids: [{}, {}, {}, {}, {}],
    seat: 0,
    deputy: 2,
    discardedKitty: [],
    points: [3, 0, 0, 0, 0],
    allianceKittyPoints: 0,
    params: { ...defaultStrategy(), maxThinkTimeMs: 120 },
  });
  assert.ok(chosen && chosen.id !== '♠A', `Connected NT runout with 2 losers must hold ♠A while losers remain (got ${chosen?.id})`);

  // Once ♥6 & ♦4 are conceded, remaining [♠A, ♠K, ♠Q, ♠J, ♠10, ♠9] is 0 losers -> RECLAIM_AND_RUNOUT fires ♠A on enemy follow!
  const runoutHand = ['♠A', '♠K', '♠Q', '♠J', '♠10', '♠9'].map(c);
  const reclaimPlan = analyzeNTMightyPlan({
    hand: runoutHand,
    legal: [c('♠A')],
    trick: [{ seat: 1, card: c('♥K') }],
    trickNo: 4,
    contract: ntContract,
    playedCards: [c('♥Q'), c('♥6'), c('♦4')],
    voids: [{ '♥': true }, {}, {}, {}, {}],
    seat: 0,
    deputy: 2,
    discardedKitty: [],
    points: [3, 1, 0, 0, 0],
    allianceKittyPoints: 0,
  });
  assert.equal(reclaimPlan.plannedLoserCount, 0);
  assert.equal(reclaimPlan.phase, 'RECLAIM_AND_RUNOUT');
});

test('13. evaluateSameTwoAllyFeed: exact survival check across 2nd-5th seats, voids, and killer threats', () => {
  const spadeContract: Contract = {
    nap: 0,
    deputy: 1,
    solo: false,
    suit: '♠',
    num: 14,
    call: c('♠A'),
    revealedCall: true,
  };
  const hand8 = ['♦Q', '♦10', '♦4', '♣5', '♣6', '♥4', '♥7', '♠4'].map(c);

  // 1) Trick 2, 2nd seat following ally's ♦2 with no killer in ♦ & plenty unseen -> safeToFeedOnSameTwo & safeToFeedKingOnSameTwo
  const r2 = evaluateSameTwoAllyFeed({
    contract: spadeContract,
    trick: [{ seat: 2, card: c('♦2') }],
    trickNo: 2,
    curWinCard: c('♦2'),
    hand: hand8,
    legal: hand8.filter(x => x.suit === '♦'),
    voids: [{}, {}, {}, {}, {}],
    onNapSide: false,
    allEnemiesPlayed: false,
  });
  assert.equal(r2.isLiveSameTwoWin, true);
  assert.equal(r2.hasKillerThreatBehind, false);
  assert.ok(r2.surviveProb >= 0.72, `2nd-seat round-1 ♦2 surviveProb expected >= 0.72, got ${r2.surviveProb}`);
  assert.equal(r2.safeToFeedOnSameTwo, true);
  assert.equal(r2.safeToFeedKingOnSameTwo, true);

  // 2) Void follower (!hasLedSuit) -> breaks Same-2 -> safeToFeedOnSameTwo = false
  const voidHand = ['♣10', '♣5', '♥10', '♥4', '♠4', '♠6', '♥7', '♣6'].map(c);
  const rVoid = evaluateSameTwoAllyFeed({
    contract: spadeContract,
    trick: [{ seat: 2, card: c('♦2') }],
    trickNo: 2,
    curWinCard: c('♦2'),
    hand: voidHand,
    legal: voidHand,
    voids: [{}, {}, {}, {}, {}],
    onNapSide: false,
    allEnemiesPlayed: false,
  });
  assert.equal(rVoid.isLiveSameTwoWin, true);
  assert.equal(rVoid.safeToFeedOnSameTwo, false);

  // 3) Known void behind in ♦ -> safeToFeedOnSameTwo = false
  const rKnownVoidBehind = evaluateSameTwoAllyFeed({
    contract: spadeContract,
    trick: [{ seat: 2, card: c('♦2') }],
    trickNo: 2,
    curWinCard: c('♦2'),
    hand: hand8,
    legal: hand8.filter(x => x.suit === '♦'),
    voids: [{ '♦': true }, {}, {}, {}, {}],
    onNapSide: false,
    allEnemiesPlayed: false,
  });
  assert.equal(rKnownVoidBehind.safeToFeedOnSameTwo, false);

  // 4) Killer threat behind: ♣2 (sameColor of ♠!) with ♣J unseen behind & enemies unplayed -> blocked; once ♣J seen -> safe!
  const clubHand = ['♣10', '♣4', '♦5', '♦6', '♥4', '♥7', '♠4', '♠6'].map(c);
  const rKillerBlocked = evaluateSameTwoAllyFeed({
    contract: spadeContract,
    trick: [{ seat: 2, card: c('♣2') }],
    trickNo: 2,
    curWinCard: c('♣2'),
    hand: clubHand,
    legal: clubHand.filter(x => x.suit === '♣'),
    voids: [{}, {}, {}, {}, {}],
    seenIds: new Set(),
    onNapSide: false,
    allEnemiesPlayed: false,
  });
  assert.equal(rKillerBlocked.hasKillerThreatBehind, true);
  assert.equal(rKillerBlocked.safeToFeedOnSameTwo, false);

  const rKillerSeen = evaluateSameTwoAllyFeed({
    contract: spadeContract,
    trick: [{ seat: 2, card: c('♣2') }],
    trickNo: 2,
    curWinCard: c('♣2'),
    hand: clubHand,
    legal: clubHand.filter(x => x.suit === '♣'),
    voids: [{}, {}, {}, {}, {}],
    seenIds: new Set(['♣J']),
    onNapSide: false,
    allEnemiesPlayed: false,
  });
  assert.equal(rKillerSeen.hasKillerThreatBehind, false);
  assert.equal(rKillerSeen.safeToFeedOnSameTwo, true);

  // 5) Trick 0 -> Same-2 rule inactive -> isLiveSameTwoWin = false
  const rTrick0 = evaluateSameTwoAllyFeed({
    contract: spadeContract,
    trick: [{ seat: 2, card: c('♦2') }],
    trickNo: 0,
    curWinCard: c('♦2'),
    hand: hand8,
    legal: hand8.filter(x => x.suit === '♦'),
  });
  assert.equal(rTrick0.isLiveSameTwoWin, false);
});

test('analyzeAllianceEndgameGuardPlan designates stopper suits, protects guard depth, ranks higher-promotion faces, and ignores Nap/Deputy', () => {
  const heartContract: Contract = {
    nap: 0,
    deputy: 2,
    solo: false,
    suit: '♥',
    num: 13,
    call: c('♥J'),
    revealedCall: true,
  };

  // 1) Ally holding ♣K, ♣4 (♣A unseen) designates ♣ as primary guard suit with minKeepCount=2
  const kHand = ['♣K', '♣4', '♦7', '♠5'].map(c);
  const kPlan = analyzeAllianceEndgameGuardPlan({
    seat: 1,
    hand: kHand,
    contract: heartContract,
    trickNo: 5,
    voids: [{}, {}, {}, {}, {}],
    seenIds: new Set(),
  });
  assert.equal(kPlan.isActive, true);
  assert.equal(kPlan.hasAnyGuardSuit, true);
  assert.equal(kPlan.bySuit['♣'].isGuardSuit, true);
  assert.equal(kPlan.bySuit['♣'].isPrimaryGuard, true);
  assert.equal(kPlan.bySuit['♣'].bestStopperRank, 'K');
  assert.equal(kPlan.bySuit['♣'].minKeepCount, 2);
  assert.ok(kPlan.getShedPenalty(c('♣4'), { isOffSuitDiscard: true }) > kPlan.getShedPenalty(c('♦7'), { isOffSuitDiscard: true }));
  assert.equal(kPlan.getShedPenalty(c('♦7'), { isOffSuitDiscard: true }), 0);

  // 2) Ally holding ♣Q, ♣7, ♣4 (♣A, ♣K unseen) sets idealKeepCount=3 and minKeepCount=2
  const qHand = ['♣Q', '♣7', '♣4', '♦8', '♠6'].map(c);
  const qPlan = analyzeAllianceEndgameGuardPlan({
    seat: 3,
    hand: qHand,
    contract: heartContract,
    trickNo: 4,
    voids: [{}, {}, {}, {}, {}],
    seenIds: new Set(),
  });
  assert.equal(qPlan.bySuit['♣'].isGuardSuit, true);
  assert.equal(qPlan.bySuit['♣'].bestStopperRank, 'Q');
  assert.equal(qPlan.bySuit['♣'].bestStopperHigherUnseen, 2);
  assert.equal(qPlan.bySuit['♣'].minKeepCount, 2);
  assert.equal(qPlan.bySuit['♣'].idealKeepCount, 3);

  // 3) Promoted ♦J (♦A, ♦K already seen -> only ♦Q unseen) is protected strongly over hopeless ♥10/♠10
  const promoHand = ['♦J', '♦5', '♠10', '♠4'].map(c);
  const promoPlan = analyzeAllianceEndgameGuardPlan({
    seat: 1,
    hand: promoHand,
    contract: { ...heartContract, suit: '♣', call: c('♣J') },
    trickNo: 6,
    voids: [{}, {}, {}, {}, {}],
    seenIds: new Set(['♦A', '♦K']),
  });
  assert.equal(promoPlan.bySuit['♦'].isGuardSuit, true);
  assert.equal(promoPlan.bySuit['♦'].bestStopperRank, 'J');
  assert.equal(promoPlan.bySuit['♦'].bestStopperHigherUnseen, 1);
  assert.ok(promoPlan.getShedPenalty(c('♦J')) > promoPlan.getShedPenalty(c('♠10')));

  // 4) Napoleon and Deputy (even unrevealed holding call card) receive isActive=false
  const napPlan = analyzeAllianceEndgameGuardPlan({
    seat: 0,
    hand: kHand,
    contract: heartContract,
    trickNo: 5,
  });
  assert.equal(napPlan.isActive, false);
  const unrevealedDepContract: Contract = {
    nap: 0,
    deputy: -1,
    solo: false,
    suit: '♥',
    num: 13,
    call: c('♦A'),
    revealedCall: false,
  };
  const depPlan = analyzeAllianceEndgameGuardPlan({
    seat: 2,
    hand: ['♦A', '♣K', '♣4', '♠5'].map(c),
    contract: unrevealedDepContract,
    trickNo: 5,
  });
  assert.equal(depPlan.isActive, false);
});



