import test from 'node:test';
import assert from 'node:assert/strict';
import type { Suit } from '../game/constants.ts';
import {
  ROLE_CARD_EFFECT_DURATION_MS,
  classifyRoleCard,
  diffRoleCardEffect,
  type RoleCardTableSnapshot,
} from './roleCardEffect.ts';

function makeSnapshot(overrides: Partial<RoleCardTableSnapshot> = {}): RoleCardTableSnapshot {
  return {
    sessionKey: 'session-1',
    round: 1,
    dealSeq: 1,
    phase: 'play',
    trickNo: 1,
    trick: [],
    contractSuit: '♠',
    players: [
      { seat: 0, bot: false, abandoned: false, cosmetics: { roleCardEffectId: 'rc_01' } },
      { seat: 1, bot: true, abandoned: false, cosmetics: { roleCardEffectId: 'rc_02' } },
      { seat: 2, bot: false, abandoned: false, cosmetics: { roleCardEffectId: 'rc_03' } },
      { seat: 3, bot: false, abandoned: true, cosmetics: { roleCardEffectId: 'rc_04' } },
      { seat: 4, bot: false, abandoned: false, cosmetics: null },
    ],
    mySeat: 0,
    myEquippedRoleCardId: 'rc_01',
    ...overrides,
  };
}

test('classifyRoleCard handles all 4 trump suits, NT, Mighty, ♥Q, same-2, and non-role Jacks', () => {
  assert.ok(ROLE_CARD_EFFECT_DURATION_MS <= 800);

  const cases: Array<{ trump: '♠' | '♥' | '♦' | '♣'; seij: Suit; uraj: Suit; off: Suit[] }> = [
    { trump: '♠', seij: '♠', uraj: '♣', off: ['♥', '♦'] },
    { trump: '♣', seij: '♣', uraj: '♠', off: ['♥', '♦'] },
    { trump: '♥', seij: '♥', uraj: '♦', off: ['♠', '♣'] },
    { trump: '♦', seij: '♦', uraj: '♥', off: ['♠', '♣'] },
  ];

  for (const c of cases) {
    assert.equal(classifyRoleCard({ suit: '♠', rank: 'A' }, c.trump), 'mighty');
    assert.equal(classifyRoleCard({ suit: c.seij, rank: 'J' }, c.trump), 'seij');
    assert.equal(classifyRoleCard({ suit: c.uraj, rank: 'J' }, c.trump), 'uraj');
    for (const o of c.off) {
      assert.equal(classifyRoleCard({ suit: o, rank: 'J' }, c.trump), null);
    }
    assert.equal(classifyRoleCard({ suit: '♥', rank: 'Q' }, c.trump), null);
    assert.equal(classifyRoleCard({ suit: c.trump, rank: '2' }, c.trump), null);
    assert.equal(classifyRoleCard({ suit: c.trump, rank: 'K' }, c.trump), null);
  }

  // NT contract: Mighty only; all Jacks excluded
  assert.equal(classifyRoleCard({ suit: '♠', rank: 'A' }, 'NT'), 'mighty');
  for (const s of ['♠', '♥', '♦', '♣'] as const) {
    assert.equal(classifyRoleCard({ suit: s, rank: 'J' }, 'NT'), null);
  }
  assert.equal(classifyRoleCard({ suit: '♥', rank: 'Q' }, 'NT'), null);
});

