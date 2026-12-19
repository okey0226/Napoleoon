// Pure helpers for online/shared table state, room ownership, call validation, and round dedup.

import { SUITS, SV } from './constants.ts';
import type { BidSuit, Suit } from './constants.ts';

export const AUCTION_BID_COOLDOWN_MS = 1000;

function defaultSeatRandomInt(maxExclusive: number): number {
  if (maxExclusive <= 1) return 0;
  const webCrypto = globalThis.crypto;
  if (webCrypto && typeof webCrypto.getRandomValues === 'function') {
    const range = 0x1_0000_0000;
    const limit = range - (range % maxExclusive);
    const buf = new Uint32Array(1);
    let v = 0;
    do {
      webCrypto.getRandomValues(buf);
      v = buf[0];
    } while (v >= limit);
    return v % maxExclusive;
  }
  return Math.floor(Math.random() * maxExclusive);
}

/**
 * Pure Fisher-Yates shuffle returning a new array without mutating the input.
 * `rng(maxExclusive)` should return an integer in [0, maxExclusive - 1].
 */
export function shuffleSeats<T>(
  seats: readonly T[],
  rng?: (maxExclusive: number) => number,
): T[] {
  const out = seats.slice();
  const draw = rng ?? defaultSeatRandomInt;
  for (let i = out.length - 1; i > 0; i--) {
    const maxExclusive = i + 1;
    const raw = draw(maxExclusive);
    const j = Number.isFinite(raw) ? Math.max(0, Math.min(i, Math.floor(raw))) : i;
    if (j !== i) {
      const tmp = out[i];
      out[i] = out[j];
      out[j] = tmp;
    }
  }
  return out;
}

export type AuctionBidKind = 'overtake' | 'signal' | 'invalid';

/**
 * Classifies an auction declaration:
 * - 'overtake': strictly raises the current standing bid (becomes the new effective high bid).
 * - 'signal': while the highest bid number is <= 13 (specifically high.num === 13), allows a 13-level
 *   declaration even when its suit does not beat high.suit, purely to appeal held suits without changing high.
 * - 'invalid': out of range, below minBid, or high.num >= 14 without overtaking.
 */
export function classifyAuctionBid(
  auction: {
    minBid?: number;
    high: { num: number; suit: BidSuit | string; player: number };
  } | null | undefined,
  seat: number,
  num: number,
  suit: BidSuit,
  lastSeatBid?: { num: number; suit: BidSuit | string } | null,
): AuctionBidKind {
  if (!auction) return 'invalid';
  const minBid = auction.minBid || 13;
  if (!Number.isInteger(num) || num < minBid || num > 20) return 'invalid';
  if (!SUITS.includes(suit as Suit) && suit !== 'NT') return 'invalid';
  const h = auction.high;
  const highSuitVal = SV[h.suit] || 0;
  const nextSuitVal = SV[suit] || 0;
  if (h.num < 13 || num > h.num || (num === h.num && nextSuitVal > highSuitVal)) {
    return 'overtake';
  }
  if (h.num === 13 && num === 13 && !(h.player === seat && h.suit === suit)) {
    if (lastSeatBid && lastSeatBid.num === num && lastSeatBid.suit === suit) {
      return 'invalid';
    }
    return 'signal';
  }
  return 'invalid';
}

export function isAuctionBidLocked(
  auction: { bidLockUntil?: number; lastBidSeat?: number } | null | undefined,
  seat: number,
  now: number,
): boolean {
  if (!auction || typeof auction.bidLockUntil !== 'number' || auction.bidLockUntil <= 0) return false;
  if (auction.lastBidSeat === seat) return false;
  return now < auction.bidLockUntil;
}

export function shouldBotTakeoverOnDisconnect(mode: string | null | undefined): boolean {
  return mode === 'ranked';
}

export function shouldAutoConfirmDisconnectedSeat(mode: string | null | undefined): boolean {
  return mode === 'ranked';
}

export interface FriendRoomLike<P extends { id: string } = { id: string }> {
  code: string;
  host: string;
  players: P[];
}

