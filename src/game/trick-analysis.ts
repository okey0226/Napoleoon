// trick-analysis.ts — Trick MECE analysis + MCTS legal pruning + safe winner/feed analysis

import { SUITS, RANKS, FACE, sameColorSuitOf, legalCardsFor } from './constants.ts';
import type { Card, Contract, GameCtx, Suit, TrickEntry } from './constants.ts';
import { isKnownTeammate } from './situation.ts';
import {
  visibleDiscardedKitty,
  computeBehindHeartQRisk,
  computeNearCriticalTrailingFaces,
  isNapStrongLeadHold,
  evaluateSameTwoAllyFeed,
  chooseAllTakeMiddleCard,
  analyzeAllianceEndgameGuardPlan,
  evaluateContractPlayTier,
} from './ai-precision.ts';
import {
  applyStrictFollowGuards,
  applyStrictLeadGuards,
  shouldSuppressDeputyRevealForStrictGuards,
} from './strict-play-guards.ts';

/**
 * Local cardPower helper for trick analysis:
 * Notice `assumeSameTwoPossible`: when evaluating potential unseen threats or candidate trick power
 * on trickNo > 0 with all-same suit so far, '2' reaches 6000 IF remaining players can follow suit;
 * when locking a current ally winner, a '2' cannot be assumed locked if trick.length < 5.
 */
function cardPowerLocal(
  contract: Contract | null | undefined,
  trickNo: number,
  card: Card | null | undefined,
  trick: TrickEntry[],
  assumeSameTwoPossible = true,
): number {
  if (!card) return 0;
  const ledSuit = trick.length > 0 && trick[0]?.card ? trick[0].card.suit : card.suit;
  const allSame = trick.every(x => x.card.suit === ledSuit);
  const sameTwoEligible = assumeSameTwoPossible ? (allSame && trick.length >= 1) : (allSame && trick.length >= 5);
  const mighty = trick.some(x => x.card.id === '♠A');
  if (mighty && card.id === '♥Q') return 10000;
  if (card.id === '♠A') return 9000;
  const isNT = !contract || contract.suit === 'NT';
  const trump = isNT ? null : contract.suit;
  if (!isNT && trump && card.rank === 'J' && card.suit === trump) return 8000;
  if (!isNT && trump && card.rank === 'J' && card.suit !== trump && sameColorSuitOf(trump) === card.suit) return 7000;
  if (trickNo > 0 && sameTwoEligible && card.rank === '2' && card.suit === ledSuit) return 6000;
  if (!isNT && trump && card.suit === trump) return 5000 + RANKS.indexOf(card.rank);
  if (card.suit === ledSuit) return 3000 + RANKS.indexOf(card.rank);
  return 1000 + RANKS.indexOf(card.rank);
}

function isRoleCardBase(c: Card, contract: Contract | null | undefined): boolean {
  if (!contract) return false;
  if (c.id === '♠A') return true;
  if (c.id === '♥Q') return true;
  if (contract.suit === 'NT') return false;
  if (c.rank === 'J' && c.suit === contract.suit) return true;
  if (c.rank === 'J' && sameColorSuitOf(contract.suit) === c.suit) return true;
  return false;
}

function isSameTwoGuard(c: Card, ctx: Partial<GameCtx>): boolean {
  if (c.rank !== '2') return false;
  if ((ctx.trickNo ?? 0) >= 8) return false;
  const seenIds = new Set<string>();
  for (const x of (ctx.playedCards || [])) if (x?.id) seenIds.add(x.id);
  for (const x of (ctx.discardedKitty || [])) if (x?.id) seenIds.add(x.id);
  if (!seenIds.has(`${c.suit}A`)) return true;
  // Keep '2' protected through midgame whenever ANY ambushable face card (10/J/Q/K/A) remains unseen in suit
  return FACE.some(r => !seenIds.has(`${c.suit}${r}`));
}

function isProtectedFromDiscard(c: Card, ctx: Partial<GameCtx>): boolean {
  if (isRoleCardBase(c, ctx.contract)) return true;
  if (isSameTwoGuard(c, ctx)) return true;
  if (c.rank === 'A') return true;
  return false;
}

function isIsolatedPointCard(c: Card, ctx: Partial<GameCtx>): boolean {
  if (!FACE.includes(c.rank)) return false;
  if (isProtectedFromDiscard(c, ctx)) return false;
  const sameSuit = (ctx.hand || []).filter(x => x.suit === c.suit && x.id !== c.id);
  const hasGuard = sameSuit.some(x => x.rank === 'A' || x.rank === 'K');
  return !hasGuard;
}

export function collectSeenCardIds(ctx: Partial<GameCtx>): Set<string> {
  const seen = new Set<string>();
  (ctx.hand || []).forEach(c => seen.add(c.id));
  (ctx.playedCards || []).forEach(c => seen.add(c.id));
  (ctx.discardedKitty || []).forEach(c => seen.add(c.id));
  (ctx.trick || []).forEach(t => { if (t.card) seen.add(t.card.id); });
  return seen;
}

export function enumerateUnseenCards(ctx: Partial<GameCtx>): Card[] {
  const seen = collectSeenCardIds(ctx);
  const unseen: Card[] = [];
  for (const s of SUITS) {
    for (const r of RANKS) {
      const id = `${s}${r}`;
      if (!seen.has(id)) unseen.push({ suit: s, rank: r, id });
    }
  }
  return unseen;
}

export function getRemainingSeats(ctx: Partial<GameCtx>): number[] {
  const played = new Set((ctx.trick || []).map(t => t.seat));
  const out: number[] = [];
  for (let i = 0; i < 5; i++) {
    if (!played.has(i) && i !== ctx.seat) out.push(i);
  }
  return out;
}

function canSeatPlayCard(seat: number, card: Card, ctx: Partial<GameCtx>): boolean {
  const voidMap = ctx.voids?.[seat];
  if (!voidMap) return true;
  return !voidMap[card.suit];
}

function getCurrentWinner(ctx: Partial<GameCtx>): TrickEntry | null {
  const { contract, trick = [], trickNo = 0 } = ctx;
  if (!trick || trick.length === 0) return null;
  // Evaluate provisional Same-2 ('2' = 6000) accurately whenever all cards played so far match ledSuit
  return trick.reduce((best, x) =>
    cardPowerLocal(contract, trickNo, x.card, trick, true) >
    cardPowerLocal(contract, trickNo, best.card, trick, true)
      ? x
      : best,
    trick[0],
  );
}

function getWinnerLocal(
  contract: Contract | null | undefined,
  trickNo: number,
  trick: TrickEntry[],
  assumeSameTwoPossible = true,
): TrickEntry | null {
  if (!trick || trick.length === 0) return null;
  return trick.reduce((best, x) =>
    cardPowerLocal(contract, trickNo, x.card, trick, assumeSameTwoPossible) >
    cardPowerLocal(contract, trickNo, best.card, trick, assumeSameTwoPossible)
      ? x
      : best,
    trick[0],
  );
}

/**
 * Determine whether current ally winner is mathematically locked against all remaining unseen cards.
 */
export function isCurrentWinnerLocked(ctx: Partial<GameCtx>) {
  const { contract, seat = 0, trick = [], trickNo = 0, hand = [] } = ctx;
  if (!contract || !trick || trick.length === 0) return { locked: false, reason: 'lead_or_invalid', winnerEntry: null };
  const winnerEntry = getCurrentWinner(ctx);
  if (!winnerEntry) return { locked: false, reason: 'no_winner', winnerEntry: null };

  const allyWinning = isKnownTeammate(seat, winnerEntry.seat, contract, hand);
  if (!allyWinning) return { locked: false, reason: 'enemy_winning', winnerEntry };

  const ledSuit = trick[0].card.suit;
  const winnerPowerAssumeTwo = cardPowerLocal(contract, trickNo, winnerEntry.card, trick, true);
  const winnerPowerNoTwo = cardPowerLocal(contract, trickNo, winnerEntry.card, trick, false);
  const winningViaSameTwo =
    winnerEntry.card.rank === '2' &&
    winnerEntry.card.suit === ledSuit &&
    trickNo > 0 &&
    winnerPowerAssumeTwo > winnerPowerNoTwo;
  const hasLedSuit = (ctx.legal && ctx.legal.length > 0)
    ? ctx.legal.some(c => c.suit === ledSuit)
    : hand.some(c => c.suit === ledSuit);

  if (trick.length >= 4) {
    if (winningViaSameTwo && !hasLedSuit) {
      return { locked: false, reason: 'same_two_void_breaks', winnerEntry };
    }
    return { locked: true, reason: 'last_seat', winnerEntry };
  }

  // If current ally winner is winning ONLY via Same-2 ('2' of led suit) before all 5 cards are played,
  // a remaining seat might be void in ledSuit and break Same-2 -> NOT locked!
  if (winnerEntry.card.rank === '2' && winnerEntry.card.suit === ledSuit && trickNo > 0) {
    return { locked: false, reason: 'same_two_unsettled', winnerEntry };
  }

  const winnerPower = winnerPowerNoTwo;
  const unseen = enumerateUnseenCards(ctx);
  const remainingSeats = getRemainingSeats(ctx);

  // If every remaining seat is a confirmed teammate, enemies have already played -> trick is locked!
  if (remainingSeats.length > 0 && remainingSeats.every(s => isKnownTeammate(seat, s, contract, hand))) {
    return { locked: true, reason: 'all_enemies_played', winnerEntry, winnerPower, remainingSeats };
  }

  const threats: string[] = [];

  for (const c of unseen) {
    const testTrick = [...trick, { seat: -1, card: c }];
    const power = cardPowerLocal(contract, trickNo, c, testTrick, true);
    if (power <= winnerPower) continue;
    let playable = false;
    for (const s of remainingSeats) {
      if (canSeatPlayCard(s, c, ctx)) { playable = true; break; }
    }
    if (playable) threats.push(c.id);
  }

  if (threats.length === 0) {
    return { locked: true, reason: 'no_effective_threats', winnerEntry, winnerPower, remainingSeats };
  }
  return { locked: false, reason: 'has_threats', winnerEntry, winnerPower, threats, remainingSeats };
}

export function pickWeakestNonCovering(ctx: Partial<GameCtx>, maxPower?: number): Card | null {
  const { contract, trick = [], trickNo = 0, legal = [] } = ctx;
  if (!legal || !legal.length) return null;

  const unprotected = legal.filter(c => !isProtectedFromDiscard(c, ctx));
  const basePool = unprotected.length > 0 ? unprotected : legal;

  let pool = basePool;
  if (typeof maxPower === 'number') {
    const below = basePool.filter(c => {
      const testTrick = [...trick, { seat: ctx.seat ?? 0, card: c }];
      return cardPowerLocal(contract, trickNo, c, testTrick, false) <= maxPower;
    });
    if (below.length > 0) pool = below;
  }

  const nonFace = pool.filter(c => !FACE.includes(c.rank));
  const finalPool = nonFace.length > 0 ? nonFace : pool;
  const remForWeak = ctx.hand && ctx.hand.length > 0 ? ctx.hand.length : finalPool.length;
  const seenWeak = remForWeak >= 2 && (trickNo <= 8) ? collectSeenCardIds(ctx) : null;
  if (seenWeak && ctx.hand) for (const h of ctx.hand) seenWeak.add(h.id);
  const masterPenalty = (c: Card): number => {
    if (!seenWeak || remForWeak < 2 || trickNo > 8) return 0;
    if (c.rank === 'A') return 400;
    const rIdx = RANKS.indexOf(c.rank);
    for (let r = rIdx + 1; r < RANKS.length; r++) {
      if (!seenWeak.has(`${c.suit}${RANKS[r]}`)) return 0;
    }
    return FACE.includes(c.rank) ? 180 : 0;
  };

  const guardPlanWeak = analyzeAllianceEndgameGuardPlan({
    seat: ctx.seat ?? 0,
    hand: ctx.hand && ctx.hand.length > 0 ? ctx.hand : legal,
    contract,
    trickNo,
    voids: ctx.voids,
    seenIds: seenWeak ?? collectSeenCardIds(ctx),
    trick,
  });
  const ledSuitWeak = trick[0]?.card?.suit ?? null;
  const isOffSuitWeak = !!ledSuitWeak && legal.every(x => x.suit !== ledSuitWeak);
  const weakPenalty = (c: Card): number =>
    cardPowerLocal(contract, trickNo, c, trick, false) +
    (isSameTwoGuard(c, ctx) ? 50 : 0) +
    masterPenalty(c) +
    guardPlanWeak.getShedPenalty(c, { trickLedSuit: ledSuitWeak, isOffSuitDiscard: isOffSuitWeak });

  return finalPool.reduce((best, c) => (weakPenalty(c) < weakPenalty(best) ? c : best), finalPool[0]);
}

function pickForLockedAllyWin(ctx: Partial<GameCtx>): Card | null {
  const legal = ctx.legal || [];
  if (!legal.length) return null;
  const currentWinner = getCurrentWinner(ctx);
  const winnerPower = currentWinner ? cardPowerLocal(ctx.contract, ctx.trickNo ?? 0, currentWinner.card, ctx.trick || [], (ctx.trick || []).length >= 4) : 0;
  return pickBestFeedToAlly(ctx, winnerPower);
}

export function analyzeTrickSituation(ctx: Partial<GameCtx>) {
  const { contract, seat = 0, legal = [], trick = [], trickNo = 0, hand = [] } = ctx;
  if (!trick || trick.length === 0) return { phase: 'lead', shouldDelegateToEngine: true };
  if (!legal || legal.length < 2) return { phase: 'forced', shouldDelegateToEngine: true };

  const currentWinner = getCurrentWinner(ctx);
  const lockedInfo = isCurrentWinnerLocked(ctx);
  const allyWinning = currentWinner ? isKnownTeammate(seat, currentWinner.seat, contract, hand) : false;
  const trickPoints = trick.filter(t => FACE.includes(t.card.rank)).length;
  const trickPointCards = trick.filter(t => FACE.includes(t.card.rank)).map(t => t.card.id);
  const winnerPower = currentWinner ? cardPowerLocal(contract, trickNo, currentWinner.card, trick, trick.length >= 4) : 0;
  const hqInTrickTA = trick.some(t => t.card?.id === '♥Q');
  const mightySaveTA = (hqInTrickTA && legal.some(c => c.id === '♠A'))
    ? evaluateDeputyMightyOnNapShadow(ctx)
    : NO_DEPUTY_MIGHTY_NAP_SHADOW;

  const winningPlays = legal.filter(c => {
    const testTrick = [...trick, { seat, card: c }];
    if (hqInTrickTA && c.id === '♠A') {
      if (!mightySaveTA.allowCandidate) return false;
      const w = getWinnerLocal(contract, trickNo, testTrick, testTrick.length >= 5);
      return !!w && !!contract && (w.seat === seat || w.seat === contract.nap);
    }
    return cardPowerLocal(contract, trickNo, c, testTrick, testTrick.length >= 5) > winnerPower;
  });

  const unseen = enumerateUnseenCards(ctx);
  const remainingAfterMe = getRemainingSeats(ctx);
  const absoluteWinPlays = winningPlays.filter(c => {
    const testTrick = [...trick, { seat, card: c }];
    const myPower = cardPowerLocal(contract, trickNo, c, testTrick, testTrick.length >= 5);
    // Do not treat '2' as absolute winner if more cards remain
    if (c.rank === '2' && trickNo > 0 && c.suit === trick[0].card.suit && testTrick.length < 5) {
      return false;
    }
    for (const u of unseen) {
      if (u.id === c.id) continue;
      const testTrick2 = [...testTrick, { seat: -1, card: u }];
      if (cardPowerLocal(contract, trickNo, u, testTrick2, true) <= myPower) continue;
      for (const s of remainingAfterMe) {
        if (canSeatPlayCard(s, u, ctx)) return false;
      }
    }
    return true;
  }).sort((a, b) => {
    // Prefer cheapest card (preserve mighty / role card / '2') among guaranteed winners
    const pa = cardPowerLocal(contract, trickNo, a, trick, false);
    const pb = cardPowerLocal(contract, trickNo, b, trick, false);
    return pa - pb;
  });

  let recommendation: any = null;

  if (allyWinning && lockedInfo.locked) {
    const card = pickForLockedAllyWin(ctx);
    const isFeed = card ? isIsolatedPointCard(card, ctx) : false;
    recommendation = {
      card,
      strategy: isFeed ? 'feed_ally' : 'protect_ally',
      reason: isFeed
        ? `味方(席${currentWinner?.seat})の絶対勝ち。孤立点札 ${card?.id} をフィード。`
        : `味方(席${currentWinner?.seat})の絶対勝ち。役札保護で最弱札。`,
      ev: isFeed ? 1.0 : 0.5,
      locked: true,
      winnerPower,
    };
  } else if (allyWinning && !lockedInfo.locked) {
    const isNapSideTA = !!contract && (
      seat === contract.nap ||
      (!contract.solo && ((contract.revealedCall && seat === contract.deputy) || (!!contract.call && hand.some(h => h.id === contract.call!.id))))
    );
    const napBehindTA = !!contract && !isNapSideTA && remainingAfterMe.includes(contract.nap);
    const depBehindTA = !!contract && !isNapSideTA && !contract.solo && contract.revealedCall && remainingAfterMe.includes(contract.deputy);
    const allEnemiesPlayedTA = !!contract && !isNapSideTA && (contract.solo || !!contract.revealedCall) && !napBehindTA && !depBehindTA;
    const isNT_TA = !contract || contract.suit === 'NT';
    const ledSuitTA = trick[0]?.card?.suit;
    const napMayRuffBehindTA = napBehindTA && !isNT_TA && !!ledSuitTA && ledSuitTA !== contract!.suit && !!ctx.voids?.[contract!.nap]?.[ledSuitTA];
    const sameTwoFeedTA = evaluateSameTwoAllyFeed({
      contract,
      trick,
      trickNo,
      curWinCard: currentWinner?.card,
      hand,
      legal,
      voids: ctx.voids,
      playedCards: ctx.playedCards,
      discardedKitty: visibleDiscardedKitty(ctx),
      seatsBehind: remainingAfterMe,
      onNapSide: isNapSideTA,
      allEnemiesPlayed: allEnemiesPlayedTA,
    });
    const effectiveWinnerPower = (sameTwoFeedTA.isLiveSameTwoWin && sameTwoFeedTA.safeToFeedOnSameTwo)
      ? Math.max(winnerPower, 6000)
      : winnerPower;
    const curWCardTA = currentWinner?.card;
    const curWIsMasterTA = !!curWCardTA && !isRoleCardBase(curWCardTA, contract) && (() => {
      const sAndH = collectSeenCardIds(ctx);
      for (const h of hand) sAndH.add(h.id);
      const rIdx = RANKS.indexOf(curWCardTA.rank);
      for (let r = rIdx + 1; r < RANKS.length; r++) {
        if (!sAndH.has(`${curWCardTA.suit}${RANKS[r]}`)) return false;
      }
      return true;
    })();
    const depFeedToNapTA =
      isNapSideTA &&
      contract != null &&
      currentWinner?.seat === contract.nap &&
      seat !== contract.nap;
    const sameTwoAllowedTA = sameTwoFeedTA.isLiveSameTwoWin ? sameTwoFeedTA.safeToFeedOnSameTwo : true;
    const hasLedTA = !!ledSuitTA && legal.some(c => c.suit === ledSuitTA);
    const canLikelyFeed =
      !isNapAllTakeRisk(ctx) &&
      lockedInfo.reason !== 'same_two_void_breaks' &&
      sameTwoAllowedTA && (
        (sameTwoFeedTA.isLiveSameTwoWin && sameTwoFeedTA.safeToFeedOnSameTwo) ||
        effectiveWinnerPower >= 5000 ||
        (depFeedToNapTA && (
          curWIsMasterTA ||
          (trick.length >= 2 && effectiveWinnerPower >= 3010) ||
          (trick.length === 1 && effectiveWinnerPower >= 3012 && !hasLedTA) ||
          (trick.length >= 3 && effectiveWinnerPower >= 3008)
        )) ||
        (isNapSideTA && contract != null && !remainingAfterMe.includes(contract.nap) && effectiveWinnerPower >= 3011) ||
        (!isNapSideTA && !napMayRuffBehindTA && (
          curWIsMasterTA ||
          (!napBehindTA && (!depBehindTA || effectiveWinnerPower >= 3006 || trick.length >= 2)) ||
          (trick.length >= 2 && (effectiveWinnerPower >= 3008 || (currentWinner?.seat !== contract!.nap && effectiveWinnerPower >= 3007 && !depBehindTA))) ||
          (trick.length === 1 && effectiveWinnerPower >= 3011 && !depBehindTA)
        ))
      );
    const rawFeedCandidate = canLikelyFeed ? pickBestFeedToAlly(ctx, effectiveWinnerPower) : null;
    const feedCandidate =
      rawFeedCandidate &&
      sameTwoFeedTA.isLiveSameTwoWin &&
      rawFeedCandidate.rank === 'K' &&
      !sameTwoFeedTA.safeToFeedKingOnSameTwo
        ? null
        : rawFeedCandidate;
    if (trickPoints >= 2 && absoluteWinPlays.length > 0) {
      recommendation = {
        card: absoluteWinPlays[0],
        strategy: 'secure_win',
        reason: `${trickPoints}点トリック。味方勝ちを絶対勝ちで確定。`,
        ev: trickPoints,
        locked: false,
      };
    } else if (feedCandidate && FACE.includes(feedCandidate.rank)) {
      recommendation = {
        card: feedCandidate,
        strategy: 'feed_ally',
        reason: `味方優勢(席${currentWinner?.seat})：得点札 ${feedCandidate.id} を安全にフィード。`,
        ev: 1.0,
        locked: false,
      };
    } else {
      const card = pickWeakestNonCovering(ctx, winnerPower);
      recommendation = {
        card,
        strategy: 'protect_ally',
        reason: `味方勝ち。不確定要素${lockedInfo.threats?.length || 0}件あるが役札保護で流す。`,
        ev: 0,
        locked: false,
      };
    }
  } else if (!allyWinning && trickPoints > 0 && winningPlays.length > 0) {
    const best = absoluteWinPlays[0] || winningPlays.reduce((a, b) => {
      const pa = cardPowerLocal(contract, trickNo, a, trick, false);
      const pb = cardPowerLocal(contract, trickNo, b, trick, false);
      return pa < pb ? a : b;
    }, winningPlays[0]);
    recommendation = {
      card: best,
      strategy: 'fight_win',
      reason: `敵勝ちの${trickPoints}点トリック。${absoluteWinPlays.length > 0 ? '絶対勝ちで' : '勝って'}奪う。`,
      ev: trickPoints,
      locked: false,
    };
  } else {
    const card = pickWeakestNonCovering(ctx, winnerPower);
    recommendation = {
      card,
      strategy: 'flow_enemy',
      reason: trickPoints > 0 ? '点札トリックだが勝てないため役札保護で流す。' : '点なしトリック。役札保護で流す。',
      ev: 0,
      locked: false,
    };
  }

  return {
    phase: 'trick_in_progress',
    currentWinner: currentWinner ? {
      seat: currentWinner.seat, card: currentWinner.card.id, power: winnerPower, isAlly: allyWinning,
    } : null,
    locked: lockedInfo.locked,
    lockedReason: lockedInfo.reason,
    threats: lockedInfo.threats || [],
    allyWinning,
    enemyWinning: !allyWinning,
    trickPoints,
    trickPointCards,
    position: trick.length,
    isLastSeat: trick.length >= 4,
    legalCount: legal.length,
    winningPlays: winningPlays.map(c => c.id),
    absoluteWinPlays: absoluteWinPlays.map(c => c.id),
    unseenCount: unseen.length,
    remainingSeats: lockedInfo.remainingSeats || getRemainingSeats(ctx),
    recommendation,
    shouldDelegateToEngine: false,
  };
}

