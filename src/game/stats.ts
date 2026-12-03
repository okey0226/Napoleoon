import type { BidSuit, Suit, TrickEntry } from './constants.ts';
import type { PastGameRecord, PastGameRoundRecord, RoleKey, SuitTrickCounts } from '../types/app.ts';

export const STATS_SUITS: Suit[] = ['♠', '♥', '♣', '♦'];
export const ROLE_ORDER: RoleKey[] = ['napoleon', 'deputy', 'alliance'];
export const BID_BUCKET_ORDER = ['13', '14', '15', '16+'] as const;
export type BidBucketKey = (typeof BID_BUCKET_ORDER)[number];

export const ROLE_LABELS: Record<RoleKey, string> = {
  napoleon: 'ナポレオン',
  deputy: '副官',
  alliance: '連合軍',
};

export const MODE_LABELS: Record<PastGameRecord['mode'], string> = {
  ranked: 'レート戦',
  friend: '友人戦',
  com: 'COM戦',
};

export interface RoundTrickEntry {
  trickNo: number;
  winner: number;
  leadSuit: Suit;
  winSuit: Suit;
  faceCount: number;
  plays?: TrickEntry[];
}

export interface RoundTrickLog {
  trickNo: number;
  leadSeat: number;
  winner: number;
  leadSuit: Suit;
  winSuit: Suit;
  faceCount: number;
  plays: TrickEntry[];
}

export interface RoleStat {
  role: RoleKey;
  label: string;
  games: number;
  wins: number;
  losses: number;
  winRate: number | null; // 0..100 or null when games === 0
  share: number; // % of total rounds played in this role
  avgTricksWon: number | null; // average tricks won per round in this role
}

export interface BidLevelStat {
  bucket: BidBucketKey;
  label: string;
  games: number;
  wins: number;
  losses: number;
  winRate: number | null;
  avgPoints: number | null;
  avgMargin: number | null;
}

export interface NapoleonBidAnalysis {
  callCount: number;
  callRate: number | null; // % of rounds where player became Napoleon
  avgBid: number | null;
  avgPoints: number | null;
  avgMargin: number | null; // avg (points - num) when Napoleon
  soloGames: number;
  soloWins: number;
  soloWinRate: number | null;
  byBidBucket: BidLevelStat[];
}

export interface PlacementDatum {
  placement: 1 | 2 | 3 | 4 | 5;
  label: string;
  count: number;
  rate: number; // 0..100
}

export interface MatchTrendDatum {
  index: number;
  label: string;
  mode: PastGameRecord['mode'];
  modeLabel: string;
  placement: number;
  myScore: number;
  ratingDelta: number;
  cumRatingDelta: number;
  roundWinRate: number | null;
  endedAt: number;
}

export interface DetailedRoundRow {
  round: number;
  num: number;
  suit: BidSuit;
  solo: boolean;
  made: boolean;
  points: number;
  margin: number; // points - num
  myRole: RoleKey;
  myWon: boolean;
  myPoints: number | null;
  myTricksWon: number | null;
  totalTricks: number | null;
}

export interface MatchDetailedStats {
  totalRounds: number;
  wins: number;
  losses: number;
  winRate: number | null;
  soloRounds: number;
  myFinalScore: number;
  napoleonAvgBid: number | null;
  roles: Record<RoleKey, RoleStat>;
  hasTrickData: boolean;
  totalTricksWon: number;
  totalTricksPlayed: number;
  trickShare: number | null;
  roundRows: DetailedRoundRow[];
}

export interface AggregateGamesStats {
  totalMatches: number;
  avgPlacement: number | null;
  firstPlaceCount: number;
  firstPlaceRate: number | null;
  topTwoCount: number;
  topTwoRate: number | null;
  avoidLastCount: number;
  avoidLastRate: number | null;
  totalRatingDelta: number;
  avgMatchScore: number | null;
  totalRounds: number;
  overallRoundWins: number;
  overallRoundWinRate: number | null;
  roles: Record<RoleKey, RoleStat>;
  napoleonAnalysis: NapoleonBidAnalysis;
  placements: PlacementDatum[];
  hasTrickData: boolean;
  totalTricksWon: number;
  totalTricksPlayed: number;
  avgTricksPerRound: number | null;
}

export function emptySuitTricks(): SuitTrickCounts {
  return { '♠': 0, '♥': 0, '♣': 0, '♦': 0 };
}

