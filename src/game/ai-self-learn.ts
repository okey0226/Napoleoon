// ai-self-learn.ts — Pure internal COM self-learning engine (bounded reinforcement + weight blending)

import { defaultStrategy } from './constants.ts';
import type { BidSuit, StrategyParams } from './constants.ts';

export const AI_RULE_VERSION = 13;

export const INTERNAL_SELF_LEARN_CONFIG = {
  enabled: true,
  serverIntervalMs: 90_000,
  serverInitialDelayMs: 12_000,
  maxGenerationsPerBoot: 500,
  localStorageKey: 'nap_com_learned_weights_v1',
  learningRate: 0.04,
} as const;

export interface RoundLearningSample {
  suit: BidSuit | string;
  bid: number;
  points: number;
  made: boolean;
  solo: boolean;
  napIsBot: boolean;
  deputyIsBot: boolean;
  blunderCount?: number;
}

export interface SelfPlayEvalMetrics {
  avgExternalRateDelta: number;
  napoleonWinRate: number; // 0..1
  blunderRatePerMatch: number; // >= 0
  highBidWinRate?: number; // win rate on bids >= 16 (optional)
  sampleMatches: number;
}

export interface SelfPlayPromotionDecision {
  promote: boolean;
  reasons: string[];
}

/** Strict safe ranges for tunable COM parameters so continuous self-learning never destabilizes play. */
const WEIGHT_BOUNDS: Record<string, [number, number]> = {
  W_WIN: [6.0, 16.0],
  W_POINTS: [0.5, 2.2],
  W_TRICKS: [0.1, 0.9],
  W_ALLTAKE: [14.0, 34.0],
  W_MATCH: [1.5, 3.0],
  W_ANALYTIC: [2.5, 5.0],
  W_EXPERIENCE: [0.0, 0.8],
  W_RISK: [1.2, 2.8],
  experienceBlendRatio: [0.0, 0.25],
  bidThreshold: [1.35, 3.0],
  bidSafetyMargin: [0.15, 0.95],
  riskTolerance: [0.22, 0.85],
  leadAggression: [0.3, 0.95],
  followAggression: [0.2, 0.85],
  trumpBonus: [0.35, 1.15],
  mightyBonus: [1.4, 3.2],
  safeAceWeight: [0.4, 1.2],
  roleCardPreservation: [0.65, 1.0],
  sameTwoThreatWeight: [0.9, 2.0],
  sameTwoRiskWeight: [0.8, 1.8],
  deputyFeedBias: [0.25, 1.05],
  teamCooperationWeight: [1.0, 2.4],
  allyFaceCardBonus: [0.55, 1.4],
  napWeaknessLeadWeight: [0.45, 1.3],
  overkillPenalty: [1.2, 3.8],
  overbidPenalty: [1.2, 3.6],
  ntPreference: [0.5, 1.25],
  ntMightyBonus: [1.8, 3.5],
  ntLateGameSafety: [0.6, 1.7],
};

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

function round4(value: number): number {
  return Math.round(value * 10000) / 10000;
}

/**
 * Merges a partial strategy onto defaultStrategy() and enforces safe numeric bounds
 * on every tunable parameter.
 */
export function clampLearnedStrategy(candidate?: Partial<StrategyParams> | null): StrategyParams {
  const base = defaultStrategy();
  if (!candidate || typeof candidate !== 'object') return base;
  const merged: StrategyParams = { ...base, ...candidate };
  for (const [key, [min, max]] of Object.entries(WEIGHT_BOUNDS)) {
    const raw = Number((merged as Record<string, unknown>)[key]);
    const fallback = Number((base as Record<string, unknown>)[key]);
    (merged as Record<string, unknown>)[key] = round4(
      clamp(Number.isFinite(raw) ? raw : fallback, min, max),
    );
  }
  return merged;
}

/**
 * Ensures any persisted/learned weights preserve modern engine search precision,
 * Bayesian parameters, and role classification thresholds (so legacy store weights
 * cannot downgrade COM/Friend bots or override hard tactical mandates).
 */
