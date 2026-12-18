// 友人戦限定チャット（チャット廃止の例外、2026-12-17決定）
// Pure validation, display-name disambiguation, unread tracking, and in-memory thread management.

export const FRIEND_CHAT_MAX_LENGTH = 200;
export const FRIEND_CHAT_HISTORY_LIMIT = 50;
export const FRIEND_CHAT_COOLDOWN_MS = 1000;

export interface FriendChatMessage {
  id: number;
  senderId: string;
  senderName: string;
  text: string;
  at: number;
}

export interface FriendChatHistoryPayload {
  type: 'friend-chat-history';
  groupId: string;
  selfId: string;
  messages: FriendChatMessage[];
}

export interface FriendChatMessagePayload {
  type: 'friend-chat-message';
  groupId: string;
  message: FriendChatMessage;
}

export type FriendChatNormalizeResult =
  | { ok: true; text: string; truncated: boolean }
  | { ok: false; reason: 'invalid-type' | 'empty' };

/**
 * Normalizes user chat input into a safe single-line plain text string (<= 200 chars).
 * Control characters and line breaks are sanitized; HTML/script strings remain literal plain text.
 */
export function normalizeFriendChatText(raw: unknown): FriendChatNormalizeResult {
  if (typeof raw !== 'string') {
    return { ok: false, reason: 'invalid-type' };
  }
  const bounded = raw.slice(0, 4000);
  const singleLine = bounded
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[\u0000-\u001F\u007F\u2028\u2029]/g, '')
    .trim();

  if (!singleLine) {
    return { ok: false, reason: 'empty' };
  }

  const codePoints = Array.from(singleLine);
  if (codePoints.length > FRIEND_CHAT_MAX_LENGTH) {
    const truncated = codePoints.slice(0, FRIEND_CHAT_MAX_LENGTH).join('').trim();
    if (!truncated) {
      return { ok: false, reason: 'empty' };
    }
    return { ok: true, text: truncated, truncated: true };
  }

  return { ok: true, text: singleLine, truncated: false };
}

export function formatFriendChatTime(at: number): string {
  if (!Number.isFinite(at) || at <= 0) return '--:--';
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) return '--:--';
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

/**
 * Disambiguates duplicate display names within a friend gathering (e.g. multiple "ゲスト" -> "ゲスト", "ゲスト2").
 */
export function resolveGatheringDisplayNames(
  entries: ReadonlyArray<{ key: string; name?: string | null }>,
): Map<string, string> {
  const result = new Map<string, string>();
  const normalized = entries.map(e => ({
    key: e.key,
    base: String(e.name ?? '').trim().slice(0, 24) || 'ゲスト',
  }));

  const counts = new Map<string, number>();
  for (const item of normalized) {
    counts.set(item.base, (counts.get(item.base) || 0) + 1);
  }

  const used = new Set<string>();
  // Reserve unique singletons first so colliding disambiguation suffixes never clash with real names.
  for (const item of normalized) {
    if ((counts.get(item.base) || 0) === 1) {
      result.set(item.key, item.base);
      used.add(item.base);
    }
  }

  for (const item of normalized) {
    if (result.has(item.key)) continue;
    if (!used.has(item.base)) {
      result.set(item.key, item.base);
      used.add(item.base);
      continue;
    }
    let suffix = 2;
    let candidate = `${item.base}${suffix}`;
    while (used.has(candidate)) {
      suffix += 1;
      candidate = `${item.base}${suffix}`;
    }
    result.set(item.key, candidate);
    used.add(candidate);
  }

  return result;
}

export function mergeFriendChatMessages(
  existing: readonly FriendChatMessage[],
  incoming: readonly FriendChatMessage[],
  limit = FRIEND_CHAT_HISTORY_LIMIT,
): FriendChatMessage[] {
  const byId = new Map<number, FriendChatMessage>();
  for (const m of existing) {
    if (m && typeof m.id === 'number') byId.set(m.id, m);
  }
  for (const m of incoming) {
    if (m && typeof m.id === 'number') byId.set(m.id, m);
  }
  const sorted = Array.from(byId.values()).sort((a, b) => a.id - b.id);
  return sorted.length > limit ? sorted.slice(-limit) : sorted;
}

