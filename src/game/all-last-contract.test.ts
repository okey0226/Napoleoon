import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildBotPlaySafeContract,
  computePublicAllLastContractInfo,
  evaluateRoundEarlyFinish,
  formatDeclarationDisplay,
  isPointsGuaranteedForDeclareWin,
} from './all-last-contract.ts';
import { cardById, legalCardsFor } from './constants.ts';
import {
  applyAuctionAction,
  applyDeputyCall,
  applyDiscard,
  applyPlayCard,
  createMatchState,
  declareEarlyWin,
  finishRound,
  isSoloForced,
  serializePublicStateForSeat,
} from './engine.ts';
import { canDeclareWin } from './ai-tactics.ts';

// 5th=0 (-14), 4th=1 (-4), 3rd=2 (+6) -> Case C normal=15, Case A teamed=16, Case B reverse=17・PO
const SCORES_DIFF = [-14, -4, 6, 6, 6];

function setupAllLastPlay(opts: {
  matchScores: number[];
  mult?: number;
  playoff?: boolean;
  napSeat: number;
  bidNum: number;
  deputyChoice: 'fourth' | 'third' | 'solo';
}) {
  const { matchScores, mult = 1, playoff = false, napSeat, bidNum, deputyChoice } = opts;
  let st = createMatchState(['P0', 'P1', 'P2', 'P3', 'P4'], [false, true, true, true, true]);
  st = {
    ...st,
    round: 10,
    mult,
    playoff,
    playoffCount: playoff ? 1 : 0,
    matchScores: [...matchScores],
    phase: 'auction',
    allLastConfirm: null,
    appeal: null,
    auction: {
      active: [true, true, true, true, true],
      approved: [false, false, false, false, false],
      minBid: 13,
      high: { num: 0, suit: '', player: -1, solo: false },
      requiredBidSeat: null,
      turnSeat: napSeat,
      version: 0,
      needsHumanConfirm: false,
    },
  };
  st = applyAuctionAction(st, napSeat, { type: 'bid', num: bidNum, suit: '♠' });
  for (let s = 0; s < 5; s++) {
    if (s !== napSeat) st = applyAuctionAction(st, s, { type: 'approve' });
  }
  st = applyAuctionAction(st, napSeat, { type: 'approve' });
  assert.equal(st.phase, 'discard');

  const dropIds = st.players[napSeat].hand.slice(0, 2).map(c => c.id);
  st = applyDiscard(st, napSeat, dropIds);
  assert.equal(st.phase, 'call');

  const targetSeat = deputyChoice === 'fourth' ? 1 : deputyChoice === 'third' ? 2 : napSeat;
  const callCard = st.players[targetSeat].hand[0];
  st = applyDeputyCall(st, napSeat, callCard);
  assert.equal(st.phase, 'play');
  return { state: st, callCard };
}

