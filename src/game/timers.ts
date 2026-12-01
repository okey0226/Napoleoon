export const TURN_FREE_SECONDS = 10;
export const TURN_BANK_SECONDS = 35;
export const AUCTION_IDLE_SECONDS = 30;
export const ALL_LAST_CONFIRM_TIMEOUT_MS = 30_000;
/** Extra 2-second grace delay before COM bots bid/approve in auctions so humans can act first. */
export const COM_AUCTION_EXTRA_DELAY_MS = 2000;

export type MatchTimerMode = 'ranked' | 'friend' | 'com';

/**
 * Only Ranked matches enforce turn/auction/confirmation time limits.
 * Friend matches and COM matches have no time limit.
 */
export function hasMatchTimeLimit(mode: MatchTimerMode | string | null | undefined): boolean {
  return mode === 'ranked';
}

export function getAuctionIdleLimitSeconds(mode: MatchTimerMode | string | null | undefined): number {
  return hasMatchTimeLimit(mode) ? AUCTION_IDLE_SECONDS : 0;
}

export function getAllLastConfirmTimeoutMs(mode: MatchTimerMode | string | null | undefined): number {
  return hasMatchTimeLimit(mode) ? ALL_LAST_CONFIRM_TIMEOUT_MS : 0;
}

export interface TurnTimerDisplay {
  freeLeft: number;
  bankLeft: number;
  totalLeft: number;
  inBank: boolean;
  expired: boolean;
  /** Fraction [0..1] for the active phase progress bar (free bar or bank bar). */
  barFraction: number;
}

/**
 * Mahjong Soul (雀魂)-style 10+35s turn timer computation for Ranked matches.
 * First consumes per-turn free seconds (10s), then drains the round reserve bank (35s).
 */
export function computeTurnTimerState(
  elapsedSec: number,
  freeSec: number = TURN_FREE_SECONDS,
  bankSec: number = TURN_BANK_SECONDS,
): TurnTimerDisplay {
  const safeElapsed = Math.max(0, Number.isFinite(elapsedSec) ? elapsedSec : 0);
  const safeFree = Math.max(0, freeSec);
  const safeBank = Math.max(0, bankSec);
  const totalLimit = safeFree + safeBank;

  if (safeElapsed >= totalLimit) {
    return {
      freeLeft: 0,
      bankLeft: 0,
      totalLeft: 0,
      inBank: true,
      expired: true,
      barFraction: 0,
    };
  }

  if (safeElapsed < safeFree) {
    const rawFree = safeFree - safeElapsed;
    return {
      freeLeft: Math.ceil(rawFree),
      bankLeft: Math.ceil(safeBank),
      totalLeft: Math.ceil(totalLimit - safeElapsed),
      inBank: false,
      expired: false,
      barFraction: safeFree > 0 ? Math.max(0, Math.min(1, rawFree / safeFree)) : 0,
    };
  }

  const bankUsed = safeElapsed - safeFree;
  const rawBank = Math.max(0, safeBank - bankUsed);
  const bankDenom = Math.max(TURN_BANK_SECONDS, safeBank);
  return {
    freeLeft: 0,
    bankLeft: Math.ceil(rawBank),
    totalLeft: Math.ceil(rawBank),
    inBank: true,
    expired: rawBank <= 0,
    barFraction: bankDenom > 0 ? Math.max(0, Math.min(1, rawBank / bankDenom)) : 0,
  };
}

/**
 * Updates the remaining reserve bank after a player finishes a turn.
 * Actions completed within `freeSec` preserve 100% of the reserve bank.
 */
export function consumeTurnBank(
  elapsedSec: number,
  freeSec: number = TURN_FREE_SECONDS,
  bankSec: number = TURN_BANK_SECONDS,
): number {
  const safeElapsed = Math.max(0, Number.isFinite(elapsedSec) ? elapsedSec : 0);
  const safeFree = Math.max(0, freeSec);
  const safeBank = Math.max(0, bankSec);
  const bankUsed = Math.max(0, safeElapsed - safeFree);
  return Math.max(0, Number((safeBank - bankUsed).toFixed(2)));
}

export interface AuctionIdleDisplay {
  secondsLeft: number;
  expired: boolean;
  barFraction: number;
}

/**
 * Computes remaining time on the no-bid auction -> 流局 (redeal) timer (30s in Ranked).
 */
export function computeAuctionIdleRemaining(
  elapsedSec: number,
  limitSec: number = AUCTION_IDLE_SECONDS,
): AuctionIdleDisplay {
  const safeElapsed = Math.max(0, Number.isFinite(elapsedSec) ? elapsedSec : 0);
  const safeLimit = Math.max(1, limitSec);
  const rawLeft = Math.max(0, safeLimit - safeElapsed);
  return {
    secondsLeft: Math.ceil(rawLeft),
    expired: safeElapsed >= safeLimit,
    barFraction: Math.max(0, Math.min(1, rawLeft / safeLimit)),
  };
}

/**
 * Computes organic COM auction delay (ms) with a +2000ms human grace window
 * so human players can inspect their hand and stand before COM bids.
 */
export function computeComAuctionDelayMs(
  role: 'NAP' | 'DEPUTY' | 'ALLIANCE' | string,
  fastMode: boolean,
  jitter: number = Math.random(),
): number {
  const clampedJitter = Math.max(0, Math.min(0.999999, Number.isFinite(jitter) ? jitter : 0));
  if (fastMode) {
    const base = role === 'NAP'
      ? 180 + Math.floor(clampedJitter * 280)
      : role === 'DEPUTY'
        ? 240 + Math.floor(clampedJitter * 340)
        : 300 + Math.floor(clampedJitter * 360);
    return base + COM_AUCTION_EXTRA_DELAY_MS;
  }
  const base = role === 'NAP'
    ? 620 + Math.floor(clampedJitter * 850)
    : role === 'DEPUTY'
      ? 820 + Math.floor(clampedJitter * 1050)
      : 980 + Math.floor(clampedJitter * 1150);
  return base + COM_AUCTION_EXTRA_DELAY_MS;
}
