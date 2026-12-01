// Pure helpers for online/shared table state, room ownership, call validation, and round dedup.

import { SUITS, SV } from './constants.ts';
import type { BidSuit, Suit } from './constants.ts';

export const AUCTION_BID_COOLDOWN_MS = 1000;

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
      affected.push({ code, room: null, deleted: true });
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
      affected.push({ code, room: null, deleted: true });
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