test('All-Last pre-reveal display, notices, and public serialized states are 100% invariant to whether 4th or 3rd is secret deputy', () => {
  const { state: sWith4th, callCard: call4th } = setupAllLastPlay({
    matchScores: SCORES_DIFF,
    napSeat: 0,
    bidNum: 15,
    deputyChoice: 'fourth',
  });
  const { state: sWith3rd, callCard: call3rd } = setupAllLastPlay({
    matchScores: SCORES_DIFF,
    napSeat: 0,
    bidNum: 15,
    deputyChoice: 'third',
  });

  // Internal contract keeps bidNum on `num` pre-reveal and stores effectiveNum privately
  assert.equal(sWith4th.contract?.bidNum, 15);
  assert.equal(sWith4th.contract?.effectiveNum, 16);
  assert.equal(sWith4th.contract?.num, 15);

  assert.equal(sWith3rd.contract?.bidNum, 15);
  assert.equal(sWith3rd.contract?.effectiveNum, 15);
  assert.equal(sWith3rd.contract?.num, 15);

  // Notices never leak 16, deputy seat, or solo
  assert.ok(!sWith4th.notice.includes('16'));
  assert.ok(!sWith4th.notice.includes('副官は'));
  assert.ok(!sWith4th.notice.includes('独り立ち'));
  assert.equal(sWith4th.notice.replace(call4th.id, 'CALL'), sWith3rd.notice.replace(call3rd.id, 'CALL'));

  for (let viewer = 0; viewer < 5; viewer++) {
    const pub4 = serializePublicStateForSeat(sWith4th, viewer);
    const pub3 = serializePublicStateForSeat(sWith3rd, viewer);
    assert.ok(pub4.contract && pub3.contract);
    assert.equal('effectiveNum' in pub4.contract, false, 'effectiveNum must NEVER be serialized');
    assert.equal('effectiveNum' in pub3.contract, false, 'effectiveNum must NEVER be serialized');
    assert.equal(pub4.contract.num, 15);
    assert.equal(pub3.contract.num, 15);
    assert.equal(pub4.contract.bidNum, 15);

    const disp4 = formatDeclarationDisplay({
      round: 10,
      mult: 1,
      matchScores: SCORES_DIFF,
      contract: pub4.contract,
      phase: pub4.phase,
    });
    const disp3 = formatDeclarationDisplay({
      round: 10,
      mult: 1,
      matchScores: SCORES_DIFF,
      contract: pub3.contract,
      phase: pub3.phase,
    });
    assert.equal(disp4.fullText, '宣言 15♠（4位と組んだら16）');
    assert.equal(disp3.fullText, '宣言 15♠（4位と組んだら16）');
    assert.equal(disp4.pointsTargetNum, 15);
    assert.equal(disp3.pointsTargetNum, 15);
  }

  // Zero deputy leak to Napoleon (`viewerSeat = 0`)
  const pubNap = serializePublicStateForSeat(sWith4th, 0);
  assert.equal(pubNap.contract?.deputy, -1);
  // Deputy itself (`viewerSeat = 1`) still knows its own role but NEVER receives effectiveNum in serialized contract
  const pubDep = serializePublicStateForSeat(sWith4th, 1);
  assert.equal(pubDep.contract?.deputy, 1);
  assert.equal(pubDep.contract?.num, 15);
});

test('Reverse condition (4th Napoleon teaming with 5th) shows ・PO suffix pre-reveal when applicable', () => {
  const { state } = setupAllLastPlay({
    matchScores: SCORES_DIFF,
    napSeat: 1, // 4th stands
    bidNum: 14,
    deputyChoice: 'fourth',
  });
  const pub = serializePublicStateForSeat(state, 2);
  const disp = formatDeclarationDisplay({
    round: 10,
    mult: 1,
    matchScores: SCORES_DIFF,
    contract: pub.contract!,
    phase: pub.phase,
  });
  assert.equal(disp.fullText, '宣言 14♠（5位と組んだら17・PO）');
});

test('Conditional suffix is omitted when bidNum >= upgradeBid, upgrade > 20 unachievable, or 3rd stands, and uses 位タイ for tied bottom seats', () => {
  // bidNum already >= upgrade (16 >= 16)
  const dSame = formatDeclarationDisplay({
    round: 10,
    mult: 1,
    matchScores: SCORES_DIFF,
    contract: { nap: 0, suit: '♠', num: 16, bidNum: 16, revealedCall: false },
  });
  assert.equal(dSame.fullText, '宣言 16♠');
  assert.equal(dSame.isConditional, false);

  // Extreme gap: 5th=[-120], 4th=[-110], 3rd=[50] -> teamed rawMin > 20 (unachievable), reverse unachievable
  const dUnachievable = formatDeclarationDisplay({
    round: 10,
    mult: 1,
    matchScores: [-120, -110, 50, 90, 90],
    contract: { nap: 1, suit: '♠', num: 14, bidNum: 14, revealedCall: false },
  });
  assert.equal(dUnachievable.fullText, '宣言 14♠');

  // 3rd stands (eligible tie at 4th): no upgrade applies to 3rd seat
  const dThird = formatDeclarationDisplay({
    round: 10,
    mult: 1,
    matchScores: [-10, -4, -4, 9, 9],
    contract: { nap: 2, suit: '♠', num: 14, bidNum: 14, revealedCall: false },
  });
  assert.equal(dThird.fullText, '宣言 14♠');

  // Bottom tied: [-10, -10, 0, 10, 10] -> 4位タイと組んだら15
  const dTied = formatDeclarationDisplay({
    round: 10,
    mult: 1,
    matchScores: [-10, -10, 0, 10, 10],
    contract: { nap: 0, suit: '♠', num: 13, bidNum: 13, revealedCall: false },
  });
  assert.equal(dTied.fullText, '宣言 13♠（4位タイと組んだら15）');
});