function isNapAllTakeRisk(ctx: Partial<GameCtx>): boolean {
  const c = ctx.contract;
  if (!c || c.num >= 20) return false;
  const seat = ctx.seat ?? 0;
  const hand = ctx.hand || [];
  const onNapSide = seat === c.nap || (!c.solo && ((c.revealedCall && seat === c.deputy) || (!!c.call && hand.some(h => h.id === c.call!.id))));
  if (!onNapSide) return false;
  const pts = ctx.points || [0, 0, 0, 0, 0];
  const napPts = (pts[c.nap] || 0) + (!c.solo && c.deputy >= 0 ? (pts[c.deputy] || 0) : 0);
  const allyPts = pts.reduce((s, p, i) => s + (i !== c.nap && (c.solo || i !== c.deputy) ? p : 0), 0) + (ctx.allianceKittyPoints || 0);
  return allyPts === 0 && napPts >= c.num;
}

export interface DeputyMightyEscapeResult {
  allowCandidate: boolean;
  shouldOvertakeNow: boolean;
  deferToSolver: boolean;
  mightySafeNow: boolean;
  otherWinnersCount: number;
  remTricks: number;
  reason: string;
}

const NO_MIGHTY_ESCAPE: DeputyMightyEscapeResult = {
  allowCandidate: false,
  shouldOvertakeNow: false,
  deferToSolver: false,
  mightySafeNow: false,
  otherWinnersCount: 0,
  remTricks: 10,
  reason: '',
};

/**
 * Evaluates whether Deputy (or Napoleon-side teammate) holding ♠A should cash ♠A onto an already-winning
 * teammate's trick in the endgame (last 2-3 tricks, never trickNo <= 5) to prevent ♠A from being
 * sniped by an unseen enemy ♥Q (yoromeki) at the end of the hand.
 */
export function evaluateDeputyMightyEscapeOnAllyWin(
  ctx: Partial<GameCtx> & { seenIds?: Set<string> },
): DeputyMightyEscapeResult {
  const contract = ctx?.contract;
  const trick = ctx?.trick || [];
  const trickNo = ctx?.trickNo ?? 0;
  if (!contract || contract.solo || trick.length < 1 || trick.length >= 5) {
    return NO_MIGHTY_ESCAPE;
  }

  const hand = Array.isArray(ctx?.hand) && ctx.hand.length > 0
    ? ctx.hand
    : (Array.isArray(ctx?.legal) ? ctx.legal : []);
  const legal = Array.isArray(ctx?.legal) && ctx.legal.length > 0
    ? ctx.legal
    : legalCardsFor(hand, trick, trickNo);

  // Strict anti-early guard: NEVER overtake winning teammate in trickNo <= 5 or when holding >= 5 cards
  if (trickNo < 6 || hand.length > 4 || legal.length <= 1) {
    return NO_MIGHTY_ESCAPE;
  }
  if (!legal.some(c => c.id === '♠A')) return NO_MIGHTY_ESCAPE;
  if (trick.some(t => t.card?.id === '♥Q')) return NO_MIGHTY_ESCAPE;

  const seat = ctx?.seat ?? 0;
  const isNap = seat === contract.nap;
  const isDeputy =
    (contract.revealedCall && seat === contract.deputy) ||
    (seat === contract.deputy && contract.deputy >= 0) ||
    (!!contract.call && hand.some(h => h.id === contract.call!.id));
  if (!isNap && !isDeputy) return NO_MIGHTY_ESCAPE;

  // Check current trick winner (accounting for broken Same-2 when void in led suit)
  const rawW = getCurrentWinner({ ...ctx, hand, legal });
  if (!rawW) return NO_MIGHTY_ESCAPE;
  const ledSuit = trick[0]?.card?.suit;
  const hasLed = !!ledSuit && legal.some(c => c.suit === ledSuit);
  const rawPowTwo = cardPowerLocal(contract, trickNo, rawW.card, trick, true);
  const rawPowNoTwo = cardPowerLocal(contract, trickNo, rawW.card, trick, false);
  const sameTwoBroken =
    rawW.card.rank === '2' &&
    rawW.card.suit === ledSuit &&
    trickNo > 0 &&
    rawPowTwo > rawPowNoTwo &&
    !hasLed;
  const curW = sameTwoBroken
    ? trick.reduce(
        (best, x) =>
          cardPowerLocal(contract, trickNo, x.card, trick, false) >
          cardPowerLocal(contract, trickNo, best.card, trick, false)
            ? x
            : best,
        trick[0],
      )
    : rawW;

  if (!isKnownTeammate(seat, curW.seat, contract, hand)) return NO_MIGHTY_ESCAPE;

  // All-take 20pt bust protection: never overtake onto a winning trick if 20pt bust is active/imminent
  const pts = ctx?.points || [0, 0, 0, 0, 0];
  const depKnown = contract.revealedCall || isNap || isDeputy;
  const napPts = (pts[contract.nap] || 0) + (depKnown && contract.deputy >= 0 ? (pts[contract.deputy] || 0) : 0);
  const allyPts =
    pts.reduce((s, p, i) => s + (i !== contract.nap && (!depKnown || i !== contract.deputy) ? (p || 0) : 0), 0) +
    (ctx?.allianceKittyPoints || 0);
  const trickPts = trick.reduce((s, t) => s + (FACE.includes(t.card.rank) ? 1 : 0), 0);
  if (contract.num < 20 && allyPts === 0 && (napPts >= contract.num || napPts + trickPts + 1 >= 20 || isNapAllTakeRisk(ctx))) {
    return NO_MIGHTY_ESCAPE;
  }

  // Build seen set cleanly (respecting hidden kitty privacy via visibleDiscardedKitty)
  const seenIds = new Set<string>();
  if (ctx?.seenIds) for (const id of ctx.seenIds) seenIds.add(id);
  for (const pc of (ctx?.playedCards || []) as Card[]) if (pc?.id) seenIds.add(pc.id);
  for (const dc of visibleDiscardedKitty(ctx)) if (dc?.id) seenIds.add(dc.id);
  for (const te of trick) if (te?.card?.id) seenIds.add(te.card.id);

  // If ♥Q is already seen or in our hand, no yoromeki threat remains!
  if (seenIds.has('♥Q') || hand.some(c => c.id === '♥Q')) {
    return NO_MIGHTY_ESCAPE;
  }

  const voids = ctx?.voids || [{}, {}, {}, {}, {}];
  const isTeammate = (s: number) => isKnownTeammate(seat, s, contract, hand);
  const anyEnemyCanHoldHeart = [0, 1, 2, 3, 4].some(s => s !== seat && !isTeammate(s) && !voids[s]?.['♥']);
  if (!anyEnemyCanHoldHeart) {
    return NO_MIGHTY_ESCAPE;
  }

  // Ensure ♥Q cannot immediately snipe ♠A from behind in THIS trick
  const behindRisk = computeBehindHeartQRisk({
    seat,
    hand,
    trick,
    voids,
    seenIds,
    isTeammateSeat: isTeammate,
  });
  const mightySafeNow = trick.length >= 4 || behindRisk.mightySafeThisTrick;
  if (!mightySafeNow) {
    return NO_MIGHTY_ESCAPE;
  }

  // Count non-♠A trumps & highest-unseen side masters in hand
  const isNT = contract.suit === 'NT';
  const trump = contract.suit;
  const sameColor = isNT ? '' : sameColorSuitOf(trump);
  let otherWinnersCount = 0;
  for (const c of hand) {
    if (c.id === '♠A' || c.id === '♥Q') continue;
    const isTrumpCard = !isNT && (c.suit === trump || (c.rank === 'J' && c.suit === sameColor));
    if (isTrumpCard) {
      if (c.rank !== '2') otherWinnersCount++;
      continue;
    }
    if (c.rank === '2') continue;
    const rIdx = RANKS.indexOf(c.rank);
    let highestUnseen = true;
    for (let r = rIdx + 1; r < RANKS.length; r++) {
      const hid = `${c.suit}${RANKS[r]}`;
      if (!seenIds.has(hid) && !hand.some(h => h.id === hid)) {
        highestUnseen = false;
        break;
      }
    }
    if (highestUnseen) otherWinnersCount++;
  }

  // Seat geometry if Napoleon leads the NEXT trick: will any ♥-eligible enemy sit behind us?
  const relPosOnNapLead = (seat - contract.nap + 5) % 5;
  let nextNapLeadPutsEnemiesBehind = false;
  for (let k = relPosOnNapLead + 1; k < 5; k++) {
    const s = (contract.nap + k) % 5;
    if (!isTeammate(s) && !voids[s]?.['♥']) {
      nextNapLeadPutsEnemiesBehind = true;
      break;
    }
  }

  const remTricks = Math.max(1, Math.min(10 - trickNo, hand.length));
  const napNeed = Math.max(0, contract.num - napPts);
  const onlyFaceBesideMighty = legal.every(c => c.id === '♠A' || FACE.includes(c.rank));

  // Case 1: remTricks === 2 (trickNo === 8, penultimate trick) -> last safe chance before Trick 9 ♥Q trap!
  if (remTricks <= 2) {
    return {
      allowCandidate: true,
      shouldOvertakeNow: true,
      deferToSolver: false,
      mightySafeNow: true,
      otherWinnersCount,
      remTricks,
      reason: '終盤残り2トリック：次周で♥Q(よろめき)にマイティ(♠A)を落とされるのを防ぐため味方勝ち周に安全に被せる。',
    };
  }

  // Case 2: remTricks === 3 (trickNo === 7) -> case-by-case based on hand winners, next-trick seat safety & points
  if (remTricks === 3) {
    const shouldOvertakeNow =
      (otherWinnersCount === 0 && (nextNapLeadPutsEnemiesBehind || trickPts >= 1 || onlyFaceBesideMighty || napNeed <= trickPts + 2)) ||
      (otherWinnersCount === 1 && nextNapLeadPutsEnemiesBehind && (trickPts >= 1 || onlyFaceBesideMighty));
    return {
      allowCandidate: true,
      shouldOvertakeNow,
      deferToSolver: !shouldOvertakeNow,
      mightySafeNow: true,
      otherWinnersCount,
      remTricks,
      reason: shouldOvertakeNow
        ? '終盤残り3トリック：次周以降の♥Q危険・手札勝力から味方勝ち周にマイティ(♠A)を安全に先出し。'
        : '終盤残り3トリック：味方温存とマイティ回避を比較検討。',
    };
  }

  // Case 3: remTricks === 4 (trickNo === 6) -> conservative: ONLY expose candidate to exact endgame solver when 0 other winners
  if (remTricks === 4 && otherWinnersCount === 0 && curW.seat === contract.nap && (trickPts >= 1 || nextNapLeadPutsEnemiesBehind)) {
    return {
      allowCandidate: true,
      shouldOvertakeNow: false,
      deferToSolver: true,
      mightySafeNow: true,
      otherWinnersCount,
      remTricks,
      reason: '終盤残り4トリック：他に勝札がないため探索で♥Q回避可否を評価。',
    };
  }

  return NO_MIGHTY_ESCAPE;
}

export interface DeputyMightyOnNapShadowResult {
  napPlayedShadow: boolean;
  allowCandidate: boolean;
  shouldActivateNow: boolean;
  hasSafeNonMightyWin: boolean;
  reason: string;
}

export const NO_DEPUTY_MIGHTY_NAP_SHADOW: DeputyMightyOnNapShadowResult = {
  napPlayedShadow: false,
  allowCandidate: false,
  shouldActivateNow: false,
  hasSafeNonMightyWin: false,
  reason: '',
};

/**
 * Evaluates the narrow, exact pattern where Deputy may play Mighty (♠A) onto ♥Q in the current trick:
 * - Forbidden whenever ♥Q was played by anyone OTHER than Napoleon (enemy or Deputy).
 * - Forbidden whenever Napoleon's ♥Q is ALREADY winning the trick (e.g. ♥ led with ♥Q currently highest).
 * - Forbidden whenever activating ♥Q + ♠A would trigger or worsen a 20pt all-take bust.
 * - ALLOWED (and prioritized when no safer non-♠A winner exists) ONLY when Napoleon played ♥Q AND
 *   Napoleon is currently LOSING the trick (e.g. No-Trump ♠-led where ♥Q=1010 loses to led ♠, or ♥A/♥K/trump beats ♥Q),
 *   so Deputy's ♠A raises ♥Q to 10000 and turns Napoleon's ♥Q into a guaranteed winning trick ("勝ち周").
 */
