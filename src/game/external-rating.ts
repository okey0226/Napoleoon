// external-rating.ts — Pure external rating, deterministic blunder detection & zero-sum projection
// Strictly external to Keiteki Napoleon scoring/win/placement rules: reads only match outcomes & trick logs.

import {
  FACE,
  HIGH_BID_BONUS_TABLE,
  MAX_ELITE_TROPHIES_PER_MATCH,
  PEAK_ADJUTANT_CREDIT,
  PEAK_AXIS_WEIGHT,
  RANKS,
  RATING_BASE,
  SCORE_RATE_MULTIPLIER,
  SOLO_HIGH_BID_BONUS,
  SUITS,
  appendMatchEliteTrophy,
  buildPeakTrophyCandidate,
  cardPowerCanonical,
  computeDeputyPeakAxisValue,
  computeHighBidBonusDeltas,
  computeNapoleonPeakAxisValue,
  computePeakAxisEvaluation,
  computePeakStandings,
  computeSoloHighBidBonuses,
  formatPeakAxisDisplayText,
  formatPeakDeclarationLabel,
  isElitePeakTrophy,
  isSameColorSuit,
  matchRatingChanges,
  normalizeEliteTrophies,
  normalizePeakTrophy,
  selectCareerEliteTrophies,
  selectCareerPeakTrophy,
  updateMatchPeakTrophy,
  validateHand10CardIds,
} from './constants.ts';
import type {
  BidSuit,
  Card,
  CareerEliteTrophyEntry,
  Contract,
  HighBidBonusRow,
  MatchRatingChange,
  PeakAxisSeatResult,
  PeakCumulativeStanding,
  PeakRole,
  PeakRoundInput,
  PeakTrophyShape,
  Rank,
  Suit,
  TrickEntry,
} from './constants.ts';

export {
  HIGH_BID_BONUS_TABLE,
  MAX_ELITE_TROPHIES_PER_MATCH,
  PEAK_ADJUTANT_CREDIT,
  PEAK_AXIS_WEIGHT,
  SOLO_HIGH_BID_BONUS,
  appendMatchEliteTrophy,
  buildPeakTrophyCandidate,
  computeDeputyPeakAxisValue,
  computeHighBidBonusDeltas,
  computeNapoleonPeakAxisValue,
  computePeakAxisEvaluation,
  computePeakStandings,
  computeSoloHighBidBonuses,
  formatPeakAxisDisplayText,
  formatPeakDeclarationLabel,
  isElitePeakTrophy,
  matchRatingChanges,
  normalizeEliteTrophies,
  normalizePeakTrophy,
  selectCareerEliteTrophies,
  selectCareerPeakTrophy,
  updateMatchPeakTrophy,
  validateHand10CardIds,
};
export type {
  CareerEliteTrophyEntry,
  HighBidBonusRow,
  MatchRatingChange,
  PeakAxisSeatResult,
  PeakCumulativeStanding,
  PeakRole,
  PeakRoundInput,
  PeakTrophyShape,
};

// ==========================================
// 1. Exact Declaration Rate Table (Zero-Sum per round)
// ==========================================
export interface DeclarationRateRow {
  readonly napoleon: number;
  readonly adjutant: number;
  readonly coalition: number;
}

export const DECLARATION_RATE_TABLE: Readonly<Record<number, DeclarationRateRow> & { lose: DeclarationRateRow }> = {
  13: { napoleon: 15, adjutant: 6, coalition: -7 },
  14: { napoleon: 27, adjutant: 9, coalition: -12 },
  15: { napoleon: 45, adjutant: 15, coalition: -20 },
  16: { napoleon: 72, adjutant: 24, coalition: -32 },
  17: { napoleon: 111, adjutant: 36, coalition: -49 },
  18: { napoleon: 168, adjutant: 54, coalition: -74 },
  19: { napoleon: 249, adjutant: 81, coalition: -110 },
  20: { napoleon: 366, adjutant: 114, coalition: -160 },
  lose: { napoleon: -6, adjutant: -3, coalition: 3 },
};

/** Per-match non-abandon rating delta cap (enforced with exact 5-player zero-sum projection). */
export const EXTERNAL_RATING_CAP = 80;

/** Fixed penalty per mathematically dominated blunder (-4 pt, compensated to same team). */
export const BLUNDER_PENALTY = 4;

/** Maximum blunder penalty per seat within a single round (prevents runaway stacking). */
export const BLUNDER_ROUND_CAP = 8;

/** Abandonment penalty applied outside the 5-seat zero-sum pool. */
export const ABANDON_PENALTY = -30;

