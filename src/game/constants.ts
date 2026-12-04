// constants.ts — Core Napoleon constants, types, rating & calibration utilities

export const SUITS = ['♣', '♦', '♥', '♠'] as const;
export const RANKS = ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A'] as const;
export type Suit = (typeof SUITS)[number];
export type BidSuit = Suit | 'NT';
export type Rank = (typeof RANKS)[number];

export interface Card {
  suit: Suit;
  rank: Rank;
  id: string;
}

export interface Contract {
  nap: number;
  suit: BidSuit;
  num: number;
  call: Card | null;
  solo: boolean;
  deputy: number;
  revealedCall?: boolean;
  bidHistory?: BidEntry[];
}

export interface BidEntry {
  seat: number;
  action: 'bid' | 'pass' | 'signal' | 'appeal' | 'disclose';
  num?: number;
  suit?: BidSuit;
  signalType?: string;
  ts?: number;
}

export interface TrickEntry {
  seat: number;
  card: Card;
}

export interface GameCtx {
  seat: number;
  hand: Card[];
  legal?: Card[];
  trick?: TrickEntry[];
  trickNo?: number;
  round?: number;
  playoff?: boolean;
  playoffCount?: number;
  contract?: Contract | null;
  playedCards?: Card[];
  roundTricks?: Array<{ leadSuit?: Suit; trickNo?: number }>;
  priorLedSuits?: Suit[] | Set<Suit>;
  discardedKitty?: Card[];
  kitty?: Card[];
  openKitty?: Card[];
  voids?: Array<Record<string, boolean>>;
  points?: number[];
  takenFaceCards?: Card[][];
  bidHistory?: BidEntry[];
  matchScores?: number[];
  currentNapPoints?: number;
  deputy?: number;
  allianceKittyPoints?: number;
  rolePlan?: RolePlan;
  bidSignals?: Record<number, BidSignalInfo>;
  passedSeats?: boolean[];
  lastSeat?: number;
  dealer?: number;
  params?: StrategyParams;
  matchRatingGaps?: number[];
}

export interface BidSignalInfo {
  type: string;
  suit?: BidSuit;
  num?: number;
  seat?: number;
  role?: string;
}

export interface RolePlan {
  role: 'NAP' | 'DEPUTY' | 'ALLY' | string;
  targetBid?: { num: number; suit: BidSuit; score?: number; pMake?: number };
  properBid?: { num: number; suit: BidSuit; score?: number; pMake?: number };
  suit?: BidSuit;
  bestSuit?: BidSuit;
  supportSuits?: BidSuit[];
  receivedSignals?: BidSignalInfo[];
}

export interface StrategyParams {
  [key: string]: any;
  W_WIN: number;
  W_POINTS: number;
  W_TRICKS: number;
  W_ALLTAKE: number;
  W_MATCH: number;
  W_ANALYTIC: number;
  W_EXPERIENCE: number;
  W_RISK: number;
  priorTemperature: number;
  experienceBlendRatio: number;
  enableTacticEngine: boolean;
  mctsNodeBudget: number;
  useDeterministicSeed: number;
  sameTwoThreatWeight: number;
  sameTwoRiskWeight: number;
  sameTwoResidualWeight: number;
  aCutRiskThreshold: number;
  sameTwoAttackChance: number;
  sameTwoDefenseMargin: number;
  sameTwoTrumpBonus: number;
  sameTwoSideBonus: number;
  sameTwoTimingEarly: number;
  sameTwoTimingMid: number;
  sameTwoTimingLate: number;
  mctsSimulations: number;
  mctsExploration: number;
  mctsRave: boolean;
  mctsRaveBias: number;
  maxThinkTimeMs: number;
  bidTimeBudgetMs: number;
  bidMaxSamples: number;
  bidSafetyMargin: number;
  bidSimCount: number;
  bidPacingMs: number;
  bidStartValue: number;
  auctionObservationMs: number;
  nnWeights: Record<string, number>;
  winPointMap: number[];
  lossPointMap: number[];
}

export const SV: Record<string, number> = { '♣': 1, '♦': 2, '♥': 3, '♠': 4, 'NT': 5 };
export const ELO_INIT = 1000;
export const FACE: readonly string[] = ['10', 'J', 'Q', 'K', 'A'];

export const CALIBRATION: Record<number, number> = {
  13: 0.62, 14: 0.55, 15: 0.45, 16: 0.35, 17: 0.25, 18: 0.15, 19: 0.08, 20: 0.04,
};
export const SWEET_SPOT_BONUS = 2.5;
export const HONEST_BID_FIXED_BONUS = 2.0;
export const ALLY_LOSS_PENALTY = -5;
export const ALLY_WIN_BONUS = 5;
export const ALLY_BLOCK_BONUS = 2;

export const RATING_BASE: Record<number, number> = { 1: 20, 2: 8, 3: 0, 4: -8, 5: -20 };
export const SCORE_RATE_MULTIPLIER = 0.5;
export const PLAYOFF_MAX_ITERATIONS = 10;

export const RANK_1_BONUS = 25;
export const RANK_2_BONUS = 5;
export const RANK_4_PENALTY = -5;
export const RANK_5_PENALTY = -25;

export const METRIC_KEYS = [
  'avgValueLoss', 'endgameAccuracy', 'openingAccuracy', 'sameTwoUtilization',
  'trumpEfficiency', 'voidExploitSuccess', 'allTakeAvoidance', 'overtrickAvoidance',
  'bidCalibration', 'bidGap', 'earlyBidQuality', 'deputyCallAccuracy',
  'roleAwareness', 'feedSuccessRate', 'signalCoherence',
] as const;

