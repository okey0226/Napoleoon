import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateSameTwoSituation, SAME_TWO_PRESETS } from '../game/same-two-calculator.ts';
import { analyzeSuitComboPanel, COMBO_ARCHETYPE_PRESETS } from '../game/combo-simulator.ts';
import { EXPLAIN_LEAD_PRESETS, explainAiLeadDecision } from '../game/ai-explainer.ts';
import {
  computeCandidateStageCounts,
  computeTopNCoverage,
  computeWinThresholdStats,
  formatApproxOdds,
  normalizeEvBarPercent,
} from './strategyLabVisuals.ts';

test('formatApproxOdds formats edge and standard probabilities cleanly', () => {
  assert.equal(formatApproxOdds(0), 'ほぼ0回（発生なし）');
  assert.equal(formatApproxOdds(1), '毎回ほぼ成立');
  assert.equal(formatApproxOdds(0.5), '約2.0回に1回');
  assert.equal(formatApproxOdds(0.05), '約20回に1回');
});

test('computeWinThresholdStats matches real analyzeSuitComboPanel trick distribution', () => {
  const preset = COMBO_ARCHETYPE_PRESETS[0];
  const analysis = analyzeSuitComboPanel({
    suit: preset.suit,
    selectedCardIds: preset.selectedCardIds,
    seenCardIds: preset.seenCardIds,
    contractSuit: preset.contractSuit,
    trickNo: preset.trickNo,
    enemyVoidCount: preset.enemyVoidCount,
    outsideEntries: preset.outsideEntries,
    kittyUnseenCount: preset.kittyUnseenCount,
    simTrials: 4000,
  });

  const stats = computeWinThresholdStats(
    analysis.simulation.trickWinDistribution,
    analysis.orderedHandIds.length,
  );
  assert.ok(Math.abs(stats.totalProb - 1) < 0.01);
  assert.ok(stats.atLeastOneProb >= stats.atLeastHalfProb);
  assert.ok(stats.atLeastHalfProb >= stats.fullSweepProb);
  assert.ok(Math.abs(stats.fullSweepProb - analysis.simulation.simFullRunoutProb) < 1e-6);
});

test('computeTopNCoverage stays monotonic and matches calculateSameTwoSituation', () => {
  const s2 = calculateSameTwoSituation(SAME_TWO_PRESETS[0].input);
  const cov = computeTopNCoverage(s2.suitLengthDistributions);
  assert.equal(cov.totalPatterns, s2.suitLengthDistributions.length);
  assert.ok(cov.top3Prob > 0);
  assert.ok(cov.top5Prob >= cov.top3Prob);
  assert.ok(cov.top8Prob >= cov.top5Prob);
  assert.ok(cov.top8Prob <= 1);
});

test('computeCandidateStageCounts sums to full hand length on real explainer output', () => {
  const scenario = EXPLAIN_LEAD_PRESETS[0];
  const explanation = explainAiLeadDecision(scenario);
  const counts = computeCandidateStageCounts(explanation.candidates);
  assert.equal(counts.total, scenario.hand.length);
  assert.equal(counts.chosen, 1);
  assert.equal(counts.chosen + counts.contenders + counts.retained + counts.blocked, counts.total);
  assert.ok(normalizeEvBarPercent(3.5, 1.0, 4.0) > normalizeEvBarPercent(1.5, 1.0, 4.0));
});
