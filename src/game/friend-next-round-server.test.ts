import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import {
  buildFriendNextRoundReadyView,
  evaluateFriendNextRoundReady,
  resolveFriendSeatReadyDisplay,
  shouldTickAdvanceOnlineRoundResult,
} from './online-room-utils.ts';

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

function setupContractForRoundFinish(match: any, opts: { round?: number; matchScores?: number[] } = {}) {
  if (typeof opts.round === 'number') match.round = opts.round;
  if (opts.matchScores) match.matchScores = opts.matchScores;
  match.phase = 'play';
  match.contract = {
    nap: 0,
    suit: '♠',
    num: 13,
    bidNum: 13,
    effectiveNum: 13,
    solo: false,
    deputy: 1,
    revealedCall: true,
  };
  match.seats[0].points = 14;
  match.seats.forEach((s: any) => { s.hand = []; });
}

test('Pure helpers evaluate required seats, toggle state, disconnect preservation, abandon exclusion, and zero-human guard', () => {
  // 5 humans
  const seats5 = [0, 1, 2, 3, 4].map(() => ({ bot: false, abandoned: false, disconnected: false }));
  assert.deepEqual(evaluateFriendNextRoundReady(seats5, [true, true, true, true, false]), {
    requiredMask: [true, true, true, true, true],
    effectiveReady: [true, true, true, true, false],
    requiredCount: 5,
    readyCount: 4,
    allReady: false,
  });
  assert.equal(evaluateFriendNextRoundReady(seats5, [true, true, true, true, true]).allReady, true);

  // Humans + COM bots
  const mixSeats = [
    { bot: false, abandoned: false, disconnected: false },
    { bot: true, abandoned: false, disconnected: false },
    { bot: true, abandoned: false, disconnected: false },
    { bot: false, abandoned: false, disconnected: false },
    { bot: true, abandoned: false, disconnected: false },
  ];
  assert.deepEqual(evaluateFriendNextRoundReady(mixSeats, [true, false, false, true, false]), {
    requiredMask: [true, false, false, true, false],
    effectiveReady: [true, false, false, true, false],
    requiredCount: 2,
    readyCount: 2,
    allReady: true,
  });

  // Disconnected human remains required and keeps ready=true
  const discSeats = [
    { bot: false, abandoned: false, disconnected: false },
    { bot: false, abandoned: false, disconnected: true },
    { bot: true, abandoned: false, disconnected: false },
    { bot: true, abandoned: false, disconnected: false },
    { bot: true, abandoned: false, disconnected: false },
  ];
  assert.equal(evaluateFriendNextRoundReady(discSeats, [true, false, false, false, false]).allReady, false);
  assert.equal(evaluateFriendNextRoundReady(discSeats, [true, true, false, false, false]).allReady, true);

  // Abandoned human is excluded; 0 humans remaining never auto-advances
  const allLeft = [
    { bot: true, abandoned: true, disconnected: false },
    { bot: true, abandoned: false, disconnected: false },
    { bot: true, abandoned: false, disconnected: false },
    { bot: true, abandoned: false, disconnected: false },
    { bot: true, abandoned: false, disconnected: false },
  ];
  const zeroEval = evaluateFriendNextRoundReady(allLeft, [true, true, true, true, true]);
  assert.equal(zeroEval.requiredCount, 0);
  assert.equal(zeroEval.allReady, false);

  // View builder returns null outside friend round-result
  assert.equal(buildFriendNextRoundReadyView('ranked', 'round-result', seats5, [true, true, true, true, true]), null);
  assert.equal(buildFriendNextRoundReadyView('friend', 'result', seats5, [true, true, true, true, true]), null);
  assert.equal(buildFriendNextRoundReadyView('friend', 'play', seats5, [true, true, true, true, true]), null);
  assert.ok(buildFriendNextRoundReadyView('friend', 'round-result', seats5, [true, false, false, false, false]));

  // Tick guard never advances friend matches
  assert.equal(
    shouldTickAdvanceOnlineRoundResult({ kind: 'friend', phase: 'round-result', deadline: 0, now: 9_999_999_999_999 }),
    false,
  );
  assert.equal(
    shouldTickAdvanceOnlineRoundResult({ kind: 'friend', phase: 'round-result', deadline: 1000, now: 2000 }),
    false,
  );
  assert.equal(
    shouldTickAdvanceOnlineRoundResult({ kind: 'ranked', phase: 'round-result', deadline: 1000, now: 2000 }),
    true,
  );

  // Badge display labels
  assert.equal(resolveFriendSeatReadyDisplay({ bot: false, disconnected: false, abandoned: false }, true).label, '確認済み');
  assert.equal(resolveFriendSeatReadyDisplay({ bot: false, disconnected: false, abandoned: false }, false).label, '確認待ち');
  assert.equal(resolveFriendSeatReadyDisplay({ bot: false, disconnected: true, abandoned: false }, false).label, '切断中（復帰待ち）');
  assert.equal(resolveFriendSeatReadyDisplay({ bot: false, disconnected: true, abandoned: false }, true).label, '切断中（確認済み）');
  assert.equal(resolveFriendSeatReadyDisplay({ bot: true, disconnected: false, abandoned: false }, false).label, 'COM');
  assert.equal(resolveFriendSeatReadyDisplay({ bot: true, disconnected: false, abandoned: true }, false).label, '退出（COM代行）');
});