export const METRIC_DIRECTION: Record<string, boolean> = {
  avgValueLoss: false, endgameAccuracy: true, openingAccuracy: true, sameTwoUtilization: true,
  trumpEfficiency: true, voidExploitSuccess: true, allTakeAvoidance: true, overtrickAvoidance: true,
  bidCalibration: false, bidGap: false, earlyBidQuality: true, deputyCallAccuracy: true,
  roleAwareness: true, feedSuccessRate: true, signalCoherence: true,
};

export const METRIC_WEIGHTS: Record<string, number> = {
  avgValueLoss: 5.0, endgameAccuracy: 2.0, openingAccuracy: 1.5, sameTwoUtilization: 1.5,
  trumpEfficiency: 2.0, voidExploitSuccess: 1.5, allTakeAvoidance: 2.0, overtrickAvoidance: 1.5,
  bidCalibration: 3.0, bidGap: 2.5, earlyBidQuality: 2.0, deputyCallAccuracy: 2.5,
  roleAwareness: 1.5, feedSuccessRate: 2.0, signalCoherence: 1.0,
};

export const PLAY_FREE_SECONDS = 10;
export const PLAY_POOL_SECONDS = 35;

export const buildDeck = (): Card[] => {
  const d: Card[] = [];
  for (const s of SUITS) {
    for (const r of RANKS) {
      d.push({ suit: s, rank: r, id: `${s}${r}` });
    }
  }
  return d;
};

export const cardById = (id: string): Card => {
  const s = id[0] as Suit;
  const r = id.slice(1) as Rank;
  return { suit: s, rank: r, id };
};

