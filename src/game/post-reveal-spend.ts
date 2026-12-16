import {
  FACE,
  RANKS,
  sameColorSuitOf,
  type Card,
  type Contract,
  type TrickEntry,
} from './constants.ts';
import { visibleDiscardedKitty } from './ai-precision.ts';

export type MightyUraRestoreMode = 'all' | 'on' | 'off';

export function resolveBooleanSwitch(ctx: any, key: string, defaultValue: boolean): boolean {
  const ctxVal = ctx?.[key] !== undefined ? ctx[key] : ctx?.params?.[key];
  const raw = ctxVal !== undefined ? ctxVal : (globalThis as any)[key];
  if (raw === undefined) return defaultValue;
  if (raw === false || raw === 'off' || raw === 'false' || raw === 0) return false;
  if (raw === true || raw === 'on' || raw === 'true' || raw === 1) return true;
  return defaultValue;
}

export function resolveMightyUraMode(ctx: any): MightyUraRestoreMode {
  const key = '__MIGHTY_URA_PRUNE_RESTORE';
  const ctxVal = ctx?.[key] !== undefined ? ctx[key] : ctx?.params?.[key];
  const raw = ctxVal !== undefined ? ctxVal : (globalThis as any)[key];
  if (raw === undefined || raw === 'all') return 'all';
  if (raw === false || raw === 'off' || raw === 'false' || raw === 0) return 'off';
  if (raw === true || raw === 'on' || raw === 'true' || raw === 1) return 'on';
  return 'all';
}

export function isSameColorJackCard(card: Card, contract: Contract | null | undefined): boolean {
  if (!contract || contract.suit === 'NT') return false;
  return card.rank === 'J' && card.suit === sameColorSuitOf(contract.suit);
}

export function isMightyOrUraJackCard(card: Card, contract: Contract | null | undefined): boolean {
  return card.id === '♠A' || isSameColorJackCard(card, contract);
}

export function buildSeenSetForFollow(ctx: any): Set<string> {
  const seen = new Set<string>();
  for (const c of (ctx?.playedCards || []) as Card[]) if (c?.id) seen.add(c.id);
  for (const c of visibleDiscardedKitty(ctx)) if (c?.id) seen.add(c.id);
  for (const t of (ctx?.trick || []) as TrickEntry[]) if (t?.card?.id) seen.add(t.card.id);
  return seen;
}

function isHighestUnseenInSuitLocal(card: Card, hand: Card[], seenIds: Set<string>): boolean {
  const rIdx = RANKS.indexOf(card.rank);
  for (let i = rIdx + 1; i < RANKS.length; i++) {
    const higherId = `${card.suit}${RANKS[i]}`;
    if (!seenIds.has(higherId) && !hand.some(h => h.id === higherId)) {
      return false;
    }
  }
  return true;
}

/**
 * S-class follow cards protected by tactical/blunder pruning:
 * - Role cards (♠A, 正J, 裏J, ♥Q)
 * - Non-♠A Aces
 * - Promoted live suit/trump masters (including trump K)
 */
export function isSClassFollowCard(
  card: Card,
  contract: Contract | null | undefined,
  hand: Card[],
  seenIds: Set<string>,
): boolean {
  if (!contract) return card.id === '♠A' || card.id === '♥Q' || card.rank === 'A';
  if (card.id === '♠A' || card.id === '♥Q') return true;
  if (contract.suit !== 'NT') {
    if (card.rank === 'J' && (card.suit === contract.suit || card.suit === sameColorSuitOf(contract.suit))) {
      return true;
    }
  }
  if (card.rank === 'A') return true;
  if (!FACE.includes(card.rank)) return false;
  if (contract.suit !== 'NT' && card.suit === contract.suit && card.rank === 'K') return true;
  return isHighestUnseenInSuitLocal(card, hand, seenIds);
}