export interface FriendRoomRemovalResult<T extends FriendRoomLike> {
  code: string;
  room: T | null;
  deleted: boolean;
  deletedChatGroupId?: string | null;
}

export function extractActionCardId(cardArg: unknown): string | null {
  if (typeof cardArg === 'string' && cardArg.trim()) return cardArg;
  if (cardArg && typeof cardArg === 'object' && 'id' in cardArg) {
    const id = (cardArg as { id?: unknown }).id;
    if (typeof id === 'string' && id.trim()) return id;
  }
  return null;
}

export function buildRoundRecordKey(round: number, dealSeq: number): string {
  return `${round}:${dealSeq}`;
}

export function resolveOnlineAllLastForcedSeat(params: {
  requiredBidSeat: number | null | undefined;
  bottomSeat: number;
}): number {
  const req = params.requiredBidSeat;
  return typeof req === 'number' && req >= 0 && req < 5 ? req : params.bottomSeat;
}

export function buildOnlineAllLastForcedNotice(params: {
  requiredBidSeat: number | null | undefined;
  forcedSeatName: string;
  customNotice?: string;
}): string {
  if (params.customNotice && !params.customNotice.includes('流局')) {
    return params.customNotice;
  }
  if (typeof params.requiredBidSeat === 'number' && params.requiredBidSeat >= 0) {
    return `${params.forcedSeatName}が宣言必須のため最低枚数で立ちました。`;
  }
  return 'オールラストは立ち必須。最下位が立ちます。';
}

export function validateOnlineDeputyCall(params: {
  cardId: string;
  discardedKittyIds: readonly string[];
  ownHandIds: readonly string[];
  soloForced: boolean;
}): { ok: true; solo: boolean } | { ok: false; reason: 'discarded-kitty' | 'solo-forced'; message: string } {
  if (params.discardedKittyIds.includes(params.cardId)) {
    return {
      ok: false,
      reason: 'discarded-kitty',
      message: '捨て札にしたカードは副官に指名できません。',
    };
  }
  const isOwn = params.ownHandIds.includes(params.cardId);
  if (params.soloForced && !isOwn) {
    return {
      ok: false,
      reason: 'solo-forced',
      message: 'オーラス強制ひとり立ちのため、自分の手札から指名してください。',
    };
  }
  return { ok: true, solo: isOwn };
}

export const FRIEND_ROOM_DISCONNECT_GRACE_MS = 5 * 60 * 1000;

export interface FriendRoomPlayerLike {
  id: string;
  authUserId?: string | null;
  clientId?: string | null;
  username?: string;
  rating?: number;
  disconnectedAt?: number | null;
}

export interface FriendRoomGraceLike<P extends FriendRoomPlayerLike = FriendRoomPlayerLike> extends FriendRoomLike<P> {
  host: string;
  players: P[];
  updatedAt?: number;
  chatGroupId?: string | null;
}

export function removeConnFromRooms<T extends FriendRoomLike>(
  rooms: Map<string, T>,
  connId: string,
): FriendRoomRemovalResult<T>[] {
  const affected: FriendRoomRemovalResult<T>[] = [];
  for (const [code, room] of rooms.entries()) {
    const hadConn = room.players.some(p => p.id === connId);
    if (!hadConn) continue;
    room.players = room.players.filter(p => p.id !== connId);
    if (room.players.length === 0) {
      rooms.delete(code);
      affected.push({
        code,
        room: null,
        deleted: true,
        deletedChatGroupId: (room as FriendRoomGraceLike).chatGroupId ?? null,
      });
      continue;
    }
    if (room.host === connId || !room.players.some(p => p.id === room.host)) {
      const firstConnected = room.players.find(p => !(p as FriendRoomPlayerLike).disconnectedAt);
      room.host = (firstConnected || room.players[0]).id;
    }
    affected.push({ code, room, deleted: false });
  }
  return affected;
}

