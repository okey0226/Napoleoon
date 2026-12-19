import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createMatchState } from './engine.ts';

process.env.NAPOLEON_TEST_SKIP_LISTEN = '1';

const { __serverTestHooks } = await import('../../server.ts');

class FakeWs extends EventEmitter {
  sent: any[] = [];
  closed = false;

  send(raw: string) {
    this.sent.push(JSON.parse(raw));
  }

  ping() {}
  terminate() {
    this.closed = true;
  }

  emitMessage(payload: unknown) {
    this.emit('message', Buffer.from(JSON.stringify(payload), 'utf8'));
  }

  emitClose() {
    this.emit('close');
  }

  lastMessage(type: string) {
    for (let i = this.sent.length - 1; i >= 0; i--) {
      if (this.sent[i]?.type === type) return this.sent[i];
    }
    return null;
  }

  clearMessages() {
    this.sent.length = 0;
  }
}

function connectClient(): FakeWs {
  const ws = new FakeWs();
  __serverTestHooks.wss.emit('connection', ws);
  return ws;
}

function resetServerState() {
  for (const conn of Array.from(__serverTestHooks.conns.values())) {
    try {
      (conn.ws as any)?.terminate?.();
    } catch {}
  }
  __serverTestHooks.conns.clear();
  __serverTestHooks.queues.ranked.length = 0;
  __serverTestHooks.friendRooms.clear();
  __serverTestHooks.matches.clear();
  __serverTestHooks.connMatch.clear();
  __serverTestHooks.rematchGroups.clear();
  __serverTestHooks.setSeatRngOverride(null);
}

/** Builds a cyclic-shift / deterministic Fisher-Yates RNG from fixed draws for 5 elements (i=4..1). */
function makeFixedRng(draws: number[]) {
  let idx = 0;
  return (maxExclusive: number) => {
    const val = draws[idx] ?? (maxExclusive - 1);
    idx += 1;
    return ((val % maxExclusive) + maxExclusive) % maxExclusive;
  };
}

test('Friend room 5-player auto-start shuffles entry order even when host moves off seat 0, keeps client/server views consistent, reconnects to same seat, and stays fixed across rounds', () => {
  resetServerState();
  // [A, B, C, D, E] -> Fisher-Yates i=4(0)->[E,B,C,D,A], i=3(1)->[E,D,C,B,A], i=2(0)->[C,D,E,B,A], i=1(0)->[D,C,E,B,A]
  // So host A (entry 0) moves to seat 4!
  __serverTestHooks.setSeatRngOverride(makeFixedRng([0, 1, 0, 0]));

  const names = ['AliceHost', 'Bob', 'Carol', 'Dave', 'Eve'];
  const ratings = [1250, 1180, 1090, 1020, 990];
  const sockets = names.map((name, i) => {
    const ws = connectClient();
    ws.emitMessage({
      type: 'join',
      mode: 'friend',
      intent: i === 0 ? 'create' : 'join',
      code: 'ROOMSHUFFLE',
      uid: `uid-friend-${i}`,
      name,
      rating: ratings[i],
    });
    return ws;
  });

  // Lobby stayed un-misleading (host created room) until 5th joined and match began
  assert.equal(__serverTestHooks.matches.size, 1);
  const match = Array.from(__serverTestHooks.matches.values())[0];
  const actualOrder = match.seats.map((s: any) => s.player.username);
  assert.deepEqual(actualOrder, ['Dave', 'Carol', 'Eve', 'Bob', 'AliceHost']);
  assert.notDeepEqual(actualOrder, names);

  const expectedSeatByUser: Record<string, number> = {
    Dave: 0,
    Carol: 1,
    Eve: 2,
    Bob: 3,
    AliceHost: 4,
  };

  // Verify every client's `matched.seat`, `matched.players`, `game-state.you`, `game-state.state.players`, and relative bottom-center `(idx - mySeat + 5) % 5 === 0`
  sockets.forEach((ws, i) => {
    const name = names[i];
    const expectedSeat = expectedSeatByUser[name];
    const matched = ws.lastMessage('matched');
    const gs = ws.lastMessage('game-state');
    assert.ok(matched, `matched missing for ${name}`);
    assert.ok(gs, `game-state missing for ${name}`);
    assert.equal(matched.seat, expectedSeat);
    assert.equal(gs.you, expectedSeat);
    assert.deepEqual(
      matched.players.map((p: any) => p.username),
      ['Dave', 'Carol', 'Eve', 'Bob', 'AliceHost'],
    );
    assert.deepEqual(
      gs.state.players.map((p: any) => ({ name: p.name, rating: p.rating, bot: p.bot })),
      [
        { name: 'Dave', rating: 1020, bot: false },
        { name: 'Carol', rating: 1090, bot: false },
        { name: 'Eve', rating: 990, bot: false },
        { name: 'Bob', rating: 1180, bot: false },
        { name: 'AliceHost', rating: 1250, bot: false },
      ],
    );
    // GameTable relative seat placement places own seat at 0 (bottom-center)
    assert.equal((matched.seat - gs.you + 5) % 5, 0);
  });

  // Host (AliceHost, now seat 4!) disconnects and rejoins -> must return to seat 4 without re-shuffling!
  const hostMatched = sockets[0].lastMessage('matched');
  sockets[0].emitClose();
  const reconnectedHostWs = connectClient();
  reconnectedHostWs.emitMessage({
    type: 'rejoin-match',
    matchId: match.id,
    reconnectToken: hostMatched.reconnectToken,
    uid: 'uid-friend-0',
  });
  const rejoinMatched = reconnectedHostWs.lastMessage('matched');
  const rejoinGs = reconnectedHostWs.lastMessage('game-state');
  assert.equal(rejoinMatched.seat, 4);
  assert.equal(rejoinGs.you, 4);
  assert.equal(rejoinMatched.rejoined, true);
  assert.deepEqual(
    match.seats.map((s: any) => s.player.username),
    ['Dave', 'Carol', 'Eve', 'Bob', 'AliceHost'],
  );

  // Advancing to Round 2 (`dealOnline`) keeps exact same seat order
  match.round = 2;
  __serverTestHooks.dealOnline(match);
  __serverTestHooks.publishOnline(match);
  assert.deepEqual(
    match.seats.map((s: any) => s.player.username),
    ['Dave', 'Carol', 'Eve', 'Bob', 'AliceHost'],
  );
  assert.equal(reconnectedHostWs.lastMessage('game-state').you, 4);

  resetServerState();
});

