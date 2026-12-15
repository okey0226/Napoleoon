import test from 'node:test';
import assert from 'node:assert/strict';
import { cardById, defaultStrategy, legalCardsFor, type Card, type Contract, type Suit, type TrickEntry } from './constants.ts';
import {
  buildBeliefModel,
  sampleConstrainedWorld,
  filterDominatedBlunders,
  isAceVulnerableToSameTwo,
  grandmasterChooseCard,
  chooseColorDeputyCard,
  solveEndgamePIMC,
  runSuperhumanSearch,
  verifyBidWithGrandmasterRollout,
  winningEntryFast,
  mergePlayShardResults,
} from './ai-superhuman.ts';
import {
  chooseCardWithMCTS,
  chooseCardToPlay,
  evaluatePlayShard,
  chooseDiscard,
  chooseDeputyCall,
  decideNextBid,
  determineRole,
  inferIntentFromBid,
  extractReceivedSignals,
} from './ai-tactics.ts';
import {
  decidePlayFromTrickAnalysis,
  analyzeNapStrongSuits,
  analyzeNTMightyPlan,
  evaluateNapoleonPlayStyleLead,
  isCurrentWinnerLocked,
  shouldDeputyRevealCalledCard17Plus,
  getPrunedLegalForMCTS,
  pickWeakestNonCovering,
  evaluateDeputyMightyEscapeOnAllyWin,
  evaluateDeputyMightyOnNapShadow,
} from './trick-analysis.ts';
import {
  evaluateDeputyExpectation,
  evaluateKittyChoices,
  evaluateDeputyCallForBid,
  analyzeHandForBid,
} from './bid-strategy.ts';
import {
  visibleDiscardedKitty,
  removeRealisticUnseenKittyFromPool,
  evaluateColorTrumpVsSideTwo,
  chooseAllTakeMiddleCard,
  evaluateContractPlayTier,
} from './ai-precision.ts';
import { classifySituation } from './situation.ts';

function cards(ids: string[]): Card[] {
  return ids.map(cardById);
}

test('Bayesian Belief Engine accurately infers hidden Deputy from off-suit feeding vs sniping', () => {
  // Nap = seat 0 (trump ♠, call ♥A). Unrevealed. We are seat 1 (Alliance).
  // Trick 0: seat 0 led ♠J (won!), seat 1 played ♠3, seat 2 played ♦K (off-suit face feed!), seat 3 played ♠4, seat 4 played ♥Q? No, ♠5.
  // Trick 1: seat 0 led ♣A (won initially), seat 1 played ♣3, seat 2 played ♣4, seat 3 trumped ♠K (sniped Nap!), seat 4 played ♣5.
  const playedCards: any[] = [
    { ...cardById('♠J'), seat: 0 },
    { ...cardById('♠3'), seat: 1 },
    { ...cardById('♦K'), seat: 2 }, // off-suit face feed onto Nap!
    { ...cardById('♠4'), seat: 3 },
    { ...cardById('♠5'), seat: 4 },
    { ...cardById('♣A'), seat: 0 },
    { ...cardById('♣3'), seat: 1 },
    { ...cardById('♣4'), seat: 2 },
    { ...cardById('♠K'), seat: 3 }, // sniped Nap with trump!
    { ...cardById('♣5'), seat: 4 },
  ];
  const contract: Contract = {
    nap: 0,
    deputy: -1,
    solo: false,
    suit: '♠',
    num: 14,
    call: cardById('♥A'),
    revealedCall: false,
  };
  const belief = buildBeliefModel({
    seat: 1,
    hand: cards(['♥3', '♥4', '♦3', '♦4', '♦5', '♣6', '♣7', '♣8']),
    playedCards,
    discardedKitty: [],
    trick: [],
    trickNo: 2,
    contract,
    voids: [{}, {}, { '♠': true }, { '♣': true }, {}],
    bidHistory: [{ seat: 0, num: 14, suit: '♠' }, { seat: 2, num: 13, suit: '♣' }],
    players: [{ handCount: 8 }, { handCount: 8 }, { handCount: 8 }, { handCount: 8 }, { handCount: 8 }],
  });

  // Seat 2 (fed face card + signaled same-color ♣) MUST have significantly higher P(deputy) than Seat 3 (sniped Nap)!
  assert.ok(
    belief.deputyProbs[2] > belief.deputyProbs[3] * 4,
    `Expected deputyProbs[2]=${belief.deputyProbs[2].toFixed(3)} >> deputyProbs[3]=${belief.deputyProbs[3].toFixed(3)}`,
  );
  assert.ok(belief.deputyProbs[2] > 0.45, `Expected deputyProbs[2] > 0.45, got ${belief.deputyProbs[2].toFixed(3)}`);
});

test('Bayesian Negative Inference drops ♥Q likelihood on a seat that failed to snipe enemy ♠A', () => {
  // Trick 0: Nap (seat 0) played ♠A; seat 2 followed ♥ (or discarded off-suit) without playing ♥Q!
  const playedCards: any[] = [
    { ...cardById('♥5'), seat: 3 },
    { ...cardById('♥6'), seat: 4 },
    { ...cardById('♠A'), seat: 0 },
    { ...cardById('♥7'), seat: 1 },
    { ...cardById('♥8'), seat: 2 },
  ];
  const contract: Contract = {
    nap: 0,
    deputy: 4,
    solo: false,
    suit: '♠',
    num: 14,
    call: cardById('♠J'),
    revealedCall: true,
  };
  const belief = buildBeliefModel({
    seat: 1,
    hand: cards(['♣2', '♣3', '♣4', '♣5', '♦2', '♦3', '♦4', '♦5', '♦6']),
    playedCards,
    discardedKitty: [],
    trick: [],
    trickNo: 1,
    contract,
    voids: [{}, {}, {}, {}, {}],
    bidHistory: [],
    players: [{ handCount: 9 }, { handCount: 9 }, { handCount: 9 }, { handCount: 9 }, { handCount: 9 }],
  });

  assert.ok(belief.cardSeatBias['♥Q'], 'Expected ♥Q bias table to be populated');
  assert.ok(
    belief.cardSeatBias['♥Q'][2] < 0.25,
    `Expected seat 2 ♥Q likelihood to drop sharply after not sniping ♠A, got ${belief.cardSeatBias['♥Q'][2]}`,
  );
});

test('Same-2 Void-Breaking Counter: void defender cancels enemy Same-2 so teammate wins', () => {
  // Trick 2 (trickNo=2): Nap (seat 0) led ♦2 (Same-2!). Seat 1 (Ally) played ♦A!
  // Seat 2 (Ally, us) is VOID in ♦ and holds ♣3, ♦? no ♦, ♥K, ♠4 (trump is ♠).
  // Playing off-suit ♣3 cancels Nap's ♦2 (power drops 6000 -> 1000) so Seat 1's ♦A WINS!
  const contract: Contract = {
    nap: 0,
    deputy: 4,
    solo: false,
    suit: '♠',
    num: 14,
    call: cardById('♠J'),
    revealedCall: true,
  };
  const trick: TrickEntry[] = [
    { seat: 0, card: cardById('♦2') },
    { seat: 1, card: cardById('♦A') },
  ];
  const hand = cards(['♣3', '♥K', '♠4', '♠9']);
  const legal = legalCardsFor(hand, trick, 2);
  const chosen = grandmasterChooseCard(
    2,
    hand,
    legal,
    trick,
    2,
    contract,
    [2, 1, 0, 0, 0],
    0,
    [{}, {}, { '♦': true }, {}, {}],
    null,
    new Set(['♦2', '♦A']),
  );

  // Must break Same-2 with cheap off-suit non-trump ♣3 (NOT waste trump ♠4/♠9 or face ♥K)!
  assert.equal(chosen.id, '♣3', `Expected void-breaking ♣3 to cancel Same-2 for teammate ♦A, got ${chosen.id}`);
});

test('Yoromeki (♥Q) Protection: Alliance never leads or discards ♥Q naked while ♠A is unseen', () => {
  const contract: Contract = {
    nap: 0,
    deputy: 4,
    solo: false,
    suit: '♣',
    num: 15,
    call: cardById('♣J'),
    revealedCall: true,
  };
  const hand = cards(['♥Q', '♥4', '♦3', '♦8', '♠5']);
  // On lead: must NOT lead ♥Q while ♠A is unseen
  const leadChoice = grandmasterChooseCard(
    1, hand, hand, [], 2, contract, [3, 0, 0, 0, 0], 0, [{}, {}, {}, {}, {}], null, new Set(),
  );
  assert.notEqual(leadChoice.id, '♥Q', `Alliance must never lead ♥Q naked while ♠A is unseen (got ${leadChoice.id})`);

  // On off-suit discard (Nap winning ♦A): must NOT throw ♥Q!
  const trick: TrickEntry[] = [{ seat: 0, card: cardById('♦A') }];
  const discardHand = cards(['♥Q', '♥4', '♠5']);
  const followChoice = grandmasterChooseCard(
    1, discardHand, discardHand, trick, 3, contract, [3, 0, 0, 0, 0], 0, [{}, { '♦': true }, {}, {}, {}], null, new Set(['♦A']),
  );
  assert.notEqual(followChoice.id, '♥Q', `Alliance must never discard ♥Q while ♠A is unseen (got ${followChoice.id})`);
});

test('Color-Contract Deputy: feeds face card to Napoleon when Napoleon is winning and never overtrumps', () => {
  const contract: Contract = {
    nap: 0,
    deputy: 2,
    solo: false,
    suit: '♠',
    num: 15,
    call: cardById('♠A'),
    revealedCall: false,
  };
  // Trick 3: Nap (seat 0) led ♠J (8000, unbeatable unless ♠A/♥Q). Seat 1 played ♠3.
  // Seat 2 (Secret Deputy, void in ♠? Wait, holds ♠A, ♦K, ♣4) — let's make seat 2 void in ♦ when Nap trumps ♦ with ♠J!
  const trick: TrickEntry[] = [
    { seat: 3, card: cardById('♦5') },
    { seat: 4, card: cardById('♦6') },
    { seat: 0, card: cardById('♠J') }, // Nap winning cleanly!
    { seat: 1, card: cardById('♦7') },
  ];
  const hand = cards(['♠A', '♣K', '♥4', '♣5']); // 5th seat, void in ♦!
  const chosen = chooseColorDeputyCard({
    seat: 2,
    hand,
    legal: hand,
    trick,
    trickNo: 3,
    contract,
    points: [5, 1, 0, 0, 0],
    allianceKittyPoints: 0,
    voids: [{ '♦': true }, {}, { '♦': true }, {}, {}],
    playedCards: [],
    discardedKitty: [],
  });
  assert.ok(chosen, 'Deputy must pick a card');
  assert.equal(chosen!.id, '♣K', `Secret color Deputy in 5th seat must feed ♣K to Nap's ♠J, got ${chosen!.id}`);
});

test('Exact 4-Trick TT Alpha-Beta Endgame Solver avoids 20pt All-Take bust cleanly', () => {
  // Trick 6 (4 tricks = 20 cards remaining!), Nap bid 15♠, currently has 14 pts, Alliance has 0 pts!
  // 6 face cards remain across the 20 cards -> if Nap sweeps everything, Nap hits 20 and BUSTS!
  // Nap holds ♠J, ♠A, ♥3, ♦4 — leading ♥3 or ♦4 concedes 1 safe point to Alliance while ♠J+♠A easily clinch >= 15!
  const contract: Contract = {
    nap: 0,
    deputy: 2,
    solo: false,
    suit: '♠',
    num: 15,
    call: cardById('♠K'),
    revealedCall: true,
  };
  const myHand = cards(['♠J', '♠A', '♥3', '♦4']);
  // Mark 32 other cards as played/discarded so exactly 20 cards remain (4 per player!)
  const remainingOthers = cards([
    '♠10', '♠Q', '♥K', '♥9',
    '♦A', '♦K', '♣10', '♣8',
    '♥8', '♥7', '♦9', '♦8',
    '♣9', '♣7', '♣6', '♦7',
  ]);
  const liveSet = new Set([...myHand, ...remainingOthers].map(c => c.id));
  const playedCards: Card[] = [];
  for (const s of ['♣', '♦', '♥', '♠'] as const) {
    for (const r of ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A'] as const) {
      const id = `${s}${r}`;
      if (!liveSet.has(id)) playedCards.push(cardById(id));
    }
  }
  assert.equal(playedCards.length, 32);

  const ctx = {
    seat: 0,
    hand: myHand,
    legal: myHand,
    trick: [],
    trickNo: 6,
    contract,
    playedCards,
    discardedKitty: [],
    voids: [{}, {}, {}, {}, {}],
    bidHistory: [{ seat: 0, num: 15, suit: '♠' }],
    points: [14, 0, 0, 0, 0],
    allianceKittyPoints: 0,
    players: [{ handCount: 4 }, { handCount: 4 }, { handCount: 4 }, { handCount: 4 }, { handCount: 4 }],
    params: { ...defaultStrategy(), maxThinkTimeMs: 450 },
  };

  let s = 12345;
  const rng = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
  const solved = solveEndgamePIMC(ctx, myHand, rng, 450);
  assert.ok(solved, '4-trick endgame solver must return a solution');
  assert.ok(solved!.solvedWorlds >= 4, `Expected >= 4 solved 4-trick worlds, got ${solved!.solvedWorlds}`);
  // Must NOT lead ♠A or ♠J (which risks sweeping 20 and busting); must lead a safe loser ♥3 or ♦4!
  assert.ok(
    ['♥3', '♦4'].includes(solved!.bestCard.id),
    `Expected 4-trick αβ solver to duck ♥3 or ♦4 to avoid 20pt bust, got ${solved!.bestCard.id}`,
  );
});

test('Paired-World CRN Search runs rapidly and maintains strong throughput within 200ms', () => {
  const contract: Contract = {
    nap: 0,
    deputy: -1,
    solo: false,
    suit: '♠',
    num: 14,
    call: cardById('♥A'),
    revealedCall: false,
  };
  const hand = cards(['♠J', '♣J', '♠A', '♠K', '♠7', '♥4', '♦A', '♦5', '♣8', '♣3']);
  const t0 = Date.now();
  const res = runSuperhumanSearch(
    {
      seat: 0,
      hand,
      legal: hand,
      trick: [],
      trickNo: 0,
      contract,
      playedCards: [],
      discardedKitty: [],
      voids: [{}, {}, {}, {}, {}],
      bidHistory: [{ seat: 0, num: 14, suit: '♠' }],
      points: [0, 0, 0, 0, 0],
      allianceKittyPoints: 0,
      players: [{ handCount: 10 }, { handCount: 10 }, { handCount: 10 }, { handCount: 10 }, { handCount: 10 }],
      params: { ...defaultStrategy(), maxThinkTimeMs: 200 },
    },
    hand,
  );
  const elapsed = Date.now() - t0;
  assert.ok(res.iterations >= 200, `Expected >= 200 CRN evaluations in 200ms, got ${res.iterations}`);
  assert.ok(elapsed < 500, `Expected search to respect 200ms budget cleanly, took ${elapsed}ms`);
});

test('Rollout-verified chooseDiscard and chooseDeputyCall produce valid high-quality selections rapidly', () => {
  const hand12 = cards(['♠J', '♣J', '♠A', '♠K', '♠Q', '♠9', '♠4', '♦A', '♦2', '♥5', '♥3', '♣6']);
  const t0 = Date.now();
  const drop = chooseDiscard(hand12, '♠', { num: 15, params: defaultStrategy() });
  const keep10 = hand12.filter(c => !drop.some(d => d.id === c.id));
  const call = chooseDeputyCall(keep10, drop, '♠', 3, 15, defaultStrategy(), null, []);
  const elapsed = Date.now() - t0;

  assert.equal(drop.length, 2);
  // Must never discard ♠J, ♣J, ♠A, or ♦A!
  for (const protectedId of ['♠J', '♣J', '♠A', '♦A']) {
    assert.ok(!drop.some(d => d.id === protectedId), `Should never discard ${protectedId}`);
  }
  assert.ok(call && !keep10.some(c => c.id === call.id) && !drop.some(c => c.id === call.id), 'Deputy call must be an unseen card outside hand and kitty');
  assert.ok(elapsed < 800, `Joint rollout discard+call should stay snappy, took ${elapsed}ms`);
});

test('Tournament match-score awareness: big 1st-place lead on round 9 avoids weak 13 probe', () => {
  // Borderline 13-probe hand (one J + 3 trumps, not a powerhouse)
  const marginalHand = cards(['♠J', '♠8', '♠4', '♥Q', '♥7', '♦9', '♦6', '♦3', '♣8', '♣4']);
  const params = defaultStrategy();
  const role = determineRole(marginalHand, params, []);

  // Round 1 tied scores -> allowed to probe 13
  const earlyDec = decideNextBid(marginalHand, { num: 12, suit: '', player: -1 }, role, params, [], {
    mySeat: 0, round: 1, matchScores: [0, 0, 0, 0, 0],
  });
  // Round 9 with massive +65 lead -> lead-protection mode passes marginal probe!
  const leadProtectDec = decideNextBid(marginalHand, { num: 12, suit: '', player: -1 }, role, params, [], {
    mySeat: 0, round: 9, matchScores: [85, 20, 10, -40, -75],
  });

  assert.equal(earlyDec.type, 'BID', 'Early round marginal hand should probe 13');
  assert.equal(leadProtectDec.type, 'PASS', 'Round 9 huge leader should pass marginal 13 probe to protect 1st place');
});

test('chooseCardWithMCTS integrates 4-trick exact solver seamlessly without crashing', () => {
  const contract: Contract = {
    nap: 0,
    deputy: 1,
    solo: false,
    suit: '♥',
    num: 14,
    call: cardById('♠A'),
    revealedCall: true,
  };
  const hand = cards(['♥J', '♦J', '♥A', '♣3']);
  const playedCards = cards([
    '♣2', '♣4', '♣5', '♣6', '♣7', '♣8', '♣9', '♣10', '♣J', '♣Q', '♣K', '♣A',
    '♦2', '♦3', '♦4', '♦5', '♦6', '♦7', '♦8', '♦9', '♦10', '♦Q', '♦K', '♦A',
    '♠2', '♠3', '♠4', '♠5', '♠6', '♠7', '♠8', '♠9',
  ]);
  const chosen = chooseCardWithMCTS({
    seat: 0,
    hand,
    legal: hand,
    trick: [],
    trickNo: 6,
    contract,
    playedCards,
    discardedKitty: [],
    voids: [{}, {}, {}, {}, {}],
    bidHistory: [],
    points: [10, 2, 1, 0, 0],
    allianceKittyPoints: 1,
    players: [{ handCount: 4 }, { handCount: 4 }, { handCount: 4 }, { handCount: 4 }, { handCount: 4 }],
    params: { ...defaultStrategy(), maxThinkTimeMs: 250 },
  });
  assert.ok(chosen && hand.some(c => c.id === chosen.id), 'Must return a valid legal card');
});

test('Exact 5-Trick TT Alpha-Beta Endgame Solver activates at 5 cards remaining (25 total cards)', () => {
  const contract: Contract = {
    nap: 0,
    deputy: 2,
    solo: false,
    suit: '♠',
    num: 15,
    call: cardById('♠K'),
    revealedCall: true,
  };
  const myHand = cards(['♠J', '♠A', '♥3', '♦4', '♣5']);
  const remainingOthers = cards([
    '♠10', '♠Q', '♥K', '♥9', '♥6',
    '♦A', '♦K', '♣10', '♣8', '♦5',
    '♥8', '♥7', '♦9', '♦8', '♣4',
    '♣9', '♣7', '♣6', '♦7', '♠4',
  ]);
  const liveSet = new Set([...myHand, ...remainingOthers].map(c => c.id));
  const playedCards: Card[] = [];
  for (const s of ['♣', '♦', '♥', '♠'] as const) {
    for (const r of ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A'] as const) {
      const id = `${s}${r}`;
      if (!liveSet.has(id)) playedCards.push(cardById(id));
    }
  }
  assert.equal(playedCards.length, 27);

  const ctx = {
    seat: 0,
    hand: myHand,
    legal: myHand,
    trick: [],
    trickNo: 5,
    contract,
    playedCards,
    discardedKitty: [],
    voids: [{}, {}, {}, {}, {}],
    bidHistory: [{ seat: 0, num: 15, suit: '♠' }],
    points: [12, 1, 0, 1, 0],
    allianceKittyPoints: 0,
    players: [{ handCount: 5 }, { handCount: 5 }, { handCount: 5 }, { handCount: 5 }, { handCount: 5 }],
    params: { ...defaultStrategy(), maxThinkTimeMs: 400 },
  };
  let s = 98765;
  const rng = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
  const solved = solveEndgamePIMC(ctx, myHand, rng, 400);
  assert.ok(solved, '5-trick (25 remaining cards) endgame solver must activate and solve');
  assert.ok(solved!.solvedWorlds >= 6, `Expected >= 6 solved 5-trick worlds with Zero-Window αβ, got ${solved!.solvedWorlds}`);
  assert.ok(myHand.some(c => c.id === solved!.bestCard.id), 'Best card must be a legal card in hand');
});

test('filterDominatedBlunders strips guaranteed-losing face feeds and 5th-seat teammate overtakes', () => {
  const contract: Contract = {
    nap: 0,
    deputy: 2,
    solo: false,
    suit: '♠',
    num: 14,
    call: cardById('♠K'),
    revealedCall: true,
  };
  // Case 1: Alliance seat 1 follows ♥ against Nap's unbeatable ♠A (Mighty). Must strip ♥K, ♥Q and keep ♥4, ♥6!
  const legal1 = cards(['♥K', '♥10', '♥4', '♥6']);
  const filtered1 = filterDominatedBlunders({
    seat: 1,
    hand: legal1,
    trick: [{ seat: 0, card: cardById('♠A') }, { seat: 3, card: cardById('♥5') }],
    trickNo: 2,
    contract,
    points: [3, 2, 0, 0, 0],
    allianceKittyPoints: 0,
  }, legal1);
  assert.deepEqual(filtered1.map(c => c.id), ['♥4', '♥6']);

  // Case 2: 5th seat (seat 4, Alliance) when teammate seat 3 is already winning with ♦A. Must NOT overtake with trump ♠7!
  const legal2 = cards(['♠7', '♣K', '♣3']);
  const filtered2 = filterDominatedBlunders({
    seat: 4,
    hand: legal2,
    trick: [
      { seat: 0, card: cardById('♦5') },
      { seat: 1, card: cardById('♦6') },
      { seat: 2, card: cardById('♦7') },
      { seat: 3, card: cardById('♦A') },
    ],
    trickNo: 3,
    contract,
    points: [3, 2, 0, 1, 0],
    allianceKittyPoints: 0,
  }, legal2);
  assert.ok(!filtered2.some(c => c.id === '♠7'), '5th-seat Alliance must never overtrump winning teammate ♦A');
  assert.ok(filtered2.some(c => c.id === '♣K'), 'Should keep smearing ♣K onto winning teammate');
});

test('Alliance 20pt All-Take Trap feeds face card to Napoleon when allyPts === 0 late in round', () => {
  const contract: Contract = {
    nap: 0,
    deputy: 2,
    solo: false,
    suit: '♠',
    num: 15,
    call: cardById('♠K'),
    revealedCall: true,
  };
  // Trick 6, Nap already has 14 pts, Alliance has 0 pts -> trapping Nap at 20 pts wins the round for Alliance!
  const trick: TrickEntry[] = [
    { seat: 0, card: cardById('♠A') },
    { seat: 1, card: cardById('♦4') },
    { seat: 2, card: cardById('♦5') },
    { seat: 3, card: cardById('♦6') },
  ];
  const hand = cards(['♥K', '♥3', '♣4']); // seat 4 (5th seat, Alliance, void in ♠)
  const filtered = filterDominatedBlunders({
    seat: 4,
    hand,
    trick,
    trickNo: 6,
    contract,
    points: [14, 0, 0, 0, 0],
    allianceKittyPoints: 0,
  }, hand);
  // Zero-blunder guard must NOT strip ♥K during an active 20pt trap!
  assert.ok(filtered.some(c => c.id === '♥K'), 'Zero-blunder guard must allow face-card feed during 20pt All-Take Trap');

  const chosen = grandmasterChooseCard(
    4, hand, hand, trick, 6, contract, [14, 0, 0, 0, 0], 0,
    [{}, { '♠': true }, { '♠': true }, { '♠': true }, { '♠': true }],
    null, new Set(['♠A', '♦4', '♦5', '♦6']),
  );
  assert.equal(chosen.id, '♥K', `Expected Alliance 20pt trap to feed ♥K to Nap, got ${chosen.id}`);
});

test('Forced-Suit Determinization assigns 100% of remaining suit cards to the sole non-void seat', () => {
  const contract: Contract = {
    nap: 0,
    deputy: 2,
    solo: false,
    suit: '♠',
    num: 14,
    call: cardById('♠K'),
    revealedCall: true,
  };
  // Seat 0 (us) has no ♦. Seats 1, 2, 3 are all VOID in ♦. Only seat 4 can hold remaining ♦!
  const belief = buildBeliefModel({
    seat: 0,
    hand: cards(['♠J', '♠A', '♥3', '♥4', '♣5']),
    playedCards: cards([
      '♦2', '♦3', '♦4', '♦5', '♦6', '♦7', '♦8', '♦9', '♦10', '♦J', // 3 ♦ remain unseen: ♦Q, ♦K, ♦A
      '♠2', '♠3', '♠4', '♠5', '♠6', '♠7', '♠8', '♠9', '♠10',
      '♣2', '♣3', '♣4', '♣6', '♣7', '♣8',
      '♥2', '♥5',
    ]),
    discardedKitty: [],
    trick: [],
    trickNo: 5,
    contract,
    voids: [{ '♦': true }, { '♦': true }, { '♦': true }, { '♦': true }, {}],
    bidHistory: [],
    players: [{ handCount: 5 }, { handCount: 5 }, { handCount: 5 }, { handCount: 5 }, { handCount: 5 }],
  });
  let seed = 424242;
  const rng = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };

  for (let w = 0; w < 20; w++) {
    const hands = sampleConstrainedWorld(belief, rng, contract);
    const seat4Diamonds = hands[4].filter(c => c.suit === '♦').map(c => c.id).sort();
    assert.deepEqual(seat4Diamonds, ['♦A', '♦K', '♦Q'], `World ${w}: seat 4 must deterministically receive all 3 remaining ♦`);
    for (const s of [1, 2, 3]) {
      assert.equal(hands[s].filter(c => c.suit === '♦').length, 0, `Void seat ${s} must have 0 ♦`);
    }
  }
});

test('Bayesian Belief distinguishes face-card feed vs low trump-bleed into Napoleon void', () => {
  // Trick 0: Nap (seat 0, trump ♠) showed void in ♦!
  // Trick 1: Seat 2 leads ♦K (face gift into Nap's void!) -> Deputy signal!
  // Trick 2: Seat 3 leads ♦3 (low trump-bleed into Nap's void!) -> Alliance signal!
  const playedCards: any[] = [
    { ...cardById('♦5'), seat: 1 },
    { ...cardById('♦6'), seat: 2 },
    { ...cardById('♦7'), seat: 3 },
    { ...cardById('♦8'), seat: 4 },
    { ...cardById('♠4'), seat: 0 }, // Nap void in ♦!
    // Trick 1: seat 2 leads ♦K into Nap's void
    { ...cardById('♦K'), seat: 2 },
    { ...cardById('♦9'), seat: 3 },
    { ...cardById('♦2'), seat: 4 },
    { ...cardById('♠6'), seat: 0 },
    { ...cardById('♦4'), seat: 1 },
    // Trick 2: seat 3 leads ♦3 (low) into Nap's void
    { ...cardById('♦3'), seat: 3 },
    { ...cardById('♦10'), seat: 4 },
    { ...cardById('♠7'), seat: 0 },
    { ...cardById('♦A'), seat: 1 },
    { ...cardById('♣4'), seat: 2 },
  ];
  const contract: Contract = {
    nap: 0,
    deputy: -1,
    solo: false,
    suit: '♠',
    num: 14,
    call: cardById('♥A'),
    revealedCall: false,
  };
  const belief = buildBeliefModel({
    seat: 1,
    hand: cards(['♥3', '♥4', '♥5', '♣6', '♣7', '♣8', '♣9']),
    playedCards,
    discardedKitty: [],
    trick: [],
    trickNo: 3,
    contract,
    voids: [{ '♦': true }, {}, { '♦': true }, {}, {}],
    bidHistory: [{ seat: 0, num: 14, suit: '♠' }],
    players: [{ handCount: 7 }, { handCount: 7 }, { handCount: 7 }, { handCount: 7 }, { handCount: 7 }],
  });
  assert.ok(
    belief.deputyProbs[2] > belief.deputyProbs[3] * 2.5,
    `Expected face-into-void leader seat 2 (${belief.deputyProbs[2].toFixed(3)}) >> low-bleed leader seat 3 (${belief.deputyProbs[3].toFixed(3)})`,
  );
});

test('Master-Card Promotion cashes promoted ♦K when ♦A is already played', () => {
  const contract: Contract = {
    nap: 0,
    deputy: 2,
    solo: false,
    suit: 'NT',
    num: 14,
    call: cardById('♠A'),
    revealedCall: true,
  };
  // NT contract, ♦A already seen -> ♦K is now the master card of ♦!
  const hand = cards(['♦K', '♣6', '♥5', '♠4']);
  const seen = new Set<string>(['♦A', '♦2', '♦3', '♦4', '♦5']);
  const chosen = grandmasterChooseCard(
    0, hand, hand, [], 3, contract, [5, 1, 0, 0, 0], 0,
    [{}, {}, {}, {}, {}], null, seen,
  );
  assert.equal(chosen.id, '♦K', `Expected Napoleon NT leader to cash promoted master ♦K, got ${chosen.id}`);
});

test('verifyBidWithGrandmasterRollout separates monster hands from weak hands accurately', () => {
  const monsterHand = cards(['♠J', '♣J', '♠A', '♠K', '♠Q', '♠10', '♠8', '♦A', '♥A', '♣A']);
  const openKitty = cards(['♠9', '♥3']);
  const weakHand = cards(['♠4', '♠3', '♥8', '♥6', '♥3', '♦7', '♦5', '♣9', '♣6', '♣4']);

  const monsterRes = verifyBidWithGrandmasterRollout(monsterHand, openKitty, '♠', 60);
  const weakRes = verifyBidWithGrandmasterRollout(weakHand, openKitty, '♠', 60);

  assert.ok(monsterRes.samples >= 8, `Expected >= 8 rollout samples, got ${monsterRes.samples}`);
  assert.ok(monsterRes.meanNapPts >= 15.0, `Expected monster hand meanNapPts >= 15, got ${monsterRes.meanNapPts.toFixed(2)}`);
  assert.ok(monsterRes.rateSafeCeiling >= 15, `Expected monster hand rateSafeCeiling >= 15, got ${monsterRes.rateSafeCeiling}`);
  assert.ok(weakRes.meanNapPts < 11.5, `Expected weak hand meanNapPts < 11.5, got ${weakRes.meanNapPts.toFixed(2)}`);
  assert.ok(weakRes.rateSafeCeiling <= 13, `Expected weak hand rateSafeCeiling <= 13, got ${weakRes.rateSafeCeiling}`);
});

