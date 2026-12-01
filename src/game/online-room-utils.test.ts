import test from 'node:test';
import assert from 'node:assert/strict';
import {
  FRIEND_ROOM_DISCONNECT_GRACE_MS,
  AUCTION_BID_COOLDOWN_MS,
  buildOnlineAllLastForcedNotice,
  buildRoundRecordKey,
  classifyAuctionBid,
  extractActionCardId,
  findCompletedMatchSeat,
  isAuctionBidLocked,
  markConnDisconnectedInFriendRooms,
  pruneExpiredFriendRooms,
  reattachFriendRoomMember,
  removeConnFromRooms,
  resolveOnlineAllLastForcedSeat,
  shouldAutoConfirmDisconnectedSeat,
  shouldBotTakeoverOnDisconnect,
  validateOnlineDeputyCall,
  type CompletedMatchEntry,
  type FriendRoomGraceLike,
  type FriendRoomLike,
} from './online-room-utils.ts';

test('extractActionCardId parses string card IDs and Card objects consistently', () => {
  assert.equal(extractActionCardId('♠A'), '♠A');
  assert.equal(extractActionCardId({ id: '♥Q', suit: '♥', rank: 'Q' }), '♥Q');
  assert.equal(extractActionCardId(''), null);
  assert.equal(extractActionCardId(null), null);
  assert.equal(extractActionCardId({}), null);
});

test('buildRoundRecordKey differentiates playoff deals sharing round 10', () => {
  const r10 = buildRoundRecordKey(10, 10);
  const po1 = buildRoundRecordKey(10, 11);
  const po2 = buildRoundRecordKey(10, 12);
  assert.notEqual(r10, po1);
  assert.notEqual(po1, po2);
  assert.equal(buildRoundRecordKey(10, 11), po1);
});

test('All-Last forced seat honors requiredBidSeat from appeal-stand and avoids 流局 wording', () => {
  assert.equal(resolveOnlineAllLastForcedSeat({ requiredBidSeat: 3, bottomSeat: 4 }), 3);
  assert.equal(resolveOnlineAllLastForcedSeat({ requiredBidSeat: 0, bottomSeat: 4 }), 0);
  assert.equal(resolveOnlineAllLastForcedSeat({ requiredBidSeat: null, bottomSeat: 4 }), 4);

  const noticeRequired = buildOnlineAllLastForcedNotice({
    requiredBidSeat: 3,
    forcedSeatName: 'P4',
    customNotice: '30秒間誰も立たなかったため流局（配り直し）します。',
  });
  assert.equal(noticeRequired.includes('流局'), false);
  assert.ok(noticeRequired.includes('P4'));

  const noticeBottom = buildOnlineAllLastForcedNotice({
    requiredBidSeat: null,
    forcedSeatName: 'P5',
    customNotice: '30秒間誰も立たなかったため流局（配り直し）します。',
  });
  assert.equal(noticeBottom.includes('流局'), false);
  assert.ok(noticeBottom.includes('最下位'));
});

test('validateOnlineDeputyCall blocks discarded kitty and non-own calls during forced solo', () => {
  const discardedCheck = validateOnlineDeputyCall({
    cardId: '♣4',
    discardedKittyIds: ['♣4', '♦7'],
    ownHandIds: ['♠A', '♠J'],
    soloForced: false,
  });
  assert.equal(discardedCheck.ok, false);
  if (!discardedCheck.ok) {
    assert.equal(discardedCheck.reason, 'discarded-kitty');
  }

  const soloForcedReject = validateOnlineDeputyCall({
    cardId: '♥K',
    discardedKittyIds: ['♣4', '♦7'],
    ownHandIds: ['♠A', '♠J'],
    soloForced: true,
  });
  assert.equal(soloForcedReject.ok, false);
  if (!soloForcedReject.ok) {
    assert.equal(soloForcedReject.reason, 'solo-forced');
  }

  const soloForcedOwn = validateOnlineDeputyCall({
    cardId: '♠A',
    discardedKittyIds: ['♣4', '♦7'],
    ownHandIds: ['♠A', '♠J'],
    soloForced: true,
  });
  assert.deepEqual(soloForcedOwn, { ok: true, solo: true });

  const normalDeputy = validateOnlineDeputyCall({
    cardId: '♠A',
    discardedKittyIds: ['♣4', '♦7'],
    ownHandIds: ['♠J', '♥K'],
    soloForced: false,
  });
  assert.deepEqual(normalDeputy, { ok: true, solo: false });
});

