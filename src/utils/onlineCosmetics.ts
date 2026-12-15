import { isCosmeticSlotItem } from './stampShop.ts';

export interface EquippedCosmeticsPayload {
  victoryMotionId: string | null;
  bidCutinId: string | null;
  deputyRevealId: string | null;
  roleCardEffectId: string | null;
}

export interface PublicPlayerCosmetics {
  victoryMotionId: string | null;
  bidCutinId: string | null;
  roleCardEffectId: string | null;
}

export const EMPTY_EQUIPPED_COSMETICS: EquippedCosmeticsPayload = {
  victoryMotionId: null,
  bidCutinId: null,
  deputyRevealId: null,
  roleCardEffectId: null,
};

function sanitizeSlotId(
  raw: unknown,
  slot: 'victory_motion' | 'bid_cutin' | 'deputy_reveal' | 'role_card',
): string | null {
  if (typeof raw !== 'string' || !raw) return null;
  return isCosmeticSlotItem(raw, slot) ? raw : null;
}

export function sanitizeEquippedCosmetics(raw: unknown): EquippedCosmeticsPayload {
  if (!raw || typeof raw !== 'object') {
    return { ...EMPTY_EQUIPPED_COSMETICS };
  }
  const obj = raw as Record<string, unknown>;
  return {
    victoryMotionId: sanitizeSlotId(obj.victoryMotionId, 'victory_motion'),
    bidCutinId: sanitizeSlotId(obj.bidCutinId, 'bid_cutin'),
    deputyRevealId: sanitizeSlotId(obj.deputyRevealId, 'deputy_reveal'),
    roleCardEffectId: sanitizeSlotId(obj.roleCardEffectId, 'role_card'),
  };
}

/**
 * Strips `deputyRevealId` from public player seats so opponent deputy identity can
 * NEVER be inferred prior to `contract.revealedCall === true`.
 * Always returns `null` for COM/bot seats.
 */
export function toPublicPlayerCosmetics(
  cosmetics: EquippedCosmeticsPayload | null | undefined,
  isBot: boolean,
): PublicPlayerCosmetics | null {
  if (isBot || !cosmetics) return null;
  const sanitized = sanitizeEquippedCosmetics(cosmetics);
  return {
    victoryMotionId: sanitized.victoryMotionId,
    bidCutinId: sanitized.bidCutinId,
    roleCardEffectId: sanitized.roleCardEffectId,
  };
}

/**
 * Returns the deputy's equipped `deputy_reveal` cosmetic ONLY once the deputy call
 * card is publicly revealed (`revealedCall === true`), never for solo contracts and never for bots.
 */
export function resolveDeputyRevealIdForView(
  contract: { revealedCall?: boolean; solo?: boolean; deputy?: number } | null | undefined,
  seats: Array<{ bot?: boolean; cosmetics?: EquippedCosmeticsPayload | null }> | null | undefined,
): string | null {
  if (!contract || !contract.revealedCall || contract.solo) return null;
  const depIdx = typeof contract.deputy === 'number' ? contract.deputy : -1;
  if (depIdx < 0 || !Array.isArray(seats)) return null;
  const depSeat = seats[depIdx];
  if (!depSeat || depSeat.bot || !depSeat.cosmetics) return null;
  return sanitizeSlotId(depSeat.cosmetics.deputyRevealId, 'deputy_reveal');
}

/**
 * Computes abandoned seat indices for rating calculation.
 * Friend matches (`mode: 'friend'`) NEVER apply abandon penalties (always returns `[]`).
 */
export function resolveAbandonedSeatsForMatch(
  kind: 'ranked' | 'friend',
  seats: Array<{ abandoned?: boolean; disconnected?: boolean }>,
): number[] {
  if (kind === 'friend') return [];
  return seats
    .map((s, idx) => (s.abandoned || s.disconnected ? idx : -1))
    .filter(idx => idx >= 0);
}
