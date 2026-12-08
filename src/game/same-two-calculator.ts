import {
  sameColorSuitOf,
  type BidSuit,
  type Suit,
} from './constants.ts';
import { nCr } from './ai-combinatorics.ts';

export type SeatPosition = 1 | 2 | 3 | 4 | 5;

export interface SameTwoCalcInput {
  suit: Suit;
  contractSuit: BidSuit;
  /** 0-indexed trick number: 0 = 1T目 (Same-2 rule OFF), 1 = 2T目 ... 9 = 10T目 */
  trickNo: number;
  /** 1 = Lead (4 behind), 2 = 2nd (3 behind), 3 = 3rd (2 behind), 4 = 4th (1 behind), 5 = 5th (0 behind) */
  seatPosition: SeatPosition;
  /** Remaining unseen cards of `suit` outside my hand & not yet played (0..12) */
  unseenInSuit: number;
  /** Number of remaining seats behind me already confirmed void in `suit` (0..remainingFollowers) */
  knownVoidBehind: number;
  /** Unknown cards remaining in kitty: 0 = Napoleon (known), 1 = 1 known, 2 = Alliance (hidden) */
  unknownKittyCount: 0 | 1 | 2;
  /** True if a prior seat in the current trick already failed to follow suit */
  priorSuitBroken?: boolean;
  /** True if ♠A is still unseen (only applies when suit === '♠') */
  unseenMighty?: boolean;
  /** True if 正J is still unseen (only applies when contractSuit !== 'NT' && suit === contractSuit) */
  unseenTrumpJ?: boolean;
  /** True if 裏J is still unseen (only applies when contractSuit !== 'NT' && suit === sameColorSuitOf(contractSuit)) */
  unseenUraJ?: boolean;
}

export interface VoidCountEntry {
  voidCount: number;
  label: string;
  prob: number;
}

export interface UnseenCurvePoint {
  unseen: number;
  followProb: number;
  cleanWinProb: number;
  isCurrent: boolean;
}

export interface SeatComparisonRow {
  seatPosition: SeatPosition;
  label: string;
  remainingFollowers: number;
  followProb: number;
  cleanWinProb: number;
  isCurrent: boolean;
}

export interface SuitLengthDistributionEntry {
  /** Canonical sorted descending lengths of the 4 surrounding players, e.g. "4-3-3-2" */
  shape: string;
  /** Exact sorted descending card counts across the 4 other players */
  lengths: [number, number, number, number];
  /** Exact probability [0..1] of this 4-player suit-length combination */
  prob: number;
  /** Joint probability [0..1] of this shape AND all trailing followers holding >= 1 card */
  followSurviveProb: number;
  /** Conditional probability [0..1] of Same-2 surviving given this 4-player shape */
  conditionalSurviveRate: number;
  /** Minimum length among the 4 surrounding players (0 means at least one opponent has 0) */
  minLength: number;
  /** Maximum length among the 4 surrounding players */
  maxLength: number;
  /** Total unseen cards of the suit held across the 4 players */
  playersSum: number;
  /** Cards of the suit absorbed by unknown kitty in this shape */
  kittyCards: number;
  /** True when minLength === 0 */
  hasAnyZero: boolean;
}

export type SameTwoVerdictCode =
  | 'RULE_OFF_TRICK0'
  | 'BROKEN_OR_VOID'
  | 'GUARANTEED'
  | 'STRONG_GO'
  | 'PLAYABLE'
  | 'RISKY'
  | 'AVOID'
  | 'KILLER_WARNING';