export function evaluateDeputyMightyOnNapShadow(
  ctx: Partial<GameCtx> & { seenIds?: Set<string> },
): DeputyMightyOnNapShadowResult {
  const contract = ctx?.contract;
  const trick = ctx?.trick || [];
  const trickNo = ctx?.trickNo ?? 0;
  if (!contract || contract.solo || trick.length < 1 || trick.length >= 5) {
    return NO_DEPUTY_MIGHTY_NAP_SHADOW;
  }

  const shadowEntry = trick.find(t => t.card?.id === '♥Q');
  if (!shadowEntry || shadowEntry.seat !== contract.nap) {
    return NO_DEPUTY_MIGHTY_NAP_SHADOW;
  }

  const seat = ctx?.seat ?? 0;
  const hand = Array.isArray(ctx?.hand) && ctx.hand.length > 0
    ? ctx.hand
    : (Array.isArray(ctx?.legal) ? ctx.legal : []);
  const legal = Array.isArray(ctx?.legal) && ctx.legal.length > 0
    ? ctx.legal
    : legalCardsFor(hand, trick, trickNo);

  const isDeputy = seat !== contract.nap && (
    (contract.revealedCall && seat === contract.deputy) ||
    (contract.deputy >= 0 && seat === contract.deputy) ||
    (!!contract.call && hand.some(h => h.id === contract.call!.id))
  );
  if (!isDeputy) {
    return {
      napPlayedShadow: true,
      allowCandidate: false,
      shouldActivateNow: false,
      hasSafeNonMightyWin: false,
      reason: '副官以外はナポレオンの♥Qに♠Aを出さない',
    };
  }
  if (!legal.some(c => c.id === '♠A')) {
    return {
      napPlayedShadow: true,
      allowCandidate: false,
      shouldActivateNow: false,
      hasSafeNonMightyWin: false,
      reason: '',
    };
  }

  // 20pt All-Take Bust guard
  const pts = ctx?.points || [0, 0, 0, 0, 0];
  const effDep = contract.deputy >= 0 ? contract.deputy : seat;
  const napPts = (pts[contract.nap] || 0) + (effDep >= 0 ? (pts[effDep] || 0) : 0);
  const allyPts =
    pts.reduce((s, p, i) => s + (i !== contract.nap && i !== effDep ? (p || 0) : 0), 0) +
    (ctx?.allianceKittyPoints || 0);
  const trickPts = trick.reduce((s, t) => s + (FACE.includes(t.card.rank) ? 1 : 0), 0);
  if (contract.num < 20 && allyPts === 0 && (napPts >= contract.num || napPts + trickPts + 1 >= 20 || isNapAllTakeRisk(ctx))) {
    return {
      napPlayedShadow: true,
      allowCandidate: false,
      shouldActivateNow: false,
      hasSafeNonMightyWin: false,
      reason: '全部取り負け回避のためナポレオンの♥Qに♠Aを被せない',
    };
  }

  // Current winner (respect Same-2 breaking if Deputy is void in ledSuit)
  const ledSuit = trick[0]?.card?.suit;
  const hasLed = !!ledSuit && legal.some(c => c.suit === ledSuit);
  const rawW = getCurrentWinner({ ...ctx, hand, legal });
  if (!rawW) return NO_DEPUTY_MIGHTY_NAP_SHADOW;
  const rawPowTwo = cardPowerLocal(contract, trickNo, rawW.card, trick, true);
  const rawPowNoTwo = cardPowerLocal(contract, trickNo, rawW.card, trick, false);
  const sameTwoBroken =
    rawW.card.rank === '2' &&
    rawW.card.suit === ledSuit &&
    trickNo > 0 &&
    rawPowTwo > rawPowNoTwo &&
    !hasLed;
  const curW = sameTwoBroken
    ? (getWinnerLocal(contract, trickNo, trick, false) || rawW)
    : rawW;

  // If Napoleon's ♥Q is ALREADY winning right now, never waste ♠A onto it
  if (curW.seat === contract.nap) {
    return {
      napPlayedShadow: true,
      allowCandidate: false,
      shouldActivateNow: false,
      hasSafeNonMightyWin: false,
      reason: 'ナポレオンの♥Qが既に勝っているため♠Aを温存',
    };
  }

  // Napoleon played ♥Q and is currently LOSING to an opponent card!
  // Check whether Deputy already holds a strictly safer non-♠A card that guarantees winning the trick.
  const seenIds = new Set<string>();
  if (ctx?.seenIds) for (const id of ctx.seenIds) seenIds.add(id);
  for (const pc of (ctx?.playedCards || []) as Card[]) if (pc?.id) seenIds.add(pc.id);
  for (const dc of visibleDiscardedKitty(ctx)) if (dc?.id) seenIds.add(dc.id);
  for (const te of trick) if (te?.card?.id) seenIds.add(te.card.id);

  const isLast = trick.length >= 4;
  const isNT = contract.suit === 'NT';
  const trump = isNT ? null : (contract.suit as Suit);
  const sameColor = trump ? sameColorSuitOf(trump) : null;
  const trickAllSame = !!ledSuit && trick.every(t => t.card?.suit === ledSuit);

  const seatsBehind: number[] = [];
  for (let k = trick.length + 1; k < 5; k++) {
    const s = (trick[0].seat + k) % 5;
    if (s !== contract.nap && s !== seat) seatsBehind.push(s);
  }
  let unseenTrumps = 0;
  let hasTrumpJUnseen = false;
  let hasSameJUnseen = false;
  if (trump) {
    for (const r of RANKS) {
      const tid = `${trump}${r}`;
      if (!seenIds.has(tid) && !hand.some(h => h.id === tid)) unseenTrumps++;
    }
    hasTrumpJUnseen = !seenIds.has(`${trump}J`) && !hand.some(h => h.id === `${trump}J`);
    if (sameColor) {
      hasSameJUnseen = !seenIds.has(`${sameColor}J`) && !hand.some(h => h.id === `${sameColor}J`);
      if (hasSameJUnseen) unseenTrumps++;
    }
  }

  const voids = ctx?.voids || [{}, {}, {}, {}, {}];
  const isHighestUnseenInSuit = (c: Card): boolean => {
    if (c.rank === '2') return false;
    const ri = RANKS.indexOf(c.rank);
    for (let r = ri + 1; r < RANKS.length; r++) {
      const hid = `${c.suit}${RANKS[r]}`;
      if (!seenIds.has(hid) && !hand.some(h => h.id === hid)) return false;
    }
    return true;
  };

  let hasSafeNonMightyWin = false;
  const curWinPowEff = cardPowerLocal(contract, trickNo, curW.card, trick, !sameTwoBroken);
  for (const c of legal) {
    if (c.id === '♠A') continue;
    const testTrick = [...trick, { seat, card: c }];
    const testAllSame = !!ledSuit && testTrick.every(t => t.card?.suit === ledSuit);
    const pow = cardPowerLocal(contract, trickNo, c, testTrick, testAllSame && isLast);
    if (pow <= curWinPowEff) continue;

    if (isLast || seatsBehind.length === 0) {
      hasSafeNonMightyWin = true;
      break;
    }
    if (!isNT && trump) {
      if (c.rank === 'J' && c.suit === trump) {
        hasSafeNonMightyWin = true;
        break;
      }
      if (c.rank === 'J' && c.suit === sameColor && !hasTrumpJUnseen) {
        hasSafeNonMightyWin = true;
        break;
      }
      if (c.suit === trump && c.rank !== '2' && !hasTrumpJUnseen && !hasSameJUnseen && isHighestUnseenInSuit(c)) {
        const trumpTwoRisk = trickAllSame && ledSuit === trump && trickNo >= 1 && !seenIds.has(`${trump}2`) && !hand.some(h => h.id === `${trump}2`);
        if (!trumpTwoRisk) {
          hasSafeNonMightyWin = true;
          break;
        }
      }
      if (c.suit === ledSuit && c.suit !== trump && isHighestUnseenInSuit(c) && unseenTrumps === 0) {
        const twoSafe = trickNo === 0 || !trickAllSame || seenIds.has(`${ledSuit}2`) || hand.some(h => h.id === `${ledSuit}2`);
        if (twoSafe) {
          hasSafeNonMightyWin = true;
          break;
        }
      }
    } else if (isNT && c.suit === ledSuit && isHighestUnseenInSuit(c)) {
      const twoSafe = trickNo === 0 || !trickAllSame || seenIds.has(`${ledSuit}2`) || hand.some(h => h.id === `${ledSuit}2`);
      if (twoSafe) {
        hasSafeNonMightyWin = true;
        break;
      }
    }
  }

  return {
    napPlayedShadow: true,
    allowCandidate: true,
    shouldActivateNow: !hasSafeNonMightyWin,
    hasSafeNonMightyWin,
    reason: isNT && ledSuit === '♠'
      ? 'ノートラのスペード周で負けていたナポレオンの♥Qにマイティ(♠A)を合わせて勝ち周にする。'
      : '負けているナポレオンの♥Qにマイティ(♠A)を合わせて勝ち周にし、点札と手番を確保する。',
  };
}

export function pickBestFeedToAlly(ctx: Partial<GameCtx>, winnerPower: number): Card | null {
  const { contract, trick = [], trickNo = 0, legal = [], seat = 0, hand = [] } = ctx;
  if (!legal.length) return null;
  const avoidTakeAll = isNapAllTakeRisk(ctx);

  // Never overtake ally with a role card or higher card, and never let an off-suit break ally's Same-2 into enemy hands
  const ledSuitFeed = trick[0]?.card?.suit;
  const preCurWinner = getCurrentWinner(ctx);
  const isProvSameTwoFeed =
    trickNo > 0 &&
    !!ledSuitFeed &&
    trick.length > 0 &&
    trick.every(t => t.card.suit === ledSuitFeed) &&
    preCurWinner?.card?.rank === '2' &&
    preCurWinner?.card?.suit === ledSuitFeed &&
    winnerPower >= 6000;
  const nonOvertaking = legal.filter(c => {
    const testTrick = [...trick, { seat, card: c }];
    const completeAfter = testTrick.length >= 5;
    const testAllSame = !!ledSuitFeed && testTrick.every(t => t.card.suit === ledSuitFeed);
    const sameTwoMode = completeAfter || (isProvSameTwoFeed && testAllSame);
    const myPow = cardPowerLocal(contract, trickNo, c, testTrick, sameTwoMode);
    if (completeAfter || isProvSameTwoFeed) {
      const winnerAfter = testTrick.reduce((best, x) =>
        cardPowerLocal(contract, trickNo, x.card, testTrick, testAllSame) >
        cardPowerLocal(contract, trickNo, best.card, testTrick, testAllSame)
          ? x
          : best,
        testTrick[0],
      );
      const stillFriendlyWinner =
        winnerAfter.seat !== seat && (
          isKnownTeammate(seat, winnerAfter.seat, contract, hand) ||
          (!!contract && !contract.revealedCall && !contract.solo && winnerAfter.seat !== contract.nap && winnerAfter.seat === preCurWinner?.seat)
        );
      if (!stillFriendlyWinner) {
        return false;
      }
      const winnerPowAfter = cardPowerLocal(contract, trickNo, winnerAfter.card, testTrick, testAllSame);
      return myPow <= winnerPowAfter;
    }
    return myPow <= winnerPower;
  });
  const basePool = nonOvertaking.length > 0 ? nonOvertaking : legal;
  const nonRole = basePool.filter(c => !isRoleCardBase(c, contract));
  const pool = nonRole.length > 0 ? nonRole : basePool;

  // If Napoleon already secured bid with 0 alliance points, preserve both faces and low cards by cutting a middle spot card
  if (avoidTakeAll) {
    const nonFace = pool.filter(c => !FACE.includes(c.rank));
    const safePool = nonFace.length > 0 ? nonFace : pool;
    return chooseAllTakeMiddleCard(safePool, contract, trickNo) || safePool[0];
  }

  const pts = ctx.points || [0, 0, 0, 0, 0];
  const isNapSide = !!contract && (
    seat === contract.nap ||
    (!contract.solo && ((contract.revealedCall && seat === contract.deputy) || (!!contract.call && hand.some(h => h.id === contract.call!.id))))
  );
  const depKnown = !!contract && !contract.solo && (contract.revealedCall || isNapSide) && contract.deputy >= 0;
  const napPts = contract ? (pts[contract.nap] || 0) + (depKnown ? (pts[contract.deputy] || 0) : 0) : 0;
  const allyPts = contract
    ? pts.reduce((s, p, i) => s + (i !== contract.nap && (!depKnown || i !== contract.deputy) ? (p || 0) : 0), 0) + (ctx.allianceKittyPoints || 0)
    : 0;
  const trickPts = trick.filter(t => FACE.includes(t.card.rank)).length;
  const clinchesWithFeed = !!contract && (
    isNapSide
      ? (napPts < contract.num && napPts + trickPts + 1 >= contract.num && (contract.num === 20 || allyPts >= 1))
      : (allyPts < (21 - contract.num) && allyPts + trickPts + 1 >= (21 - contract.num))
  );
  const lockedInfoForClinch = clinchesWithFeed ? isCurrentWinnerLocked(ctx) : null;
  const safeClinchWithFeed = clinchesWithFeed && !!lockedInfoForClinch?.locked;
  const remCards = hand.length > 0 ? hand.length : legal.length;
  const hasNextTrick = remCards >= 2 && trickNo <= 8;

  const seen = collectSeenCardIds(ctx);
  const seenForMaster = new Set(seen);
  for (const h of hand) seenForMaster.add(h.id);
  const isMasterInSuit = (c: Card): boolean => {
    const rIdx = RANKS.indexOf(c.rank);
    if (rIdx === 12) return true;
    for (let r = rIdx + 1; r < RANKS.length; r++) {
      if (!seenForMaster.has(`${c.suit}${RANKS[r]}`)) return false;
    }
    return true;
  };
  const isNT = !contract || contract.suit === 'NT';
  let unseenTrumps = 0;
  if (!isNT) {
    for (const r of RANKS) {
      if (!seenForMaster.has(`${contract!.suit}${r}`)) unseenTrumps++;
    }
  }

  // Feed highest-EV safe face card: NEVER burn a live non-♠A Ace, connected/promoted future master,
  // or precious trump future winner whenever hand.length >= 2 (Tricks 0..8) UNLESS +1 clinches on a locked win!
  const safeFaces = pool.filter(c => {
    if (!FACE.includes(c.rank) || isSameTwoGuard(c, ctx)) return false;
    if (c.id === '♠A') return false;
    if (c.rank === 'A' && hasNextTrick && !safeClinchWithFeed) return false;
    return true;
  });
  if (safeFaces.length > 0) {
    const isTrumpSuit = (c: Card) => !!contract && contract.suit !== 'NT' && c.suit === contract.suit;
    const isNapVoid = (c: Card) => !!contract && !isNapSide && !isTrumpSuit(c) && !!ctx.voids?.[contract.nap]?.[c.suit];
    const remFeedSeats = getRemainingSeats(ctx);
    const allEnemiesPlayedFeed = !isNapSide && !!contract && (contract.solo || !!contract.revealedCall) &&
      remFeedSeats.every(s => s !== contract.nap && (contract.solo || s !== contract.deputy));
    const sameTwoFeedCheck = isProvSameTwoFeed
      ? evaluateSameTwoAllyFeed({
          contract,
          trick,
          trickNo,
          curWinCard: preCurWinner?.card,
          hand,
          legal,
          voids: ctx.voids,
          playedCards: ctx.playedCards,
          discardedKitty: visibleDiscardedKitty(ctx),
          seatsBehind: remFeedSeats,
          onNapSide: isNapSide,
          allEnemiesPlayed: allEnemiesPlayedFeed,
        })
      : null;
    const trumpSuitCount = (c: Card) => hand.filter(h => h.suit === c.suit).length;
    const nonLiveMasters = safeFaces.filter(c => {
      if (safeClinchWithFeed) return true;
      if (isNapSide && contract && !contract.solo && !contract.revealedCall && contract.call?.id === c.id) {
        return false;
      }
      if (sameTwoFeedCheck?.isLiveSameTwoWin && c.rank === 'K' && !sameTwoFeedCheck.safeToFeedKingOnSameTwo) {
        return false;
      }
      const promoted = isMasterInSuit(c) && !isNapVoid(c) && hasNextTrick;
      const protectAllianceTrumpQ =
        !isNapSide &&
        unseenTrumps >= 1 &&
        c.rank === 'Q' &&
        trumpSuitCount(c) >= 2 &&
        winnerPower < 7000 &&
        trick.length < 4 &&
        !allEnemiesPlayedFeed;
      const protectedTrumpWinner = !isNT && isTrumpSuit(c) && hasNextTrick && (
        c.rank === 'K' ||
        isMasterInSuit(c) ||
        protectAllianceTrumpQ
      );
      return !promoted && !protectedTrumpWinner;
    });
    const facePool = nonLiveMasters.length > 0
      ? nonLiveMasters
      : (safeClinchWithFeed ? safeFaces : []);

    if (facePool.length > 0) {
      let ntDepNapScores: Record<Suit, number> | null = null;
      if (isNapSide && !!contract && seat !== contract.nap && contract.suit === 'NT') {
        const st = analyzeNapStrongSuits(ctx);
        ntDepNapScores = st.scores;
      }
      const feedPriority = (c: Card): number => {
        let sc = 0;
        if (isNapVoid(c)) sc += 30;
        if (!isTrumpSuit(c)) sc += 15;
        if (isIsolatedPointCard(c, ctx)) sc += 6;
        if (ntDepNapScores) {
          const nSc = ntDepNapScores[c.suit] ?? 0;
          if (nSc <= -20) sc += 22; // shed unwanted/dead suit faces first
          else if (nSc >= 70) sc += 8; // unblocking/feeding Nap's AK-signaled suit is helpful
          else if (nSc >= 30) sc -= 12; // preserve cards in Nap's other strong suits when possible
        }
        // Prefer lowest-rank non-master loser face (10 -> J -> Q -> K) to keep K/Q stoppers
        sc += (12 - RANKS.indexOf(c.rank)) * 0.5;
        return sc;
      };
      return facePool.reduce((best, c) => feedPriority(c) > feedPriority(best) ? c : best, facePool[0]);
    }
  }

  const nonFace = pool.filter(c => !FACE.includes(c.rank) && !isSameTwoGuard(c, ctx));
  const fallbackPool = nonFace.length > 0 ? nonFace : pool;
  return fallbackPool.reduce((best, c) =>
    cardPowerLocal(contract, trickNo, c, trick, false) < cardPowerLocal(contract, trickNo, best, trick, false) ? c : best,
    fallbackPool[0],
  );
}

export interface NTMightyPlan {
  isActive: boolean;
  phase: 'INACTIVE' | 'CONCEDE_LOSERS' | 'RECLAIM_AND_RUNOUT' | 'EMERGENCY';
  hasMighty: boolean;
  mightyCard: Card | null;
  remainingTricks: number;
  cashableWinners: Card[];
  plannedLosers: Card[];
  plannedLoserCount: number;
  hqSafe: boolean;
  hqInTrick: boolean;
  emergency: boolean;
  shouldHoldMighty: boolean;
  shouldReclaimWithMighty: boolean;
  recommendedConcedeCard: Card | null;
  recommendedCashWinner: Card | null;
}

/**
 * Classifies non-♠A cards in hand for No-Trump into:
 * - cashableWinners: guaranteed top winners (no unseen strictly higher cards in suit, or
 *   our higher top winners in the same suit exhaust all unseen cards in that suit).
 * - plannedLosers: remaining non-♠A cards that cannot currently win on their own lead.
 */
export function classifyNTWinnersAndLosers(
  hand: Card[],
  seenIds: Set<string>,
): { cashableWinners: Card[]; plannedLosers: Card[] } {
  const cashableWinners: Card[] = [];
  const plannedLosers: Card[] = [];
  if (!hand || hand.length === 0) return { cashableWinners, plannedLosers };

  const handIds = new Set(hand.map(c => c.id));
  for (const suit of SUITS) {
    const suitCards = hand
      .filter(c => c.suit === suit && c.id !== '♠A')
      .sort((a, b) => RANKS.indexOf(b.rank) - RANKS.indexOf(a.rank));
    if (suitCards.length === 0) continue;

    const unseenRankIndices: number[] = [];
    for (let r = 0; r < RANKS.length; r++) {
      const id = `${suit}${RANKS[r]}`;
      if (!seenIds.has(id) && !handIds.has(id)) {
        unseenRankIndices.push(r);
      }
    }

    let cashedInSuit = 0;
    let canStillCash = true;
    for (const c of suitCards) {
      const rIdx = RANKS.indexOf(c.rank);
      let higherUnseen = 0;
      for (let i = 0; i < unseenRankIndices.length; i++) {
        if (unseenRankIndices[i] > rIdx) higherUnseen++;
      }
      if (canStillCash && (higherUnseen === 0 || cashedInSuit >= unseenRankIndices.length)) {
        cashableWinners.push(c);
        cashedInSuit++;
      } else {
        canStillCash = false;
        plannedLosers.push(c);
      }
    }
  }

  return { cashableWinners, plannedLosers };
}

/**
 * Analyzes No-Trump Mighty (♠A) tempo control:
 * In NT there is no trump suit, so ♠A is the ONLY off-suit lead-reclaiming card.
 * Strategy:
 * 1. CONCEDE_LOSERS: while plannedLoserCount > 0 (and not an emergency), hold ♠A and concede
 *    planned loser tricks cheaply (shedding low non-face losers first).
 * 2. RECLAIM_AND_RUNOUT: once plannedLoserCount === 0 (all other cards are cashable top winners),
 *    fire ♠A on an enemy-winning trick (when ♥Q is safe & no all-take risk) to reclaim the lead,
 *    then cash all remaining top winners to sweep the rest of the hand.
 */
