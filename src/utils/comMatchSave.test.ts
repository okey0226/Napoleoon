import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyAuctionAction,
  applyDeputyCall,
  applyDiscard,
  applyGreenRedraw,
  applyPlayCard,
  createMatchState,
} from '../game/engine.ts';
import {
  COM_MATCH_SAVE_KEY,
  COM_MATCH_SAVE_TTL_MS,
  clearComMatchSave,
  createComMatchId,
  formatRemainingSaveTime,
  loadComMatchSave,
  sanitizeRestoredMatchState,
  saveComMatchSave,
  validateComMatchSave,
  type ComMatchSavePayload,
  type StorageLike,
} from './comMatchSave.ts';

function createMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: key => (map.has(key) ? map.get(key)! : null),
    setItem: (key, val) => {
      map.set(key, val);
    },
    removeItem: key => {
      map.delete(key);
    },
  };
}

function makeSamplePayload(overrides?: Partial<ComMatchSavePayload>): ComMatchSavePayload {
  let ms = createMatchState(['あなた', 'COM 1', 'COM 2', 'COM 3', 'COM 4'], [false, true, true, true, true]);
  if (ms.phase === 'green-prompt') ms = applyGreenRedraw(ms, false);
  const now = 1_750_000_000_000;
  return {
    schemaVersion: 1,
    comMatchId: 'com-test-match-1',
    revision: 1,
    savedAt: now,
    updatedAt: now,
    matchState: ms,
    roundHistory: [],
    roundKeys: [],
    recordedMatch: false,
    learnedRoundKey: null,
    postDiscardMyHand: null,
    matchPeakTrophy: null,
    matchEliteTrophies: [],
    eliteTrophyRoundKeys: [],
    ...overrides,
  };
}

test('roundtrip save & restore preserves MatchState and refs across play phases', () => {
  const storage = createMemoryStorage();
  let ms = createMatchState(['あなた', 'COM 1', 'COM 2', 'COM 3', 'COM 4'], [false, true, true, true, true]);
  if (ms.phase === 'green-prompt') ms = applyGreenRedraw(ms, false);
  ms = applyAuctionAction(ms, 0, { type: 'bid', num: 13, suit: '♠', solo: false }, 1_750_000_000_100);
  for (const seat of [1, 2, 3, 4, 0]) {
    ms = applyAuctionAction(ms, seat, { type: 'approve' });
  }
  assert.equal(ms.phase, 'discard');
  const drop = ms.players[0].hand.slice(0, 2).map(c => c.id);
  ms = applyDiscard(ms, 0, drop);
  assert.equal(ms.phase, 'call');
  const callCard = ms.players[1].hand[0];
  ms = applyDeputyCall(ms, 0, callCard);
  assert.equal(ms.phase, 'play');
  ms = applyPlayCard(ms, 0, ms.players[0].hand[0].id);

  const t0 = 1_750_000_000_500;
  const payload = makeSamplePayload({
    savedAt: t0,
    updatedAt: t0 + 1000,
    revision: 4,
    matchState: ms,
    postDiscardMyHand: { dealKey: `${ms.round}:${ms.dealSeq}`, hand: ms.players[0].hand.map(c => c.id) },
  });

  const saved = saveComMatchSave(payload, 3, { now: t0 + 1000, storage });
  assert.equal(saved.ok, true);

  const loaded = loadComMatchSave({ now: t0 + 5000, storage });
  assert.equal(loaded.status, 'valid');
  if (loaded.status === 'valid') {
    assert.equal(loaded.payload.comMatchId, payload.comMatchId);
    assert.equal(loaded.payload.revision, 4);
    assert.equal(loaded.payload.matchState.phase, 'play');
    assert.equal(loaded.payload.matchState.trick.length, 1);
    assert.equal(loaded.payload.matchState.playedCards.length, 1);
    assert.ok(loaded.sizeBytes > 100);
    assert.equal(loaded.summary.round, ms.round);
  }
});

test('validateComMatchSave rejects corrupted schema, invalid phase, score count, and duplicate cards', () => {
  const valid = makeSamplePayload();
  assert.equal(validateComMatchSave(valid).ok, true);

  assert.equal(validateComMatchSave({ ...valid, schemaVersion: 2 }).ok, false);
  assert.equal(
    validateComMatchSave({
      ...valid,
      matchState: { ...valid.matchState, phase: 'unknown-phase' },
    }).ok,
    false,
  );
  assert.equal(
    validateComMatchSave({
      ...valid,
      matchState: { ...valid.matchState, matchScores: [0, 0, 0, 0] },
    }).ok,
    false,
  );

  // Duplicate card between player 0 hand and player 1 hand
  const dupPlayers = valid.matchState.players.map((p, idx) =>
    idx === 1 ? { ...p, hand: [valid.matchState.players[0].hand[0], ...p.hand.slice(1)] } : p,
  );
  const dupRes = validateComMatchSave({
    ...valid,
    matchState: { ...valid.matchState, players: dupPlayers },
  });
  assert.equal(dupRes.ok, false);
});

