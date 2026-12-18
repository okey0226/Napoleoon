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
  bidNum?: number;
  effectiveNum?: number;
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
  mult?: number;
  playoff?: boolean;
  playoffCount?: number;
  contract?: Contract | null;
  publicAllLastInfo?: {
    isAllLast: boolean;
    auctionBidNum: number;
    soloForced: boolean;
    hasConditionalUpgrade: boolean;
    upgradeConditionLabel: string | null;
    upgradeBidNum: number | null;
    upgradeIsPlayoff: boolean;
    candidateBids: number[];
    minPossibleBid: number;
    maxPossibleBid: number;
  };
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
 *   - d >= 15 win: Napoleon 8 + 4*(d - 15), other 4 each -2 - (d - 15) (strict zero-sum)
 *   - 14 or below: 0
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
  baseNapoleon: 8,
  stepNapoleon: 4,
  baseCoalition: -2,
  stepCoalition: -1,
  napoleon: 8,
  coalition: -2,
} as const;

export const PEAK_AXIS_WEIGHT = 0.5;
export const PEAK_ADJUTANT_CREDIT = 0;

export function computeSoloHighBidBonuses(bid: number): { napoleon: number; coalition: number } {
  const d = Math.round(Number(bid) || 0);
  if (d < SOLO_HIGH_BID_BONUS.minBid) return { napoleon: 0, coalition: 0 };
  const diff = d - SOLO_HIGH_BID_BONUS.minBid;
  return {
    napoleon: SOLO_HIGH_BID_BONUS.baseNapoleon + SOLO_HIGH_BID_BONUS.stepNapoleon * diff,
    coalition: SOLO_HIGH_BID_BONUS.baseCoalition - diff,
  };
}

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
    const { napoleon, coalition } = computeSoloHighBidBonuses(bid);
    deltas[nap] = napoleon;
    for (let s = 0; s < 5; s++) {
      if (s !== nap) deltas[s] = coalition;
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

export type PeakRole = 'napoleon' | 'deputy';

export interface PeakRoundInput extends HighBidBonusInput {
  round?: number;
  suit?: BidSuit;
  points?: number;
}

export interface PeakAxisSeatResult {
  seat: number;
  peakValue: number;
  peakDeclaration: number | null;
  peakRole: PeakRole | null;
  peakSolo: boolean;
  peakSuit: BidSuit | null;
  peakRank: number;
  isTie: boolean;
  peakDelta: number;
  label: string;
  displayText: string;
}

export interface PeakCumulativeStanding extends PeakAxisSeatResult {
  name: string;
}

export interface PeakTrophyShape {
  axisValue: number;
  label: string;
  declaration: number;
  suit: BidSuit;
  solo: boolean;
  callCardId: string | null;
  hand: string[];
  points: number;
  round: number;
  achievedAt: number;
  mode?: 'com' | 'ranked' | 'friend';
}

const VALID_BID_SUITS: ReadonlySet<string> = new Set(['♣', '♦', '♥', '♠', 'NT']);
const VALID_52_CARD_ID_SET: ReadonlySet<string> = new Set(
  SUITS.flatMap(s => RANKS.map(r => `${s}${r}`)),
);

function normalizeBidSuit(raw: unknown): BidSuit {
  return typeof raw === 'string' && VALID_BID_SUITS.has(raw) ? (raw as BidSuit) : '♠';
}

export const PEAK_SUIT_BONUS: Readonly<Record<BidSuit, number>> = {
  '♣': 0,
  '♦': 0.1,
  '♥': 0.2,
  '♠': 0.3,
  'NT': 0.4,
};

export const PEAK_SOLO_BONUS = 6;

/**
 * Axis value for a successful Napoleon declaration (number primary, suit secondary):
 * Suit tiebreak: ♣+0.0 < ♦+0.1 < ♥+0.2 < ♠+0.3 < NT+0.4 (e.g. ♦15 = 15.1 < ♠15 = 15.3 < ♦16 = 16.1).
 * Solo >= 15 adds +6 (Solo15 => 21..21.4, Solo16..20 => 22..26.4), strictly above NT20 (20.4).
 * Solo <= 14 uses bid + suitBonus without solo boost. No success => 12.
 */
export function computeNapoleonPeakAxisValue(declaration: number, solo: boolean, suit: BidSuit): number {
  const d = Math.round(Number(declaration) || 0);
  if (d < 13) return 12;
  const safeSuit = normalizeBidSuit(suit);
  const suitBonus = PEAK_SUIT_BONUS[safeSuit] ?? 0;
  const base = solo && d >= 15 ? d + PEAK_SOLO_BONUS : d;
  return Math.round((base + suitBonus) * 10) / 10;
}

/**
 * Deputy credit is disabled: only Napoleon declarations count toward the Peak Declaration Axis.
 */
export function computeDeputyPeakAxisValue(_declaration: number): number {
  return 12;
}

export function formatPeakDeclarationLabel(
  declaration: number | null,
  suit: BidSuit | null,
  solo: boolean,
): string {
  if (declaration === null || !Number.isFinite(declaration) || declaration < 13) return '成功なし';
  const d = Math.round(declaration);
  if (solo) {
    return suit ? `ソロ${suit === 'NT' ? 'NT' : suit}${d}` : `ソロ${d}`;
  }
  if (suit === 'NT') return `NT${d}`;
  return `${suit ?? '♠'}${d}`;
}

export function formatPeakAxisDisplayText(peak: {
  peakValue: number;
  peakDeclaration: number | null;
  peakRole: PeakRole | null;
  peakSolo: boolean;
  peakSuit: BidSuit | null;
}): string {
  if (peak.peakRole !== 'napoleon' || peak.peakDeclaration === null) return '成功なし';
  return formatPeakDeclarationLabel(peak.peakDeclaration, peak.peakSuit, peak.peakSolo);
}

/**
 * Rounds an exact-sum-zero array of float deltas to 0.1R units using Largest Remainder
 * so the 5-player sum remains strictly 0 (0.0) without floating-point or rounding drift.
 */
function roundZeroSumTenths(rawValues: number[]): number[] {
  const scaled = rawValues.map(v => v * 10);
  const floored = scaled.map(v => Math.floor(v + 1e-12));
  const targetTenths = Math.round(scaled.reduce((a, b) => a + b, 0));
  let remainder = targetTenths - floored.reduce((a, b) => a + b, 0);

  if (remainder > 0) {
    const order = scaled
      .map((v, i) => ({ i, frac: v - floored[i], raw: rawValues[i] }))
      .sort((a, b) => b.frac - a.frac || b.raw - a.raw || a.i - b.i);
    for (let k = 0; k < order.length && remainder > 0; k++) {
      floored[order[k].i] += 1;
      remainder -= 1;
    }
  } else if (remainder < 0) {
    const order = scaled
      .map((v, i) => ({ i, frac: v - floored[i], raw: rawValues[i] }))
      .sort((a, b) => a.frac - b.frac || a.raw - b.raw || a.i - b.i);
    for (let k = 0; k < order.length && remainder < 0; k++) {
      floored[order[k].i] -= 1;
      remainder += 1;
    }
  }

  return floored.map(tenths => {
    const clean = tenths === 0 ? 0 : tenths / 10;
    return Object.is(clean, -0) ? 0 : clean;
  });
}

export function computePeakAxisEvaluation(
  rounds: readonly PeakRoundInput[] = [],
  peakWeight = PEAK_AXIS_WEIGHT,
): PeakAxisSeatResult[] {
  const safeWeight = Number.isFinite(peakWeight) ? peakWeight : PEAK_AXIS_WEIGHT;
  const best: Array<{
    value: number;
    declaration: number | null;
    role: PeakRole | null;
    solo: boolean;
    suit: BidSuit | null;
  }> = Array.from({ length: 5 }, () => ({
    value: 12,
    declaration: null,
    role: null,
    solo: false,
    suit: null,
  }));

  for (const r of rounds) {
    if (!r || !r.made || r.allTakeLoss) continue;
    const nap = r.nap;
    if (!Number.isInteger(nap) || nap < 0 || nap > 4) continue;
    const d = Math.round(Number(r.bid) || 13);
    if (d < 13 || d > 20) continue;
    const suit = normalizeBidSuit(r.suit);
    const isSolo = Boolean(r.solo) || r.deputy === nap || r.deputy < 0 || r.deputy > 4;

    const napVal = computeNapoleonPeakAxisValue(d, isSolo, suit);
    const curNap = best[nap];
    if (napVal > curNap.value || (napVal === curNap.value && curNap.role !== 'napoleon')) {
      best[nap] = {
        value: napVal,
        declaration: d,
        role: 'napoleon',
        solo: isSolo,
        suit,
      };
    }
  }

  const sorted = best
    .map((b, seat) => ({ value: b.value, seat }))
    .sort((a, b) => b.value - a.value || a.seat - b.seat);

  const rawDeltas = [0, 0, 0, 0, 0];
  const ranks = [1, 1, 1, 1, 1];
  const isTies = [false, false, false, false, false];

  let pos = 0;
  while (pos < 5) {
    let end = pos;
    while (end + 1 < 5 && sorted[end + 1].value === sorted[pos].value) end++;
    const count = end - pos + 1;
    let totalRankBase = 0;
    for (let r = pos + 1; r <= end + 1; r++) totalRankBase += RATING_BASE[r];
    const weightedAvg = (totalRankBase / count) * safeWeight;
    const displayRank = pos + 1;

    for (let i = pos; i <= end; i++) {
      const seat = sorted[i].seat;
      rawDeltas[seat] = weightedAvg;
      ranks[seat] = displayRank;
      isTies[seat] = count > 1;
    }
    pos = end + 1;
  }

  const zeroSumDeltas = roundZeroSumTenths(rawDeltas);

  return best.map((b, seat) => {
    const label = b.role === null || b.declaration === null
      ? '成功なし'
      : formatPeakDeclarationLabel(b.declaration, b.suit, b.solo);
    const displayText = formatPeakAxisDisplayText({
      peakValue: b.value,
      peakDeclaration: b.declaration,
      peakRole: b.role,
      peakSolo: b.solo,
      peakSuit: b.suit,
    });
    return {
      seat,
      peakValue: b.value,
      peakDeclaration: b.declaration,
      peakRole: b.role,
      peakSolo: b.solo,
      peakSuit: b.suit,
      peakRank: ranks[seat],
      isTie: isTies[seat],
      peakDelta: zeroSumDeltas[seat],
      label,
      displayText,
    };
  });
}

export function computePeakStandings(
  rounds: readonly PeakRoundInput[] = [],
  playerNames: readonly string[] = [],
  options: { peakWeight?: number } = {},
): PeakCumulativeStanding[] {
  const evaluated = computePeakAxisEvaluation(rounds, options.peakWeight);
  return evaluated
    .map(item => ({
      ...item,
      name: String(playerNames[item.seat] || `P${item.seat + 1}`),
    }))
    .sort((a, b) => b.peakValue - a.peakValue || a.seat - b.seat);
}

export function validateHand10CardIds(raw: unknown): string[] | null {
  if (!Array.isArray(raw) || raw.length !== 10) return null;
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    const id = typeof item === 'string'
      ? item.trim()
      : (item && typeof item === 'object' && typeof (item as { id?: unknown }).id === 'string'
        ? (item as { id: string }).id.trim()
        : '');
    if (!id || !VALID_52_CARD_ID_SET.has(id) || seen.has(id)) return null;
    seen.add(id);
    out.push(id);
  }
  return out;
}

