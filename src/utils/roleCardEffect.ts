import { sameColorSuitOf, type BidSuit, type Card, type Suit, type TrickEntry } from '../game/constants.ts';
import { isCosmeticSlotItem } from './stampShop.ts';

export const ROLE_CARD_EFFECT_DURATION_MS = 750;

export type RoleCardVisualKind = 'mighty' | 'seij' | 'uraj';

export interface RoleCardPlayerInfo {
  seat: number;
  bot: boolean;
  abandoned: boolean;
  cosmetics?: {
    roleCardEffectId?: string | null;
  } | null;
}

export interface RoleCardTableSnapshot {
  sessionKey: string;
  round: number;
  dealSeq: number;
  phase: string;
  trickNo: number;
  trick: readonly TrickEntry[];
  contractSuit: BidSuit | string | null | undefined;
  players: readonly RoleCardPlayerInfo[];
  mySeat: number;
  myEquippedRoleCardId?: string | null;
}

export interface RoleCardEffectTrigger {
  key: string;
  round: number;
  dealSeq: number;
  trickNo: number;
  actorSeat: number;
  cardId: string;
  suit: Suit;
  roleKind: RoleCardVisualKind;
  equippedItemId: string | null;
}

export interface RoleCardDiffOutcome {
  trigger: RoleCardEffectTrigger | null;
  shouldClear: boolean;
}

/**
 * Classifies a played card against the current trump suit (strictly canonical):
 * - Mighty: ♠A (always, including NT)
 * - Seij (正J): J of trump suit (non-NT only)
 * - Uraj (裏J): J of same-color suit (non-NT only)
 * Strictly excludes ♥Q, same-2, and non-trump/non-same-color Jacks.
 */
export function classifyRoleCard(
  card: Pick<Card, 'suit' | 'rank'> | null | undefined,
  trumpSuit: BidSuit | string | null | undefined,
): RoleCardVisualKind | null {
  if (!card || !card.suit || !card.rank) return null;
  if (card.suit === '♠' && card.rank === 'A') return 'mighty';
  if (card.rank !== 'J') return null;
  if (!trumpSuit || trumpSuit === 'NT') return null;
  if (card.suit === trumpSuit) return 'seij';
  if (trumpSuit === '♠' || trumpSuit === '♣' || trumpSuit === '♥' || trumpSuit === '♦') {
    if (card.suit === sameColorSuitOf(trumpSuit)) return 'uraj';
  }
  return null;
}

/**
 * Pure state-diff detector for centered role-card visual effects.
 * Uses ONLY public table state (trick cards, contract suit, public seat bot/abandoned status).
 * Never replays stale cards on initial load/reload/reconnect and skips COM/COM-takeover plays.
 */
export function diffRoleCardEffect(
  prev: RoleCardTableSnapshot | null,
  next: RoleCardTableSnapshot,
  emittedKeys?: ReadonlySet<string>,
): RoleCardDiffOutcome {
  if (!prev || prev.sessionKey !== next.sessionKey) {
    return { trigger: null, shouldClear: true };
  }

  const sameDeal = prev.round === next.round && prev.dealSeq === next.dealSeq;
  if (!sameDeal) {
    return { trigger: null, shouldClear: true };
  }

  if (next.phase !== 'play' && next.phase !== 'trick-end') {
    return { trigger: null, shouldClear: true };
  }

  if (next.trickNo !== prev.trickNo && next.trick.length === 0) {
    return { trigger: null, shouldClear: true };
  }

  const prevCardKeys = new Set(
    prev.trickNo === next.trickNo ? prev.trick.map(t => `${t.seat}:${t.card.id}`) : [],
  );
  const newlyPlayed = next.trick.filter(t => !prevCardKeys.has(`${t.seat}:${t.card.id}`));

  for (let i = newlyPlayed.length - 1; i >= 0; i--) {
    const entry = newlyPlayed[i];
    const roleKind = classifyRoleCard(entry.card, next.contractSuit);
    if (!roleKind) continue;

    const actor = next.players.find(p => p.seat === entry.seat);
    if (!actor || actor.bot || actor.abandoned) continue;

    const dedupKey = `${next.sessionKey}:${next.round}:${next.dealSeq}:${next.trickNo}:${entry.seat}:${entry.card.id}`;
    if (emittedKeys && emittedKeys.has(dedupKey)) continue;

    const rawEquippedId =
      entry.seat === next.mySeat
        ? (next.myEquippedRoleCardId ?? actor.cosmetics?.roleCardEffectId ?? null)
        : (actor.cosmetics?.roleCardEffectId ?? null);
    if (!isCosmeticSlotItem(rawEquippedId, 'role_card')) {
      continue;
    }
    const equippedItemId = rawEquippedId as string;

    return {
      trigger: {
        key: dedupKey,
        round: next.round,
        dealSeq: next.dealSeq,
        trickNo: next.trickNo,
        actorSeat: entry.seat,
        cardId: entry.card.id,
        suit: entry.card.suit,
        roleKind,
        equippedItemId,
      },
      shouldClear: true,
    };
  }

  const enteredTrickEndWithoutRole = prev.phase === 'play' && next.phase === 'trick-end';
  const trickCleared = prev.trickNo !== next.trickNo || next.trick.length === 0;
  return {
    trigger: null,
    shouldClear: enteredTrickEndWithoutRole || trickCleared,
  };
}
