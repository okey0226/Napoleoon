import { normalizeEliteTrophies, normalizePeakTrophy, type BidSuit } from '../game/constants.ts';
import type { PastGameRecord, PastGameRoundRecord, RoleKey } from '../types/app.ts';
import {
  COM_RATING_SEASON,
  DEFAULT_GUEST_COM_STATS,
  MAX_DETAILED_PAST_GAMES,
  MAX_PAST_GAMES,
  mergePastGames,
  stripOldPastGameRounds,
  type GuestComStats,
} from './profileHelpers.ts';

export const PAST_GAMES_KEY = 'nap_past_games_v1';
export const GUEST_COM_STATS_KEY = 'nap_guest_com_stats_v2';
export const LEGACY_GUEST_COM_STATS_KEY = 'nap_guest_com_stats_v1';
export const PENDING_PAST_GAMES_KEY = 'nap_pending_past_games_v1';
export const PENDING_OUTCOMES_KEY = 'nap_pending_outcomes_v1';

const IDB_NAME = 'napoleon_db_v1';
const IDB_STORE = 'kv';
const VALID_SUITS = new Set<BidSuit>(['♠', '♥', '♦', '♣', 'NT']);
const VALID_ROLES = new Set<RoleKey>(['napoleon', 'deputy', 'alliance']);

export interface PendingPastGameRecord {
  id: string;
  uid: string;
  rec: PastGameRecord;
  createdAt: number;
}

export interface PendingOutcomeRecord {
  matchId: string;
  uid: string;
  mode: 'com' | 'ranked';
  placement: number;
  delta: number;
  createdAt: number;
  comRatingSeason?: number;
}

function normalizeSuit(raw: unknown): BidSuit {
  if (typeof raw === 'string' && VALID_SUITS.has(raw as BidSuit)) {
    return raw as BidSuit;
  }
  return '♠';
}

function normalizeRound(raw: unknown, idx: number): PastGameRoundRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const out: PastGameRoundRecord = {
    round: Number.isFinite(Number(r.round)) ? Math.max(1, Math.trunc(Number(r.round))) : idx + 1,
    nap: Number.isFinite(Number(r.nap)) ? Math.max(0, Math.min(4, Math.trunc(Number(r.nap)))) : 0,
    deputy: Number.isFinite(Number(r.deputy)) ? Math.max(0, Math.min(4, Math.trunc(Number(r.deputy)))) : 0,
    num: Number.isFinite(Number(r.num)) ? Math.max(10, Math.min(20, Math.trunc(Number(r.num)))) : 13,
    suit: normalizeSuit(r.suit),
    solo: Boolean(r.solo),
    made: Boolean(r.made),
    points: Number.isFinite(Number(r.points)) ? Math.trunc(Number(r.points)) : 0,
  };
  if (typeof r.myRole === 'string' && VALID_ROLES.has(r.myRole as RoleKey)) {
    out.myRole = r.myRole as RoleKey;
  }
  if (typeof r.myWon === 'boolean') out.myWon = r.myWon;
  if (r.myPoints !== undefined && Number.isFinite(Number(r.myPoints))) out.myPoints = Number(r.myPoints);
  if (r.myTricksWon !== undefined && Number.isFinite(Number(r.myTricksWon))) out.myTricksWon = Number(r.myTricksWon);
  if (r.totalTricks !== undefined && Number.isFinite(Number(r.totalTricks))) out.totalTricks = Number(r.totalTricks);
  if (r.myTricksByWinSuit && typeof r.myTricksByWinSuit === 'object') {
    out.myTricksByWinSuit = r.myTricksByWinSuit as PastGameRoundRecord['myTricksByWinSuit'];
  }
  if (r.myTricksByLeadSuit && typeof r.myTricksByLeadSuit === 'object') {
    out.myTricksByLeadSuit = r.myTricksByLeadSuit as PastGameRoundRecord['myTricksByLeadSuit'];
  }
  return out;
}

