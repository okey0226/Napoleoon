// game-analysis.ts — Pure Napoleon match telemetry extraction, prompt builder, and AI analysis normalization

import type { PastGameRecord, PastGameRoundRecord, RoleKey } from '../types/app.ts';
import {
  MODE_LABELS,
  ROLE_LABELS,
  computeMatchStats,
  getRoundRoleForSeat,
  didSeatWinRound,
} from './stats.ts';
import { normalizeEliteTrophies, normalizePeakTrophy } from './constants.ts';

export type AnalysisGrade = 'S' | 'A+' | 'A' | 'B+' | 'B' | 'C+' | 'C' | 'D';
export type MistakeSeverity = 'critical' | 'major' | 'minor';
export type RoundVerdict = 'excellent' | 'good' | 'mistake' | 'blunder';

export interface GameAnalysisSubScores {
  bidding: number;
  napoleonPlay: number;
  deputyPlay: number;
  allianceDefense: number;
  riskManagement: number;
}

export interface GameAnalysisMistake {
  round: number | null;
  severity: MistakeSeverity;
  category: string;
  title: string;
  detail: string;
  improvement: string;
}

export interface GameAnalysisRoundReview {
  round: number;
  score: number;
  verdict: RoundVerdict;
  note: string;
}

export interface GameAnalysisReport {
  overallScore: number;
  grade: AnalysisGrade;
  headline: string;
  summary: string;
  subScores: GameAnalysisSubScores;
  mistakes: GameAnalysisMistake[];
  strengths: string[];
  roundReviews: GameAnalysisRoundReview[];
  nextMatchAdvice: string[];
  analyzedAt: number;
  model: string;
}

export type RoundDiagnosticFlag =
  | 'ALL_TAKE_OVERSHOOT'
  | 'OVERBID_BUST'
  | 'HIGH_BID_WIN'
  | 'HIGH_STAKE_LOSS'
  | 'ALL_LAST_WIN'
  | 'ALL_LAST_LOSS'
  | 'SOLO_WIN'
  | 'SOLO_LOSS'
  | 'NT_WIN'
  | 'NT_LOSS'
  | 'DEPUTY_LOW_CONTRIBUTION'
  | 'ALLIANCE_DEFENSE_BREAKDOWN'
  | 'ALLIANCE_STOPS_NAPOLEON';

export interface RoundTelemetry {
  round: number;
  myRole: RoleKey;
  myWon: boolean;
  suit: string;
  bid: number;
  solo: boolean;
  napMade: boolean;
  napPoints: number;
  margin: number;
  myPoints: number | null;
  myTricksWon: number | null;
  totalTricks: number | null;
  flags: RoundDiagnosticFlag[];
}

export interface MatchTelemetry {
  modeLabel: string;
  myName: string;
  myPlacement: number;
  myScore: number;
  firstPlaceScore: number;
  gapToFirst: number;
  ratingDelta: number;
  totalRounds: number;
  wins: number;
  losses: number;
  winRate: number;
  napoleonGames: number;
  napoleonWins: number;
  deputyGames: number;
  deputyWins: number;
  allianceGames: number;
  allianceWins: number;
  napoleonAvgBid: number | null;
  napoleonAvgMargin: number | null;
  allTakeOvershoots: number;
  overbidBusts: number;
  highStakeLosses: number;
  allianceBreakdowns: number;
  referenceScore: number;
  referenceSubScores: GameAnalysisSubScores;
  rounds: RoundTelemetry[];
}

const VALID_GRADES: ReadonlySet<string> = new Set(['S', 'A+', 'A', 'B+', 'B', 'C+', 'C', 'D']);
const VALID_SEVERITIES: ReadonlySet<string> = new Set(['critical', 'major', 'minor']);
const VALID_VERDICTS: ReadonlySet<string> = new Set(['excellent', 'good', 'mistake', 'blunder']);
const VALID_SUITS: ReadonlySet<string> = new Set(['♠', '♥', '♦', '♣', 'NT']);

