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
  GACHA_ONLY_STAMP_IDS,
  GACHA_PULL_COST,
  GACHA_TOTAL_ITEMS,
  RANKED_FIRST_POINTS,
  RANKED_SECOND_POINTS,
  RANKED_THIRD_POINTS,
  SHOP_STAMPS,
  STAMP_LOADOUT_MAX,
  findGachaItemById,
} from './stampShop.ts';

test('economy constants enforce gacha-only distribution with 331 total items', () => {
  assert.equal(RANKED_FIRST_POINTS, 300);
  assert.equal(RANKED_SECOND_POINTS, 200);
  assert.equal(RANKED_THIRD_POINTS, 100);
  assert.equal(COM_WIN_POINTS, 100);
  assert.equal(FRIEND_WIN_POINTS, 100);
  assert.equal(GACHA_PULL_COST, 100);
  assert.equal(STAMP_LOADOUT_MAX, 4);
  assert.equal(GACHA_TOTAL_ITEMS, 331);
});

test('stamps match exact 4 starter free + 21 gacha-only = 25 total', () => {
  assert.equal(SHOP_STAMPS.length, 25);
  assert.equal(FREE_STAMP_IDS.length, 4);
  assert.equal(GACHA_ONLY_STAMP_IDS.length, 21);

  for (const entry of SHOP_STAMPS) {
    assert.equal(entry.gachaOnly, !entry.isStarterFree);
    if (entry.gachaOnly) {
      const gachaItem = findGachaItemById(entry.stamp.id);
      assert.ok(gachaItem, `Missing gacha catalog entry for ${entry.stamp.id}`);
      assert.equal(gachaItem.category, 'stamp');
    }
  }
  const uniqueIds = new Set(BANKARA_STAMPS.map(s => s.id));
  const uniqueTexts = new Set(BANKARA_STAMPS.map(s => s.text));
  assert.equal(uniqueIds.size, 25);
  assert.equal(uniqueTexts.size, 25);
});

test('331-item gacha catalog has exact category & rarity breakdowns with unique safe IDs', () => {
  assert.equal(GACHA_CATALOG.length, 331);

  const byCategory: Record<string, { normal: number; rare: number; jackpot: number; total: number }> = {};
  const idSet = new Set<string>();
  const idRe = /^[a-zA-Z0-9_-]+$/;

  const bannedTerms = ['降臨', '凱旋', '蒼天', '覇王', '紫電', '轟天', '一閃', '宣誓', '勅令', '覇気', '覇道', '天啓', '覇者', '美学', '最高峰', '荘厳'];

  for (const item of GACHA_CATALOG) {
    assert.ok(idRe.test(item.id), `Invalid ID format: ${item.id}`);
    assert.equal(idSet.has(item.id), false, `Duplicate ID: ${item.id}`);
    idSet.add(item.id);
    assert.equal(findGachaItemById(item.id)?.id, item.id);
    assert.ok(item.name.length > 0);
    for (const term of bannedTerms) {
      assert.equal(item.name.includes(term), false, `Banned term "${term}" in item.name: ${item.name}`);
      assert.equal(item.description.includes(term), false, `Banned term "${term}" in item.description: ${item.description}`);
    }
    if (item.category !== 'stamp' && item.category !== 'stamp_variant') {
      assert.equal(item.name.includes('！'), false, `Banned exclamation mark in cosmetic name: ${item.name}`);
      assert.notEqual(item.artKey, 'crest_crown');
      assert.equal(item.artKey?.startsWith('banner_') ?? false, false);
    }

    if (!byCategory[item.category]) {
      byCategory[item.category] = { normal: 0, rare: 0, jackpot: 0, total: 0 };
    }
    byCategory[item.category][item.rarity]++;
    byCategory[item.category].total++;
  }

  assert.deepEqual(byCategory.stamp, { normal: 13, rare: 6, jackpot: 2, total: 21 });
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
  assert.equal(totalNormal, 199);
  assert.equal(totalRare, 99);
  assert.equal(totalJackpot, 33);
});