test('removeConnFromRooms transfers host on host departure and ignores unaffected rooms', () => {
  const rooms = new Map<string, FriendRoomLike>([
    ['ROOM1', { code: 'ROOM1', host: 'c1', players: [{ id: 'c1' }, { id: 'c2' }, { id: 'c3' }] }],
    ['ROOM2', { code: 'ROOM2', host: 'c9', players: [{ id: 'c9' }] }],
  ]);

  const affected = removeConnFromRooms(rooms, 'c1');
  assert.equal(affected.length, 1);
  assert.equal(affected[0].code, 'ROOM1');
  assert.equal(affected[0].deleted, false);
  assert.equal(rooms.get('ROOM1')?.host, 'c2');
  assert.deepEqual(rooms.get('ROOM1')?.players.map(p => p.id), ['c2', 'c3']);
  assert.equal(rooms.get('ROOM2')?.host, 'c9');

  const emptyAffected = removeConnFromRooms(rooms, 'c9');
  assert.equal(emptyAffected.length, 1);
  assert.equal(emptyAffected[0].deleted, true);
  assert.equal(rooms.has('ROOM2'), false);
});

test('completedMatches recovery delivers result once per non-abandoned seat within TTL and skips abandoned/expired seats', () => {
  const now = 100_000;
  const completed = new Map<string, CompletedMatchEntry<any>>([
    [
      'M1',
      {
        expiresAt: now + 60_000,
        deliveredSeats: new Set<number>(),
        match: {
          id: 'M1',
          seats: [
            { abandoned: false, reconnectToken: 'tok-0', originalUserId: 'uid-0' },
            { abandoned: true, reconnectToken: 'tok-1', originalUserId: 'uid-1' },
          ],
        },
      },
    ],
  ]);

  const abandonedHit = findCompletedMatchSeat(completed, { matchId: 'M1', reconnectToken: 'tok-1' }, now);
  assert.equal(abandonedHit, null);

  const hit = findCompletedMatchSeat(completed, { matchId: 'M1', reconnectToken: 'tok-0' }, now);
  assert.ok(hit);
  assert.equal(hit.seatIdx, 0);
  hit.entry.deliveredSeats.add(hit.seatIdx);

  // Second attempt for already-delivered seat returns null
  assert.equal(findCompletedMatchSeat(completed, { matchId: 'M1', reconnectToken: 'tok-0' }, now), null);

  // Expired entry is pruned
  assert.equal(findCompletedMatchSeat(completed, { matchId: 'M1', uid: 'uid-0' }, now + 65_000), null);
  assert.equal(completed.has('M1'), false);
});

test('isAuctionBidLocked enforces 1000ms lock against other players after a declaration while allowing the same bidder to raise', () => {
  assert.equal(AUCTION_BID_COOLDOWN_MS, 1000);
  const t0 = 50_000;
  const auction = {
    bidLockUntil: t0 + AUCTION_BID_COOLDOWN_MS,
    lastBidSeat: 1,
    high: { player: 1 },
  };

  // Rival seats are blocked for < 1000ms
  assert.equal(isAuctionBidLocked(auction, 0, t0), true);
  assert.equal(isAuctionBidLocked(auction, 2, t0 + 999), true);

  // Same bidder is NOT locked from adjusting their own bid
  assert.equal(isAuctionBidLocked(auction, 1, t0 + 200), false);

  // At >= 1000ms, rival seats can bid again
  assert.equal(isAuctionBidLocked(auction, 0, t0 + 1000), false);
  assert.equal(isAuctionBidLocked(auction, 2, t0 + 1500), false);
});

test('Friend mode disconnects never trigger CPU takeover or auto-confirm, while Ranked mode does', () => {
  assert.equal(shouldBotTakeoverOnDisconnect('friend'), false);
  assert.equal(shouldAutoConfirmDisconnectedSeat('friend'), false);
  assert.equal(shouldBotTakeoverOnDisconnect('ranked'), true);
  assert.equal(shouldAutoConfirmDisconnectedSeat('ranked'), true);
});

