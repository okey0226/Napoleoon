// onlineSoundEvents.ts — Pure state-diff detector for online/tabletop audio cues
// Zero information leakage: never inspects hidden deputy seat before contract.revealedCall

import { FACE, sameColorSuitOf } from '../game/constants.ts';
import type { BidSuit, Card, Contract, TrickEntry } from '../game/constants.ts';
import type { OpponentCardPlayOptions, OpponentLeaveKind, TrickEndOutcome } from './sound.ts';

export interface SoundPlayerSnapshot {
  seat: number;
  disconnected: boolean;
  abandoned: boolean;
}

export interface TableSoundSnapshot {
  sessionKey: string;
  round: number;
  dealSeq: number;
  phase: string;
  trickNo: number;
  trick: TrickEntry[];
  lastTrickWinner: number | null;
  contract: Pick<Contract, 'nap' | 'deputy' | 'solo' | 'suit' | 'call' | 'revealedCall'> | null;
  players: SoundPlayerSnapshot[];
  myHandIds: string[];
}

export type TableSoundEvent =
  | { type: 'self-card-play'; card: Card }
  | { type: 'opponent-card-play'; seat: number; card: Card; options: OpponentCardPlayOptions }
  | { type: 'deputy-reveal' }
  | { type: 'trick-end'; winnerSeat: number; outcome: TrickEndOutcome; delaySec: number }
  | { type: 'opponent-leave'; seat: number; kind: OpponentLeaveKind }
  | { type: 'opponent-rejoin'; seat: number };

function isSpecialPlayedCard(card: Card, contractSuit: BidSuit | undefined, trickNo: number): boolean {
  if (card.id === '♠A' || card.id === '♥Q') return true;
  if (trickNo > 0 && card.rank === '2') return true;
  if (contractSuit && contractSuit !== 'NT') {
    const sameColor = sameColorSuitOf(contractSuit);
    if (card.rank === 'J' && (card.suit === contractSuit || card.suit === sameColor)) {
      return true;
    }
  }
  return false;
}

/**
 * Computes whether a trick winner is self, known ally, or opponent using ONLY public information
 * plus the viewer's own hand (strictly zero hidden-deputy leakage!).
 */
export function resolveTrickEndOutcome(
  winnerSeat: number,
  mySeat: number,
  contract: Pick<Contract, 'nap' | 'deputy' | 'solo' | 'call' | 'revealedCall'> | null,
  myHandIds: string[],
  myWasDeputy?: boolean,
): TrickEndOutcome {
  if (winnerSeat === mySeat) return 'self';
  if (!contract) return 'opponent';

  const amNap = mySeat === contract.nap;
  const amDeputy =
    !contract.solo &&
    Boolean(
      myWasDeputy ||
        (contract.revealedCall && contract.deputy === mySeat) ||
        (contract.call?.id && myHandIds.includes(contract.call.id)),
    );

  if (amNap) {
    if (!contract.solo && contract.revealedCall && winnerSeat === contract.deputy) {
      return 'ally';
    }
    return 'opponent';
  }

  if (amDeputy) {
    return winnerSeat === contract.nap ? 'ally' : 'opponent';
  }

  // Alliance viewer: Napoleon and revealed Deputy are confirmed opponents; everyone else is ally
  // (never inspects unrevealed contract.deputy!).
  if (winnerSeat === contract.nap) return 'opponent';
  if (!contract.solo && contract.revealedCall && winnerSeat === contract.deputy) {
    return 'opponent';
  }
  return 'ally';
}

/**
 * Pure state-diff function returning ordered sound cues between two consecutive table snapshots.
 * Returns [] on initial hydration or session switch so rejoining never bursts stale cues.
 */
