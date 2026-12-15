import {
  GACHA_CATALOG,
  GACHA_RARITY_BASE_WEIGHTS,
  type GachaCatalogItem,
  type GachaCategory,
  type GachaRarity,
} from './stampShop.ts';

export interface RemainingGachaPool {
  remainingItems: GachaCatalogItem[];
  totalCount: number;
  ownedCount: number;
  remainingCount: number;
  isComplete: boolean;
  byRarity: Record<GachaRarity, GachaCatalogItem[]>;
}

export interface GachaProbabilitySummary {
  remainingCount: number;
  totalCount: number;
  isComplete: boolean;
  rarityRates: Record<GachaRarity, { remaining: number; total: number; probabilityPct: number }>;
  categoryRates: Record<GachaCategory, { remaining: number; total: number; probabilityPct: number }>;
  perItemPctById: Record<string, number>;
}

const RARITIES: readonly GachaRarity[] = ['normal', 'rare', 'jackpot', 'ultra_rare'];
const CATEGORIES: readonly GachaCategory[] = [
  'stamp',
  'stamp_variant',
  'card_surface',
  'card_back',
  'victory_motion',
  'bid_cutin',
  'deputy_reveal',
  'role_card',
];

export function computeRemainingGachaPool(ownedItemIds: readonly string[]): RemainingGachaPool {
  const ownedSet = new Set(ownedItemIds);
  const byRarity: Record<GachaRarity, GachaCatalogItem[]> = {
    normal: [],
    rare: [],
    jackpot: [],
    ultra_rare: [],
  };
  const remainingItems: GachaCatalogItem[] = [];

  for (const item of GACHA_CATALOG) {
    if (!ownedSet.has(item.id)) {
      remainingItems.push(item);
      byRarity[item.rarity].push(item);
    }
  }

  return {
    remainingItems,
    totalCount: GACHA_CATALOG.length,
    ownedCount: GACHA_CATALOG.length - remainingItems.length,
    remainingCount: remainingItems.length,
    isComplete: remainingItems.length === 0,
    byRarity,
  };
}

/**
 * Computes live probabilities over remaining unowned items so total = 100% whenever > 0 items remain.
 * Uses remaining-tier normalization over base weights (通常 70 / レア 24 / 大当たり 5 / ウルトラレア 1).
 */
export function computeGachaProbabilities(ownedItemIds: readonly string[]): GachaProbabilitySummary {
  const pool = computeRemainingGachaPool(ownedItemIds);

  const totalByRarity: Record<GachaRarity, number> = { normal: 0, rare: 0, jackpot: 0, ultra_rare: 0 };
  const totalByCategory: Record<GachaCategory, number> = {
    stamp: 0,
    stamp_variant: 0,
    card_surface: 0,
    card_back: 0,
    victory_motion: 0,
    bid_cutin: 0,
    deputy_reveal: 0,
    role_card: 0,
  };
  const remainingCountByCategory: Record<GachaCategory, number> = {
    stamp: 0,
    stamp_variant: 0,
    card_surface: 0,
    card_back: 0,
    victory_motion: 0,
    bid_cutin: 0,
    deputy_reveal: 0,
    role_card: 0,
  };

  for (const item of GACHA_CATALOG) {
    totalByRarity[item.rarity]++;
    totalByCategory[item.category]++;
  }

  let activeWeightSum = 0;
  for (const r of RARITIES) {
    if (pool.byRarity[r].length > 0) {
      activeWeightSum += GACHA_RARITY_BASE_WEIGHTS[r];
    }
  }

  const rarityRates: GachaProbabilitySummary['rarityRates'] = {
    normal: { remaining: pool.byRarity.normal.length, total: totalByRarity.normal, probabilityPct: 0 },
    rare: { remaining: pool.byRarity.rare.length, total: totalByRarity.rare, probabilityPct: 0 },
    jackpot: { remaining: pool.byRarity.jackpot.length, total: totalByRarity.jackpot, probabilityPct: 0 },
    ultra_rare: { remaining: pool.byRarity.ultra_rare.length, total: totalByRarity.ultra_rare, probabilityPct: 0 },
  };

  const perItemPctById: Record<string, number> = {};
  const categoryPctAccum: Record<GachaCategory, number> = {
    stamp: 0,
    stamp_variant: 0,
    card_surface: 0,
    card_back: 0,
    victory_motion: 0,
    bid_cutin: 0,
    deputy_reveal: 0,
    role_card: 0,
  };

  if (activeWeightSum > 0) {
    for (const r of RARITIES) {
      const tierItems = pool.byRarity[r];
      if (tierItems.length === 0) continue;
      const tierPct = (GACHA_RARITY_BASE_WEIGHTS[r] / activeWeightSum) * 100;
      rarityRates[r].probabilityPct = tierPct;
      const eachPct = tierPct / tierItems.length;
      for (const item of tierItems) {
        perItemPctById[item.id] = eachPct;
        categoryPctAccum[item.category] += eachPct;
        remainingCountByCategory[item.category]++;
      }
    }
  }

  const categoryRates = {} as GachaProbabilitySummary['categoryRates'];
  for (const cat of CATEGORIES) {
    categoryRates[cat] = {
      remaining: remainingCountByCategory[cat],
      total: totalByCategory[cat],
      probabilityPct: categoryPctAccum[cat],
    };
  }

  return {
    remainingCount: pool.remainingCount,
    totalCount: pool.totalCount,
    isComplete: pool.isComplete,
    rarityRates,
    categoryRates,
    perItemPctById,
  };
}

/**
 * Draws 1 unowned item uniformly within the selected rarity tier (no duplicates, no pity).
 */
export function drawSingleGachaItem(
  ownedItemIds: readonly string[],
  rng: () => number = Math.random,
): GachaCatalogItem | null {
  const pool = computeRemainingGachaPool(ownedItemIds);
  if (pool.isComplete) return null;

  const activeTiers = RARITIES.filter(r => pool.byRarity[r].length > 0);
  const weightSum = activeTiers.reduce((acc, r) => acc + GACHA_RARITY_BASE_WEIGHTS[r], 0);
  if (weightSum <= 0) return null;

  const r1 = Math.min(0.999999999999, Math.max(0, rng()));
  let cursor = r1 * weightSum;
  let pickedRarity: GachaRarity = activeTiers[activeTiers.length - 1];
  for (const r of activeTiers) {
    cursor -= GACHA_RARITY_BASE_WEIGHTS[r];
    if (cursor < 0) {
      pickedRarity = r;
      break;
    }
  }

  const candidates = pool.byRarity[pickedRarity];
  const r2 = Math.min(0.999999999999, Math.max(0, rng()));
  const idx = Math.floor(r2 * candidates.length);
  return candidates[idx] ?? candidates[0] ?? null;
}