test('Head-to-Head Benchmark: Grandmaster policy dominates naive baseline on both Napoleon and Alliance sides', () => {
  // Deterministic 20-deal paired benchmark comparing Grandmaster vs naive legal-play baseline
  const fullDeck: Card[] = [];
  for (const s of ['♣', '♦', '♥', '♠'] as const) {
    for (const r of ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A'] as const) {
      fullDeck.push(cardById(`${s}${r}`));
    }
  }
  let dealSeed = 20261123;
  const dealRng = () => { dealSeed = (dealSeed * 1664525 + 1013904223) >>> 0; return dealSeed / 4294967296; };

  function simulateDeal(handsInit: Card[][], kitty: Card[], gmSide: 'NAP' | 'ALLY' | 'NONE', dealIdx: number): boolean {
    let playSeed = (dealIdx + 1) * 9973 + (gmSide === 'ALLY' ? 31 : 17);
    const playRng = () => { playSeed = (playSeed * 1664525 + 1013904223) >>> 0; return playSeed / 4294967296; };
    const naiveChoose = (legal: Card[]): Card => legal[Math.floor(playRng() * legal.length)];

    const hands = handsInit.map(h => h.slice());
    // Seat 0 is Napoleon with trump = its longest suit, calling ♠A (or ♠J if Nap holds ♠A)
    const suitCounts: Record<string, number> = { '♠': 0, '♥': 0, '♦': 0, '♣': 0 };
    for (const c of hands[0]) suitCounts[c.suit]++;
    const trump = (['♠', '♥', '♦', '♣'] as const).slice().sort((a, b) => suitCounts[b] - suitCounts[a])[0];
    const callId = !hands[0].some(c => c.id === '♠A') && !kitty.some(c => c.id === '♠A') ? '♠A'
      : !hands[0].some(c => c.id === `${trump}J`) && !kitty.some(c => c.id === `${trump}J`) ? `${trump}J` : '♥A';
    let dep = -1;
    for (let s = 1; s < 5; s++) if (hands[s].some(c => c.id === callId)) { dep = s; break; }
    const contract: Contract = {
      nap: 0,
      deputy: dep,
      solo: dep < 0,
      suit: trump,
      num: 13,
      call: cardById(callId),
      revealedCall: false,
    };
    const allianceKittyPoints = kitty.filter(c => ['10', 'J', 'Q', 'K', 'A'].includes(c.rank)).length;
    const points = [0, 0, 0, 0, 0];
    const voids: Array<Record<string, boolean>> = [{}, {}, {}, {}, {}];
    const seen = new Set<string>(kitty.map(c => c.id));
    const priorLed = new Set<Suit>();
    let active = 0;

    for (let trickNo = 0; trickNo < 10; trickNo++) {
      const trick: TrickEntry[] = [];
      for (let step = 0; step < 5; step++) {
        const hand = hands[active];
        const legal = legalCardsFor(hand, trick, trickNo);
        const onNap = active === 0 || (!contract.solo && active === dep);
        const useGM = gmSide === 'NAP' ? onNap : gmSide === 'ALLY' ? !onNap : false;
        const chosen = useGM
          ? grandmasterChooseCard(active, hand, legal, trick, trickNo, contract, points, allianceKittyPoints, voids, null, seen, undefined, false, undefined, { priorLedSuits: priorLed })
          : naiveChoose(legal);
        seen.add(chosen.id);
        hands[active] = hand.filter(c => c.id !== chosen.id);
        if (trick.length > 0 && chosen.suit !== trick[0].card.suit) voids[active][trick[0].card.suit] = true;
        if (!contract.revealedCall && chosen.id === callId) contract.revealedCall = true;
        trick.push({ seat: active, card: chosen });
        active = (active + 1) % 5;
      }
      if (trick[0]?.card?.suit) priorLed.add(trick[0].card.suit);
      const win = winningEntryFast(contract, trickNo, trick, false)!;
      const pts = trick.filter(t => ['10', 'J', 'Q', 'K', 'A'].includes(t.card.rank)).length;
      points[win.seat] += pts;
      active = win.seat;
    }

    const napPts = points[0] + (contract.solo || dep < 0 ? 0 : points[dep]);
    const napWon = napPts >= 13 && napPts < 20;
    return gmSide === 'ALLY' ? !napWon : napWon;
  }

  let gmNapWins = 0;
  let baseNapWins = 0;
  let gmAllyWins = 0;
  const totalDeals = 40;
  for (let d = 0; d < totalDeals; d++) {
    const deck = fullDeck.slice();
    for (let i = deck.length - 1; i > 0; i--) {
      const j = Math.floor(dealRng() * (i + 1));
      const tmp = deck[i]; deck[i] = deck[j]; deck[j] = tmp;
    }
    const hands = [deck.slice(0, 10), deck.slice(10, 20), deck.slice(20, 30), deck.slice(30, 40), deck.slice(40, 50)];
    const kitty = deck.slice(50, 52);
    if (simulateDeal(hands, kitty, 'NAP', d)) gmNapWins++;
    if (simulateDeal(hands, kitty, 'NONE', d)) baseNapWins++;
    if (simulateDeal(hands, kitty, 'ALLY', d)) gmAllyWins++;
  }

  // On identical deals, Grandmaster as Napoleon should win far more often than baseline Napoleon, and GM Alliance should crush baseline Nap!
  assert.ok(gmNapWins >= 18 && gmNapWins >= baseNapWins + 6, `Expected GM Napoleon >= 18/${totalDeals} and >= base+6 (base=${baseNapWins}), got ${gmNapWins}`);
  assert.ok(gmAllyWins >= 30, `Expected GM Alliance >= 30/${totalDeals} wins vs naive Napoleon, got ${gmAllyWins}`);
});

test('Parallel 4-Shard Worker Search merges midgame CRN and endgame αβ shards cleanly', () => {
  // 1) Midgame CRN 4-shard merge
  const midContract: Contract = {
    nap: 0,
    deputy: -1,
    solo: false,
    suit: '♠',
    num: 14,
    call: cardById('♥A'),
    revealedCall: false,
  };
  const midHand = cards(['♠J', '♣J', '♠A', '♠K', '♠7', '♥4', '♦A', '♦5', '♣8', '♣3']);
  const midShards = [0, 1, 2, 3].map((_workerIndex) =>
    evaluatePlayShard({
      seat: 0,
      hand: midHand,
      legal: midHand,
      trick: [],
      trickNo: 0,
      contract: midContract,
      playedCards: [],
      discardedKitty: [],
      voids: [{}, {}, {}, {}, {}],
      bidHistory: [{ seat: 0, num: 14, suit: '♠' }],
      points: [0, 0, 0, 0, 0],
      allianceKittyPoints: 0,
      players: [{ handCount: 10 }, { handCount: 10 }, { handCount: 10 }, { handCount: 10 }, { handCount: 10 }],
      params: { ...defaultStrategy(), maxThinkTimeMs: 70 },
      _workerIndex,
    }),
  );
  assert.ok(midShards.every(s => s.mode === 'crn' && (s.iterations ?? 0) > 0), 'All 4 midgame shards should run CRN');
  const totalMidIters = midShards.reduce((sum, s) => sum + (s.iterations || 0), 0);
  const singleMidIters = midShards[0].iterations || 0;
  assert.ok(totalMidIters >= singleMidIters * 3, `Expected 4-shard total iterations (${totalMidIters}) >= 3x single (${singleMidIters})`);
  const midChosen = mergePlayShardResults(midShards, midHand);
  assert.ok(midChosen && midHand.some(c => c.id === midChosen.id), 'Merged midgame card must be legal');

  // 2) Endgame 4-shard merge (trick 6, 20 cards remaining)
  const endContract: Contract = {
    nap: 0,
    deputy: 2,
    solo: false,
    suit: '♠',
    num: 15,
    call: cardById('♠K'),
    revealedCall: true,
  };
  const endHand = cards(['♠J', '♠A', '♥3', '♦4']);
  const endOthers = cards([
    '♠10', '♠Q', '♥K', '♥9',
    '♦A', '♦K', '♣10', '♣8',
    '♥8', '♥7', '♦9', '♦8',
    '♣9', '♣7', '♣6', '♦7',
  ]);
  const endLive = new Set([...endHand, ...endOthers].map(c => c.id));
  const endPlayed: Card[] = [];
  for (const s of ['♣', '♦', '♥', '♠'] as const) {
    for (const r of ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A'] as const) {
      const id = `${s}${r}`;
      if (!endLive.has(id)) endPlayed.push(cardById(id));
    }
  }
  const endShards = [0, 1, 2, 3].map((_workerIndex) =>
    evaluatePlayShard({
      seat: 0,
      hand: endHand,
      legal: endHand,
      trick: [],
      trickNo: 6,
      contract: endContract,
      playedCards: endPlayed,
      discardedKitty: [],
      voids: [{}, {}, {}, {}, {}],
      bidHistory: [{ seat: 0, num: 15, suit: '♠' }],
      points: [14, 0, 0, 0, 0],
      allianceKittyPoints: 0,
      players: [{ handCount: 4 }, { handCount: 4 }, { handCount: 4 }, { handCount: 4 }, { handCount: 4 }],
      params: { ...defaultStrategy(), maxThinkTimeMs: 120 },
      _workerIndex,
    }),
  );
  assert.ok(endShards.every(s => s.mode === 'endgame' && (s.solvedWorlds ?? 0) >= 2), 'All 4 endgame shards must solve worlds');
  const endChosen = mergePlayShardResults(endShards, endHand);
  assert.ok(
    endChosen && ['♥3', '♦4'].includes(endChosen.id),
    `Expected 4-shard merged endgame solver to duck ♥3 or ♦4 to avoid 20pt bust, got ${endChosen?.id}`,
  );
});

test('Trick-4 Mid-Trick Bridge activates exact αβ endgame solver at 28 remaining cards', () => {
  const contract: Contract = {
    nap: 0,
    deputy: 2,
    solo: false,
    suit: '♠',
    num: 15,
    call: cardById('♠K'),
    revealedCall: true,
  };
  const myHand = cards(['♠J', '♠A', '♥A', '♥3', '♦4', '♣5']);
  const trick: TrickEntry[] = [
    { seat: 3, card: cardById('♥10') },
    { seat: 4, card: cardById('♥K') },
  ];
  const remainingOthers = cards([
    '♠10', '♠Q', '♠9', '♥9', '♥6', '♦3',
    '♦A', '♦K', '♣10', '♣8', '♦5', '♣2',
    '♥8', '♥7', '♦9', '♦8', '♣4',
    '♣9', '♣7', '♣6', '♦7', '♠4',
  ]);
  const liveSet = new Set([...myHand, ...trick.map(t => t.card), ...remainingOthers].map(c => c.id));
  const playedCards: Card[] = [];
  for (const s of ['♣', '♦', '♥', '♠'] as const) {
    for (const r of ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A'] as const) {
      const id = `${s}${r}`;
      if (!liveSet.has(id)) playedCards.push(cardById(id));
    }
  }
  assert.equal(playedCards.length, 22);

  let seed = 777123;
  const rng = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  const legal = legalCardsFor(myHand, trick, 4);
  assert.ok(legal.length >= 2, 'Test hand should have >= 2 legal moves to exercise solver');
  const solved = solveEndgamePIMC({
    seat: 0,
    hand: myHand,
    legal,
    trick,
    trickNo: 4,
    contract,
    playedCards,
    discardedKitty: [],
    voids: [{}, {}, {}, {}, {}],
    bidHistory: [{ seat: 0, num: 15, suit: '♠' }],
    points: [9, 2, 0, 1, 0],
    allianceKittyPoints: 0,
    players: [{ handCount: 6 }, { handCount: 6 }, { handCount: 6 }, { handCount: 5 }, { handCount: 5 }],
    params: { ...defaultStrategy(), maxThinkTimeMs: 350 },
  }, legal, rng, 350);

  assert.ok(solved, 'Trick-4 mid-trick bridge (28 remaining cards, trickLen=2) must activate solveEndgamePIMC');
  assert.ok(solved!.solvedWorlds >= 2, `Expected >= 2 solved Trick-4 bridge worlds, got ${solved!.solvedWorlds}`);
});

test('Trump-Depletion Negative Inference lowers trump likelihood when Alliance declines to ruff 3pt trick', () => {
  // Nap (seat 0, trump ♠, deputy seat 4 revealed) leads ♦A, ♦K, ♦10 (3pt trick!).
  // Seat 2 (Alliance) is VOID in ♦ and discards ♣4 (off-suit non-trump) instead of ruffing with ♠!
  const playedCards: any[] = [
    { ...cardById('♦A'), seat: 0 },
    { ...cardById('♦K'), seat: 1 },
    { ...cardById('♣4'), seat: 2 }, // Void in ♦, declined to ruff 2+pt Nap trick!
    { ...cardById('♦10'), seat: 3 },
    { ...cardById('♦5'), seat: 4 },
  ];
  const contract: Contract = {
    nap: 0,
    deputy: 4,
    solo: false,
    suit: '♠',
    num: 14,
    call: cardById('♠J'),
    revealedCall: true,
  };
  const belief = buildBeliefModel({
    seat: 1,
    hand: cards(['♥3', '♥4', '♥5', '♣6', '♣7', '♣8', '♦3', '♦4', '♦6']),
    playedCards,
    discardedKitty: [],
    trick: [],
    trickNo: 1,
    contract,
    voids: [{}, {}, { '♦': true }, {}, {}],
    bidHistory: [{ seat: 0, num: 14, suit: '♠' }],
    players: [{ handCount: 9 }, { handCount: 9 }, { handCount: 9 }, { handCount: 9 }, { handCount: 9 }],
  });

  assert.ok(
    belief.suitWeights[2]['♠'] < 0.65,
    `Expected seat 2 trump suitWeight to drop below 0.65 after declining to ruff, got ${belief.suitWeights[2]['♠']}`,
  );
  assert.ok(
    belief.cardSeatBias['♠7'] && belief.cardSeatBias['♠7'][2] < 0.5,
    `Expected seat 2 unseen trump ♠7 bias to drop below 0.5, got ${belief.cardSeatBias['♠7']?.[2]}`,
  );
});

test('Smart Void-Creation prefers discarding singleton non-face side card when holding trumps', () => {
  const contract: Contract = {
    nap: 0,
    deputy: 4,
    solo: false,
    suit: '♠',
    num: 14,
    call: cardById('♠J'),
    revealedCall: true,
  };
  // Trick 2: Nap (seat 0) wins with unbeatable ♠A (Mighty) on ♣ lead; seat 1 (Alliance) is void in ♣.
  // Hand has trumps (♠6, ♠8), singleton ♦4 (creates clean ♦ ruffing void!), and doubleton/tripleton ♥3, ♥5, ♥7.
  const trick: TrickEntry[] = [
    { seat: 3, card: cardById('♣6') },
    { seat: 4, card: cardById('♣7') },
    { seat: 0, card: cardById('♠A') },
  ];
  const hand = cards(['♠6', '♠8', '♦4', '♥3', '♥5', '♥7']);
  const chosen = grandmasterChooseCard(
    1,
    hand,
    hand,
    trick,
    2,
    contract,
    [2, 1, 0, 0, 0],
    0,
    [{}, { '♣': true }, {}, {}, {}],
    null,
    new Set(['♣6', '♣7', '♠A']),
  );
  assert.equal(chosen.id, '♦4', `Expected off-suit discard to shed singleton ♦4 to open ruffing void, got ${chosen.id}`);
});

test('Same-2 Ace Protection: NEVER leads side-suit Ace or trump Ace on 1st round of that suit when 2 is unseen', () => {
  // 1) Side-suit ♦A on trickNo = 1 (1st round of ♦, ♦2 unseen, no voids)
  const colorContract: Contract = {
    nap: 0,
    deputy: 2,
    solo: false,
    suit: '♥',
    num: 14,
    call: cardById('♠A'),
    revealedCall: true,
  };
  const sideAceHand = cards(['♦A', '♦4', '♣7', '♣5', '♥6', '♥5', '♠8', '♠4', '♥9']);
  const vSide = isAceVulnerableToSameTwo(cardById('♦A'), 0, sideAceHand, [], 1, [{}, {}, {}, {}, {}], new Set(['♣A', '♣3', '♣4', '♣6', '♣8']));
  assert.equal(vSide.vulnerable, true, '♦A on trick 1 with ♦2 unseen must be marked vulnerable');
  assert.equal(vSide.firstRound, true, '♦A on untouched ♦ suit must be marked firstRound');

  const leadChoice = chooseCardWithMCTS({
    seat: 0,
    hand: sideAceHand,
    legal: sideAceHand,
    trick: [],
    trickNo: 1,
    contract: colorContract,
    playedCards: cards(['♣A', '♣3', '♣4', '♣6', '♣8']),
    discardedKitty: [],
    voids: [{}, {}, {}, {}, {}],
    bidHistory: [{ seat: 0, num: 14, suit: '♥' }],
    points: [1, 0, 0, 0, 0],
    allianceKittyPoints: 0,
    players: [{ handCount: 9 }, { handCount: 9 }, { handCount: 9 }, { handCount: 9 }, { handCount: 9 }],
    params: { ...defaultStrategy(), maxThinkTimeMs: 120 },
  });
  assert.notEqual(leadChoice?.id, '♦A', `COM must NEVER lead ♦A on 1st round of ♦ into unseen ♦2 (got ${leadChoice?.id})`);

  // 2) Trump ♥A on trickNo = 1 (1st round of trump ♥, ♥2 unseen -> Trump 2 beats Trump A 6000 > 5012!)
  const trumpAceHand = cards(['♥A', '♥8', '♥6', '♥4', '♦7', '♦5', '♣9', '♣4', '♠6']);
  const vTrump = isAceVulnerableToSameTwo(cardById('♥A'), 0, trumpAceHand, [], 1, [{}, {}, {}, {}, {}], new Set(['♣A', '♣3', '♣5', '♣6', '♣8']));
  assert.equal(vTrump.vulnerable, true, 'Trump ♥A on trick 1 with ♥2 unseen must be marked vulnerable');
  assert.equal(vTrump.firstRound, true);

  const trumpLeadChoice = chooseCardWithMCTS({
    seat: 0,
    hand: trumpAceHand,
    legal: trumpAceHand,
    trick: [],
    trickNo: 1,
    contract: colorContract,
    playedCards: cards(['♣A', '♣3', '♣5', '♣6', '♣8']),
    discardedKitty: [],
    voids: [{}, {}, {}, {}, {}],
    bidHistory: [{ seat: 0, num: 14, suit: '♥' }],
    points: [1, 0, 0, 0, 0],
    allianceKittyPoints: 0,
    players: [{ handCount: 9 }, { handCount: 9 }, { handCount: 9 }, { handCount: 9 }, { handCount: 9 }],
    params: { ...defaultStrategy(), maxThinkTimeMs: 120 },
  });
  assert.notEqual(trumpLeadChoice?.id, '♥A', `COM must NEVER lead trump ♥A on 1st round of ♥ into unseen ♥2 (got ${trumpLeadChoice?.id})`);

  // 3) Alliance NT lead holding ♦A + ♦4 on trickNo = 2 (♦ untouched, ♦2 unseen)
  const ntContract: Contract = { ...colorContract, suit: 'NT' };
  const allyHand = cards(['♦A', '♦4', '♣7', '♣5', '♥8', '♥4', '♠7', '♠5']);
  const allyLead = chooseCardWithMCTS({
    seat: 1,
    hand: allyHand,
    legal: allyHand,
    trick: [],
    trickNo: 2,
    contract: ntContract,
    playedCards: cards(['♣A', '♣K', '♣Q', '♣J', '♣10', '♠K', '♠Q', '♠J', '♠10', '♠9']),
    discardedKitty: [],
    voids: [{}, {}, {}, {}, {}],
    bidHistory: [{ seat: 0, num: 14, suit: 'NT' }],
    points: [4, 2, 0, 0, 0],
    allianceKittyPoints: 0,
    players: [{ handCount: 8 }, { handCount: 8 }, { handCount: 8 }, { handCount: 8 }, { handCount: 8 }],
    params: { ...defaultStrategy(), maxThinkTimeMs: 120 },
  });
  assert.notEqual(allyLead?.id, '♦A', `Alliance in NT must NEVER lead ♦A on 1st round of ♦ into unseen ♦2 (got ${allyLead?.id})`);
});

test('Same-2 Ace Protection on Follow: ducks in 2nd seat into unseen 2, hunts exposed Ace with 2, and takes cleanly in 5th seat', () => {
  const contract: Contract = {
    nap: 0,
    deputy: 4,
    solo: false,
    suit: '♠',
    num: 14,
    call: cardById('♠J'),
    revealedCall: true,
  };
  const priorPlayed = cards(['♣A', '♣3', '♣4', '♣5', '♣6']);

  // 1) 2nd seat (Alliance seat 1) facing Nap's ♦K on 1st round of ♦ (♦2 unseen behind!) -> MUST duck ♦5, NOT slam ♦A!
  const followHand = cards(['♦A', '♦5', '♥7', '♥4', '♣8', '♣9', '♠6', '♠4', '♥8']);
  const trick2nd: TrickEntry[] = [{ seat: 0, card: cardById('♦K') }];
  const follow2nd = chooseCardWithMCTS({
    seat: 1,
    hand: followHand,
    legal: legalCardsFor(followHand, trick2nd, 1),
    trick: trick2nd,
    trickNo: 1,
    contract,
    playedCards: priorPlayed,
    discardedKitty: [],
    voids: [{}, {}, {}, {}, {}],
    bidHistory: [{ seat: 0, num: 14, suit: '♠' }],
    points: [1, 0, 0, 0, 0],
    allianceKittyPoints: 0,
    players: [{ handCount: 8 }, { handCount: 9 }, { handCount: 9 }, { handCount: 9 }, { handCount: 9 }],
    params: { ...defaultStrategy(), maxThinkTimeMs: 120 },
  });
  assert.equal(follow2nd?.id, '♦5', `2nd seat must duck ♦5 instead of throwing ♦A into unseen ♦2 behind, got ${follow2nd?.id}`);

  // 2) Defender in 2nd seat holding ♦2 + ♦6 when Nap recklessly leads ♦A on trick 1 -> MUST hunt ♦A with ♦2!
  const hunterHand = cards(['♦2', '♦6', '♥7', '♥4', '♣8', '♣9', '♠6', '♠4', '♥8']);
  const trickAceLed: TrickEntry[] = [{ seat: 0, card: cardById('♦A') }];
  const hunterChoice = grandmasterChooseCard(
    1,
    hunterHand,
    legalCardsFor(hunterHand, trickAceLed, 1),
    trickAceLed,
    1,
    contract,
    [1, 0, 0, 0, 0],
    0,
    [{}, {}, {}, {}, {}],
    null,
    new Set([...priorPlayed.map(c => c.id), '♦A']),
  );
  assert.equal(hunterChoice.id, '♦2', `2nd-seat defender must actively hunt enemy ♦A with ♦2 on 1st round, got ${hunterChoice.id}`);

  // 3) Safe exceptions: 5th seat (no ♦2 in trick) & trickNo=0 & ♦2 already seen & ♠A (Mighty) are all NOT vulnerable!
  const trick5th: TrickEntry[] = [
    { seat: 0, card: cardById('♦K') },
    { seat: 2, card: cardById('♦6') },
    { seat: 3, card: cardById('♦7') },
    { seat: 4, card: cardById('♦8') },
  ];
  assert.equal(isAceVulnerableToSameTwo(cardById('♦A'), 1, followHand, trick5th, 1, [{}, {}, {}, {}, {}], new Set(priorPlayed.map(c => c.id))).vulnerable, false, '5th seat without ♦2 in trick is 100% safe');
  assert.equal(isAceVulnerableToSameTwo(cardById('♦A'), 0, followHand, [], 0, [{}, {}, {}, {}, {}], new Set()).vulnerable, false, 'trickNo=0 disables Same-2 so ♦A is safe');
  assert.equal(isAceVulnerableToSameTwo(cardById('♦A'), 0, followHand, [], 1, [{}, {}, {}, {}, {}], new Set(['♦2'])).vulnerable, false, '♦A is safe once ♦2 is played');
  assert.equal(isAceVulnerableToSameTwo(cardById('♠A'), 0, cards(['♠A', '♠4']), [], 1, [{}, {}, {}, {}, {}], new Set()).vulnerable, false, '♠A (Mighty) beats Same-2 and is never vulnerable');

  const take5th = chooseCardWithMCTS({
    seat: 1,
    hand: followHand,
    legal: legalCardsFor(followHand, trick5th, 1),
    trick: trick5th,
    trickNo: 1,
    contract,
    playedCards: priorPlayed,
    discardedKitty: [],
    voids: [{}, {}, {}, {}, {}],
    bidHistory: [{ seat: 0, num: 14, suit: '♠' }],
    points: [1, 0, 0, 0, 0],
    allianceKittyPoints: 0,
    players: [{ handCount: 8 }, { handCount: 9 }, { handCount: 8 }, { handCount: 8 }, { handCount: 8 }],
    params: { ...defaultStrategy(), maxThinkTimeMs: 120 },
  });
  assert.equal(take5th?.id, '♦A', `5th seat when ♦2 was not played MUST safely capture ♦K with ♦A, got ${take5th?.id}`);
});

test('Color Alliance Lead: NEVER leads trumps while enemy trumps remain; attacks Napoleon void & weak opposite-color suits', () => {
  // Contract: Nap = seat 0, Trump = ♠ (sameColor = ♣; opposite-color weak suits = ♥, ♦), Deputy = seat 2 (revealed)
  const contract: Contract = {
    nap: 0,
    deputy: 2,
    solo: false,
    suit: '♠',
    num: 14,
    call: cardById('♠A'),
    revealedCall: true,
  };
  const priorPlayed = cards(['♦A', '♦3', '♦6', '♦7', '♦8']);

  // 1) Alliance (seat 4, immediately before Nap seat 0!) wins lead on Trick 1; Nap (seat 0) is KNOWN VOID in ♦!
  //    Hand holds trumps (♠5, ♠9), ♦4 (low into Nap's void!), ♦K (face into Nap's void!), ♣6 (sameColor), ♥7.
  //    - Tactical policy (`grandmasterChooseCard`) forces Nap in 2nd seat to ruff blind by leading low ♦4!
  //    - Full CRN search (`chooseCardWithMCTS`) NEVER leads trump (♠5/♠9) and NEVER donates face ♦K into Nap's void!
  const voidAttackHand = cards(['♠5', '♠9', '♦4', '♦K', '♣6', '♣8', '♥7', '♥10', '♦9']);
  const tacticalVoidLead = grandmasterChooseCard(
    4,
    voidAttackHand,
    voidAttackHand,
    [],
    1,
    contract,
    [0, 0, 0, 0, 1],
    0,
    [{ '♦': true }, {}, {}, {}, {}],
    null,
    new Set(priorPlayed.map(c => c.id)),
  );
  assert.ok(
    tacticalVoidLead.suit === '♦' && ['4', '9'].includes(tacticalVoidLead.rank),
    `Tactical Alliance lead from right before Nap must force-bleed Nap's ♦ void with low ♦ (got ${tacticalVoidLead.id})`,
  );

  const voidLead = chooseCardWithMCTS({
    seat: 4,
    hand: voidAttackHand,
    legal: voidAttackHand,
    trick: [],
    trickNo: 1,
    contract,
    playedCards: priorPlayed,
    discardedKitty: [],
    voids: [{ '♦': true }, {}, {}, {}, {}],
    bidHistory: [{ seat: 0, num: 14, suit: '♠' }],
    points: [0, 0, 0, 0, 1],
    allianceKittyPoints: 0,
    players: [{ handCount: 9 }, { handCount: 9 }, { handCount: 9 }, { handCount: 9 }, { handCount: 9 }],
    params: { ...defaultStrategy(), maxThinkTimeMs: 120 },
  });
  assert.ok(
    voidLead && voidLead.suit !== '♠' && voidLead.id !== '♣J',
    `Alliance must NEVER lead trump in Color contract when safe non-trump leads exist (got ${voidLead?.id})`,
  );
  assert.notEqual(
    voidLead?.id,
    '♦K',
    `Alliance must NEVER donate face ♦K into Napoleon's known ♦ void (got ${voidLead?.id})`,
  );

  // 2) Alliance (seat 1) wins lead on Trick 1 with NO known voids yet, holding trumps (♠4, ♠7),
  //    sameColor (♣5, ♣8), and opposite-color weak-suit cards (♥4, ♥6, ♦5) + face cards (♥K, ♦Q).
  //    MUST NEVER lead trumps (♠4/♠7); should attack opposite-color side suit (♥ or ♦) with a low card!
  const weakSuitHand = cards(['♠4', '♠7', '♣5', '♣8', '♥4', '♥6', '♥K', '♦5', '♦Q']);
  const tacticalWeakLead = grandmasterChooseCard(
    1,
    weakSuitHand,
    weakSuitHand,
    [],
    1,
    contract,
    [0, 1, 0, 0, 0],
    0,
    [{}, {}, {}, {}, {}],
    null,
    new Set(priorPlayed.map(c => c.id)),
  );
  assert.ok(
    (tacticalWeakLead.suit === '♥' || tacticalWeakLead.suit === '♦') && !['10', 'J', 'Q', 'K', 'A'].includes(tacticalWeakLead.rank),
    `Tactical Alliance lead must attack Napoleon's opposite-color side suit (♥/♦) with a low non-face card (got ${tacticalWeakLead.id})`,
  );
  const weakLead = chooseCardWithMCTS({
    seat: 1,
    hand: weakSuitHand,
    legal: weakSuitHand,
    trick: [],
    trickNo: 1,
    contract,
    playedCards: priorPlayed,
    discardedKitty: [],
    voids: [{}, {}, {}, {}, {}],
    bidHistory: [{ seat: 0, num: 14, suit: '♠' }],
    points: [0, 1, 0, 0, 0],
    allianceKittyPoints: 0,
    players: [{ handCount: 9 }, { handCount: 9 }, { handCount: 9 }, { handCount: 9 }, { handCount: 9 }],
    params: { ...defaultStrategy(), maxThinkTimeMs: 120 },
  });
  assert.ok(
    weakLead && weakLead.suit !== '♠' && weakLead.id !== '♣J',
    `Alliance must NEVER lead trump in Color contract when safe non-trump leads exist (got ${weakLead?.id})`,
  );
  assert.ok(
    weakLead && !['10', 'J', 'Q', 'K', 'A'].includes(weakLead.rank),
    `Alliance should lead a low non-face side card rather than donating unsupported K/Q (got ${weakLead?.id})`,
  );
});

test('Color Napoleon Opening Plan: Phase-1 hunts Alliance trumps first, then Phase-2 cashes side masters once trumps are gone', () => {
  const contract: Contract = {
    nap: 0,
    deputy: 2,
    solo: false,
    suit: '♥',
    num: 15,
    call: cardById('♠A'),
    revealedCall: false,
  };

  // 1) Trick 0 (Same-2 OFF): Nap holds 5 trumps (♥J, ♥A, ♥K, ♥9, ♥6) + Same-2-safe ♦A+♦2 + side cards.
  //    Phase-1 strategic plan MUST lead a trump (♥A or ♥J) on Trick 0 to hunt Alliance's trumps immediately!
  const trick0Hand = cards(['♥J', '♥A', '♥K', '♥9', '♥6', '♦A', '♦2', '♦4', '♣K', '♣5']);
  const trick0Lead = chooseCardWithMCTS({
    seat: 0,
    hand: trick0Hand,
    legal: trick0Hand,
    trick: [],
    trickNo: 0,
    contract,
    playedCards: [],
    discardedKitty: [],
    voids: [{}, {}, {}, {}, {}],
    bidHistory: [{ seat: 0, num: 15, suit: '♥' }],
    points: [0, 0, 0, 0, 0],
    allianceKittyPoints: 0,
    players: [{ handCount: 10 }, { handCount: 10 }, { handCount: 10 }, { handCount: 10 }, { handCount: 10 }],
    params: { ...defaultStrategy(), maxThinkTimeMs: 120 },
  });
  assert.ok(
    trick0Lead && (trick0Lead.suit === '♥' || trick0Lead.id === '♦J'),
    `Color Napoleon with 5 trumps must start Phase-1 Trump Extraction on Trick 0 (got ${trick0Lead?.id})`,
  );

  // 2) Trick 1 (Same-2 ON, ♥2 still unseen, Deputy already revealed): Nap holds 4 trumps (♥A, ♥K, ♥8, ♥5) + side ♦A (unseen ♦2) + low cards.
  //    MUST continue hunting Alliance's trumps with a NON-ACE trump (♥K/♥8/♥5) — both hunting trumps AND flushing ♥2!
  const revealedHeartContract: Contract = { ...contract, revealedCall: true };
  const trick1Hand = cards(['♥A', '♥K', '♥8', '♥5', '♦A', '♦4', '♣7', '♣5', '♠6']);
  const tacticalTrick1Lead = grandmasterChooseCard(
    0,
    trick1Hand,
    trick1Hand,
    [],
    1,
    revealedHeartContract,
    [1, 0, 0, 0, 0],
    0,
    [{}, {}, {}, {}, {}],
    null,
    new Set(['♣A', '♣3', '♣4', '♣6', '♣8']),
  );
  assert.ok(
    tacticalTrick1Lead.suit === '♥' && tacticalTrick1Lead.rank !== 'A',
    `Tactical Color Napoleon on Trick 1 with unseen ♥2 must hunt trumps with non-Ace trump (got ${tacticalTrick1Lead.id})`,
  );
  const trick1Lead = chooseCardWithMCTS({
    seat: 0,
    hand: trick1Hand,
    legal: trick1Hand,
    trick: [],
    trickNo: 1,
    contract: revealedHeartContract,
    playedCards: cards(['♣A', '♣3', '♣4', '♣6', '♣8']),
    discardedKitty: [],
    voids: [{}, {}, {}, {}, {}],
    bidHistory: [{ seat: 0, num: 15, suit: '♥' }],
    points: [1, 0, 0, 0, 0],
    allianceKittyPoints: 0,
    players: [{ handCount: 9 }, { handCount: 9 }, { handCount: 9 }, { handCount: 9 }, { handCount: 9 }],
    params: { ...defaultStrategy(), maxThinkTimeMs: 120 },
  });
  assert.ok(
    trick1Lead && trick1Lead.id !== '♥A' && trick1Lead.id !== '♦A',
    `Color Napoleon on Trick 1 with unseen 2s must never suicide-lead ♥A or ♦A (got ${trick1Lead?.id})`,
  );

  // 3) Phase-2 Transition (unseenTrumps === 0, ♦2 already played): all other 12 hearts are played!
  //    Now Napoleon holds [♥8, ♦A, ♦K, ♣4, ♠5] -> MUST cash safe side winner ♦A instead of wasting last trump ♥8!
  const allOtherHearts = cards(['♥2', '♥3', '♥4', '♥5', '♥6', '♥7', '♥9', '♥10', '♥J', '♥Q', '♥K', '♥A']);
  const phase2Played = [...allOtherHearts, ...cards(['♦2', '♣A', '♣K', '♣Q', '♣J', '♣10', '♠K', '♠Q', '♠J', '♠10', '♠9', '♠8', '♠7'])];
  const phase2Hand = cards(['♥8', '♦A', '♦K', '♣4', '♠5']);
  const phase2Lead = grandmasterChooseCard(
    0,
    phase2Hand,
    phase2Hand,
    [],
    5,
    { ...contract, revealedCall: true },
    [9, 2, 0, 1, 0],
    0,
    [{}, {}, {}, {}, {}],
    null,
    new Set(phase2Played.map(c => c.id)),
  );
  assert.equal(
    phase2Lead.id,
    '♦A',
    `Once all enemy trumps are depleted (Phase 2), Napoleon must cash safe side master ♦A (got ${phase2Lead.id})`,
  );
});