export interface SameTwoCalcResult {
  input: SameTwoCalcInput;
  /** Cards in each unplayed seat's hand before playing this trick (10 - trickNo) */
  handSize: number;
  /** Seats behind me that must follow suit (5 - seatPosition) */
  remainingFollowers: number;
  /** Seats ahead of me that already followed suit (seatPosition - 1) */
  alreadyPlayedSeats: number;
  /** Total unknown card slots across non-void remaining seats, already-played seats, and unknown kitty */
  totalSlots: number;
  /** True if unseenInSuit fits within totalSlots and knownVoidBehind <= remainingFollowers */
  isFeasible: boolean;
  /** Effective clamped unseen count used for hypergeometric calculation */
  effectiveUnseen: number;
  /** True when trickNo >= 1 (Same-2 rule active) */
  sameTwoRuleActive: boolean;
  /** Exact probability [0..1] that all remaining seats follow suit (suit goes around) */
  allFollowProb: number;
  /** Exact probability [0..1] that Same-2 both activates (trickNo >= 1) AND all seats follow */
  sameTwoActivateProb: number;
  /** Exact probability [0..1] that all seats follow AND no unseen killer card (♠A/正J/裏J) sits behind us */
  cleanWinProb: number;
  /** Probability [0..1] that all follow suit YET an unseen killer card sits behind us */
  killerBehindProb: number;
  /** Probability [0..1] that at least 1 remaining follower is void in `suit` */
  anyFollowerVoidProb: number;
  /** Expected number of void followers among remaining seats */
  expectedVoidFollowers: number;
  /** Active killer card IDs considered (e.g., ['♠A'], ['♣J']) */
  activeKillers: string[];
  /** Applicable killer cards for this (suit, contractSuit) pair regardless of unseen toggle */
  applicableKillers: Array<{ id: string; roleLabel: string; key: 'mighty' | 'trumpJ' | 'uraJ' }>;
  /** Exact probability breakdown by number of void followers (0, 1, 2+) */
  voidBreakdown: VoidCountEntry[];
  /** Exact sorted suit-length combinations across the 4 surrounding players */
  suitLengthDistributions: SuitLengthDistributionEntry[];
  /** Most probable 4-player suit-length shape */
  mostLikelyShape: SuitLengthDistributionEntry | null;
  /** Probability [0..1] that at least one other player holds 5+ cards of this suit */
  anyOpponentFivePlusProb: number;
  /** Probability [0..1] that at least one of the 4 other players holds 0 cards of this suit */
  anyOpponentZeroProb: number;
  /** Expected length of the longest opponent holding in this suit */
  expectedMaxOpponentLength: number;
  /** Sensitivity curve over unseen card counts */
  curveByUnseen: UnseenCurvePoint[];
  /** Comparison across seat positions 1..5 at the same unseen count */
  seatComparison: SeatComparisonRow[];
  /** Side-by-side Napoleon (kitty=0) vs Alliance (kitty=2) follow & clean win probs */
  kittyComparison: {
    napFollowProb: number;
    napCleanWinProb: number;
    allyFollowProb: number;
    allyCleanWinProb: number;
  };
  verdictCode: SameTwoVerdictCode;
  verdictLabel: string;
  verdictDetail: string;
}

export interface SameTwoPreset {
  id: string;
  label: string;
  description: string;
  mySuitLength: number;
  playedInSuit: number;
  input: SameTwoCalcInput;
}

export const SAME_TWO_PRESETS: SameTwoPreset[] = [
  {
    id: 't2-lead-12-ally',
    label: '2Tリード(未出12・連合)',
    description: '2のみ保有で2T目に即リード。連合視点(裏2枚未知)とナポ視点の差を確認。',
    mySuitLength: 1,
    playedInSuit: 0,
    input: {
      suit: '♦',
      contractSuit: '♠',
      trickNo: 1,
      seatPosition: 1,
      unseenInSuit: 12,
      knownVoidBehind: 0,
      unknownKittyCount: 2,
      priorSuitBroken: false,
      unseenMighty: false,
      unseenTrumpJ: false,
      unseenUraJ: false,
    },
  },
  {
    id: 't2-lead-11-nap',
    label: '2Tリード(未出11・ナポ)',
    description: 'ナポレオンが裏札2枚把握済みで、2＋絵札1枚持ち(残11枚)から2を切る標準局面。',
    mySuitLength: 2,
    playedInSuit: 0,
    input: {
      suit: '♦',
      contractSuit: '♠',
      trickNo: 1,
      seatPosition: 1,
      unseenInSuit: 11,
      knownVoidBehind: 0,
      unknownKittyCount: 0,
      priorSuitBroken: false,
      unseenMighty: false,
      unseenTrumpJ: false,
      unseenUraJ: false,
    },
  },
  {
    id: 'round2-lead-8',
    label: '2周目リード(未出8枚)',
    description: '1周目で4枚消費した後の2周目(未出8枚)。1周目より大幅にボイド率が上がる境界線。',
    mySuitLength: 1,
    playedInSuit: 4,
    input: {
      suit: '♦',
      contractSuit: '♥',
      trickNo: 2,
      seatPosition: 1,
      unseenInSuit: 8,
      knownVoidBehind: 0,
      unknownKittyCount: 0,
      priorSuitBroken: false,
      unseenMighty: false,
      unseenTrumpJ: false,
      unseenUraJ: false,
    },
  },
  {
    id: 'pos3-follow-9',
    label: '3番手フォロー(後続2人)',
    description: '1・2番手がスートフォロー済みで、残り2人だけ通ればセイム2成立の好機。',
    mySuitLength: 2,
    playedInSuit: 2,
    input: {
      suit: '♣',
      contractSuit: 'NT',
      trickNo: 1,
      seatPosition: 3,
      unseenInSuit: 9,
      knownVoidBehind: 0,
      unknownKittyCount: 2,
      priorSuitBroken: false,
      unseenMighty: false,
      unseenTrumpJ: false,
      unseenUraJ: false,
    },
  },
  {
    id: 'ura-suit-trap',
    label: '裏スート2(裏J未出の罠)',
    description: '切札♠時の♣2は1周回っても裏J(♣J)に上書きされる。裏J未出時の実戦勝率を確認。',
    mySuitLength: 2,
    playedInSuit: 0,
    input: {
      suit: '♣',
      contractSuit: '♠',
      trickNo: 1,
      seatPosition: 1,
      unseenInSuit: 11,
      knownVoidBehind: 0,
      unknownKittyCount: 2,
      priorSuitBroken: false,
      unseenMighty: false,
      unseenTrumpJ: false,
      unseenUraJ: true,
    },
  },
  {
    id: 'endgame-t8-6',
    label: '終盤8T(残3枚・未出6)',
    description: '各自残り3枚となった8トリック目。未出6枚が4人に散る確率をチェック。',
    mySuitLength: 2,
    playedInSuit: 5,
    input: {
      suit: '♥',
      contractSuit: '♣',
      trickNo: 7,
      seatPosition: 1,
      unseenInSuit: 6,
      knownVoidBehind: 0,
      unknownKittyCount: 0,
      priorSuitBroken: false,
      unseenMighty: false,
      unseenTrumpJ: false,
      unseenUraJ: false,
    },
  },
];