test('Instant switch on call card play updates contract.num to effectiveNum immediately mid-trick (< 5 cards)', () => {
  const { state: s0, callCard } = setupAllLastPlay({
    matchScores: SCORES_DIFF,
    napSeat: 0,
    bidNum: 15,
    deputyChoice: 'fourth',
  });

  const leadSuitCard = s0.players[0].hand.find(c => c.suit === callCard.suit);
  let st = s0;
  if (!leadSuitCard) {
    const altCard = cardById(`${callCard.suit}2`);
    st = {
      ...s0,
      players: s0.players.map((p, idx) =>
        idx === 0
          ? { ...p, hand: [altCard, ...p.hand.slice(0, 9)] }
          : { ...p, hand: p.hand.filter(c => c.id !== altCard.id) },
      ),
    };
  }
  const leadCard = st.players[0].hand.find(c => c.suit === callCard.suit) || legalCardsFor(st.players[0].hand, [], 0)[0];
  st = applyPlayCard(st, 0, leadCard.id);
  assert.equal(st.trick.length, 1);
  assert.equal(st.contract?.revealedCall, false);
  assert.equal(st.contract?.num, 15);

  const legal1 = legalCardsFor(st.players[1].hand, st.trick, st.trickNo);
  const canPlayCall = legal1.some(c => c.id === callCard.id);
  if (!canPlayCall) {
    st = {
      ...st,
      players: st.players.map((p, idx) => (idx === 1 ? { ...p, hand: [callCard] } : p)),
    };
  }
  const afterReveal = applyPlayCard(st, 1, callCard.id);
  assert.equal(afterReveal.phase, 'play');
  assert.equal(afterReveal.trick.length, 2); // Still mid-trick (< 5)!
  assert.equal(afterReveal.contract?.revealedCall, true);
  assert.equal(afterReveal.contract?.num, 16);

  const pubAlliance = serializePublicStateForSeat(afterReveal, 3);
  assert.equal(pubAlliance.contract?.revealedCall, true);
  assert.equal(pubAlliance.contract?.num, 16);
  assert.equal(pubAlliance.contract?.deputy, 1);
  const dispAfter = formatDeclarationDisplay({
    round: 10,
    mult: 1,
    matchScores: SCORES_DIFF,
    contract: pubAlliance.contract!,
    phase: pubAlliance.phase,
  });
  assert.equal(dispAfter.fullText, '宣言 16♠');
  assert.equal(dispAfter.pointsTargetNum, 16);
});

