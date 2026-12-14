import test from 'node:test';
import assert from 'node:assert/strict';
import { cardById, defaultStrategy, legalCardsFor } from './constants.ts';
import type { BidSuit, Card, Contract, TrickEntry } from './constants.ts';
import { determineRole, decideNextBid, extractReceivedSignals, extractAuctionRoleAppeals, chooseCardWithMCTS, chooseCardToPlay, chooseDeputyCall, getMCTSStats } from './ai-tactics.ts';
import { evaluateDeputyCallForBid } from './bid-strategy.ts';
import { decidePlayFromTrickAnalysis, getPrunedLegalForMCTS, analyzeNTMightyPlan, shouldDeputyRevealCalledCard17Plus, hasSuitBeenLedPrior, evaluateDeputyMightyOnNapShadow } from './trick-analysis.ts';
import { evaluateSecretDeputyRevealCost, isNapStrongLeadHold } from './ai-precision.ts';
import { createMatchState, dealRound, enterPrepOrAuction, applyAuctionAction } from './engine.ts';
import { grandmasterChooseCard } from './ai-superhuman.ts';

function c(id: string): Card {
  return cardById(id);
}

test('COM bidding: strong Napoleon hand with ♠A + 正J + 裏J is classified as NAP and opens cleanly instead of passing', () => {
  const params = defaultStrategy();
  const strongHand = [
    c('♠A'), c('♠J'), c('♣J'), c('♠K'), c('♠Q'),
    c('♠10'), c('♥A'), c('♦A'), c('♣4'), c('♦3'),
  ];
  const openKitty = [c('♠9'), c('♥K')];

  const role = determineRole(strongHand, params, openKitty);
  assert.equal(role.role, 'NAP');
  assert.equal(role.bestSuit, '♠');

  const step1 = decideNextBid(
    strongHand,
    { num: 12, suit: '', player: -1, solo: false },
    role,
    params,
    [],
    { mySeat: 1, openKitty, round: 1, minBid: 13 },
  );
  assert.equal(step1.type, 'BID');
  assert.equal(step1.num, 13);
  assert.equal(step1.suit, '♣');
  assert.equal(step1.intent, 'ROLE_APPEAL');

  const hist1 = [{ round: 1, seat: 1, num: 13, suit: '♣', action: 'ROLE_APPEAL', intent: 'ROLE_APPEAL' }];
  const step2 = decideNextBid(
    strongHand,
    { num: 13, suit: '♣', player: 1, solo: false },
    role,
    params,
    [],
    { bidHistory: hist1, mySeat: 1, openKitty, round: 1, minBid: 13 },
  );
  assert.equal(step2.type, 'BID');
  assert.equal(step2.num, 13);
  assert.equal(step2.suit, '♠');
  assert.equal(step2.intent, 'ROLE_APPEAL');

  const hist2 = [...hist1, { round: 1, seat: 1, num: 13, suit: '♠', action: 'ROLE_APPEAL', intent: 'ROLE_APPEAL' }];
  const step3 = decideNextBid(
    strongHand,
    { num: 13, suit: '♠', player: 1, solo: false },
    role,
    params,
    [],
    { bidHistory: hist2, mySeat: 1, openKitty, round: 1, minBid: 13 },
  );
  assert.equal(step3.type, 'BID');
  assert.equal(step3.num, 13);
  assert.equal(step3.suit, 'NT');
  assert.notEqual(step3.intent, 'ROLE_APPEAL');
  assert.ok((step3.properBid ?? 0) >= 15, `expected properBid >= 15 for strong hand, got ${step3.properBid}`);
});

test('COM play: always snipes enemy ♠A with ♥Q, and NEVER kills teammate ♠A with ♥Q when avoidable', () => {
  const contract: Contract = {
    nap: 0,
    deputy: 2,
    suit: '♠',
    num: 14,
    call: c('♠J'),
    solo: false,
    revealedCall: true,
  };

  // Seat 1 (alliance) sees seat 0 (Napoleon = enemy) play ♠A, holds ♥Q + ♥4
  const enemyMightyTrick: TrickEntry[] = [
    { seat: 0, card: c('♠A') },
  ];
  const handAlliance = [c('♥Q'), c('♥4'), c('♣9')];
  const snipe = chooseCardWithMCTS({
    hand: handAlliance,
    legal: handAlliance,
    trick: enemyMightyTrick,
    trickNo: 2,
    contract,
    playedCards: [],
    voids: [{}, {}, {}, {}, {}],
    seat: 1,
    deputy: 2,
    discardedKitty: [],
    points: [2, 0, 0, 0, 0],
    allianceKittyPoints: 0,
    params: { ...defaultStrategy(), maxThinkTimeMs: 120 },
  });
  assert.equal(snipe?.id, '♥Q');

  // Seat 2 (revealed deputy = teammate of Napoleon seat 0) sees seat 0 play ♠A, holds ♥Q + ♥4
  const allyPruned = getPrunedLegalForMCTS({
    hand: handAlliance,
    legal: handAlliance,
    trick: enemyMightyTrick,
    trickNo: 2,
    contract,
    playedCards: [],
    voids: [{}, {}, {}, {}, {}],
    seat: 2,
    deputy: 2,
    discardedKitty: [],
    points: [2, 0, 0, 0, 0],
    allianceKittyPoints: 0,
  });
  assert.equal(allyPruned.some(x => x.id === '♥Q'), false, 'must not kill teammate ♠A with ♥Q');
});

test('COM 5th-seat exact tactics: never donates face card to enemy, wins point trick with cheapest winner, feeds ally safely', () => {
  const contract: Contract = {
    nap: 0,
    deputy: 2,
    suit: '♠',
    num: 14,
    call: c('♠J'),
    solo: false,
    revealedCall: true,
  };

  // 1) Losing to enemy (Napoleon seat 0 winning with ♠A) on 5th seat: must NOT donate ♦K when ♦4 is legal
  const losingTrick: TrickEntry[] = [
    { seat: 0, card: c('♠A') },
    { seat: 1, card: c('♠3') },
    { seat: 2, card: c('♠10') },
    { seat: 3, card: c('♠5') },
  ];
  const handLose = [c('♦K'), c('♦4'), c('♣A')];
  const duckRes = decidePlayFromTrickAnalysis({
    hand: handLose,
    legal: handLose,
    trick: losingTrick,
    trickNo: 3,
    contract,
    playedCards: [],
    voids: [{}, {}, {}, {}, {}],
    seat: 4,
    deputy: 2,
    discardedKitty: [],
    points: [3, 0, 0, 0, 0],
    allianceKittyPoints: 0,
  });
  assert.equal(duckRes?.card.id, '♦4');

  // 2) Enemy winning a 2-point trick with ♦Q; seat 4 (void in ♦) holds ♠A, ♠J, ♠6, ♥3 -> MUST win with cheapest winner ♠6!
  const winnableTrick: TrickEntry[] = [
    { seat: 0, card: c('♦Q') },
    { seat: 1, card: c('♦5') },
    { seat: 2, card: c('♦10') },
    { seat: 3, card: c('♦3') },
  ];
  const handWin = [c('♠A'), c('♠J'), c('♠6'), c('♥3')];
  const winRes = decidePlayFromTrickAnalysis({
    hand: handWin,
    legal: handWin,
    trick: winnableTrick,
    trickNo: 3,
    contract,
    playedCards: [],
    voids: [{}, {}, {}, {}, {}],
    seat: 4,
    deputy: 2,
    discardedKitty: [],
    points: [3, 0, 0, 0, 0],
    allianceKittyPoints: 0,
  });
  assert.equal(winRes?.card.id, '♠6', 'must win with cheapest trump ♠6 instead of burning ♠A or ♠J');

  // 3) Teammate (seat 1) already winning trick on 5th seat -> seat 4 feeds isolated point card ♥K (not overtaking with ♠A)
  const allyWinningTrick: TrickEntry[] = [
    { seat: 0, card: c('♦5') },
    { seat: 1, card: c('♦A') },
    { seat: 2, card: c('♦6') },
    { seat: 3, card: c('♦3') },
  ];
  const handFeed = [c('♠A'), c('♥K'), c('♣4')];
  const feedRes = decidePlayFromTrickAnalysis({
    hand: handFeed,
    legal: handFeed,
    trick: allyWinningTrick,
    trickNo: 3,
    contract,
    playedCards: [],
    voids: [{}, {}, {}, {}, {}],
    seat: 4,
    deputy: 2,
    discardedKitty: [],
    points: [3, 0, 0, 0, 0],
    allianceKittyPoints: 0,
  });
  assert.equal(feedRes?.card.id, '♥K');

  // 4) All-take avoidance: Napoleon (seat 0) bid 14, already has 14 pts and alliance has 0 pts -> must duck 5th-seat point trick
  const napAvoidTrick: TrickEntry[] = [
    { seat: 1, card: c('♦Q') },
    { seat: 2, card: c('♦5') },
    { seat: 3, card: c('♦10') },
    { seat: 4, card: c('♦3') },
  ];
  const handNap = [c('♠A'), c('♣4')];
  const avoidRes = decidePlayFromTrickAnalysis({
    hand: handNap,
    legal: handNap,
    trick: napAvoidTrick,
    trickNo: 6,
    contract,
    playedCards: [],
    voids: [{}, {}, {}, {}, {}],
    seat: 0,
    deputy: 2,
    discardedKitty: [],
    points: [10, 0, 4, 0, 0],
    allianceKittyPoints: 0,
  });
  assert.equal(avoidRes?.card.id, '♣4');
});

test('trick-0 lead allows 2 in getPrunedLegalForMCTS (consistent with Same-2 rule)', () => {
  const hand = [c('♠2'), c('♦K'), c('♣4')];
  const legal = legalCardsFor(hand, [], 0);
  const pruned = getPrunedLegalForMCTS({ hand, legal, trick: [], trickNo: 0 });
  assert.equal(pruned.some(x => x.id === '♠2'), true);
});

test('MCTS throughput & 5th-seat rollout integrity: executes >= 200 rollouts in 200ms and distinguishes winning vs losing 5th-seat plays', () => {
  const contract: Contract = {
    nap: 0,
    deputy: 2,
    suit: '♥',
    num: 14,
    call: c('♠A'),
    solo: false,
    revealedCall: true,
  };

  // Early-mid trick lead with multiple legal cards: MCTS must run >= 200 real rollouts in 200ms
  const leadHand = [c('♥A'), c('♥9'), c('♠K'), c('♦A'), c('♦5'), c('♣8'), c('♣4')];
  const stats = getMCTSStats({
    hand: leadHand,
    legal: leadHand,
    trick: [],
    trickNo: 3,
    contract,
    playedCards: [
      c('♦3'), c('♦4'), c('♦6'), c('♦7'), c('♦8'),
      c('♣3'), c('♣5'), c('♣6'), c('♣7'), c('♣9'),
      c('♠3'), c('♠4'), c('♠5'), c('♠6'), c('♠7'),
    ].map((card, i) => ({ ...card, seat: i % 5 })),
    voids: [{}, {}, {}, {}, {}],
    seat: 0,
    deputy: 2,
    discardedKitty: [c('♠8'), c('♠9')],
    points: [3, 1, 1, 0, 0],
    allianceKittyPoints: 0,
    players: [{ handCount: 7 }, { handCount: 7 }, { handCount: 7 }, { handCount: 7 }, { handCount: 7 }],
    params: { ...defaultStrategy(), maxThinkTimeMs: 200 },
  });
  assert.ok(stats.iterations >= 200, `expected >= 200 MCTS rollouts in 200ms, got ${stats.iterations}`);

  // 5th-seat MCTS (trick.length === 4) must resolve the 5th card and simulate remaining tricks (not no-op!)
  const fifthTrick: TrickEntry[] = [
    { seat: 1, card: c('♦Q') },
    { seat: 2, card: c('♦4') },
    { seat: 3, card: c('♦K') },
    { seat: 4, card: c('♦6') },
  ];
  // Napoleon (seat 0) is void in ♦ on trick 5 with 11 pts so far; winning with ♥5 secures 13 pts vs ducking with ♣3 gives alliance 2 pts!
  const fifthHand = [c('♥5'), c('♣3'), c('♠9'), c('♣4'), c('♠8')];
  const fifthStats = getMCTSStats({
    hand: fifthHand,
    legal: fifthHand,
    trick: fifthTrick,
    trickNo: 5,
    contract,
    playedCards: [],
    voids: [{ '♦': true }, {}, {}, {}, {}],
    seat: 0,
    deputy: 2,
    discardedKitty: [c('♠2'), c('♣2')],
    points: [9, 2, 2, 1, 0],
    allianceKittyPoints: 0,
    players: [{ handCount: 5 }, { handCount: 4 }, { handCount: 4 }, { handCount: 4 }, { handCount: 4 }],
    params: { ...defaultStrategy(), maxThinkTimeMs: 160 },
  });
  assert.ok(fifthStats.iterations >= 150, `expected >= 150 5th-seat rollouts, got ${fifthStats.iterations}`);
  const winCutRate = fifthStats.W['♥5'] / Math.max(1, fifthStats.N['♥5']);
  const duckRate = fifthStats.W['♣3'] / Math.max(1, fifthStats.N['♣3']);
  assert.ok(winCutRate > duckRate, `expected ♥5 trump cut (${winCutRate.toFixed(3)}) to outscore ♣3 duck (${duckRate.toFixed(3)})`);
});

