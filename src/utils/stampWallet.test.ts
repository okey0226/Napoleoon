import test from 'node:test';
import assert from 'node:assert/strict';
import { FREE_STAMP_IDS } from './rankedHelpers.ts';
import {
  applyGachaPull,
  applyMatchReward,
  canSendStamp,
  computeMatchPointReward,
  createInitialStampWallet,
  enqueuePendingPointClaim,
  equipCosmetic,
  getEffectiveOwnedGachaIds,
  isStampIdOwnedByWallet,
  normalizeStampWallet,
  removePendingPointClaim,
  updateStampLoadout,
} from './stampWallet.ts';

test('computeMatchPointReward respects ranked (300/200/100/0), friend (100/0), com (100/0), ties, guests, and abandons', () => {
  assert.equal(computeMatchPointReward({ mode: 'ranked', myPlacement: 1 }), 300);
  assert.equal(computeMatchPointReward({ mode: 'ranked', myPlacement: 2 }), 200);
  assert.equal(computeMatchPointReward({ mode: 'ranked', myPlacement: 3 }), 100);
  assert.equal(computeMatchPointReward({ mode: 'ranked', myPlacement: 4 }), 0);
  assert.equal(computeMatchPointReward({ mode: 'ranked', myPlacement: 5 }), 0);

  // Shared tied placements receive full placement tier (no splitting)
  assert.equal(computeMatchPointReward({ mode: 'ranked', myPlacement: 1 }), 300);
  assert.equal(computeMatchPointReward({ mode: 'ranked', myPlacement: 3 }), 100);

  assert.equal(computeMatchPointReward({ mode: 'com', myPlacement: 1 }), 100);
  assert.equal(computeMatchPointReward({ mode: 'com', myPlacement: 2 }), 0);

  assert.equal(computeMatchPointReward({ mode: 'friend', myPlacement: 1 }), 100);
  assert.equal(computeMatchPointReward({ mode: 'friend', myPlacement: 2 }), 0);

  assert.equal(computeMatchPointReward({ mode: 'ranked', myPlacement: 1, abandoned: true }), 0);
  assert.equal(computeMatchPointReward({ mode: 'com', myPlacement: 1, abandoned: true }), 0);
  assert.equal(computeMatchPointReward({ mode: 'friend', myPlacement: 1, abandoned: true }), 0);
  assert.equal(computeMatchPointReward({ mode: 'ranked', myPlacement: 1, isGuest: true }), 0);
  assert.equal(computeMatchPointReward({ mode: 'friend', myPlacement: 1, isGuest: true }), 0);
  assert.equal(computeMatchPointReward({ mode: 'com', myPlacement: 1, isGuest: true }), 0);
});

test('applyMatchReward is idempotent per matchKey and pending point claims deduplicate cleanly', () => {
  const w0 = createInitialStampWallet('user-1');
  const r1 = applyMatchReward(w0, {
    matchKey: 'online-match-abc',
    mode: 'ranked',
    myPlacement: 1,
  });
  assert.equal(r1.grantedPoints, 300);
  assert.equal(r1.alreadyClaimed, false);
  assert.equal(r1.nextWallet.points, 300);

  const r2 = applyMatchReward(r1.nextWallet, {
    matchKey: 'online-match-abc',
    mode: 'ranked',
    myPlacement: 1,
  });
  assert.equal(r2.grantedPoints, 0);
  assert.equal(r2.alreadyClaimed, true);
  assert.equal(r2.nextWallet.points, 300);

  const r3 = applyMatchReward(r2.nextWallet, {
    matchKey: 'online-match-def',
    mode: 'ranked',
    myPlacement: 3,
  });
  assert.equal(r3.grantedPoints, 100);
  assert.equal(r3.nextWallet.points, 400);

  let q = enqueuePendingPointClaim([], {
    uid: 'user-1',
    matchKey: 'online-match-abc',
    mode: 'ranked',
    myPlacement: 1,
    createdAt: 1000,
  });
  q = enqueuePendingPointClaim(q, {
    uid: 'user-1',
    matchKey: 'online-match-abc',
    mode: 'ranked',
    myPlacement: 1,
    createdAt: 2000,
  });
  assert.equal(q.length, 1);
  q = removePendingPointClaim(q, 'user-1', 'online-match-abc');
  assert.equal(q.length, 0);
});

