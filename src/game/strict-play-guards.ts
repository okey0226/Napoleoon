// strict-play-guards.ts — Unified strict play guards shared across live search, fallback heuristics, and rollouts.

import {
  FACE,
  RANKS,
  sameColorSuitOf,
  type Card,
  type Contract,
  type TrickEntry,
} from './constants.ts';
import { isKnownTeammate } from './situation.ts';
import {
  visibleDiscardedKitty,
  computeNearCriticalTrailingFaces,
} from './ai-precision.ts';
import { resolveBooleanSwitch } from './post-reveal-spend.ts';

export const PROPAGATED_SWITCH_KEYS = [
  '__FOLLOW_FORCED_SEARCH',
  '__MIGHTY_URA_PRUNE_RESTORE',
  '__POSTREVEAL_SPEND',
  '__CHEAPEST_GUARANTEED_GUARD',
  '__CALL_EXPECTATION_GUARD',
  '__SAME2_ROLECARD_GUARD',
  '__CALLED_ACE_SAME2_GUARD',
  '__NT_DEPUTY_MIGHTY_HOLD',
  '__NAP_URAJACK_LEAD_GUARD',
  '__ROTATION_COVER_GUARD',
  '__ENUM_SHARD_SPLIT',
  '__ENDGAME_DEADLINE_DYN',
  '__TWO_ROLE_AUCTION_APPEAL',
] as const;

