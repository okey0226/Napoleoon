import test from 'node:test';
import assert from 'node:assert/strict';
import {
  TURN_FREE_SECONDS,
  TURN_BANK_SECONDS,
  AUCTION_IDLE_SECONDS,
  ALL_LAST_CONFIRM_TIMEOUT_MS,
  COM_AUCTION_EXTRA_DELAY_MS,
  hasMatchTimeLimit,
  getAuctionIdleLimitSeconds,
  getAllLastConfirmTimeoutMs,
  computeTurnTimerState,
  consumeTurnBank,
  computeAuctionIdleRemaining,
  computeComAuctionDelayMs,
} from './timers.ts';

test('Ranked match timer uses relaxed 10+35s policy, preserves bank on fast actions, and drains bank after 10s', () => {
  assert.equal(TURN_FREE_SECONDS, 10);
  assert.equal(TURN_BANK_SECONDS, 35);

  // Start of turn
  const t0 = computeTurnTimerState(0, TURN_FREE_SECONDS, TURN_BANK_SECONDS);
  assert.equal(t0.freeLeft, 10);
  assert.equal(t0.bankLeft, 35);
  assert.equal(t0.inBank, false);
  assert.equal(t0.expired, false);

  // Acting at 6.2s stays inside 10s free time -> reserve bank untouched
  const t6 = computeTurnTimerState(6.2, TURN_FREE_SECONDS, TURN_BANK_SECONDS);
  assert.equal(t6.freeLeft, 4);
  assert.equal(t6.bankLeft, 35);
  assert.equal(t6.inBank, false);
  assert.equal(consumeTurnBank(6.2, TURN_FREE_SECONDS, TURN_BANK_SECONDS), 35);

  // Thinking for 14.5s consumes 4.5s from bank -> 30.5s left (displays 31)
  const t14 = computeTurnTimerState(14.5, TURN_FREE_SECONDS, TURN_BANK_SECONDS);
  assert.equal(t14.freeLeft, 0);
  assert.equal(t14.bankLeft, 31);
  assert.equal(t14.inBank, true);
  assert.equal(t14.expired, false);
  assert.equal(consumeTurnBank(14.5, TURN_FREE_SECONDS, TURN_BANK_SECONDS), 30.5);

  // Exhausting free + bank (45s total) expires cleanly
  const tEnd = computeTurnTimerState(45, TURN_FREE_SECONDS, TURN_BANK_SECONDS);
  assert.equal(tEnd.freeLeft, 0);
  assert.equal(tEnd.bankLeft, 0);
  assert.equal(tEnd.expired, true);
});

test('Ranked auction no-bid timer counts down cleanly over 30s and expires at 30s for 流局', () => {
  assert.equal(AUCTION_IDLE_SECONDS, 30);

  const start = computeAuctionIdleRemaining(0, AUCTION_IDLE_SECONDS);
  assert.equal(start.secondsLeft, 30);
  assert.equal(start.expired, false);
  assert.equal(start.barFraction, 1);

  const mid = computeAuctionIdleRemaining(24.3, AUCTION_IDLE_SECONDS);
  assert.equal(mid.secondsLeft, 6);
  assert.equal(mid.expired, false);

  const end = computeAuctionIdleRemaining(30, AUCTION_IDLE_SECONDS);
  assert.equal(end.secondsLeft, 0);
  assert.equal(end.expired, true);
  assert.equal(end.barFraction, 0);
});

test('Match timer policy: Ranked enforces relaxed limits, while Friend and COM matches have zero time limits', () => {
  assert.equal(hasMatchTimeLimit('ranked'), true);
  assert.equal(hasMatchTimeLimit('friend'), false);
  assert.equal(hasMatchTimeLimit('com'), false);
  assert.equal(hasMatchTimeLimit(null), false);

  assert.equal(getAuctionIdleLimitSeconds('ranked'), AUCTION_IDLE_SECONDS);
  assert.equal(getAuctionIdleLimitSeconds('friend'), 0);
  assert.equal(getAuctionIdleLimitSeconds('com'), 0);

  assert.equal(ALL_LAST_CONFIRM_TIMEOUT_MS, 30_000);
  assert.equal(getAllLastConfirmTimeoutMs('ranked'), 30_000);
  assert.equal(getAllLastConfirmTimeoutMs('friend'), 0);
  assert.equal(getAllLastConfirmTimeoutMs('com'), 0);
});

test('COM auction delay adds +2000ms human grace window in both normal and fast modes', () => {
  assert.equal(COM_AUCTION_EXTRA_DELAY_MS, 2000);
  // Normal mode (jitter = 0 -> exact floor, jitter = 0.999 -> ceiling)
  assert.equal(computeComAuctionDelayMs('NAP', false, 0), 2620);
  assert.equal(computeComAuctionDelayMs('DEPUTY', false, 0), 2820);
  assert.equal(computeComAuctionDelayMs('ALLIANCE', false, 0), 2980);
  assert.ok(computeComAuctionDelayMs('NAP', false, 0.5) >= 2620);
  assert.ok(computeComAuctionDelayMs('ALLIANCE', false, 0.99) < AUCTION_IDLE_SECONDS * 1000);
  // Fast mode still gives human >2s to stand before COM bids
  assert.equal(computeComAuctionDelayMs('NAP', true, 0), 2180);
  assert.equal(computeComAuctionDelayMs('DEPUTY', true, 0), 2240);
  assert.equal(computeComAuctionDelayMs('ALLIANCE', true, 0), 2300);
});