export function analyzeNTMightyPlan(ctx: Partial<GameCtx>): NTMightyPlan {
  const empty: NTMightyPlan = {
    isActive: false,
    phase: 'INACTIVE',
    hasMighty: false,
    mightyCard: null,
    remainingTricks: 0,
    cashableWinners: [],
    plannedLosers: [],
    plannedLoserCount: 0,
    hqSafe: false,
    hqInTrick: false,
    emergency: false,
    shouldHoldMighty: false,
    shouldReclaimWithMighty: false,
    recommendedConcedeCard: null,
    recommendedCashWinner: null,
  };

  const contract = ctx.contract;
  if (!contract || contract.suit !== 'NT') return empty;
  const hand = Array.isArray(ctx.hand) ? ctx.hand : [];
  if (hand.length === 0) return empty;

  const trick = Array.isArray(ctx.trick) ? ctx.trick : [];
  const trickNo = ctx.trickNo ?? 0;
  const seat = ctx.seat ?? 0;
  const legal = Array.isArray(ctx.legal) && ctx.legal.length > 0
    ? ctx.legal
    : legalCardsFor(hand, trick, trickNo);

  const seen = collectSeenCardIds(ctx);
  const { cashableWinners, plannedLosers } = classifyNTWinnersAndLosers(hand, seen);
  const mightyCard = hand.find(c => c.id === '♠A') || null;
  const hasMighty = !!mightyCard;

  const hqInTrick = trick.some(t => t.card?.id === '♥Q');
  const hqPlayedOrHeld = !hqInTrick && (
    (ctx.playedCards || []).some(c => c.id === '♥Q') ||
    (ctx.discardedKitty || []).some(c => c.id === '♥Q') ||
    hand.some(c => c.id === '♥Q')
  );
  const hqSafe = !hqInTrick && (hqPlayedOrHeld || trick.length >= 4);

  const handIdsNow = new Set(hand.map(c => c.id));
  const legalIds = new Set(legal.map(c => c.id));
  const winnerSuitSet = new Set(cashableWinners.map(c => c.suit));
  const isNapSeat = seat === contract.nap;
  const avoidTakeAll = isNapAllTakeRisk(ctx);
  const tierInfo = evaluateContractPlayTier({
    contract,
    seat,
    hand,
    points: ctx.points,
    allianceKittyPoints: ctx.allianceKittyPoints,
  });
  const nap = contract.nap;
  const isSelfDeputy = !contract.solo && seat !== nap && (
    (contract.revealedCall && seat === contract.deputy) ||
    (contract.deputy >= 0 && seat === contract.deputy) ||
    (!!contract.call && hand.some(h => h.id === contract.call!.id))
  );
  const dep = contract.solo ? -1 : (contract.deputy >= 0 ? contract.deputy : (isSelfDeputy ? seat : -1));
  const onNapSide = seat === nap || isSelfDeputy || (!contract.solo && dep >= 0 && seat === dep);
  const disableConcedeSweep = tierInfo.disableIntentionalConcede && !avoidTakeAll;

  // Best cashable winner to lead (prefer suits where 2 is already seen/held, avoid leading 2 on trick 0, cash top ranks first;
  // for Napoleon in NT holding A+K on the 1st round of that suit, lead K first to signal A!)
  const legalWinners = cashableWinners.filter(c => legalIds.has(c.id));
  let recommendedCashWinner: Card | null = null;
  if (legalWinners.length > 0) {
    const nonTrick0Two = trickNo === 0 ? legalWinners.filter(c => c.rank !== '2') : legalWinners;
    const pool = nonTrick0Two.length > 0 ? nonTrick0Two : legalWinners;
    const poolIds = new Set(pool.map(c => c.id));
    const seenOutsideHandBySuit: Record<string, number> = { '♣': 0, '♦': 0, '♥': 0, '♠': 0 };
    for (const id of seen) {
      if (!handIdsNow.has(id)) {
        const s = id[0];
        if (seenOutsideHandBySuit[s] !== undefined) seenOutsideHandBySuit[s]++;
      }
    }
    const isAKSignalK = (c: Card): boolean =>
      isNapSeat &&
      c.rank === 'K' &&
      handIdsNow.has(`${c.suit}A`) &&
      (poolIds.has(`${c.suit}A`) || (c.suit === '♠' && handIdsNow.has('♠A'))) &&
      (seenOutsideHandBySuit[c.suit] || 0) === 0;

    recommendedCashWinner = pool.slice().sort((a, b) => {
      const aAK = isAKSignalK(a) ? 1 : 0;
      const bAK = isAKSignalK(b) ? 1 : 0;
      if (a.suit === b.suit && aAK !== bAK) return bAK - aAK;
      const aTwoSafe = (seen.has(`${a.suit}2`) || handIdsNow.has(`${a.suit}2`)) ? 1 : 0;
      const bTwoSafe = (seen.has(`${b.suit}2`) || handIdsNow.has(`${b.suit}2`)) ? 1 : 0;
      if (aTwoSafe !== bTwoSafe) return bTwoSafe - aTwoSafe;
      const aLen = cashableWinners.filter(w => w.suit === a.suit).length;
      const bLen = cashableWinners.filter(w => w.suit === b.suit).length;
      if (aLen !== bLen) return bLen - aLen;
      return RANKS.indexOf(b.rank) - RANKS.indexOf(a.rank);
    })[0];
  } else if (disableConcedeSweep && isNapSeat && trick.length === 0) {
    // 18/19/20 sweep with no instant non-♠A cashers: pick strongest establishment sequence or ♥Q flush, NEVER dead spot concede!
    const sweepPool = legal.filter(c => c.id !== '♠A' && !(trickNo === 0 && c.rank === '2') && !(c.id === '♥Q' && !hqSafe));
    if (sweepPool.length > 0) {
      const sweepSuitStr: Record<string, number> = {};
      for (const s of SUITS) {
        const sc = hand.filter(h => h.suit === s);
        const hK = handIdsNow.has(`${s}K`);
        const hQ = handIdsNow.has(`${s}Q`);
        const hJ = handIdsNow.has(`${s}J`);
        const h10 = handIdsNow.has(`${s}10`);
        sweepSuitStr[s] = (hK && hQ ? 24 : 0) + (hQ && hJ ? 14 : 0) + (hJ && h10 ? 8 : 0) + (hK ? 6 : 0) + sc.length * 4;
      }
      const scoreSweepLead = (c: Card): number => {
        let sc = (sweepSuitStr[c.suit] || 0) + RANKS.indexOf(c.rank) * 0.4;
        if (hasMighty && !hqSafe && c.suit === '♥' && c.id !== '♥Q' && !FACE.includes(c.rank) && c.rank !== '2') sc += 22;
        if (c.rank === 'K' && handIdsNow.has(`${c.suit}Q`)) sc += 18;
        else if (c.rank === 'Q' && handIdsNow.has(`${c.suit}J`)) sc += 12;
        else if (FACE.includes(c.rank) && c.rank !== 'A' && !handIdsNow.has(`${c.suit}K`) && !handIdsNow.has(`${c.suit}Q`)) sc -= 12;
        if (c.rank === '2') sc -= 18;
        return sc;
      };
      recommendedCashWinner = sweepPool.slice().sort((a, b) => scoreSweepLead(b) - scoreSweepLead(a))[0];
    }
  }

  // Best planned loser to concede (prefer low non-face, non-role, non-Same-2-guard cards from dead/unwanted suits;
  // preserve openKitty-kept strong suits and KQJ sequences so Deputy reads our elimination discards cleanly!)
  const legalLosers = plannedLosers.filter(c => legalIds.has(c.id));
  let recommendedConcedeCard: Card | null = null;
  if (legalLosers.length > 0 && !disableConcedeSweep) {
    const handIdsForConcede = new Set(hand.map(h => h.id));
    const openKittyIds = new Set(((ctx as any).openKitty || []).map((k: Card) => k?.id).filter(Boolean));
    const scoreConcede = (c: Card): number => {
      let sc = RANKS.indexOf(c.rank);
      if (isRoleCardBase(c, contract)) sc += 500;
      if (FACE.includes(c.rank)) sc += 200;
      if (c.rank === '2' && (trickNo === 0 || isSameTwoGuard(c, ctx))) sc += 120;
      if (winnerSuitSet.has(c.suit)) sc += 25; // preserve winner-suit structure when possible
      if (hand.some(h => h.suit === c.suit && openKittyIds.has(h.id))) sc += 18;
      if (handIdsForConcede.has(`${c.suit}K`) && handIdsForConcede.has(`${c.suit}Q`)) sc += 14;
      const suitLen = hand.filter(h => h.suit === c.suit).length;
      const hasTopHonor = handIdsForConcede.has(`${c.suit}A`) || handIdsForConcede.has(`${c.suit}K`) || handIdsForConcede.has(`${c.suit}Q`);
      if (!hasTopHonor && suitLen <= 2) sc -= 8; // shed dead short suits cleanly as elimination signal
      if (isNapSeat && contract.num >= 17 && !contract.revealedCall && contract.call && contract.call.rank !== '2' && c.suit === contract.call.suit) {
        sc -= 18; // on 17-20 NT, conceding a spot card in a non-2 called suit calls out Deputy immediately
      }
      if (isNapSeat && !contract.solo && !contract.revealedCall && contract.call?.rank === '2' && trickNo === 0 && c.suit === contract.call.suit) {
        sc += 65; // NEVER lead the called '2' suit on Trick 0 (Same-2 is inactive on round 1!)
      }
      return sc;
    };
    recommendedConcedeCard = legalLosers.reduce((best, c) =>
      scoreConcede(c) < scoreConcede(best) ? c : best,
      legalLosers[0],
    );
  }

  if (!hasMighty) {
    return {
      ...empty,
      remainingTricks: hand.length,
      cashableWinners,
      plannedLosers,
      plannedLoserCount: plannedLosers.length,
      hqSafe,
      hqInTrick,
      recommendedConcedeCard,
      recommendedCashWinner,
    };
  }

  const remainingTricks = hand.length;
  const currentWinner = trick.length > 0 ? getCurrentWinner(ctx) : null;
  const allyWinning = currentWinner ? isKnownTeammate(seat, currentWinner.seat, contract, hand) : false;
  const trickPts = trick.filter(t => FACE.includes(t.card.rank)).length;

  const pts = ctx.points || [0, 0, 0, 0, 0];
  const napPts = (pts[nap] || 0) + (dep >= 0 ? (pts[dep] || 0) : 0);
  const allyPts = tierInfo.allyPts;

  // Guard against sweeping all 20 points when Napoleon bid < 20 and alliance has 0 pts so far
  const runoutAllTakeRisk = onNapSide && contract.num < 20 && allyPts === 0;

  const contractCritical = trick.length > 0 && !allyWinning && (
    onNapSide
      ? (allyPts + trickPts > 20 - contract.num)
      : (napPts + trickPts >= contract.num && !(contract.num < 20 && napPts + trickPts >= 20))
  );
  const hugePointTrick = trick.length > 0 && !allyWinning && (
    trickPts >= 4 || (remainingTricks <= 2 && trickPts >= 2)
  );
  const highBidMightyPush = contract.num >= 17 && onNapSide && trick.length > 0 && !allyWinning && (
    trickPts >= 1 ||
    (!contract.revealedCall && contract.call?.id === '♠A' && trickNo >= 1) ||
    (tierInfo.isZeroSlackSweep && hqSafe)
  );
  const emergency = trick.length > 0 && !allyWinning && !avoidTakeAll && !hqInTrick && (contractCritical || hugePointTrick || highBidMightyPush);

  const mightyLegal = legalIds.has('♠A');
  const mightyOnNapShadow = mightyLegal && hqInTrick
    ? evaluateDeputyMightyOnNapShadow({ ...ctx, hand, legal, trick, trickNo, seenIds: seen })
    : NO_DEPUTY_MIGHTY_NAP_SHADOW;

  let hasNonMightyWinner = false;
  if (trick.length > 0 && currentWinner && !allyWinning) {
    const winPow = cardPowerLocal(contract, trickNo, currentWinner.card, trick, trick.length >= 4);
    hasNonMightyWinner = legal.some(c => {
      if (c.id === '♠A') return false;
      const testTrick = [...trick, { seat, card: c }];
      return cardPowerLocal(contract, trickNo, c, testTrick, testTrick.length >= 5) > winPow;
    });
  }

  let phase: NTMightyPlan['phase'] = 'CONCEDE_LOSERS';
  let shouldHoldMighty = false;
  let shouldReclaimWithMighty = false;

  if (avoidTakeAll) {
    phase = 'CONCEDE_LOSERS';
    shouldHoldMighty = true;
  } else if (mightyOnNapShadow.shouldActivateNow) {
    phase = 'EMERGENCY';
    shouldHoldMighty = false;
    shouldReclaimWithMighty = true;
  } else if (emergency) {
    phase = 'EMERGENCY';
    shouldHoldMighty = false;
    shouldReclaimWithMighty = mightyLegal && !hasNonMightyWinner && (contractCritical || hqSafe);
  } else if (plannedLosers.length === 0 || disableConcedeSweep) {
    phase = 'RECLAIM_AND_RUNOUT';
    if (trick.length === 0) {
      // On lead with winners or 18-20 sweep mode: cash non-♠A winners/establishers first, keep ♠A as insurance!
      shouldHoldMighty = legalWinners.length > 0 || (disableConcedeSweep && !!recommendedCashWinner);
    } else if (!allyWinning && !hqInTrick && mightyLegal && !hasNonMightyWinner && !runoutAllTakeRisk) {
      shouldReclaimWithMighty = hqSafe && (plannedLosers.length === 0 || tierInfo.isZeroSlackSweep || trickPts >= 1);
      shouldHoldMighty = !shouldReclaimWithMighty;
    } else if (disableConcedeSweep) {
      shouldHoldMighty = hasNonMightyWinner;
    }
  } else {
    phase = 'CONCEDE_LOSERS';
    shouldHoldMighty = true;
    shouldReclaimWithMighty = false;
  }

  return {
    isActive: true,
    phase,
    hasMighty: true,
    mightyCard,
    remainingTricks,
    cashableWinners,
    plannedLosers,
    plannedLoserCount: plannedLosers.length,
    hqSafe,
    hqInTrick,
    emergency: emergency || mightyOnNapShadow.shouldActivateNow,
    shouldHoldMighty,
    shouldReclaimWithMighty,
    recommendedConcedeCard,
    recommendedCashWinner,
  };
}


export interface NapoleonPlayStyleLead {
  card: Card;
  style:
    | 'spade_trick0_mighty'
    | 'ak_signal_k'
    | 'sequence_kq_call_appeal'
    | 'high_bid_call_suit_probe'
    | 'sequence_kq_appeal'
    | 'trump_pull_for_deputy_j';
  reason: string;
}

/**
 * Evaluates legal Napoleon play-style leads ("回し方") optimizing Deputy expectation ("期待"):
 * 1) NT AK -> K 1st-round lead: signals holding both A & K to Deputy while keeping A as control.
 * 2) Unrevealed Deputy Call Appeal (all bids for safe K+Q pull; 17-20 also probes low spot):
 *    - K from K+Q when Deputy's called card is that suit's A (calls Deputy out & establishes suit).
 *    - Low spot card in `contract.call.suit` on 17-20 bids to bring Deputy out immediately.
 * 3) Color Nap calling 正J: lead safe 切り札A or 2以外の切り札札 to pull 副官の正J safely on 1周目 without colliding with 裏J.
 * 4) NT KQJ / KQ10 top-missing sequence K lead: forces out enemy/Deputy A and tells Deputy to return that suit.
 */
export function evaluateNapoleonPlayStyleLead(
  ctx: Partial<GameCtx> & { openKitty?: Card[]; bidHistory?: any[] },
  legalOverride?: Card[],
): NapoleonPlayStyleLead | null {
  const contract = ctx?.contract;
  const trick = ctx?.trick || [];
  if (!contract || trick.length > 0) return null;
  const seat = ctx?.seat ?? 0;
  if (seat !== contract.nap) return null;
  const hand = Array.isArray(ctx?.hand) ? ctx.hand : [];
  const trickNo = ctx?.trickNo ?? 0;
  const legal = Array.isArray(legalOverride) && legalOverride.length > 0
    ? legalOverride
    : (Array.isArray(ctx?.legal) && ctx.legal.length > 0 ? ctx.legal : legalCardsFor(hand, trick, trickNo));
  if (!legal || legal.length <= 1) return null;
  if (isNapAllTakeRisk(ctx)) return null;

  if (contract.suit === '♠' && trickNo === 0) {
    const mightyLead = legal.find(c => c.id === '♠A');
    if (mightyLead) {
      return {
        card: mightyLead,
        style: 'spade_trick0_mighty',
        reason: 'スペード立ち1周目は原則マイティ(♠A)から切る。',
      };
    }
  }

  const seen = collectSeenCardIds(ctx);
  const handIds = new Set(hand.map(c => c.id));
  const pool = legal.filter(c => c.id !== '♠A' && !(trickNo === 0 && c.rank === '2'));
  const leadPool = pool.length > 0 ? pool : legal;

  const seenOutsideInSuit = (suit: Suit): number => {
    let cnt = 0;
    for (const r of RANKS) {
      const id = `${suit}${r}`;
      if (seen.has(id) && !handIds.has(id)) cnt++;
    }
    return cnt;
  };

  const suitCount = (suit: Suit): number => hand.filter(c => c.suit === suit).length;
  const isNT = contract.suit === 'NT';
  const hasMighty = handIds.has('♠A');
  const isHighBid = contract.num >= 17;
  const needDeputyReveal = !contract.solo && !contract.revealedCall && !!contract.call;

  const avoidTwoCallTrick0 = needDeputyReveal && contract.call?.rank === '2' && trickNo === 0;
  const effPoolForStyle = avoidTwoCallTrick0 && leadPool.some(c => c.suit !== contract.call!.suit)
    ? leadPool.filter(c => c.suit !== contract.call!.suit)
    : leadPool;

  if (isNT) {
    const ntPlan = analyzeNTMightyPlan({ ...ctx, legal });

    // 1. AK -> K 1st-round signal lead (longest suit preferred)
    const akSignalKs = effPoolForStyle
      .filter(c => c.rank === 'K' && handIds.has(`${c.suit}A`) && seenOutsideInSuit(c.suit) === 0)
      .sort((a, b) => suitCount(b.suit) - suitCount(a.suit));
    const allowAKSignalNow =
      trickNo === 0 ||
      !hasMighty ||
      ntPlan.phase === 'RECLAIM_AND_RUNOUT' ||
      ntPlan.plannedLoserCount === 0 ||
      (isHighBid && (ntPlan.plannedLoserCount <= 1 || !contract.revealedCall));
    if (akSignalKs.length > 0 && allowAKSignalNow) {
      const k = akSignalKs[0];
      return {
        card: k,
        style: 'ak_signal_k',
        reason: `ノートラ1周目で${k.suit}A+K持ちから${k.id}を先出しし、副官に${k.suit}A保持をアピール。`,
      };
    }

    // 2. Unrevealed Deputy Call Appeal (safe K+Q -> K pull on all bids; low probe on 17-20 — NEVER probe a '2' call on Trick 0 / blindly!)
    if (needDeputyReveal && contract.call && contract.call.rank !== '2') {
      const callSuit = contract.call.suit;
      const callIsAce = contract.call.rank === 'A';
      const kInCall = effPoolForStyle.find(c => c.id === `${callSuit}K`);
      const safeForKQCallPull =
        trickNo === 0 || !hasMighty || ntPlan.plannedLoserCount <= 1 || isHighBid;
      if (callIsAce && kInCall && handIds.has(`${callSuit}Q`) && seenOutsideInSuit(callSuit) === 0 && safeForKQCallPull) {
        return {
          card: kInCall,
          style: 'sequence_kq_call_appeal',
          reason: `指名札${contract.call.id}を引き出しつつ${callSuit}KQ連番で次周も勝てる期待を最大化(${kInCall.id})。`,
        };
      }
      if (isHighBid) {
        const spotInCall = effPoolForStyle
          .filter(c => c.suit === callSuit && !FACE.includes(c.rank) && c.rank !== '2')
          .sort((a, b) => RANKS.indexOf(a.rank) - RANKS.indexOf(b.rank))[0];
        if (spotInCall && (ntPlan.phase === 'CONCEDE_LOSERS' || !hasMighty || trickNo <= 2)) {
          return {
            card: spotInCall,
            style: 'high_bid_call_suit_probe',
            reason: `${contract.num}立で未公開副官(${contract.call.id})を即座に表に出すため指名スート(${spotInCall.id})を先導。`,
          };
        }
      }
    }

    // 3. Top-missing strong sequence KQJ / KQ10 -> K knock-out & return appeal
    const kqAppeals = leadPool
      .filter(c => {
        if (c.rank !== 'K' || handIds.has(`${c.suit}A`)) return false;
        if (!handIds.has(`${c.suit}Q`)) return false;
        if (!handIds.has(`${c.suit}J`) && !handIds.has(`${c.suit}10`)) return false;
        if (seenOutsideInSuit(c.suit) > 0) return false;
        return !seen.has(`${c.suit}A`);
      })
      .sort((a, b) => suitCount(b.suit) - suitCount(a.suit));
    const allowKQAppealNow =
      !hasMighty ||
      ntPlan.plannedLoserCount === 0 ||
      (isHighBid && ntPlan.plannedLoserCount <= 1 && trickNo <= 3);
    if (kqAppeals.length > 0 && allowKQAppealNow) {
      const k = kqAppeals[0];
      return {
        card: k,
        style: 'sequence_kq_appeal',
        reason: `ノートラ${k.suit}KQ連番から${k.id}を切ってAを引き出し、副官に${k.suit}返しを誘導。`,
      };
    }

    return null;
  }

  // Color contract:
  let unseenTrumps = 0;
  for (const r of RANKS) {
    const id = `${contract.suit}${r}`;
    if (!seen.has(id) && !handIds.has(id)) unseenTrumps++;
  }

  // Color rule A (切り順期待最大化): If Deputy is unrevealed 正J (contract.suit + 'J') and Napoleon holds 裏J,
  // do NOT crash 裏J against 副官's 正J on Round 1! Pull trumps with safe 切り札A (trickNo===0 without 2) or mid/low spot trump instead.
  if (needDeputyReveal && contract.call?.id === `${contract.suit}J`) {
    const sameColor = sameColorSuitOf(contract.suit);
    const hasSameColorJ = handIds.has(`${sameColor}J`);
    const deputyJUnseen = !seen.has(`${contract.suit}J`) && !handIds.has(`${contract.suit}J`);
    if (hasSameColorJ && deputyJUnseen && unseenTrumps >= 1) {
      const ta = leadPool.find(c => c.suit === contract.suit && c.rank === 'A' && c.id !== '♠A');
      const holdsTrumpTwo = handIds.has(`${contract.suit}2`);
      if (ta && (trickNo === 0 && !holdsTrumpTwo)) {
        return {
          card: ta,
          style: 'trump_pull_for_deputy_j',
          reason: `副官の正J(${contract.suit}J)と裏Jの衝突を避け、安全な${ta.id}で1周目を取らせて裏Jを温存。`,
        };
      }
      const spotTrumps = leadPool
        .filter(c => c.suit === contract.suit && c.rank !== '2' && c.rank !== 'J' && c.id !== '♠A' && !(c.rank === 'A' && holdsTrumpTwo && !seen.has(`${contract.suit}2`)))
        .sort((a, b) => RANKS.indexOf(a.rank) - RANKS.indexOf(b.rank));
      if (spotTrumps.length > 0 && trickNo <= 3) {
        const pull = spotTrumps[0];
        return {
          card: pull,
          style: 'trump_pull_for_deputy_j',
          reason: `副官の正J(${contract.suit}J)に勝たせて裏Jを2周目に残すため、${pull.id}から切り出し。`,
        };
      }
    }
  }

  // Color rule B: once enemy trumps are under control (<=1 unseen or trickNo >= 2), draw out unrevealed Deputy
  if (needDeputyReveal && contract.call && contract.call.suit !== contract.suit && contract.call.rank !== '2') {
    const callSuit = contract.call.suit;
    if (unseenTrumps <= 1 || trickNo >= 2) {
      const kInCall = leadPool.find(c => c.id === `${callSuit}K`);
      if (contract.call.rank === 'A' && kInCall && handIds.has(`${callSuit}Q`) && seenOutsideInSuit(callSuit) === 0) {
        return {
          card: kInCall,
          style: 'sequence_kq_call_appeal',
          reason: `指名札${contract.call.id}を出しつつ${callSuit}KQ連番で次周の主導権も確保(${kInCall.id})。`,
        };
      }
      if (isHighBid) {
        const spotInCall = leadPool
          .filter(c => c.suit === callSuit && !FACE.includes(c.rank) && c.rank !== '2')
          .sort((a, b) => RANKS.indexOf(a.rank) - RANKS.indexOf(b.rank))[0];
        if (spotInCall) {
          return {
            card: spotInCall,
            style: 'high_bid_call_suit_probe',
            reason: `${contract.num}立で切り札管理後に指名スート(${spotInCall.id})を振り、副官(${contract.call.id})を出して連携開始。`,
          };
        }
      }
    }
  }

  return null;
}


