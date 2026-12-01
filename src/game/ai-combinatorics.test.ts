import test from 'node:test';
import assert from 'node:assert/strict';
import { cardById, type Card, type Contract } from './constants.ts';
import {
  nCr,
  computeSuitDistributionCombos,
  computeSuitEstablishmentCombos,
  computeBlockerRoleCombos,
  enumerateEndgameWorlds,
  computeSuitRunoutCombos,
  computeHandRunoutSummary,
  computeSuitLeadOrderCombos,
} from './ai-combinatorics.ts';
import { analyzeHandForBid, evaluateKittyChoices } from './bid-strategy.ts';
import { grandmasterChooseCard } from './ai-superhuman.ts';

function cards(ids: string[]): Card[] {
  return ids.map(cardById);
}

test('computeSuitDistributionCombos matches exact closed-form multivariate hypergeometric probabilities', () => {
  // Exact textbook check:
  // 4 opponents each hold 10 cards (M = 40), exactly U = 4 unseen ♦ cards remain, zero voids, 0 unseen kitty.
  // Exact P(all 4 opponents get 1 ♦ each -> Same-2 activates) = 10^4 / C(40, 4) = 10000 / 91390 ≈ 0.109421162
  const seenDiamonds = ['♦5', '♦6', '♦7', '♦8', '♦9', '♦10', '♦J', '♦Q', '♦K']; // 9 seen -> 4 unseen (♦A,♦4,♦3,♦2)
  const hand = cards(['♠A', '♠K', '♠Q', '♠J', '♠10', '♥A', '♥K', '♥Q', '♣A', '♣K']);
  const res = computeSuitDistributionCombos({
    suit: '♦',
    mySeat: 0,
    hand,
    seenIds: new Set(seenDiamonds),
    voids: [{}, {}, {}, {}, {}],
    seatHandCounts: [10, 10, 10, 10, 10],
    enemyMask: [false, true, true, true, true],
    kittyUnseenCount: 0,
  });

  const expectedSameTwo = (10 * 10 * 10 * 10) / nCr(40, 4);
  assert.equal(res.unseenCount, 4);
  assert.ok(
    Math.abs(res.sameTwoActiveProb - expectedSameTwo) < 1e-9,
    `Expected exact Same-2 prob ${expectedSameTwo}, got ${res.sameTwoActiveProb}`,
  );
  // Since U=4 across 4 opponents, nobody can ALL have >= 2 -> secondRoundSameTwoProb === 0!
  assert.equal(res.secondRoundSameTwoProb, 0);
  // Any-enemy-void probability is exact complement 1 - sameTwoActiveProb when all 4 others are enemies!
  assert.ok(Math.abs(res.anyEnemyVoidProb - (1 - expectedSameTwo)) < 1e-9);
  // Marginal void prob for each opponent = C(30, 4) / C(40, 4)
  const expectedSeatVoid = nCr(30, 4) / nCr(40, 4);
  assert.ok(Math.abs(res.seatVoidProb[1] - expectedSeatVoid) < 1e-9);
});

test('computeSuitDistributionCombos computes Color-contract ruffRiskProb and respects hard voids', () => {
  // 1 enemy confirmed void in ♦ while 5 unseen ♠ trumps remain -> high ruffRiskProb!
  const hand = cards(['♦A', '♦4', '♥5', '♥7', '♣6', '♣8', '♠5']);
  const seenIds = new Set(['♦2', '♦3', '♦6', '♦7', '♦8', '♠A', '♠K', '♠Q', '♠J', '♠10', '♠9', '♠8']);
  const withHardVoid = computeSuitDistributionCombos({
    suit: '♦',
    mySeat: 0,
    hand,
    seenIds,
    voids: [{}, { '♦': true }, {}, {}, {}],
    seatHandCounts: [7, 7, 7, 7, 7],
    enemyMask: [false, true, false, true, true],
    trumpSuit: '♠',
    unseenTrumps: 5,
  });
  // Hard void kills Same-2 completely (0%) and creates high ruff danger (> 70%)!
  assert.equal(withHardVoid.sameTwoActiveProb, 0);
  assert.equal(withHardVoid.anyEnemyVoidProb, 1);
  assert.ok(withHardVoid.ruffRiskProb > 0.70, `Expected high ruffRiskProb when enemy is ♦-void with 5 unseen trumps, got ${withHardVoid.ruffRiskProb}`);

  // When enemy is confirmed void in trump too -> ruffRisk drops sharply!
  const enemyOutOfTrumps = computeSuitDistributionCombos({
    suit: '♦',
    mySeat: 0,
    hand,
    seenIds,
    voids: [{}, { '♦': true, '♠': true }, { '♠': true }, { '♠': true }, { '♠': true }],
    seatHandCounts: [7, 7, 7, 7, 7],
    enemyMask: [false, true, false, true, true],
    trumpSuit: '♠',
    unseenTrumps: 5,
  });
  assert.equal(enemyOutOfTrumps.ruffRiskProb, 0);
});