test('COM anti-donation & Same-2 trap: never throws ♥Q or Ace into an enemy winner / enemy live Same-2 when safe non-face exists', () => {
  const contract: Contract = {
    nap: 0,
    deputy: 2,
    suit: '♠',
    num: 14,
    call: c('♠J'),
    solo: false,
    revealedCall: true,
  };

  // Void in ♦ when enemy leads ♦3: hand has winning ♠A/♠J AND losing ♥Q, ♣Q, ♣7, ♥5 -> ♥Q and ♣Q MUST be pruned!
  const prunedEnemy = getPrunedLegalForMCTS({
    hand: [c('♠A'), c('♠J'), c('♥Q'), c('♣Q'), c('♣7'), c('♥5')],
    legal: [c('♠A'), c('♠J'), c('♥Q'), c('♣Q'), c('♣7'), c('♥5')],
    trick: [{ seat: 0, card: c('♦3') }],
    trickNo: 1,
    contract,
    playedCards: [],
    voids: [{}, { '♦': true }, {}, {}, {}],
    seat: 1,
    deputy: 2,
    discardedKitty: [],
    points: [1, 0, 0, 0, 0],
    allianceKittyPoints: 0,
  });
  assert.equal(prunedEnemy.some(x => x.id === '♥Q'), false, 'must not consider donating ♥Q to enemy ♦3');
  assert.equal(prunedEnemy.some(x => x.id === '♣Q'), false, 'must not consider donating ♣Q to enemy ♦3');
  assert.equal(prunedEnemy.some(x => x.id === '♠J'), true, 'must keep winning trump option');

  // Enemy leads live Same-2 (♣2 on trick 2): Napoleon holding ♣A, ♣10, ♣6 must NOT throw ♣A or ♣10 into ♣2!
  const chosenSameTwo = chooseCardWithMCTS({
    hand: [c('♣A'), c('♣10'), c('♣6'), c('♠A'), c('♠K')],
    legal: [c('♣A'), c('♣10'), c('♣6')],
    trick: [{ seat: 1, card: c('♣2') }],
    trickNo: 2,
    contract,
    playedCards: [],
    voids: [{}, {}, {}, {}, {}],
    seat: 0,
    deputy: 2,
    discardedKitty: [],
    points: [2, 1, 0, 0, 0],
    allianceKittyPoints: 0,
    params: { ...defaultStrategy(), maxThinkTimeMs: 120 },
  });
  assert.equal(chosenSameTwo?.id, '♣6', 'must duck enemy live Same-2 with ♣6 instead of feeding ♣A/♣10');
});

test('Secret deputy protection: unrevealed deputy holding called card protects Napoleon instead of playing as alliance', () => {
  const contract: Contract = {
    nap: 0,
    deputy: -1, // hidden before reveal
    suit: '♠',
    num: 14,
    call: c('♠J'),
    solo: false,
    revealedCall: false,
  };

  // Seat 2 secretly holds ♠J (called card) + ♥Q + ♥4; Napoleon (seat 0) just played ♠A!
  // Secret deputy MUST recognize Napoleon as teammate and NEVER kill Napoleon's ♠A with ♥Q!
  const hand = [c('♠J'), c('♥Q'), c('♥4'), c('♦K')];
  const chosen = chooseCardWithMCTS({
    hand,
    legal: hand,
    trick: [{ seat: 0, card: c('♠A') }, { seat: 1, card: c('♠3') }],
    trickNo: 2,
    contract,
    playedCards: [],
    voids: [{}, {}, { '♠': false }, {}, {}],
    seat: 2,
    deputy: 2,
    discardedKitty: [],
    points: [3, 0, 0, 0, 0],
    allianceKittyPoints: 0,
    players: [{ handCount: 7 }, { handCount: 7 }, { handCount: 8 }, { handCount: 8 }, { handCount: 8 }],
    params: { ...defaultStrategy(), maxThinkTimeMs: 120 },
  });
  assert.notEqual(chosen?.id, '♥Q', 'secret deputy must NEVER kill Napoleon ♠A with ♥Q');
});

test('Endgame all-take avoidance: Napoleon avoids taking 20th point when bid < 20 and alliance has 0 points', () => {
  const contract: Contract = {
    nap: 0,
    deputy: 2,
    suit: '♠',
    num: 15,
    call: c('♠J'),
    solo: false,
    revealedCall: true,
  };

  // Trick 8 (2 tricks left): Napoleon+Deputy have 18 pts, Alliance has 0 pts, 2 points remain.
  // Enemy leads ♦K (point card) and Napoleon (seat 0, void in ♦) has ♠A (wins -> risks 20pt bust) and ♣3 (ducks -> alliance scores 1pt, Napoleon wins!)
  const chosen = chooseCardWithMCTS({
    hand: [c('♠A'), c('♣3')],
    legal: [c('♠A'), c('♣3')],
    trick: [{ seat: 1, card: c('♦K') }, { seat: 2, card: c('♦4') }, { seat: 3, card: c('♦5') }],
    trickNo: 8,
    contract,
    playedCards: [],
    voids: [{ '♦': true }, {}, {}, {}, {}],
    seat: 0,
    deputy: 2,
    discardedKitty: [c('♣2'), c('♥2')],
    points: [14, 0, 4, 0, 0],
    allianceKittyPoints: 0,
    players: [{ handCount: 2 }, { handCount: 1 }, { handCount: 1 }, { handCount: 1 }, { handCount: 2 }],
    params: { ...defaultStrategy(), maxThinkTimeMs: 180 },
  });
  assert.equal(chosen?.id, '♣3', 'Napoleon must duck with ♣3 to let alliance take 1 point and avoid 20-point all-take loss');
});

test('COM 13-probe bidding: borderline playable hand opens at 13 to probe partner synergy while pure junk still passes', () => {
  const params = defaultStrategy();
  // Borderline hand with ♦J + 4 diamonds + side ♥K (not a 3-role monster, ideal for probing 13♦)
  const probeHand = [
    c('♦J'), c('♦K'), c('♦9'), c('♦5'),
    c('♥K'), c('♥6'), c('♠8'), c('♠4'), c('♣7'), c('♣3'),
  ];
  const probeRole = determineRole(probeHand, params, []);
  const probeDec = decideNextBid(
    probeHand,
    { num: 12, suit: '', player: -1, solo: false },
    probeRole,
    params,
    [],
    { mySeat: 1, openKitty: [], round: 1, minBid: 13 },
  );
  assert.equal(probeDec.type, 'BID', `expected borderline hand to probe at 13, got ${probeDec.reason}`);
  assert.equal(probeDec.num, 13);

  // Pure junk hand: no role cards, no Aces, no 4-card suit with >=2 face cards -> must PASS
  const junkHand = [
    c('♠7'), c('♠5'), c('♠3'),
    c('♥8'), c('♥6'), c('♥4'),
    c('♦9'), c('♦5'),
    c('♣6'), c('♣4'),
  ];
  const junkRole = determineRole(junkHand, params, []);
  const junkDec = decideNextBid(
    junkHand,
    { num: 12, suit: '', player: -1, solo: false },
    junkRole,
    params,
    [],
    { mySeat: 2, openKitty: [], round: 1, minBid: 13 },
  );
  assert.equal(junkDec.type, 'PASS', `expected pure junk hand to pass, got ${junkDec.num}${junkDec.suit}`);
});

test('COM partner synergy: extractReceivedSignals retains opener bid and partner responds to 13 probe with same-color signal', () => {
  const params = defaultStrategy();
  // Seat 1 opens 13♣ -> Seat 2 holds ♠J + ♠K + ♥A (black synergy!) and responds cleanly at 13♠ (S2) or 13NT/14♣
  const partnerHand = [
    c('♠J'), c('♠K'), c('♠9'), c('♣8'),
    c('♥A'), c('♥5'), c('♦7'), c('♦4'), c('♦3'), c('♣4'),
  ];
  const partnerRole = determineRole(partnerHand, params, []);
  const bidHistory = [{ round: 1, seat: 1, num: 13, suit: '♣' }];
  const partnerDec = decideNextBid(
    partnerHand,
    { num: 13, suit: '♣', player: 1, solo: false },
    partnerRole,
    params,
    [],
    { bidHistory, mySeat: 2, openKitty: [], round: 1, minBid: 13 },
  );
  assert.equal(partnerDec.type, 'BID', `expected partner with black synergy to respond, got ${partnerDec.reason}`);
  assert.equal(partnerDec.num, 13);
  assert.equal(partnerDec.suit, '♠');

  // Now Seat 1 checks extractReceivedSignals: MUST see Seat 2's S2 signal replying to Seat 1's own 13♣!
  const updatedHistory = [
    { round: 1, seat: 1, num: 13, suit: '♣' },
    { round: 1, seat: 2, num: 13, suit: '♠' },
  ];
  const seat1Signals = extractReceivedSignals(updatedHistory, 1, 1, params);
  assert.equal(seat1Signals.length, 1);
  assert.equal(seat1Signals[0].intent, 'S2');
  assert.equal(seat1Signals[0].seat, 2);
  assert.equal(seat1Signals[0].targetSeat, 1);
});

test('NT Mighty plan: accurately separates cashable top winners vs planned losers and switches from CONCEDE_LOSERS to RECLAIM_AND_RUNOUT', () => {
  const ntContract: Contract = {
    nap: 0,
    deputy: 2,
    suit: 'NT',
    num: 14,
    call: c('♥A'),
    solo: false,
    revealedCall: true,
  };

  // Phase 1: Holding ♠A + cashable winners (♥A, ♥K, ♦K with ♦A already played) + planned losers (♣5, ♦4)
  const handWithLosers = [c('♠A'), c('♥A'), c('♥K'), c('♦K'), c('♣5'), c('♦4')];
  const planConcede = analyzeNTMightyPlan({
    hand: handWithLosers,
    legal: handWithLosers,
    trick: [],
    trickNo: 4,
    contract: ntContract,
    playedCards: [c('♦A'), c('♥Q')],
    voids: [{}, {}, {}, {}, {}],
    seat: 0,
    points: [3, 1, 2, 1, 0],
    allianceKittyPoints: 0,
  });
  assert.equal(planConcede.isActive, true);
  assert.equal(planConcede.phase, 'CONCEDE_LOSERS');
  assert.equal(planConcede.cashableWinners.length, 3, '♥A, ♥K, ♦K (promoted) should all be cashable winners');
  assert.equal(planConcede.plannedLoserCount, 2, '♣5 and ♦4 should be planned losers');
  assert.equal(planConcede.shouldHoldMighty, true);
  assert.equal(planConcede.shouldReclaimWithMighty, false);
  assert.equal(planConcede.recommendedConcedeCard?.id, '♣5', 'should prefer conceding low loser from non-winner suit first');

  // Phase 2: Both planned losers (♣5, ♦4) are gone -> remaining hand is ♠A + ♥A + ♥K + ♦K (all top winners!)
  const runoutHand = [c('♠A'), c('♥A'), c('♥K'), c('♦K')];
  const enemyLeadTrick: TrickEntry[] = [
    { seat: 1, card: c('♣Q') },
    { seat: 2, card: c('♣3') },
  ];
  const planReclaim = analyzeNTMightyPlan({
    hand: runoutHand,
    legal: runoutHand,
    trick: enemyLeadTrick,
    trickNo: 6,
    contract: ntContract,
    playedCards: [c('♦A'), c('♥Q'), c('♣5'), c('♦4')],
    voids: [{ '♣': true }, {}, {}, {}, {}],
    seat: 0,
    points: [4, 2, 2, 1, 1],
    allianceKittyPoints: 0,
  });
  assert.equal(planReclaim.phase, 'RECLAIM_AND_RUNOUT');
  assert.equal(planReclaim.plannedLoserCount, 0);
  assert.equal(planReclaim.cashableWinners.length, 3);
  assert.equal(planReclaim.shouldReclaimWithMighty, true, 'must reclaim lead with ♠A once planned losers are exhausted');
});