/**
 * Deterministic tactical override for mathematically exact spots:
 * 1. ♥Q vs ♠A discipline (always snipe enemy ♠A; never kill ally ♠A).
 * 2. 5th-seat (trick.length === 4) exact outcome solver (cheapest win on point tricks, safe ally feed, zero face-card donation to enemies).
 * 3. Mathematically locked ally win on earlier seats (safe point feed / role protection).
 */
export function decidePlayFromTrickAnalysis(ctx: Partial<GameCtx>) {
  if (!ctx.trick || ctx.trick.length === 0) return null;
  if (!ctx.legal || ctx.legal.length < 2) return null;

  const { contract, seat = 0, legal, trick, trickNo = 0, hand = [] } = ctx;
  const avoidTakeAll = isNapAllTakeRisk(ctx);

  const strictLegal = applyStrictFollowGuards(ctx, legal);
  const workCtx = strictLegal.length === legal.length ? ctx : { ...ctx, legal: strictLegal };
  const workLegal = workCtx.legal!;

  // 1. ♥Q vs ♠A exact discipline: snipe enemy ♠A immediately unless avoiding 20-pt bust
  const mightyEntry = trick.find(t => t.card?.id === '♠A');
  const yoromeki = workLegal.find(c => c.id === '♥Q');
  if (mightyEntry && yoromeki && contract) {
    const mightyIsAlly = isKnownTeammate(seat, mightyEntry.seat, contract, hand);
    if (!mightyIsAlly && !avoidTakeAll) {
      return {
        card: yoromeki,
        analysis: null,
        strategy: 'snipe_mighty',
        reason: '敵のマイティ(♠A)をよろめき(♥Q)で確実に撃破。',
        ev: 3.0,
        locked: true,
      };
    }
  }

  // 1.5. On 17-20 high bids, unrevealed Deputy MUST play the called card when called (all seats 2nd..5th)!
  const mustCall17 = shouldDeputyRevealCalledCard17Plus(workCtx, workLegal);
  if (mustCall17) {
    return {
      card: mustCall17,
      analysis: null,
      strategy: 'high_bid_deputy_call_reveal',
      reason: `高宣言(${contract?.num})で呼ばれた指名札(${mustCall17.id})を確実に出す。`,
      ev: 2.5,
      locked: true,
    };
  }

  // 1.6. Deputy ♠A activating Napoleon's losing ♥Q (e.g., NT ♠-led where ♥Q is losing to ♠):
  // raises ♥Q to 10000 and turns it into Napoleon's guaranteed winning trick ("勝ち周")!
  const mightySaveNapShadow = evaluateDeputyMightyOnNapShadow(workCtx);
  if (mightySaveNapShadow.shouldActivateNow) {
    const mightyCard = workLegal.find(c => c.id === '♠A');
    if (mightyCard) {
      return {
        card: mightyCard,
        analysis: null,
        strategy: 'deputy_mighty_activate_nap_shadow',
        reason: mightySaveNapShadow.reason,
        ev: 2.5 + trick.filter(t => FACE.includes(t.card?.rank)).length,
        locked: true,
      };
    }
  }

  let analysis: any;
  try { analysis = analyzeTrickSituation(workCtx); } catch { return null; }
  if (!analysis) return null;

  // Replace shadowed references cleanly for 5th-seat / mid-trick checks below
  return decidePlayFromTrickAnalysisBody(workCtx, workLegal, contract, seat, trick, trickNo, hand, avoidTakeAll, mightySaveNapShadow, analysis);
}

function decidePlayFromTrickAnalysisBody(
  ctx: Partial<GameCtx>,
  legal: Card[],
  contract: Contract | null | undefined,
  seat: number,
  trick: TrickEntry[],
  trickNo: number,
  hand: Card[],
  avoidTakeAll: boolean,
  mightySaveNapShadow: ReturnType<typeof evaluateDeputyMightyOnNapShadow>,
  analysis: any,
) {

  // 2. Exact 5th-seat solver (no remaining players after us — outcome is 100% known!)
  if (trick.length === 4 && contract) {
    const rawWinner = getCurrentWinner(ctx);
    const ledSuit5 = trick[0]?.card?.suit;
    const hasLed5 = !!ledSuit5 && legal.some(c => c.suit === ledSuit5);
    const rawPowAssumeTwo = rawWinner ? cardPowerLocal(contract, trickNo, rawWinner.card, trick, true) : 0;
    const rawPowNoTwo = rawWinner ? cardPowerLocal(contract, trickNo, rawWinner.card, trick, false) : 0;
    const sameTwoBrokenByVoid =
      !!rawWinner &&
      rawWinner.card.rank === '2' &&
      rawWinner.card.suit === ledSuit5 &&
      trickNo > 0 &&
      rawPowAssumeTwo > rawPowNoTwo &&
      !hasLed5;
    const currentWinner = sameTwoBrokenByVoid
      ? trick.reduce((best, x) =>
          cardPowerLocal(contract, trickNo, x.card, trick, false) >
          cardPowerLocal(contract, trickNo, best.card, trick, false)
            ? x
            : best,
          trick[0],
        )
      : rawWinner;
    const allyWinning = currentWinner ? isKnownTeammate(seat, currentWinner.seat, contract, hand) : false;
    const winnerPower = currentWinner ? cardPowerLocal(contract, trickNo, currentWinner.card, trick, !sameTwoBrokenByVoid) : 0;
    const trickPoints = trick.filter(t => FACE.includes(t.card.rank)).length;

    if (allyWinning) {
      const mightyEscape = evaluateDeputyMightyEscapeOnAllyWin(ctx);
      if (mightyEscape.shouldOvertakeNow && trickNo >= 8) {
        const mightyCard = legal.find(c => c.id === '♠A');
        if (mightyCard) {
          return {
            card: mightyCard,
            analysis,
            strategy: 'mighty_escape_yoromeki',
            reason: mightyEscape.reason,
            ev: 2.2,
            locked: true,
          };
        }
      }
      if (mightyEscape.allowCandidate) {
        return null;
      }
      const feed = pickBestFeedToAlly(ctx, winnerPower);
      if (feed && legal.some(c => c.id === feed.id)) {
        return {
          card: feed,
          analysis,
          strategy: 'last_seat_feed_ally',
          reason: '5番手・味方確定勝ち：役札温存しつつ安全に得点札フィード/最弱処理。',
          ev: FACE.includes(feed.rank) ? 1.5 : 0.5,
          locked: true,
        };
      }
    } else {
      const hqInTrick5 = trick.some(t => t.card?.id === '♥Q');
      const winningPlays = legal.filter(c => {
        const testTrick = [...trick, { seat, card: c }];
        if (hqInTrick5 && c.id === '♠A') {
          if (!mightySaveNapShadow.allowCandidate) return false;
          const w = getWinnerLocal(contract, trickNo, testTrick, true);
          return !!w && (w.seat === seat || w.seat === contract.nap);
        }
        return cardPowerLocal(contract, trickNo, c, testTrick, true) > winnerPower;
      });
      const nonWinningPlays = legal.filter(c => !winningPlays.some(w => w.id === c.id));

      // All-take avoidance: if Napoleon already met bid with 0 ally points & trick has points, cut middle card among non-winners!
      if (avoidTakeAll && trickPoints > 0 && nonWinningPlays.length > 0) {
        const duck = chooseAllTakeMiddleCard(nonWinningPlays, contract, trickNo) || nonWinningPlays[0];
        return {
          card: duck,
          analysis,
          strategy: 'avoid_take_all',
          reason: '全部取り負け回避のためミドル札で確実に譲り、絵札とロー札を温存。',
          ev: 5.0,
          locked: true,
        };
      }

      // Note: 17-20 high-bid Deputy reveal & turn-loss safety is already handled uniformly
      // by `shouldDeputyRevealCalledCard17Plus` earlier in `decidePlayFromTrickAnalysis`.
      const onNapSide = seat === contract.nap || (!contract.solo && ((contract.revealedCall && seat === contract.deputy) || (!!contract.call && hand.some(h => h.id === contract.call!.id))));
      const onHighBid = onNapSide && contract.num >= 17;

      // Cost function for choosing the CHEAPEST winning card (preserve ♠A, ♥Q, 正J, 裏J, high trumps!)
      const winCost = (c: Card): number => {
        if (c.id === '♠A') return 1000;
        if (c.id === '♥Q') return 900;
        if (contract.suit !== 'NT' && c.rank === 'J' && c.suit === contract.suit) return 830;
        if (contract.suit !== 'NT' && c.rank === 'J' && sameColorSuitOf(contract.suit) === c.suit) return 800;
        if (c.rank === '2' && isSameTwoGuard(c, ctx)) return 420;
        if (contract.suit !== 'NT' && c.suit === contract.suit) {
          // Winning with a face trump is slightly cheaper than wasting high non-face? Prefer lowest trump, bonus if face (+1 pt)
          return 200 + RANKS.indexOf(c.rank) * 5 - (FACE.includes(c.rank) ? 4 : 0);
        }
        // Non-trump winner (e.g. following suit higher): prefer winning with face card (+1pt) at minimal power
        return 50 + RANKS.indexOf(c.rank) * 3 - (FACE.includes(c.rank) ? 8 : 0);
      };

      const cheapestWin = winningPlays.length > 0
        ? winningPlays.reduce((best, c) => (winCost(c) < winCost(best) ? c : best), winningPlays[0])
        : null;
      const nonRoleFaceWins = winningPlays.filter(
        c => !isRoleCardBase(c, contract) && FACE.includes(c.rank) && c.rank !== 'A' && !isSameTwoGuard(c, ctx) && winCost(c) < 320,
      );
      const bestNonRoleFaceWin = nonRoleFaceWins.length > 0
        ? nonRoleFaceWins.reduce((best, c) => (winCost(c) < winCost(best) ? c : best), nonRoleFaceWins[0])
        : null;

      // Determine whether ducking would force us to donate a face card to enemy
      const duckMustDonateFace = nonWinningPlays.length > 0 && nonWinningPlays.every(c => FACE.includes(c.rank));
      const cheapestWinCost = cheapestWin ? winCost(cheapestWin) : Infinity;

      // NT Mighty discipline on 5th seat:
      // 1) If planned losers are exhausted (RECLAIM_AND_RUNOUT) and ♠A is the winning play (♥Q safe on 5th seat),
      //    reclaim the lead NOW even on a 0-pt or 1-pt trick so we can sweep all remaining winners!
      // 2) If planned losers remain (CONCEDE_LOSERS) and trick is <= 2 pts (non-emergency), hold ♠A and duck a loser!
      const ntPlan = analyzeNTMightyPlan(ctx);
      if (ntPlan.isActive && cheapestWin?.id === '♠A') {
        if (ntPlan.shouldReclaimWithMighty) {
          return {
            card: cheapestWin,
            analysis,
            strategy: 'nt_mighty_reclaim_runout',
            reason: 'ノートラ・想定負け周消化完了：マイティ(♠A)で手番を取り返して残りを勝ち切る。',
            ev: trickPoints + 1 + ntPlan.cashableWinners.length,
            locked: true,
          };
        }
        if (ntPlan.shouldHoldMighty && trickPoints <= 2 && ntPlan.remainingTricks >= 3 && !duckMustDonateFace && !ntPlan.emergency && nonWinningPlays.length > 0) {
          const concedeDuck = (ntPlan.recommendedConcedeCard && nonWinningPlays.some(c => c.id === ntPlan.recommendedConcedeCard!.id))
            ? ntPlan.recommendedConcedeCard
            : (pickWeakestNonCovering({ ...ctx, legal: nonWinningPlays }, winnerPower) || nonWinningPlays[0]);
          return {
            card: concedeDuck,
            analysis,
            strategy: 'nt_mighty_concede_loser',
            reason: `ノートラ・マイティ温存：残り想定負け${ntPlan.plannedLoserCount}周を先に消化(${concedeDuck.id})。`,
            ev: 0.8,
            locked: true,
          };
        }
      }

      // Lock cheapest win on point tricks — except don't blindly burn a top role card (♠A/♥Q/正J/裏J)
      // on a mere 1-point trick early/mid-game when a safe non-face duck exists (unless 17-20 high bid or must-win critical!).
      const nonWinFaceOrRole5 = nonWinningPlays.length === 0 || nonWinningPlays.every(c => FACE.includes(c.rank) || isRoleCardBase(c, contract));
      const mustWinCritical5 =
        onNapSide &&
        !avoidTakeAll &&
        computeNearCriticalTrailingFaces({
          contract,
          seat,
          points: ctx.points,
          allianceKittyPoints: ctx.allianceKittyPoints,
          trickPts: trickPoints,
          seatsBehindCount: 0,
          nonWinMustDonateFace: nonWinFaceOrRole5,
          trickNo,
        }).mustWinCritical;

      const isExpensiveRoleOnSmallEarlyTrick =
        !onHighBid && !mustWinCritical5 && cheapestWinCost >= 800 && trickPoints === 1 && !duckMustDonateFace && trickNo < 6;

      if (
        bestNonRoleFaceWin &&
        (trickPoints >= 1 || duckMustDonateFace) &&
        !avoidTakeAll &&
        (bestNonRoleFaceWin.suit !== contract.suit || !onNapSide || contract.num >= 17)
      ) {
        return {
          card: bestNonRoleFaceWin,
          analysis,
          strategy: 'last_seat_face_win',
          reason: `5番手・敵勝ちの${trickPoints}点トリックを得点札(${bestNonRoleFaceWin.id})で回収(+1点上乗せ)。`,
          ev: trickPoints + 1,
          locked: true,
        };
      }

      if (cheapestWin && (trickPoints >= 1 || duckMustDonateFace || mustWinCritical5) && !isExpensiveRoleOnSmallEarlyTrick) {
        return {
          card: cheapestWin,
          analysis,
          strategy: 'last_seat_cheapest_win',
          reason: `5番手・敵勝ちの${trickPoints}点トリックを最小コスト札(${cheapestWin.id})で確保。`,
          ev: trickPoints + (FACE.includes(cheapestWin.rank) ? 1 : 0),
          locked: true,
        };
      }

      // On 0-point trick: if we can score a free +1pt by winning with a non-role face card (e.g. K/Q/J/10 of led suit), take it!
      // Exception: 5th-seat unrevealed Deputy when ledSuit === callCard.suit on a 0-pt trick ("4、5番手は全く絵札でなかったらスルーも")
      const skipCalledZeroPtFreePoint =
        !contract.solo &&
        !contract.revealedCall &&
        !!contract.call &&
        seat !== contract.nap &&
        ledSuit5 === contract.call.suit &&
        trickPoints === 0 &&
        !mustWinCritical5 &&
        nonWinningPlays.some(c => c.id !== contract.call!.id && !FACE.includes(c.rank) && !isRoleCardBase(c, contract));
      if (trickPoints === 0 && bestNonRoleFaceWin && bestNonRoleFaceWin.suit !== contract.suit && !avoidTakeAll && !(skipCalledZeroPtFreePoint && bestNonRoleFaceWin.id === contract.call?.id)) {
        return {
          card: bestNonRoleFaceWin,
          analysis,
          strategy: 'last_seat_free_point',
          reason: `5番手・0点トリックを非切札絵札(${bestNonRoleFaceWin.id})で安全に回収(+1点)。`,
          ev: 1.0,
          locked: true,
        };
      }
      if (trickPoints === 0 && cheapestWin && !isRoleCardBase(cheapestWin, contract) && FACE.includes(cheapestWin.rank) && !avoidTakeAll && !(skipCalledZeroPtFreePoint && cheapestWin.id === contract.call?.id)) {
        return {
          card: cheapestWin,
          analysis,
          strategy: 'last_seat_free_point',
          reason: `5番手・0点トリックを非役絵札(${cheapestWin.id})で安全に回収(+1点)。`,
          ev: 1.0,
          locked: true,
        };
      }
      // On zero-slack sweep contracts (18 w/ 2 kitty faces, 19 w/ 1, 20 all-out), NEVER cede a 0pt lead back to opponents
      // when we can win cleanly with a non-role (or cheap trump) card!
      const tierInfo5 = evaluateContractPlayTier({ contract, seat, hand, points: ctx.points, allianceKittyPoints: ctx.allianceKittyPoints, onNapSide });
      if (trickPoints === 0 && tierInfo5.isZeroSlackSweep && cheapestWin && !avoidTakeAll && cheapestWinCost < 400 && !(skipCalledZeroPtFreePoint && cheapestWin.id === contract.call?.id)) {
        return {
          card: cheapestWin,
          analysis,
          strategy: 'sweep_last_seat_keep_lead',
          reason: `全勝・高目標戦のため5番手0点トリックも手番保持(${cheapestWin.id})で主導権を握る。`,
          ev: 0.9,
          locked: true,
        };
      }

      // Otherwise cannot win (or 0-pt trick where winning wastes a role card): NEVER donate a face card when non-face is legal
      if (nonWinningPlays.length > 0) {
        const safeDuck = pickWeakestNonCovering({ ...ctx, legal: nonWinningPlays }, winnerPower) || nonWinningPlays[0];
        return {
          card: safeDuck,
          analysis,
          strategy: 'last_seat_safe_duck',
          reason: '5番手・点札献上と役札浪費を避けて最弱非絵札で流す。',
          ev: 0,
          locked: true,
        };
      }
    }
  }

  // 2.5 Earlier seats in NT: once all planned losers are exhausted and ♥Q is confirmed safe,
  // immediately reclaim the lead with ♠A to run out the remaining cashable top winners (never overtaking a winning ally!).
  if (trick.length >= 1 && trick.length < 4 && contract?.suit === 'NT') {
    const curWinNTReclaim = getCurrentWinner(ctx);
    const allyWinningNTReclaim = curWinNTReclaim ? isKnownTeammate(seat, curWinNTReclaim.seat, contract, hand) : false;
    const ntPlan = analyzeNTMightyPlan(ctx);
    if (!allyWinningNTReclaim && ntPlan.isActive && ntPlan.shouldReclaimWithMighty && ntPlan.hqSafe) {
      const mighty = legal.find(c => c.id === '♠A');
      if (mighty) {
        return {
          card: mighty,
          analysis,
          strategy: 'nt_mighty_reclaim_runout',
          reason: 'ノートラ・想定負け周消化完了＆よろめき安全確認済み：マイティ(♠A)で手番を取り返して残りを勝ち切る。',
          ev: 2.0 + ntPlan.cashableWinners.length,
          locked: true,
        };
      }
    }
  }

  // 2.6 Earlier seats (2nd..4th): Napoleon/Deputy intervention on instant or near-critical defeat tricks!
  // Includes "わずかに負けうるパターン" where trailing seats behind could drop faces to push Alliance over 20 - bid.
  if (trick.length >= 1 && trick.length < 4 && contract && !avoidTakeAll) {
    const onNapSidePre =
      seat === contract.nap ||
      (!contract.solo && (
        (contract.revealedCall && seat === contract.deputy) ||
        (contract.deputy >= 0 && seat === contract.deputy) ||
        (!!contract.call && hand.some(h => h.id === contract.call!.id))
      ));
    if (onNapSidePre) {
      const curWinPre = getCurrentWinner(ctx);
      const allyWinningPre = curWinPre ? isKnownTeammate(seat, curWinPre.seat, contract, hand) : false;
      if (!allyWinningPre && curWinPre) {
        const ledSuitPre = trick[0].card.suit;
        const hasLedPre = legal.some(c => c.suit === ledSuitPre);
        const winPowPre = cardPowerLocal(contract, trickNo, curWinPre.card, trick, hasLedPre);
        const hqInTrickPre = trick.some(t => t.card?.id === '♥Q');
        const winningPre = legal.filter(c => {
          if (hqInTrickPre && c.id === '♠A' && !mightySaveNapShadow.allowCandidate && legal.length > 1) return false;
          const tt = [...trick, { seat, card: c }];
          if (hqInTrickPre && c.id === '♠A' && mightySaveNapShadow.allowCandidate) {
            const w = getWinnerLocal(contract, trickNo, tt, c.suit === ledSuitPre);
            return !!w && (w.seat === seat || w.seat === contract.nap);
          }
          return cardPowerLocal(contract, trickNo, c, tt, c.suit === ledSuitPre) > winPowPre;
        });
        if (winningPre.length > 0) {
          const nonWinPre = legal.filter(c => !winningPre.some(w => w.id === c.id));
          const nonWinIsFacePre = nonWinPre.length === 0 || nonWinPre.every(c => FACE.includes(c.rank) || isRoleCardBase(c, contract));
          const trickPtsPre = trick.filter(t => FACE.includes(t.card?.rank)).length;
          const seatsBehindPre: number[] = [];
          for (let k = trick.length + 1; k < 5; k++) seatsBehindPre.push((trick[0].seat + k) % 5);
          const nearCritPre = computeNearCriticalTrailingFaces({
            contract,
            seat,
            points: ctx.points,
            allianceKittyPoints: ctx.allianceKittyPoints,
            trickPts: trickPtsPre,
            seatsBehindCount: seatsBehindPre.length,
            nonWinMustDonateFace: nonWinIsFacePre,
            trickNo,
          });
          if (nearCritPre.mustWinCritical) {
            const seenPre = new Set<string>();
            for (const pc of (ctx.playedCards || []) as Card[]) if (pc?.id) seenPre.add(pc.id);
            for (const dc of visibleDiscardedKitty(ctx)) if (dc?.id) seenPre.add(dc.id);
            const hqSafePre = !hqInTrickPre && (seenPre.has('♥Q') || hand.some(h => h.id === '♥Q'));
            const winPowOf = (c: Card) => cardPowerLocal(contract, trickNo, c, [...trick, { seat, card: c }], true);
            const winCostPre = (c: Card): number => {
              if (c.id === '♠A') return (hqSafePre || mightySaveNapShadow.allowCandidate) ? 860 : 1000;
              if (c.id === '♥Q') return seenPre.has('♠A') ? 220 : 920;
              if (contract.suit !== 'NT' && c.rank === 'J' && c.suit === contract.suit) return 830;
              if (contract.suit !== 'NT' && c.rank === 'J' && sameColorSuitOf(contract.suit) === c.suit) return 800;
              if (c.rank === '2') return 420;
              if (contract.suit !== 'NT' && c.suit === contract.suit) return 200 + RANKS.indexOf(c.rank) * 5 - (FACE.includes(c.rank) ? 4 : 0);
              return 50 + RANKS.indexOf(c.rank) * 3 - (FACE.includes(c.rank) ? 8 : 0);
            };
            const cheapestPre = winningPre.slice().sort((a, b) => winCostPre(a) - winCostPre(b))[0];
            const enemiesBehindPre = seatsBehindPre.filter(s => !isKnownTeammate(seat, s, contract, hand)).length;
            let chosenCrit = cheapestPre;
            if (enemiesBehindPre > 0) {
              const cheapPow = winPowOf(cheapestPre);
              const isTrumpSuitPre = contract.suit !== 'NT';
              const trumpPre = isTrumpSuitPre ? contract.suit : null;
              const sameColPre = trumpPre ? sameColorSuitOf(trumpPre) : null;
              const trumpJAccounted = isTrumpSuitPre && (hand.some(h => h.rank === 'J' && h.suit === trumpPre) || seenPre.has(`${trumpPre}J`));
              const sameJAccounted = isTrumpSuitPre && !!sameColPre && (hand.some(h => h.rank === 'J' && h.suit === sameColPre) || seenPre.has(`${sameColPre}J`));
              let unseenTrumpsPre = 0;
              if (trumpPre) {
                for (const r of RANKS) {
                  const id = `${trumpPre}${r}`;
                  if (!seenPre.has(id) && !hand.some(h => h.id === id)) unseenTrumpsPre++;
                }
                if (!sameJAccounted) unseenTrumpsPre++;
              }
              const allTrumpsAccountedPre = !isTrumpSuitPre || unseenTrumpsPre === 0 || seatsBehindPre.every(s => !!ctx.voids?.[s]?.[trumpPre!]);
              const trickAllSamePre = trick.every(t => t.card?.suit === ledSuitPre);
              const isMasterPre = (c: Card): boolean => {
                if (c.rank === '2') return false;
                const ri = RANKS.indexOf(c.rank);
                for (let r = ri + 1; r < RANKS.length; r++) {
                  const id = `${c.suit}${RANKS[r]}`;
                  if (!seenPre.has(id) && !hand.some(h => h.id === id)) return false;
                }
                return true;
              };
              const isSafeFromTwoPre = (c: Card): boolean => {
                if (c.id === '♠A' || isRoleCardBase(c, contract) || c.rank === '2') return true;
                return trickNo === 0 || !trickAllSamePre || c.suit !== ledSuitPre || seenPre.has(`${c.suit}2`) || hand.some(h => h.id === `${c.suit}2`);
              };
              const isGuaranteedPre = (c: Card): boolean => {
                if (c.id === '♥Q') return hqInTrickPre ? false : (seenPre.has('♠A') || hand.some(h => h.id === '♠A') || trick.some(t => t.card?.id === '♠A'));
                if (c.id === '♠A') return hqSafePre || !!mightySaveNapShadow.allowCandidate;
                if (trumpPre && c.rank === 'J' && c.suit === trumpPre) return true;
                if (sameColPre && c.rank === 'J' && c.suit === sameColPre) return trumpJAccounted;
                if (trumpPre && c.suit === trumpPre) {
                  return trumpJAccounted && sameJAccounted && isMasterPre(c) && isSafeFromTwoPre(c);
                }
                return c.suit === ledSuitPre && allTrumpsAccountedPre && isMasterPre(c) && isSafeFromTwoPre(c);
              };
              if (!isGuaranteedPre(cheapestPre)) {
                const guaranteedList = winningPre
                  .filter(c => isGuaranteedPre(c))
                  .sort((a, b) => winCostPre(a) - winCostPre(b) || winPowOf(a) - winPowOf(b));
                if (guaranteedList.length > 0) {
                  chosenCrit = guaranteedList[0];
                } else {
                  const fallbackSolid = winningPre
                    .filter(c => (sameColPre && c.rank === 'J' && c.suit === sameColPre) || (c.id === '♠A' && cheapPow < 5000 && (!hqInTrickPre || mightySaveNapShadow.allowCandidate)))
                    .sort((a, b) => winCostPre(a) - winCostPre(b));
                  if (fallbackSolid.length > 0) chosenCrit = fallbackSolid[0];
                }
              }
            }
            return {
              card: chosenCrit,
              analysis,
              strategy: nearCritPre.strictCritical ? 'critical_defeat_stop' : 'near_critical_defeat_stop',
              reason: `敗戦直結/微差負け防止のため確実に勝てるカード(${chosenCrit.id})で止める。`,
              ev: trickPtsPre + 1.5,
              locked: true,
            };
          }
        }
      }
    }
  }

  // 3. Earlier seats: hard override when ally winning is mathematically locked OR safe high-EV Alliance feed (including live Same-2)
  const isNapSideTA = !!contract && (
    seat === contract.nap ||
    (!contract.solo && (
      (contract.revealedCall && seat === contract.deputy) ||
      (!!contract.call && hand.some(h => h.id === contract.call!.id))
    ))
  );
  if (analysis.allyWinning && analysis.locked) {
    const mightyEscape = evaluateDeputyMightyEscapeOnAllyWin(ctx);
    if (mightyEscape.shouldOvertakeNow && trickNo >= 8) {
      const mightyCard = legal.find(c => c.id === '♠A');
      if (mightyCard) {
        return {
          card: mightyCard,
          analysis,
          strategy: 'mighty_escape_yoromeki',
          reason: mightyEscape.reason,
          ev: 2.2,
          locked: true,
        };
      }
    }
    if (mightyEscape.allowCandidate) {
      return null;
    }
    const feed = pickBestFeedToAlly(ctx, analysis.currentWinner?.power ?? 0);
    const card: Card | null = feed || analysis.recommendation?.card || null;
    if (card && legal.some(c => c.id === card.id)) {
      return {
        card,
        analysis,
        strategy: analysis.recommendation?.strategy || 'locked_ally_feed',
        reason: analysis.recommendation?.reason || '味方確定勝ちのため安全処理。',
        ev: analysis.recommendation?.ev ?? 0.8,
        locked: true,
      };
    }
  } else if (
    analysis.allyWinning &&
    (!isNapSideTA || (!!contract && seat !== contract.nap && analysis.currentWinner?.seat === contract.nap)) &&
    analysis.recommendation?.strategy === 'feed_ally' &&
    analysis.recommendation?.card &&
    legal.some(c => c.id === analysis.recommendation.card.id)
  ) {
    return {
      card: analysis.recommendation.card,
      analysis,
      strategy: 'feed_ally',
      reason: analysis.recommendation.reason || '味方優勢のため得点札を安全にフィード。',
      ev: analysis.recommendation.ev ?? 1.0,
      locked: false,
    };
  }

  return null;
}