export const shuffledDeck = (seed?: string | number): Card[] => {
  const d = buildDeck();
  let rng: () => number = Math.random;
  if (seed !== undefined && seed !== null && String(seed).length > 0) {
    let h = 2166136261 >>> 0;
    const str = String(seed);
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
    let s = h | 0;
    rng = () => {
      s = (s + 0x6D2B79F5) | 0;
      let t = s;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  for (let i = d.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = d[i];
    d[i] = d[j];
    d[j] = tmp;
  }
  return d;
};

export const SUIT_DISPLAY_ORDER: Record<Suit, number> = {
  '♠': 0,
  '♥': 1,
  '♣': 2,
  '♦': 3,
};

/**
 * Sorts a hand with alternating black/red suits so adjacent suits are never the same color
 * whenever possible (even on 3-suit void hands), and descending rank (A -> 2) within each suit.
 */
export const sortHand = (hand: Card[]): Card[] => {
  const present = new Set<Suit>(hand.map(c => c.suit));
  const blacks: Suit[] = (['♠', '♣'] as Suit[]).filter(s => present.has(s));
  const reds: Suit[] = (['♥', '♦'] as Suit[]).filter(s => present.has(s));

  const orderedSuits: Suit[] = [];
  const startRed = reds.length > blacks.length;
  const first = startRed ? reds : blacks;
  const second = startRed ? blacks : reds;
  const maxLen = Math.max(first.length, second.length);
  for (let i = 0; i < maxLen; i++) {
    if (i < first.length) orderedSuits.push(first[i]);
    if (i < second.length) orderedSuits.push(second[i]);
  }

  const suitRank: Record<string, number> = {};
  orderedSuits.forEach((s, idx) => { suitRank[s] = idx; });

  hand.sort((a, b) =>
    (suitRank[a.suit] ?? SUIT_DISPLAY_ORDER[a.suit]) - (suitRank[b.suit] ?? SUIT_DISPLAY_ORDER[b.suit]) ||
    RANKS.indexOf(b.rank) - RANKS.indexOf(a.rank),
  );
  return hand;
};

/**
 * Sorts captured/revealed face cards canonically by alternating suit (♠ ♥ ♣ ♦)
 * and descending rank (A K Q J 10). Returns a new sorted array.
 */
export const sortFaceCards = (cards: Card[]): Card[] => {
  return [...cards].sort((a, b) =>
    (SUIT_DISPLAY_ORDER[a.suit] ?? 9) - (SUIT_DISPLAY_ORDER[b.suit] ?? 9) ||
    RANKS.indexOf(b.rank) - RANKS.indexOf(a.rank),
  );
};

export const DEFAULT_CALL_CARD: { suit: Suit; rank: Rank } = { suit: '♠', rank: 'A' };

export const getDefaultAuctionBid = (minBid = 13): { num: number; suit: BidSuit } => ({
  num: Math.min(20, Math.max(13, minBid || 13)),
  suit: '♠',
});

export const getNextAuctionBid = (
  high: { num: number; suit: string },
  minBid: number,
  curNum: number,
  curSuit: BidSuit,
): { num: number; suit: BidSuit } => {
  const minReq = Math.min(20, Math.max(13, minBid || 13));
  if (high.num < 13) {
    return { num: Math.max(minReq, curNum), suit: curSuit };
  }
  const curValid =
    curNum >= minReq &&
    (curNum > high.num || (curNum === high.num && SV[curSuit] > (SV[high.suit] || 0)));
  if (curValid) {
    return { num: curNum, suit: curSuit };
  }
  const nextSuit = (['♣', '♦', '♥', '♠', 'NT'] as BidSuit[]).find(s => SV[s] > (SV[high.suit] || 0));
  if (nextSuit) {
    return { num: Math.max(minReq, high.num), suit: nextSuit };
  }
  return { num: Math.min(20, Math.max(minReq, high.num + 1)), suit: '♣' };
};

/**
 * Canonical rule check for legal plays:
 * 1. When leading (trick.length === 0): any card in hand is legal (including '2' on trick 0;
 *    Same-2 simply does not activate on trick 0).
 * 2. When following (trick.length > 0): must follow ledSuit if holding any.
 */
export const legalCardsFor = (hand: Card[], trick: TrickEntry[], _trickNo: number): Card[] => {
  if (!Array.isArray(hand) || hand.length === 0) return [];
  if (!Array.isArray(trick) || trick.length === 0) {
    return [...hand];
  }
  const ledSuit = trick[0]?.card?.suit;
  if (!ledSuit) return [...hand];
  const sameSuit = hand.filter(c => c.suit === ledSuit);
  return sameSuit.length > 0 ? sameSuit : [...hand];
};

/**
 * Canonical card power resolution (confirmed Rule.md §21 behavior):
 * - ♥Q = 10000 ONLY when ♠A is in the trick.
 * - ♠A = 9000.
 * - 正J = 8000 (suit === trump), 裏J = 7000 (sameColorSuitOf(trump)).
 * - セイム2 = 6000 ONLY when trickNo > 0 AND all 5 cards in the complete trick match ledSuit.
 */
export const cardPowerCanonical = (
  contract: { suit?: string } | null | undefined,
  trickNo: number,
  card: Card | null | undefined,
  trick: TrickEntry[],
): number => {
  if (!card) return 0;
  const ledSuit = trick.length > 0 && trick[0]?.card ? trick[0].card.suit : card.suit;
  const hasMighty = trick.some(t => t.card?.id === '♠A');
  if (hasMighty && card.id === '♥Q') return 10000;
  if (card.id === '♠A') return 9000;

  const isNT = !contract || contract.suit === 'NT';
  const trump = isNT ? null : (contract?.suit as Suit | undefined);
  if (!isNT && trump) {
    if (card.rank === 'J' && card.suit === trump) return 8000;
    if (card.rank === 'J' && card.suit === sameColorSuitOf(trump)) return 7000;
  }

  const allSameSuit = trick.length >= 5 && trick.every(t => t.card?.suit === ledSuit);
  if (trickNo > 0 && allSameSuit && card.rank === '2' && card.suit === ledSuit) {
    return 6000;
  }

  if (!isNT && trump && card.suit === trump) return 5000 + RANKS.indexOf(card.rank);
  if (card.suit === ledSuit) return 3000 + RANKS.indexOf(card.rank);
  return 1000 + RANKS.indexOf(card.rank);
};

export const defaultStrategy = (): StrategyParams => ({
  // MECE tactical expected-value weights
  W_WIN: 10.0,
  W_POINTS: 1.0,
  W_TRICKS: 0.3,
  W_ALLTAKE: 20.0,

  // Tactic prior weights
  W_MATCH: 2.0,
  W_ANALYTIC: 3.0,
  W_EXPERIENCE: 1.5,
  W_RISK: 1.5,
  priorTemperature: 0.8,
  experienceBlendRatio: 0.4,

  enableTacticEngine: true,
  mctsNodeBudget: 60000,
  useDeterministicSeed: 1.0,

  // Same-2 tuning
  sameTwoThreatWeight: 1.5,
  sameTwoRiskWeight: 1.0,
  sameTwoResidualWeight: 0.8,
  aCutRiskThreshold: 0.65,
  sameTwoAttackChance: 0.55,
  sameTwoDefenseMargin: 0.25,
  sameTwoTrumpBonus: 1.5,
  sameTwoSideBonus: 1.0,
  sameTwoTimingEarly: 1.5,
  sameTwoTimingMid: 1.2,
  sameTwoTimingLate: 0.8,

  // Core strategy + Precision COM defaults
  bidThreshold: 2.0, riskTolerance: 0.5, leadAggression: 0.6, followAggression: 0.4,
  trumpBonus: 0.6, mightyBonus: 2.0, safeAceWeight: 0.7, roleCardPreservation: 0.6,
  deputyFeedBias: 0.5, opponentInferenceWeight: 0.4, suitConflictWeight: 0.6,
  mightyShadowWeight: 0.3, weakOpponentBoost: 0.3, bluffLossMultiplier: 0.6,
  cooperationBonus: 0.5, ntPreference: 0.85, ntSuitLengthBonus: 1.2, ntAceWeight: 1.5,
  ntMightyBonus: 2.5, highBidNtThreshold: 17, aceWeakSuitBonus: 0.3, aceShortBonus: 0.15,
  aceLongPenalty: 0.15, sameTwoAceCounter: 0.3, sameTwoShortBonus: 0.4, sameTwoLongPenalty: 0.25,
  sameTwoHighBidBonus: 0.2, trumpExhaustionThreshold: 3, baitModeWindow: 2, baitMinTrumps: 4,
  strongTrumpLeadAggression: 0.7, aceCashUrgency: 1.0, pointCardSafetyThreshold: 0.5,
  tenHoldThreshold: 0.6, nonTrumpAceWaiting: 0.5, baitBackJWindow: 3, baitBackJChance: 0.6,
  faceCardOnNapWin: 0.9, preserveNextStronger: 0.9, deputyRevealUrgency: 0.5,
  deputyCoverWeight: 0.5, sameTwoDeputyBonus: 0.5, allyFaceCardBonus: 0.9,
  napWeaknessLeadWeight: 0.8, trumpAvoidWeight: 0.9, sameColorSuitAvoid: 0.8,
  spadeLeadPriority: 0.7, nonDeclaredSuitWeight: 0.6, queenHoardWeight: 0.6,
  sameTwoHoardWeight: 0.5, allyYieldBonus: 0.5, allySameTwoLeadChance: 0.55, allySameTwoWindow: 4,
  teamCooperationWeight: 1.5, feedBonusWeight: 1.0, overkillPenalty: 2.0,

  // Deep precision MCTS & Search settings
  mctsSimulations: 480,
  mctsExploration: 1.35,
  maxThinkTimeMs: 3200,
  handInferenceWeight: 0.6,
  rolloutPolicyWeight: 0.85,
  bayesUpdateRate: 0.05,
  ntMightyHoldThreshold: 8, ntMightyShadowWeight: 1.5, ntAceLeadPriority: 1.2,
  ntVoidExploitWeight: 1.5, ntDeputyFeedChance: 0.8, ntEarlyLeadAggression: 0.7, ntLateGameSafety: 1.0,
  ntAceProtectLeadWeight: 1.5, ntSameTwoGuardWeight: 1.2, allyVoidExploitWeight: 1.0,
  deputyBluffWeight: 0.8, ntDeputyMightyHoldThreshold: 8, ntMightyEmergencyTrick: 5,
  napEarlyTrumpLeadWeight: 1.5, napEarlyTrumpLeadMaxTrick: 3, napEarlyTrumpMinCount: 4,
  deputyOvertrumpWeight: 1.8,

  // Deep auction rollout & pacing
  bidTimeBudgetMs: 1400,
  bidMaxSamples: 180,
  bidSafetyMargin: 0.4,
  bidSimCount: 40,
  planAccuracyWeight: 2.0, overbidPenalty: 2.0, underbidPenalty: 1.0, planAccuracyBonus: 2.0,
  winPointMap: [0, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20],
  lossPointMap: [0, 2, 4, 5, 7, 9, 11, 13, 15, 17, 20],
  bidPacingMs: 2200,
  bidStartValue: 13,
  tossUpSafetyMargin: 0.4, tossUpSafetyMarginBottom: 0.2,
  signalS1Bonus: 1, signalS2Bonus: 2, signalThreeRoleBonus: 4, signalS3Bonus: 2,
  s1RequiredMinorCards: 2, s3RequiredAces: 2,
  sameColorBidderLimit: 2, ntBidderLimit: 2, s2ThreeRoleExtra: 1,
  goldenFormationBonus: 3.0, deputyOvertrumpPenalty: 4.0, lastSeatDuckBonus: 2.0,
  det_w_bid: 1.2, det_w_void: 3.5, det_w_follow: 0.5, det_w_feed: 1.0,
  oracleSamples: 320, oracleMctsTimeMs: 500,
  weightPlayQuality: 5.0, weightFeedSuccess: 3.0, weightSignalSuccess: 2.0,
  weightGoldenFormation: 1.0, weightPlanAccuracy: 3.0, weightBiddingQuality: 2.0,
  weightNapAttempts: 4.0, weightMatchQuality: 2.0, weightRoleWinRate: 2.0,
  weightOverkill: 2.0, weightDeputyOvertrump: 3.0, weightOpportunityLoss: 3.0, weightWastedAce: 1.0,
  voidStrategyWeight: 1.0, isolatedFaceDiscardBonus: 0.6, trumpCountForVoid: 5,
  lowBidVoidPenalty: 1.5, midBidVoidPenalty: 0.5, highBidVoidBonus: 0.8,
  voidLeadProbability: 0.55, cutTrickValue: 2.0, isolatedFaceThreshold: 2,
  ntVoidPenalty: 3.0, ntHighBidVoidBonus: 1.5,
  nnWeights: {
    bias: 0.0, handStrength: 0.5, trumpRemaining: 0.3, pointsNeeded: -0.4, trickNo: -0.2,
    isNap: 0.3, isDeputy: 0.1, isAlly: -0.1, hasMighty: 0.8,
  },
  expHitWeight: 1.0, similarityThreshold: 5.0,
  bidRolloutRealPolicyRate: 1.0, bidRealPolicyMaxTrick: 10,
  playQualityFactor: 1.0, playQualitySamples: 0, playQualityWins: 0,
  bayesVoidWeight: 3.0, bayesFollowWeight: 0.5, bayesFeedWeight: 1.0,
  bayesBidWeight: 1.0, bayesDecay: 0.95, bayesPrior: 0.3,
  teamSignalStrength: 0.6, teamSignalDecay: 0.9, deputyInferWeight: 0.7,
  experienceBlendWeight: 0.4, experienceMinSamples: 3,
  endgameTrickThreshold: 5, endgameMaxCombinations: 250000,
  openingBookTricks: 3, openingBookMinSamples: 20, openingBookWeight: 0.5,
  allTakeRiskWeight: 1.5, allTakeLookaheadTricks: 3,
  sameTwoAggressiveLeadChance: 0.7,
  deputyCallSuitBonus: 0.5, deputyBidSuitBonus: 0.3,
  opponentArchetypeMix: 0.3,
  positionBonusLast: 0.3, positionBonusFirst: 0.2,
  bidSpeedFastThreshold: 500, bidSpeedSlowThreshold: 3000,
  bidSpeedBonusFast: 0.2, bidSpeedBonusSlow: -0.1,
  humanLogBlendWeight: 0.2,
  mctsRave: true, mctsRaveBias: 80,
  thinkTimeWeight: 0.3,
  elitismCount: 2, championStreak: 3, paretoMargin: 0.0,
  validationSplit: 0.2, significanceLevel: 0.05,
  minSamplesForPromotion: 100, minImprovementThreshold: 0.02,
  rollbackWindow: 5, learningRateEMA: 0.1, matchesPerGeneration: 10,
  banditUCBConstant: 1.414, mutationRate: 0.15, maxParamChangeRate: 0.1,
  metricWeightAvgValueLoss: 5.0, metricWeightEndgameAccuracy: 2.0,
  metricWeightOpeningAccuracy: 1.5, metricWeightSameTwoUtilization: 1.5,
  metricWeightTrumpEfficiency: 2.0, metricWeightVoidExploitSuccess: 1.5,
  metricWeightAllTakeAvoidance: 2.0, metricWeightOvertrickAvoidance: 1.5,
  metricWeightBidCalibration: 3.0, metricWeightBidGap: 2.5,
  metricWeightEarlyBidQuality: 2.0, metricWeightDeputyCallAccuracy: 2.5,
  metricWeightRoleAwareness: 1.5, metricWeightFeedSuccessRate: 2.0,
  metricWeightSignalCoherence: 1.0,
  normalizationValueLoss: 1.0, normalizationBidGap: 7.0, normalizationTrumpEfficiency: 2.0,
  metricMinSamples: 20, compositeScoreMethod: 'weightedSum',
  maxScoreImprovementPerGen: 0.15, maxMetricVariance: 0.3,
  napRoleThreshold1: 22, napRoleThreshold2: 17, napRoleThreshold3: 13,
  deputyRoleThreshold1: 12, deputyRoleThreshold2: 8, deputyRoleThreshold3: 5,
  supportLimitWeight: 0.7, supportLimitDivisor: 2,
  sameSuitRaiseBonus: 1.0, sameColorSupportBonus: 0.8,
  sameColorSameBidBonus: 0.5, crossColorCompeteBonus: 0.3,
  auctionObservationMs: 1800, auctionRiskTolerance: 0.5,
  bidStepwiseAggression: 0.6,
  weightBidGap: 3.0, weightBidAccuracy: 2.0, weightDeputySignal: 3.0,
  weightStageCount: 1.0, weightRoleAccuracy: 2.0,
});

export const sweetSpotFactor = (p: number): number => {
  const target = 0.55;
  const width = 0.4;
  return Math.exp(-Math.pow(p - target, 2) / (2 * Math.pow(width, 2)));
};

export const estimatedWinRate = (strength: number, num: number): number => {
  const base = CALIBRATION[num] || 0.05;
  return Math.max(0.01, Math.min(0.99, base + (strength - 10) * 0.06));
};

export const findMaxHonestBid = (strength: number): number => {
  let max = 12;
  for (let n = 13; n <= 20; n++) {
    if (estimatedWinRate(strength, n) >= 0.35) max = n;
  }
  return max;
};

export const sameColorSuitOf = (suit: string | null | undefined): BidSuit => {
  if (suit === '♣') return '♠';
  if (suit === '♠') return '♣';
  if (suit === '♦') return '♥';
  if (suit === '♥') return '♦';
  return 'NT';
};

export const isSameColorSuit = (s1: string, s2: string): boolean => sameColorSuitOf(s1) === s2;

export const quantizeStrength = (s: number): number => Math.round(s * 2) / 2;
export const bidExperienceKey = (strength: number, type: string, num: number): string => `${strength}:${type}:${num}`;
export const callExperienceKey = (id: string, suit: string): string => `${id}:${suit}`;
export const playExperienceKey = (role: string, phase: string, points: string, rank: string): string => `${role}:${phase}:${points}:${rank}`;

export const rankTierOf = (rank: Rank): 'high' | 'mid' | 'low' =>
  RANKS.indexOf(rank) > 9 ? 'high' : RANKS.indexOf(rank) > 5 ? 'mid' : 'low';
export const trickPhaseOf = (trickNo: number): 'early' | 'mid' | 'late' =>
  trickNo < 3 ? 'early' : trickNo < 7 ? 'mid' : 'late';
export const pointsTierOf = (pts: number): 'zero' | 'mid' | 'high' =>
  pts === 0 ? 'zero' : pts < 3 ? 'mid' : 'high';

export const experienceConfidence = (samples: number): number => Math.min(1, samples / 10);
export const blendWithExperience = (p: number, exp: { samples: number; wins: number } | null | undefined): number =>
  exp && exp.samples >= 3 ? (p * 0.7 + (exp.wins / exp.samples) * 0.3) : p;

export interface HighBidBonusRow {
  readonly napoleon: number;
  readonly adjutant: number;
  readonly coalition: number;
}

/**
 * High-declaration win bonus added to final rating:
 * - Normal (with Deputy):
 *   - 16 win: Napoleon +3, Coalition -1 each (Deputy 0)
 *   - 17 win: Napoleon +6, Coalition -2 each (Deputy 0)
 *   - 18..20 win: Napoleon +9, Coalition -3 each (Deputy 0)
 * - Solo (ひとり立ち, 4 Coalition opponents):
 *   - 15..20 win: Napoleon +8, all other 4 players -2 each (exact zero-sum)
 * - Loss / all-take loss / below threshold: 0 (no failure penalty)
 */
export const HIGH_BID_BONUS_TABLE: Readonly<Record<number, HighBidBonusRow>> = {
  16: { napoleon: 3, adjutant: 0, coalition: -1 },
  17: { napoleon: 6, adjutant: 0, coalition: -2 },
  18: { napoleon: 9, adjutant: 0, coalition: -3 },
  19: { napoleon: 9, adjutant: 0, coalition: -3 },
  20: { napoleon: 9, adjutant: 0, coalition: -3 },
};

export const SOLO_HIGH_BID_BONUS = {
  minBid: 15,
  napoleon: 8,
  coalition: -2,
} as const;

export interface HighBidBonusInput {
  nap: number;
  deputy: number;
  solo: boolean;
  bid: number;
  made: boolean;
  allTakeLoss?: boolean;
}

export function computeHighBidBonusDeltas(input: HighBidBonusInput): number[] {
  const deltas = [0, 0, 0, 0, 0];
  if (!input.made || input.allTakeLoss) return deltas;
  const nap = input.nap;
  if (!Number.isInteger(nap) || nap < 0 || nap > 4) return deltas;
  const bid = Math.round(Number(input.bid) || 0);

  const isSolo = Boolean(input.solo) || input.deputy === nap || input.deputy < 0 || input.deputy > 4;
  if (isSolo) {
    if (bid < SOLO_HIGH_BID_BONUS.minBid) return deltas;
    deltas[nap] = SOLO_HIGH_BID_BONUS.napoleon;
    for (let s = 0; s < 5; s++) {
      if (s !== nap) deltas[s] = SOLO_HIGH_BID_BONUS.coalition;
    }
    return deltas;
  }

  const row = HIGH_BID_BONUS_TABLE[bid];
  if (!row) return deltas;

  deltas[nap] = row.napoleon;
  deltas[input.deputy] = row.adjutant;
  for (let s = 0; s < 5; s++) {
    if (s !== nap && s !== input.deputy) deltas[s] = row.coalition;
  }
  return deltas;
}

export interface MatchRatingChange {
  outcome: 'win' | 'draw' | 'loss';
  delta: number;
  placement: number;
  tie: { group: number[]; count: number; broken?: boolean } | null;
  abandoned: boolean;
  abandonPenalty: number;
  baseDelta: number;
  scoreDelta?: number;
  declarationDelta?: number;
  breakdown: { rank: number; declarationDelta?: number; rounds: any[] };
}

export const matchRatingChanges = (
  matchScores: number[],
  abandonedSeats: number[] = [],
  options: { forceBreakTie?: boolean; rounds?: Array<HighBidBonusInput & { round?: number }> } = {},
): MatchRatingChange[] => {
  const abandoned = new Set(Array.isArray(abandonedSeats) ? abandonedSeats : []);
  const forceBreak = options.forceBreakTie === true;
  const rounds = Array.isArray(options.rounds) ? options.rounds : [];

  const sorted = matchScores.map((s, i) => ({ score: s, seat: i }))
    .sort((a, b) => b.score - a.score || a.seat - b.seat);

  const results: Array<{ delta: number; placement: number; tie: { group: number[]; count: number } | null }> = Array(5);
  let pos = 0;
  while (pos < 5) {
    let end = pos;
    while (end + 1 < 5 && sorted[end + 1].score === sorted[pos].score) end++;
    const ranks: number[] = [];
    for (let r = pos + 1; r <= end + 1; r++) ranks.push(r);
    const totalPts = ranks.reduce((sum, r) => sum + RATING_BASE[r], 0);
    const avgPts = Math.round((totalPts / ranks.length) * 10) / 10;
    const displayRank = pos + 1;

    for (let i = pos; i <= end; i++) {
      const seat = sorted[i].seat;
      results[seat] = {
        delta: avgPts,
        placement: displayRank,
        tie: ranks.length > 1 ? { group: ranks.slice(), count: ranks.length } : null,
      };
    }
    pos = end + 1;
  }

  const declarationDeltas = [0, 0, 0, 0, 0];
  const roundBreakdowns: Array<Array<{ round: number; declarationDelta: number }>> = Array.from({ length: 5 }, () => []);
  rounds.forEach((rd, idx) => {
    const bonus = computeHighBidBonusDeltas(rd);
    const roundNo = Number(rd.round) || idx + 1;
    for (let s = 0; s < 5; s++) {
      declarationDeltas[s] += bonus[s];
      roundBreakdowns[s].push({ round: roundNo, declarationDelta: bonus[s] });
    }
  });

  return matchScores.map((score, i) => {
    const r = results[i];
    const isAbandoned = abandoned.has(i);
    const abandonPenalty = isAbandoned ? -30 : 0;
    const scoreDelta = Math.round(score * SCORE_RATE_MULTIPLIER * 10) / 10;
    const declDelta = Math.round(declarationDeltas[i] * 10) / 10;
    const delta = Math.round((r.delta + scoreDelta + declDelta + abandonPenalty) * 10) / 10;
    let outcome: 'win' | 'draw' | 'loss' = 'loss';
    if (r.placement === 1) outcome = 'win';
    else if (r.placement === 2 || r.placement === 3) outcome = 'draw';
    if (isAbandoned) outcome = 'loss';

    return {
      outcome,
      delta,
      placement: r.placement,
      tie: forceBreak && r.tie ? { ...r.tie, broken: true } : r.tie,
      abandoned: isAbandoned,
      abandonPenalty,
      baseDelta: r.delta,
      scoreDelta,
      declarationDelta: declDelta,
      breakdown: { rank: r.placement, declarationDelta: declDelta, rounds: roundBreakdowns[i] },
    };
  });
};

export const hasBottomTie = (matchScores: number[]): boolean => {
  const ranked = matchScores.map((s, i) => ({ s, i })).sort((a, b) => b.s - a.s || a.i - b.i);
  if (ranked.length < 5) return false;
  return ranked[3].s === ranked[4].s;
};

export const computeEloDelta = (myElo: number, oppElos: number[], outcome: string): number => {
  if (!Array.isArray(oppElos) || !oppElos.length) return 0;
  let expected = 0;
  for (const elo of oppElos) expected += 1 / (1 + Math.pow(10, (elo - myElo) / 400));
  expected /= oppElos.length;
  const score = outcome === 'win' ? 1 : 0;
  return Math.round(32 * (score - expected));
};

export const rateRound = (
  seat: number,
  roundData: { nap: number; deputy: number; solo: boolean; num: number; won: boolean; takenPoints: number[] },
  _params?: any,
  weight = 1,
): number => {
  const { nap, deputy, solo, num, won, takenPoints } = roundData;
  if (!Number.isFinite(seat) || seat < 0 || seat > 4) return 0;
  const isNapSide = seat === nap || (!solo && seat === deputy);
  let score = 0;
  if (isNapSide) {
    score += won ? (2.0 + (num - 13) * 0.5) : -(0.5 + (num - 13) * 0.1);
    score += (takenPoints[seat] || 0) * 0.05;
  } else {
    score += !won ? (0.5 + (num - 13) * 0.1) : -1.5;
    score += (takenPoints[seat] || 0) * 0.05;
  }
  return Math.max(-3, Math.min(3, score)) * weight;
};

export const updateStrategyFromExperience = (baseParams: StrategyParams, stats: Record<string, number>): StrategyParams => {
  const p = { ...baseParams };
  if (stats.aceHoldWins > 100 && stats.aceHoldWinRate > stats.acePlayWinRate + 0.05) {
    p.safeAceWeight = Math.min(1.0, p.safeAceWeight + 0.1);
  } else if (stats.acePlayWins > 100 && stats.acePlayWinRate > stats.aceHoldWinRate + 0.05) {
    p.safeAceWeight = Math.max(0.1, p.safeAceWeight - 0.1);
  }
  if (stats.highBidSuccessRate > 0.6 && stats.highBidAttempts > 50) {
    p.bidThreshold = Math.max(1.5, p.bidThreshold - 0.1);
  } else if (stats.highBidSuccessRate < 0.3 && stats.highBidAttempts > 50) {
    p.bidThreshold = Math.min(5.0, p.bidThreshold + 0.1);
  }
  return p;
};

export const isParetoImprovement = (
  newMetrics: Record<string, number>,
  oldMetrics: Record<string, number>,
  metricKeys: readonly string[] = METRIC_KEYS,
  margin = 0.0,
): boolean => {
  let hasImprovement = false;
  for (const key of metricKeys) {
    const newVal = Number(newMetrics[key]);
    const oldVal = Number(oldMetrics[key]);
    if (!Number.isFinite(newVal) || !Number.isFinite(oldVal)) continue;
    const direction = METRIC_DIRECTION[key];
    const improvement = direction ? (newVal - oldVal) : (oldVal - newVal);
    if (improvement < -margin) return false;
    if (improvement > margin) hasImprovement = true;
  }
  return hasImprovement;
};

export const computeCompositeScore = (metrics: Record<string, number>): number => {
  let score = 0;
  let totalWeight = 0;
  for (const key of METRIC_KEYS) {
    const val = Number(metrics[key]);
    if (!Number.isFinite(val)) continue;
    const weight = METRIC_WEIGHTS[key] || 1.0;
    const direction = METRIC_DIRECTION[key];
    const normalized = direction ? Math.min(1, Math.max(0, val)) : Math.min(1, Math.max(0, 1 - val));
    score += normalized * weight;
    totalWeight += weight;
  }
  return totalWeight > 0 ? score / totalWeight : 0;
};

export const isStatisticallySignificant = (newScores: number[], oldScores: number[]): boolean => {
  if (!Array.isArray(newScores) || !Array.isArray(oldScores)) return false;
  if (newScores.length < 5 || oldScores.length < 5) return false;
  const mean = (arr: number[]) => arr.reduce((s, v) => s + v, 0) / arr.length;
  const variance = (arr: number[]) => {
    const m = mean(arr);
    return arr.reduce((s, v) => s + (v - m) ** 2, 0) / (arr.length - 1);
  };
  const n1 = newScores.length;
  const n2 = oldScores.length;
  const m1 = mean(newScores);
  const m2 = mean(oldScores);
  const v1 = variance(newScores);
  const v2 = variance(oldScores);
  if (v1 === 0 && v2 === 0) return m1 > m2;
  const se = Math.sqrt(v1 / n1 + v2 / n2);
  if (se === 0) return m1 > m2;
  const t = (m1 - m2) / se;
  const df = n1 + n2 - 2;
  const threshold = df < 30 ? 2.0 : df < 100 ? 1.70 : 1.66;
  return t > threshold;
};

export const sampleMean = (arr: number[]): number => arr.length ? arr.reduce((s, v) => s + v, 0) / arr.length : 0;
export const sampleStd = (arr: number[]): number => {
  if (arr.length < 2) return 0;
  const m = sampleMean(arr);
  return Math.sqrt(arr.reduce((s, v) => s + (v - m) ** 2, 0) / (arr.length - 1));
};

export const PARAM_BOUNDS: Record<string, [number, number]> = {
  W_WIN: [5.0, 30.0], W_POINTS: [0.5, 5.0], W_TRICKS: [0.1, 2.0], W_ALLTAKE: [10.0, 50.0],
  W_MATCH: [0.5, 5.0], W_ANALYTIC: [1.0, 8.0], W_EXPERIENCE: [0.5, 5.0], W_RISK: [0.5, 5.0],
  priorTemperature: [0.3, 2.0], experienceBlendRatio: [0.0, 1.0],
  mctsNodeBudget: [1000, 20000], useDeterministicSeed: [0.0, 1.0],
  sameTwoThreatWeight: [0.5, 3.0], sameTwoRiskWeight: [0.5, 2.0], sameTwoResidualWeight: [0.3, 1.5],
  aCutRiskThreshold: [0.1, 0.9], sameTwoAttackChance: [0.3, 0.8],
  sameTwoDefenseMargin: [0.1, 0.5], sameTwoTrumpBonus: [0.5, 3.0], sameTwoSideBonus: [0.3, 2.0],
  sameTwoTimingEarly: [0.5, 2.5], sameTwoTimingMid: [0.5, 2.0], sameTwoTimingLate: [0.3, 1.5],
  bidThreshold: [2, 3.5], riskTolerance: [0.1, 1.0], leadAggression: [0.1, 1.0],
  followAggression: [0.1, 1.0], trumpBonus: [0.1, 2.0], mightyBonus: [0.5, 5.0],
  safeAceWeight: [0.1, 1.0], roleCardPreservation: [0.1, 1.0], deputyFeedBias: [0.1, 1.0],
  opponentInferenceWeight: [0.0, 1.0], suitConflictWeight: [0.0, 2.0],
  mightyShadowWeight: [0.0, 1.0], weakOpponentBoost: [0.0, 1.0], bluffLossMultiplier: [0.1, 2.0],
  cooperationBonus: [0.0, 1.0], ntPreference: [0.5, 1.5], ntSuitLengthBonus: [0.0, 3.0],
  ntAceWeight: [0.5, 3.0], ntMightyBonus: [1.0, 5.0], highBidNtThreshold: [13, 20],
  mctsSimulations: [10, 2000], mctsExploration: [0.5, 2.0], maxThinkTimeMs: [500, 5000],
  bidTimeBudgetMs: [100, 2000], bidMaxSamples: [20, 250], bidSafetyMargin: [0.1, 3.0], bidSimCount: [10, 120],
  bidPacingMs: [1200, 6000], bidStartValue: [13, 13],
  auctionObservationMs: [1000, 4000], auctionRiskTolerance: [0.2, 0.9],
  bidStepwiseAggression: [0.3, 1.0],
};

export const clampToBounds = (key: string, value: number): number => {
  const bounds = PARAM_BOUNDS[key];
  if (!bounds) return value;
  return Math.max(bounds[0], Math.min(bounds[1], value));
};

export const mutateStrategy = (base: StrategyParams, rate: number): StrategyParams => {
  const out: StrategyParams = { ...base };
  for (const k of Object.keys(out)) {
    if (k === 'nnWeights') {
      out.nnWeights = { ...out.nnWeights };
      for (const nk of Object.keys(out.nnWeights)) {
        if (Math.random() < 0.1) out.nnWeights[nk] += (Math.random() * 2 - 1) * rate * 0.5;
      }
      continue;
    }
    if (k === 'lossPointMap' || k === 'winPointMap') {
      out[k] = [...out[k]];
      for (let i = 1; i < out[k].length; i++) {
        if (Math.random() < 0.1) {
          const delta = (Math.random() * 2 - 1) * rate;
          out[k][i] = Math.round(Math.max(0, Math.min(20, out[k][i] + delta)));
        }
      }
      continue;
    }
    if (typeof out[k] !== 'number') continue;
    if (Math.random() < 0.1) {
      const delta = (Math.random() * 2 - 1) * rate;
      let val = out[k] * (1 + delta);
      if (PARAM_BOUNDS[k]) {
        const [min, max] = PARAM_BOUNDS[k];
        val = Math.max(min, Math.min(max, val));
      }
      out[k] = val;
    }
  }
  return out;
};

export const crossoverStrategy = (parentA: StrategyParams, parentB: StrategyParams): StrategyParams => {
  const child: StrategyParams = { ...parentA };
  for (const k of Object.keys(parentA)) {
    if (k === 'nnWeights') {
      child.nnWeights = {};
      for (const nk of Object.keys(parentA.nnWeights)) {
        child.nnWeights[nk] = Math.random() < 0.5 ? parentA.nnWeights[nk] : parentB.nnWeights[nk];
      }
      continue;
    }
    if (k === 'lossPointMap' || k === 'winPointMap') {
      child[k] = parentA[k].map((v: number, i: number) => Math.random() < 0.5 ? v : parentB[k][i]);
      continue;
    }
    if (typeof parentA[k] === 'boolean') continue;
    if (Math.random() < 0.5) child[k] = parentB[k];
  }
  return child;
};
