import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SUITS,
  RANKS,
  FACE,
  DEFAULT_CALL_CARD,
  PLAYOFF_MAX_ITERATIONS,
  buildDeck,
  cardById,
  cardPowerCanonical,
  getDefaultAuctionBid,
  getNextAuctionBid,
  legalCardsFor,
} from './constants.ts';
import type { Card, TrickEntry } from './constants.ts';
import {
  createMatchState,
  dealRound,
  applyGreenRedraw,
  applyAuctionAction,
  applyAuctionIdleTimeout,
  applyDiscard,
  returnToDiscard,
  returnToAuction,
  applyDeputyCall,
  applyPlayCard,
  advanceAfterTrick,
  finishRound,
  startNextRound,
  serializePublicStateForSeat,
  computeTeamMinBid,
  computeAllLastSummary,
  confirmAllLast,
  answerAppeal,
  enterPrepOrAuction,
  finalAuctionRule,
} from './engine.ts';

function c(id: string): Card {
  return cardById(id);
}

test('cardPowerCanonical handles ♥Q shadow, ♠A mighty, 正J, 裏J, and セイム2 strictly per Rule.md', () => {
  const contract = { suit: '♠' };

  // ♥Q = 10000 ONLY when ♠A is in the trick
  const trickWithMighty: TrickEntry[] = [
    { seat: 0, card: c('♥K') },
    { seat: 1, card: c('♥Q') },
    { seat: 2, card: c('♠A') },
    { seat: 3, card: c('♠J') },
    { seat: 4, card: c('♣J') },
  ];
  assert.equal(cardPowerCanonical(contract, 1, c('♥Q'), trickWithMighty), 10000);
  assert.equal(cardPowerCanonical(contract, 1, c('♠A'), trickWithMighty), 9000);
  assert.equal(cardPowerCanonical(contract, 1, c('♠J'), trickWithMighty), 8000);
  assert.equal(cardPowerCanonical(contract, 1, c('♣J'), trickWithMighty), 7000);

  // Without ♠A, ♥Q is ordinary offsuit/follow
  const trickNoMighty: TrickEntry[] = [
    { seat: 0, card: c('♦K') },
    { seat: 1, card: c('♥Q') },
  ];
  assert.equal(cardPowerCanonical(contract, 1, c('♥Q'), trickNoMighty), 1000 + RANKS.indexOf('Q'));

  // セイム2: invalid on trickNo === 0, valid on trickNo > 0 only when all follow ledSuit
  const trickAllDiamonds: TrickEntry[] = [
    { seat: 0, card: c('♦A') },
    { seat: 1, card: c('♦2') },
    { seat: 2, card: c('♦K') },
    { seat: 3, card: c('♦5') },
    { seat: 4, card: c('♦9') },
  ];
  assert.equal(cardPowerCanonical(contract, 0, c('♦2'), trickAllDiamonds), 3000);
  assert.equal(cardPowerCanonical(contract, 1, c('♦2'), trickAllDiamonds), 6000);

  // Offsuit breaks セイム2
  const trickBrokenDiamonds: TrickEntry[] = [
    { seat: 0, card: c('♦A') },
    { seat: 1, card: c('♦2') },
    { seat: 2, card: c('♣3') },
    { seat: 3, card: c('♦5') },
    { seat: 4, card: c('♦9') },
  ];
  assert.equal(cardPowerCanonical(contract, 2, c('♦2'), trickBrokenDiamonds), 3000);
});

test('legalCardsFor allows leading 2 on trick 0 (Same-2 simply does not activate) and enforces must-follow', () => {
  const hand = [c('♠A'), c('♠2'), c('♥2'), c('♣9')];
  const trick0Lead = legalCardsFor(hand, [], 0);
  assert.deepEqual(trick0Lead.map(x => x.id), ['♠A', '♠2', '♥2', '♣9']);

  // Leading 2 on trick 0 is legal, and even if all 5 follow suit, Same-2 does NOT activate on trick 0
  const trick0LeadTwoAllDiamonds: TrickEntry[] = [
    { seat: 0, card: c('♦2') },
    { seat: 1, card: c('♦A') },
    { seat: 2, card: c('♦K') },
    { seat: 3, card: c('♦5') },
    { seat: 4, card: c('♦9') },
  ];
  assert.equal(cardPowerCanonical({ suit: '♠' }, 0, c('♦2'), trick0LeadTwoAllDiamonds), 3000);
  assert.ok(
    cardPowerCanonical({ suit: '♠' }, 0, c('♦A'), trick0LeadTwoAllDiamonds) >
    cardPowerCanonical({ suit: '♠' }, 0, c('♦2'), trick0LeadTwoAllDiamonds),
  );
  // Same trick on trickNo === 1 DOES trigger Same-2
  assert.equal(cardPowerCanonical({ suit: '♠' }, 1, c('♦2'), trick0LeadTwoAllDiamonds), 6000);

  // Following suit on trick 0 still enforces must-follow
  const following = legalCardsFor(hand, [{ seat: 1, card: c('♥K') }], 0);
  assert.deepEqual(following.map(x => x.id), ['♥2']);
});

test('auction bid defaults reset cleanly each round and default call card is always Mighty (♠A)', () => {
  assert.deepEqual(DEFAULT_CALL_CARD, { suit: '♠', rank: 'A' });
  assert.deepEqual(getDefaultAuctionBid(13), { num: 13, suit: '♠' });
  assert.deepEqual(getDefaultAuctionBid(15), { num: 15, suit: '♠' });

  // Fresh round with high.num = 0 starts from default even if prior round ended at 20NT
  const freshBase = getDefaultAuctionBid(13);
  assert.deepEqual(getNextAuctionBid({ num: 0, suit: '♣' }, 13, freshBase.num, freshBase.suit), { num: 13, suit: '♠' });

  // Raising above 13♠ steps to 13NT; raising above 13NT wraps cleanly to 14♣
  assert.deepEqual(getNextAuctionBid({ num: 13, suit: '♠' }, 13, 13, '♠'), { num: 13, suit: 'NT' });
  assert.deepEqual(getNextAuctionBid({ num: 13, suit: 'NT' }, 13, 13, 'NT'), { num: 14, suit: '♣' });
});

test('green redraws increment mult monotonically (1->2->3->4->5->6) up to 5 redraws', () => {
  const allNonFaceDeck = (): Card[] => {
    const deck = buildDeck();
    const nonFace = deck.filter(x => !FACE.includes(x.rank)); // 32 cards -> seats 0,1,2 get 10 non-face cards
    const face = deck.filter(x => FACE.includes(x.rank));
    return [...nonFace.slice(0, 10), ...face.slice(0, 20), ...nonFace.slice(10), ...face.slice(20)];
  };

  let st = createMatchState(['You', 'C1', 'C2', 'C3', 'C4'], [false, true, true, true, true]);
  st = dealRound({ ...st, mult: 1, greenRedraws: 0 }, allNonFaceDeck());
  assert.equal(st.phase, 'green-prompt');
  for (let expectedMult = 2; expectedMult <= 6; expectedMult++) {
    st = applyGreenRedraw(st, true, allNonFaceDeck());
    assert.equal(st.mult, expectedMult);
  }
  // After 5 redraws, cap prevents further redraws and auction notice preserves GL multiplier
  assert.equal(st.greenRedraws, 5);
  assert.equal(st.phase, 'auction');
  assert.ok(st.notice.includes('オールグリーン') && st.notice.includes('6倍'), `Expected オールグリーン notice, got: ${st.notice}`);
});