/**
 * Unified Secret Deputy Called-Card Reveal Rule:
 *  - When ledSuit === callCard.suit on Round 1:
 *    - 2nd / 3rd seat after leader (`trick.length === 1 || trick.length === 2`): UNCONDITIONALLY reveal any role/face callCard across ALL contracts (13..20) (and any callCard on 17-20), unless throwing a losing face onto an already-higher enemy card or suiciding ♠A into ♥Q / killing teammate ♠A.
 *    - 4th / 5th seat (`trick.length >= 3`): when `trickPts === 0` (no face cards in trick), non-critical, and a safe non-face spot exists -> return null (allow ducking/passing!).
 *  - On 17-20 high bids: also handles Round 2+ safe reveals & off-suit high-bid reveals.
 */
/**
 * Determines accurately whether `suit` has been LED in a PRIOR completed trick (tricks 0..trickNo-1).
 * Excludes the current trick's cards (which live games append to `playedCards` immediately on play),
 * excludes `discardedKitty`, and ignores off-suit void sloughs when prior full-trick leads are available.
 */
export function hasSuitBeenLedPrior(ctx: Partial<GameCtx>, suit: Suit | null | undefined): boolean {
  if (!suit) return false;
  const trickNo = ctx?.trickNo ?? 0;
  if (trickNo <= 0) return false;

  const priorLed = ctx?.priorLedSuits;
  if (priorLed instanceof Set) return priorLed.has(suit);
  if (Array.isArray(priorLed)) return priorLed.includes(suit);

  const roundTricks = ctx?.roundTricks;
  if (Array.isArray(roundTricks) && (roundTricks.length >= trickNo || roundTricks.some(rt => !!rt?.leadSuit))) {
    return roundTricks.some(rt => rt?.leadSuit === suit);
  }

  const trick = ctx?.trick || [];
  const trickIdSet = new Set(trick.map(t => t.card?.id).filter(Boolean));
  const discardIdSet = new Set(visibleDiscardedKitty(ctx).map(c => c.id));

  if (Array.isArray(ctx?.playedCards)) {
    const priorCards = (ctx.playedCards as Card[]).filter(
      pc => !!pc?.id && !trickIdSet.has(pc.id) && !discardIdSet.has(pc.id),
    );
    if (priorCards.length >= 5 * trickNo) {
      for (let t = 0; t < trickNo; t++) {
        if (priorCards[t * 5]?.suit === suit) return true;
      }
      return false;
    }
    return priorCards.some(pc => pc?.suit === suit);
  }

  const extraSeen = (ctx as { seenIds?: Set<string> })?.seenIds;
  if (!extraSeen || extraSeen.size === 0) return false;
  for (const id of extraSeen) {
    if (id[0] === suit && !trickIdSet.has(id) && !discardIdSet.has(id)) return true;
  }
  return false;
}

export function getPriorLedSuitsSet(ctx: Partial<GameCtx>): Set<Suit> {
  const out = new Set<Suit>();
  const trickNo = ctx?.trickNo ?? 0;
  if (trickNo <= 0) return out;
  if (ctx?.priorLedSuits instanceof Set) {
    for (const s of ctx.priorLedSuits) out.add(s);
    return out;
  }
  if (Array.isArray(ctx?.priorLedSuits)) {
    for (const s of ctx.priorLedSuits) out.add(s);
    return out;
  }
  const roundTricks = ctx?.roundTricks;
  if (Array.isArray(roundTricks) && (roundTricks.length >= trickNo || roundTricks.some(rt => !!rt?.leadSuit))) {
    for (const rt of roundTricks) if (rt?.leadSuit) out.add(rt.leadSuit);
    return out;
  }
  for (const s of SUITS) {
    if (hasSuitBeenLedPrior(ctx, s)) out.add(s);
  }
  return out;
}

