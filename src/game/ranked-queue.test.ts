import test from 'node:test';
import assert from 'node:assert/strict';
import {
  RANKED_EMAIL_COOLDOWN_MS,
  RANKED_QUEUE_BG_TTL_MS,
  markRankedQueueDisconnected,
  pruneExpiredRankedQueue,
  reattachRankedQueueByUid,
  removeRankedQueueEntry,
  sanitizeEmail,
  selectEmailAlertRecipients,
  upsertRankedQueueEntry,
  validatePushSubscription,
  type RankedQueueEntry,
  type RegisteredNotificationPlayer,
} from './ranked-queue.ts';

test('mobile background disconnect preserves ranked queue slot and reconnect reattaches cleanly', () => {
  const queue: RankedQueueEntry[] = [];
  const t0 = 1_000_000;

  const first = upsertRankedQueueEntry(
    queue,
    { connId: 'conn-1', authUserId: 'uid-alice', username: 'Alice', rating: 1120 },
    t0,
  );
  assert.equal(first.isNewJoin, true);
  assert.equal(queue.length, 1);

  // User switches to another app on mobile -> WebSocket closes
  const marked = markRankedQueueDisconnected(queue, 'conn-1', t0 + 5_000);
  assert.ok(marked);
  assert.equal(queue.length, 1);
  assert.equal(queue[0].connId, null);
  assert.equal(queue[0].disconnectedAt, t0 + 5_000);

  // Still kept after 10 minutes in background
  const prunedEarly = pruneExpiredRankedQueue(queue, t0 + 10 * 60 * 1000);
  assert.equal(prunedEarly.length, 0);
  assert.equal(queue.length, 1);

  // User returns to app -> new WS conn-2 reattaches seamlessly
  const reattached = reattachRankedQueueByUid(queue, 'uid-alice', 'conn-2');
  assert.ok(reattached);
  assert.equal(reattached.connId, 'conn-2');
  assert.equal(reattached.disconnectedAt, null);
  assert.equal(reattached.joinedAt, t0);

  // Duplicate join is idempotent and does not emit duplicate join notifications
  const dup = upsertRankedQueueEntry(
    queue,
    { connId: 'conn-2', authUserId: 'uid-alice', username: 'Alice', rating: 1120 },
    t0 + 20_000,
  );
  assert.equal(dup.isNewJoin, false);
  assert.equal(queue.length, 1);
});

test('ranked queue prunes disconnected entries after background TTL and supports explicit cancel', () => {
  const queue: RankedQueueEntry[] = [];
  const t0 = 2_000_000;
  upsertRankedQueueEntry(queue, { connId: 'c1', authUserId: 'u1', username: 'P1', rating: 1000 }, t0);
  upsertRankedQueueEntry(queue, { connId: 'c2', authUserId: 'u2', username: 'P2', rating: 1000 }, t0);

  markRankedQueueDisconnected(queue, 'c1', t0 + 1_000);
  const removed = pruneExpiredRankedQueue(queue, t0 + 1_000 + RANKED_QUEUE_BG_TTL_MS + 1);
  assert.equal(removed.length, 1);
  assert.equal(removed[0].authUserId, 'u1');
  assert.equal(queue.length, 1);

  // Explicit cancel by uid removes even if disconnected
  markRankedQueueDisconnected(queue, 'c2', t0 + 2_000);
  assert.equal(removeRankedQueueEntry(queue, { uid: 'u2' }), true);
  assert.equal(queue.length, 0);
});

test('selectEmailAlertRecipients notifies other opted-in players while respecting cooldown and exclusions', () => {
  const now = 5_000_000;
  const players: RegisteredNotificationPlayer[] = [
    { uid: 'u-joiner', displayName: 'Joiner', email: 'joiner@example.com', emailNotifyOnRankedJoin: true, pushSubscriptions: [], updatedAt: now, lastRankedEmailAt: 0 },
    { uid: 'u-eligible', displayName: 'Eligible', email: 'eligible@example.com', emailNotifyOnRankedJoin: true, pushSubscriptions: [], updatedAt: now, lastRankedEmailAt: 0 },
    { uid: 'u-optout', displayName: 'OptOut', email: 'optout@example.com', emailNotifyOnRankedJoin: false, pushSubscriptions: [], updatedAt: now, lastRankedEmailAt: 0 },
    { uid: 'u-queued', displayName: 'Queued', email: 'queued@example.com', emailNotifyOnRankedJoin: true, pushSubscriptions: [], updatedAt: now, lastRankedEmailAt: 0 },
    { uid: 'u-inmatch', displayName: 'InMatch', email: 'inmatch@example.com', emailNotifyOnRankedJoin: true, pushSubscriptions: [], updatedAt: now, lastRankedEmailAt: 0 },
    { uid: 'u-cooldown', displayName: 'Cooldown', email: 'cool@example.com', emailNotifyOnRankedJoin: true, pushSubscriptions: [], updatedAt: now, lastRankedEmailAt: now - 60_000 },
    { uid: 'u-ready-again', displayName: 'ReadyAgain', email: 'ready@example.com', emailNotifyOnRankedJoin: true, pushSubscriptions: [], updatedAt: now, lastRankedEmailAt: now - RANKED_EMAIL_COOLDOWN_MS - 1000 },
  ];

  const list = selectEmailAlertRecipients(players, {
    joinerUid: 'u-joiner',
    queuedUids: new Set(['u-joiner', 'u-queued']),
    activeMatchUids: new Set(['u-inmatch']),
    now,
  });

  assert.deepEqual(
    list.map(p => p.uid),
    ['u-eligible', 'u-ready-again'],
  );
});

test('validatePushSubscription and sanitizeEmail reject unsafe or malformed inputs', () => {
  assert.equal(sanitizeEmail('User@Example.COM'), 'user@example.com');
  assert.equal(sanitizeEmail('not-an-email'), null);

  const valid = validatePushSubscription({
    endpoint: 'https://fcm.googleapis.com/fcm/send/abcdef1234567890',
    keys: {
      p256dh: 'BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8U',
      auth: 'tBHItJI5svbpez7KI4CCXg',
    },
  });
  assert.ok(valid);
  assert.equal(valid.endpoint.startsWith('https://'), true);

  // Reject HTTP, localhost, and private IP SSRF endpoints
  assert.equal(
    validatePushSubscription({
      endpoint: 'http://fcm.googleapis.com/fcm/send/1234567890abcdef',
      keys: { p256dh: '1234567890123456', auth: '12345678' },
    }),
    null,
  );
  assert.equal(
    validatePushSubscription({
      endpoint: 'https://127.0.0.1/push/1234567890abcdef',
      keys: { p256dh: '1234567890123456', auth: '12345678' },
    }),
    null,
  );
  assert.equal(
    validatePushSubscription({
      endpoint: 'https://169.254.169.254/latest/meta-data',
      keys: { p256dh: '1234567890123456', auth: '12345678' },
    }),
    null,
  );
});
