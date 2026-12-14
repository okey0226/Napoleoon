import type { PastGameRecord, PastGameRoundRecord, PeakTrophyRecord, UserProfile } from '../types/app.ts';
import { normalizeEliteTrophies, normalizePeakTrophy } from '../game/constants.ts';

export const MIN_RATING = 100;
export const MAX_RATING = 5000;
export const MAX_RATING_STEP = 120;
export const MAX_PAST_GAMES = 2000;
export const MAX_DETAILED_PAST_GAMES = 3;
export const COM_RATING_SEASON = 2;

export function sanitizeDisplayName(raw: string | null | undefined, fallback = 'プレイヤー'): string {
  const cleaned = String(raw || '').trim().replace(/\s+/g, ' ').slice(0, 24);
  return cleaned.length >= 1 ? cleaned : fallback.slice(0, 24);
}

export function sanitizeDorm(raw: string | null | undefined): string {
  return String(raw || '').trim().slice(0, 24);
}

export function sanitizeDocId(raw: string | null | undefined): string {
  const cleaned = String(raw || '')
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 64);
  return cleaned || `game_${Date.now()}`;
}

export function clampRating(value: number): number {
  if (!Number.isFinite(value)) return 1000;
  return Math.max(MIN_RATING, Math.min(MAX_RATING, Math.round(value * 10) / 10));
}

export function clampRatingDelta(delta: number): number {
  if (!Number.isFinite(delta)) return 0;
  return Math.max(-MAX_RATING_STEP, Math.min(MAX_RATING_STEP, Math.round(delta * 10) / 10));
}

export function computeNextProfileStats(
  current: UserProfile,
  outcome: { mode: 'com' | 'ranked' | 'friend'; placement: number; delta: number },
): UserProfile {
  const safeDelta = clampRatingDelta(outcome.delta);
  const isWin = outcome.placement === 1;

  if (outcome.mode === 'ranked') {
    const nextGames = Math.min(100000, current.games + 1);
    const nextWins = Math.min(nextGames, current.wins + (isWin ? 1 : 0));
    return {
      ...current,
      games: nextGames,
      wins: nextWins,
      rating: clampRating(current.rating + safeDelta),
    };
  }

  if (outcome.mode === 'com') {
    const nextComGames = Math.min(100000, current.comGames + 1);
    const nextComWins = Math.min(nextComGames, current.comWins + (isWin ? 1 : 0));
    return {
      ...current,
      comGames: nextComGames,
      comWins: nextComWins,
      comRating: clampRating(current.comRating + safeDelta),
      ...(current.comRatingSeason !== undefined ? { comRatingSeason: current.comRatingSeason } : {}),
    };
  }

  return current;
}

export interface GuestComStats {
  comRating: number;
  comGames: number;
  comWins: number;
}

export const DEFAULT_GUEST_COM_STATS: GuestComStats = {
  comRating: 1000,
  comGames: 0,
  comWins: 0,
};

export function applyGuestComOutcome(
  current: GuestComStats,
  outcome: { placement: number; delta: number },
): GuestComStats {
  const safeDelta = clampRatingDelta(outcome.delta);
  const nextGames = Math.min(100000, Math.max(0, Math.trunc(current.comGames || 0)) + 1);
  const nextWins = Math.min(nextGames, Math.max(0, Math.trunc(current.comWins || 0)) + (outcome.placement === 1 ? 1 : 0));
  return {
    comRating: clampRating((current.comRating ?? 1000) + safeDelta),
    comGames: nextGames,
    comWins: nextWins,
  };
}