export function summarizeRoundTricks(roundTricks: RoundTrickEntry[]): {
  tricksWonBySeat: number[];
  tricksByWinSuitBySeat: SuitTrickCounts[];
  tricksByLeadSuitBySeat: SuitTrickCounts[];
  totalTricks: number;
} {
  const tricksWonBySeat = [0, 0, 0, 0, 0];
  const tricksByWinSuitBySeat = Array.from({ length: 5 }, () => emptySuitTricks());
  const tricksByLeadSuitBySeat = Array.from({ length: 5 }, () => emptySuitTricks());

  for (const t of roundTricks) {
    if (t.winner < 0 || t.winner >= 5) continue;
    tricksWonBySeat[t.winner] += 1;
    if (t.winSuit in tricksByWinSuitBySeat[t.winner]) {
      tricksByWinSuitBySeat[t.winner][t.winSuit] += 1;
    }
    if (t.leadSuit in tricksByLeadSuitBySeat[t.winner]) {
      tricksByLeadSuitBySeat[t.winner][t.leadSuit] += 1;
    }
  }

  return {
    tricksWonBySeat,
    tricksByWinSuitBySeat,
    tricksByLeadSuitBySeat,
    totalTricks: roundTricks.length,
  };
}

export function getRoundRoleForSeat(round: PastGameRoundRecord, seat: number): RoleKey {
  if (round.myRole) return round.myRole;
  if (round.nap === seat) return 'napoleon';
  if (!round.solo && round.deputy === seat) return 'deputy';
  return 'alliance';
}

export function didSeatWinRound(round: PastGameRoundRecord, seat: number): boolean {
  if (typeof round.myWon === 'boolean') return round.myWon;
  const role = getRoundRoleForSeat(round, seat);
  return role === 'alliance' ? !round.made : round.made;
}

function toPct(part: number, total: number): number | null {
  if (total <= 0) return null;
  return Math.round((part / total) * 1000) / 10;
}

function toFixed1(sum: number, count: number): number | null {
  if (count <= 0) return null;
  return Math.round((sum / count) * 10) / 10;
}

function toBidBucket(num: number): BidBucketKey {
  if (num <= 13) return '13';
  if (num === 14) return '14';
  if (num === 15) return '15';
  return '16+';
}

function makeEmptyRoles(): Record<RoleKey, RoleStat> {
  return {
    napoleon: { role: 'napoleon', label: ROLE_LABELS.napoleon, games: 0, wins: 0, losses: 0, winRate: null, share: 0, avgTricksWon: null },
    deputy: { role: 'deputy', label: ROLE_LABELS.deputy, games: 0, wins: 0, losses: 0, winRate: null, share: 0, avgTricksWon: null },
    alliance: { role: 'alliance', label: ROLE_LABELS.alliance, games: 0, wins: 0, losses: 0, winRate: null, share: 0, avgTricksWon: null },
  };
}

function inferRoundTricksWon(r: PastGameRoundRecord): number | null {
  if (typeof r.myTricksWon === 'number') return r.myTricksWon;
  const src = r.myTricksByWinSuit || r.myTricksByLeadSuit;
  if (!src) return null;
  let hasAny = false;
  let sum = 0;
  for (const s of STATS_SUITS) {
    if (typeof src[s] === 'number') {
      hasAny = true;
      sum += src[s];
    }
  }
  return hasAny ? sum : null;
}