export function markConnDisconnectedInFriendRooms<T extends FriendRoomGraceLike>(
  rooms: Map<string, T>,
  connId: string,
  now: number = Date.now(),
): FriendRoomRemovalResult<T>[] {
  const affected: FriendRoomRemovalResult<T>[] = [];
  for (const [code, room] of rooms.entries()) {
    const player = room.players.find(p => p.id === connId);
    if (!player) continue;
    player.disconnectedAt = now;
    if (room.host === connId) {
      const firstConnected = room.players.find(p => p.id !== connId && !p.disconnectedAt);
      if (firstConnected) {
        room.host = firstConnected.id;
      }
    }
    room.updatedAt = now;
    affected.push({ code, room, deleted: false });
  }
  return affected;
}

export function reattachFriendRoomMember<T extends FriendRoomGraceLike>(
  rooms: Map<string, T>,
  params: {
    newConnId: string;
    uid?: string | null;
    clientId?: string | null;
    username?: string;
    rating?: number;
    code?: string | null;
  },
  now: number = Date.now(),
): { code: string; room: T; host: boolean } | null {
  const uid = typeof params.uid === 'string' && params.uid ? params.uid : null;
  const clientId = typeof params.clientId === 'string' && params.clientId ? params.clientId : null;
  const targetCode = typeof params.code === 'string' && params.code ? params.code : null;
  if (!uid && !clientId) return null;

  const entries: Array<[string, T]> = targetCode
    ? (rooms.has(targetCode) ? [[targetCode, rooms.get(targetCode)!]] : [])
    : Array.from(rooms.entries());

  for (const [code, room] of entries) {
    const member = room.players.find(
      p =>
        (uid && p.authUserId && p.authUserId === uid) ||
        (clientId && p.clientId && p.clientId === clientId),
    );
    if (!member) continue;
    const oldConnId = member.id;
    member.id = params.newConnId;
    member.disconnectedAt = null;
    if (params.username) member.username = params.username;
    if (typeof params.rating === 'number' && Number.isFinite(params.rating)) {
      member.rating = params.rating;
    }
    if (uid) member.authUserId = uid;
    if (clientId) member.clientId = clientId;
    if (room.host === oldConnId) {
      room.host = params.newConnId;
    } else {
      const hostPlayer = room.players.find(p => p.id === room.host);
      if (!hostPlayer || hostPlayer.disconnectedAt) {
        const firstConnected = room.players.find(p => !p.disconnectedAt);
        if (firstConnected) room.host = firstConnected.id;
      }
    }
    room.updatedAt = now;
    return { code, room, host: room.host === params.newConnId };
  }
  return null;
}

export function pruneExpiredFriendRooms<T extends FriendRoomGraceLike>(
  rooms: Map<string, T>,
  now: number = Date.now(),
  graceMs: number = FRIEND_ROOM_DISCONNECT_GRACE_MS,
): FriendRoomRemovalResult<T>[] {
  const affected: FriendRoomRemovalResult<T>[] = [];
  for (const [code, room] of rooms.entries()) {
    const beforeLen = room.players.length;
    const hasExpired = room.players.some(p => typeof p.disconnectedAt === 'number' && p.disconnectedAt > 0 && now - p.disconnectedAt >= graceMs);
    if (!hasExpired) continue;
    room.players = room.players.filter(
      p => !(typeof p.disconnectedAt === 'number' && p.disconnectedAt > 0 && now - p.disconnectedAt >= graceMs),
    );
    if (room.players.length === 0) {
      rooms.delete(code);
      affected.push({
        code,
        room: null,
        deleted: true,
        deletedChatGroupId: room.chatGroupId ?? null,
      });
      continue;
    }
    if (!room.players.some(p => p.id === room.host)) {
      const firstConnected = room.players.find(p => !p.disconnectedAt);
      room.host = (firstConnected || room.players[0]).id;
    }
    if (room.players.length !== beforeLen) {
      affected.push({ code, room, deleted: false });
    }
  }
  return affected;
}

export type FriendJoinIntent = 'create' | 'join';

export interface FriendLobbyMemberView {
  name: string;
  connected: boolean;
  host: boolean;
}

export interface FriendLobbyPayload {
  type: 'friend-lobby';
  code: string;
  count: number;
  connectedCount: number;
  host: boolean;
  members: FriendLobbyMemberView[];
}