test('NT Mighty lead & follow discipline: concedes planned losers first and holds ♠A (for both Napoleon and Deputy holding called ♠A)', () => {
  const ntContract: Contract = {
    nap: 0,
    deputy: 2,
    suit: 'NT',
    num: 14,
    call: c('♠A'),
    solo: false,
    revealedCall: false,
  };

  // 1) NT Lead with ♠A + winners + planned losers -> NEVER lead ♠A; concede loser first
  const leadHand = [c('♠A'), c('♥A'), c('♥K'), c('♦A'), c('♣5'), c('♣4'), c('♦4')];
  const leadPlay = chooseCardWithMCTS({
    hand: leadHand,
    legal: leadHand,
    trick: [],
    trickNo: 3,
    contract: { ...ntContract, call: c('♥Q'), revealedCall: true },
    playedCards: [c('♣A'), c('♣K'), c('♣Q'), c('♣J'), c('♣10'), c('♥3'), c('♥4'), c('♥5'), c('♥6'), c('♥7'), c('♦3'), c('♦5'), c('♦6'), c('♦7'), c('♦8')],
    voids: [{}, {}, {}, {}, {}],
    seat: 0,
    deputy: 2,
    discardedKitty: [c('♠3'), c('♠4')],
    points: [2, 2, 1, 1, 0],
    allianceKittyPoints: 0,
    params: { ...defaultStrategy(), maxThinkTimeMs: 120 },
  });
  assert.notEqual(leadPlay?.id, '♠A', 'COM must NOT lead ♠A in NT while planned losers remain');
  assert.ok(['♣4', '♣5', '♦4'].includes(leadPlay?.id || ''), `expected COM to concede a planned loser first, got ${leadPlay?.id}`);

  // 2) NT Follow (5th seat, enemy winning a 2-pt trick) while Deputy holds called ♠A + 2 planned losers -> MUST duck loser and hold ♠A!
  const enemy2PtTrick: TrickEntry[] = [
    { seat: 1, card: c('♣K') },
    { seat: 3, card: c('♣10') },
    { seat: 4, card: c('♣3') },
    { seat: 0, card: c('♣6') },
  ];
  const depHand = [c('♠A'), c('♥A'), c('♥K'), c('♦A'), c('♦4'), c('♦6'), c('♥4')];
  const depPlay = chooseCardWithMCTS({
    hand: depHand,
    legal: depHand,
    trick: enemy2PtTrick,
    trickNo: 3,
    contract: ntContract,
    playedCards: [],
    voids: [{}, {}, { '♣': true }, {}, {}],
    seat: 2,
    deputy: 2,
    discardedKitty: [],
    points: [2, 1, 0, 1, 0],
    allianceKittyPoints: 0,
    params: { ...defaultStrategy(), maxThinkTimeMs: 120 },
  });
  assert.notEqual(depPlay?.id, '♠A', 'Deputy in NT must NOT burn ♠A on an early 2-pt trick while planned losers remain');
  assert.ok(['♦4', '♦6', '♥4'].includes(depPlay?.id || ''), `expected safe planned-loser duck, got ${depPlay?.id}`);
});

test('NT Mighty reclaim & runout: fires ♠A immediately once planned losers are gone (even on 0-pt/1-pt trick) and cashes winners on lead', () => {
  const ntContract: Contract = {
    nap: 0,
    deputy: 2,
    suit: 'NT',
    num: 14,
    call: c('♦A'),
    solo: false,
    revealedCall: true,
  };

  // All planned losers already conceded! Remaining hand: ♠A + ♥A + ♥K + ♦K (♦A & ♥Q already played).
  // Enemy (seat 1) leads a 0-point trick (♣8, ♣3, ♣4, ♣5) -> seat 0 MUST fire ♠A NOW to take back the lead and sweep!
  const zeroPtEnemyTrick: TrickEntry[] = [
    { seat: 1, card: c('♣8') },
    { seat: 2, card: c('♣3') },
    { seat: 3, card: c('♣4') },
    { seat: 4, card: c('♣5') },
  ];
  const runoutHand = [c('♠A'), c('♥A'), c('♥K'), c('♦K')];
  const reclaimPlay = chooseCardWithMCTS({
    hand: runoutHand,
    legal: runoutHand,
    trick: zeroPtEnemyTrick,
    trickNo: 6,
    contract: ntContract,
    playedCards: [c('♦A'), c('♥Q')],
    voids: [{ '♣': true }, {}, {}, {}, {}],
    seat: 0,
    deputy: 2,
    discardedKitty: [],
    points: [6, 2, 3, 1, 0],
    allianceKittyPoints: 0,
    params: { ...defaultStrategy(), maxThinkTimeMs: 120 },
  });
  assert.equal(reclaimPlay?.id, '♠A', 'once planned losers are exhausted in NT, COM must reclaim lead immediately with ♠A');

  // When already on lead with [♠A, ♥A, ♥K, ♦K] (all winners), cash non-♠A winners first and keep ♠A last!
  const cashLead = chooseCardWithMCTS({
    hand: runoutHand,
    legal: runoutHand,
    trick: [],
    trickNo: 6,
    contract: ntContract,
    playedCards: [c('♦A'), c('♥Q'), c('♥2'), c('♦2')],
    voids: [{}, {}, {}, {}, {}],
    seat: 0,
    deputy: 2,
    discardedKitty: [],
    points: [6, 2, 3, 1, 0],
    allianceKittyPoints: 0,
    params: { ...defaultStrategy(), maxThinkTimeMs: 120 },
  });
  assert.notEqual(cashLead?.id, '♠A', 'on NT runout lead, cash top winners first and keep ♠A as insurance');
  assert.ok(['♥A', '♥K', '♦K'].includes(cashLead?.id || ''), `expected top cashable winner lead, got ${cashLead?.id}`);
});

test('NT Mighty emergency override: fires ♠A even with planned losers if letting enemy win loses the contract or surrenders 4+ pts', () => {
  const ntContract: Contract = {
    nap: 0,
    deputy: 2,
    suit: 'NT',
    num: 14,
    call: c('♦A'),
    solo: false,
    revealedCall: true,
  };

  // Alliance already has 5 pts (need 7 to defeat 14 bid). Enemy leads a 2-pt trick (5+2=7 -> instant loss if ducked!)
  const fatalTrick: TrickEntry[] = [
    { seat: 1, card: c('♣K') },
    { seat: 2, card: c('♣4') },
    { seat: 3, card: c('♣10') },
    { seat: 4, card: c('♣3') },
  ];
  const handWithLosers = [c('♠A'), c('♥A'), c('♥K'), c('♦4'), c('♦5')];
  const emergencyPlay = chooseCardWithMCTS({
    hand: handWithLosers,
    legal: handWithLosers,
    trick: fatalTrick,
    trickNo: 5,
    contract: ntContract,
    playedCards: [c('♥Q')],
    voids: [{ '♣': true }, {}, {}, {}, {}],
    seat: 0,
    deputy: 2,
    discardedKitty: [],
    points: [4, 3, 2, 2, 0],
    allianceKittyPoints: 0,
    params: { ...defaultStrategy(), maxThinkTimeMs: 120 },
  });
  assert.equal(emergencyPlay?.id, '♠A', 'must break NT Mighty hold and fire ♠A to stop contract-losing trick');
});

test('Sequential role-card auction appeal: ♠J+♣J -> ♣→♠, ♠J+♠A -> ♠→NT, ♥J+♦J+♠A -> ♦→♥→NT, plus surrounding inference', () => {
  const params = { ...defaultStrategy(), disableBidRollout: true, bidTimeBudgetMs: 0 } as any;

  const runAppealSequence = (handIds: string[], openKittyIds: string[], seat = 2) => {
    const hand = handIds.map(c);
    const kitty = openKittyIds.map(c);
    const role = determineRole(hand, params, kitty);
    const history: any[] = [];
    let high: any = { num: 12, suit: '', player: -1, solo: false };
    const seq: string[] = [];
    for (let step = 0; step < 6; step++) {
      const dec = decideNextBid(hand, high, role, params, [], {
        bidHistory: history,
        mySeat: seat,
        openKitty: kitty,
        round: 1,
        minBid: 13,
      });
      if (dec.type !== 'BID') break;
      seq.push(`${dec.num}${dec.suit}`);
      history.push({ round: 1, seat, num: dec.num, suit: dec.suit, action: dec.intent || 'bid', intent: dec.intent });
      high = { num: dec.num, suit: dec.suit, player: seat, solo: false };
      if (dec.intent !== 'ROLE_APPEAL') break;
    }
    return { seq, history, high };
  };

  // 1) ♠J + ♣J (without ♠A) -> 13♣ then 13♠
  const spClub = runAppealSequence(['♠J', '♣J', '♠K', '♠Q', '♠10', '♠6', '♥A', '♦A', '♣4', '♦3'], ['♠9', '♥K'], 1);
  assert.deepEqual(spClub.seq, ['13♣', '13♠'], `Expected ♣->♠ appeal sequence, got ${spClub.seq.join(' -> ')}`);

  // 2) ♠J + ♠A -> 13♠ then 13NT
  const spNt = runAppealSequence(['♠A', '♠J', '♠K', '♠Q', '♥A', '♦A', '♣K', '♣7', '♥4', '♦3'], ['♠9', '♣4'], 2);
  assert.deepEqual(spNt.seq, ['13♠', '13NT'], `Expected ♠->NT appeal sequence, got ${spNt.seq.join(' -> ')}`);

  // 3) ♥J + ♦J + ♠A -> 13♦ -> 13♥ -> 13NT
  const htDiaNt = runAppealSequence(['♠A', '♥J', '♦J', '♥A', '♥K', '♦K', '♦10', '♣A', '♣5', '♠6'], ['♥4', '♦3'], 3);
  assert.deepEqual(htDiaNt.seq, ['13♦', '13♥', '13NT'], `Expected ♦->♥->NT appeal sequence, got ${htDiaNt.seq.join(' -> ')}`);

  // 4) No fake self-partner signals from same-seat appeal chain & accurate role appeal extraction
  const sigs = extractReceivedSignals(htDiaNt.history, 0, 1, params);
  assert.equal(sigs.length, 0, 'Same-seat role appeal chain must not emit fake cross-seat S2/S4 signals');

  const appealSummary = extractAuctionRoleAppeals(htDiaNt.history, 0, 1);
  assert.deepEqual(appealSummary.claimedRoleCards['♦J']?.seat, 3);
  assert.deepEqual(appealSummary.claimedRoleCards['♥J']?.seat, 3);
  assert.deepEqual(appealSummary.claimedRoleCards['♠A']?.seat, 3);
  assert.equal(appealSummary.seatInfos[3]?.completedWithoutNT, false);

  const nonNtAppeal = extractAuctionRoleAppeals(spClub.history, 0, 1);
  assert.equal(nonNtAppeal.seatInfos[1]?.completedWithoutNT, true, 'Ending at 13♠ without NT implies no ♠A');

  // 5) Surrounding inference: borderline ♥ contender backs off vs seat 3 who appealed ♦J+♥J+♠A
  const marginalHeartHand = ['♥Q', '♥10', '♥9', '♥7', '♥5', '♣Q', '♣8', '♦8', '♠8', '♠3'].map(c);
  const marginalRole = determineRole(marginalHeartHand, params, []);
  const reactDec = decideNextBid(
    marginalHeartHand,
    htDiaNt.high,
    marginalRole,
    params,
    sigs,
    { bidHistory: htDiaNt.history, mySeat: 0, openKitty: [], round: 1, minBid: 13 },
  );
  assert.equal(reactDec.type, 'PASS', `Marginal ♥ hand should PASS after seat 3 appealed ♦J+♥J+♠A, got ${reactDec.num}${reactDec.suit}`);

  // 6) Engine applyAuctionAction keeps appealing bot unapproved mid-sequence and approves on completion
  let st = createMatchState(['H', 'B1', 'B2', 'B3', 'B4'], [false, true, true, true, true]);
  st = dealRound(st);
  st = enterPrepOrAuction(st);
  st = applyAuctionAction(st, 1, { type: 'bid', num: 13, suit: '♦', intent: 'ROLE_APPEAL' });
  assert.equal(st.auction?.approved[1], false, 'Appealing bot stays unapproved until final appeal step');
  st = applyAuctionAction(st, 1, { type: 'bid', num: 13, suit: '♥', intent: 'ROLE_APPEAL' });
  assert.equal(st.auction?.approved[1], false, 'Bot remains unapproved during 2nd ROLE_APPEAL step');
  st = applyAuctionAction(st, 1, { type: 'bid', num: 13, suit: 'NT', intent: 'OPEN' });
  assert.equal(st.auction?.approved[1], true, 'Bot is marked approved once final appeal step lands');
  assert.equal(st.auction?.high.suit, 'NT');
  assert.equal(st.auction?.high.player, 1);
});