test('auction is simultaneous (out-of-order bids & approvals + resume), play proceeds clockwise, discard points go ONLY to allianceKittyPoints, and deputy stays secret pre-reveal', () => {
  let st = createMatchState(['P0', 'P1', 'P2', 'P3', 'P4'], [false, true, true, true, true]);
  if (st.phase === 'green-prompt') st = applyGreenRedraw(st, false);

  assert.equal(st.phase, 'auction');
  assert.equal(st.activeSeat, -1); // Simultaneous open auction (no single turn seat)

  // Out-of-order: Seat 3 (bot) bids 13♣ first without waiting for seats 0, 1, 2
  st = applyAuctionAction(st, 3, { type: 'bid', num: 13, suit: '♣' });
  assert.equal(st.auction?.high.player, 3);
  assert.equal(st.auction?.approved[3], true); // bot bidder auto-approves its own bid
  assert.equal(st.activeSeat, -1);

  // Seat 0 approves, then changes mind and resumes before auction ends
  st = applyAuctionAction(st, 0, { type: 'approve' });
  assert.equal(st.auction?.approved[0], true);
  st = applyAuctionAction(st, 0, { type: 'resume-auction' });
  assert.equal(st.auction?.approved[0], false);

  // Seat 0 (human) raises to 13♠ -> displaced Seat 3 resets to 検討中, Seat 0 starts 検討中 (no popup)
  st = applyAuctionAction(st, 0, { type: 'bid', num: 13, suit: '♠' });
  assert.equal(st.auction?.high.player, 0);
  assert.equal(st.auction?.approved[0], false);
  assert.equal(st.auction?.approved[3], false);
  assert.equal(st.activeSeat, -1);
  // Seats 4, 2, 1, 3 approve in non-sequential order -> NO confirmation popup, stays in auction
  st = applyAuctionAction(st, 4, { type: 'approve' });
  st = applyAuctionAction(st, 2, { type: 'approve' });
  st = applyAuctionAction(st, 1, { type: 'approve' });
  st = applyAuctionAction(st, 3, { type: 'approve' });
  assert.equal(st.phase, 'auction');
  assert.equal(st.auction?.needsHumanConfirm, false);
  assert.equal(st.auction?.approved[0], false);
  // Seat 0 can raise own bid directly without any reopen/popup step, keeping others' approvals intact
  st = applyAuctionAction(st, 0, { type: 'bid', num: 14, suit: '♠' });
  assert.equal(st.phase, 'auction');
  assert.equal(st.auction?.high.num, 14);
  assert.equal(st.auction?.needsHumanConfirm, false);
  assert.equal(st.auction?.approved[1], true);
  assert.equal(st.auction?.approved[2], true);
  assert.equal(st.auction?.approved[3], true);
  assert.equal(st.auction?.approved[4], true);
  // Switching Seat 0 from 検討中 to 承認 immediately advances to discard!
  st = applyAuctionAction(st, 0, { type: 'approve' });
  assert.equal(st.phase, 'discard');
  assert.equal(st.players[0].hand.length, 12);
  assert.equal(st.openKitty.length, 2);

  // Discard 2 cards: include a face card if present
  const faceCard = st.players[0].hand.find(x => FACE.includes(x.rank))!;
  const otherCard = st.players[0].hand.find(x => x.id !== faceCard.id)!;
  const expectedKittyPts = (FACE.includes(faceCard.rank) ? 1 : 0) + (FACE.includes(otherCard.rank) ? 1 : 0);
  st = applyDiscard(st, 0, [faceCard.id, otherCard.id]);

  assert.equal(st.allianceKittyPoints, expectedKittyPts);
  assert.equal(st.players.every(p => p.points === 0), true);
  assert.equal(st.phase, 'call');

  // Call a card held by seat 2 (neither 0 nor discarded)
  const callCard = st.players[2].hand[0];
  st = applyDeputyCall(st, 0, callCard);
  assert.equal(st.phase, 'play');
  assert.equal(st.contract?.deputy, 2);
  assert.equal(st.contract?.revealedCall, false);

  // Secrecy check before callCard is played: seat 1, 3, 4 MUST NOT know deputy is seat 2
  const pubSeat1 = serializePublicStateForSeat(st, 1);
  assert.equal(pubSeat1.contract?.deputy, -1);
  assert.equal(pubSeat1.players[2].role, '');
  // Seat 2 (who holds callCard) knows their own role privately
  const pubSeat2 = serializePublicStateForSeat(st, 2);
  assert.equal(pubSeat2.contract?.deputy, 2);

  // Play trick 0: verify clockwise turns 0 -> 1 -> 2 -> 3 -> 4
  for (let expectedSeat = 0; expectedSeat < 5; expectedSeat++) {
    assert.equal(st.activeSeat, expectedSeat);
    const legal = legalCardsFor(st.players[expectedSeat].hand, st.trick, st.trickNo);
    const cardToPlay = expectedSeat === 2 ? callCard : legal[0];
    // Ensure seat 2 can legally play callCard or fallback if restricted by must-follow
    const chosen = legal.some(x => x.id === cardToPlay.id) ? cardToPlay : legal[0];
    st = applyPlayCard(st, expectedSeat, chosen.id);
  }
  assert.equal(st.phase, 'trick-end');
  st = advanceAfterTrick(st);
  assert.equal(st.phase, 'play');
});

test('all-take loss: bid < 20 with 20 points captured loses the round', () => {
  const st = createMatchState(['P0', 'P1', 'P2', 'P3', 'P4'], [false, true, true, true, true]);
  const finished = finishRound({
    ...st,
    round: 1,
    mult: 1,
    allianceKittyPoints: 0,
    contract: { nap: 0, suit: '♠', num: 15, call: c('♣2'), solo: true, deputy: 0, revealedCall: true },
    players: st.players.map((p, i) => ({ ...p, points: i === 0 ? 20 : 0 })),
  });
  assert.equal(finished.lastResult?.allTakeLoss, true);
  assert.equal(finished.lastResult?.made, false);
  assert.equal(finished.lastResult?.scoreChanges[0], -12); // -1 * (15-12) * 4

  // Bid 20 taking all 20 wins
  const bid20 = finishRound({
    ...st,
    round: 1,
    mult: 1,
    allianceKittyPoints: 0,
    contract: { nap: 0, suit: '♠', num: 20, call: c('♣2'), solo: true, deputy: 0, revealedCall: true },
    players: st.players.map((p, i) => ({ ...p, points: i === 0 ? 20 : 0 })),
  });
  assert.equal(bid20.lastResult?.allTakeLoss, false);
  assert.equal(bid20.lastResult?.made, true);
});