const ANALYSIS_CACHE_KEY = 'nap_ai_game_analyses_v1';
const MAX_CACHED_ANALYSES = 30;

function clampScore(value: unknown, fallback: number): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return Math.round(Math.max(0, Math.min(100, fallback)));
  return Math.round(Math.max(0, Math.min(100, n)));
}

export function scoreToGrade(score: number): AnalysisGrade {
  const s = clampScore(score, 50);
  if (s >= 92) return 'S';
  if (s >= 86) return 'A+';
  if (s >= 78) return 'A';
  if (s >= 70) return 'B+';
  if (s >= 62) return 'B';
  if (s >= 54) return 'C+';
  if (s >= 45) return 'C';
  return 'D';
}

export function parsePastGamePayload(raw: unknown): PastGameRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;

  const id = typeof obj.id === 'string' && obj.id.trim().length > 0 ? obj.id.trim().slice(0, 80) : `game-${Date.now()}`;
  const mode = obj.mode === 'ranked' || obj.mode === 'friend' || obj.mode === 'com' ? obj.mode : 'com';
  const mySeat = Number(obj.mySeat);
  const myPlacement = Number(obj.myPlacement);
  if (!Number.isInteger(mySeat) || mySeat < 0 || mySeat > 4) return null;
  if (!Number.isInteger(myPlacement) || myPlacement < 1 || myPlacement > 5) return null;

  if (!Array.isArray(obj.scores) || obj.scores.length !== 5) return null;
  const scores = obj.scores.map(v => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.max(-10000, Math.min(10000, Math.round(n))) : 0;
  });

  const playerNames = Array.from({ length: 5 }, (_, i) => {
    const rawName = Array.isArray(obj.playerNames) ? obj.playerNames[i] : null;
    const s = typeof rawName === 'string' && rawName.trim().length > 0 ? rawName.trim().slice(0, 32) : `P${i + 1}`;
    return s;
  });

  const endedAtNum = Number(obj.endedAt);
  const endedAt = Number.isFinite(endedAtNum) && endedAtNum > 0 ? Math.trunc(endedAtNum) : Date.now();
  const ratingDeltaNum = Number(obj.ratingDelta);
  const ratingDelta = Number.isFinite(ratingDeltaNum) ? Math.max(-500, Math.min(500, Math.round(ratingDeltaNum))) : 0;

  if (!Array.isArray(obj.rounds) || obj.rounds.length === 0) return null;
  const rounds: PastGameRoundRecord[] = [];
  for (const rRaw of obj.rounds.slice(0, 25)) {
    if (!rRaw || typeof rRaw !== 'object') continue;
    const r = rRaw as Record<string, unknown>;
    const suit = typeof r.suit === 'string' && VALID_SUITS.has(r.suit) ? (r.suit as PastGameRoundRecord['suit']) : '♠';
    const nap = Number.isInteger(Number(r.nap)) ? Math.max(0, Math.min(4, Number(r.nap))) : 0;
    const deputy = Number.isInteger(Number(r.deputy)) ? Math.max(0, Math.min(4, Number(r.deputy))) : nap;
    const num = Math.max(13, Math.min(20, Math.round(Number(r.num) || 13)));
    const points = Math.max(0, Math.min(20, Math.round(Number(r.points) || 0)));
    const roundNo = Math.max(1, Math.min(30, Math.round(Number(r.round) || rounds.length + 1)));

    const rec: PastGameRoundRecord = {
      round: roundNo,
      nap,
      deputy,
      num,
      suit,
      solo: Boolean(r.solo),
      made: Boolean(r.made),
      points,
    };

    if (r.myRole === 'napoleon' || r.myRole === 'deputy' || r.myRole === 'alliance') {
      rec.myRole = r.myRole;
    }
    if (typeof r.myWon === 'boolean') rec.myWon = r.myWon;
    if (Number.isFinite(Number(r.myPoints))) rec.myPoints = Math.max(0, Math.min(20, Math.round(Number(r.myPoints))));
    if (Number.isFinite(Number(r.myTricksWon))) rec.myTricksWon = Math.max(0, Math.min(10, Math.round(Number(r.myTricksWon))));
    if (Number.isFinite(Number(r.totalTricks))) rec.totalTricks = Math.max(1, Math.min(10, Math.round(Number(r.totalTricks))));
    rounds.push(rec);
  }

  if (rounds.length === 0) return null;

  const recOut: PastGameRecord = {
    id,
    endedAt,
    mode,
    scores,
    playerNames,
    mySeat,
    myPlacement,
    ratingDelta,
    rounds,
  };
  if (obj.peakDeclaration !== undefined && Number.isFinite(Number(obj.peakDeclaration))) {
    const val = Math.round(Number(obj.peakDeclaration) * 10) / 10;
    if (val >= 0 && val <= 30) recOut.peakDeclaration = val;
  }
  if (obj.peakDelta !== undefined && Number.isFinite(Number(obj.peakDelta))) {
    const val = Math.round(Number(obj.peakDelta) * 10) / 10;
    if (val >= -50 && val <= 50) recOut.peakDelta = val;
  }
  if (obj.ratingFormulaVersion !== undefined && Number.isInteger(Number(obj.ratingFormulaVersion))) {
    const ver = Number(obj.ratingFormulaVersion);
    if (ver >= 1 && ver <= 10) recOut.ratingFormulaVersion = ver;
  }
  const normalizedTrophy = normalizePeakTrophy(obj.peakTrophy, mode);
  if (normalizedTrophy) {
    recOut.peakTrophy = normalizedTrophy;
  }
  const normalizedElites = normalizeEliteTrophies(obj.eliteTrophies, mode);
  if (normalizedElites.length > 0) {
    recOut.eliteTrophies = normalizedElites;
  }
  return recOut;
}