test('Friend 5-human match never auto-advances by timer, treats host as 1 vote, supports cancel toggle, and advances only on 5th confirmation', () => {
  resetServerState();
  // Identity RNG so Player0 (host) is seat 0 .. Player4 is seat 4
  __serverTestHooks.setSeatRngOverride((maxExclusive: number) => maxExclusive - 1);

  const sockets = [0, 1, 2, 3, 4].map(i => {
    const ws = connectClient();
    ws.emitMessage({
      type: 'join',
      mode: 'friend',
      intent: i === 0 ? 'create' : 'join',
      code: 'WAIT5',
      uid: `u5-${i}`,
      name: `P${i}`,
      rating: 1000,
    });
    return ws;
  });

  const match = Array.from(__serverTestHooks.matches.values())[0];
  setupContractForRoundFinish(match, { round: 1 });
  __serverTestHooks.onlineFinishRound(match);

  assert.equal(match.phase, 'round-result');
  assert.equal(match.deadline, 0, 'Friend round-result must have deadline 0 (no timer)');
  assert.equal(
    shouldTickAdvanceOnlineRoundResult({
      kind: match.kind,
      phase: match.phase,
      deadline: match.deadline,
      now: Date.now() + 60_000,
    }),
    false,
  );

  // Host (seat 0) presses next-round -> only 1/5, does not advance
  sockets[0].emitMessage({ type: 'game', action: { type: 'next-round' } });
  assert.equal(match.phase, 'round-result');
  assert.equal(match.round, 1);
  for (const ws of sockets) {
    const nrr = ws.lastMessage('game-state').state.nextRoundReady;
    assert.deepEqual(nrr, {
      ready: [true, false, false, false, false],
      required: [true, true, true, true, true],
      readyCount: 1,
      requiredCount: 5,
    });
  }

  // Host toggles off (cancel) -> 0/5; then 1..4 press -> 4/5, still waits
  sockets[0].emitMessage({ type: 'game', action: { type: 'next-round' } });
  assert.equal(sockets[2].lastMessage('game-state').state.nextRoundReady.readyCount, 0);

  for (const i of [1, 2, 3, 4]) {
    sockets[i].emitMessage({ type: 'game', action: { type: 'next-round' } });
  }
  assert.equal(match.phase, 'round-result');
  assert.equal(sockets[0].lastMessage('game-state').state.nextRoundReady.readyCount, 4);

  // 5th player (host) presses -> advances immediately to round 2 and clears nextRoundReady
  sockets[0].emitMessage({ type: 'game', action: { type: 'next-round' } });
  assert.equal(match.round, 2);
  assert.notEqual(match.phase, 'round-result');
  assert.equal(sockets[0].lastMessage('game-state').state.nextRoundReady, null);

  resetServerState();
});

test('Friend match with COM fill ignores COM seats and requires only all human seats', () => {
  resetServerState();
  __serverTestHooks.setSeatRngOverride((maxExclusive: number) => maxExclusive - 1);

  const ws0 = connectClient();
  ws0.emitMessage({ type: 'join', mode: 'friend', intent: 'create', code: 'COMMIX', uid: 'mix-0', name: 'H0', rating: 1000 });
  const ws1 = connectClient();
  ws1.emitMessage({ type: 'join', mode: 'friend', intent: 'join', code: 'COMMIX', uid: 'mix-1', name: 'H1', rating: 1000 });
  ws0.emitMessage({ type: 'start-now' });

  const match = Array.from(__serverTestHooks.matches.values())[0];
  setupContractForRoundFinish(match, { round: 1 });
  __serverTestHooks.onlineFinishRound(match);

  assert.equal(match.phase, 'round-result');
  assert.deepEqual(ws0.lastMessage('game-state').state.nextRoundReady, {
    ready: [false, false, false, false, false],
    required: [true, true, false, false, false],
    readyCount: 0,
    requiredCount: 2,
  });

  // Attempting next-round from a COM seat (2) is ignored
  __serverTestHooks.handleOnlineNextRoundAction(match, 2);
  assert.equal(match.phase, 'round-result');
  assert.equal(match.nextRoundReady[2], false);

  ws0.emitMessage({ type: 'game', action: { type: 'next-round' } });
  assert.equal(match.phase, 'round-result');
  assert.equal(ws1.lastMessage('game-state').state.nextRoundReady.readyCount, 1);

  ws1.emitMessage({ type: 'game', action: { type: 'next-round' } });
  assert.equal(match.round, 2);
  assert.notEqual(match.phase, 'round-result');

  resetServerState();
});