export function getApplicableSameTwoKillers(
  suit: Suit,
  contractSuit: BidSuit,
): Array<{ id: string; roleLabel: string; key: 'mighty' | 'trumpJ' | 'uraJ' }> {
  const list: Array<{ id: string; roleLabel: string; key: 'mighty' | 'trumpJ' | 'uraJ' }> = [];
  if (suit === '♠') {
    list.push({ id: '♠A', roleLabel: 'マイティ', key: 'mighty' });
  }
  if (contractSuit !== 'NT') {
    if (suit === contractSuit) {
      list.push({ id: `${suit}J`, roleLabel: '正J', key: 'trumpJ' });
    } else if (suit === sameColorSuitOf(contractSuit)) {
      list.push({ id: `${suit}J`, roleLabel: '裏J', key: 'uraJ' });
    }
  }
  return list;
}

interface CoreProbOutput {
  allFollowProb: number;
  cleanWinProb: number;
  voidProbs: number[]; // index = number of void followers (0..remainingFollowers)
  totalSlots: number;
  effectiveUnseen: number;
  isFeasible: boolean;
}

function solveSameTwoCoreDP(params: {
  remainingFollowers: number;
  alreadyPlayedSeats: number;
  handSize: number;
  knownVoidBehind: number;
  unknownKittyCount: number;
  unseenInSuit: number;
  killerCount: number;
  priorSuitBroken: boolean;
}): CoreProbOutput {
  const {
    remainingFollowers,
    alreadyPlayedSeats,
    handSize,
    knownVoidBehind,
    unknownKittyCount,
    unseenInSuit,
    killerCount,
    priorSuitBroken,
  } = params;

  const clampedKnownVoid = Math.max(0, Math.min(remainingFollowers, knownVoidBehind));
  const eligibleFollowers = Math.max(0, remainingFollowers - clampedKnownVoid);
  const alreadyHandSize = Math.max(0, handSize - 1);
  const totalSlots =
    eligibleFollowers * handSize + alreadyPlayedSeats * alreadyHandSize + unknownKittyCount;

  const isFeasible =
    clampedKnownVoid === knownVoidBehind &&
    unseenInSuit >= 0 &&
    unseenInSuit <= totalSlots;

  const effectiveUnseen = Math.max(0, Math.min(unseenInSuit, totalSlots));
  const voidProbs = new Array<number>(remainingFollowers + 1).fill(0);

  if (priorSuitBroken) {
    voidProbs[remainingFollowers] = 1;
    return {
      allFollowProb: 0,
      cleanWinProb: 0,
      voidProbs,
      totalSlots,
      effectiveUnseen,
      isFeasible,
    };
  }

  if (remainingFollowers === 0) {
    voidProbs[0] = 1;
    return {
      allFollowProb: 1,
      cleanWinProb: 1,
      voidProbs,
      totalSlots,
      effectiveUnseen,
      isFeasible,
    };
  }

  const totalCombos = nCr(totalSlots, effectiveUnseen);
  if (totalCombos <= 0) {
    voidProbs[remainingFollowers] = 1;
    return {
      allFollowProb: 0,
      cleanWinProb: 0,
      voidProbs,
      totalSlots,
      effectiveUnseen,
      isFeasible: false,
    };
  }

  // Step 1: 2D DP across eligible followers: dp[voidCount][cardsUsed]
  let dp = Array.from({ length: eligibleFollowers + 1 }, () => new Float64Array(effectiveUnseen + 1));
  dp[0][0] = 1;

  for (let f = 0; f < eligibleFollowers; f++) {
    const next = Array.from({ length: eligibleFollowers + 1 }, () => new Float64Array(effectiveUnseen + 1));
    const maxK = Math.min(handSize, effectiveUnseen);
    for (let v = 0; v <= f; v++) {
      for (let u = 0; u <= effectiveUnseen; u++) {
        const ways = dp[v][u];
        if (ways <= 0) continue;
        // k = 0 -> increments void count
        next[v + 1][u] += ways;
        // k >= 1 -> does not increment void count
        for (let k = 1; k <= maxK && u + k <= effectiveUnseen; k++) {
          next[v][u + k] += ways * nCr(handSize, k);
        }
      }
    }
    dp = next;
  }

  // Step 2: 1D DP over non-follower buckets (already-played seats + unseen kitty)
  let waysOther = new Float64Array(effectiveUnseen + 1);
  waysOther[0] = 1;
  const nonFollowerCaps: number[] = [];
  for (let s = 0; s < alreadyPlayedSeats; s++) {
    if (alreadyHandSize > 0) nonFollowerCaps.push(alreadyHandSize);
  }
  if (unknownKittyCount > 0) nonFollowerCaps.push(unknownKittyCount);

  for (const cap of nonFollowerCaps) {
    const next = new Float64Array(effectiveUnseen + 1);
    const maxK = Math.min(cap, effectiveUnseen);
    for (let u = 0; u <= effectiveUnseen; u++) {
      const ways = waysOther[u];
      if (ways <= 0) continue;
      for (let k = 0; k <= maxK && u + k <= effectiveUnseen; k++) {
        next[u + k] += ways * nCr(cap, k);
      }
    }
    waysOther = next;
  }

  // Combine follower voids + non-follower distributions
  for (let v = 0; v <= eligibleFollowers; v++) {
    let sumWays = 0;
    for (let uf = 0; uf <= effectiveUnseen; uf++) {
      const wf = dp[v][uf];
      if (wf <= 0) continue;
      sumWays += wf * waysOther[effectiveUnseen - uf];
    }
    const totalV = Math.min(remainingFollowers, clampedKnownVoid + v);
    voidProbs[totalV] += Math.min(1, Math.max(0, sumWays / totalCombos));
  }

  // Normalize subtle floating drift if any
  const probSum = voidProbs.reduce((a, b) => a + b, 0);
  if (probSum > 0) {
    for (let i = 0; i < voidProbs.length; i++) {
      voidProbs[i] = Math.min(1, Math.max(0, voidProbs[i] / probSum));
    }
  }

  const allFollowProb = clampedKnownVoid > 0 ? 0 : voidProbs[0];

  // Step 3: Exact clean-win prob (all followers have >= 1 AND all K killer cards land in nonFollower buckets)
  let cleanWinProb = 0;
  const effectiveK = Math.max(0, Math.min(killerCount, effectiveUnseen));
  if (clampedKnownVoid === 0) {
    if (effectiveK === 0) {
      cleanWinProb = allFollowProb;
    } else {
      const killerTotalDen = nCr(effectiveUnseen, effectiveK);
      let cleanWays = 0;
      for (let uf = eligibleFollowers; uf <= effectiveUnseen - effectiveK; uf++) {
        const wf = dp[0][uf];
        if (wf <= 0) continue;
        const uo = effectiveUnseen - uf;
        const wo = waysOther[uo];
        if (wo <= 0) continue;
        const pKillersSafe = nCr(uo, effectiveK) / killerTotalDen;
        cleanWays += wf * wo * pKillersSafe;
      }
      cleanWinProb = Math.min(allFollowProb, Math.max(0, cleanWays / totalCombos));
    }
  }

  return {
    allFollowProb,
    cleanWinProb,
    voidProbs,
    totalSlots,
    effectiveUnseen,
    isFeasible,
  };
}

