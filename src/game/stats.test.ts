import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildMatchTrendData,
  buildPlacementDistributionData,
  computeAggregateStats,
  computeMatchStats,
  didSeatWinRound,
  getRoundRoleForSeat,
  summarizeRoundTricks,
} from './stats.ts';
import type { PastGameRecord } from '../types/app.ts';

test('getRoundRoleForSeat and didSeatWinRound handle napoleon, solo napoleon, deputy, and alliance', () => {
  const napRound = { round: 1, nap: 0, deputy: 2, num: 14, suit: '♠' as const, solo: false, made: true, points: 15 };
  assert.equal(getRoundRoleForSeat(napRound, 0), 'napoleon');
  assert.equal(didSeatWinRound(napRound, 0), true);
  assert.equal(getRoundRoleForSeat(napRound, 2), 'deputy');
  assert.equal(didSeatWinRound(napRound, 2), true);
  assert.equal(getRoundRoleForSeat(napRound, 3), 'alliance');
  assert.equal(didSeatWinRound(napRound, 3), false);

  const soloLostRound = { round: 2, nap: 1, deputy: 1, num: 15, suit: '♥' as const, solo: true, made: false, points: 12 };
  assert.equal(getRoundRoleForSeat(soloLostRound, 1), 'napoleon');
  assert.equal(didSeatWinRound(soloLostRound, 1), false);
  assert.equal(getRoundRoleForSeat(soloLostRound, 0), 'alliance');
  assert.equal(didSeatWinRound(soloLostRound, 0), true);
});

test('summarizeRoundTricks tallies tricks per seat cleanly', () => {
  const summary = summarizeRoundTricks([
    { trickNo: 0, winner: 0, leadSuit: '♣', winSuit: '♠', faceCount: 2 },
    { trickNo: 1, winner: 0, leadSuit: '♥', winSuit: '♥', faceCount: 1 },
    { trickNo: 2, winner: 2, leadSuit: '♦', winSuit: '♦', faceCount: 3 },
    { trickNo: 3, winner: 0, leadSuit: '♣', winSuit: '♣', faceCount: 0 },
  ]);

  assert.equal(summary.totalTricks, 4);
  assert.deepEqual(summary.tricksWonBySeat, [3, 0, 1, 0, 0]);
  assert.deepEqual(summary.tricksByWinSuitBySeat[0], { '♠': 1, '♥': 1, '♣': 1, '♦': 0 });
  assert.deepEqual(summary.tricksByLeadSuitBySeat[0], { '♠': 0, '♥': 1, '♣': 2, '♦': 0 });
});

