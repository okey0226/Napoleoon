import {
  computeHighBidBonusDeltas,
  computeNapoleonPeakAxisValue,
  formatPeakAxisDisplayText,
  formatPeakDeclarationLabel,
  type BidSuit,
  type MatchRatingChange,
  type PeakCumulativeStanding,
} from './constants.ts';
import type { RoundRatingRecord } from './external-rating.ts';

export interface MatchResultPlayerRow {
  seat: number;
  name: string;
  placement: number;
  isTie: boolean;
  score: number;
  ratingDelta: number | null;
  baseDelta: number;
  scoreDelta: number;
  declarationDelta: number;
  peakDelta: number;
  peakDisplay: string;
  peakRank: number | null;
  blunderDelta: number;
  abandonPenalty: number;
  capAdjustment: number;
  stands: number;
  standWins: number;
  standLosses: number;
}

export interface MatchRoundTimelineEntry {
  roundIndex: number;
  round: number;
  nap: number;
  napName: string;
  deputy: number;
  deputyName: string | null;
  solo: boolean;
  bid: number;
  suit: BidSuit;
  made: boolean;
  points: number;
  allTakeLoss: boolean;
  mult: number;
  isAllLast: boolean;
  allLastReplay: boolean;
  playoffNumber: number;
  scoreChanges: number[];
  cumulativeScores: number[];
  declarationDeltas: number[];
  blunderDeltas: number[];
  blunderMessages: string[];
  peakUpdatedForNap: boolean;
  peakLabelForNap: string | null;
}

export function formatSignedInt(value: number): string {
  const rounded = Math.round(value * 10) / 10;
  const clean = Object.is(rounded, -0) ? 0 : rounded;
  return clean > 0 ? `+${clean}` : `${clean}`;
}

export function buildMatchResultRows(
  players: ReadonlyArray<{ name: string } | string>,
  matchScores: ReadonlyArray<number>,
  ratingChanges?: ReadonlyArray<MatchRatingChange> | null,
  peakStandings?: ReadonlyArray<PeakCumulativeStanding> | null,
  placementsOverride?: ReadonlyArray<number> | null,
): MatchResultPlayerRow[] {
  const count = Math.min(5, Math.max(players.length, matchScores.length));
  const scores = Array.from({ length: count }, (_, idx) => Number(matchScores[idx] ?? 0));

  // Compute tie counts strictly from scores when ratingChanges lacks tie info
  const rows: MatchResultPlayerRow[] = Array.from({ length: count }, (_, idx) => {
    const rc = ratingChanges?.[idx] ?? null;
    const axis = peakStandings?.find(p => p.seat === idx) ?? null;
    const score = scores[idx];
    const fallbackRank = 1 + scores.filter(s => s > score).length;
    const placement =
      rc && typeof rc.placement === 'number'
        ? rc.placement
        : typeof placementsOverride?.[idx] === 'number'
          ? Number(placementsOverride[idx])
          : fallbackRank;
    const tiedCount = rc?.tie && !rc.tie.broken
      ? rc.tie.count
      : scores.filter(s => s === score).length;
    const peakRaw =
      rc && rc.peakRole !== undefined
        ? formatPeakAxisDisplayText({
            peakValue: Number(rc.peakValue ?? 12),
            peakDeclaration: rc.peakDeclaration ?? null,
            peakRole: rc.peakRole ?? null,
            peakSolo: Boolean(rc.peakSolo),
            peakSuit: rc.peakSuit ?? null,
          })
        : axis?.displayText ?? '成功なし';

    const playerEntry = players[idx];
    const playerName =
      typeof playerEntry === 'string'
        ? playerEntry
        : (playerEntry?.name ?? `P${idx + 1}`);

    return {
      seat: idx,
      name: playerName,
      placement,
      isTie: !(rc?.tie?.broken) && tiedCount > 1,
      score,
      ratingDelta: rc ? Number(rc.delta ?? 0) : null,
      baseDelta: rc ? Number(rc.baseDelta ?? 0) : 0,
      scoreDelta: rc ? Number(rc.scoreDelta ?? 0) : 0,
      declarationDelta: rc ? Number(rc.declarationDelta ?? 0) : 0,
      peakDelta: rc ? Number(rc.peakDelta ?? axis?.peakDelta ?? 0) : Number(axis?.peakDelta ?? 0),
      peakDisplay: peakRaw === '成功なし' ? 'なし' : peakRaw,
      peakRank: rc && typeof rc.peakRank === 'number' ? rc.peakRank : (axis?.peakRank ?? null),
      blunderDelta: 0,
      abandonPenalty: rc ? Number(rc.abandonPenalty ?? 0) : 0,
      capAdjustment: rc ? Number(rc.capAdjustment ?? 0) : 0,
      stands: rc ? Number(rc.stands ?? 0) : 0,
      standWins: rc ? Number(rc.standWins ?? 0) : 0,
      standLosses: rc ? Number(rc.standLosses ?? 0) : 0,
    };
  });

  rows.sort((a, b) => a.placement - b.placement || b.score - a.score || a.seat - b.seat);
  return rows;
}

