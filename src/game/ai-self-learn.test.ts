import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultStrategy } from './constants.ts';
import {
  AI_RULE_VERSION,
  blendStrategyWeights,
  clampLearnedStrategy,
  evaluateSelfPlayPromotionGate,
  evolveWeightsFromRound,
  normalizeBotStrategy,
  parseRoundLearningSample,
} from './ai-self-learn.ts';

test('evolveWeightsFromRound tightens COM bidding on Napoleon bust and reinforces all-take avoidance on 20pt overshoot', () => {
  const base = defaultStrategy();

  // COM Napoleon busts 16♠ with 13 pts -> raises bidThreshold & bidSafetyMargin, lowers riskTolerance
  const afterBust = evolveWeightsFromRound(base, {
    suit: '♠',
    bid: 16,
    points: 13,
    made: false,
    solo: false,
    napIsBot: true,
    deputyIsBot: true,
  });
  assert.ok(afterBust.bidThreshold > base.bidThreshold);
  assert.ok(afterBust.bidSafetyMargin > base.bidSafetyMargin);
  assert.ok(afterBust.riskTolerance < base.riskTolerance);
  assert.ok(afterBust.overbidPenalty > base.overbidPenalty);

  // COM Napoleon overshoots to 20 pts on a 15♥ contract -> boosts W_ALLTAKE & overkillPenalty
  const afterAllTake = evolveWeightsFromRound(base, {
    suit: '♥',
    bid: 15,
    points: 20,
    made: false,
    solo: false,
    napIsBot: true,
    deputyIsBot: false,
  });
  assert.ok(afterAllTake.W_ALLTAKE > base.W_ALLTAKE);
  assert.ok(afterAllTake.overkillPenalty > base.overkillPenalty);

  // COM Napoleon succeeds in NT -> reinforces ntPreference & ntMightyBonus
  const afterNtWin = evolveWeightsFromRound(base, {
    suit: 'NT',
    bid: 14,
    points: 16,
    made: true,
    solo: false,
    napIsBot: true,
    deputyIsBot: true,
  });
  assert.ok(afterNtWin.ntPreference > base.ntPreference);
  assert.ok(afterNtWin.ntMightyBonus > base.ntMightyBonus);
});

test('clampLearnedStrategy and blendStrategyWeights enforce strict safety bounds against runaway weights', () => {
  const extreme = clampLearnedStrategy({
    W_ALLTAKE: 99999,
    bidThreshold: -50,
    riskTolerance: Number.NaN,
    ntPreference: 100,
  });
  assert.equal(extreme.W_ALLTAKE, 34.0);
  assert.equal(extreme.bidThreshold, 1.35);
  assert.equal(extreme.riskTolerance, defaultStrategy().riskTolerance);
  assert.equal(extreme.ntPreference, 1.25);

  const blended = blendStrategyWeights(defaultStrategy(), { bidThreshold: 3.0 }, 0.5);
  assert.equal(blended.bidThreshold, 2.5);
});

test('parseRoundLearningSample accepts valid payloads and rejects malformed inputs', () => {
  const valid = parseRoundLearningSample({
    suit: 'NT',
    bid: 15,
    points: 16,
    made: true,
    solo: false,
    napIsBot: true,
    deputyIsBot: false,
  });
  assert.deepEqual(valid, {
    suit: 'NT',
    bid: 15,
    points: 16,
    made: true,
    solo: false,
    napIsBot: true,
    deputyIsBot: false,
    blunderCount: 0,
  });

  assert.equal(parseRoundLearningSample({ suit: 'INVALID', bid: 15, points: 15 }), null);
  assert.equal(parseRoundLearningSample({ suit: '♠', bid: 12, points: 15 }), null);
  assert.equal(parseRoundLearningSample({ suit: '♠', bid: 15, points: 25 }), null);
  assert.equal(parseRoundLearningSample(null), null);
});

test('evaluateSelfPlayPromotionGate rejects lottery-bid runaway and blunder regression, promotes disciplined improvement', () => {
  const anchor = {
    avgExternalRateDelta: 0,
    napoleonWinRate: 0.54,
    blunderRatePerMatch: 0.08,
    highBidWinRate: 0.48,
    sampleMatches: 50,
  };

  // Runaway lottery bidder: high rate via lucky 20-bids, but low Napoleon win rate (<42%) -> REJECTED!
  const runaway = evaluateSelfPlayPromotionGate(
    { avgExternalRateDelta: 6.5, napoleonWinRate: 0.34, blunderRatePerMatch: 0.08, highBidWinRate: 0.22, sampleMatches: 50 },
    anchor,
  );
  assert.equal(runaway.promote, false);
  assert.ok(runaway.reasons.length >= 2);

  // Blunder regression -> REJECTED!
  const sloppy = evaluateSelfPlayPromotionGate(
    { avgExternalRateDelta: 4.0, napoleonWinRate: 0.56, blunderRatePerMatch: 0.30, highBidWinRate: 0.50, sampleMatches: 50 },
    anchor,
  );
  assert.equal(sloppy.promote, false);

  // Disciplined stronger candidate -> PROMOTED!
  const strong = evaluateSelfPlayPromotionGate(
    { avgExternalRateDelta: 5.2, napoleonWinRate: 0.58, blunderRatePerMatch: 0.05, highBidWinRate: 0.50, sampleMatches: 50 },
    anchor,
  );
  assert.equal(strong.promote, true);
  assert.equal(strong.reasons.length, 0);
});

test('normalizeBotStrategy locks hard rule epoch, minimum search floors, and experience bias caps against mislearning', () => {
  const base = defaultStrategy();
  const normalized = normalizeBotStrategy({
    ruleVersion: 1,
    enableTrickAnalysis: false,
    enableTacticEngine: false,
    enableEndgameSearch: false,
    mctsSimulations: 5,
    maxThinkTimeMs: 10,
    W_ANALYTIC: 0.1,
    W_EXPERIENCE: 100,
    experienceBlendRatio: 1.0,
    roleCardPreservation: 0.1,
    sameTwoThreatWeight: 0.1,
    deputyRoleThreshold1: -99,
  } as Partial<typeof base>);

  assert.equal(normalized.ruleVersion, AI_RULE_VERSION);
  assert.equal(normalized.enableTrickAnalysis, true);
  assert.equal(normalized.enableTacticEngine, true);
  assert.equal(normalized.enableEndgameSearch, true);
  assert.ok(normalized.mctsSimulations >= base.mctsSimulations);
  assert.ok(normalized.maxThinkTimeMs >= base.maxThinkTimeMs);
  assert.ok(normalized.W_ANALYTIC >= base.W_ANALYTIC);
  assert.ok(normalized.W_EXPERIENCE <= 0.8);
  assert.ok(normalized.experienceBlendRatio <= 0.25);
  assert.ok(normalized.roleCardPreservation >= (base.roleCardPreservation ?? 0.6));
  assert.equal(normalized.deputyRoleThreshold1, base.deputyRoleThreshold1);
});