test('EV future-winner retention on trick 8 (2 cards left): saves live ♦A / promoted ♦K unless +1 immediately clinches on locked ally win', () => {
  const contract: Contract = {
    nap: 0,
    deputy: 2,
    suit: '♠',
    num: 14,
    call: c('♠J'),
    solo: false,
    revealedCall: true,
  };
  // Trick 8 (9th trick): all remaining cards unseen except trick 8 + hand; Napoleon (seat 0) and Deputy (seat 2) already played!
  const allCardsUsedByOtherTricks = new Set<string>(['♠A', '♥Q', '♣4', '♣6', '♣8', '♣3', '♠2', '♦2', '♥2', '♣2']);
  const lockedTrick8: TrickEntry[] = [
    { seat: 0, card: c('♣4') },
    { seat: 1, card: c('♣8') },
    { seat: 2, card: c('♣3') },
  ];
  // 1) Holding [♦A, ♥4] at trickNo 8 when Alliance only has 3 pts (allyNeed = 4 -> NOT clinching): MUST keep ♦A for trick 9!
  const holdAceChoice = grandmasterChooseCard(
    3,
    [c('♦A'), c('♥4')],
    [c('♦A'), c('♥4')],
    lockedTrick8,
    8,
    contract,
    [10, 2, 0, 1, 0], // allyPts = 3, allyNeed = 4
    0,
    [{}, {}, {}, { '♣': true }, {}],
    null,
    allCardsUsedByOtherTricks,
  );
  assert.equal(holdAceChoice.id, '♥4', `At trick 8 without clinching, must save live ♦A for trick 9 instead of smearing for +1 (got ${holdAceChoice.id})`);

  // 2) Holding [♦A, ♥4] at trickNo 8 when Alliance has 6 pts (allyNeed = 1 -> +1 CLINCHES immediately!): MUST feed ♦A!
  const clinchAceChoice = grandmasterChooseCard(
    3,
    [c('♦A'), c('♥4')],
    [c('♦A'), c('♥4')],
    lockedTrick8,
    8,
    contract,
    [8, 3, 0, 3, 0], // allyPts = 6 vs 14 bid -> +1 clinches!
    0,
    [{}, {}, {}, { '♣': true }, {}],
    null,
    allCardsUsedByOtherTricks,
  );
  assert.equal(clinchAceChoice.id, '♦A', `At trick 8 when +1 mathematically clinches on locked ally win, must feed ♦A (got ${clinchAceChoice.id})`);

  // 3) Holding promoted master [♦K, ♥4] (♦A already seen) at trickNo 8 when NOT clinching: MUST keep ♦K for trick 9!
  const seenWithDiaAce = new Set<string>([...allCardsUsedByOtherTricks, '♦A']);
  const holdMasterKChoice = grandmasterChooseCard(
    3,
    [c('♦K'), c('♥4')],
    [c('♦K'), c('♥4')],
    lockedTrick8,
    8,
    contract,
    [10, 2, 0, 1, 0],
    0,
    [{}, {}, {}, { '♣': true }, {}],
    null,
    seenWithDiaAce,
  );
  assert.equal(holdMasterKChoice.id, '♥4', `At trick 8 without clinching, must save promoted ♦K for trick 9 instead of smearing for +1 (got ${holdMasterKChoice.id})`);
});

test('1-role thin-suit guard: thick ♦ + lone ♥J (only 1 role card) never opens ROLE_APPEAL or bids thin ♥ alone', () => {
  const params = { ...defaultStrategy(), disableBidRollout: true, bidTimeBudgetMs: 0 } as any;
  const thickDiaLoneHtJ = ['♦A', '♦K', '♦Q', '♦10', '♦9', '♦4', '♥J', '♥4', '♣7', '♣5'].map(c);
  const role = determineRole(thickDiaLoneHtJ, params, []);

  const openDec = decideNextBid(
    thickDiaLoneHtJ,
    { num: 12, suit: '', player: -1, solo: false },
    role,
    params,
    [],
    { bidHistory: [], mySeat: 1, openKitty: [], round: 1, minBid: 13 },
  );
  assert.notEqual(openDec.intent, 'ROLE_APPEAL', 'Only 1 role card (♥J) must never trigger ROLE_APPEAL');
  if (openDec.type === 'BID') {
    assert.notEqual(openDec.suit, '♥', `Must not open thin ♥ with thick ♦ and only 1 role card (got ${openDec.num}${openDec.suit})`);
  }

  const over13Dia = decideNextBid(
    thickDiaLoneHtJ,
    { num: 13, suit: '♦', player: 0, solo: false },
    role,
    params,
    [],
    { bidHistory: [{ round: 1, seat: 0, num: 13, suit: '♦', action: 'bid' }], mySeat: 1, openKitty: [], round: 1, minBid: 13 },
  );
  assert.notEqual(over13Dia.intent, 'ROLE_APPEAL', '1 role card must not launch ROLE_APPEAL over 13♦');
  if (over13Dia.type === 'BID') {
    assert.notEqual(over13Dia.suit, '♥', `Must not S2/overcall thin ♥ over 13♦ when lacking ♦J (got ${over13Dia.num}${over13Dia.suit})`);
  }
});

test('Deputy call priority: missing core roles (♠A/正J/裏J) strictly outrank ♥Q, 2, K, and Side-A', () => {
  // Color 17♠ holding ♠A + side K/Q/2 while missing ♠J & ♣J
  const colorMissingJHand = ['♠A', '♠K', '♠Q', '♠9', '♠6', '♥K', '♥Q', '♥2', '♦K', '♣5'].map(c);
  const eval17 = evaluateDeputyCallForBid(colorMissingJHand, '♠', { targetBid: 17 });
  assert.ok(
    eval17.best?.id === '♠J' || eval17.best?.id === '♣J',
    `17♠ missing 正J/裏J must call missing core J instead of ♥Q/♥2/K/Side-A (got ${eval17.best?.id})`,
  );
  const call17 = chooseDeputyCall(colorMissingJHand, [], '♠', 3, 17, defaultStrategy());
  assert.ok(
    call17?.id === '♠J' || call17?.id === '♣J',
    `chooseDeputyCall 17♠ missing 正J/裏J must pick ♠J/♣J (got ${call17?.id})`,
  );

  // Color 16♦ holding ♦J + ♥J (missing ONLY ♠A) even with strong ♣K+♣Q+♣2 -> must pick ♠A!
  const missingMightyOnly = ['♦J', '♥J', '♦A', '♦K', '♦9', '♣K', '♣Q', '♣2', '♠7', '♥4'].map(c);
  const callMighty = chooseDeputyCall(missingMightyOnly, [], '♦', 3, 16, defaultStrategy());
  assert.equal(callMighty?.id, '♠A', `Missing only ♠A must call ♠A over ♥Q/2/K/Side-A (got ${callMighty?.id})`);
});

test('Trick 0 unrevealed 2-call protection: Napoleon avoids leading the called 2 suit on 1周目 in Color & NT', () => {
  const colorTwoContract: Contract = {
    nap: 0,
    deputy: -1,
    solo: false,
    suit: '♠',
    num: 15,
    call: c('♣2'),
    revealedCall: false,
  };
  const napColorHand = ['♠J', '♠A', '♠K', '♠7', '♣K', '♣5', '♣4', '♦Q', '♦5', '♥6'].map(c);
  const colorTac = chooseCardToPlay({
    seat: 0,
    hand: napColorHand,
    legal: napColorHand,
    trick: [],
    trickNo: 0,
    contract: colorTwoContract,
    playedCards: [],
    discardedKitty: [],
    voids: [{}, {}, {}, {}, {}],
    points: [0, 0, 0, 0, 0],
    allianceKittyPoints: 0,
  });
  const colorGM = grandmasterChooseCard(0, napColorHand, napColorHand, [], 0, colorTwoContract, [0, 0, 0, 0, 0], 0, [{}, {}, {}, {}, {}], null, new Set());
  assert.notEqual(colorTac?.suit, '♣', `Color Nap Trick 0 must not probe unrevealed ♣2 suit (got ${colorTac?.id})`);
  assert.notEqual(colorGM.suit, '♣', `GM Color Nap Trick 0 must not probe unrevealed ♣2 suit (got ${colorGM.id})`);

  const ntTwoContract: Contract = { ...colorTwoContract, suit: 'NT', call: c('♣2') };
  const napNtHand = ['♠A', '♣5', '♣4', '♣3', '♦K', '♦A', '♦8', '♥Q', '♥6', '♠7'].map(c);
  const ntTac = chooseCardToPlay({
    seat: 0,
    hand: napNtHand,
    legal: napNtHand,
    trick: [],
    trickNo: 0,
    contract: ntTwoContract,
    playedCards: [],
    discardedKitty: [],
    voids: [{}, {}, {}, {}, {}],
    points: [0, 0, 0, 0, 0],
    allianceKittyPoints: 0,
  });
  const ntGM = grandmasterChooseCard(0, napNtHand, napNtHand, [], 0, ntTwoContract, [0, 0, 0, 0, 0], 0, [{}, {}, {}, {}, {}], null, new Set());
  const ntMcts = chooseCardWithMCTS({
    seat: 0,
    hand: napNtHand,
    legal: napNtHand,
    trick: [],
    trickNo: 0,
    contract: ntTwoContract,
    playedCards: [],
    discardedKitty: [],
    voids: [{}, {}, {}, {}, {}],
    points: [0, 0, 0, 0, 0],
    allianceKittyPoints: 0,
    players: Array(5).fill({ handCount: 10 }),
    params: { ...defaultStrategy(), maxThinkTimeMs: 120 },
  });
  assert.notEqual(ntTac?.suit, '♣', `NT Nap Trick 0 must not concede unrevealed ♣2 suit (got ${ntTac?.id})`);
  assert.notEqual(ntGM.suit, '♣', `GM NT Nap Trick 0 must not concede unrevealed ♣2 suit (got ${ntGM.id})`);
  assert.notEqual(ntMcts?.suit, '♣', `MCTS NT Nap Trick 0 must not concede unrevealed ♣2 suit (got ${ntMcts?.id})`);
});

test('副官→ナポレオン on instant-defeat trick: Deputy steps in with solid role card instead of ducking to Nap behind', () => {
  // Seat 1 (enemy) leads ♦K, Seat 2 (unrevealed Deputy holding ♠J) acts BEFORE Seat 3 (enemy) & Seat 0 (Nap).
  // Bid = 15 -> ally max allowed = 5. allyPts = 4, trickPts = 1 (+1 from ♦K), losing pushes allyPts to 5 (Wait: allyPts=5 already? Make allyPts=5 so > 5!)
  const contract: Contract = {
    nap: 0,
    deputy: -1,
    solo: false,
    suit: '♠',
    num: 15,
    call: c('♠J'),
    revealedCall: false,
  };
  const criticalTrick: TrickEntry[] = [{ seat: 1, card: c('♦K') }]; // trickPts = 1; enemy Seat 1 winning!
  // 1) evaluateSecretDeputyRevealCost returns < 0 when mustWinCritical is set (even with Nap behind & low trickPts)
  const revealCost = evaluateSecretDeputyRevealCost({
    contract,
    trick: criticalTrick,
    trickNo: 5,
    trickPts: 1,
    curWinPow: 3011,
    allyWinning: false,
    seatsBehind: [2, 3, 4, 0].slice(1), // 3, 4, 0
    voids: [{}, {}, { '♦': true }, {}, {}],
    unseenTrumps: 4,
    points: [5, 3, 1, 2, 0], // Nap=5, unrevealed Deputy(seat 2)=1, enemies=5 -> 5 + 1(trickPts) = 6 > 5!
    allianceKittyPoints: 0,
    seat: 2,
  });
  assert.ok(revealCost < 0, `Instant-defeat trick must override stealth holdback (cost ${revealCost})`);

  // 2) Deputy void in ♦ holding [♠J, ♠7, ♣4, ♥5] with enemy Seat 3 behind upgrades from fragile ♠7 to solid ♠J!
  const depCriticalHand = ['♠J', '♠7', '♣4', '♥5'].map(c);
  const gmPick = grandmasterChooseCard(
    2,
    depCriticalHand,
    depCriticalHand,
    criticalTrick,
    5,
    contract,
    [5, 3, 1, 2, 0], // enemies=5, allyMargin = 5 - 5 = 0 -> trickPts(1) > 0 => instant defeat!
    0,
    [{}, {}, { '♦': true }, {}, {}],
    null,
    new Set(['♠2', '♦2', '♣2', '♥2']),
  );
  assert.equal(gmPick.id, '♠J', `Deputy before enemy+Nap on instant-defeat trick must win solidly with ♠J instead of ducking/fragile ♠7 (got ${gmPick.id})`);

  const tacPick = chooseCardToPlay({
    seat: 2,
    hand: depCriticalHand,
    legal: depCriticalHand,
    trick: criticalTrick,
    trickNo: 5,
    contract,
    playedCards: ['♠2', '♦2', '♣2', '♥2'].map(c),
    discardedKitty: [],
    voids: [{}, {}, { '♦': true }, {}, {}],
    points: [5, 3, 1, 2, 0],
    allianceKittyPoints: 0,
  });
  assert.equal(tacPick?.id, '♠J', `Tactical Deputy before Nap on instant-defeat trick must play ♠J (got ${tacPick?.id})`);
});

