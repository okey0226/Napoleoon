import type { CandidateExplanation } from '../game/ai-explainer.ts';
import type { SuitLengthDistributionEntry } from '../game/same-two-calculator.ts';

export function formatApproxOdds(prob: number): string {
  const p = Math.min(1, Math.max(0, Number.isFinite(prob) ? prob : 0));
  if (p <= 0) return 'ほぼ0回（発生なし）';
  if (p >= 0.9995) return '毎回ほぼ成立';
  const denom = 1 / p;
  if (denom < 1.25) return '約5回に4回以上';
  if (denom < 10) return `約${denom.toFixed(1)}回に1回`;
  return `約${Math.round(denom)}回に1回`;
}

export interface WinThresholdStats {
  totalProb: number;
  atLeastOneProb: number;
  atLeastHalfProb: number;
  fullSweepProb: number;
  halfTargetWins: number;
}

export function computeWinThresholdStats(
  distribution: Array<{ wins: number; prob: number }>,
  handLength: number,
): WinThresholdStats {
  const L = Math.max(0, Math.floor(handLength));
  const halfTargetWins = Math.max(1, Math.ceil(L / 2));
  let totalProb = 0;
  let atLeastOneProb = 0;
  let atLeastHalfProb = 0;
  let fullSweepProb = 0;

  for (const row of distribution) {
    const p = Math.max(0, Number.isFinite(row.prob) ? row.prob : 0);
    totalProb += p;
    if (row.wins >= 1) atLeastOneProb += p;
    if (row.wins >= halfTargetWins) atLeastHalfProb += p;
    if (L > 0 && row.wins >= L) fullSweepProb += p;
  }

  return {
    totalProb: Math.min(1, totalProb),
    atLeastOneProb: Math.min(1, atLeastOneProb),
    atLeastHalfProb: Math.min(1, atLeastHalfProb),
    fullSweepProb: Math.min(1, fullSweepProb),
    halfTargetWins,
  };
}

export interface TopNCoverageSummary {
  totalPatterns: number;
  top3Prob: number;
  top5Prob: number;
  top8Prob: number;
}

export function computeTopNCoverage(
  distributions: ReadonlyArray<Pick<SuitLengthDistributionEntry, 'prob'>>,
): TopNCoverageSummary {
  const sumFirst = (n: number) =>
    Math.min(
      1,
      distributions.slice(0, n).reduce((acc, d) => acc + Math.max(0, d.prob || 0), 0),
    );
  return {
    totalPatterns: distributions.length,
    top3Prob: sumFirst(3),
    top5Prob: sumFirst(5),
    top8Prob: sumFirst(8),
  };
}

export interface CandidateStageCounts {
  total: number;
  chosen: number;
  contenders: number;
  retained: number;
  blocked: number;
}

export function computeCandidateStageCounts(
  candidates: ReadonlyArray<CandidateExplanation>,
): CandidateStageCounts {
  let chosen = 0;
  let blocked = 0;
  let retained = 0;
  let contenders = 0;

  for (const c of candidates) {
    if (c.isChosen) chosen++;
    else if (c.blocked) blocked++;
    else if (c.statusLabel === '温存' || c.statusLabel === '絵札温存') retained++;
    else contenders++;
  }

  return {
    total: candidates.length,
    chosen,
    contenders,
    retained,
    blocked,
  };
}

export function normalizeEvBarPercent(
  value: number,
  minVal: number,
  maxVal: number,
): number {
  if (!Number.isFinite(value)) return 0;
  const span = maxVal - minVal;
  if (span <= 1e-6) return value >= 0 ? 100 : 15;
  const ratio = (value - minVal) / span;
  return Math.round(Math.min(100, Math.max(8, 12 + ratio * 88)));
}