function stripUndefinedRound(r: PastGameRoundRecord): Record<string, unknown> {
  const out: Record<string, unknown> = {
    round: Number(r.round) || 1,
    nap: Number(r.nap) || 0,
    deputy: Number(r.deputy) || 0,
    num: Number(r.num) || 13,
    suit: String(r.suit || '♠'),
    solo: Boolean(r.solo),
    made: Boolean(r.made),
    points: Number(r.points) || 0,
  };
  if (r.myRole !== undefined) out.myRole = r.myRole;
  if (r.myWon !== undefined) out.myWon = Boolean(r.myWon);
  if (r.myPoints !== undefined) out.myPoints = Number(r.myPoints) || 0;
  if (r.myTricksWon !== undefined) out.myTricksWon = Number(r.myTricksWon) || 0;
  if (r.totalTricks !== undefined) out.totalTricks = Number(r.totalTricks) || 0;
  if (r.myTricksByWinSuit !== undefined) out.myTricksByWinSuit = { ...r.myTricksByWinSuit };
  if (r.myTricksByLeadSuit !== undefined) out.myTricksByLeadSuit = { ...r.myTricksByLeadSuit };
  return out;
}

export function sanitizePastGameForFirestore(uid: string, rec: PastGameRecord) {
  const safeId = sanitizeDocId(rec.id);
  const scores = Array.from({ length: 5 }, (_, i) => {
    const n = Number(rec.scores?.[i]);
    return Number.isFinite(n) ? n : 0;
  });
  const playerNames = Array.from({ length: 5 }, (_, i) => {
    const name = String(rec.playerNames?.[i] || `Seat ${i + 1}`).trim().slice(0, 32);
    return name.length >= 1 ? name : `Seat ${i + 1}`;
  });
  const mode = rec.mode === 'ranked' || rec.mode === 'friend' ? rec.mode : 'com';
  const mySeat = Math.max(0, Math.min(4, Math.trunc(Number(rec.mySeat) || 0)));
  const myPlacement = Math.max(1, Math.min(5, Math.trunc(Number(rec.myPlacement) || 1)));
  const ratingDelta = Math.max(-500, Math.min(500, Math.round((Number(rec.ratingDelta) || 0) * 10) / 10));
  const endedAt = Number.isFinite(rec.endedAt) && rec.endedAt > 0 ? Math.trunc(rec.endedAt) : Date.now();
  const rounds = Array.isArray(rec.rounds) ? rec.rounds.slice(0, 25).map(stripUndefinedRound) : [];

  const payload: {
    id: string;
    uid: string;
    endedAt: number;
    mode: 'com' | 'ranked' | 'friend';
    scores: number[];
    playerNames: string[];
    mySeat: number;
    myPlacement: number;
    ratingDelta: number;
    rounds: Record<string, unknown>[];
    peakDeclaration?: number;
    peakDelta?: number;
    ratingFormulaVersion?: number;
    peakTrophy?: Record<string, unknown>;
    eliteTrophies?: Record<string, unknown>[];
  } = {
    id: safeId,
    uid,
    endedAt,
    mode,
    scores,
    playerNames,
    mySeat,
    myPlacement,
    ratingDelta,
    rounds,
  };

  const serializeTrophy = (t: PeakTrophyRecord): Record<string, unknown> => ({
    axisValue: t.axisValue,
    label: t.label,
    declaration: t.declaration,
    suit: t.suit,
    solo: t.solo,
    callCardId: t.callCardId,
    hand: t.hand,
    points: t.points,
    round: t.round,
    achievedAt: t.achievedAt,
    ...(t.mode ? { mode: t.mode } : {}),
  });

  if (typeof rec.peakDeclaration === 'number' && Number.isFinite(rec.peakDeclaration)) {
    const val = Math.round(rec.peakDeclaration * 10) / 10;
    if (val >= 0 && val <= 30) payload.peakDeclaration = val;
  }
  if (typeof rec.peakDelta === 'number' && Number.isFinite(rec.peakDelta)) {
    const val = Math.round(rec.peakDelta * 10) / 10;
    if (val >= -50 && val <= 50) payload.peakDelta = val;
  }
  if (
    typeof rec.ratingFormulaVersion === 'number' &&
    Number.isInteger(rec.ratingFormulaVersion) &&
    rec.ratingFormulaVersion >= 1 &&
    rec.ratingFormulaVersion <= 10
  ) {
    payload.ratingFormulaVersion = rec.ratingFormulaVersion;
  }
  const normalizedTrophy = normalizePeakTrophy(rec.peakTrophy, mode);
  if (normalizedTrophy) {
    payload.peakTrophy = serializeTrophy(normalizedTrophy);
  }
  const normalizedElites = normalizeEliteTrophies(rec.eliteTrophies, mode);
  if (normalizedElites.length > 0) {
    payload.eliteTrophies = normalizedElites.map(serializeTrophy);
  }

  return payload;
}