export function buildPeakTrophyCandidate(input: {
  isNapoleon: boolean;
  made: boolean;
  allTakeLoss?: boolean;
  declaration: number;
  suit: BidSuit;
  solo: boolean;
  callCardId?: string | null;
  hand: unknown;
  points: number;
  round: number;
  achievedAt: number;
  mode?: 'com' | 'ranked' | 'friend';
}): PeakTrophyShape | undefined {
  if (!input.isNapoleon || !input.made || input.allTakeLoss) return undefined;
  const declaration = Math.round(Number(input.declaration) || 0);
  const points = Math.round(Number(input.points) || 0);
  if (declaration < 13 || declaration > 20) return undefined;
  if (points < declaration || points > 20 || (declaration < 20 && points === 20)) return undefined;
  const hand = validateHand10CardIds(input.hand);
  if (!hand) return undefined;
  const suit = normalizeBidSuit(input.suit);
  const solo = Boolean(input.solo);
  const callCardId = solo
    ? null
    : (typeof input.callCardId === 'string' && VALID_52_CARD_ID_SET.has(input.callCardId) ? input.callCardId : null);
  const round = Number.isFinite(input.round) ? Math.max(1, Math.min(30, Math.trunc(input.round))) : 1;
  const achievedAt = Number.isFinite(input.achievedAt) && input.achievedAt > 0 ? Math.trunc(input.achievedAt) : Date.now();
  const out: PeakTrophyShape = {
    axisValue: computeNapoleonPeakAxisValue(declaration, solo, suit),
    label: formatPeakDeclarationLabel(declaration, suit, solo),
    declaration,
    suit,
    solo,
    callCardId,
    hand,
    points,
    round,
    achievedAt,
  };
  if (input.mode === 'com' || input.mode === 'ranked' || input.mode === 'friend') {
    out.mode = input.mode;
  }
  return out;
}