test('Mid-Game Ace Retention: NEVER discards or smears live side-suit Aces on Tricks 1..6 and preserves Aces in kitty discard', () => {
  const contract: Contract = {
    nap: 0,
    deputy: 4,
    solo: false,
    suit: '♠',
    num: 14,
    call: cardById('♠J'),
    revealedCall: true,
  };
  const priorPlayed = cards(['♣A', '♣3', '♣4', '♣5', '♣6']);

  // 1) Teammate (Alliance seat 3) is LOCKED winning Trick 2 on ♣ lead with ♠K (ruff).
  //    We are Alliance seat 1 (5th seat, VOID in ♣) holding [♦A, ♦6, ♦8, ♥4, ♥7, ♥9, ♠4, ♠5].
  //    MUST NOT smear live ♦A onto teammate's win just for +1 pt! Must discard a low card and KEEP ♦A!
  const allyLockedTrick: TrickEntry[] = [
    { seat: 2, card: cardById('♣7') },
    { seat: 3, card: cardById('♠K') },
    { seat: 4, card: cardById('♣8') },
    { seat: 0, card: cardById('♣9') },
  ];
  const noLoserFaceHand = cards(['♦A', '♦6', '♦8', '♥4', '♥7', '♥9', '♠4', '♠5']);
  const smearCheck1 = chooseCardWithMCTS({
    seat: 1,
    hand: noLoserFaceHand,
    legal: noLoserFaceHand,
    trick: allyLockedTrick,
    trickNo: 2,
    contract,
    playedCards: priorPlayed,
    discardedKitty: [],
    voids: [{}, { '♣': true }, {}, {}, {}],
    bidHistory: [{ seat: 0, num: 14, suit: '♠' }],
    points: [2, 0, 0, 1, 0],
    allianceKittyPoints: 0,
    players: [{ handCount: 7 }, { handCount: 8 }, { handCount: 7 }, { handCount: 7 }, { handCount: 7 }],
    params: { ...defaultStrategy(), maxThinkTimeMs: 120 },
  });
  assert.notEqual(
    smearCheck1?.id,
    '♦A',
    `COM must NEVER smear live ♦A onto a teammate's Trick-2 win when low cards exist (got ${smearCheck1?.id})`,
  );

  // 2) Same locked teammate win, but hand holds BOTH live ♦A AND non-master loser face ♥10 + low ♥4:
  //    MUST smear ♥10 (NOT ♦A!) to score +1 while retaining ♦A's trick-winning & tempo power!
  const withLoserFaceHand = cards(['♦A', '♦6', '♥10', '♥4', '♥7', '♥9', '♠4', '♠5']);
  const smearCheck2 = grandmasterChooseCard(
    1,
    withLoserFaceHand,
    withLoserFaceHand,
    allyLockedTrick,
    2,
    contract,
    [2, 0, 0, 1, 0],
    0,
    [{}, { '♣': true }, {}, {}, {}],
    null,
    new Set([...priorPlayed.map(c => c.id), '♣7', '♠K', '♣8', '♣9']),
  );
  assert.equal(
    smearCheck2.id,
    '♥10',
    `On locked ally win with [♦A, ♥10, low], COM must smear non-master ♥10 and KEEP ♦A (got ${smearCheck2.id})`,
  );

  // 3) Enemy (Nap seat 0) is winning Trick 2 with unbeatable ♠A (Mighty); seat 1 is void in ♣ holding [♦A, ♥K, ♥4, ♦6, ♠5].
  //    MUST discard low non-face (NOT ♦A and NOT ♥K)!
  const enemyWinTrick: TrickEntry[] = [
    { seat: 2, card: cardById('♣7') },
    { seat: 3, card: cardById('♣8') },
    { seat: 4, card: cardById('♣9') },
    { seat: 0, card: cardById('♠A') },
  ];
  const enemyHand = cards(['♦A', '♥K', '♥4', '♦6', '♦8', '♥7', '♠4', '♠5']);
  const enemyDiscard = chooseCardWithMCTS({
    seat: 1,
    hand: enemyHand,
    legal: enemyHand,
    trick: enemyWinTrick,
    trickNo: 2,
    contract,
    playedCards: priorPlayed,
    discardedKitty: [],
    voids: [{}, { '♣': true }, {}, {}, {}],
    bidHistory: [{ seat: 0, num: 14, suit: '♠' }],
    points: [2, 0, 0, 1, 0],
    allianceKittyPoints: 0,
    players: [{ handCount: 7 }, { handCount: 8 }, { handCount: 7 }, { handCount: 7 }, { handCount: 7 }],
    params: { ...defaultStrategy(), maxThinkTimeMs: 120 },
  });
  assert.notEqual(enemyDiscard?.id, '♦A', `COM must NEVER pitch live ♦A on an enemy-won trick (got ${enemyDiscard?.id})`);
  assert.notEqual(enemyDiscard?.id, '♥K', `COM must NEVER pitch ♥K on an enemy-won trick when low cards exist (got ${enemyDiscard?.id})`);

  // 4) Kitty Discard: Napoleon with 5 trumps + singleton ♦A + low losers in ♣/♥ MUST keep ♦A!
  const kittyHand12 = cards(['♠A', '♠J', '♣J', '♠K', '♠9', '♠6', '♦A', '♥K', '♥4', '♥3', '♣5', '♣4']);
  const discarded = chooseDiscard(kittyHand12, '♠', { num: 15, params: defaultStrategy() });
  assert.equal(
    discarded.some(c => c.id === '♦A'),
    false,
    `Kitty discard must NEVER bury live singleton ♦A when low losers exist (discarded: ${discarded.map(c => c.id).join(', ')})`,
  );
});

test('Color Deputy Lead: returns lead to Napoleon via trumps (or Nap void) and NEVER opens Napoleon weak opposite-color suits', () => {
  // Contract: Nap = seat 0, Trump = ♠ (sameColor = ♣; Nap weak opposite-color suits = ♥, ♦), Deputy = seat 2
  const revealedContract: Contract = {
    nap: 0,
    deputy: 2,
    solo: false,
    suit: '♠',
    num: 14,
    call: cardById('♠A'),
    revealedCall: true,
  };
  const secretContract: Contract = {
    nap: 0,
    deputy: 2,
    solo: false,
    suit: '♠',
    num: 14,
    call: cardById('♠J'),
    revealedCall: false,
  };
  const priorPlayed = cards(['♦A', '♦3', '♦6', '♦7', '♦8']);
  const seenSet = new Set(priorPlayed.map(c => c.id));

  // 1) Revealed Deputy (seat 2) holds small trump (♠5) + sameColor (♣7) + opposite-color weak suits (♥4, ♥6, ♦5, ♦9):
  //    - filterDominatedBlunders MUST strip opposite-color weak leads (♥4, ♥6, ♦5, ♦9) when safe trump return exists.
  //    - Both tactical policy and full CRN search MUST return lead via trump (♠5), NEVER opening ♥/♦ weak suit!
  const depLowTrumpHand = cards(['♠5', '♣7', '♣8', '♥4', '♥6', '♥K', '♦5', '♦9', '♦Q']);
  const filtered = filterDominatedBlunders({
    seat: 2,
    hand: depLowTrumpHand,
    trick: [],
    trickNo: 1,
    contract: revealedContract,
    playedCards: priorPlayed,
    discardedKitty: [],
    voids: [{}, {}, {}, {}, {}],
    points: [0, 0, 1, 0, 0],
    allianceKittyPoints: 0,
  }, depLowTrumpHand);
  assert.equal(
    filtered.some(c => c.suit === '♥' || c.suit === '♦'),
    false,
    `Guard 0c must strip Nap's non-master opposite-color weak suits for Deputy when safe trump exists (got ${filtered.map(c => c.id).join(', ')})`,
  );

  const tacticalRevLead = grandmasterChooseCard(
    2,
    depLowTrumpHand,
    depLowTrumpHand,
    [],
    1,
    revealedContract,
    [0, 0, 1, 0, 0],
    0,
    [{}, {}, {}, {}, {}],
    null,
    seenSet,
  );
  assert.equal(
    tacticalRevLead.suit,
    '♠',
    `Revealed Deputy holding small trump ♠5 MUST return lead via trump (got ${tacticalRevLead.id})`,
  );

  const mctsRevLead = chooseCardWithMCTS({
    seat: 2,
    hand: depLowTrumpHand,
    legal: depLowTrumpHand,
    trick: [],
    trickNo: 1,
    contract: revealedContract,
    playedCards: priorPlayed,
    discardedKitty: [],
    voids: [{}, {}, {}, {}, {}],
    bidHistory: [{ seat: 0, num: 14, suit: '♠' }],
    points: [0, 0, 1, 0, 0],
    allianceKittyPoints: 0,
    players: [{ handCount: 9 }, { handCount: 9 }, { handCount: 9 }, { handCount: 9 }, { handCount: 9 }],
    params: { ...defaultStrategy(), maxThinkTimeMs: 120 },
  });
  assert.equal(
    mctsRevLead?.suit,
    '♠',
    `Full MCTS/CRN Revealed Deputy MUST return lead to Napoleon via trump instead of Nap weak suit (got ${mctsRevLead?.id})`,
  );

  // 2) Secret (Unrevealed) Deputy holding called card (♠J) + small trump (♠6) + weak opposite-color suits (♥4, ♦5):
  //    MUST lead small trump ♠6 to hand tempo to Napoleon without burning called ♠J or opening Nap's weak ♥/♦ suit!
  const secretDepHand = cards(['♠J', '♠6', '♣5', '♣8', '♥4', '♥7', '♥Q', '♦5', '♦9']);
  const tacticalSecretLead = grandmasterChooseCard(
    2,
    secretDepHand,
    secretDepHand,
    [],
    1,
    secretContract,
    [0, 0, 1, 0, 0],
    0,
    [{}, {}, {}, {}, {}],
    null,
    seenSet,
  );
  assert.equal(
    tacticalSecretLead.id,
    '♠6',
    `Unrevealed Deputy holding [♠J(call), ♠6, weak ♥/♦] MUST return lead with ♠6 (got ${tacticalSecretLead.id})`,
  );

  // 3) Deputy holding ONLY a trump face card (♠K) + weak opposite-color suits (♥4, ♦5, ♣7):
  //    MUST still lead trump ♠K to transfer lead to Napoleon instead of opening Nap's weak opposite-color suit!
  const trumpFaceOnlyHand = cards(['♠K', '♣7', '♣9', '♥4', '♥6', '♥10', '♦5', '♦9', '♦Q']);
  const trumpFaceLead = grandmasterChooseCard(
    2,
    trumpFaceOnlyHand,
    trumpFaceOnlyHand,
    [],
    1,
    revealedContract,
    [0, 0, 1, 0, 0],
    0,
    [{}, {}, {}, {}, {}],
    null,
    seenSet,
  );
  assert.equal(
    trumpFaceLead.id,
    '♠K',
    `Deputy holding only trump face ♠K MUST lead ♠K to return lead to Napoleon instead of weak ♥/♦ (got ${trumpFaceLead.id})`,
  );

  // 4) Deputy holding Napoleon's KNOWN VOID suit (♦Q non-master face) + trump (♠6) + weak ♥4:
  //    Feeds ♦Q into Nap's void for a free ruff + point + immediate lead transfer (never weak non-void ♥4)!
  const napVoidHand = cards(['♠6', '♣7', '♥4', '♥6', '♦Q', '♦5', '♦9', '♣8', '♥9']);
  const napVoidLead = grandmasterChooseCard(
    2,
    napVoidHand,
    napVoidHand,
    [],
    1,
    revealedContract,
    [0, 0, 1, 0, 0],
    0,
    [{ '♦': true }, {}, {}, {}, {}],
    null,
    seenSet,
  );
  assert.equal(
    napVoidLead.id,
    '♦Q',
    `Deputy with Nap known void in ♦ should feed ♦Q for free ruff + point + lead transfer (got ${napVoidLead.id})`,
  );

  // 5) Deputy holding ZERO trumps + sameColor low (♣5) + opposite-color weak (♥4, ♦5):
  //    Prefers sameColor ♣5 over opening Napoleon's weak opposite-color ♥/♦ suits!
  const noTrumpHand = cards(['♣5', '♣8', '♥4', '♥6', '♥K', '♦5', '♦9', '♦Q', '♥10']);
  const noTrumpLead = grandmasterChooseCard(
    2,
    noTrumpHand,
    noTrumpHand,
    [],
    1,
    revealedContract,
    [0, 0, 1, 0, 0],
    0,
    [{}, {}, {}, {}, {}],
    null,
    seenSet,
  );
  assert.equal(
    noTrumpLead.suit,
    '♣',
    `Deputy with zero trumps must prefer same-color ♣ over opening Napoleon's opposite-color weak ♥/♦ (got ${noTrumpLead.id})`,
  );
});

test('Alliance Shared Strategy (Zero Meta-Signaling): all-enemies-played lock, EV smear hierarchy, instant clinch, deputy-uncertainty gate, and closeout lead', () => {
  // Contract: Nap = seat 0, Trump = ♠, Deputy = seat 1 (revealed), Alliance = seats 2, 3, 4 (seat 4 = Nap 上家)
  const revealedContract: Contract = {
    nap: 0,
    deputy: 1,
    solo: false,
    suit: '♠',
    num: 14, // Alliance wins at 21 - 14 = 7 pts
    call: cardById('♠A'),
    revealedCall: true,
  };
  const unrevealedContract: Contract = {
    ...revealedContract,
    revealedCall: false,
  };
  const priorPlayed = cards(['♦2', '♦3', '♦6', '♦7', '♦8', '♣3', '♣5', '♣7', '♣9', '♣10']);
  const seenSet = new Set(priorPlayed.map(c => c.id));

  // 1) 4th-seat All-Enemies-Played Lock (Nap seat 0 & Deputy seat 1 already played and lost to Alliance seat 2's ♣8!):
  //    Seat 3 (Alliance, 4th seat) has only confirmed Alliance seat 4 behind:
  //    a) Guard 1 must prevent seat 3 from overtaking seat 2's locked win with ♣J/♣K/♠5!
  //    b) When void in ♣ holding [♥10, ♥K, ♥4, ♦A, ♠5], seat 3 immediately concentrates loser face ♥10 onto locked win!
  const locked4thTrick: TrickEntry[] = [
    { seat: 0, card: cardById('♣4') },
    { seat: 1, card: cardById('♣6') },
    { seat: 2, card: cardById('♣8') },
  ];
  const canFollowHand = cards(['♣2', '♣K', '♣Q', '♥4', '♥6', '♦A', '♠5']);
  const guardedFollow = filterDominatedBlunders({
    seat: 3,
    hand: canFollowHand,
    trick: locked4thTrick,
    trickNo: 2,
    contract: revealedContract,
    playedCards: priorPlayed,
    discardedKitty: [],
    voids: [{}, {}, {}, {}, {}],
    points: [2, 0, 1, 1, 0],
    allianceKittyPoints: 0,
  }, cards(['♣2', '♣K', '♣Q']));
  // All three clubs beat ♣8? Wait: ♣2 doesn't beat ♣8 on non-same-2? Actually ♣2 IS Same-2 if 5 follow, and ♣K/♣Q beat ♣8!
  // Test with a non-overtaking club (♣3) vs overtaking club (♣K)
  const guardedNonOvertake = filterDominatedBlunders({
    seat: 3,
    hand: cards(['♣3', '♣K', '♥4', '♥6', '♦A', '♠5', '♠6']),
    trick: locked4thTrick,
    trickNo: 2,
    contract: revealedContract,
    playedCards: cards(['♦2', '♦3', '♦6', '♦7', '♦8']),
    discardedKitty: [],
    voids: [{}, {}, {}, {}, {}],
    points: [2, 0, 1, 1, 0],
    allianceKittyPoints: 0,
  }, cards(['♣3', '♣K']));
  assert.deepEqual(
    guardedNonOvertake.map(c => c.id),
    ['♣3'],
    `Guard 1 must prevent 4th-seat Alliance from overtaking locked teammate win when Nap & revealed Deputy already played (got ${guardedNonOvertake.map(c => c.id).join(', ')})`,
  );
  assert.ok(guardedFollow.length > 0);

  const voidSmearHand = cards(['♥10', '♥K', '♥4', '♦A', '♠5', '♠7', '♥7']);
  const fourthSeatSmear = grandmasterChooseCard(
    3,
    voidSmearHand,
    voidSmearHand,
    locked4thTrick,
    2,
    revealedContract,
    [2, 0, 1, 1, 0], // Alliance has 2 pts (allyNeed = 5)
    0,
    [{}, {}, {}, { '♣': true }, {}],
    null,
    seenSet,
  );
  assert.equal(
    fourthSeatSmear.id,
    '♥10',
    `4th-seat Alliance must concentrate loser face ♥10 onto locked teammate win once Nap & Deputy already played, keeping guarded ♥K and live ♦A (got ${fourthSeatSmear.id})`,
  );

  // 2) Pure EV Smear Hierarchy: Nap is KNOWN VOID in ♦ -> doomed ♦K must be smeared ahead of guarded ♥K and live ♦A!
  const evSmearHand = cards(['♦K', '♥K', '♥4', '♦A', '♠5', '♠7', '♥7']);
  const evSmearChoice = grandmasterChooseCard(
    3,
    evSmearHand,
    evSmearHand,
    locked4thTrick,
    2,
    revealedContract,
    [2, 0, 1, 1, 0],
    0,
    [{ '♦': true }, {}, {}, { '♣': true }, {}],
    null,
    seenSet,
  );
  assert.equal(
    evSmearChoice.id,
    '♦K',
    `EV smear hierarchy must cash doomed ♦K (in Nap's known void) first while retaining guarded ♥K and live ♦A (got ${evSmearChoice.id})`,
  );

  // 3) Instant Mathematical Clinch Smear Override:
  //    Alliance has 6 pts vs 14♠ (needs 7 -> allyNeed === 1!). Locked 0-pt trick, hand has ONLY live ♦A as face card:
  //    MUST smear ♦A RIGHT NOW to immediately clinch 7 pts (whereas at 2 pts it MUST retain ♦A and throw ♥4)!
  const clinchOnlyAceHand = cards(['♦A', '♥4', '♥6', '♥7', '♠5', '♠7', '♦5']);
  const clinchChoice = grandmasterChooseCard(
    3,
    clinchOnlyAceHand,
    clinchOnlyAceHand,
    locked4thTrick,
    2,
    revealedContract,
    [2, 0, 3, 2, 1], // Alliance = 6 pts -> allyNeed = 1!
    0,
    [{}, {}, {}, { '♣': true }, {}],
    null,
    seenSet,
  );
  assert.equal(
    clinchChoice.id,
    '♦A',
    `When +1 smear mathematically clinches Alliance victory (6+1=7 vs 14 bid), must smear ♦A immediately (got ${clinchChoice.id})`,
  );
  const nonClinchChoice = grandmasterChooseCard(
    3,
    clinchOnlyAceHand,
    clinchOnlyAceHand,
    locked4thTrick,
    2,
    revealedContract,
    [2, 0, 1, 1, 0], // Alliance = 2 pts -> allyNeed = 5
    0,
    [{}, {}, {}, { '♣': true }, {}],
    null,
    seenSet,
  );
  assert.notEqual(
    nonClinchChoice.id,
    '♦A',
    `When NOT clinching (allyNeed = 5), must retain live ♦A and pitch a low card instead (got ${nonClinchChoice.id})`,
  );

  // 4) Deputy-Uncertainty Gate: When Deputy is UNREVEALED and seat 2 could be the hidden Deputy,
  //    seat 3 must NOT blindly smear ♥10 onto seat 2's win!
  const uncertainChoice = grandmasterChooseCard(
    3,
    voidSmearHand,
    voidSmearHand,
    locked4thTrick,
    2,
    unrevealedContract,
    [2, 0, 1, 1, 0],
    0,
    [{}, {}, {}, { '♣': true }, {}],
    null,
    seenSet,
  );
  assert.ok(
    !['10', 'J', 'Q', 'K', 'A'].includes(uncertainChoice.rank),
    `When Deputy is unrevealed and winner seat 2 is unverified, Alliance must NOT blindly smear face card (got ${uncertainChoice.id})`,
  );

  // 5) Scoreboard Closeout Lead (allyNeed === 1 on Trick 3):
  //    Alliance has 6 pts vs 14♠ (needs 1 pt to win!). Safe Same-2-immune ♦A (♦2 played, Nap NOT void in ♦)
  //    beats passive opposite-color low ♥4 to seal the round immediately!
  const closeoutLeadHand = cards(['♦A', '♦5', '♥4', '♥6', '♣8', '♠5', '♠7']);
  const closeoutLead = grandmasterChooseCard(
    4,
    closeoutLeadHand,
    closeoutLeadHand,
    [],
    3,
    revealedContract,
    [4, 0, 3, 2, 1], // Alliance = 6 pts -> allyNeed = 1!
    0,
    [{}, {}, {}, {}, {}],
    null,
    seenSet,
  );
  assert.equal(
    closeoutLead.id,
    '♦A',
    `In Closeout Mode (allyNeed === 1), Alliance lead must immediately cash guaranteed safe ♦A to win the round (got ${closeoutLead.id})`,
  );
});

test('17-20 High-Bid Deputy Commitment: plays called card & role cards on point tricks / called suit and feeds 約札 to Napoleon', () => {
  // 1) 18♥ stand with call ♦A (unrevealed): Seat 1 (Alliance) won 1st trick seat with ♦10 (1 pt), Deputy is seat 2, Nap is seat 4 (behind).
  //    On a 18 bid, Deputy MUST immediately play called ♦A (not duck ♦4!) to secure the trick and reveal partnership!
  const contract18Color: Contract = {
    nap: 4,
    deputy: 2,
    solo: false,
    suit: '♥',
    num: 18,
    call: cardById('♦A'),
    revealedCall: false,
  };
  const diamondTrick: TrickEntry[] = [
    { seat: 0, card: cardById('♦6') },
    { seat: 1, card: cardById('♦10') },
  ];
  const depCallHand = cards(['♦A', '♦4', '♣5', '♣8', '♠4', '♥5', '♥8', '♣6']);
  const callGm = grandmasterChooseCard(
    2,
    depCallHand,
    legalCardsFor(depCallHand, diamondTrick, 2),
    diamondTrick,
    2,
    contract18Color,
    [0, 1, 0, 0, 2],
    0,
    [{}, {}, {}, {}, {}],
    null,
    new Set(['♦2']),
  );
  assert.equal(callGm.id, '♦A', `On 18 bid, Deputy must play called ♦A on ♦10 instead of ducking (got ${callGm.id})`);

  const callMcts = chooseCardWithMCTS({
    seat: 2,
    hand: depCallHand,
    legal: legalCardsFor(depCallHand, diamondTrick, 2),
    trick: diamondTrick,
    trickNo: 2,
    contract: contract18Color,
    playedCards: cards(['♦2']),
    discardedKitty: [],
    voids: [{}, {}, {}, {}, {}],
    bidHistory: [{ seat: 4, num: 18, suit: '♥' }],
    points: [0, 1, 0, 0, 2],
    allianceKittyPoints: 0,
    players: Array(5).fill({ handCount: 8 }),
    params: { ...defaultStrategy(), maxThinkTimeMs: 120 },
  });
  assert.equal(callMcts?.id, '♦A', `MCTS Deputy on 18 bid must play called ♦A (got ${callMcts?.id})`);

  // 2) 17♠ stand with call ♠A (unrevealed) in 5th seat on Trick 2 (1-pt trick): MUST NOT duck with ♦4!
  const contract17Spade: Contract = {
    nap: 0,
    deputy: 2,
    solo: false,
    suit: '♠',
    num: 17,
    call: cardById('♠A'),
    revealedCall: false,
  };
  const fifthSeat1PtTrick: TrickEntry[] = [
    { seat: 3, card: cardById('♣K') },
    { seat: 4, card: cardById('♣3') },
    { seat: 0, card: cardById('♣6') },
    { seat: 1, card: cardById('♣7') },
  ];
  const depMightyHand = cards(['♠A', '♦4', '♦5', '♥5', '♥8', '♣5', '♦6', '♥6']);
  const ta17 = decidePlayFromTrickAnalysis({
    seat: 2,
    hand: depMightyHand,
    legal: depMightyHand,
    trick: fifthSeat1PtTrick,
    trickNo: 2,
    contract: contract17Spade,
    playedCards: cards(['♥Q']),
    discardedKitty: [],
    voids: [{}, {}, { '♣': true }, {}, {}],
    points: [3, 0, 0, 0, 0],
    allianceKittyPoints: 0,
  });
  assert.equal(ta17?.card?.id, '♠A', `5th-seat TrickAnalysis on 17 bid must fire called ♠A on 1-pt trick (got ${ta17?.card?.id})`);

  const mcts17 = chooseCardWithMCTS({
    seat: 2,
    hand: depMightyHand,
    legal: depMightyHand,
    trick: fifthSeat1PtTrick,
    trickNo: 2,
    contract: contract17Spade,
    playedCards: cards(['♥Q']),
    discardedKitty: [],
    voids: [{}, {}, { '♣': true }, {}, {}],
    bidHistory: [{ seat: 0, num: 17, suit: '♠' }],
    points: [3, 0, 0, 0, 0],
    allianceKittyPoints: 0,
    players: Array(5).fill({ handCount: 8 }),
    params: { ...defaultStrategy(), maxThinkTimeMs: 120 },
  });
  assert.equal(mcts17?.id, '♠A', `5th-seat MCTS Deputy on 17 bid must fire called ♠A (got ${mcts17?.id})`);

  // 3) 18 NT stand with call ♠A (unrevealed) + planned losers in 5th seat on 1-pt trick: MUST fire ♠A (unlike 14 bid)!
  const contract18NT: Contract = {
    nap: 0,
    deputy: 2,
    solo: false,
    suit: 'NT',
    num: 18,
    call: cardById('♠A'),
    revealedCall: false,
  };
  const ntDepHand = cards(['♠A', '♥A', '♥K', '♦A', '♦4', '♦6', '♥4']);
  const ntMcts18 = chooseCardWithMCTS({
    seat: 2,
    hand: ntDepHand,
    legal: ntDepHand,
    trick: fifthSeat1PtTrick,
    trickNo: 2,
    contract: contract18NT,
    playedCards: cards(['♥Q']),
    discardedKitty: [],
    voids: [{}, {}, { '♣': true }, {}, {}],
    bidHistory: [{ seat: 0, num: 18, suit: 'NT' }],
    points: [4, 0, 0, 0, 0],
    allianceKittyPoints: 0,
    players: Array(5).fill({ handCount: 7 }),
    params: { ...defaultStrategy(), maxThinkTimeMs: 120 },
  });
  assert.equal(ntMcts18?.id, '♠A', `18 NT Deputy must NOT hold called ♠A with planned losers on 1-pt trick (got ${ntMcts18?.id})`);

  // 4) 17♠ stand, 2nd seat Deputy right after Napoleon leads ♠A (Mighty): MUST feed face card ♥10!
  const napLeadMighty: TrickEntry[] = [{ seat: 0, card: cardById('♠A') }];
  const depFeedHand = cards(['♥10', '♥4', '♦6', '♦7', '♣5', '♣6', '♦8']);
  const feedGm = grandmasterChooseCard(
    2,
    depFeedHand,
    depFeedHand,
    napLeadMighty,
    2,
    { ...contract17Spade, revealedCall: true },
    [4, 0, 0, 0, 0],
    0,
    [{}, {}, { '♠': true }, {}, {}],
    null,
    new Set(['♥Q', '♠A']),
  );
  assert.equal(feedGm.id, '♥10', `2nd-seat Deputy right after Napoleon ♠A lead must feed 約札 ♥10 (got ${feedGm.id})`);

  // 5) 18♦ stand, 2nd seat Deputy holding [♦A(call), ♦4] when ♦2 is UNSEEN and Nap leads ♦5 (0-pt trick):
  //    MUST play called ♦A immediately instead of holding back for unseen ♦2!
  const contract18CalledDiaA: Contract = {
    nap: 0,
    deputy: 2,
    solo: false,
    suit: '♥',
    num: 18,
    call: cardById('♦A'),
    revealedCall: false,
  };
  const napLeadDia5: TrickEntry[] = [{ seat: 0, card: cardById('♦5') }];
  const depDiaAHand = cards(['♦A', '♦4', '♣5', '♣8', '♠4', '♥5', '♥8', '♣6', '♣7']);
  const diaALegal = legalCardsFor(depDiaAHand, napLeadDia5, 1);
  const call18UnseenTwoGm = grandmasterChooseCard(
    2,
    depDiaAHand,
    diaALegal,
    napLeadDia5,
    1,
    contract18CalledDiaA,
    [0, 0, 0, 0, 0],
    0,
    [{}, {}, {}, {}, {}],
    null,
    new Set(), // ♦2 unseen!
  );
  assert.equal(call18UnseenTwoGm.id, '♦A', `On 18 bid with ♦2 unseen, 2nd-seat Deputy must STILL play called ♦A on Nap ♦5 lead (got ${call18UnseenTwoGm.id})`);

  const call18UnseenTwoMcts = chooseCardWithMCTS({
    seat: 2,
    hand: depDiaAHand,
    legal: diaALegal,
    trick: napLeadDia5,
    trickNo: 1,
    contract: contract18CalledDiaA,
    playedCards: [],
    discardedKitty: [],
    voids: [{}, {}, {}, {}, {}],
    bidHistory: [{ seat: 0, num: 18, suit: '♥' }],
    points: [0, 0, 0, 0, 0],
    allianceKittyPoints: 0,
    players: Array(5).fill({ handCount: 9 }),
    params: { ...defaultStrategy(), maxThinkTimeMs: 120 },
  });
  assert.equal(call18UnseenTwoMcts?.id, '♦A', `MCTS 18-bid Deputy must ALWAYS play called ♦A when ♦ is led even with ♦2 unseen (got ${call18UnseenTwoMcts?.id})`);

  // 6) 17 NT stand, call ♠A, ♥Q UNSEEN, Nap leads ♠3 (0-pt trick) in 2nd seat -> Deputy holding [♠A, ♠6] MUST play ♠A!
  const contract17NTMightyCall: Contract = {
    nap: 0,
    deputy: 2,
    solo: false,
    suit: 'NT',
    num: 17,
    call: cardById('♠A'),
    revealedCall: false,
  };
  const napLeadSpade3: TrickEntry[] = [{ seat: 0, card: cardById('♠3') }];
  const depSpadeAHand = cards(['♠A', '♠6', '♦4', '♦5', '♥5', '♥8', '♣5', '♣7', '♦6']);
  const spadeALegal = legalCardsFor(depSpadeAHand, napLeadSpade3, 1);
  const mighty17Mcts = chooseCardWithMCTS({
    seat: 2,
    hand: depSpadeAHand,
    legal: spadeALegal,
    trick: napLeadSpade3,
    trickNo: 1,
    contract: contract17NTMightyCall,
    playedCards: [],
    discardedKitty: [],
    voids: [{}, {}, {}, {}, {}],
    bidHistory: [{ seat: 0, num: 17, suit: 'NT' }],
    points: [0, 0, 0, 0, 0],
    allianceKittyPoints: 0,
    players: Array(5).fill({ handCount: 9 }),
    params: { ...defaultStrategy(), maxThinkTimeMs: 120 },
  });
  assert.equal(mighty17Mcts?.id, '♠A', `MCTS 17-NT Deputy must play called ♠A when ♠ is led even with ♥Q unseen (got ${mighty17Mcts?.id})`);

  // 7) 18♠ stand, call ♠J (正J), Nap leads ♠A -> Deputy holding [♠J, ♠4] must NOT burn ♠J onto Nap's strong lead!
  const contract18CallJ: Contract = {
    nap: 0,
    deputy: 2,
    solo: false,
    suit: '♠',
    num: 18,
    call: cardById('♠J'),
    revealedCall: false,
  };
  const depCallJHand = cards(['♠J', '♠4', '♦5', '♦6', '♣5', '♣7', '♥4', '♥7']);
  const callJMcts = chooseCardWithMCTS({
    seat: 2,
    hand: depCallJHand,
    legal: legalCardsFor(depCallJHand, napLeadMighty, 1),
    trick: napLeadMighty,
    trickNo: 1,
    contract: contract18CallJ,
    playedCards: [],
    discardedKitty: [],
    voids: [{}, {}, {}, {}, {}],
    bidHistory: [{ seat: 0, num: 18, suit: '♠' }],
    points: [0, 0, 0, 0, 0],
    allianceKittyPoints: 0,
    players: Array(5).fill({ handCount: 8 }),
    params: { ...defaultStrategy(), maxThinkTimeMs: 120 },
  });
  assert.equal(callJMcts?.id, '♠4', `18-bid Deputy holding called ♠J on Nap ♠A lead must hold ♠J and play ♠4 (got ${callJMcts?.id})`);
});