test('COM AI play context shields bidNum for Napoleon & Coalition pre-reveal while allowing secret deputy to know effectiveNum', () => {
  const { state } = setupAllLastPlay({
    matchScores: SCORES_DIFF,
    napSeat: 0,
    bidNum: 15,
    deputyChoice: 'fourth',
  });
  const c = state.contract!;

  // Napoleon COM (seat 0): sees bidNum=15, deputy=-1, no effectiveNum
  const ctxNap = buildBotPlaySafeContract({
    contract: c,
    seat: 0,
    hand: state.players[0].hand,
    round: 10,
    mult: 1,
    matchScores: SCORES_DIFF,
  });
  assert.equal(ctxNap.contract.num, 15);
  assert.equal(ctxNap.knownDeputy, -1);
  assert.equal('effectiveNum' in ctxNap.contract, false);
  assert.equal(ctxNap.publicAllLastInfo.hasConditionalUpgrade, true);
  assert.equal(ctxNap.publicAllLastInfo.upgradeBidNum, 16);

  // Coalition COM (seat 2): sees bidNum=15, deputy=-1
  const ctxAlly = buildBotPlaySafeContract({
    contract: c,
    seat: 2,
    hand: state.players[2].hand,
    round: 10,
    mult: 1,
    matchScores: SCORES_DIFF,
  });
  assert.equal(ctxAlly.contract.num, 15);
  assert.equal(ctxAlly.knownDeputy, -1);
  assert.equal(ctxAlly.amSecretDeputy, false);

  // Secret deputy COM (seat 1): holds call card so knows deputy=1 and effectiveNum=16
  const ctxDep = buildBotPlaySafeContract({
    contract: c,
    seat: 1,
    hand: state.players[1].hand,
    round: 10,
    mult: 1,
    matchScores: SCORES_DIFF,
  });
  assert.equal(ctxDep.amSecretDeputy, true);
  assert.equal(ctxDep.knownDeputy, 1);
  assert.equal(ctxDep.contract.num, 16);
});

test('Exceptions: voluntary Solo shows conditional pre-reveal & confirms on reveal; isSoloForced shows single bid; early settle reveals true bid', () => {
  // 1. Voluntary Solo (non-forced): Nap=0 holds call card
  const { state: soloState } = setupAllLastPlay({
    matchScores: SCORES_DIFF,
    napSeat: 0,
    bidNum: 15,
    deputyChoice: 'solo',
  });
  assert.equal(soloState.contract?.solo, true);
  assert.equal(soloState.contract?.effectiveNum, 15);
  const pubBefore = serializePublicStateForSeat(soloState, 2);
  assert.equal(pubBefore.contract?.solo, false);
  assert.equal(
    formatDeclarationDisplay({
      round: 10,
      mult: 1,
      matchScores: SCORES_DIFF,
      contract: pubBefore.contract!,
      phase: pubBefore.phase,
    }).fullText,
    '宣言 15♠（4位と組んだら16）',
  );

  // Once call card revealed in voluntary Solo, confirms to single 15♠ and solo=true
  const soloRevealed = {
    ...soloState,
    contract: { ...soloState.contract!, revealedCall: true, num: 15 },
  };
  const pubAfterSolo = serializePublicStateForSeat(soloRevealed, 2);
  assert.equal(pubAfterSolo.contract?.solo, true);
  assert.equal(
    formatDeclarationDisplay({
      round: 10,
      mult: 1,
      matchScores: SCORES_DIFF,
      contract: pubAfterSolo.contract!,
      phase: pubAfterSolo.phase,
    }).fullText,
    '宣言 15♠',
  );

  // 2. isSoloForced: [-120, -60, 40, 70, 70], nap=0 -> both normal (60/6 -> 22>20) and teamed >20 -> forced solo -> single display from start
  const forcedScores = [-120, -60, 40, 70, 70];
  const { state: forcedState } = setupAllLastPlay({
    matchScores: forcedScores,
    napSeat: 0,
    bidNum: 18,
    deputyChoice: 'solo',
  });
  assert.equal(isSoloForced(forcedState), true);
  const pubForced = serializePublicStateForSeat(forcedState, 2);
  assert.equal(
    formatDeclarationDisplay({
      round: 10,
      mult: 1,
      matchScores: forcedScores,
      contract: pubForced.contract!,
      phase: pubForced.phase,
    }).fullText,
    '宣言 18♠',
  );

  // 3. Round ends BEFORE revealedCall -> result & settled view reveal true effectiveNum 16 & deputy 1
  const { state: preRevealEnd } = setupAllLastPlay({
    matchScores: SCORES_DIFF,
    napSeat: 0,
    bidNum: 15,
    deputyChoice: 'fourth',
  });
  const settled = finishRound({
    ...preRevealEnd,
    players: preRevealEnd.players.map((p, i) => ({ ...p, points: i === 0 ? 15 : i === 1 ? 1 : 0 })),
  });
  assert.equal(settled.contract?.num, 16);
  assert.equal(settled.lastResult?.bid, 16);
  assert.equal(settled.lastResult?.deputy, 1);
  assert.equal(settled.lastResult?.made, true);
  const pubSettled = serializePublicStateForSeat(settled, 3);
  assert.equal(pubSettled.contract?.num, 16);
  assert.equal(pubSettled.contract?.deputy, 1);

  // 4. Rounds 1..9 unchanged single display
  const pubR5 = computePublicAllLastContractInfo({
    round: 5,
    mult: 1,
    matchScores: SCORES_DIFF,
    napSeat: 0,
    bidNum: 15,
  });
  assert.equal(pubR5.hasConditionalUpgrade, false);

  // 5. Playoff (round=10, playoff=true) keeps conditional display pre-reveal
  const { state: poState } = setupAllLastPlay({
    matchScores: SCORES_DIFF,
    playoff: true,
    napSeat: 0,
    bidNum: 15,
    deputyChoice: 'fourth',
  });
  const pubPo = serializePublicStateForSeat(poState, 3);
  assert.equal(
    formatDeclarationDisplay({
      round: 10,
      mult: 1,
      matchScores: SCORES_DIFF,
      contract: pubPo.contract!,
      phase: pubPo.phase,
    }).fullText,
    '宣言 15♠（4位と組んだら16）',
  );
});