export function normalizePeakTrophy(
  raw: unknown,
  fallbackMode?: 'com' | 'ranked' | 'friend',
): PeakTrophyShape | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as Record<string, unknown>;
  const declarationRaw = Number(obj.declaration);
  if (!Number.isInteger(declarationRaw) || declarationRaw < 13 || declarationRaw > 20) return undefined;
  const pointsRaw = Number(obj.points);
  if (!Number.isInteger(pointsRaw) || pointsRaw < declarationRaw || pointsRaw > 20) return undefined;
  if (declarationRaw < 20 && pointsRaw === 20) return undefined;
  if (typeof obj.suit !== 'string' || !VALID_BID_SUITS.has(obj.suit)) return undefined;
  const suit = obj.suit as BidSuit;
  const hand = validateHand10CardIds(obj.hand);
  if (!hand) return undefined;
  const achievedAtRaw = Number(obj.achievedAt);
  if (!Number.isFinite(achievedAtRaw) || achievedAtRaw <= 0) return undefined;

  const solo = Boolean(obj.solo);
  const callCardId = solo
    ? null
    : (typeof obj.callCardId === 'string' && VALID_52_CARD_ID_SET.has(obj.callCardId) ? obj.callCardId : null);
  const roundRaw = Number(obj.round);
  const round = Number.isFinite(roundRaw) ? Math.max(1, Math.min(30, Math.trunc(roundRaw))) : 1;
  const mode = obj.mode === 'com' || obj.mode === 'ranked' || obj.mode === 'friend' ? obj.mode : fallbackMode;

  const out: PeakTrophyShape = {
    axisValue: computeNapoleonPeakAxisValue(declarationRaw, solo, suit),
    label: formatPeakDeclarationLabel(declarationRaw, suit, solo),
    declaration: declarationRaw,
    suit,
    solo,
    callCardId,
    hand,
    points: pointsRaw,
    round,
    achievedAt: Math.trunc(achievedAtRaw),
  };
  if (mode) out.mode = mode;
  return out;
}