test('副官→ナポレオン near-critical trailing-face defeat (わずかに負けうるパターン): Deputy steps in reliably even when trickPts alone is below margin', () => {
  // Bid = 15 (Alliance needs 6 pts; margin = 5). Current allyPts = 3, trickPts = 1 (♦K led by seat 1).
  // Seat 2 (unrevealed Deputy) acts BEFORE seat 3 (enemy) & seat 0 (Nap) -> if 2 seats behind drop face cards:
  // 3 + 1 + 2 = 6 > 5 -> barely enough to lose! Deputy MUST step in with solid role card (♠J).
  const contract: Contract = {
    nap: 0,
    deputy: -1,
    solo: false,
    suit: '♠',
    num: 15,
    call: c('♠J'),
    revealedCall: false,
  };
  const nearTrick: TrickEntry[] = [{ seat: 1, card: c('♦K') }, { seat: 4, card: c('♦6') }]; // 2 trailing seats: seat 3 (enemy) + seat 0 (Nap)
  const pointsNear = [4, 2, 0, 1, 0]; // allyPts = 2 + 1 = 3, Nap = 4 -> remaining margin = 2
  const voidsNear: Array<Record<string, boolean>> = [{}, {}, { '♦': true }, {}, {}];
  const depHand = ['♠J', '♠7', '♣4', '♥5'].map(c);

  const revealCost = evaluateSecretDeputyRevealCost({
    contract,
    trick: nearTrick,
    trickNo: 4,
    trickPts: 1,
    curWinPow: 3011,
    allyWinning: false,
    seatsBehind: [3, 0],
    voids: voidsNear,
    unseenTrumps: 4,
    points: pointsNear,
    allianceKittyPoints: 0,
    seat: 2,
  });
  assert.ok(revealCost < 0, `Near-critical trailing-face defeat must override stealth holdback (cost ${revealCost})`);

  const gmPick = grandmasterChooseCard(
    2,
    depHand,
    depHand,
    nearTrick,
    4,
    contract,
    pointsNear,
    0,
    voidsNear,
    null,
    new Set(['♠2', '♦2', '♣2', '♥2']),
  );
  assert.equal(gmPick.id, '♠J', `GM near-critical Deputy must step in solidly with ♠J (got ${gmPick.id})`);

  const tacPick = chooseCardToPlay({
    seat: 2,
    hand: depHand,
    legal: depHand,
    trick: nearTrick,
    trickNo: 4,
    contract,
    playedCards: ['♠2', '♦2', '♣2', '♥2'].map(c),
    discardedKitty: [],
    voids: voidsNear,
    points: pointsNear,
    allianceKittyPoints: 0,
  });
  assert.equal(tacPick?.id, '♠J', `Tactical near-critical Deputy must play ♠J (got ${tacPick?.id})`);

  const mctsPick = chooseCardWithMCTS({
    seat: 2,
    hand: depHand,
    legal: depHand,
    trick: nearTrick,
    trickNo: 4,
    contract,
    playedCards: ['♠2', '♦2', '♣2', '♥2'].map(c),
    discardedKitty: [],
    voids: voidsNear,
    points: pointsNear,
    allianceKittyPoints: 0,
    players: Array(5).fill({ handCount: 4 }),
    params: { ...defaultStrategy(), maxThinkTimeMs: 120 },
  });
  assert.equal(mctsPick?.id, '♠J', `MCTS near-critical Deputy must play ♠J (got ${mctsPick?.id})`);
});

test('High-bid (17+) 1st-round called-suit reveal and mislearning immunity: poisoned/stale experience cannot override hard tactical rules', () => {
  const high18: Contract = {
    nap: 0,
    deputy: 2,
    solo: false,
    suit: '♠',
    num: 18,
    call: c('♠A'),
    revealedCall: false,
  };
  // Even on Trick 1 0-pt enemy probe with ♥Q unseen behind + heavily poisoned stateCache/tactics experience,
  // 1st round of called suit (♠) MUST unconditionally play ♠A!
  const poisonedExperience = {
    ruleVersion: 1, // stale epoch
    stateCache: {
      // Deliberately tries to force ducking '♠5' or '♣4' with 99% win rate
      fake: { card_win_rates: JSON.stringify({ '♠5': 0.99, '♠A': 0.01 }), samples: 999, generation: 99 },
    },
    tactics: new Proxy({}, { get: () => ({ wins: 999, samples: 1000 }) }),
    plays: new Proxy({}, { get: () => ({ wins: 999, samples: 1000 }) }),
  };
  const hand18 = ['♠A', '♠5', '♣8', '♦4', '♥7', '♣4'].map(c);
  const ctx18 = {
    seat: 2,
    hand: hand18,
    legal: ['♠A', '♠5'].map(c),
    trick: [{ seat: 1, card: c('♠4') }],
    trickNo: 1,
    contract: high18,
    playedCards: [],
    discardedKitty: [],
    voids: [{}, {}, {}, {}, {}],
    points: [0, 0, 0, 0, 0],
    allianceKittyPoints: 0,
    experience: poisonedExperience,
    players: Array(5).fill({ handCount: 6 }),
    params: { ...defaultStrategy(), maxThinkTimeMs: 120 },
  };
  assert.equal(chooseCardToPlay(ctx18)?.id, '♠A', 'chooseCardToPlay must unconditionally reveal ♠A on 1st round of called suit under 18-bid');
  assert.equal(chooseCardWithMCTS(ctx18)?.id, '♠A', 'chooseCardWithMCTS must unconditionally reveal ♠A on 1st round of called suit under 18-bid');

  // Even when experience shares a fake hash on Trick 0 with called '2' suit, Nap must NOT waste called suit ♦ on Trick 0!
  const twoCallContract: Contract = {
    nap: 0,
    deputy: -1,
    solo: false,
    suit: '♠',
    num: 15,
    call: c('♦2'),
    revealedCall: false,
  };
  const trick0Hand = ['♠A', '♠J', '♣J', '♠9', '♦8', '♦3', '♥7', '♥4', '♣6', '♣5'].map(c);
  const trick0Ctx = {
    seat: 0,
    hand: trick0Hand,
    legal: trick0Hand,
    trick: [],
    trickNo: 0,
    contract: twoCallContract,
    playedCards: [],
    discardedKitty: [],
    voids: [{}, {}, {}, {}, {}],
    points: [0, 0, 0, 0, 0],
    allianceKittyPoints: 0,
    experience: poisonedExperience,
    players: Array(5).fill({ handCount: 10 }),
    params: { ...defaultStrategy(), maxThinkTimeMs: 120 },
  };
  assert.notEqual(chooseCardToPlay(trick0Ctx)?.suit, '♦', 'Trick 0 Nap with ♦2 call must NOT be misdirected into ♦ lead by experience');
});

test('Seat-order Deputy called-card reveal: 2nd/3rd seat reveals on 1st round even on <17 bids; 4th/5th seat ducks 0-pt non-critical tricks', () => {
  const bid14CallSpadeA: Contract = {
    nap: 0,
    deputy: 2,
    solo: false,
    suit: '♦',
    num: 14,
    call: c('♠A'),
    revealedCall: false,
  };
  const handSpade = ['♠A', '♠4', '♥7', '♥5', '♣8', '♣5', '♦6', '♦4'].map(c);
  const legalSpade = ['♠A', '♠4'].map(c);

  // 2nd seat (trick.length === 1) on 14♦ with 0-pt ♠3 lead: must reveal ♠A unconditionally
  const seat2Ctx = {
    seat: 1,
    hand: handSpade,
    legal: legalSpade,
    trick: [{ seat: 0, card: c('♠3') }],
    trickNo: 1,
    contract: { ...bid14CallSpadeA, deputy: 1 },
    playedCards: [],
    discardedKitty: [],
    voids: [{}, {}, {}, {}, {}],
    points: [0, 0, 0, 0, 0],
    allianceKittyPoints: 0,
    players: Array(5).fill({ handCount: 8 }),
    params: { ...defaultStrategy(), maxThinkTimeMs: 120 },
  };
  assert.equal(shouldDeputyRevealCalledCard17Plus(seat2Ctx, legalSpade)?.id, '♠A');
  assert.equal(chooseCardToPlay(seat2Ctx)?.id, '♠A');
  assert.equal(
    grandmasterChooseCard(1, handSpade, legalSpade, seat2Ctx.trick, 1, seat2Ctx.contract, [0, 0, 0, 0, 0], 0, [{}, {}, {}, {}, {}], null, new Set()),
    legalSpade[0],
  );
  assert.equal(chooseCardWithMCTS(seat2Ctx)?.id, '♠A');

  // 3rd seat (trick.length === 2) on 14♦ with 0-pt leads (♠3, ♠6): must reveal ♠A unconditionally
  const seat3Trick: TrickEntry[] = [{ seat: 1, card: c('♠3') }, { seat: 2, card: c('♠6') }];
  const seat3Ctx = {
    ...seat2Ctx,
    seat: 3,
    trick: seat3Trick,
    contract: { ...bid14CallSpadeA, deputy: 3 },
  };
  assert.equal(shouldDeputyRevealCalledCard17Plus(seat3Ctx, legalSpade)?.id, '♠A');
  assert.equal(chooseCardToPlay(seat3Ctx)?.id, '♠A');
  assert.equal(
    grandmasterChooseCard(3, handSpade, legalSpade, seat3Trick, 1, seat3Ctx.contract, [0, 0, 0, 0, 0], 0, [{}, {}, {}, {}, {}], null, new Set(), undefined, true).id,
    '♠A',
  );

  // 4th seat (trick.length === 3) & 5th seat (trick.length === 4) on 0-pt trick: allow ducking ("スルー") even on 18-bid!
  const bid18CallClubJ: Contract = {
    nap: 0,
    deputy: 4,
    solo: false,
    suit: '♣',
    num: 18,
    call: c('♣J'),
    revealedCall: false,
  };
  const handClubJ = ['♣J', '♣4', '♦7', '♦5', '♥6', '♥3', '♠8', '♠5'].map(c);
  const legalClub = ['♣J', '♣4'].map(c);
  const zeroPt4thTrick: TrickEntry[] = [
    { seat: 1, card: c('♣3') },
    { seat: 2, card: c('♣6') },
    { seat: 3, card: c('♣7') },
  ];
  const fourthZeroCtx = {
    seat: 4,
    hand: handClubJ,
    legal: legalClub,
    trick: zeroPt4thTrick,
    trickNo: 1,
    contract: bid18CallClubJ,
    playedCards: [],
    discardedKitty: [],
    voids: [{}, {}, {}, {}, {}],
    points: [0, 0, 0, 0, 0],
    allianceKittyPoints: 0,
    players: Array(5).fill({ handCount: 8 }),
    params: { ...defaultStrategy(), maxThinkTimeMs: 120 },
  };
  assert.equal(shouldDeputyRevealCalledCard17Plus(fourthZeroCtx, legalClub), null);
  assert.ok(
    evaluateSecretDeputyRevealCost({
      contract: bid18CallClubJ,
      trick: zeroPt4thTrick,
      trickNo: 1,
      trickPts: 0,
      curWinPow: 5005,
      allyWinning: false,
      seatsBehind: [0],
      voids: [{}, {}, {}, {}, {}],
      unseenTrumps: 6,
      points: [0, 0, 0, 0, 0],
      seat: 4,
    }) > 0,
  );
  assert.equal(chooseCardToPlay(fourthZeroCtx)?.id, '♣4');
  assert.equal(
    grandmasterChooseCard(4, handClubJ, legalClub, zeroPt4thTrick, 1, bid18CallClubJ, [0, 0, 0, 0, 0], 0, [{}, {}, {}, {}, {}], null, new Set()).id,
    '♣4',
  );

  // 5th seat (trick.length === 4) on 0-pt trick: last_seat_free_point must NOT force revealing ♣J when ♣4 exists;
  // whereas when a face card is in the trick (trickPts >= 1), ♣J must take!
  const zeroPt5thTrick: TrickEntry[] = [
    { seat: 0, card: c('♣3') },
    { seat: 1, card: c('♣6') },
    { seat: 2, card: c('♣7') },
    { seat: 3, card: c('♣8') },
  ];
  const fifthZeroCtx = {
    ...fourthZeroCtx,
    trick: zeroPt5thTrick,
    players: Array(5).fill({ handCount: 8 }),
  };
  assert.notEqual(decidePlayFromTrickAnalysis(fifthZeroCtx)?.card?.id, '♣J');
  assert.equal(chooseCardToPlay(fifthZeroCtx)?.id, '♣4');
  assert.equal(
    grandmasterChooseCard(4, handClubJ, legalClub, zeroPt5thTrick, 1, bid18CallClubJ, [0, 0, 0, 0, 0], 0, [{}, {}, {}, {}, {}], null, new Set(), undefined, true).id,
    '♣4',
  );
  const onePt5thTrick: TrickEntry[] = [
    { seat: 0, card: c('♣K') },
    { seat: 1, card: c('♣6') },
    { seat: 2, card: c('♣7') },
    { seat: 3, card: c('♣8') },
  ];
  assert.equal(shouldDeputyRevealCalledCard17Plus({ ...fifthZeroCtx, trick: onePt5thTrick }, legalClub)?.id, '♣J');
});