test('computeMatchStats and computeAggregateStats compute placement, role, and Napoleon bidding metrics accurately', () => {
  const game1: PastGameRecord = {
    id: 'g1',
    endedAt: 1700000000000,
    mode: 'ranked',
    scores: [24, -4, -6, -8, -6],
    playerNames: ['あなた', 'COM 1', 'COM 2', 'COM 3', 'COM 4'],
    mySeat: 0,
    myPlacement: 1,
    ratingDelta: 18,
    rounds: [
      {
        round: 1, nap: 0, deputy: 2, num: 14, suit: '♠', solo: false, made: true, points: 15,
        myTricksWon: 4, totalTricks: 10, myPoints: 9,
      },
      {
        round: 2, nap: 0, deputy: 0, num: 15, suit: '♥', solo: true, made: false, points: 13,
        myTricksWon: 3, totalTricks: 10, myPoints: 13,
      },
      {
        round: 3, nap: 1, deputy: 0, num: 13, suit: '♣', solo: false, made: true, points: 14,
        myTricksWon: 2, totalTricks: 9, myPoints: 5,
      },
      {
        round: 4, nap: 2, deputy: 3, num: 14, suit: 'NT', solo: false, made: false, points: 11,
        myTricksWon: 1, totalTricks: 8, myPoints: 3,
      },
    ],
  };

  const m1 = computeMatchStats(game1);
  assert.equal(m1.totalRounds, 4);
  assert.equal(m1.wins, 3);
  assert.equal(m1.winRate, 75);
  assert.equal(m1.soloRounds, 1);
  assert.equal(m1.myFinalScore, 24);
  assert.equal(m1.napoleonAvgBid, 14.5);
  assert.equal(m1.roles.napoleon.games, 2);
  assert.equal(m1.roles.napoleon.wins, 1);
  assert.equal(m1.roles.napoleon.winRate, 50);
  assert.equal(m1.roles.napoleon.share, 50);
  assert.equal(m1.roles.napoleon.avgTricksWon, 3.5);
  assert.equal(m1.roundRows[0].margin, 1); // 15 - 14
  assert.equal(m1.roundRows[1].margin, -2); // 13 - 15
  assert.equal(m1.hasTrickData, true);
  assert.equal(m1.totalTricksWon, 10);
  assert.equal(m1.totalTricksPlayed, 37);

  // Legacy match without trick breakdown still computes placement & bidding stats safely
  const legacyGame: PastGameRecord = {
    id: 'legacy',
    endedAt: 1699999000000,
    mode: 'ranked',
    scores: [-10, 14, 2, -2, -4],
    playerNames: ['あなた', 'A', 'B', 'C', 'D'],
    mySeat: 0,
    myPlacement: 5,
    ratingDelta: -16,
    rounds: [
      { round: 1, nap: 1, deputy: 2, num: 13, suit: '♦', solo: false, made: true, points: 13 },
    ],
  };

  const mLegacy = computeMatchStats(legacyGame);
  assert.equal(mLegacy.hasTrickData, false);
  assert.equal(mLegacy.napoleonAvgBid, null);
  assert.equal(mLegacy.roles.alliance.games, 1);
  assert.equal(mLegacy.roles.alliance.winRate, 0);

  const agg = computeAggregateStats([game1, legacyGame]);
  assert.equal(agg.totalMatches, 2);
  assert.equal(agg.avgPlacement, 3);
  assert.equal(agg.firstPlaceCount, 1);
  assert.equal(agg.firstPlaceRate, 50);
  assert.equal(agg.topTwoCount, 1);
  assert.equal(agg.topTwoRate, 50);
  assert.equal(agg.avoidLastCount, 1);
  assert.equal(agg.avoidLastRate, 50);
  assert.equal(agg.totalRatingDelta, 2); // 18 - 16
  assert.equal(agg.avgMatchScore, 7); // (24 - 10) / 2

  // Napoleon bidding analysis across 5 total rounds (2 as Napoleon: 14->15 made, 15->13 failed)
  assert.equal(agg.napoleonAnalysis.callCount, 2);
  assert.equal(agg.napoleonAnalysis.callRate, 40);
  assert.equal(agg.napoleonAnalysis.avgBid, 14.5);
  assert.equal(agg.napoleonAnalysis.avgPoints, 14);
  assert.equal(agg.napoleonAnalysis.avgMargin, -0.5);
  assert.equal(agg.napoleonAnalysis.soloGames, 1);
  assert.equal(agg.napoleonAnalysis.soloWins, 0);
  assert.equal(agg.napoleonAnalysis.soloWinRate, 0);

  const b14 = agg.napoleonAnalysis.byBidBucket.find(b => b.bucket === '14');
  const b15 = agg.napoleonAnalysis.byBidBucket.find(b => b.bucket === '15');
  assert.equal(b14?.games, 1);
  assert.equal(b14?.winRate, 100);
  assert.equal(b15?.games, 1);
  assert.equal(b15?.winRate, 0);
});

test('buildPlacementDistributionData and buildMatchTrendData produce chronological trend and 1st-5th distribution', () => {
  const newest: PastGameRecord = {
    id: 'newest',
    endedAt: 2000,
    mode: 'ranked',
    scores: [12, 4, -2, -6, -8],
    playerNames: ['あなた', 'A', 'B', 'C', 'D'],
    mySeat: 0,
    myPlacement: 1,
    ratingDelta: 22,
    rounds: [
      { round: 1, nap: 0, deputy: 1, num: 13, suit: '♠', solo: false, made: true, points: 14 },
    ],
  };
  const oldest: PastGameRecord = {
    id: 'oldest',
    endedAt: 1000,
    mode: 'ranked',
    scores: [-6, 12, 2, -4, -4],
    playerNames: ['あなた', 'A', 'B', 'C', 'D'],
    mySeat: 0,
    myPlacement: 4,
    ratingDelta: -8,
    rounds: [
      { round: 1, nap: 1, deputy: 2, num: 14, suit: '♥', solo: false, made: true, points: 14 },
    ],
  };

  const dist = buildPlacementDistributionData([newest, oldest]);
  assert.equal(dist.length, 5);
  assert.deepEqual(
    dist.map(d => [d.placement, d.count, d.rate]),
    [
      [1, 1, 50],
      [2, 0, 0],
      [3, 0, 0],
      [4, 1, 50],
      [5, 0, 0],
    ],
  );

  const trend = buildMatchTrendData([newest, oldest]);
  assert.equal(trend.length, 2);
  // Oldest first (#1), newest second (#2)
  assert.equal(trend[0].label, '#1');
  assert.equal(trend[0].ratingDelta, -8);
  assert.equal(trend[0].cumRatingDelta, -8);
  assert.equal(trend[0].myScore, -6);

  assert.equal(trend[1].label, '#2');
  assert.equal(trend[1].ratingDelta, 22);
  assert.equal(trend[1].cumRatingDelta, 14); // -8 + 22
  assert.equal(trend[1].myScore, 12);
});