function solveSuitLengthDistributions(params: {
  remainingFollowers: number;
  alreadyPlayedSeats: number;
  handSize: number;
  knownVoidBehind: number;
  unknownKittyCount: number;
  effectiveUnseen: number;
  totalSlots: number;
  priorSuitBroken: boolean;
}): {
  distributions: SuitLengthDistributionEntry[];
  mostLikelyShape: SuitLengthDistributionEntry | null;
  anyOpponentFivePlusProb: number;
  anyOpponentZeroProb: number;
  expectedMaxOpponentLength: number;
} {
  const {
    remainingFollowers,
    alreadyPlayedSeats,
    handSize,
    knownVoidBehind,
    unknownKittyCount,
    effectiveUnseen,
    totalSlots,
    priorSuitBroken,
  } = params;

  const totalCombos = nCr(totalSlots, effectiveUnseen);
  if (totalCombos <= 0) {
    return {
      distributions: [],
      mostLikelyShape: null,
      anyOpponentFivePlusProb: 0,
      anyOpponentZeroProb: 0,
      expectedMaxOpponentLength: 0,
    };
  }

  const clampedKnownVoid = Math.max(0, Math.min(remainingFollowers, knownVoidBehind));
  const eligibleFollowers = Math.max(0, remainingFollowers - clampedKnownVoid);
  const alreadyHandSize = Math.max(0, handSize - 1);

  // Ordered buckets: [0..3] = the 4 other players around the table, optional [4] = unseen kitty
  const playerCaps: number[] = [];
  for (let i = 0; i < eligibleFollowers; i++) playerCaps.push(handSize);
  for (let i = 0; i < clampedKnownVoid; i++) playerCaps.push(0);
  for (let i = 0; i < alreadyPlayedSeats; i++) playerCaps.push(alreadyHandSize);

  const caps = unknownKittyCount > 0 ? [...playerCaps, unknownKittyCount] : [...playerCaps];
  const nBuckets = caps.length;
  const suffixCap = new Array<number>(nBuckets + 1).fill(0);
  for (let i = nBuckets - 1; i >= 0; i--) {
    suffixCap[i] = suffixCap[i + 1] + caps[i];
  }

  const counts = new Array<number>(nBuckets).fill(0);
  const acc = new Map<
    string,
    {
      lengths: [number, number, number, number];
      prob: number;
      followSurviveProb: number;
      playersSum: number;
      kittyCards: number;
    }
  >();

  const dfs = (idx: number, rem: number, waysSoFar: number) => {
    if (idx === nBuckets - 1) {
      if (rem < 0 || rem > caps[idx]) return;
      counts[idx] = rem;
      const w = waysSoFar * nCr(caps[idx], rem);
      if (w <= 0) return;

      const p = w / totalCombos;
      const kittyCards = unknownKittyCount > 0 ? counts[4] : 0;
      const playersSum = effectiveUnseen - kittyCards;
      const sorted = [counts[0], counts[1], counts[2], counts[3]].sort((a, b) => b - a) as [
        number,
        number,
        number,
        number,
      ];
      const key = `${sorted[0]}-${sorted[1]}-${sorted[2]}-${sorted[3]}`;

      let allEligibleFollow = !priorSuitBroken && clampedKnownVoid === 0;
      if (allEligibleFollow) {
        for (let f = 0; f < eligibleFollowers; f++) {
          if (counts[f] <= 0) {
            allEligibleFollow = false;
            break;
          }
        }
      }

      const prev = acc.get(key);
      if (prev) {
        prev.prob += p;
        if (allEligibleFollow) prev.followSurviveProb += p;
      } else {
        acc.set(key, {
          lengths: sorted,
          prob: p,
          followSurviveProb: allEligibleFollow ? p : 0,
          playersSum,
          kittyCards,
        });
      }
      return;
    }

    const cap = caps[idx];
    const remCapAfter = suffixCap[idx + 1];
    const minK = Math.max(0, rem - remCapAfter);
    const maxK = Math.min(cap, rem);
    for (let k = minK; k <= maxK; k++) {
      counts[idx] = k;
      dfs(idx + 1, rem - k, waysSoFar * nCr(cap, k));
    }
  };

  dfs(0, effectiveUnseen, 1);

  const distributions: SuitLengthDistributionEntry[] = Array.from(acc.entries())
    .map(([shape, data]) => {
      const prob = Math.min(1, Math.max(0, data.prob));
      const followSurviveProb = Math.min(prob, Math.max(0, data.followSurviveProb));
      const conditionalSurviveRate = prob > 0 ? Math.min(1, followSurviveProb / prob) : 0;
      return {
        shape,
        lengths: data.lengths,
        prob,
        followSurviveProb,
        conditionalSurviveRate,
        minLength: data.lengths[3],
        maxLength: data.lengths[0],
        playersSum: data.playersSum,
        kittyCards: data.kittyCards,
        hasAnyZero: data.lengths[3] === 0,
      };
    })
    .sort((a, b) => {
      if (Math.abs(b.prob - a.prob) > 1e-12) return b.prob - a.prob;
      if (b.minLength !== a.minLength) return b.minLength - a.minLength;
      return a.maxLength - b.maxLength;
    });

  // Normalize tiny floating drift
  const sumP = distributions.reduce((s, d) => s + d.prob, 0);
  if (sumP > 0 && Math.abs(sumP - 1) > 1e-14) {
    for (const d of distributions) {
      d.prob = Math.min(1, Math.max(0, d.prob / sumP));
      d.followSurviveProb = Math.min(d.prob, Math.max(0, d.followSurviveProb / sumP));
      d.conditionalSurviveRate = d.prob > 0 ? Math.min(1, d.followSurviveProb / d.prob) : 0;
    }
  }

  let anyOpponentFivePlusProb = 0;
  let anyOpponentZeroProb = 0;
  let expectedMaxOpponentLength = 0;
  for (const d of distributions) {
    if (d.maxLength >= 5) anyOpponentFivePlusProb += d.prob;
    if (d.hasAnyZero) anyOpponentZeroProb += d.prob;
    expectedMaxOpponentLength += d.maxLength * d.prob;
  }

  return {
    distributions,
    mostLikelyShape: distributions[0] ?? null,
    anyOpponentFivePlusProb: Math.min(1, Math.max(0, anyOpponentFivePlusProb)),
    anyOpponentZeroProb: Math.min(1, Math.max(0, anyOpponentZeroProb)),
    expectedMaxOpponentLength,
  };
}