test('loadComMatchSave removes corrupted JSON safely without throwing', () => {
  const storage = createMemoryStorage();
  storage.setItem(COM_MATCH_SAVE_KEY, '{broken json');
  const res = loadComMatchSave({ storage });
  assert.equal(res.status, 'corrupted');
  assert.equal(storage.getItem(COM_MATCH_SAVE_KEY), null);
});

test('48-hour TTL keeps save at 47h59m and auto-discards at >= 48h without penalty', () => {
  const storage = createMemoryStorage();
  const t0 = 1_750_000_000_000;
  const payload = makeSamplePayload({ savedAt: t0, updatedAt: t0 });
  const saved = saveComMatchSave(payload, 0, { now: t0, storage });
  assert.equal(saved.ok, true);

  const justBeforeExpiry = loadComMatchSave({
    now: t0 + COM_MATCH_SAVE_TTL_MS - 60_000,
    storage,
  });
  assert.equal(justBeforeExpiry.status, 'valid');
  if (justBeforeExpiry.status === 'valid') {
    assert.equal(justBeforeExpiry.remainingMs, 60_000);
    assert.equal(formatRemainingSaveTime(justBeforeExpiry.remainingMs), '残り 1分');
  }

  const atExpiry = loadComMatchSave({
    now: t0 + COM_MATCH_SAVE_TTL_MS,
    storage,
  });
  assert.equal(atExpiry.status, 'expired');
  assert.equal(storage.getItem(COM_MATCH_SAVE_KEY), null);
});

test('multi-tab revision guard blocks overwriting newer revision or different active match', () => {
  const storage = createMemoryStorage();
  const t0 = 1_750_000_000_000;
  const matchA = makeSamplePayload({ comMatchId: 'com-A', revision: 2, savedAt: t0, updatedAt: t0 });
  assert.equal(saveComMatchSave(matchA, 0, { now: t0, storage }).ok, true);

  // Stale tab still at revision 1 tries to write revision 2 -> conflict!
  const staleWrite = saveComMatchSave(
    makeSamplePayload({ comMatchId: 'com-A', revision: 2, savedAt: t0, updatedAt: t0 + 1000 }),
    1,
    { now: t0 + 1000, storage },
  );
  assert.equal(staleWrite.ok, false);
  if (!staleWrite.ok) assert.equal(staleWrite.conflict, true);

  // New tab trying to start com-B while com-A is unexpired -> conflict!
  const otherMatchWrite = saveComMatchSave(
    makeSamplePayload({ comMatchId: 'com-B', revision: 1, savedAt: t0 + 2000, updatedAt: t0 + 2000 }),
    0,
    { now: t0 + 2000, storage },
  );
  assert.equal(otherMatchWrite.ok, false);
  if (!otherMatchWrite.ok) assert.equal(otherMatchWrite.conflict, true);

  // Expected match clearing only clears matching comMatchId
  clearComMatchSave('com-B', { storage });
  assert.equal(loadComMatchSave({ now: t0 + 2000, storage }).status, 'valid');
  clearComMatchSave('com-A', { storage });
  assert.equal(loadComMatchSave({ now: t0 + 2000, storage }).status, 'none');
});

test('sanitizeRestoredMatchState clears stale bidLockUntil timestamp and handles quota error', () => {
  let ms = createMatchState(['あなた', 'COM 1', 'COM 2', 'COM 3', 'COM 4'], [false, true, true, true, true]);
  if (ms.phase === 'green-prompt') ms = applyGreenRedraw(ms, false);
  ms = applyAuctionAction(ms, 1, { type: 'bid', num: 13, suit: '♣' }, 1_750_000_000_000);
  assert.ok(ms.auction?.bidLockUntil && ms.auction.bidLockUntil > 0);

  const sanitized = sanitizeRestoredMatchState(ms);
  assert.equal(sanitized.auction?.bidLockUntil, undefined);

  const throwingStorage: StorageLike = {
    getItem: () => null,
    setItem: () => {
      throw new Error('QuotaExceededError');
    },
    removeItem: () => {},
  };
  const payload = makeSamplePayload({ comMatchId: createComMatchId(12345) });
  const failRes = saveComMatchSave(payload, 0, { now: payload.updatedAt, storage: throwingStorage });
  assert.equal(failRes.ok, false);
  if (!failRes.ok) assert.equal(failRes.conflict, false);
});