export function buildFriendLobbyPayload<T extends FriendRoomGraceLike>(
  room: T,
  recipientConnId: string,
): FriendLobbyPayload {
  return {
    type: 'friend-lobby',
    code: room.code,
    count: room.players.length,
    connectedCount: room.players.filter(p => !p.disconnectedAt).length,
    host: recipientConnId === room.host,
    members: room.players.map(p => ({
      name: p.username || 'ゲスト',
      connected: !p.disconnectedAt,
      host: p.id === room.host,
    })),
  };
}

export function shouldAutoStartFriendRoom<T extends FriendRoomGraceLike>(room: T): boolean {
  return room.players.length >= 5 && room.players.every(p => !p.disconnectedAt);
}

export type JoinFriendRoomResult<T extends FriendRoomGraceLike> =
  | {
      ok: true;
      code: string;
      room: T;
      created: boolean;
      reattached: boolean;
      affectedOtherRooms: FriendRoomRemovalResult<T>[];
    }
  | {
      ok: false;
      reason: 'missing-code' | 'not-found' | 'already-exists' | 'full' | 'full-with-disconnected';
      message: string;
    };

export function joinOrCreateFriendRoom<T extends FriendRoomGraceLike>(
  rooms: Map<string, T>,
  params: {
    intent: FriendJoinIntent;
    code?: string | null;
    connId: string;
    uid?: string | null;
    clientId?: string | null;
    username?: string;
    rating?: number;
  },
  generateCode: () => string,
  now: number = Date.now(),
): JoinFriendRoomResult<T> {
  const uid = typeof params.uid === 'string' && params.uid ? params.uid : null;
  const clientId = typeof params.clientId === 'string' && params.clientId ? params.clientId : null;
  const rawCode = typeof params.code === 'string' ? params.code.trim() : '';

  const findCallerInRoom = (room: T): T['players'][number] | undefined =>
    room.players.find(
      p =>
        p.id === params.connId ||
        (uid && p.authUserId && p.authUserId === uid) ||
        (clientId && p.clientId && p.clientId === clientId),
    );

  let targetCode = rawCode;
  if (params.intent === 'join') {
    if (!targetCode) {
      return {
        ok: false,
        reason: 'missing-code',
        message: '参加する部屋の合言葉を入力してください。',
      };
    }
    const existing = rooms.get(targetCode);
    if (!existing) {
      return {
        ok: false,
        reason: 'not-found',
        message: `合言葉「${targetCode}」の部屋が見つかりません。合言葉をご確認いただくか「作成」から新しく部屋を作ってください。`,
      };
    }
    const existingMember = findCallerInRoom(existing);
    if (!existingMember && existing.players.length >= 5) {
      const hasDisconnected = existing.players.some(p => Boolean(p.disconnectedAt));
      return {
        ok: false,
        reason: hasDisconnected ? 'full-with-disconnected' : 'full',
        message: hasDisconnected
          ? `部屋「${targetCode}」は満員（5/5人・接続切れ復帰待ちを含む）のため入室できません。`
          : `部屋「${targetCode}」はすでに満員（5/5人）です。`,
      };
    }
  } else {
    // intent === 'create'
    if (!targetCode) {
      let generated = generateCode();
      let guard = 0;
      while (rooms.has(generated) && guard < 16) {
        generated = generateCode();
        guard++;
      }
      targetCode = generated;
    } else {
      const existing = rooms.get(targetCode);
      if (existing) {
        const existingMember = findCallerInRoom(existing);
        if (!existingMember) {
          return {
            ok: false,
            reason: 'already-exists',
            message: `合言葉「${targetCode}」の部屋はすでに存在します。入室する場合は「参加」を押してください。`,
          };
        }
      }
    }
  }

  // Validation passed — now safely detach caller from any OTHER friend rooms
  const affectedOtherRooms: FriendRoomRemovalResult<T>[] = [];
  for (const [otherCode, otherRoom] of Array.from(rooms.entries())) {
    if (otherCode === targetCode) continue;
    const matchPlayer = findCallerInRoom(otherRoom);
    if (matchPlayer) {
      const single = new Map([[otherCode, otherRoom]]);
      const affected = removeConnFromRooms(single, matchPlayer.id);
      if (affected[0]?.deleted) rooms.delete(otherCode);
      affectedOtherRooms.push(...affected);
    }
  }

  let room = rooms.get(targetCode);
  let created = false;
  let reattached = false;

  if (!room) {
    room = {
      code: targetCode,
      host: params.connId,
      players: [
        {
          id: params.connId,
          authUserId: uid,
          clientId,
          username: params.username || 'ゲスト',
          rating: params.rating ?? 1000,
          disconnectedAt: null,
        } as T['players'][number],
      ],
      updatedAt: now,
    } as T;
    rooms.set(targetCode, room);
    created = true;
  } else {
    const activeRoom = room;
    const member = findCallerInRoom(activeRoom);
    if (member) {
      const oldConnId = member.id;
      member.id = params.connId;
      member.disconnectedAt = null;
      if (params.username) member.username = params.username;
      if (typeof params.rating === 'number' && Number.isFinite(params.rating)) {
        member.rating = params.rating;
      }
      if (uid) member.authUserId = uid;
      if (clientId) member.clientId = clientId;
      if (activeRoom.host === oldConnId) {
        activeRoom.host = params.connId;
      } else {
        const hostPlayer = activeRoom.players.find(p => p.id === activeRoom.host);
        if (!hostPlayer || hostPlayer.disconnectedAt) {
          const firstConnected = activeRoom.players.find(p => !p.disconnectedAt);
          if (firstConnected) activeRoom.host = firstConnected.id;
        }
      }
      activeRoom.updatedAt = now;
      reattached = true;
    } else {
      activeRoom.players.push({
        id: params.connId,
        authUserId: uid,
        clientId,
        username: params.username || 'ゲスト',
        rating: params.rating ?? 1000,
        disconnectedAt: null,
      } as T['players'][number]);
      const hostPlayer = activeRoom.players.find(p => p.id === activeRoom.host);
      if (!hostPlayer || hostPlayer.disconnectedAt) {
        const firstConnected = activeRoom.players.find(p => !p.disconnectedAt);
        if (firstConnected) activeRoom.host = firstConnected.id;
      }
      activeRoom.updatedAt = now;
    }
  }

  return {
    ok: true,
    code: targetCode,
    room,
    created,
    reattached,
    affectedOtherRooms,
  };
}