test('All-Last rules: finalAuctionRule, computeTeamMinBid, and playoff limit = 10', () => {
  const scores = [-20, -10, 0, 15, 15]; // seat 0 bottom (-20), seat 1 4th (-10), gap=10 -> floor(10/6)=1 -> minBid=14
  const rule = finalAuctionRule(scores, 1);
  assert.equal(rule.bottomSeat, 0);
  assert.equal(rule.fourthSeat, 1);
  assert.equal(rule.minBid, 14);
  assert.deepEqual(rule.eligible, [0, 1]);

  // Huge deficit forces solo in Case A
  const extremeScores = [-120, -110, 50, 90, 90];
  const caseA = computeTeamMinBid(extremeScores, 1, 0, 1);
  assert.equal(caseA?.case, 'A');
  assert.equal(caseA?.soloRequired, true);
  assert.equal(PLAYOFF_MAX_ITERATIONS, 10);
});

test('sortHand alternates black and red suits (including 3-suit void hands) and sortFaceCards orders canonically', async () => {
  const { sortHand, sortFaceCards } = await import('./constants.ts');

  // 4-suit hand: ♠(黒) -> ♥(赤) -> ♣(黒) -> ♦(赤), descending rank within suit
  const hand4 = sortHand([c('♦9'), c('♥K'), c('♣A'), c('♠5'), c('♥8'), c('♦A'), c('♠A'), c('♣2')]);
  assert.deepEqual(hand4.map(x => x.id), ['♠A', '♠5', '♥K', '♥8', '♣A', '♣2', '♦A', '♦9']);

  // 3-suit void in ♥ (2 black + 1 red): ♦ goes BETWEEN ♠ and ♣ so black suits never touch!
  const hand3BlackHeavy = sortHand([c('♣Q'), c('♠K'), c('♦7'), c('♠2'), c('♣3')]);
  assert.deepEqual(hand3BlackHeavy.map(x => x.id), ['♠K', '♠2', '♦7', '♣Q', '♣3']);

  // 3-suit void in ♣ (2 red + 1 black): ♠ goes BETWEEN ♥ and ♦ so red suits never touch!
  const hand3RedHeavy = sortHand([c('♦K'), c('♥A'), c('♠9'), c('♦2'), c('♥4')]);
  assert.deepEqual(hand3RedHeavy.map(x => x.id), ['♥A', '♥4', '♠9', '♦K', '♦2']);

  // Captured face cards sorted canonically by ♠ -> ♥ -> ♣ -> ♦ and A -> K -> Q -> J -> 10
  const faces = sortFaceCards([c('♦10'), c('♣K'), c('♠J'), c('♥A'), c('♠A'), c('♣10'), c('♦A'), c('♥Q')]);
  assert.deepEqual(faces.map(x => x.id), ['♠A', '♠J', '♥A', '♥Q', '♣K', '♣10', '♦A', '♦10']);
});

test('solo (ひとり立ち) is ignored during auction and triggered exclusively by nominating an own-hand card', () => {
  let st = createMatchState(['P0', 'P1', 'P2', 'P3', 'P4'], [false, true, true, true, true]);
  if (st.phase === 'green-prompt') st = applyGreenRedraw(st, false);

  // Even if an auction bid passes solo: true, auction state and contract start with solo: false
  st = applyAuctionAction(st, 0, { type: 'bid', num: 13, suit: '♠', solo: true });
  assert.equal(st.auction?.high.solo, false);
  for (const s of [1, 2, 3, 4]) st = applyAuctionAction(st, s, { type: 'approve' });
  assert.equal(st.phase, 'auction');
  st = applyAuctionAction(st, 0, { type: 'approve' });
  assert.equal(st.phase, 'discard');
  assert.equal(st.contract?.solo, false);

  // Discard 2 cards to enter call phase
  const discardIds = [st.players[0].hand[0].id, st.players[0].hand[1].id];
  st = applyDiscard(st, 0, discardIds);
  assert.equal(st.phase, 'call');

  // Nominating another player's card keeps solo: false
  const otherCard = st.players[1].hand[0];
  const withDeputy = applyDeputyCall(st, 0, otherCard);
  assert.equal(withDeputy.phase, 'play');
  assert.equal(withDeputy.contract?.solo, false);
  assert.equal(withDeputy.contract?.deputy, 1);

  // Nominating a card in Napoleon's own hand triggers ひとり立ち (solo: true, deputy: nap)
  // while keeping solo hidden from other players until that card is actually played
  const ownCard = st.players[0].hand.find(x => x.rank !== '2') ?? st.players[0].hand[0];
  const soloState = applyDeputyCall(st, 0, ownCard);
  assert.equal(soloState.phase, 'play');
  assert.equal(soloState.contract?.solo, true);
  assert.equal(soloState.contract?.deputy, 0);
  assert.equal(soloState.contract?.revealedCall, false);
  assert.equal(serializePublicStateForSeat(soloState, 1).contract?.solo, false);

  // Playing the nominated own card reveals solo to everyone
  const afterPlay = applyPlayCard(soloState, 0, ownCard.id);
  assert.equal(afterPlay.contract?.revealedCall, true);
  assert.equal(serializePublicStateForSeat(afterPlay, 1).contract?.solo, true);
});

test('applyAuctionIdleTimeout triggers 流局 redeal + increments dealSeq when nobody bids within 20s, and no-ops once a bid exists', () => {
  let st = createMatchState(['P0', 'P1', 'P2', 'P3', 'P4'], [false, true, true, true, true]);
  if (st.phase === 'green-prompt') st = applyGreenRedraw(st, false);
  assert.equal(st.phase, 'auction');
  const seqBefore = st.dealSeq;

  // Nobody bid -> 20s idle triggers 流局 redeal and increments dealSeq
  let afterIdle = applyAuctionIdleTimeout(st);
  if (afterIdle.phase === 'green-prompt') afterIdle = applyGreenRedraw(afterIdle, false);
  assert.ok(afterIdle.dealSeq > seqBefore);
  assert.equal(afterIdle.phase, 'auction');
  assert.equal(afterIdle.auction?.high.num, 12);

  // Once someone bids >= 13, applyAuctionIdleTimeout MUST be a no-op
  const withBid = applyAuctionAction(afterIdle, 0, { type: 'bid', num: 13, suit: '♠' });
  const unchanged = applyAuctionIdleTimeout(withBid);
  assert.equal(unchanged.dealSeq, withBid.dealSeq);
  assert.equal(unchanged.auction?.high.num, 13);
  assert.equal(unchanged.auction?.high.player, 0);

  // On All-Last (round 10), 20s idle forces bottomSeat to stand at minBid
  const allLastAuction = {
    ...afterIdle,
    round: 10,
    matchScores: [-20, -10, 0, 15, 15],
    auction: {
      ...afterIdle.auction!,
      minBid: 14,
      high: { num: 12, suit: '' as const, player: -1, solo: false },
    },
  };
  const forced = applyAuctionIdleTimeout(allLastAuction);
  assert.equal(forced.phase, 'discard');
  assert.equal(forced.contract?.nap, 0);
  assert.equal(forced.contract?.num, 14);
});