export function buildMatchRatingTimeline(
  rounds: ReadonlyArray<RoundRatingRecord>,
  playerNames: ReadonlyArray<string>,
): MatchRoundTimelineEntry[] {
  const cumScores = [0, 0, 0, 0, 0];
  const bestPeakValue = [12, 12, 12, 12, 12];
  let allLastCount = 0;

  return rounds.map((rd, idx) => {
    const round = Number(rd.round) || idx + 1;
    const nap = Number.isInteger(rd.nap) ? rd.nap : 0;
    const solo = Boolean(rd.solo);
    const deputy = solo ? nap : (Number.isInteger(rd.deputy) ? rd.deputy : nap);
    const bid = Math.max(13, Math.min(20, Math.round(Number(rd.bid) || 13)));
    const suit = (rd.suit || '♠') as BidSuit;
    const points = Number(rd.points) || 0;
    const allTakeLoss = Boolean(rd.allTakeLoss) || (bid < 20 && points === 20);
    const made = Boolean(rd.made) && !allTakeLoss;
    const mult = Math.max(1, Math.round(Number(rd.mult) || 1));
    const isAllLast = round >= 10;
    if (isAllLast) {
      allLastCount += 1;
    }
    const playoffNumber = isAllLast && allLastCount > 1 ? allLastCount - 1 : 0;

    let scoreChanges: number[];
    if (Array.isArray(rd.scoreChanges) && rd.scoreChanges.length === 5) {
      scoreChanges = rd.scoreChanges.map(v => Number(v) || 0);
    } else {
      const unit = Math.max(0, bid - 12) * mult * (isAllLast ? 2 : 1);
      const sign = made ? 1 : -1;
      scoreChanges = [0, 0, 0, 0, 0];
      if (nap >= 0 && nap <= 4) {
        scoreChanges[nap] = sign * unit * (solo ? 4 : 2);
      }
      if (solo) {
        for (let s = 0; s < 5; s++) {
          if (s !== nap) scoreChanges[s] = -sign * unit;
        }
      } else {
        if (deputy >= 0 && deputy <= 4 && deputy !== nap) {
          scoreChanges[deputy] = sign * unit;
        }
        for (let s = 0; s < 5; s++) {
          if (s !== nap && s !== deputy) scoreChanges[s] = -sign * unit;
        }
      }
    }

    for (let s = 0; s < 5; s++) {
      cumScores[s] += scoreChanges[s];
    }

    const declarationDeltas =
      Array.isArray(rd.declarationDeltas) && rd.declarationDeltas.length === 5
        ? rd.declarationDeltas.map(v => Number(v) || 0)
        : computeHighBidBonusDeltas({ nap, deputy, solo, bid, made, allTakeLoss });

    const blunderDeltas = [0, 0, 0, 0, 0];
    const blunderMessages: string[] = [];

    let peakUpdatedForNap = false;
    let peakLabelForNap: string | null = null;
    if (made && !allTakeLoss && nap >= 0 && nap <= 4) {
      const nextPeakVal = computeNapoleonPeakAxisValue(bid, solo, suit);
      if (nextPeakVal > bestPeakValue[nap]) {
        bestPeakValue[nap] = nextPeakVal;
        peakUpdatedForNap = true;
        peakLabelForNap = formatPeakDeclarationLabel(bid, suit, solo);
      }
    }

    const napName = playerNames[nap] ?? `P${nap + 1}`;
    const deputyName = !solo && deputy >= 0 && deputy <= 4 && deputy !== nap
      ? (playerNames[deputy] ?? `P${deputy + 1}`)
      : null;

    return {
      roundIndex: idx + 1,
      round,
      nap,
      napName,
      deputy,
      deputyName,
      solo,
      bid,
      suit,
      made,
      points,
      allTakeLoss,
      mult,
      isAllLast,
      allLastReplay: Boolean(rd.allLastReplay),
      playoffNumber,
      scoreChanges,
      cumulativeScores: cumScores.slice(),
      declarationDeltas,
      blunderDeltas,
      blunderMessages,
      peakUpdatedForNap,
      peakLabelForNap,
    };
  });
}