export function normalizePastGameRecord(raw: unknown): PastGameRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const g = raw as Record<string, unknown>;
  const id = typeof g.id === 'string' ? g.id.trim().slice(0, 80) : '';
  if (!id) return null;

  const mode = g.mode === 'ranked' || g.mode === 'friend' || g.mode === 'com' ? g.mode : 'com';
  const endedAtNum = Number(g.endedAt);
  const endedAt = Number.isFinite(endedAtNum) && endedAtNum > 0 ? Math.trunc(endedAtNum) : Date.now();
  const rawScores = Array.isArray(g.scores) ? g.scores : null;
  const scores = rawScores
    ? Array.from({ length: 5 }, (_, i) => (Number.isFinite(Number(rawScores[i])) ? Number(rawScores[i]) : 0))
    : [0, 0, 0, 0, 0];
  const rawNames = Array.isArray(g.playerNames) ? g.playerNames : null;
  const playerNames = rawNames
    ? Array.from({ length: 5 }, (_, i) => {
        const s = String(rawNames[i] ?? '').trim().slice(0, 32);
        return s || `Seat ${i + 1}`;
      })
    : ['P1', 'P2', 'P3', 'P4', 'P5'];
  const mySeatRaw = Number(g.mySeat);
  const mySeat = Number.isFinite(mySeatRaw) ? Math.max(0, Math.min(4, Math.trunc(mySeatRaw))) : 0;
  const myPlacementRaw = Number(g.myPlacement);
  const myPlacement = Number.isFinite(myPlacementRaw) ? Math.max(1, Math.min(5, Math.trunc(myPlacementRaw))) : 1;
  const ratingDeltaRaw = Number(g.ratingDelta);
  const ratingDelta = Number.isFinite(ratingDeltaRaw)
    ? Math.max(-500, Math.min(500, Math.round(ratingDeltaRaw * 10) / 10))
    : 0;
  const rounds = Array.isArray(g.rounds)
    ? g.rounds.slice(0, 25).map((r, i) => normalizeRound(r, i)).filter((r): r is PastGameRoundRecord => r !== null)
    : [];

  const rec: PastGameRecord = {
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
  if (typeof g.ownerUid === 'string' && g.ownerUid.trim()) {
    rec.ownerUid = g.ownerUid.trim().slice(0, 128);
  }
  if (g.peakDeclaration !== undefined && Number.isFinite(Number(g.peakDeclaration))) {
    const val = Math.round(Number(g.peakDeclaration) * 10) / 10;
    if (val >= 0 && val <= 30) rec.peakDeclaration = val;
  }
  if (g.peakDelta !== undefined && Number.isFinite(Number(g.peakDelta))) {
    const val = Math.round(Number(g.peakDelta) * 10) / 10;
    if (val >= -50 && val <= 50) rec.peakDelta = val;
  }
  if (g.ratingFormulaVersion !== undefined && Number.isInteger(Number(g.ratingFormulaVersion))) {
    const ver = Number(g.ratingFormulaVersion);
    if (ver >= 1 && ver <= 10) rec.ratingFormulaVersion = ver;
  }
  const normalizedTrophy = normalizePeakTrophy(g.peakTrophy, mode);
  if (normalizedTrophy) {
    rec.peakTrophy = normalizedTrophy;
  }
  const normalizedElites = normalizeEliteTrophies(g.eliteTrophies, mode);
  if (normalizedElites.length > 0) {
    rec.eliteTrophies = normalizedElites;
  }
  return rec;
}

export function normalizePastGamesList(raw: unknown, maxCount = MAX_PAST_GAMES): PastGameRecord[] {
  if (!Array.isArray(raw)) return [];
  const normalized = raw
    .map(normalizePastGameRecord)
    .filter((item): item is PastGameRecord => item !== null);
  return mergePastGames(normalized, [], maxCount);
}

export function parseImportedPastGamesJson(rawJson: string): { games: PastGameRecord[]; error?: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return { games: [], error: 'JSONの形式が正しくありません。' };
  }
  const list = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === 'object' && Array.isArray((parsed as Record<string, unknown>).games)
      ? ((parsed as Record<string, unknown>).games as unknown[])
      : null;
  if (!list) {
    return { games: [], error: '対局履歴の配列データが見つかりませんでした。' };
  }
  const normalized = normalizePastGamesList(list, MAX_PAST_GAMES);
  if (list.length > 0 && normalized.length === 0) {
    return { games: [], error: '有効な対局履歴データが含まれていませんでした。' };
  }
  return { games: normalized };
}

export function enqueuePendingPastGame(
  queue: PendingPastGameRecord[],
  item: PendingPastGameRecord,
  maxItems = MAX_PAST_GAMES,
): PendingPastGameRecord[] {
  const filtered = queue.filter(q => !(q.uid === item.uid && q.id === item.id));
  return [...filtered, item].slice(-maxItems);
}

export function removePendingPastGame(
  queue: PendingPastGameRecord[],
  uid: string,
  id: string,
): PendingPastGameRecord[] {
  return queue.filter(q => !(q.uid === uid && q.id === id));
}