export function normalizeBotStrategy(candidate?: Partial<StrategyParams> | null): StrategyParams {
  const base = defaultStrategy();
  const clamped = clampLearnedStrategy(candidate);
  return {
    ...clamped,
    enableTrickAnalysis: true,
    enableTacticEngine: true,
    enableEndgameSearch: true,
    ruleVersion: AI_RULE_VERSION,
    mctsSimulations: Math.max(base.mctsSimulations, Number(clamped.mctsSimulations) || 0),
    mctsNodeBudget: Math.max(Number(base.mctsNodeBudget ?? 60000), Number(clamped.mctsNodeBudget) || 0),
    maxThinkTimeMs: Math.max(base.maxThinkTimeMs, Number(clamped.maxThinkTimeMs) || 0),
    bidTimeBudgetMs: Math.max(base.bidTimeBudgetMs, Number(clamped.bidTimeBudgetMs) || 0),
    bidMaxSamples: Math.max(base.bidMaxSamples, Number(clamped.bidMaxSamples) || 0),
    endgameTrickThreshold: Math.max(base.endgameTrickThreshold ?? 5, Number(clamped.endgameTrickThreshold) || 0),
    endgameMaxCombinations: Math.max(base.endgameMaxCombinations ?? 250000, Number(clamped.endgameMaxCombinations) || 0),
    W_ANALYTIC: Math.max(Number(base.W_ANALYTIC ?? 3.0), Number(clamped.W_ANALYTIC) || 0),
    W_RISK: Math.max(Number(base.W_RISK ?? 1.5), Number(clamped.W_RISK) || 0),
    W_EXPERIENCE: Math.min(0.8, Math.max(0, Number(clamped.W_EXPERIENCE) || 0)),
    experienceBlendRatio: Math.min(0.25, Math.max(0, Number(clamped.experienceBlendRatio) || 0)),
    roleCardPreservation: Math.max(Number(base.roleCardPreservation ?? 0.8), Number(clamped.roleCardPreservation) || 0),
    sameTwoThreatWeight: Math.max(Number(base.sameTwoThreatWeight ?? 1.2), Number(clamped.sameTwoThreatWeight) || 0),
    sameTwoRiskWeight: Math.max(Number(base.sameTwoRiskWeight ?? 1.1), Number(clamped.sameTwoRiskWeight) || 0),
    deputyRoleThreshold1: base.deputyRoleThreshold1,
    deputyRoleThreshold2: base.deputyRoleThreshold2,
    deputyRoleThreshold3: base.deputyRoleThreshold3,
    napRoleThreshold1: base.napRoleThreshold1,
    napRoleThreshold2: base.napRoleThreshold2,
    napRoleThreshold3: base.napRoleThreshold3,
    sameColorBidderLimit: Math.max(Number(base.sameColorBidderLimit ?? 2), Number(clamped.sameColorBidderLimit) || 0),
    ntBidderLimit: Math.max(Number(base.ntBidderLimit ?? 2), Number(clamped.ntBidderLimit) || 0),
    deputyOvertrumpPenalty: Math.max(Number(base.deputyOvertrumpPenalty ?? 4), Number(clamped.deputyOvertrumpPenalty) || 0),
    goldenFormationBonus: Math.max(Number(base.goldenFormationBonus ?? 3), Number(clamped.goldenFormationBonus) || 0),
    bayesDecay: Math.max(Number(base.bayesDecay ?? 0.95), Number(clamped.bayesDecay) || 0),
    bidRolloutRealPolicyRate: 1.0,
    mctsRave: true,
  };
}

/**
 * Smoothly blends incoming evolved weights (e.g. from server background self-play)
 * into the current strategy using exponential moving average factor `alpha`.
 */
export function blendStrategyWeights(
  current: StrategyParams,
  incoming?: Partial<StrategyParams> | null,
  alpha = 0.35,
): StrategyParams {
  const safeCurrent = clampLearnedStrategy(current);
  if (!incoming || typeof incoming !== 'object') return safeCurrent;
  const safeIncoming = clampLearnedStrategy(incoming);
  const a = clamp(alpha, 0, 1);
  const blended: StrategyParams = { ...safeCurrent };

  for (const key of Object.keys(WEIGHT_BOUNDS)) {
    const cVal = Number((safeCurrent as Record<string, unknown>)[key]);
    const iVal = Number((safeIncoming as Record<string, unknown>)[key]);
    if (Number.isFinite(cVal) && Number.isFinite(iVal)) {
      (blended as Record<string, unknown>)[key] = round4(cVal * (1 - a) + iVal * a);
    }
  }
  return clampLearnedStrategy(blended);
}