test('Alliance Point Attachment & Captures: wins 4th/5th-seat tricks with 10/J/Q/K over spot cards and smears onto likely ally wins', () => {
  const contract: Contract = {
    nap: 0,
    deputy: 1,
    solo: false,
    suit: '♠',
    num: 14,
    call: cardById('♠A'),
    revealedCall: true,
  };

  // 1) 5th-seat Alliance holding [♣10, ♣7, ♣3] vs Nap's ♣9 on a 0-pt trick:
  //    MUST win with ♣10 (+1 free pt!) instead of ducking with ♣3 or winning 0 pts with ♣7!
  const fifthSeatZeroPt: TrickEntry[] = [
    { seat: 0, card: cardById('♣9') },
    { seat: 1, card: cardById('♣4') },
    { seat: 2, card: cardById('♣6') },
    { seat: 3, card: cardById('♣8') },
  ];
  const clubHand = cards(['♣10', '♣7', '♣3', '♦5', '♦6', '♥4', '♥7', '♠4']);
  const clubLegal = legalCardsFor(clubHand, fifthSeatZeroPt, 2);

  const taZero = decidePlayFromTrickAnalysis({
    seat: 4,
    hand: clubHand,
    legal: clubLegal,
    trick: fifthSeatZeroPt,
    trickNo: 2,
    contract,
    playedCards: [],
    discardedKitty: [],
    voids: [{}, {}, {}, {}, {}],
    points: [2, 0, 1, 0, 0],
    allianceKittyPoints: 0,
  });
  assert.equal(taZero?.card?.id, '♣10', `5th-seat Alliance holding [♣10, ♣7, ♣3] on 0-pt enemy trick must take free +1 pt with ♣10 (got ${taZero?.card?.id})`);

  const gmZero = grandmasterChooseCard(
    4,
    clubHand,
    clubLegal,
    fifthSeatZeroPt,
    2,
    contract,
    [2, 0, 1, 0, 0],
    0,
    [{}, {}, {}, {}, {}],
    null,
    new Set(),
  );
  assert.equal(gmZero.id, '♣10', `grandmasterChooseCard 5th-seat Alliance must take free +1 pt with ♣10 (got ${gmZero.id})`);

  // 2) Same hand on a 1-pt enemy trick (♣Q led by Nap):
  const fifthSeatOnePt: TrickEntry[] = [
    { seat: 0, card: cardById('♣Q') },
    { seat: 1, card: cardById('♣3') },
    { seat: 2, card: cardById('♣6') },
    { seat: 3, card: cardById('♣8') },
  ];
  const clubHandK = cards(['♣K', '♣9', '♣4', '♦5', '♦6', '♥4', '♥7', '♠4']);
  const clubLegalK = legalCardsFor(clubHandK, fifthSeatOnePt, 2);
  const taOne = decidePlayFromTrickAnalysis({
    seat: 4,
    hand: clubHandK,
    legal: clubLegalK,
    trick: fifthSeatOnePt,
    trickNo: 2,
    contract,
    playedCards: cards(['♣A']),
    discardedKitty: [],
    voids: [{}, {}, {}, {}, {}],
    points: [2, 0, 1, 0, 0],
    allianceKittyPoints: 0,
  });
  assert.equal(taOne?.card?.id, '♣K', `5th-seat Alliance holding [♣K, ♣9, ♣4] must win ♣Q with ♣K (+2 pts, got ${taOne?.card?.id})`);

  // 3) 4th-seat Alliance (Nap & revealed Deputy already played!) holding [♣10, ♣9, ♣3] vs Nap's ♣8 -> MUST win with ♣10!
  const fourthSeatTrick: TrickEntry[] = [
    { seat: 0, card: cardById('♣8') },
    { seat: 1, card: cardById('♣4') },
    { seat: 2, card: cardById('♣6') },
  ];
  const clubHand4 = cards(['♣10', '♣9', '♣3', '♦5', '♦6', '♥4', '♥7', '♠4']);
  const gmFourth = grandmasterChooseCard(
    3,
    clubHand4,
    legalCardsFor(clubHand4, fourthSeatTrick, 2),
    fourthSeatTrick,
    2,
    contract,
    [2, 0, 1, 0, 0],
    0,
    [{}, {}, {}, {}, {}],
    null,
    new Set(),
  );
  assert.equal(gmFourth.id, '♣10', `4th-seat Alliance (all enemies played) must capture with ♣10 instead of ♣9 (got ${gmFourth.id})`);

  // 4) Pre-reveal Alliance with confident Bayesian deputyProbs (seat 2 has only 12% deputy probability, Nap already lost,
  //    seat 2 winning with ♠A and Mighty safe): 4th-seat Alliance MUST smear ♥10 onto seat 2's win!
  const unrevealedContract: Contract = { ...contract, revealedCall: false, call: cardById('♥A') };
  const preRevealTrick: TrickEntry[] = [
    { seat: 0, card: cardById('♣4') },
    { seat: 1, card: cardById('♣6') },
    { seat: 2, card: cardById('♠A') },
  ];
  const smearHand = cards(['♥10', '♥4', '♦5', '♦6', '♠5', '♠6']);
  const gmPreRevealSmear = grandmasterChooseCard(
    3,
    smearHand,
    smearHand,
    preRevealTrick,
    2,
    unrevealedContract,
    [2, 0, 1, 0, 0],
    0,
    [{}, {}, { '♣': true }, { '♣': true }, {}],
    null,
    new Set(['♥Q']),
    [0, 0.55, 0.12, 0, 0.33],
  );
  assert.equal(gmPreRevealSmear.id, '♥10', `Pre-reveal Alliance with safe ♠A ally win and low deputyProb must smear ♥10 (got ${gmPreRevealSmear.id})`);
});

test('Deputy Lead Sequencing & NT AK Signal: cash best 2 or safe high cards first, then return Napoleon strongest suit (trump in Color, open-kitty/AK-signal in NT)', () => {
  const ntContract: Contract = {
    nap: 0,
    deputy: 2,
    solo: false,
    suit: 'NT',
    num: 15,
    call: cardById('♣K'),
    revealedCall: true,
  };

  // 1) NT Napoleon holding AK (♦A + ♦K) on the 1st round of ♦ MUST lead ♦K to appeal AK to Deputy!
  const napAkHand = cards(['♠A', '♦A', '♦K', '♦Q', '♦7', '♣A', '♥A', '♥6', '♣5', '♥4']);
  const napAkPlay = chooseCardToPlay({
    seat: 0,
    hand: napAkHand,
    legal: napAkHand,
    trick: [],
    trickNo: 0,
    contract: ntContract,
    playedCards: [],
    openKitty: cards(['♦A', '♠3']),
    discardedKitty: cards(['♠3', '♣3']),
    voids: [{}, {}, {}, {}, {}],
    bidHistory: [{ seat: 0, num: 15, suit: 'NT' }],
    points: [0, 0, 0, 0, 0],
    allianceKittyPoints: 0,
  });
  assert.equal(napAkPlay?.id, '♦K', `NT Napoleon holding ♦A+♦K on 1st round must lead ♦K to appeal AK (got ${napAkPlay?.id})`);

  const napAkMcts = chooseCardWithMCTS({
    seat: 0,
    hand: napAkHand,
    legal: napAkHand,
    trick: [],
    trickNo: 0,
    contract: ntContract,
    playedCards: [],
    openKitty: cards(['♦A', '♠3']),
    discardedKitty: cards(['♠3', '♣3']),
    voids: [{}, {}, {}, {}, {}],
    bidHistory: [{ seat: 0, num: 15, suit: 'NT' }],
    points: [0, 0, 0, 0, 0],
    allianceKittyPoints: 0,
    players: Array(5).fill({ handCount: 10 }),
    params: { ...defaultStrategy(), maxThinkTimeMs: 120 },
  });
  assert.equal(napAkMcts?.id, '♦K', `Full MCTS NT Napoleon holding ♦A+♦K on 1st round must lead ♦K (got ${napAkMcts?.id})`);

  // 2) NT Deputy Lead Step 1: pick the MOST runnable '2' (highest unseen count, zero voids) ahead of other suits!
  //    Here ♣ already had 4 cards played (♣3..♣6) while ♥ is untouched (0 played, 9 unseen) -> MUST lead ♥2!
  const depMultiTwoHand = cards(['♣2', '♥2', '♦4', '♦6', '♠6', '♠7', '♣7', '♥5']);
  const playedFourClubs: any[] = [
    { ...cardById('♣3'), seat: 0 },
    { ...cardById('♣4'), seat: 1 },
    { ...cardById('♣5'), seat: 3 },
    { ...cardById('♣6'), seat: 4 },
    { ...cardById('♣8'), seat: 2 },
  ];
  const depBestTwoMcts = chooseCardWithMCTS({
    seat: 2,
    hand: depMultiTwoHand,
    legal: depMultiTwoHand,
    trick: [],
    trickNo: 1,
    contract: ntContract,
    playedCards: playedFourClubs,
    openKitty: cards(['♠3', '♠4']),
    discardedKitty: cards(['♠3', '♠4']),
    voids: [{}, {}, {}, {}, {}],
    bidHistory: [{ seat: 0, num: 15, suit: 'NT' }],
    points: [0, 0, 0, 0, 0],
    allianceKittyPoints: 0,
    players: Array(5).fill({ handCount: 8 }),
    params: { ...defaultStrategy(), maxThinkTimeMs: 120 },
  });
  assert.equal(depBestTwoMcts?.id, '♥2', `Deputy holding ♣2 (5 played) and ♥2 (0 played) must cash ♥2 first (got ${depBestTwoMcts?.id})`);

  // 3) Deputy Step 1 Safe High Card BEFORE Step 2 Napoleon return (in Color contracts too!):
  //    Deputy holds safe promoted ♦K (♦A already played, 0 voids, low ruff risk) + trump return ♠5 -> cashes ♦K FIRST!
  const colorContract: Contract = { ...ntContract, suit: '♠' };
  const depSafeHighHand = cards(['♦K', '♠5', '♣6', '♥5', '♥7', '♣7', '♣8', '♥8', '♣9']);
  const playedWithDiaA: any[] = [
    { ...cardById('♦A'), seat: 0 },
    { ...cardById('♦3'), seat: 1 },
    { ...cardById('♦4'), seat: 2 },
    { ...cardById('♦5'), seat: 3 },
    { ...cardById('♠3'), seat: 4 },
  ];
  const depSafeHighPlay = chooseColorDeputyCard({
    seat: 2,
    hand: depSafeHighHand,
    legal: depSafeHighHand,
    trick: [],
    trickNo: 1,
    contract: colorContract,
    playedCards: playedWithDiaA,
    discardedKitty: [],
    voids: [{}, {}, {}, {}, {}],
    points: [1, 0, 0, 0, 0],
    allianceKittyPoints: 0,
  });
  assert.equal(depSafeHighPlay?.id, '♦K', `Color Deputy holding safe promoted ♦K (♦A out, 0 voids) must cash ♦K before returning trump (got ${depSafeHighPlay?.id})`);

  // 4) NT Deputy Step 2: infer Napoleon's strongest suit from (a) openKitty kept Ace & discarded face and (b) Nap's K appeal lead!
  // 4a) openKitty kept ♥A while ♣Q was discarded -> ♥ is Nap's strongest suit!
  const depOpenKittyHand = cards(['♣5', '♣7', '♥4', '♥6', '♦5', '♦7', '♠5']);
  const openAnalysis = analyzeNapStrongSuits({
    seat: 2,
    hand: depOpenKittyHand,
    contract: ntContract,
    playedCards: [
      { ...cardById('♣3'), seat: 0 },
      { ...cardById('♣4'), seat: 1 },
      { ...cardById('♣6'), seat: 2 },
      { ...cardById('♣8'), seat: 3 },
      { ...cardById('♣9'), seat: 4 },
    ] as any[],
    openKitty: cards(['♥A', '♣Q']),
    discardedKitty: cards(['♣Q', '♦3']), // Nap discarded ♣Q & kept ♥A!
    voids: [{ '♦': true }, {}, {}, {}, {}],
  });
  assert.equal(openAnalysis.strongestSuit, '♥', `openKitty kept ♥A vs discarded ♣Q must mark ♥ as Nap's strongest NT suit (got ${openAnalysis.strongestSuit})`);

  const depReturnOpenPlay = chooseCardToPlay({
    seat: 2,
    hand: depOpenKittyHand,
    legal: depOpenKittyHand,
    trick: [],
    trickNo: 1,
    contract: ntContract,
    playedCards: [
      { ...cardById('♣3'), seat: 0 },
      { ...cardById('♣4'), seat: 1 },
      { ...cardById('♣6'), seat: 2 },
      { ...cardById('♣8'), seat: 3 },
      { ...cardById('♣9'), seat: 4 },
    ],
    openKitty: cards(['♥A', '♣Q']),
    discardedKitty: cards(['♣Q', '♦3']),
    voids: [{ '♦': true }, {}, {}, {}, {}],
    bidHistory: [{ seat: 0, num: 15, suit: 'NT' }],
    points: [0, 0, 0, 0, 0],
    allianceKittyPoints: 0,
  });
  assert.equal(depReturnOpenPlay?.suit, '♥', `NT Deputy must return lead in ♥ kept by Nap in openKitty (got ${depReturnOpenPlay?.id})`);

  // 4b) Nap led ♦K on Trick 0 (AK appeal) while ♦A is unseen -> Deputy infers ♦ is Nap's strongest suit and returns ♦!
  const trick0NapKLead: any[] = [
    { ...cardById('♦K'), seat: 0 }, // Nap led ♦K on 1st round!
    { ...cardById('♦3'), seat: 1 },
    { ...cardById('♦4'), seat: 2 },
    { ...cardById('♦5'), seat: 3 },
    { ...cardById('♦6'), seat: 4 },
  ];
  const akSignalAnalysis = analyzeNapStrongSuits({
    seat: 2,
    hand: depOpenKittyHand,
    contract: ntContract,
    playedCards: trick0NapKLead,
    openKitty: [],
    discardedKitty: [],
    voids: [{}, {}, {}, {}, {}],
  });
  assert.ok(akSignalAnalysis.akSignaledSuits.includes('♦'), 'analyzeNapStrongSuits must detect ♦ AK appeal from Nap Trick-0 ♦K lead');
  assert.equal(akSignalAnalysis.strongestSuit, '♦', `Nap Trick-0 ♦K lead must identify ♦ as Nap strongest suit (got ${akSignalAnalysis.strongestSuit})`);

  const depReturnAkMcts = chooseCardWithMCTS({
    seat: 2,
    hand: depOpenKittyHand,
    legal: depOpenKittyHand,
    trick: [],
    trickNo: 1,
    contract: ntContract,
    playedCards: trick0NapKLead,
    openKitty: [],
    discardedKitty: [],
    voids: [{}, {}, {}, {}, {}],
    bidHistory: [{ seat: 0, num: 15, suit: 'NT' }],
    points: [1, 0, 0, 0, 0],
    allianceKittyPoints: 0,
    players: Array(5).fill({ handCount: 7 }),
    params: { ...defaultStrategy(), maxThinkTimeMs: 120 },
  });
  assert.equal(depReturnAkMcts?.suit, '♦', `Full MCTS NT Deputy must return ♦ after Nap signaled AK with ♦K lead (got ${depReturnAkMcts?.id})`);
});

test('17-20 & NT Play Styles ("回し方") & Enhanced Deputy Intent Inference / Strong-Suit Steering', () => {
  // 1a) 18 NT unrevealed Deputy (call ♦A), Nap holds ♦K+♦Q -> leads ♦K (sequence_kq_call_appeal)
  const contract18NTUnrev: Contract = {
    nap: 0,
    deputy: 2,
    solo: false,
    suit: 'NT',
    num: 18,
    call: cardById('♦A'),
    revealedCall: false,
  };
  const napKQCallHand = cards(['♠A', '♦K', '♦Q', '♦5', '♥9', '♣6', '♣7', '♣8', '♣9', '♠4']);
  const kqCallStyle = evaluateNapoleonPlayStyleLead({
    seat: 0,
    hand: napKQCallHand,
    legal: napKQCallHand,
    trick: [],
    trickNo: 0,
    contract: contract18NTUnrev,
    playedCards: [],
    voids: [{}, {}, {}, {}, {}],
    points: [0, 0, 0, 0, 0],
    allianceKittyPoints: 0,
  });
  assert.equal(kqCallStyle?.style, 'sequence_kq_call_appeal');
  assert.equal(kqCallStyle?.card.id, '♦K');

  const kqCallPlay = chooseCardToPlay({
    seat: 0,
    hand: napKQCallHand,
    legal: napKQCallHand,
    trick: [],
    trickNo: 0,
    contract: contract18NTUnrev,
    playedCards: [],
    voids: [{}, {}, {}, {}, {}],
    points: [0, 0, 0, 0, 0],
    allianceKittyPoints: 0,
  });
  assert.equal(kqCallPlay?.id, '♦K', `18NT Nap holding ♦KQ when call is ♦A must lead ♦K (got ${kqCallPlay?.id})`);

  // 1b) 18 NT unrevealed Deputy (call ♦A), Nap holds low spot ♦4 (CONCEDE_LOSERS / probe) -> high_bid_call_suit_probe (♦4)
  const napProbeHand = cards(['♠A', '♦4', '♦7', '♥J', '♥9', '♣6', '♣7', '♣8', '♠5']);
  const probeStyle = evaluateNapoleonPlayStyleLead({
    seat: 0,
    hand: napProbeHand,
    legal: napProbeHand,
    trick: [],
    trickNo: 1,
    contract: contract18NTUnrev,
    playedCards: [],
    voids: [{}, {}, {}, {}, {}],
    points: [0, 0, 0, 0, 0],
    allianceKittyPoints: 0,
  });
  assert.equal(probeStyle?.style, 'high_bid_call_suit_probe');
  assert.equal(probeStyle?.card.id, '♦4');

  // 1c) 17 NT revealed Deputy without ♠A, Nap holds ♣K+♣Q+♣J -> sequence_kq_appeal (♣K)
  const contract17NTRev: Contract = {
    nap: 0,
    deputy: 2,
    solo: false,
    suit: 'NT',
    num: 17,
    call: cardById('♥A'),
    revealedCall: true,
  };
  const napKQJHand = cards(['♣K', '♣Q', '♣J', '♣8', '♥5', '♥7', '♦4', '♦6']);
  const kqjStyle = evaluateNapoleonPlayStyleLead({
    seat: 0,
    hand: napKQJHand,
    legal: napKQJHand,
    trick: [],
    trickNo: 0,
    contract: contract17NTRev,
    playedCards: [],
    voids: [{}, {}, {}, {}, {}],
    points: [2, 0, 0, 0, 0],
    allianceKittyPoints: 0,
  });
  assert.equal(kqjStyle?.style, 'sequence_kq_appeal');
  assert.equal(kqjStyle?.card.id, '♣K');

  // 1d) Non-interference guard: 14 NT with ♠A and multiple losers on trickNo 1 must NOT trigger sequence_kq_appeal
  const contract14NT: Contract = {
    nap: 0,
    deputy: 2,
    solo: false,
    suit: 'NT',
    num: 14,
    call: cardById('♥A'),
    revealedCall: true,
  };
  const nap14LossHand = cards(['♠A', '♥K', '♥Q', '♥J', '♣4', '♣6', '♦5', '♦7']);
  const no14Style = evaluateNapoleonPlayStyleLead({
    seat: 0,
    hand: nap14LossHand,
    legal: nap14LossHand,
    trick: [],
    trickNo: 1,
    contract: contract14NT,
    playedCards: [],
    voids: [{}, {}, {}, {}, {}],
    points: [0, 0, 0, 0, 0],
    allianceKittyPoints: 0,
  });
  assert.equal(no14Style, null, '14NT with ♠A and multiple losers on Trick 1 should stick to CONCEDE_LOSERS');

  // 2a) Dead-spot lead + off-suit discard -> elimination inference boosts live suits!
  const depElimHand = cards(['♣A', '♣K', '♥5', '♦6', '♠5']);
  const elimPlayed: any[] = [
    // Trick 0: Nap led dead ♣4 (Deputy holds ♣A & ♣K!)
    { ...cardById('♣4'), seat: 0 },
    { ...cardById('♣3'), seat: 1 },
    { ...cardById('♣K'), seat: 2 },
    { ...cardById('♣6'), seat: 3 },
    { ...cardById('♣7'), seat: 4 },
    // Trick 1: Alliance led ♦3, Nap pitched ♠4 off-suit!
    { ...cardById('♦3'), seat: 1 },
    { ...cardById('♦7'), seat: 2 },
    { ...cardById('♦8'), seat: 3 },
    { ...cardById('♦9'), seat: 4 },
    { ...cardById('♠4'), seat: 0 },
  ];
  const elimAnalysis = analyzeNapStrongSuits({
    seat: 2,
    hand: depElimHand,
    contract: contract17NTRev,
    playedCards: elimPlayed,
    openKitty: [],
    discardedKitty: [],
    voids: [{ '♦': true }, {}, {}, {}, {}],
  });
  assert.ok(elimAnalysis.unwantedSuits.includes('♣'), 'Leading dead spot ♣4 with ♣A+♣K held by Deputy marks ♣ unwanted');
  assert.ok(elimAnalysis.unwantedSuits.includes('♠'), 'Discarding ♠4 off-suit marks ♠ unwanted');
  assert.equal(elimAnalysis.strongestSuit, '♥', `Elimination must boost untouched ♥ as Nap strongest suit (got ${elimAnalysis.strongestSuit})`);

  // 2b) KQJ -> K appeal detection (knockoutSignaledSuits)
  const depWithClubA = cards(['♣A', '♥5', '♦5', '♠6']);
  const kqKnockPlayed: any[] = [
    { ...cardById('♣K'), seat: 0 }, // Nap led ♣K on Trick 0 while Deputy holds ♣A!
    { ...cardById('♣3'), seat: 1 },
    { ...cardById('♣A'), seat: 2 },
    { ...cardById('♣4'), seat: 3 },
    { ...cardById('♣5'), seat: 4 },
  ];
  const kqAnalysis = analyzeNapStrongSuits({
    seat: 2,
    hand: depWithClubA,
    contract: contract17NTRev,
    playedCards: kqKnockPlayed,
    openKitty: [],
    discardedKitty: [],
    voids: [{}, {}, {}, {}, {}],
  });
  assert.ok(kqAnalysis.knockoutSignaledSuits.includes('♣'), 'Leading ♣K when Deputy holds ♣A must flag ♣ in knockoutSignaledSuits');
  assert.equal(kqAnalysis.strongestSuit, '♣', `♣KQ appeal should steer Deputy back to ♣ (got ${kqAnalysis.strongestSuit})`);

  // 2c) Follow K-win AK signal detection
  const followKPlayed: any[] = [
    { ...cardById('♦3'), seat: 1 },
    { ...cardById('♦4'), seat: 2 },
    { ...cardById('♦5'), seat: 3 },
    { ...cardById('♦6'), seat: 4 },
    { ...cardById('♦K'), seat: 0 }, // Nap won follow with ♦K while ♦A unplayed!
  ];
  const followKAnalysis = analyzeNapStrongSuits({
    seat: 2,
    hand: cards(['♣5', '♥6', '♠5']),
    contract: contract17NTRev,
    playedCards: followKPlayed,
    openKitty: [],
    discardedKitty: [],
    voids: [{}, {}, {}, {}, {}],
  });
  assert.ok(followKAnalysis.akSignaledSuits.includes('♦'), 'Nap winning follow trick with ♦K while ♦A unseen signals AK in ♦');

  // 3a) End-to-end NT Deputy Lead Steering: after Nap pitched ♣ & conceded dead ♠ (♠A/♠K out), Deputy returns live ♥4!
  const depSteerHand = cards(['♣4', '♥4', '♠3']);
  const steerPlayed: any[] = [
    // Trick 0: Nap led dead ♠6 (♠A & ♠K played/held away from Nap)
    { ...cardById('♠6'), seat: 0 },
    { ...cardById('♠7'), seat: 1 },
    { ...cardById('♠A'), seat: 2 },
    { ...cardById('♠K'), seat: 3 },
    { ...cardById('♠8'), seat: 4 },
    // Trick 1: Alliance led ♦3, Nap pitched ♣5 off-suit!
    { ...cardById('♦3'), seat: 1 },
    { ...cardById('♦5'), seat: 2 },
    { ...cardById('♦6'), seat: 3 },
    { ...cardById('♦7'), seat: 4 },
    { ...cardById('♣5'), seat: 0 },
  ];
  const depSteerPlay = chooseCardToPlay({
    seat: 2,
    hand: depSteerHand,
    legal: depSteerHand,
    trick: [],
    trickNo: 2,
    contract: contract17NTRev,
    playedCards: steerPlayed,
    openKitty: [],
    discardedKitty: [],
    voids: [{ '♦': true }, {}, {}, {}, {}],
    bidHistory: [{ seat: 0, num: 17, suit: 'NT' }],
    points: [1, 1, 1, 0, 0],
    allianceKittyPoints: 0,
  });
  assert.equal(depSteerPlay?.suit, '♥', `NT Deputy holding [♣4, ♥4, ♠3] after Nap discarded ♣ & conceded ♠ must lead ♥4 (got ${depSteerPlay?.id})`);

  const depSteerMcts = chooseCardWithMCTS({
    seat: 2,
    hand: depSteerHand,
    legal: depSteerHand,
    trick: [],
    trickNo: 2,
    contract: contract17NTRev,
    playedCards: steerPlayed,
    openKitty: [],
    discardedKitty: [],
    voids: [{ '♦': true }, {}, {}, {}, {}],
    bidHistory: [{ seat: 0, num: 17, suit: 'NT' }],
    points: [1, 1, 1, 0, 0],
    allianceKittyPoints: 0,
    players: Array(5).fill({ handCount: 3 }),
    params: { ...defaultStrategy(), maxThinkTimeMs: 120 },
  });
  assert.equal(depSteerMcts?.suit, '♥', `MCTS NT Deputy must return live ♥4 via elimination inference (got ${depSteerMcts?.id})`);

  // 3b) NT Deputy void off-suit discard: preserves Nap's signaled strong suit (♦) and pitches unwanted suit (♣)!
  const depDiscardHand = cards(['♣4', '♦5']);
  const enemySpadeTrick: TrickEntry[] = [
    { seat: 1, card: cardById('♠K') },
  ];
  const napSignaledDiaAndDiscardClub: any[] = [
    // Trick 0: Nap led ♦K (AK signal)
    { ...cardById('♦K'), seat: 0 },
    { ...cardById('♦3'), seat: 1 },
    { ...cardById('♦4'), seat: 2 },
    { ...cardById('♦6'), seat: 3 },
    { ...cardById('♦7'), seat: 4 },
    // Trick 1: Alliance led ♥5, Nap pitched ♣3 off-suit!
    { ...cardById('♥5'), seat: 1 },
    { ...cardById('♥6'), seat: 2 },
    { ...cardById('♥7'), seat: 3 },
    { ...cardById('♥8'), seat: 4 },
    { ...cardById('♣3'), seat: 0 },
  ];
  const depDiscardPlay = chooseCardToPlay({
    seat: 2,
    hand: depDiscardHand,
    legal: depDiscardHand,
    trick: enemySpadeTrick,
    trickNo: 2,
    contract: contract17NTRev,
    playedCards: napSignaledDiaAndDiscardClub,
    openKitty: [],
    discardedKitty: [],
    voids: [{ '♥': true }, {}, { '♠': true }, {}, {}],
    bidHistory: [{ seat: 0, num: 17, suit: 'NT' }],
    points: [1, 0, 0, 1, 0],
    allianceKittyPoints: 0,
  });
  assert.equal(depDiscardPlay?.id, '♣4', `NT Deputy void discard must pitch unwanted ♣4 and keep Nap's ♦5 return card (got ${depDiscardPlay?.id})`);

  const depDiscardMcts = chooseCardWithMCTS({
    seat: 2,
    hand: depDiscardHand,
    legal: depDiscardHand,
    trick: enemySpadeTrick,
    trickNo: 2,
    contract: contract17NTRev,
    playedCards: napSignaledDiaAndDiscardClub,
    openKitty: [],
    discardedKitty: [],
    voids: [{ '♥': true }, {}, { '♠': true }, {}, {}],
    bidHistory: [{ seat: 0, num: 17, suit: 'NT' }],
    points: [1, 0, 0, 1, 0],
    allianceKittyPoints: 0,
    players: Array(5).fill({ handCount: 2 }),
    params: { ...defaultStrategy(), maxThinkTimeMs: 120 },
  });
  assert.equal(depDiscardMcts?.id, '♣4', `MCTS NT Deputy void discard must keep ♦5 and pitch ♣4 (got ${depDiscardMcts?.id})`);
});

