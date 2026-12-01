// ranked-queue.ts — Pure persistent mobile-friendly ranked queue & notification recipient logic

export const RANKED_QUEUE_BG_TTL_MS = 30 * 60 * 1000; // Keep mobile backgrounded players queued for 30 minutes
export const RANKED_EMAIL_COOLDOWN_MS = 5 * 60 * 1000; // Per-recipient anti-spam cooldown (5 minutes)
export const MAX_PUSH_SUBSCRIPTIONS_PER_USER = 5;

export interface RankedQueueEntry {
  connId: string | null;
  authUserId: string;
  username: string;
  rating: number;
  joinedAt: number;
  disconnectedAt: number | null;
}

export interface StoredPushSubscription {
  endpoint: string;
  expirationTime?: number | null;
  keys: {
    p256dh: string;
    auth: string;
  };
  updatedAt?: number;
}

export interface RegisteredNotificationPlayer {
  uid: string;
  displayName: string;
  email: string;
  emailNotifyOnRankedJoin: boolean;
  pushSubscriptions: StoredPushSubscription[];
  updatedAt: number;
  lastRankedEmailAt: number;
}

export function sanitizeEmail(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().toLowerCase();
  if (trimmed.length < 5 || trimmed.length > 128) return null;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(trimmed)) return null;
  return trimmed;
}

export function validatePushSubscription(raw: unknown): StoredPushSubscription | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.endpoint !== 'string') return null;
  const endpoint = obj.endpoint.trim();
  if (endpoint.length < 16 || endpoint.length > 1024) return null;

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(endpoint);
  } catch {
    return null;
  }
  if (parsedUrl.protocol !== 'https:') return null;
  const host = parsedUrl.hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '::1' ||
    host.endsWith('.local') ||
    /^10\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^169\.254\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[0-1])\./.test(host)
  ) {
    return null;
  }

  const keys = obj.keys as Record<string, unknown> | undefined;
  if (!keys || typeof keys !== 'object') return null;
  const p256dh = typeof keys.p256dh === 'string' ? keys.p256dh.trim() : '';
  const auth = typeof keys.auth === 'string' ? keys.auth.trim() : '';
  if (p256dh.length < 16 || p256dh.length > 256 || auth.length < 8 || auth.length > 128) {
    return null;
  }

  return {
    endpoint,
    expirationTime: typeof obj.expirationTime === 'number' ? obj.expirationTime : null,
    keys: { p256dh, auth },
    updatedAt: Date.now(),
  };
}

export function upsertRankedQueueEntry(
  queue: RankedQueueEntry[],
  incoming: { connId: string; authUserId: string; username: string; rating: number },
  now = Date.now(),
): { entry: RankedQueueEntry; isNewJoin: boolean } {
  const existing = queue.find(x => x.authUserId === incoming.authUserId);
  if (existing) {
    existing.connId = incoming.connId;
    existing.username = incoming.username;
    existing.rating = incoming.rating;
    existing.disconnectedAt = null;
    return { entry: existing, isNewJoin: false };
  }
  const entry: RankedQueueEntry = {
    connId: incoming.connId,
    authUserId: incoming.authUserId,
    username: incoming.username,
    rating: incoming.rating,
    joinedAt: now,
    disconnectedAt: null,
  };
  queue.push(entry);
  return { entry, isNewJoin: true };
}

export function markRankedQueueDisconnected(
  queue: RankedQueueEntry[],
  connId: string,
  now = Date.now(),
): RankedQueueEntry | null {
  const entry = queue.find(x => x.connId === connId);
  if (!entry) return null;
  entry.connId = null;
  entry.disconnectedAt = now;
  return entry;
}

export function reattachRankedQueueByUid(
  queue: RankedQueueEntry[],
  uid: string,
  connId: string,
): RankedQueueEntry | null {
  if (!uid) return null;
  const entry = queue.find(x => x.authUserId === uid);
  if (!entry) return null;
  entry.connId = connId;
  entry.disconnectedAt = null;
  return entry;
}

export function removeRankedQueueEntry(
  queue: RankedQueueEntry[],
  target: { connId?: string | null; uid?: string | null },
): boolean {
  const idx = queue.findIndex(
    x =>
      (target.uid && x.authUserId === target.uid) ||
      (target.connId && x.connId === target.connId),
  );
  if (idx < 0) return false;
  queue.splice(idx, 1);
  return true;
}

export function pruneExpiredRankedQueue(
  queue: RankedQueueEntry[],
  now = Date.now(),
  ttlMs = RANKED_QUEUE_BG_TTL_MS,
): RankedQueueEntry[] {
  const removed: RankedQueueEntry[] = [];
  for (let i = queue.length - 1; i >= 0; i--) {
    const entry = queue[i];
    if (entry.connId === null && entry.disconnectedAt !== null && now - entry.disconnectedAt >= ttlMs) {
      removed.push(entry);
      queue.splice(i, 1);
    }
  }
  return removed;
}

export function selectEmailAlertRecipients(
  players: Iterable<RegisteredNotificationPlayer>,
  opts: {
    joinerUid: string;
    queuedUids: ReadonlySet<string>;
    activeMatchUids: ReadonlySet<string>;
    now?: number;
    cooldownMs?: number;
  },
): RegisteredNotificationPlayer[] {
  const now = opts.now ?? Date.now();
  const cooldownMs = opts.cooldownMs ?? RANKED_EMAIL_COOLDOWN_MS;
  const recipients: RegisteredNotificationPlayer[] = [];
  const seenEmails = new Set<string>();

  for (const player of players) {
    if (!player || !player.uid) continue;
    if (player.uid === opts.joinerUid) continue;
    if (!player.emailNotifyOnRankedJoin) continue;
    if (opts.queuedUids.has(player.uid)) continue;
    if (opts.activeMatchUids.has(player.uid)) continue;
    const email = sanitizeEmail(player.email);
    if (!email || seenEmails.has(email)) continue;
    if (player.lastRankedEmailAt > 0 && now - player.lastRankedEmailAt < cooldownMs) continue;
    seenEmails.add(email);
    recipients.push(player);
  }
  return recipients;
}