test('unified 5-seat auction approval: no confirmation popup, bidder advances by toggling to 承認, and non-bidders keep approval when someone bids', () => {
  let st = createMatchState(['P0', 'P1', 'P2', 'P3', 'P4'], [false, false, false, false, false]);
  if (st.phase === 'green-prompt') st = applyGreenRedraw(st, false);
  assert.equal(st.phase, 'auction');

  // Seat 0 and Seat 2 press 承認 before anyone stands
  st = applyAuctionAction(st, 0, { type: 'approve' });
  st = applyAuctionAction(st, 2, { type: 'approve' });
  assert.equal(st.auction?.approved[0], true);
  assert.equal(st.auction?.approved[2], true);

  // Seat 1 bids 13♣ -> Seat 0 and Seat 2 MUST remain 承認 (NOT reset!); Seat 1 is 検討中
  st = applyAuctionAction(st, 1, { type: 'bid', num: 13, suit: '♣' });
  assert.equal(st.auction?.high.player, 1);
  assert.equal(st.auction?.approved[0], true);
  assert.equal(st.auction?.approved[2], true);
  assert.equal(st.auction?.approved[1], false);
  assert.equal(st.auction?.needsHumanConfirm, false);

  // Seat 1 can proactively switch to 承認 BEFORE others approve, and toggle back to 検討中 anytime
  st = applyAuctionAction(st, 1, { type: 'approve' });
  assert.equal(st.phase, 'auction');
  assert.equal(st.auction?.approved[1], true);
  st = applyAuctionAction(st, 1, { type: 'resume-auction' });
  assert.equal(st.auction?.approved[1], false);
  st = applyAuctionAction(st, 1, { type: 'approve' });
  assert.equal(st.auction?.approved[1], true);

  // Seat 3 outbids to 13♠ -> Seat 0 and Seat 2 STILL remain 承認; displaced Seat 1 returns to 検討中; Seat 3 is 検討中
  st = applyAuctionAction(st, 3, { type: 'bid', num: 13, suit: '♠' });
  assert.equal(st.auction?.high.player, 3);
  assert.equal(st.auction?.approved[0], true);
  assert.equal(st.auction?.approved[2], true);
  assert.equal(st.auction?.approved[1], false);
  assert.equal(st.auction?.approved[3], false);
  assert.equal(st.auction?.needsHumanConfirm, false);

  // Seat 1 and Seat 4 approve -> 4/5 approved; NO popup (needsHumanConfirm === false), waiting only on Seat 3
  st = applyAuctionAction(st, 1, { type: 'approve' });
  st = applyAuctionAction(st, 4, { type: 'approve' });
  assert.equal(st.phase, 'auction');
  assert.equal(st.auction?.needsHumanConfirm, false);

  // Seat 0 can switch back to 検討中 anytime
  st = applyAuctionAction(st, 0, { type: 'resume-auction' });
  assert.equal(st.auction?.approved[0], false);
  assert.equal(st.activeSeat, -1);

  // Seat 0 switches back to 承認
  st = applyAuctionAction(st, 0, { type: 'approve' });
  assert.equal(st.auction?.approved[0], true);
  assert.equal(st.phase, 'auction');

  // Seat 3 raises own bid to 14♠ directly with zero popup -> others stay approved, Seat 3 stays 検討中
  st = applyAuctionAction(st, 3, { type: 'bid', num: 14, suit: '♠' });
  assert.equal(st.phase, 'auction');
  assert.equal(st.auction?.high.num, 14);
  assert.equal(st.auction?.high.player, 3);
  assert.equal(st.auction?.needsHumanConfirm, false);
  assert.equal(st.auction?.approved[0], true);
  assert.equal(st.auction?.approved[1], true);
  assert.equal(st.auction?.approved[2], true);
  assert.equal(st.auction?.approved[4], true);
  assert.equal(st.auction?.approved[3], false);

  // Seat 3 switches to 承認 -> 5/5 approved -> immediately advances to discard!
  st = applyAuctionAction(st, 3, { type: 'approve' });
  assert.equal(st.phase, 'discard');
  assert.equal(st.contract?.nap, 3);
  assert.equal(st.contract?.num, 14);
});

test('bidder who pre-approves their own bid advances immediately once the last remaining seat approves', () => {
  let st = createMatchState(['P0', 'P1', 'P2', 'P3', 'P4'], [false, false, false, false, false]);
  if (st.phase === 'green-prompt') st = applyGreenRedraw(st, false);

  st = applyAuctionAction(st, 0, { type: 'bid', num: 13, suit: '♥' });
  st = applyAuctionAction(st, 0, { type: 'approve' }); // Seat 0 pre-approves own 13♥
  assert.equal(st.phase, 'auction');
  assert.equal(st.auction?.approved[0], true);

  st = applyAuctionAction(st, 1, { type: 'approve' });
  st = applyAuctionAction(st, 2, { type: 'approve' });
  st = applyAuctionAction(st, 3, { type: 'approve' });
  assert.equal(st.phase, 'auction');

  // Last seat approves -> 5/5 -> immediate discard with zero extra prompt!
  st = applyAuctionAction(st, 4, { type: 'approve' });
  assert.equal(st.phase, 'discard');
  assert.equal(st.contract?.nap, 0);
  assert.equal(st.contract?.num, 13);
  assert.equal(st.contract?.suit, '♥');
});

