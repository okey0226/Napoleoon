import test from 'node:test';
import assert from 'node:assert/strict';
import type { PastGameRecord } from '../types/app.ts';
import {
  buildMatchAnalysisPrompt,
  extractMatchTelemetry,
  normalizeAnalysisReport,
  parsePastGamePayload,
  scoreToGrade,
} from './game-analysis.ts';

function sampleGame(): PastGameRecord {
  return {
    id: 'com-sample-001',
    endedAt: 1795260000000,
    mode: 'com',
    scores: [14, -6, 22, -12, -18],
    playerNames: ['あなた', 'COM 1', 'COM 2', 'COM 3', 'COM 4'],
    mySeat: 0,
    myPlacement: 2,
    ratingDelta: 12,
    rounds: [
      { round: 1, nap: 0, deputy: 2, num: 14, suit: '♠', solo: false, made: true, points: 15, myRole: 'napoleon', myWon: true, myPoints: 9, myTricksWon: 5, totalTricks: 10 },
      { round: 2, nap: 0, deputy: 1, num: 16, suit: 'NT', solo: false, made: false, points: 13, myRole: 'napoleon', myWon: false, myPoints: 7, myTricksWon: 3, totalTricks: 10 },
      { round: 3, nap: 2, deputy: 0, num: 14, suit: '♥', solo: false, made: false, points: 20, myRole: 'deputy', myWon: false, myPoints: 8, myTricksWon: 4, totalTricks: 10 },
      { round: 4, nap: 3, deputy: 4, num: 13, suit: '♣', solo: false, made: true, points: 16, myRole: 'alliance', myWon: false, myPoints: 1, myTricksWon: 1, totalTricks: 10 },
      { round: 10, nap: 0, deputy: 3, num: 15, suit: '♦', solo: false, made: true, points: 16, myRole: 'napoleon', myWon: true, myPoints: 10, myTricksWon: 5, totalTricks: 10 },
    ],
  };
}

test('scoreToGrade maps 0..100 scores to S..D grades consistently', () => {
  assert.equal(scoreToGrade(95), 'S');
  assert.equal(scoreToGrade(88), 'A+');
  assert.equal(scoreToGrade(80), 'A');
  assert.equal(scoreToGrade(72), 'B+');
  assert.equal(scoreToGrade(64), 'B');
  assert.equal(scoreToGrade(55), 'C+');
  assert.equal(scoreToGrade(46), 'C');
  assert.equal(scoreToGrade(30), 'D');
});

test('parsePastGamePayload validates valid records and rejects malformed payloads', () => {
  const valid = parsePastGamePayload(sampleGame());
  assert.ok(valid);
  assert.equal(valid.id, 'com-sample-001');
  assert.equal(valid.rounds.length, 5);
  assert.equal(valid.mySeat, 0);

  assert.equal(parsePastGamePayload(null), null);
  assert.equal(parsePastGamePayload({ mySeat: 9, myPlacement: 1, scores: [0, 0, 0, 0, 0], rounds: [] }), null);
  assert.equal(parsePastGamePayload({ ...sampleGame(), rounds: [] }), null);
  assert.equal(parsePastGamePayload({ ...sampleGame(), scores: [1, 2, 3] }), null);
});

test('extractMatchTelemetry detects all-take overshoot, overbid busts, alliance breakdowns, and All-Last wins', () => {
  const t = extractMatchTelemetry(sampleGame());
  assert.equal(t.totalRounds, 5);
  assert.equal(t.wins, 2);
  assert.equal(t.losses, 3);
  assert.equal(t.allTakeOvershoots, 1); // R3: bid 14, points 20 as deputy
  assert.equal(t.overbidBusts, 1); // R2: bid 16 NT, points 13 as napoleon
  assert.equal(t.allianceBreakdowns, 1); // R4: bid 13, points 16 (+3 margin) as alliance
  assert.ok(t.rounds[1].flags.includes('OVERBID_BUST'));
  assert.ok(t.rounds[1].flags.includes('NT_LOSS'));
  assert.ok(t.rounds[2].flags.includes('ALL_TAKE_OVERSHOOT'));
  assert.ok(t.rounds[3].flags.includes('ALLIANCE_DEFENSE_BREAKDOWN'));
  assert.ok(t.rounds[4].flags.includes('ALL_LAST_WIN'));
  assert.ok(t.rounds[4].flags.includes('HIGH_BID_WIN'));
  assert.ok(t.referenceScore >= 0 && t.referenceScore <= 100);
});

test('buildMatchAnalysisPrompt includes Napoleon rules, telemetry, and every round', () => {
  const { systemInstruction, prompt } = buildMatchAnalysisPrompt(sampleGame());
  assert.ok(systemInstruction.includes('全取り負け'));
  assert.ok(prompt.includes('R1:'));
  assert.ok(prompt.includes('R10:'));
  assert.ok(prompt.includes('ALL_TAKE_OVERSHOOT'));
  assert.ok(prompt.includes('OVERBID_BUST'));
});

test('normalizeAnalysisReport clamps out-of-range scores and preserves structured coaching output', () => {
  const game = sampleGame();
  const normalized = normalizeAnalysisReport(
    {
      overallScore: 108,
      grade: 'INVALID',
      headline: '立ち判断と全取り管理に課題がある惜敗',
      summary: 'オーラスでの15♦成功は素晴らしかったが、第2局の16NT過大宣言と第3局の20点全取り負けが響いた。',
      subScores: {
        bidding: 62.4,
        napoleonPlay: 78,
        deputyPlay: -10,
        allianceDefense: 55,
        riskManagement: 120,
      },
      mistakes: [
        {
          round: 3,
          severity: 'critical',
          category: '絵札管理',
          title: '20点全取り負け',
          detail: '宣言14♥に対し20点すべて取り切ってしまい逆転負けとなった。',
          improvement: '終盤に1トリック意図的に連合軍へ渡す安全管理を徹底しましょう。',
        },
      ],
      strengths: ['オーラス15♦を確実に達成し2位を確保した'],
      roundReviews: [
        { round: 10, score: 94, verdict: 'excellent', note: '勝負どころのオーラス15♦を完璧に達成。' },
        { round: 3, score: 28, verdict: 'blunder', note: '20点全取り負けで大きな失点。' },
      ],
      nextMatchAdvice: ['終盤の残り絵札カウントを意識して全取り事故を防ぐ'],
    },
    game,
    'gemini-4-hydrogen',
  );

  assert.ok(normalized);
  assert.equal(normalized.overallScore, 100);
  assert.equal(normalized.grade, 'S');
  assert.equal(normalized.subScores.deputyPlay, 0);
  assert.equal(normalized.subScores.riskManagement, 100);
  assert.equal(normalized.mistakes.length, 1);
  assert.equal(normalized.mistakes[0].round, 3);
  assert.equal(normalized.roundReviews[0].round, 3); // sorted ascending
  assert.equal(normalized.roundReviews[1].round, 10);
  assert.equal(normalizeAnalysisReport(null, game, 'gemini-4-hydrogen'), null);
});