export function calculateSameTwoSituation(rawInput: SameTwoCalcInput): SameTwoCalcResult {
  const trickNo = Math.max(0, Math.min(9, Math.round(rawInput.trickNo)));
  const seatPosition = Math.max(1, Math.min(5, Math.round(rawInput.seatPosition))) as SeatPosition;
  const remainingFollowers = 5 - seatPosition;
  const alreadyPlayedSeats = seatPosition - 1;
  const handSize = 10 - trickNo;
  const knownVoidBehind = Math.max(0, Math.min(remainingFollowers, Math.round(rawInput.knownVoidBehind)));
  const unseenInSuit = Math.max(0, Math.min(12, Math.round(rawInput.unseenInSuit)));
  const priorSuitBroken = seatPosition > 1 ? !!rawInput.priorSuitBroken : false;

  const input: SameTwoCalcInput = {
    ...rawInput,
    trickNo,
    seatPosition,
    unseenInSuit,
    knownVoidBehind,
    priorSuitBroken,
  };

  const applicableKillers = getApplicableSameTwoKillers(input.suit, input.contractSuit);
  const activeKillers: string[] = [];
  for (const k of applicableKillers) {
    if (k.key === 'mighty' && input.unseenMighty) activeKillers.push(k.id);
    if (k.key === 'trumpJ' && input.unseenTrumpJ) activeKillers.push(k.id);
    if (k.key === 'uraJ' && input.unseenUraJ) activeKillers.push(k.id);
  }
  const killerCount = Math.min(activeKillers.length, unseenInSuit);

  const core = solveSameTwoCoreDP({
    remainingFollowers,
    alreadyPlayedSeats,
    handSize,
    knownVoidBehind,
    unknownKittyCount: input.unknownKittyCount,
    unseenInSuit,
    killerCount,
    priorSuitBroken,
  });

  const sameTwoRuleActive = trickNo >= 1;
  const sameTwoActivateProb = sameTwoRuleActive ? core.allFollowProb : 0;
  const cleanWinProb = sameTwoRuleActive ? core.cleanWinProb : 0;
  const killerBehindProb = sameTwoRuleActive ? Math.max(0, core.allFollowProb - core.cleanWinProb) : 0;
  const anyFollowerVoidProb = Math.max(0, 1 - core.allFollowProb);

  let expectedVoidFollowers = 0;
  for (let v = 0; v < core.voidProbs.length; v++) {
    expectedVoidFollowers += v * core.voidProbs[v];
  }

  const voidBreakdown: VoidCountEntry[] = [];
  if (remainingFollowers === 0) {
    voidBreakdown.push({
      voidCount: 0,
      label: priorSuitBroken ? '先手スート割れ' : '全員フォロー確定',
      prob: priorSuitBroken ? 0 : 1,
    });
  } else {
    voidBreakdown.push({
      voidCount: 0,
      label: '0人枯れ（全員フォロー）',
      prob: core.voidProbs[0] ?? 0,
    });
    if (remainingFollowers >= 1) {
      voidBreakdown.push({
        voidCount: 1,
        label: '1人枯れ',
        prob: core.voidProbs[1] ?? 0,
      });
    }
    if (remainingFollowers >= 2) {
      const twoPlus = core.voidProbs.slice(2).reduce((a, b) => a + b, 0);
      voidBreakdown.push({
        voidCount: 2,
        label: remainingFollowers === 2 ? '2人枯れ' : '2人以上枯れ',
        prob: Math.min(1, Math.max(0, twoPlus)),
      });
    }
  }

  // Sensitivity curve across unseen counts
  const maxCurveUnseen = Math.min(12, core.totalSlots);
  const minCurveUnseen = Math.min(maxCurveUnseen, Math.max(remainingFollowers, 1));
  const curveByUnseen: UnseenCurvePoint[] = [];
  for (let u = minCurveUnseen; u <= maxCurveUnseen; u++) {
    const kc = Math.min(activeKillers.length, u);
    const point = solveSameTwoCoreDP({
      remainingFollowers,
      alreadyPlayedSeats,
      handSize,
      knownVoidBehind,
      unknownKittyCount: input.unknownKittyCount,
      unseenInSuit: u,
      killerCount: kc,
      priorSuitBroken,
    });
    curveByUnseen.push({
      unseen: u,
      followProb: point.allFollowProb,
      cleanWinProb: sameTwoRuleActive ? point.cleanWinProb : 0,
      isCurrent: u === core.effectiveUnseen,
    });
  }

  // Seat position comparison (1..5) at the current effective unseen count
  const seatLabels: Record<SeatPosition, string> = {
    1: '1番手（リード）',
    2: '2番手',
    3: '3番手',
    4: '4番手',
    5: '5番手（ラスト）',
  };
  const seatComparison: SeatComparisonRow[] = ([1, 2, 3, 4, 5] as SeatPosition[]).map(pos => {
    const rem = 5 - pos;
    const prev = pos - 1;
    const kv = Math.min(knownVoidBehind, rem);
    const row = solveSameTwoCoreDP({
      remainingFollowers: rem,
      alreadyPlayedSeats: prev,
      handSize,
      knownVoidBehind: kv,
      unknownKittyCount: input.unknownKittyCount,
      unseenInSuit: core.effectiveUnseen,
      killerCount: Math.min(activeKillers.length, core.effectiveUnseen),
      priorSuitBroken: pos > 1 ? priorSuitBroken : false,
    });
    return {
      seatPosition: pos,
      label: seatLabels[pos],
      remainingFollowers: rem,
      followProb: row.allFollowProb,
      cleanWinProb: sameTwoRuleActive ? row.cleanWinProb : 0,
      isCurrent: pos === seatPosition,
    };
  });

  // Napoleon vs Alliance kitty comparison
  const napCore = solveSameTwoCoreDP({
    remainingFollowers,
    alreadyPlayedSeats,
    handSize,
    knownVoidBehind,
    unknownKittyCount: 0,
    unseenInSuit,
    killerCount,
    priorSuitBroken,
  });
  const allyCore = solveSameTwoCoreDP({
    remainingFollowers,
    alreadyPlayedSeats,
    handSize,
    knownVoidBehind,
    unknownKittyCount: 2,
    unseenInSuit,
    killerCount,
    priorSuitBroken,
  });

  // Strategic Verdict
  let verdictCode: SameTwoVerdictCode;
  let verdictLabel: string;
  let verdictDetail: string;

  if (!sameTwoRuleActive) {
    verdictCode = 'RULE_OFF_TRICK0';
    verdictLabel = '1トリック目はセイム2無効';
    verdictDetail = `初回トリックのためルール上2は最弱のままです（このスートが1周回る確率自体は ${(core.allFollowProb * 100).toFixed(1)}%）。2トリック目以降に温存してください。`;
  } else if (priorSuitBroken || knownVoidBehind > 0) {
    verdictCode = 'BROKEN_OR_VOID';
    verdictLabel = '成立不可（0%）';
    verdictDetail = priorSuitBroken
      ? 'すでに先出し側が別スートを出しているため、このトリックでセイム2は発動しません。'
      : `後続に${knownVoidBehind}人の既知ボイドがいるため、スートが1周せず2は回りません。`;
  } else if (cleanWinProb >= 0.999) {
    verdictCode = 'GUARANTEED';
    verdictLabel = '完全確定（100%）';
    verdictDetail =
      remainingFollowers === 0
        ? '全員が同スートをフォロー済みのため、5番手の2で確実にトリックを獲得できます。'
        : `後続${remainingFollowers}人の残札配置上、必ず全員フォローし上位役札の邪魔も入りません。`;
  } else if (activeKillers.length > 0 && core.allFollowProb >= 0.5 && cleanWinProb < 0.25) {
    verdictCode = 'KILLER_WARNING';
    verdictLabel = `役札被弾注意（${activeKillers.join('・')}未出）`;
    verdictDetail = `スートが1周回る確率は ${(core.allFollowProb * 100).toFixed(1)}% ありますが、未出の ${activeKillers.join('・')} が後続にいる確率が高く、上書きされる危険があります（安全勝率 ${(cleanWinProb * 100).toFixed(1)}%）。`;
  } else if (cleanWinProb >= 0.7) {
    verdictCode = 'STRONG_GO';
    verdictLabel = '積極狙い（期待大）';
    verdictDetail = `セイム2成立・無妨害の確率が ${(cleanWinProb * 100).toFixed(1)}% と高く、切り札を温存したまま絵札回収とリード権確保を狙える好局面です。`;
  } else if (cleanWinProb >= 0.45) {
    verdictCode = 'PLAYABLE';
    verdictLabel = '勝負ライン（五分〜やや有利）';
    verdictDetail = `成功率は ${(cleanWinProb * 100).toFixed(1)}%。場に出ている絵札が重い・ほかに強い切り口が乏しい場合は打つ価値が十分にあります。`;
  } else if (cleanWinProb >= 0.25) {
    verdictCode = 'RISKY';
    verdictLabel = 'ハイリスク（慎重判断）';
    verdictDetail = `誰かが枯れている確率が ${(anyFollowerVoidProb * 100).toFixed(1)}% に達しています。相手からの大絵札差し出し期待が高い場面を除き温存が無難です。`;
  } else {
    verdictCode = 'AVOID';
    verdictLabel = '見送り推奨（低確率）';
    verdictDetail = `成功率は ${(cleanWinProb * 100).toFixed(1)}% と低く、1人以上が枯れている可能性が大半です。切札や他の確定札で別ルートを探るべき局面です。`;
  }

  const shapeSummary = solveSuitLengthDistributions({
    remainingFollowers,
    alreadyPlayedSeats,
    handSize,
    knownVoidBehind,
    unknownKittyCount: input.unknownKittyCount,
    effectiveUnseen: core.effectiveUnseen,
    totalSlots: core.totalSlots,
    priorSuitBroken,
  });

  return {
    input,
    handSize,
    remainingFollowers,
    alreadyPlayedSeats,
    totalSlots: core.totalSlots,
    isFeasible: core.isFeasible,
    effectiveUnseen: core.effectiveUnseen,
    sameTwoRuleActive,
    allFollowProb: core.allFollowProb,
    sameTwoActivateProb,
    cleanWinProb,
    killerBehindProb,
    anyFollowerVoidProb,
    expectedVoidFollowers,
    activeKillers,
    applicableKillers,
    voidBreakdown,
    suitLengthDistributions: shapeSummary.distributions,
    mostLikelyShape: shapeSummary.mostLikelyShape,
    anyOpponentFivePlusProb: shapeSummary.anyOpponentFivePlusProb,
    anyOpponentZeroProb: shapeSummary.anyOpponentZeroProb,
    expectedMaxOpponentLength: shapeSummary.expectedMaxOpponentLength,
    curveByUnseen,
    seatComparison,
    kittyComparison: {
      napFollowProb: napCore.allFollowProb,
      napCleanWinProb: sameTwoRuleActive ? napCore.cleanWinProb : 0,
      allyFollowProb: allyCore.allFollowProb,
      allyCleanWinProb: sameTwoRuleActive ? allyCore.cleanWinProb : 0,
    },
    verdictCode,
    verdictLabel,
    verdictDetail,
  };
}
