import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DECLARATION_CONFIRM_MIN_NUM,
  canConfirmPendingDeclaration,
  shouldRequireDeclarationConfirm,
  type AuctionConfirmSnapshot,
  type PendingAuctionDeclaration,
} from './auctionConfirm.ts';
import { classifyAuctionBid } from '../game/online-room-utils.ts';

function makeSnapshot(overrides: Partial<AuctionConfirmSnapshot> = {}): AuctionConfirmSnapshot {
  return {
    phase: 'auction',
    dealKey: '1:0:0',
    mySeat: 0,
    myLastRoundBid: null,
    auction: {
      minBid: 13,
      high: { num: 15, suit: '♠', player: 1 },
      activeMask: [true, true, true, true, true],
      approved: [false, false, false, false, false],
      requiredBidSeat: null,
    },
    ...overrides,
  };
}

test('DECLARATION_CONFIRM_MIN_NUM threshold is 16', () => {
  assert.equal(DECLARATION_CONFIRM_MIN_NUM, 16);
});

test('bids <= 15 do not require confirmation dialog', () => {
  for (const num of [13, 14, 15]) {
    assert.equal(shouldRequireDeclarationConfirm(num, 'overtake'), false);
  }
});

test('bids >= 16 with overtake require confirmation dialog (including 16, 17, 20 and NT)', () => {
  for (const num of [16, 17, 18, 19, 20]) {
    assert.equal(shouldRequireDeclarationConfirm(num, 'overtake'), true);
  }
  const auc = { minBid: 13, high: { num: 15, suit: '♠' as const, player: 1 } };
  assert.equal(
    shouldRequireDeclarationConfirm(16, classifyAuctionBid(auc, 0, 16, '♣')),
    true,
  );
  assert.equal(
    shouldRequireDeclarationConfirm(16, classifyAuctionBid(auc, 0, 16, 'NT')),
    true,
  );
});

test('appeal signal bids and invalid bids never require confirmation dialog even if num >= 16', () => {
  assert.equal(shouldRequireDeclarationConfirm(13, 'signal'), false);
  assert.equal(shouldRequireDeclarationConfirm(16, 'signal'), false);
  assert.equal(shouldRequireDeclarationConfirm(20, 'signal'), false);
  assert.equal(shouldRequireDeclarationConfirm(16, 'invalid'), false);
});

test('canConfirmPendingDeclaration stays true when rival bids below pending 16+ declaration', () => {
  const pending: PendingAuctionDeclaration = { num: 16, suit: '♠', dealKey: '1:0:0' };
  const snap = makeSnapshot({
    auction: {
      minBid: 13,
      high: { num: 15, suit: 'NT', player: 2 },
      activeMask: [true, true, true, true, true],
      approved: [false, false, false, false, false],
      requiredBidSeat: null,
    },
  });
  assert.equal(canConfirmPendingDeclaration(pending, snap), true);
});

test('canConfirmPendingDeclaration returns false when rival bid equals or exceeds pending declaration', () => {
  const pending: PendingAuctionDeclaration = { num: 16, suit: '♥', dealKey: '1:0:0' };
  const equalHigh = makeSnapshot({
    auction: {
      minBid: 13,
      high: { num: 16, suit: '♥', player: 2 },
      activeMask: [true, true, true, true, true],
      approved: [false, false, false, false, false],
    },
  });
  const higherSuit = makeSnapshot({
    auction: {
      minBid: 13,
      high: { num: 16, suit: '♠', player: 2 },
      activeMask: [true, true, true, true, true],
      approved: [false, false, false, false, false],
    },
  });
  const higherNum = makeSnapshot({
    auction: {
      minBid: 13,
      high: { num: 17, suit: '♣', player: 2 },
      activeMask: [true, true, true, true, true],
      approved: [false, false, false, false, false],
    },
  });
  assert.equal(canConfirmPendingDeclaration(pending, equalHigh), false);
  assert.equal(canConfirmPendingDeclaration(pending, higherSuit), false);
  assert.equal(canConfirmPendingDeclaration(pending, higherNum), false);
});

test('canConfirmPendingDeclaration returns false when phase ends, deal changes, player approved, or forced wait applies', () => {
  const pending: PendingAuctionDeclaration = { num: 16, suit: '♠', dealKey: '1:0:0' };

  assert.equal(canConfirmPendingDeclaration(pending, makeSnapshot({ phase: 'discard' })), false);
  assert.equal(canConfirmPendingDeclaration(pending, makeSnapshot({ phase: 'round-result' })), false);
  assert.equal(canConfirmPendingDeclaration(pending, makeSnapshot({ dealKey: '1:1:0' })), false);
  assert.equal(
    canConfirmPendingDeclaration(
      pending,
      makeSnapshot({
        auction: {
          minBid: 13,
          high: { num: 14, suit: '♠', player: 1 },
          activeMask: [true, true, true, true, true],
          approved: [true, false, false, false, false],
        },
      }),
    ),
    false,
  );
  assert.equal(
    canConfirmPendingDeclaration(
      pending,
      makeSnapshot({
        auction: {
          minBid: 13,
          high: { num: 14, suit: '♠', player: 1 },
          activeMask: [false, true, true, true, true],
          approved: [false, false, false, false, false],
        },
      }),
    ),
    false,
  );
  assert.equal(
    canConfirmPendingDeclaration(
      pending,
      makeSnapshot({
        auction: {
          minBid: 13,
          high: { num: 0, suit: 'NT', player: -1 },
          activeMask: [true, true, true, true, true],
          approved: [false, false, false, false, false],
          requiredBidSeat: 4,
        },
      }),
    ),
    false,
  );
});