export function shouldDeputyRevealCalledCard17Plus(ctx: Partial<GameCtx>, legal: Card[]): Card | null {
  const contract = ctx?.contract;
  const trick = ctx?.trick || [];
  if (!contract || contract.solo || contract.revealedCall || !contract.call) return null;
  if (!trick.length || !legal || !legal.length) return null;
  const seat = ctx?.seat ?? 0;
  if (seat === contract.nap) return null;
  const hand = Array.isArray(ctx?.hand) && ctx.hand.length > 0 ? ctx.hand : legal;
  const callCard = legal.find(c => c.id === contract.call!.id);
  if (!callCard) return null;
  if (legal.length === 1) return callCard;
  if (shouldSuppressDeputyRevealForStrictGuards(ctx, legal, callCard)) return null;
  const ledSuit = trick[0]?.card?.suit;
  const hqInTrick = trick.some(t => t.card?.id === '♥Q');
  if (callCard.id === '♠A' && hqInTrick) {
    const mightySaveRev = evaluateDeputyMightyOnNapShadow({ ...ctx, legal });
    return mightySaveRev.shouldActivateNow ? callCard : null;
  }
  const highBid = contract.num >= 17;
  // On <17 bids, only the Round-1 2nd/3rd-seat called-suit role/face reveal mandate overrides normal stealth.
  if (!highBid && (ledSuit !== callCard.suit || trick.length > 2 || (!FACE.includes(callCard.rank) && !isRoleCardBase(callCard, contract)))) {
    return null;
  }
  if (isNapAllTakeRisk(ctx)) return null;

  const mightyInTrick = trick.find(t => t.card?.id === '♠A');
  if (callCard.id === '♥Q' && mightyInTrick && isKnownTeammate(seat, mightyInTrick.seat, contract, hand)) {
    return null;
  }

  const trickNo = ctx?.trickNo ?? 0;
  const curWin = getCurrentWinner(ctx);
  if (!curWin) return null;
  const trickPts = trick.filter(t => FACE.includes(t.card?.rank)).length;
  const isLast = trick.length === 4;
  const napLed = trick[0]?.seat === contract.nap;

  const actedSeats = new Set<number>([seat]);
  for (const te of trick) actedSeats.add(te.seat);
  const enemiesBehind: number[] = [];
  for (let k = trick.length + 1; k < 5; k++) {
    const s = (trick[0].seat + k) % 5;
    if (!actedSeats.has(s) && s !== contract.nap) enemiesBehind.push(s);
  }
  const noEnemyBehind = isLast || enemiesBehind.length === 0;

  const seenIds = new Set<string>();
  const extraSeen = (ctx as { seenIds?: Set<string> }).seenIds;
  if (extraSeen) for (const id of extraSeen) seenIds.add(id);
  for (const pc of (ctx?.playedCards || []) as Card[]) if (pc?.id) seenIds.add(pc.id);
  for (const dc of visibleDiscardedKitty(ctx)) if (dc?.id) seenIds.add(dc.id);
  for (const te of trick) if (te?.card?.id) seenIds.add(te.card.id);

  // Open-kitty face cards NOT discarded and NOT seen/in-hand belong to Napoleon (safe from enemiesBehind).
  const openKittyNapCards = new Set<string>();
  for (const oc of (ctx?.openKitty || []) as Card[]) {
    if (oc?.id && FACE.includes(oc.rank) && !seenIds.has(oc.id) && !hand.some(h => h.id === oc.id)) {
      openKittyNapCards.add(oc.id);
    }
  }

  const isNT = contract.suit === 'NT';
  const trumpSuit = isNT ? null : (contract.suit as Suit);
  const sameColor = trumpSuit ? sameColorSuitOf(trumpSuit) : null;
  const trickAllSame = trick.every(t => t.card?.suit === ledSuit);
  const callerHasLedSuit = legal.some(c => c.suit === ledSuit);

  const winPow = cardPowerLocal(contract, trickNo, curWin.card, trick, callerHasLedSuit);
  const testTrick = [...trick, { seat, card: callCard }];
  const callSameTwoEligible =
    callCard.rank === '2' &&
    callCard.suit === ledSuit &&
    trickNo >= 1 &&
    trickAllSame &&
    noEnemyBehind &&
    !ctx?.voids?.[contract.nap]?.[ledSuit];
  const callPow = cardPowerLocal(contract, trickNo, callCard, testTrick, callSameTwoEligible || testTrick.length >= 5);
  const canBeat = callPow > winPow;
  const allyWinning = isKnownTeammate(seat, curWin.seat, contract, hand);

  // If Napoleon is leading a likely Same-2 '2', an 'A', or a role card and still holds the trick, Deputy keeps the called card hidden.
  const napStrongLeadHold = isNapStrongLeadHold({
    contract,
    trick,
    trickNo,
    allyWinning,
    curWinSeat: curWin.seat,
    seatsBehind: enemiesBehind,
    voids: ctx?.voids,
    seenIds,
    playedCards: ctx?.playedCards,
    discardedKitty: visibleDiscardedKitty(ctx),
    hand,
  });
  if (napStrongLeadHold && legal.some(c => c.id !== callCard.id)) {
    return null;
  }

  let unseenTrumps = 0;
  let unseenHigherTrumps = 0;
  if (trumpSuit) {
    for (const r of RANKS) {
      const tid = `${trumpSuit}${r}`;
      if (!seenIds.has(tid) && !hand.some(h => h.id === tid) && !openKittyNapCards.has(tid)) {
        unseenTrumps++;
        if (r === 'J') {
          if (callPow < 8000) unseenHigherTrumps++;
        } else if (5000 + RANKS.indexOf(r) > callPow) {
          unseenHigherTrumps++;
        }
      }
    }
    if (sameColor) {
      const ujId = `${sameColor}J`;
      if (!seenIds.has(ujId) && !hand.some(h => h.id === ujId) && !openKittyNapCards.has(ujId)) {
        unseenTrumps++;
        if (callPow < 7000) unseenHigherTrumps++;
      }
    }
  }

  const enemyVoidLedBehind =
    !isNT &&
    !!ledSuit &&
    ledSuit !== trumpSuit &&
    unseenTrumps > 0 &&
    enemiesBehind.some(s => !!ctx?.voids?.[s]?.[ledSuit]);
  const enemyCanFollowLed = enemiesBehind.some(s => !ctx?.voids?.[s]?.[ledSuit]);

  // Does an enemy behind potentially hold a higher card in callCard's suit?
  // NOTE: ♥Q without ♠A in trick has regular Queen power and CAN be beaten by unseen ♥K/♥A behind!
  const callSuitTwoId = `${callCard.suit}2`;
  const callSameTwoSafe =
    callCard.rank === '2' &&
    callCard.suit === ledSuit &&
    trickNo >= 1 &&
    trickAllSame &&
    !enemyVoidLedBehind &&
    (noEnemyBehind || (trickPts >= 1 && enemiesBehind.length === 1));

  let hasHigherEnemyUnseenInSuit = false;
  const exemptFromHigherSuit =
    callCard.id === '♠A' ||
    (callCard.id === '♥Q' && hqInTrick) ||
    callPow >= 7000 ||
    callCard.rank === 'A' ||
    callSameTwoSafe;
  if (!noEnemyBehind && !exemptFromHigherSuit) {
    const rIdx = RANKS.indexOf(callCard.rank);
    for (let r = rIdx + 1; r < RANKS.length; r++) {
      const hid = `${callCard.suit}${RANKS[r]}`;
      if (!hand.some(h => h.id === hid) && !seenIds.has(hid) && !openKittyNapCards.has(hid)) {
        hasHigherEnemyUnseenInSuit = true;
        break;
      }
    }
  }

  const enemySameTwoRiskBehind =
    !noEnemyBehind &&
    callCard.rank !== '2' &&
    callPow < 7000 &&
    callCard.id !== '♠A' &&
    callCard.suit === ledSuit &&
    trickNo >= 1 &&
    trickAllSame &&
    !seenIds.has(callSuitTwoId) &&
    !hand.some(h => h.id === callSuitTwoId) &&
    !openKittyNapCards.has(callSuitTwoId) &&
    enemyCanFollowLed;

  const isFirstRoundOfCallSuit = ledSuit === callCard.suit && !hasSuitBeenLedPrior(ctx, callCard.suit);

  const yoromekiBehindRisk =
    !noEnemyBehind &&
    callCard.id === '♠A' &&
    !seenIds.has('♥Q') &&
    !hand.some(h => h.id === '♥Q') &&
    !openKittyNapCards.has('♥Q');

  const otherNonWinIsFaceRev = legal.filter(c => c.id !== callCard.id).every(c => FACE.includes(c.rank) || isRoleCardBase(c, contract));
  const mustWinCriticalRev =
    !allyWinning &&
    computeNearCriticalTrailingFaces({
      contract,
      seat,
      points: ctx?.points,
      allianceKittyPoints: ctx?.allianceKittyPoints,
      trickPts,
      seatsBehindCount: Math.max(0, 4 - trick.length),
      nonWinMustDonateFace: otherNonWinIsFaceRev,
      trickNo,
    }).mustWinCritical;

  if (ledSuit === callCard.suit) {
    const hasSafeNonFaceSpot = legal.some(c => c.id !== callCard.id && !FACE.includes(c.rank) && !isRoleCardBase(c, contract));
    // 4th/5th seat: if NO face cards in trick (trickPts === 0) and non-critical, allow ducking ("スルーも")
    if (trick.length >= 3 && trickPts === 0 && !mustWinCriticalRev && hasSafeNonFaceSpot) {
      return null;
    }
    if (isFirstRoundOfCallSuit && (highBid || (trick.length <= 2 && (FACE.includes(callCard.rank) || isRoleCardBase(callCard, contract))))) {
      // Unconditionally come out with the called card on 1st round of its suit (all contracts 2nd/3rd seat; 17+ 4th/5th seat when trickPts >= 1),
      // except do not throw a losing face callCard onto an already-higher enemy card when a spot card exists.
      if (!canBeat && !allyWinning && FACE.includes(callCard.rank) && legal.some(c => c.id !== callCard.id && !FACE.includes(c.rank))) {
        return null;
      }
      return callCard;
    }
    if (!highBid) return null;
    if (canBeat) {
      if (mustWinCriticalRev && !allyWinning) return callCard;
      if (noEnemyBehind) return callCard;
      // Risk 1: Known void enemy behind with trumps unseen can ruff and steal the turn
      if (enemyVoidLedBehind && callPow < 7000) return null;
      // Risk 2: Higher card in call suit is unseen with enemies behind (e.g. ♦K with unseen ♦A, ♥Q with unseen ♥K/A, '2' on trick 0)
      if (hasHigherEnemyUnseenInSuit) return null;
      // Risk 3: On a 0-pt opponent probe lead, do not walk Ace/♠A into unseen Same-2 or ♥Q behind
      if (!napLed && trickPts === 0 && (yoromekiBehindRisk || enemySameTwoRiskBehind)) return null;
      return callCard;
    }

    // !canBeat: Never dump the called card onto an enemy-won trick or onto Napoleon's unlocked lead!
    if (!allyWinning || curWin.seat !== contract.nap) return null;
    const winIsRole = winPow >= 7000;
    let curWinHigherUnseen = false;
    if (!winIsRole && !noEnemyBehind && curWin.card.rank !== 'A') {
      const wIdx = RANKS.indexOf(curWin.card.rank);
      for (let r = wIdx + 1; r < RANKS.length; r++) {
        const hid = `${curWin.card.suit}${RANKS[r]}`;
        if (!hand.some(h => h.id === hid) && !seenIds.has(hid) && !openKittyNapCards.has(hid)) {
          curWinHigherUnseen = true;
          break;
        }
      }
    }
    const curWinSameTwoVuln =
      !winIsRole &&
      !noEnemyBehind &&
      trickNo >= 1 &&
      trickAllSame &&
      !seenIds.has(`${ledSuit}2`) &&
      !hand.some(h => h.id === `${ledSuit}2`) &&
      !openKittyNapCards.has(`${ledSuit}2`) &&
      enemyCanFollowLed;
    const curWinLocked =
      noEnemyBehind ||
      winIsRole ||
      (!curWinHigherUnseen && !enemyVoidLedBehind && !curWinSameTwoVuln);
    if (curWinLocked && (noEnemyBehind || !FACE.includes(callCard.rank) || winIsRole)) {
      return callCard;
    }
    return null;
  }

  if (!highBid) return null;
  // Off-suit reveal (void in ledSuit, taking/cutting with called trump / ♠A / ♥Q)
  if (!allyWinning && canBeat && (mustWinCriticalRev || trickPts >= 1 || noEnemyBehind)) {
    if (mustWinCriticalRev) return callCard;
    if (!noEnemyBehind && enemyVoidLedBehind && callPow < 7000 && unseenHigherTrumps > 0) return null;
    if (!noEnemyBehind && trickPts === 0 && !napLed && yoromekiBehindRisk) return null;
    return callCard;
  }
  return null;
}

/**
 * Lossless + tactical pruning of legal plays for MCTS root & rollout branching efficiency.
 * - Keeps '2' legal on trick 0 (Same-2 power simply doesn't activate on trick 0).
 * - Avoids sacrificing ♠A directly onto an already-played ♥Q in the same trick when avoidable.
 * - Avoids killing a known teammate's winning ♠A with ♥Q when avoidable.
 * - Avoids donating face/role cards to an enemy winner when NO legal card can win the trick.
 * - Merges strictly equivalent contiguous low non-face, non-'2' cards in the same suit
 *   whenever NO unseen card rank lies between them.
 */
export function getPrunedLegalForMCTS(ctx: Partial<GameCtx>): Card[] {
  const hand = Array.isArray(ctx?.hand) ? ctx.hand : [];
  const trick = Array.isArray(ctx?.trick) ? ctx.trick : [];
  const trickNo = ctx?.trickNo ?? 0;
  let legal = Array.isArray(ctx?.legal) && ctx.legal.length > 0
    ? [...ctx.legal]
    : legalCardsFor(hand, trick, trickNo);

  if (legal.length <= 1) return legal;

  if (trick.length === 0) {
    legal = applyStrictLeadGuards(ctx, legal);
    if (legal.length <= 1) return legal;
  } else {
    const mustCall17 = shouldDeputyRevealCalledCard17Plus(ctx, legal);
    if (mustCall17) return [mustCall17];
    legal = applyStrictFollowGuards(ctx, legal);
    if (legal.length <= 1) return legal;
  }

  // Avoid suiciding ♠A into ♥Q already present in the trick unless rescuing Napoleon's losing ♥Q or forced
  const hqInTrickPrune = trick.some(t => t.card?.id === '♥Q');
  const mightySavePrune = (hqInTrickPrune && legal.some(c => c.id === '♠A'))
    ? evaluateDeputyMightyOnNapShadow({ ...ctx, legal })
    : NO_DEPUTY_MIGHTY_NAP_SHADOW;
  if (hqInTrickPrune && legal.some(c => c.id === '♠A') && legal.length > 1 && !mightySavePrune.allowCandidate) {
    const withoutMighty = legal.filter(c => c.id !== '♠A');
    if (withoutMighty.length > 0) legal = withoutMighty;
  }

  // Avoid killing a known teammate's ♠A with ♥Q unless forced
  const mightyInTrick = trick.find(t => t.card?.id === '♠A');
  if (mightyInTrick && ctx?.contract && legal.some(c => c.id === '♥Q') && legal.length > 1) {
    if (isKnownTeammate(ctx.seat ?? 0, mightyInTrick.seat, ctx.contract, hand)) {
      const withoutQ = legal.filter(c => c.id !== '♥Q');
      if (withoutQ.length > 0) legal = withoutQ;
    }
  }

  // Mid-trick anti-donation & anti-role-overtake pruning (lossless tactical dominance):
  const seatForPrune = ctx?.seat ?? 0;
  const onNapSideForPrune = !!ctx?.contract && (
    seatForPrune === ctx.contract.nap ||
    (!ctx.contract.solo && ((ctx.contract.revealedCall && seatForPrune === ctx.contract.deputy) || (!!ctx.contract.call && hand.some(h => h.id === ctx.contract!.call!.id))))
  );
  const highBidNapSide = !!ctx?.contract && ctx.contract.num >= 17 && onNapSideForPrune;

  if (trick.length > 0 && ctx?.contract && legal.length > 1) {
    const ledSuitPrune = trick[0].card.suit;
    const hasLedForPrune = legal.some(c => c.suit === ledSuitPrune);
    const rawCurWin = getCurrentWinner(ctx);
    const curWin = (rawCurWin && !hasLedForPrune && rawCurWin.card.rank === '2' && rawCurWin.card.suit === ledSuitPrune && trickNo > 0)
      ? trick.reduce((best, x) =>
          cardPowerLocal(ctx.contract, trickNo, x.card, trick, false) >
          cardPowerLocal(ctx.contract, trickNo, best.card, trick, false)
            ? x
            : best,
          trick[0],
        )
      : rawCurWin;
    const avoidTakeAll = isNapAllTakeRisk(ctx);
    if (curWin) {
      const winPow = cardPowerLocal(ctx.contract, trickNo, curWin.card, trick, hasLedForPrune);
      const allyWin = isKnownTeammate(seatForPrune, curWin.seat, ctx.contract, hand);
      const confirmedEnemyWin =
        curWin.seat === ctx.contract.nap ||
        (!ctx.contract.solo && !!ctx.contract.revealedCall && curWin.seat === ctx.contract.deputy);
      // When Deputy is unrevealed and an Alliance player might actually be winning (e.g. Nap already lost, strong card, or 4th/5th seat),
      // keep non-Ace losing face cards (10/J/Q) in legal so MCTS can search early Alliance contests & smears pre-reveal!
      const stripLosingFacesForUnverified =
        !allyWin &&
        !confirmedEnemyWin &&
        ctx.contract.revealedCall === false &&
        !trick.some(t => t.seat === ctx.contract!.nap) &&
        winPow < 5000 &&
        ((trick.length < 2 && winPow < 3008) || (trick.length >= 2 && winPow < 3005));

      if (!allyWin && !avoidTakeAll && (confirmedEnemyWin || stripLosingFacesForUnverified)) {
        const winners: Card[] = [];
        const losers: Card[] = [];
        for (const c of legal) {
          const testTrick = [...trick, { seat: seatForPrune, card: c }];
          const effWinPow = cardPowerLocal(ctx.contract, trickNo, curWin.card, testTrick, true);
          const myPow = cardPowerLocal(ctx.contract, trickNo, c, testTrick, true);
          if (myPow > effWinPow) {
            winners.push(c);
          } else {
            losers.push(c);
          }
        }
        // Against a confirmed enemy winner, NEVER keep losing face or role cards if a safe non-face non-role loser exists.
        // Against an unverified player in early/mid tricks, keep non-role 10/J/Q so MCTS can explore active Alliance feeds!
        const keepUnverifiedCheapFace = (c: Card): boolean =>
          !confirmedEnemyWin &&
          trickNo <= 5 &&
          !onNapSideForPrune &&
          ['10', 'J', 'Q'].includes(c.rank) &&
          !isRoleCardBase(c, ctx.contract) &&
          c.suit !== ctx.contract!.suit;
        const safeLosers = losers.filter(
          c => (!FACE.includes(c.rank) && !isRoleCardBase(c, ctx.contract)) || keepUnverifiedCheapFace(c),
        );
        if (safeLosers.length > 0 && safeLosers.length < losers.length) {
          // Prefer non-2 safe losers if available so we don't needlessly discard a Same-2 guard
          const nonTwoSafe = safeLosers.filter(c => !isSameTwoGuard(c, ctx));
          const keptLosers = nonTwoSafe.length > 0 ? nonTwoSafe : safeLosers;
          const combined = [...winners, ...keptLosers];
          if (combined.length > 0) legal = combined;
        }
      } else if (allyWin && !avoidTakeAll) {
        // When a known teammate is winning, NEVER dump a non-winning precious role card (e.g. ♠J/♣J/♥Q onto Nap's ♠A!),
        // and don't overtake them on 4th/5th seat or 0-pt tricks when non-role cards exist.
        const nonRoleCards = legal.filter(c => !isRoleCardBase(c, ctx.contract));
        if (nonRoleCards.length > 0) {
          const ptsArrPr = ctx.points || [0, 0, 0, 0, 0];
          const depKnownPr = !ctx.contract.solo && (ctx.contract.revealedCall || onNapSideForPrune) && ctx.contract.deputy >= 0;
          const napPtsPr = (ptsArrPr[ctx.contract.nap] || 0) + (depKnownPr ? (ptsArrPr[ctx.contract.deputy] || 0) : 0);
          const allyPtsPr = ptsArrPr.reduce((s, p, i) => s + (i !== ctx.contract!.nap && (!depKnownPr || i !== ctx.contract!.deputy) ? (p || 0) : 0), 0) + (ctx.allianceKittyPoints || 0);
          const trickPts = trick.filter(t => FACE.includes(t.card.rank)).length;
          const canClinchRole = onNapSideForPrune
            ? (napPtsPr < ctx.contract.num && napPtsPr + trickPts + 1 >= ctx.contract.num && (ctx.contract.num === 20 || allyPtsPr >= 1))
            : (allyPtsPr < (21 - ctx.contract.num) && allyPtsPr + trickPts + 1 >= (21 - ctx.contract.num));
          const trickLockedForRoleClinch = canClinchRole && (trick.length >= 4 || winPow >= 9000);
          const napStrongHoldPrune = isNapStrongLeadHold({ ...ctx, allyWinning: allyWin, curWinSeat: curWin.seat });
          const allowHighBidOverride = highBidNapSide && !napStrongHoldPrune && trick.length < 4 && winPow < 9000;
          const mightyEscapePrune = trickNo >= 6 ? evaluateDeputyMightyEscapeOnAllyWin({ ...ctx, legal }) : NO_MIGHTY_ESCAPE;
          const kept = legal.filter(c => {
            if (!isRoleCardBase(c, ctx.contract)) return true;
            if (trickLockedForRoleClinch) return true;
            if (c.id === '♠A' && mightyEscapePrune.allowCandidate) return true;
            if (napStrongHoldPrune) return false;
            const testTrick = [...trick, { seat: seatForPrune, card: c }];
            const myPow = cardPowerLocal(ctx.contract, trickNo, c, testTrick, testTrick.length >= 5);
            if (myPow <= winPow) return false;
            if ((trick.length >= 3 || trickPts === 0) && !allowHighBidOverride) return false;
            return true;
          });
          if (kept.length > 0) legal = kept;
        }
      }
    }
  }

  // No-Trump Mighty (♠A) preservation pruning:
  // In NT, ♠A is the ONLY off-suit lead-reclaiming card.
  // - Never lead ♠A while cashable winners or non-face planned losers exist (or ♥Q is unseen).
  // - Never burn ♠A following a cheap <= 2pt trick while planned losers remain and a safe non-face duck exists.
  // - Exception: on 17-20 high bids on Nap side, never prune ♠A when points are in trick or ♠A is the unrevealed called card.
  if (ctx?.contract?.suit === 'NT' && legal.length > 1 && legal.some(c => c.id === '♠A')) {
    const ntPlan = analyzeNTMightyPlan({ ...ctx, legal });
    const tierInfoPrune = evaluateContractPlayTier({
      contract: ctx.contract,
      seat: seatForPrune,
      hand,
      points: ctx.points,
      allianceKittyPoints: ctx.allianceKittyPoints,
    });
    const trickPtsNT = trick.filter(t => FACE.includes(t.card.rank)).length;
    const curWinNT = trick.length > 0 ? getCurrentWinner(ctx) : null;
    const allyWinNT = !!(curWinNT && ctx.contract && isKnownTeammate(seatForPrune, curWinNT.seat, ctx.contract, hand));
    const napStrongHoldNTPrune = isNapStrongLeadHold({ ...ctx, allyWinning: allyWinNT, curWinSeat: curWinNT?.seat });
    const highBidSkipMightyPrune = highBidNapSide && !napStrongHoldNTPrune && trick.length > 0 && (trickPtsNT >= 1 || ctx.contract.call?.id === '♠A' || (tierInfoPrune.isZeroSlackSweep && ntPlan.hqSafe));
    if (ntPlan.isActive && ntPlan.shouldHoldMighty && !ntPlan.emergency && !highBidSkipMightyPrune) {
      const nonMighty = legal.filter(c => c.id !== '♠A');
      if (trick.length === 0) {
        const hasSensibleNonMightyLead = nonMighty.some(
          c => !FACE.includes(c.rank) || ntPlan.cashableWinners.some(w => w.id === c.id) || (tierInfoPrune.disableIntentionalConcede && c.rank !== '2'),
        );
        if (nonMighty.length > 0 && (hasSensibleNonMightyLead || !ntPlan.hqSafe)) {
          legal = nonMighty;
        }
        if (ntPlan.phase === 'CONCEDE_LOSERS' && !tierInfoPrune.disableIntentionalConcede && trickNo >= 1) {
          const hasSafeLoserLead = legal.some(c => !FACE.includes(c.rank) && !isRoleCardBase(c, ctx.contract) && c.rank !== '2');
          if (hasSafeLoserLead) {
            const seenForNT = collectSeenCardIds(ctx);
            const handIdsNT = new Set(hand.map(h => h.id));
            const withoutVulnAce = legal.filter(c => {
              if (c.rank !== 'A' || c.id === '♠A') return true;
              const twoId = `${c.suit}2`;
              if (seenForNT.has(twoId) || handIdsNT.has(twoId)) return true;
              const anyVoid = [0, 1, 2, 3, 4].some(s => s !== seatForPrune && ctx.voids?.[s]?.[c.suit]);
              if (anyVoid) return true;
              let unseenCnt = 0;
              for (const r of RANKS) {
                const rid = `${c.suit}${r}`;
                if (!seenForNT.has(rid) && !handIdsNT.has(rid)) unseenCnt++;
              }
              return unseenCnt < 4;
            });
            if (withoutVulnAce.length > 0) legal = withoutVulnAce;
          }
        }
      } else if (ntPlan.remainingTricks >= 3 && !tierInfoPrune.disableIntentionalConcede) {
        const hasSafeDuck = nonMighty.some(c => !FACE.includes(c.rank) && !isRoleCardBase(c, ctx.contract));
        if (trickPtsNT <= 2 && hasSafeDuck) {
          legal = nonMighty;
        }
      }
    }
  }

  if (legal.length <= 3) return legal;

  const seen = collectSeenCardIds(ctx);
  const keepIds = new Set<string>();

  for (const suit of SUITS) {
    const suitCards = legal
      .filter(c => c.suit === suit)
      .sort((a, b) => RANKS.indexOf(a.rank) - RANKS.indexOf(b.rank));
    if (suitCards.length === 0) continue;

    // Always keep key special / point cards
    for (const c of suitCards) {
      if (isRoleCardBase(c, ctx?.contract) || c.rank === '2' || FACE.includes(c.rank)) {
        keepIds.add(c.id);
      }
    }

    // Keep low cards where there is an unseen rank gap below them, plus the lowest non-face card
    const lowCards = suitCards.filter(c => !isRoleCardBase(c, ctx?.contract) && c.rank !== '2' && !FACE.includes(c.rank));
    if (lowCards.length > 0) {
      keepIds.add(lowCards[0].id);
      if (isNapAllTakeRisk(ctx)) {
        const midSpot = chooseAllTakeMiddleCard(lowCards, ctx?.contract, trickNo);
        if (midSpot) keepIds.add(midSpot.id);
      }
      for (let i = 1; i < lowCards.length; i++) {
        const prevIdx = RANKS.indexOf(lowCards[i - 1].rank);
        const curIdx = RANKS.indexOf(lowCards[i].rank);
        let hasUnseenGap = false;
        for (let r = prevIdx + 1; r < curIdx; r++) {
          if (!seen.has(`${suit}${RANKS[r]}`)) {
            hasUnseenGap = true;
            break;
          }
        }
        if (hasUnseenGap) keepIds.add(lowCards[i].id);
      }
    }
  }

  const pruned = legal.filter(c => keepIds.has(c.id));
  return pruned.length > 0 ? pruned : legal;
}