/**
 * Validates and sanitizes an untrusted round learning payload (e.g. from POST /api/ai/learn-round).
 */
export function parseRoundLearningSample(raw: unknown): RoundLearningSample | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const suit = typeof r.suit === 'string' && ['♠', '♥', '♦', '♣', 'NT'].includes(r.suit) ? r.suit : null;
  const bid = Number(r.bid);
  const points = Number(r.points);
  if (!suit) return null;
  if (!Number.isInteger(bid) || bid < 13 || bid > 20) return null;
  if (!Number.isInteger(points) || points < 0 || points > 20) return null;
  return {
    suit,
    bid,
    points,
    made: Boolean(r.made),
    solo: Boolean(r.solo),
    napIsBot: Boolean(r.napIsBot),
    deputyIsBot: Boolean(r.deputyIsBot),
    blunderCount: Number.isFinite(Number(r.blunderCount)) ? Math.max(0, Math.min(20, Math.round(Number(r.blunderCount)))) : 0,
  };
}

/**
 * Applies one bounded online reinforcement step to COM weights based on a completed round.
 * Runs purely in-memory with zero UI dependencies so both browser COM games and server matches
 * continuously self-improve.
 */
export function evolveWeightsFromRound(
  current: StrategyParams,
  sample: RoundLearningSample,
  lr: number = INTERNAL_SELF_LEARN_CONFIG.learningRate,
): StrategyParams {
  const next = clampLearnedStrategy(current);
  const step = clamp(lr, 0.005, 0.15);
  const isNT = sample.suit === 'NT';
  const allTakeLoss = !sample.made && sample.bid < 20 && sample.points === 20;

  if (sample.napIsBot) {
    if (allTakeLoss) {
      // COM Napoleon overshot to 20 points on a <20 contract -> strengthen all-take avoidance
      next.W_ALLTAKE = Number(next.W_ALLTAKE) + step * 18;
      next.overkillPenalty = Number(next.overkillPenalty) + step * 3.5;
    } else if (!sample.made) {
      // COM Napoleon busted -> tighten bidding discipline slightly
      const missMargin = Math.max(1, sample.bid - sample.points);
      const scale = Math.min(2.0, 0.7 + missMargin * 0.35);
      next.bidThreshold = Number(next.bidThreshold) + step * 0.9 * scale;
      next.bidSafetyMargin = Number(next.bidSafetyMargin) + step * 0.55 * scale;
      next.riskTolerance = Number(next.riskTolerance) - step * 0.45 * scale;
      if (sample.bid >= 16) {
        // Strong runaway brake against reckless 16-20 lottery overbidding in Self-Play
        const highScale = 1.4 + (sample.bid - 15) * 0.45;
        next.overbidPenalty = Number(next.overbidPenalty) + step * highScale;
        next.bidThreshold = Number(next.bidThreshold) + step * 0.65 * (sample.bid - 15);
        next.riskTolerance = Number(next.riskTolerance) - step * 0.35 * (sample.bid - 15);
      }
      if (isNT) {
        next.ntPreference = Number(next.ntPreference) - step * 0.45;
        next.ntLateGameSafety = Number(next.ntLateGameSafety) + step * 0.75;
      }
    } else {
      // COM Napoleon succeeded -> gently reward successful aggression & contract calibration
      const surplus = Math.max(0, sample.points - sample.bid);
      if (surplus >= 1 && sample.points <= 18) {
        next.bidThreshold = Number(next.bidThreshold) - step * 0.45;
        next.bidSafetyMargin = Number(next.bidSafetyMargin) - step * 0.25;
      }
      next.leadAggression = Number(next.leadAggression) + step * 0.25;
      if (isNT) {
        next.ntPreference = Number(next.ntPreference) + step * 0.35;
        next.ntMightyBonus = Number(next.ntMightyBonus) + step * 0.4;
      } else {
        next.trumpBonus = Number(next.trumpBonus) + step * 0.25;
      }
    }
  } else {
    // Human was Napoleon -> COM seats played Deputy and/or Alliance
    if (sample.deputyIsBot) {
      if (sample.made) {
        next.deputyFeedBias = Number(next.deputyFeedBias) + step * 0.45;
        next.teamCooperationWeight = Number(next.teamCooperationWeight) + step * 0.55;
      } else {
        next.deputyFeedBias = Number(next.deputyFeedBias) - step * 0.25;
      }
    }
    if (!sample.made) {
      // COM Alliance stopped human Napoleon -> reinforce defensive play weights
      next.safeAceWeight = Number(next.safeAceWeight) + step * 0.35;
      next.allyFaceCardBonus = Number(next.allyFaceCardBonus) + step * 0.35;
    } else {
      // Human Napoleon beat COM Alliance -> sharpen defensive targeting & ace safety
      next.napWeaknessLeadWeight = Number(next.napWeaknessLeadWeight) + step * 0.45;
      next.allyFaceCardBonus = Number(next.allyFaceCardBonus) + step * 0.25;
    }
  }

  // Deterministic blunder feedback: tighten safety & cooperation whenever COM commits a dominated blunder
  const blunders = Math.max(0, Number(sample.blunderCount) || 0);
  if (blunders > 0) {
    const bScale = Math.min(3, blunders);
    next.bidSafetyMargin = Number(next.bidSafetyMargin) + step * 0.35 * bScale;
    next.safeAceWeight = Number(next.safeAceWeight) + step * 0.4 * bScale;
    next.teamCooperationWeight = Number(next.teamCooperationWeight) + step * 0.35 * bScale;
    next.overkillPenalty = Number(next.overkillPenalty) + step * 0.35 * bScale;
  }

  // Gentle anchor regularization toward defaultStrategy() to prevent long-horizon Self-Play drift
  return blendStrategyWeights(next, defaultStrategy(), 0.03);
}

