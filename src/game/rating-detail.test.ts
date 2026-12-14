import test from 'node:test';
import assert from 'node:assert/strict';
import { computeExternalMatchRating, type RoundRatingRecord } from './external-rating.ts';
import { buildMatchRatingTimeline, buildMatchResultRows } from './rating-detail.ts';

test('buildMatchResultRows sorts players by placement/score cleanly with tie detection', () => {
  const names = ['あなた', 'COM 1', 'COM 2', 'COM 3', 'COM 4'];
  const scores = [12, 24, 12, -16, -32];
  const rounds: RoundRatingRecord[] = [
    { round: 1, nap: 1, deputy: 0, solo: false, bid: 16, suit: '♠', made: true, points: 16 },
    { round: 2, nap: 0, deputy: 2, solo: false, bid: 15, suit: '♥', made: true, points: 15 },
  ];
  const rc = computeExternalMatchRating(scores, [], { rounds });
  const rows = buildMatchResultRows(names, scores, rc);

  assert.deepEqual(rows.map(r => r.seat), [1, 0, 2, 3, 4]);
  assert.equal(rows[0].placement, 1);
  assert.equal(rows[0].isTie, false);
  assert.equal(rows[0].score, 24);
  assert.equal(rows[1].placement, 2);
  assert.equal(rows[1].isTie, true);
  assert.equal(rows[2].placement, 2);
  assert.equal(rows[2].isTie, true);
  assert.equal(rows[3].placement, 4);
  assert.equal(rows[4].placement, 5);
  assert.equal(rows[0].peakDisplay, '♠16');
  assert.equal(rows[1].peakDisplay, '♥15');
  assert.equal(rows[2].peakDisplay, 'なし');
});

test('buildMatchRatingTimeline reconstructs cumulative scores, high-bid bonuses, and Napoleon-only Peak updates', () => {
  const names = ['あなた', 'COM 1', 'COM 2', 'COM 3', 'COM 4'];
  const rounds: RoundRatingRecord[] = [
    {
      round: 1,
      nap: 0,
      deputy: 2,
      solo: false,
      bid: 14,
      suit: '♦',
      made: true,
      points: 15,
      mult: 1,
      scoreChanges: [4, -2, 2, -2, -2],
    },
    {
      round: 2,
      nap: 0,
      deputy: 1,
      solo: false,
      bid: 16,
      suit: '♠',
      made: true,
      points: 17,
      mult: 1,
      scoreChanges: [8, 4, -4, -4, -4],
    },
    {
      round: 3,
      nap: 1,
      deputy: 0,
      solo: false,
      bid: 15,
      suit: '♣',
      made: false,
      points: 12,
      mult: 2,
    },
    {
      round: 10,
      nap: 0,
      deputy: 0,
      solo: true,
      bid: 15,
      suit: 'NT',
      made: true,
      points: 16,
      mult: 1,
      blunderDeltas: [-4, 4, 0, 0, 0],
      blunders: [
        {
          round: 10,
          trickNo: 5,
          seat: 0,
          type: 'face-feed-losing-trick',
          cardId: '♣K',
          penalty: -4,
          compensations: [{ seat: 1, amount: 4 }],
          reason: '第10局 第5トリック：確定負けの場に数札を残して絵札（♣K）を献上',
        },
      ],
    },
  ];

  const timeline = buildMatchRatingTimeline(rounds, names);
  assert.equal(timeline.length, 4);

  // Round 1: seat 0 wins 14♦ -> peak updated to ♦14
  assert.equal(timeline[0].peakUpdatedForNap, true);
  assert.equal(timeline[0].peakLabelForNap, '♦14');
  assert.deepEqual(timeline[0].cumulativeScores, [4, -2, 2, -2, -2]);
  assert.deepEqual(timeline[0].declarationDeltas, [0, 0, 0, 0, 0]);

  // Round 2: seat 0 wins 16♠ -> peak updated to ♠16 & +3/-1 high-declaration bonus
  assert.equal(timeline[1].peakUpdatedForNap, true);
  assert.equal(timeline[1].peakLabelForNap, '♠16');
  assert.deepEqual(timeline[1].declarationDeltas, [3, 0, -1, -1, -1]);
  assert.deepEqual(timeline[1].cumulativeScores, [12, 2, -2, -6, -6]);

  // Round 3: failed bid -> NO peak update, fallback scoreChanges computed with mult=2 -> unit = (15-12)*2 = 6
  assert.equal(timeline[2].peakUpdatedForNap, false);
  assert.equal(timeline[2].peakLabelForNap, null);
  assert.deepEqual(timeline[2].scoreChanges, [-6, -12, 6, 6, 6]);

  // Round 10: All-Last Solo 15NT win -> peak updated to ソロNT15, scoreChanges unit=(15-12)*2=6 -> +24/-6, Solo 15 bonus +8/-2
  // Legacy blunderDeltas/blunders must be ignored because rating has no blunder adjustment
  assert.equal(timeline[3].isAllLast, true);
  assert.equal(timeline[3].peakUpdatedForNap, true);
  assert.equal(timeline[3].peakLabelForNap, 'ソロNT15');
  assert.deepEqual(timeline[3].scoreChanges, [24, -6, -6, -6, -6]);
  assert.deepEqual(timeline[3].declarationDeltas, [8, -2, -2, -2, -2]);
  assert.deepEqual(timeline[3].blunderDeltas, [0, 0, 0, 0, 0]);
  assert.deepEqual(timeline[3].blunderMessages, []);
});

test('buildMatchRatingTimeline assigns playoffNumber for repeated round 10 playoff rounds', () => {
  const names = ['おけまる', 'COM 1', 'COM 2', 'COM 3', 'COM 4'];
  const rounds: RoundRatingRecord[] = [
    ...Array.from({ length: 9 }, (_, i) => ({
      round: i + 1,
      nap: 0,
      deputy: 2,
      solo: false,
      bid: 13,
      suit: '♠' as const,
      made: true,
      points: 13,
      mult: 1,
      scoreChanges: [0, 0, 0, 0, 0],
    })),
    {
      round: 10,
      nap: 0,
      deputy: 4,
      solo: false,
      bid: 13,
      suit: '♠' as const,
      made: true,
      points: 14,
      mult: 1,
      scoreChanges: [4, -2, -2, -2, 2],
      allLastReplay: true,
    },
    {
      round: 10,
      nap: 1,
      deputy: 1,
      solo: true,
      bid: 13,
      suit: '♥' as const,
      made: true,
      points: 13,
      mult: 1,
      scoreChanges: [-2, 8, -2, -2, -2],
      allLastReplay: false,
    },
  ];

  const timeline = buildMatchRatingTimeline(rounds, names);
  assert.equal(timeline.length, 11);
  assert.equal(timeline[9].round, 10);
  assert.equal(timeline[9].playoffNumber, 0);
  assert.equal(timeline[9].allLastReplay, true);
  assert.equal(timeline[10].round, 10);
  assert.equal(timeline[10].playoffNumber, 1);
  assert.equal(timeline[10].isAllLast, true);
  assert.equal(timeline[10].allLastReplay, false);
  assert.deepEqual(timeline[10].cumulativeScores, [2, 6, -4, -4, 0]);
});