test('computeAllLastSummary calculates 通常 / 組んだら / 逆組み minimum bids accurately and enforces appeal restriction when 通常 === 組んだら', () => {
  // Different 通常 vs 組んだら: S5=-14, S4=-4, S3=6 (mult=1)
  // 通常 (Case C): gap=10, 6m=6 -> 12 + ceil(10/6) = 14 (no PO)
  // 組んだら (Case A): max(14, 12 + ceil(10/4)=15) = 16 (S3-S5=20 -> 12+ceil(20/6)=16)
  // 逆組み (Case B): max(12+ceil(10/6)=14, 12+ceil(20/4)=17) = 17 (S3-S5=20 divisible by 4 -> Playoff!)
  const diff = computeAllLastSummary([-14, -4, 6, 6, 6], 1);
  assert.equal(diff.bottomSeat, 0);
  assert.equal(diff.fourthSeat, 1);
  assert.equal(diff.thirdSeat, 2);
  assert.equal(diff.normal.minBid, 14);
  assert.equal(diff.normal.isPlayoff, false);
  assert.equal(diff.teamed.minBid, 16);
  assert.equal(diff.teamed.isPlayoff, false);
  assert.equal(diff.reverse.minBid, 17);
  assert.equal(diff.reverse.isPlayoff, true);
  assert.equal(diff.canAppeal, true);
  assert.equal(diff.appealDisabledReason, '');

  // Exact 6-point gap on All-Last: 13 wins makes 5th tie 4th -> MUST display 13 (Playoff), NEVER 14!
  const tie6 = computeAllLastSummary([-6, 0, 2, 2, 2], 1);
  assert.equal(tie6.normal.minBid, 13);
  assert.equal(tie6.normal.isPlayoff, true);
  assert.equal(tie6.teamed.minBid, 14);
  assert.equal(tie6.teamed.isPlayoff, false);
  assert.equal(tie6.canAppeal, true);

  // Same 通常 and 組んだら (both 13, no PO): S5=-4, S4=-1, S3=0 (mult=1) -> appeal MUST be disallowed
  const same13 = computeAllLastSummary([-4, -1, 0, 2, 3], 1);
  assert.equal(same13.normal.minBid, 13);
  assert.equal(same13.normal.isPlayoff, false);
  assert.equal(same13.teamed.minBid, 13);
  assert.equal(same13.reverse.minBid, 13);
  assert.equal(same13.canAppeal, false);
  assert.ok(same13.appealDisabledReason.includes('13'));

  // Same 通常 and 組んだら (both 13 PO): S5=-6, S4=0, S3=0 -> appeal MUST be disallowed
  const same14 = computeAllLastSummary([-10, -4, -4, 9, 9], 1);
  assert.equal(same14.normal.minBid, 13);
  assert.equal(same14.normal.isPlayoff, true);
  assert.equal(same14.teamed.minBid, 13);
  assert.equal(same14.teamed.isPlayoff, true);
  assert.equal(same14.canAppeal, false);

  // Multiplier scales gaps down: mult=2 on [-14, -4, 6, 6, 6]
  // 通常: 12+ceil(10/12)=13; 組んだら: max(12+ceil(20/12)=14, 12+ceil(10/8)=14)=14; 逆組み: max(13, 12+ceil(20/8)=15)=15
  const mult2 = computeAllLastSummary([-14, -4, 6, 6, 6], 2);
  assert.equal(mult2.normal.minBid, 13);
  assert.equal(mult2.teamed.minBid, 14);
  assert.equal(mult2.reverse.minBid, 15);
  assert.equal(mult2.canAppeal, true);

  // Huge gap with 4th only (Case C normal IS achievable=14, Case A teamed is NOT achievable) -> solo NOT forced!
  const extremeTeamedOnly = computeAllLastSummary([-120, -110, 50, 90, 90], 1);
  assert.equal(extremeTeamedOnly.normal.minBid, 14);
  assert.equal(extremeTeamedOnly.normal.achievable, true);
  assert.equal(extremeTeamedOnly.teamed.achievable, false);
  assert.equal(extremeTeamedOnly.teamed.soloRequired, true);
  assert.equal(extremeTeamedOnly.reverse.achievable, false);

  // Case D (4th + top player) always remains 13
  const caseD = computeTeamMinBid([-120, -110, 50, 90, 90], 1, 1, 2);
  assert.equal(caseD?.achievable, true);
  assert.equal(caseD?.minBid, 13);

  const stNormalOk = {
    ...createMatchState(['A', 'B', 'C', 'D', 'E'], [false, true, true, true, true]),
    round: 10,
    mult: 1,
    matchScores: [-120, -110, 50, 90, 90],
    contract: { nap: 0, suit: '♠' as const, num: 14, call: null, solo: false, deputy: -1, revealedCall: false },
  };
  assert.equal(computeAllLastSummary(stNormalOk.matchScores, 1).normal.achievable, true);
  // Regression check: isSoloForced must be false when Case C (通常) is achievable even if teamed (Case A) > 20
  assert.equal(enterPrepOrAuction({ ...stNormalOk, contract: null }).auction?.minBid, 14);
});

test('All-Last Playoff triggers cleanly even when a tied 3rd-place seat has a smaller index than rising 4th/5th seat', () => {
  const base = createMatchState(['P0', 'P1', 'P2', 'P3', 'P4'], [false, true, true, true, true]);
  // Seat 2 starts tied at -4 with Seat 3; Seats 2 (-4) vs Seat 1 (-6)? Say Seat 0=+8, Seat 1=+6, Seat 2=-4, Seat 3=-4, Seat 4=+20 -> wait, use Seat 4=-10, Seat 3=-4, Seat 0=-4, Seat 1=+9, Seat 2=+9
  // Wait: Seat 4 (-10) is 5th (bottomSeat=4), Seat 3 (-4) is 4th, Seat 0 (-4) is 3rd (lower seat index!).
  // If Seat 4 calls Seat 3 (13 bid): both get +2/+4? With 13 (u=1): Nap(Seat 4) +4 -> -6, Dep(Seat 3) +2 -> -2, Allies (0,1,2) -2 -> Seat 0 becomes -6!
  // Then lowest score after round is -6 shared by Seat 0 (-6, sc=-2) and Seat 4 (-6, sc=+4)!
  // Seat 4 rose from -10 to -6 and tied Seat 0 at -6 -> MUST trigger Playoff!
  const st = {
    ...base,
    round: 10,
    mult: 1,
    playoff: false,
    playoffCount: 0,
    matchScores: [-4, 9, 9, -4, -10],
    contract: {
      nap: 4,
      suit: '♠' as const,
      num: 13,
      call: c('♣J'),
      solo: false,
      deputy: 3,
      revealedCall: true,
    },
    players: base.players.map((p, idx) => ({
      ...p,
      points: idx === 4 ? 13 : idx === 1 ? 7 : 0,
    })),
    allianceKittyPoints: 0,
  };
  const finished = finishRound(st);
  assert.equal(finished.phase, 'round-result');
  assert.equal(finished.playoff, true);
  assert.equal(finished.matchScores[4], -6);
  assert.equal(finished.matchScores[0], -6);
});