test('Pre-reveal earlyFinish and canDeclareWin evaluate strictly from internal effectiveNum and true deputy regardless of revealedCall', () => {
  const { state } = setupAllLastPlay({
    matchScores: SCORES_DIFF,
    napSeat: 0,
    bidNum: 15,
    deputyChoice: 'fourth',
  });
  const c = state.contract!; // deputy=1 (4th), effectiveNum=16, revealedCall=false

  // Case A: Alliance kitty = 5 pts beats internal effectiveNum=16 (5 > 20 - 16 = 4) -> immediate earlyFinish pre-reveal!
  assert.equal(
    evaluateRoundEarlyFinish({
      round: 10,
      mult: 1,
      matchScores: SCORES_DIFF,
      contract: c,
      playerPoints: [0, 0, 0, 0, 0],
      allianceKittyPoints: 5,
    }),
    true,
  );
  // Boundary control: kitty = 4 pts does NOT beat effectiveNum=16 -> ongoing
  assert.equal(
    evaluateRoundEarlyFinish({
      round: 10,
      mult: 1,
      matchScores: SCORES_DIFF,
      contract: c,
      playerPoints: [0, 0, 0, 0, 0],
      allianceKittyPoints: 4,
    }),
    false,
  );

  // Case B: Nap has 15 pts and kitty = 1 -> internal effectiveNum=16 is NOT reached -> ongoing!
  assert.equal(
    evaluateRoundEarlyFinish({
      round: 10,
      mult: 1,
      matchScores: SCORES_DIFF,
      contract: c,
      playerPoints: [15, 0, 0, 0, 0],
      allianceKittyPoints: 1,
    }),
    false,
  );
  // Once hidden deputy (Seat 1) contributes 1 pt -> 15 + 1 = 16 >= 16 -> immediate earlyFinish pre-reveal!
  assert.equal(
    evaluateRoundEarlyFinish({
      round: 10,
      mult: 1,
      matchScores: SCORES_DIFF,
      contract: c,
      playerPoints: [15, 1, 0, 0, 0],
      allianceKittyPoints: 1,
    }),
    true,
  );

  // Case C: Round 1 secret deputy (Seat 1) points count toward internal napPts/allyPts immediately
  // Nap=5, Seat1(deputy)=0, Seat3(ally)=6 -> allyPts=6 > 20-15=5 -> immediate earlyFinish!
  assert.equal(
    evaluateRoundEarlyFinish({
      round: 1,
      mult: 1,
      matchScores: [0, 0, 0, 0, 0],
      contract: { nap: 0, num: 15, bidNum: 15, effectiveNum: 15, solo: false, deputy: 1, revealedCall: false },
      playerPoints: [5, 0, 0, 6, 0],
      allianceKittyPoints: 0,
    }),
    true,
  );

  // canDeclareWin check for Alliance Seat 2 holding master ♠A (♥Q and ♠2 played) against internal effectiveNum=16
  const masterCard = cardById('♠A');
  // Alliance Seat 2 has kitty = 3, remainingPoints = 2 (total 5 > 20 - 16 = 4) -> TRUE pre-reveal!
  assert.equal(
    isPointsGuaranteedForDeclareWin({
      round: 10,
      mult: 1,
      matchScores: SCORES_DIFF,
      contract: { ...c, num: 15 },
      seat: 2,
      hand: [masterCard],
      points: [0, 0, 0, 0, 0],
      allianceKittyPoints: 3,
      remainingPoints: 2,
    }),
    true,
  );
  // With kitty = 2, remainingPoints = 2 (total 4 <= 20 - 16) -> FALSE
  assert.equal(
    isPointsGuaranteedForDeclareWin({
      round: 10,
      mult: 1,
      matchScores: SCORES_DIFF,
      contract: { ...c, num: 15 },
      seat: 2,
      hand: [masterCard],
      points: [0, 0, 0, 0, 0],
      allianceKittyPoints: 2,
      remainingPoints: 2,
    }),
    false,
  );
  // Full canDeclareWin integration check with master ♠A (♥Q and ♠2 already played) where 15 faces are taken, remainingPoints = 5, kitty = 0 -> Seat 2 sweeps >= 5 > 4 -> TRUE
  assert.equal(
    canDeclareWin({
      hand: [masterCard],
      trick: [],
      trickNo: 9,
      round: 10,
      mult: 1,
      matchScores: SCORES_DIFF,
      contract: { ...c, num: 15 },
      playedCards: [cardById('♥Q'), cardById('♠2')],
      discardedKitty: [],
      voids: [{}, {}, {}, {}, {}],
      seat: 2,
      players: [{ handCount: 1 }, { handCount: 1 }, { handCount: 1 }, { handCount: 1 }, { handCount: 1 }],
      points: [10, 5, 0, 0, 0],
      allianceKittyPoints: 0,
    }),
    true,
  );
});

test('declareEarlyWin before revealedCall settles at effectiveNum', () => {
  // S5=-18, S4=-4, S3=2 -> normal=15, teamed=16; after +16/+8/-8/-8/-8 => [-2, +4, -6, +2, +2], unique 5th -> 'result'
  const cleanScores = [-18, -4, 2, 10, 10];
  const { state } = setupAllLastPlay({
    matchScores: cleanScores,
    napSeat: 0,
    bidNum: 15,
    deputyChoice: 'fourth',
  });
  const winReady = {
    ...state,
    activeSeat: 0,
    trick: [],
    trickNo: 9,
    players: state.players.map((p, i) => ({
      ...p,
      points: i === 0 ? 15 : 0,
      hand: i === 0 ? [cardById('♠A')] : [],
    })),
  };
  const ended = declareEarlyWin(winReady, 0);
  assert.equal(ended.phase, 'result');
  assert.equal(ended.lastResult?.bid, 16);
  assert.equal(ended.lastResult?.deputy, 1);
  assert.equal(ended.contract?.num, 16);
});
