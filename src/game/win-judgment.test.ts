import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildBotPlaySafeContract,
  buildViewerSafeContract,
  evaluateRoundEarlyFinish,
  formatDeclarationDisplay,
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
// Acceptance Test 1: Unrevealed Loss Confirmation (ALL bids 13..20 + boundary controls)
// =====================================================================
test('Acceptance 1: unrevealed Alliance loss triggers immediate earlyFinish across all bids 13..20 and keeps 20-num boundary ongoing', () => {
  for (let num = 13; num <= 20; num++) {
    const lossThreshold = 21 - num; // 13->8, 14->7, 15->6, 16->5, 17->4, 18->3, 19->2, 20->1
    const boundary = 20 - num; // 13->7, 14->6, 15->5, 16->4, 17->3, 18->2, 19->1, 20->0

    for (const suit of ['♠', '♥', 'NT'] as const) {
      for (const solo of [false, true]) {
        const contract: Contract = {
          nap: 0,
          suit,
          num,
          bidNum: num,
          effectiveNum: num,
          solo,
          deputy: solo ? 0 : 2,
          revealedCall: false,
          call: cardById('♦2'),
        };

        // At 21 - num -> MUST terminate immediately without waiting for revealedCall
        assert.equal(
          evaluateRoundEarlyFinish({
            round: 1,
            mult: 1,
            matchScores: [0, 0, 0, 0, 0],
            contract,
            playerPoints: [0, lossThreshold, 0, 0, 0],
            allianceKittyPoints: 0,
          }),
          true,
          `Expected loss earlyFinish for bid=${num}, suit=${suit}, solo=${solo}, allyPts=${lossThreshold}`,
        );

        // At boundary 20 - num (with napPts < num) -> MUST remain ongoing
        assert.equal(
          evaluateRoundEarlyFinish({
            round: 1,
            mult: 1,
            matchScores: [0, 0, 0, 0, 0],
            contract,
            playerPoints: [0, boundary, 0, 0, 0],
            allianceKittyPoints: 0,
          }),
          false,
          `Expected ongoing at boundary for bid=${num}, suit=${suit}, solo=${solo}, allyPts=${boundary}`,
        );
      }
    }
  }

  // Full applyPlayCard trick flow for bid=15 unrevealed: Seat 1 takes 6th Alliance face on trick 8 -> immediate earlyFinish
  const st = makePlayState({
    contract: { nap: 0, suit: '♠', num: 15, bidNum: 15, solo: false, deputy: 2, revealedCall: false, call: cardById('♦2') },
    points: [3, 4, 2, 1, 0], // Nap(0)+Dep(2)=5, Ally(1+3+4+kitty=4+1+0+0=5)
    allianceKittyPoints: 0,
    hands: [
      [cardById('♥3'), cardById('♣3')],
      [cardById('♥A'), cardById('♣4')],
      [cardById('♥4'), cardById('♦2')],
      [cardById('♥5'), cardById('♣5')],
      [cardById('♥6'), cardById('♣6')],
    ],
    trickNo: 8,
    activeSeat: 0,
  });
  let cur = applyPlayCard(st, 0, '♥3');
  cur = applyPlayCard(cur, 1, '♥A'); // +1 face -> Ally hits 6 (> 20 - 15 = 5)!
  cur = applyPlayCard(cur, 2, '♥4');
  cur = applyPlayCard(cur, 3, '♥5');
  cur = applyPlayCard(cur, 4, '♥6');
  assert.equal(cur.contract?.revealedCall, false);
  assert.equal(cur.phase, 'trick-end');
  assert.equal(cur.earlyFinish, true);

  const settled = advanceAfterTrick(cur);
  assert.equal(settled.phase, 'round-result');
  assert.equal(settled.lastResult?.made, false);
  assert.equal(settled.lastResult?.deputy, 2);
  assert.equal(settled.lastResult?.points, 5);
});

