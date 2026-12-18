import { ALL_52_CARD_IDS } from '../game/external-rating.ts';
import type { MatchState, RoundPhase } from '../game/engine.ts';
import type { PastGameRoundRecord, PeakTrophyRecord } from '../types/app.ts';

export const COM_MATCH_SAVE_KEY = 'nap_com_match_v1';
export const COM_MATCH_SAVE_SCHEMA_VERSION = 1;
export const COM_MATCH_SAVE_TTL_MS = 48 * 60 * 60 * 1000;

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface ComMatchSavePayload {
  schemaVersion: 1;
  comMatchId: string;
  revision: number;
  savedAt: number;
  updatedAt: number;
  matchState: MatchState;
  roundHistory: PastGameRoundRecord[];
  roundKeys: string[];
  recordedMatch: boolean;
  learnedRoundKey: string | null;
  postDiscardMyHand: { dealKey: string; hand: string[] } | null;
  matchPeakTrophy: PeakTrophyRecord | null;
  matchEliteTrophies: PeakTrophyRecord[];
  eliteTrophyRoundKeys: string[];
}

export interface ComMatchSaveSummary {
  comMatchId: string;
  revision: number;
  round: number;
  phase: RoundPhase;
  scores: number[];
  savedAt: number;
  updatedAt: number;
  remainingMs: number;
}

export type LoadComMatchSaveResult =
  | { status: 'none' }
  | {
      status: 'valid';
      payload: ComMatchSavePayload;
      summary: ComMatchSaveSummary;
      remainingMs: number;
      sizeBytes: number;
    }
  | {
      status: 'expired';
      comMatchId: string;
      updatedAt: number;
    }
  | {
      status: 'corrupted';
      reason: string;
    };

export type SaveComMatchResult =
  | { ok: true; payload: ComMatchSavePayload; sizeBytes: number }
  | { ok: false; conflict: true; reason: string }
  | { ok: false; conflict: false; reason: string };

const VALID_CARD_IDS = new Set<string>(ALL_52_CARD_IDS);

const VALID_PHASES = new Set<RoundPhase>([
  'prep',
  'green-prompt',
  'all-last-confirm',
  'appeal-offer',
  'appeal-response',
  'auction',
  'discard',
  'call',
  'play',
  'trick-end',
  'round-result',
  'result',
]);

function resolveStorage(customStorage?: StorageLike): StorageLike | null {
  if (customStorage) return customStorage;
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    return null;
  }
  return null;
}

export function utf8ByteLength(text: string): number {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(text).length;
  }
  return text.length * 2;
}

export function createComMatchId(now = Date.now()): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `com-${now.toString(36)}-${rand}`;
}

export function sanitizeRestoredMatchState(state: MatchState): MatchState {
  let nextState = state;
  if (nextState.contract && !nextState.contract.revealedCall && typeof nextState.contract.bidNum === 'number' && nextState.contract.num !== nextState.contract.bidNum) {
    nextState = {
      ...nextState,
      contract: {
        ...nextState.contract,
        num: nextState.contract.bidNum,
      },
    };
  }
  if (!nextState.auction || nextState.auction.bidLockUntil === undefined) {
    return nextState;
  }
  const { bidLockUntil: _dropped, ...cleanAuction } = nextState.auction;
  return {
    ...nextState,
    auction: cleanAuction,
  };
}

function isValidCardObject(card: unknown): card is { id: string } {
  if (!card || typeof card !== 'object') return false;
  const id = (card as { id?: unknown }).id;
  return typeof id === 'string' && VALID_CARD_IDS.has(id);
}