export function compactPastGameRecord(
  rec: PastGameRecord,
  keepFullDetails: boolean,
): PastGameRecord {
  if (keepFullDetails || !Array.isArray(rec.rounds) || rec.rounds.length === 0) {
    return rec;
  }
  const compactRounds: PastGameRoundRecord[] = rec.rounds.map(r => {
    const out: PastGameRoundRecord = {
      round: r.round,
      nap: r.nap,
      deputy: r.deputy,
      num: r.num,
      suit: r.suit,
      solo: r.solo,
      made: r.made,
      points: r.points,
    };
    if (r.myRole !== undefined) out.myRole = r.myRole;
    if (r.myWon !== undefined) out.myWon = r.myWon;
    return out;
  });
  return {
    ...rec,
    rounds: compactRounds,
  };
}

export function stripOldPastGameRounds(
  games: PastGameRecord[],
  detailedLimit = MAX_DETAILED_PAST_GAMES,
): PastGameRecord[] {
  return games.map((rec, idx) =>
    idx < detailedLimit || rec.rounds.length === 0 ? rec : { ...rec, rounds: [] },
  );
}

export function mergePastGames(
  cloud: PastGameRecord[],
  local: PastGameRecord[],
  maxCount = MAX_PAST_GAMES,
  detailedLimit = MAX_DETAILED_PAST_GAMES,
): PastGameRecord[] {
  const byId = new Map<string, PastGameRecord>();
  for (const item of local) {
    if (item?.id) byId.set(item.id, item);
  }
  for (const item of cloud) {
    if (item?.id) byId.set(item.id, item);
  }
  return Array.from(byId.values())
    .sort((a, b) => (b.endedAt || 0) - (a.endedAt || 0))
    .slice(0, maxCount)
    .map((rec, idx) => compactPastGameRecord(rec, idx < detailedLimit));
}

export function normalizeRoomCode(raw: string | null | undefined): string {
  const nfkc = String(raw || '').normalize('NFKC').trim();
  if (!nfkc) return '';
  let out = '';
  for (const ch of nfkc) {
    if (/[a-z]/.test(ch)) {
      out += ch.toUpperCase();
    } else if (/[A-Z0-9\u3040-\u309F\u30A0-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\u30FC]/.test(ch)) {
      out += ch;
    }
    if (out.length >= 16) break;
  }
  return out;
}

export function parseRoomCodeFromSearch(search: string): string | null {
  try {
    const params = new URLSearchParams(search);
    const code = normalizeRoomCode(params.get('room'));
    return code.length >= 1 ? code : null;
  } catch {
    return null;
  }
}

export function parseRoomCodeFromLocation(pathname: string, search: string): string | null {
  const pathMatch = String(pathname || '').match(/^\/r\/([^/?#]+)\/?$/);
  if (pathMatch) {
    let rawSegment = pathMatch[1];
    try {
      rawSegment = decodeURIComponent(rawSegment);
    } catch {}
    const code = normalizeRoomCode(rawSegment);
    if (code.length >= 1) return code;
  }
  return parseRoomCodeFromSearch(search);
}

export function buildRoomInviteUrl(origin: string, code: string): string {
  const safeCode = normalizeRoomCode(code);
  const base = origin.replace(/\/+$/, '');
  return safeCode ? `${base}/r/${encodeURIComponent(safeCode)}` : `${base}/`;
}