// =====================================================================
// Acceptance Test 2: Unrevealed Win Confirmation (bids 13..20, hidden deputy points, boundary controls)
// =====================================================================
test('Acceptance 2: unrevealed Napoleon win including secret deputy points triggers immediate earlyFinish and respects boundaries', () => {
  for (let num = 13; num <= 20; num++) {
    for (const solo of [false, true]) {
      const contract: Contract = {
        nap: 0,
        suit: num === 16 ? 'NT' : '♠',
        num,
        bidNum: num,
        effectiveNum: num,
        solo,
        deputy: solo ? 0 : 2,
        revealedCall: false,
        call: cardById('♦2'),
      };
      const napPtsArr = solo ? [num, 0, 0, 0, 0] : [Math.floor(num / 2), 0, Math.ceil(num / 2), 0, 0];
      const allyPtsInit = num === 20 ? 0 : 1; // At least 1 ally face guarantees no 20-take for num < 20
      assert.equal(
        evaluateRoundEarlyFinish({
          round: 1,
          mult: 1,
          matchScores: [0, 0, 0, 0, 0],
          contract,
          playerPoints: [napPtsArr[0], allyPtsInit, napPtsArr[2], 0, 0],
          allianceKittyPoints: 0,
        }),
        true,
        `Expected win earlyFinish for bid=${num}, solo=${solo}`,
      );

      // Boundary control: num - 1 points (with 1 ally pt for num < 20, 0 ally pt for num = 20) -> MUST remain ongoing
      const lessArr = solo ? [num - 1, allyPtsInit, 0, 0, 0] : [Math.floor((num - 1) / 2), allyPtsInit, Math.ceil((num - 1) / 2), 0, 0];
      assert.equal(
        evaluateRoundEarlyFinish({
          round: 1,
          mult: 1,
          matchScores: [0, 0, 0, 0, 0],
          contract,
          playerPoints: lessArr,
          allianceKittyPoints: 0,
        }),
        false,
        `Expected ongoing at num-1=${num - 1} for bid=${num}, solo=${solo}`,
      );

      // Boundary control: num < 20, napPts >= num, allyPts === 0, napPts + R === 20 -> MUST remain ongoing
      if (num < 20) {
        assert.equal(
          evaluateRoundEarlyFinish({
            round: 1,
            mult: 1,
            matchScores: [0, 0, 0, 0, 0],
            contract,
            playerPoints: napPtsArr,
            allianceKittyPoints: 0,
          }),
          false,
          `Expected ongoing when allyPts=0 and napPts=${num} < 20`,
        );
      }
    }
  }

  // Full engine applyPlayCard flow: hidden Deputy (Seat 2) takes a face card bringing Nap(7)+Dep(8)=15 with allyPts=1 pre-reveal!
  const stWin = makePlayState({
    contract: { nap: 0, suit: '♠', num: 15, bidNum: 15, solo: false, deputy: 2, revealedCall: false, call: cardById('♣2') },
    points: [7, 1, 7, 0, 0], // Nap=7, Seat1=1 (ally), Seat2(secret deputy)=7 -> 14 before trick
    allianceKittyPoints: 0,
    hands: [
      [cardById('♥3'), cardById('♣3')],
      [cardById('♥4'), cardById('♣4')],
      [cardById('♥K'), cardById('♣2')], // Deputy wins ♥K (+1 face -> Nap+Dep=15!) without playing call ♣2
      [cardById('♥5'), cardById('♣5')],
      [cardById('♥6'), cardById('♣6')],
    ],
    trickNo: 8,
    activeSeat: 0,
  });
  let cur = applyPlayCard(stWin, 0, '♥3');
  cur = applyPlayCard(cur, 1, '♥4');
  cur = applyPlayCard(cur, 2, '♥K');
  cur = applyPlayCard(cur, 3, '♥5');
  cur = applyPlayCard(cur, 4, '♥6');
  assert.equal(cur.contract?.revealedCall, false);
  assert.equal(cur.phase, 'trick-end');
  assert.equal(cur.earlyFinish, true);

  const settled = advanceAfterTrick(cur);
  assert.equal(settled.phase, 'round-result');
  assert.equal(settled.lastResult?.made, true);
  assert.equal(settled.lastResult?.deputy, 2);
  assert.equal(settled.lastResult?.points, 15);
});