test('34. Kitai (Deputy Expectation) optimizes discards, deputy call selection, play order, and bidding', () => {
  // 1) Kitai expectation model: Same-2 guard + KQ synergy raises Deputy expectation; NT voids hurt it
  const baseSideAceHand = cards(['♠A', '♠K', '♠Q', '♠J', '♠9', '♥K', '♥Q', '♦K', '♦7', '♣5']);
  const kitaiGuarded = evaluateDeputyExpectation(
    cards(['♠A', '♠K', '♠Q', '♠J', '♠9', '♥K', '♥Q', '♥2', '♦K', '♣5']),
    '♠',
    { targetBid: 15, calledCard: cardById('♥A') },
  );
  const kitaiUnguarded = evaluateDeputyExpectation(
    cards(['♠A', '♠K', '♠Q', '♠J', '♠9', '♦8', '♦7', '♦6', '♣8', '♣5']),
    '♠',
    { targetBid: 15, calledCard: cardById('♥A') },
  );
  assert.ok(
    kitaiGuarded.calledCardScore > kitaiUnguarded.calledCardScore + 1.0 &&
    kitaiGuarded.calledWinProb > kitaiUnguarded.calledWinProb,
    `Holding ♥2+♥K+♥Q must raise ♥A Deputy Kitai above bare voided ♥ (${kitaiGuarded.calledCardScore} vs ${kitaiUnguarded.calledCardScore})`,
  );

  // NT voids reduce Kitai expectation because Deputy Same-2 gets broken
  const ntNoVoidKitai = evaluateDeputyExpectation(
    cards(['♠A', '♠K', '♥A', '♥K', '♦Q', '♦8', '♣K', '♣9', '♣6', '♣4']),
    'NT',
    { targetBid: 15, calledCard: cardById('♣A') },
  );
  const ntTwoVoidKitai = evaluateDeputyExpectation(
    cards(['♠A', '♠K', '♠Q', '♠J', '♠9', '♠7', '♣K', '♣Q', '♣J', '♣4']),
    'NT',
    { targetBid: 15, calledCard: cardById('♣A') },
  );
  assert.ok(
    ntTwoVoidKitai.ntVoidPenalty > ntNoVoidKitai.ntVoidPenalty,
    `NT with ♥/♦ voids must carry higher ntVoidPenalty (${ntTwoVoidKitai.ntVoidPenalty} vs ${ntNoVoidKitai.ntVoidPenalty})`,
  );

  // 2) Discard optimization (捨て札): preserves Same-2s & avoids NT voids that wreck Deputy 2s
  const ntKittyHand10 = cards(['♠A', '♠K', '♠J', '♥A', '♥K', '♦9', '♦5', '♣8', '♣7', '♣2']);
  const ntOpenKitty2 = cards(['♦2', '♣Q']);
  const ntKittyEval = evaluateKittyChoices([...ntKittyHand10, ...ntOpenKitty2], 'NT', { bidNum: 15 });
  const ntBestDiscIds = ntKittyEval.best.candidate.cards.map((c: Card) => c.id);
  assert.ok(
    !ntBestDiscIds.includes('♣2') && !ntBestDiscIds.includes('♦2'),
    `NT discard must preserve '2's for Same-2 / Deputy expectation (discarded ${ntBestDiscIds.join(',')})`,
  );

  // Color discard on 14♠ avoids voiding ♥ when calling ♥A as Deputy (keeps a connector card) and keeps faces on low bid
  const colorKeepHand10 = cards(['♠A', '♠J', '♠K', '♠9', '♠6', '♣J', '♦7', '♦6', '♣5', '♥4']);
  const colorOpenKitty2 = cards(['♦Q', '♥2']);
  const colorKittyEval = evaluateKittyChoices([...colorKeepHand10, ...colorOpenKitty2], '♠', {
    bidNum: 14,
    calledCard: cardById('♥A'),
  });
  const bestDiscSet = new Set(colorKittyEval.best.candidate.cards.map((c: Card) => c.id));
  const kept10Ids = [...colorKeepHand10, ...colorOpenKitty2]
    .filter(c => !bestDiscSet.has(c.id))
    .map(c => c.id);
  assert.ok(
    kept10Ids.includes('♥2') || kept10Ids.includes('♥4'),
    `Color discard with call ♥A should retain at least one ♥ connector/2 rather than voiding Deputy suit (discarded ${[...bestDiscSet].join(',')})`,
  );

  // 3) Deputy call optimization (指名カード):
  // 3a) Prefers ♥A (where Nap holds ♥2+♥K+♥Q) over ♦A (bare/void)
  const callPrefHand = cards(['♠A', '♠J', '♣J', '♠9', '♠6', '♥K', '♥Q', '♥2', '♣6', '♣5']);
  const depSideEval = evaluateDeputyCallForBid(callPrefHand, '♠', { targetBid: 15 });
  assert.ok(
    depSideEval.best?.id === '♥Q' || depSideEval.best?.id === '♥A',
    `Deputy call should pick ♥Q or ♥A with ♥2+♥KQ Kitai (got ${depSideEval.best?.id})`,
  );
  // Check Side-Ace direct ranking when ♥Q is already held: ♥A MUST strictly outrank ♦A!
  const callSideCompareHand = cards(['♠A', '♠J', '♣J', '♥Q', '♠9', '♥K', '♥2', '♣6', '♣5', '♦8']);
  const sideCompareEval = evaluateDeputyCallForBid(callSideCompareHand, '♠', { targetBid: 15 });
  assert.equal(
    sideCompareEval.best?.id,
    '♥A',
    `When ♥Q is held, Kitai must pick ♥A (guarded by ♥2+♥K) over unguarded ♦A (got ${sideCompareEval.best?.id})`,
  );

  // 3b) When holding ♥A+♥2+♥Q with unguarded ♦, calling ♥K synergy beats bare ♦A
  const kingSynergyHand = cards(['♠A', '♠J', '♣J', '♥Q', '♠9', '♥A', '♥2', '♠6', '♣5', '♣4']);
  const kingSynergyEval = evaluateDeputyCallForBid(kingSynergyHand, '♠', { targetBid: 15 });
  const hkScore = kingSynergyEval.candidates.find((c: any) => c.id === '♥K')?.value ?? -99;
  const daScore = kingSynergyEval.candidates.find((c: any) => c.id === '♦A')?.value ?? -99;
  assert.ok(
    hkScore > daScore,
    `Holding ♥A+♥Q+♥2 with void ♦ must value ♥K synergy (${hkScore}) above blind void ♦A (${daScore})`,
  );

  // 3c) Dynamic ♥Q vs 正J: on 14♠ missing ♠J, 正J ranks higher than ♥Q; on 18♠ missing ♣J (with ♠J held? no missing ♥Q & holding ♠J+♣J), ♥Q stays top!
  const missingTrumpJHand = cards(['♠A', '♣J', '♠K', '♠9', '♠6', '♦K', '♦7', '♣5', '♥4', '♥3']);
  const low14CallEval = evaluateDeputyCallForBid(missingTrumpJHand, '♠', { targetBid: 14 });
  assert.equal(
    low14CallEval.best?.id,
    '♠J',
    `On 14♠ missing ♠J & ♥Q, Kitai must prioritize ♠J over ♥Q (got ${low14CallEval.best?.id})`,
  );
  const sweep18Hand = cards(['♠A', '♠J', '♣J', '♠A'.startsWith('♠') ? '♠K' : '♠K', '♠Q', '♠9', '♦A', '♦K', '♣A', '♥K']);
  const high18CallEval = evaluateDeputyCallForBid(sweep18Hand, '♠', { targetBid: 18 });
  assert.equal(
    high18CallEval.best?.id,
    '♥Q',
    `On 18♠ holding ♠A+♠J+♣J without ♥Q, must prioritize ♥Q against yoromeki snipe (got ${high18CallEval.best?.id})`,
  );

  // 4) Play Order optimization (切り順):
  // 4a) Spade contract Trick 0 MUST lead ♠A (Mighty) as a principle;
  //     Non-Spade contract (♥) calling ♥J unrevealed while holding 裏J (♦J) + ♥9 must NOT crash ♦J into Deputy's ♥J on Trick 0!
  const spadeTrick0Hand = cards(['♠A', '♠2', '♣J', '♠9', '♠6', '♦A', '♦K', '♥7', '♣5', '♣4']);
  const spadeTrick0Contract: Contract = {
    nap: 0,
    deputy: -1,
    solo: false,
    suit: '♠',
    num: 15,
    call: cardById('♠J'),
    revealedCall: false,
  };
  const spadeStyle = evaluateNapoleonPlayStyleLead({
    seat: 0,
    hand: spadeTrick0Hand,
    legal: spadeTrick0Hand,
    trick: [],
    trickNo: 0,
    contract: spadeTrick0Contract,
    playedCards: [],
    discardedKitty: [],
  });
  assert.equal(
    spadeStyle?.card?.id,
    '♠A',
    `Spade contract Trick 0 must lead ♠A (got ${spadeStyle?.card?.id})`,
  );
  const gmSpadeTrick0 = grandmasterChooseCard(
    0,
    spadeTrick0Hand,
    spadeTrick0Hand,
    [],
    0,
    spadeTrick0Contract,
    [0, 0, 0, 0, 0],
    0,
    [{}, {}, {}, {}, {}],
    null,
    new Set<string>(),
  );
  assert.equal(
    gmSpadeTrick0.id,
    '♠A',
    `Grandmaster Spade contract Trick 0 must lead ♠A (got ${gmSpadeTrick0.id})`,
  );

  const avoidCrashHand = cards(['♥2', '♦J', '♥9', '♥6', '♣A', '♣K', '♦7', '♠5', '♠4', '♣4']);
  const avoidCrashContract: Contract = {
    nap: 0,
    deputy: -1,
    solo: false,
    suit: '♥',
    num: 15,
    call: cardById('♥J'),
    revealedCall: false,
  };
  const crashStyle = evaluateNapoleonPlayStyleLead({
    seat: 0,
    hand: avoidCrashHand,
    legal: avoidCrashHand,
    trick: [],
    trickNo: 0,
    contract: avoidCrashContract,
    playedCards: [],
    discardedKitty: [],
  });
  assert.ok(
    crashStyle && crashStyle.style === 'trump_pull_for_deputy_j' && crashStyle.card.id !== '♦J',
    `When calling ♥J unrevealed and holding ♦J+♥9+♥2, evaluateNapoleonPlayStyleLead must pull with ♥9/♥6 rather than ♦J (got ${crashStyle?.card?.id})`,
  );
  const gmAvoidCrash = grandmasterChooseCard(
    0,
    avoidCrashHand,
    avoidCrashHand,
    [],
    0,
    avoidCrashContract,
    [0, 0, 0, 0, 0],
    0,
    [{}, {}, {}, {}, {}],
    null,
    new Set<string>(),
  );
  assert.ok(
    gmAvoidCrash.suit === '♥' && gmAvoidCrash.id !== '♦J' && gmAvoidCrash.id !== '♥2',
    `Grandmaster Color Nap calling ♥J unrevealed must lead ♥ spot (not ♦J collision!) on Trick 0 (got ${gmAvoidCrash.id})`,
  );

  // 4b) K+Q pull for unrevealed Side Ace Deputy on a normal 14NT bid
  const kqPull14Hand = cards(['♠A', '♥K', '♥Q', '♥7', '♦A', '♦8', '♣9', '♣6', '♠9', '♦4']);
  const kqPull14Contract: Contract = {
    nap: 0,
    deputy: -1,
    solo: false,
    suit: 'NT',
    num: 14,
    call: cardById('♥A'),
    revealedCall: false,
  };
  const kqPullStyle = evaluateNapoleonPlayStyleLead({
    seat: 0,
    hand: kqPull14Hand,
    legal: kqPull14Hand,
    trick: [],
    trickNo: 0,
    contract: kqPull14Contract,
    playedCards: [],
    discardedKitty: [],
  });
  assert.ok(
    kqPullStyle && kqPullStyle.style === 'sequence_kq_call_appeal' && kqPullStyle.card.id === '♥K',
    `14NT Nap holding ♥K+♥Q when calling ♥A unrevealed must lead ♥K to draw Deputy & keep ♥Q master (got ${kqPullStyle?.card?.id})`,
  );

  // 4c) 5th-seat Same-2 void-breaking bug fix: Ally played ♥2 on enemy ♥K, and 5th-seat Ally is void in ♥!
  //     Must recognize ♥2 gets broken by our void -> NOT locked -> ruff with ♠5 instead of smearing ♦10!
  const sameTwoVoidTrick: TrickEntry[] = [
    { seat: 1, card: cardById('♥9') }, // Enemy
    { seat: 3, card: cardById('♥K') }, // Enemy
    { seat: 2, card: cardById('♥2') }, // Ally (Nap's revealed Deputy) hoping Same-2 holds!
    { seat: 4, card: cardById('♥4') }, // Enemy
  ];
  const fifthAllyVoidHand = cards(['♠5', '♦10', '♣8', '♦4']);
  const fifthVoidCtx = {
    seat: 0, // Napoleon (Ally of seat 2)
    hand: fifthAllyVoidHand,
    legal: fifthAllyVoidHand,
    trick: sameTwoVoidTrick,
    trickNo: 2,
    contract: {
      nap: 0,
      deputy: 2,
      solo: false,
      suit: '♠' as const,
      num: 14,
      call: cardById('♥A'),
      revealedCall: true,
    },
    playedCards: cards(['♣A', '♣3', '♣4', '♣5', '♣6', '♦A', '♦3', '♦5', '♦6', '♦7']),
    discardedKitty: [],
    voids: [{ '♥': true }, {}, {}, {}, {}] as Record<string, boolean>[],
    points: [2, 1, 1, 0, 0],
    allianceKittyPoints: 0,
  };
  const lockCheckVoid = isCurrentWinnerLocked(fifthVoidCtx);
  assert.equal(
    lockCheckVoid.locked,
    false,
    `5th-seat Ally void on Same-2 ♥2 MUST NOT claim locked ally win (reason=${lockCheckVoid.reason})`,
  );
  const fifthDecision = decidePlayFromTrickAnalysis(fifthVoidCtx);
  assert.equal(
    fifthDecision?.card?.id,
    '♠5',
    `5th-seat Ally void when enemy holds ♥K over ally ♥2 must ruff with ♠5 rather than feed ♦10 into broken Same-2 (got ${fifthDecision?.card?.id})`,
  );

  // 5) Bidding incorporates Deputy Expectation ("機体/期待を加味した立ち")
  const highKitaiAnalysis = analyzeHandForBid(
    cards(['♠A', '♠K', '♠Q', '♠J', '♠9', '♥K', '♥Q', '♥2', '♦K', '♣5']),
    '♠',
    { sampleCount: 0 },
  );
  const lowKitaiAnalysis = analyzeHandForBid(
    cards(['♠A', '♠K', '♠Q', '♠J', '♠9', '♦8', '♦7', '♦6', '♣8', '♣5']),
    '♠',
    { sampleCount: 0 },
  );
  assert.ok(
    highKitaiAnalysis.points.deputyExpected > lowKitaiAnalysis.points.deputyExpected &&
    highKitaiAnalysis.bidOutcome.napExpected > lowKitaiAnalysis.bidOutcome.napExpected,
    `High-Kitai hand must evaluate higher deputyExpected & napExpected than low-Kitai hand (${highKitaiAnalysis.bidOutcome.napExpected} vs ${lowKitaiAnalysis.bidOutcome.napExpected})`,
  );

  // Keep variable unused lint clean
  assert.ok(baseSideAceHand.length === 10);
});

test('COM Audit Regression: Kitty secrecy, blunder thresholds, 17+ reveal safety, Trump-J pull, Call bidNum forwarding, Auction signals, & Fast Shard Merge', () => {
  // 1) Kitty secrecy: non-Napoleon must ONLY see face cards in discardedKitty, never buried spot cards like ♥2
  const mixedKitty = cards(['♥2', '♦K']);
  const privContract: Contract = {
    nap: 0,
    deputy: 2,
    solo: false,
    suit: '♠',
    num: 15,
    call: cardById('♥A'),
    revealedCall: false,
  };
  const allyViewKitty = visibleDiscardedKitty({ seat: 1, contract: privContract, discardedKitty: mixedKitty });
  assert.deepEqual(allyViewKitty.map(c => c.id), ['♦K'], 'Non-Napoleon sees revealed face kitty card ♦K but NOT spot ♥2');
  const napViewKitty = visibleDiscardedKitty({ seat: 0, contract: privContract, discardedKitty: mixedKitty });
  assert.deepEqual(napViewKitty.map(c => c.id), ['♥2', '♦K'], 'Napoleon sees all discarded kitty cards');

  const allySit = classifySituation({
    seat: 1,
    hand: cards(['♠K', '♥9', '♦8']),
    legal: cards(['♠K', '♥9', '♦8']),
    trick: [],
    trickNo: 4,
    contract: privContract,
    playedCards: [],
    discardedKitty: mixedKitty,
    voids: [{}, {}, {}, {}, {}],
    points: [4, 0, 0, 0, 0],
    allianceKittyPoints: 1,
  });
  assert.equal(allySit.sameTwoRemaining, 4, 'Non-Napoleon still counts ♥2 among 4 unseen twos');
  const napSit = classifySituation({
    seat: 0,
    hand: cards(['♠K', '♥9', '♦8']),
    legal: cards(['♠K', '♥9', '♦8']),
    trick: [],
    trickNo: 4,
    contract: privContract,
    playedCards: [],
    discardedKitty: mixedKitty,
    voids: [{}, {}, {}, {}, {}],
    points: [4, 0, 0, 0, 0],
    allianceKittyPoints: 1,
  });
  assert.equal(napSit.sameTwoRemaining, 3, 'Napoleon sees ♥2 in discardedKitty so only 3 twos remain');
  // removeRealisticUnseenKittyFromPool must never pick unseen FACE cards as hidden kitty
  const poolSample = cards(['♥Q', '♦J', '♣10', '♠6', '♥4', '♦3', '♣5', '♠8']);
  const poolCopy = poolSample.slice();
  removeRealisticUnseenKittyFromPool(poolCopy, 2, privContract, () => 0.25);
  const pickedKitty = poolSample.filter(c => !poolCopy.some(r => r.id === c.id));
  assert.equal(pickedKitty.length, 2);
  assert.ok(pickedKitty.every(c => !['10', 'J', 'Q', 'K', 'A'].includes(c.rank)), `Hidden kitty sampler must only remove non-face cards (got ${pickedKitty.map(c => c.id)})`);

  // 2) filterDominatedBlunders:
  //    2a) avoidAllTake MUST NOT activate below contract.num (e.g. napPts=16 on 18-bid)
  const mid18Contract: Contract = {
    nap: 0,
    deputy: 2,
    solo: false,
    suit: 'NT',
    num: 18,
    call: cardById('♥A'),
    revealedCall: true,
  };
  const napLead16 = filterDominatedBlunders({
    seat: 0,
    hand: cards(['♣A', '♣5', '♦4']),
    legal: cards(['♣A', '♣5', '♦4']),
    trick: [],
    trickNo: 7,
    contract: mid18Contract,
    playedCards: cards(['♣2']),
    discardedKitty: [],
    voids: [{}, {}, {}, {}, {}],
    points: [16, 0, 0, 0, 0],
    allianceKittyPoints: 0,
    currentNapPoints: 16,
  }, cards(['♣A', '♣5', '♦4']));
  assert.ok(napLead16.some(c => c.id === '♣A'), `At napPts=16 on 18-bid, avoidAllTake MUST NOT strip winning ♣A (kept ${napLead16.map(c => c.id)})`);

  //    2b) K+Q calling A unrevealed on 14NT with same-suit ♦7 must keep ♦K (Guard 0d exception) and prune ♦Q
  const kq14Hand = cards(['♠A', '♦K', '♦Q', '♦7', '♣5']);
  const kq14Contract: Contract = {
    nap: 0,
    deputy: -1,
    solo: false,
    suit: 'NT',
    num: 14,
    call: cardById('♦A'),
    revealedCall: false,
  };
  const kq14Pruned = filterDominatedBlunders({
    seat: 0,
    hand: kq14Hand,
    legal: kq14Hand,
    trick: [],
    trickNo: 0,
    contract: kq14Contract,
    playedCards: [],
    discardedKitty: [],
    voids: [{}, {}, {}, {}, {}],
    points: [0, 0, 0, 0, 0],
    allianceKittyPoints: 0,
  }, kq14Hand);
  assert.ok(kq14Pruned.some(c => c.id === '♦K') && !kq14Pruned.some(c => c.id === '♦Q'), `14NT K+Q+7 calling ♦A must keep ♦K and prune ♦Q (got ${kq14Pruned.map(c => c.id)})`);

  // 3) 17+ Deputy called-card reveal mandate & Round-2+ safety:
  //    On the 1st round of the called suit, a high-bid (17-20) Deputy MUST reveal unconditionally!
  //    On Round 2+ of that suit, hold back if risky behind (unseen higher card, enemy void + trumps, or unseen Same-2).
  const kCallContract: Contract = {
    nap: 0,
    deputy: 2,
    solo: false,
    suit: '♠',
    num: 18,
    call: cardById('♦K'),
    revealedCall: false,
  };
  const kDepHand = cards(['♦K', '♦5', '♠8', '♥6']);
  const alliance0PtLeadCtx = {
    seat: 2,
    hand: kDepHand,
    legal: cards(['♦K', '♦5']),
    trick: [{ seat: 1, card: cardById('♦4') }],
    trickNo: 1,
    contract: kCallContract,
    playedCards: [],
    discardedKitty: [],
    voids: [{}, {}, {}, {}, {}],
  };
  assert.equal(shouldDeputyRevealCalledCard17Plus(alliance0PtLeadCtx, cards(['♦K', '♦5']))?.id, '♦K', '1st round of ♦ on 18-bid: Deputy MUST reveal ♦K unconditionally even on Alliance lead');
  const nap0PtLeadUnseenAceCtx = {
    ...alliance0PtLeadCtx,
    trick: [{ seat: 0, card: cardById('♦4') }],
  };
  assert.equal(shouldDeputyRevealCalledCard17Plus(nap0PtLeadUnseenAceCtx, cards(['♦K', '♦5']))?.id, '♦K', '1st round of ♦ on 18-bid: Deputy MUST reveal ♦K unconditionally on Nap lead');
  assert.equal(
    grandmasterChooseCard(2, kDepHand, cards(['♦K', '♦5']), nap0PtLeadUnseenAceCtx.trick, 1, kCallContract, [0, 0, 0, 0, 0], 0, [{}, {}, {}, {}, {}], null, new Set()).id,
    '♦K',
    'grandmasterChooseCard must reveal ♦K unconditionally on 1st round of ♦ under 18-bid',
  );
  // On Round 2+ of ♦ (other ♦ already played, ♦A still unseen) -> hold back ♦K against unseen ♦A behind!
  const round2PlayedDia = cards(['♦6', '♦7', '♦8', '♦9', '♦10']);
  assert.equal(
    shouldDeputyRevealCalledCard17Plus({ ...nap0PtLeadUnseenAceCtx, trickNo: 2, playedCards: round2PlayedDia }, cards(['♦K', '♦5'])),
    null,
    'Round 2+ of ♦ on 18-bid 0-pt trick with ♦A unseen and enemies behind: Deputy should hold back ♦K',
  );
  assert.equal(
    shouldDeputyRevealCalledCard17Plus({ ...nap0PtLeadUnseenAceCtx, playedCards: [cardById('♦A')] }, cards(['♦K', '♦5']))?.id,
    '♦K',
    'When ♦A is already played (♦K is suit master), Deputy MUST reveal ♦K immediately',
  );
  assert.equal(
    shouldDeputyRevealCalledCard17Plus({ ...nap0PtLeadUnseenAceCtx, openKitty: [cardById('♦A')] }, cards(['♦K', '♦5']))?.id,
    '♦K',
    'When ♦A is confirmed with Napoleon in openKitty, Deputy MUST reveal ♦K immediately',
  );
  // Round 2+ and enemy already beat Nap with ♦A -> called spot ♦5 must NOT be thrown into a losing enemy trick!
  const spotCallContract: Contract = { ...kCallContract, call: cardById('♦5') };
  assert.equal(
    shouldDeputyRevealCalledCard17Plus(
      {
        seat: 2,
        hand: cards(['♦9', '♦5', '♠8', '♥6']),
        legal: cards(['♦9', '♦5']),
        trick: [{ seat: 0, card: cardById('♦6') }, { seat: 1, card: cardById('♦A') }],
        trickNo: 2,
        contract: spotCallContract,
        playedCards: cards(['♦2']),
        discardedKitty: [],
        voids: [{}, {}, {}, {}, {}],
      },
      cards(['♦9', '♦5']),
    ),
    null,
    'On Round 2+ when enemy already holds winning ♦A over Nap lead, Deputy holding ♦5+♦9 must NOT reveal ♦5 into losing trick',
  );
  // 1st round 18NT enemy probe -> MUST reveal ♦A unconditionally!
  const aceCallContract: Contract = { ...kCallContract, suit: 'NT', call: cardById('♦A') };
  const nt0PtProbePlay = chooseCardToPlay({
    seat: 2,
    hand: cards(['♦A', '♦5', '♠8', '♥6', '♣7', '♣8', '♥7', '♠7']),
    legal: cards(['♦A', '♦5']),
    trick: [{ seat: 1, card: cardById('♦4') }],
    trickNo: 2,
    contract: aceCallContract,
    playedCards: [],
    discardedKitty: [],
    voids: [{}, {}, {}, {}, {}],
    points: [0, 0, 0, 0, 0],
    allianceKittyPoints: 0,
    params: { ...defaultStrategy(), enableEndgameSearch: false },
  });
  assert.equal(nt0PtProbePlay?.id, '♦A', `18NT 1st round of ♦ MUST reveal ♦A unconditionally (got ${nt0PtProbePlay?.id})`);
  // Round 2+ of ♦ with confirmed void enemy + trumps remaining -> hold back ♦A
  assert.equal(
    shouldDeputyRevealCalledCard17Plus(
      {
        seat: 2,
        hand: cards(['♦A', '♦5', '♠8', '♥6']),
        legal: cards(['♦A', '♦5']),
        trick: [{ seat: 1, card: cardById('♦4') }],
        trickNo: 2,
        contract: { ...kCallContract, suit: '♥', call: cardById('♦A') },
        playedCards: [cardById('♦2')],
        discardedKitty: [],
        voids: [{}, {}, {}, { '♦': true }, {}],
      },
      cards(['♦A', '♦5']),
    ),
    null,
    'On 18♥ Round 2+ of ♦, Deputy holding ♦A+♦5 must pass ♦A when enemy seat 3 behind is known void in ♦ with trumps remaining',
  );

  // 4) Spade Trick-0 Mighty lead & non-Spade 正J/裏J anti-collision pull:
  // 4a) Color Napoleon Trick 0 on Spade contract holding ♠A MUST lead ♠A as a principle
  const pullJHand = cards(['♠A', '♠9', '♣J', '♦A', '♦K', '♥7', '♣5', '♣4', '♥3', '♦4']);
  const pullJContract: Contract = {
    nap: 0,
    deputy: -1,
    solo: false,
    suit: '♠',
    num: 15,
    call: cardById('♠J'),
    revealedCall: false,
  };
  const pullJPlay = chooseCardToPlay({
    seat: 0,
    hand: pullJHand,
    legal: pullJHand,
    trick: [],
    trickNo: 0,
    contract: pullJContract,
    playedCards: [],
    discardedKitty: [],
    voids: [{}, {}, {}, {}, {}],
    points: [0, 0, 0, 0, 0],
    allianceKittyPoints: 0,
    params: { ...defaultStrategy(), enableEndgameSearch: false },
  });
  assert.equal(pullJPlay?.id, '♠A', `Trick-0 Spade Nap holding ♠A must lead ♠A as a principle (got ${pullJPlay?.id})`);

  // 4b) Non-Spade (♥) Trick 0 calling ♥J unrevealed holding ♥9 + ♦J -> chooseCardToPlay picks ♥9 (not ♦J collision!)
  const heartPullJHand = cards(['♥9', '♦J', '♣A', '♣K', '♠7', '♦5', '♦4', '♣3', '♠4', '♥2']);
  const heartPullJContract: Contract = {
    nap: 0,
    deputy: -1,
    solo: false,
    suit: '♥',
    num: 15,
    call: cardById('♥J'),
    revealedCall: false,
  };
  const heartPullPlay = chooseCardToPlay({
    seat: 0,
    hand: heartPullJHand,
    legal: heartPullJHand,
    trick: [],
    trickNo: 0,
    contract: heartPullJContract,
    playedCards: [],
    discardedKitty: [],
    voids: [{}, {}, {}, {}, {}],
    points: [0, 0, 0, 0, 0],
    allianceKittyPoints: 0,
    params: { ...defaultStrategy(), enableEndgameSearch: false },
  });
  assert.equal(heartPullPlay?.id, '♥9', `Trick-0 ♥ Nap calling ♥J holding ♦J+♥9 must pull with ♥9 rather than ♦J (got ${heartPullPlay?.id})`);

  // 5) chooseDeputyCall at 18♠ missing ♥Q while holding ♠A+♠J+♣J excludes ♥Q yoromeki call and picks another valid unseen card
  const call18Hand = cards(['♠A', '♠J', '♣J', '♠K', '♠Q', '♠9', '♦A', '♦K', '♣A', '♥K']);
  const call18Kitty = cards(['♣3', '♦4']);
  const chosen18Call = chooseDeputyCall(
    call18Hand,
    call18Kitty,
    '♠',
    3,
    18,
    { ...defaultStrategy(), disableCallRollout: true } as any,
  );
  assert.notEqual(chosen18Call.id, '♥Q', `chooseDeputyCall at 18♠ must exclude ♥Q yoromeki call (got ${chosen18Call.id})`);
  assert.ok(
    !call18Hand.some(c => c.id === chosen18Call.id) && !call18Kitty.some(c => c.id === chosen18Call.id),
    `chooseDeputyCall at 18♠ must return a valid unseen card outside hand and kitty (got ${chosen18Call.id})`,
  );

  // 6) Auction intent & signal scoping:
  //    13♣ -> 15NT and 13♣ -> 15♣ must be C2 competition, not S4/S1 partner signals
  assert.equal(inferIntentFromBid({ num: 13, suit: '♣' }, { num: 15, suit: 'NT' }).intent, 'C2');
  assert.equal(inferIntentFromBid({ num: 13, suit: '♣' }, { num: 15, suit: '♣' }).intent, 'C2');
  assert.equal(inferIntentFromBid({ num: 13, suit: '♣' }, { num: 13, suit: 'NT' }).intent, 'S4');
  assert.equal(inferIntentFromBid({ num: 13, suit: '♣' }, { num: 14, suit: '♣' }).intent, 'S1');

  //    Third-party 13♦ -> 13♥ S2 exchange between seats 1 & 2 must NOT inflate seat 0's marginal ♠ hand into bidding 14♠
  const weakSpadeHand = cards(['♠J', '♠9', '♠6', '♣8', '♣4', '♥7', '♥4', '♦6', '♦3', '♠5']);
  const thirdPartyHistory = [
    { round: 1, seat: 1, num: 13, suit: '♦' },
    { round: 1, seat: 2, num: 13, suit: '♥' },
  ];
  const thirdPartySigs = extractReceivedSignals(thirdPartyHistory, 0, 1);
  assert.equal(thirdPartySigs[0]?.intent, 'S2');
  const thirdPartyDec = decideNextBid(
    weakSpadeHand,
    { num: 13, suit: '♥', player: 2, solo: false },
    determineRole(weakSpadeHand, defaultStrategy(), []),
    { ...defaultStrategy(), disableBidRollout: true } as any,
    thirdPartySigs,
    { bidHistory: thirdPartyHistory, mySeat: 0, openKitty: [], round: 1, minBid: 13 },
  );
  assert.equal(thirdPartyDec.type, 'PASS', `Marginal ♠ hand must NOT hijack opponent 13♦->13♥ S2 into 14♠ (got ${thirdPartyDec.num}${thirdPartyDec.suit})`);

  //    Fast-mode mergePlayShardResults never drops all moves when totalVisits < 12
  const fastMerged = mergePlayShardResults([
    { mode: 'crn', N: { '♠A': 2, '♥K': 1 }, W: { '♠A': 1.8, '♥K': 0.4 }, playableIds: ['♠A', '♥K'] },
    { mode: 'crn', N: { '♠A': 2, '♥K': 1 }, W: { '♠A': 1.7, '♥K': 0.5 }, playableIds: ['♠A', '♥K'] },
  ], cards(['♠A', '♥K']));
  assert.equal(fastMerged?.id, '♠A', 'Fast-mode shard merge with <12 visits must still pick strongest card instead of null');
});

