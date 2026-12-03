import test from 'node:test';
import assert from 'node:assert/strict';
import {
  sanitizeDisplayName,
  sanitizeDorm,
  sanitizeDocId,
  computeNextProfileStats,
  DEFAULT_GUEST_COM_STATS,
  applyGuestComOutcome,
  sanitizePastGameForFirestore,
  mergePastGames,
  stripOldPastGameRounds,
  normalizeRoomCode,
  parseRoomCodeFromSearch,
  parseRoomCodeFromLocation,
  buildRoomInviteUrl,
} from './profileHelpers.ts';
import type { PastGameRecord, UserProfile } from '../types/app.ts';

const baseProfile: UserProfile = {
  internalUserId: 'uid_abc123',
  id: 'NapoleonPlayer',
  email: 'player@example.com',
  photoURL: 'https://example.com/p.png',
  dorm: '南寮',
  rating: 1000,
  games: 2,
  wins: 1,
  comRating: 1020,
  comGames: 3,
  comWins: 2,
};

test('sanitizeDisplayName & sanitizeDorm enforce Firestore length bounds', () => {
  assert.equal(sanitizeDisplayName('   ', 'ゲスト'), 'ゲスト');
  assert.equal(sanitizeDisplayName('a'.repeat(50)).length, 24);
  assert.equal(sanitizeDorm('  ' + '寮'.repeat(40)).length, 24);
  assert.match(sanitizeDocId('com:match/123!@#'), /^[a-zA-Z0-9_-]+$/);
});

test('computeNextProfileStats clamps rating deltas and updates correct mode counters', () => {
  const afterRankedWin = computeNextProfileStats(baseProfile, { mode: 'ranked', placement: 1, delta: 250 });
  assert.equal(afterRankedWin.rating, 1120); // clamped to +120
  assert.equal(afterRankedWin.games, 3);
  assert.equal(afterRankedWin.wins, 2);
  assert.equal(afterRankedWin.comGames, 3); // untouched

  const afterComLoss = computeNextProfileStats(baseProfile, { mode: 'com', placement: 4, delta: -30 });
  assert.equal(afterComLoss.comRating, 990);
  assert.equal(afterComLoss.comGames, 4);
  assert.equal(afterComLoss.comWins, 2);
  assert.equal(afterComLoss.rating, 1000); // untouched

  const afterFriend = computeNextProfileStats(baseProfile, { mode: 'friend', placement: 1, delta: 40 });
  assert.deepEqual(afterFriend, baseProfile);
});

test('applyGuestComOutcome tracks guest COM rating and games cleanly', () => {
  const afterAbandon = applyGuestComOutcome(DEFAULT_GUEST_COM_STATS, { placement: 5, delta: -30 });
  assert.equal(afterAbandon.comRating, 970);
  assert.equal(afterAbandon.comGames, 1);
  assert.equal(afterAbandon.comWins, 0);

  const afterWin = applyGuestComOutcome(afterAbandon, { placement: 1, delta: 24.5 });
  assert.equal(afterWin.comRating, 994.5);
  assert.equal(afterWin.comGames, 2);
  assert.equal(afterWin.comWins, 1);

  const clampedFloor = applyGuestComOutcome({ comRating: 110, comGames: 1, comWins: 0 }, { placement: 5, delta: -200 });
  assert.equal(clampedFloor.comRating, 100);
});

test('sanitizePastGameForFirestore produces schema-compliant payload matching firestore.rules', () => {
  const dirty: PastGameRecord = {
    id: 'online match #99!',
    endedAt: 1700000000000,
    mode: 'ranked',
    scores: [12, -4, 3],
    playerNames: ['Alice', ''],
    mySeat: 9,
    myPlacement: 0,
    ratingDelta: 999,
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
        myPoints: undefined,
      },
    ],
  };
  const clean = sanitizePastGameForFirestore('uid_abc123', dirty);
  assert.match(clean.id, /^[a-zA-Z0-9_-]+$/);
  assert.equal(clean.scores.length, 5);
  assert.equal(clean.playerNames.length, 5);
  assert.ok(clean.playerNames.every(n => n.length >= 1 && n.length <= 32));
  assert.equal(clean.mySeat, 4);
  assert.equal(clean.myPlacement, 1);
  assert.equal(clean.ratingDelta, 500);
  assert.equal('myPoints' in clean.rounds[0], false);
});