// =====================================================================
// Acceptance Test 3: 20-pt All-Take Loss (pre-reveal & revealed) + non-termination guard
// =====================================================================
test('Acceptance 3: 20-pt All-Take Loss terminates immediately for num < 20 pre-reveal and post-reveal, while < 20 with ally=0 stays ongoing', () => {
  // Pre-reveal 20-pt all-take via Nap + hidden Deputy = 20 on bid 15
  assert.equal(
    evaluateRoundEarlyFinish({
      round: 1,
      mult: 1,
      matchScores: [0, 0, 0, 0, 0],
      contract: { nap: 0, suit: '♠', num: 15, bidNum: 15, solo: false, deputy: 2, revealedCall: false, call: cardById('♣2') },
      playerPoints: [14, 0, 6, 0, 0],
      allianceKittyPoints: 0,
    }),
    true,
  );

  // Revealed 20-pt all-take on bid 19
  assert.equal(
    evaluateRoundEarlyFinish({
      round: 1,
      mult: 1,
      matchScores: [0, 0, 0, 0, 0],
      contract: { nap: 0, suit: '♠', num: 19, bidNum: 19, solo: false, deputy: 2, revealedCall: true, call: cardById('♣2') },
      playerPoints: [16, 0, 4, 0, 0],
      allianceKittyPoints: 0,
    }),
    true,
  );

  // Non-termination guard: bid=15, Nap+Dep=16, allyPts=0, R=4 -> ongoing (could win or hit 20-all-take)
  assert.equal(
    evaluateRoundEarlyFinish({
      round: 1,
      mult: 1,
      matchScores: [0, 0, 0, 0, 0],
      contract: { nap: 0, suit: '♠', num: 15, bidNum: 15, solo: false, deputy: 2, revealedCall: false, call: cardById('♣2') },
      playerPoints: [10, 0, 6, 0, 0],
      allianceKittyPoints: 0,
    }),
    false,
  );

  // bid=20 with 20 pts -> Nap wins immediately (NOT allTakeLoss)
  const st20 = makePlayState({
    round: 1,
    contract: { nap: 0, suit: '♠', num: 20, bidNum: 20, solo: false, deputy: 2, revealedCall: false, call: cardById('♣2') },
    points: [14, 0, 6, 0, 0],
    hands: [[], [], [], [], []],
  });
  const ended20 = finishRound(st20);
  assert.equal(ended20.lastResult?.made, true);
  assert.equal(ended20.lastResult?.allTakeLoss, false);

  // bid=15 with 20 pts pre-reveal -> settles allTakeLoss = true, made = false
  const st15 = makePlayState({
    round: 1,
    contract: { nap: 0, suit: '♠', num: 15, bidNum: 15, solo: false, deputy: 2, revealedCall: false, call: cardById('♣2') },
    points: [14, 0, 6, 0, 0],
    hands: [[], [], [], [], []],
  });
  const ended15 = finishRound(st15);
  assert.equal(ended15.lastResult?.allTakeLoss, true);
  assert.equal(ended15.lastResult?.made, false);
});

// =====================================================================
// Acceptance Test 4: Undetermined internal state stays ongoing (pre-reveal & revealed)
// =====================================================================
test('Acceptance 4: undetermined internal state remains ongoing both pre-reveal and post-reveal', () => {
  for (const revealedCall of [false, true]) {
    assert.equal(
      evaluateRoundEarlyFinish({
        round: 1,
        mult: 1,
        matchScores: [0, 0, 0, 0, 0],
        contract: { nap: 0, suit: '♠', num: 15, bidNum: 15, solo: false, deputy: 2, revealedCall, call: cardById('♥K') },
        playerPoints: [8, 2, 4, 2, 0], // napPts = 12 < 15, allyPts = 4 <= 5
        allianceKittyPoints: 1, // allyPts = 5 <= 5
      }),
      false,
    );
  }
});

