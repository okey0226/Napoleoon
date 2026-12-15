import test from 'node:test';
import assert from 'node:assert/strict';
import { GACHA_CATALOG } from './stampShop.ts';
import {
  computeGachaProbabilities,
  computeRemainingGachaPool,
  drawSingleGachaItem,
} from './gacha.ts';

test('initial gacha probabilities sum to 100% with exact 70/24/5/1 rarity weights', () => {
  const summary = computeGachaProbabilities([]);
  assert.equal(summary.remainingCount, 362);
  assert.equal(summary.totalCount, 362);
  assert.equal(summary.isComplete, false);
  assert.ok(Math.abs(summary.rarityRates.normal.probabilityPct - 70) < 1e-9);
  assert.ok(Math.abs(summary.rarityRates.rare.probabilityPct - 24) < 1e-9);
  assert.ok(Math.abs(summary.rarityRates.jackpot.probabilityPct - 5) < 1e-9);
  assert.ok(Math.abs(summary.rarityRates.ultra_rare.probabilityPct - 1) < 1e-9);

  // Per-item rate hierarchy: normal > rare > jackpot > ultra_rare
  const perNormal = summary.perItemPctById[GACHA_CATALOG.find(i => i.rarity === 'normal')!.id];
  const perRare = summary.perItemPctById[GACHA_CATALOG.find(i => i.rarity === 'rare')!.id];
  const perJackpot = summary.perItemPctById[GACHA_CATALOG.find(i => i.rarity === 'jackpot')!.id];
  const perUltra = summary.perItemPctById[GACHA_CATALOG.find(i => i.rarity === 'ultra_rare')!.id];
  assert.ok(perNormal > perRare && perRare > perJackpot && perJackpot > perUltra);
  assert.ok(Math.abs(perUltra - (1 / 31)) < 1e-9);

  const catSum = Object.values(summary.categoryRates).reduce((acc, c) => acc + c.probabilityPct, 0);
  assert.ok(Math.abs(catSum - 100) < 1e-9);

  const itemSum = Object.values(summary.perItemPctById).reduce((acc, p) => acc + p, 0);
  assert.ok(Math.abs(itemSum - 100) < 1e-9);
});

test('remaining-pool normalization preserves 100% total when rarity tiers are exhausted', () => {
  const allNormalIds = GACHA_CATALOG.filter(i => i.rarity === 'normal').map(i => i.id);
  const summary = computeGachaProbabilities(allNormalIds);
  assert.equal(summary.remainingCount, 163); // 99 rare + 33 jackpot + 31 ultra_rare
  assert.equal(summary.rarityRates.normal.probabilityPct, 0);
  // Active weights: 24 + 5 + 1 = 30 -> 80% / 16.6667% / 3.3333%
  assert.ok(Math.abs(summary.rarityRates.rare.probabilityPct - (24 / 30) * 100) < 1e-9);
  assert.ok(Math.abs(summary.rarityRates.jackpot.probabilityPct - (5 / 30) * 100) < 1e-9);
  assert.ok(Math.abs(summary.rarityRates.ultra_rare.probabilityPct - (1 / 30) * 100) < 1e-9);
  const catSum = Object.values(summary.categoryRates).reduce((acc, c) => acc + c.probabilityPct, 0);
  assert.ok(Math.abs(catSum - 100) < 1e-9);

  // Only ultra_rare remaining -> 100% ultra_rare
  const nonUltra = GACHA_CATALOG.filter(i => i.rarity !== 'ultra_rare').map(i => i.id);
  const ultraOnly = computeGachaProbabilities(nonUltra);
  assert.equal(ultraOnly.remainingCount, 31);
  assert.ok(Math.abs(ultraOnly.rarityRates.ultra_rare.probabilityPct - 100) < 1e-9);
});

test('drawing 362 times guarantees zero duplicates, leaves 31 unowned after 331 pulls, and returns null at 362', () => {
  const owned: string[] = [];
  const seen = new Set<string>();
  let seed = 1337;
  const rng = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };

  for (let i = 0; i < 331; i++) {
    const item = drawSingleGachaItem(owned, rng);
    assert.ok(item !== null);
    assert.equal(seen.has(item.id), false);
    seen.add(item.id);
    owned.push(item.id);
  }
  assert.equal(computeRemainingGachaPool(owned).remainingCount, 31);

  for (let i = 0; i < 31; i++) {
    const item = drawSingleGachaItem(owned, rng);
    assert.ok(item !== null);
    assert.equal(seen.has(item.id), false);
    seen.add(item.id);
    owned.push(item.id);
  }
  assert.equal(seen.size, 362);
  assert.equal(computeRemainingGachaPool(owned).isComplete, true);
  assert.equal(drawSingleGachaItem(owned, rng), null);

  const emptySummary = computeGachaProbabilities(owned);
  assert.equal(emptySummary.isComplete, true);
  assert.equal(emptySummary.remainingCount, 0);
});