export function scoreSClassValue(card: Card, contract: Contract | null | undefined): number {
  const rIdx = RANKS.indexOf(card.rank);
  if (card.id === '♠A') return 9000;
  if (contract && contract.suit !== 'NT') {
    if (card.rank === 'J' && card.suit === contract.suit) return 8000;
    if (card.rank === 'J' && card.suit === sameColorSuitOf(contract.suit)) return 7000;
  }
  if (card.id === '♥Q') return 6500;
  if (contract && contract.suit !== 'NT' && card.suit === contract.suit) {
    return 5000 + (card.rank === 'A' ? 200 : rIdx);
  }
  if (card.rank === 'A') return 4000 + rIdx;
  return 3000 + rIdx;
}

/**
 * Selects up to 2 representatives from eliminated S-class cards:
 * the cheapest S-class card and the highest-value S-class card.
 */
export function selectPostRevealSpendRepresentatives(
  eliminatedSCards: Card[],
  contract: Contract | null | undefined,
): Card[] {
  if (eliminatedSCards.length <= 2) return eliminatedSCards.slice();
  let cheapest = eliminatedSCards[0];
  let cheapestScore = scoreSClassValue(cheapest, contract);
  let highest = eliminatedSCards[0];
  let highestScore = cheapestScore;

  for (let i = 1; i < eliminatedSCards.length; i++) {
    const c = eliminatedSCards[i];
    const v = scoreSClassValue(c, contract);
    if (v < cheapestScore) {
      cheapest = c;
      cheapestScore = v;
    }
    if (v > highestScore) {
      highest = c;
      highestScore = v;
    }
  }

  if (cheapest.id === highest.id) return [cheapest];
  return [cheapest, highest];
}

export interface PostRevealSpendResult {
  candidates: Card[];
  conditionMet: boolean;
  triggered: boolean;
  restoredIds: string[];
}

/**
 * Post-Reveal Deputy S-Class Spend Restoration (§3.3):
 * On a revealed Deputy's follow play, if S-protection pruning eliminated ALL S-class cards
 * while non-S cards remain in `legal`, restore up to 2 S representatives
 * (cheapest S + highest-value S) computed from the S-protection-pre-applied pruned set.
 */
export function applyPostRevealSpendRestoration(
  ctx: any,
  legal: Card[],
  sProtectedPruned: Card[],
  workingCandidates: Card[],
): PostRevealSpendResult {
  const noop: PostRevealSpendResult = {
    candidates: workingCandidates,
    conditionMet: false,
    triggered: false,
    restoredIds: [],
  };
  if (!resolveBooleanSwitch(ctx, '__POSTREVEAL_SPEND', true)) return noop;
  if (!Array.isArray(ctx?.trick) || ctx.trick.length === 0 || legal.length <= 1) return noop;
  const contract: Contract | null | undefined = ctx?.contract;
  if (!contract || contract.solo || !contract.revealedCall) return noop;
  if (ctx.seat !== contract.deputy || ctx.seat === contract.nap) return noop;

  const hand: Card[] = Array.isArray(ctx.hand) && ctx.hand.length > 0 ? ctx.hand : legal;
  const seenIds = buildSeenSetForFollow(ctx);
  const sInLegal = legal.filter(c => isSClassFollowCard(c, contract, hand, seenIds));
  if (sInLegal.length === 0) return noop;
  const sLegalIdSet = new Set(sInLegal.map(c => c.id));
  const hasNonSInLegal = legal.some(c => !sLegalIdSet.has(c.id));
  if (!hasNonSInLegal) return noop;

  const protectedIds = new Set(sProtectedPruned.map(c => c.id));
  const anySKeptInProtected = sInLegal.some(c => protectedIds.has(c.id));
  if (anySKeptInProtected) return noop;

  const reps = selectPostRevealSpendRepresentatives(sInLegal, contract);
  if (reps.length === 0) return noop;

  const workingIds = new Set(workingCandidates.map(c => c.id));
  const added = reps.filter(c => !workingIds.has(c.id));
  if (added.length === 0) {
    return {
      candidates: workingCandidates,
      conditionMet: true,
      triggered: false,
      restoredIds: [],
    };
  }

  const mergedIds = new Set([...workingIds, ...added.map(c => c.id)]);
  const candidates = legal.filter(c => mergedIds.has(c.id));
  return {
    candidates: candidates.length > 0 ? candidates : workingCandidates,
    conditionMet: true,
    triggered: true,
    restoredIds: added.map(c => c.id),
  };
}