test('non-starter stamps unlock via gacha ownedItemIds and respect legacy ownedStampIds without duplicates', () => {
  let w = createInitialStampWallet('user-1');
  assert.equal(isStampIdOwnedByWallet(w, 'hello'), true);
  assert.equal(isStampIdOwnedByWallet(w, 'nishuu'), false);

  w = { ...w, ownedItemIds: ['nishuu'], ownedStampIds: [...FREE_STAMP_IDS, 'make'] };
  assert.equal(isStampIdOwnedByWallet(w, 'nishuu'), true);
  assert.equal(isStampIdOwnedByWallet(w, 'make'), true);
  const effective = getEffectiveOwnedGachaIds(w);
  assert.ok(effective.includes('nishuu'));
  assert.ok(effective.includes('make'));
});

test('4-slot stamp loadout enforces ownership, limit <= 4, no duplicates, and match-lock', () => {
  let w = createInitialStampWallet('user-1');
  assert.deepEqual(w.stampLoadoutIds, [...FREE_STAMP_IDS]);

  // Empty loadout (0 slots) is allowed
  const emptyRes = updateStampLoadout(w, []);
  assert.equal(emptyRes.ok, true);
  assert.equal(canSendStamp(emptyRes.ok ? emptyRes.nextWallet : w, 'hello'), false);

  // Exceeding 4 slots fails
  w = { ...w, ownedItemIds: ['nishuu'] };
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

test('initial wallet owns only 4 starter stamps, 0 gacha items (including rc_01), and all equipped IDs are null', () => {
  const init = createInitialStampWallet('fresh-user');
  assert.equal(init.points, 0);
  assert.deepEqual(init.ownedStampIds, [...FREE_STAMP_IDS]);
  assert.deepEqual(init.stampLoadoutIds, [...FREE_STAMP_IDS]);
  assert.deepEqual(init.ownedItemIds, []);
  assert.equal(init.equippedCardSurfaceId, null);
  assert.equal(init.equippedCardBackId, null);
  assert.equal(init.equippedVictoryMotionId, null);
  assert.equal(init.equippedBidCutinId, null);
  assert.equal(init.equippedDeputyRevealId, null);
  assert.equal(init.equippedRoleCardEffectId, null);

  // Equipping unowned basic role_card motif rc_01 or bankara items is rejected until unlocked via gacha
  assert.equal(equipCosmetic(init, 'role_card', 'rc_01').ok, false);
  assert.equal(equipCosmetic(init, 'role_card', 'rc_21').ok, false);
  assert.equal(equipCosmetic(init, 'victory_motion', 'vm_31').ok, false);
  assert.equal(equipCosmetic(init, 'bid_cutin', 'bc_31').ok, false);
  assert.equal(equipCosmetic(init, 'deputy_reveal', 'dr_26').ok, false);
  assert.equal(isStampIdOwnedByWallet(init, 'bankara_osu'), false);
  assert.equal(isStampIdOwnedByWallet(init, 'bankara_mai_1'), false);

  const withBankara = { ...init, ownedItemIds: ['bankara_osu', 'vm_31', 'bc_32', 'dr_27', 'rc_21'] };
  assert.equal(isStampIdOwnedByWallet(withBankara, 'bankara_osu'), true);
  assert.equal(equipCosmetic(withBankara, 'victory_motion', 'vm_31').ok, true);
  assert.equal(equipCosmetic(withBankara, 'role_card', 'rc_21').ok, true);
});