test('Smear vs Future-Winner Balance & Aggressive Alliance Feeding: Deputy protects ♠J/♠K/connected-masters on ♠A while Alliance feeds whenever Nap has not locked the trick', () => {
  // 1) In ♠ stand (call = ♥Q, or revealed), Nap leads ♠A: Deputy holding [♠J, ♠4] MUST keep ♠J and play ♠4!
  const contractSpadeQ: Contract = {
    nap: 0,
    deputy: 2,
    solo: false,
    suit: '♠',
    num: 15,
    call: cardById('♥Q'),
    revealedCall: true,
  };
  const napMightyLead: TrickEntry[] = [{ seat: 0, card: cardById('♠A') }];
  const depJackHand = cards(['♠J', '♠4', '♦5', '♦6', '♣5', '♣7', '♥4', '♥7']);
  const depJackLegal = legalCardsFor(depJackHand, napMightyLead, 1);

  const prunedJack = getPrunedLegalForMCTS({
    seat: 2,
    hand: depJackHand,
    legal: depJackLegal,
    trick: napMightyLead,
    trickNo: 1,
    contract: contractSpadeQ,
    playedCards: [],
    discardedKitty: [],
    voids: [{}, {}, {}, {}, {}],
    points: [2, 0, 0, 0, 0],
    allianceKittyPoints: 0,
  });
  assert.deepEqual(prunedJack.map(c => c.id), ['♠4'], `getPrunedLegalForMCTS must never dump ♠J onto Nap's ♠A when ♠4 exists`);

  const gmJackChoice = grandmasterChooseCard(
    2,
    depJackHand,
    depJackLegal,
    napMightyLead,
    1,
    contractSpadeQ,
    [2, 0, 0, 0, 0],
    0,
    [{}, {}, {}, {}, {}],
    null,
    new Set(),
  );
  assert.equal(gmJackChoice.id, '♠4', `Deputy holding [♠J, ♠4] on Nap's ♠A must keep ♠J and play ♠4 (got ${gmJackChoice.id})`);

  const mctsJackChoice = chooseCardWithMCTS({
    seat: 2,
    hand: depJackHand,
    legal: depJackLegal,
    trick: napMightyLead,
    trickNo: 1,
    contract: contractSpadeQ,
    playedCards: [],
    discardedKitty: [],
    voids: [{}, {}, {}, {}, {}],
    bidHistory: [{ seat: 0, num: 15, suit: '♠' }],
    points: [2, 0, 0, 0, 0],
    allianceKittyPoints: 0,
    players: Array(5).fill({ handCount: 8 }),
    params: { ...defaultStrategy(), maxThinkTimeMs: 120 },
  });
  assert.equal(mctsJackChoice?.id, '♠4', `MCTS Deputy must NEVER dump ♠J onto Nap's ♠A when ♠4 is legal (got ${mctsJackChoice?.id})`);

  // 2) Void in ♠ holding [♠J, ♥10, ♥4]: keeps ♠J and smears dead loser ♥10 onto ♠A!
  const depVoidJackHand = cards(['♠J', '♥10', '♥4', '♦5', '♦6', '♣5', '♣7']);
  const gmVoidJackChoice = grandmasterChooseCard(
    2,
    depVoidJackHand,
    depVoidJackHand,
    napMightyLead,
    1,
    contractSpadeQ,
    [2, 0, 0, 0, 0],
    0,
    [{}, {}, { '♠': true }, {}, {}],
    null,
    new Set(),
  );
  assert.equal(gmVoidJackChoice.id, '♥10', `Void Deputy holding [♠J, ♥10, ♥4] must keep ♠J and feed loser ♥10 (got ${gmVoidJackChoice.id})`);

  // 3) 18♠ stand (call = ♥Q, non-clinching), Nap leads ♠A: Deputy holding [♠K, ♠4] keeps trump master ♠K!
  const contract18SpadeQ: Contract = { ...contractSpadeQ, num: 18 };
  const depTrumpKHand = cards(['♠K', '♠4', '♦5', '♦6', '♣5', '♣7', '♥4', '♥7']);
  const gmTrumpKChoice = grandmasterChooseCard(
    2,
    depTrumpKHand,
    legalCardsFor(depTrumpKHand, napMightyLead, 1),
    napMightyLead,
    1,
    contract18SpadeQ,
    [2, 0, 0, 0, 0],
    0,
    [{}, {}, {}, {}, {}],
    null,
    new Set(),
  );
  assert.equal(gmTrumpKChoice.id, '♠4', `18♠ Deputy holding [♠K, ♠4] on Nap's ♠A must preserve future trump master ♠K (got ${gmTrumpKChoice.id})`);

  // 4) 18♠ stand, void Deputy holding connected [♦A, ♦K, ♦4] + [♥10, ♥4] keeps connected master ♦K and feeds ♥10!
  const depConnectedAKHand = cards(['♦A', '♦K', '♦4', '♥10', '♥4', '♣5', '♣7']);
  const gmConnectedChoice = grandmasterChooseCard(
    2,
    depConnectedAKHand,
    depConnectedAKHand,
    napMightyLead,
    1,
    contract18SpadeQ,
    [2, 0, 0, 0, 0],
    0,
    [{}, {}, { '♠': true }, {}, {}],
    null,
    new Set(),
  );
  assert.equal(gmConnectedChoice.id, '♥10', `Deputy holding connected [♦A, ♦K] must protect ♦K and feed loser ♥10 (got ${gmConnectedChoice.id})`);

  // 5) Alliance Aggressive Point Attachment:
  //    (a) 3rd-seat Alliance (revealed ally winning with ♦K, Nap behind NOT void in ♦): must feed dead ♣10!
  const allianceRevContract: Contract = {
    nap: 0,
    deputy: 1,
    solo: false,
    suit: '♠',
    num: 14,
    call: cardById('♠A'),
    revealedCall: true,
  };
  const allyDiaKTrick: TrickEntry[] = [
    { seat: 1, card: cardById('♦5') },
    { seat: 2, card: cardById('♦K') },
  ];
  const allianceSmearHand = cards(['♣10', '♣4', '♥4', '♥6', '♠5', '♠6', '♥7']);
  const gmAllyMidFeed = grandmasterChooseCard(
    3,
    allianceSmearHand,
    allianceSmearHand,
    allyDiaKTrick,
    2,
    allianceRevContract,
    [2, 0, 1, 0, 0],
    0,
    [{}, {}, {}, { '♦': true }, {}],
    null,
    new Set(['♦2']),
  );
  assert.equal(gmAllyMidFeed.id, '♣10', `3rd-seat Alliance on ally ♦K (Nap not locked/void) must attach loser ♣10 (got ${gmAllyMidFeed.id})`);

  //    (b) After Nap ALREADY played ♦4 and lost to revealed ally's ♦9 -> Alliance smears dead ♣10!
  const napLostDiaTrick: TrickEntry[] = [
    { seat: 0, card: cardById('♦4') },
    { seat: 1, card: cardById('♦6') },
    { seat: 2, card: cardById('♦9') },
  ];
  const gmAllyAfterNap = grandmasterChooseCard(
    3,
    allianceSmearHand,
    allianceSmearHand,
    napLostDiaTrick,
    2,
    allianceRevContract,
    [2, 0, 1, 0, 0],
    0,
    [{}, {}, {}, { '♦': true }, {}],
    null,
    new Set(),
  );
  assert.equal(gmAllyAfterNap.id, '♣10', `Once Nap already played ♦4 and lost to ally's ♦9, Alliance must attach loser ♣10 (got ${gmAllyAfterNap.id})`);

  //    (c) Pre-reveal Alliance with standard uniform-ish deputyProbs (seat 2 winning with ♦K in 3rd seat, Nap not void):
  //        attaches dead loser ♣10!
  const allianceUnrevContract: Contract = { ...allianceRevContract, revealedCall: false, call: cardById('♥A') };
  const gmPreRevealMidFeed = grandmasterChooseCard(
    3,
    allianceSmearHand,
    allianceSmearHand,
    allyDiaKTrick,
    2,
    allianceUnrevContract,
    [2, 0, 1, 0, 0],
    0,
    [{}, {}, {}, { '♦': true }, {}],
    null,
    new Set(),
    [0, 0.35, 0.31, 0, 0.34],
  );
  assert.equal(gmPreRevealMidFeed.id, '♣10', `Pre-reveal Alliance with low/normal deputyProb on ally ♦K must attach dead loser ♣10 (got ${gmPreRevealMidFeed.id})`);

  //    (d) Guardrail: when Nap behind IS known void in ♦ (high ruff risk) on ♦K, Alliance withholds ♣10!
  const gmNapVoidGuard = grandmasterChooseCard(
    3,
    allianceSmearHand,
    allianceSmearHand,
    allyDiaKTrick,
    2,
    allianceRevContract,
    [2, 0, 1, 0, 0],
    0,
    [{ '♦': true }, {}, {}, { '♦': true }, {}],
    null,
    new Set(),
  );
  assert.notEqual(gmNapVoidGuard.id, '♣10', `When Nap behind is KNOWN VOID in ♦ and can ruff ♦K, Alliance must NOT feed ♣10 (got ${gmNapVoidGuard.id})`);
});

test('1. ♥Q Deputy Call Reduction: 14-16 bids with ♠A + missing major/Ace prefer missing honor/Ace over ♥Q; 18+ sweeps keep ♥Q', () => {
  // Color 15♥ holding ♠A + ♥A + ♥K + ♥9 + ♥6 + ♦A + ♣Q + ♣5 + ♠8 + ♠4 (missing ♥J, ♦J, ♣A)
  const color15Hand = cards(['♠A', '♥A', '♥K', '♥9', '♥6', '♦A', '♣Q', '♣5', '♠8', '♠4']);
  const color15Call = evaluateDeputyCallForBid(color15Hand, '♥', { targetBid: 15 });
  assert.notEqual(
    color15Call.best?.id,
    '♥Q',
    `15♥ holding ♠A while missing ♥J/♦J/♣A must prefer missing major honor/Ace over ♥Q (got ${color15Call.best?.id})`,
  );

  // NT 15 holding ♠A + ♦A + ♦K + ♦7 + ♥K + ♥5 + ♣Q + ♣8 + ♣4 + ♠9 (missing ♣A and ♥A)
  const nt15Hand = cards(['♠A', '♦A', '♦K', '♦7', '♥K', '♥5', '♣Q', '♣8', '♣4', '♠9']);
  const nt15Call = evaluateDeputyCallForBid(nt15Hand, 'NT', { targetBid: 15 });
  assert.notEqual(
    nt15Call.best?.id,
    '♥Q',
    `15NT holding ♠A while missing ♣A/♥A must call a missing Side Ace over ♥Q (got ${nt15Call.best?.id})`,
  );

  // 18+ sweep missing ♥Q but holding all major trumps (♠J + ♣J + ♠A) still guards against yoromeki with ♥Q
  const sweep18Hand = cards(['♠A', '♠J', '♣J', '♠K', '♠Q', '♠9', '♦A', '♦K', '♣A', '♣7']);
  const sweep18Call = evaluateDeputyCallForBid(sweep18Hand, '♠', { targetBid: 18 });
  assert.equal(sweep18Call.best?.id, '♥Q', `18+ sweep holding ♠A+正J+裏J keeps ♥Q call (got ${sweep18Call.best?.id})`);
});

test('2. Same-2 Conservation: preserves non-Ace 2 on follow when faces remain unseen, avoids pointless 2 dump in 5th seat, and holds Trap-2 early', () => {
  const contract: Contract = {
    nap: 0,
    deputy: 3,
    solo: false,
    suit: '♠',
    num: 14,
    call: cardById('♠A'),
    revealedCall: true,
  };

  // (a) pickWeakestNonCovering preserves ♦2 when ♦6 is available and ♦A/faces remain unseen
  const followHand = cards(['♦2', '♦6', '♦K', '♣5', '♥7']);
  const weakest = pickWeakestNonCovering({
    seat: 1,
    hand: followHand,
    legal: cards(['♦2', '♦6', '♦K']),
    trick: [{ seat: 0, card: cardById('♦Q') }],
    trickNo: 2,
    contract,
    playedCards: [],
    discardedKitty: [],
  }, 3010);
  assert.equal(weakest?.id, '♦6', `pickWeakestNonCovering must conserve ♦2 and duck with ♦6 (got ${weakest?.id})`);

  // (b) 5th-seat free 0-pt trick: holding ♦9 and ♦2 against ♦5, wins with ♦9 instead of dumping ♦2!
  const fifthTrick: TrickEntry[] = [
    { seat: 1, card: cardById('♦5') },
    { seat: 2, card: cardById('♦4') },
    { seat: 3, card: cardById('♦3') },
    { seat: 4, card: cardById('♦7') },
  ];
  const napFifthHand = cards(['♦9', '♦2', '♠Q', '♠6', '♥5', '♣6', '♣5']);
  const fifthChoice = grandmasterChooseCard(
    0,
    napFifthHand,
    cards(['♦9', '♦2']),
    fifthTrick,
    1,
    contract,
    [0, 0, 0, 0, 0],
    0,
    [{}, {}, {}, {}, {}],
    null,
    new Set(['♣A', '♣K', '♣Q', '♣J', '♣10']),
  );
  assert.equal(fifthChoice.id, '♦9', `5th-seat Napoleon must take free 0-pt trick with ♦9 instead of burning ♦2 (got ${fifthChoice.id})`);

  // (c) Trap-Hold vs Lead: non-Deputy holding 2 + spot with no A/K early (trick 1..3) evaluates TRAP_HOLD_OVER_LEAD
  const trapHand = cards(['♠A', '♠9', '♠7', '♠4', '♥7', '♥2', '♦8', '♦5', '♣6']);
  const seq = evaluateColorTrumpVsSideTwo({
    seat: 0,
    hand: trapHand,
    contract,
    trickNo: 1,
    voids: [{}, {}, {}, {}, {}],
    seenIds: new Set(['♣A', '♣K', '♣Q', '♣J', '♣10']),
    isNap: true,
    isDeputy: false,
    myTrumpCount: 4,
    unseenTrumps: 9,
    hasTrumpJ: false,
    hasSameColorJ: false,
    hasTrumpA: true,
    sideMasters: 0,
    napNeed: 11,
    suitCounts: { '♠': 4, '♥': 2, '♦': 2, '♣': 1 },
    unknownKittyCount: 0,
  });
  assert.equal(seq['♥']?.pattern, 'TRAP_HOLD_OVER_LEAD', `Napoleon holding ♥7+♥2 without ♥A/♥K must flag TRAP_HOLD_OVER_LEAD (got ${seq['♥']?.pattern})`);
});

test('3. Deputy Return to Napoleon (Color & NT): pushes safe winners/2 first, then returns trump/Nap-void in Color and Nap strong suit in NT', () => {
  // (a) Color Deputy with safe promoted ♦K (♦A out, 0 voids) cashes ♦K FIRST; without safe side winners returns trump to Nap!
  const colorContract: Contract = {
    nap: 0,
    deputy: 2,
    solo: false,
    suit: '♠',
    num: 15,
    call: cardById('♠A'),
    revealedCall: true,
  };
  const depCashFirstHand = cards(['♦K', '♠6', '♣7', '♣5', '♥8', '♥6', '♥4']);
  const depCashChoice = grandmasterChooseCard(
    2,
    depCashFirstHand,
    depCashFirstHand,
    [],
    2,
    colorContract,
    [2, 0, 1, 0, 0],
    0,
    [{}, {}, {}, {}, {}],
    null,
    new Set(['♦A', '♦3', '♦4', '♦5', '♦7', '♠3', '♠4']),
  );
  assert.equal(depCashChoice.id, '♦K', `Color Deputy must cash safe promoted ♦K first before returning lead (got ${depCashChoice.id})`);

  const depReturnTrumpHand = cards(['♠6', '♣7', '♣5', '♥8', '♥6', '♥4']);
  const depReturnChoice = grandmasterChooseCard(
    2,
    depReturnTrumpHand,
    depReturnTrumpHand,
    [],
    2,
    colorContract,
    [2, 0, 2, 0, 0],
    0,
    [{}, {}, {}, {}, {}],
    null,
    new Set(['♦A', '♦3', '♦4', '♦5', '♦7', '♠3', '♠4']),
  );
  assert.equal(depReturnChoice.id, '♠6', `Once safe side winners are pushed, Color Deputy must return trump ♠6 to Napoleon (got ${depReturnChoice.id})`);

  // (b) NT Deputy returns Nap's AK-signaled suit after safe masters are exhausted
  const ntContract: Contract = { ...colorContract, suit: 'NT', call: cardById('♣K') };
  const ntDepReturnHand = cards(['♥Q', '♥6', '♣7', '♣5', '♦8', '♦4']);
  const ntDepChoice = grandmasterChooseCard(
    2,
    ntDepReturnHand,
    ntDepReturnHand,
    [],
    2,
    ntContract,
    [2, 0, 1, 0, 0],
    0,
    [{}, {}, {}, {}, {}],
    null,
    new Set(['♥K', '♥3', '♥4', '♥5', '♥7', '♠2', '♦2', '♣2']),
    undefined,
    false,
    { '♥': 95, '♣': 0, '♦': -40, '♠': -40 },
  );
  assert.equal(ntDepChoice.suit, '♥', `NT Deputy without safe masters must return Nap's signaled suit ♥ (got ${ntDepChoice.id})`);
});

test('4. Early Alliance Face-Card Pressure: plays touching 10/J/Q or steps up before Napoleon on weak early 0-pt tricks to force trumps/honors', () => {
  const contract: Contract = {
    nap: 0,
    deputy: 2,
    solo: false,
    suit: '♠',
    num: 14,
    call: cardById('♠A'),
    revealedCall: true,
  };
  // Seat 1 (Alliance) holds ♦6 winning Trick 2 (0 pts); Seat 3 (Alliance) sits BEFORE Seat 0 (Napoleon, 5th seat)
  // and holds [♦J, ♦10, ♦4, ♣5, ♥6, ♥4]. Instead of ducking ♦4 (letting Nap win cheaply or duck 0pt),
  // Alliance upgrades with ♦10 to put +1pt on the trick and force Napoleon's ♦A/♦K or trump!
  const earlyTrickBeforeNap: TrickEntry[] = [
    { seat: 1, card: cardById('♦6') },
    { seat: 2, card: cardById('♦3') },
  ];
  const allyPressureHand = cards(['♦J', '♦10', '♦4', '♣5', '♥6', '♥4', '♠4']);
  const allyStepUp = grandmasterChooseCard(
    3,
    allyPressureHand,
    cards(['♦J', '♦10', '♦4']),
    earlyTrickBeforeNap,
    2,
    contract,
    [2, 0, 0, 0, 0],
    0,
    [{}, {}, {}, {}, {}],
    null,
    new Set(['♣A', '♣K', '♣Q', '♣J', '♣10', '♦2']),
  );
  assert.ok(
    allyStepUp.id === '♦10' || allyStepUp.id === '♦J',
    `Early Alliance before Napoleon on weak 0-pt ally trick must apply face pressure ♦10/♦J rather than passive ♦4 (got ${allyStepUp.id})`,
  );
});

test('5. Napoleon Strong-to-Weak Suit Order: pulls trumps strictly top-down (正J -> 裏J [when 正J seen/held] -> safe 切札A -> connected K+Q) and NT KQJ top-down', () => {
  const colorContract: Contract = {
    nap: 0,
    deputy: 2,
    solo: false,
    suit: '♥',
    num: 15,
    call: cardById('♠A'),
    revealedCall: true,
  };
  // (a) Holding 裏J (♦J) when 正J (♥J) was already played, plus ♥K, ♥Q, ♥8 -> pulls ♦J FIRST!
  const handWithUraJ = cards(['♦J', '♥K', '♥Q', '♥8', '♣6', '♠5', '♦4']);
  const leadUraJ = grandmasterChooseCard(
    0,
    handWithUraJ,
    handWithUraJ,
    [],
    2,
    colorContract,
    [2, 0, 0, 0, 0],
    0,
    [{}, {}, {}, {}, {}],
    null,
    new Set(['♥J', '♥2', '♥3', '♥4', '♥5']),
  );
  assert.equal(leadUraJ.id, '♦J', `Once 正J is gone, Napoleon must lead 裏J (♦J) top-down first (got ${leadUraJ.id})`);

  // (b) Holding ♥K + ♥Q + ♥8 (when 正J/裏J/♥A are out/unseen and ♥2 is seen) -> pulls ♥K before ♥8!
  const handWithConnectedKQ = cards(['♥K', '♥Q', '♥8', '♥5', '♣6', '♠5', '♦4']);
  const leadKQ = grandmasterChooseCard(
    0,
    handWithConnectedKQ,
    handWithConnectedKQ,
    [],
    2,
    colorContract,
    [2, 0, 0, 0, 0],
    0,
    [{}, {}, {}, {}, {}],
    null,
    new Set(['♥J', '♦J', '♥A', '♥2', '♥3']),
  );
  assert.equal(leadKQ.id, '♥K', `Napoleon holding connected ♥K+♥Q+♥8 must pull top-down with ♥K (got ${leadKQ.id})`);

  // (c) NT Napoleon holding ♦K + ♦Q + ♦J + ♦4 (♦A seen or held) leads ♦K top-down rather than ♦4
  const ntContract: Contract = { ...colorContract, suit: 'NT', call: cardById('♣A') };
  const ntKQJHand = cards(['♦K', '♦Q', '♦J', '♦4', '♣6', '♠5', '♥7']);
  const ntTopDown = grandmasterChooseCard(
    0,
    ntKQJHand,
    ntKQJHand,
    [],
    2,
    ntContract,
    [3, 0, 0, 0, 0],
    0,
    [{}, {}, {}, {}, {}],
    null,
    new Set(['♦A', '♦2', '♣2', '♥2', '♠2']),
  );
  assert.equal(ntTopDown.id, '♦K', `NT Napoleon holding promoted ♦K+♦Q+♦J+♦4 must cash top-down ♦K (got ${ntTopDown.id})`);
});

test('6. Late-game Deputy ♠A escape onto winning ally to avoid future ♥Q snipe (case-by-case in last 2-3 tricks, never early)', () => {
  const contract: Contract = {
    nap: 0,
    deputy: 2,
    solo: false,
    suit: '♠',
    num: 15,
    call: cardById('♠K'),
    revealedCall: true,
  };
  const fifthSeatNapWinningTrick: TrickEntry[] = [
    { seat: 3, card: cardById('♦5') },
    { seat: 4, card: cardById('♦7') },
    { seat: 0, card: cardById('♠8') },
    { seat: 1, card: cardById('♦6') },
  ];

  // (a) Early guard: trickNo <= 5 (e.g. trickNo = 5 with 5 cards) MUST NEVER overtake Nap's winning trick!
  const earlyHand = cards(['♠A', '♣4', '♣6', '♥4', '♦3']);
  const earlyEval = evaluateDeputyMightyEscapeOnAllyWin({
    seat: 2,
    hand: earlyHand,
    legal: cards(['♠A', '♣4', '♣6', '♥4', '♦3']),
    trick: fifthSeatNapWinningTrick,
    trickNo: 5,
    contract,
    playedCards: [],
    voids: [{}, {}, { '♦': true }, {}, {}],
    points: [6, 1, 1, 1, 0],
    allianceKittyPoints: 0,
  });
  assert.equal(earlyEval.allowCandidate, false, 'Must NEVER allow ♠A overtake on ally win at trickNo <= 5');
  assert.equal(earlyEval.shouldOvertakeNow, false);
  const earlyPruned = getPrunedLegalForMCTS({
    seat: 2,
    hand: earlyHand,
    legal: earlyHand,
    trick: fifthSeatNapWinningTrick,
    trickNo: 5,
    contract,
    playedCards: [],
    voids: [{}, {}, { '♦': true }, {}, {}],
    points: [6, 1, 1, 1, 0],
    allianceKittyPoints: 0,
  });
  assert.equal(earlyPruned.some(c => c.id === '♠A'), false, 'getPrunedLegalForMCTS must keep stripping ♠A at trickNo <= 5');

  // (b) ♥Q already seen OR all enemies ♥-void -> MUST NOT overtake even at trickNo = 8
  const lateHandLoser = cards(['♠A', '♣4']);
  const hqSeenEval = evaluateDeputyMightyEscapeOnAllyWin({
    seat: 2,
    hand: lateHandLoser,
    legal: lateHandLoser,
    trick: fifthSeatNapWinningTrick,
    trickNo: 8,
    contract,
    playedCards: cards(['♥Q']),
    voids: [{}, {}, { '♦': true }, {}, {}],
    points: [10, 2, 2, 0, 0],
    allianceKittyPoints: 0,
  });
  assert.equal(hqSeenEval.allowCandidate, false, 'Must NOT overtake once ♥Q is already seen');
  const allVoidEval = evaluateDeputyMightyEscapeOnAllyWin({
    seat: 2,
    hand: lateHandLoser,
    legal: lateHandLoser,
    trick: fifthSeatNapWinningTrick,
    trickNo: 8,
    contract,
    playedCards: [],
    voids: [{}, { '♥': true }, { '♦': true }, { '♥': true }, { '♥': true }],
    points: [10, 2, 2, 0, 0],
    allianceKittyPoints: 0,
  });
  assert.equal(allVoidEval.allowCandidate, false, 'Must NOT overtake when all enemies are known void in ♥');

  // (c) trickNo = 8 (remTricks = 2): ♥Q unseen, 5th seat safe, allyPts >= 1 -> Deputy cashes ♠A over ♦K/♣4 to escape Trick-9 ♥Q!
  const lateHandWithFace = cards(['♠A', '♦K']);
  const trick8Trick: TrickEntry[] = [
    { seat: 3, card: cardById('♣5') },
    { seat: 4, card: cardById('♣7') },
    { seat: 0, card: cardById('♠Q') },
    { seat: 1, card: cardById('♣6') },
  ];
  const playedTricks8 = cards([
    '♦A', '♦K', '♦J', '♦10', '♦Q', '♦9', '♦8', '♦7', '♦6', '♦5', '♦4', '♦3', '♦2',
    '♣A', '♣K', '♣Q', '♣J', '♣10', '♣9', '♣8', '♣4', '♣3', '♣2',
    '♥A', '♥K', '♥J', '♥10', '♥9', '♥8', '♥7', '♥6', '♥5', '♥4', '♥3', '♥2',
    '♠J', '♠10', '♠9', '♠7', '♠6', '♠5', '♠4', '♠3', '♠2',
  ]).filter(c => c.id !== '♦K' && c.id !== '♣5' && c.id !== '♣7' && c.id !== '♣6' && c.id !== '♠Q');

  const escapePlay8 = chooseCardToPlay({
    seat: 2,
    hand: lateHandWithFace,
    legal: lateHandWithFace,
    trick: trick8Trick,
    trickNo: 8,
    contract,
    playedCards: playedTricks8,
    discardedKitty: [],
    voids: [{}, {}, { '♣': true }, {}, {}],
    points: [10, 2, 1, 0, 0],
    allianceKittyPoints: 0,
    params: { ...defaultStrategy(), enableEndgameSearch: false },
  });
  assert.equal(escapePlay8?.id, '♠A', `trickNo=8 Deputy holding [♠A, ♦K] must cash ♠A safely to escape Trick-9 ♥Q (got ${escapePlay8?.id})`);

  const escapeMcts8 = chooseCardWithMCTS({
    seat: 2,
    hand: lateHandWithFace,
    legal: lateHandWithFace,
    trick: trick8Trick,
    trickNo: 8,
    contract,
    playedCards: playedTricks8,
    discardedKitty: [],
    voids: [{}, {}, { '♣': true }, {}, {}],
    points: [10, 2, 1, 0, 0],
    allianceKittyPoints: 0,
    params: { ...defaultStrategy(), maxThinkTimeMs: 350 },
  });
  assert.equal(escapeMcts8?.id, '♠A', `MCTS+Endgame at trickNo=8 must choose ♠A over ♦K to avoid losing ♠A to ♥Q on Trick 9 (got ${escapeMcts8?.id})`);

  // (d) trickNo = 7 (remTricks = 3) case-by-case:
  //   d1) Deputy (seat 1, right after Nap seat 0 -> nextNapLeadPutsEnemiesBehind=true) with [♠A, ♦4, ♣5] (0 other winners) on 1pt trick -> escapes now!
  const trick7OrderBeforeEnemies: TrickEntry[] = [
    { seat: 2, card: cardById('♥5') },
    { seat: 3, card: cardById('♥K') },
    { seat: 4, card: cardById('♥4') },
    { seat: 0, card: cardById('♠9') },
  ];
  const contractSeat1Dep: Contract = { ...contract, deputy: 1, call: cardById('♠9') };
  const hand7NoWin = cards(['♠A', '♦4', '♣5']);
  const seen7 = new Set(['♠9', '♥5', '♥K', '♥4', '♠2', '♣2', '♦2', '♥2']);
  const gm7Escape = grandmasterChooseCard(
    1,
    hand7NoWin,
    hand7NoWin,
    trick7OrderBeforeEnemies,
    7,
    contractSeat1Dep,
    [10, 1, 2, 0, 0],
    0,
    [{}, { '♥': true }, {}, {}, {}],
    null,
    seen7,
  );
  assert.equal(gm7Escape.id, '♠A', `trickNo=7 Deputy sitting before enemies on Trick 8 with 0 other winners must cash ♠A safely now (got ${gm7Escape.id})`);

  //   d2) Deputy (seat 4 = Nap's 上家) holding 2 other trumps [♠A, ♠J, ♠8] at trickNo=7 -> holds ♠A and feeds/ducks ♠8 to earn more tricks!
  const contractSeat4Dep: Contract = { ...contract, deputy: 4, call: cardById('♠J') };
  const trick7NapBeforeDep: TrickEntry[] = [
    { seat: 0, card: cardById('♠K') },
    { seat: 1, card: cardById('♠3') },
    { seat: 2, card: cardById('♠4') },
    { seat: 3, card: cardById('♠5') },
  ];
  const hand7MultiWin = cards(['♠A', '♠J', '♠8']);
  const gm7Hold = grandmasterChooseCard(
    4,
    hand7MultiWin,
    hand7MultiWin,
    trick7NapBeforeDep,
    7,
    contractSeat4Dep,
    [10, 2, 0, 0, 1],
    0,
    [{}, {}, {}, {}, {}],
    null,
    new Set(['♠K', '♠3', '♠4', '♠5']),
  );
  assert.notEqual(gm7Hold.id, '♠A', `trickNo=7 Deputy holding 2 other trumps [♠A, ♠J, ♠8] at Nap's 上家 must hold ♠A to maximize tricks (got ${gm7Hold.id})`);

  // (e) Behind-seat ♥Q unsafe (!mightySafeNow) OR All-Take 20pt bust risk -> MUST NOT overtake!
  const unsafe4thSeatTrick: TrickEntry[] = [
    { seat: 4, card: cardById('♣5') },
    { seat: 0, card: cardById('♠Q') },
    { seat: 1, card: cardById('♣7') },
  ];
  const unsafeEval = evaluateDeputyMightyEscapeOnAllyWin({
    seat: 2,
    hand: lateHandLoser,
    legal: lateHandLoser,
    trick: unsafe4thSeatTrick,
    trickNo: 8,
    contract,
    playedCards: [],
    voids: [{}, {}, { '♣': true }, {}, {}], // seat 3 behind seat 2 is NOT void in ♥!
    points: [10, 2, 1, 0, 0],
    allianceKittyPoints: 0,
  });
  assert.equal(unsafeEval.allowCandidate, false, 'Must NOT overtake with ♠A when ♥Q-eligible enemy sits behind in THIS trick');

  const allTakeBustEval = evaluateDeputyMightyEscapeOnAllyWin({
    seat: 2,
    hand: lateHandLoser,
    legal: lateHandLoser,
    trick: trick8Trick, // has 1 face (♠Q) -> napPts(18) + 1 + 1(♠A) = 20 bust!
    trickNo: 8,
    contract: { ...contract, num: 14 },
    playedCards: [],
    voids: [{}, {}, { '♣': true }, {}, {}],
    points: [16, 0, 2, 0, 0], // allyPts === 0
    allianceKittyPoints: 0,
  });
  assert.equal(allTakeBustEval.allowCandidate, false, 'Must NOT overtake with ♠A when doing so risks 20-pt All-Take bust');
});

test('7. Color Napoleon Early Lead Discipline: avoids weak side-suit spot leads (♣4/♥4) when safe trumps or strong side honors exist', () => {
  const contract: Contract = {
    nap: 0,
    deputy: 2,
    solo: false,
    suit: '♠',
    num: 14,
    call: cardById('♥A'),
    revealedCall: false,
  };

  // (a) 3 medium trumps [♠K, ♠9, ♠5] (!napTrumpHuntPhase) + ♦A + weak side spot suits [♥7, ♥4, ♣6, ♣3, ♦5, ♠2]
  //     Must pull trump (♠K/♠9/♠5) or cash ♦A — NEVER open weak ♥4/♣3!
  const medTrumpHand = cards(['♠K', '♠9', '♠5', '♠2', '♦A', '♦5', '♥7', '♥4', '♣6', '♣3']);
  const gmMedTrump = grandmasterChooseCard(
    0, medTrumpHand, medTrumpHand, [], 1, contract, [2, 0, 0, 0, 0], 0, [{}, {}, {}, {}, {}], null, new Set(['♣2', '♦2', '♥2']),
  );
  const frMedTrump = grandmasterChooseCard(
    0, medTrumpHand, medTrumpHand, [], 1, contract, [2, 0, 0, 0, 0], 0, [{}, {}, {}, {}, {}], null, new Set(['♣2', '♦2', '♥2']),
    undefined, true,
  );
  assert.ok(
    gmMedTrump.suit === '♠' || gmMedTrump.id === '♦A',
    `grandmaster Color Nap must NOT lead weak side spot with 3 trumps + ♦A (got ${gmMedTrump.id})`,
  );
  assert.ok(
    frMedTrump.suit === '♠' || frMedTrump.id === '♦A',
    `fastRollout Color Nap must NOT lead weak side spot with 3 trumps + ♦A (got ${frMedTrump.id})`,
  );

  // (b) Cross-ruff posture (2 trumps [♠8, ♠6] + ♦ void + strong side ♥K-Q-J-5 + weak ♣6-4)
  //     Must lead strong ♥K (sequence honor), NEVER weak ♣4/♣6!
  const crossRuffStrongSideHand = cards(['♠8', '♠6', '♥K', '♥Q', '♥J', '♥5', '♣6', '♣4']);
  const gmCross = grandmasterChooseCard(
    0, crossRuffStrongSideHand, crossRuffStrongSideHand, [], 2, contract, [2, 1, 0, 0, 0], 0, [{ '♦': true }, {}, {}, {}, {}], null, new Set(['♣2', '♥2', '♦2']),
  );
  const frCross = grandmasterChooseCard(
    0, crossRuffStrongSideHand, crossRuffStrongSideHand, [], 2, contract, [2, 1, 0, 0, 0], 0, [{ '♦': true }, {}, {}, {}, {}], null, new Set(['♣2', '♥2', '♦2']),
    undefined, true,
  );
  const mctsCross = chooseCardWithMCTS({
    seat: 0,
    hand: crossRuffStrongSideHand,
    legal: crossRuffStrongSideHand,
    trick: [],
    trickNo: 2,
    contract,
    playedCards: cards(['♣2', '♥2', '♦2', '♠3', '♠4', '♦A', '♦K', '♦Q', '♦J', '♦10']),
    discardedKitty: [],
    voids: [{ '♦': true }, {}, {}, {}, {}],
    points: [2, 1, 0, 0, 0],
    allianceKittyPoints: 0,
    params: { ...defaultStrategy(), maxThinkTimeMs: 250 },
  });
  assert.ok(['♥K', '♥Q', '♥J'].includes(gmCross.id), `grandmaster Color Nap must open ♥K-Q-J rather than weak ♣4/♣6 (got ${gmCross.id})`);
  assert.ok(['♥K', '♥Q', '♥J'].includes(frCross.id), `fastRollout Color Nap must open ♥K-Q-J rather than weak ♣4/♣6 (got ${frCross.id})`);
  assert.ok(['♥K', '♥Q', '♥J', '♠8', '♠6'].includes(mctsCross?.id ?? ''), `MCTS Color Nap must NOT open weak ♣4/♣6 (got ${mctsCross?.id})`);
});