test('diffRoleCardEffect skips initial/reconnect hydration and fires once for human self & opponents', () => {
  const initialWithMighty = makeSnapshot({
    trick: [{ seat: 2, card: { id: '♠A', suit: '♠', rank: 'A' } }],
  });
  // Initial hydration or reload/session switch must never trigger
  const onHydrate = diffRoleCardEffect(null, initialWithMighty);
  assert.equal(onHydrate.trigger, null);

  const onSessionSwitch = diffRoleCardEffect(makeSnapshot({ sessionKey: 'old' }), initialWithMighty);
  assert.equal(onSessionSwitch.trigger, null);

  // Live transition: opponent human at seat 2 plays 正J (♠J under trump ♠)
  const prev = makeSnapshot({ trick: [] });
  const next = makeSnapshot({
    trick: [{ seat: 2, card: { id: '♠J', suit: '♠', rank: 'J' } }],
  });
  const fired = diffRoleCardEffect(prev, next);
  assert.ok(fired.trigger);
  assert.equal(fired.trigger.actorSeat, 2);
  assert.equal(fired.trigger.roleKind, 'seij');
  assert.equal(fired.trigger.suit, '♠');
  assert.equal(fired.trigger.equippedItemId, 'rc_03');

  // Re-evaluating with emittedKeys prevents duplicate trigger
  const emitted = new Set([fired.trigger.key]);
  const duplicateCheck = diffRoleCardEffect(
    makeSnapshot({ trick: [] }),
    next,
    emitted,
  );
  assert.equal(duplicateCheck.trigger, null);

  // Unequipped human (seat 4), guest (null), unknown ID, and wrong-slot ID MUST NEVER trigger
  const unequippedPlay = makeSnapshot({
    trick: [{ seat: 4, card: { id: '♠A', suit: '♠', rank: 'A' } }],
  });
  assert.equal(diffRoleCardEffect(prev, unequippedPlay).trigger, null);

  const guestPlay = makeSnapshot({
    myEquippedRoleCardId: null,
    players: [
      { seat: 0, bot: false, abandoned: false, cosmetics: null },
      ...prev.players.slice(1),
    ],
    trick: [{ seat: 0, card: { id: '♠A', suit: '♠', rank: 'A' } }],
  });
  assert.equal(diffRoleCardEffect(prev, guestPlay).trigger, null);

  const unknownIdPlay = makeSnapshot({
    myEquippedRoleCardId: 'unknown_rc_999',
    trick: [{ seat: 0, card: { id: '♠A', suit: '♠', rank: 'A' } }],
  });
  assert.equal(diffRoleCardEffect(prev, unknownIdPlay).trigger, null);

  const wrongSlotIdPlay = makeSnapshot({
    myEquippedRoleCardId: 'vm_01',
    trick: [{ seat: 0, card: { id: '♠A', suit: '♠', rank: 'A' } }],
  });
  assert.equal(diffRoleCardEffect(prev, wrongSlotIdPlay).trigger, null);
});

test('diffRoleCardEffect suppresses COM and abandoned COM takeover even if equipped', () => {
  const prev = makeSnapshot({ trick: [] });
  const comMighty = makeSnapshot({
    trick: [{ seat: 1, card: { id: '♠A', suit: '♠', rank: 'A' } }],
  });
  assert.equal(diffRoleCardEffect(prev, comMighty).trigger, null);

  const abandonedHumanSeij = makeSnapshot({
    trick: [{ seat: 3, card: { id: '♠J', suit: '♠', rank: 'J' } }],
  });
  assert.equal(diffRoleCardEffect(prev, abandonedHumanSeij).trigger, null);
});

test('diffRoleCardEffect replaces with last role card in batch and preserves active effect on later non-role play', () => {
  const prev = makeSnapshot({ trick: [] });
  // Simultaneous batch: seat 0 plays ♠A, seat 2 plays ♣J (裏J under ♠ trump) -> last role card wins
  const batch = makeSnapshot({
    trick: [
      { seat: 0, card: { id: '♠A', suit: '♠', rank: 'A' } },
      { seat: 2, card: { id: '♣J', suit: '♣', rank: 'J' } },
    ],
  });
  const batchRes = diffRoleCardEffect(prev, batch);
  assert.ok(batchRes.trigger);
  assert.equal(batchRes.trigger.cardId, '♣J');
  assert.equal(batchRes.trigger.roleKind, 'uraj');
  assert.equal(batchRes.trigger.suit, '♣');

  // Later non-role card (♥5) in same trick does NOT force clearing the active role effect
  const nextNonRole = makeSnapshot({
    trick: [
      ...batch.trick,
      { seat: 4, card: { id: '♥5', suit: '♥', rank: '5' } },
    ],
  });
  const followRes = diffRoleCardEffect(batch, nextNonRole);
  assert.equal(followRes.trigger, null);
  assert.equal(followRes.shouldClear, false);

  // Trick end without new role card or round-result/next trick clears immediately
  const trickEndNoRole = makeSnapshot({
    phase: 'trick-end',
    trick: [
      ...nextNonRole.trick,
      { seat: 1, card: { id: '♦4', suit: '♦', rank: '4' } },
    ],
  });
  assert.equal(diffRoleCardEffect(nextNonRole, trickEndNoRole).shouldClear, true);

  const nextTrick = makeSnapshot({ trickNo: 2, trick: [] });
  assert.equal(diffRoleCardEffect(trickEndNoRole, nextTrick).shouldClear, true);

  const roundResult = makeSnapshot({ phase: 'round-result', trick: [] });
  assert.equal(diffRoleCardEffect(batch, roundResult).shouldClear, true);

  // Bankara ultra_rare role_card IDs (rc_21..rc_25) work when equipped on live human play
  const bankaraPrev = makeSnapshot({ trick: [], myEquippedRoleCardId: 'rc_21' });
  const bankaraNext = makeSnapshot({
    myEquippedRoleCardId: 'rc_21',
    trick: [{ seat: 0, card: { id: '♠A', suit: '♠', rank: 'A' } }],
  });
  const bankaraRes = diffRoleCardEffect(bankaraPrev, bankaraNext);
  assert.equal(bankaraRes.trigger?.equippedItemId, 'rc_21');
});
