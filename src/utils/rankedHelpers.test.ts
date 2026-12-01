import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BANKARA_STAMPS,
  QUICK_STAMPS,
  STAMP_COOLDOWN_MS,
  computePublicFaceTracker,
  findBankaraStamp,
  formatQueueDuration,
  isValidQuickStamp,
} from './rankedHelpers.ts';

test('formatQueueDuration formats elapsed seconds cleanly as MM:SS', () => {
  assert.equal(formatQueueDuration(0), '00:00');
  assert.equal(formatQueueDuration(9), '00:09');
  assert.equal(formatQueueDuration(75), '01:15');
  assert.equal(formatQueueDuration(-12), '00:00');
});

test('isValidQuickStamp and findBankaraStamp validate versatile match stamps by id and text', () => {
  assert.equal(BANKARA_STAMPS.length, 9);
  assert.equal(QUICK_STAMPS.length, BANKARA_STAMPS.length);
  assert.equal(findBankaraStamp('2周ゥッッー！！')?.id, 'nishuu');
  assert.equal(isValidQuickStamp('2周ゥッッー！！'), true);
  assert.ok(STAMP_COOLDOWN_MS >= 1000);
  for (const stamp of BANKARA_STAMPS) {
    assert.equal(isValidQuickStamp(stamp.text), true);
    assert.equal(isValidQuickStamp(stamp.id), true);
    assert.equal(findBankaraStamp(stamp.id)?.id, stamp.id);
    assert.equal(findBankaraStamp(stamp.text)?.id, stamp.id);
    assert.ok(stamp.seal.length > 0);
    assert.equal('voiceText' in stamp, false);
  }
  assert.equal(isValidQuickStamp('勝手な文字列'), false);
  assert.equal(findBankaraStamp('勝手な文字列'), null);
  assert.equal(isValidQuickStamp(''), false);
  assert.equal(isValidQuickStamp(null), false);
});

test('computePublicFaceTracker classifies all 20 face cards accurately using only public info + own hand', () => {
  const tracker = computePublicFaceTracker({
    playedCards: [{ id: '♠A' }, { id: '♥Q' }],
    trick: [{ card: { id: '♦J' } }],
    revealedKitty: [{ id: '♣10' }],
    takenFaceCardsByPlayers: [[{ id: '♠K' }]],
    myHand: [{ suit: '♥', rank: 'A', id: '♥A' }, { suit: '♣', rank: '4', id: '♣4' }],
  });

  assert.equal(tracker.playedCount, 4); // ♠A, ♥Q, ♦J, ♠K
  assert.equal(tracker.kittyCount, 1);  // ♣10
  assert.equal(tracker.handCount, 1);   // ♥A (♣4 is non-face)
  assert.equal(tracker.unseenCount, 14);
  assert.equal(tracker.playedCount + tracker.kittyCount + tracker.handCount + tracker.unseenCount, 20);

  assert.equal(tracker.bySuit['♠'].find(c => c.id === '♠A')?.status, 'played');
  assert.equal(tracker.bySuit['♣'].find(c => c.id === '♣10')?.status, 'kitty');
  assert.equal(tracker.bySuit['♥'].find(c => c.id === '♥A')?.status, 'hand');
  assert.equal(tracker.bySuit['♦'].find(c => c.id === '♦A')?.status, 'unseen');
});