export interface NapStrongSuitAnalysis {
  scores: Record<Suit, number>;
  akSignaledSuits: Suit[];
  knockoutSignaledSuits: Suit[];
  openKittyKeptSuits: Suit[];
  unwantedSuits: Suit[];
  callLeadSignaled: boolean;
  strongestSuit: Suit | null;
}

/**
 * Infers Napoleon's strongest suit(s) for Deputy lead return & follow steering:
 * - Color bid: Trump suit (or Napoleon's void suit for a free ruff + lead transfer).
 * - No-Trump bid: Combines open cards (openKitty kept face/2 cards, revealed discardedKitty faces,
 *   played high cards) + Napoleon's lead/play signals:
 *     * Leading K on round 1 while A unplayed by others -> AK signal!
 *     * Leading K on round 1 when Deputy/others hold A while Q/J unseen -> KQJ top-missing return appeal!
 *     * Leading Q/J/10 or winning follow trick with K/Q while A/K unplayed -> sequence/stopper signal!
 *     * Leading dead spot cards (3..9) or discarding off-suit -> unwanted/elimination signal (boosts other live suits)!
 *     * 17-20 call suit probe & bid history!
 */
export function analyzeNapStrongSuits(
  ctx: Partial<GameCtx> & { openKitty?: Card[]; bidHistory?: any[]; seenIds?: Set<string> },
): NapStrongSuitAnalysis {
  const scores: Record<Suit, number> = { '♣': 0, '♦': 0, '♥': 0, '♠': 0 };
  const akSignaledSuits: Suit[] = [];
  const knockoutSignaledSuits: Suit[] = [];
  const openKittyKeptSuits: Suit[] = [];
  const unwantedSuits: Suit[] = [];
  let callLeadSignaled = false;
  const contract = ctx?.contract;
  if (!contract) {
    return {
      scores,
      akSignaledSuits,
      knockoutSignaledSuits,
      openKittyKeptSuits,
      unwantedSuits,
      callLeadSignaled,
      strongestSuit: null,
    };
  }

  const nap = contract.nap;
  const hand: Card[] = Array.isArray(ctx.hand) ? ctx.hand : [];
  const voids: Array<Record<string, boolean>> = Array.isArray(ctx.voids) ? ctx.voids : [{}, {}, {}, {}, {}];
  const playedCards: any[] = Array.isArray(ctx.playedCards) ? ctx.playedCards : [];
  const discardedKitty: Card[] = Array.isArray(ctx.discardedKitty) ? ctx.discardedKitty : [];
  const openKitty: Card[] = Array.isArray(ctx.openKitty) ? ctx.openKitty : [];
  const trick: TrickEntry[] = Array.isArray(ctx.trick) ? ctx.trick : [];
  const bidHistory: any[] = Array.isArray(ctx.bidHistory) ? ctx.bidHistory : [];

  const handIds = new Set(hand.map(c => c.id));
  const publicDiscardedFaces = discardedKitty.filter(c => c && FACE.includes(c.rank));
  const publicDiscardedFaceIds = new Set(publicDiscardedFaces.map(c => c.id));

  if (contract.suit !== 'NT') {
    const trump = contract.suit;
    const sameColor = sameColorSuitOf(trump);
    const napTrumpVoid = !!voids[nap]?.[trump];
    const highBidBoost = contract.num >= 17 ? 15 : 0;
    if (!napTrumpVoid) scores[trump] += 100 + highBidBoost;
    for (const s of SUITS) {
      if (s === trump) continue;
      if (!napTrumpVoid && voids[nap]?.[s]) {
        scores[s] += 80 + highBidBoost;
      } else if (!napTrumpVoid && s !== sameColor) {
        scores[s] -= 25;
      }
    }
    const sorted = SUITS.slice().sort((a, b) => scores[b] - scores[a]);
    return {
      scores,
      akSignaledSuits,
      knockoutSignaledSuits,
      openKittyKeptSuits,
      unwantedSuits,
      callLeadSignaled,
      strongestSuit: sorted[0],
    };
  }

  // ---- No-Trump Suit Inference ----
  const isHighBid = contract.num >= 17;
  const playedByNonNap = new Set<string>();
  const playedByAny = new Set<string>();
  for (const p of playedCards) {
    if (!p?.id) continue;
    playedByAny.add(p.id);
    if (typeof p.seat === 'number' && p.seat !== nap) playedByNonNap.add(p.id);
  }
  for (const t of trick) {
    if (!t?.card?.id) continue;
    playedByAny.add(t.card.id);
    if (t.seat !== nap) playedByNonNap.add(t.card.id);
  }

  // 1. Voids: in NT, Nap void in suit s means Nap has ZERO entries/winners in s!
  for (const s of SUITS) {
    if (voids[nap]?.[s]) {
      scores[s] -= 120;
      if (!unwantedSuits.includes(s)) unwantedSuits.push(s);
    }
  }

  // 2. Open Cards (openKitty kept cards & public face discards + 18/19/20 kept-face deduction)
  const confirmedAllOpenFacesKept =
    contract.num === 20 ||
    (typeof ctx.allianceKittyPoints === 'number' && publicDiscardedFaces.length >= ctx.allianceKittyPoints && (ctx.allianceKittyPoints > 0 || contract.num >= 19));
  for (const ok of openKitty) {
    if (!ok?.id) continue;
    if (publicDiscardedFaceIds.has(ok.id) || handIds.has(ok.id) || playedByNonNap.has(ok.id)) continue;
    if (FACE.includes(ok.rank)) {
      if (!openKittyKeptSuits.includes(ok.suit)) openKittyKeptSuits.push(ok.suit);
      if (confirmedAllOpenFacesKept) {
        // 20-sweep (0 kitty faces) or all discarded faces already accounted for -> Nap 100% KEPT this face card!
        if (ok.rank === 'A') scores[ok.suit] += 95;
        else if (ok.rank === 'K') scores[ok.suit] += 60;
        else scores[ok.suit] += 38;
      } else {
        const hb = isHighBid ? 10 : 0;
        if (ok.rank === 'A') scores[ok.suit] += 75 + hb;
        else if (ok.rank === 'K') scores[ok.suit] += 44 + hb;
        else scores[ok.suit] += isHighBid ? 18 : 14;
      }
    } else if (ok.rank === '2' && !playedByAny.has(ok.id)) {
      scores[ok.suit] += 14;
    }
  }
  for (const df of publicDiscardedFaces) {
    scores[df.suit] -= 30;
  }

  // 3. Napoleon's Lead / Play History (AK->K signal, KQJ->K appeal, follow honor keep, dead spot & off-suit elimination)
  const completedTricks: Array<Array<{ seat: number; card: Card }>> = [];
  if (playedCards.length >= 5) {
    for (let i = 0; i + 4 < playedCards.length; i += 5) {
      const slice = playedCards.slice(i, i + 5);
      if (slice.every(p => p && typeof p.seat === 'number' && p.suit && p.rank)) {
        completedTricks.push(slice.map(p => ({ seat: p.seat, card: { suit: p.suit, rank: p.rank, id: p.id } })));
      }
    }
  }
  if (trick.length > 0) {
    completedTricks.push(trick);
  }

  const seenCountBefore: Record<Suit, number> = { '♣': 0, '♦': 0, '♥': 0, '♠': 0 };
  for (const tr of completedTricks) {
    const lead = tr[0];
    if (lead && lead.card) {
      const lSuit = lead.card.suit;
      const aceId = `${lSuit}A`;
      const kingId = `${lSuit}K`;
      const queenId = `${lSuit}Q`;
      const jackId = `${lSuit}J`;
      const aceOutByOther = handIds.has(aceId) || publicDiscardedFaceIds.has(aceId) || playedByNonNap.has(aceId);
      const kingOutByOther = handIds.has(kingId) || publicDiscardedFaceIds.has(kingId) || playedByNonNap.has(kingId);

      if (lead.seat === nap) {
        const acePlayedByOtherInTrick = tr.some(e => e.seat !== nap && e.card?.id === aceId);
        const aceImpossible = aceOutByOther || acePlayedByOtherInTrick;
        if (lead.card.rank === 'K') {
          if (!aceImpossible) {
            // Napoleon led K while A is held/unplayed -> classic AK signal!
            if (!akSignaledSuits.includes(lSuit)) akSignaledSuits.push(lSuit);
            scores[lSuit] += (seenCountBefore[lSuit] === 0 ? 92 : 72) + (isHighBid ? 10 : 0);
          } else {
            // Deputy/others hold A, yet Nap led K -> strong KQJ/KQ10 top-missing sequence knockout & return appeal!
            const qOrJPossible = !handIds.has(queenId) || !handIds.has(jackId);
            if (qOrJPossible) {
              if (!knockoutSignaledSuits.includes(lSuit)) knockoutSignaledSuits.push(lSuit);
              scores[lSuit] += (seenCountBefore[lSuit] === 0 ? 78 : 58) + (isHighBid ? 8 : 0);
            } else {
              scores[lSuit] += 28;
            }
          }
        } else if (lead.card.rank === 'Q') {
          if (!aceImpossible || (!handIds.has(kingId) && !playedByNonNap.has(kingId))) {
            if (!knockoutSignaledSuits.includes(lSuit)) knockoutSignaledSuits.push(lSuit);
            scores[lSuit] += 54;
          } else {
            scores[lSuit] += 28;
          }
        } else if (lead.card.rank === 'A' && lead.card.id !== '♠A') {
          scores[lSuit] += 52;
        } else if (lead.card.rank === 'J' || lead.card.rank === '10') {
          scores[lSuit] += !aceOutByOther || !kingOutByOther ? 26 : 6;
        } else if (lead.card.rank === '2') {
          scores[lSuit] += !aceOutByOther ? 42 : 24;
        } else {
          // Spot lead (3..9): distinguish A-x-x 2-flush / 17-20 call probe vs dead-suit concede!
          const isCallProbe = isHighBid && contract.call?.suit === lSuit && contract.call?.rank !== '2';
          const twoUnseenInSuit = !handIds.has(`${lSuit}2`) && !playedByAny.has(`${lSuit}2`);
          if (isCallProbe) {
            callLeadSignaled = true;
            scores[lSuit] += contract.num >= 18 || !twoUnseenInSuit ? 10 : 4;
          } else if (aceOutByOther && kingOutByOther) {
            // Nap led a low spot card in a suit where Nap holds neither A nor K -> unwanted / conceded loser suit!
            scores[lSuit] -= 36;
            if (!unwantedSuits.includes(lSuit)) unwantedSuits.push(lSuit);
          } else if (contract.call?.suit === lSuit && contract.call?.rank === 'A' && twoUnseenInSuit) {
            // Nap led a low card only to flush Deputy's called Ace while suit-2 is still lurking -> avoid walking into enemy Same-2
            scores[lSuit] -= 8;
          } else if (seenCountBefore[lSuit] < 4 && !aceOutByOther) {
            scores[lSuit] += 16;
          }
        }
      }

      for (let k = 1; k < tr.length; k++) {
        const e = tr[k];
        if (e.seat !== nap || !e.card) continue;
        if (e.card.suit !== lSuit) {
          // Nap discarded suit e.card.suit off-suit in NT -> weak/unwanted suit!
          scores[e.card.suit] -= 52;
          if (!unwantedSuits.includes(e.card.suit)) unwantedSuits.push(e.card.suit);
        } else if (e.card.rank === 'K' && !aceOutByOther && !tr.some(x => x.seat !== nap && x.card?.id === aceId)) {
          // Nap won/followed with K while A is still with Nap -> AK signal!
          scores[e.card.suit] += 36;
          if (seenCountBefore[e.card.suit] < 4 && !akSignaledSuits.includes(e.card.suit)) {
            akSignaledSuits.push(e.card.suit);
          }
        } else if (['A', 'Q'].includes(e.card.rank) && e.card.id !== '♠A') {
          scores[e.card.suit] += 18;
        }
      }
    }
    for (const e of tr) {
      if (e?.card?.suit) seenCountBefore[e.card.suit]++;
    }
  }

  // 4. Bid History: distinguish genuine suit stands (OPEN/OVER/STEP/POWER_JUMP / 14+) from 13 ROLE_APPEAL Jack probes!
  // Also note rival strong suit bids (likely enemy-held A/K/length unless Nap backed the suit himself).
  const napColorBids: Array<{ idx: number; suit: Suit; num: number; isAppeal: boolean }> = [];
  const napGenuineSuits = new Set<Suit>();
  const rivalSuitMaxBid: Record<Suit, number> = { '♣': 0, '♦': 0, '♥': 0, '♠': 0 };
  const rivalSuit13Count: Record<Suit, number> = { '♣': 0, '♦': 0, '♥': 0, '♠': 0 };
  const myDeputySeat = ctx.seat ?? -1;
  bidHistory.forEach((b, idx) => {
    const bs = typeof b?.seat === 'number' ? b.seat : (typeof b?.player === 'number' ? b.player : -1);
    const bSuit = b?.suit;
    if (!bSuit || bSuit === 'NT' || !SUITS.includes(bSuit)) return;
    const bNum = typeof b?.num === 'number' ? b.num : 13;
    const bIntent = b?.intent || b?.action || '';
    const isAppeal = bIntent === 'ROLE_APPEAL' || !!b?.signal;
    if (bs === nap) {
      napColorBids.push({ idx, suit: bSuit as Suit, num: bNum, isAppeal });
    } else if (bs >= 0 && bs !== myDeputySeat && !isAppeal) {
      const targetSeat = typeof b?.targetSeat === 'number' ? b.targetSeat : -1;
      const isSignalIntent = ['S1', 'S2', 'S3', 'S4'].includes(bIntent);
      const isPartnerSigToNap =
        isSignalIntent &&
        (targetSeat === nap ||
          napColorBids.some(nb => nb.suit === bSuit || sameColorSuitOf(nb.suit) === bSuit));
      if (!isPartnerSigToNap) {
        if (bNum >= 14 && bNum > rivalSuitMaxBid[bSuit as Suit]) {
          rivalSuitMaxBid[bSuit as Suit] = bNum;
        } else if (bNum === 13) {
          rivalSuit13Count[bSuit as Suit]++;
        }
      }
    }
  });
  const napBidBonusBySuit: Record<Suit, number> = { '♣': 0, '♦': 0, '♥': 0, '♠': 0 };
  for (let i = 0; i < napColorBids.length; i++) {
    const nb = napColorBids[i];
    const hasLaterDifferent13 = nb.num === 13 && napColorBids.slice(i + 1).some(x => x.num === 13 && x.suit !== nb.suit);
    if (nb.isAppeal && nb.num === 13) {
      // ROLE_APPEAL step at 13 only signals a Jack, NOT an NT runout suit
      napBidBonusBySuit[nb.suit] = Math.max(napBidBonusBySuit[nb.suit], 4);
    } else if (hasLaterDifferent13) {
      napBidBonusBySuit[nb.suit] = Math.max(napBidBonusBySuit[nb.suit], 8);
    } else {
      napGenuineSuits.add(nb.suit);
      const val = 34 + Math.max(0, nb.num - 13) * 10;
      napBidBonusBySuit[nb.suit] = Math.max(napBidBonusBySuit[nb.suit], val);
    }
  }
  for (const s of SUITS) {
    if (napBidBonusBySuit[s] > 0) scores[s] += napBidBonusBySuit[s];
    const rMax = rivalSuitMaxBid[s];
    if (!napGenuineSuits.has(s) && !akSignaledSuits.includes(s) && !openKittyKeptSuits.includes(s)) {
      if (rMax >= 14) {
        scores[s] -= rMax >= 15 ? 24 : 15;
      } else if (rivalSuit13Count[s] > 0) {
        scores[s] -= Math.min(10, rivalSuit13Count[s] * 6);
      }
    }
  }

  // Modest called-card suit inference on 17-20 NT when Deputy holds/played the called A/K (Nap often holds KQJ/AQ behind it)
  if (!contract.solo && isHighBid && contract.call && (contract.call.rank === 'A' || contract.call.rank === 'K')) {
    const cs = contract.call.suit;
    if (!voids[nap]?.[cs] && !unwantedSuits.includes(cs) && (handIds.has(contract.call.id) || playedByNonNap.has(contract.call.id))) {
      scores[cs] += contract.num >= 18 ? 20 : 14;
    }
  }

  // 5. Remaining Top Stopper Availability & Elimination Inference (消去法):
  //    - Penalize suits where BOTH A and K are known NOT in Napoleon's hand
  //    - Boost live suits when Napoleon has already shown unwanted/dead suits via discards or weak leads!
  const elimCount = Math.min(2, unwantedSuits.length);
  for (const s of SUITS) {
    const aceId = `${s}A`;
    const kingId = `${s}K`;
    const aceOutByOther = handIds.has(aceId) || publicDiscardedFaceIds.has(aceId) || playedByNonNap.has(aceId);
    const kingOutByOther = handIds.has(kingId) || publicDiscardedFaceIds.has(kingId) || playedByNonNap.has(kingId);
    const topDead = aceOutByOther && kingOutByOther;
    if (topDead) {
      scores[s] -= 26;
    } else if (!aceOutByOther && !playedByAny.has(aceId) && !voids[nap]?.[s]) {
      const safeMightyReturn = s === '♠' && contract.call?.id !== '♠A';
      scores[s] += safeMightyReturn ? 26 : 12;
    } else if (aceOutByOther && !kingOutByOther && !voids[nap]?.[s] && !unwantedSuits.includes(s)) {
      scores[s] += 4;
    }
    if (elimCount > 0 && !unwantedSuits.includes(s) && !voids[nap]?.[s] && !topDead) {
      scores[s] += elimCount * 16;
    }
  }

  const playableSuits = SUITS.filter(s => hand.some(c => c.suit === s));
  const candidates = playableSuits.length > 0 ? playableSuits : SUITS;
  const strongestSuit = candidates.slice().sort((a, b) => scores[b] - scores[a])[0] || null;
  return {
    scores,
    akSignaledSuits,
    knockoutSignaledSuits,
    openKittyKeptSuits,
    unwantedSuits,
    callLeadSignaled,
    strongestSuit,
  };
}

export function debugTrickAnalysis(ctx: Partial<GameCtx>) {
  const a = analyzeTrickSituation(ctx);
  return {
    ...a,
    recommendationCard: a.recommendation?.card?.id || null,
    summary: a.recommendation ? `${a.recommendation.strategy}: ${a.recommendation.reason}` : '(リード or 対象外)',
  };
}