/**
 * Anchor-league promotion gate for Self-Play evolution.
 * Rejects any candidate generation that relies on reckless lottery bidding, degrades precision (blunder rate),
 * or fails to outperform the anchor strategy in external rating.
 */
export function evaluateSelfPlayPromotionGate(
  candidate: SelfPlayEvalMetrics,
  anchor: SelfPlayEvalMetrics,
): SelfPlayPromotionDecision {
  const reasons: string[] = [];
  if (candidate.sampleMatches < 20) {
    reasons.push('評価対局数が不足しています（20試合以上必要）');
  }
  if (candidate.avgExternalRateDelta <= anchor.avgExternalRateDelta) {
    reasons.push('アンカー群に対する外部レート優位が確認できません');
  }
  if (candidate.napoleonWinRate < 0.42) {
    reasons.push('ナポレオン勝率が安全下限（42%）を下回っています（無茶立ち暴走を検知）');
  }
  if (candidate.highBidWinRate !== undefined && candidate.highBidWinRate < 0.38) {
    reasons.push('16以上高宣言の勝率が38%未満のため宝くじビッド暴走を棄却');
  }
  if (candidate.blunderRatePerMatch > anchor.blunderRatePerMatch + 0.05) {
    reasons.push('確定ポカ発生率がアンカーより悪化しています');
  }
  return { promote: reasons.length === 0, reasons };
}

/** Loads locally evolved COM weights from browser storage (safe no-op outside browser). */
export function loadLocalLearnedWeights(): Partial<StrategyParams> | null {
  if (typeof window === 'undefined' || !window.localStorage) return null;
  try {
    const raw = window.localStorage.getItem(INTERNAL_SELF_LEARN_CONFIG.localStorageKey);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    if (Number((parsed as Record<string, unknown>).ruleVersion) !== AI_RULE_VERSION) {
      window.localStorage.removeItem(INTERNAL_SELF_LEARN_CONFIG.localStorageKey);
      return null;
    }
    return parsed as Partial<StrategyParams>;
  } catch {
    return null;
  }
}

/** Persists locally evolved COM weights to browser storage (safe no-op outside browser). */
export function saveLocalLearnedWeights(weights: StrategyParams): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    const safe = normalizeBotStrategy(weights);
    const compact: Record<string, number> = { ruleVersion: AI_RULE_VERSION };
    for (const key of Object.keys(WEIGHT_BOUNDS)) {
      compact[key] = Number((safe as Record<string, unknown>)[key]);
    }
    window.localStorage.setItem(INTERNAL_SELF_LEARN_CONFIG.localStorageKey, JSON.stringify(compact));
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}