test('Friend room start-now shuffles COM fill seats with humans (not pinned at tail) with unique COM names', () => {
  resetServerState();
  // [Host, Guest, COM 2, COM 3, COM 4] -> shuffle with draws [1, 2, 0, 1] ->
  // i=4,j=1: [Host, COM 4, COM 2, COM 3, Guest]
  // i=3,j=2: [Host, COM 4, COM 3, COM 2, Guest]
  // i=2,j=0: [COM 3, COM 4, Host, COM 2, Guest]
  // i=1,j=1: [COM 3, COM 4, Host, COM 2, Guest]
  __serverTestHooks.setSeatRngOverride(makeFixedRng([1, 2, 0, 1]));

  const wsHost = connectClient();
  wsHost.emitMessage({ type: 'join', mode: 'friend', intent: 'create', code: 'NOWTEST', uid: 'u-h', name: 'RoomHost', rating: 1100 });
  const wsGuest = connectClient();
  wsGuest.emitMessage({ type: 'join', mode: 'friend', intent: 'join', code: 'NOWTEST', uid: 'u-g', name: 'RoomGuest', rating: 1050 });

  wsHost.emitMessage({ type: 'start-now' });

  assert.equal(__serverTestHooks.matches.size, 1);
  const match = Array.from(__serverTestHooks.matches.values())[0];
  const usernames = match.seats.map((s: any) => s.player.username);
  assert.deepEqual(usernames, ['COM 3', 'COM 4', 'RoomHost', 'COM 2', 'RoomGuest']);
  assert.equal(new Set(usernames).size, 5, 'COM and human display names must have zero duplicates');
  assert.equal(match.seats[0].bot, true);
  assert.equal(match.seats[1].bot, true);
  assert.equal(match.seats[2].bot, false);
  assert.equal(wsHost.lastMessage('matched').seat, 2);
  assert.equal(wsGuest.lastMessage('matched').seat, 4);
  assert.equal(wsHost.lastMessage('game-state').you, 2);
  assert.equal(wsGuest.lastMessage('game-state').you, 4);

  resetServerState();
});

test('Ranked queue matches first 5 players, shuffles their seats off queue order, and leaves 6th in queue', () => {
  resetServerState();
  // [Q0, Q1, Q2, Q3, Q4] -> fixed draws [2, 0, 1, 0]:
  // i=4,j=2: [Q0, Q1, Q4, Q3, Q2]
  // i=3,j=0: [Q3, Q1, Q4, Q0, Q2]
  // i=2,j=1: [Q3, Q4, Q1, Q0, Q2]
  // i=1,j=0: [Q4, Q3, Q1, Q0, Q2]
  __serverTestHooks.setSeatRngOverride(makeFixedRng([2, 0, 1, 0]));

  const rankedWs: FakeWs[] = [];
  for (let i = 0; i < 6; i++) {
    const ws = connectClient();
    ws.emitMessage({
      type: 'join',
      mode: 'ranked',
      uid: `ranked-uid-${i}`,
      name: `Ranked${i}`,
      rating: 1000 + i * 25,
    });
    rankedWs.push(ws);
  }

  assert.equal(__serverTestHooks.matches.size, 1);
  assert.equal(__serverTestHooks.queues.ranked.length, 1);
  assert.equal(__serverTestHooks.queues.ranked[0].username, 'Ranked5');

  const match = Array.from(__serverTestHooks.matches.values())[0];
  assert.deepEqual(
    match.seats.map((s: any) => s.player.username),
    ['Ranked4', 'Ranked3', 'Ranked1', 'Ranked0', 'Ranked2'],
  );
  assert.equal(rankedWs[0].lastMessage('matched').seat, 3);
  assert.equal(rankedWs[4].lastMessage('matched').seat, 0);
  assert.equal(rankedWs[5].lastMessage('matched'), null);

  resetServerState();
});