export interface CompletedMatchEntry<M = any> {
  match: M;
  expiresAt: number;
  deliveredSeats: Set<number>;
}

export function pruneCompletedMatches<M>(
  storeMap: Map<string, CompletedMatchEntry<M>>,
  now: number = Date.now(),
  maxEntries: number = 200,
): void {
  for (const [id, entry] of storeMap.entries()) {
    if (now >= entry.expiresAt) {
      storeMap.delete(id);
    }
  }
  while (storeMap.size > maxEntries) {
    const oldestKey = storeMap.keys().next().value;
    if (oldestKey === undefined) break;
    storeMap.delete(oldestKey);
  }
}

export function findCompletedMatchSeat<
  M extends { seats: Array<{ abandoned?: boolean; reconnectToken?: string | null; originalUserId?: string | null }> },
>(
  storeMap: Map<string, CompletedMatchEntry<M>>,
  params: { matchId?: string | null; reconnectToken?: string | null; uid?: string | null },
  now: number = Date.now(),
): { match: M; seatIdx: number; entry: CompletedMatchEntry<M> } | null {
  pruneCompletedMatches(storeMap, now);
  const targetMatchId = typeof params.matchId === 'string' && params.matchId ? params.matchId : null;
  const token = typeof params.reconnectToken === 'string' && params.reconnectToken ? params.reconnectToken : null;
  const uid = typeof params.uid === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(params.uid) ? params.uid : null;
  if (!targetMatchId || (!token && !uid)) return null;
  const entry = storeMap.get(targetMatchId);
  if (!entry || now >= entry.expiresAt) return null;
  for (let seatIdx = 0; seatIdx < entry.match.seats.length; seatIdx++) {
    if (entry.deliveredSeats.has(seatIdx)) continue;
    const s = entry.match.seats[seatIdx];
    if (!s || s.abandoned) continue;
    if (token && s.reconnectToken && s.reconnectToken === token) {
      return { match: entry.match, seatIdx, entry };
    }
    if (uid && s.originalUserId && s.originalUserId === uid) {
      return { match: entry.match, seatIdx, entry };
    }
  }
  return null;
}