export function updateMatchPeakTrophy(
  current: PeakTrophyShape | undefined,
  candidate: PeakTrophyShape | undefined,
): PeakTrophyShape | undefined {
  if (!candidate) return current;
  if (!current) return candidate;
  return candidate.axisValue > current.axisValue ? candidate : current;
}

export function selectCareerPeakTrophy(
  games: ReadonlyArray<{ peakTrophy?: unknown; mode?: 'com' | 'ranked' | 'friend' }>,
): PeakTrophyShape | null {
  if (!Array.isArray(games) || games.length === 0) return null;
  let best: PeakTrophyShape | null = null;
  for (const g of games) {
    const normalized = normalizePeakTrophy(g?.peakTrophy, g?.mode);
    if (!normalized) continue;
    if (
      !best ||
      normalized.axisValue > best.axisValue ||
      (normalized.axisValue === best.axisValue && normalized.achievedAt < best.achievedAt)
    ) {
      best = normalized;
    }
  }
  return best;
}

export const MAX_ELITE_TROPHIES_PER_MATCH = 15;

export interface CareerEliteTrophyEntry extends PeakTrophyShape {
  gameId?: string;
}

export function isElitePeakTrophy(
  trophy: Pick<PeakTrophyShape, 'declaration' | 'solo'> | null | undefined,
): boolean {
  if (!trophy) return false;
  return trophy.declaration === 20 || (Boolean(trophy.solo) && trophy.declaration >= 15);
}