export function computeMatchStats(game: PastGameRecord): MatchDetailedStats {
  const roles = makeEmptyRoles();
  const roleTrickSum: Record<RoleKey, number> = { napoleon: 0, deputy: 0, alliance: 0 };
  const roleTrickCount: Record<RoleKey, number> = { napoleon: 0, deputy: 0, alliance: 0 };

  let wins = 0;
  let soloRounds = 0;
  let napBidSum = 0;
  let napBidCount = 0;
  let hasTrickData = false;
  let totalTricksWon = 0;
  let totalTricksPlayed = 0;
  const roundRows: DetailedRoundRow[] = [];

  for (const r of game.rounds || []) {
    const myRole = getRoundRoleForSeat(r, game.mySeat);
    const myWon = didSeatWinRound(r, game.mySeat);

    if (myWon) wins += 1;
    if (myRole === 'napoleon') {
      napBidSum += r.num;
      napBidCount += 1;
      if (r.solo) soloRounds += 1;
    }

    const bucket = roles[myRole];
    bucket.games += 1;
    if (myWon) bucket.wins += 1;
    else bucket.losses += 1;

    const roundMyTricks = inferRoundTricksWon(r);
    if (roundMyTricks !== null) {
      hasTrickData = true;
      totalTricksWon += roundMyTricks;
      roleTrickSum[myRole] += roundMyTricks;
      roleTrickCount[myRole] += 1;
    }
    const roundTotalTricks = typeof r.totalTricks === 'number' ? r.totalTricks : null;
    if (roundTotalTricks !== null) {
      totalTricksPlayed += roundTotalTricks;
    }

    roundRows.push({
      round: r.round,
      num: r.num,
      suit: r.suit,
      solo: r.solo,
      made: r.made,
      points: r.points,
      margin: r.points - r.num,
      myRole,
      myWon,
      myPoints: typeof r.myPoints === 'number' ? r.myPoints : null,
      myTricksWon: roundMyTricks,
      totalTricks: roundTotalTricks,
    });
  }

  const totalRounds = (game.rounds || []).length;
  for (const rk of ROLE_ORDER) {
    roles[rk].winRate = toPct(roles[rk].wins, roles[rk].games);
    roles[rk].share = toPct(roles[rk].games, totalRounds) ?? 0;
    roles[rk].avgTricksWon = toFixed1(roleTrickSum[rk], roleTrickCount[rk]);
  }

  const myFinalScore = Number(game.scores?.[game.mySeat] ?? 0);

  return {
    totalRounds,
    wins,
    losses: totalRounds - wins,
    winRate: toPct(wins, totalRounds),
    soloRounds,
    myFinalScore,
    napoleonAvgBid: toFixed1(napBidSum, napBidCount),
    roles,
    hasTrickData,
    totalTricksWon,
    totalTricksPlayed,
    trickShare: toPct(totalTricksWon, totalTricksPlayed),
    roundRows,
  };
}

export function buildPlacementDistributionData(games: PastGameRecord[]): PlacementDatum[] {
  const counts: Record<1 | 2 | 3 | 4 | 5, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
  for (const g of games) {
    const p = Math.max(1, Math.min(5, Math.round(Number(g.myPlacement) || 5))) as 1 | 2 | 3 | 4 | 5;
    counts[p] += 1;
  }
  const total = games.length;
  return ([1, 2, 3, 4, 5] as const).map(placement => ({
    placement,
    label: `${placement}位`,
    count: counts[placement],
    rate: toPct(counts[placement], total) ?? 0,
  }));
}

export function buildMatchTrendData(games: PastGameRecord[]): MatchTrendDatum[] {
  // Display oldest -> newest left-to-right so progression reads naturally
  const ordered = [...games].reverse();
  let runningRatingDelta = 0;
  return ordered.map((g, idx) => {
    const m = computeMatchStats(g);
    const delta = Math.round((Number(g.ratingDelta) || 0) * 10) / 10;
    runningRatingDelta = Math.round((runningRatingDelta + delta) * 10) / 10;
    return {
      index: idx + 1,
      label: `#${idx + 1}`,
      mode: g.mode,
      modeLabel: MODE_LABELS[g.mode] || 'COM戦',
      placement: g.myPlacement,
      myScore: m.myFinalScore,
      ratingDelta: delta,
      cumRatingDelta: runningRatingDelta,
      roundWinRate: m.winRate,
      endedAt: g.endedAt,
    };
  });
}