test('Rematch preserves old host permission in lobby and re-shuffles seats cleanly for the new match', () => {
  resetServerState();
  // First match: [P0, P1, P2, P3, P4] -> draws [0, 1, 0, 0] -> [P3, P2, P4, P1, P0] (P0 at seat 4)
  __serverTestHooks.setSeatRngOverride(makeFixedRng([0, 1, 0, 0]));

  const sockets = [0, 1, 2, 3, 4].map(i => {
    const ws = connectClient();
    ws.emitMessage({
      type: 'join',
      mode: 'friend',
      intent: i === 0 ? 'create' : 'join',
      code: 'REMATCHSHUFFLE',
      uid: `rm-uid-${i}`,
      name: `Player${i}`,
      rating: 1000 + i * 10,
    });
    return ws;
  });

  const firstMatch = Array.from(__serverTestHooks.matches.values())[0];
  assert.deepEqual(
    firstMatch.seats.map((s: any) => s.player.username),
    ['Player3', 'Player2', 'Player4', 'Player1', 'Player0'],
  );

  // Settle round 10 cleanly with unique bottom score (no bottom tie playoff) so rematchGroup is created
  firstMatch.round = 10;
  firstMatch.matchScores = [20, 10, 5, -5, -20];
  firstMatch.contract = {
    nap: 0,
    suit: '♠',
    num: 13,
    bidNum: 13,
    effectiveNum: 13,
    solo: false,
    deputy: 1,
    revealedCall: true,
  };
  firstMatch.seats[0].points = 14;
  __serverTestHooks.onlineFinishRound(firstMatch);

  const rematchGroup = __serverTestHooks.rematchGroups.get(firstMatch.id);
  assert.ok(rematchGroup, 'rematch group must exist after round 10');
  // In firstMatch, seat 0 was Player3 (first connected member -> hostSeat === 0)
  assert.equal(rematchGroup.hostSeat, 0);

  // Non-host trying rematch-start-now is ignored; only Player3 (hostSeat=0) has host force-start permission
  sockets[0].clearMessages();
  sockets[3].clearMessages();
  sockets[0].emitMessage({ type: 'rematch-ready', ready: true });
  // Non-host (Player0, seat 4) cannot force start
  sockets[0].emitMessage({ type: 'rematch-start-now' });
  assert.equal(__serverTestHooks.matches.size, 0);

  // Second match RNG: [P0, P1, P2, P3, P4] in rematch ready order -> draws [1, 0, 1, 1]
  // Note: launchRematchFromGroup passes readyMembers in rematchGroup order ([P3, P2, P4, P1, P0]) -> draws [0, 0, 0, 0] cyclic shift!
  // Let's use draws [1, 1, 1, 1]:
  // input=[P3,P2,P4,P1,P0]: i=4,j=1->[P3,P0,P4,P1,P2]; i=3,j=1->[P3,P1,P4,P0,P2]; i=2,j=1->[P3,P4,P1,P0,P2]; i=1,j=1->[P3,P4,P1,P0,P2]
  __serverTestHooks.setSeatRngOverride(makeFixedRng([1, 1, 1, 1]));

  // Mark remaining ready -> auto-starts second match! (Wait: host first + others so host also tested)
  sockets.slice(1).forEach(ws => ws.emitMessage({ type: 'rematch-ready', ready: true }));

  assert.equal(__serverTestHooks.matches.size, 1);
  const secondMatch = Array.from(__serverTestHooks.matches.values())[0];
  const secondOrder = secondMatch.seats.map((s: any) => s.player.username);
  assert.deepEqual(secondOrder, ['Player3', 'Player4', 'Player1', 'Player0', 'Player2']);
  assert.notDeepEqual(secondOrder, ['Player3', 'Player2', 'Player4', 'Player1', 'Player0']);

  // All 5 sockets receive new matched seat matching new order
  assert.equal(sockets[0].lastMessage('matched').seat, 3); // Player0 moved from seat 4 -> seat 3
  assert.equal(sockets[1].lastMessage('matched').seat, 2); // Player1 moved from seat 3 -> seat 2

  resetServerState();
});

test('Local COM match preserves seat 0 for human player', () => {
  const comState = createMatchState(['あなた', 'COM 1', 'COM 2', 'COM 3', 'COM 4'], [false, true, true, true, true]);
  assert.equal(comState.players[0].bot, false);
  assert.equal(comState.players[0].name, 'あなた');
  assert.deepEqual(
    comState.players.slice(1).map(p => p.bot),
    [true, true, true, true],
  );
});
