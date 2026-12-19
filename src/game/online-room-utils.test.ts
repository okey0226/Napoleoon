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
  shuffleSeats,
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

import {
  buildFriendLobbyPayload,
  joinOrCreateFriendRoom,
  shouldAutoStartFriendRoom,
} from './online-room-utils.ts';

test('friend room disconnect grace retains members until TTL expiration and hands off host to earliest connected joiner', () => {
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

  // Host disconnects while Guest is connected -> host transfers to earliest connected joiner
  const marked = markConnDisconnectedInFriendRooms(rooms, 'conn-host-1', t0 + 1000);
  assert.equal(marked.length, 1);
  assert.equal(marked[0].deleted, false);
  assert.equal(rooms.get('あいしてる')?.players.length, 2);
  assert.equal(rooms.get('あいしてる')?.host, 'conn-guest-1');
  assert.equal(rooms.get('あいしてる')?.players[0].disconnectedAt, t0 + 1000);

  // Before TTL expiry, prune keeps disconnected original host
  const notYetExpired = pruneExpiredFriendRooms(rooms, t0 + FRIEND_ROOM_DISCONNECT_GRACE_MS - 1000);
  assert.equal(notYetExpired.length, 0);
  assert.equal(rooms.get('あいしてる')?.players.length, 2);

  // Original host reconnects with new socket connId and matching clientId -> reattaches cleanly as connected member
  const reattached = reattachFriendRoomMember(
    rooms,
    { newConnId: 'conn-host-2', clientId: 'cli-host', username: 'Host', code: 'あいしてる' },
    t0 + 10_000,
  );
  assert.ok(reattached);
  assert.equal(rooms.get('あいしてる')?.players[0].id, 'conn-host-2');
  assert.equal(rooms.get('あいしてる')?.players[0].disconnectedAt, null);

  // Current host (Guest) disconnects and expires after TTL -> host transfers back to remaining connected member (Host)
  markConnDisconnectedInFriendRooms(rooms, 'conn-guest-1', t0 + 20_000);
  assert.equal(rooms.get('あいしてる')?.host, 'conn-host-2');
  const pruned = pruneExpiredFriendRooms(rooms, t0 + 20_000 + FRIEND_ROOM_DISCONNECT_GRACE_MS + 1);
  assert.equal(pruned.length, 1);
  assert.equal(pruned[0].deleted, false);
  assert.deepEqual(rooms.get('あいしてる')?.players.map(p => p.id), ['conn-host-2']);
});

test('Change C TDD: full 5/5 room rejects 6th joiner without evicting prior room', () => {
  const rooms = new Map<string, FriendRoomGraceLike>([
    [
      'FULL5',
      {
        code: 'FULL5',
        host: 'p1',
        players: [1, 2, 3, 4, 5].map(n => ({
          id: `p${n}`,
          clientId: `cli-${n}`,
          username: `Player${n}`,
          disconnectedAt: null,
        })),
      },
    ],
    [
      'OTHER',
      {
        code: 'OTHER',
        host: 'p6',
        players: [{ id: 'p6', clientId: 'cli-6', username: 'Player6', disconnectedAt: null }],
      },
    ],
  ]);

  const res = joinOrCreateFriendRoom(
    rooms,
    {
      intent: 'join',
      code: 'FULL5',
      connId: 'p6',
      clientId: 'cli-6',
      username: 'Player6',
    },
    () => 'NEW123',
  );
  assert.equal(res.ok, false);
  if (!res.ok) {
    assert.equal(res.reason, 'full');
  }
  assert.equal(rooms.get('FULL5')?.players.length, 5);
  // Prior room OTHER must remain intact!
  assert.deepEqual(rooms.get('OTHER')?.players.map(p => p.id), ['p6']);
});

test('Change C TDD: join intent to non-existent room fails with not-found and does not create phantom room or drop prior room', () => {
  const rooms = new Map<string, FriendRoomGraceLike>([
    [
      'EXIST',
      {
        code: 'EXIST',
        host: 'p1',
        players: [{ id: 'p1', clientId: 'cli-1', username: 'Alice', disconnectedAt: null }],
      },
    ],
  ]);

  const res = joinOrCreateFriendRoom(
    rooms,
    {
      intent: 'join',
      code: 'NOPE99',
      connId: 'p1',
      clientId: 'cli-1',
      username: 'Alice',
    },
    () => 'GEN999',
  );
  assert.equal(res.ok, false);
  if (!res.ok) {
    assert.equal(res.reason, 'not-found');
  }
  assert.equal(rooms.has('NOPE99'), false);
  assert.equal(rooms.get('EXIST')?.players.length, 1);
});

