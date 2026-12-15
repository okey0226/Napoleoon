import { FREE_STAMP_IDS, findBankaraStamp, parseStampVariantId } from './rankedHelpers.ts';
import {
  COM_WIN_POINTS,
  FRIEND_WIN_POINTS,
  GACHA_PULL_COST,
  RANKED_FIRST_POINTS,
  RANKED_SECOND_POINTS,
  RANKED_THIRD_POINTS,
  STAMP_LOADOUT_MAX,
  findGachaItemById,
  getShopStampEntry,
  isCosmeticSlotItem,
  type CosmeticSlot,
  type GachaCatalogItem,
} from './stampShop.ts';
import { drawSingleGachaItem } from './gacha.ts';

export interface StampWallet {
  uid: string;
  points: number;
  ownedStampIds: string[];
  stampLoadoutIds: string[];
  ownedItemIds: string[];
  equippedCardSurfaceId: string | null;
  equippedCardBackId: string | null;
  equippedVictoryMotionId: string | null;
  equippedBidCutinId: string | null;
  equippedDeputyRevealId: string | null;
  equippedRoleCardEffectId: string | null;
  claimedMatchIds: string[];
  totalEarnedPoints: number;
  totalGachaPulls: number;
  createdAt?: any;
  updatedAt?: any;
}

export const MAX_CLAIMED_MATCH_IDS = 500;

export function createInitialStampWallet(uid: string): StampWallet {
  return {
    uid,
    points: 0,
    ownedStampIds: [...FREE_STAMP_IDS],
    stampLoadoutIds: [...FREE_STAMP_IDS],
    ownedItemIds: [],
    equippedCardSurfaceId: null,
    equippedCardBackId: null,
    equippedVictoryMotionId: null,
    equippedBidCutinId: null,
    equippedDeputyRevealId: null,
    equippedRoleCardEffectId: null,
    claimedMatchIds: [],
    totalEarnedPoints: 0,
    totalGachaPulls: 0,
  };
}

export function isStampIdOwnedByWallet(wallet: Pick<StampWallet, 'ownedStampIds' | 'ownedItemIds'>, stampOrVariantId: string): boolean {
  if (!stampOrVariantId) return false;
  if ((FREE_STAMP_IDS as readonly string[]).includes(stampOrVariantId)) return true;
  const parsed = parseStampVariantId(stampOrVariantId);
  if (!parsed) return false;
  if (parsed.variantIndex === null) {
    return wallet.ownedStampIds.includes(parsed.baseId) || wallet.ownedItemIds.includes(parsed.baseId);
  }
  // Gacha variant stamp: usable as soon as that gacha variant item is owned
  return wallet.ownedItemIds.includes(stampOrVariantId);
}

export function getEffectiveOwnedGachaIds(
  wallet: Pick<StampWallet, 'ownedItemIds' | 'ownedStampIds'>,
): string[] {
  const freeSet = new Set<string>(FREE_STAMP_IDS);
  const merged = new Set<string>(wallet.ownedItemIds);
  for (const id of wallet.ownedStampIds) {
    if (!freeSet.has(id) && findGachaItemById(id)) {
      merged.add(id);
    }
  }
  return Array.from(merged);
}

export function canSendStamp(
  wallet: Pick<StampWallet, 'ownedStampIds' | 'ownedItemIds' | 'stampLoadoutIds'> | null | undefined,
  stampOrVariantId: string,
): boolean {
  if (!findBankaraStamp(stampOrVariantId)) return false;
  if (!wallet) {
    return (FREE_STAMP_IDS as readonly string[]).includes(stampOrVariantId);
  }
  if (!wallet.stampLoadoutIds.includes(stampOrVariantId)) return false;
  return isStampIdOwnedByWallet(wallet, stampOrVariantId);
}