export function extractMatchTelemetry(game: PastGameRecord): MatchTelemetry {
  const stats = computeMatchStats(game);
  const myScore = game.scores[game.mySeat] ?? 0;
  const firstPlaceScore = Math.max(...game.scores);
  const gapToFirst = firstPlaceScore - myScore;

  let allTakeOvershoots = 0;
  let overbidBusts = 0;
  let highStakeLosses = 0;
  let allianceBreakdowns = 0;

  let napPointsTotal = 0;
  let napMarginTotal = 0;
  let napCount = 0;

  const rounds: RoundTelemetry[] = game.rounds.map((r, idx) => {
    const roundNo = r.round || idx + 1;
    const myRole = getRoundRoleForSeat(r, game.mySeat);
    const myWon = didSeatWinRound(r, game.mySeat);
    const margin = r.points - r.num;
    const isAllLast = roundNo >= 10;
    const flags: RoundDiagnosticFlag[] = [];

    if (r.num < 20 && r.points === 20 && (myRole === 'napoleon' || myRole === 'deputy')) {
      flags.push('ALL_TAKE_OVERSHOOT');
      allTakeOvershoots += 1;
    }
    if (myRole === 'napoleon') {
      napCount += 1;
      napPointsTotal += r.points;
      napMarginTotal += margin;
      if (!myWon && r.points < r.num) {
        flags.push('OVERBID_BUST');
        overbidBusts += 1;
      }
      if (myWon && r.num >= 15) {
        flags.push('HIGH_BID_WIN');
      }
      if (r.solo) {
        flags.push(myWon ? 'SOLO_WIN' : 'SOLO_LOSS');
      }
      if (r.suit === 'NT') {
        flags.push(myWon ? 'NT_WIN' : 'NT_LOSS');
      }
    } else if (myRole === 'deputy') {
      if (!myWon && typeof r.myPoints === 'number' && r.myPoints <= 2) {
        flags.push('DEPUTY_LOW_CONTRIBUTION');
      }
    } else {
      if (!myWon && margin >= 2) {
        flags.push('ALLIANCE_DEFENSE_BREAKDOWN');
        allianceBreakdowns += 1;
      } else if (myWon) {
        flags.push('ALLIANCE_STOPS_NAPOLEON');
      }
    }

    if (!myWon && (isAllLast || r.num >= 16)) {
      flags.push('HIGH_STAKE_LOSS');
      highStakeLosses += 1;
    }
    if (isAllLast) {
      flags.push(myWon ? 'ALL_LAST_WIN' : 'ALL_LAST_LOSS');
    }

    return {
      round: roundNo,
      myRole,
      myWon,
      suit: r.suit,
      bid: r.num,
      solo: Boolean(r.solo),
      napMade: Boolean(r.made),
      napPoints: r.points,
      margin,
      myPoints: typeof r.myPoints === 'number' ? r.myPoints : null,
      myTricksWon: typeof r.myTricksWon === 'number' ? r.myTricksWon : null,
      totalTricks: typeof r.totalTricks === 'number' ? r.totalTricks : null,
      flags,
    };
  });

  const winRate = stats.winRate ?? 50;
  const napWinRate = stats.roles.napoleon.winRate;
  const depWinRate = stats.roles.deputy.winRate;
  const allWinRate = stats.roles.alliance.winRate;

  const placementBase: Record<number, number> = { 1: 86, 2: 76, 3: 66, 4: 56, 5: 45 };
  const baseFromPlace = placementBase[game.myPlacement] ?? 65;

  const biddingScore = clampScore(
    napWinRate !== null
      ? 52 + napWinRate * 0.44 - overbidBusts * 7 - allTakeOvershoots * 12
      : 68 + (winRate - 50) * 0.25,
    68,
  );
  const napoleonPlayScore = clampScore(
    napWinRate !== null
      ? 48 + napWinRate * 0.48 - allTakeOvershoots * 15 - overbidBusts * 5
      : 66 + (winRate - 50) * 0.2,
    66,
  );
  const deputyPlayScore = clampScore(
    depWinRate !== null
      ? 50 + depWinRate * 0.46 - allTakeOvershoots * 10
      : 68 + (winRate - 50) * 0.2,
    68,
  );
  const allianceDefenseScore = clampScore(
    allWinRate !== null
      ? 48 + allWinRate * 0.48 - allianceBreakdowns * 6
      : 68 + (winRate - 50) * 0.2,
    68,
  );
  const riskManagementScore = clampScore(
    baseFromPlace + (winRate - 50) * 0.2 - highStakeLosses * 8 - allTakeOvershoots * 14,
    65,
  );

  const referenceScore = clampScore(
    baseFromPlace * 0.38 +
      winRate * 0.34 +
      ((biddingScore + napoleonPlayScore + deputyPlayScore + allianceDefenseScore + riskManagementScore) / 5) * 0.28 -
      allTakeOvershoots * 6,
    65,
  );

  return {
    modeLabel: MODE_LABELS[game.mode] || 'COM戦',
    myName: game.playerNames[game.mySeat] || `P${game.mySeat + 1}`,
    myPlacement: game.myPlacement,
    myScore,
    firstPlaceScore,
    gapToFirst,
    ratingDelta: game.ratingDelta,
    totalRounds: stats.totalRounds,
    wins: stats.wins,
    losses: stats.losses,
    winRate: Number(winRate.toFixed(1)),
    napoleonGames: stats.roles.napoleon.games,
    napoleonWins: stats.roles.napoleon.wins,
    deputyGames: stats.roles.deputy.games,
    deputyWins: stats.roles.deputy.wins,
    allianceGames: stats.roles.alliance.games,
    allianceWins: stats.roles.alliance.wins,
    napoleonAvgBid: stats.napoleonAvgBid,
    napoleonAvgMargin: napCount > 0 ? Number((napMarginTotal / napCount).toFixed(1)) : null,
    allTakeOvershoots,
    overbidBusts,
    highStakeLosses,
    allianceBreakdowns,
    referenceScore,
    referenceSubScores: {
      bidding: biddingScore,
      napoleonPlay: napoleonPlayScore,
      deputyPlay: deputyPlayScore,
      allianceDefense: allianceDefenseScore,
      riskManagement: riskManagementScore,
    },
    rounds,
  };
}

