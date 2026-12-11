import test from 'node:test';
import assert from 'node:assert/strict';
import {
  GUEST_COM_STATS_KEY,
  LEGACY_GUEST_COM_STATS_KEY,
  computeUnuploadedPastGames,
  enqueuePendingOutcome,
  enqueuePendingPastGame,
  loadDurablePendingOutcomes,
  loadLocalGuestComStatsSync,
  normalizePastGamesList,
  parseImportedPastGamesJson,
  removePendingOutcome,
  removePendingPastGame,
  saveDurablePendingOutcomes,
} from './durableStorage.ts';
import { COM_RATING_SEASON } from './profileHelpers.ts';
import type { PastGameRecord } from '../types/app.ts';

function makeGame(id: string, endedAt: number, ownerUid?: string): PastGameRecord {
  return {
    id,
    endedAt,
    mode: 'com',
    scores: [10, 0, -3, -3, -4],
    playerNames: ['You', 'COM2', 'COM3', 'COM4', 'COM5'],
    mySeat: 0,
    myPlacement: 1,
    ratingDelta: 18.5,
    rounds: [
      {
        round: 1,
        nap: 0,
        deputy: 2,
        num: 14,
        suit: '♠',
        solo: false,
        made: true,
        points: 15,
        myRole: 'napoleon',
        myWon: true,
      },
    ],
    ...(ownerUid ? { ownerUid } : {}),
  };
}

test('normalizePastGamesList retains up to 2000 games sorted newest-first and keeps full detail on latest 3', () => {
  const many = Array.from({ length: 65 }, (_, i) => makeGame(`g-${i}`, 1000 + i));
  const list = normalizePastGamesList(many);
  assert.equal(list.length, 65);
  assert.equal(list[0].id, 'g-64');
  assert.equal(list[64].id, 'g-0');

  const overCap = Array.from({ length: 2050 }, (_, i) => {
    const g = makeGame(`m-${i}`, 1000 + i);
    g.rounds[0].myPoints = 10;
    g.rounds[0].myTricksWon = 5;
    g.rounds[0].totalTricks = 10;
    g.rounds[0].myTricksByWinSuit = { '♠': 2, '♥': 1, '♣': 1, '♦': 1 };
    return g;
  });
  const capped = normalizePastGamesList(overCap);
  assert.equal(capped.length, 2000);
  assert.equal(capped[0].id, 'm-2049');
  assert.equal(capped[1999].id, 'm-50');
  // Top 3 newest keep full per-suit trick breakdown
  assert.ok(capped[0].rounds[0].myTricksByWinSuit);
  assert.ok(capped[2].rounds[0].myTricksByWinSuit);
  // Older #4..#2000 strip heavy per-suit breakdowns while keeping macro round summary
  assert.equal(capped[3].rounds[0].myTricksByWinSuit, undefined);
  assert.equal(capped[3].rounds[0].myRole, 'napoleon');
});

test('parseImportedPastGamesJson accepts exported arrays or { games } objects and rejects malformed input', () => {
  const sample = [makeGame('imp-1', 5000), makeGame('imp-2', 6000)];
  const fromArray = parseImportedPastGamesJson(JSON.stringify(sample));
  assert.equal(fromArray.error, undefined);
  assert.deepEqual(fromArray.games.map(g => g.id), ['imp-2', 'imp-1']);

  const fromObj = parseImportedPastGamesJson(JSON.stringify({ games: sample }));
  assert.equal(fromObj.error, undefined);
  assert.equal(fromObj.games.length, 2);

  const badJson = parseImportedPastGamesJson('{not valid json');
  assert.ok(badJson.error);
  assert.equal(badJson.games.length, 0);

  const emptyInvalid = parseImportedPastGamesJson(JSON.stringify([{ foo: 'bar' }]));
  assert.ok(emptyInvalid.error);
  assert.equal(emptyInvalid.games.length, 0);
});

test('pending queues deduplicate by id/matchId and computeUnuploadedPastGames respects ownerUid', () => {
  const g1 = makeGame('m1', 1000, 'u1');
  const g2 = makeGame('m2', 2000); // legacy unowned
  const g3 = makeGame('m3', 3000, 'u2'); // another user's game on shared browser

  let q = enqueuePendingPastGame([], { id: g1.id, uid: 'u1', rec: g1, createdAt: 1000 });
  q = enqueuePendingPastGame(q, { id: g1.id, uid: 'u1', rec: g1, createdAt: 1001 });
  assert.equal(q.length, 1);
  q = removePendingPastGame(q, 'u1', 'm1');
  assert.equal(q.length, 0);

  let oq = enqueuePendingOutcome([], { uid: 'u1', matchId: 'm1', mode: 'com', placement: 1, delta: 20, createdAt: 1 });
  oq = enqueuePendingOutcome(oq, { uid: 'u1', matchId: 'm1', mode: 'com', placement: 1, delta: 20, createdAt: 2 });
  assert.equal(oq.length, 1);
  oq = removePendingOutcome(oq, 'u1', 'm1');
  assert.equal(oq.length, 0);

  const toUpload = computeUnuploadedPastGames([g1, g2, g3], [g1], 'u1');
  assert.deepEqual(toUpload.map(g => g.id), ['m2']);
});

test('COM rating season reset rotates guest storage key to v2, deletes legacy v1, and drops pre-season COM pending outcomes', async () => {
  assert.equal(COM_RATING_SEASON, 2);
  assert.equal(LEGACY_GUEST_COM_STATS_KEY, 'nap_guest_com_stats_v1');
  assert.equal(GUEST_COM_STATS_KEY, 'nap_guest_com_stats_v2');

  const store = new Map<string, string>();
  const origLs = (globalThis as any).localStorage;
  (globalThis as any).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { store.set(k, v); },
    removeItem: (k: string) => { store.delete(k); },
  };
  try {
    store.set(LEGACY_GUEST_COM_STATS_KEY, JSON.stringify({ comRating: 1350, comGames: 22, comWins: 9 }));
    const freshStats = loadLocalGuestComStatsSync();
    assert.deepEqual(freshStats, { comRating: 1000, comGames: 0, comWins: 0 });
    assert.equal(store.has(LEGACY_GUEST_COM_STATS_KEY), false);

    await saveDurablePendingOutcomes([
      { uid: 'u1', matchId: 'old-com', mode: 'com', placement: 1, delta: 24, createdAt: 100 },
      { uid: 'u1', matchId: 'new-com', mode: 'com', placement: 1, delta: 18, createdAt: 200, comRatingSeason: COM_RATING_SEASON },
      { uid: 'u1', matchId: 'ranked-1', mode: 'ranked', placement: 2, delta: 10, createdAt: 150 },
    ]);
    const loaded = await loadDurablePendingOutcomes();
    assert.deepEqual(loaded.map(o => o.matchId), ['new-com', 'ranked-1']);
  } finally {
    (globalThis as any).localStorage = origLs;
  }
});