test('All-Last pre-auction confirmation gate requires all human seats to confirm before advancing, and skips appeal when 通常 === 組んだら', () => {
  // 2 humans (seats 0, 1) + 3 bots (seats 2, 3, 4) with appeal ALLOWED (通常=14, 組んだら=16)
  const baseTwoHuman = createMatchState(['H0', 'H1', 'B2', 'B3', 'B4'], [false, false, true, true, true]);
  let st = enterPrepOrAuction({
    ...baseTwoHuman,
    round: 10,
    mult: 1,
    matchScores: [-14, -4, 6, 6, 6],
  });
  assert.equal(st.phase, 'all-last-confirm');
  assert.deepEqual(st.allLastConfirm?.confirmed, [false, false, true, true, true]);
  assert.equal(st.allLastConfirm?.summary.normal.minBid, 14);
  assert.equal(st.allLastConfirm?.summary.teamed.minBid, 16);
  assert.equal(st.allLastConfirm?.summary.reverse.minBid, 17);
  assert.equal(st.allLastConfirm?.summary.reverse.isPlayoff, true);
  assert.equal(st.allLastConfirm?.summary.canAppeal, true);

  // Confirming only Seat 0 must NOT advance yet
  st = confirmAllLast(st, 0);
  assert.equal(st.phase, 'all-last-confirm');
  assert.deepEqual(st.allLastConfirm?.confirmed, [true, false, true, true, true]);

  // Confirming Seat 1 completes 5/5 -> advances to appeal-offer for bottomSeat (0)
  st = confirmAllLast(st, 1);
  assert.equal(st.phase, 'appeal-offer');
  assert.equal(st.activeSeat, 0);
  assert.equal(st.allLastConfirm, null);

  // Now test appeal DISALLOWED (通常=13, 組んだら=13) with 1 human + 4 bots
  const baseOneHuman = createMatchState(['You', 'B1', 'B2', 'B3', 'B4'], [false, true, true, true, true]);
  let stSame = enterPrepOrAuction({
    ...baseOneHuman,
    round: 10,
    mult: 1,
    matchScores: [-4, -1, 0, 2, 3],
  });
  assert.equal(stSame.phase, 'all-last-confirm');
  assert.equal(stSame.allLastConfirm?.summary.canAppeal, false);
  assert.deepEqual(stSame.allLastConfirm?.confirmed, [false, true, true, true, true]);

  // Human clicks Confirm -> skips appeal-offer and jumps directly to auction!
  stSame = confirmAllLast(stSame, 0);
  assert.equal(stSame.phase, 'auction');
  assert.equal(stSame.activeSeat, -1);
  assert.equal(stSame.allLastConfirm, null);
  assert.ok(stSame.appeal?.info.includes('アピール不可'));

  // Defensive guard: even if answerAppeal('ask') is called directly on a disallowed state, it redirects to auction
  const forcedOffer = {
    ...stSame,
    phase: 'appeal-offer' as const,
    activeSeat: 0,
    appeal: { bottomSeat: 0, fourthSeat: 1, info: '' },
  };
  const blocked = answerAppeal(forcedOffer, 0, 'ask');
  assert.equal(blocked.phase, 'auction');

  // All-bot headless match auto-advances without waiting on all-last-confirm
  const baseAllBots = createMatchState(['B0', 'B1', 'B2', 'B3', 'B4'], [true, true, true, true, true]);
  const botAllowed = enterPrepOrAuction({ ...baseAllBots, round: 10, mult: 1, matchScores: [-14, -4, 6, 6, 6] });
  assert.equal(botAllowed.phase, 'appeal-offer');
  const botBlocked = enterPrepOrAuction({ ...baseAllBots, round: 10, mult: 1, matchScores: [-4, -1, 0, 2, 3] });
  assert.equal(botBlocked.phase, 'auction');
});

test('applyAuctionAction with timestamp ignores simultaneous/sub-1000ms rival bids and accepts bids after 1000ms', () => {
  let st = createMatchState(['P0', 'P1', 'P2', 'P3', 'P4'], [false, false, false, false, false]);
  if (st.phase === 'green-prompt') st = applyGreenRedraw(st, false);

  const t0 = 100_000;
  // Seat 1 bids 13♠ at t0
  st = applyAuctionAction(st, 1, { type: 'bid', num: 13, suit: '♠' }, t0);
  assert.equal(st.auction?.high.player, 1);
  assert.equal(st.auction?.high.num, 13);
  assert.equal(st.auction?.high.suit, '♠');

  // Seat 0 presses 14♣ 150ms later (intended to bid 13♣/14♣ simultaneously) -> MUST be ignored!
  const ignored = applyAuctionAction(st, 0, { type: 'bid', num: 14, suit: '♣' }, t0 + 150);
  assert.equal(ignored.auction?.high.player, 1);
  assert.equal(ignored.auction?.high.num, 13);
  assert.equal(ignored.auction?.high.suit, '♠');

  // Even at t0 + 999ms, rival bid is still locked
  const stillLocked = applyAuctionAction(st, 2, { type: 'bid', num: 14, suit: '♦' }, t0 + 999);
  assert.equal(stillLocked.auction?.high.player, 1);

  // At t0 + 1000ms, Seat 0's bid succeeds
  const accepted = applyAuctionAction(st, 0, { type: 'bid', num: 14, suit: '♣' }, t0 + 1000);
  assert.equal(accepted.auction?.high.player, 0);
  assert.equal(accepted.auction?.high.num, 14);
  assert.equal(accepted.auction?.high.suit, '♣');
});

test('All-Last tied bottom displays both bottom players as 4th place (never 5th), disables appeal, and final placements share 4th place', () => {
  // Two players tied at -10 at the bottom: ranks are [1, 1, 3, 4, 4] -> both bottom players are 4th place!
  const tied = computeAllLastSummary([-10, -10, 0, 10, 10], 1);
  assert.equal(tied.isBottomTied, true);
  assert.equal(tied.bottomRank, 4);
  assert.equal(tied.fourthRank, 4);
  assert.equal(tied.thirdRank, 3);
  assert.equal(tied.canAppeal, false);
  assert.ok(tied.appealDisabledReason.includes('4位タイ'));

  // Final round finish with tied bottom produces placements without any 5th place
  const st = createMatchState(['P0', 'P1', 'P2', 'P3', 'P4'], [false, true, true, true, true]);
  const finished = finishRound({
    ...st,
    round: 10,
    mult: 1,
    matchScores: [-22, -22, 0, 22, 22],
    allianceKittyPoints: 0,
    contract: { nap: 3, suit: '♠', num: 13, call: c('♣2'), solo: false, deputy: 4, revealedCall: true },
    players: st.players.map((p, i) => ({ ...p, points: i === 3 ? 13 : 0 })),
  });
  // Scores after R10 (mult*2 = 2): nap(3)=+4+22=26, dep(4)=+2+22=24, allies(0,1,2)=-2 each -> [-24, -24, -2, 26, 24]
  assert.deepEqual(finished.lastResult?.placements, [4, 4, 3, 1, 2]);
  assert.equal(finished.lastResult?.placements?.includes(5), false);
});

