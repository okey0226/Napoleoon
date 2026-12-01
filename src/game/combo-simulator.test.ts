import test from 'node:test';
import assert from 'node:assert/strict';
import {
  COMBO_ARCHETYPE_PRESETS,
  analyzeSuitComboPanel,
  buildComboChartSeries,
  getSuitLadderIds,
} from './combo-simulator.ts';

test('analyzeSuitComboPanel: NT ♣A,K,10,7,4 aligns exact Q+J drop rate with 4000-trial opponent card-drop simulation', () => {
  const res = analyzeSuitComboPanel({
    suit: '♣',
    selectedCardIds: ['♣A', '♣K', '♣10', '♣7', '♣4'],
    seenCardIds: [],
    contractSuit: 'NT',
    trickNo: 0,
    enemyVoidCount: 0,
    outsideEntries: 1,
    kittyUnseenCount: 0,
    simTrials: 4000,
  });

  assert.deepEqual(res.orderedHandIds, ['♣A', '♣K', '♣10', '♣7', '♣4']);
  assert.equal(res.unseenSuitIds.length, 8);
  assert.equal(res.establishment.cashRounds, 2);
  assert.equal(res.establishment.targetCard?.id, '♣10');
  assert.deepEqual(
    res.establishment.missingThreats.map(c => c.id),
    ['♣Q', '♣J'],
  );

  // Exact hypergeometric Q+J drop prob (~24.8% for 8 unseen across 4 opponents) aligns tightly with 4,000-trial simulation
  assert.ok(res.establishment.exactDropProb > 0.20 && res.establishment.exactDropProb < 0.30);
  assert.ok(
    Math.abs(res.simulation.simAllThreatsDropProb - res.establishment.exactDropProb) < 0.025,
    `Sim drop (${res.simulation.simAllThreatsDropProb}) should match exact (${res.establishment.exactDropProb})`,
  );

  // Runout trick expectation should be strong (~3.7 - 4.4 tricks out of 5) and closely aligned
  assert.ok(res.runout.expectedTotalRunoutWins >= 3.5 && res.runout.expectedTotalRunoutWins <= 4.7);
  assert.ok(
    Math.abs(res.simulation.simExpectedRunoutTricks - res.runout.expectedTotalRunoutWins) < 0.55,
    `Sim tricks (${res.simulation.simExpectedRunoutTricks}) should align with exact (${res.runout.expectedTotalRunoutWins})`,
  );

  // Round-by-round breakdown & win distribution integrity
  assert.equal(res.simulation.roundByRound.length, 5);
  assert.equal(res.simulation.roundByRound[0].cardId, '♣A');
  assert.equal(res.simulation.roundByRound[0].winProb, 1); // Trick 0: Same-2 OFF!
  assert.equal(res.simulation.roundByRound[2].cardId, '♣10');
  const sumDist = res.simulation.trickWinDistribution.reduce((a, b) => a + b.prob, 0);
  assert.ok(Math.abs(sumDist - 1) < 1e-6, `Win distribution must sum to 1, got ${sumDist}`);
});

test('analyzeSuitComboPanel: marking ♣Q as already seen raises ♣10 promotion rate and expected runout tricks', () => {
  const fresh = analyzeSuitComboPanel({
    suit: '♣',
    selectedCardIds: ['♣A', '♣K', '♣10', '♣7', '♣4'],
    seenCardIds: [],
    contractSuit: 'NT',
    trickNo: 0,
    enemyVoidCount: 0,
    outsideEntries: 1,
    kittyUnseenCount: 0,
    simTrials: 3000,
  });
  const qSeen = analyzeSuitComboPanel({
    suit: '♣',
    selectedCardIds: ['♣A', '♣K', '♣10', '♣7', '♣4'],
    seenCardIds: ['♣Q'],
    contractSuit: 'NT',
    trickNo: 0,
    enemyVoidCount: 0,
    outsideEntries: 1,
    kittyUnseenCount: 0,
    simTrials: 3000,
  });

  assert.ok(
    qSeen.establishment.exactDropProb > fresh.establishment.exactDropProb + 0.15,
    `Seen ♣Q drop prob (${qSeen.establishment.exactDropProb}) should exceed fresh (${fresh.establishment.exactDropProb})`,
  );
  assert.ok(
    qSeen.runout.expectedTotalRunoutWins > fresh.runout.expectedTotalRunoutWins,
    'Seen ♣Q should strictly increase expected runout tricks',
  );
});