export function normalizeEliteTrophies(
  raw: unknown,
  fallbackMode?: 'com' | 'ranked' | 'friend',
  maxItems = MAX_ELITE_TROPHIES_PER_MATCH,
): PeakTrophyShape[] {
  if (!Array.isArray(raw) || raw.length === 0) return [];
  const out: PeakTrophyShape[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (out.length >= maxItems) break;
    const normalized = normalizePeakTrophy(item, fallbackMode);
    if (!normalized || !isElitePeakTrophy(normalized)) continue;
    const dedupKey = `${normalized.achievedAt}|${normalized.round}|${normalized.axisValue}|${normalized.hand.join(',')}`;
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);
    out.push(normalized);
  }
  return out;
}

export function appendMatchEliteTrophy(
  current: readonly PeakTrophyShape[] | undefined,
  candidate: PeakTrophyShape | undefined,
  maxItems = MAX_ELITE_TROPHIES_PER_MATCH,
): PeakTrophyShape[] {
  const base = Array.isArray(current) ? [...current] : [];
  if (!candidate || !isElitePeakTrophy(candidate)) return base;
  const sig = `${candidate.round}|${candidate.axisValue}|${candidate.hand.join(',')}`;
  if (base.some(item => `${item.round}|${item.axisValue}|${item.hand.join(',')}` === sig)) {
    return base;
  }
  if (base.length >= maxItems) return base;
  base.push(candidate);
  return base;
}

export function selectCareerEliteTrophies(
  games: ReadonlyArray<{
    id?: string;
    peakTrophy?: unknown;
    eliteTrophies?: unknown;
    mode?: 'com' | 'ranked' | 'friend';
  }>,
  options: {
    sortBy?: 'recent' | 'axis';
    category?: 'all' | 'bid20' | 'solo15';
  } = {},
): CareerEliteTrophyEntry[] {
  if (!Array.isArray(games) || games.length === 0) return [];
  const sortBy = options.sortBy ?? 'recent';
  const category = options.category ?? 'all';
  const out: CareerEliteTrophyEntry[] = [];
  const seenGlobal = new Set<string>();

  for (const g of games) {
    const gameEntries: PeakTrophyShape[] = [];
    const seenInGame = new Set<string>();
    const addToGame = (entry: PeakTrophyShape | undefined) => {
      if (!entry || !isElitePeakTrophy(entry)) return;
      const inGameKey = `${entry.round}|${entry.axisValue}|${entry.hand.join(',')}`;
      if (seenInGame.has(inGameKey)) return;
      seenInGame.add(inGameKey);
      gameEntries.push(entry);
    };

    for (const item of normalizeEliteTrophies(g?.eliteTrophies, g?.mode)) {
      addToGame(item);
    }
    addToGame(normalizePeakTrophy(g?.peakTrophy, g?.mode));

    for (const entry of gameEntries) {
      const globalKey = `${entry.achievedAt}|${entry.round}|${entry.axisValue}|${entry.hand.join(',')}`;
      if (seenGlobal.has(globalKey)) continue;
      seenGlobal.add(globalKey);
      if (category === 'bid20' && entry.declaration !== 20) continue;
      if (category === 'solo15' && !(entry.solo && entry.declaration >= 15)) continue;
      out.push({
        ...entry,
        ...(typeof g?.id === 'string' && g.id ? { gameId: g.id } : {}),
      });
    }
  }

  return out.sort((a, b) => {
    if (sortBy === 'axis') {
      return b.axisValue - a.axisValue || b.points - a.points || b.achievedAt - a.achievedAt;
    }
    return b.achievedAt - a.achievedAt || b.round - a.round || b.axisValue - a.axisValue;
  });
}