test('mergePastGames deduplicates by id, preserves up to 2000 macro games, and keeps full detail on latest 3', () => {
  const r1: PastGameRecord = { id: 'g1', endedAt: 100, mode: 'com', scores: [0, 0, 0, 0, 0], playerNames: ['A', 'B', 'C', 'D', 'E'], mySeat: 0, myPlacement: 1, ratingDelta: 10, rounds: [], ownerUid: 'u1' };
  const r2: PastGameRecord = { ...r1, id: 'g2', endedAt: 300 };
  const r1Cloud: PastGameRecord = { ...r1, ratingDelta: 25 };
  const merged = mergePastGames([r1Cloud, r2], [r1]);
  assert.deepEqual(merged.map(x => x.id), ['g2', 'g1']);
  assert.equal(merged[1].ratingDelta, 25);

  const manyLocal: PastGameRecord[] = Array.from({ length: 2050 }, (_, i) => ({
    ...r1,
    id: `local-${i}`,
    endedAt: 1000 + i,
    myPlacement: (i % 5) + 1,
    rounds: [
      {
        round: 1,
        nap: 0,
        deputy: 1,
        num: 14,
        suit: '♠',
        solo: false,
        made: true,
        points: 15,
        myRole: 'napoleon',
        myWon: true,
        myTricksWon: 6,
        totalTricks: 10,
      },
    ],
  }));
  const mergedMany = mergePastGames([], manyLocal);
  assert.equal(mergedMany.length, 2000);
  assert.equal(mergedMany[0].id, 'local-2049');
  assert.equal(mergedMany[0].rounds[0].myTricksWon, 6);
  assert.equal(mergedMany[3].rounds[0].myTricksWon, undefined);
  assert.equal(mergedMany[3].rounds[0].myRole, 'napoleon');

  const stripped = stripOldPastGameRounds(mergedMany, 3);
  assert.equal(stripped.length, 2000);
  assert.equal(stripped[2].rounds.length, 1);
  assert.equal(stripped[3].rounds.length, 0);

  const sanitized = sanitizePastGameForFirestore('u1', r1);
  assert.equal('ownerUid' in sanitized, false);
});

test('room invite URL builder and location parser round-trip cleanly', () => {
  const url = buildRoomInviteUrl('https://napoleon-5.web.app/', 'ab-12z');
  assert.equal(url, 'https://napoleon-5.web.app/r/AB12Z');
  assert.equal(parseRoomCodeFromLocation('/r/ab12z', ''), 'AB12Z');
  assert.equal(parseRoomCodeFromLocation('/', '?room=ab12z'), 'AB12Z');
  assert.equal(parseRoomCodeFromSearch('?room=ab12z'), 'AB12Z');
  assert.equal(parseRoomCodeFromLocation('/', '?autostart=1'), null);
});

test('normalizeRoomCode and invite URLs support Japanese passphrases and NFKC full-width characters', () => {
  assert.equal(normalizeRoomCode('あいしてる'), 'あいしてる');
  assert.equal(normalizeRoomCode('愛してる！'), '愛してる');
  assert.equal(normalizeRoomCode('　ａｂ１２ーカタカナ '), 'AB12ーカタカナ');
  const jpUrl = buildRoomInviteUrl('https://napoleon-5.web.app', 'あいし');
  assert.equal(jpUrl, 'https://napoleon-5.web.app/r/%E3%81%82%E3%81%84%E3%81%97');
  assert.equal(parseRoomCodeFromLocation('/r/%E3%81%82%E3%81%84%E3%81%97', ''), 'あいし');
  assert.equal(parseRoomCodeFromSearch('?room=%E6%84%9B%E3%81%97%E3%81%A6%E3%82%8B'), '愛してる');
});