test('13-level appeal sub-bid keeps effective standing high bid unchanged while recording signal and stopped once high >= 14', () => {
  let st = createMatchState(['P0', 'P1', 'P2', 'P3', 'P4'], [false, false, false, false, false]);
  if (st.phase === 'green-prompt') st = applyGreenRedraw(st, false);

  const t0 = 200_000;
  // Seat 1 bids 13♠ (becomes high)
  st = applyAuctionAction(st, 1, { type: 'bid', num: 13, suit: '♠' }, t0);
  assert.equal(st.auction?.high.player, 1);
  assert.equal(st.auction?.high.num, 13);
  assert.equal(st.auction?.high.suit, '♠');

  // Seat 2 approves; attempting to bid while approved is ignored until returning to 検討中
  st = applyAuctionAction(st, 2, { type: 'approve' }, t0 + 500);
  assert.equal(st.auction?.approved[2], true);

  const blockedWhileApproved = applyAuctionAction(st, 2, { type: 'bid', num: 13, suit: '♣' }, t0 + 1200);
  assert.equal(blockedWhileApproved, st);

  // Returning to 検討中 unlocks declaring 13♣ as an appeal signal
  st = applyAuctionAction(st, 2, { type: 'resume-auction' }, t0 + 1250);
  assert.equal(st.auction?.approved[2], false);
  st = applyAuctionAction(st, 2, { type: 'bid', num: 13, suit: '♣' }, t0 + 1300);
  // Effective high bid MUST stay Seat 1 13♠!
  assert.equal(st.auction?.high.player, 1);
  assert.equal(st.auction?.high.num, 13);
  assert.equal(st.auction?.high.suit, '♠');
  // Seat 2 returns to 検討中 and bidHistory records the appeal signal
  assert.equal(st.auction?.approved[2], false);
  const lastBid = st.bidHistory[st.bidHistory.length - 1];
  assert.equal(lastBid.seat, 2);
  assert.equal(lastBid.num, 13);
  assert.equal(lastBid.suit, '♣');
  assert.equal(lastBid.signal, true);

  // If everyone approves now, Seat 1 (13♠) wins the auction — NOT Seat 2!
  for (const s of [0, 1, 2, 3, 4]) {
    st = applyAuctionAction(st, s, { type: 'approve' }, t0 + 3000);
  }
  assert.equal(st.phase, 'discard');
  assert.equal(st.contract?.nap, 1);
  assert.equal(st.contract?.num, 13);
  assert.equal(st.contract?.suit, '♠');
});

test('approved seat cannot stand/raise until switching back to 検討中 (resume-auction)', () => {
  let st = createMatchState(['P0', 'P1', 'P2', 'P3', 'P4'], [false, false, false, false, false]);
  if (st.phase === 'green-prompt') st = applyGreenRedraw(st, false);

  const t0 = 300_000;
  // Seat 0 approves without standing
  st = applyAuctionAction(st, 0, { type: 'approve' }, t0);
  assert.equal(st.auction?.approved[0], true);

  // Trying to stand 13♠ while approved is ignored completely
  const blockedStand = applyAuctionAction(st, 0, { type: 'bid', num: 13, suit: '♠' }, t0 + 1500);
  assert.equal(blockedStand, st);
  assert.equal(blockedStand.auction?.high.num, 12);

  // Switch back to 検討中 -> standing 13♠ succeeds
  st = applyAuctionAction(st, 0, { type: 'resume-auction' }, t0 + 1600);
  assert.equal(st.auction?.approved[0], false);
  st = applyAuctionAction(st, 0, { type: 'bid', num: 13, suit: '♠' }, t0 + 1700);
  assert.equal(st.auction?.high.player, 0);
  assert.equal(st.auction?.high.num, 13);
  assert.equal(st.auction?.high.suit, '♠');

  // Seat 0 pre-approves own 13♠ -> trying to raise to 14♠ while approved is ignored until resume-auction
  st = applyAuctionAction(st, 0, { type: 'approve' }, t0 + 1800);
  assert.equal(st.auction?.approved[0], true);
  const blockedRaise = applyAuctionAction(st, 0, { type: 'bid', num: 14, suit: '♠' }, t0 + 3000);
  assert.equal(blockedRaise, st);
  assert.equal(blockedRaise.auction?.high.num, 13);

  st = applyAuctionAction(st, 0, { type: 'resume-auction' }, t0 + 3100);
  st = applyAuctionAction(st, 0, { type: 'bid', num: 14, suit: '♠' }, t0 + 3200);
  assert.equal(st.auction?.high.num, 14);
});

test('returnToDiscard and returnToAuction preserve all 52 cards, hide discarded kitty during call, and allow re-bidding', () => {
  const deck = buildDeck();
  let st = createMatchState(['P0', 'P1', 'P2', 'P3', 'P4'], [false, true, true, true, true]);
  st = dealRound({ ...st, round: 1, mult: 1 }, deck);
  if (st.phase === 'green-prompt') st = applyGreenRedraw(st, false);

  const originalHandIds = st.players[0].hand.map(x => x.id).sort();
  const originalOpenIds = st.openKitty.map(x => x.id).sort();
  assert.equal(originalHandIds.length, 10);
  assert.equal(originalOpenIds.length, 2);

  // P0 stands at 13♥ and everyone approves -> enters discard
  st = applyAuctionAction(st, 0, { type: 'bid', num: 13, suit: '♥' });
  for (const s of [1, 2, 3, 4, 0]) {
    st = applyAuctionAction(st, s, { type: 'approve' });
  }
  assert.equal(st.phase, 'discard');
  assert.equal(st.players[0].hand.length, 12);
  assert.equal(st.kitty.length, 0);

  // Return from discard -> auction
  const backFromDiscard = returnToAuction(st, 0);
  assert.equal(backFromDiscard.phase, 'auction');
  assert.equal(backFromDiscard.contract, null);
  assert.deepEqual(backFromDiscard.players[0].hand.map(x => x.id).sort(), originalHandIds);
  assert.deepEqual(backFromDiscard.kitty.map(x => x.id).sort(), originalOpenIds);
  assert.equal(backFromDiscard.auction?.high.player, 0);
  assert.equal(backFromDiscard.auction?.high.num, 13);
  assert.equal(backFromDiscard.auction?.high.suit, '♥');
  assert.equal(backFromDiscard.auction?.approved[0], false);

  // Re-approve to enter discard again, then discard 2 face cards to enter call
  let st2 = applyAuctionAction(backFromDiscard, 0, { type: 'approve' });
  assert.equal(st2.phase, 'discard');
  const faceToDiscard = st2.players[0].hand.filter(x => FACE.includes(x.rank)).slice(0, 2);
  const discardPair = faceToDiscard.length === 2
    ? faceToDiscard.map(x => x.id)
    : st2.players[0].hand.slice(0, 2).map(x => x.id);
  st2 = applyDiscard(st2, 0, discardPair);
  assert.equal(st2.phase, 'call');
  assert.equal(st2.players[0].hand.length, 10);

  // During call, other seats MUST NOT see discarded face cards in revealedKitty or allianceKittyPoints
  const pubSeat1DuringCall = serializePublicStateForSeat(st2, 1);
  assert.deepEqual(pubSeat1DuringCall.revealedKitty, []);
  assert.equal(pubSeat1DuringCall.allianceKittyPoints, 0);

  // Return from call -> discard
  const backToDiscard = returnToDiscard(st2, 0);
  assert.equal(backToDiscard.phase, 'discard');
  assert.equal(backToDiscard.players[0].hand.length, 12);
  assert.equal(backToDiscard.discardedKitty.length, 0);
  assert.equal(backToDiscard.allianceKittyPoints, 0);

  // Return from call -> auction directly
  const backFromCallToAuction = returnToAuction(st2, 0);
  assert.equal(backFromCallToAuction.phase, 'auction');
  assert.equal(backFromCallToAuction.contract, null);
  assert.equal(backFromCallToAuction.allianceKittyPoints, 0);
  assert.equal(backFromCallToAuction.discardedKitty.length, 0);
  assert.deepEqual(backFromCallToAuction.players[0].hand.map(x => x.id).sort(), originalHandIds);
  assert.deepEqual(backFromCallToAuction.kitty.map(x => x.id).sort(), originalOpenIds);

  // Total 52-card conservation check
  const all52 = new Set([
    ...backFromCallToAuction.players.flatMap(p => p.hand.map(x => x.id)),
    ...backFromCallToAuction.kitty.map(x => x.id),
  ]);
  assert.equal(all52.size, 52);

  // Can now raise bid to 14♠, finalize, discard, call, and see revealedKitty in play
  let st3 = applyAuctionAction(backFromCallToAuction, 0, { type: 'bid', num: 14, suit: '♠' });
  for (const s of [1, 2, 3, 4, 0]) {
    st3 = applyAuctionAction(st3, s, { type: 'approve' });
  }
  assert.equal(st3.phase, 'discard');
  assert.equal(st3.contract?.num, 14);
  assert.equal(st3.contract?.suit, '♠');
  st3 = applyDiscard(st3, 0, st3.players[0].hand.slice(0, 2).map(x => x.id));
  const callTarget = st3.players[1].hand[0];
  st3 = applyDeputyCall(st3, 0, callTarget);
  assert.equal(st3.phase, 'play');
  const expectedRevealed = st3.discardedKitty.filter(k => FACE.includes(k.rank));
  assert.deepEqual(serializePublicStateForSeat(st3, 1).revealedKitty, expectedRevealed);
});

