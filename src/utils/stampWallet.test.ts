import test from 'node:test';
import assert from 'node:assert/strict';
import { FREE_STAMP_IDS } from './rankedHelpers.ts';
import {
  applyGachaPull,
  applyMatchReward,
  applyStampPurchase,
  canSendStamp,
  computeMatchPointReward,
  createInitialStampWallet,
  equipCosmetic,
  normalizeStampWallet,
  updateStampLoadout,
} from './stampWallet.ts';

test('computeMatchPointReward respects ranked/friend/com placements, guests, and abandons', () => {
  assert.equal(computeMatchPointReward({ mode: 'ranked', myPlacement: 1 }), 100);
  assert.equal(computeMatchPointReward({ mode: 'ranked', myPlacement: 2 }), 50);
  assert.equal(computeMatchPointReward({ mode: 'ranked', myPlacement: 3 }), 0);
  assert.equal(computeMatchPointReward({ mode: 'ranked', myPlacement: 5 }), 0);

  assert.equal(computeMatchPointReward({ mode: 'com', myPlacement: 1 }), 50);
  assert.equal(computeMatchPointReward({ mode: 'com', myPlacement: 2 }), 0);

  assert.equal(computeMatchPointReward({ mode: 'friend', myPlacement: 1 }), 50);
  assert.equal(computeMatchPointReward({ mode: 'friend', myPlacement: 2 }), 0);

  assert.equal(computeMatchPointReward({ mode: 'ranked', myPlacement: 1, abandoned: true }), 0);
  assert.equal(computeMatchPointReward({ mode: 'com', myPlacement: 1, abandoned: true }), 0);
  assert.equal(computeMatchPointReward({ mode: 'ranked', myPlacement: 1, isGuest: true }), 0);
  assert.equal(computeMatchPointReward({ mode: 'friend', myPlacement: 1, isGuest: true }), 0);
});

test('applyMatchReward is idempotent per matchKey', () => {
  const w0 = createInitialStampWallet('user-1');
  const r1 = applyMatchReward(w0, {
    matchKey: 'online-match-abc',
    mode: 'ranked',
    myPlacement: 1,
  });
  assert.equal(r1.grantedPoints, 100);
  assert.equal(r1.alreadyClaimed, false);
  assert.equal(r1.nextWallet.points, 100);

  const r2 = applyMatchReward(r1.nextWallet, {
    matchKey: 'online-match-abc',
    mode: 'ranked',
    myPlacement: 1,
  });
  assert.equal(r2.grantedPoints, 0);
  assert.equal(r2.alreadyClaimed, true);
  assert.equal(r2.nextWallet.points, 100);
});

test('stamp purchase enforces 300pt cost, ownership, and rejects duplicate/free stamps', () => {
  let w = createInitialStampWallet('user-1');
  const poor = applyStampPurchase(w, 'nishuu');
  assert.equal(poor.ok, false);
  if (!poor.ok) assert.equal(poor.reason, 'insufficient_points');

  w = { ...w, points: 350 };
  const freeAttempt = applyStampPurchase(w, 'hello');
  assert.equal(freeAttempt.ok, false);

  const bought = applyStampPurchase(w, 'nishuu');
  assert.equal(bought.ok, true);
  if (bought.ok) {
    assert.equal(bought.cost, 300);
    assert.equal(bought.nextWallet.points, 50);
    assert.ok(bought.nextWallet.ownedStampIds.includes('nishuu'));
    const dup = applyStampPurchase(bought.nextWallet, 'nishuu');
    assert.equal(dup.ok, false);
    if (!dup.ok) assert.equal(dup.reason, 'already_owned');
  }
});

test('4-slot stamp loadout enforces ownership, limit <= 4, no duplicates, and match-lock', () => {
  let w = createInitialStampWallet('user-1');
  assert.deepEqual(w.stampLoadoutIds, [...FREE_STAMP_IDS]);

  // Empty loadout (0 slots) is allowed
  const emptyRes = updateStampLoadout(w, []);
  assert.equal(emptyRes.ok, true);
  assert.equal(canSendStamp(emptyRes.ok ? emptyRes.nextWallet : w, 'hello'), false);

  // Exceeding 4 slots fails
  w = { ...w, ownedStampIds: [...FREE_STAMP_IDS, 'nishuu'] };
  const fiveRes = updateStampLoadout(w, ['hello', 'thanks', 'yoroshiku', 'otsukare', 'nishuu']);
  assert.equal(fiveRes.ok, false);
  if (!fiveRes.ok) assert.equal(fiveRes.reason, 'exceeds_limit');

  // Unowned stamp fails
  const unownedRes = updateStampLoadout(w, ['make']);
  assert.equal(unownedRes.ok, false);
  if (!unownedRes.ok) assert.equal(unownedRes.reason, 'invalid_or_unowned');

  // Locked during active match
  const lockedRes = updateStampLoadout(w, ['hello', 'nishuu'], { isMatchActive: true });
  assert.equal(lockedRes.ok, false);
  if (!lockedRes.ok) assert.equal(lockedRes.reason, 'locked_during_match');

  // Valid swap
  const okRes = updateStampLoadout(w, ['hello', 'nishuu', 'thanks', 'yoroshiku']);
  assert.equal(okRes.ok, true);
  if (okRes.ok) {
    assert.equal(canSendStamp(okRes.nextWallet, 'nishuu'), true);
    assert.equal(canSendStamp(okRes.nextWallet, 'otsukare'), false);
  }
});

test('gacha pull + cosmetic equip + normalization enforce ownership & category safety', () => {
  let w = createInitialStampWallet('user-1');
  w = { ...w, points: 250 };
  const pull1 = applyGachaPull(w, () => 0.12);
  assert.equal(pull1.ok, true);
  if (!pull1.ok) return;
  assert.equal(pull1.nextWallet.points, 150);
  assert.equal(pull1.nextWallet.ownedItemIds.length, 1);

  // Inject known surface & card back to test equipping + mismatched category rejection
  const testW = normalizeStampWallet(
    {
      ...pull1.nextWallet,
      ownedItemIds: [...pull1.nextWallet.ownedItemIds, 'cs_01', 'cb_01'],
      equippedCardSurfaceId: 'cb_01', // wrong slot -> normalized away!
      equippedCardBackId: 'cb_99', // non-existent -> normalized away!
    },
    'user-1',
  );
  assert.equal(testW.equippedCardSurfaceId, null);
  assert.equal(testW.equippedCardBackId, null);

  const equipGood = equipCosmetic(testW, 'card_surface', 'cs_01');
  assert.equal(equipGood.ok, true);
  if (equipGood.ok) assert.equal(equipGood.nextWallet.equippedCardSurfaceId, 'cs_01');

  const equipWrongSlot = equipCosmetic(testW, 'card_back', 'cs_01');
  assert.equal(equipWrongSlot.ok, false);
});