test('analyzeSuitComboPanel: Color trump ♥ includes 正J(♥J) & 裏J(♦J) in ladder and handles empty selection safely', () => {
  const heartTrumpLadder = getSuitLadderIds('♥', '♥');
  assert.equal(heartTrumpLadder[0], '♥J');
  assert.equal(heartTrumpLadder[1], '♦J');
  assert.equal(heartTrumpLadder.length, 14);

  // Opposite-color or same-color side suit excludes 裏J from its side ladder
  const diamondSideLadder = getSuitLadderIds('♦', '♥');
  assert.equal(diamondSideLadder.includes('♦J'), false);
  assert.equal(diamondSideLadder.length, 12);

  // All presets evaluate cleanly
  for (const preset of COMBO_ARCHETYPE_PRESETS) {
    const out = analyzeSuitComboPanel({
      suit: preset.suit,
      selectedCardIds: preset.selectedCardIds,
      seenCardIds: preset.seenCardIds,
      contractSuit: preset.contractSuit,
      trickNo: preset.trickNo,
      enemyVoidCount: preset.enemyVoidCount,
      outsideEntries: preset.outsideEntries,
      kittyUnseenCount: preset.kittyUnseenCount,
      simTrials: 1000,
    });
    assert.ok(out.orderedHandIds.length > 0, `Preset ${preset.id} should have cards`);
    assert.ok(out.runout.expectedTotalRunoutWins >= 0);
    assert.ok(out.simulation.roundByRound.length === out.orderedHandIds.length);
  }

  // Empty selection returns safe zeroed state
  const empty = analyzeSuitComboPanel({
    suit: '♣',
    selectedCardIds: [],
    seenCardIds: [],
    contractSuit: 'NT',
    trickNo: 0,
    enemyVoidCount: 0,
    outsideEntries: 1,
    kittyUnseenCount: 0,
    simTrials: 500,
  });
  assert.equal(empty.orderedHandIds.length, 0);
  assert.equal(empty.runout.expectedTotalRunoutWins, 0);
  assert.equal(empty.simulation.simExpectedRunoutTricks, 0);
  const emptySeries = buildComboChartSeries(empty);
  assert.equal(emptySeries.roundProgression.length, 0);
  assert.equal(emptySeries.winDistribution.length, 0);
});

test('buildComboChartSeries builds monotonic cumulative trick EV & survival win-rate progression for Recharts', () => {
  const res = analyzeSuitComboPanel({
    suit: '♣',
    selectedCardIds: ['♣A', '♣K', '♣10', '♣7', '♣4'],
    seenCardIds: [],
    contractSuit: 'NT',
    trickNo: 0,
    enemyVoidCount: 0,
    outsideEntries: 1,
    kittyUnseenCount: 0,
    simTrials: 3000,
  });
  const series = buildComboChartSeries(res);

  assert.equal(series.roundProgression.length, 5);
  assert.equal(series.winDistribution.length, 6); // 0..5 wins

  // Cumulative expected tricks must increase monotonically and match simExpectedRunoutTricks at the final round
  for (let i = 1; i < series.roundProgression.length; i++) {
    assert.ok(
      series.roundProgression[i].cumulativeExpectedTricks >= series.roundProgression[i - 1].cumulativeExpectedTricks,
      'cumulativeExpectedTricks must be monotonically non-decreasing',
    );
    assert.ok(
      series.roundProgression[i].streakWinRate <= series.roundProgression[i - 1].streakWinRate + 0.1,
      'streakWinRate must be monotonically non-increasing',
    );
  }
  const lastCum = series.roundProgression[series.roundProgression.length - 1].cumulativeExpectedTricks;
  assert.ok(
    Math.abs(lastCum - res.simulation.simExpectedRunoutTricks) <= 0.02,
    `Final cumulativeExpectedTricks (${lastCum}) must match simExpectedRunoutTricks (${res.simulation.simExpectedRunoutTricks})`,
  );

  // Survival curve atLeastPct must start at 100% for 0 wins and monotonically decrease
  assert.ok(series.winDistribution[0].atLeastPct >= 99.9);
  for (let i = 1; i < series.winDistribution.length; i++) {
    assert.ok(
      series.winDistribution[i].atLeastPct <= series.winDistribution[i - 1].atLeastPct + 0.1,
      'atLeastPct survival curve must be monotonically non-increasing',
    );
  }
  assert.equal(series.winDistribution[5].isFullSweep, true);
});

