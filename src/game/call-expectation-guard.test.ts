import test from 'node:test';
import assert from 'node:assert/strict';
import {
  RANKS,
  SUITS,
  cardById,
  defaultStrategy,
  type BidSuit,
  type Card,
} from './constants.ts';
import { chooseDeputyCall } from './ai-tactics.ts';

const ALL_CARD_IDS = new Set<string>(
  SUITS.flatMap(s => RANKS.map(r => `${s}${r}`)),
);

function cards(ids: string[]): Card[] {
  return ids.map(cardById);
}

function assertValidDeputyCall(
  chosen: Card,
  hand: readonly Card[],
  kitty: readonly Card[],
  label: string,
): void {
  assert.ok(chosen && typeof chosen.id === 'string', `${label}: chosen card must exist`);
  assert.ok(ALL_CARD_IDS.has(chosen.id), `${label}: ${chosen.id} must be a valid 52-card deck id`);
  assert.ok(
    !hand.some(c => c.id === chosen.id),
    `${label}: chosen ${chosen.id} must not be in Napoleon hand`,
  );
  assert.ok(
    !kitty.some(c => c.id === chosen.id),
    `${label}: chosen ${chosen.id} must not be in discarded kitty`,
  );
}

function makeRng(seed: number): () => number {
  let s = (seed >>> 0) || 1;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function generateRoleCompleteDeal(
  trump: Exclude<BidSuit, 'NT'>,
  seed: number,
): { hand: Card[]; kitty: Card[] } {
  const rng = makeRng(seed);
  const sameColor = trump === '♠' ? '♣' : trump === '♣' ? '♠' : trump === '♥' ? '♦' : '♥';
  const roleIds = Array.from(new Set(['♠A', `${trump}J`, `${sameColor}J`]));
  const excluded = new Set([...roleIds, '♥Q']);
  const pool = [...ALL_CARD_IDS].filter(id => !excluded.has(id));
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = pool[i];
    pool[i] = pool[j];
    pool[j] = tmp;
  }
  const handIds = [...roleIds, ...pool.slice(0, 10 - roleIds.length)];
  const kittyIds = pool.slice(10 - roleIds.length, 12 - roleIds.length);
  return {
    hand: cards(handIds),
    kitty: cards(kittyIds),
  };
}

test('§4-1: Role-complete hand without ♥Q never calls ♥Q at bid 17 or 18 (color contract)', () => {
  const hand = cards(['♠A', '♠J', '♣J', '♠K', '♠Q', '♠9', '♦A', '♦K', '♣A', '♥K']);
  const kitty = cards(['♣3', '♦4']);

  for (const bidNum of [17, 18] as const) {
    // Rollout disabled
    const noRollout = chooseDeputyCall(hand, kitty, '♠', 3, bidNum, {
      ...defaultStrategy(),
      disableCallRollout: true,
    } as any);
    assertValidDeputyCall(noRollout, hand, kitty, `bid=${bidNum} (no rollout)`);
    assert.notEqual(
      noRollout.id,
      '♥Q',
      `bid=${bidNum} without rollout must never call ♥Q (got ${noRollout.id})`,
    );

    // Default rollout path
    const withRollout = chooseDeputyCall(hand, kitty, '♠', 3, bidNum, defaultStrategy(), null, [], {
      seat: 0,
      rolloutBudgetMs: 90,
    });
    assertValidDeputyCall(withRollout, hand, kitty, `bid=${bidNum} (rollout)`);
    assert.notEqual(
      withRollout.id,
      '♥Q',
      `bid=${bidNum} with rollout must never call ♥Q (got ${withRollout.id})`,
    );
  }
});

test('§4-2: Role-complete hand without ♥Q never calls ♥Q across bids 13-16', () => {
  const hand = cards(['♠A', '♠J', '♣J', '♠K', '♠Q', '♠9', '♦A', '♦K', '♣A', '♥K']);
  const kitty = cards(['♣3', '♦4']);

  for (const bidNum of [13, 14, 15, 16] as const) {
    const call = chooseDeputyCall(hand, kitty, '♠', 3, bidNum, defaultStrategy(), null, [], {
      seat: 0,
      rolloutBudgetMs: 80,
    });
    assertValidDeputyCall(call, hand, kitty, `bid=${bidNum}`);
    assert.notEqual(call.id, '♥Q', `bid=${bidNum} must never call ♥Q (got ${call.id})`);
  }
});

test('§4-3: NT contract holding ♠A without ♥Q never calls ♥Q across bids 13-18', () => {
  const ntHand = cards(['♠A', '♠K', '♠Q', '♠9', '♦A', '♦K', '♣A', '♣K', '♥A', '♥K']);
  const ntKitty = cards(['♣4', '♦5']);

  for (const bidNum of [13, 15, 17, 18] as const) {
    const call = chooseDeputyCall(ntHand, ntKitty, 'NT', 3, bidNum, defaultStrategy(), null, [], {
      seat: 0,
      rolloutBudgetMs: 80,
    });
    assertValidDeputyCall(call, ntHand, ntKitty, `NT bid=${bidNum}`);
    assert.notEqual(call.id, '♥Q', `NT bid=${bidNum} must never call ♥Q (got ${call.id})`);
  }
});

