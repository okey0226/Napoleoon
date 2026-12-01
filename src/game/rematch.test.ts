import test from 'node:test';
import assert from 'node:assert/strict';
import {
  REMATCH_GROUP_TTL_MS,
  canGroupRequeueRanked,
  canHostForceStartFriendRematch,
  createRematchGroup,
  getReadyConnectedMembers,
  markMemberReturnedToLobby,
  markRematchMemberDisconnected,
  pruneExpiredRematchGroups,
  reattachRematchMemberByUid,
  serializeRematchView,
  setMemberRematchStatus,
  shouldAutoStartRematch,
} from './rematch.ts';

function makeFiveSeats() {
  return [0, 1, 2, 3, 4].map(seat => ({
    seat,
    connId: `c${seat}`,
    authUserId: `u${seat}`,
    username: `P${seat}`,
    rating: 1000 + seat * 10,
    bot: false,
  }));
}

test('ranked rematch group retains all 5 players across instant lobby return and auto-starts when all 5 are ready', () => {
  const group = createRematchGroup({
    groupId: 'M-1',
    sourceMatchId: 'M-1',
    mode: 'ranked',
    code: null,
    seats: makeFiveSeats(),
    now: 1000,
  });
  assert.ok(group);
  assert.equal(group.members.length, 5);
  assert.equal(group.hostSeat, 0);

  // Player 0 returns to lobby immediately -> still retained in rematch group
  assert.equal(markMemberReturnedToLobby(group, { connId: 'c0' }, 2000), true);
  const view0 = serializeRematchView(group, { connId: 'c0' });
  assert.ok(view0);
  assert.equal(view0.myInLobby, true);
  assert.equal(view0.activeCount, 5);
  assert.equal(view0.readyCount, 0);

  // First 4 players ready -> not auto-starting yet
  for (let i = 0; i < 4; i++) {
    setMemberRematchStatus(group, { connId: `c${i}` }, 'ready', 3000 + i);
  }
  assert.equal(shouldAutoStartRematch(group), false);
  assert.equal(getReadyConnectedMembers(group).length, 4);

  // 5th player ready -> instant auto-start for exact same 5 players
  setMemberRematchStatus(group, { connId: 'c4' }, 'ready', 4000);
  assert.equal(shouldAutoStartRematch(group), true);
  assert.equal(getReadyConnectedMembers(group).length, 5);
});

test('ranked rematch group allows remaining ready players to requeue together if someone leaves', () => {
  const group = createRematchGroup({
    groupId: 'M-2',
    sourceMatchId: 'M-2',
    mode: 'ranked',
    code: null,
    seats: makeFiveSeats(),
    now: 1000,
  })!;

  setMemberRematchStatus(group, { connId: 'c0' }, 'left', 2000);
  // Host transfers cleanly from seat 0 to seat 1
  assert.equal(group.hostSeat, 1);
  assert.equal(serializeRematchView(group, { connId: 'c0' }), null);

  setMemberRematchStatus(group, { connId: 'c1' }, 'ready', 2500);
  setMemberRematchStatus(group, { connId: 'c2' }, 'ready', 2600);
  assert.equal(shouldAutoStartRematch(group), false);
  assert.equal(canGroupRequeueRanked(group, 1), true);
  assert.equal(canGroupRequeueRanked(group, 3), false); // not ready and not host
});

test('friend rematch group preserves room code, auto-starts when all active humans ready, and supports host COM-fill start', () => {
  const group = createRematchGroup({
    groupId: 'M-3',
    sourceMatchId: 'M-3',
    mode: 'friend',
    code: 'HOKUDAI',
    seats: [
      { seat: 0, connId: 'c0', authUserId: 'u0', username: 'Host', rating: 1100, bot: false },
      { seat: 1, connId: 'c1', authUserId: null, username: 'Guest', rating: 1000, bot: false },
      { seat: 2, connId: null, authUserId: null, username: 'COM1', rating: 1000, bot: true },
      { seat: 3, connId: null, authUserId: null, username: 'COM2', rating: 1000, bot: true },
      { seat: 4, connId: null, authUserId: null, username: 'COM3', rating: 1000, bot: true },
    ],
    now: 1000,
  })!;

  assert.equal(group.code, 'HOKUDAI');
  assert.equal(group.members.length, 2);

  // Only host ready -> host can force-start with COM fill, not auto-start yet
  setMemberRematchStatus(group, { connId: 'c0' }, 'ready', 1500);
  assert.equal(canHostForceStartFriendRematch(group, 0), true);
  assert.equal(canHostForceStartFriendRematch(group, 1), false);
  assert.equal(shouldAutoStartRematch(group), false);

  // Second human readies -> auto-start triggers!
  setMemberRematchStatus(group, { connId: 'c1' }, 'ready', 1800);
  assert.equal(shouldAutoStartRematch(group), true);
});

test('rematch group handles mobile disconnect/reattach and TTL pruning cleanly', () => {
  const group = createRematchGroup({
    groupId: 'M-4',
    sourceMatchId: 'M-4',
    mode: 'ranked',
    code: null,
    seats: makeFiveSeats(),
    now: 1000,
  })!;

  markRematchMemberDisconnected(group, 'c2');
  assert.equal(group.members[2].connId, null);
  const reattached = reattachRematchMemberByUid(group, 'u2', 'c2-new', 2000);
  assert.ok(reattached);
  assert.equal(reattached.connId, 'c2-new');

  const map = new Map([[group.groupId, group]]);
  assert.deepEqual(pruneExpiredRematchGroups(map, 2000 + REMATCH_GROUP_TTL_MS - 1), []);
  assert.deepEqual(pruneExpiredRematchGroups(map, 2000 + REMATCH_GROUP_TTL_MS + 1), ['M-4']);
  assert.equal(map.size, 0);
});
