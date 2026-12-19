import type { BidSuit } from '../game/constants.ts';
import { classifyAuctionBid, type AuctionBidKind } from '../game/online-room-utils.ts';

export const DECLARATION_CONFIRM_MIN_NUM = 16;

export interface PendingAuctionDeclaration {
  num: number;
  suit: BidSuit;
  dealKey: string;
}

export interface AuctionConfirmSnapshot {
  phase: string;
  dealKey?: string;
  auction:
    | {
        minBid?: number;
        high: { num: number; suit: BidSuit | string; player: number };
        activeMask?: boolean[];
        approved?: boolean[];
        requiredBidSeat?: number | null;
      }
    | null
    | undefined;
  mySeat: number;
  myLastRoundBid?: { num: number; suit: BidSuit | string } | null;
}

/**
 * Returns true only when submitting this auction bid requires the high-declaration
 * confirmation dialog (16+ genuine overtake declaration, never appeal signals or <=15).
 */
export function shouldRequireDeclarationConfirm(
  num: number,
  bidKind: AuctionBidKind,
): boolean {
  if (bidKind !== 'overtake') return false;
  return Number.isInteger(num) && num >= DECLARATION_CONFIRM_MIN_NUM && num <= 20;
}

/**
 * Re-validates a pending 16+ confirmation target against the latest live auction state.
 * Used both to auto-close the dialog when auction state supersedes/ends and right before
 * sending the confirmed bid action.
 */
export function canConfirmPendingDeclaration(
  pending: PendingAuctionDeclaration | null | undefined,
  snap: AuctionConfirmSnapshot,
): boolean {
  if (!pending || snap.phase !== 'auction' || !snap.auction) return false;
  if (typeof snap.dealKey === 'string' && pending.dealKey !== snap.dealKey) return false;
  const auc = snap.auction;
  if (!(auc.activeMask?.[snap.mySeat] ?? true)) return false;
  if (auc.approved?.[snap.mySeat]) return false;
  if (
    auc.requiredBidSeat !== null &&
    auc.requiredBidSeat !== undefined &&
    auc.requiredBidSeat !== snap.mySeat
  ) {
    return false;
  }
  const bidKind = classifyAuctionBid(
    auc,
    snap.mySeat,
    pending.num,
    pending.suit,
    snap.myLastRoundBid,
  );
  return shouldRequireDeclarationConfirm(pending.num, bidKind);
}
