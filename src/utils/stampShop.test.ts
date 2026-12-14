import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BANKARA_STAMPS,
  FREE_STAMP_IDS,
} from './rankedHelpers.ts';
import {
  COM_WIN_POINTS,
  FRIEND_WIN_POINTS,
  GACHA_CATALOG,
  GACHA_PULL_COST,
  GACHA_TOTAL_ITEMS,
  PURCHASABLE_STAMP_IDS,
  RANKED_FIRST_POINTS,
  RANKED_SECOND_POINTS,
  SHOP_STAMPS,
  STAMP_LOADOUT_MAX,
  STAMP_PRICE_POINTS,
  findGachaItemById,
} from './stampShop.ts';

test('economy constants match finalized v9 specifications', () => {
  assert.equal(RANKED_FIRST_POINTS, 100);
  assert.equal(RANKED_SECOND_POINTS, 50);
  assert.equal(COM_WIN_POINTS, 50);
  assert.equal(FRIEND_WIN_POINTS, 50);
  assert.equal(STAMP_PRICE_POINTS, 300);
  assert.equal(GACHA_PULL_COST, 100);
  assert.equal(STAMP_LOADOUT_MAX, 4);
  assert.equal(GACHA_TOTAL_ITEMS, 310);
});

test('shop stamps match exact 4 starter free + 21 paid (300pt) = 25 total', () => {
  assert.equal(SHOP_STAMPS.length, 25);
  assert.equal(FREE_STAMP_IDS.length, 4);
  assert.equal(PURCHASABLE_STAMP_IDS.length, 21);

  for (const entry of SHOP_STAMPS) {
    if (entry.isStarterFree) {
      assert.equal(entry.price, 0);
    } else {
      assert.equal(entry.price, 300);
    }
  }
  const uniqueIds = new Set(BANKARA_STAMPS.map(s => s.id));
  const uniqueTexts = new Set(BANKARA_STAMPS.map(s => s.text));
  assert.equal(uniqueIds.size, 25);
  assert.equal(uniqueTexts.size, 25);
});

test('310-item gacha catalog has exact category & rarity breakdowns with unique safe IDs', () => {
  assert.equal(GACHA_CATALOG.length, 310);

  const byCategory: Record<string, { normal: number; rare: number; jackpot: number; total: number }> = {};
  const idSet = new Set<string>();
  const idRe = /^[a-zA-Z0-9_-]+$/;

  for (const item of GACHA_CATALOG) {
    assert.ok(idRe.test(item.id), `Invalid ID format: ${item.id}`);
    assert.equal(idSet.has(item.id), false, `Duplicate ID: ${item.id}`);
    idSet.add(item.id);
    assert.equal(findGachaItemById(item.id)?.id, item.id);
    assert.ok(item.name.length > 0);
    assert.equal(item.name.includes('美学'), false);

    if (!byCategory[item.category]) {
      byCategory[item.category] = { normal: 0, rare: 0, jackpot: 0, total: 0 };
    }
    byCategory[item.category][item.rarity]++;
    byCategory[item.category].total++;
  }

  assert.deepEqual(byCategory.stamp_variant, { normal: 75, rare: 38, jackpot: 12, total: 125 });
  assert.deepEqual(byCategory.card_surface, { normal: 24, rare: 12, jackpot: 4, total: 40 });
  assert.deepEqual(byCategory.card_back, { normal: 24, rare: 12, jackpot: 4, total: 40 });
  assert.deepEqual(byCategory.victory_motion, { normal: 18, rare: 9, jackpot: 3, total: 30 });
  assert.deepEqual(byCategory.bid_cutin, { normal: 18, rare: 9, jackpot: 3, total: 30 });
  assert.deepEqual(byCategory.deputy_reveal, { normal: 15, rare: 7, jackpot: 3, total: 25 });
  assert.deepEqual(byCategory.role_card, { normal: 12, rare: 6, jackpot: 2, total: 20 });

  const totalNormal = Object.values(byCategory).reduce((s, c) => s + c.normal, 0);
  const totalRare = Object.values(byCategory).reduce((s, c) => s + c.rare, 0);
  const totalJackpot = Object.values(byCategory).reduce((s, c) => s + c.jackpot, 0);
  assert.equal(totalNormal, 186);
  assert.equal(totalRare, 93);
  assert.equal(totalJackpot, 31);
});