test('computeSuitEstablishmentCombos analyzes NT ♣A,K,10,7,4 Q+J drop probability accurately', () => {
  // User's exact example: NT hand holding ♣A, ♣K, ♣10, ♣7, ♣4 (+ 5 other cards) on Trick 0!
  // 8 unseen clubs: ♣Q, ♣J (threats), ♣9, ♣8, ♣6, ♣5, ♣3, ♣2.
  const hand = cards(['♣A', '♣K', '♣10', '♣7', '♣4', '♦9', '♦5', '♥8', '♥4', '♠6']);
  const resT0 = computeSuitEstablishmentCombos({
    suit: '♣',
    mySeat: 0,
    hand,
    seenIds: new Set(),
    voids: [{}, {}, {}, {}, {}],
    seatHandCounts: [10, 10, 10, 10, 10],
    trickNo: 0,
    isNT: true,
    kittyUnseenCount: 0, // Napoleon saw kitty and knows Q,J are in opponent hands
  });

  assert.deepEqual(resT0.topCashers.map(c => c.id), ['♣A', '♣K']);
  assert.equal(resT0.cashRounds, 2);
  assert.equal(resT0.targetCard?.id, '♣10');
  assert.deepEqual(resT0.missingThreats.map(c => c.id), ['♣Q', '♣J']);
  assert.equal(resT0.unseenInSuit, 8);
  // Trick 0: round-1 (♣A) Same-2 is OFF (0%)!
  // Round-2 (♣K) Same-2 ONLY fires on exact 2-2-2-2 split: C(10,2)^4 / C(40,8) = 4,100,625 / 76,904,685 ≈ 5.332%!
  assert.equal(resT0.round1SameTwoRisk, 0);
  const exact2222 = Math.pow(nCr(10, 2), 4) / nCr(40, 8);
  assert.ok(
    Math.abs(resT0.round2SameTwoRisk - exact2222) < 1e-9,
    `Expected exact 2-2-2-2 round-2 Same-2 risk ${exact2222}, got ${resT0.round2SameTwoRisk}`,
  );
  // Exact closed-form analytical proof for 8 unseen clubs in 4×10 hands (M=40):
  //   P(Q,J same seat with 0 other clubs) = (9/39) * C(30,6)/C(38,6)
  //   P(Q,J diff seats each with <=1 other club) = (30/39) * (C(20,6) + 18*C(20,5) + 81*C(20,4))/C(38,6)
  const exactClosedFormQJ =
    (9 / 39) * (nCr(30, 6) / nCr(38, 6)) +
    (30 / 39) * ((nCr(20, 6) + 18 * nCr(20, 5) + 81 * nCr(20, 4)) / nCr(38, 6));
  assert.ok(
    Math.abs(resT0.exactDropProb - exactClosedFormQJ) < 1e-9,
    `Expected exact closed-form Q+J drop prob ${exactClosedFormQJ}, got ${resT0.exactDropProb}`,
  );
  assert.ok(resT0.topSplits.length >= 2);
  assert.ok(resT0.summaryJa.includes('♣10') && resT0.summaryJa.includes('♣Q・♣J'));

  // With 2 unseen kitty cards (Alliance view, M = 42), Q/J buried in kitty boosts drop probability!
  const resWithKitty = computeSuitEstablishmentCombos({
    suit: '♣',
    mySeat: 1,
    hand,
    seenIds: new Set(),
    voids: [{}, {}, {}, {}, {}],
    seatHandCounts: [10, 10, 10, 10, 10],
    trickNo: 0,
    isNT: true,
    kittyUnseenCount: 2,
  });
  assert.ok(
    resWithKitty.exactDropProb > resT0.exactDropProb + 0.03,
    `Unseen kitty should raise Q+J drop prob (${resWithKitty.exactDropProb}) above Napoleon-known-kitty (${resT0.exactDropProb})`,
  );

  // Now suppose ♣Q was already played/buried in kitty (only ♣J missing, U = 7 -> 1 threat in 2 rounds)!
  const resOnlyJ = computeSuitEstablishmentCombos({
    suit: '♣',
    mySeat: 0,
    hand,
    seenIds: new Set(['♣Q']),
    voids: [{}, {}, {}, {}, {}],
    seatHandCounts: [10, 10, 10, 10, 10],
    trickNo: 0,
    isNT: true,
    kittyUnseenCount: 0,
  });
  assert.deepEqual(resOnlyJ.missingThreats.map(c => c.id), ['♣J']);
  assert.ok(
    resOnlyJ.exactDropProb > resT0.exactDropProb + 0.20,
    `With only ♣J missing (7 unseen), drop prob (${resOnlyJ.exactDropProb}) must jump sharply above 2-threat prob (${resT0.exactDropProb})`,
  );

  // ♣A, K, Q, 9, 4 (3 cash rounds R=3, missing 2 threats ♣J & ♣10 -> ~71.4% drop probability!)
  const handAKQ94 = cards(['♣A', '♣K', '♣Q', '♣9', '♣4', '♦9', '♦5', '♥8', '♥4', '♠6']);
  const resAKQ94 = computeSuitEstablishmentCombos({
    suit: '♣',
    mySeat: 0,
    hand: handAKQ94,
    seenIds: new Set(),
    voids: [{}, {}, {}, {}, {}],
    seatHandCounts: [10, 10, 10, 10, 10],
    trickNo: 0,
    isNT: true,
    kittyUnseenCount: 0,
  });
  assert.equal(resAKQ94.targetCard?.id, '♣9');
  assert.deepEqual(resAKQ94.missingThreats.map(c => c.id), ['♣J', '♣10']);
  assert.ok(resAKQ94.exactDropProb > 0.70 && resAKQ94.exactDropProb < 0.73, `Expected ~71.4% drop prob for ♣J+♣10 in 3 rounds, got ${resAKQ94.exactDropProb}`);

  // ♣A, K, Q, 10, 4 (3 cash rounds R=3, missing only 1 threat ♣J -> > 80% drop probability!)
  const handAKQ104 = cards(['♣A', '♣K', '♣Q', '♣10', '♣4', '♦9', '♦5', '♥8', '♥4', '♠6']);
  const resAKQ104 = computeSuitEstablishmentCombos({
    suit: '♣',
    mySeat: 0,
    hand: handAKQ104,
    seenIds: new Set(),
    voids: [{}, {}, {}, {}, {}],
    seatHandCounts: [10, 10, 10, 10, 10],
    trickNo: 0,
    isNT: true,
    kittyUnseenCount: 0,
  });
  assert.equal(resAKQ104.targetCard?.id, '♣10');
  assert.deepEqual(resAKQ104.missingThreats.map(c => c.id), ['♣J']);
  assert.ok(resAKQ104.exactDropProb > 0.80, `Expected > 80% drop prob for solo ♣J in 3 rounds of A-K-Q, got ${resAKQ104.exactDropProb}`);
});

