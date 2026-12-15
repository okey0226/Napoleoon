import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BANKARA_STAMPS,
  QUICK_STAMPS,
  STAMP_COOLDOWN_MS,
  computePublicFaceTracker,
  findBankaraStamp,
  formatQueueDuration,
  getCanonicalRoleCardKind,
  isValidQuickStamp,
} from './rankedHelpers.ts';

test('formatQueueDuration formats elapsed seconds cleanly as MM:SS', () => {
  assert.equal(formatQueueDuration(0), '00:00');
  assert.equal(formatQueueDuration(9), '00:09');
  assert.equal(formatQueueDuration(75), '01:15');
  assert.equal(formatQueueDuration(-12), '00:00');
});

test('isValidQuickStamp and findBankaraStamp validate all 36 configured stamps and gacha variants cleanly', () => {
  assert.equal(BANKARA_STAMPS.length, 36);
  assert.equal(QUICK_STAMPS.length, BANKARA_STAMPS.length);
  const expectedStarterIds = ['hello', 'thanks', 'yoroshiku', 'otsukare'];
  assert.deepEqual(
    BANKARA_STAMPS.filter(s => s.isStarterFree).map(s => s.id),
    expectedStarterIds,
  );
  assert.equal(findBankaraStamp('こんにちは！')?.id, 'hello');
  assert.equal(findBankaraStamp('2周ゥッッー！！')?.id, 'nishuu');
  assert.equal(findBankaraStamp('負け！')?.id, 'make');
  assert.equal(findBankaraStamp('ラス前フォーメーション')?.id, 'rasumaefo');
  assert.equal(findBankaraStamp('攻め攻めファイア🔥')?.id, 'semezeme');
  assert.equal(findBankaraStamp('つけろや')?.id, 'tsukeroya');
  assert.equal(findBankaraStamp('押忍！')?.id, 'bankara_osu');
  assert.equal(findBankaraStamp('ごっつあんです！')?.id, 'bankara_gocchuan');
  assert.equal(findBankaraStamp('バンカラ！')?.id, 'bankara_bankara');
  assert.equal(findBankaraStamp('承認')?.id, 'bankara_shonin');
  assert.equal(findBankaraStamp('不承認')?.id, 'bankara_fushonin');
  assert.equal(findBankaraStamp('必勝！')?.id, 'bankara_hissho');
  assert.equal(findBankaraStamp('bankara_shonin')?.text.includes('！'), false);
  assert.equal(findBankaraStamp('bankara_fushonin')?.text.includes('！'), false);
  for (let i = 1; i <= 5; i++) {
    const dance = findBankaraStamp(`bankara_mai_${i}`);
    assert.ok(dance);
    assert.equal(dance.isTextlessDance, true);
    assert.equal(dance.seal, '舞');
    assert.equal(findBankaraStamp(`bankara_mai_${i}__v1`), null);
  }
  assert.equal(findBankaraStamp('bankara_osu__v1'), null);
  assert.equal(findBankaraStamp('nishuu__v3')?.id, 'nishuu__v3');
  assert.equal(findBankaraStamp('nishuu__v3')?.text, '2周ゥッッー！！');
  assert.equal(findBankaraStamp('nishuu__v6'), null);
  assert.equal(isValidQuickStamp('なら全部やん'), true);
  assert.equal(isValidQuickStamp('よろしく！'), true);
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

test('getCanonicalRoleCardKind triggers strictly for Mighty (♠A), 正J, and 裏J only', () => {
  assert.equal(getCanonicalRoleCardKind({ suit: '♠', rank: 'A' }, '♥'), 'mighty');
  assert.equal(getCanonicalRoleCardKind({ suit: '♠', rank: 'A' }, 'NT'), 'mighty');
  assert.equal(getCanonicalRoleCardKind({ suit: '♥', rank: 'J' }, '♥'), 'seij');
  assert.equal(getCanonicalRoleCardKind({ suit: '♦', rank: 'J' }, '♥'), 'uraj');
  assert.equal(getCanonicalRoleCardKind({ suit: '♠', rank: 'J' }, '♣'), 'uraj');
  // Off-suit J, NT J, ♥Q, and same-2 must NOT trigger role-card effect
  assert.equal(getCanonicalRoleCardKind({ suit: '♣', rank: 'J' }, '♥'), null);
  assert.equal(getCanonicalRoleCardKind({ suit: '♥', rank: 'J' }, 'NT'), null);
  assert.equal(getCanonicalRoleCardKind({ suit: '♥', rank: 'Q' }, '♠'), null);
  assert.equal(getCanonicalRoleCardKind({ suit: '♦', rank: '2' }, '♥'), null);
});