test('All-Last Playoff triggers on ANY bottom tie (including falling into a tie without a riser) and restricts Playoff auction to tied bottom seats', () => {
  // Exact scenario matching IMG_2611:
  // Pre-R10 scores: P0=-4 (5th), P1=0, P2=+4, P3=0, P4=0
  // R10 (2x): P0 stands 13♠ with P4 as deputy and wins -> P0:+4(0), P4:+2(+2), P1:-2(-2), P2:-2(+2), P3:-2(-2)
  // Resulting scores: [0, -2, 2, -2, 2] -> P1 and P3 tie at 4th (-2) via negative delta! Playoff MUST trigger!
  const base = createMatchState(['P0', 'P1', 'P2', 'P3', 'P4'], [false, true, true, true, true]);
  const r10 = finishRound({
    ...base,
    round: 10,
    mult: 1,
    playoff: false,
    playoffCount: 0,
    matchScores: [-4, 0, 4, 0, 0],
    allianceKittyPoints: 0,
    contract: { nap: 0, suit: '♠', num: 13, call: c('♣J'), solo: false, deputy: 4, revealedCall: true },
    players: base.players.map((p, i) => ({ ...p, points: i === 0 ? 13 : 0 })),
  });

  assert.deepEqual(r10.matchScores, [0, -2, 2, -2, 2]);
  assert.equal(r10.phase, 'round-result');
  assert.equal(r10.playoff, true);
  assert.equal(r10.playoffCount, 1);
  assert.equal(r10.lastResult?.replayAllLast, true);
  assert.equal(r10.lastResult?.isMatchOver, false);

  // Advance into Playoff #1
  let po = startNextRound(r10);
  if (po.phase === 'green-prompt') po = applyGreenRedraw(po, false);
  assert.equal(po.round, 10);
  assert.equal(po.playoff, true);
  assert.equal(po.playoffCount, 1);
  assert.equal(po.phase, 'all-last-confirm');
  assert.ok(po.notice.includes('プレーオフ'));
  assert.equal(po.allLastConfirm?.summary.isBottomTied, true);
  assert.deepEqual(po.allLastConfirm?.summary.eligible, [1, 3]);

  // Human P0 confirms -> skips appeal-offer (bottom tied) -> enters auction with ONLY P1 and P3 active
  po = confirmAllLast(po, 0);
  assert.equal(po.phase, 'auction');
  assert.deepEqual(po.auction?.active, [false, true, false, true, false]);

  // P1 bids 13♥ and P3 approves -> P1 becomes Napoleon and teams with P0 to win -> breaks bottom tie (P3 sole 5th at -4)
  po = applyAuctionAction(po, 1, { type: 'bid', num: 13, suit: '♥' });
  po = applyAuctionAction(po, 3, { type: 'approve' });
  assert.equal(po.phase, 'discard');
  const p1Discard = po.players[1].hand.slice(0, 2).map(x => x.id);
  po = applyDiscard(po, 1, p1Discard);
  const p0Call = po.players[0].hand[0];
  po = applyDeputyCall(po, 1, p0Call);
  assert.equal(po.phase, 'play');

  const poFinished = finishRound({
    ...po,
    players: po.players.map((p, i) => ({ ...p, points: i === 1 ? 13 : 0 })),
  });
  // Scores: P0(+2)->2, P1(+4)->2, P2(-2)->0, P3(-2)->-4, P4(-2)->0
  assert.deepEqual(poFinished.matchScores, [2, 2, 0, -4, 0]);
  assert.equal(poFinished.playoff, false);
  assert.equal(poFinished.phase, 'result');
  assert.equal(poFinished.lastResult?.isMatchOver, true);
  assert.equal(poFinished.matchRatingRounds?.length, 2); // 1 from r10 stub + 1 from po1
  assert.equal(poFinished.lastResult?.placements?.[3], 5);

  // Continuing bottom tie stops cleanly once PLAYOFF_MAX_ITERATIONS is reached
  const capped = finishRound({
    ...base,
    round: 10,
    mult: 1,
    playoff: true,
    playoffCount: PLAYOFF_MAX_ITERATIONS - 1,
    matchScores: [-22, -22, 0, 22, 22],
    allianceKittyPoints: 0,
    contract: { nap: 3, suit: '♠', num: 13, call: c('♣2'), solo: false, deputy: 4, revealedCall: true },
    players: base.players.map((p, i) => ({ ...p, points: i === 3 ? 13 : 0 })),
  });
  assert.equal(capped.playoff, false);
  assert.equal(capped.playoffCount, PLAYOFF_MAX_ITERATIONS);
  assert.equal(capped.phase, 'result');
  assert.equal(capped.lastResult?.isMatchOver, true);
});