export interface NextRoundSeatLike {
  bot?: boolean;
  abandoned?: boolean;
  disconnected?: boolean;
}

export interface NextRoundReadyEvaluation {
  requiredMask: boolean[];
  effectiveReady: boolean[];
  requiredCount: number;
  readyCount: number;
  allReady: boolean;
}

export interface FriendNextRoundReadyView {
  ready: boolean[];
  required: boolean[];
  readyCount: number;
  requiredCount: number;
}

/**
 * Evaluates which seats in a Friend match are required to confirm "Next Round"
 * and whether all required human seats have confirmed.
 * - Initial/substituted COM seats (`bot === true`) and exited seats (`abandoned === true`) are excluded.
 * - Disconnected/paused human seats (`!bot && !abandoned && disconnected`) remain required
 *   and keep any prior ready=true confirmation across disconnect/rejoin.
 * - When requiredCount === 0 (e.g., all human seats abandoned), `allReady` is strictly false
 *   so bot-only matches never advance unattended.
 */
export function evaluateFriendNextRoundReady(
  seats: readonly NextRoundSeatLike[],
  readyFlags: readonly boolean[] | null | undefined,
): NextRoundReadyEvaluation {
  const requiredMask: boolean[] = [];
  const effectiveReady: boolean[] = [];
  let requiredCount = 0;
  let readyCount = 0;
  for (let i = 0; i < seats.length; i++) {
    const s = seats[i];
    const isRequired = Boolean(s && !s.bot && !s.abandoned);
    const isReady = isRequired && Boolean(readyFlags?.[i]);
    requiredMask.push(isRequired);
    effectiveReady.push(isReady);
    if (isRequired) {
      requiredCount++;
      if (isReady) readyCount++;
    }
  }
  const allReady = requiredCount > 0 && readyCount === requiredCount;
  return {
    requiredMask,
    effectiveReady,
    requiredCount,
    readyCount,
    allReady,
  };
}

export function buildFriendNextRoundReadyView(
  kind: string | null | undefined,
  phase: string | null | undefined,
  seats: readonly NextRoundSeatLike[],
  readyFlags: readonly boolean[] | null | undefined,
): FriendNextRoundReadyView | null {
  if (kind !== 'friend' || phase !== 'round-result') return null;
  const ev = evaluateFriendNextRoundReady(seats, readyFlags);
  return {
    ready: ev.effectiveReady,
    required: ev.requiredMask,
    readyCount: ev.readyCount,
    requiredCount: ev.requiredCount,
  };
}

export function shouldTickAdvanceOnlineRoundResult(params: {
  kind: string | null | undefined;
  phase: string | null | undefined;
  deadline: number;
  now: number;
}): boolean {
  if (params.phase !== 'round-result') return false;
  if (params.kind === 'friend') return false;
  return typeof params.deadline === 'number' && params.deadline > 0 && params.now >= params.deadline;
}

export type FriendSeatReadyKind =
  | 'ready'
  | 'waiting'
  | 'disconnected-waiting'
  | 'disconnected-ready'
  | 'bot'
  | 'abandoned';

export function resolveFriendSeatReadyDisplay(
  seat: NextRoundSeatLike | null | undefined,
  isReady: boolean,
): { kind: FriendSeatReadyKind; label: string } {
  if (seat?.abandoned) {
    return { kind: 'abandoned', label: '退出（COM代行）' };
  }
  if (seat?.bot) {
    return { kind: 'bot', label: 'COM' };
  }
  if (seat?.disconnected) {
    return isReady
      ? { kind: 'disconnected-ready', label: '切断中（確認済み）' }
      : { kind: 'disconnected-waiting', label: '切断中（復帰待ち）' };
  }
  return isReady
    ? { kind: 'ready', label: '確認済み' }
    : { kind: 'waiting', label: '確認待ち' };
}