test('computeBlockerRoleCombos applies Poker Blocker Removal and slot-weighted deputy/♥Q posteriors', () => {
  const contract: Contract = {
    nap: 0,
    deputy: 2,
    solo: false,
    suit: '♠',
    num: 15,
    call: cardById('♠A'),
    revealedCall: false,
  };

  // Viewer (seat 1) holds strong blockers: ♣J (裏J) + ♠K + ♠Q!
  // Napoleon (seat 0) bid 15♠ -> blocker removal must sharply concentrate unseen ♠J (正J) onto Napoleon!
  const withBlockers = computeBlockerRoleCombos({
    mySeat: 1,
    myHand: cards(['♣J', '♠K', '♠Q', '♥5', '♥6', '♦4', '♦7', '♣4']),
    contract,
    seenIds: new Set(),
    voids: [{}, {}, { '♥': true }, {}, {}],
    seatHandCounts: [8, 8, 8, 8, 8],
  });

  const withoutBlockers = computeBlockerRoleCombos({
    mySeat: 1,
    myHand: cards(['♣4', '♣5', '♣6', '♥5', '♥6', '♦4', '♦7', '♦8']),
    contract,
    seenIds: new Set(),
    voids: [{}, {}, { '♥': true }, {}, {}],
    seatHandCounts: [8, 8, 8, 8, 8],
  });

  assert.ok(withBlockers.napUnblockedRoleBoost > withoutBlockers.napUnblockedRoleBoost);
  assert.ok(
    withBlockers.cardSeatProbs['♠J'][0] > withoutBlockers.cardSeatProbs['♠J'][0] + 0.08,
    `Holding ♣J+♠K+♠Q blockers must increase P(Nap holds ♠J): ${withBlockers.cardSeatProbs['♠J'][0]} vs ${withoutBlockers.cardSeatProbs['♠J'][0]}`,
  );
  // Seat 2 is void in ♥ -> P(seat 2 holds ♥Q) MUST be exactly 0!
  assert.equal(withBlockers.heartQProbs[2], 0);
  const sumHQ = withBlockers.heartQProbs.reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(sumHQ - 1) < 1e-9);
});

test('enumerateEndgameWorlds produces exact void-consistent, deduplicated, likelihood-weighted endgame deals', () => {
  // 2-trick endgame: 10 cards total (2 cards per seat -> 8 unseen opponent cards)
  const myHand = cards(['♠A', '♦A']);
  const unseens = cards(['♥Q', '♥4', '♦K', '♦5', '♣9', '♣4', '♠7', '♠5']);
  const voids: Array<Record<string, boolean>> = [
    {},
    { '♥': true, '♠': true }, // Seat 1 is void in ♥ and ♠ -> can ONLY hold ♦/♣!
    { '♦': true },            // Seat 2 is void in ♦
    { '♣': true },            // Seat 3 is void in ♣
    {},
  ];

  const worlds = enumerateEndgameWorlds({
    mySeat: 0,
    myHand,
    otherSeats: [1, 2, 3, 4],
    handCounts: [2, 2, 2, 2],
    unseens,
    voids,
    suitWeights: [
      { '♣': 1, '♦': 1, '♥': 1, '♠': 1 },
      { '♣': 1, '♦': 1, '♥': 0, '♠': 0 },
      { '♣': 1, '♦': 0, '♥': 1, '♠': 1 },
      { '♣': 0, '♦': 1, '♥': 1, '♠': 1 },
      { '♣': 1, '♦': 1, '♥': 1, '♠': 1 },
    ],
    deputyProbs: [0, 0, 1, 0, 0],
    cardSeatBias: { '♥Q': [1, 0, 0.2, 1.5, 1.0] },
    callCardId: null,
    callAlreadyRevealed: true,
  }, 32);

  assert.ok(worlds && worlds.length >= 4, `Expected valid enumerated worlds, got ${worlds?.length}`);
  const keys = new Set<string>();
  let totalW = 0;
  for (const w of worlds!) {
    totalW += w.weight;
    assert.equal(w.hands[0].length, 2);
    for (let s = 1; s < 5; s++) {
      assert.equal(w.hands[s].length, 2);
      for (const c of w.hands[s]) {
        assert.ok(!voids[s][c.suit], `Enumerated world violated void constraint: seat ${s} got ${c.id}`);
      }
    }
    const key = [1, 2, 3, 4].map(s => w.hands[s].map(c => c.id).sort().join(',')).join('|');
    assert.ok(!keys.has(key), `Duplicate enumerated world detected: ${key}`);
    keys.add(key);
  }
  assert.ok(Math.abs(totalW - 1) < 1e-6, `World weights must normalize to 1, got ${totalW}`);
});

