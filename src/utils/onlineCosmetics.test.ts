import test from 'node:test';
import assert from 'node:assert/strict';
import {
  resolveAbandonedSeatsForMatch,
  resolveDeputyRevealIdForView,
  sanitizeEquippedCosmetics,
  toPublicPlayerCosmetics,
} from './onlineCosmetics.ts';
import { EFFECT_CUTIN_DURATION_MS } from '../components/EffectCutIn.tsx';
import { ROLE_CARD_EFFECT_DURATION_MS } from './roleCardEffect.ts';
import { VICTORY_MOTION_DURATION_MS } from '../components/VictoryMotion.tsx';

test('friend matches exclude all seats from abandon penalty even if disconnected or abandoned', () => {
  const seats = [
    { abandoned: true, disconnected: true },
    { abandoned: false, disconnected: true },
    { abandoned: false, disconnected: false },
    { abandoned: true, disconnected: false },
    { abandoned: false, disconnected: false },
  ];
  assert.deepEqual(resolveAbandonedSeatsForMatch('friend', seats), []);
  assert.deepEqual(resolveAbandonedSeatsForMatch('ranked', seats), [0, 1, 3]);
});

test('sanitizeEquippedCosmetics validates slot categories and rejects mismatched/unknown IDs', () => {
  const sanitized = sanitizeEquippedCosmetics({
    victoryMotionId: 'vm_01',
    bidCutinId: 'vm_02', // wrong slot
    deputyRevealId: 'dr_03',
    roleCardEffectId: 'unknown_id',
  });
  assert.deepEqual(sanitized, {
    victoryMotionId: 'vm_01',
    bidCutinId: null,
    deputyRevealId: 'dr_03',
    roleCardEffectId: null,
  });
});

test('toPublicPlayerCosmetics omits deputyRevealId and disables cosmetics for bots', () => {
  const raw = sanitizeEquippedCosmetics({
    victoryMotionId: 'vm_05',
    bidCutinId: 'bc_04',
    deputyRevealId: 'dr_02',
    roleCardEffectId: 'rc_03',
  });
  const pub = toPublicPlayerCosmetics(raw, false);
  assert.deepEqual(pub, {
    victoryMotionId: 'vm_05',
    bidCutinId: 'bc_04',
    roleCardEffectId: 'rc_03',
  });
  assert.equal('deputyRevealId' in (pub as object), false);
  assert.equal(toPublicPlayerCosmetics(raw, true), null);
});

test('resolveDeputyRevealIdForView never leaks deputyRevealId before revealedCall or for solo/bot', () => {
  const seats = [
    { bot: false, cosmetics: sanitizeEquippedCosmetics({ deputyRevealId: 'dr_01' }) },
    { bot: false, cosmetics: sanitizeEquippedCosmetics({ deputyRevealId: 'dr_02' }) },
    { bot: true, cosmetics: sanitizeEquippedCosmetics({ deputyRevealId: 'dr_03' }) },
  ];
  assert.equal(resolveDeputyRevealIdForView({ revealedCall: false, solo: false, deputy: 1 }, seats), null);
  assert.equal(resolveDeputyRevealIdForView({ revealedCall: true, solo: true, deputy: 1 }, seats), null);
  assert.equal(resolveDeputyRevealIdForView({ revealedCall: true, solo: false, deputy: 2 }, seats), null);
  assert.equal(resolveDeputyRevealIdForView({ revealedCall: true, solo: false, deputy: 1 }, seats), 'dr_02');
});

test('effect durations stay compact within v18 thresholds and support bankara ultra_rare effect IDs', () => {
  assert.ok(ROLE_CARD_EFFECT_DURATION_MS <= 800);
  assert.ok(EFFECT_CUTIN_DURATION_MS <= 1200);
  assert.ok(VICTORY_MOTION_DURATION_MS <= 2000);

  const bankaraSanitized = sanitizeEquippedCosmetics({
    victoryMotionId: 'vm_31',
    bidCutinId: 'bc_32',
    deputyRevealId: 'dr_27',
    roleCardEffectId: 'rc_21',
  });
  assert.deepEqual(bankaraSanitized, {
    victoryMotionId: 'vm_31',
    bidCutinId: 'bc_32',
    deputyRevealId: 'dr_27',
    roleCardEffectId: 'rc_21',
  });
});