export function buildMatchAnalysisPrompt(game: PastGameRecord): {
  systemInstruction: string;
  prompt: string;
  telemetry: MatchTelemetry;
} {
  const telemetry = extractMatchTelemetry(game);

  const systemInstruction = [
    'あなたは5人制ナポレオン（トリックテイキングカードゲーム）のトッププロ兼専属コーチです。',
    'ルール前提：絵札（A, K, Q, J, 10）は計20枚（20点）。ナポレオンは13〜20の宣言数を立てて副官を指名（自分の手札を指名すると「ひとり立ち」）。',
    '宣言数以上かつ19点以下（宣言20のときのみ20点）でナポレオン陣営の勝利。宣言20未満で20点全取りすると「全取り負け」になる。',
    '切り札のほかにマイティ（♠A）、正J（切り札J）、裏J（同色J）、よろめき（♥Q）、セイム2などの特殊強弱があり、第10局（オーラス）は得点2倍。',
    '与えられた対局データ・各局結果・役職別統計・検出フラグを精査し、プレイヤーのミス箇所、なぜそれが響いたか、具体的な改善策、そして総合100点満点での評価をすべて自然な日本語で出力してください。',
    'データに存在しない手札や架空のカード番号を捏造せず、対局データから論理的に読み取れる根拠（宣言数、獲得点数、宣言差、全取り負け、獲得トリック数、オーラスの攻防、順位・点差など）に基づいて具体的に講評してください。',
    '出力は必ず指定されたJSONスキーマに厳密に従ってください。',
  ].join('\n');

  const scoreboard = game.scores
    .map((sc, idx) => `${idx === game.mySeat ? '★本人 ' : ''}${game.playerNames[idx]}: ${sc >= 0 ? `+${sc}` : sc}点`)
    .join(' / ');

  const roundLines = telemetry.rounds.map(r => {
    const extras: string[] = [];
    if (r.myPoints !== null) extras.push(`本人絵札=${r.myPoints}点`);
    if (r.myTricksWon !== null) extras.push(`本人獲得T=${r.myTricksWon}${r.totalTricks ? `/${r.totalTricks}` : ''}`);
    if (r.flags.length > 0) extras.push(`検出=${r.flags.join(',')}`);
    return `R${r.round}: 宣言=${r.bid}${r.suit}${r.solo ? '(ひとり立ち)' : ''} / 本人役職=${ROLE_LABELS[r.myRole]} / 本人結果=${r.myWon ? '勝' : '負'} / NAP獲得=${r.napPoints}点(宣言差${r.margin >= 0 ? `+${r.margin}` : r.margin})${extras.length ? ` / ${extras.join(' / ')}` : ''}`;
  });

  const prompt = [
    `## 対局概要`,
    `- モード: ${telemetry.modeLabel}`,
    `- プレイヤー名: ${telemetry.myName}（最終順位: ${telemetry.myPlacement}位 / 最終スコア: ${telemetry.myScore >= 0 ? `+${telemetry.myScore}` : telemetry.myScore} / 1位との差: ${telemetry.gapToFirst}点 / レート変動: ${telemetry.ratingDelta >= 0 ? `+${telemetry.ratingDelta}` : telemetry.ratingDelta}）`,
    `- 全員スコア: ${scoreboard}`,
    `- 局勝率: ${telemetry.winRate}%（${telemetry.wins}勝${telemetry.losses}敗 / 全${telemetry.totalRounds}局）`,
    `- 役職別: ナポレオン ${telemetry.napoleonWins}勝/${telemetry.napoleonGames}局, 副官 ${telemetry.deputyWins}勝/${telemetry.deputyGames}局, 連合軍 ${telemetry.allianceWins}勝/${telemetry.allianceGames}局`,
    `- ナポレオン平均宣言: ${telemetry.napoleonAvgBid ?? 'なし'} / 平均宣言差: ${telemetry.napoleonAvgMargin ?? 'なし'}`,
    `- 重要イベント集計: 全取り負け=${telemetry.allTakeOvershoots}回, 立ち失敗(過大宣言)=${telemetry.overbidBusts}回, 高配当/オーラス失点=${telemetry.highStakeLosses}回, 連合軍大敗(差+2以上)=${telemetry.allianceBreakdowns}回`,
    `- 定量ベースライン参考点（採点の目安として活用しつつ内容に応じて±12点程度で柔軟に調整可）: 総合=${telemetry.referenceScore}点 (立ち精度=${telemetry.referenceSubScores.bidding}, ナポレオン運用=${telemetry.referenceSubScores.napoleonPlay}, 副官連携=${telemetry.referenceSubScores.deputyPlay}, 連合軍守備=${telemetry.referenceSubScores.allianceDefense}, リスク管理=${telemetry.referenceSubScores.riskManagement})`,
    ``,
    `## 各局詳細ログ`,
    ...roundLines,
    ``,
    `## 分析要件`,
    `1. overallScore（0〜100の整数）と grade（S/A+/A/B+/B/C+/C/D）、headline（30〜45字程度の総評見出し）、summary（150〜240字程度の詳細総評）を作成してください。`,
    `2. subScores の5項目（bidding, napoleonPlay, deputyPlay, allianceDefense, riskManagement）をそれぞれ0〜100の整数で採点してください。出場のない役職でも対局全体の立ち回りから適切に推定採点してください。`,
    `3. mistakes には、この対局で最も改善価値の高いミス・反省点を2〜5件（完璧な対局なら1〜2件の微細な改善点）挙げ、round（該当局番号、対局全体なら null）、severity（critical/major/minor）、category（例: 宣言判断 / 絵札管理 / 副官連携 / 連合軍守備 / オーラス戦略）、title、detail、improvement を具体的に書いてください。`,
    `4. strengths に良かったプレイを2〜3件、nextMatchAdvice に次戦の具体的な意識ポイントを2〜3件挙げてください。`,
    `5. roundReviews には全${telemetry.totalRounds}局それぞれの round、score（0〜100）、verdict（excellent/good/mistake/blunder）、note（35〜75字の的確な講評）を必ず全件出力してください。`,
  ].join('\n');

  return { systemInstruction, prompt, telemetry };
}