test('8. Active Alliance 10/J/Q Lead & Early Contest/Feed: beats passive opposite-color spots and activates on Tricks 0..4', () => {
  const contract: Contract = {
    nap: 0,
    deputy: 2,
    solo: false,
    suit: '♠',
    num: 14,
    call: cardById('♠A'),
    revealedCall: true,
  };

  // (a) Color Alliance lead on Trick 2 holding touching ♦Q-♦J + ♣10 vs opposite-color ♥4 doubleton + ♠4 trump:
  //     Must actively lead ♦Q/♦J/♣10 rather than passive ♥4!
  const allyLeadHand = cards(['♦Q', '♦J', '♦5', '♣10', '♣6', '♥8', '♥4', '♠4']);
  const gmAllyLead = grandmasterChooseCard(
    1, allyLeadHand, allyLeadHand, [], 2, contract, [2, 1, 0, 0, 0], 0, [{}, {}, {}, {}, {}], null, new Set(['♦2', '♣2', '♥2']),
  );
  const frAllyLead = grandmasterChooseCard(
    1, allyLeadHand, allyLeadHand, [], 2, contract, [2, 1, 0, 0, 0], 0, [{}, {}, {}, {}, {}], null, new Set(['♦2', '♣2', '♥2']),
    undefined, true,
  );
  const mctsAllyLead = chooseCardWithMCTS({
    seat: 1,
    hand: allyLeadHand,
    legal: allyLeadHand,
    trick: [],
    trickNo: 2,
    contract,
    playedCards: cards(['♦2', '♣2', '♥2', '♠2', '♦A', '♦K', '♣A', '♣K', '♥A', '♥K']),
    discardedKitty: [],
    voids: [{}, {}, {}, {}, {}],
    points: [2, 1, 0, 0, 0],
    allianceKittyPoints: 0,
    params: { ...defaultStrategy(), maxThinkTimeMs: 250 },
  });
  assert.ok(['♦Q', '♦J', '♣10'].includes(gmAllyLead.id), `grandmaster Alliance must lead 10/J/Q over passive ♥4 (got ${gmAllyLead.id})`);
  assert.ok(['♦Q', '♦J', '♣10'].includes(frAllyLead.id), `fastRollout Alliance must lead 10/J/Q over passive ♥4 (got ${frAllyLead.id})`);
  assert.ok(['♦Q', '♦J', '♣10'].includes(mctsAllyLead?.id ?? ''), `MCTS Alliance must lead 10/J/Q over passive ♥4 (got ${mctsAllyLead?.id})`);

  // (b) Color Alliance holding non-touching multi-suit pressure faces (♦Q, ♣10) + spots [♦5, ♥8, ♥4, ♣6, ♠4] on Trick 2:
  //     Still leads ♦Q or ♣10 instead of ♥4!
  const multiFaceHand = cards(['♦Q', '♦5', '♣10', '♣6', '♥8', '♥4', '♠4']);
  const gmMulti = grandmasterChooseCard(
    1, multiFaceHand, multiFaceHand, [], 2, contract, [2, 1, 0, 0, 0], 0, [{}, {}, {}, {}, {}], null, new Set(['♦2', '♣2', '♥2']),
  );
  assert.ok(['♦Q', '♣10'].includes(gmMulti.id), `Alliance with >=2 non-master 10/J/Q must lead face pressure ♦Q/♣10 over ♥4 (got ${gmMulti.id})`);

  // (c) Trick 0 early Alliance follow before Napoleon (seat 1 led ♦6, seat 2 ♦3, seat 3 holds ♦10/♦4 before Nap seat 0):
  //     Even on Trick 0, steps up with ♦10 to put a point on the table and force Napoleon!
  const trick0BeforeNap: TrickEntry[] = [
    { seat: 1, card: cardById('♦6') },
    { seat: 2, card: cardById('♦3') },
  ];
  const trick0Hand = cards(['♦J', '♦10', '♦4', '♣5', '♥6', '♥4', '♠4', '♣7', '♥8', '♠5']);
  const trick0StepUp = grandmasterChooseCard(
    3, trick0Hand, cards(['♦J', '♦10', '♦4']), trick0BeforeNap, 0, contract, [0, 0, 0, 0, 0], 0, [{}, {}, {}, {}, {}], null, new Set(),
  );
  assert.ok(trick0StepUp.id === '♦10' || trick0StepUp.id === '♦J', `Trick 0 Alliance before Nap must contest with ♦10/♦J (got ${trick0StepUp.id})`);
});

test('9. Live Same-2 Alliance Feeding (2nd-4th seats, pre-reveal & revealed) & Anti-Self-Destruct Counter-Guards', () => {
  const revContract: Contract = {
    nap: 0,
    deputy: 1,
    solo: false,
    suit: '♠',
    num: 14,
    call: cardById('♠A'),
    revealedCall: true,
  };
  const handDiaFeed = cards(['♦Q', '♦10', '♦4', '♣5', '♣6', '♥4', '♥7', '♠4']);
  const diaLegal = legalCardsFor(handDiaFeed, [{ seat: 2, card: cardById('♦2') }], 2);

  // 1) 2nd-seat Alliance on ally's live ♦2 (Trick 2) -> feeds ♦10 across GM slow/fast, chooseCardToPlay, decidePlayFromTrickAnalysis, and MCTS!
  const trick2nd: TrickEntry[] = [{ seat: 2, card: cardById('♦2') }];
  const gm2nd = grandmasterChooseCard(3, handDiaFeed, diaLegal, trick2nd, 2, revContract, [2, 0, 1, 0, 0], 0, [{}, {}, {}, {}, {}], null, new Set());
  const fr2nd = grandmasterChooseCard(3, handDiaFeed, diaLegal, trick2nd, 2, revContract, [2, 0, 1, 0, 0], 0, [{}, {}, {}, {}, {}], null, new Set(), undefined, true);
  const ta2nd = decidePlayFromTrickAnalysis({
    seat: 3, hand: handDiaFeed, legal: diaLegal, trick: trick2nd, trickNo: 2, contract: revContract,
    playedCards: [], discardedKitty: [], voids: [{}, {}, {}, {}, {}], points: [2, 0, 1, 0, 0], allianceKittyPoints: 0,
  });
  const tac2nd = chooseCardToPlay({
    seat: 3, hand: handDiaFeed, legal: diaLegal, trick: trick2nd, trickNo: 2, contract: revContract,
    playedCards: [], discardedKitty: [], voids: [{}, {}, {}, {}, {}], points: [2, 0, 1, 0, 0], allianceKittyPoints: 0, params: defaultStrategy(),
  });
  const mcts2nd = chooseCardWithMCTS({
    seat: 3, hand: handDiaFeed, legal: diaLegal, trick: trick2nd, trickNo: 2, contract: revContract,
    playedCards: [], discardedKitty: [], voids: [{}, {}, {}, {}, {}], points: [2, 0, 1, 0, 0], allianceKittyPoints: 0,
    players: Array(5).fill({ handCount: 8 }), params: { ...defaultStrategy(), maxThinkTimeMs: 180 },
  });
  assert.equal(gm2nd.id, '♦10', `2nd-seat GM Alliance must feed ♦10 on ally ♦2 (got ${gm2nd.id})`);
  assert.equal(fr2nd.id, '♦10', `2nd-seat fastRollout Alliance must feed ♦10 on ally ♦2 (got ${fr2nd.id})`);
  assert.equal(ta2nd?.card?.id, '♦10', `2nd-seat trick-analysis Alliance must feed ♦10 on ally ♦2 (got ${ta2nd?.card?.id})`);
  assert.equal(tac2nd?.id, '♦10', `2nd-seat tactics Alliance must feed ♦10 on ally ♦2 (got ${tac2nd?.id})`);
  assert.ok(['♦10', '♦Q'].includes(mcts2nd?.id ?? ''), `2nd-seat MCTS Alliance must feed face card ♦10/♦Q on ally ♦2 (got ${mcts2nd?.id})`);

  // 2) 3rd-seat and 4th-seat Alliance on ally's live ♦2 (with Napoleon still behind in seat 0!) holding [♦K, ♦4] with ♦A unseen -> feeds ♦K!
  const kHand = cards(['♦K', '♦4', '♣5', '♣6', '♥4', '♥7', '♠4', '♠6']);
  const kLegal = legalCardsFor(kHand, [{ seat: 2, card: cardById('♦2') }], 2);
  const trick3rd: TrickEntry[] = [{ seat: 2, card: cardById('♦2') }, { seat: 3, card: cardById('♦5') }];
  const gm3rdK = grandmasterChooseCard(4, kHand, kLegal, trick3rd, 2, revContract, [2, 0, 1, 0, 0], 0, [{}, {}, {}, {}, {}], null, new Set());
  assert.equal(gm3rdK.id, '♦K', `3rd-seat Alliance holding non-master [♦K, ♦4] on ♦2 must attach ♦K (got ${gm3rdK.id})`);

  // Counter-check: if ♦A WAS already seen, ♦K is promoted future master -> keep ♦K and play ♦4!
  const gm3rdPromotedK = grandmasterChooseCard(4, kHand, kLegal, trick3rd, 2, revContract, [2, 0, 1, 0, 0], 0, [{}, {}, {}, {}, {}], null, new Set(['♦A']));
  assert.equal(gm3rdPromotedK.id, '♦4', `Once ♦A is seen, promoted future master ♦K must be preserved (got ${gm3rdPromotedK.id})`);

  // 3) Pre-reveal (revealedCall=false) with suspectedDeputyBehind=true on non-Napoleon ♦2 (depProbW=0.22): MUST feed ♦10!
  const unrevContract: Contract = { ...revContract, revealedCall: false, call: cardById('♣A') };
  const gmPreRevS2 = grandmasterChooseCard(
    3, handDiaFeed, diaLegal, trick2nd, 2, unrevContract, [2, 0, 1, 0, 0], 0, [{}, {}, {}, {}, {}],
    null, new Set(), [0, 0.20, 0.22, 0, 0.58],
  );
  const tacPreRevS2 = chooseCardToPlay({
    seat: 3, hand: handDiaFeed, legal: diaLegal, trick: trick2nd, trickNo: 2, contract: unrevContract,
    playedCards: [], discardedKitty: [], voids: [{}, {}, {}, {}, {}], points: [2, 0, 1, 0, 0], allianceKittyPoints: 0, params: defaultStrategy(),
  });
  assert.equal(gmPreRevS2.id, '♦10', `Pre-reveal Alliance on safe ♦2 (depProb=0.22) must feed ♦10 even if another seat has high depProb (got ${gmPreRevS2.id})`);
  assert.equal(tacPreRevS2?.id, '♦10', `Pre-reveal tactics Alliance on safe ♦2 must feed ♦10 (got ${tacPreRevS2?.id})`);

  // 4) Trump 10 feeding onto ally's 正J (♠J) or safe ♠2 (with ♠A/♠J accounted): feeds ♠10 instead of losing it to Napoleon!
  const trumpTenHand = cards(['♠10', '♠4', '♦5', '♦6', '♣5', '♣6', '♥4', '♥7']);
  const trumpTenLegal = cards(['♠10', '♠4']);
  const trickAllyTrumpJ: TrickEntry[] = [{ seat: 2, card: cardById('♠J') }, { seat: 3, card: cardById('♠5') }];
  const gmTrumpFeed = grandmasterChooseCard(4, trumpTenHand, trumpTenLegal, trickAllyTrumpJ, 2, revContract, [2, 0, 1, 0, 0], 0, [{}, {}, {}, {}, {}], null, new Set());
  assert.equal(gmTrumpFeed.id, '♠10', `Alliance holding [♠10, ♠4] on ally's ♠J (正J) must attach ♠10 (got ${gmTrumpFeed.id})`);

  // 5) Counter-guards:
  // (a) Void follower (!hasLedSuit) on ally ♦2 breaks Same-2 -> must NOT feed ♥10!
  const voidBreakHand = cards(['♥10', '♥4', '♣5', '♣6', '♠5', '♠6', '♣7', '♥7']);
  const gmVoidBreak = grandmasterChooseCard(3, voidBreakHand, voidBreakHand, trick2nd, 2, revContract, [2, 0, 1, 0, 0], 0, [{}, {}, {}, { '♦': true }, {}], null, new Set());
  assert.notEqual(gmVoidBreak.id, '♥10', `Void follower breaking ally ♦2 must NOT throw ♥10 (got ${gmVoidBreak.id})`);

  // (b) Known void behind in ♦ -> must NOT feed ♦10 onto doomed ♦2!
  const gmKnownVoidBehind = grandmasterChooseCard(3, handDiaFeed, diaLegal, trick2nd, 2, revContract, [2, 0, 1, 0, 0], 0, [{ '♦': true }, {}, {}, {}, {}], null, new Set());
  assert.equal(gmKnownVoidBehind.id, '♦4', `When Nap behind is void in ♦ on ♦2, must withhold ♦10 (got ${gmKnownVoidBehind.id})`);

  // (c) All-Take trap avoidance / Nap closeout check: never throw ♦10 when killer ♠A unseen behind on ♠2!
  const spadeTwoHand = cards(['♠Q', '♠4', '♦5', '♦6', '♣5', '♣6', '♥4', '♥7']);
  const spadeTwoTrick: TrickEntry[] = [{ seat: 2, card: cardById('♠2') }];
  const gmSpadeKiller = grandmasterChooseCard(3, spadeTwoHand, cards(['♠Q', '♠4']), spadeTwoTrick, 2, revContract, [2, 0, 1, 0, 0], 0, [{}, {}, {}, {}, {}], null, new Set());
  assert.equal(gmSpadeKiller.id, '♠4', `When ♠A is unseen behind on ally ♠2, must hold ♠Q and play ♠4 (got ${gmSpadeKiller.id})`);
});

test('10. Rollout/Tactics/Blunder Alliance Feeding: trump-10 on any ally win, pre-reveal K feed & promoted master preservation, Same-2 Guards 1 & 4', () => {
  // 1) Alliance non-master trump 10 (♥10 when ♥ is trump!) feeds onto ally's safe ♥A (curWinPow = 5014 < 6000) across GM slow/fast, MCTS, and chooseCardToPlay!
  const heartTrumpContract: Contract = {
    nap: 0,
    deputy: 1,
    solo: false,
    suit: '♥',
    num: 14,
    call: cardById('♠A'),
    revealedCall: true,
  };
  const heartTenHand = cards(['♥10', '♥4', '♦5', '♦6', '♣5', '♣6', '♠5', '♠6']);
  const heartTenLegal = cards(['♥10', '♥4']);
  const heartAceTrick: TrickEntry[] = [{ seat: 2, card: cardById('♥A') }, { seat: 3, card: cardById('♥5') }];
  const gmHeartTen = grandmasterChooseCard(4, heartTenHand, heartTenLegal, heartAceTrick, 2, heartTrumpContract, [2, 0, 1, 0, 0], 0, [{}, {}, {}, {}, {}], null, new Set());
  const frHeartTen = grandmasterChooseCard(4, heartTenHand, heartTenLegal, heartAceTrick, 2, heartTrumpContract, [2, 0, 1, 0, 0], 0, [{}, {}, {}, {}, {}], null, new Set(), undefined, true);
  const tacHeartTen = chooseCardToPlay({
    seat: 4, hand: heartTenHand, legal: heartTenLegal, trick: heartAceTrick, trickNo: 2, contract: heartTrumpContract,
    playedCards: [], discardedKitty: [], voids: [{}, {}, {}, {}, {}], points: [2, 0, 1, 0, 0], allianceKittyPoints: 0, params: defaultStrategy(),
  });
  const mctsHeartTen = chooseCardWithMCTS({
    seat: 4, hand: heartTenHand, legal: heartTenLegal, trick: heartAceTrick, trickNo: 2, contract: heartTrumpContract,
    playedCards: [], discardedKitty: [], voids: [{}, {}, {}, {}, {}], points: [2, 0, 1, 0, 0], allianceKittyPoints: 0,
    players: Array(5).fill({ handCount: 8 }), params: { ...defaultStrategy(), maxThinkTimeMs: 160 },
  });
  assert.equal(gmHeartTen.id, '♥10', `GM must feed non-master trump ♥10 onto ally ♥A (got ${gmHeartTen.id})`);
  assert.equal(frHeartTen.id, '♥10', `fastRollout must feed non-master trump ♥10 onto ally ♥A (got ${frHeartTen.id})`);
  assert.equal(tacHeartTen?.id, '♥10', `chooseCardToPlay must feed non-master trump ♥10 onto ally ♥A (got ${tacHeartTen?.id})`);
  assert.equal(mctsHeartTen?.id, '♥10', `MCTS must feed non-master trump ♥10 onto ally ♥A (got ${mctsHeartTen?.id})`);

  // Counter: when ♥K, ♥Q, ♥J are already seen so ♥10 IS a promoted trump master, MUST preserve ♥10 and play ♥4!
  const gmHeartTenMaster = grandmasterChooseCard(
    4, heartTenHand, heartTenLegal, heartAceTrick, 2, heartTrumpContract, [2, 0, 1, 0, 0], 0, [{}, {}, {}, {}, {}],
    null, new Set(['♥A', '♥K', '♥Q', '♥J']),
  );
  assert.equal(gmHeartTenMaster.id, '♥4', `Promoted master trump ♥10 must be preserved (got ${gmHeartTenMaster.id})`);

  // 2) Pre-reveal Alliance follow in chooseColorAllianceFollow / chooseNTAllianceFollow after Napoleon played:
  //    (a) non-master ♦K (♦A unseen) IS fed onto likely ally win;
  //    (b) promoted master ♦Q (♦A and ♦K seen!) is PRESERVED and ♦4 is played!
  const unrevSpade: Contract = {
    nap: 0,
    deputy: 1,
    solo: false,
    suit: '♠',
    num: 14,
    call: cardById('♠A'),
    revealedCall: false,
  };
  const preRevKHand = cards(['♦K', '♦4', '♥4', '♥7', '♠4', '♠6']);
  const preRevKTrick: TrickEntry[] = [{ seat: 0, card: cardById('♣5') }, { seat: 2, card: cardById('♣A') }];
  const tacPreRevK = chooseCardToPlay({
    seat: 3, hand: preRevKHand, legal: cards(['♦K', '♦4']), trick: preRevKTrick, trickNo: 2, contract: unrevSpade,
    playedCards: [], discardedKitty: [], voids: [{}, {}, {}, { '♣': true }, {}], points: [2, 0, 1, 0, 0], allianceKittyPoints: 0,
    deputyProbs: [0, 0.55, 0.18, 0, 0.27], params: defaultStrategy(),
  });
  assert.equal(tacPreRevK?.id, '♦K', `Pre-reveal Alliance holding non-master [♦K, ♦4] after Nap played on ♣A must feed ♦K (got ${tacPreRevK?.id})`);

  const preRevMasterQHand = cards(['♦Q', '♦4', '♥4', '♥7', '♠4', '♠6']);
  const preRevMasterQTrick: TrickEntry[] = [{ seat: 0, card: cardById('♣5') }, { seat: 2, card: cardById('♣A') }];
  const tacPreRevMasterQ = chooseCardToPlay({
    seat: 3, hand: preRevMasterQHand, legal: cards(['♦Q', '♦4']), trick: preRevMasterQTrick, trickNo: 3, contract: unrevSpade,
    playedCards: cards(['♦A', '♦K']), discardedKitty: [], voids: [{}, {}, {}, { '♣': true }, {}], points: [2, 0, 1, 0, 0], allianceKittyPoints: 0,
    deputyProbs: [0, 0.55, 0.18, 0, 0.27], params: defaultStrategy(),
  });
  assert.equal(tacPreRevMasterQ?.id, '♦4', `Pre-reveal Alliance holding promoted master ♦Q (♦A/♦K seen) must preserve ♦Q (got ${tacPreRevMasterQ?.id})`);

  // 3) filterDominatedBlunders Same-2 Guard 1 & Guard 4 fixes:
  //    (a) Guard 1: All confirmed enemies already played ([seat 0 (Nap) = ♠4, seat 1 (Deputy) = ♠5]), seat 2 (ally) = ♠2,
  //        seat 3 (3rd/4th seat, NO behind void) holds [♠A, ♠10, ♠6] -> MUST strip ♠A overtaking ally's ♠2!
  const revSpadeContract: Contract = { ...unrevSpade, call: cardById('♣A'), revealedCall: true };
  const guard1Hand = cards(['♠A', '♠10', '♠6', '♦4', '♦5', '♣4', '♥4', '♥6']);
  const guard1Legal = cards(['♠A', '♠10', '♠6']);
  const guard1Trick: TrickEntry[] = [{ seat: 0, card: cardById('♠4') }, { seat: 1, card: cardById('♠5') }, { seat: 2, card: cardById('♠2') }];
  const guard1Filtered = filterDominatedBlunders({
    seat: 3, hand: guard1Hand, legal: guard1Legal, trick: guard1Trick, trickNo: 2, contract: revSpadeContract,
    playedCards: [], discardedKitty: [], voids: [{}, {}, {}, {}, {}], points: [2, 0, 1, 0, 0], allianceKittyPoints: 0,
  }, guard1Legal);
  assert.ok(!guard1Filtered.some(c => c.id === '♠A'), `Guard 1 must strip ♠A overtaking ally ♠2 once all enemies played (kept: ${guard1Filtered.map(c => c.id).join(',')})`);
  assert.ok(guard1Filtered.some(c => c.id === '♠10'), `Guard 1 must retain non-overtaking ♠10 onto ally ♠2`);

  //    (b) Guard 4: 2nd seat on ally's live ♦2 when ♦A is ALREADY seen -> promoted master ♦K does NOT beat ♦2 and MUST be stripped (keeping ♦4)!
  const guard4Hand = cards(['♦K', '♦4', '♣5', '♣6', '♥4', '♥7', '♠4', '♠6']);
  const guard4Legal = cards(['♦K', '♦4']);
  const guard4Filtered = filterDominatedBlunders({
    seat: 3, hand: guard4Hand, legal: guard4Legal, trick: [{ seat: 2, card: cardById('♦2') }], trickNo: 3, contract: revSpadeContract,
    playedCards: cards(['♦A']), discardedKitty: [], voids: [{}, {}, {}, {}, {}], points: [2, 0, 1, 0, 0], allianceKittyPoints: 0,
  }, guard4Legal);
  assert.deepEqual(guard4Filtered.map(c => c.id), ['♦4'], `Guard 4 must protect promoted master ♦K on ally ♦2 (got: ${guard4Filtered.map(c => c.id).join(',')})`);
});

test('11. Grandmaster (slow/fast) & BlunderFilter: NT ♠-led Napoleon ♥Q rescue with ♠A, plus enemy/already-winning/20pt/safe-♠K guards', () => {
  const ntRevContract: Contract = {
    nap: 0,
    deputy: 2,
    solo: false,
    suit: 'NT',
    num: 15,
    call: cardById('♠A'),
    revealedCall: true,
  };
  const ntUnrevContract: Contract = {
    ...ntRevContract,
    revealedCall: false,
  };

  // 1) NT ♠-led, enemy leads ♠K, Napoleon (seat 0) discards ♥Q (currently losing to ♠K!).
  //    Deputy (seat 2) holds [♠A, ♠5, ...]. Both revealed & unrevealed, both slow & fastRollout MUST play ♠A!
  const depHand = cards(['♠A', '♠5', '♥8', '♥4', '♦7', '♦3', '♣9', '♣4']);
  const depLegal = cards(['♠A', '♠5']);
  const trickNapShadow: TrickEntry[] = [
    { seat: 1, card: cardById('♠K') },
    { seat: 0, card: cardById('♥Q') },
  ];
  const seen = new Set(['♦A', '♦K', '♣A', '♣K', '♥A', '♥K']);

  const blunderKept = filterDominatedBlunders({
    seat: 2, hand: depHand, legal: depLegal, trick: trickNapShadow, trickNo: 2, contract: ntRevContract,
    playedCards: cards([...seen]), discardedKitty: [], voids: [{}, {}, {}, {}, {}], points: [3, 1, 0, 1, 0], allianceKittyPoints: 0,
  }, depLegal);
  assert.ok(blunderKept.some(c => c.id === '♠A'), `filterDominatedBlunders must retain ♠A to rescue Nap's losing ♥Q in NT ♠-led trick`);

  const gmRevSlow = grandmasterChooseCard(2, depHand, depLegal, trickNapShadow, 2, ntRevContract, [3, 1, 0, 1, 0], 0, [{}, {}, {}, {}, {}], null, seen, undefined, false);
  const gmRevFast = grandmasterChooseCard(2, depHand, depLegal, trickNapShadow, 2, ntRevContract, [3, 1, 0, 1, 0], 0, [{}, {}, {}, {}, {}], null, seen, undefined, true);
  assert.equal(gmRevSlow.id, '♠A', `GM slow must activate ♠A onto Nap's losing ♥Q in NT ♠-led trick (got ${gmRevSlow.id})`);
  assert.equal(gmRevFast.id, '♠A', `GM fastRollout must activate ♠A onto Nap's losing ♥Q in NT ♠-led trick (got ${gmRevFast.id})`);

  const gmUnrevSlow = grandmasterChooseCard(2, depHand, depLegal, trickNapShadow, 2, ntUnrevContract, [3, 1, 0, 1, 0], 0, [{}, {}, {}, {}, {}], null, seen, undefined, false);
  const gmUnrevFast = grandmasterChooseCard(2, depHand, depLegal, trickNapShadow, 2, ntUnrevContract, [3, 1, 0, 1, 0], 0, [{}, {}, {}, {}, {}], null, seen, undefined, true);
  assert.equal(gmUnrevSlow.id, '♠A', `Unrevealed Deputy GM slow must reveal/activate ♠A on Nap ♥Q (got ${gmUnrevSlow.id})`);
  assert.equal(gmUnrevFast.id, '♠A', `Unrevealed Deputy GM fast must reveal/activate ♠A on Nap ♥Q (got ${gmUnrevFast.id})`);

  // 2) Enemy (seat 1) played ♥Q on NT ♠-led -> filterDominatedBlunders strips ♠A and GM slow/fast play ♠5!
  const trickEnemyShadow: TrickEntry[] = [
    { seat: 3, card: cardById('♠K') },
    { seat: 1, card: cardById('♥Q') },
  ];
  const blunderEnemyShadow = filterDominatedBlunders({
    seat: 2, hand: depHand, legal: depLegal, trick: trickEnemyShadow, trickNo: 2, contract: ntRevContract,
    playedCards: cards([...seen]), discardedKitty: [], voids: [{}, {}, {}, {}, {}], points: [3, 1, 0, 1, 0], allianceKittyPoints: 0,
  }, depLegal);
  assert.deepEqual(blunderEnemyShadow.map(c => c.id), ['♠5'], 'filterDominatedBlunders must strip ♠A on enemy ♥Q');

  const gmEnemySlow = grandmasterChooseCard(2, depHand, depLegal, trickEnemyShadow, 2, ntRevContract, [3, 1, 0, 1, 0], 0, [{}, {}, {}, {}, {}], null, seen, undefined, false);
  const gmEnemyFast = grandmasterChooseCard(2, depHand, depLegal, trickEnemyShadow, 2, ntRevContract, [3, 1, 0, 1, 0], 0, [{}, {}, {}, {}, {}], null, seen, undefined, true);
  assert.equal(gmEnemySlow.id, '♠5', `GM slow must NOT play ♠A onto enemy ♥Q (got ${gmEnemySlow.id})`);
  assert.equal(gmEnemyFast.id, '♠5', `GM fast must NOT play ♠A onto enemy ♥Q (got ${gmEnemyFast.id})`);

  // 3) Napoleon's ♥Q is ALREADY winning (♥6 led, Nap ♥Q winning) -> Deputy void in ♥ holding [♠A, ♦3] discards ♦3!
  const trickAlreadyWinning: TrickEntry[] = [
    { seat: 1, card: cardById('♥6') },
    { seat: 0, card: cardById('♥Q') },
  ];
  const voidHand = cards(['♠A', '♦3', '♣4', '♣2']);
  const voidLegal = cards(['♦3', '♠A']);
  const gmAlreadySlow = grandmasterChooseCard(2, voidHand, voidLegal, trickAlreadyWinning, 4, ntRevContract, [3, 1, 0, 1, 0], 0, [{}, {}, { '♥': true }, {}, {}], null, seen, undefined, false);
  const gmAlreadyFast = grandmasterChooseCard(2, voidHand, voidLegal, trickAlreadyWinning, 4, ntRevContract, [3, 1, 0, 1, 0], 0, [{}, {}, { '♥': true }, {}, {}], null, seen, undefined, true);
  assert.equal(gmAlreadySlow.id, '♦3', `GM slow must NOT waste ♠A on already-winning Nap ♥Q (got ${gmAlreadySlow.id})`);
  assert.equal(gmAlreadyFast.id, '♦3', `GM fast must NOT waste ♠A on already-winning Nap ♥Q (got ${gmAlreadyFast.id})`);

  // 4) 20pt all-take risk -> GM slow & fast must refuse ♠A even when Nap ♥Q loses to ♠K in NT!
  const gmBustSlow = grandmasterChooseCard(2, depHand, depLegal, trickNapShadow, 2, ntRevContract, [16, 0, 1, 0, 0], 0, [{}, {}, {}, {}, {}], null, seen, undefined, false);
  const gmBustFast = grandmasterChooseCard(2, depHand, depLegal, trickNapShadow, 2, ntRevContract, [16, 0, 1, 0, 0], 0, [{}, {}, {}, {}, {}], null, seen, undefined, true);
  assert.equal(gmBustSlow.id, '♠5', `GM slow must refuse ♠A under 20pt all-take risk (got ${gmBustSlow.id})`);
  assert.equal(gmBustFast.id, '♠5', `GM fast must refuse ♠A under 20pt all-take risk (got ${gmBustFast.id})`);

  // 5) Deputy holds [♠A, ♠K, ♠4] on NT ♠10-led + Nap ♥Q -> ♠K safely wins so invincible ♠A is saved!
  const kingHand = cards(['♠A', '♠K', '♠4', '♥8', '♦7', '♣9']);
  const kingLegal = cards(['♠A', '♠K', '♠4']);
  const trickTenShadow: TrickEntry[] = [
    { seat: 1, card: cardById('♠10') },
    { seat: 0, card: cardById('♥Q') },
  ];
  assert.equal(
    evaluateDeputyMightyOnNapShadow({
      seat: 2, hand: kingHand, legal: kingLegal, trick: trickTenShadow, trickNo: 2, contract: ntRevContract,
      playedCards: cards([...seen]), discardedKitty: [], voids: [{}, {}, {}, {}, {}], points: [3, 1, 0, 1, 0], allianceKittyPoints: 0,
    }).hasSafeNonMightyWin,
    true,
  );
  const gmKingSlow = grandmasterChooseCard(2, kingHand, kingLegal, trickTenShadow, 2, ntRevContract, [3, 1, 0, 1, 0], 0, [{}, {}, {}, {}, {}], null, seen, undefined, false);
  const gmKingFast = grandmasterChooseCard(2, kingHand, kingLegal, trickTenShadow, 2, ntRevContract, [3, 1, 0, 1, 0], 0, [{}, {}, {}, {}, {}], null, seen, undefined, true);
  assert.equal(gmKingSlow.id, '♠K', `GM slow must play safe ♠K and save invincible ♠A when holding both (got ${gmKingSlow.id})`);
  assert.equal(gmKingFast.id, '♠K', `GM fast must play safe ♠K and save invincible ♠A when holding both (got ${gmKingFast.id})`);
});