export function normalizeStampWallet(raw: Partial<StampWallet> | null | undefined, uid: string): StampWallet {
  const base = createInitialStampWallet(uid);
  if (!raw || typeof raw !== 'object') return base;

  const ownedStampSet = new Set<string>(FREE_STAMP_IDS);
  if (Array.isArray(raw.ownedStampIds)) {
    for (const id of raw.ownedStampIds) {
      if (typeof id === 'string' && getShopStampEntry(id)) {
        ownedStampSet.add(id);
      }
    }
  }
  const ownedStampIds = Array.from(ownedStampSet);

  const ownedItemSet = new Set<string>();
  if (Array.isArray(raw.ownedItemIds)) {
    for (const id of raw.ownedItemIds) {
      if (typeof id === 'string' && findGachaItemById(id)) {
        ownedItemSet.add(id);
      }
    }
  }
  const ownedItemIds = Array.from(ownedItemSet);

  const tempWallet = { ownedStampIds, ownedItemIds };
  const loadout: string[] = [];
  if (Array.isArray(raw.stampLoadoutIds)) {
    for (const id of raw.stampLoadoutIds) {
      if (
        typeof id === 'string' &&
        !loadout.includes(id) &&
        isStampIdOwnedByWallet(tempWallet, id) &&
        loadout.length < STAMP_LOADOUT_MAX
      ) {
        loadout.push(id);
      }
    }
  } else {
    loadout.push(...FREE_STAMP_IDS);
  }

  const checkEquip = (id: unknown, slot: CosmeticSlot): string | null =>
    typeof id === 'string' && ownedItemSet.has(id) && isCosmeticSlotItem(id, slot) ? id : null;

  const claimedMatchIds = Array.isArray(raw.claimedMatchIds)
    ? Array.from(new Set(raw.claimedMatchIds.filter((m): m is string => typeof m === 'string' && m.length > 0 && m.length <= 128))).slice(-MAX_CLAIMED_MATCH_IDS)
    : [];

  return {
    uid,
    points: typeof raw.points === 'number' && Number.isFinite(raw.points) ? Math.max(0, Math.floor(raw.points)) : 0,
    ownedStampIds,
    stampLoadoutIds: loadout,
    ownedItemIds,
    equippedCardSurfaceId: checkEquip(raw.equippedCardSurfaceId, 'card_surface'),
    equippedCardBackId: checkEquip(raw.equippedCardBackId, 'card_back'),
    equippedVictoryMotionId: checkEquip(raw.equippedVictoryMotionId, 'victory_motion'),
    equippedBidCutinId: checkEquip(raw.equippedBidCutinId, 'bid_cutin'),
    equippedDeputyRevealId: checkEquip(raw.equippedDeputyRevealId, 'deputy_reveal'),
    equippedRoleCardEffectId: checkEquip(raw.equippedRoleCardEffectId, 'role_card'),
    claimedMatchIds,
    totalEarnedPoints:
      typeof raw.totalEarnedPoints === 'number' && Number.isFinite(raw.totalEarnedPoints)
        ? Math.max(0, Math.floor(raw.totalEarnedPoints))
        : 0,
    totalGachaPulls:
      typeof raw.totalGachaPulls === 'number' && Number.isFinite(raw.totalGachaPulls)
        ? Math.max(0, Math.floor(raw.totalGachaPulls))
        : 0,
    createdAt: raw.createdAt,
    updatedAt: raw.updatedAt,
  };
}

export interface ComputeMatchRewardInput {
  mode: 'com' | 'ranked' | 'friend';
  myPlacement: number;
  abandoned?: boolean;
  isGuest?: boolean;
}

export function computeMatchPointReward(input: ComputeMatchRewardInput): number {
  if (input.isGuest || input.abandoned) return 0;
  if (!Number.isInteger(input.myPlacement) || input.myPlacement <= 0) return 0;
  if (input.mode === 'ranked') {
    if (input.myPlacement === 1) return RANKED_FIRST_POINTS;
    if (input.myPlacement === 2) return RANKED_SECOND_POINTS;
    if (input.myPlacement === 3) return RANKED_THIRD_POINTS;
    return 0;
  }
  if (input.mode === 'com') {
    return input.myPlacement === 1 ? COM_WIN_POINTS : 0;
  }
  if (input.mode === 'friend') {
    return input.myPlacement === 1 ? FRIEND_WIN_POINTS : 0;
  }
  return 0;
}

export function applyMatchReward(
  wallet: StampWallet,
  input: ComputeMatchRewardInput & { matchKey: string },
): { nextWallet: StampWallet; grantedPoints: number; alreadyClaimed: boolean } {
  const key = (input.matchKey || '').trim();
  if (!key || key.length > 128) {
    return { nextWallet: wallet, grantedPoints: 0, alreadyClaimed: false };
  }
  if (wallet.claimedMatchIds.includes(key)) {
    return { nextWallet: wallet, grantedPoints: 0, alreadyClaimed: true };
  }
  const reward = computeMatchPointReward(input);
  if (reward <= 0) {
    return { nextWallet: wallet, grantedPoints: 0, alreadyClaimed: false };
  }
  const nextClaimed = [...wallet.claimedMatchIds, key].slice(-MAX_CLAIMED_MATCH_IDS);
  return {
    nextWallet: {
      ...wallet,
      points: wallet.points + reward,
      totalEarnedPoints: (wallet.totalEarnedPoints ?? 0) + reward,
      claimedMatchIds: nextClaimed,
    },
    grantedPoints: reward,
    alreadyClaimed: false,
  };
}

export type GachaPullResult =
  | { ok: true; nextWallet: StampWallet; drawnItem: GachaCatalogItem; cost: number }
  | { ok: false; reason: 'pool_exhausted' | 'insufficient_points' };

export function applyGachaPull(
  wallet: StampWallet,
  rng: () => number = Math.random,
): GachaPullResult {
  if (wallet.points < GACHA_PULL_COST) {
    return { ok: false, reason: 'insufficient_points' };
  }
  const effectiveOwned = getEffectiveOwnedGachaIds(wallet);
  const drawn = drawSingleGachaItem(effectiveOwned, rng);
  if (!drawn) {
    return { ok: false, reason: 'pool_exhausted' };
  }
  return {
    ok: true,
    cost: GACHA_PULL_COST,
    drawnItem: drawn,
    nextWallet: {
      ...wallet,
      points: wallet.points - GACHA_PULL_COST,
      ownedItemIds: [...wallet.ownedItemIds, drawn.id],
      totalGachaPulls: (wallet.totalGachaPulls ?? 0) + 1,
    },
  };
}