export function normalizeAnalysisReport(
  raw: unknown,
  game: PastGameRecord,
  model: string,
): GameAnalysisReport | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const telemetry = extractMatchTelemetry(game);

  const overallScore = clampScore(obj.overallScore, telemetry.referenceScore);
  const rawGrade = typeof obj.grade === 'string' ? obj.grade.trim() : '';
  const grade: AnalysisGrade = VALID_GRADES.has(rawGrade)
    ? (rawGrade as AnalysisGrade)
    : scoreToGrade(overallScore);

  const headline = typeof obj.headline === 'string' && obj.headline.trim().length > 0
    ? obj.headline.trim().slice(0, 120)
    : `${telemetry.myPlacement}位フィニッシュ（${overallScore}点）`;

  const summary = typeof obj.summary === 'string' && obj.summary.trim().length > 0
    ? obj.summary.trim().slice(0, 900)
    : '';
  if (!summary) return null;

  const rawSub = (obj.subScores && typeof obj.subScores === 'object' ? obj.subScores : {}) as Record<string, unknown>;
  const subScores: GameAnalysisSubScores = {
    bidding: clampScore(rawSub.bidding, telemetry.referenceSubScores.bidding),
    napoleonPlay: clampScore(rawSub.napoleonPlay, telemetry.referenceSubScores.napoleonPlay),
    deputyPlay: clampScore(rawSub.deputyPlay, telemetry.referenceSubScores.deputyPlay),
    allianceDefense: clampScore(rawSub.allianceDefense, telemetry.referenceSubScores.allianceDefense),
    riskManagement: clampScore(rawSub.riskManagement, telemetry.referenceSubScores.riskManagement),
  };

  const mistakes: GameAnalysisMistake[] = Array.isArray(obj.mistakes)
    ? obj.mistakes
        .filter((m): m is Record<string, unknown> => Boolean(m && typeof m === 'object'))
        .slice(0, 6)
        .map(m => {
          const roundVal = m.round === null || m.round === undefined ? null : Number(m.round);
          const round = roundVal !== null && Number.isInteger(roundVal) && roundVal >= 1 && roundVal <= 30 ? roundVal : null;
          const sev = typeof m.severity === 'string' && VALID_SEVERITIES.has(m.severity)
            ? (m.severity as MistakeSeverity)
            : 'major';
          return {
            round,
            severity: sev,
            category: typeof m.category === 'string' && m.category.trim() ? m.category.trim().slice(0, 32) : '戦術判断',
            title: typeof m.title === 'string' && m.title.trim() ? m.title.trim().slice(0, 80) : '改善ポイント',
            detail: typeof m.detail === 'string' && m.detail.trim() ? m.detail.trim().slice(0, 400) : '',
            improvement: typeof m.improvement === 'string' && m.improvement.trim() ? m.improvement.trim().slice(0, 400) : '',
          };
        })
        .filter(m => m.detail.length > 0)
    : [];

  const strengths: string[] = Array.isArray(obj.strengths)
    ? obj.strengths
        .map(s => (typeof s === 'string' ? s.trim().slice(0, 220) : ''))
        .filter(Boolean)
        .slice(0, 5)
    : [];

  const nextMatchAdvice: string[] = Array.isArray(obj.nextMatchAdvice)
    ? obj.nextMatchAdvice
        .map(s => (typeof s === 'string' ? s.trim().slice(0, 220) : ''))
        .filter(Boolean)
        .slice(0, 5)
    : [];

  const roundReviews: GameAnalysisRoundReview[] = Array.isArray(obj.roundReviews)
    ? obj.roundReviews
        .filter((r): r is Record<string, unknown> => Boolean(r && typeof r === 'object'))
        .slice(0, 25)
        .map((r, idx) => {
          const roundNo = Number.isInteger(Number(r.round)) && Number(r.round) >= 1
            ? Number(r.round)
            : (game.rounds[idx]?.round ?? idx + 1);
          const score = clampScore(r.score, 65);
          const rawVerdict = typeof r.verdict === 'string' ? r.verdict.trim() : '';
          const verdict: RoundVerdict = VALID_VERDICTS.has(rawVerdict)
            ? (rawVerdict as RoundVerdict)
            : score >= 85
              ? 'excellent'
              : score >= 65
                ? 'good'
                : score >= 45
                  ? 'mistake'
                  : 'blunder';
          return {
            round: roundNo,
            score,
            verdict,
            note: typeof r.note === 'string' ? r.note.trim().slice(0, 240) : '',
          };
        })
        .filter(r => r.note.length > 0)
        .sort((a, b) => a.round - b.round)
    : [];

  return {
    overallScore,
    grade,
    headline,
    summary,
    subScores,
    mistakes,
    strengths,
    roundReviews,
    nextMatchAdvice,
    analyzedAt: Date.now(),
    model,
  };
}

export function loadCachedAnalyses(): Record<string, GameAnalysisReport> {
  try {
    if (typeof localStorage === 'undefined') return {};
    const raw = localStorage.getItem(ANALYSIS_CACHE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return {};
    return parsed as Record<string, GameAnalysisReport>;
  } catch {
    return {};
  }
}

export function saveCachedAnalysis(gameId: string, report: GameAnalysisReport): void {
  try {
    if (typeof localStorage === 'undefined' || !gameId) return;
    const prev = loadCachedAnalyses();
    const next: Record<string, GameAnalysisReport> = { ...prev, [gameId]: report };
    const entries = Object.entries(next)
      .sort((a, b) => (b[1]?.analyzedAt || 0) - (a[1]?.analyzedAt || 0))
      .slice(0, MAX_CACHED_ANALYSES);
    localStorage.setItem(ANALYSIS_CACHE_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch {}
}