export function computeAggregateStats(games: PastGameRecord[]): AggregateGamesStats {
  const roles = makeEmptyRoles();
  const roleTrickSum: Record<RoleKey, number> = { napoleon: 0, deputy: 0, alliance: 0 };
  const roleTrickCount: Record<RoleKey, number> = { napoleon: 0, deputy: 0, alliance: 0 };

  const bidBuckets: Record<
    BidBucketKey,
    { games: number; wins: number; pointsSum: number; marginSum: number }
  > = {
    '13': { games: 0, wins: 0, pointsSum: 0, marginSum: 0 },
    '14': { games: 0, wins: 0, pointsSum: 0, marginSum: 0 },
    '15': { games: 0, wins: 0, pointsSum: 0, marginSum: 0 },
    '16+': { games: 0, wins: 0, pointsSum: 0, marginSum: 0 },
  };

  let placementSum = 0;
  let firstPlaceCount = 0;
  let topTwoCount = 0;
  let avoidLastCount = 0;
  let totalRatingDelta = 0;
  let finalScoreSum = 0;
  let totalRounds = 0;
  let overallRoundWins = 0;
  let hasTrickData = false;
  let totalTricksWon = 0;
  let totalTricksPlayed = 0;
  let roundsWithTrickData = 0;

  let napCallCount = 0;
  let napBidSum = 0;
  let napPointsSum = 0;
  let napMarginSum = 0;
  let soloGames = 0;
  let soloWins = 0;

  for (const g of games) {
    placementSum += g.myPlacement;
    if (g.myPlacement === 1) firstPlaceCount += 1;
    if (g.myPlacement <= 2) topTwoCount += 1;
    if (g.myPlacement < 5) avoidLastCount += 1;
    totalRatingDelta += Number(g.ratingDelta) || 0;
    finalScoreSum += Number(g.scores?.[g.mySeat] ?? 0);

    for (const r of g.rounds || []) {
      totalRounds += 1;
      const myRole = getRoundRoleForSeat(r, g.mySeat);
      const myWon = didSeatWinRound(r, g.mySeat);
      if (myWon) overallRoundWins += 1;

      roles[myRole].games += 1;
      if (myWon) roles[myRole].wins += 1;
      else roles[myRole].losses += 1;

      const roundMyTricks = inferRoundTricksWon(r);
      if (roundMyTricks !== null) {
        hasTrickData = true;
        totalTricksWon += roundMyTricks;
        roundsWithTrickData += 1;
        roleTrickSum[myRole] += roundMyTricks;
        roleTrickCount[myRole] += 1;
      }
      if (typeof r.totalTricks === 'number') {
        totalTricksPlayed += r.totalTricks;
      }

      if (myRole === 'napoleon') {
        napCallCount += 1;
        napBidSum += r.num;
        napPointsSum += r.points;
        const margin = r.points - r.num;
        napMarginSum += margin;

        const bKey = toBidBucket(r.num);
        const b = bidBuckets[bKey];
        b.games += 1;
        if (myWon) b.wins += 1;
        b.pointsSum += r.points;
        b.marginSum += margin;

        if (r.solo) {
          soloGames += 1;
          if (myWon) soloWins += 1;
        }
      }
    }
  }

  for (const rk of ROLE_ORDER) {
    roles[rk].winRate = toPct(roles[rk].wins, roles[rk].games);
    roles[rk].share = toPct(roles[rk].games, totalRounds) ?? 0;
    roles[rk].avgTricksWon = toFixed1(roleTrickSum[rk], roleTrickCount[rk]);
  }

  const byBidBucket: BidLevelStat[] = BID_BUCKET_ORDER.map(bucket => {
    const b = bidBuckets[bucket];
    return {
      bucket,
      label: bucket === '16+' ? '16以上' : `${bucket}宣言`,
      games: b.games,
      wins: b.wins,
      losses: b.games - b.wins,
      winRate: toPct(b.wins, b.games),
      avgPoints: toFixed1(b.pointsSum, b.games),
      avgMargin: toFixed1(b.marginSum, b.games),
    };
  });

  const totalMatches = games.length;

  return {
    totalMatches,
    avgPlacement: totalMatches > 0 ? Math.round((placementSum / totalMatches) * 100) / 100 : null,
    firstPlaceCount,
    firstPlaceRate: toPct(firstPlaceCount, totalMatches),
    topTwoCount,
    topTwoRate: toPct(topTwoCount, totalMatches),
    avoidLastCount,
    avoidLastRate: toPct(avoidLastCount, totalMatches),
    totalRatingDelta: Math.round(totalRatingDelta * 10) / 10,
    avgMatchScore: toFixed1(finalScoreSum, totalMatches),
    totalRounds,
    overallRoundWins,
    overallRoundWinRate: toPct(overallRoundWins, totalRounds),
    roles,
    napoleonAnalysis: {
      callCount: napCallCount,
      callRate: toPct(napCallCount, totalRounds),
      avgBid: toFixed1(napBidSum, napCallCount),
      avgPoints: toFixed1(napPointsSum, napCallCount),
      avgMargin: toFixed1(napMarginSum, napCallCount),
      soloGames,
      soloWins,
      soloWinRate: toPct(soloWins, soloGames),
      byBidBucket,
    },
    placements: buildPlacementDistributionData(games),
    hasTrickData,
    totalTricksWon,
    totalTricksPlayed,
    avgTricksPerRound: toFixed1(totalTricksWon, roundsWithTrickData),
  };
}
