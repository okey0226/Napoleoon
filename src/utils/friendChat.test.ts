import test from 'node:test';
import assert from 'node:assert/strict';
import {
  FRIEND_CHAT_COOLDOWN_MS,
  FRIEND_CHAT_HISTORY_LIMIT,
  FRIEND_CHAT_MAX_LENGTH,
  FriendChatStore,
  countUnreadFriendChatMessages,
  formatFriendChatTime,
  mergeFriendChatMessages,
  normalizeFriendChatText,
  resolveGatheringDisplayNames,
} from './friendChat.ts';
import { STAMP_COOLDOWN_MS } from './rankedHelpers.ts';

test('normalizeFriendChatText handles whitespace, newlines, control chars, length limit, and plain text HTML', () => {
  assert.deepEqual(normalizeFriendChatText(123), { ok: false, reason: 'invalid-type' });
  assert.deepEqual(normalizeFriendChatText(''), { ok: false, reason: 'empty' });
  assert.deepEqual(normalizeFriendChatText('   \n\t\r　  '), { ok: false, reason: 'empty' });

  const multiline = normalizeFriendChatText('  よろしく\n\nお願い\tします\u0007  ');
  assert.deepEqual(multiline, { ok: true, text: 'よろしく お願い します', truncated: false });

  const scriptText = '<script>alert(1)</script><img src=x onerror=alert(2)>';
  const scriptRes = normalizeFriendChatText(scriptText);
  assert.deepEqual(scriptRes, { ok: true, text: scriptText, truncated: false });

  const over200 = 'あ'.repeat(FRIEND_CHAT_MAX_LENGTH + 35);
  const truncRes = normalizeFriendChatText(over200);
  assert.equal(truncRes.ok, true);
  if (truncRes.ok) {
    assert.equal(truncRes.truncated, true);
    assert.equal(Array.from(truncRes.text).length, FRIEND_CHAT_MAX_LENGTH);
  }
});

test('resolveGatheringDisplayNames disambiguates duplicate names cleanly without collisions', () => {
  const map1 = resolveGatheringDisplayNames([
    { key: 'c1', name: 'ゲスト' },
    { key: 'c2', name: 'たろう' },
    { key: 'c3', name: 'ゲスト' },
    { key: 'c4', name: '' },
  ]);
  assert.equal(map1.get('c1'), 'ゲスト');
  assert.equal(map1.get('c2'), 'たろう');
  assert.equal(map1.get('c3'), 'ゲスト2');
  assert.equal(map1.get('c4'), 'ゲスト3');

  // If someone is already explicitly named "ゲスト2", duplicate "ゲスト" skips to "ゲスト3"
  const map2 = resolveGatheringDisplayNames([
    { key: 'a', name: 'ゲスト' },
    { key: 'b', name: 'ゲスト2' },
    { key: 'c', name: 'ゲスト' },
  ]);
  assert.equal(map2.get('a'), 'ゲスト');
  assert.equal(map2.get('b'), 'ゲスト2');
  assert.equal(map2.get('c'), 'ゲスト3');
});

test('FriendChatStore enforces 1s cooldown separate from STAMP_COOLDOWN_MS and cleans up state', () => {
  assert.equal(FRIEND_CHAT_COOLDOWN_MS, 1000);
  assert.notEqual(FRIEND_CHAT_COOLDOWN_MS, STAMP_COOLDOWN_MS);

  const store = new FriendChatStore();
  // Posting to nonexistent thread fails safely
  const missing = store.postMessage({
    groupId: 'missing-group',
    connId: 'conn-1',
    identityKey: 'u:1',
    senderName: 'A',
    rawText: 'hi',
    now: 1000,
  });
  assert.deepEqual(missing, { ok: false, reason: 'no-thread' });

  store.ensureThread('g1');
  const first = store.postMessage({
    groupId: 'g1',
    connId: 'conn-1',
    identityKey: 'u:1',
    senderName: 'Alice',
    rawText: '1発目',
    now: 1000,
  });
  assert.equal(first.ok, true);

  // Within <1000ms must be rejected by cooldown
  const rapid = store.postMessage({
    groupId: 'g1',
    connId: 'conn-1',
    identityKey: 'u:1',
    senderName: 'Alice',
    rawText: '連投',
    now: 1500,
  });
  assert.deepEqual(rapid, { ok: false, reason: 'cooldown' });

  // Separate connection is independent
  const otherConn = store.postMessage({
    groupId: 'g1',
    connId: 'conn-2',
    identityKey: 'u:2',
    senderName: 'Bob',
    rawText: '別ユーザー',
    now: 1500,
  });
  assert.equal(otherConn.ok, true);

  // At >= 1000ms succeeds
  const afterCooldown = store.postMessage({
    groupId: 'g1',
    connId: 'conn-1',
    identityKey: 'u:1',
    senderName: 'Alice',
    rawText: '1秒後',
    now: 2000,
  });
  assert.equal(afterCooldown.ok, true);

  // Cooldown cleanup on disconnect
  store.clearConnCooldown('conn-1');
  store.clearConnCooldown('conn-2');
  assert.equal(store.getCooldownCount(), 0);
});

test('FriendChatStore keeps at most 50 messages, preserves identity across reconnects, and discards on delete', () => {
  const store = new FriendChatStore();
  store.ensureThread('g-cap');

  for (let i = 1; i <= 65; i++) {
    const res = store.postMessage({
      groupId: 'g-cap',
      connId: 'c1',
      identityKey: 'client-A',
      senderName: 'PlayerA',
      rawText: `msg-${i}`,
      now: i * 1000,
    });
    assert.equal(res.ok, true);
  }

  const hist = store.getHistory('g-cap', 'client-A');
  assert.equal(hist.messages.length, FRIEND_CHAT_HISTORY_LIMIT);
  assert.equal(hist.messages[0]?.text, 'msg-16');
  assert.equal(hist.messages[hist.messages.length - 1]?.text, 'msg-65');
  assert.equal(hist.messages[0]?.senderId, hist.selfId);

  // Deleting gathering discards all history; recreating same ID starts fresh
  assert.equal(store.deleteThread('g-cap'), true);
  assert.equal(store.hasThread('g-cap'), false);
  const fresh = store.getHistory('g-cap', 'client-A');
  assert.equal(fresh.messages.length, 0);
});

test('mergeFriendChatMessages deduplicates by sequential id and countUnreadFriendChatMessages skips self', () => {
  const m1 = { id: 1, senderId: 'm1', senderName: 'A', text: 'one', at: 1000 };
  const m2 = { id: 2, senderId: 'm2', senderName: 'B', text: 'two', at: 2000 };
  const m3 = { id: 3, senderId: 'm1', senderName: 'A', text: 'three', at: 3000 };
  const m4 = { id: 4, senderId: 'm2', senderName: 'B', text: 'four', at: 4000 };

  const merged = mergeFriendChatMessages([m1, m2], [m2, m3, m4]);
  assert.deepEqual(
    merged.map(m => m.id),
    [1, 2, 3, 4],
  );

  // SelfId is m1 -> only m2 and m4 count when lastReadId = 0; only m4 when lastReadId = 2
  assert.equal(countUnreadFriendChatMessages(merged, 0, 'm1'), 2);
  assert.equal(countUnreadFriendChatMessages(merged, 2, 'm1'), 1);
  assert.equal(countUnreadFriendChatMessages(merged, 4, 'm1'), 0);

  // HH:MM formatting
  assert.match(formatFriendChatTime(new Date(2026, 11, 17, 9, 5).getTime()), /^09:05$/);
  assert.equal(formatFriendChatTime(NaN), '--:--');
});