test('Early Alliance face-card aggression: active 10/J & guarded-Q leads and 2nd-seat 0-pt contest', () => {
  const contract: Contract = {
    nap: 0,
    deputy: 2,
    solo: false,
    suit: '♠',
    num: 14,
    call: c('♠A'),
    revealedCall: true,
  };

  // Early Color Alliance lead (Trick 2) holding single ♦10 (+ spots ♦5, ♥8, ♥4, ♣6, ♠4): leads ♦10 rather than passive ♥4
  const allySingleTenHand = ['♦10', '♦5', '♣6', '♥8', '♥4', '♠4'].map(c);
  assert.equal(
    grandmasterChooseCard(1, allySingleTenHand, allySingleTenHand, [], 2, contract, [2, 1, 0, 0, 0], 0, [{}, {}, {}, {}, {}], null, new Set(['♦2', '♥2', '♣2'])).id,
    '♦10',
  );
  assert.equal(
    grandmasterChooseCard(1, allySingleTenHand, allySingleTenHand, [], 2, contract, [2, 1, 0, 0, 0], 0, [{}, {}, {}, {}, {}], null, new Set(['♦2', '♥2', '♣2']), undefined, true).id,
    '♦10',
  );

  // Early 2nd-seat Alliance follow (Trick 1, teammate seat 1 led ♥5 = 0 pts) before Nap seat 0, holding [♥10, ♥4]: steps up with ♥10!
  const stepUpTrick: TrickEntry[] = [{ seat: 1, card: c('♥5') }];
  const stepUpHand = ['♥10', '♥4', '♦6', '♣7', '♠4', '♦8', '♣3', '♠5'].map(c);
  const stepUpLegal = ['♥10', '♥4'].map(c);
  const gmStep = grandmasterChooseCard(2, stepUpHand, stepUpLegal, stepUpTrick, 1, { ...contract, deputy: 3 }, [0, 0, 0, 0, 0], 0, [{}, {}, {}, {}, {}], null, new Set(['♥2']));
  assert.equal(gmStep.id, '♥10', `2nd-seat Alliance on early 0-pt lead before Nap must step up with ♥10 (got ${gmStep.id})`);
});

test('Bug #1 regression: live playedCards + off-suit void sloughs + discardedKitty do not break 1st-round called-suit detection', () => {
  const contract: Contract = {
    nap: 0,
    deputy: 2,
    solo: false,
    suit: '♦',
    num: 18,
    call: c('♠A'),
    revealedCall: false,
  };
  // Trick 0 was ♣ led (seat 3 sloughed ♠8!); Trick 1 (current) has ♠4 led & ♠6 played,
  // and live engine already pushed both into playedCards alongside secret discardedKitty ['♠3', '♥2']!
  const curTrick: TrickEntry[] = [
    { seat: 1, card: c('♠4') },
    { seat: 2, card: c('♠6') },
  ];
  const livePlayedCards: Card[] = [
    c('♣5'), c('♣9'), c('♣7'), c('♠8'), c('♣K'), // Trick 0 (♣ lead, ♠8 off-suit slough)
    c('♠4'), c('♠6'), // Trick 1 (current trick already in playedCards)
  ];
  const hiddenKitty: Card[] = [c('♠3'), c('♥2')];
  const hand = ['♠A', '♠5', '♥7', '♥4', '♣J', '♦6', '♦4', '♣4'].map(c);
  const legal = ['♠A', '♠5'].map(c);

  const baseCtx = {
    seat: 3, // wait: Deputy is seat 3 in this test
    hand,
    legal,
    trick: curTrick,
    trickNo: 1,
    contract: { ...contract, deputy: 3 },
    playedCards: livePlayedCards,
    discardedKitty: hiddenKitty,
    voids: [{}, {}, {}, {}, {}],
    points: [1, 0, 0, 0, 0],
    allianceKittyPoints: 0,
    players: Array(5).fill({ handCount: 8 }),
    params: { ...defaultStrategy(), maxThinkTimeMs: 120 },
  };

  // Both WITHOUT roundTricks (inferring leads from 5*trickNo) and WITH roundTricks must detect Round 1 of ♠!
  assert.equal(hasSuitBeenLedPrior(baseCtx, '♠'), false, 'off-suit slough + current trick + kitty must not mark ♠ as prior-led (fallback)');
  assert.equal(hasSuitBeenLedPrior(baseCtx, '♣'), true, 'prior Trick 0 lead ♣ must be detected');
  const withRoundTricksCtx = { ...baseCtx, roundTricks: [{ leadSuit: '♣' as const, trickNo: 0 }] };
  assert.equal(hasSuitBeenLedPrior(withRoundTricksCtx, '♠'), false, 'roundTricks confirms ♠ was never led before');

  assert.equal(shouldDeputyRevealCalledCard17Plus(baseCtx, legal)?.id, '♠A');
  assert.equal(shouldDeputyRevealCalledCard17Plus(withRoundTricksCtx, legal)?.id, '♠A');
  assert.equal(chooseCardToPlay(withRoundTricksCtx)?.id, '♠A');
  assert.equal(chooseCardWithMCTS(withRoundTricksCtx)?.id, '♠A');

  const seenLive = new Set([...livePlayedCards, ...hiddenKitty].map(x => x.id));
  assert.equal(
    grandmasterChooseCard(3, hand, legal, curTrick, 1, withRoundTricksCtx.contract, [1, 0, 0, 0, 0], 0, [{}, {}, {}, {}, {}], null, seenLive, undefined, false, undefined, {
      playedCards: livePlayedCards,
      discardedKitty: hiddenKitty,
      roundTricks: withRoundTricksCtx.roundTricks,
    }).id,
    '♠A',
  );
  assert.equal(
    grandmasterChooseCard(3, hand, legal, curTrick, 1, withRoundTricksCtx.contract, [1, 0, 0, 0, 0], 0, [{}, {}, {}, {}, {}], null, seenLive, undefined, true, undefined, {
      playedCards: livePlayedCards,
      discardedKitty: hiddenKitty,
      roundTricks: withRoundTricksCtx.roundTricks,
    }).id,
    '♠A',
  );

  // Once ♠ actually appears in roundTricks, Round 2+ correctly reports prior-led = true
  assert.equal(
    hasSuitBeenLedPrior({ ...baseCtx, trickNo: 2, roundTricks: [{ leadSuit: '♣' as const, trickNo: 0 }, { leadSuit: '♠' as const, trickNo: 1 }] }, '♠'),
    true,
  );
});

test('napStrongLeadHold: 2nd/3rd-seat Deputy stays hidden when Napoleon leads live Same-2, Ace, or role card and still holds lead', () => {
  // 1) Napoleon leads ♦2 (live Same-2 on trickNo=2, nobody behind void) on 18♥ call ♦A -> Deputy holds ♦A, plays ♦4
  const c18Same2: Contract = { nap: 0, deputy: 2, solo: false, suit: '♥', num: 18, call: c('♦A'), revealedCall: false };
  const handDepD = ['♦A', '♦4', '♥8', '♥5', '♣7', '♠6', '♠3'].map(c);
  const legalDepD = ['♦A', '♦4'].map(c);
  const napTwoTrick: TrickEntry[] = [{ seat: 0, card: c('♦2') }, { seat: 1, card: c('♦6') }];
  const same2Ctx = {
    seat: 2,
    hand: handDepD,
    legal: legalDepD,
    trick: napTwoTrick,
    trickNo: 2,
    contract: c18Same2,
    playedCards: [],
    discardedKitty: [],
    roundTricks: [{ leadSuit: '♣' as const, trickNo: 0 }, { leadSuit: '♠' as const, trickNo: 1 }],
    voids: [{}, {}, {}, {}, {}],
    points: [2, 0, 0, 0, 0],
    allianceKittyPoints: 0,
    players: Array(5).fill({ handCount: 7 }),
    params: { ...defaultStrategy(), maxThinkTimeMs: 120 },
  };
  assert.equal(isNapStrongLeadHold(same2Ctx), true);
  assert.equal(shouldDeputyRevealCalledCard17Plus(same2Ctx, legalDepD), null);
  assert.equal(chooseCardToPlay(same2Ctx)?.id, '♦4');
  assert.equal(chooseCardWithMCTS(same2Ctx)?.id, '♦4');
  assert.equal(
    grandmasterChooseCard(2, handDepD, legalDepD, napTwoTrick, 2, c18Same2, [2, 0, 0, 0, 0], 0, [{}, {}, {}, {}, {}], null, new Set(), undefined, false, undefined, { roundTricks: same2Ctx.roundTricks }).id,
    '♦4',
  );
  assert.equal(
    grandmasterChooseCard(2, handDepD, legalDepD, napTwoTrick, 2, c18Same2, [2, 0, 0, 0, 0], 0, [{}, {}, {}, {}, {}], null, new Set(), undefined, true, undefined, { roundTricks: same2Ctx.roundTricks }).id,
    '♦4',
  );

  // Exception 1a: on trickNo === 0, '2' is NOT live Same-2 -> Deputy DOES reveal ♦A
  const trick0TwoCtx = { ...same2Ctx, trickNo: 0, roundTricks: [] };
  assert.equal(isNapStrongLeadHold(trick0TwoCtx), false);
  assert.equal(shouldDeputyRevealCalledCard17Plus(trick0TwoCtx, legalDepD)?.id, '♦A');

  // Exception 1b: enemy behind is void in ♦ (can break Same-2) -> NOT a strong lead hold -> Deputy reveals ♦A
  const voidBehindCtx = { ...same2Ctx, voids: [{}, {}, {}, { '♦': true }, {}] as Array<Record<string, boolean>> };
  assert.equal(isNapStrongLeadHold(voidBehindCtx), false);
  assert.equal(shouldDeputyRevealCalledCard17Plus(voidBehindCtx, legalDepD)?.id, '♦A');

  // 2) Napoleon leads ♦A (Ace) on 14♦ call ♦J -> 2nd-seat Deputy holds ♦J and plays ♦4
  const c14TrumpJ: Contract = { nap: 0, deputy: 1, solo: false, suit: '♦', num: 14, call: c('♦J'), revealedCall: false };
  const handDepDJ = ['♦J', '♦4', '♠8', '♠5', '♥7', '♥3', '♣6', '♣3'].map(c);
  const legalDepDJ = ['♦J', '♦4'].map(c);
  const napAceLead: TrickEntry[] = [{ seat: 0, card: c('♦A') }];
  const aceLeadCtx = {
    seat: 1,
    hand: handDepDJ,
    legal: legalDepDJ,
    trick: napAceLead,
    trickNo: 1,
    contract: c14TrumpJ,
    playedCards: [],
    discardedKitty: [],
    roundTricks: [{ leadSuit: '♣' as const, trickNo: 0 }],
    voids: [{}, {}, {}, {}, {}],
    points: [0, 0, 0, 0, 0],
    allianceKittyPoints: 0,
    players: Array(5).fill({ handCount: 8 }),
    params: { ...defaultStrategy(), maxThinkTimeMs: 120 },
  };
  assert.equal(isNapStrongLeadHold(aceLeadCtx), true);
  assert.equal(shouldDeputyRevealCalledCard17Plus(aceLeadCtx, legalDepDJ), null);
  assert.equal(chooseCardToPlay(aceLeadCtx)?.id, '♦4');
  assert.equal(chooseCardWithMCTS(aceLeadCtx)?.id, '♦4');

  // 3) Napoleon leads role card ♣J (正J) on 18♣ call ♣A -> 2nd-seat Deputy holds ♣A and plays ♣4
  const c18ClubA: Contract = { nap: 0, deputy: 1, solo: false, suit: '♣', num: 18, call: c('♣A'), revealedCall: false };
  const handDepCA = ['♣A', '♣4', '♦8', '♦5', '♥7', '♥3', '♠6', '♠3'].map(c);
  const legalDepCA = ['♣A', '♣4'].map(c);
  const roleLeadCtx = {
    seat: 1,
    hand: handDepCA,
    legal: legalDepCA,
    trick: [{ seat: 0, card: c('♣J') }],
    trickNo: 1,
    contract: c18ClubA,
    playedCards: [],
    discardedKitty: [],
    roundTricks: [{ leadSuit: '♥' as const, trickNo: 0 }],
    voids: [{}, {}, {}, {}, {}],
    points: [0, 0, 0, 0, 0],
    allianceKittyPoints: 0,
    players: Array(5).fill({ handCount: 8 }),
    params: { ...defaultStrategy(), maxThinkTimeMs: 120 },
  };
  assert.equal(isNapStrongLeadHold(roleLeadCtx), true);
  assert.equal(shouldDeputyRevealCalledCard17Plus(roleLeadCtx, legalDepCA), null);
  assert.equal(chooseCardToPlay(roleLeadCtx)?.id, '♣4');
  assert.equal(chooseCardWithMCTS(roleLeadCtx)?.id, '♣4');

  // 4) If an enemy in 2nd seat beat Napoleon's lead (Nap led ♦A, enemy played ♠A!), Nap no longer holds lead -> Deputy steps up!
  const beatenLeadCtx = {
    ...aceLeadCtx,
    seat: 2,
    contract: { ...c14TrumpJ, deputy: 2 },
    trick: [{ seat: 0, card: c('♦A') }, { seat: 1, card: c('♦5') }],
    // Wait: make enemy 1 beat Nap's ♥A with ♠A -> curWinSeat !== nap
  };
  const beatenByMightyCtx = {
    ...aceLeadCtx,
    seat: 2,
    contract: { ...c14TrumpJ, suit: '♦' as const, deputy: 2, call: c('♦J'), num: 18 },
    trick: [{ seat: 0, card: c('♦A') }, { seat: 1, card: c('♠A') }],
  };
  assert.equal(isNapStrongLeadHold(beatenByMightyCtx), false);
});