export function enqueuePendingOutcome(
  queue: PendingOutcomeRecord[],
  item: PendingOutcomeRecord,
  maxItems = 200,
): PendingOutcomeRecord[] {
  const filtered = queue.filter(q => !(q.uid === item.uid && q.matchId === item.matchId));
  return [...filtered, item].slice(-maxItems);
}

export function removePendingOutcome(
  queue: PendingOutcomeRecord[],
  uid: string,
  matchId: string,
): PendingOutcomeRecord[] {
  return queue.filter(q => !(q.uid === uid && q.matchId === matchId));
}

export function computeUnuploadedPastGames(
  local: PastGameRecord[],
  cloud: PastGameRecord[],
  uid: string,
): PastGameRecord[] {
  if (!uid) return [];
  const cloudIds = new Set(cloud.map(g => g.id));
  return local.filter(g => {
    if (!g?.id || cloudIds.has(g.id)) return false;
    // Upload records belonging to this user or legacy unowned local records
    return !g.ownerUid || g.ownerUid === uid;
  });
}

export function normalizeGuestComStats(raw: unknown): GuestComStats {
  if (!raw || typeof raw !== 'object') return DEFAULT_GUEST_COM_STATS;
  const parsed = raw as Record<string, unknown>;
  const comRating = Number(parsed.comRating);
  const comGames = Number(parsed.comGames);
  const comWins = Number(parsed.comWins);
  return {
    comRating: Number.isFinite(comRating) ? Math.max(100, Math.min(5000, Math.round(comRating * 10) / 10)) : 1000,
    comGames: Number.isFinite(comGames) ? Math.max(0, Math.trunc(comGames)) : 0,
    comWins: Number.isFinite(comWins) ? Math.max(0, Math.trunc(comWins)) : 0,
  };
}