export function validateComMatchSave(
  raw: unknown,
): { ok: true; data: ComMatchSavePayload } | { ok: false; reason: string } {
  if (!raw || typeof raw !== 'object') {
    return { ok: false, reason: '保存データがオブジェクトではありません' };
  }
  const obj = raw as Record<string, unknown>;
  if (obj.schemaVersion !== COM_MATCH_SAVE_SCHEMA_VERSION) {
    return { ok: false, reason: 'サポート対象外の保存形式です' };
  }
  if (typeof obj.comMatchId !== 'string' || !obj.comMatchId.trim()) {
    return { ok: false, reason: '対局IDが不正です' };
  }
  if (
    typeof obj.revision !== 'number' ||
    !Number.isInteger(obj.revision) ||
    obj.revision < 1
  ) {
    return { ok: false, reason: 'リビジョン番号が不正です' };
  }
  if (
    typeof obj.savedAt !== 'number' ||
    !Number.isFinite(obj.savedAt) ||
    obj.savedAt <= 0 ||
    typeof obj.updatedAt !== 'number' ||
    !Number.isFinite(obj.updatedAt) ||
    obj.updatedAt < obj.savedAt
  ) {
    return { ok: false, reason: '保存時刻が不正です' };
  }

  const ms = obj.matchState as MatchState | undefined;
  if (!ms || typeof ms !== 'object') {
    return { ok: false, reason: '対局状態が存在しません' };
  }
  if (!VALID_PHASES.has(ms.phase)) {
    return { ok: false, reason: `未知のフェーズです: ${String((ms as { phase?: unknown }).phase)}` };
  }
  if (!Array.isArray(ms.players) || ms.players.length !== 5) {
    return { ok: false, reason: 'プレイヤー人数が5人ではありません' };
  }
  if (
    !Array.isArray(ms.matchScores) ||
    ms.matchScores.length !== 5 ||
    ms.matchScores.some(s => typeof s !== 'number' || !Number.isFinite(s))
  ) {
    return { ok: false, reason: '対局スコア配列が不正です' };
  }
  if (!Array.isArray(ms.voids) || ms.voids.length !== 5) {
    return { ok: false, reason: 'ボイド情報配列が不正です' };
  }
  if (
    typeof ms.round !== 'number' ||
    !Number.isInteger(ms.round) ||
    ms.round < 1 ||
    ms.round > 25
  ) {
    return { ok: false, reason: '局数が不正です' };
  }
  if (typeof ms.mult !== 'number' || !Number.isFinite(ms.mult) || ms.mult < 1) {
    return { ok: false, reason: '倍率情報が不正です' };
  }
  if (typeof ms.dealSeq !== 'number' || !Number.isInteger(ms.dealSeq) || ms.dealSeq < 0) {
    return { ok: false, reason: 'ディール番号が不正です' };
  }

  // Validate cards & detect duplicates across active disjoint card zones
  const disjointZones: Array<{ label: string; cards: unknown }> = [
    ...ms.players.map((p, idx) => ({ label: `player[${idx}].hand`, cards: p?.hand })),
    { label: 'kitty', cards: ms.kitty },
    { label: 'discardedKitty', cards: ms.discardedKitty },
    { label: 'playedCards', cards: ms.playedCards },
  ];

  const seenDisjoint = new Set<string>();
  for (const zone of disjointZones) {
    if (!Array.isArray(zone.cards)) {
      return { ok: false, reason: `${zone.label} が配列ではありません` };
    }
    for (const c of zone.cards) {
      if (!isValidCardObject(c)) {
        return { ok: false, reason: `${zone.label} に不正なカードが含まれています` };
      }
      if (seenDisjoint.has(c.id)) {
        return { ok: false, reason: `重複カード (${c.id}) が検出されました` };
      }
      seenDisjoint.add(c.id);
    }
  }

  if (!Array.isArray(ms.openKitty)) {
    return { ok: false, reason: 'openKitty が配列ではありません' };
  }
  const seenOpenKitty = new Set<string>();
  for (const c of ms.openKitty) {
    if (!isValidCardObject(c) || seenOpenKitty.has(c.id)) {
      return { ok: false, reason: 'openKitty に不正または重複カードがあります' };
    }
    seenOpenKitty.add(c.id);
  }

  if (!Array.isArray(ms.trick)) {
    return { ok: false, reason: 'trick が配列ではありません' };
  }
  const seenTrick = new Set<string>();
  for (const entry of ms.trick) {
    const card = (entry as { card?: unknown })?.card;
    if (!isValidCardObject(card) || seenTrick.has(card.id)) {
      return { ok: false, reason: 'trick に不正または重複カードがあります' };
    }
    seenTrick.add(card.id);
  }

  if (!Array.isArray(obj.roundHistory) || !Array.isArray(obj.roundKeys)) {
    return { ok: false, reason: '局履歴配列が不正です' };
  }

  const normalized: ComMatchSavePayload = {
    schemaVersion: 1,
    comMatchId: obj.comMatchId,
    revision: obj.revision,
    savedAt: obj.savedAt,
    updatedAt: obj.updatedAt,
    matchState: ms,
    roundHistory: obj.roundHistory as PastGameRoundRecord[],
    roundKeys: (obj.roundKeys as unknown[]).filter((x): x is string => typeof x === 'string'),
    recordedMatch: Boolean(obj.recordedMatch),
    learnedRoundKey: typeof obj.learnedRoundKey === 'string' ? obj.learnedRoundKey : null,
    postDiscardMyHand:
      obj.postDiscardMyHand &&
      typeof obj.postDiscardMyHand === 'object' &&
      typeof (obj.postDiscardMyHand as { dealKey?: unknown }).dealKey === 'string' &&
      Array.isArray((obj.postDiscardMyHand as { hand?: unknown }).hand)
        ? (obj.postDiscardMyHand as { dealKey: string; hand: string[] })
        : null,
    matchPeakTrophy:
      obj.matchPeakTrophy && typeof obj.matchPeakTrophy === 'object'
        ? (obj.matchPeakTrophy as PeakTrophyRecord)
        : null,
    matchEliteTrophies: Array.isArray(obj.matchEliteTrophies)
      ? (obj.matchEliteTrophies as PeakTrophyRecord[])
      : [],
    eliteTrophyRoundKeys: Array.isArray(obj.eliteTrophyRoundKeys)
      ? (obj.eliteTrophyRoundKeys as unknown[]).filter((x): x is string => typeof x === 'string')
      : [],
  };

  return { ok: true, data: normalized };
}

