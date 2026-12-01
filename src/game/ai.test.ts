import test from 'node:test';
import assert from 'node:assert/strict';
import { cardById, defaultStrategy, legalCardsFor } from './constants.ts';
import type { Card, Contract, TrickEntry } from './constants.ts';
import { determineRole, decideNextBid, extractReceivedSignals, chooseCardWithMCTS, getMCTSStats } from './ai-tactics.ts';
import { decidePlayFromTrickAnalysis, getPrunedLegalForMCTS, analyzeNTMightyPlan } from './trick-analysis.ts';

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

  const dec = decideNextBid(
    strongHand,
    { num: 12, suit: '', player: -1, solo: false },
    role,
    params,
    [],
    { mySeat: 1, openKitty, round: 1, minBid: 13 },
  );
  assert.equal(dec.type, 'BID');
  assert.equal(dec.num, 13);
  assert.equal(dec.suit, '♠');
  assert.ok((dec.properBid ?? 0) >= 15, `expected properBid >= 15 for strong hand, got ${dec.properBid}`);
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