function openKvDb(): Promise<IDBDatabase | null> {
  return new Promise(resolve => {
    if (typeof indexedDB === 'undefined') {
      resolve(null);
      return;
    }
    try {
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function idbGet<T>(key: string): Promise<T | null> {
  const db = await openKvDb();
  if (!db) return null;
  return new Promise(resolve => {
    try {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get(key);
      req.onsuccess = () => resolve((req.result as T) ?? null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function idbSet(key: string, value: unknown): Promise<void> {
  const db = await openKvDb();
  if (!db) return;
  await new Promise<void>(resolve => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}

function writeLocalStorageJson(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {}
}

function readLocalStorageJson<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export function loadLocalPastGamesSync(): PastGameRecord[] {
  const raw = readLocalStorageJson<unknown>(PAST_GAMES_KEY);
  return normalizePastGamesList(raw, MAX_PAST_GAMES);
}

export async function saveDurablePastGames(games: PastGameRecord[]): Promise<void> {
  const normalized = normalizePastGamesList(games, MAX_PAST_GAMES);
  try {
    localStorage.setItem(PAST_GAMES_KEY, JSON.stringify(normalized));
  } catch {
    // Graceful quota fallback: strip older per-round arrays first so all 2000 macro stats stay in localStorage,
    // while IndexedDB keeps the full normalized list.
    const macroOnly = stripOldPastGameRounds(normalized, MAX_DETAILED_PAST_GAMES);
    let saved = false;
    try {
      localStorage.setItem(PAST_GAMES_KEY, JSON.stringify(macroOnly));
      saved = true;
    } catch {}
    if (!saved) {
      for (const cap of [1000, 500, 200]) {
        try {
          localStorage.setItem(PAST_GAMES_KEY, JSON.stringify(macroOnly.slice(0, cap)));
          break;
        } catch {}
      }
    }
  }
  await idbSet(PAST_GAMES_KEY, normalized);
}

export async function loadDurablePastGames(): Promise<PastGameRecord[]> {
  const local = loadLocalPastGamesSync();
  const idbRaw = await idbGet<unknown>(PAST_GAMES_KEY);
  const idb = normalizePastGamesList(idbRaw, MAX_PAST_GAMES);
  const merged = mergePastGames(idb, local, MAX_PAST_GAMES);
  if (merged.length > 0 && (merged.length !== local.length || merged.length !== idb.length)) {
    await saveDurablePastGames(merged);
  }
  return merged;
}

function removeLocalStorageKey(key: string): void {
  try {
    localStorage.removeItem(key);
  } catch {}
}

export function loadLocalGuestComStatsSync(): GuestComStats {
  removeLocalStorageKey(LEGACY_GUEST_COM_STATS_KEY);
  return normalizeGuestComStats(readLocalStorageJson<unknown>(GUEST_COM_STATS_KEY));
}

export async function saveDurableGuestComStats(stats: GuestComStats): Promise<void> {
  const normalized = normalizeGuestComStats(stats);
  removeLocalStorageKey(LEGACY_GUEST_COM_STATS_KEY);
  writeLocalStorageJson(GUEST_COM_STATS_KEY, normalized);
  await idbSet(GUEST_COM_STATS_KEY, normalized);
}

export async function loadDurableGuestComStats(): Promise<GuestComStats> {
  const local = loadLocalGuestComStatsSync();
  const idbRaw = await idbGet<unknown>(GUEST_COM_STATS_KEY);
  if (!idbRaw) {
    if (local.comGames > 0) await idbSet(GUEST_COM_STATS_KEY, local);
    return local;
  }
  const idb = normalizeGuestComStats(idbRaw);
  const winner = idb.comGames > local.comGames ? idb : local;
  if (winner.comGames !== local.comGames) {
    writeLocalStorageJson(GUEST_COM_STATS_KEY, winner);
  }
  if (winner.comGames !== idb.comGames) {
    await idbSet(GUEST_COM_STATS_KEY, winner);
  }
  return winner;
}

export async function loadDurablePendingPastGames(): Promise<PendingPastGameRecord[]> {
  const ls = readLocalStorageJson<unknown>(PENDING_PAST_GAMES_KEY);
  const idb = await idbGet<unknown>(PENDING_PAST_GAMES_KEY);
  const byKey = new Map<string, PendingPastGameRecord>();
  for (const src of [ls, idb]) {
    if (!Array.isArray(src)) continue;
    for (const raw of src) {
      if (!raw || typeof raw !== 'object') continue;
      const item = raw as Record<string, unknown>;
      const uid = typeof item.uid === 'string' ? item.uid : '';
      const id = typeof item.id === 'string' ? item.id : '';
      const rec = normalizePastGameRecord(item.rec);
      if (!uid || !id || !rec) continue;
      byKey.set(`${uid}:${id}`, {
        id,
        uid,
        rec,
        createdAt: Number(item.createdAt) || Date.now(),
      });
    }
  }
  return Array.from(byKey.values());
}

export async function saveDurablePendingPastGames(queue: PendingPastGameRecord[]): Promise<void> {
  const trimmed = queue.slice(-MAX_PAST_GAMES);
  writeLocalStorageJson(PENDING_PAST_GAMES_KEY, trimmed);
  await idbSet(PENDING_PAST_GAMES_KEY, trimmed);
}

export async function loadDurablePendingOutcomes(): Promise<PendingOutcomeRecord[]> {
  const ls = readLocalStorageJson<unknown>(PENDING_OUTCOMES_KEY);
  const idb = await idbGet<unknown>(PENDING_OUTCOMES_KEY);
  const byKey = new Map<string, PendingOutcomeRecord>();
  let droppedStaleCom = false;
  for (const src of [ls, idb]) {
    if (!Array.isArray(src)) continue;
    for (const raw of src) {
      if (!raw || typeof raw !== 'object') continue;
      const item = raw as Record<string, unknown>;
      const uid = typeof item.uid === 'string' ? item.uid : '';
      const matchId = typeof item.matchId === 'string' ? item.matchId : '';
      const mode = item.mode === 'ranked' ? 'ranked' : item.mode === 'com' ? 'com' : null;
      if (!uid || !matchId || !mode) continue;
      const season = Number(item.comRatingSeason) || 1;
      if (mode === 'com' && season < COM_RATING_SEASON) {
        droppedStaleCom = true;
        continue;
      }
      byKey.set(`${uid}:${matchId}`, {
        uid,
        matchId,
        mode,
        placement: Number(item.placement) || 1,
        delta: Number(item.delta) || 0,
        createdAt: Number(item.createdAt) || Date.now(),
        ...(mode === 'com' ? { comRatingSeason: season } : {}),
      });
    }
  }
  const result = Array.from(byKey.values());
  if (droppedStaleCom) {
    await saveDurablePendingOutcomes(result);
  }
  return result;
}

export async function saveDurablePendingOutcomes(queue: PendingOutcomeRecord[]): Promise<void> {
  const trimmed = queue.slice(-200);
  writeLocalStorageJson(PENDING_OUTCOMES_KEY, trimmed);
  await idbSet(PENDING_OUTCOMES_KEY, trimmed);
}