test('§4-4: Missing core role cards still call the missing role card as before', () => {
  const kitty = cards(['♦3', '♣4']);

  // Missing 正J (♠J)
  const missingSeij = cards(['♠A', '♣J', '♠K', '♠Q', '♠9', '♦A', '♣A', '♥K', '♥7', '♦6']);
  const callSeij = chooseDeputyCall(missingSeij, kitty, '♠', 3, 17, defaultStrategy());
  assertValidDeputyCall(callSeij, missingSeij, kitty, 'missing 正J');
  assert.equal(callSeij.id, '♠J', `Missing 正J must call ♠J (got ${callSeij.id})`);

  // Missing 裏J (♣J)
  const missingUraj = cards(['♠A', '♠J', '♠K', '♠Q', '♠9', '♦A', '♣A', '♥K', '♥7', '♦6']);
  const callUraj = chooseDeputyCall(missingUraj, kitty, '♠', 3, 17, defaultStrategy());
  assertValidDeputyCall(callUraj, missingUraj, kitty, 'missing 裏J');
  assert.equal(callUraj.id, '♣J', `Missing 裏J must call ♣J (got ${callUraj.id})`);

  // Missing Mighty (♠A)
  const missingMighty = cards(['♥J', '♦J', '♥A', '♥K', '♥9', '♦A', '♣K', '♣8', '♠7', '♦6']);
  const callMighty = chooseDeputyCall(missingMighty, kitty, '♥', 3, 18, defaultStrategy());
  assertValidDeputyCall(callMighty, missingMighty, kitty, 'missing ♠A');
  assert.equal(callMighty.id, '♠A', `Missing ♠A must call ♠A (got ${callMighty.id})`);
});

test('§4-5: Disabling __CALL_EXPECTATION_GUARD restores legacy ♥Q selection at bid 18', () => {
  const hand = cards(['♠A', '♠J', '♣J', '♠K', '♠Q', '♠9', '♦A', '♦K', '♣A', '♥K']);
  const kitty = cards(['♣3', '♦4']);

  const prev = (globalThis as any).__CALL_EXPECTATION_GUARD;
  try {
    (globalThis as any).__CALL_EXPECTATION_GUARD = false;
    const legacyCall = chooseDeputyCall(hand, kitty, '♠', 3, 18, {
      ...defaultStrategy(),
      disableCallRollout: true,
    } as any);
    assertValidDeputyCall(legacyCall, hand, kitty, 'legacy switch disabled');
    assert.equal(
      legacyCall.id,
      '♥Q',
      `With __CALL_EXPECTATION_GUARD=false at bid 18, legacy ♥Q selection should return (got ${legacyCall.id})`,
    );
  } finally {
    if (prev === undefined) {
      delete (globalThis as any).__CALL_EXPECTATION_GUARD;
    } else {
      (globalThis as any).__CALL_EXPECTATION_GUARD = prev;
    }
  }

  // After cleanup, default guard is active again
  const guardedCall = chooseDeputyCall(hand, kitty, '♠', 3, 18, {
    ...defaultStrategy(),
    disableCallRollout: true,
  } as any);
  assertValidDeputyCall(guardedCall, hand, kitty, 'restored guard');
  assert.notEqual(guardedCall.id, '♥Q');
});

test('§5-5: Batch of 40 role-complete deals per bid (17 and 18) selects ♥Q 0 times', () => {
  const DEALS = 40;
  let count17 = 0;
  let count18 = 0;

  for (let i = 0; i < DEALS; i++) {
    const { hand, kitty } = generateRoleCompleteDeal('♠', 20261216 + i * 97);

    const c17 = chooseDeputyCall(hand, kitty, '♠', 3, 17, defaultStrategy(), null, [], {
      seat: 0,
      rolloutBudgetMs: 80,
    });
    assertValidDeputyCall(c17, hand, kitty, `batch17#${i}`);
    if (c17.id === '♥Q') count17++;

    const c18 = chooseDeputyCall(hand, kitty, '♠', 3, 18, defaultStrategy(), null, [], {
      seat: 0,
      rolloutBudgetMs: 80,
    });
    assertValidDeputyCall(c18, hand, kitty, `batch18#${i}`);
    if (c18.id === '♥Q') count18++;
  }

  assert.equal(count17, 0, `Expected 0/${DEALS} ♥Q calls at bid 17, got ${count17}`);
  assert.equal(count18, 0, `Expected 0/${DEALS} ♥Q calls at bid 18, got ${count18}`);
});