export interface MatchRatingChange {
  outcome: 'win' | 'draw' | 'loss';
  delta: number;
  placement: number;
  tie: { group: number[]; count: number; broken?: boolean } | null;
  abandoned: boolean;
  abandonPenalty: number;
  baseDelta: number;
  scoreDelta: number;
  declarationDelta: number;
  peakDelta: number;
  peakValue: number;
  peakDeclaration: number | null;
  peakRole: PeakRole | null;
  peakSolo: boolean;
  peakSuit: BidSuit | null;
  peakRank: number;
  blunderDelta: number;
  capAdjustment: number;
  stands: number;
  standWins: number;
  standLosses: number;
  blunderNotices: any[];
  breakdown: {
    rank: number;
    baseDelta: number;
    scoreDelta: number;
    declarationDelta: number;
    peakDelta: number;
    blunderDelta: number;
    capAdjustment: number;
    rounds: Array<{ round: number; declarationDelta: number; blunderDelta: number }>;
    allBlunders: any[];
  };
}

export const matchRatingChanges = (
  matchScores: number[],
  abandonedSeats: number[] = [],
  options: {
    forceBreakTie?: boolean;
    rounds?: Array<PeakRoundInput>;
    peakWeight?: number;
    cap?: number;
  } = {},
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

  const stands = [0, 0, 0, 0, 0];
  const standWins = [0, 0, 0, 0, 0];
  const standLosses = [0, 0, 0, 0, 0];
  const declarationDeltas = [0, 0, 0, 0, 0];
  const roundBreakdowns: Array<Array<{ round: number; declarationDelta: number; blunderDelta: number }>> = Array.from({ length: 5 }, () => []);
  rounds.forEach((rd, idx) => {
    if (rd.nap >= 0 && rd.nap <= 4) {
      stands[rd.nap] += 1;
      if (rd.made && !rd.allTakeLoss) standWins[rd.nap] += 1;
      else standLosses[rd.nap] += 1;
    }
    const bonus = computeHighBidBonusDeltas(rd);
    const roundNo = Number(rd.round) || idx + 1;
    for (let s = 0; s < 5; s++) {
      declarationDeltas[s] += bonus[s];
      roundBreakdowns[s].push({ round: roundNo, declarationDelta: bonus[s], blunderDelta: 0 });
    }
  });

  const peakAxis = computePeakAxisEvaluation(rounds, options.peakWeight);

  return matchScores.map((score, i) => {
    const r = results[i];
    const peak = peakAxis[i];
    const isAbandoned = abandoned.has(i);
    const abandonPenalty = isAbandoned ? -30 : 0;
    const scoreDelta = Math.round(score * SCORE_RATE_MULTIPLIER * 10) / 10;
    const declDelta = Math.round(declarationDeltas[i] * 10) / 10;
    const rawTotal = r.delta + scoreDelta + declDelta + peak.peakDelta + abandonPenalty;
    const roundedDelta = Math.round(rawTotal * 10) / 10;
    const delta = Object.is(roundedDelta, -0) ? 0 : roundedDelta;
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
      peakDelta: peak.peakDelta,
      peakValue: peak.peakValue,
      peakDeclaration: peak.peakDeclaration,
      peakRole: peak.peakRole,
      peakSolo: peak.peakSolo,
      peakSuit: peak.peakSuit,
      peakRank: peak.peakRank,
      blunderDelta: 0,
      capAdjustment: 0,
      stands: stands[i],
      standWins: standWins[i],
      standLosses: standLosses[i],
      blunderNotices: [],
      breakdown: {
        rank: r.placement,
        baseDelta: r.delta,
        scoreDelta,
        declarationDelta: declDelta,
        peakDelta: peak.peakDelta,
        blunderDelta: 0,
        capAdjustment: 0,
        rounds: roundBreakdowns[i],
        allBlunders: [],
      },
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