test('Disconnected/paused human blocks advance until rejoining (preserving prior ready), whereas explicit abandon exits and advances remaining ready humans; 0 humans never advances', () => {
  resetServerState();
  __serverTestHooks.setSeatRngOverride((maxExclusive: number) => maxExclusive - 1);

  const ws0 = connectClient();
  ws0.emitMessage({ type: 'join', mode: 'friend', intent: 'create', code: 'DISC', uid: 'd-0', name: 'D0', rating: 1000 });
  const ws1 = connectClient();
  ws1.emitMessage({ type: 'join', mode: 'friend', intent: 'join', code: 'DISC', uid: 'd-1', name: 'D1', rating: 1000 });
  const ws2 = connectClient();
  ws2.emitMessage({ type: 'join', mode: 'friend', intent: 'join', code: 'DISC', uid: 'd-2', name: 'D2', rating: 1000 });
  ws0.emitMessage({ type: 'start-now' });

  const match = Array.from(__serverTestHooks.matches.values())[0];
  const m1 = ws1.lastMessage('matched');
  const m2 = ws2.lastMessage('matched');
  setupContractForRoundFinish(match, { round: 1 });
  __serverTestHooks.onlineFinishRound(match);

  // D0 confirms, D2 confirms, D1 has NOT confirmed and temporarily disconnects (pause)
  ws0.emitMessage({ type: 'game', action: { type: 'next-round' } });
  ws2.emitMessage({ type: 'game', action: { type: 'next-round' } });
  ws1.emitMessage({ type: 'pause-match' });

  assert.equal(match.phase, 'round-result', 'Paused unready human still blocks progression');
  assert.equal(match.seats[1].disconnected, true);
  assert.equal(match.seats[1].abandoned, false);
  const view0AfterPause = ws0.lastMessage('game-state').state;
  assert.deepEqual(view0AfterPause.nextRoundReady, {
    ready: [true, false, true, false, false],
    required: [true, true, true, false, false],
    readyCount: 2,
    requiredCount: 3,
  });

  // Now D2 (already ready) ALSO disconnects briefly -> ready[2] must remain preserved!
  ws2.emitClose();
  assert.equal(match.nextRoundReady[2], true);

  // Reconnect D2 -> still shows ready[2] === true without re-pressing
  const ws2Re = connectClient();
  ws2Re.emitMessage({ type: 'rejoin-match', matchId: match.id, reconnectToken: m2.reconnectToken, uid: 'd-2' });
  assert.equal(ws2Re.lastMessage('game-state').state.nextRoundReady.ready[2], true);

  // D1 rejoins and presses -> now 3/3 -> transitions to round 2!
  const ws1Re = connectClient();
  ws1Re.emitMessage({ type: 'rejoin-match', matchId: match.id, reconnectToken: m1.reconnectToken, uid: 'd-1' });
  ws1Re.emitMessage({ type: 'game', action: { type: 'next-round' } });
  assert.equal(match.round, 2);

  // Round 2 finishes: D0 and D2 press, D1 explicitly abandons (leave-room) -> remaining 2/2 are ready -> immediately transitions to round 3!
  setupContractForRoundFinish(match, { round: 2 });
  __serverTestHooks.onlineFinishRound(match);
  ws0.emitMessage({ type: 'game', action: { type: 'next-round' } });
  ws2Re.emitMessage({ type: 'game', action: { type: 'next-round' } });
  assert.equal(match.phase, 'round-result');

  ws1Re.emitMessage({ type: 'leave-room' });
  assert.equal(match.seats[1].abandoned, true);
  assert.equal(match.round, 3, 'Abandoning unready seat when remaining humans are ready must immediately advance round');

  // Round 3 finishes: all remaining humans abandon -> 0 required humans -> must NOT advance unattended!
  setupContractForRoundFinish(match, { round: 3 });
  __serverTestHooks.onlineFinishRound(match);
  ws0.emitMessage({ type: 'leave-room' });
  ws2Re.emitMessage({ type: 'leave-room' });
  assert.equal(match.round, 3);
  assert.equal(match.phase, 'round-result');

  resetServerState();
});