export function countUnreadFriendChatMessages(
  messages: readonly FriendChatMessage[],
  lastReadId: number,
  selfId: string | null,
): number {
  let count = 0;
  for (const m of messages) {
    if (m.id > lastReadId && (!selfId || m.senderId !== selfId)) {
      count += 1;
    }
  }
  return count;
}

interface FriendChatThread {
  seq: number;
  memberSeq: number;
  memberIds: Map<string, string>;
  messages: FriendChatMessage[];
}

export class FriendChatStore {
  private threads = new Map<string, FriendChatThread>();
  private lastSentAtByConn = new Map<string, number>();
  private readonly historyLimit: number;
  private readonly cooldownMs: number;

  constructor(options?: { historyLimit?: number; cooldownMs?: number }) {
    this.historyLimit = options?.historyLimit ?? FRIEND_CHAT_HISTORY_LIMIT;
    this.cooldownMs = options?.cooldownMs ?? FRIEND_CHAT_COOLDOWN_MS;
  }

  ensureThread(groupId: string): void {
    if (!groupId || this.threads.has(groupId)) return;
    this.threads.set(groupId, {
      seq: 0,
      memberSeq: 0,
      memberIds: new Map(),
      messages: [],
    });
  }

  hasThread(groupId: string): boolean {
    return this.threads.has(groupId);
  }

  deleteThread(groupId: string | null | undefined): boolean {
    if (!groupId) return false;
    return this.threads.delete(groupId);
  }

  clearConnCooldown(connId: string): void {
    this.lastSentAtByConn.delete(connId);
  }

  getCooldownCount(): number {
    return this.lastSentAtByConn.size;
  }

  getThreadCount(): number {
    return this.threads.size;
  }

  getOrAssignMemberId(groupId: string, identityKey: string): string {
    this.ensureThread(groupId);
    const thread = this.threads.get(groupId)!;
    const existing = thread.memberIds.get(identityKey);
    if (existing) return existing;
    thread.memberSeq += 1;
    const memberId = `m${thread.memberSeq}`;
    thread.memberIds.set(identityKey, memberId);
    return memberId;
  }

  getHistory(groupId: string, identityKey: string): FriendChatHistoryPayload {
    this.ensureThread(groupId);
    const thread = this.threads.get(groupId)!;
    const selfId = this.getOrAssignMemberId(groupId, identityKey);
    return {
      type: 'friend-chat-history',
      groupId,
      selfId,
      messages: thread.messages.slice(),
    };
  }

  postMessage(params: {
    groupId: string;
    connId: string;
    identityKey: string;
    senderName: string;
    rawText: unknown;
    now?: number;
  }):
    | { ok: true; message: FriendChatMessage }
    | { ok: false; reason: 'no-thread' | 'cooldown' | 'invalid-type' | 'empty' } {
    const thread = this.threads.get(params.groupId);
    if (!thread) {
      return { ok: false, reason: 'no-thread' };
    }

    const now = params.now ?? Date.now();
    const lastSent = this.lastSentAtByConn.get(params.connId);
    if (lastSent !== undefined && now - lastSent < this.cooldownMs) {
      return { ok: false, reason: 'cooldown' };
    }

    const normalized = normalizeFriendChatText(params.rawText);
    if (!normalized.ok) {
      return normalized;
    }

    this.lastSentAtByConn.set(params.connId, now);
    const senderId = this.getOrAssignMemberId(params.groupId, params.identityKey);
    const cleanSenderName = String(params.senderName ?? '').trim().slice(0, 32) || 'ゲスト';

    thread.seq += 1;
    const message: FriendChatMessage = {
      id: thread.seq,
      senderId,
      senderName: cleanSenderName,
      text: normalized.text,
      at: now,
    };

    thread.messages.push(message);
    if (thread.messages.length > this.historyLimit) {
      thread.messages.splice(0, thread.messages.length - this.historyLimit);
    }

    return { ok: true, message };
  }
}