function cardPowerLocal(
  contract: Contract | null | undefined,
  trickNo: number,
  card: Card | null | undefined,
  trick: TrickEntry[],
  assumeSameTwoPossible = true,
): number {
  if (!card) return 0;
  const ledSuit = trick.length > 0 && trick[0]?.card ? trick[0].card.suit : card.suit;
  const allSame = trick.every(x => x.card?.suit === ledSuit);
  const sameTwoEligible = assumeSameTwoPossible ? (allSame && trick.length >= 1) : (allSame && trick.length >= 5);
  const mighty = trick.some(x => x.card?.id === '♠A');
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

function getCurrentWinnerLocal(
  contract: Contract | null | undefined,
  trickNo: number,
  trick: TrickEntry[],
  assumeSameTwo = true,
): TrickEntry | null {
  if (!trick || trick.length === 0) return null;
  let best = trick[0];
  let bestPow = cardPowerLocal(contract, trickNo, best.card, trick, assumeSameTwo);
  for (let i = 1; i < trick.length; i++) {
    const p = cardPowerLocal(contract, trickNo, trick[i].card, trick, assumeSameTwo);
    if (p > bestPow) {
      bestPow = p;
      best = trick[i];
    }
  }
  return best;
}

function isRoleCardLocal(c: Card, contract: Contract | null | undefined): boolean {
  if (!contract) return false;
  if (c.id === '♠A' || c.id === '♥Q') return true;
  if (contract.suit === 'NT') return false;
  if (c.rank === 'J' && (c.suit === contract.suit || sameColorSuitOf(contract.suit) === c.suit)) {
    return true;
  }
  return false;
}

function hasSeenIdLocal(ctx: any, targetId: string): boolean {
  if (ctx?.seenIds instanceof Set) {
    if (ctx.seenIds.has(targetId)) return true;
  } else if (Array.isArray(ctx?.seenIds)) {
    for (let i = 0; i < ctx.seenIds.length; i++) {
      if (ctx.seenIds[i] === targetId) return true;
    }
  }
  const played: Card[] | undefined = ctx?.playedCards;
  if (played) {
    for (let i = 0; i < played.length; i++) {
      if (played[i]?.id === targetId) return true;
    }
  }
  const kitty = visibleDiscardedKitty(ctx);
  for (let i = 0; i < kitty.length; i++) {
    if (kitty[i]?.id === targetId) return true;
  }
  const trick: TrickEntry[] | undefined = ctx?.trick;
  if (trick) {
    for (let i = 0; i < trick.length; i++) {
      if (trick[i]?.card?.id === targetId) return true;
    }
  }
  return false;
}

function isDeputySelfLocal(contract: Contract | null | undefined, seat: number, hand: Card[]): boolean {
  if (!contract || contract.solo || seat === contract.nap) return false;
  if (contract.revealedCall && seat === contract.deputy) return true;
  if (contract.deputy >= 0 && seat === contract.deputy) return true;
  if (contract.call?.id && hand.some(c => c.id === contract.call!.id)) return true;
  return false;
}

function computeAvoidAllTakeLocal(
  contract: Contract | null | undefined,
  points: number[] | undefined,
  allianceKittyPoints: number | undefined,
  isDeputySelf: boolean,
  seat: number,
): boolean {
  if (!contract || contract.num >= 20) return false;
  const onNapSide = seat === contract.nap || isDeputySelf;
  if (!onNapSide) return false;
  const pts = points || [0, 0, 0, 0, 0];
  const deputyKnown = !contract.solo && (contract.revealedCall || isDeputySelf) && contract.deputy >= 0;
  const napPts = (pts[contract.nap] || 0) + (deputyKnown ? (pts[contract.deputy] || 0) : 0);
  const allyPts = pts.reduce((s, p, i) => s + (i !== contract.nap && (!deputyKnown || i !== contract.deputy) ? (p || 0) : 0), 0) + (allianceKittyPoints || 0);
  return allyPts === 0 && napPts >= contract.num;
}

function isRescuingNapShadowLocal(ctx: any, candidates: Card[]): boolean {
  const contract: Contract | null | undefined = ctx?.contract;
  const trick: TrickEntry[] = ctx?.trick || [];
  if (!contract || trick.length === 0 || contract.solo) return false;
  const seat: number = ctx?.seat ?? 0;
  const hand: Card[] = ctx?.hand || candidates;
  if (!isDeputySelfLocal(contract, seat, hand)) return false;
  if (!candidates.some(c => c.id === '♠A')) return false;
  const napShadow = trick.find(t => t.card?.id === '♥Q' && t.seat === contract.nap);
  if (!napShadow) return false;
  const trickNo: number = ctx?.trickNo ?? 0;
  const curW = getCurrentWinnerLocal(contract, trickNo, trick, trick.length >= 4);
  return !!curW && curW.seat !== contract.nap && curW.seat !== seat;
}

function isCriticalDefeatStopLocal(ctx: any, candidates: Card[], avoidAllTake: boolean): boolean {
  const contract: Contract | null | undefined = ctx?.contract;
  const trick: TrickEntry[] = ctx?.trick || [];
  if (!contract || trick.length === 0 || avoidAllTake) return false;
  const seat: number = ctx?.seat ?? 0;
  const hand: Card[] = ctx?.hand || candidates;
  if (seat !== contract.nap && !isDeputySelfLocal(contract, seat, hand)) return false;
  const trickNo: number = ctx?.trickNo ?? 0;
  const hasLed = candidates.some(c => c.suit === trick[0]?.card?.suit);
  const curW = getCurrentWinnerLocal(contract, trickNo, trick, !hasLed);
  if (curW && isKnownTeammate(seat, curW.seat, contract, hand)) return false;
  const trickPts = trick.filter(t => t?.card && FACE.includes(t.card.rank)).length;
  return computeNearCriticalTrailingFaces({
    contract,
    seat,
    points: ctx?.points,
    allianceKittyPoints: ctx?.allianceKittyPoints,
    trickPts,
    seatsBehindCount: Math.max(0, 4 - trick.length),
    nonWinMustDonateFace: candidates.every(c => FACE.includes(c.rank) || isRoleCardLocal(c, contract)),
    trickNo,
  }).mustWinCritical;
}

/**
 * §3.2 __ROTATION_COVER_GUARD:
 * Checks whether an unrevealed Deputy should suppress forced called-card reveal when Napoleon
 * led a side-suit Ace (excluding ♠A; never K/Q), Napoleon is still winning, trickNo <= 7,
 * and a non-overtaking alternative exists in candidates.
 */
export function shouldSuppressDeputyRevealForRotationCover(
  ctx: any,
  candidates: Card[],
  callCard?: Card | null,
): boolean {
  if (!resolveBooleanSwitch(ctx, '__ROTATION_COVER_GUARD', true)) return false;
  const contract: Contract | null | undefined = ctx?.contract;
  const trick: TrickEntry[] = ctx?.trick || [];
  if (!contract || contract.solo || contract.revealedCall || trick.length === 0 || trick.length >= 5) {
    return false;
  }
  const trickNo: number = ctx?.trickNo ?? 0;
  if (trickNo > 7) return false;

  const seat: number = ctx?.seat ?? 0;
  if (seat === contract.nap) return false;
  const targetCall = callCard || contract.call;
  if (!targetCall?.id) return false;
  if (!candidates.some(c => c.id === targetCall.id)) return false;

  const leadEntry = trick[0];
  if (!leadEntry?.card || leadEntry.seat !== contract.nap) return false;
  const ledSuit = leadEntry.card.suit;
  if (contract.suit !== 'NT' && ledSuit === contract.suit) return false;
  if (leadEntry.card.rank !== 'A' || leadEntry.card.id === '♠A') return false;

  const hand: Card[] = ctx?.hand || candidates;
  const isDep = isDeputySelfLocal(contract, seat, hand);
  if (!isDep) return false;
  if (computeAvoidAllTakeLocal(contract, ctx?.points, ctx?.allianceKittyPoints, isDep, seat)) {
    return false;
  }

  const allSameSoFar = trick.every(t => t.card?.suit === ledSuit);
  const curW = getCurrentWinnerLocal(contract, trickNo, trick, trickNo > 0 && allSameSoFar);
  if (!curW || curW.seat !== contract.nap) return false;

  const curNapPow = cardPowerLocal(contract, trickNo, curW.card, trick, false);
  return candidates.some(c => {
    if (c.id === targetCall.id) return false;
    const testTrick = [...trick, { seat, card: c }];
    const testSame = testTrick.every(t => t.card?.suit === ledSuit);
    const p = cardPowerLocal(contract, trickNo, c, testTrick, trickNo > 0 && testSame);
    return p <= curNapPow;
  });
}

/**
 * Checks whether `__CALLED_ACE_SAME2_GUARD` (contract.num <= 14 ONLY) suppresses/excludes an unrevealed
 * called side/non-♠A Ace vulnerable to an unseen Same-2 behind.
 */
export function isCalledAceSame2GuardActive(
  ctx: any,
  candidates: Card[],
  callCard?: Card | null,
): boolean {
  if (!resolveBooleanSwitch(ctx, '__CALLED_ACE_SAME2_GUARD', true)) return false;
  const contract: Contract | null | undefined = ctx?.contract;
  const trick: TrickEntry[] = ctx?.trick || [];
  if (!contract || contract.num > 14 || contract.solo || contract.revealedCall) return false;
  if (trick.length === 0 || trick.length >= 4) return false;
  const trickNo: number = ctx?.trickNo ?? 0;
  if (trickNo < 1 || trickNo > 6) return false;

  const seat: number = ctx?.seat ?? 0;
  if (seat === contract.nap) return false;
  const targetCall = callCard || contract.call;
  if (!targetCall?.id || targetCall.rank !== 'A' || targetCall.id === '♠A') return false;
  if (!candidates.some(c => c.id === targetCall.id)) return false;
  if (!candidates.some(c => c.id !== targetCall.id)) return false;

  const ledSuit = trick[0]?.card?.suit;
  if (!ledSuit || ledSuit !== targetCall.suit) return false;
  if (!trick.every(t => t.card?.suit === ledSuit)) return false;

  const hand: Card[] = ctx?.hand || candidates;
  const isDep = isDeputySelfLocal(contract, seat, hand);
  if (!isDep) return false;
  const avoidAllTake = computeAvoidAllTakeLocal(contract, ctx?.points, ctx?.allianceKittyPoints, isDep, seat);
  if (avoidAllTake) return false;
  if (isCriticalDefeatStopLocal(ctx, candidates, avoidAllTake)) return false;

  const trickPts = trick.filter(t => t?.card && FACE.includes(t.card.rank)).length;
  if (trickPts > 2) return false;

  const twoId = `${ledSuit}2`;
  if (hasSeenIdLocal(ctx, twoId) || hand.some(h => h.id === twoId)) return false;

  const voids: Array<Record<string, boolean>> = ctx?.voids || [{}, {}, {}, {}, {}];
  for (let k = trick.length + 1; k < 5; k++) {
    const behindSeat = (trick[0].seat + k) % 5;
    if (behindSeat !== contract.nap && !voids[behindSeat]?.[ledSuit]) {
      return true;
    }
  }
  return false;
}

/**
 * Checks whether `__NT_DEPUTY_MIGHTY_HOLD` suppresses/holds ♠A for NT Deputy.
 */
export function isNTDeputyMightyHoldActive(
  ctx: any,
  candidates: Card[],
  opts?: { postRestoreOnly?: boolean },
): boolean {
  if (!resolveBooleanSwitch(ctx, '__NT_DEPUTY_MIGHTY_HOLD', true)) return false;
  const contract: Contract | null | undefined = ctx?.contract;
  if (!contract || contract.suit !== 'NT' || contract.solo) return false;
  if (!candidates.some(c => c.id === '♠A') || candidates.length <= 1) return false;

  const seat: number = ctx?.seat ?? 0;
  const hand: Card[] = ctx?.hand || candidates;
  const isDep = isDeputySelfLocal(contract, seat, hand);
  if (!isDep) return false;

  const avoidAllTake = computeAvoidAllTakeLocal(contract, ctx?.points, ctx?.allianceKittyPoints, isDep, seat);
  if (avoidAllTake) return false;
  if (!contract.revealedCall && contract.call?.id === '♠A' && contract.num >= 17) {
    return false;
  }

  const trick: TrickEntry[] = ctx?.trick || [];
  const trickNo: number = ctx?.trickNo ?? 0;
  const hqUnseen = !hasSeenIdLocal(ctx, '♥Q') && !hand.some(h => h.id === '♥Q');

  if (trick.length === 0) {
    const earlyCallHold = !contract.revealedCall && contract.call?.id === '♠A' && contract.num <= 16 && trickNo <= 5;
    return earlyCallHold || hqUnseen;
  }

  if (isRescuingNapShadowLocal(ctx, candidates)) return false;
  if (isCriticalDefeatStopLocal(ctx, candidates, avoidAllTake)) return false;

  const trickPts = trick.filter(t => t?.card && FACE.includes(t.card.rank)).length;
  const earlyUnrevSpadeACall =
    !contract.revealedCall &&
    contract.call?.id === '♠A' &&
    contract.num <= 16 &&
    trickNo <= 5 &&
    trickPts <= 2;

  if (earlyUnrevSpadeACall) return true;

  // ♥Q unseen avoidance on NT follow when seats remain behind and trick isn't critical/huge:
  // When `postRestoreOnly` is true (evaluatePlayShard post-restore filter), preserve Candidate-preservation A
  // behavior for already-revealed Deputies so PIMC/AlphaBeta search still evaluates ♠A alongside ducks.
  if (!opts?.postRestoreOnly || !contract.revealedCall) {
    if (hqUnseen && trick.length < 4 && trickPts <= 2) {
      const hasNonMightyNonShadow = candidates.some(c => c.id !== '♠A' && c.id !== '♥Q');
      if (hasNonMightyNonShadow) return true;
    }
  }
  return false;
}

/**
 * Unified forced Deputy reveal suppression check for Rotation Cover, Called-Ace <=14 Same-2 Guard, and NT Mighty Early Hold.
 */
export function shouldSuppressDeputyRevealForStrictGuards(
  ctx: any,
  candidates: Card[],
  callCard?: Card | null,
): boolean {
  const target = callCard || ctx?.contract?.call;
  if (!target?.id) return false;
  if (shouldSuppressDeputyRevealForRotationCover(ctx, candidates, target)) return true;
  if (isCalledAceSame2GuardActive(ctx, candidates, target)) return true;
  if (target.id === '♠A' && isNTDeputyMightyHoldActive(ctx, candidates)) return true;
  return false;
}

/**
 * Applies strict Lead guards (`__NAP_URAJACK_LEAD_GUARD` §3.1 and `__NT_DEPUTY_MIGHTY_HOLD` lead),
 * guaranteeing `result.length >= 1`.
 */
export function applyStrictLeadGuards(ctx: any, candidates: Card[]): Card[] {
  if (!Array.isArray(candidates) || candidates.length <= 1) return candidates || [];
  const trick: TrickEntry[] = ctx?.trick || [];
  if (trick.length > 0) return candidates;

  const contract: Contract | null | undefined = ctx?.contract;
  if (!contract) return candidates;
  const seat: number = ctx?.seat ?? 0;
  const trickNo: number = ctx?.trickNo ?? 0;

  const needNapUraCheck =
    contract.suit !== 'NT' &&
    seat === contract.nap &&
    trickNo <= 5 &&
    !ctx?.isTrapped &&
    resolveBooleanSwitch(ctx, '__NAP_URAJACK_LEAD_GUARD', true);

  const needNtMightyCheck =
    contract.suit === 'NT' &&
    !contract.solo &&
    seat !== contract.nap &&
    candidates.some(c => c.id === '♠A');

  if (!needNapUraCheck && !needNtMightyCheck) return candidates;

  const hand: Card[] = ctx?.hand || candidates;
  const isDep = isDeputySelfLocal(contract, seat, hand);
  const avoidAllTake = computeAvoidAllTakeLocal(contract, ctx?.points, ctx?.allianceKittyPoints, isDep, seat);

  let pool = candidates;

  // §3.1 __NAP_URAJACK_LEAD_GUARD: Napoleon lead in Color contract, trickNo <= 5, when 正J is unseen & unheld, not all-take & not trapped
  if (needNapUraCheck && !avoidAllTake) {
    const seiJId = `${contract.suit}J`;
    const seiJSeenOrHeld = hasSeenIdLocal(ctx, seiJId) || hand.some(h => h.id === seiJId);
    const sc = sameColorSuitOf(contract.suit);
    const uraId = `${sc}J`;
    if (!seiJSeenOrHeld && pool.some(c => c.id === uraId)) {
      const nonUra = pool.filter(c => c.id !== uraId);
      if (nonUra.length > 0) pool = nonUra;
    }
  }

  // __NT_DEPUTY_MIGHTY_HOLD on Lead
  if (needNtMightyCheck && isNTDeputyMightyHoldActive(ctx, pool)) {
    const nonMighty = pool.filter(c => c.id !== '♠A');
    if (nonMighty.length > 0) pool = nonMighty;
  }

  return pool.length > 0 ? pool : candidates;
}

/**
 * Applies strict Follow guards (`__ROTATION_COVER_GUARD`, `__CALLED_ACE_SAME2_GUARD`,
 * `__SAME2_ROLECARD_GUARD`, `__NT_DEPUTY_MIGHTY_HOLD`), guaranteeing `result.length >= 1`.
 */
export function applyStrictFollowGuards(
  ctx: any,
  candidates: Card[],
  opts?: { postRestoreOnly?: boolean; skipSameTwoRoleGuard?: boolean },
): Card[] {
  if (!Array.isArray(candidates) || candidates.length <= 1) return candidates || [];
  const trick: TrickEntry[] = ctx?.trick || [];
  if (trick.length === 0 || trick.length >= 5) return candidates;

  const contract: Contract | null | undefined = ctx?.contract;
  if (!contract) return candidates;

  const seat: number = ctx?.seat ?? 0;
  const trickNo: number = ctx?.trickNo ?? 0;
  const hand: Card[] = ctx?.hand || candidates;

  const maybeRotCover =
    !contract.solo &&
    !contract.revealedCall &&
    trickNo <= 7 &&
    seat !== contract.nap &&
    trick[0]?.seat === contract.nap &&
    trick[0]?.card?.rank === 'A' &&
    trick[0]?.card?.id !== '♠A';

  const maybeCalledAceSame2 =
    !contract.solo &&
    !contract.revealedCall &&
    contract.num <= 14 &&
    trickNo >= 1 &&
    trickNo <= 6 &&
    trick.length < 4 &&
    seat !== contract.nap &&
    contract.call?.rank === 'A' &&
    contract.call.id !== '♠A';

  const ledSuit = trick[0]?.card?.suit;
  let hasLedTwoInTrick = false;
  if (!opts?.skipSameTwoRoleGuard && trickNo >= 1 && ledSuit) {
    for (let i = 0; i < trick.length; i++) {
      const tc = trick[i]?.card;
      if (tc && tc.suit === ledSuit && tc.rank === '2') {
        hasLedTwoInTrick = true;
        break;
      }
    }
  }

  const maybeNtMightyHold =
    contract.suit === 'NT' &&
    !contract.solo &&
    seat !== contract.nap &&
    candidates.some(c => c.id === '♠A');

  if (!maybeRotCover && !maybeCalledAceSame2 && !hasLedTwoInTrick && !maybeNtMightyHold) {
    return candidates;
  }

  let pool = candidates;

  // 1. §3.2 __ROTATION_COVER_GUARD
  if (maybeRotCover && pool.length > 1 && shouldSuppressDeputyRevealForRotationCover(ctx, pool, contract.call)) {
    const callId = contract.call!.id;
    const kept = pool.filter(c => c.id !== callId);
    if (kept.length > 0) pool = kept;
  }

  // 2. __CALLED_ACE_SAME2_GUARD (contract.num <= 14 ONLY)
  if (maybeCalledAceSame2 && pool.length > 1 && isCalledAceSame2GuardActive(ctx, pool, contract.call)) {
    const callId = contract.call!.id;
    const kept = pool.filter(c => c.id !== callId);
    if (kept.length > 0) pool = kept;
  }

  // 3. __SAME2_ROLECARD_GUARD: exact role cards (♠A/♥Q/正J/裏J) + Aces excluded onto confirmed ally's live Same-2
  // unless rescue is needed (trickPts >= 2 && behindVoidInLedSuit, or critical defeat stop).
  // NEVER excludes general faces (10/non-role J/non-♥Q Q/K)!
  if (
    hasLedTwoInTrick &&
    pool.length > 1 &&
    resolveBooleanSwitch(ctx, '__SAME2_ROLECARD_GUARD', true)
  ) {
    const isDep = isDeputySelfLocal(contract, seat, hand);
    const avoidAllTake = computeAvoidAllTakeLocal(contract, ctx?.points, ctx?.allianceKittyPoints, isDep, seat);
    if (!avoidAllTake) {
      const allSameInTrick = !!ledSuit && trick.every(t => t.card?.suit === ledSuit);
      if (allSameInTrick) {
        const curW = getCurrentWinnerLocal(contract, trickNo, trick, true);
        if (
          curW &&
          curW.card.rank === '2' &&
          curW.card.suit === ledSuit &&
          isKnownTeammate(seat, curW.seat, contract, hand)
        ) {
          const voids: Array<Record<string, boolean>> = ctx?.voids || [{}, {}, {}, {}, {}];
          const iAmVoid = pool.every(c => c.suit !== ledSuit);
          let behindVoidInLed = iAmVoid;
          if (!behindVoidInLed) {
            for (let k = trick.length + 1; k < 5; k++) {
              const behindSeat = (trick[0].seat + k) % 5;
              if (voids[behindSeat]?.[ledSuit]) {
                behindVoidInLed = true;
                break;
              }
            }
          }
          const trickPts = trick.filter(t => t?.card && FACE.includes(t.card.rank)).length;
          const rescueNeeded =
            (trickPts >= 2 && behindVoidInLed) ||
            isCriticalDefeatStopLocal(ctx, pool, avoidAllTake);

          if (!rescueNeeded) {
            const kept = pool.filter(c => !(isRoleCardLocal(c, contract) || c.rank === 'A'));
            if (kept.length > 0) pool = kept;
          }
        }
      }
    }
  }

  // 4. __NT_DEPUTY_MIGHTY_HOLD
  if (maybeNtMightyHold && pool.length > 1 && isNTDeputyMightyHoldActive(ctx, pool, opts)) {
    const kept = pool.filter(c => c.id !== '♠A');
    if (kept.length > 0) pool = kept;
  }

  return pool.length > 0 ? pool : candidates;
}

/**
 * Convenience wrapper for both Lead and Follow strict guards.
 */
export function applyAllStrictPlayGuards(
  ctx: any,
  candidates: Card[],
  opts?: { postRestoreOnly?: boolean; skipSameTwoRoleGuard?: boolean },
): Card[] {
  const trick: TrickEntry[] = ctx?.trick || [];
  if (trick.length === 0) return applyStrictLeadGuards(ctx, candidates);
  return applyStrictFollowGuards(ctx, candidates, opts);
}
