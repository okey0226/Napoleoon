// bid-strategy.ts — Joint C(12,2)=66 Open-Kitty Optimization, Deputy Call Synergy & Bid EV Strategy

import { SUITS, RANKS, FACE, SV, sameColorSuitOf, defaultStrategy } from './constants.ts';
import type { BidEntry, BidSignalInfo, BidSuit, Card, Suit, StrategyParams, TrickEntry } from './constants.ts';
import { computeSuitRunoutCombos, computeHandRunoutSummary } from './ai-combinatorics.ts';
import { computeV2BidRatingEV, computeV2PassRatingEV, type V2BidRatingContext } from './external-rating.ts';

function groupBySuit(hand: Card[]): Record<string, Card[]> {
  const g: Record<string, Card[]> = {};
  for (const s of SUITS) g[s] = [];
  for (const c of hand) if (g[c.suit]) g[c.suit].push(c);
  for (const s of SUITS) g[s].sort((a, b) => RANKS.indexOf(b.rank) - RANKS.indexOf(a.rank));
  return g;
}

function makeRng(seed: number): () => number {
  let s = (seed >>> 0) || 1;
  return function () {
    s = (s + 0x6D2B79F5) | 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hashSeed(...args: Array<string | number>): number {
  let h = 2166136261 >>> 0;
  const str = args.join(':');
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

function shuffleInPlace<T>(arr: T[], rng: () => number): T[] {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
  return arr;
}

function cardPowerLocal(contract: { suit?: string } | null | undefined, trickNo: number, card: Card | undefined, trick: TrickEntry[]): number {
  if (!card) return 0;
  const ledSuit = trick.length > 0 && trick[0]?.card ? trick[0].card.suit : card.suit;
  const allSame = trick.every(x => x.card.suit === ledSuit);
  const sameTwoEligible = allSame && trick.length >= 1;
  const mighty = trick.some(x => x.card.id === '♠A');
  if (mighty && card.id === '♥Q') return 10000;
  if (card.id === '♠A') return 9000;
  const isNT = !contract || contract.suit === 'NT';
  const trump = isNT ? null : contract.suit;
  if (!isNT && trump && card.rank === 'J' && card.suit === trump) return 8000;
  if (!isNT && trump && card.rank === 'J' && card.suit !== trump && sameColorSuitOf(trump) === card.suit) return 7000;
  if (trickNo > 0 && sameTwoEligible && card.rank === '2' && card.suit === ledSuit) return 6000;
  if (!isNT && trump && card.suit === trump) return 5000 + RANKS.indexOf(card.rank);
  if (card.suit === ledSuit) return 3000 + RANKS.indexOf(card.rank);
  return 1000 + RANKS.indexOf(card.rank);
}

// ============================================================
// Layer 1: Offensive Assets
// ============================================================
function analyzeOffensive(hand: Card[], trump: BidSuit, context: Record<string, any>) {
  const isNT = trump === 'NT';
  const groups = groupBySuit(hand);
  const playedCards: Card[] = context.playedCards || [];
  const discardedKitty: Card[] = context.discardedKitty || [];
  const hasMighty = hand.some(c => c.id === '♠A');
  const hasShadow = hand.some(c => c.id === '♥Q');
  const shadowSafe = playedCards.some(c => c.id === '♥Q') || discardedKitty.some(c => c.id === '♥Q');
  const trumpJ = !isNT ? groups[trump].find(c => c.rank === 'J') : null;
  const sameColorJ = !isNT ? groups[sameColorSuitOf(trump)].find(c => c.rank === 'J') : null;
  const trumps = isNT ? [] : groups[trump];

  const absolute: any[] = [];
  const conditional: any[] = [];
  const potential: any[] = [];

  if (hasMighty) {
    if (!hasShadow && shadowSafe) absolute.push({ cardId: '♠A', type: 'mighty', certainty: 1.0, expectedPoints: 0.3 });
    else if (!hasShadow && !shadowSafe) conditional.push({ cardId: '♠A', type: 'mighty_shadow_risk', certainty: 0.72, expectedPoints: 0.3 });
    else absolute.push({ cardId: '♠A', type: 'mighty_defended', certainty: 1.0, expectedPoints: 0.3 });
  }
  if (trumpJ) absolute.push({ cardId: trumpJ.id, type: 'trumpJ', certainty: 1.0, expectedPoints: 0.5 });
  if (sameColorJ) {
    const risk = trumpJ ? 0 : 0.25;
    conditional.push({ cardId: sameColorJ.id, type: 'sameColorJ', certainty: 1.0 - risk, expectedPoints: 0.5 });
  }
  if (!isNT && trump !== '♠' && trumps.some(c => c.rank === 'A')) absolute.push({ cardId: `${trump}A`, type: 'trumpA', certainty: 0.88, expectedPoints: 0.5 });
  if (!isNT && trumps.some(c => c.rank === 'K')) {
    if (trump !== '♠' && trumps.some(c => c.rank === 'A')) {
      conditional.push({ cardId: `${trump}K`, type: 'trumpK', certainty: 0.75, expectedPoints: 0.5 });
    } else if (trump === '♠' && (trumpJ || sameColorJ || trumps.length >= 4)) {
      const kCert = (trumpJ && sameColorJ) ? 0.85 : trumpJ ? 0.70 : 0.52;
      conditional.push({ cardId: `${trump}K`, type: 'trumpK', certainty: kCert, expectedPoints: 0.5 });
    }
  }

  for (const suit of SUITS) {
    if (suit === trump) continue;
    const ace = groups[suit].find(c => c.rank === 'A' && c.id !== '♠A');
    if (!ace) continue;
    const two = groups[suit].find(c => c.rank === '2');
    const twoPlayed = playedCards.some(c => c.id === `${suit}2`) || discardedKitty.some(c => c.id === `${suit}2`);
    const cutRisk = (two || twoPlayed) ? 0 : 0.18;
    conditional.push({ cardId: ace.id, type: cutRisk === 0 ? 'sideA_safe' : 'sideA_cut_risk', certainty: 1 - cutRisk, expectedPoints: 0.8 });
  }

  // Value '2' + 'A' double-win control (Same-2 guard, including ♠2+♠A in NT), standalone trump '2', and live side '2' in NT
  for (const suit of SUITS) {
    const ace = groups[suit].find(c => c.rank === 'A' && (isNT || c.id !== '♠A'));
    const two = groups[suit].find(c => c.rank === '2');
    if (two && ace) {
      conditional.push({ cardId: two.id, type: 'sameTwoGuard', certainty: 0.78, expectedPoints: 0.55 });
    } else if (two && suit === trump && !isNT && trumps.length >= 4) {
      potential.push({ cardId: two.id, type: 'trumpSameTwo', suit, certainty: 0.58, expectedPoints: 0.45 });
    } else if (two && isNT && groups[suit].length >= 1 && groups[suit].length <= 3) {
      potential.push({ cardId: two.id, type: 'ntSideSameTwo', suit, certainty: 0.45, expectedPoints: 0.35 });
    }
  }

  // General Combinatorial Suit-Runout Analysis (ANY length & ANY honor structure: A-K-10-7-4, K-Q-J-9-5,
  // A-Q-10-8-5-3, Q-J-10-8-5, 9-8-7-6-5-4, and Color trump suits with 正J/裏J!)
  const seenIds = new Set<string>();
  for (const c of playedCards) seenIds.add(c.id);
  for (const c of discardedKitty) seenIds.add(c.id);
  const handLen = Math.max(1, hand.length);
  const seatCounts = [handLen, handLen, handLen, handLen, handLen];
  const emptyVoids: Array<Record<string, boolean>> = [{}, {}, {}, {}, {}];
  const kittyUnseen = discardedKitty.length > 0 ? 0 : 2;
  const trumpSuitVal: Suit | null = isNT ? null : (trump as Suit);
  const sameColor = isNT ? null : sameColorSuitOf(trump);
  const unseenTrumpCount = isNT
    ? 0
    : Math.max(
        0,
        14 -
          trumps.length -
          (sameColorJ ? 1 : 0) -
          playedCards.filter(c => c.suit === trump || (!!sameColor && c.id === `${sameColor}J`)).length -
          discardedKitty.filter(c => c.suit === trump || (!!sameColor && c.id === `${sameColor}J`)).length,
      );
  const hasEntryForKnockout = hasMighty || absolute.length >= 1 || conditional.some(w => w.type === 'sideA_safe' || w.type === 'sideA_cut_risk');

  for (const suit of SUITS) {
    const cards = groups[suit];
    const isT = !isNT && suit === trump;
    if (cards.length < 2 && !(isT && sameColorJ)) continue;

    const run = computeSuitRunoutCombos({
      suit,
      mySeat: 0,
      hand,
      seenIds,
      voids: emptyVoids,
      seatHandCounts: seatCounts,
      trickNo: 0,
      isNT,
      enemyMask: [false, true, true, true, true],
      kittyUnseenCount: kittyUnseen,
      trumpSuit: trumpSuitVal,
      unseenTrumps: unseenTrumpCount,
      skipDetails: true,
    });

    if (isT) {
      // Extra trump-suit runout wins beyond already-counted 正J / 裏J / trumpA / trumpK
      let countedTopTrumps = 0;
      if (trumpJ) countedTopTrumps += 1;
      if (sameColorJ) countedTopTrumps += 0.85;
      if (trumps.some(c => c.rank === 'A')) countedTopTrumps += 0.9;
      if (trumps.some(c => c.rank === 'K') && trumps.some(c => c.rank === 'A')) countedTopTrumps += 0.75;
      const extraTrumpWins = Math.max(0, run.expectedTotalRunoutWins - countedTopTrumps);
      const hasEitherJack = Boolean(trumpJ || sameColorJ);
      const hasTrumpA = trumps.some(c => c.rank === 'A');
      const jackControlScale = hasEitherJack ? 1.0 : (hasTrumpA ? 0.55 : 0.28);
      const clearBonus = (hasEitherJack && run.clearBeforeLastCardProb >= 0.55)
        ? 0.35 * run.clearBeforeLastCardProb * (trumpJ && sameColorJ ? 1.0 : 0.8)
        : 0;
      const totalExtra = extraTrumpWins * 0.52 * jackControlScale + clearBonus;
      if (totalExtra >= 0.18) {
        potential.push({
          type: 'trumpRunout',
          suit,
          expectedWins: run.expectedTotalRunoutWins,
          exhaustProb: run.exhaustAllOppsProb,
          certainty: Math.min(1.6, totalExtra),
          expectedPoints: totalExtra * 0.65,
        });
      }
      continue;
    }

    // Side suit (or any suit in NT): subtract already-counted top A so we never double-count!
    const hasAceHere = cards.some(c => c.rank === 'A');
    const alreadyCounted = hasAceHere
      ? (isNT ? (suit === '♠' && hasMighty && !hasShadow && !shadowSafe ? 0.72 : 0.82) : 0.95)
      : 0;
    // Discount suits missing 2+ top stoppers if hand lacks re-entries to cash after knocking them out
    const knockoutAccess = run.topMissingStoppers === 0
      ? 1.0
      : run.topMissingStoppers === 1
        ? (hasEntryForKnockout ? 0.85 : 0.45)
        : (hasEntryForKnockout ? 0.55 : 0.25);

    let blendedWins: number;
    if (isNT) {
      blendedWins = run.expectedUninterruptedWins * 0.45 + run.expectedTotalRunoutWins * 0.55 * knockoutAccess;
    } else {
      // In Color contracts, side-suit runout unlocks reliably only when Napoleon holds trump control (正J / ♠A)
      const hasTrumpControl = Boolean(hasMighty || trumpJ);
      const baseUnlock = trumps.length >= 5 ? 0.52 : trumps.length >= 4 ? 0.34 : 0.18;
      const phase2Unlock = hasTrumpControl ? baseUnlock : baseUnlock * 0.55;
      blendedWins = run.effectiveRunoutWins * (1 - phase2Unlock) + run.expectedTotalRunoutWins * phase2Unlock * knockoutAccess;
    }

    const extraRunoutRaw = Math.max(0, blendedWins - alreadyCounted);
    const hasSideHonorStopper = cards.some(c => c.rank === 'A' || c.rank === 'K');
    const extraRunout = (!isNT && !hasSideHonorStopper && run.topMissingStoppers >= 2)
      ? extraRunoutRaw * 0.45
      : extraRunoutRaw;
    if (extraRunout >= 0.22) {
      potential.push({
        type: 'longRun',
        suit,
        effectiveRun: Math.round(extraRunout * 100) / 100,
        expectedTotalWins: run.expectedTotalRunoutWins,
        expectedUninterruptedWins: run.expectedUninterruptedWins,
        certainty: isNT ? Math.min(4.8, extraRunout * 1.05) : Math.min(1.85, extraRunout * 0.56),
        expectedPoints: extraRunout * 0.58,
      });
    }
  }

  if (!isNT && trumps.length >= 4) {
    let voidRuffBudget = 0.72;
    const voidCands = SUITS
      .filter(s => s !== trump && groups[s].length <= 1)
      .sort((a, b) => groups[a].length - groups[b].length);
    for (const suit of voidCands) {
      if (voidRuffBudget <= 0.05) break;
      const len = groups[suit].length;
      if (len === 1 && groups[suit][0].rank === 'A') continue;
      const rawRuff = len === 0 ? 0.42 : 0.18;
      const credit = Math.min(voidRuffBudget, rawRuff);
      voidRuffBudget -= credit;
      potential.push({ type: 'voidRuff', suit, certainty: credit, expectedPoints: credit * 0.55 });
    }
  }

  return {
    absolute,
    conditional,
    potential,
    totalAbsolute: absolute.length,
    totalConditional: conditional.reduce((s, w) => s + w.certainty, 0),
    totalPotential: potential.reduce((s, w) => s + w.certainty, 0),
  };
}

// ============================================================
// Layer 2: Defensive Vulnerabilities
// ============================================================
function analyzeDefensive(hand: Card[], trump: BidSuit, context: Record<string, any>) {
  const isNT = trump === 'NT';
  const groups = groupBySuit(hand);
  const playedCards: Card[] = context.playedCards || [];
  const discardedKitty: Card[] = context.discardedKitty || [];
  const sameColor = isNT ? null : sameColorSuitOf(trump);
  const holdsSameColorJ = !!sameColor && hand.some(c => c.id === `${sameColor}J`);
  const trumps = isNT ? [] : groups[trump];
  const trumpCount = trumps.length + (holdsSameColorJ ? 1 : 0);
  const playedTrumps = isNT
    ? 0
    : playedCards.filter(c => c.suit === trump || (!!sameColor && c.id === `${sameColor}J`)).length;
  const enemyTrumps = isNT ? 0 : Math.max(0, 14 - trumpCount - playedTrumps);

  const losses: any[] = [];

  if (!isNT && trumpCount < 5) {
    const deficit = Math.max(0, 5 - trumpCount);
    if (deficit >= 1) {
      losses.push({
        type: 'TRUMP_EXHAUSTED',
        trickBand: [Math.max(6, 11 - deficit), 10],
        probability: Math.min(0.95, 0.45 + deficit * 0.13),
        expectedPointsLost: Math.min(5, deficit * 1.1),
        severity: deficit >= 2 ? 'high' : 'mid',
      });
    }
  }

  for (const suit of SUITS) {
    if (suit === trump) continue;
    const hasA = groups[suit].some(c => c.rank === 'A' && c.id !== '♠A');
    const has2 = groups[suit].some(c => c.rank === '2');
    if (!hasA || has2) continue;
    if (playedCards.some(c => c.id === `${suit}2`) || discardedKitty.some(c => c.id === `${suit}2`)) continue;
    losses.push({ type: 'SAME_TWO_CUT', suit, trickBand: [2, 6], probability: 0.55, expectedPointsLost: 1.0, severity: 'mid' });
  }

  const hasMighty = hand.some(c => c.id === '♠A');
  const hasShadow = hand.some(c => c.id === '♥Q');
  const shadowPlayed = playedCards.some(c => c.id === '♥Q') || discardedKitty.some(c => c.id === '♥Q');
  if (hasMighty && !hasShadow && !shadowPlayed) {
    losses.push({ type: 'SHADOW_HUNT', trickBand: [1, 4], probability: 0.5, expectedPointsLost: 0.8, severity: 'mid' });
  }

  for (const suit of SUITS) {
    if (suit === trump) continue;
    if (groups[suit].length === 0) {
      const cutAbility = !isNT ? (trumpCount >= 3 ? 0.6 : trumpCount >= 1 ? 0.3 : 0) : 0;
      if (cutAbility < 0.5) {
        losses.push({ type: 'VOID_LOSS', suit, trickBand: [1, 5], probability: 0.7 - cutAbility * 0.4, expectedPointsLost: 2.0, severity: 'high' });
      }
    }
  }

  if (!isNT && trumpCount > 0) {
    const top = trumps[0];
    const hasJ = trumps.some(c => c.rank === 'J');
    const sameColor = sameColorSuitOf(trump);
    const hasSameJ = groups[sameColor].some(c => c.rank === 'J');
    const hasA = trumps.some(c => c.rank === 'A');
    const sideAceCnt = SUITS.filter(s => s !== trump && groups[s].some(c => c.rank === 'A')).length;
    if (!hasJ && !hasSameJ) {
      losses.push({
        type: 'TRUMP_NO_JACKS',
        trickBand: [1, 6],
        probability: 0.72,
        expectedPointsLost: hasA ? 1.3 : 2.5,
        severity: 'high',
      });
    }
    if (!hasJ && !hasA && (!top || RANKS.indexOf(top.rank) < RANKS.indexOf('K'))) {
      losses.push({ type: 'TRUMP_BATTLE', trickBand: [3, 7], probability: 0.45, expectedPointsLost: 1.2, severity: 'mid' });
    }
    if (!hasMighty && !hasJ && !hasSameJ && !hasA && sideAceCnt === 0) {
      losses.push({ type: 'NO_BOSS_CONTROL', trickBand: [1, 7], probability: 0.85, expectedPointsLost: 2.2, severity: 'high' });
    } else if (!hasMighty && sideAceCnt === 0) {
      losses.push({
        type: 'NO_SIDE_STOPPERS',
        trickBand: [1, 6],
        probability: hasSameJ ? 0.65 : 0.78,
        expectedPointsLost: hasSameJ ? 1.8 : 2.6,
        severity: 'high',
      });
    } else if (trump === '♠' && hasMighty && sideAceCnt === 0 && !hasJ) {
      losses.push({
        type: 'NO_SIDE_STOPPERS',
        trickBand: [1, 6],
        probability: 0.60,
        expectedPointsLost: 1.1,
        severity: 'mid',
      });
    }
  }

  const sideSuits = SUITS.filter(s => s !== trump);
  const myLongest = sideSuits.reduce((best, s) => {
    const cnt = groups[s].length;
    return cnt > best.cnt ? { suit: s, cnt } : best;
  }, { suit: null as string | null, cnt: 0 });
  if (!isNT && myLongest.cnt < 3) {
    losses.push({ type: 'LONG_SUIT_RUN', trickBand: [4, 8], probability: 0.4, expectedPointsLost: 1.5, severity: 'mid' });
  }

  if (isNT) {
    const minLen = Math.min(...SUITS.map(s => groups[s].length));
    if (minLen === 0) losses.push({ type: 'NT_VOID_WEAKNESS', trickBand: [1, 5], probability: 0.75, expectedPointsLost: 2.5, severity: 'high' });
    if (!hasMighty) {
      losses.push({ type: 'NT_NO_MIGHTY', trickBand: [1, 7], probability: 0.72, expectedPointsLost: 2.0, severity: 'high' });
    }
    const weakSingletonCount = SUITS.filter(s => groups[s].length === 1 && !groups[s].some(c => c.rank === 'A')).length;
    if (weakSingletonCount >= 1) {
      losses.push({ type: 'NT_SINGLETON_EXPOSED', trickBand: [2, 7], probability: 0.55, expectedPointsLost: 1.4, severity: 'mid' });
    }
  }

  return {
    losses: losses.sort((a, b) => b.expectedPointsLost * b.probability - a.expectedPointsLost * a.probability),
    totalExpectedLostPoints: losses.reduce((s, l) => s + l.expectedPointsLost * l.probability, 0),
    myTrumps: trumpCount,
    enemyTrumps,
  };
}

// ============================================================
// Layer 3: Point Distribution & Received Signal Synergy
// ============================================================
export interface DeputyExpectationResult {
  calledCardScore: number;
  calledWinProb: number;
  uncalledNaturalScore: number;
  ntVoidPenalty: number;
  signalBoost: number;
  deputyExpected: number;
  suitExpectations: Record<Suit, number>;
}

/**
 * Quantifies "期待" (Deputy Round-Win & Point Expectation):
 * Models how likely the Deputy is to win a round cleanly with a '2' or high card
 * (either via the called card or natural unseen 2s/Aces/Kings) and earn feed points,
 * accounting for Napoleon's suit lengths, 2-guards, K+Q synergies, NT voids, and auction signals.
 */
export function evaluateDeputyExpectation(
  hand: Card[],
  trump: BidSuit,
  context: Record<string, any> = {},
): DeputyExpectationResult {
  const isNT = trump === 'NT';
  const sameColor = isNT ? null : sameColorSuitOf(trump);
  const groups = groupBySuit(hand || []);
  const playedCards: Card[] = context.playedCards || [];
  const discardedKitty: Card[] = context.discardedKitty || [];
  const receivedSignals: BidSignalInfo[] = context.receivedSignals || [];
  const calledCard: Card | null = context.calledCard || null;
  const bidNum: number = Number(context.bidNum ?? context.num ?? context.targetBid ?? 14);

  const inHand = (id: string) => (hand || []).some(c => c.id === id);
  const isSeenOut = (id: string) =>
    playedCards.some(c => c.id === id) || discardedKitty.some(c => c.id === id);

  // Partner signal boost (S1/S2/S3/S4) — only count signals matching this suit/color, deduplicated per seat
  let signalBoost = 0;
  const matchedSeats = new Set<number>();
  let strongestSignalW = 0;
  for (const s of receivedSignals) {
    const code = (s as any).intent || s.type;
    if (!['S1', 'S2', 'S3', 'S4'].includes(code)) continue;
    const tSuit = (s as any).targetSuit;
    const sSuit = s.suit;
    const matchesColor =
      code === 'S4'
        ? (isNT || !tSuit || tSuit === trump || (sameColor ? tSuit === sameColor : false))
        : (
            sSuit === trump ||
            (!isNT && sSuit && sameColor && sSuit === sameColor) ||
            (!isNT && tSuit && (tSuit === trump || (sameColor ? tSuit === sameColor : false)))
          );
    if (!matchesColor) continue;
    const seatKey = typeof (s as any).seat === 'number'
      ? (s as any).seat
      : (typeof (s as any).from === 'number' ? (s as any).from : matchedSeats.size + 10);
    matchedSeats.add(seatKey);
    const w = code === 'S3' ? 1.15 : code === 'S4' ? 1.05 : code === 'S1' ? 0.95 : 0.80;
    if (w > strongestSignalW) strongestSignalW = w;
  }
  if (matchedSeats.size > 0) {
    signalBoost = Math.min(1.45, strongestSignalW + Math.max(0, matchedSeats.size - 1) * 0.25);
  }

  const myTrumps = isNT ? 0 : groups[trump].length;
  const hasMighty = inHand('♠A');
  const hasShadow = inHand('♥Q');
  const shadowOut = isSeenOut('♥Q');
  const hasTrumpJ = !isNT && inHand(`${trump}J`);
  const hasSameColorJ = !isNT && !!sameColor && inHand(`${sameColor}J`);
  const hasTrumpA = !isNT && inHand(`${trump}A`);
  const sideAcesHeldCount = SUITS.filter(s => s !== trump && s !== '♠' && inHand(`${s}A`)).length;
  const missingSideAcesCount = SUITS.filter(s => s !== trump && s !== '♠' && !inHand(`${s}A`) && !isSeenOut(`${s}A`)).length;
  const missingCoreRolesCount =
    (!hasMighty && !isSeenOut('♠A') ? 1 : 0) +
    (!isNT && !hasTrumpJ && !isSeenOut(`${trump}J`) ? 1 : 0) +
    (!isNT && !!sameColor && !hasSameColorJ && !isSeenOut(`${sameColor}J`) ? 1 : 0);
  const missingMajorTrumpCount = isNT
    ? 0
    : ((!hasTrumpJ && !isSeenOut(`${trump}J`) ? 1 : 0) +
       (!hasSameColorJ && !isSeenOut(`${sameColor}J`) ? 1 : 0) +
       (trump !== '♠' && !hasTrumpA && !isSeenOut(`${trump}A`) ? 1 : 0));

  // 1. Per-suit expectation profile (for both called-card evaluation & Deputy's natural 2/high-card expectation)
  const suitExpectations: Record<Suit, number> = { '♣': 0, '♦': 0, '♥': 0, '♠': 0 };
  let ntVoidPenalty = 0;
  let naturalTwoHighSum = 0;

  for (const s of SUITS) {
    const cardsInSuit = groups[s];
    const len = cardsInSuit.length;
    const holdsA = cardsInSuit.some(c => c.rank === 'A' && c.id !== '♠A');
    const holdsK = cardsInSuit.some(c => c.rank === 'K');
    const holdsQ = cardsInSuit.some(c => c.rank === 'Q');
    const holds2 = cardsInSuit.some(c => c.rank === '2');
    const aSeen = isSeenOut(`${s}A`);
    const kSeen = isSeenOut(`${s}K`);
    const twoSeen = isSeenOut(`${s}2`);
    const twoDiscarded = discardedKitty.some(c => c.id === `${s}2`);

    let suitExp = 0;
    // Same-2 expectation: if s2 is still unseen in enemy/Deputy pool, can Deputy cash it cleanly?
    if (!holds2 && !twoSeen && !(s === '♠' && hasMighty)) {
      if (isNT) {
        if (len === 0) {
          // Being void in NT prevents Nap from following suit and directly kills Deputy's Same-2 in `s`!
          ntVoidPenalty += 0.55;
          suitExp -= 0.45;
        } else if (len >= 1 && len <= 3) {
          suitExp += 0.24;
        } else {
          suitExp += 0.08; // 4+ length leaves fewer cards outside, slightly higher enemy-void risk
        }
      } else if (s !== trump) {
        if (len >= 1 && len <= 3) suitExp += 0.18;
        else if (len === 0) suitExp -= 0.08;
      }
    } else if (twoDiscarded) {
      // Discarding a live '2' kills a Same-2 round win for our side
      suitExp -= 0.18;
    }

    // Natural Ace / promoted K expectation in Deputy's ~9 other cards
    if (!holdsA && !aSeen && !(s === '♠')) {
      if (holdsK && holdsQ) suitExp += 0.28; // Nap K+Q draws or connects cleanly to Deputy's A
      else if (holds2) suitExp += 0.26; // Nap '2' protects Deputy's A from enemy Same-2
      else if (len >= 1 && len <= 2) suitExp += 0.14;
      else if (isNT && len === 0) suitExp -= 0.16;
    } else if (holdsA && !holdsK && !kSeen) {
      // Nap holds A -> Deputy's K can win Round 2 or feed cleanly
      if (len >= 2 && !twoDiscarded) suitExp += 0.16;
    }

    suitExpectations[s] = suitExp;
    if (!calledCard || calledCard.suit !== s) {
      naturalTwoHighSum += Math.max(-0.25, suitExp);
    }
  }

  // Natural uncalled Deputy contribution: Deputy also holds ~9 unseen cards (~24% share of remaining 2s/high cards)
  const uncalledNaturalScore = Math.max(0.15, Math.min(1.45, 0.52 + naturalTwoHighSum * 0.55));

  // 2. Called-card "期待" score & win probability
  let calledCardScore = 1.85;
  let calledWinProb = 0.80;

  if (calledCard) {
    const cs = calledCard.suit;
    const len = groups[cs]?.length ?? 0;
    const holdsTwo = inHand(`${cs}2`);
    const twoOut = isSeenOut(`${cs}2`);
    const holdsAce = inHand(`${cs}A`) && calledCard.id !== '♠A';
    const holdsK = inHand(`${cs}K`);
    const holdsQ = inHand(`${cs}Q`);

    if (calledCard.id === '♠A') {
      calledWinProb = (hasShadow || shadowOut) ? 0.97 : 0.90;
      calledCardScore = 3.85 + ((hasShadow || shadowOut) ? 0.30 : 0);
    } else if (!isNT && calledCard.rank === 'J' && cs === trump) {
      calledWinProb = 0.96;
      calledCardScore = 3.65 + (myTrumps >= 4 ? 0.12 : 0) + (!hasSameColorJ && !isSeenOut(`${sameColor}J`) ? 0.12 : 0);
    } else if (!isNT && sameColor && calledCard.rank === 'J' && cs === sameColor) {
      const trumpJOut = hasTrumpJ || isSeenOut(`${trump}J`);
      calledWinProb = trumpJOut ? 0.92 : 0.79;
      calledCardScore = (trumpJOut ? 3.55 : 2.95) + (myTrumps >= 4 ? 0.08 : 0);
    } else if (!isNT && cs === trump && calledCard.rank === 'A') {
      calledWinProb = holdsTwo || twoOut ? 0.95 : 0.80;
      const rawTrumpA = 2.35 + (holdsTwo ? 0.35 : 0) + (hasTrumpJ ? 0.15 : 0);
      calledCardScore = missingCoreRolesCount > 0 ? Math.min(3.05, rawTrumpA) : rawTrumpA;
    } else if (calledCard.id === '♥Q') {
      if (hasMighty && missingCoreRolesCount === 0) {
        // Guarding ♠A against ♥Q snipe wins when Napoleon already holds ALL core role cards (♠A, 正J, 裏J)
        // and either misses no major honors/Side Aces or is on an 18+ sweep bid.
        const ownsCoreColorHonors = !isNT && hasTrumpJ && hasSameColorJ;
        const ownsCoreNTHonors = isNT && sideAcesHeldCount >= 2;
        if (missingSideAcesCount === 0 && missingMajorTrumpCount === 0) {
          calledWinProb = 0.85;
          calledCardScore = 2.75;
        } else if (bidNum >= 18 && (isNT || ownsCoreColorHonors)) {
          calledWinProb = 0.88;
          calledCardScore = 3.10;
        } else if (bidNum >= 18) {
          calledWinProb = 0.78;
          calledCardScore = 2.55;
        } else if (bidNum === 17 && (isNT ? sideAcesHeldCount >= 3 : (ownsCoreColorHonors && hasTrumpA))) {
          calledWinProb = 0.80;
          calledCardScore = 2.50;
        } else if (bidNum === 17 && (ownsCoreColorHonors || ownsCoreNTHonors)) {
          calledWinProb = 0.74;
          calledCardScore = 2.15;
        } else if (isNT) {
          calledWinProb = sideAcesHeldCount >= 3 ? 0.75 : (ownsCoreNTHonors ? 0.66 : 0.56);
          calledCardScore = sideAcesHeldCount >= 3 ? 2.30 : (ownsCoreNTHonors ? 1.65 : 1.15);
        } else if (ownsCoreColorHonors && hasTrumpA) {
          calledWinProb = 0.68;
          calledCardScore = 1.75;
        } else if (ownsCoreColorHonors) {
          calledWinProb = 0.64;
          calledCardScore = 1.50;
        } else {
          calledWinProb = 0.50;
          calledCardScore = 0.95;
        }
      } else {
        calledWinProb = hasMighty ? 0.45 : 0.35;
        calledCardScore = hasMighty ? 0.85 : 0.65;
      }
    } else if (calledCard.rank === 'A') {
      // Side Ace expectation: Same-2 guard + K/Q synergy + safe connector length vs void/over-length risk
      const twoImmunity = holdsTwo ? 0.65 : (twoOut ? 0.25 : 0);
      const kqSynergy = (holdsK && holdsQ) ? 0.85 : (holdsK ? 0.45 : 0);
      const lenSynergy = len === 1
        ? 0.32
        : len === 2
          ? 0.18
          : len === 0
            ? (isNT ? -0.55 : (myTrumps >= 5 ? -0.12 : -0.32))
            : Math.max(-0.55, -0.18 * (len - 2));
      const pTwoSafe = holdsTwo || twoOut ? 0.96 : 0.80;
      const pRuffSafe = isNT ? 1.0 : (myTrumps >= 5 ? 0.90 : len === 0 ? 0.78 : len === 1 ? 0.90 : 0.84);
      calledWinProb = Math.max(0.35, Math.min(0.96, pTwoSafe * pRuffSafe));
      const rawSideAce = 1.65 + twoImmunity + kqSynergy + lenSynergy;
      calledCardScore = missingCoreRolesCount > 0 ? Math.min(3.05, rawSideAce) : rawSideAce;
    } else if (!isNT && cs === trump && calledCard.rank === '2') {
      const holdsTrumpA = inHand(`${trump}A`);
      calledWinProb = myTrumps >= 4 ? 0.76 : 0.56;
      const rawTrumpTwo = 1.35 + (holdsTrumpA ? 0.40 : 0) + (myTrumps >= 4 ? 0.25 : -0.20);
      calledCardScore = missingCoreRolesCount > 0 ? Math.min(1.65, rawTrumpTwo) : rawTrumpTwo;
    } else if (!isNT && cs === trump && calledCard.rank === 'K') {
      const holdsTrumpA = inHand(`${trump}A`);
      calledWinProb = holdsTrumpA ? 0.82 : 0.55;
      const rawTrumpK = 1.30 + (holdsTrumpA ? 0.40 : 0);
      calledCardScore = missingCoreRolesCount > 0 ? Math.min(1.65, rawTrumpK) : rawTrumpK;
    } else if (calledCard.rank === 'K') {
      // Side K: huge expectation when Napoleon holds the suit's Ace (+ Q or 2)
      calledWinProb = holdsAce ? (holdsTwo ? 0.86 : 0.74) : 0.38;
      const rawSideK = 0.90 + (holdsAce ? 0.85 : 0) + (holdsTwo ? 0.35 : 0) + (holdsQ ? 0.25 : 0);
      calledCardScore = missingCoreRolesCount > 0 ? Math.min(1.85, rawSideK) : rawSideK;
    } else if (calledCard.rank === '2') {
      // Side '2': Deputy cashes a full Same-2 round! Needs Nap to hold >=1 connector (never void in NT!)
      const lenFit = len === 0
        ? (isNT ? -0.65 : -0.35)
        : (len <= 2 ? 0.28 : 0.05);
      calledWinProb = len === 0 ? 0.22 : (holdsAce ? 0.72 : 0.58);
      const rawSideTwo = 0.95 + (holdsAce && len <= 2 ? 0.55 : 0) + lenFit;
      calledCardScore = missingCoreRolesCount > 0 ? Math.min(1.60, rawSideTwo) : rawSideTwo;
    } else {
      calledWinProb = 0.35;
      calledCardScore = 0.65;
    }
  }

  const deputyExpected = Math.max(
    0.4,
    calledCardScore + uncalledNaturalScore + signalBoost * 0.60 - ntVoidPenalty,
  );

  return {
    calledCardScore,
    calledWinProb,
    uncalledNaturalScore,
    ntVoidPenalty,
    signalBoost,
    deputyExpected,
    suitExpectations,
  };
}

function analyzePoints(hand: Card[], trump: BidSuit, context: Record<string, any>) {
  const myFaces = hand.filter(c => FACE.includes(c.rank));
  const kittyFaces = (context.discardedKitty || []).filter((c: Card) => FACE.includes(c.rank)).length;
  const exp = evaluateDeputyExpectation(hand, trump, context);

  return {
    myFaceCount: myFaces.length,
    myFaces: myFaces.map(c => c.id),
    deputyExpected: exp.deputyExpected,
    deputyKitai: exp,
    signalBoost: exp.signalBoost,
    kittyFaces,
  };
}

function simulateFullRoundWithTactics(
  myHand: Card[],
  trump: BidSuit,
  context: Record<string, any>,
  playRolloutFn: ((ctx: any) => Card | null) | null,
  rng: () => number,
) {
  let calledCard: Card | null = context.calledCard || null;
  if (!calledCard && context.isSolo !== true) {
    const depEval = evaluateDeputyCallForBid(myHand, trump, context);
    if (depEval && depEval.best && depEval.best.type !== 'FALLBACK') {
      calledCard = depEval.best;
    }
  }
  const isSolo = context.isSolo === true || !calledCard || myHand.some(c => c.id === calledCard!.id);
  const measureMaxPoints = context.measureMaxPoints === true;
  const kittyPoints = (context.discardedKitty || []).filter((c: Card) => FACE.includes(c.rank)).length;
  const bidNum = measureMaxPoints
    ? (kittyPoints >= 1 ? Math.min(20, 20 - kittyPoints) : 20)
    : (context.bidNum || 14);

  const seen = new Set(myHand.map(c => c.id));
  (context.discardedKitty || []).forEach((c: Card) => seen.add(c.id));
  (context.playedCards || []).forEach((c: Card) => seen.add(c.id));
  const unseen: Card[] = [];
  for (const s of SUITS) {
    for (const r of RANKS) {
      const id = `${s}${r}`;
      if (!seen.has(id)) unseen.push({ suit: s, rank: r, id });
    }
  }
  shuffleInPlace(unseen, rng);

  const hands: Card[][] = [[], [], [], [], []];
  hands[0] = myHand.map(c => ({ ...c }));
  let poolIdx = 0;
  for (let s = 1; s < 5; s++) {
    for (let k = 0; k < 10 && poolIdx < unseen.length; k++) {
      hands[s].push(unseen[poolIdx++]);
    }
  }

  let deputy = -1;
  if (!isSolo && calledCard) {
    for (let s = 1; s < 5; s++) {
      if (hands[s].some(c => c.id === calledCard!.id)) {
        deputy = s;
        break;
      }
    }
  }
  if (!isSolo && deputy < 0) deputy = 0;
  const effectiveSolo = isSolo || deputy === 0;
  const napSide = effectiveSolo ? new Set([0]) : new Set([0, deputy]);
  const contract = {
    nap: 0,
    num: bidNum,
    suit: trump,
    solo: effectiveSolo,
    deputy: effectiveSolo ? 0 : deputy,
    revealedCall: false,
    call: calledCard,
  };

  const points = [0, 0, 0, 0, 0];
  const played: Array<{ id: string; suit: Card['suit']; rank: Card['rank']; seat: number }> = [];
  const voids: Array<Record<string, boolean>> = [{}, {}, {}, {}, {}];
  let active = 0;

  for (let t = 0; t < 10; t++) {
    if (hands.every(h => h.length === 0)) break;
    const trick: TrickEntry[] = [];
    for (let i = 0; i < 5; i++) {
      const seat = (active + i) % 5;
      const hand = hands[seat];
      if (!hand.length) break;
      const led = trick.length ? trick[0].card.suit : null;
      let legal = !led ? hand : (hand.some(c => c.suit === led) ? hand.filter(c => c.suit === led) : hand);
      if (t === 0 && trick.length === 0) {
        const nonTwos = legal.filter(c => c.rank !== '2');
        if (nonTwos.length > 0) legal = nonTwos;
      }
      if (!legal.length) break;

      const ctx = {
        hand,
        legal,
        trick,
        trickNo: t,
        contract,
        playedCards: played,
        voids,
        seat,
        deputy: contract.deputy,
        params: { ...(context.params || defaultStrategy()), enableTacticEngine: false, enableTrickAnalysis: true, enableEndgameSearch: false },
        call: calledCard,
        discardedKitty: context.discardedKitty || [],
        isRevealed: contract.revealedCall,
        isRollout: true,
        currentNapPoints: points[0] + (effectiveSolo ? 0 : (points[deputy] || 0)),
        points: points.slice(),
        allianceKittyPoints: kittyPoints,
        players: hands.map(h => ({ handCount: h.length })),
      };

      let chosen: Card | null = null;
      if (playRolloutFn) {
        try { chosen = playRolloutFn(ctx); } catch { chosen = null; }
      }
      if (!chosen || !legal.some(c => c.id === chosen!.id)) {
        const pool = (t === 0 && trick.length === 0 && legal.some(c => c.rank !== '2'))
          ? legal.filter(c => c.rank !== '2')
          : legal;
        chosen = pool.reduce((b, c) => cardPowerLocal(contract, t, c, trick) < cardPowerLocal(contract, t, b, trick) ? c : b, pool[0]);
      }
      if (t === 0 && trick.length === 0 && chosen.rank === '2' && legal.some(c => c.rank !== '2')) {
        chosen = legal.filter(c => c.rank !== '2')[0];
      }
      if (trick.some(e => e.card.id === '♥Q') && chosen.id === '♠A' && legal.some(c => c.id !== '♠A')) {
        chosen = legal.filter(c => c.id !== '♠A')[0];
      }

      hands[seat] = hand.filter(c => c.id !== chosen!.id);
      if (trick.length > 0) {
        const ledSuit = trick[0].card.suit;
        if (chosen.suit !== ledSuit) {
          voids[seat][ledSuit] = true;
        }
      }
      if (!contract.revealedCall && calledCard && chosen.id === calledCard.id) {
        contract.revealedCall = true;
      }
      played.push({ id: chosen.id, suit: chosen.suit, rank: chosen.rank, seat });
      trick.push({ seat, card: chosen });
    }
    if (trick.length < 5) break;
    const wEntry = trick.reduce((best, x) => cardPowerLocal(contract, t, x.card, trick) > cardPowerLocal(contract, t, best.card, trick) ? x : best, trick[0]);
    const w = wEntry.seat;
    const taken = trick.filter(e => FACE.includes(e.card.rank)).length;
    points[w] += taken;
    active = w;
    const napPts = points[0] + (effectiveSolo ? 0 : (points[deputy] || 0));
    const allyPts = points.reduce((sum, p, i) => sum + (napSide.has(i) ? 0 : p), 0) + kittyPoints;
    if (!measureMaxPoints) {
      if (napPts >= bidNum && (bidNum === 20 || allyPts >= 1)) break;
      if (allyPts > 20 - bidNum) break;
    }
  }

  const finalNap = points[0] + (effectiveSolo ? 0 : (points[deputy] || 0));
  return { napPoints: finalNap, made: finalNap >= bidNum && (bidNum === 20 || finalNap < 20) };
}

function computePMakeFromRollouts(
  myHand: Card[],
  trump: BidSuit,
  context: Record<string, any>,
  playRolloutFn: ((ctx: any) => Card | null) | null,
  sampleCount: number,
) {
  const n = Math.max(4, Math.min(24, sampleCount || 8));
  const results: number[] = [];
  const key = `${myHand.map(c => c.id).sort().join('|')}|${trump}|${context.bidNum || 14}`;
  const baseSeed = hashSeed(key);
  const kittyPoints = (context.discardedKitty || []).filter((c: Card) => FACE.includes(c.rank)).length;

  const rolloutCtx = { ...context, measureMaxPoints: true };
  for (let i = 0; i < n; i++) {
    const rng = makeRng((baseSeed + i * 8191) >>> 0);
    try {
      results.push(simulateFullRoundWithTactics(myHand, trump, rolloutCtx, playRolloutFn, rng).napPoints);
    } catch { /* skip */ }
  }

  if (!results.length) return { pMake: {} as Record<number, number>, avgNapPoints: 0, stdDev: 0, sampleCount: 0 };

  const pMake: Record<number, number> = {};
  for (let b = 13; b <= 20; b++) {
    if (b > 20 - kittyPoints) {
      pMake[b] = 0;
      continue;
    }
    let wins = 0;
    // Realistic probability of deliberately ducking under 20 when kittyPoints===0:
    // At 19 with 0 kitty faces you must lose EXACTLY 1 face card (0 busts as 20, 2+ busts under 19) -> very risky (~18%)!
    // At 18 with 0 kitty faces you must lose 1-2 face cards (~48%); true 18/19 sweeps come from discarding 1-2 faces to kitty!
    const controlledDuckCredit = b <= 16 ? 0.92 : b === 17 ? 0.82 : b === 18 ? 0.48 : 0.18;
    for (const pts of results) {
      if (b === 20) {
        if (pts >= 20) wins += 1;
      } else if (pts >= b && pts < 20) {
        wins += 1;
      } else if (pts >= 20 && kittyPoints === 0) {
        wins += controlledDuckCredit;
      }
    }
    pMake[b] = wins / results.length;
  }

  const avg = results.reduce((s, v) => s + v, 0) / results.length;
  const variance = results.reduce((s, v) => s + (v - avg) ** 2, 0) / results.length;
  return {
    pMake,
    sampleScores: results,
    avgNapPoints: avg,
    stdDev: Math.max(1.2, Math.sqrt(variance)),
    sampleCount: results.length,
  };
}

function erf(x: number): number {
  const sign = x < 0 ? -1 : 1;
  const ax = Math.abs(x);
  const a1 = 0.254829592;
  const a2 = -0.284496736;
  const a3 = 1.421413741;
  const a4 = -1.453152027;
  const a5 = 1.061405429;
  const p = 0.3275911;
  const t = 1 / (1 + p * ax);
  const y = 1 - (((((a5 * t + a4) * t + a3) * t + a2) * t + a1) * t) * Math.exp(-ax * ax);
  return sign * y;
}

function computePMakeFromScenarios(offensive: any, defensive: any, points: any, trump: BidSuit, hand: Card[]) {
  const pMake: Record<number, number> = {};
  const isNT = trump === 'NT';

  const hasTopTrumpCtrl = !isNT && (
    offensive?.absolute?.some((w: any) => w.type === 'trumpJ' || w.type === 'trumpA' || w.type === 'mighty' || w.type === 'mighty_defended') ||
    offensive?.conditional?.some((w: any) => w.type === 'sameColorJ')
  );
  const trumpLenWeight = hasTopTrumpCtrl ? 0.36 : 0.16;

  const ctrlTricks =
    (offensive?.totalAbsolute || 0) * 1.0 +
    (offensive?.totalConditional || 0) * 0.78 +
    (offensive?.totalPotential || 0) * 0.55 +
    (!isNT ? Math.max(0, (defensive?.myTrumps || 0) - 2) * trumpLenWeight : 0);

  let structuralPenalty = 0;
  if (!isNT) {
    const tc = defensive?.myTrumps || 0;
    if (tc === 0) structuralPenalty = 5.5;
    else if (tc === 1) structuralPenalty = 3.5;
    else if (tc === 2) structuralPenalty = 1.8;
    const hasAnyAceOrJack =
      (offensive?.totalAbsolute || 0) > 0 ||
      offensive?.conditional?.some((w: any) => w.type === 'sameColorJ' || w.type === 'sideA_safe' || w.type === 'sideA_cut_risk');
    if (!hasAnyAceOrJack) structuralPenalty += 1.6;
  } else {
    const lengths = SUITS.map(s => (hand || []).filter(c => c.suit === s).length);
    const minLen = Math.min(...lengths);
    if (minLen === 0) structuralPenalty = 2.5;
    else if (minLen === 1) {
      const hasWeakSingleton = SUITS.some(s => {
        const sc = (hand || []).filter(c => c.suit === s);
        return sc.length === 1 && sc[0].rank !== 'A';
      });
      if (hasWeakSingleton) structuralPenalty = 0.45;
    }
  }

  const deputyPts = points?.deputyExpected ?? 2.4;
  const kitaiRes: DeputyExpectationResult | undefined = points?.deputyKitai;
  const hasRealBossControl = (offensive?.totalAbsolute || 0) >= 1 || (offensive?.totalConditional || 0) >= 0.85;
  const deputyContributionWeight = hasRealBossControl ? 0.88 : 0.64;
  const bossFaceCount =
    (offensive?.absolute?.length || 0) +
    (offensive?.conditional?.filter((w: any) =>
      w.type === 'sameColorJ' || w.type === 'trumpK' || w.type === 'sideA_safe' || w.type === 'sideA_cut_risk' || w.type === 'mighty_shadow_risk',
    ).length || 0);
  const nonBossFaces = Math.max(0, (points?.myFaceCount || 0) - bossFaceCount);
  const myFacePts = nonBossFaces * 0.24 + Math.min(bossFaceCount, 4) * 0.14;
  const kittyLostPts = points?.kittyFaces || 0;
  const defLost = defensive?.totalExpectedLostPoints || 0;

  const effectiveCtrl = ctrlTricks <= 5.6 ? ctrlTricks : 5.6 + (ctrlTricks - 5.6) * 0.78;
  const rawExpected = 3.30 + effectiveCtrl * 1.70 + deputyPts * deputyContributionWeight + myFacePts - structuralPenalty - defLost * 0.42;
  const maxPossible = Math.max(0, 20 - kittyLostPts);
  const napExpected = Math.max(2.0, Math.min(maxPossible, rawExpected));
  const kitaiVarianceAdj = kitaiRes && kitaiRes.calledWinProb >= 0.88 ? -0.15 : 0;
  const stdDev = Math.max(1.4, Math.sqrt(defLost + 2.0) + kitaiVarianceAdj);

  for (let n = 13; n <= 20; n++) {
    if (n > maxPossible) {
      pMake[n] = 0;
      continue;
    }
    const effExpected = (n === 20 && kittyLostPts === 0 && rawExpected > 19.5)
      ? Math.min(21.4, rawExpected)
      : napExpected;
    const z = ((n === 20 ? 19.5 : n) - effExpected) / stdDev;
    let p = 1 - 0.5 * (1 + erf(z / Math.sqrt(2)));
    if (n < 20 && kittyLostPts === 0) {
      const z20 = (20 - napExpected) / stdDev;
      const p20Tail = 1 - 0.5 * (1 + erf(z20 / Math.sqrt(2)));
      // With 0 kitty faces, landing on exact 19 (or 18-19) on a 20-sweep hand carries severe all-take/overshoot risk
      const residualAllTakeRisk = n <= 16 ? 0.08 : n === 17 ? 0.18 : n === 18 ? 0.52 : 0.82;
      p -= p20Tail * residualAllTakeRisk;
    }
    pMake[n] = Math.max(0, Math.min(0.98, p));
  }
  return { pMake, avgNapPoints: napExpected, stdDev, sampleCount: 0 };
}

export function analyzeHandForBid(hand: Card[], trump: BidSuit, context: Record<string, any> = {}): Record<string, any> {
  if (!Array.isArray(hand) || hand.length === 0) return { error: 'empty_hand' };
  const bidNum = context.bidNum || 14;
  const playRolloutFn = context.playRolloutFn || null;

  let evalHand = hand;
  let evalDiscarded: Card[] = context.discardedKitty || [];
  if (!context._skipKittyOpt && Array.isArray(context.openKitty) && context.openKitty.length > 0 && hand.length === 10) {
    try {
      const combined12 = hand.concat(context.openKitty);
      const kittyEval = evaluateKittyChoices(combined12, trump, {
        ...context,
        _skipKittyOpt: true,
        playRolloutFn: null,
      });
      if (kittyEval && kittyEval.best && kittyEval.best.candidate?.cards?.length === 2) {
        const dropIds = new Set(kittyEval.best.candidate.cards.map((c: Card) => c.id));
        evalHand = combined12.filter(c => !dropIds.has(c.id));
        evalDiscarded = kittyEval.best.candidate.cards;
      }
    } catch { /* fallback */ }
  }

  const evalCtx = { ...context, discardedKitty: evalDiscarded };
  const offensive = analyzeOffensive(evalHand, trump, evalCtx);
  const defensive = analyzeDefensive(evalHand, trump, evalCtx);
  const points = analyzePoints(evalHand, trump, evalCtx);

  let rollout: any = null;
  if (playRolloutFn && context.sampleCount !== 0) {
    try {
      const defaultSamples =
        (context.params?.bidMaxSamples >= 150 && context.params?.bidTimeBudgetMs >= 1200)
          ? 16
          : context.params?.bidMaxSamples >= 100
            ? 12
            : 8;
      rollout = computePMakeFromRollouts(
        evalHand,
        trump,
        {
          ...evalCtx,
          bidNum,
          calledCard: context.calledCard || null,
          isSolo: context.isSolo === true,
          playedCards: context.playedCards || [],
        },
        playRolloutFn,
        context.sampleCount || defaultSamples,
      );
    } catch {
      rollout = null;
    }
  }

  const scen = computePMakeFromScenarios(offensive, defensive, points, trump, evalHand);
  let pMake: Record<number, number>;
  let napExpected: number;
  let stdDev: number;
  let usedRollout = false;
  if (rollout && rollout.sampleCount >= 4) {
    // Blend 65% rollout + 35% scenario so small sample counts never swing wildly
    pMake = {};
    for (let n = 13; n <= 20; n++) {
      pMake[n] = (rollout.pMake[n] || 0) * 0.65 + (scen.pMake[n] || 0) * 0.35;
    }
    napExpected = rollout.avgNapPoints * 0.65 + scen.avgNapPoints * 0.35;
    stdDev = rollout.stdDev;
    usedRollout = true;
  } else {
    pMake = scen.pMake;
    napExpected = scen.avgNapPoints;
    stdDev = scen.stdDev;
  }

  const safeBid = [20, 19, 18, 17, 16, 15, 14, 13].find(n => (pMake[n] || 0) >= 0.70) || 13;
  const riskyBid = [20, 19, 18, 17, 16, 15, 14, 13].find(n => (pMake[n] || 0) >= 0.42) || 13;

  let bestBid = { n: 13, ev: -Infinity, p: pMake[13] || 0 };
  for (let n = 13; n <= 20; n++) {
    const p = pMake[n] || 0;
    const E = 2 * (2 * p - 1) * (n - 12);
    const risk = 0.15 * Math.sqrt(Math.max(0, p * (1 - p))) * (n - 12);
    const adjE = E - risk;
    if (adjE > bestBid.ev) bestBid = { n, ev: adjE, p };
  }

  const hasMighty = offensive.absolute.some((w: any) => w.type === 'mighty' || w.type === 'mighty_defended');
  const hasTrumpJ = offensive.absolute.some((w: any) => w.type === 'trumpJ');
  const hasTrumpA = offensive.absolute.some((w: any) => w.type === 'trumpA') || (trump === '♠' && hasMighty);
  const overwhelmingControl = (hasMighty && hasTrumpJ && hasTrumpA) || offensive.totalAbsolute >= 3;

  return {
    trump,
    isNT: trump === 'NT',
    offensive,
    defensive,
    points,
    rollout,
    effectiveHand: evalHand,
    effectiveDiscarded: evalDiscarded,
    bidOutcome: {
      napExpected,
      stdDev,
      pMake,
      safeBid,
      riskyBid,
      optimalBid: bestBid.n,
      optimalEV: bestBid.ev,
      optimalP: bestBid.p,
      canWin13: napExpected >= 13,
      overwhelmingControl,
      usedRollout,
      sampleCount: rollout?.sampleCount ?? 0,
    },
  };
}

// ============================================================
// Joint All-66 Pair Open-Kitty Optimization
// ============================================================
export function evaluateKittyChoices(hand12: Card[], trump: BidSuit, context: Record<string, any> = {}): Record<string, any> {
  if (!Array.isArray(hand12) || hand12.length !== 12) return { error: 'need_12_cards' };
  const isNT = trump === 'NT';
  const targetBid = Math.max(13, Math.min(20, Number(context.num ?? context.bidNum ?? 14)));
  const calledCard: Card | null = context.calledCard || null;

  const protectedIds = new Set<string>(['♠A']);
  if (!isNT) {
    protectedIds.add(`${trump}J`);
    protectedIds.add(`${sameColorSuitOf(trump)}J`);
  }
  if (calledCard) protectedIds.add(calledCard.id);
  if (hand12.some(c => c.id === '♠A') && hand12.some(c => c.id === '♥Q')) {
    protectedIds.add('♥Q');
  }

  // Enumerate all C(n,2) unprotected pairs (fallback to all 66 if needed)
  let pool = hand12.filter(c => !protectedIds.has(c.id));
  if (pool.length < 2) pool = hand12.slice();

  const pairCandidates: Array<{ kind: string; label: string; cards: Card[]; createsVoid: boolean }> = [];
  const seenKeys = new Set<string>();
  for (let i = 0; i < pool.length; i++) {
    for (let j = i + 1; j < pool.length; j++) {
      const c1 = pool[i];
      const c2 = pool[j];
      const cards = [c1, c2];
      const key = cards.map(c => c.id).sort().join(',');
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);

      const rem = hand12.filter(c => c.id !== c1.id && c.id !== c2.id);
      const createsVoid = !isNT && SUITS.some(s =>
        s !== trump &&
        hand12.some(c => c.suit === s) &&
        !rem.some(c => c.suit === s)
      );
      pairCandidates.push({
        kind: createsVoid ? 'void_pair' : 'pair',
        label: createsVoid ? `${cards.map(c => c.id).join('+')} (ボイド作成)` : `${cards.map(c => c.id).join('+')}`,
        cards,
        createsVoid,
      });
    }
  }

  const results = pairCandidates.map(cand => {
    const remaining = hand12.filter(c => !cand.cards.some(d => d.id === c.id));
    // Jointly find the best deputy call given the post-discard 10-card hand and discarded kitty
    const dep = calledCard
      ? { best: calledCard }
      : evaluateDeputyCallForBid(remaining, trump, {
          ...context,
          num: targetBid,
          bidNum: targetBid,
          discardedKitty: cand.cards,
        });
    const jointCall = dep?.best && dep.best.type !== 'FALLBACK' ? dep.best : calledCard;

    const a = analyzeHandForBid(remaining, trump, {
      ...context,
      calledCard: jointCall,
      discardedKitty: cand.cards,
      _skipKittyOpt: true,
      playRolloutFn: null,
    });

    const kittyPoints = cand.cards.filter(c => FACE.includes(c.rank)).length;
    const pTarget = a.bidOutcome?.pMake?.[targetBid] ?? 0;
    const napExp = a.bidOutcome?.napExpected ?? 0;
    const trumpsLeft = isNT ? 0 : remaining.filter(c => c.suit === trump).length;
    const kitai = evaluateDeputyExpectation(remaining, trump, {
      ...context,
      bidNum: targetBid,
      calledCard: jointCall,
      discardedKitty: cand.cards,
    });

    // Penalize discarding Aces (boss trick-winner & tempo value) and '2's (Same-2 expectation!)
    let cardKeepPenalty = 0;
    for (const d of cand.cards) {
      if (d.rank === 'A') {
        const isTrumpAce = !isNT && d.suit === trump;
        const hasTwoSameSuit = remaining.some(r => r.suit === d.suit && r.rank === '2');
        cardKeepPenalty += isTrumpAce ? 6.0 : (hasTwoSameSuit ? 5.2 : 4.2);
      } else if (d.rank === '2') {
        const hasAceSameSuit = remaining.some(r => r.suit === d.suit && r.rank === 'A');
        const callsAceSameSuit = !!jointCall && jointCall.suit === d.suit && jointCall.rank === 'A';
        cardKeepPenalty += (hasAceSameSuit || callsAceSameSuit)
          ? 2.1
          : (!isNT && d.suit === trump ? 1.55 : 1.25);
      } else if (!isNT && d.suit === trump) {
        cardKeepPenalty += 0.9;
      } else if (FACE.includes(d.rank)) {
        // Discarding a point card hurts team point total on 13-17 bids, whereas on 18/19 sweep bids dropping 1-2 excess faces eliminates 20-pt bust!
        const lowBidFaceCost = targetBid <= 16 ? 0.65 : 0.20;
        cardKeepPenalty += targetBid === 20 ? 6.0 : (kittyPoints > 20 - targetBid ? 4.0 : lowBidFaceCost);
      }
    }

    // Bonus/Penalty for Suit Voiding & Called-Suit Connector Preservation ("期待"維持):
    // - In NT, voiding a suit in discard destroys Deputy's Same-2 expectation and Nap's entry connector -> penalize!
    // - In Color, voiding the CALLED side-Ace suit removes Nap's connector & raises opponent void-ruff probability;
    //   leaving a singleton non-Ace connector in the called suit yields maximum ruff + feed synergy!
    let structureBonus = 0;
    const ntVoidCount = isNT
      ? SUITS.filter(s => !remaining.some(c => c.suit === s)).length
      : 0;
    if (isNT && ntVoidCount > 0) {
      const voidedCallSuit = !!jointCall && !remaining.some(c => c.suit === jointCall.suit);
      structureBonus -= ntVoidCount * 0.70 + (voidedCallSuit ? 0.65 : 0);
    }
    if (cand.createsVoid) {
      const voidsCalledSideSuit =
        !!jointCall &&
        jointCall.id !== '♠A' &&
        jointCall.suit !== trump &&
        !remaining.some(c => c.suit === jointCall.suit);
      if (voidsCalledSideSuit) {
        structureBonus -= 0.30;
      } else {
        structureBonus += trumpsLeft >= 5 ? 0.65 : trumpsLeft >= 4 ? 0.3 : -0.8;
      }
    }
    if (jointCall && jointCall.rank === 'A' && jointCall.id !== '♠A' && jointCall.suit !== trump) {
      const callLen = remaining.filter(c => c.suit === jointCall.suit).length;
      if (callLen === 1) structureBonus += 0.35;
      else if (callLen === 2) structureBonus += 0.15;
    }

    // Combinatorial Suit-Runout Preservation Bonus: reward keeping high-runout long suits intact
    // (e.g. preserving ♣A,K,10,7,4 or ♦K,Q,J,9,5 instead of trimming their winning length cards!)
    const discardSeen = new Set<string>(cand.cards.map(c => c.id));
    const runoutSum = computeHandRunoutSummary({
      mySeat: 0,
      hand: remaining,
      seenIds: discardSeen,
      voids: [{}, {}, {}, {}, {}],
      seatHandCounts: [10, 10, 10, 10, 10],
      trickNo: 0,
      isNT,
      enemyMask: [false, true, true, true, true],
      kittyUnseenCount: 0,
      trumpSuit: isNT ? null : (trump as Suit),
      unseenTrumps: isNT ? 0 : Math.max(0, 13 - trumpsLeft),
      skipDetails: true,
    });
    structureBonus += isNT
      ? (runoutSum.totalRunoutWins * 0.22 + runoutSum.totalUninterruptedWins * 0.14)
      : (runoutSum.totalEffectiveWins * 0.14);

    // Keiteki 18/19/20 Sweep-Kitty Alignment:
    // - Exceeding (20 - targetBid) face cards in kitty makes the contract mathematically impossible (hard penalty!)
    // - On 19: discarding exactly 1 face card eliminates 100% of all-take bust risk so a 10-trick sweep wins cleanly!
    // - On 18: discarding 1-2 weak face cards (especially 2 for a clean void sweep) eliminates all-take bust risk!
    const maxAllowedKittyFaces = Math.max(0, 20 - targetBid);
    if (kittyPoints > maxAllowedKittyFaces) {
      structureBonus -= (kittyPoints - maxAllowedKittyFaces) * 18.0;
    } else if (targetBid === 19) {
      if (kittyPoints === 1) {
        structureBonus += cand.createsVoid ? 2.2 : 1.5;
      } else if (kittyPoints === 0 && napExp >= 18.2) {
        structureBonus -= 1.0; // dangerous 0-face 19 tightrope (all-take 20 bust risk)
      }
    } else if (targetBid === 18) {
      if (kittyPoints === 2) {
        structureBonus += cand.createsVoid ? 1.8 : 1.1;
      } else if (kittyPoints === 1) {
        structureBonus += cand.createsVoid ? 1.1 : 0.7;
      } else if (kittyPoints === 0 && napExp >= 18.0) {
        structureBonus -= 0.7;
      }
    } else if (targetBid === 17 && kittyPoints === 1 && napExp >= targetBid + 1.5) {
      structureBonus += 0.35;
    }

    const kitaiBonus = (kitai.calledCardScore + kitai.uncalledNaturalScore - kitai.ntVoidPenalty) * 0.25;
    const jointScore = pTarget * 6.0 + napExp * 0.45 + (dep?.best?.value || 0) * 0.25 + kitaiBonus + structureBonus - cardKeepPenalty;

    return {
      candidate: cand,
      analysis: a,
      jointCall,
      kittyPoints,
      maxWinnableBid: a.bidOutcome?.safeBid ?? 13,
      napExpected: napExp,
      kitai,
      jointScore,
    };
  });

  results.sort((x, y) => y.jointScore - x.jointScore || y.maxWinnableBid - x.maxWinnableBid || y.napExpected - x.napExpected);
  return { results, best: results[0] };
}

export function evaluateDeputyCallForBid(hand: Card[], trump: BidSuit, context: Record<string, any> = {}): { candidates: any[]; best: any } {
  const isNT = trump === 'NT';
  const playedCards: Card[] = context.playedCards || [];
  const discardedKitty: Card[] = context.discardedKitty || [];
  const receivedSignals: BidSignalInfo[] = context.receivedSignals || [];

  const isIn = (id: string) => hand.some(c => c.id === id);
  const isPlayed = (id: string) => playedCards.some(c => c.id === id) || discardedKitty.some(c => c.id === id);

  const signalBoostForSuit = (suit: string): number => {
    let b = 0;
    for (const s of receivedSignals) {
      const code = (s as any).intent || s.type;
      if (s.suit === suit && (code === 'S1' || code === 'S2' || code === 'S3')) b += 0.9;
      if (code === 'S4' && s.suit === 'NT') b += 0.3;
    }
    return b;
  };

  const candidates: any[] = [];
  const pushCand = (card: Card, type: string) => {
    const kitai = evaluateDeputyExpectation(hand, trump, { ...context, calledCard: card });
    candidates.push({
      id: card.id,
      suit: card.suit,
      rank: card.rank,
      value: Math.round((kitai.calledCardScore + signalBoostForSuit(card.suit)) * 1000) / 1000,
      winProb: kitai.calledWinProb,
      type,
    });
  };

  if (!isIn('♠A') && !isPlayed('♠A')) {
    pushCand({ id: '♠A', suit: '♠', rank: 'A' }, 'MIGHTY');
  }
  // When holding ♠A without ♥Q, calling ♥Q neutralizes the only card that can kill ♠A!
  if (isIn('♠A') && !isIn('♥Q') && !isPlayed('♥Q')) {
    pushCand({ id: '♥Q', suit: '♥', rank: 'Q' }, 'SHADOW_GUARD');
  }
  if (!isNT && !isIn(`${trump}J`) && !isPlayed(`${trump}J`)) {
    pushCand({ id: `${trump}J`, suit: trump as Suit, rank: 'J' }, 'TRUMP_J');
  }
  if (!isNT && !isIn(`${sameColorSuitOf(trump)}J`) && !isPlayed(`${sameColorSuitOf(trump)}J`)) {
    const sc = sameColorSuitOf(trump) as Suit;
    pushCand({ id: `${sc}J`, suit: sc, rank: 'J' }, 'SAME_COLOR_J');
  }
  if (!isNT && !isIn(`${trump}A`) && !isPlayed(`${trump}A`)) {
    pushCand({ id: `${trump}A`, suit: trump as Suit, rank: 'A' }, 'TRUMP_A');
  }
  for (const suit of SUITS) {
    if (suit === trump || suit === '♠') continue;
    if (!isIn(`${suit}A`) && !isPlayed(`${suit}A`)) {
      pushCand({ id: `${suit}A`, suit, rank: 'A' }, 'SIDE_ACE');
    }
  }
  if (!isNT && !isIn(`${trump}2`) && !isPlayed(`${trump}2`)) {
    pushCand({ id: `${trump}2`, suit: trump as Suit, rank: '2' }, 'TRUMP_TWO');
  }
  if (!isNT && !isIn(`${trump}K`) && !isPlayed(`${trump}K`)) {
    pushCand({ id: `${trump}K`, suit: trump as Suit, rank: 'K' }, 'TRUMP_K');
  }
  for (const suit of SUITS) {
    if (suit === trump) continue;
    if (!isIn(`${suit}K`) && !isPlayed(`${suit}K`)) {
      pushCand({ id: `${suit}K`, suit, rank: 'K' }, 'SIDE_K');
    }
    if (!isIn(`${suit}2`) && !isPlayed(`${suit}2`)) {
      pushCand({ id: `${suit}2`, suit, rank: '2' }, 'SIDE_TWO');
    }
  }
  candidates.sort((a, b) => b.value - a.value);
  return { candidates, best: candidates[0] || { id: '♠2', suit: '♠', rank: '2', value: 0.5, type: 'FALLBACK' } };
}

export function computeOptimalBidStrategy(hand: Card[], trump: BidSuit, context: Record<string, any> = {}): Record<string, any> {
  const mySeat = context.mySeat ?? 0;
  const currentHigh = context.currentHigh || null;
  const bidHistory: BidEntry[] = context.bidHistory || [];
  const round = context.round ?? 1;

  const analysis = analyzeHandForBid(hand, trump, context);
  if (analysis.error) return { properBid: 13, analysis, error: analysis.error };

  const { bidOutcome } = analysis;
  const currentHighNum = currentHigh?.num ?? 12;

  if ((!currentHigh || currentHigh.num < 13) && (bidOutcome.pMake[13] || 0) < 0.33) {
    return {
      analysis,
      bidEVs: [],
      passEV: 0,
      bestBid: 13,
      bestBidEV: 0,
      shouldBid: false,
      safeBid: bidOutcome.safeBid,
      riskyBid: bidOutcome.riskyBid,
      recommended: {
        type: 'PASS',
        num: 0,
        suit: '',
        reason: `弱手強制PASS: pMake[13]=${((bidOutcome.pMake[13] || 0) * 100).toFixed(0)}% < 33%`,
      },
    };
  }

  const oppBids: Record<number, { expected: number; p90: number; hasBid: boolean; hasPassed: boolean }> = {};
  for (let s = 0; s < 5; s++) {
    if (s === mySeat) continue;
    const roundHistory = (bidHistory || []).filter(b => (b as any).round == null || (b as any).round === round);
    const theirBids = roundHistory.filter(b => b.seat === s && (b.num || 0) >= 13);
    const theirPass = roundHistory.some(
      b => b.seat === s && ((b as any).action === 'approve' || (b.suit as string) === 'PASS' || (b.num || 0) === 0),
    );
    if (theirBids.length > 0) {
      const m = Math.max(...theirBids.map(b => b.num || 13));
      oppBids[s] = { expected: m + 1, p90: Math.min(20, m + 2), hasBid: true, hasPassed: false };
    } else if (theirPass) {
      oppBids[s] = { expected: 12, p90: 13, hasBid: false, hasPassed: true };
    } else {
      const roundBoost = round >= 7 ? 0.5 : 0;
      oppBids[s] = { expected: 13 + roundBoost, p90: 14.5 + roundBoost, hasBid: false, hasPassed: false };
    }
  }

  const effectiveHand: Card[] = analysis.effectiveHand || hand;
  const pBeDeputyIfLose = Math.min(
    0.48,
    0.12 + (effectiveHand.some(c => c.id === '♠A') ? 0.22 : 0) + (effectiveHand.filter(c => c.rank === 'J').length >= 2 ? 0.10 : 0.03),
  );

  // Hostile same-color bidder congestion discount: when rival seat(s) already staked this suit/color,
  // trumps/Jacks are concentrated against us and late pile-ons lose disproportionately often.
  const isEmptyBoard = !currentHigh || currentHigh.num < 13;
  let congestionDiscount = 0;
  if (!isEmptyBoard && trump !== 'NT') {
    const roundHistoryAll = (bidHistory || []).filter(b => (b as any).round == null || (b as any).round === round);
    const sameColorTarget = sameColorSuitOf(trump);
    const colorSet = new Set<string>([trump, sameColorTarget]);
    let myFirstColorBidIdx = -1;
    const rivalColorSeatsAll = new Set<number>();
    const earlierRivalColorSeats = new Set<number>();
    roundHistoryAll.forEach((b, idx) => {
      if ((b.num || 0) < 13 || !b.suit || !colorSet.has(b.suit)) return;
      if (b.seat === mySeat) {
        if (myFirstColorBidIdx < 0) myFirstColorBidIdx = idx;
      } else {
        const isPartnerSignalAfterMe =
          myFirstColorBidIdx >= 0 &&
          idx > myFirstColorBidIdx &&
          (Boolean((b as any).signal) || ['S1', 'S2', 'S3', 'S4'].includes((b as any).intent || (b as any).action || ''));
        if (isPartnerSignalAfterMe) return;
        rivalColorSeatsAll.add(b.seat);
        if (myFirstColorBidIdx < 0 || idx < myFirstColorBidIdx) {
          earlierRivalColorSeats.add(b.seat);
        }
      }
    });
    if (myFirstColorBidIdx < 0) {
      if (rivalColorSeatsAll.size >= 2) congestionDiscount = 0.14;
      else if (rivalColorSeatsAll.size === 1) congestionDiscount = 0.06;
    } else if (earlierRivalColorSeats.size >= 1) {
      congestionDiscount = earlierRivalColorSeats.size >= 2 ? 0.12 : 0.05;
    } else if (rivalColorSeatsAll.size >= 2) {
      congestionDiscount = 0.05;
    }
  }

  // Realistic single-seat probability that an unbid opponent will overcall bid `n`
  const unbidOvercallProb = (n: number): number => {
    const base = n <= 13 ? 0.24 : n === 14 ? 0.13 : n === 15 ? 0.06 : n === 16 ? 0.025 : 0.01;
    return Math.min(0.45, base + (round >= 7 ? 0.04 : 0));
  };

  const mult = Math.max(1, Math.round(Number(context.mult) || 1));
  const roundScoreMult = round >= 10 ? 2 : 1;
  const effectiveMult = mult * roundScoreMult;
  const v2Ctx: V2BidRatingContext = {
    suit: trump,
    round,
    mult,
    mySeat,
    matchScores: Array.isArray(context.matchScores) ? context.matchScores : null,
    matchRatingRounds: Array.isArray(context.matchRatingRounds) ? context.matchRatingRounds : [],
  };

  const bidEVs: any[] = [];
  for (let n = 13; n <= 20; n++) {
    const rawP = bidOutcome.pMake[n] || 0;
    const p = n >= 19 ? rawP : Math.max(0, rawP - congestionDiscount);
    let pAuctionWin = 1;
    for (const s in oppBids) {
      const opp = oppBids[s];
      let pOppBeats: number;
      if (opp.hasBid) {
        pOppBeats = opp.p90 > n ? Math.min(0.85, ((opp.p90 - n) / 3) * 0.65) : 0.08;
      } else if (opp.hasPassed) {
        pOppBeats = 0.02;
      } else {
        pOppBeats = unbidOvercallProb(n);
      }
      pAuctionWin *= 1 - pOppBeats;
    }
    pAuctionWin = Math.max(0.08, pAuctionWin);
    const unit = (n - 12) * effectiveMult;
    const v2 = computeV2BidRatingEV(n, p, v2Ctx);
    const v2BonusPeakEdge = 0.28 * p * (v2.highWinBonus + v2.marginalPeakGain);
    const napEV = 2 * (2 * p - 1) * unit + v2BonusPeakEdge;
    let oppMaxBid = n;
    for (const s in oppBids) if (oppBids[s].expected > oppMaxBid) oppMaxBid = oppBids[s].expected;
    const oppPMake = Math.max(0.24, Math.min(0.60, 0.56 - (oppMaxBid - 13) * 0.045));
    const deputyEV = unit * (2 * oppPMake - 1);
    const allianceEV = -unit * (2 * oppPMake - 1);
    const loseEV = pBeDeputyIfLose * deputyEV + (1 - pBeDeputyIfLose) * allianceEV;
    const totalEV = pAuctionWin * napEV + (1 - pAuctionWin) * loseEV;
    bidEVs.push({ bid: n, pMake: p, rawPMake: rawP, pAuctionWin, napEV, loseEV, totalEV, v2Ev: v2.ev });
  }

  let passEV = -0.25;
  if (currentHighNum >= 13) {
    const unit = (currentHighNum - 12) * effectiveMult;
    let oppMaxBid = currentHighNum;
    for (const s in oppBids) if (oppBids[s].expected > oppMaxBid) oppMaxBid = oppBids[s].expected;
    const oppPMake = Math.max(0.24, Math.min(0.60, 0.56 - (oppMaxBid - 13) * 0.045));
    const deputyEV = unit * (2 * oppPMake - 1);
    const allianceEV = -unit * (2 * oppPMake - 1);
    const v2PassR = computeV2PassRatingEV(currentHighNum, oppPMake, pBeDeputyIfLose, v2Ctx);
    const basePass = pBeDeputyIfLose * deputyEV + (1 - pBeDeputyIfLose) * allianceEV;
    passEV = basePass * 0.72 + v2PassR * 0.28;
  }

  const currentHighSuit = (currentHigh?.suit || '') as BidSuit | '';
  const canUpgradeSuit = currentHighNum >= 13 && (SV[trump] || 0) > (SV[currentHighSuit] || 0);
  const minViable = currentHighNum >= 13 ? (canUpgradeSuit ? currentHighNum : currentHighNum + 1) : 13;
  const viableBids = bidEVs.filter(b => b.bid >= minViable);
  const bestBid = viableBids.length > 0
    ? viableBids.reduce((best, b) => b.totalEV > best.totalEV ? b : best)
    : bidEVs[bidEVs.length - 1];
  const bestPMake = bestBid ? bestBid.pMake : 0;
  const shouldBid = !!(
    bestBid &&
    (
      (bestBid.totalEV > passEV + 0.04 && bestPMake >= 0.36) ||
      (isEmptyBoard && bestPMake >= 0.44 && bestBid.napEV >= -0.15)
    )
  );

  // Maximum profitable bid ceiling for competitive bidding (keep NT without ♠A strictly gated above 14)
  const isNoMightyNT = trump === 'NT' && !hand.some(c => c.id === '♠A');
  let maxProfitableBid = shouldBid ? (bestBid?.bid ?? 13) : 0;
  for (let n = 13; n <= 20; n++) {
    const rawP = bidOutcome.pMake[n] || 0;
    const p = n >= 19 ? rawP : Math.max(0, rawP - congestionDiscount);
    let minP = n >= 19 ? 0.62 : n === 18 ? 0.56 : n === 17 ? 0.51 : n === 16 ? 0.48 : n === 15 ? 0.46 : n === 14 ? 0.45 : 0.43;
    if (isNoMightyNT && n >= 15) minP = Math.max(minP, 0.54);
    if (p >= minP) {
      maxProfitableBid = Math.max(maxProfitableBid, n);
    }
  }
  const evAllowsContestedOvercall = Boolean(
    bestBid &&
    bestPMake >= 0.45 &&
    (bestBid.totalEV > passEV - 0.10 || bestBid.napEV >= -0.25),
  );
  const effectiveShouldBid = shouldBid || (maxProfitableBid >= minViable && (isEmptyBoard || evAllowsContestedOvercall));

  const recNum = effectiveShouldBid ? Math.max(bestBid?.bid ?? minViable, minViable) : 0;
  return {
    analysis,
    bidEVs,
    passEV,
    bestBid: bestBid?.bid ?? 13,
    maxProfitableBid,
    bestBidEV: bestBid?.totalEV ?? 0,
    shouldBid: effectiveShouldBid,
    safeBid: bidOutcome.safeBid,
    riskyBid: bidOutcome.riskyBid,
    recommended: effectiveShouldBid
      ? { type: 'BID', num: recNum, suit: trump, reason: `EV最適(EV=${bestBid.totalEV.toFixed(2)}, pMake=${(bestBid.pMake * 100).toFixed(0)}%)` }
      : { type: 'PASS', num: 0, suit: '', reason: `EV比較でpass有利(pass=${passEV.toFixed(2)} > bid=${(bestBid?.totalEV ?? 0).toFixed(2)})` },
  };
}

export function computeProperBidByStrategy(
  hand: Card[],
  trump: BidSuit,
  params: StrategyParams,
  mySeat: number,
  bidSignals: any,
  matchScores: number[] | null,
  openKitty: Card[],
  playedCards: Card[],
  voids: Array<Record<string, boolean>>,
  bidHistory: BidEntry[],
  round = 1,
  currentHigh: any = null,
  playRolloutFn: ((ctx: any) => Card | null) | null = null,
  extraCtx: { mult?: number; matchRatingRounds?: any[] } = {},
) {
  const receivedSignals = Array.isArray(bidSignals) ? bidSignals : (bidSignals?.received || []);
  const strategy = computeOptimalBidStrategy(hand, trump, {
    params,
    mySeat,
    bidHistory,
    matchScores,
    round,
    mult: extraCtx?.mult ?? 1,
    matchRatingRounds: extraCtx?.matchRatingRounds ?? [],
    currentHigh,
    openKitty: openKitty || [],
    playedCards: playedCards || [],
    discardedKitty: [],
    voids: voids || [{}, {}, {}, {}, {}],
    receivedSignals,
    playRolloutFn,
  });
  if (strategy.analysis?.error) return { properBid: 0, strategy, error: strategy.analysis.error };
  const properBid = strategy.shouldBid ? Math.max(strategy.bestBid, strategy.maxProfitableBid || strategy.bestBid) : 0;
  return {
    properBid,
    baseBid: strategy.bestBid,
    strategy,
    analysis: strategy.analysis,
    safeBid: strategy.safeBid,
    riskyBid: strategy.riskyBid,
    expected: properBid,
    pMake20: strategy.analysis.bidOutcome.pMake[20] ?? 0,
    roleCardCount: 0,
    safetyMargin: params?.tossUpSafetyMargin ?? 0.4,
  };
}

export function shouldBidByStrategy(
  hand: Card[],
  currentHigh: any,
  _minBid: number,
  params: StrategyParams,
  bidHistory: BidEntry[] = [],
  mySeat = 0,
  _experience: any = null,
  matchScores: number[] | null = null,
  openKitty: Card[] | null = null,
  playedCards: Card[] = [],
  voids: Array<Record<string, boolean>> = [{}, {}, {}, {}, {}],
  playRolloutFn: ((ctx: any) => Card | null) | null = null,
  round = 1,
  extraCtx: { mult?: number; matchRatingRounds?: any[] } = {},
) {
  if (!Array.isArray(hand) || !hand.length) return null;
  const p = params || defaultStrategy();
  const currentHighNum = currentHigh?.num ?? 12;
  const suitOptions: BidSuit[] = [...SUITS, 'NT'];
  const evaluations: Array<{ suit: BidSuit; strategy: any; targetNum: number }> = [];
  const currentHighSuit = (currentHigh?.suit || '') as BidSuit | '';
  for (const suit of suitOptions) {
    const strategy = computeOptimalBidStrategy(hand, suit, {
      params: p,
      mySeat,
      round,
      mult: extraCtx?.mult ?? 1,
      matchRatingRounds: extraCtx?.matchRatingRounds ?? [],
      currentHigh,
      bidHistory,
      matchScores,
      openKitty: openKitty || [],
      playedCards: playedCards || [],
      voids: voids || [{}, {}, {}, {}, {}],
      playRolloutFn,
    });
    if (strategy.analysis?.error) continue;
    if (!strategy.shouldBid) continue;
    const canUpgradeSuit = currentHighNum >= 13 && (SV[suit] || 0) > (SV[currentHighSuit] || 0);
    const minLegalForSuit = currentHighNum >= 13 ? (canUpgradeSuit ? currentHighNum : currentHighNum + 1) : 13;
    const maxCap = Math.max(strategy.bestBid, strategy.maxProfitableBid || strategy.bestBid);
    if (maxCap < minLegalForSuit) continue;
    const targetNum = Math.max(strategy.bestBid, minLegalForSuit);
    evaluations.push({ suit, strategy, targetNum });
  }
  if (!evaluations.length) return null;
  evaluations.sort((a, b) => b.strategy.bestBidEV - a.strategy.bestBidEV);
  const best = evaluations[0];
  return {
    num: best.targetNum,
    suit: best.suit,
    solo: false,
    plan: null,
    reason: best.strategy.recommended.reason,
    strategy: best.strategy,
  };
}

export function debugBidStrategy(hand: Card[], trump: BidSuit, context: Record<string, any> = {}) {
  const a = analyzeHandForBid(hand, trump, context);
  const s = computeOptimalBidStrategy(hand, trump, context);
  return {
    summary: {
      trump,
      napExpected: a.bidOutcome?.napExpected,
      stdDev: a.bidOutcome?.stdDev,
      safeBid: a.bidOutcome?.safeBid,
      optimalBid: a.bidOutcome?.optimalBid,
      riskyBid: a.bidOutcome?.riskyBid,
      usedRollout: a.bidOutcome?.usedRollout,
      sampleCount: a.bidOutcome?.sampleCount,
      shouldBid: s.shouldBid,
      bestBid: s.bestBid,
      passEV: s.passEV,
      bestBidEV: s.bestBidEV,
      pMake13: a.bidOutcome?.pMake?.[13],
    },
    offensive: a.offensive,
    defensive: a.defensive,
    points: a.points,
    rollout: a.rollout,
    bidEVs: s.bidEVs,
    recommended: s.recommended,
  };
}