// ==========================================
// 2. Deterministic Seeded RNG Hook (Phase 2 Duplicate Mode Foundation)
// ==========================================
export function hashSeedString(seed: string | number): number {
  const s = String(seed);
  let h = 2166136261 >>> 0;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

export function createSeededRng(seed: string | number): () => number {
  let state = (typeof seed === 'number' ? (seed >>> 0) : hashSeedString(seed)) | 0;
  return () => {
    state = (state + 0x6D2B79F5) | 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ==========================================
// 3. Round Declaration Delta Computation (Strict Zero-Sum)
// ==========================================
export interface RoundDeclarationInput {
  round: number;
  nap: number;
  deputy: number;
  solo: boolean;
  bid: number;
  suit: BidSuit;
  made: boolean;
  points: number;
  allTakeLoss?: boolean;
}

/**
 * Computes the exact 5-seat declaration rating delta for one completed round.
 * - Normal (with distinct deputy): napoleon + adjutant + 3 * coalition === 0
 * - Solo (no deputy / 4 coalition): napoleon = -4 * coalition, each coalition = coalition => sum === 0
 */
export function computeRoundDeclarationDeltas(input: RoundDeclarationInput): number[] {
  const deltas = [0, 0, 0, 0, 0];
  const nap = input.nap;
  if (!Number.isInteger(nap) || nap < 0 || nap > 4) return deltas;

  const isSolo = Boolean(input.solo) || input.deputy === nap || input.deputy < 0 || input.deputy > 4;
  const clampedBid = Math.max(13, Math.min(20, Math.round(Number(input.bid) || 13)));
  const row = input.made ? (DECLARATION_RATE_TABLE[clampedBid] ?? DECLARATION_RATE_TABLE[13]) : DECLARATION_RATE_TABLE.lose;

  if (isSolo) {
    // 1 Napoleon vs 4 Coalition: Napoleon shoulders -4 * coalition for exact zero-sum
    deltas[nap] = -4 * row.coalition;
    for (let s = 0; s < 5; s++) {
      if (s !== nap) deltas[s] = row.coalition;
    }
    return deltas;
  }

  deltas[nap] = row.napoleon;
  deltas[input.deputy] = row.adjutant;
  for (let s = 0; s < 5; s++) {
    if (s !== nap && s !== input.deputy) deltas[s] = row.coalition;
  }
  return deltas;
}

// ==========================================
// 4. Deterministic Blunder Detection & Same-Team Compensation
// ==========================================
export type BlunderType =
  | 'face-feed-losing-trick'
  | 'overtrump-ally-win'
  | 'unplayed-boss-card';

export interface PlayAuditStep {
  trickNo: number;
  turnIndex: number; // 0..4 within the trick
  seat: number;
  card: Card;
  legal: Card[];
  trickBefore: TrickEntry[];
  revealedCallBefore: boolean;
  /** Remaining unseen cards in the deck NOT yet played or in discarded kitty BEFORE this play. */
  unseenCardIdsBefore?: string[];
  /** Nap side points before this trick (for all-take avoidance guard). */
  napPointsBefore?: number;
  /** Alliance points (including allianceKittyPoints) before this trick. */
  alliancePointsBefore?: number;
}

export interface RoundBlunderInput {
  round: number;
  contract: Contract;
  made: boolean;
  steps: PlayAuditStep[];
  /** Cards remaining in each seat's hand when the round ended (for unplayed boss card check). */
  endingHands: Card[][];
  /** Discarded kitty cards (known out of play). */
  discardedKitty?: Card[];
}

export interface BlunderEvent {
  round: number;
  trickNo: number; // 1-indexed for human display (or 0 for end-of-round hold)
  seat: number;
  type: BlunderType;
  cardId: string;
  penalty: number; // negative (e.g. -4)
  compensations: Array<{ seat: number; amount: number }>;
  reason: string;
}

const isFaceCard = (c: Card): boolean => FACE.includes(c.rank);

function isRoleOrTrumpCard(contract: Contract, trickNo: number, card: Card, trickWithCard: TrickEntry[]): boolean {
  if (card.id === '♠A') return true;
  if (card.id === '♥Q' && trickWithCard.some(e => e.card.id === '♠A')) return true;
  if (contract.suit !== 'NT') {
    if (card.suit === contract.suit) return true;
    if (card.rank === 'J' && isSameColorSuit(card.suit, contract.suit)) return true;
  }
  // Same-2 is not a trump/mighty overtrump in standard sense, only check trump/role
  void trickNo;
  return false;
}

/**
 * Returns true if `mySeat` knows with 100% certainty (given `revealedCall`) that `otherSeat` is an ENEMY.
 */
function isConfirmedEnemy(contract: Contract, mySeat: number, otherSeat: number, revealedCall: boolean): boolean {
  if (mySeat === otherSeat) return false;
  const nap = contract.nap;
  const isSolo = Boolean(contract.solo) || contract.deputy === nap;
  const deputy = isSolo ? -1 : contract.deputy;

  if (mySeat === nap) {
    if (isSolo) return true;
    if (revealedCall) return otherSeat !== deputy;
    // Before reveal, Napoleon doesn't know which of the other 4 holds the call card -> no seat is 100% confirmed enemy
    return false;
  }

  if (!isSolo && mySeat === deputy) {
    // Deputy ALWAYS knows Napoleon is their partner and the other 3 seats are enemies!
    return otherSeat !== nap;
  }

  // Coalition seat
  if (otherSeat === nap) return true;
  if (!isSolo && revealedCall && otherSeat === deputy) return true;
  return false;
}

/**
 * Returns true if `mySeat` knows with 100% certainty (given `revealedCall`) that `otherSeat` is a TEAMMATE.
 */
function isConfirmedAlly(contract: Contract, mySeat: number, otherSeat: number, revealedCall: boolean): boolean {
  if (mySeat === otherSeat) return false;
  const nap = contract.nap;
  const isSolo = Boolean(contract.solo) || contract.deputy === nap;
  const deputy = isSolo ? -1 : contract.deputy;

  if (mySeat === nap) {
    return !isSolo && revealedCall && otherSeat === deputy;
  }
  if (!isSolo && mySeat === deputy) {
    return otherSeat === nap;
  }
  // Coalition seat: another non-nap seat is confirmed ally ONLY when solo or deputy is already revealed
  if (isSolo) return otherSeat !== nap;
  if (revealedCall) return otherSeat !== nap && otherSeat !== deputy;
  return false;
}

/**
 * Guard for 20-point All-Take Loss avoidance:
 * If contract.num < 20 and Napoleon side is trying to intentionally lose a face card to prevent
 * taking all 20 points (alliancePoints === 0), feeding a face card or ducking is legitimate!
 */
function isAllTakeAvoidanceContext(contract: Contract, mySeat: number, alliancePointsBefore?: number): boolean {
  if (contract.num >= 20) return false;
  const isSolo = Boolean(contract.solo) || contract.deputy === contract.nap;
  const isNapTeam = mySeat === contract.nap || (!isSolo && mySeat === contract.deputy);
  if (!isNapTeam) return false;
  return (alliancePointsBefore ?? 0) === 0;
}

/**
 * Checks whether the current winning card in `trickBefore` is mathematically unbeatable
 * by ANY card that could still be played in this trick (either 5th seat, or unbeatable boss against all unseen cards).
 */
function isCurrentWinnerUnbeatableByLaterSeats(
  contract: Contract,
  trickNo: number,
  trickBefore: TrickEntry[],
  turnIndex: number,
  unseenCardIdsBefore?: string[],
): boolean {
  // 5th seat (last to act): nobody plays after us!
  if (turnIndex === 4) return true;
  if (!trickBefore.length) return false;

  const curWinner = trickBefore.reduce((best, cur) =>
    cardPowerCanonical(contract, trickNo, cur.card, trickBefore) >
    cardPowerCanonical(contract, trickNo, best.card, trickBefore)
      ? cur
      : best,
  trickBefore[0]);

  const winCard = curWinner.card;
  const unseen = new Set(unseenCardIdsBefore ?? []);

  // ♥Q beating ♠A is absolute unbeatable (power 10000)
  if (winCard.id === '♥Q' && trickBefore.some(e => e.card.id === '♠A')) return true;

  // ♠A is unbeatable if ♥Q is NOT among unseen cards (already played/in our hand/discarded)
  if (winCard.id === '♠A') {
    return unseenCardIdsBefore !== undefined && !unseen.has('♥Q');
  }

  // Trump J is unbeatable if ♠A is not unseen
  if (contract.suit !== 'NT' && winCard.rank === 'J' && winCard.suit === contract.suit) {
    return unseenCardIdsBefore !== undefined && !unseen.has('♠A');
  }

  // Same-Color J is unbeatable if neither ♠A nor Trump J is unseen
  if (contract.suit !== 'NT' && winCard.rank === 'J' && isSameColorSuit(winCard.suit, contract.suit)) {
    const trumpJId = `${contract.suit}J`;
    return unseenCardIdsBefore !== undefined && !unseen.has('♠A') && !unseen.has(trumpJId);
  }

  return false;
}

/**
 * Identifies boss cards held by a coalition defender at round end:
 * - ♠A (Mighty)
 * - Trump J (正J)
 * - Same-Color J (裏J)
 * - Highest remaining trump card not yet played (when contract.suit !== 'NT')
 * Note: ♥Q alone is excluded because holding ♥Q waiting for ♠A is valid strategy.
 */
function isBossCardForHoldCheck(contract: Contract, card: Card, playedIds: Set<string>, discardedIds: Set<string>): boolean {
  if (card.id === '♠A') return true;
  if (contract.suit === 'NT') return false;
  if (card.rank === 'J' && card.suit === contract.suit) return true;
  if (card.rank === 'J' && isSameColorSuit(card.suit, contract.suit)) return true;

  // Check if this card is the highest remaining trump card (among all 52 minus played & discarded)
  if (card.suit === contract.suit) {
    const trumpSuit = contract.suit as Suit;
    // If Trump J or Same-Color J is still unplayed/undiscarded elsewhere, non-J trump isn't the absolute boss
    const trumpJId = `${trumpSuit}J`;
    if (!playedIds.has(trumpJId) && !discardedIds.has(trumpJId) && card.id !== trumpJId) return false;

    const myRankIdx = RANKS.indexOf(card.rank);
    for (let r = RANKS.length - 1; r > myRankIdx; r--) {
      const rank = RANKS[r] as Rank;
      if (rank === 'J') continue; // already checked above
      const higherId = `${trumpSuit}${rank}`;
      if (!playedIds.has(higherId) && !discardedIds.has(higherId)) {
        return false;
      }
    }
    return true;
  }
  return false;
}

function buildSameTeamCompensations(
  contract: Contract,
  offenderSeat: number,
  amount: number,
): Array<{ seat: number; amount: number }> {
  const nap = contract.nap;
  const isSolo = Boolean(contract.solo) || contract.deputy === nap;
  const deputy = isSolo ? -1 : contract.deputy;

  let recipients: number[] = [];
  if (isSolo) {
    if (offenderSeat === nap) {
      // Solo Napoleon has no teammate -> compensate the 4 opponents equally
      recipients = [0, 1, 2, 3, 4].filter(s => s !== nap);
    } else {
      // Coalition teammate compensation (other 3 coalition seats)
      recipients = [0, 1, 2, 3, 4].filter(s => s !== nap && s !== offenderSeat);
    }
  } else {
    if (offenderSeat === nap) {
      recipients = [deputy];
    } else if (offenderSeat === deputy) {
      recipients = [nap];
    } else {
      recipients = [0, 1, 2, 3, 4].filter(s => s !== nap && s !== deputy && s !== offenderSeat);
    }
  }

  if (recipients.length === 0) return [];
  const baseShare = Math.floor(amount / recipients.length);
  const remainder = amount - baseShare * recipients.length;
  return recipients.map((seat, idx) => ({
    seat,
    amount: baseShare + (idx < remainder ? 1 : 0),
  }));
}

/**
 * Mechanically detects mathematically dominated plays (0% black-box AI judgment)
 * and computes strict zero-sum same-team compensation deltas.
 */
export function detectRoundBlunders(input: RoundBlunderInput): {
  events: BlunderEvent[];
  deltas: number[];
} {
  const events: BlunderEvent[] = [];
  const deltas = [0, 0, 0, 0, 0];
  const penaltyUsedBySeat = [0, 0, 0, 0, 0];
  const { round, contract, made, steps, endingHands } = input;

  const recordBlunder = (
    seat: number,
    trickNoDisplay: number,
    type: BlunderType,
    cardId: string,
    reason: string,
  ) => {
    const remainingCap = BLUNDER_ROUND_CAP - penaltyUsedBySeat[seat];
    if (remainingCap <= 0) return;
    const pen = Math.min(BLUNDER_PENALTY, remainingCap);
    penaltyUsedBySeat[seat] += pen;
    const compensations = buildSameTeamCompensations(contract, seat, pen);
    if (compensations.length === 0) return;

    deltas[seat] -= pen;
    for (const comp of compensations) {
      deltas[comp.seat] += comp.amount;
    }
    events.push({
      round,
      trickNo: trickNoDisplay,
      seat,
      type,
      cardId,
      penalty: -pen,
      compensations,
      reason,
    });
  };

  // --- Rule 1 & Rule 2: Per-play audit during tricks ---
  for (const step of steps) {
    const { trickNo, turnIndex, seat, card, legal, trickBefore, revealedCallBefore } = step;
    if (turnIndex < 2 || !trickBefore.length || legal.length <= 1) continue;

    const curWinner = trickBefore.reduce((best, cur) =>
      cardPowerCanonical(contract, trickNo, cur.card, trickBefore) >
      cardPowerCanonical(contract, trickNo, best.card, trickBefore)
        ? cur
        : best,
    trickBefore[0]);

    const allTakeGuard = isAllTakeAvoidanceContext(contract, seat, step.alliancePointsBefore);

    // Check Rule 1: Feeding a face card into a guaranteed losing trick against confirmed enemy
    if (
      !allTakeGuard &&
      isFaceCard(card) &&
      isConfirmedEnemy(contract, seat, curWinner.seat, revealedCallBefore) &&
      isCurrentWinnerUnbeatableByLaterSeats(contract, trickNo, trickBefore, turnIndex, step.unseenCardIdsBefore)
    ) {
      const canWinWithAnyLegal = legal.some(c => {
        const trial = [...trickBefore, { seat, card: c }];
        const w = trial.reduce((best, cur) =>
          cardPowerCanonical(contract, trickNo, cur.card, trial) >
          cardPowerCanonical(contract, trickNo, best.card, trial)
            ? cur
            : best,
        trial[0]);
        return w.seat === seat;
      });

      const hasNonFaceLegal = legal.some(c => !isFaceCard(c));
      if (!canWinWithAnyLegal && hasNonFaceLegal) {
        recordBlunder(
          seat,
          trickNo + 1,
          'face-feed-losing-trick',
          card.id,
          `第${round}局 第${trickNo + 1}トリック：確定負けの場に数札を残して絵札（${card.id}）を献上`,
        );
        continue;
      }
    }

    // Check Rule 2: 5th seat overtrumping/crushing a confirmed ally's guaranteed winning trick
    if (
      turnIndex === 4 &&
      !allTakeGuard &&
      isConfirmedAlly(contract, seat, curWinner.seat, revealedCallBefore)
    ) {
      const trialPlayed = [...trickBefore, { seat, card }];
      const winnerWithPlayed = trialPlayed.reduce((best, cur) =>
        cardPowerCanonical(contract, trickNo, cur.card, trialPlayed) >
        cardPowerCanonical(contract, trickNo, best.card, trialPlayed)
          ? cur
          : best,
      trialPlayed[0]);

      if (winnerWithPlayed.seat === seat && isRoleOrTrumpCard(contract, trickNo, card, trialPlayed)) {
        const hasSafeYieldCard = legal.some(c => {
          const trial = [...trickBefore, { seat, card: c }];
          const w = trial.reduce((best, cur) =>
            cardPowerCanonical(contract, trickNo, cur.card, trial) >
            cardPowerCanonical(contract, trickNo, best.card, trial)
              ? cur
              : best,
          trial[0]);
          return w.seat === curWinner.seat;
        });

        if (hasSafeYieldCard) {
          recordBlunder(
            seat,
            trickNo + 1,
            'overtrump-ally-win',
            card.id,
            `第${round}局 第${trickNo + 1}トリック：味方の確定勝ちに切り札・強札（${card.id}）を被せて消費`,
          );
        }
      }
    }
  }

  // --- Rule 3: Unplayed boss card held by Coalition when Napoleon made contract ---
  if (made) {
    const isSolo = Boolean(contract.solo) || contract.deputy === contract.nap;
    const deputy = isSolo ? -1 : contract.deputy;
    const playedIds = new Set<string>(steps.map(s => s.card.id));
    const discardedIds = new Set<string>((input.discardedKitty ?? []).map(c => c.id));

    for (let seat = 0; seat < 5; seat++) {
      if (seat === contract.nap || (!isSolo && seat === deputy)) continue;
      const held = endingHands[seat] ?? [];
      if (held.length === 0) continue;

      const seatSteps = steps.filter(s => s.seat === seat);
      for (const bossCard of held) {
        if (!isBossCardForHoldCheck(contract, bossCard, playedIds, discardedIds)) continue;

        // Verify defender actually had >= 1 legal opportunity to play this boss card and win a trick!
        const hadWinningOpportunity = seatSteps.some(st => {
          if (!st.legal.some(c => c.id === bossCard.id)) return false;
          // Either leading with the boss card or following/ruffing to take the lead/beat current trick
          if (st.trickBefore.length === 0) return true;
          const trial = [...st.trickBefore, { seat, card: bossCard }];
          const w = trial.reduce((best, cur) =>
            cardPowerCanonical(contract, st.trickNo, cur.card, trial) >
            cardPowerCanonical(contract, st.trickNo, best.card, trial)
              ? cur
              : best,
          trial[0]);
          return w.seat === seat;
        });

        if (hadWinningOpportunity) {
          recordBlunder(
            seat,
            0,
            'unplayed-boss-card',
            bossCard.id,
            `第${round}局 終了時：最強確定札（${bossCard.id}）を未使用のまま抱え落ち`,
          );
          break; // Count at most once per seat for round-end boss hold
        }
      }
    }
  }

  return { events, deltas };
}

// ==========================================
// 5. Zero-Sum Capped Projection + Hamilton Integer Rounding
// ==========================================
/**
 * Projects an array of 5 real numbers onto [-cap, +cap] while preserving exact sum === 0,
 * then rounds to integers via Largest Remainder Method preserving exact integer sum === 0.
 */
export function projectZeroSumCapped(values: number[], cap: number = EXTERNAL_RATING_CAP): number[] {
  const n = values.length;
  if (n === 0) return [];
  const safeCap = Math.max(1, Math.floor(Math.abs(cap)));

  // Step 1: Exact Euclidean projection onto [-safeCap, +safeCap]^n ∩ { sum(x) = 0 }
  // via 1D monotone bisection on f(lambda) = sum_i clamp(values[i] + lambda, -safeCap, safeCap) = 0.
  const maxAbs = values.reduce((m, v) => Math.max(m, Math.abs(v)), safeCap);
  let lo = -(maxAbs + safeCap) - 1;
  let hi = (maxAbs + safeCap) + 1;
  for (let iter = 0; iter < 70; iter++) {
    const mid = (lo + hi) * 0.5;
    let sum = 0;
    for (let i = 0; i < n; i++) {
      sum += Math.max(-safeCap, Math.min(safeCap, values[i] + mid));
    }
    if (sum < 0) lo = mid;
    else hi = mid;
  }
  const lambda = (lo + hi) * 0.5;
  const cur = values.map(v => Math.max(-safeCap, Math.min(safeCap, v + lambda)));

  // Step 2: Exact integer rounding with Largest Remainder Method preserving sum === 0 and bounds [-safeCap, +safeCap]
  const floored = cur.map(v => Math.floor(v + 1e-12));
  let remainder = -floored.reduce((a, b) => a + b, 0);

  if (remainder > 0) {
    const order = cur
      .map((v, i) => ({ i, frac: v - floored[i], orig: values[i] }))
      .sort((a, b) => b.frac - a.frac || b.orig - a.orig || a.i - b.i);
    for (const item of order) {
      if (remainder <= 0) break;
      if (floored[item.i] + 1 <= safeCap) {
        floored[item.i] += 1;
        remainder -= 1;
      }
    }
  } else if (remainder < 0) {
    const order = cur
      .map((v, i) => ({ i, frac: v - floored[i], orig: values[i] }))
      .sort((a, b) => a.frac - b.frac || a.orig - b.orig || a.i - b.i);
    for (const item of order) {
      if (remainder >= 0) break;
      if (floored[item.i] - 1 >= -safeCap) {
        floored[item.i] -= 1;
        remainder += 1;
      }
    }
  }

  return floored.map(v => (Object.is(v, -0) ? 0 : v));
}

// ==========================================
// 6. Full External Match Rating Calculator
// ==========================================
export interface RoundRatingRecord extends RoundDeclarationInput {
  declarationDeltas?: number[];
  blunderDeltas?: number[];
  blunders?: BlunderEvent[];
  mult?: number;
  scoreChanges?: number[];
  allLastReplay?: boolean;
}

export interface ExternalMatchRatingOptions {
  forceBreakTie?: boolean;
  rounds?: RoundRatingRecord[];
  cap?: number;
  peakWeight?: number;
}

export interface SeatBlunderNotice {
  round: number;
  trickNo: number;
  type: BlunderType;
  cardId: string;
  delta: number; // negative for offender, positive for compensated teammate
  role: 'offender' | 'compensated';
  reason: string;
}

export function computeExternalMatchRating(
  matchScores: number[],
  abandonedSeats: number[] = [],
  options: ExternalMatchRatingOptions = {},
): MatchRatingChange[] {
  return matchRatingChanges(matchScores, abandonedSeats, options);
}

// ==========================================
// 7. COM Bid Ceiling & Rate-EV Guard (Anti-Lottery Bid Control)
// ==========================================
/**
 * Minimum estimated contract win probability required before COM is allowed to consider a bid.
 * Prevents the exponential 17-20 rewards from inducing low-probability "lottery overbidding"
 * both in live matches and in Self-Play evolution.
 */
export const MIN_BID_WIN_RATE_FLOOR: Readonly<Record<number, number>> = {
  13: 0.40,
  14: 0.42,
  15: 0.44,
  16: 0.46,
  17: 0.50,
  18: 0.56,
  19: 0.62,
  20: 0.68,
};

/** Effective 5th-place drop risk penalty per Napoleon bust (-25 vs -5 diff weighted). */
export const FIFTH_PLACE_DROP_RISK_PT = 5;

/**
 * Expected external rate value of standing at `bid` given estimated win probability `pMake`.
 * Incorporates both DECLARATION_RATE_TABLE and the 5th-place drop risk (5 pt).
 */
export function computeDeclarationBidExpectedRate(
  bid: number,
  pMake: number,
  options: { solo?: boolean; fifthPlaceRiskWeight?: number } = {},
): number {
  const b = Math.max(13, Math.min(20, Math.round(bid)));
  const p = Math.max(0, Math.min(1, pMake));
  const row = DECLARATION_RATE_TABLE[b] ?? DECLARATION_RATE_TABLE[13];
  const riskWeight = options.fifthPlaceRiskWeight ?? 1.0;

  const highWinBonus = options.solo
    ? computeSoloHighBidBonuses(b).napoleon
    : (HIGH_BID_BONUS_TABLE[b]?.napoleon ?? 0);
  const winGain = (options.solo ? -4 * row.coalition : row.napoleon) + highWinBonus;
  const loseFixed = options.solo ? -4 * DECLARATION_RATE_TABLE.lose.coalition : DECLARATION_RATE_TABLE.lose.napoleon; // negative
  const effectiveLoss = Math.abs(loseFixed) + FIFTH_PLACE_DROP_RISK_PT * riskWeight;

  return p * winGain - (1 - p) * effectiveLoss;
}

/**
 * Evaluates candidate bids [minBid..20] under the dual-gate policy:
 *  Gate 1 (Anti-Lottery Floor): Rejects any bid whose estimated win probability falls below MIN_BID_WIN_RATE_FLOOR[bid]
 *         (slightly relaxed only when desperate comeback in All-Last requires overtaking).
 *  Gate 2 (External Rate EV): Among safe candidates, picks the bid maximizing expected external rate value.
 */
export function evaluateRateSafeBidCeiling(
  pMakeByBid: Record<number, number>,
  options: {
    minBid?: number;
    solo?: boolean;
    desperateAllLast?: boolean;
    fifthPlaceRiskWeight?: number;
  } = {},
): {
  bestBid: number;
  bestEV: number;
  maxSafeBid: number;
  evaluated: Array<{ bid: number; pMake: number; floor: number; passedFloor: boolean; ev: number }>;
} {
  const minBid = Math.max(13, Math.min(20, Math.round(options.minBid ?? 13)));
  const floorRelax = options.desperateAllLast ? 0.08 : 0;

  let bestBid = 0;
  let bestEV = -Infinity;
  let maxSafeBid = 0;
  const evaluated: Array<{ bid: number; pMake: number; floor: number; passedFloor: boolean; ev: number }> = [];

  for (let bid = minBid; bid <= 20; bid++) {
    const pMake = Math.max(0, Math.min(1, Number(pMakeByBid[bid]) || 0));
    const floor = Math.max(0.28, (MIN_BID_WIN_RATE_FLOOR[bid] ?? 0.55) - floorRelax);
    const ev = computeDeclarationBidExpectedRate(bid, pMake, {
      solo: options.solo,
      fifthPlaceRiskWeight: options.fifthPlaceRiskWeight,
    });
    const passedFloor = pMake >= floor;
    evaluated.push({ bid, pMake, floor, passedFloor, ev });
    if (passedFloor) {
      maxSafeBid = bid;
      if (ev > bestEV && ev > 0) {
        bestEV = ev;
        bestBid = bid;
      }
    }
  }

  return { bestBid, bestEV: bestBid > 0 ? bestEV : 0, maxSafeBid, evaluated };
}

/**
 * Computes the COM rating penalty when a player leaves a COM match early.
 * Guarantees at least ABANDON_PENALTY (-30) loss (even when ahead in score)
 * and caps the total deduction at -120 to stay within Firestore per-match bounds.
 */
export function computeComAbandonRatingChange(
  matchScores: number[],
  abandonedSeat = 0,
): { delta: number; placement: 5 } {
  const safeScores = Array.from({ length: 5 }, (_, i) => {
    const v = Number(matchScores?.[i]);
    return Number.isFinite(v) ? v : 0;
  });
  const seat = Math.max(0, Math.min(4, Math.trunc(abandonedSeat)));
  const rc = computeExternalMatchRating(safeScores, [seat]);
  const rawDelta = Math.round((rc[seat]?.delta ?? ABANDON_PENALTY) * 10) / 10;
  const delta = Math.max(-120, Math.min(ABANDON_PENALTY, rawDelta));
  return { delta, placement: 5 };
}

// ==========================================
// 8. v2 Rating-Accurate COM Decision Helpers
// ==========================================
export interface V2BidRatingContext {
  suit?: BidSuit;
  solo?: boolean;
  round?: number;
  mult?: number;
  mySeat?: number;
  matchScores?: readonly number[] | null;
  matchRatingRounds?: readonly PeakRoundInput[];
  fifthPlaceRiskWeight?: number;
}

export interface V2BidRatingBreakdown {
  ev: number;
  winGainR: number;
  loseLossR: number;
  directScoreR: number;
  winPlaceR: number;
  losePlaceR: number;
  highWinBonus: number;
  marginalPeakGain: number;
}

function rankBaseDeltaForScores(scores: readonly number[], seat: number): number {
  const safeSeat = Math.max(0, Math.min(4, Math.trunc(seat)));
  const sorted = scores
    .slice(0, 5)
    .map((score, i) => ({ score: Number.isFinite(score) ? score : 0, seat: i }))
    .sort((a, b) => b.score - a.score || a.seat - b.seat);

  let pos = 0;
  while (pos < sorted.length) {
    let end = pos;
    while (end + 1 < sorted.length && sorted[end + 1].score === sorted[pos].score) end++;
    let sumBase = 0;
    let containsSeat = false;
    for (let i = pos; i <= end; i++) {
      sumBase += RATING_BASE[i + 1] ?? 0;
      if (sorted[i].seat === safeSeat) containsSeat = true;
    }
    if (containsSeat) {
      return sumBase / (end - pos + 1);
    }
    pos = end + 1;
  }
  return 0;
}

/**
 * Expected final Peak Declaration Axis rating contribution [~ -6R .. +10R] in a typical 10-round match
 * given a seat reaches `peakValue` (number primary + suit secondary ♣+0..NT+0.4, Solo15+ +6 => 12..26.4).
 */
export function expectedFinalPeakRankR(peakValue: number): number {
  const v = Number.isFinite(peakValue) ? peakValue : 12;
  if (v <= 12) return -6.0;
  const anchors: Array<[number, number]> = [
    [12, -6.0],
    [13, -3.6],
    [14, -2.0],
    [15, -0.6],
    [16, 0.8],
    [17, 2.4],
    [18, 4.0],
    [19, 5.6],
    [20, 7.4],
    [20.4, 8.4],
    [21, 9.2],
    [22, 9.8],
  ];
  for (let i = 1; i < anchors.length; i++) {
    const [x1, y1] = anchors[i];
    if (v <= x1) {
      const [x0, y0] = anchors[i - 1];
      const t = (v - x0) / Math.max(1e-9, x1 - x0);
      return y0 + t * (y1 - y0);
    }
  }
  return Math.min(10.0, 9.8 + (v - 22) * 0.045);
}

/**
 * Computes marginal expected Peak Declaration Axis gain (in Rating points) of winning at `(bid, suit, solo)`
 * relative to the seat's already-recorded Peak Axis value in `matchRatingRounds`.
 */
export function computeV2MarginalPeakGain(
  bid: number,
  suit: BidSuit = '♠',
  solo = false,
  ctx: V2BidRatingContext = {},
  isDeputyCredit = false,
): number {
  if (isDeputyCredit) return 0;
  const b = Math.max(13, Math.min(20, Math.round(Number(bid) || 13)));
  const mySeat = Math.max(0, Math.min(4, Math.trunc(ctx.mySeat ?? 0)));
  const round = Math.max(1, Math.min(10, Math.round(Number(ctx.round) || 1)));
  const rounds = Array.isArray(ctx.matchRatingRounds) ? ctx.matchRatingRounds : [];

  const curEval = computePeakAxisEvaluation(rounds);
  const curPeak = curEval[mySeat]?.peakValue ?? 12;
  const curPeakDelta = curEval[mySeat]?.peakDelta ?? 0;

  const nextPeak = computeNapoleonPeakAxisValue(b, solo, suit);

  if (nextPeak <= curPeak) return 0;

  const hypoRound: PeakRoundInput = { round, nap: mySeat, deputy: -1, solo, bid: b, suit, made: true, points: b };

  const hypoEval = computePeakAxisEvaluation([...rounds, hypoRound]);
  const immediateGain = Math.max(0, (hypoEval[mySeat]?.peakDelta ?? 0) - curPeakDelta);
  const finalFieldGain = Math.max(0, expectedFinalPeakRankR(nextPeak) - expectedFinalPeakRankR(curPeak));

  const immediateWeight = round >= 10 ? 1.0 : Math.max(0.22, (round - 1) / 9);
  return immediateWeight * immediateGain + (1 - immediateWeight) * finalFieldGain;
}

/**
 * Computes expected match Rating ΔR of standing and declaring `(bid, suit, solo)` with win probability `pMake`
 * under the exact v2 rating formula:
 *   ΔR = 順位点 [20, 8, 0, -8, -20] + 0.5 * score + 高宣言成功ボーナス + 最高成功宣言軸 [10, 4, 0, -4, -10].
 */
export function computeV2BidRatingEV(
  bid: number,
  pMake: number,
  ctx: V2BidRatingContext = {},
): V2BidRatingBreakdown {
  const b = Math.max(13, Math.min(20, Math.round(Number(bid) || 13)));
  const p = Math.max(0, Math.min(1, Number(pMake) || 0));
  const suit: BidSuit = ctx.suit ?? '♠';
  const solo = Boolean(ctx.solo);
  const round = Math.max(1, Math.min(10, Math.round(Number(ctx.round) || 1)));
  const mult = Math.max(1, Math.round(Number(ctx.mult) || 1));
  const mySeat = Math.max(0, Math.min(4, Math.trunc(ctx.mySeat ?? 0)));

  const roundScoreMult = round >= 10 ? 2 : 1;
  const effectiveMult = mult * roundScoreMult;
  const unit = (b - 12) * effectiveMult;
  const napMatchScoreAbs = (solo ? 4 : 2) * unit;
  const directScoreR = SCORE_RATE_MULTIPLIER * napMatchScoreAbs;

  let winPlaceR = 0;
  let losePlaceR = 0;
  const hasScores = Array.isArray(ctx.matchScores) && ctx.matchScores.length === 5;

  if (round >= 10 && hasScores) {
    const baseScores = ctx.matchScores!.slice(0, 5).map(s => (Number.isFinite(s) ? s : 0));
    const baseNow = rankBaseDeltaForScores(baseScores, mySeat);

    if (solo) {
      const winScores = baseScores.map((s, idx) => s + (idx === mySeat ? napMatchScoreAbs : -unit));
      const loseScores = baseScores.map((s, idx) => s + (idx === mySeat ? -napMatchScoreAbs : unit));
      winPlaceR = Math.max(0, rankBaseDeltaForScores(winScores, mySeat) - baseNow);
      losePlaceR = Math.max(0, baseNow - rankBaseDeltaForScores(loseScores, mySeat));
    } else {
      let sumWin = 0;
      let sumLose = 0;
      for (let dep = 0; dep < 5; dep++) {
        if (dep === mySeat) continue;
        const winScores = baseScores.map((s, idx) =>
          s + (idx === mySeat ? napMatchScoreAbs : idx === dep ? unit : -unit),
        );
        const loseScores = baseScores.map((s, idx) =>
          s + (idx === mySeat ? -napMatchScoreAbs : idx === dep ? -unit : unit),
        );
        sumWin += rankBaseDeltaForScores(winScores, mySeat);
        sumLose += rankBaseDeltaForScores(loseScores, mySeat);
      }
      winPlaceR = Math.max(0, sumWin / 4 - baseNow);
      losePlaceR = Math.max(0, baseNow - sumLose / 4);
    }
  } else {
    let slopeWin = 0.42;
    let slopeLose = 0.44;
    if (hasScores) {
      const myScore = ctx.matchScores![mySeat] ?? 0;
      const others = ctx.matchScores!.filter((_, idx) => idx !== mySeat);
      const maxOther = Math.max(...others);
      const minGap = Math.min(...others.map(s => Math.abs(s - myScore)));
      if (round >= 6 && minGap <= 16) {
        slopeWin = 0.48;
        slopeLose = 0.48;
      }
      if (round >= 8 && myScore - maxOther >= 28) {
        slopeWin = 0.25;
        slopeLose = 0.56;
      } else if (round >= 8 && maxOther - myScore >= 25) {
        slopeWin = 0.52;
      }
    }
    const riskW = ctx.fifthPlaceRiskWeight ?? 1.0;
    const dropRisk = riskW * (unit >= 4 ? 1.2 : 0.6);
    winPlaceR = napMatchScoreAbs * slopeWin;
    losePlaceR = napMatchScoreAbs * slopeLose + dropRisk;
  }

  const highWinBonus = solo
    ? computeSoloHighBidBonuses(b).napoleon
    : (HIGH_BID_BONUS_TABLE[b]?.napoleon ?? 0);
  const marginalPeakGain = computeV2MarginalPeakGain(b, suit, solo, ctx, false);

  const winGainR = directScoreR + winPlaceR + highWinBonus + marginalPeakGain;
  const loseLossR = directScoreR + losePlaceR;
  const ev = p * winGainR - (1 - p) * loseLossR;

  return {
    ev,
    winGainR,
    loseLossR,
    directScoreR,
    winPlaceR,
    losePlaceR,
    highWinBonus,
    marginalPeakGain,
  };
}

/**
 * Computes expected match Rating ΔR of passing against `currentHighBid` under v2 rating rules,
 * accounting for Deputy score share, zero Deputy high-bid bonus, Coalition bonus loss, and zero Deputy peak credit.
 */
export function computeV2PassRatingEV(
  currentHighBid: number,
  oppPMake: number,
  pDeputy: number,
  ctx: V2BidRatingContext = {},
): number {
  if (!Number.isFinite(currentHighBid) || currentHighBid < 13) return -0.3;
  const b = Math.max(13, Math.min(20, Math.round(currentHighBid)));
  const pOpp = Math.max(0, Math.min(1, oppPMake));
  const pDep = Math.max(0, Math.min(1, pDeputy));
  const round = Math.max(1, Math.min(10, Math.round(Number(ctx.round) || 1)));
  const mult = Math.max(1, Math.round(Number(ctx.mult) || 1));
  const effectiveMult = mult * (round >= 10 ? 2 : 1);
  const unit = (b - 12) * effectiveMult;

  const scorePlacePerUnit = 0.92 * unit;
  const coalitionBonus = HIGH_BID_BONUS_TABLE[b]?.coalition ?? 0; // negative on opp win

  const depEV = pOpp * scorePlacePerUnit - (1 - pOpp) * scorePlacePerUnit;
  const coalitionEV = pOpp * (-scorePlacePerUnit + coalitionBonus) + (1 - pOpp) * scorePlacePerUnit;

  return pDep * depEV + (1 - pDep) * coalitionEV;
}

export interface V2RateCeilingOptions extends V2BidRatingContext {
  minBid?: number;
  desperateAllLast?: boolean;
}

/**
 * Evaluates candidate bids [minBid..20] under MIN_BID_WIN_RATE_FLOOR and exact v2 rating EV.
 */
export function evaluateV2RateSafeBidCeiling(
  pMakeByBid: Record<number, number>,
  options: V2RateCeilingOptions = {},
): {
  bestBid: number;
  bestEV: number;
  maxSafeBid: number;
  evaluated: Array<{ bid: number; pMake: number; floor: number; passedFloor: boolean; ev: number }>;
} {
  const minBid = Math.max(13, Math.min(20, Math.round(options.minBid ?? 13)));
  const floorRelax = options.desperateAllLast ? 0.08 : 0;

  let bestBid = 0;
  let bestEV = -Infinity;
  let maxSafeBid = 0;
  const evaluated: Array<{ bid: number; pMake: number; floor: number; passedFloor: boolean; ev: number }> = [];

  for (let bid = minBid; bid <= 20; bid++) {
    const pMake = Math.max(0, Math.min(1, Number(pMakeByBid[bid]) || 0));
    const floor = Math.max(0.28, (MIN_BID_WIN_RATE_FLOOR[bid] ?? 0.55) - floorRelax);
    const ev = computeV2BidRatingEV(bid, pMake, options).ev;
    const passedFloor = pMake >= floor;
    evaluated.push({ bid, pMake, floor, passedFloor, ev });
    if (passedFloor) {
      maxSafeBid = bid;
      if (ev > bestEV && ev > 0) {
        bestEV = ev;
        bestBid = bid;
      }
    }
  }

  return { bestBid, bestEV: bestBid > 0 ? bestEV : 0, maxSafeBid, evaluated };
}

/** Utility: builds a fresh 52-card list of IDs for unseen-card computation in audit logs. */
export const ALL_52_CARD_IDS: readonly string[] = SUITS.flatMap(s => RANKS.map(r => `${s}${r}`));
