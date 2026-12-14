import test from 'node:test';
import assert from 'node:assert/strict';
import { GACHA_CATALOG } from './stampShop.ts';
import {
  computeGachaProbabilities,
  computeRemainingGachaPool,
  drawSingleGachaItem,
} from './gacha.ts';

test('initial gacha probabilities sum to 100% with exact 70/25/5 rarity weights', () => {
  const summary = computeGachaProbabilities([]);
  assert.equal(summary.remainingCount, 331);
  assert.equal(summary.totalCount, 331);
  assert.equal(summary.isComplete, false);
  assert.ok(Math.abs(summary.rarityRates.normal.probabilityPct - 70) < 1e-9);
  assert.ok(Math.abs(summary.rarityRates.rare.probabilityPct - 25) < 1e-9);
  assert.ok(Math.abs(summary.rarityRates.jackpot.probabilityPct - 5) < 1e-9);

  const catSum = Object.values(summary.categoryRates).reduce((acc, c) => acc + c.probabilityPct, 0);
  assert.ok(Math.abs(catSum - 100) < 1e-9);

  const itemSum = Object.values(summary.perItemPctById).reduce((acc, p) => acc + p, 0);
  assert.ok(Math.abs(itemSum - 100) < 1e-9);
});

test('remaining-pool normalization preserves 100% total when an entire rarity tier is exhausted', () => {
  const allNormalIds = GACHA_CATALOG.filter(i => i.rarity === 'normal').map(i => i.id);
  const summary = computeGachaProbabilities(allNormalIds);
  assert.equal(summary.remainingCount, 132); // 99 rare + 33 jackpot
  assert.equal(summary.rarityRates.normal.probabilityPct, 0);
  // 25 / (25 + 5) = 83.3333%, 5 / 30 = 16.6667%
  assert.ok(Math.abs(summary.rarityRates.rare.probabilityPct - (25 / 30) * 100) < 1e-9);
  assert.ok(Math.abs(summary.rarityRates.jackpot.probabilityPct - (5 / 30) * 100) < 1e-9);
  const catSum = Object.values(summary.categoryRates).reduce((acc, c) => acc + c.probabilityPct, 0);
  assert.ok(Math.abs(catSum - 100) < 1e-9);
});

test('drawing 331 times guarantees zero duplicates, leaves 31 unowned after 300 pulls, and returns null at 331', () => {
  const owned: string[] = [];
  const seen = new Set<string>();
  let seed = 1337;
  const rng = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };

  for (let i = 0; i < 300; i++) {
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
  assert.equal(seen.size, 331);
  assert.equal(computeRemainingGachaPool(owned).isComplete, true);
  assert.equal(drawSingleGachaItem(owned, rng), null);

  const emptySummary = computeGachaProbabilities(owned);
  assert.equal(emptySummary.isComplete, true);
  assert.equal(emptySummary.remainingCount, 0);
});