export type UpdateLoadoutResult =
  | { ok: true; nextWallet: StampWallet }
  | { ok: false; reason: 'locked_during_match' | 'exceeds_limit' | 'duplicate_id' | 'invalid_or_unowned' };

export function updateStampLoadout(
  wallet: StampWallet,
  nextLoadoutIds: readonly string[],
  options: { isMatchActive?: boolean } = {},
): UpdateLoadoutResult {
  if (options.isMatchActive) {
    return { ok: false, reason: 'locked_during_match' };
  }
  if (nextLoadoutIds.length > STAMP_LOADOUT_MAX) {
    return { ok: false, reason: 'exceeds_limit' };
  }
  const seen = new Set<string>();
  for (const id of nextLoadoutIds) {
    if (seen.has(id)) return { ok: false, reason: 'duplicate_id' };
    if (!isStampIdOwnedByWallet(wallet, id)) {
      return { ok: false, reason: 'invalid_or_unowned' };
    }
    seen.add(id);
  }
  return {
    ok: true,
    nextWallet: {
      ...wallet,
      stampLoadoutIds: [...nextLoadoutIds],
    },
  };
}

export type EquipCosmeticResult =
  | { ok: true; nextWallet: StampWallet }
  | { ok: false; reason: 'invalid_or_unowned' };

export function equipCosmetic(
  wallet: StampWallet,
  slot: CosmeticSlot,
  itemId: string | null,
): EquipCosmeticResult {
  if (itemId !== null) {
    if (!wallet.ownedItemIds.includes(itemId) || !isCosmeticSlotItem(itemId, slot)) {
      return { ok: false, reason: 'invalid_or_unowned' };
    }
  }
  const next = { ...wallet };
  switch (slot) {
    case 'card_surface':
      next.equippedCardSurfaceId = itemId;
      break;
    case 'card_back':
      next.equippedCardBackId = itemId;
      break;
    case 'victory_motion':
      next.equippedVictoryMotionId = itemId;
      break;
    case 'bid_cutin':
      next.equippedBidCutinId = itemId;
      break;
    case 'deputy_reveal':
      next.equippedDeputyRevealId = itemId;
      break;
    case 'role_card':
      next.equippedRoleCardEffectId = itemId;
      break;
  }
  return { ok: true, nextWallet: next };
}

export interface PendingPointClaim {
  uid: string;
  matchKey: string;
  mode: 'com' | 'ranked' | 'friend';
  myPlacement: number;
  createdAt: number;
}

export const PENDING_POINT_CLAIMS_STORAGE_KEY = 'nap_pending_point_claims_v1';
const MAX_PENDING_POINT_CLAIMS = 50;

export function enqueuePendingPointClaim(
  queue: readonly PendingPointClaim[],
  item: PendingPointClaim,
): PendingPointClaim[] {
  const uid = (item.uid || '').trim();
  const matchKey = (item.matchKey || '').trim();
  if (!uid || !matchKey) return [...queue];
  const exists = queue.some(entry => entry.uid === uid && entry.matchKey === matchKey);
  if (exists) return [...queue];
  return [...queue, { ...item, uid, matchKey }].slice(-MAX_PENDING_POINT_CLAIMS);
}

export function removePendingPointClaim(
  queue: readonly PendingPointClaim[],
  uid: string,
  matchKey: string,
): PendingPointClaim[] {
  return queue.filter(entry => !(entry.uid === uid && entry.matchKey === matchKey));
}

export function loadPendingPointClaims(storage?: Storage | null): PendingPointClaim[] {
  const target = storage !== undefined ? storage : (typeof localStorage !== 'undefined' ? localStorage : null);
  if (!target) return [];
  try {
    const raw = target.getItem(PENDING_POINT_CLAIMS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (x): x is PendingPointClaim =>
          Boolean(x) &&
          typeof x.uid === 'string' &&
          x.uid.length > 0 &&
          typeof x.matchKey === 'string' &&
          x.matchKey.length > 0 &&
          (x.mode === 'com' || x.mode === 'ranked' || x.mode === 'friend') &&
          Number.isInteger(x.myPlacement) &&
          x.myPlacement >= 1 &&
          x.myPlacement <= 5,
      )
      .slice(-MAX_PENDING_POINT_CLAIMS);
  } catch {
    return [];
  }
}

export function savePendingPointClaims(
  queue: readonly PendingPointClaim[],
  storage?: Storage | null,
): void {
  const target = storage !== undefined ? storage : (typeof localStorage !== 'undefined' ? localStorage : null);
  if (!target) return;
  try {
    if (queue.length === 0) {
      target.removeItem(PENDING_POINT_CLAIMS_STORAGE_KEY);
    } else {
      target.setItem(PENDING_POINT_CLAIMS_STORAGE_KEY, JSON.stringify(queue.slice(-MAX_PENDING_POINT_CLAIMS)));
    }
  } catch {}
}