test('Bug #2 regression: safe ♠A (mightySafeNow with !napBehind or allEnemiesPlayed) takes 1-pt trick on Round 2+ instead of ducking', () => {
  const contract: Contract = {
    nap: 0,
    deputy: 2,
    solo: false,
    suit: '♥',
    num: 18,
    call: c('♠A'),
    revealedCall: false,
  };
  // Trick 2 (♠ already led before so not Round 1): seat 1 (enemy) led ♠K (1 pt), Nap seat 0 already void/not behind.
  // ♥Q already seen in playedCards -> ♠A is 100% safe! Deputy holds [♠A, ♠5, ♠2] -> takes the 1-pt trick with ♠A!
  const hand = ['♠A', '♠5', '♠2', '♥8', '♦6', '♣7', '♦4', '♣3'].map(c);
  const legal = ['♠A', '♠5', '♠2'].map(c);
  const trick: TrickEntry[] = [{ seat: 1, card: c('♠K') }];
  const seen = new Set(['♥Q', '♠3', '♠4', '♠6', '♠7', '♠8']);
  const gmSlow = grandmasterChooseCard(2, hand, legal, trick, 2, contract, [2, 1, 0, 0, 0], 0, [{}, {}, {}, {}, {}], null, seen, undefined, false, undefined, {
    roundTricks: [{ leadSuit: '♠', trickNo: 0 }, { leadSuit: '♦', trickNo: 1 }],
  });
  const gmFast = grandmasterChooseCard(2, hand, legal, trick, 2, contract, [2, 1, 0, 0, 0], 0, [{}, {}, {}, {}, {}], null, seen, undefined, true, undefined, {
    roundTricks: [{ leadSuit: '♠', trickNo: 0 }, { leadSuit: '♦', trickNo: 1 }],
  });
  assert.equal(gmSlow.id, '♠A', `Safe unrevealed Deputy ♠A with ♥Q out must capture 1-pt trick on Round 2+ (got ${gmSlow.id})`);
  assert.equal(gmFast.id, '♠A', `Fast rollout safe unrevealed Deputy ♠A with ♥Q out must capture 1-pt trick on Round 2+ (got ${gmFast.id})`);
});

test('Trick-0 ♠K regression: when Napoleon plays ♠K on Trick 0, Deputy holding ♠A recognizes ♠K as winning and saves Mighty ♠A', () => {
  const c18HeartCallMighty: Contract = {
    nap: 0,
    deputy: 1,
    solo: false,
    suit: '♥',
    num: 18,
    call: c('♠A'),
    revealedCall: false,
  };
  const handDep = ['♠A', '♠5', '♥9', '♥4', '♦7', '♦4', '♣8', '♣6', '♣3', '♥Q'].map(c);
  const legalSpade = ['♠A', '♠5'].map(c);
  const trick0NapK: TrickEntry[] = [{ seat: 0, card: c('♠K') }];

  const ctxHeart = {
    seat: 1,
    hand: handDep,
    legal: legalSpade,
    trick: trick0NapK,
    trickNo: 0,
    contract: c18HeartCallMighty,
    playedCards: [],
    discardedKitty: [],
    roundTricks: [],
    voids: [{}, {}, {}, {}, {}],
    points: [0, 0, 0, 0, 0],
    allianceKittyPoints: 0,
    players: Array(5).fill({ handCount: 10 }),
    params: { ...defaultStrategy(), maxThinkTimeMs: 120 },
  };
  assert.equal(isNapStrongLeadHold(ctxHeart), true);
  assert.equal(shouldDeputyRevealCalledCard17Plus(ctxHeart, legalSpade), null);
  assert.equal(chooseCardToPlay(ctxHeart)?.id, '♠5');
  assert.equal(chooseCardWithMCTS(ctxHeart)?.id, '♠5');
  assert.equal(
    grandmasterChooseCard(1, handDep, legalSpade, trick0NapK, 0, c18HeartCallMighty, [0, 0, 0, 0, 0], 0, [{}, {}, {}, {}, {}], null, new Set(), undefined, false).id,
    '♠5',
  );
  assert.equal(
    grandmasterChooseCard(1, handDep, legalSpade, trick0NapK, 0, c18HeartCallMighty, [0, 0, 0, 0, 0], 0, [{}, {}, {}, {}, {}], null, new Set(), undefined, true).id,
    '♠5',
  );

  // Also check NT contract on Trick 0 when Napoleon leads ♠K
  const c17NTCallMighty: Contract = { ...c18HeartCallMighty, suit: 'NT', num: 17, deputy: 2 };
  const ctxNT = {
    ...ctxHeart,
    seat: 2,
    trick: [{ seat: 0, card: c('♠K') }, { seat: 1, card: c('♠4') }],
    contract: c17NTCallMighty,
  };
  assert.equal(isNapStrongLeadHold(ctxNT), true);
  assert.equal(shouldDeputyRevealCalledCard17Plus(ctxNT, legalSpade), null);
  assert.equal(chooseCardToPlay(ctxNT)?.id, '♠5');
  assert.equal(chooseCardWithMCTS(ctxNT)?.id, '♠5');

  // Also check ♠ trump contract on Trick 0 when Napoleon leads ♠K
  const c18SpadeCallMighty: Contract = { ...c18HeartCallMighty, suit: '♠' };
  const ctxSpade = { ...ctxHeart, contract: c18SpadeCallMighty };
  assert.equal(isNapStrongLeadHold(ctxSpade), true);
  assert.equal(shouldDeputyRevealCalledCard17Plus(ctxSpade, legalSpade), null);
  assert.equal(chooseCardToPlay(ctxSpade)?.id, '♠5');

  // Also check if an enemy led ♠4 and Napoleon overtook with ♠K (Nap holding win, not trick[0]) -> save ♠A!
  const ctxNapFollowK = {
    ...ctxHeart,
    seat: 2,
    contract: { ...c18HeartCallMighty, deputy: 2 },
    trick: [{ seat: 1, card: c('♠4') }, { seat: 0, card: c('♠K') }],
  };
  assert.equal(isNapStrongLeadHold(ctxNapFollowK), true);
  assert.equal(shouldDeputyRevealCalledCard17Plus(ctxNapFollowK, legalSpade), null);
  assert.equal(chooseCardToPlay(ctxNapFollowK)?.id, '♠5');

  // Counter-check: if Napoleon led ♠9 (NOT master because ♠K/♠Q/♠J unseen) on Trick 0 with 18-bid call ♠A -> STILL reveals ♠A
  const ctxNapLowLead = { ...ctxHeart, trick: [{ seat: 0, card: c('♠9') }] };
  assert.equal(isNapStrongLeadHold(ctxNapLowLead), false);
  assert.equal(shouldDeputyRevealCalledCard17Plus(ctxNapLowLead, legalSpade)?.id, '♠A');
});

test('NT ♠-led + Napoleon ♥Q (よろめき): Deputy activates Mighty ♠A to turn ♥Q into 勝ち周, while forbidding all invalid patterns', () => {
  const ntUnrevContract: Contract = {
    nap: 0,
    deputy: 2,
    solo: false,
    suit: 'NT',
    num: 15,
    call: c('♠A'),
    revealedCall: false,
  };
  const ntRevContract: Contract = {
    ...ntUnrevContract,
    revealedCall: true,
  };

  // Case 1: NT ♠-led (seat 1 led ♠K, seat 0 Nap discarded ♥Q -> ♥Q losing to ♠K).
  // Even though bid is 15 (<17) and Deputy has another loser (plannedLoserCount > 0),
  // Deputy MUST activate ♠A onto Nap's losing ♥Q so ♥Q becomes 10000 (勝ち周)!
  const depHandLoseSpade = ['♠A', '♠5', '♥8', '♥4', '♦7', '♦3', '♣9', '♣4', '♣2'].map(c);
  const legalSpade = ['♠A', '♠5'].map(c);
  const trickNtSpadeNapShadow: TrickEntry[] = [
    { seat: 1, card: c('♠K') },
    { seat: 0, card: c('♥Q') },
  ];
  const baseCtx = {
    seat: 2,
    hand: depHandLoseSpade,
    legal: legalSpade,
    trick: trickNtSpadeNapShadow,
    trickNo: 2,
    contract: ntUnrevContract,
    playedCards: ['♦A', '♦K', '♣A', '♣K', '♥A', '♥K'].map(c),
    discardedKitty: [],
    roundTricks: [{ leadSuit: '♦' as const, trickNo: 0 }, { leadSuit: '♣' as const, trickNo: 1 }],
    voids: [{}, {}, {}, {}, {}],
    points: [3, 1, 0, 1, 0],
    allianceKittyPoints: 0,
    players: Array(5).fill({ handCount: 8 }),
    params: { ...defaultStrategy(), maxThinkTimeMs: 140 },
  };

  const evalRescue = evaluateDeputyMightyOnNapShadow(baseCtx);
  assert.equal(evalRescue.napPlayedShadow, true);
  assert.equal(evalRescue.allowCandidate, true);
  assert.equal(evalRescue.shouldActivateNow, true);
  assert.equal(evalRescue.hasSafeNonMightyWin, false);

  const ntPlan = analyzeNTMightyPlan(baseCtx);
  assert.equal(ntPlan?.phase, 'EMERGENCY');
  assert.equal(ntPlan?.shouldHoldMighty, false);
  assert.equal(ntPlan?.shouldReclaimWithMighty, true);

  assert.equal(shouldDeputyRevealCalledCard17Plus(baseCtx, legalSpade)?.id, '♠A');
  assert.ok(getPrunedLegalForMCTS(baseCtx).some(x => x.id === '♠A'));
  assert.equal(decidePlayFromTrickAnalysis(baseCtx)?.card?.id, '♠A');
  assert.equal(chooseCardToPlay(baseCtx)?.id, '♠A');
  assert.equal(chooseCardWithMCTS(baseCtx)?.id, '♠A');
  assert.equal(chooseCardToPlay({ ...baseCtx, contract: ntRevContract })?.id, '♠A');
  assert.equal(chooseCardWithMCTS({ ...baseCtx, contract: ntRevContract })?.id, '♠A');

  // Case 2: Enemy (seat 1) played ♥Q on NT ♠-led (seat 3 led ♠K, seat 1 played ♥Q).
  // Deputy MUST NOT play ♠A onto an enemy's ♥Q!
  const trickEnemyShadow: TrickEntry[] = [
    { seat: 3, card: c('♠K') },
    { seat: 1, card: c('♥Q') },
  ];
  const ctxEnemyShadow = { ...baseCtx, trick: trickEnemyShadow, contract: ntRevContract };
  const evalEnemy = evaluateDeputyMightyOnNapShadow(ctxEnemyShadow);
  assert.equal(evalEnemy.allowCandidate, false);
  assert.equal(evalEnemy.shouldActivateNow, false);
  assert.equal(shouldDeputyRevealCalledCard17Plus({ ...baseCtx, trick: trickEnemyShadow }, legalSpade), null);
  assert.ok(!getPrunedLegalForMCTS(ctxEnemyShadow).some(x => x.id === '♠A'));
  assert.equal(chooseCardToPlay(ctxEnemyShadow)?.id, '♠5');
  assert.equal(chooseCardWithMCTS(ctxEnemyShadow)?.id, '♠5');

  // Case 3: ♥-led, Napoleon played ♥Q which is ALREADY winning (♥Q > ♥6). Deputy is void in ♥ holding [♠A, ♦3].
  // Must NOT waste ♠A onto Nap's already-winning ♥Q!
  const trickHeartNapWinning: TrickEntry[] = [
    { seat: 1, card: c('♥6') },
    { seat: 0, card: c('♥Q') },
  ];
  const legalVoidHeart = ['♦3', '♠A'].map(c);
  const ctxNapAlreadyWinning = {
    ...baseCtx,
    hand: ['♠A', '♦3', '♣4', '♣2'].map(c),
    legal: legalVoidHeart,
    trick: trickHeartNapWinning,
    trickNo: 4,
    contract: ntRevContract,
    voids: [{}, {}, { '♥': true }, {}, {}] as Array<Record<string, boolean>>,
  };
  const evalAlreadyWin = evaluateDeputyMightyOnNapShadow(ctxNapAlreadyWinning);
  assert.equal(evalAlreadyWin.napPlayedShadow, true);
  assert.equal(evalAlreadyWin.allowCandidate, false);
  assert.equal(evalAlreadyWin.shouldActivateNow, false);
  assert.ok(!getPrunedLegalForMCTS(ctxNapAlreadyWinning).some(x => x.id === '♠A'));
  assert.equal(chooseCardToPlay(ctxNapAlreadyWinning)?.id, '♦3');
  assert.equal(chooseCardWithMCTS(ctxNapAlreadyWinning)?.id, '♦3');

  // Case 4: 20pt all-take bust risk -> MUST refuse ♠A even on NT ♠-led + Nap ♥Q!
  const ctxAllTakeBust = {
    ...baseCtx,
    contract: ntRevContract, // num: 15
    points: [16, 0, 1, 0, 0],
    allianceKittyPoints: 0,
  };
  const evalAllTake = evaluateDeputyMightyOnNapShadow(ctxAllTakeBust);
  assert.equal(evalAllTake.allowCandidate, false);
  assert.equal(evalAllTake.shouldActivateNow, false);
  assert.ok(!getPrunedLegalForMCTS(ctxAllTakeBust).some(x => x.id === '♠A'));
  assert.equal(chooseCardToPlay(ctxAllTakeBust)?.id, '♠5');
  assert.equal(chooseCardWithMCTS(ctxAllTakeBust)?.id, '♠5');

  // Case 5: Deputy holds [♠A, ♠K, ♠4] on NT ♠10-led + Nap ♥Q -> ♠K wins safely, keeping ♠A!
  const ctxHoldKingAndMighty = {
    ...baseCtx,
    hand: ['♠A', '♠K', '♠4', '♥8', '♦7', '♣9'].map(c),
    legal: ['♠A', '♠K', '♠4'].map(c),
    trick: [{ seat: 1, card: c('♠10') }, { seat: 0, card: c('♥Q') }],
    contract: ntRevContract,
  };
  const evalWithKing = evaluateDeputyMightyOnNapShadow(ctxHoldKingAndMighty);
  assert.equal(evalWithKing.allowCandidate, true);
  assert.equal(evalWithKing.hasSafeNonMightyWin, true);
  assert.equal(evalWithKing.shouldActivateNow, false);
  assert.equal(chooseCardToPlay(ctxHoldKingAndMighty)?.id, '♠K');
  assert.equal(chooseCardWithMCTS(ctxHoldKingAndMighty)?.id, '♠K');
});