test('computeSuitRunoutCombos accurately predicts expected rounds won across arbitrary suit lengths & honor structures (verified vs 20k-deal simulator)', () => {
  // Deterministic PRNG for 20,000-deal exact single-suit trick simulation (no Same-2 to test pure rank+length math cleanly: include ♣2 in seen or my hand or trick 0)
  let seed = 0x12345678;
  const rng = () => {
    seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  // Exact single-suit optimal trick simulator (we hold `myRanks` descending in 12..0; remaining cards dealt into 4×10 hands)
  // On each round: if our highest remaining card beats ALL remaining opponent cards -> cash our highest card (win!).
  // Otherwise -> concede with our lowest remaining card (opponents win cheaply with their lowest winning card, others follow lowest!).
  function simMeanRunoutWins(myRankIndicesDesc: number[], trials = 16000): { meanTotal: number; meanStreak: number } {
    const mySet = new Set(myRankIndicesDesc);
    const unseenRanks: number[] = [];
    for (let r = 12; r >= 0; r--) if (!mySet.has(r)) unseenRanks.push(r);
    const U = unseenRanks.length;
    const deck = new Int32Array(40);
    for (let i = 0; i < U; i++) deck[i] = unseenRanks[i];
    for (let i = U; i < 40; i++) deck[i] = -1; // non-suit filler

    let totalWinsSum = 0;
    let streakWinsSum = 0;

    for (let t = 0; t < trials; t++) {
      // Partial Fisher-Yates for the U club slots across 40 positions
      const opp: number[][] = [[], [], [], []];
      const pos = new Int32Array(40);
      for (let i = 0; i < 40; i++) pos[i] = i;
      for (let i = 0; i < U; i++) {
        const j = i + Math.floor(rng() * (40 - i));
        const p = pos[j];
        pos[j] = pos[i];
        opp[Math.floor(p / 10)].push(unseenRanks[i]);
      }
      for (let s = 0; s < 4; s++) opp[s].sort((a, b) => a - b); // ascending: opp[s][0] lowest, opp[s][len-1] highest

      // 1) Simulate uninterrupted top-down streak with exact Keiteki Same-2 (Trick 0: R1 immune, R2+ Same-2 active if all 4 opps follow!)
      const oppS = opp.map(h => h.slice());
      let streak = 0;
      for (let r = 0; r < myRankIndicesDesc.length; r++) {
        const myCard = myRankIndicesDesc[r];
        let allFourFollow = true;
        let oppHasTwo = false;
        let maxOppBeat = -1;
        for (let s = 0; s < 4; s++) {
          const h = oppS[s];
          if (h.length === 0) { allFourFollow = false; continue; }
          if (h[0] === 0) oppHasTwo = true; // rank 0 = '2'
          if (h[h.length - 1] > myCard) {
            maxOppBeat = Math.max(maxOppBeat, h[h.length - 1]);
          }
        }
        // Keiteki Same-2 on round r >= 1 (Trick 1+): if all 4 opponents follow and someone holds '2', '2' beats A..3!
        if (r >= 1 && allFourFollow && oppHasTwo) break;
        if (maxOppBeat > myCard) break;
        streak++;
        for (let s = 0; s < 4; s++) {
          const h = oppS[s];
          if (h.length === 0) continue;
          // Rational defender saves '2' for round 2 only if holding another low non-face spot (never dumps K/Q/J/10!)
          if (r === 0 && h[0] === 0 && h.length >= 2 && h[1] < 8) h.splice(1, 1);
          else h.shift();
        }
      }
      streakWinsSum += streak;

      // 2) Simulate optimal total runout (cash guaranteed top winner, else duck lowest card)
      const myRem = myRankIndicesDesc.slice(); // descending
      let wins = 0;
      let roundIdx = 0;
      while (myRem.length > 0) {
        let highestOpp = -1;
        let allFourFollow = true;
        let oppHasTwo = false;
        for (let s = 0; s < 4; s++) {
          const h = opp[s];
          if (h.length === 0) { allFourFollow = false; continue; }
          if (h[0] === 0) oppHasTwo = true;
          if (h[h.length - 1] > highestOpp) highestOpp = h[h.length - 1];
        }
        const sameTwoKills = roundIdx >= 1 && allFourFollow && oppHasTwo;
        if (myRem[0] > highestOpp && !sameTwoKills) {
          // Guaranteed win with our highest card!
          myRem.shift();
          wins++;
          for (let s = 0; s < 4; s++) {
            const h = opp[s];
            if (h.length === 0) continue;
            if (roundIdx === 0 && h[0] === 0 && h.length >= 2 && h[1] < 8) h.splice(1, 1);
            else h.shift();
          }
        } else {
          // Concede with our lowest card; one opponent wins (via Same-2 or highest card)
          const lead = myRem.pop()!;
          let winSeat = -1;
          let winCardIdx = -1;
          if (sameTwoKills) {
            for (let s = 0; s < 4; s++) {
              if (opp[s][0] === 0) { winSeat = s; winCardIdx = 0; break; }
            }
          } else {
            let winVal = -1;
            for (let s = 0; s < 4; s++) {
              const h = opp[s];
              if (h.length > 0 && h[h.length - 1] > lead) {
                const candidate = h[h.length - 1];
                if (candidate > winVal) {
                  winVal = candidate;
                  winSeat = s;
                  winCardIdx = h.length - 1;
                }
              }
            }
          }
          for (let s = 0; s < 4; s++) {
            const h = opp[s];
            if (h.length === 0) continue;
            if (s === winSeat) h.splice(winCardIdx, 1);
            else if (roundIdx === 0 && h[0] === 0 && h.length >= 2 && h[1] < 8) h.splice(1, 1);
            else h.shift();
          }
        }
        roundIdx++;
      }
      totalWinsSum += wins;
    }
    return { meanTotal: totalWinsSum / trials, meanStreak: streakWinsSum / trials };
  }

  const RANKS_ORDER = ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A'];
  const cases: Array<{ label: string; clubs: string[] }> = [
    { label: 'A-K-10-7-4 (5c, gap QJ)', clubs: ['♣A', '♣K', '♣10', '♣7', '♣4'] },
    { label: 'K-Q-J-9-5 (5c, missing A)', clubs: ['♣K', '♣Q', '♣J', '♣9', '♣5'] },
    { label: 'A-K-Q-9-4 (5c, gap J10)', clubs: ['♣A', '♣K', '♣Q', '♣9', '♣4'] },
    { label: 'A-Q-10-8-5-3 (6c, gap K,J)', clubs: ['♣A', '♣Q', '♣10', '♣8', '♣5', '♣3'] },
    { label: 'Q-J-10-8-5 (5c, missing AK)', clubs: ['♣Q', '♣J', '♣10', '♣8', '♣5'] },
    { label: '9-8-7-6-5-4 (6c, pure length)', clubs: ['♣9', '♣8', '♣7', '♣6', '♣5', '♣4'] },
  ];

  const filler = ['♦9', '♦5', '♥8', '♥4', '♠6', '♠3'];
  for (const tc of cases) {
    const handIds = [...tc.clubs, ...filler.slice(0, 10 - tc.clubs.length)];
    const res = computeSuitRunoutCombos({
      suit: '♣',
      mySeat: 0,
      hand: cards(handIds),
      seenIds: new Set(),
      voids: [{}, {}, {}, {}, {}],
      seatHandCounts: [10, 10, 10, 10, 10],
      trickNo: 0,
      isNT: true,
      kittyUnseenCount: 0,
    });
    const myIdx = tc.clubs.map(id => RANKS_ORDER.indexOf(id.slice(1))).sort((a, b) => b - a);
    const sim = simMeanRunoutWins(myIdx, 14000);

    // Uninterrupted streak must match exact Keiteki Same-2 MC truth within 0.08 tricks!
    assert.ok(
      Math.abs(res.expectedUninterruptedWins - sim.meanStreak) < 0.08,
      `[${tc.label}] Uninterrupted expected (${res.expectedUninterruptedWins}) vs MC (${sim.meanStreak.toFixed(3)})`,
    );
    // Total runout wins must match exact MC truth within 0.35 tricks across all 6 completely different hand structures!
    assert.ok(
      Math.abs(res.expectedTotalRunoutWins - sim.meanTotal) < 0.35,
      `[${tc.label}] Total runout expected (${res.expectedTotalRunoutWins}) vs MC (${sim.meanTotal.toFixed(3)})`,
    );
  }
});

test('computeSuitRunoutCombos discounts Color side suits by ruff risk and evaluates trump suits with 正J/裏J', () => {
  // 1) Color contract ♥ trump: side suit ♦A,K,Q,10,4 loses huge runout value while enemy trumps remain!
  const handSide = cards(['♦A', '♦K', '♦Q', '♦10', '♦4', '♥9', '♥6', '♣5', '♠7', '♠4']);
  const withTrumps = computeSuitRunoutCombos({
    suit: '♦',
    mySeat: 0,
    hand: handSide,
    seenIds: new Set(),
    voids: [{}, {}, {}, {}, {}],
    seatHandCounts: [10, 10, 10, 10, 10],
    trickNo: 0,
    isNT: false,
    enemyMask: [false, true, false, true, true],
    trumpSuit: '♥',
    unseenTrumps: 10,
  });
  const trumpsGone = computeSuitRunoutCombos({
    suit: '♦',
    mySeat: 0,
    hand: handSide,
    seenIds: new Set(),
    voids: [{}, {}, {}, {}, {}],
    seatHandCounts: [10, 10, 10, 10, 10],
    trickNo: 0,
    isNT: false,
    enemyMask: [false, true, false, true, true],
    trumpSuit: '♥',
    unseenTrumps: 0,
  });
  assert.ok(
    withTrumps.effectiveRunoutWins < trumpsGone.effectiveRunoutWins - 1.2,
    `Color side-suit effective wins with 10 unseen trumps (${withTrumps.effectiveRunoutWins}) must be heavily discounted vs 0 trumps (${trumpsGone.effectiveRunoutWins})`,
  );

  // 2) Trump suit runout with 正J (♥J) + 裏J (♦J) + ♥A + ♥K + ♥9 (5 effective trumps, immune to ruffs & Same-2 on rounds 1-2!)
  const handTrumps = cards(['♥J', '♦J', '♥A', '♥K', '♥9', '♣A', '♣5', '♦6', '♠8', '♠4']);
  const trumpRunout = computeSuitRunoutCombos({
    suit: '♥',
    mySeat: 0,
    hand: handTrumps,
    seenIds: new Set(),
    voids: [{}, {}, {}, {}, {}],
    seatHandCounts: [10, 10, 10, 10, 10],
    trickNo: 1, // Trick 1 (Same-2 ON!), yet 正J & 裏J are immune!
    isNT: false,
    trumpSuit: '♥',
    unseenTrumps: 9,
  });
  assert.equal(trumpRunout.myLength, 5, 'Must include 裏J (♦J) in ♥ trump ladder');
  assert.equal(trumpRunout.round1SameTwoRisk, 0, '正J on round 1 is immune to Same-2');
  assert.equal(trumpRunout.round2SameTwoRisk, 0, '裏J on round 2 is immune to Same-2');
  assert.ok(trumpRunout.expectedUninterruptedWins > 4.0, `♥J,♦J,♥A,♥K,♥9 should expect > 4.0 uninterrupted trump rounds, got ${trumpRunout.expectedUninterruptedWins}`);
  assert.ok(trumpRunout.exhaustAllOppsProb > 0.85, `5 effective trumps should exhaust opponents > 85% of the time, got ${trumpRunout.exhaustAllOppsProb}`);

  // 3) computeHandRunoutSummary ranks strongest suit cleanly
  const summary = computeHandRunoutSummary({
    mySeat: 0,
    hand: cards(['♣A', '♣K', '♣10', '♣7', '♣4', '♦9', '♦5', '♥8', '♥4', '♠6']),
    seenIds: new Set(),
    voids: [{}, {}, {}, {}, {}],
    seatHandCounts: [10, 10, 10, 10, 10],
    trickNo: 0,
    isNT: true,
  });
  assert.equal(summary.bestSuit?.suit, '♣');
  assert.ok(summary.bySuit['♣'].expectedTotalRunoutWins > 3.5);
});

test('COM strength integration: general suit-runout combos drive bidding, kitty discard, lead selection, and off-suit slough protection', () => {
  // 1) Bidding: 5-card K-Q-J-9-5 + entry (♠A) rates significantly higher in NT offensive potential & expected points
  //    than a scattered hand with identical face count (♠A, ♦A, K, Q, J) and identical minLen=1 (singleton ♠A)
  const longSuitHand = cards(['♣K', '♣Q', '♣J', '♣9', '♣5', '♠A', '♦A', '♦3', '♥8', '♥4']);
  const scatteredHand = cards(['♣K', '♣5', '♣9', '♦A', '♦Q', '♦3', '♥J', '♥8', '♥4', '♠A']);
  const longAnalysis = analyzeHandForBid(longSuitHand, 'NT', {});
  const scatteredAnalysis = analyzeHandForBid(scatteredHand, 'NT', {});
  assert.ok(
    longAnalysis.offensive.totalPotential > scatteredAnalysis.offensive.totalPotential + 0.4,
    `5-card ♣K-Q-J-9-5 must earn strong suit-runout offensive potential (${longAnalysis.offensive.totalPotential}) vs scattered hand (${scatteredAnalysis.offensive.totalPotential})`,
  );
  assert.ok(
    longAnalysis.bidOutcome.napExpected > scatteredAnalysis.bidOutcome.napExpected + 0.4,
    `5-card runout NT hand expected points (${longAnalysis.bidOutcome.napExpected}) must exceed scattered hand (${scatteredAnalysis.bidOutcome.napExpected})`,
  );

  // 2) Open-Kitty 66-pair discard: keep 5-card ♣A,K,10,7,4 intact and discard dead short-suit spots (♦6, ♥5 / ♦3)
  const hand12 = cards(['♣A', '♣K', '♣10', '♣7', '♣4', '♠A', '♥A', '♦A', '♦K', '♦6', '♥5', '♦3']);
  const kittyEval = evaluateKittyChoices(hand12, 'NT', { targetBid: 14 });
  const bestDiscardIds = new Set<string>((kittyEval.best?.cards || []).map((c: Card) => c.id));
  const discardedClubs = [...bestDiscardIds].filter(id => id.startsWith('♣'));
  assert.equal(
    discardedClubs.length,
    0,
    `Optimal NT kitty discard must keep 5-card ♣A,K,10,7,4 intact instead of discarding ${discardedClubs.join(',')}`,
  );

  // 3) Play Lead: on NT Trick 0 (Same-2 OFF), prefer leading the 5-card A-K-Q-9-4 runout suit (♣A) over a short ♦A-6
  const ntContract: Contract = {
    nap: 0,
    deputy: 2,
    solo: false,
    suit: 'NT',
    num: 14,
    call: cardById('♠A'),
    revealedCall: false,
  };
  const leadHand = cards(['♣A', '♣K', '♣Q', '♣9', '♣4', '♦A', '♦6', '♥7', '♥4', '♠5']);
  const leadChoice = grandmasterChooseCard(
    0, leadHand, leadHand, [], 0, ntContract, [0, 0, 0, 0, 0], 0, [{}, {}, {}, {}, {}], null, new Set(),
  );
  assert.equal(
    leadChoice.id,
    '♣A',
    `NT Trick 0 lead should cash ♣A from high-runout ♣A,K,Q,9,4 over short ♦A,6 (got ${leadChoice.id})`,
  );

  // 4) Off-Suit Slough Protection: void in led ♠, holding ♣A,K,10,7,4 + dead ♥5, must pitch ♥5 instead of breaking ♣ runout by pitching ♣4!
  const sloughHand = cards(['♣A', '♣K', '♣10', '♣7', '♣4', '♥5']);
  const sloughTrick = [{ seat: 1, card: cardById('♠K') }];
  const sloughChoice = grandmasterChooseCard(
    0,
    sloughHand,
    sloughHand,
    sloughTrick,
    4,
    ntContract,
    [6, 2, 0, 0, 0],
    0,
    [{ '♠': true }, {}, {}, {}, {}],
    null,
    new Set(['♠K', '♣2', '♣3', '♣5', '♥2', '♥3', '♥4', '♦2', '♦3', '♦4', '♦5', '♦6', '♦7', '♦8', '♦9', '♠2', '♠3', '♠4', '♠5', '♠6']),
  );
  assert.equal(
    sloughChoice.id,
    '♥5',
    `Off-suit discard must pitch dead ♥5 rather than destroying 5-card ♣A,K,10,7,4 runout suit (got ${sloughChoice.id})`,
  );
});

test('computeSuitLeadOrderCombos identifies optimal high-vs-low-vs-cashDuck-vs-honorPressure lead order across all classic Keiteki archetypes', () => {
  const baseSeatCounts = [10, 10, 10, 10, 10];
  const emptyVoids: Array<Record<string, boolean>> = [{}, {}, {}, {}, {}];

  // 1) ♣A,K,10,7,4 on NT Trick 0 (Same-2 OFF): HIGH_FIRST (♣A) beats LOW_FIRST (♣4)!
  const ak10Hand = cards(['♣A', '♣K', '♣10', '♣7', '♣4', '♦9', '♦5', '♥8', '♥4', '♠6']);
  const ak10T0 = computeSuitLeadOrderCombos({
    suit: '♣',
    mySeat: 0,
    hand: ak10Hand,
    seenIds: new Set(),
    voids: emptyVoids,
    seatHandCounts: baseSeatCounts,
    trickNo: 0,
    isNT: true,
    kittyUnseenCount: 0,
  });
  const ak10T0High = ak10T0.options.find(o => o.strategy === 'HIGH_FIRST')!;
  const ak10T0Low = ak10T0.options.find(o => o.strategy === 'LOW_FIRST')!;
  assert.equal(ak10T0.recommended.firstCardId, '♣A', `Trick 0 ♣A,K,10,7,4 must lead ♣A first, got ${ak10T0.recommended.firstCardId}`);
  assert.ok(
    ak10T0High.compositeEV > ak10T0Low.compositeEV + 0.5,
    `Trick 0 HIGH_FIRST (${ak10T0High.compositeEV}) must beat LOW_FIRST (${ak10T0Low.compositeEV})`,
  );

  // 2) ♣A,K,10,7,4 on NT Trick 1 (Same-2 ON, ♣2 unseen): LOW_FIRST (♣4) CRUSHES HIGH_FIRST (♣A)!
  const ak10T1 = computeSuitLeadOrderCombos({
    suit: '♣',
    mySeat: 0,
    hand: ak10Hand,
    seenIds: new Set(),
    voids: emptyVoids,
    seatHandCounts: baseSeatCounts,
    trickNo: 1,
    isNT: true,
    kittyUnseenCount: 0,
  });
  const ak10T1High = ak10T1.options.find(o => o.strategy === 'HIGH_FIRST')!;
  const ak10T1Low = ak10T1.options.find(o => o.strategy === 'LOW_FIRST')!;
  assert.equal(ak10T1.recommended.strategy, 'LOW_FIRST', `Trick 1 ♣A,K,10,7,4 with unseen ♣2 must choose LOW_FIRST, got ${ak10T1.recommended.strategy}`);
  assert.equal(ak10T1.recommended.firstCardId, '♣4');
  assert.ok(ak10T1High.sameTwoAmbushProb > 0.65, `HIGH_FIRST Same-2 ambush prob on Trick 1 must exceed 65%, got ${ak10T1High.sameTwoAmbushProb}`);
  assert.ok(
    ak10T1Low.compositeEV > ak10T1High.compositeEV + 1.5,
    `Trick 1 LOW_FIRST (${ak10T1Low.compositeEV}) must crush HIGH_FIRST (${ak10T1High.compositeEV})`,
  );

  // 3) ♣A,Q,10,8,5,3 on NT Trick 0 (gap K,J, ample entries): CASH_THEN_DUCK (♣A → ♣3 → ♣Q) beats naive HIGH_FIRST (♣A → ♣Q)!
  const aqHand = cards(['♣A', '♣Q', '♣10', '♣8', '♣5', '♣3', '♦A', '♦6', '♥A', '♥4']);
  const aqT0 = computeSuitLeadOrderCombos({
    suit: '♣',
    mySeat: 0,
    hand: aqHand,
    seenIds: new Set(),
    voids: emptyVoids,
    seatHandCounts: baseSeatCounts,
    trickNo: 0,
    isNT: true,
    kittyUnseenCount: 0,
  });
  const aqHigh = aqT0.options.find(o => o.strategy === 'HIGH_FIRST')!;
  const aqCashDuck = aqT0.options.find(o => o.strategy === 'CASH_THEN_DUCK')!;
  assert.ok(aqCashDuck, 'A-Q-10-8-5-3 must evaluate CASH_THEN_DUCK strategy');
  assert.ok(
    aqCashDuck.expectedFaceNet > aqHigh.expectedFaceNet + 0.3,
    `CASH_THEN_DUCK face net (${aqCashDuck.expectedFaceNet}) must beat naive HIGH_FIRST (${aqHigh.expectedFaceNet}) by saving ♣Q from ♣K`,
  );
  assert.ok(
    aqCashDuck.compositeEV > aqHigh.compositeEV,
    `CASH_THEN_DUCK EV (${aqCashDuck.compositeEV}) must beat naive HIGH_FIRST (${aqHigh.compositeEV})`,
  );

  // 4) ♣K,Q,J,9,5 on NT Trick 0 (missing ♣A):
  //    - With ample outside entries (2.5): LOW_FIRST (♣5) beats HIGH_FIRST (♣K) on face net & compositeEV!
  //    - With scarce outside entries (0.2): HONOR_PRESSURE (♣J) has strictly fewer re-entries needed than LOW_FIRST (♣5)!
  const kqjHand = cards(['♣K', '♣Q', '♣J', '♣9', '♣5', '♦A', '♦6', '♥A', '♥4', '♠5']);
  const kqjRich = computeSuitLeadOrderCombos({
    suit: '♣',
    mySeat: 0,
    hand: kqjHand,
    seenIds: new Set(),
    voids: emptyVoids,
    seatHandCounts: baseSeatCounts,
    trickNo: 0,
    isNT: true,
    kittyUnseenCount: 0,
    outsideEntries: 2.5,
  });
  const kqjRichLow = kqjRich.options.find(o => o.strategy === 'LOW_FIRST')!;
  const kqjRichPress = kqjRich.options.find(o => o.strategy === 'HONOR_PRESSURE')!;
  assert.ok(kqjRichPress && kqjRichPress.firstCardId === '♣J', 'K-Q-J-9-5 must offer HONOR_PRESSURE starting with ♣J');
  assert.equal(kqjRich.recommended.strategy, 'LOW_FIRST', `With ample entries, K-Q-J-9-5 should lead low ♣5 to avoid donating face card, got ${kqjRich.recommended.strategy}`);
  assert.ok(
    kqjRichLow.expectedFaceNet > kqjRichPress.expectedFaceNet + 0.3,
    `LOW_FIRST face net (${kqjRichLow.expectedFaceNet}) must beat HONOR_PRESSURE (${kqjRichPress.expectedFaceNet})`,
  );
  assert.ok(
    kqjRichPress.reentriesNeeded < kqjRichLow.reentriesNeeded,
    `HONOR_PRESSURE reentries (${kqjRichPress.reentriesNeeded}) must be lower than LOW_FIRST (${kqjRichLow.reentriesNeeded})`,
  );

  // 5) Pure length ♣9,8,7,5,3 (missing A,K,Q,J,10,6,4): LOW_FIRST (♣3) strictly beats HIGH_FIRST (♣9)!
  const pureLenHand = cards(['♣9', '♣8', '♣7', '♣5', '♣3', '♦6', '♦4', '♥7', '♥4', '♠5']);
  const pureLen = computeSuitLeadOrderCombos({
    suit: '♣',
    mySeat: 0,
    hand: pureLenHand,
    seenIds: new Set(),
    voids: emptyVoids,
    seatHandCounts: baseSeatCounts,
    trickNo: 0,
    isNT: true,
    kittyUnseenCount: 0,
  });
  const pureHigh = pureLen.options.find(o => o.strategy === 'HIGH_FIRST')!;
  const pureLow = pureLen.options.find(o => o.strategy === 'LOW_FIRST')!;
  assert.equal(pureLen.recommended.strategy, 'LOW_FIRST');
  assert.equal(pureLen.recommended.firstCardId, '♣3');
  assert.ok(
    pureLow.expectedWins > pureHigh.expectedWins,
    `Pure length LOW_FIRST (${pureLow.expectedWins}) must win more tail tricks than HIGH_FIRST (${pureHigh.expectedWins})`,
  );

  // 6) Color Trump ♥J,♦J,♥A,♥K,♥9 on Trick 1: HIGH_FIRST (♥J) crushes LOW_FIRST (♥9) with 0% Same-2 ambush!
  const trumpHand = cards(['♥J', '♦J', '♥A', '♥K', '♥9', '♣A', '♣5', '♦6', '♠8', '♠4']);
  const trumpOrder = computeSuitLeadOrderCombos({
    suit: '♥',
    mySeat: 0,
    hand: trumpHand,
    seenIds: new Set(),
    voids: emptyVoids,
    seatHandCounts: baseSeatCounts,
    trickNo: 1,
    isNT: false,
    trumpSuit: '♥',
    unseenTrumps: 9,
  });
  assert.equal(trumpOrder.recommended.strategy, 'HIGH_FIRST');
  assert.equal(trumpOrder.recommended.firstCardId, '♥J');
  assert.equal(trumpOrder.recommended.sameTwoAmbushProb, 0);

  // 7) COM Play verification: holding ♣9,8,7,5,3 + low side cards on NT Trick 0, COM leads low ♣3 (NOT ♣9)!
  const ntContract: Contract = {
    nap: 0,
    deputy: 2,
    solo: false,
    suit: 'NT',
    num: 14,
    call: cardById('♠A'),
    revealedCall: false,
  };
  const chosenPureLen = grandmasterChooseCard(
    0, pureLenHand, pureLenHand, [], 0, ntContract, [0, 0, 0, 0, 0], 0, emptyVoids, null, new Set(),
  );
  assert.notEqual(chosenPureLen.id, '♣9', `COM must never waste top spot ♣9 on Trick 0 from ♣9,8,7,5,3 (got ${chosenPureLen.id})`);
});