test('Friend playoff transition waits for all humans; Final result has null nextRoundReady; Ranked preserves 6.5s timer and single-press finish', () => {
  resetServerState();
  __serverTestHooks.setSeatRngOverride((maxExclusive: number) => maxExclusive - 1);

  // 1) Friend playoff at round 10 bottom tie
  const f0 = connectClient();
  f0.emitMessage({ type: 'join', mode: 'friend', intent: 'create', code: 'POFRIEND', uid: 'po-0', name: 'F0', rating: 1000 });
  const f1 = connectClient();
  f1.emitMessage({ type: 'join', mode: 'friend', intent: 'join', code: 'POFRIEND', uid: 'po-1', name: 'F1', rating: 1000 });
  f0.emitMessage({ type: 'start-now' });
  const fMatch = Array.from(__serverTestHooks.matches.values())[0];

  // Scores create a guaranteed bottom tie at round 10 (all equal after scoreChanges -> tie!)
  fMatch.round = 10;
  fMatch.matchScores = [0, 0, 0, 0, 0];
  fMatch.contract = { nap: 0, suit: '♠', num: 13, bidNum: 13, effectiveNum: 13, solo: false, deputy: 1, revealedCall: true };
  // Give nap+deputy +0? Wait: force bottom tie via scores where after delta two bottom seats tie:
  // If nap=0 & deputy=1 win 13 (+20,+20? no let's just check exact tie scores):
  // Let's check: round 10, mult 1 -> stake 2: nap (+4? no stake=2: unit=2, nap=2*2=4, deputy=2, allies=-2):
  // Choose matchScores = [0, 0, -10, -10, 10] -> after round: [4, 2, -12, -12, 8] -> seats 2 & 3 tie at -12!
  fMatch.matchScores = [0, 0, -10, -10, 10];
  fMatch.seats[0].points = 13;
  fMatch.seats.forEach((s: any) => { s.hand = []; });
  __serverTestHooks.onlineFinishRound(fMatch);

  assert.equal(fMatch.phase, 'round-result');
  assert.equal(fMatch.playoff, true);
  assert.equal(fMatch.deadline, 0);
  assert.ok(f0.lastMessage('game-state').state.nextRoundReady);

  f0.emitMessage({ type: 'game', action: { type: 'next-round' } });
  assert.equal(fMatch.phase, 'round-result', '1/2 ready must wait before entering playoff deal');
  f1.emitMessage({ type: 'game', action: { type: 'next-round' } });
  assert.equal(fMatch.round, 10);
  assert.equal(fMatch.playoff, true);
  assert.notEqual(fMatch.phase, 'round-result');

  // Now finish playoff without tie -> phase === 'result', nextRoundReady === null
  setupContractForRoundFinish(fMatch, { round: 10, matchScores: [20, 10, 5, 0, -20] });
  __serverTestHooks.onlineFinishRound(fMatch);
  assert.equal(fMatch.phase, 'result');
  assert.equal(f0.lastMessage('game-state').state.nextRoundReady, null);

  // 2) Ranked preserves 6.5s deadline + single-press immediate completion
  resetServerState();
  const rSockets = [0, 1, 2, 3, 4].map(i => {
    const ws = connectClient();
    ws.emitMessage({ type: 'join', mode: 'ranked', uid: `rk-${i}`, name: `R${i}`, rating: 1000 });
    return ws;
  });
  const rMatch = Array.from(__serverTestHooks.matches.values())[0];
  setupContractForRoundFinish(rMatch, { round: 1 });
  const before = Date.now();
  __serverTestHooks.onlineFinishRound(rMatch);

  assert.equal(rMatch.phase, 'round-result');
  assert.ok(rMatch.deadline >= before + 6000, 'Ranked must keep ~6.5s auto-advance deadline');
  assert.equal(rSockets[0].lastMessage('game-state').state.nextRoundReady, null);
  assert.equal(
    shouldTickAdvanceOnlineRoundResult({ kind: rMatch.kind, phase: rMatch.phase, deadline: rMatch.deadline, now: rMatch.deadline }),
    true,
  );

  // Single player pressing next-round accelerates deadline to now
  rSockets[2].emitMessage({ type: 'game', action: { type: 'next-round' } });
  assert.ok(rMatch.deadline <= Date.now());
  assert.equal(
    shouldTickAdvanceOnlineRoundResult({ kind: rMatch.kind, phase: rMatch.phase, deadline: rMatch.deadline, now: Date.now() }),
    true,
  );

  resetServerState();
});