export function diffTableSoundEvents(
  prev: TableSoundSnapshot | null,
  next: TableSoundSnapshot,
  mySeat: number,
  options: { includeLeaveEvents?: boolean; myWasDeputy?: boolean } = {},
): TableSoundEvent[] {
  if (!prev || prev.sessionKey !== next.sessionKey) {
    return [];
  }

  const events: TableSoundEvent[] = [];
  const includeLeaveEvents = options.includeLeaveEvents !== false;
  const sameDeal = prev.round === next.round && prev.dealSeq === next.dealSeq;

  // 1. Opponent disconnect / permanent leave / reconnect transitions
  if (includeLeaveEvents && prev.players.length > 0 && next.players.length > 0) {
    for (const pNext of next.players) {
      if (pNext.seat === mySeat) continue;
      const pPrev = prev.players.find(p => p.seat === pNext.seat);
      if (!pPrev) continue;

      if (!pPrev.abandoned && pNext.abandoned) {
        events.push({ type: 'opponent-leave', seat: pNext.seat, kind: 'abandon' });
      } else if (!pPrev.disconnected && pNext.disconnected && !pNext.abandoned) {
        events.push({ type: 'opponent-leave', seat: pNext.seat, kind: 'disconnect' });
      } else if (pPrev.disconnected && !pNext.disconnected && !pNext.abandoned) {
        events.push({ type: 'opponent-rejoin', seat: pNext.seat });
      }
    }
  }

  // 2. Card play transitions (same deal)
  let addedCardInUpdate = false;
  if (sameDeal && (next.phase === 'play' || next.phase === 'trick-end')) {
    const prevIds = new Set(prev.trickNo === next.trickNo ? prev.trick.map(t => `${t.seat}:${t.card.id}`) : []);
    const newlyPlayed = next.trick.filter(t => !prevIds.has(`${t.seat}:${t.card.id}`));
    if (newlyPlayed.length > 0) {
      // Only sound the latest newly arrived card to keep audio crisp even if multiple arrived in one tick
      const latest = newlyPlayed[newlyPlayed.length - 1];
      addedCardInUpdate = true;
      if (latest.seat === mySeat) {
        events.push({ type: 'self-card-play', card: latest.card });
      } else {
        events.push({
          type: 'opponent-card-play',
          seat: latest.seat,
          card: latest.card,
          options: {
            isFace: FACE.includes(latest.card.rank),
            isSpecial: isSpecialPlayedCard(latest.card, next.contract?.suit, next.trickNo),
          },
        });
      }
    }
  }

  // 3. Deputy call card reveal transition
  if (
    sameDeal &&
    prev.contract &&
    next.contract &&
    !prev.contract.solo &&
    !next.contract.solo &&
    !prev.contract.revealedCall &&
    next.contract.revealedCall
  ) {
    events.push({ type: 'deputy-reveal' });
  }

  // 4. Trick-end resolution transition
  const enteredTrickEnd =
    sameDeal &&
    next.phase === 'trick-end' &&
    (prev.phase !== 'trick-end' || prev.trickNo !== next.trickNo);

  const skippedDirectlyToNextTrick =
    sameDeal &&
    prev.phase === 'play' &&
    next.phase === 'play' &&
    next.trickNo > prev.trickNo &&
    next.lastTrickWinner !== null;

  if ((enteredTrickEnd || skippedDirectlyToNextTrick) && next.lastTrickWinner !== null) {
    const outcome = resolveTrickEndOutcome(
      next.lastTrickWinner,
      mySeat,
      next.contract,
      next.myHandIds,
      options.myWasDeputy,
    );
    events.push({
      type: 'trick-end',
      winnerSeat: next.lastTrickWinner,
      outcome,
      delaySec: addedCardInUpdate ? 0.13 : 0,
    });
  }

  return events;
}

/** Determines whether an incoming live chat message should trigger the chat notification sound. */
export function shouldPlayChatReceiveSound(
  msg: { from?: string; text?: string; self?: boolean },
  myDisplayName?: string | null,
): boolean {
  if (!msg || !String(msg.text || '').trim()) return false;
  if (typeof msg.self === 'boolean') return !msg.self;
  const sender = String(msg.from || '').trim();
  const mine = String(myDisplayName || '').trim();
  if (!sender || !mine) return true;
  return sender !== mine;
}