test('12. Grandmaster/BlunderFilter/MCTS: aggressive Deputy->Napoleon feeding & cheapest guaranteed winner (NT/trump master < 裏J < 正J < ♠A)', () => {
  // ---- A. Aggressive Deputy -> Napoleon Feeding ----
  const heartRev: Contract = {
    nap: 0,
    deputy: 2,
    solo: false,
    suit: '♥',
    num: 15,
    call: cardById('♠A'),
    revealedCall: true,
  };
  const heartUnrev: Contract = { ...heartRev, revealedCall: false };

  // 1) 2nd-seat void Deputy holding ♠A + disposable ♣J on Nap's master ♠K (♠2 seen) -> feeds ♣J cleanly while protecting ♦J (裏J)!
  const depVoidOnSpadeK = cards(['♠A', '♣J', '♦J', '♦4', '♣5', '♥5', '♥6', '♣9']);
  const depVoidLegal = depVoidOnSpadeK.slice();
  const seenSpadeAK = new Set(['♠2', '♣A', '♥A']);
  const trickNapSpadeK: TrickEntry[] = [{ seat: 0, card: cardById('♠K') }];
  const gmFeed2ndSlow = grandmasterChooseCard(2, depVoidOnSpadeK, depVoidLegal, trickNapSpadeK, 2, heartUnrev, [3, 1, 0, 1, 0], 0, [{}, {}, { '♠': true }, {}, {}], null, seenSpadeAK, undefined, false);
  const gmFeed2ndFast = grandmasterChooseCard(2, depVoidOnSpadeK, depVoidLegal, trickNapSpadeK, 2, heartUnrev, [3, 1, 0, 1, 0], 0, [{}, {}, { '♠': true }, {}, {}], null, seenSpadeAK, undefined, true);
  assert.equal(gmFeed2ndSlow.id, '♣J', `2nd-seat unrevealed void Deputy must feed disposable ♣J onto Nap's master ♠K (got ${gmFeed2ndSlow.id})`);
  assert.equal(gmFeed2ndFast.id, '♣J', `2nd-seat fast void Deputy must feed disposable ♣J onto Nap's master ♠K (got ${gmFeed2ndFast.id})`);

  // 2) 3rd-seat Deputy following on Nap's ♦Q (trick.length === 2, ♦A/♦K unseen) holding [♦10, ♦4] -> feeds ♦10!
  const dep3rdHand = cards(['♦10', '♦4', '♣6', '♣3', '♥5', '♥4', '♠4', '♠3']);
  const dep3rdLegal = cards(['♦10', '♦4']);
  const trickNapDiaQ: TrickEntry[] = [{ seat: 4, card: cardById('♦5') }, { seat: 0, card: cardById('♦Q') }];
  const gmFeed3rdSlow = grandmasterChooseCard(2, dep3rdHand, dep3rdLegal, trickNapDiaQ, 2, heartRev, [3, 1, 0, 1, 0], 0, [{}, {}, {}, {}, {}], null, new Set(), undefined, false);
  const gmFeed3rdFast = grandmasterChooseCard(2, dep3rdHand, dep3rdLegal, trickNapDiaQ, 2, heartRev, [3, 1, 0, 1, 0], 0, [{}, {}, {}, {}, {}], null, new Set(), undefined, true);
  assert.equal(gmFeed3rdSlow.id, '♦10', `3rd-seat Deputy must feed ♦10 onto Nap's ♦Q (got ${gmFeed3rdSlow.id})`);
  assert.equal(gmFeed3rdFast.id, '♦10', `3rd-seat fast Deputy must feed ♦10 onto Nap's ♦Q (got ${gmFeed3rdFast.id})`);

  // 3) 2nd-seat Deputy void in trump ♥ on Nap's trump ♥K -> feeds disposable ♦Q onto Nap's ♥K!
  const depTrumpVoidHand = cards(['♦Q', '♦3', '♣7', '♣3', '♠4', '♠3']);
  const trickNapTrumpK: TrickEntry[] = [{ seat: 0, card: cardById('♥K') }];
  const gmFeedTrumpKSlow = grandmasterChooseCard(2, depTrumpVoidHand, depTrumpVoidHand, trickNapTrumpK, 3, heartRev, [4, 1, 1, 0, 0], 0, [{}, {}, { '♥': true }, {}, {}], null, new Set(), undefined, false);
  const gmFeedTrumpKFast = grandmasterChooseCard(2, depTrumpVoidHand, depTrumpVoidHand, trickNapTrumpK, 3, heartRev, [4, 1, 1, 0, 0], 0, [{}, {}, { '♥': true }, {}, {}], null, new Set(), undefined, true);
  assert.equal(gmFeedTrumpKSlow.id, '♦Q', `2nd-seat void Deputy must feed ♦Q onto Nap's ♥K (got ${gmFeedTrumpKSlow.id})`);
  assert.equal(gmFeedTrumpKFast.id, '♦Q', `2nd-seat fast void Deputy must feed ♦Q onto Nap's ♥K (got ${gmFeedTrumpKFast.id})`);

  // ---- B. Cheapest Guaranteed Winner on Critical Tricks (Napoleon & Deputy) ----
  const spadeRev: Contract = { ...heartRev, suit: '♠', deputy: 2 };
  // 1) Color critical defeat: Deputy holds [♠J(正J), ♣J(裏J), ♠7], trump='♠', enemy ♠Q leading (5 ally pts -> 1pt trick critical!)
  //    Must pick ♣J (裏J guaranteed because ♠J in hand), NOT ♠J (正J) and NOT fragile ♠7!
  const critJackHand = cards(['♠J', '♣J', '♠7', '♦4', '♣3']);
  const critJackLegal = cards(['♠J', '♣J', '♠7']);
  const trickEnemySpadeQ: TrickEntry[] = [{ seat: 1, card: cardById('♠Q') }, { seat: 0, card: cardById('♠8') }];
  const seenCrit = new Set(['♠2', '♦A', '♦K', '♥A', '♥K', '♣A', '♣K']);
  const gmCritJackSlow = grandmasterChooseCard(2, critJackHand, critJackLegal, trickEnemySpadeQ, 5, spadeRev, [9, 3, 1, 2, 0], 0, [{}, {}, {}, {}, {}], null, seenCrit, undefined, false);
  const gmCritJackFast = grandmasterChooseCard(2, critJackHand, critJackLegal, trickEnemySpadeQ, 5, spadeRev, [9, 3, 1, 2, 0], 0, [{}, {}, {}, {}, {}], null, seenCrit, undefined, true);
  const blunderCritJack = filterDominatedBlunders({
    seat: 2, hand: critJackHand, legal: critJackLegal, trick: trickEnemySpadeQ, trickNo: 5, contract: spadeRev,
    playedCards: cards([...seenCrit]), discardedKitty: [], voids: [{}, {}, {}, {}, {}], points: [9, 3, 1, 2, 0], allianceKittyPoints: 0,
  }, critJackLegal);
  assert.equal(gmCritJackSlow.id, '♣J', `GM slow must pick ♣J (cheapest guaranteed) over ♠J (got ${gmCritJackSlow.id})`);
  assert.equal(gmCritJackFast.id, '♣J', `GM fast must pick ♣J (cheapest guaranteed) over ♠J (got ${gmCritJackFast.id})`);
  assert.deepEqual(blunderCritJack.map(c => c.id), ['♣J'], `BlunderFilter must narrow critical [♠J, ♣J, ♠7] to ♣J (got ${blunderCritJack.map(c => c.id).join(',')})`);

  // 2) Napoleon on critical trick holding [♠J, ♣J, ♠K, ♠4] with ♠A & ♠2 seen -> MUST pick ♠K (guaranteed trump master < 裏J < 正J)!
  const napCritKHand = cards(['♠J', '♣J', '♠K', '♠4', '♦3']);
  const napCritKLegal = cards(['♠J', '♣J', '♠K', '♠4']);
  const seenWithAce = new Set(['♠A', '♠2', '♦A', '♦K', '♥A', '♥K', '♣A', '♣K']);
  const trickNapCritEnemyQ: TrickEntry[] = [{ seat: 1, card: cardById('♠Q') }];
  const gmNapKSlow = grandmasterChooseCard(0, napCritKHand, napCritKLegal, trickNapCritEnemyQ, 5, spadeRev, [9, 3, 1, 2, 0], 0, [{}, {}, {}, {}, {}], null, seenWithAce, undefined, false);
  const gmNapKFast = grandmasterChooseCard(0, napCritKHand, napCritKLegal, trickNapCritEnemyQ, 5, spadeRev, [9, 3, 1, 2, 0], 0, [{}, {}, {}, {}, {}], null, seenWithAce, undefined, true);
  const blunderNapK = filterDominatedBlunders({
    seat: 0, hand: napCritKHand, legal: napCritKLegal, trick: trickNapCritEnemyQ, trickNo: 5, contract: spadeRev,
    playedCards: cards([...seenWithAce]), discardedKitty: [], voids: [{}, {}, {}, {}, {}], points: [9, 3, 1, 2, 0], allianceKittyPoints: 0,
  }, napCritKLegal);
  assert.equal(gmNapKSlow.id, '♠K', `GM slow Napoleon must pick guaranteed trump master ♠K over ♣J/♠J (got ${gmNapKSlow.id})`);
  assert.equal(gmNapKFast.id, '♠K', `GM fast Napoleon must pick guaranteed trump master ♠K over ♣J/♠J (got ${gmNapKFast.id})`);
  assert.deepEqual(blunderNapK.map(c => c.id), ['♠K'], `BlunderFilter must narrow Napoleon critical [♠J, ♣J, ♠K, ♠4] to ♠K (got ${blunderNapK.map(c => c.id).join(',')})`);

  // 3) NT critical trick (NO ♥Q in trick): Deputy holds [♠A, ♠K, ♠4], ♠2 seen -> BlunderFilter & GM MUST NOT strip ♠K in favor of ♠A!
  const ntRev: Contract = { ...spadeRev, suit: 'NT' };
  const ntCritHand = cards(['♠A', '♠K', '♠4', '♦5', '♣3']);
  const ntCritLegal = cards(['♠A', '♠K', '♠4']);
  const trickNtEnemyQ: TrickEntry[] = [{ seat: 1, card: cardById('♠Q') }];
  const gmNtKSlow = grandmasterChooseCard(2, ntCritHand, ntCritLegal, trickNtEnemyQ, 5, ntRev, [9, 3, 1, 2, 0], 0, [{}, {}, {}, {}, {}], null, seenCrit, undefined, false);
  const gmNtKFast = grandmasterChooseCard(2, ntCritHand, ntCritLegal, trickNtEnemyQ, 5, ntRev, [9, 3, 1, 2, 0], 0, [{}, {}, {}, {}, {}], null, seenCrit, undefined, true);
  const blunderNtK = filterDominatedBlunders({
    seat: 2, hand: ntCritHand, legal: ntCritLegal, trick: trickNtEnemyQ, trickNo: 5, contract: ntRev,
    playedCards: cards([...seenCrit]), discardedKitty: [], voids: [{}, {}, {}, {}, {}], points: [9, 3, 1, 2, 0], allianceKittyPoints: 0,
  }, ntCritLegal);
  const mctsNtK = chooseCardWithMCTS({
    seat: 2, hand: ntCritHand, legal: ntCritLegal, trick: trickNtEnemyQ, trickNo: 5, contract: ntRev,
    playedCards: cards([...seenCrit]), discardedKitty: [], voids: [{}, {}, {}, {}, {}], points: [9, 3, 1, 2, 0], allianceKittyPoints: 0,
    players: Array(5).fill({ handCount: 5 }), params: { ...defaultStrategy(), maxThinkTimeMs: 140 },
  });
  assert.equal(gmNtKSlow.id, '♠K', `GM slow NT critical must pick safe ♠K over ♠A (got ${gmNtKSlow.id})`);
  assert.equal(gmNtKFast.id, '♠K', `GM fast NT critical must pick safe ♠K over ♠A (got ${gmNtKFast.id})`);
  assert.deepEqual(blunderNtK.map(c => c.id), ['♠K'], `BlunderFilter NT critical must keep ♠K and NOT force ♠A (got ${blunderNtK.map(c => c.id).join(',')})`);
  assert.equal(mctsNtK?.id, '♠K', `MCTS NT critical must pick safe ♠K over ♠A (got ${mctsNtK?.id})`);
});

test('All-Take avoidance cuts middle spot cards (6/7/8) to preserve both face cards and low cards', () => {
  const contractAllTake: Contract = {
    nap: 0,
    deputy: 2,
    solo: false,
    suit: '♠',
    num: 15,
    call: cardById('♠J'),
    revealedCall: true,
  };
  const mixedPool = cards(['♣K', '♣10', '♣7', '♣3', '♣2']);
  const picked = chooseAllTakeMiddleCard(mixedPool, contractAllTake, 6);
  assert.equal(picked?.id, '♣7', `chooseAllTakeMiddleCard must select ♣7 over ♣K/♣10 and ♣3/♣2 (got ${picked?.id})`);

  const gmLeadAllTake = grandmasterChooseCard(
    0,
    mixedPool,
    mixedPool,
    [],
    6,
    contractAllTake,
    [17, 0, 0, 0, 0],
    0,
    [{}, {}, {}, {}, {}],
    null,
    new Set<string>(),
  );
  assert.equal(
    gmLeadAllTake.id,
    '♣7',
    `grandmasterChooseCard under avoidAllTake must cut middle card ♣7 to keep both faces (K/10) and low cards (3/2) (got ${gmLeadAllTake.id})`,
  );
});

test('Alliance preserves stopper-suit guard (e.g. ♣K + ♣4) on off-suit discards and passive leads while keeping ally face feeding intact', () => {
  const heartContract: Contract = {
    nap: 0,
    deputy: 2,
    solo: false,
    suit: '♥',
    num: 13,
    call: cardById('♥J'),
    revealedCall: true,
  };
  const ntContract: Contract = {
    nap: 0,
    deputy: 2,
    solo: false,
    suit: 'NT',
    num: 13,
    call: cardById('♠K'),
    revealedCall: true,
  };
  const voidsNone: Partial<Record<Suit, boolean>>[] = [{}, {}, {}, {}, {}];

  // 1) Endgame off-suit discard on enemy-winning trick:
  // Seat 1 (Alliance) holds ♣K, ♣4 (♣A unseen in Nap's endgame), ♦6 (dead) while Nap wins trick on ♠A.
  // Must shed ♦6 and NEVER strip ♣4 so ♣K cannot drop singleton under Nap's ♣A -> ♣Q!
  const discardHand = cards(['♣K', '♣4', '♦6']);
  const trickEnemyWin: TrickEntry[] = [{ seat: 0, card: cardById('♠A') }];
  const seenDiscard = new Set<string>(['♠A', '♠K', '♠Q', '♠J', '♠10', '♦A', '♦K', '♦Q']);

  const pickWeak = pickWeakestNonCovering({
    seat: 1,
    hand: discardHand,
    legal: discardHand,
    contract: heartContract,
    trick: trickEnemyWin,
    trickNo: 7,
    voids: voidsNone,
    playedCards: cards([...seenDiscard]),
    discardedKitty: [],
  });
  assert.equal(pickWeak?.id, '♦6', `pickWeakestNonCovering must pitch dead ♦6 instead of stripping ♣4 guard (got ${pickWeak?.id})`);

  const gmDiscardSlow = grandmasterChooseCard(1, discardHand, discardHand, trickEnemyWin, 7, heartContract, [8, 3, 2, 1, 0], 0, voidsNone, null, seenDiscard, undefined, false);
  const gmDiscardFast = grandmasterChooseCard(1, discardHand, discardHand, trickEnemyWin, 7, heartContract, [8, 3, 2, 1, 0], 0, voidsNone, null, seenDiscard, undefined, true);
  const blunderDiscard = filterDominatedBlunders({
    seat: 1, hand: discardHand, legal: discardHand, trick: trickEnemyWin, trickNo: 7, contract: heartContract,
    playedCards: cards([...seenDiscard]), discardedKitty: [], voids: voidsNone, points: [8, 3, 2, 1, 0], allianceKittyPoints: 0,
  }, discardHand);
  assert.equal(gmDiscardSlow.id, '♦6', `GM slow discard must pitch ♦6 to protect ♣K+♣4 guard (got ${gmDiscardSlow.id})`);
  assert.equal(gmDiscardFast.id, '♦6', `GM fast discard must pitch ♦6 to protect ♣K+♣4 guard (got ${gmDiscardFast.id})`);
  assert.equal(blunderDiscard.some(c => c.id === '♣4'), false, `Blunder filter must protect guard ♣4 when dead ♦6 exists (kept ${blunderDiscard.map(c => c.id).join(',')})`);

  // 2) Passive Alliance lead in Color (trump ♥):
  // Holding ♣K, ♣8, ♣4, ♣3 (opposite color!) + dead ♦8, ♦4 -> must lead dead ♦4 instead of stripping ♣ guard length!
  const leadHand = cards(['♣K', '♣8', '♣4', '♣3', '♦8', '♦4']);
  const gmLeadColorSlow = grandmasterChooseCard(1, leadHand, leadHand, [], 6, heartContract, [6, 3, 2, 1, 1], 0, voidsNone, null, new Set(), undefined, false);
  const gmLeadColorFast = grandmasterChooseCard(1, leadHand, leadHand, [], 6, heartContract, [6, 3, 2, 1, 1], 0, voidsNone, null, new Set(), undefined, true);
  assert.equal(gmLeadColorSlow.suit, '♦', `GM slow Color Alliance lead must open dead ♦ rather than stripping ♣K guard suit (got ${gmLeadColorSlow.id})`);
  assert.equal(gmLeadColorFast.suit, '♦', `GM fast Color Alliance lead must open dead ♦ rather than stripping ♣K guard suit (got ${gmLeadColorFast.id})`);

  const gmLeadNtSlow = grandmasterChooseCard(1, leadHand, leadHand, [], 6, ntContract, [6, 3, 2, 1, 1], 0, voidsNone, null, new Set(), undefined, false);
  const gmLeadNtFast = grandmasterChooseCard(1, leadHand, leadHand, [], 6, ntContract, [6, 3, 2, 1, 1], 0, voidsNone, null, new Set(), undefined, true);
  assert.equal(gmLeadNtSlow.suit, '♦', `GM slow NT Alliance lead must open dead ♦ rather than stripping ♣K guard suit (got ${gmLeadNtSlow.id})`);
  assert.equal(gmLeadNtFast.suit, '♦', `GM fast NT Alliance lead must open dead ♦ rather than stripping ♣K guard suit (got ${gmLeadNtFast.id})`);

  // 3) Forced face discard on enemy-winning trick:
  // Seat 1 must pitch a face from ♦J (promoted: ♦A, ♦K seen, only ♦Q unseen!) vs ♠10 (♠A, ♠K, ♠Q, ♠J unseen!).
  // Must sacrifice hopeless ♠10 and keep high-promotion ♦J!
  const forcedFaceHand = cards(['♦J', '♠10']);
  const seenPromo = new Set<string>(['♦A', '♦K']);
  const pickWeakFace = pickWeakestNonCovering({
    seat: 1,
    hand: forcedFaceHand,
    legal: forcedFaceHand,
    contract: heartContract,
    trick: trickEnemyWin,
    trickNo: 8,
    voids: voidsNone,
    playedCards: cards([...seenPromo]),
    discardedKitty: [],
  });
  assert.equal(pickWeakFace?.id, '♠10', `pickWeakestNonCovering must sacrifice hopeless ♠10 before high-promotion ♦J (got ${pickWeakFace?.id})`);
  const gmFaceDiscard = grandmasterChooseCard(1, forcedFaceHand, forcedFaceHand, trickEnemyWin, 8, heartContract, [8, 4, 2, 1, 0], 0, voidsNone, null, seenPromo, undefined, false);
  assert.equal(gmFaceDiscard.id, '♠10', `GM forced face discard must sacrifice hopeless ♠10 before ♦J (got ${gmFaceDiscard.id})`);

  // 4) Regression check: ally-winning face feeding MUST remain intact!
  // Seat 3 (confirmed ally) already played ♦A on ♦ lead and Seat 4 is 5th seat.
  // Seat 4 holds ♦Q, ♦4 (♦K unseen -> ♦Q is NOT a master, even though guardPlan values ♦Q's promotion!).
  // Must still feed ♦Q onto ally's ♦A!
  const allyTrick: TrickEntry[] = [
    { seat: 0, card: cardById('♦7') },
    { seat: 1, card: cardById('♦5') },
    { seat: 2, card: cardById('♦3') },
    { seat: 3, card: cardById('♦A') },
  ];
  const feedHand = cards(['♦Q', '♦4', '♣8']);
  const feedLegal = cards(['♦Q', '♦4']);
  const gmAllyFeed = grandmasterChooseCard(4, feedHand, feedLegal, allyTrick, 5, heartContract, [6, 3, 2, 2, 0], 0, voidsNone, null, new Set(['♦A', '♦7', '♦5', '♦3']), undefined, false);
  assert.equal(gmAllyFeed.id, '♦Q', `Ally-winning face feed regression: must still feed ♦Q onto confirmed ally's ♦A (got ${gmAllyFeed.id})`);
});

test('Sweep Tier Separation: 18(2枚捨て), 19(1枚捨て), 20(全勝) suppress intentional losing while <=17 keeps tempo duck', () => {
  const mkNt = (num: number): Contract => ({
    nap: 0,
    deputy: 2,
    solo: false,
    suit: 'NT',
    num,
    call: cardById('♥A'),
    revealedCall: true,
  });

  const t17 = evaluateContractPlayTier({ contract: mkNt(17), seat: 0, allianceKittyPoints: 0, points: [8, 0, 0, 0, 0] });
  const t18 = evaluateContractPlayTier({ contract: mkNt(18), seat: 0, allianceKittyPoints: 2, points: [8, 0, 0, 0, 0] });
  const t19 = evaluateContractPlayTier({ contract: mkNt(19), seat: 0, allianceKittyPoints: 1, points: [8, 0, 0, 0, 0] });
  const t20 = evaluateContractPlayTier({ contract: mkNt(20), seat: 0, allianceKittyPoints: 0, points: [8, 0, 0, 0, 0] });

  assert.equal(t17.tier, 'STANDARD');
  assert.equal(t17.isZeroSlackSweep, false);
  assert.equal(t17.disableIntentionalConcede, false);

  assert.equal(t18.tier, 'SWEEP_18');
  assert.equal(t18.isZeroSlackSweep, true);
  assert.equal(t18.disableIntentionalConcede, true);

  assert.equal(t19.tier, 'SWEEP_19');
  assert.equal(t19.isZeroSlackSweep, true);
  assert.equal(t19.disableIntentionalConcede, true);

  assert.equal(t20.tier, 'ALL_OUT_20');
  assert.equal(t20.isZeroSlackSweep, true);
  assert.equal(t20.disableIntentionalConcede, true);

  // NT Mighty plan: 20NT with side losers must reclaim & runout (never CONCEDE_LOSERS),
  // while 16NT with 1 ally point still enters CONCEDE_LOSERS cleanly.
  const mightyHand = cards(['♠A', '♦K', '♦Q', '♦10', '♣8', '♣6']);
  const plan20 = analyzeNTMightyPlan({
    hand: mightyHand,
    contract: mkNt(20),
    trickNo: 4,
    playedCards: [],
    allianceKittyPoints: 0,
    points: [8, 0, 0, 0, 0],
  });
  const plan16 = analyzeNTMightyPlan({
    hand: mightyHand,
    contract: mkNt(16),
    trickNo: 4,
    playedCards: [],
    allianceKittyPoints: 1,
    points: [8, 0, 1, 0, 0],
  });
  assert.equal(plan20.phase, 'RECLAIM_AND_RUNOUT');
  assert.equal(plan16.phase, 'CONCEDE_LOSERS');

  // 19NT (1-face kitty) 5th-seat follow over a 0-point trick: must NOT duck 0-pt trick when zero-slack!
  const followHand = cards(['♦A', '♦3', '♣7', '♥4']);
  const followLegal = cards(['♦A', '♦3']);
  const zeroPtTrick: TrickEntry[] = [
    { seat: 1, card: cardById('♦5') },
    { seat: 2, card: cardById('♦6') },
    { seat: 3, card: cardById('♦8') },
    { seat: 4, card: cardById('♦9') },
  ];
  const voidsNone: Array<Record<string, boolean>> = [{}, {}, {}, {}, {}];
  const gm19Zero = grandmasterChooseCard(0, followHand, followLegal, zeroPtTrick, 6, mkNt(19), [12, 0, 2, 0, 0], 1, voidsNone, null, new Set(), undefined, false);
  const gm19ZeroFast = grandmasterChooseCard(0, followHand, followLegal, zeroPtTrick, 6, mkNt(19), [12, 0, 2, 0, 0], 1, voidsNone, null, new Set(), undefined, true);
  assert.equal(gm19Zero.id, '♦A', `19(1捨て) zero-slack sweep must win 0-pt trick instead of losing tempo (got ${gm19Zero.id})`);
  assert.equal(gm19ZeroFast.id, '♦A', `19(1捨て) fast rollout must win 0-pt trick instead of losing tempo (got ${gm19ZeroFast.id})`);
});

test('NT Deputy Suit Inference: distinguishes 13 ROLE_APPEAL vs genuine stands, kept openKitty faces, and safe Mighty ♠A return', () => {
  // 1) Auction: Nap bid 13♣ (ROLE_APPEAL) -> 16♥ (STEP) -> 18NT (STEP), Deputy holds ♣/♥/♦
  // Must ignore 13♣ Jack appeal and choose ♥!
  const multiBid = analyzeNapStrongSuits({
    seat: 2,
    hand: cards(['♣7', '♣4', '♥6', '♥5', '♦6', '♦5']),
    trick: [],
    trickNo: 1,
    contract: { nap: 0, deputy: 2, solo: false, suit: 'NT', num: 18, call: cardById('♠A'), revealedCall: true },
    voids: [{}, {}, {}, {}, {}],
    playedCards: [
      { ...cardById('♠3'), seat: 0 },
      { ...cardById('♠4'), seat: 1 },
      { ...cardById('♠A'), seat: 2 },
      { ...cardById('♠5'), seat: 3 },
      { ...cardById('♠6'), seat: 4 },
    ] as any[],
    discardedKitty: [],
    openKitty: [],
    allianceKittyPoints: 2,
    bidHistory: [
      { seat: 0, num: 13, suit: '♣', round: 1, action: 'bid', intent: 'ROLE_APPEAL' },
      { seat: 0, num: 16, suit: '♥', round: 1, action: 'bid', intent: 'STEP' },
      { seat: 0, num: 18, suit: 'NT', round: 1, action: 'bid', intent: 'STEP' },
    ],
  });
  assert.equal(multiBid.strongestSuit, '♥', `Must infer genuine 16♥ stand over 13♣ ROLE_APPEAL (got ${multiBid.strongestSuit})`);

  const depPlay = chooseCardToPlay({
    seat: 2,
    hand: cards(['♣7', '♣4', '♥6', '♥5', '♦6', '♦5']),
    legal: cards(['♣7', '♣4', '♥6', '♥5', '♦6', '♦5']),
    trick: [],
    trickNo: 1,
    contract: { nap: 0, deputy: 2, solo: false, suit: 'NT', num: 18, call: cardById('♠A'), revealedCall: true },
    playedCards: [
      { ...cardById('♠3'), seat: 0 },
      { ...cardById('♠4'), seat: 1 },
      { ...cardById('♠A'), seat: 2 },
      { ...cardById('♠5'), seat: 3 },
      { ...cardById('♠6'), seat: 4 },
    ] as any[],
    discardedKitty: [],
    openKitty: [],
    allianceKittyPoints: 2,
    bidHistory: [
      { seat: 0, num: 13, suit: '♣', round: 1, action: 'bid', intent: 'ROLE_APPEAL' },
      { seat: 0, num: 16, suit: '♥', round: 1, action: 'bid', intent: 'STEP' },
      { seat: 0, num: 18, suit: 'NT', round: 1, action: 'bid', intent: 'STEP' },
    ],
    voids: [{}, {}, {}, {}, {}],
    points: [2, 0, 2, 0, 0],
  });
  assert.equal(depPlay?.suit, '♥', `NT Deputy tactical return must lead ♥ (got ${depPlay?.id})`);

  // 2) 20NT with openKitty [♦Q, ♣4] and allianceKittyPoints=0 -> Nap 100% kept ♦Q -> return ♦!
  const open20 = analyzeNapStrongSuits({
    seat: 3,
    hand: cards(['♣7', '♣4', '♦8', '♦5', '♥9', '♥6']),
    trick: [],
    trickNo: 1,
    contract: { nap: 0, deputy: 3, solo: false, suit: 'NT', num: 20, call: cardById('♠A'), revealedCall: true },
    voids: [{}, {}, {}, {}, {}],
    playedCards: [
      { ...cardById('♠3'), seat: 0 },
      { ...cardById('♠4'), seat: 1 },
      { ...cardById('♠5'), seat: 2 },
      { ...cardById('♠A'), seat: 3 },
      { ...cardById('♠6'), seat: 4 },
    ] as any[],
    discardedKitty: [],
    openKitty: cards(['♦Q', '♣4']),
    allianceKittyPoints: 0,
    bidHistory: [{ seat: 0, num: 20, suit: 'NT', round: 1, action: 'bid' }],
  });
  assert.equal(open20.strongestSuit, '♦', `20NT openKitty [♦Q, ♣4] must deduce Nap kept ♦Q and return ♦ (got ${open20.strongestSuit})`);

  // 3) 15NT where Nap led spot ♥4 on T0 to pull Deputy's ♥A while ♥2 is still lurking and ♠A (Mighty) is unseen -> return safe ♠!
  const safeMightyReturn = analyzeNapStrongSuits({
    seat: 1,
    hand: cards(['♠8', '♠7', '♥9', '♥6', '♣8', '♣4', '♦A', '♦9', '♦5']),
    trick: [],
    trickNo: 1,
    contract: { nap: 4, deputy: 1, solo: false, suit: 'NT', num: 15, call: cardById('♥A'), revealedCall: true },
    voids: [{}, {}, {}, {}, {}],
    playedCards: [
      { ...cardById('♥4'), seat: 4 },
      { ...cardById('♥10'), seat: 0 },
      { ...cardById('♥A'), seat: 1 },
      { ...cardById('♥8'), seat: 2 },
      { ...cardById('♥5'), seat: 3 },
    ] as any[],
    discardedKitty: [],
    openKitty: cards(['♣3', '♥J']),
    allianceKittyPoints: 0,
    bidHistory: [
      { seat: 2, num: 13, suit: '♦', round: 1, action: 'bid', intent: 'OPEN' },
      { seat: 4, num: 15, suit: 'NT', round: 1, action: 'bid', intent: 'POWER_JUMP' },
    ],
  });
  assert.equal(safeMightyReturn.strongestSuit, '♠', `Must avoid walking into unseen ♥2 after spot call-pull and safely return into Mighty ♠A (got ${safeMightyReturn.strongestSuit})`);
});

test('Same-2 conservation, masterTrumpCard (裏J/♣Q) trump hunt, and 15+ powerhouse jump bidding', () => {
  // 1) Color Nap (♣ trump) holds side void (no ♥) + 3 trumps including promoted master ♣Q (♠J, ♣J, ♣A, ♣K seen, 1 enemy trump left).
  // Must pull the last enemy trump with master ♣Q instead of preserving or walking into a ruff with ♦10 / ♦2!
  const trumpMasterHand = cards(['♣Q', '♣6', '♣4', '♦10', '♦2', '♠9']);
  const trumpMasterSeen = cards(['♠J', '♣J', '♣A', '♣K', '♣10', '♣9', '♣8', '♣5', '♣3', '♣2']);
  const trumpMasterContract: Contract = {
    nap: 0,
    deputy: 2,
    solo: false,
    suit: '♣',
    num: 15,
    call: cardById('♠A'),
    revealedCall: true,
  };
  const gmSlowLead = grandmasterChooseCard(0, trumpMasterHand, trumpMasterHand, [], 4, trumpMasterContract, [6, 1, 2, 0, 0], 0, [{}, {}, {}, {}, {}], null, new Set(trumpMasterSeen.map(c => c.id)), undefined, false);
  const gmFastLead = grandmasterChooseCard(0, trumpMasterHand, trumpMasterHand, [], 4, trumpMasterContract, [6, 1, 2, 0, 0], 0, [{}, {}, {}, {}, {}], null, new Set(trumpMasterSeen.map(c => c.id)), undefined, true);
  assert.equal(gmSlowLead.suit, '♣', `Color Nap with master ♣Q and enemy trump out must pull trump instead of leading side ♦2/♦10 (got ${gmSlowLead.id})`);
  assert.equal(gmFastLead.suit, '♣', `Fast Color Nap with master ♣Q and enemy trump out must pull trump (got ${gmFastLead.id})`);

  // 2) Early trap-hold for naked '2': non-Deputy holding ♦9, ♦2 without ♦A/♦K on trickNo 2 should hold ♦2 instead of leading it blind
  const nakedTwoHand = cards(['♦9', '♦2', '♠7', '♠5', '♥8', '♣6', '♣4', '♣3']);
  const ntC: Contract = { nap: 0, deputy: 4, solo: false, suit: 'NT', num: 14, call: cardById('♠A'), revealedCall: true };
  const gmTrapSlow = grandmasterChooseCard(1, nakedTwoHand, nakedTwoHand, [], 2, ntC, [4, 0, 0, 0, 0], 0, [{}, {}, {}, {}, {}], null, new Set(), undefined, false);
  const gmTrapFast = grandmasterChooseCard(1, nakedTwoHand, nakedTwoHand, [], 2, ntC, [4, 0, 0, 0, 0], 0, [{}, {}, {}, {}, {}], null, new Set(), undefined, true);
  assert.notEqual(gmTrapSlow.id, '♦2', `Early trap-hold must conserve naked ♦2 without ♦A/♦K (got ${gmTrapSlow.id})`);
  assert.notEqual(gmTrapFast.id, '♦2', `Fast early trap-hold must conserve naked ♦2 without ♦A/♦K (got ${gmTrapFast.id})`);

  // 3) Powerhouse 15+ bidding: Monster ♠ hand with visible openKitty steps/jumps to >=15 instead of stalling at 13-14
  const monsterHand = cards(['♠J', '♣J', '♠A', '♠K', '♠Q', '♠9', '♠4', '♦A', '♥A', '♣A']);
  const openKitty = cards(['♠8', '♦5']);
  const bidParams = { ...defaultStrategy(), bidTimeBudgetMs: 900 };
  const role = determineRole(monsterHand, bidParams, openKitty);
  const bidDec = decideNextBid(monsterHand, { num: 12, suit: '', player: -1 }, role, bidParams, [], {
    mySeat: 0,
    openKitty,
    matchScores: [0, 0, 0, 0, 0],
    round: 1,
    minBid: 13,
  });
  assert.equal(bidDec.type, 'BID');
  assert.ok((bidDec.num ?? 0) >= 15, `Expected powerhouse hand to declare >= 15 (or properBid >= 16), got ${bidDec.num}${bidDec.suit}`);
});