test('classifyAuctionBid allows 13-level appeal sub-bids while high.num === 13 and rejects sub-bids once high.num >= 14', () => {
  // Empty auction (high.num = 12): any 13 bid is 'overtake'
  const emptyAuc = { minBid: 13, high: { num: 12, suit: '', player: -1 } };
  assert.equal(classifyAuctionBid(emptyAuc, 0, 13, '♣'), 'overtake');
  assert.equal(classifyAuctionBid(emptyAuc, 0, 13, '♠'), 'overtake');

  // Standing bid is 13♠ by seat 1
  const high13Spade = { minBid: 13, high: { num: 13, suit: '♠', player: 1 } };
  // Higher suit or higher number -> 'overtake'
  assert.equal(classifyAuctionBid(high13Spade, 0, 13, 'NT'), 'overtake');
  assert.equal(classifyAuctionBid(high13Spade, 0, 14, '♣'), 'overtake');
  // Lower or equal suit at 13 by another seat -> 'signal' (appeal only)
  assert.equal(classifyAuctionBid(high13Spade, 0, 13, '♣'), 'signal');
  assert.equal(classifyAuctionBid(high13Spade, 0, 13, '♦'), 'signal');
  assert.equal(classifyAuctionBid(high13Spade, 0, 13, '♥'), 'signal');
  assert.equal(classifyAuctionBid(high13Spade, 0, 13, '♠'), 'signal');
  // Exact self-duplicate (seat 1 re-declaring 13♠) is 'invalid', while seat 1 appealing 13♥ is 'signal'
  assert.equal(classifyAuctionBid(high13Spade, 1, 13, '♠'), 'invalid');
  assert.equal(classifyAuctionBid(high13Spade, 1, 13, '♥'), 'signal');

  // Even when high is 13NT, 13♣..13♠ are still valid 'signal' appeals because high.num === 13!
  const high13NT = { minBid: 13, high: { num: 13, suit: 'NT', player: 2 } };
  assert.equal(classifyAuctionBid(high13NT, 0, 13, '♣'), 'signal');
  assert.equal(classifyAuctionBid(high13NT, 0, 13, '♠'), 'signal');
  assert.equal(classifyAuctionBid(high13NT, 0, 14, '♣'), 'overtake');

  // Once highest bid reaches 14 (e.g. 14♦), 13 bids and lower 14 bids are 'invalid'
  const high14Diamond = { minBid: 13, high: { num: 14, suit: '♦', player: 2 } };
  assert.equal(classifyAuctionBid(high14Diamond, 0, 13, 'NT'), 'invalid');
  assert.equal(classifyAuctionBid(high14Diamond, 0, 14, '♣'), 'invalid');
  assert.equal(classifyAuctionBid(high14Diamond, 0, 14, '♦'), 'invalid');
  assert.equal(classifyAuctionBid(high14Diamond, 0, 14, '♥'), 'overtake');
});

test('friend room disconnect grace retains host and guest members until TTL expiration', () => {
  const t0 = 1_000_000;
  const rooms = new Map<string, FriendRoomGraceLike>([
    [
      'あいしてる',
      {
        code: 'あいしてる',
        host: 'conn-host-1',
        updatedAt: t0,
        players: [
          { id: 'conn-host-1', clientId: 'cli-host', username: 'Host', rating: 1000, disconnectedAt: null },
          { id: 'conn-guest-1', clientId: 'cli-guest', username: 'Guest', rating: 1000, disconnectedAt: null },
        ],
      },
    ],
  ]);

  // Brief disconnect marks host disconnected without destroying room or stealing host
  const marked = markConnDisconnectedInFriendRooms(rooms, 'conn-host-1', t0 + 1000);
  assert.equal(marked.length, 1);
  assert.equal(marked[0].deleted, false);
  assert.equal(rooms.get('あいしてる')?.players.length, 2);
  assert.equal(rooms.get('あいしてる')?.host, 'conn-host-1');
  assert.equal(rooms.get('あいしてる')?.players[0].disconnectedAt, t0 + 1000);

  // Before TTL expiry, prune keeps disconnected host
  const notYetExpired = pruneExpiredFriendRooms(rooms, t0 + FRIEND_ROOM_DISCONNECT_GRACE_MS - 1000);
  assert.equal(notYetExpired.length, 0);
  assert.equal(rooms.get('あいしてる')?.players.length, 2);

  // Host reconnects with new socket connId and matching clientId -> reclaims host & clears disconnectedAt
  const reattached = reattachFriendRoomMember(
    rooms,
    { newConnId: 'conn-host-2', clientId: 'cli-host', username: 'Host', code: 'あいしてる' },
    t0 + 10_000,
  );
  assert.ok(reattached);
  assert.equal(reattached.host, true);
  assert.equal(rooms.get('あいしてる')?.host, 'conn-host-2');
  assert.equal(rooms.get('あいしてる')?.players[0].disconnectedAt, null);

  // Guest disconnects and expires after TTL -> only expired guest is pruned
  markConnDisconnectedInFriendRooms(rooms, 'conn-guest-1', t0 + 20_000);
  const pruned = pruneExpiredFriendRooms(rooms, t0 + 20_000 + FRIEND_ROOM_DISCONNECT_GRACE_MS + 1);
  assert.equal(pruned.length, 1);
  assert.equal(pruned[0].deleted, false);
  assert.deepEqual(rooms.get('あいしてる')?.players.map(p => p.id), ['conn-host-2']);
});