test('Change C TDD: create intent fails cleanly if non-member targets an existing room code', () => {
  const rooms = new Map<string, FriendRoomGraceLike>([
    [
      'DUP1',
      {
        code: 'DUP1',
        host: 'p1',
        players: [{ id: 'p1', clientId: 'cli-1', username: 'Host', disconnectedAt: null }],
      },
    ],
  ]);

  const res = joinOrCreateFriendRoom(
    rooms,
    {
      intent: 'create',
      code: 'DUP1',
      connId: 'p2',
      clientId: 'cli-2',
      username: 'Intruder',
    },
    () => 'GEN999',
  );
  assert.equal(res.ok, false);
  if (!res.ok) {
    assert.equal(res.reason, 'already-exists');
  }
  assert.equal(rooms.get('DUP1')?.players.length, 1);
});

test('Change C TDD: 5/5 room with a disconnected member blocks auto-start, rejects 6th stranger, and auto-starts upon reconnect', () => {
  const rooms = new Map<string, FriendRoomGraceLike>([
    [
      'GHOST5',
      {
        code: 'GHOST5',
        host: 'p1',
        players: [
          { id: 'p1', clientId: 'c1', username: 'P1', disconnectedAt: null },
          { id: 'p2', clientId: 'c2', username: 'P2', disconnectedAt: null },
          { id: 'p3', clientId: 'c3', username: 'P3', disconnectedAt: null },
          { id: 'p4', clientId: 'c4', username: 'P4', disconnectedAt: null },
          { id: 'p5-old', clientId: 'c5', username: 'P5', disconnectedAt: 12345 },
        ],
      },
    ],
  ]);

  assert.equal(shouldAutoStartFriendRoom(rooms.get('GHOST5')!), false);

  const stranger = joinOrCreateFriendRoom(
    rooms,
    { intent: 'join', code: 'GHOST5', connId: 'p6', clientId: 'c6', username: 'P6' },
    () => 'X',
  );
  assert.equal(stranger.ok, false);
  if (!stranger.ok) {
    assert.equal(stranger.reason, 'full-with-disconnected');
  }

  // Disconnected member P5 reconnects -> all 5 connected -> ready to auto-start!
  const rejoined = joinOrCreateFriendRoom(
    rooms,
    { intent: 'join', code: 'GHOST5', connId: 'p5-new', clientId: 'c5', username: 'P5' },
    () => 'X',
  );
  assert.equal(rejoined.ok, true);
  assert.equal(shouldAutoStartFriendRoom(rooms.get('GHOST5')!), true);
});

test('Change C TDD: buildFriendLobbyPayload includes member connection status without leaking uid or clientId', () => {
  const room: FriendRoomGraceLike = {
    code: 'TEST1',
    host: 'conn-1',
    players: [
      { id: 'conn-1', authUserId: 'secret-uid-1', clientId: 'cli-secret-1', username: 'HostSan', disconnectedAt: null },
      { id: 'conn-2', authUserId: 'secret-uid-2', clientId: 'cli-secret-2', username: 'WaitSan', disconnectedAt: 5000 },
    ],
  };

  const payload = buildFriendLobbyPayload(room, 'conn-1');
  assert.equal(payload.type, 'friend-lobby');
  assert.equal(payload.code, 'TEST1');
  assert.equal(payload.count, 2);
  assert.equal(payload.connectedCount, 1);
  assert.equal(payload.host, true);
  assert.deepEqual(payload.members, [
    { name: 'HostSan', connected: true, host: true },
    { name: 'WaitSan', connected: false, host: false },
  ]);
  const serialized = JSON.stringify(payload);
  assert.equal(serialized.includes('secret-uid'), false);
  assert.equal(serialized.includes('cli-secret'), false);
  assert.equal(serialized.includes('conn-1'), false);
});

test('shuffleSeats executes Fisher-Yates deterministically, preserves exact permutation, and never mutates input', () => {
  const input = ['A', 'B', 'C', 'D', 'E'] as const;
  const snapshot = [...input];

  // Fixed draws for i = 4, 3, 2, 1: [0, 1, 0, 0] -> ['D', 'C', 'E', 'B', 'A']
  const draws = [0, 1, 0, 0];
  let idx = 0;
  const out = shuffleSeats(input, (maxExclusive) => {
    const val = draws[idx++];
    assert.ok(val < maxExclusive);
    return val;
  });

  assert.deepEqual(out, ['D', 'C', 'E', 'B', 'A']);
  assert.deepEqual(input, snapshot, 'Input array must never be mutated');

  // Verify permutation invariant (exact multiset match, no missing or duplicated entries)
  for (const sequence of [
    [0, 0, 0, 0],
    [4, 3, 2, 1],
    [2, 1, 2, 0],
    [1, 2, 0, 1],
  ]) {
    let k = 0;
    const seq = sequence;
    const perm: string[] = shuffleSeats(input, () => seq[k++]);
    assert.equal(perm.length, input.length);
    assert.deepEqual([...perm].sort(), [...input].sort());
  }

  // Default RNG also returns a valid permutation of all 5 elements
  const defOut = shuffleSeats(input);
  assert.equal(defOut.length, 5);
  assert.deepEqual([...defOut].sort(), [...input].sort());
  assert.deepEqual(input, snapshot);
});