export function buildComMatchSaveSummary(
  payload: ComMatchSavePayload,
  now = Date.now(),
): ComMatchSaveSummary {
  const remainingMs = Math.max(0, COM_MATCH_SAVE_TTL_MS - Math.max(0, now - payload.updatedAt));
  return {
    comMatchId: payload.comMatchId,
    revision: payload.revision,
    round: payload.matchState.round,
    phase: payload.matchState.phase,
    scores: payload.matchState.matchScores.slice(),
    savedAt: payload.savedAt,
    updatedAt: payload.updatedAt,
    remainingMs,
  };
}

export function loadComMatchSave(options?: {
  now?: number;
  storage?: StorageLike;
}): LoadComMatchSaveResult {
  const storage = resolveStorage(options?.storage);
  if (!storage) return { status: 'none' };

  let rawText: string | null = null;
  try {
    rawText = storage.getItem(COM_MATCH_SAVE_KEY);
  } catch {
    return { status: 'none' };
  }
  if (!rawText) return { status: 'none' };

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    try {
      storage.removeItem(COM_MATCH_SAVE_KEY);
    } catch {}
    return { status: 'corrupted', reason: 'JSONパースに失敗しました' };
  }

  const check = validateComMatchSave(parsed);
  if (!check.ok) {
    try {
      storage.removeItem(COM_MATCH_SAVE_KEY);
    } catch {}
    return { status: 'corrupted', reason: check.reason };
  }

  const now = options?.now ?? Date.now();
  const elapsed = now - check.data.updatedAt;
  if (elapsed >= COM_MATCH_SAVE_TTL_MS) {
    try {
      storage.removeItem(COM_MATCH_SAVE_KEY);
    } catch {}
    return {
      status: 'expired',
      comMatchId: check.data.comMatchId,
      updatedAt: check.data.updatedAt,
    };
  }

  const remainingMs = Math.max(0, COM_MATCH_SAVE_TTL_MS - Math.max(0, elapsed));
  return {
    status: 'valid',
    payload: check.data,
    summary: buildComMatchSaveSummary(check.data, now),
    remainingMs,
    sizeBytes: utf8ByteLength(rawText),
  };
}

export function saveComMatchSave(
  payload: ComMatchSavePayload,
  expectedPrevRevision: number | null,
  options?: { now?: number; storage?: StorageLike },
): SaveComMatchResult {
  const storage = resolveStorage(options?.storage);
  if (!storage) {
    return { ok: false, conflict: false, reason: 'ストレージが利用できません' };
  }

  const now = options?.now ?? Date.now();
  const existing = loadComMatchSave({ now, storage });
  if (existing.status === 'valid') {
    const cur = existing.payload;
    if (cur.comMatchId !== payload.comMatchId) {
      return {
        ok: false,
        conflict: true,
        reason: '別のタブまたはウィンドウで別のCOM戦が保存されています',
      };
    }
    if (expectedPrevRevision === null || cur.revision > expectedPrevRevision) {
      return {
        ok: false,
        conflict: true,
        reason: '別のタブでCOM戦がより新しい状態に更新されました',
      };
    }
  }

  const json = JSON.stringify(payload);
  try {
    storage.setItem(COM_MATCH_SAVE_KEY, json);
    return { ok: true, payload, sizeBytes: utf8ByteLength(json) };
  } catch (err) {
    console.warn('Failed to persist COM match state:', err);
    return {
      ok: false,
      conflict: false,
      reason: err instanceof Error ? err.message : '保存容量の制限に達しました',
    };
  }
}

export function clearComMatchSave(
  expectedComMatchId?: string,
  options?: { storage?: StorageLike },
): void {
  const storage = resolveStorage(options?.storage);
  if (!storage) return;
  try {
    if (expectedComMatchId) {
      const raw = storage.getItem(COM_MATCH_SAVE_KEY);
      if (!raw) return;
      try {
        const parsed = JSON.parse(raw) as { comMatchId?: unknown };
        if (typeof parsed?.comMatchId === 'string' && parsed.comMatchId !== expectedComMatchId) {
          return;
        }
      } catch {
        // Corrupted data is safe to clean up
      }
    }
    storage.removeItem(COM_MATCH_SAVE_KEY);
  } catch {}
}

export function formatRemainingSaveTime(remainingMs: number): string {
  const clamped = Math.max(0, Math.floor(remainingMs));
  const totalMinutes = Math.ceil(clamped / 60000);
  const hours = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  if (hours >= 1) {
    return mins > 0 ? `残り ${hours}時間${mins}分` : `残り ${hours}時間`;
  }
  return `残り ${Math.max(1, totalMinutes)}分`;
}