// =====================================================================
// Acceptance Test 5: canDeclareWin (pre-reveal both sides, All-Take block, 20-face accounting, ZERO secret leaks)
// =====================================================================
test('Acceptance 5: canDeclareWin uses true internal state pre-reveal for both sides, blocks 20-take, and serialized payloads never leak secrets', () => {
  const handCards = [cardById('♠A'), cardById('♣3'), cardById('♦3'), cardById('♥3'), cardById('♠3')];
  const kittyCards = [cardById('♣4'), cardById('♦4')]; // 0 faces in kitty
  const excluded = new Set([...handCards.map(c => c.id), ...kittyCards.map(c => c.id)]);
  const playedAllButLast5: Card[] = [];
  for (const s of ['♣', '♦', '♥', '♠'] as const) {
    for (const r of ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A'] as const) {
      const id = `${s}${r}`;
      if (!excluded.has(id)) playedAllButLast5.push(cardById(id));
    }
  }
  assert.equal(playedAllButLast5.length, 45);

  // 5A: Nap (Seat 0) pre-reveal: Seat0=10, Seat2(secret deputy)=4, Ally(Seat1+3+4)=5 => remaining=1 (♠A in Seat0 hand)
  // True internal Nap = 10 + 4 + 1 = 15 >= 15 (and Ally = 5 >= 1 -> no 20-take!) -> canDeclareWin MUST be TRUE!
  const contract5A: Contract = {
    nap: 0,
    suit: '♠',
    num: 15,
    bidNum: 15,
    solo: false,
    deputy: 2,
    revealedCall: false,
    call: cardById('♣2'),
  };
  const sharedCtxNap = {
    hand: [cardById('♠A')],
    trick: [],
    trickNo: 9,
    round: 1,
    mult: 1,
    matchScores: [0, 0, 0, 0, 0],
    contract: contract5A,
    playedCards: playedAllButLast5,
    discardedKitty: kittyCards,
    voids: [{}, {}, {}, {}, {}],
    seat: 0,
    players: [{ handCount: 1 }, { handCount: 1 }, { handCount: 1 }, { handCount: 1 }, { handCount: 1 }],
    points: [10, 2, 4, 2, 1], // Total=19, remaining=1 (♠A)
    allianceKittyPoints: 0,
  };
  assert.equal(canDeclareWin(sharedCtxNap), true);

  // Secret Deputy (Seat 2) holding master ♠A also passes canDeclareWin pre-reveal
  assert.equal(canDeclareWin({ ...sharedCtxNap, seat: 2 }), true);

  // Settle via declareEarlyWin -> 100% guaranteed win (made = true)
  const stWinNap = makePlayState({
    contract: contract5A,
    hands: [[cardById('♠A')], [cardById('♣2')], [cardById('♦2')], [cardById('♥2')], [cardById('♠2')]],
    points: [10, 2, 4, 2, 1],
    discardedKitty: kittyCards,
    playedCards: playedAllButLast5.map(c => ({ ...c, seat: 0 })),
    trickNo: 9,
    activeSeat: 0,
  });
  const settledNap = declareEarlyWin(stWinNap, 0);
  assert.equal(settledNap.lastResult?.made, true);
  assert.equal(settledNap.lastResult?.allTakeLoss, false);
  assert.equal(settledNap.lastResult?.points, 15);

  // 5B: Block Nap when sweeping remaining face creates 20-pt All-Take Loss!
  // Seat0=10, Seat2(deputy)=9, others=0, remaining=1 (♠A) -> finalNap = 20 on bid=15 -> MUST be FALSE!
  assert.equal(
    canDeclareWin({ ...sharedCtxNap, points: [10, 0, 9, 0, 0] }),
    false,
  );

  // 5C: Block when internal Nap points fall short (Seat0=9, Seat2=4, Ally=6 -> finalNap=14 < 15 -> FALSE)
  assert.equal(
    canDeclareWin({ ...sharedCtxNap, points: [9, 3, 4, 2, 1] }),
    false,
  );

  // 5D: Alliance Seat 3 pre-reveal holding master ♠A:
  // Seat0=10, Seat2(deputy)=4, Seat3(ally)=2, kitty=3 -> taken=19, remaining=1 (♠A) -> Ally total = 2 + 3 + 1 = 6 > 20 - 15 = 5 -> TRUE!
  assert.equal(
    canDeclareWin({
      ...sharedCtxNap,
      seat: 3,
      points: [10, 0, 4, 2, 0],
      allianceKittyPoints: 3,
    }),
    true,
  );

  // 5E: Verify viewer-safe & COM AI play contracts STILL strictly hide deputy/effectiveNum pre-reveal!
  const publicNap = serializePublicStateForSeat(stWinNap, 0);
  assert.equal(publicNap.contract?.deputy, -1);
  assert.equal(publicNap.contract?.solo, false);
  assert.equal(publicNap.players[2].role, '');
  const aiNap = buildBotPlaySafeContract({
    contract: contract5A,
    seat: 0,
    hand: [cardById('♠A')],
    round: 1,
    mult: 1,
    matchScores: [0, 0, 0, 0, 0],
  });
  assert.equal(aiNap.knownDeputy, -1);
  assert.equal(aiNap.contract.deputy, -1);
});