test('Deputy aggressive feeding to Napoleon & cheapest guaranteed-winner selection across all AI engines', () => {
  // 1) Deputy 2nd seat (trick.length === 1, bid 15 unrevealed) feeds ♦10 onto Nap's ♦A (instead of ♦4)
  const colUnrevContract: Contract = {
    nap: 0,
    deputy: 1,
    solo: false,
    suit: '♥',
    num: 15,
    call: c('♥Q'),
    revealedCall: false,
  };
  const depDiaHand = ['♦10', '♦4', '♣8', '♣3', '♥Q', '♥4', '♠5', '♠3'].map(c);
  const depDiaLegal = ['♦10', '♦4'].map(c);
  const ctxDepFeed2nd = {
    seat: 1,
    hand: depDiaHand,
    legal: depDiaLegal,
    trick: [{ seat: 0, card: c('♦A') }],
    trickNo: 2,
    contract: colUnrevContract,
    playedCards: ['♥A', '♥K'].map(c),
    discardedKitty: [],
    voids: [{}, {}, {}, {}, {}],
    points: [2, 0, 1, 0, 0],
    allianceKittyPoints: 0,
    players: Array(5).fill({ handCount: 8 }),
    params: { ...defaultStrategy(), maxThinkTimeMs: 140 },
  };
  assert.equal(decidePlayFromTrickAnalysis(ctxDepFeed2nd)?.card?.id, '♦10');
  assert.equal(chooseCardToPlay(ctxDepFeed2nd)?.id, '♦10');
  assert.equal(chooseCardWithMCTS(ctxDepFeed2nd)?.id, '♦10');
  assert.equal(grandmasterChooseCard(1, depDiaHand, depDiaLegal, ctxDepFeed2nd.trick, 2, colUnrevContract, [2, 0, 1, 0, 0], 0, ctxDepFeed2nd.voids, null, new Set(['♥A', '♥K']), undefined, false).id, '♦10');
  assert.equal(grandmasterChooseCard(1, depDiaHand, depDiaLegal, ctxDepFeed2nd.trick, 2, colUnrevContract, [2, 0, 1, 0, 0], 0, ctxDepFeed2nd.voids, null, new Set(['♥A', '♥K']), undefined, true).id, '♦10');

  // 2) Promoted master ♦K (when ♦A in trick) IS still protected while ♦4 exists
  const depMasterKHand = ['♦K', '♦4', '♣8', '♣3', '♥Q', '♥4', '♠5', '♠3'].map(c);
  const depMasterKLegal = ['♦K', '♦4'].map(c);
  const ctxMasterK = { ...ctxDepFeed2nd, hand: depMasterKHand, legal: depMasterKLegal };
  assert.notEqual(decidePlayFromTrickAnalysis(ctxMasterK)?.card?.id, '♦K');
  assert.equal(chooseCardToPlay(ctxMasterK)?.id, '♦4');
  assert.equal(chooseCardWithMCTS(ctxMasterK)?.id, '♦4');

  // 3) 20pt all-take guard: Deputy holds back ♦10 when near 20pt bust
  const ctxBustDepFeed = { ...ctxDepFeed2nd, points: [18, 0, 0, 0, 0] };
  assert.notEqual(decidePlayFromTrickAnalysis(ctxBustDepFeed)?.card?.id, '♦10');
  assert.equal(chooseCardToPlay(ctxBustDepFeed)?.id, '♦4');
  assert.equal(chooseCardWithMCTS(ctxBustDepFeed)?.id, '♦4');

  // 4) Critical-defeat Color trick: holding [♠J (正J), ♣J (裏J), ♠7], trump='♠', enemy winning with ♠Q -> MUST play ♣J (cheapest guaranteed winner, NOT ♠J)
  const spadeContract: Contract = {
    nap: 0,
    deputy: 2,
    solo: false,
    suit: '♠',
    num: 15,
    call: c('♠A'),
    revealedCall: true,
  };
  const handTwoJacks = ['♠J', '♣J', '♠7', '♦4', '♣3'].map(c);
  const legalTwoJacks = ['♠J', '♣J', '♠7'].map(c);
  const trickCritEnemy = [{ seat: 1, card: c('♠Q') }, { seat: 0, card: c('♠8') }];
  const ctxCritTwoJacks = {
    seat: 2,
    hand: handTwoJacks,
    legal: legalTwoJacks,
    trick: trickCritEnemy,
    trickNo: 5,
    contract: spadeContract,
    playedCards: ['♠2', '♦A', '♦K', '♥A', '♥K', '♣A', '♣K'].map(c),
    discardedKitty: [],
    voids: [{}, {}, {}, {}, {}],
    points: [9, 2, 1, 2, 2], // alliance already has 6 pts = 20 - 15 + 1? Wait: num=15 => allyMargin = 5 -> at 5 ally pts + trickPts(1 >= 1) => mustWinCritical!
    allianceKittyPoints: 0,
    players: Array(5).fill({ handCount: 5 }),
    params: { ...defaultStrategy(), maxThinkTimeMs: 140 },
  };
  // Set ally points to exact critical margin: allyPts = 5 (20 - 15 = 5), trick has ♠Q (1pt) => losing gives ally 6 >= 6 (defeat!)
  ctxCritTwoJacks.points = [9, 3, 1, 2, 0];
  assert.equal(decidePlayFromTrickAnalysis(ctxCritTwoJacks)?.card?.id, '♣J');
  assert.equal(chooseCardToPlay(ctxCritTwoJacks)?.id, '♣J');
  assert.equal(chooseCardWithMCTS(ctxCritTwoJacks)?.id, '♣J');

  // 5) Same critical trick holding [♠J, ♣J, ♠K, ♠4] with ♠A & ♠2 seen -> Napoleon MUST play ♠K (guaranteed trump master < 裏J < 正J!)
  const handNapK = ['♠J', '♣J', '♠K', '♠4', '♦3'].map(c);
  const legalNapK = ['♠J', '♣J', '♠K', '♠4'].map(c);
  const ctxNapCritK = {
    ...ctxCritTwoJacks,
    seat: 0,
    hand: handNapK,
    legal: legalNapK,
    trick: [{ seat: 1, card: c('♠Q') }],
    playedCards: ['♠A', '♠2', '♦A', '♦K', '♥A', '♥K', '♣A', '♣K'].map(c),
  };
  assert.equal(decidePlayFromTrickAnalysis(ctxNapCritK)?.card?.id, '♠K');
  assert.equal(chooseCardToPlay(ctxNapCritK)?.id, '♠K');
  assert.equal(chooseCardWithMCTS(ctxNapCritK)?.id, '♠K');

  // 6) NT follow holding [♦A, ♦K, ♦Q] with ♦2 seen, enemy leading ♦8 -> Napoleon plays ♦Q (cheapest guaranteed winner!)
  const ntContract: Contract = {
    nap: 0,
    deputy: 2,
    solo: false,
    suit: 'NT',
    num: 14,
    call: c('♣A'),
    revealedCall: true,
  };
  const handAKQ = ['♦A', '♦K', '♦Q', '♥3'].map(c);
  const legalAKQ = ['♦A', '♦K', '♦Q'].map(c);
  const ctxNtAKQ = {
    seat: 0,
    hand: handAKQ,
    legal: legalAKQ,
    trick: [{ seat: 1, card: c('♦8') }],
    trickNo: 6,
    contract: ntContract,
    playedCards: ['♦2', '♦J', '♦10', '♥A', '♣A', '♠K'].map(c),
    discardedKitty: [],
    voids: [{}, {}, {}, {}, {}],
    points: [9, 3, 2, 2, 1], // allyPts = 6 == 20 - 14
    allianceKittyPoints: 0,
    players: Array(5).fill({ handCount: 4 }),
    params: { ...defaultStrategy(), maxThinkTimeMs: 140 },
  };
  assert.equal(decidePlayFromTrickAnalysis(ctxNtAKQ)?.card?.id, '♦Q');
  assert.equal(chooseCardToPlay(ctxNtAKQ)?.id, '♦Q');
  assert.equal(chooseCardWithMCTS(ctxNtAKQ)?.id, '♦Q');
});

test('COM progressive auction: strong 15-17 hands open at 13 and step 13 -> 14 -> 15 to test table responses instead of jumping directly to 15+', () => {
  const params = defaultStrategy();
  // Genuine 15-16 ♥ powerhouse (needs partner/♠A, NOT an 18-20 exact solo sweep)
  const strongHeartHand = [
    c('♥A'), c('♥Q'), c('♥J'), c('♥9'), c('♥7'),
    c('♠J'), c('♦J'), c('♦10'), c('♦6'), c('♦2'),
  ];
  const openKitty = [c('♦A'), c('♣2')];
  const role = determineRole(strongHeartHand, params, openKitty);
  assert.equal(role.role, 'NAP');

  // 1) Empty board: must open at 13 (checking synergy around table), NEVER jump directly to 15/16/17
  const step1 = decideNextBid(
    strongHeartHand,
    { num: 12, suit: '', player: -1, solo: false },
    role,
    params,
    [],
    { mySeat: 0, openKitty, round: 1, minBid: 13 },
  );
  assert.equal(step1.type, 'BID');
  assert.equal(step1.num, 13, `Strong 15-17 hand must start at 13 on empty board, got ${step1.num}${step1.suit}`);
  assert.ok((step1.properBid ?? 0) >= 15, `Expected properBid >= 15, got ${step1.properBid}`);

  // 2) After partner responds 13NT (S4) or rival bids 13♠, must step to 14 (NOT jump straight to 15/16)
  const histStep14 = [
    { round: 1, seat: 0, num: 13, suit: '♥', action: 'OPEN' },
    { round: 1, seat: 2, num: 13, suit: 'NT', action: 'S4' },
  ];
  const step2 = decideNextBid(
    strongHeartHand,
    { num: 13, suit: 'NT', player: 2, solo: false },
    role,
    params,
    [],
    { bidHistory: histStep14, mySeat: 0, openKitty, round: 1, minBid: 13 },
  );
  assert.equal(step2.type, 'BID');
  assert.equal(step2.num, 14, `Must step to 14 after 13NT response instead of jumping to 15+, got ${step2.num}${step2.suit}`);
  assert.equal(step2.suit, '♥');

  // 3) After further push/echo at 14 (e.g. 14♠ or 14NT), steps cleanly from 14 -> 15
  const histStep15 = [
    ...histStep14,
    { round: 1, seat: 0, num: 14, suit: '♥', action: 'STEP' },
    { round: 1, seat: 3, num: 14, suit: '♠', action: 'STEP' },
  ];
  const step3 = decideNextBid(
    strongHeartHand,
    { num: 14, suit: '♠', player: 3, solo: false },
    role,
    params,
    [],
    { bidHistory: histStep15, mySeat: 0, openKitty, round: 1, minBid: 13 },
  );
  assert.equal(step3.type, 'BID');
  assert.equal(step3.num, 15, `Must climb 14 -> 15 step by step, got ${step3.num}${step3.suit}`);
  assert.equal(step3.suit, '♥');
});