// =====================================================================
// Acceptance Test 6: All-Last (round=10) conditional display stays masked while internal effectiveNum drives earlyFinish
// =====================================================================
test('Acceptance 6: All-Last keeps conditional display pre-reveal while internal effectiveNum drives earlyFinish and result disclosure', () => {
  const cTeamedWith4th: Contract = {
    nap: 0,
    suit: '♠',
    num: 15,
    bidNum: 15,
    effectiveNum: 16, // Teamed with Seat 1 (4th place)
    solo: false,
    deputy: 1,
    revealedCall: false,
    call: cardById('♥K'),
  };

  // Viewer contract stays masked pre-reveal so HUD shows conditional suffix instead of leaking 16
  const viewerContract = buildViewerSafeContract({
    contract: cTeamedWith4th,
    viewerSeat: 0,
    viewerHand: [cardById('♠A')],
    phase: 'play',
    round: 10,
    mult: 1,
    matchScores: SCORES_DIFF,
  });
  assert.equal(viewerContract.num, 15);
  assert.equal(viewerContract.deputy, -1);
  assert.equal(
    formatDeclarationDisplay({
      round: 10,
      mult: 1,
      matchScores: SCORES_DIFF,
      contract: viewerContract,
      phase: 'play',
    }).fullText,
    '宣言 15♠（4位と組んだら16）',
  );

  // Internal judgment uses effectiveNum = 16 pre-reveal!
  // 1) Alliance = 5 > 20 - 16 = 4 -> immediate earlyFinish (even though 5 <= 20 - 15)
  assert.equal(
    evaluateRoundEarlyFinish({
      round: 10,
      mult: 1,
      matchScores: SCORES_DIFF,
      contract: cTeamedWith4th,
      playerPoints: [0, 0, 5, 0, 0],
      allianceKittyPoints: 0,
    }),
    true,
  );
  // 2) Nap + 4th = 15 (kitty = 1) -> NOT enough for effectiveNum=16 -> ongoing
  assert.equal(
    evaluateRoundEarlyFinish({
      round: 10,
      mult: 1,
      matchScores: SCORES_DIFF,
      contract: cTeamedWith4th,
      playerPoints: [15, 0, 0, 0, 0],
      allianceKittyPoints: 1,
    }),
    false,
  );
  // 3) If Seat 2 (3rd place) were deputy instead (effectiveNum = 15), same Nap=15, kitty=1 -> wins immediately!
  const cTeamedWith3rd: Contract = {
    ...cTeamedWith4th,
    deputy: 2,
    effectiveNum: 15,
  };
  assert.equal(
    evaluateRoundEarlyFinish({
      round: 10,
      mult: 1,
      matchScores: SCORES_DIFF,
      contract: cTeamedWith3rd,
      playerPoints: [15, 0, 0, 0, 0],
      allianceKittyPoints: 1,
    }),
    true,
  );
  assert.equal(
    evaluateRoundEarlyFinish({
      round: 10,
      mult: 1,
      matchScores: SCORES_DIFF,
      contract: cTeamedWith3rd,
      playerPoints: [0, 5, 0, 0, 0],
      allianceKittyPoints: 0,
    }),
    false,
  );

  // Full engine pre-reveal earlyFinish in All-Last discloses true deputy=1 & settled bid=16 on round-result
  const stAllLast = makePlayState({
    round: 10,
    matchScores: [-18, -4, 2, 10, 10],
    contract: { ...cTeamedWith4th, num: 15, bidNum: 15, effectiveNum: 16, deputy: 1, revealedCall: false, call: cardById('♥K') },
    points: [0, 0, 4, 0, 0],
    allianceKittyPoints: 0,
    hands: [
      [cardById('♠3'), cardById('♣3')],
      [cardById('♠4'), cardById('♥K')],
      [cardById('♠A'), cardById('♣4')],
      [cardById('♠5'), cardById('♣5')],
      [cardById('♠6'), cardById('♣6')],
    ],
    trickNo: 8,
    activeSeat: 2,
  });
  let cur = applyPlayCard(stAllLast, 2, '♠A'); // Ally Seat 2 takes +1 face -> ally=5 > 20-16!
  cur = applyPlayCard(cur, 3, '♠5');
  cur = applyPlayCard(cur, 4, '♠6');
  cur = applyPlayCard(cur, 0, '♠3');
  cur = applyPlayCard(cur, 1, '♠4');
  assert.equal(cur.contract?.revealedCall, false);
  assert.equal(cur.earlyFinish, true);
  const done = advanceAfterTrick(cur);
  assert.equal(done.lastResult?.made, false);
  assert.equal(done.lastResult?.deputy, 1);
  assert.equal(done.lastResult?.bid, 16);
});
