// ai-superhuman.ts — Superhuman Napoleon Engine
// 1. Deep Bayesian Card & Pre-Reveal Deputy Belief Engine (Negative Play Inference)
// 2. Grandmaster Tactical Rollout & Color-Deputy Policy
// 3. Exact 4-Trick Double-Dummy Alpha-Beta Endgame Solver with 52-bit Transposition Table
// 4. Paired-World (CRN) Adaptive Search with Selective 2-Ply Tactical Best-Response Lookahead
// 5. Rollout-Verified Joint Discard & Deputy Call Optimizer

import {
  SUITS,
  RANKS,
  FACE,
  SV,
  sameColorSuitOf,
  isSameColorSuit,
  legalCardsFor,
  defaultStrategy,
  type Card,
  type Suit,
  type BidSuit,
  type Contract,
  type TrickEntry,
  type StrategyParams,
} from './constants.ts';
import {
  classifyNTWinnersAndLosers,
  analyzeNapStrongSuits,
  shouldDeputyRevealCalledCard17Plus,
  evaluateDeputyMightyEscapeOnAllyWin,
  evaluateDeputyMightyOnNapShadow,
  hasSuitBeenLedPrior,
  getPriorLedSuitsSet,
} from './trick-analysis.ts';
import {
  MIN_BID_WIN_RATE_FLOOR,
  computeV2BidRatingEV,
  evaluateV2RateSafeBidCeiling,
  type V2BidRatingContext,
} from './external-rating.ts';
import {
  computeSuitDistributionCombos,
  computeSuitEstablishmentCombos,
  computeSuitRunoutCombos,
  computeSuitLeadOrderCombos,
  estimateSuitRunoutFast,
  computeBlockerRoleCombos,
  enumerateEndgameWorlds,
  type SuitEstablishmentAnalysis,
  type SuitLeadOrderAnalysis,
} from './ai-combinatorics.ts';
import {
  isMasterVulnerableToSameTwo,
  analyzeSameTwoVoidInteraction,
  evaluateColorTrumpVsSideTwo,
  computeBehindHeartQRisk,
  canEnemyHoldMightyBehind,
  evaluateColorOverruffRisk,
  evaluateSecretDeputyRevealCost,
  isNapStrongLeadHold,
  computeNearCriticalTrailingFaces,
  evaluateMidGameAllTakePlan,
  computeNextLeadPositionScore,
  selectGuaranteedOrSafeEndgameMove,
  applyMaxRankNegativeInference,
  removeRealisticUnseenKittyFromPool,
  dealAuctionConditionedFourHands,
  extractAuctionRoleAppeals,
  visibleDiscardedKitty,
  evaluateSameTwoAllyFeed,
  chooseAllTakeMiddleCard,
  analyzeAllianceEndgameGuardPlan,
  type AuctionConditioningInput,
  type EndgameCandidateStats,
} from './ai-precision.ts';
import { resolveBooleanSwitch } from './post-reveal-spend.ts';
import {
  applyStrictFollowGuards,
  applyStrictLeadGuards,
  shouldSuppressDeputyRevealForStrictGuards,
} from './strict-play-guards.ts';

export interface ExtraPlayContext {
  playedCards?: Card[];
  discardedKitty?: Card[];
  roundTricks?: Array<{ leadSuit?: Suit; trickNo?: number }>;
  priorLedSuits?: Set<Suit> | Suit[];
  heartQSeatBias?: number[];
  depSuitScores?: Partial<Record<Suit, number>>;
}

// ==========================================
// Fast Core Helpers (100% Rule-Identical)
// ==========================================
const RANK_IDX: Record<string, number> = {};
for (let i = 0; i < RANKS.length; i++) RANK_IDX[RANKS[i]] = i;

const SUIT_IDX: Record<string, number> = { '♣': 0, '♦': 1, '♥': 2, '♠': 3 };

const IS_FACE_RANK: Record<string, boolean> = {
  '10': true,
  J: true,
  Q: true,
  K: true,
  A: true,
};

export function cardBitIndex(c: Card): number {
  return (SUIT_IDX[c.suit] ?? 0) * 13 + (RANK_IDX[c.rank] ?? 0);
}

function isFaceFast(c: Card): boolean {
  return !!IS_FACE_RANK[c.rank];
}

function isTrumpFast(contract: { suit?: string } | null | undefined, c: Card): boolean {
  return !!contract && contract.suit !== 'NT' && c.suit === contract.suit;
}

function isTrumpJFast(c: Card, contract: { suit?: string } | null | undefined): boolean {
  return !!contract && contract.suit !== 'NT' && c.rank === 'J' && c.suit === contract.suit;
}

function isSameColorJFast(c: Card, contract: { suit?: string } | null | undefined): boolean {
  return !!contract && contract.suit !== 'NT' && c.rank === 'J' && c.suit !== contract.suit && isSameColorSuit(c.suit, contract.suit || '');
}

function isRoleCardFast(c: Card, contract: { suit?: string } | null | undefined): boolean {
  if (c.id === '♠A' || c.id === '♥Q') return true;
  if (!contract || !contract.suit || contract.suit === 'NT') return false;
  return c.rank === 'J' && (c.suit === contract.suit || isSameColorSuit(c.suit, contract.suit));
}

export function cardPowerFast(
  contract: { suit?: string } | null | undefined,
  trickNo: number,
  card: Card,
  trick: TrickEntry[],
  strictAllSame = false,
): number {
  const led = trick.length > 0 ? trick[0].card.suit : card.suit;
  let allSame = true;
  let mighty = false;
  for (let i = 0; i < trick.length; i++) {
    const tc = trick[i].card;
    if (tc.suit !== led) allSame = false;
    if (tc.id === '♠A') mighty = true;
  }
  const sameTwoEligible = allSame && (!strictAllSame || trick.length >= 5);
  if (mighty && card.id === '♥Q') return 10000;
  if (card.id === '♠A') return 9000;
  if (contract && contract.suit && contract.suit !== 'NT' && card.rank === 'J') {
    if (card.suit === contract.suit) return 8000;
    if (isSameColorSuit(card.suit, contract.suit)) return 7000;
  }
  if (trickNo > 0 && sameTwoEligible && card.suit === led && card.rank === '2') return 6000;
  if (isTrumpFast(contract, card)) return 5000 + (RANK_IDX[card.rank] ?? 0);
  if (card.suit === led) return 3000 + (RANK_IDX[card.rank] ?? 0);
  return 1000 + (RANK_IDX[card.rank] ?? 0);
}

export function winningEntryFast(
  contract: { suit?: string } | null | undefined,
  trickNo: number,
  trick: TrickEntry[],
  strictAllSame = false,
): TrickEntry | null {
  const len = trick ? trick.length : 0;
  if (!len) return null;
  const led = trick[0].card.suit;
  let allSame = true;
  let mighty = false;
  for (let i = 0; i < len; i++) {
    const tc = trick[i].card;
    if (tc.suit !== led) allSame = false;
    if (tc.id === '♠A') mighty = true;
  }
  const sameTwoEligible = trickNo > 0 && allSame && (!strictAllSame || len >= 5);
  const trump = contract?.suit;
  const hasTrump = !!trump && trump !== 'NT';
  const sameColor = hasTrump ? sameColorSuitOf(trump as Suit) : '';

  let best = trick[0];
  let bestPow = -1;
  for (let i = 0; i < len; i++) {
    const entry = trick[i];
    const c = entry.card;
    let p: number;
    if (mighty && c.id === '♥Q') p = 10000;
    else if (c.id === '♠A') p = 9000;
    else if (hasTrump && c.rank === 'J' && c.suit === trump) p = 8000;
    else if (hasTrump && c.rank === 'J' && c.suit === sameColor) p = 7000;
    else if (sameTwoEligible && c.suit === led && c.rank === '2') p = 6000;
    else if (hasTrump && c.suit === trump) p = 5000 + (RANK_IDX[c.rank] ?? 0);
    else if (c.suit === led) p = 3000 + (RANK_IDX[c.rank] ?? 0);
    else p = 1000 + (RANK_IDX[c.rank] ?? 0);
    if (p > bestPow) {
      bestPow = p;
      best = entry;
    }
  }
  return best;
}

function cloneVoids(voids: Array<Record<string, boolean>> | undefined): Array<Record<string, boolean>> {
  const out: Array<Record<string, boolean>> = [{}, {}, {}, {}, {}];
  if (!voids) return out;
  for (let s = 0; s < 5; s++) {
    const v = voids[s];
    if (!v) continue;
    if (v['♠']) out[s]['♠'] = true;
    if (v['♥']) out[s]['♥'] = true;
    if (v['♦']) out[s]['♦'] = true;
    if (v['♣']) out[s]['♣'] = true;
  }
  return out;
}

function makeFastRng(seed: number): () => number {
  let s = (seed || 0x9e3779b9) >>> 0;
  return () => {
    s = (s + 0x6D2B79F5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hashCtxSeed(ctx: any, salt = 0): number {
  let h = (2166136261 ^ salt) >>> 0;
  const push = (str: string) => {
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
  };
  push(`${ctx.seat ?? 0}:${ctx.trickNo ?? 0}:${ctx.contract?.suit ?? ''}:${ctx.contract?.num ?? 14}:${ctx.contract?.nap ?? 0}`);
  for (const c of (ctx.hand || []) as Card[]) push(c.id);
  for (const t of (ctx.trick || []) as TrickEntry[]) push(`${t.seat}${t.card.id}`);
  for (const p of (ctx.playedCards || []) as Card[]) push(p.id);
  return h >>> 0;
}

// ==========================================
// Pillar 1: Deep Bayesian Card & Deputy Belief Engine
// ==========================================
export interface BeliefModel {
  mySeat: number;
  myHand: Card[];
  otherSeats: number[];
  handCounts: number[];
  unseens: Card[];
  unseenIds: Set<string>;
  unseenBySuit: Record<string, number>;
  unseenFaces: number;
  unseenTrumps: number;
  voids: Array<Record<string, boolean>>;
  suitWeights: Array<Record<string, number>>;
  /** Per-seat posterior probability of being Deputy (or holding contract.call). Sums to 1 when call is unrevealed. */
  deputyProbs: number[];
  /** Card-specific multiplicative seat likelihood overrides (e.g., ♥Q negative inference, role card Napoleon bias). */
  cardSeatBias: Record<string, number[]>;
  /** Known or inferred high-confidence facts */
  shadowUnseen: boolean;
  mightyUnseen: boolean;
  callCardId: string | null;
  callAlreadyRevealed: boolean;
  /** Inferred Napoleon suit strength scores for Deputy return-lead & Bayesian world bias */
  napSuitScores: Record<Suit, number>;
  akSignaledSuits: Suit[];
}

export function buildBeliefModel(ctx: any): BeliefModel {
  const mySeat: number = ctx.seat ?? 0;
  const myHand: Card[] = (ctx.hand || []).slice();
  const contract: Contract = ctx.contract;
  const playedCards: any[] = ctx.playedCards || [];
  const discardedKitty: Card[] = visibleDiscardedKitty(ctx);
  const trick: TrickEntry[] = ctx.trick || [];
  const bidHistory: any[] = ctx.bidHistory || [];
  const voids = cloneVoids(ctx.voids);

  const seen = new Set<string>();
  for (const c of myHand) seen.add(c.id);
  for (const c of playedCards) if (c?.id) seen.add(c.id);
  for (const c of discardedKitty) if (c?.id) seen.add(c.id);
  for (const t of trick) if (t?.card?.id) seen.add(t.card.id);

  // Also infer any voids directly from playedCards tricks if caller's voids missed one
  const completedTricks: Array<Array<{ seat: number; card: Card }>> = [];
  if (playedCards.length >= 5) {
    for (let i = 0; i + 4 < playedCards.length; i += 5) {
      const slice = playedCards.slice(i, i + 5);
      if (slice.every(p => p && typeof p.seat === 'number' && p.suit && p.rank)) {
        const ledSuit = slice[0].suit;
        for (let k = 1; k < 5; k++) {
          if (slice[k].suit !== ledSuit) voids[slice[k].seat][ledSuit] = true;
        }
        completedTricks.push(slice.map(p => ({ seat: p.seat, card: { suit: p.suit, rank: p.rank, id: p.id } })));
      }
    }
  }
  if (trick.length > 1) {
    const ledSuit = trick[0].card.suit;
    for (let k = 1; k < trick.length; k++) {
      if (trick[k].card.suit !== ledSuit) voids[trick[k].seat][ledSuit] = true;
    }
  }

  const unseens: Card[] = [];
  const unseenIds = new Set<string>();
  const unseenBySuit: Record<string, number> = { '♣': 0, '♦': 0, '♥': 0, '♠': 0 };
  let unseenFaces = 0;
  let unseenTrumps = 0;
  for (const s of SUITS) {
    for (const r of RANKS) {
      const id = `${s}${r}`;
      if (!seen.has(id)) {
        const card: Card = { suit: s, rank: r, id };
        unseens.push(card);
        unseenIds.add(id);
        unseenBySuit[s]++;
        if (IS_FACE_RANK[r]) unseenFaces++;
        if (contract && contract.suit !== 'NT' && s === contract.suit) unseenTrumps++;
      }
    }
  }

  const otherSeats = [0, 1, 2, 3, 4].filter(s => s !== mySeat);
  const trickNoVal = typeof ctx.trickNo === 'number' ? ctx.trickNo : Math.floor(playedCards.length / 5);
  const handCounts = otherSeats.map(s => {
    if (ctx.players?.[s] && Number.isInteger(ctx.players[s].handCount)) return ctx.players[s].handCount;
    const playedBySeat = playedCards.filter((c: any) => c.seat === s).length;
    const inTrick = trick.some(t => t.seat === s) ? 1 : 0;
    const playedCount = Math.max(trickNoVal, playedBySeat);
    return Math.max(0, 10 - playedCount - inTrick);
  });
  const countBySeat: number[] = [0, 0, 0, 0, 0];
  countBySeat[mySeat] = myHand.length;
  for (let i = 0; i < otherSeats.length; i++) countBySeat[otherSeats[i]] = handCounts[i];

  // ---- Suit Likelihoods (Auction + Play History) ----
  const suitLogScore: Array<Record<string, number>> = [{}, {}, {}, {}, {}];
  for (let s = 0; s < 5; s++) {
    for (const suit of SUITS) suitLogScore[s][suit] = 0;
  }

  const napSeat = contract?.nap ?? -1;
  const trump = contract?.suit ?? 'NT';
  const sameColor = trump !== 'NT' ? sameColorSuitOf(trump) : '';

  if (napSeat >= 0 && trump !== 'NT') {
    const bidScale = Math.max(0, (contract.num || 14) - 12);
    suitLogScore[napSeat][trump] += 0.55 + bidScale * 0.14;
    if (sameColor && sameColor !== 'NT') suitLogScore[napSeat][sameColor] += 0.15;
  }

  const condRound = typeof ctx.round === 'number' ? ctx.round : undefined;
  const roundBidHistory = condRound !== undefined
    ? bidHistory.filter((b: any) => !(b?.round !== undefined && b.round !== condRound))
    : bidHistory;
  const roleAppealsBelief = extractAuctionRoleAppeals(roundBidHistory, mySeat, condRound);

  for (const b of roundBidHistory) {
    const bs = typeof b?.seat === 'number' ? b.seat : (typeof b?.player === 'number' ? b.player : -1);
    if (bs < 0 || bs > 4 || !b.suit || b.suit === 'NT') continue;
    if (SUITS.includes(b.suit)) {
      const strength = Math.max(0, (b.num || 13) - 12);
      const isAppealStep = b.intent === 'ROLE_APPEAL' || b.action === 'ROLE_APPEAL' || !!b.signal;
      suitLogScore[bs][b.suit] += isAppealStep ? (0.20 + strength * 0.05) : (0.45 + strength * 0.16);
    }
  }

  // ---- Dynamic Deputy Posterior P(deputy = s) ----
  const deputyProbs = [0, 0, 0, 0, 0];
  const callCardId = contract?.call?.id || null;
  const callSuit = contract?.call?.suit || null;
  const callAlreadyRevealed = !!(contract?.solo || contract?.revealedCall);

  if (contract && !contract.solo && callCardId) {
    if (contract.revealedCall && contract.deputy >= 0 && contract.deputy <= 4) {
      deputyProbs[contract.deputy] = 1;
    } else if (myHand.some(c => c.id === callCardId)) {
      deputyProbs[mySeat] = 1;
    } else if (seen.has(callCardId)) {
      // Played in trick or discarded kitty -> locate seat if played
      const playedMatch = playedCards.find((c: any) => c.id === callCardId && typeof c.seat === 'number');
      const trickMatch = trick.find(t => t.card.id === callCardId);
      if (trickMatch) deputyProbs[trickMatch.seat] = 1;
      else if (playedMatch) deputyProbs[playedMatch.seat] = 1;
      else if (napSeat >= 0) deputyProbs[napSeat] = 1; // in kitty -> solo!
    } else {
      // Truly hidden deputy: compute Bayesian posterior across all eligible seats
      for (let s = 0; s < 5; s++) {
        if (s === mySeat) { deputyProbs[s] = 0; continue; }
        if (countBySeat[s] <= 0) { deputyProbs[s] = 0; continue; }
        if (callSuit && voids[s]?.[callSuit]) { deputyProbs[s] = 0; continue; }
        // Base prior: non-Nap seats equal; Nap hidden-solo small prior unless high bid
        if (s === napSeat) {
          deputyProbs[s] = (contract.num || 14) >= 17 ? 0.22 : 0.08;
        } else {
          deputyProbs[s] = 1.0;
        }
      }

      // Auction signal updates for deputy prior
      for (const b of roundBidHistory) {
        const bs = typeof b?.seat === 'number' ? b.seat : (typeof b?.player === 'number' ? b.player : -1);
        if (bs < 0 || bs > 4 || bs === mySeat || bs === napSeat || deputyProbs[bs] <= 0) continue;
        const bSuit = b.suit;
        if (!bSuit) continue;
        if (bSuit === trump || (trump !== 'NT' && bSuit !== 'NT' && isSameColorSuit(bSuit, trump))) {
          deputyProbs[bs] *= 2.4;
        } else if (bSuit === 'NT' && callCardId === '♠A') {
          deputyProbs[bs] *= 2.6;
        } else if (callSuit && bSuit === callSuit) {
          deputyProbs[bs] *= 1.8;
        } else if (bSuit !== 'NT' && trump !== 'NT' && !isSameColorSuit(bSuit, trump)) {
          deputyProbs[bs] *= 0.65;
        }
      }
      for (let s = 0; s < 5; s++) {
        if (s === mySeat || s === napSeat || deputyProbs[s] <= 0) continue;
        const sInfo = roleAppealsBelief.seatInfos[s];
        if (!sInfo) continue;
        if (callCardId && sInfo.impliedRoleIds.includes(callCardId)) deputyProbs[s] *= 2.35;
        if (callCardId === '♠A' && sInfo.completedWithoutNT) deputyProbs[s] *= 0.45;
      }
    }
  }

  // ---- Card-Specific Seat Bias (Negative Inference!) ----
  const cardSeatBias: Record<string, number[]> = {};
  const initBias = (id: string) => {
    if (!cardSeatBias[id]) cardSeatBias[id] = [1, 1, 1, 1, 1];
    return cardSeatBias[id];
  };

  // Auction passive-pass vs active-contest role card priors
  const activeBidSeats = new Set<number>();
  const passiveSeats = new Set<number>();
  for (const b of roundBidHistory) {
    const bs = typeof b?.seat === 'number' ? b.seat : (typeof b?.player === 'number' ? b.player : -1);
    if (bs < 0 || bs > 4) continue;
    if ((b.num || 0) >= 13) activeBidSeats.add(bs);
    else if (b.action === 'approve' || b.suit === 'PASS') passiveSeats.add(bs);
  }
  for (const s of otherSeats) {
    if (passiveSeats.has(s) && !activeBidSeats.has(s) && s !== napSeat) {
      if (unseenIds.has('♠A')) initBias('♠A')[s] *= 0.72;
      if (trump !== 'NT') {
        if (unseenIds.has(`${trump}J`)) initBias(`${trump}J`)[s] *= 0.68;
        if (unseenIds.has(`${sameColor}J`)) initBias(`${sameColor}J`)[s] *= 0.76;
      }
    } else if (activeBidSeats.has(s) && s !== napSeat) {
      if (unseenIds.has('♠A')) initBias('♠A')[s] *= 1.25;
      if (trump !== 'NT') {
        if (unseenIds.has(`${trump}J`)) initBias(`${trump}J`)[s] *= 1.3;
        if (unseenIds.has(`${sameColor}J`)) initBias(`${sameColor}J`)[s] *= 1.25;
      }
    }
    const sInfo = roleAppealsBelief.seatInfos[s];
    if (sInfo) {
      for (const rId of sInfo.impliedRoleIds) {
        if (unseenIds.has(rId)) initBias(rId)[s] *= 2.65;
      }
      if (sInfo.completedWithoutNT && unseenIds.has('♠A')) {
        initBias('♠A')[s] *= 0.50;
      }
    }
  }

  if (napSeat >= 0) {
    const bScale = 1 + Math.max(0, (contract.num || 14) - 13) * 0.22;
    // Poker-Style Blocker Removal: when viewer holds key trump/role blockers against Napoleon's bid,
    // remaining unblocked role cards concentrate more heavily into Napoleon's range!
    const blockerCombos = computeBlockerRoleCombos({
      mySeat,
      myHand,
      contract,
      seenIds: seen,
      voids,
      seatHandCounts: countBySeat,
    });
    const blockerBoost = Math.min(1.85, blockerCombos.napUnblockedRoleBoost);
    if (unseenIds.has('♠A')) initBias('♠A')[napSeat] *= 1.35 * bScale * blockerBoost;
    if (trump !== 'NT') {
      const tj = `${trump}J`;
      const scj = `${sameColor}J`;
      if (unseenIds.has(tj)) initBias(tj)[napSeat] *= 1.75 * bScale * blockerBoost;
      if (unseenIds.has(scj)) initBias(scj)[napSeat] *= 1.45 * bScale * blockerBoost;
      const ta = `${trump}A`;
      if (unseenIds.has(ta)) initBias(ta)[napSeat] *= 1.55 * bScale * blockerBoost;
    }
  }

  // Analyze every completed trick AND current partial trick for live Bayesian updates!
  const allTricksToInspect: Array<{ entries: Array<{ seat: number; card: Card }>; tNo: number }> = [];
  for (let i = 0; i < completedTricks.length; i++) {
    allTricksToInspect.push({ entries: completedTricks[i], tNo: i });
  }
  if (trick.length >= 2) {
    allTricksToInspect.push({ entries: trick, tNo: ctx.trickNo ?? completedTricks.length });
  }

  const updateDeputy = !callAlreadyRevealed && !!callCardId && !myHand.some(c => c.id === callCardId) && unseenIds.has(callCardId);

  for (const { entries, tNo } of allTricksToInspect) {
    const ledSuit = entries[0].card.suit;
    const partial: TrickEntry[] = [];
    for (let idx = 0; idx < entries.length; idx++) {
      const e = entries[idx];
      const s = e.seat;
      const c = e.card;
      const prevWinner = partial.length > 0 ? winningEntryFast(contract, tNo, partial, false) : null;
      const prevPow = prevWinner ? cardPowerFast(contract, tNo, prevWinner.card, partial, false) : -1;
      const mightyBefore = partial.some(x => x.card.id === '♠A');
      const mightyEntry = mightyBefore ? partial.find(x => x.card.id === '♠A') : null;

      partial.push({ seat: s, card: c });
      const curPow = cardPowerFast(contract, tNo, c, partial, false);
      const tookLead = curPow > prevPow;

      // 1. Negative inference on ♥Q: if ♠A was already in trick and s did NOT play ♥Q,
      //    and s was either playing hearts OR was void in led suit (free choice!), then s almost certainly lacks ♥Q!
      if (mightyEntry && unseenIds.has('♥Q') && s !== mySeat && s !== mightyEntry.seat) {
        const hadHeartChoice = c.suit === '♥' || c.suit !== ledSuit;
        if (hadHeartChoice && c.id !== '♥Q') {
          // If s wasn't obviously Nap's deputy protecting Nap's ♠A, strongly drop ♥Q probability for s
          const couldBeProtectingNap = mightyEntry.seat === napSeat && updateDeputy && deputyProbs[s] > 0;
          initBias('♥Q')[s] *= couldBeProtectingNap ? 0.35 : 0.08;
        }
      }

      // 2. Deputy Behavioral Bayesian Inference (only on non-Nap, non-me seats)
      if (updateDeputy && s !== mySeat && s !== napSeat && deputyProbs[s] > 0 && prevWinner) {
        const napWasWinning = prevWinner.seat === napSeat;
        const offSuit = idx > 0 && c.suit !== ledSuit;
        const ptsSoFar = partial.reduce((acc, x) => acc + (isFaceFast(x.card) ? 1 : 0), 0);

        if (napWasWinning) {
          if (tookLead) {
            // Seat s OVERTOOK Napoleon!
            if (c.id === '♥Q' && mightyEntry?.seat === napSeat) {
              deputyProbs[s] *= 0.02; // Sniped Napoleon's ♠A with ♥Q -> 99% Alliance!
            } else if (isTrumpFast(contract, c) || isRoleCardFast(c, contract) || ptsSoFar >= 2) {
              deputyProbs[s] *= 0.16; // Cut or sniped Napoleon's point trick -> almost certainly Alliance!
            } else {
              deputyProbs[s] *= 0.55;
            }
          } else {
            // Napoleon stayed winning — did seat s FEED Napoleon a face card?
            if (isFaceFast(c) && !isRoleCardFast(c, contract)) {
              if (offSuit) {
                // Voluntary off-suit face discard onto Napoleon's winning trick = CLASSIC Deputy tell!
                deputyProbs[s] *= 3.8;
              } else if (idx >= 2 && prevPow >= 5000) {
                // Followed suit with a high face card under Napoleon's strong winner
                deputyProbs[s] *= 2.1;
              }
            }
          }
        } else {
          // An enemy (non-Nap) was winning
          if (tookLead && ptsSoFar >= 2 && (isRoleCardFast(c, contract) || isTrumpFast(contract, c))) {
            // Hard-fought point trick: slight positive evidence for holding strong cards
            suitLogScore[s][c.suit] += 0.15;
          }
        }
      }

      // 3. Lead inference into Napoleon's known void suit:
      //    - Leading a FACE card into Nap's void = Deputy gift!
      //    - Leading a LOW non-face card into Nap's void = Alliance trump-forcing bleed!
      if (idx === 0 && updateDeputy && s !== mySeat && s !== napSeat && deputyProbs[s] > 0) {
        if (voids[napSeat]?.[c.suit] && c.suit !== trump) {
          if (isFaceFast(c) && !isRoleCardFast(c, contract)) {
            deputyProbs[s] *= 2.3;
          } else if (!isFaceFast(c)) {
            deputyProbs[s] *= 0.55;
          }
        }
      }

      // 4. Negative inference for trumps, role cards & suit masters when refusing to beat enemy on big trick
      if (idx >= 2 && s !== mySeat && prevWinner && !tookLead) {
        const trickPts = partial.reduce((acc, x) => acc + (isFaceFast(x.card) ? 1 : 0), 0);
        const offSuitNonTrump = c.suit !== ledSuit && !isTrumpFast(contract, c) && !isRoleCardFast(c, contract);
        const isSuspectedDeputy = updateDeputy && deputyProbs[s] >= 0.45;
        if (offSuitNonTrump && trickPts >= 2 && prevWinner.seat !== s && trump !== 'NT') {
          // Alliance refused to ruff Napoleon's 2+ pt trick -> sharply drop trump likelihood for seat s!
          if (prevWinner.seat === napSeat && !isSuspectedDeputy && !(contract.revealedCall && s === contract.deputy)) {
            suitLogScore[s][trump] -= (trickPts >= 3 ? 0.95 : 0.65);
            for (const u of unseens) {
              if (u.suit === trump && !isRoleCardFast(u, contract)) {
                initBias(u.id)[s] *= (trickPts >= 3 ? 0.25 : 0.45);
              }
            }
          }
          // Napoleon refused to ruff an Alliance-won 2+ pt trick (below trump power) -> Napoleon likely out of trumps!
          if (s === napSeat && prevWinner.seat !== napSeat && prevPow < 5000 && !(contract.revealedCall && prevWinner.seat === contract.deputy)) {
            suitLogScore[napSeat][trump] -= (trickPts >= 3 ? 0.95 : 0.65);
            for (const u of unseens) {
              if (u.suit === trump && !isRoleCardFast(u, contract)) {
                initBias(u.id)[napSeat] *= (trickPts >= 3 ? 0.25 : 0.45);
              }
            }
          }
        }
        // Followed suit low on a 2+ pt trick without winning -> unlikely to hold the unseen Ace of ledSuit
        if (c.suit === ledSuit && !isFaceFast(c) && trickPts >= 2 && prevWinner.seat === napSeat && prevPow < 5000) {
          const ledAce = `${ledSuit}A`;
          if (ledAce !== '♠A' && unseenIds.has(ledAce)) {
            if (!isSuspectedDeputy) initBias(ledAce)[s] *= 0.25;
          }
        }
      }

      // 5. Soft Upper-Rank (Max-Rank) Elimination Inference across all positions (2nd..5th):
      //    If a seat followed suit under an enemy's normal card without beating it on a point trick,
      //    down-weight unseen higher cards in ledSuit (and higher trumps when refusing to overruff).
      if (idx >= 1 && prevWinner && !tookLead) {
        const trickPtsNow = partial.reduce((acc, x) => acc + (isFaceFast(x.card) ? 1 : 0), 0);
        const isSuspDep = updateDeputy && deputyProbs[s] >= 0.45;
        applyMaxRankNegativeInference({
          seat: s,
          card: c,
          idx,
          ledSuit,
          prevWinner,
          prevPow,
          tookLead,
          trickPts: trickPtsNow,
          mySeat,
          napSeat,
          contract,
          unseens,
          unseenIds,
          isSuspectedDeputy: isSuspDep,
          initBias,
        });
      }
    }
  }

  // Open-card & Napoleon play-style Bayesian updates for PIMC world sampling
  const napAnalysis = analyzeNapStrongSuits(ctx);
  if (napSeat >= 0 && mySeat !== napSeat) {
    const publicDiscardedFaceIds = new Set(
      discardedKitty.filter(c => c && FACE.includes(c.rank)).map(c => c.id),
    );
    const openKitty: Card[] = Array.isArray(ctx.openKitty) ? ctx.openKitty : [];
    for (const ok of openKitty) {
      if (!ok?.id || !unseenIds.has(ok.id) || publicDiscardedFaceIds.has(ok.id)) continue;
      if (FACE.includes(ok.rank)) {
        initBias(ok.id)[napSeat] *= 40;
        suitLogScore[napSeat][ok.suit] += 0.65;
      }
    }
    for (const akSuit of napAnalysis.akSignaledSuits) {
      const aceId = `${akSuit}A`;
      if (unseenIds.has(aceId)) {
        initBias(aceId)[napSeat] *= 8.5;
        suitLogScore[napSeat][akSuit] += 1.4;
      }
    }
    for (const kqSuit of napAnalysis.knockoutSignaledSuits) {
      for (const r of ['Q', 'J', '10']) {
        const cid = `${kqSuit}${r}`;
        if (unseenIds.has(cid)) initBias(cid)[napSeat] *= 3.2;
      }
      suitLogScore[napSeat][kqSuit] += 0.75;
    }
    for (const unwSuit of napAnalysis.unwantedSuits) {
      suitLogScore[napSeat][unwSuit] -= 0.45;
    }
  }

  // Slot-weighted combinatorics scaling for unrevealed deputy posterior & normalize
  if (updateDeputy) {
    for (let s = 0; s < 5; s++) {
      if (deputyProbs[s] > 0) deputyProbs[s] *= Math.max(0, countBySeat[s] ?? 0);
    }
  }
  let depSum = 0;
  for (let s = 0; s < 5; s++) depSum += deputyProbs[s];
  if (depSum > 0) {
    for (let s = 0; s < 5; s++) deputyProbs[s] /= depSum;
  }

  // Finalize suitWeights
  const suitWeights: Array<Record<string, number>> = [{}, {}, {}, {}, {}];
  for (let s = 0; s < 5; s++) {
    for (const suit of SUITS) {
      if (voids[s]?.[suit]) {
        suitWeights[s][suit] = 0;
      } else {
        const sc = Math.max(-3.5, Math.min(3.5, suitLogScore[s][suit] || 0));
        suitWeights[s][suit] = Math.exp(sc);
      }
    }
  }

  return {
    mySeat,
    myHand,
    otherSeats,
    handCounts,
    unseens,
    unseenIds,
    unseenBySuit,
    unseenFaces,
    unseenTrumps,
    voids,
    suitWeights,
    deputyProbs,
    cardSeatBias,
    shadowUnseen: unseenIds.has('♥Q'),
    mightyUnseen: unseenIds.has('♠A'),
    callCardId,
    callAlreadyRevealed,
    napSuitScores: napAnalysis.scores,
    akSignaledSuits: napAnalysis.akSignaledSuits,
  };
}

/**
 * Samples a single realistic determinized deal respecting:
 *  - Exact hand counts & hard void constraints
 *  - Dynamic Bayesian Deputy posterior P(deputy = s) (places call card FIRST!)
 *  - Card-level negative inference (♥Q, ♠A, 正J, 裏J)
 *  - Auction/play suit likelihood weights
 */
export function sampleConstrainedWorld(belief: BeliefModel, rng: () => number, contract: Contract): Card[][] {
  const { mySeat, myHand, otherSeats, handCounts, unseens, voids, suitWeights, deputyProbs, cardSeatBias, callCardId } = belief;
  const totalNeeded = handCounts.reduce((a, b) => a + b, 0);

  // Fast path: 10 attempts of Bayesian-guided assignment
  const MAX_ATTEMPTS = 10;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const hands: Card[][] = [[], [], [], [], []];
    hands[mySeat] = myHand.slice();
    const remCap: number[] = [0, 0, 0, 0, 0];
    for (let i = 0; i < otherSeats.length; i++) remCap[otherSeats[i]] = handCounts[i];

    const pool = unseens.slice();
    let ok = true;

    // 00. Realistic Unseen Napoleon-Discarded Kitty Prior:
    //     When viewer is NOT Napoleon, 2 unseen cards belong to Napoleon's discarded kitty (predominantly
    //     non-trump low non-face cards, almost never ♠A / 正J / 裏J / ♥Q / trumps / Aces).
    //     Sampling them out FIRST prevents unrealistic face/trump leakage into the hidden kitty!
    if (mySeat !== contract.nap && pool.length > totalNeeded) {
      const kittyGap = pool.length - totalNeeded;
      if (kittyGap >= 1 && kittyGap <= 2) {
        const protectedCall = !contract.solo && !contract.revealedCall ? callCardId : null;
        removeRealisticUnseenKittyFromPool(pool, kittyGap, contract, rng, protectedCall);
      }
    }

    const assignSpecificCard = (cardId: string, weightsBySeat: number[]): boolean => {
      const idx = pool.findIndex(c => c.id === cardId);
      if (idx < 0) return true; // not in unseen pool
      const card = pool[idx];
      let tot = 0;
      const wArr = [0, 0, 0, 0, 0];
      for (let i = 0; i < otherSeats.length; i++) {
        const s = otherSeats[i];
        if (remCap[s] <= 0 || voids[s]?.[card.suit]) continue;
        const w = Math.max(0, weightsBySeat[s] ?? 1) * (suitWeights[s][card.suit] || 0.05);
        wArr[s] = w;
        tot += w;
      }
      if (tot <= 0) return false;
      let r = rng() * tot;
      let chosenSeat = -1;
      for (let i = 0; i < otherSeats.length; i++) {
        const s = otherSeats[i];
        if (wArr[s] <= 0) continue;
        r -= wArr[s];
        if (r <= 0) { chosenSeat = s; break; }
      }
      if (chosenSeat < 0) {
        for (let i = otherSeats.length - 1; i >= 0; i--) {
          if (wArr[otherSeats[i]] > 0) { chosenSeat = otherSeats[i]; break; }
        }
      }
      if (chosenSeat < 0) return false;
      hands[chosenSeat].push(card);
      remCap[chosenSeat]--;
      pool[idx] = pool[pool.length - 1];
      pool.pop();
      return true;
    };

    // 0. Exact Forced-Suit Allocation: if only 1 other seat is NOT void in a suit, ALL unseen cards of that suit MUST go there!
    for (let si = 0; si < SUITS.length && ok; si++) {
      const suit = SUITS[si];
      let eligibleSeat = -1;
      let eligibleCount = 0;
      for (let i = 0; i < otherSeats.length; i++) {
        const s = otherSeats[i];
        if (remCap[s] > 0 && !voids[s]?.[suit]) {
          eligibleSeat = s;
          eligibleCount++;
        }
      }
      if (eligibleCount === 1 && eligibleSeat >= 0) {
        for (let j = pool.length - 1; j >= 0; j--) {
          if (pool[j].suit === suit) {
            if (remCap[eligibleSeat] <= 0) { ok = false; break; }
            hands[eligibleSeat].push(pool[j]);
            remCap[eligibleSeat]--;
            pool[j] = pool[pool.length - 1];
            pool.pop();
          }
        }
      }
    }

    // 1. Place unrevealed called card according to Bayesian deputyProbs FIRST
    if (ok && callCardId && !belief.callAlreadyRevealed && belief.unseenIds.has(callCardId)) {
      const depWeights = deputyProbs.map(p => (p > 0 ? p : 0));
      const sumDep = depWeights.reduce((a, b) => a + b, 0);
      if (sumDep > 0) {
        if (!assignSpecificCard(callCardId, depWeights)) ok = false;
      }
    }

    // 2. Place key biased cards (♥Q, ♠A, 正J, 裏J, side Aces) using cardSeatBias
    if (ok) {
      const priorityIds = Object.keys(cardSeatBias);
      for (let p = 0; p < priorityIds.length; p++) {
        const pid = priorityIds[p];
        if (pid === callCardId) continue;
        if (!assignSpecificCard(pid, cardSeatBias[pid])) { ok = false; break; }
      }
    }

    // 3. Assign remaining cards (most void-constrained seats first!)
    if (ok) {
      const seatOrder = otherSeats.slice().sort((a, b) => {
        const va = Object.keys(voids[a] || {}).length;
        const vb = Object.keys(voids[b] || {}).length;
        if (vb !== va) return vb - va;
        return remCap[a] - remCap[b];
      });

      for (let si = 0; si < seatOrder.length && ok; si++) {
        const seat = seatOrder[si];
        const sw = suitWeights[seat];
        while (remCap[seat] > 0) {
          const len = pool.length;
          if (len === 0) { ok = false; break; }
          let tot = 0;
          for (let j = 0; j < len; j++) tot += sw[pool[j].suit] || 0;
          if (tot <= 0) { ok = false; break; }
          let r = rng() * tot;
          let idx = -1;
          for (let j = 0; j < len; j++) {
            const w = sw[pool[j].suit] || 0;
            if (w <= 0) continue;
            r -= w;
            if (r <= 0) { idx = j; break; }
          }
          if (idx < 0) {
            for (let j = len - 1; j >= 0; j--) {
              if ((sw[pool[j].suit] || 0) > 0) { idx = j; break; }
            }
          }
          if (idx < 0) { ok = false; break; }
          hands[seat].push(pool[idx]);
          remCap[seat]--;
          pool[idx] = pool[len - 1];
          pool.pop();
        }
      }
    }

    if (ok && (pool.length === 0 || totalNeeded < unseens.length)) {
      return hands;
    }
  }

  // Guaranteed valid fallback: Fisher-Yates + void repair swaps
  const hands: Card[][] = [[], [], [], [], []];
  hands[mySeat] = myHand.slice();
  const pool = unseens.slice();
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = pool[i]; pool[i] = pool[j]; pool[j] = tmp;
  }
  const fallbackOrder = otherSeats
    .map((s, idx) => ({ s, need: handCounts[idx], voidCnt: Object.values(voids[s] || {}).filter(Boolean).length }))
    .sort((a, b) => (b.voidCnt - a.voidCnt) || (a.need - b.need));
  for (const { s, need } of fallbackOrder) {
    for (let k = 0; k < need && pool.length > 0; k++) {
      let idx = -1;
      for (let j = 0; j < pool.length; j++) {
        if (!voids[s]?.[pool[j].suit]) { idx = j; break; }
      }
      if (idx < 0) idx = 0;
      hands[s].push(pool[idx]);
      pool[idx] = pool[pool.length - 1];
      pool.pop();
    }
  }
  for (let pass = 0; pass < 2; pass++) {
    let swapped = false;
    for (const s1 of otherSeats) {
      for (let idx1 = 0; idx1 < hands[s1].length; idx1++) {
        const c1 = hands[s1][idx1];
        if (!voids[s1]?.[c1.suit]) continue;
        for (const s2 of otherSeats) {
          if (s2 === s1 || voids[s2]?.[c1.suit]) continue;
          const idx2 = hands[s2].findIndex(c2 => !voids[s1]?.[c2.suit]);
          if (idx2 >= 0) {
            hands[s1][idx1] = hands[s2][idx2];
            hands[s2][idx2] = c1;
            swapped = true;
            break;
          }
        }
      }
    }
    if (!swapped) break;
  }
  // Ensure deputy consistency in fallback if contract is non-solo
  void contract;
  return hands;
}

// ==========================================
// Pillar 2: Grandmaster Tactical Rollout & Color-Deputy Policy
// ==========================================

const SUIT_RANK_IDS: Record<Suit, string[]> = {
  '♣': RANKS.map(r => `♣${r}`),
  '♦': RANKS.map(r => `♦${r}`),
  '♥': RANKS.map(r => `♥${r}`),
  '♠': RANKS.map(r => `♠${r}`),
};

/**
 * Counts unseen cards of a suit given seenIds and my hand (exact fast check for Same-2 viability).
 */
function countUnseenInSuitFast(suit: Suit, hand: Card[], seenIds?: Set<string>): number {
  const ids = SUIT_RANK_IDS[suit];
  let inHandMask = 0;
  for (let k = 0; k < hand.length; k++) {
    if (hand[k].suit === suit) inHandMask |= (1 << (RANK_IDX[hand[k].rank] ?? 0));
  }
  let unseen = 0;
  for (let i = 0; i < 13; i++) {
    if ((inHandMask & (1 << i)) !== 0) continue;
    if (seenIds && seenIds.has(ids[i])) continue;
    unseen++;
  }
  return unseen;
}

function countUnseenTrumpsFast(trump: BidSuit, hand: Card[], seenIds?: Set<string>): number {
  if (trump === 'NT') return 0;
  return countUnseenInSuitFast(trump, hand, seenIds);
}

/**
 * Exact Master-Card Promotion Check:
 * Returns true if NO unseen card of the same suit strictly outranks `card`
 * (e.g. ♦K after ♦A is played, ♣Q after ♣A & ♣K are played).
 */
function isHighestUnseenInSuitFast(card: Card, hand: Card[], seenIds?: Set<string>): boolean {
  if (card.rank === 'A') return true;
  if (!seenIds) return false;
  const myIdx = RANK_IDX[card.rank] ?? 0;
  const ids = SUIT_RANK_IDS[card.suit];
  let inHandMask = 0;
  for (let k = 0; k < hand.length; k++) {
    if (hand[k].suit === card.suit) inHandMask |= (1 << (RANK_IDX[hand[k].rank] ?? 0));
  }
  for (let r = myIdx + 1; r < 13; r++) {
    if ((inHandMask & (1 << r)) !== 0) continue;
    if (!seenIds.has(ids[r])) return false;
  }
  return true;
}

/**
 * Exact Same-2 Ace Vulnerability Check:
 * Returns { vulnerable, firstRound, unseenSuit } for a candidate card.
 * A non-♠A Ace (side-suit OR trump) played on trickNo >= 1 is vulnerable to Same-2 (power 6000)
 * whenever that suit's `2` is still unseen & not in my hand, no remaining seat is known void,
 * and enough cards remain unseen in that suit for every seat behind me to follow suit.
 */
const NOT_VULNERABLE_ACE = Object.freeze({ vulnerable: false, firstRound: false, unseenSuit: 0 });
const EMPTY_TRICK: TrickEntry[] = [];

export function isAceVulnerableToSameTwo(
  card: Card,
  seat: number,
  hand: Card[],
  trick: TrickEntry[],
  trickNo: number,
  voids: Array<Record<string, boolean>> | undefined,
  seenIds?: Set<string>,
): { vulnerable: boolean; firstRound: boolean; unseenSuit: number } {
  if (trickNo <= 0 || card.rank !== 'A' || card.id === '♠A') {
    return NOT_VULNERABLE_ACE;
  }
  const suit = card.suit;
  const ids = SUIT_RANK_IDS[suit];
  const twoId = ids[0]; // `${suit}2`
  for (let i = 0; i < hand.length; i++) {
    if (hand[i].id === twoId) return NOT_VULNERABLE_ACE;
  }
  if (seenIds && seenIds.has(twoId)) {
    return NOT_VULNERABLE_ACE;
  }
  for (let i = 0; i < trick.length; i++) {
    if (trick[i].card.id === twoId) return NOT_VULNERABLE_ACE;
  }

  // Exact per-suit counts excluding duplicates across hand / trick / seenIds
  let inHandMask = 0;
  for (let k = 0; k < hand.length; k++) {
    if (hand[k].suit === suit) inHandMask |= (1 << (RANK_IDX[hand[k].rank] ?? 0));
  }
  let inTrickMask = 0;
  for (let k = 0; k < trick.length; k++) {
    if (trick[k].card.suit === suit) inTrickMask |= (1 << (RANK_IDX[trick[k].card.rank] ?? 0));
  }
  let unseenSuit = 0;
  let priorPlayedInSuit = 0;
  for (let r = 0; r < 13; r++) {
    const bit = 1 << r;
    if ((inHandMask & bit) !== 0 || (inTrickMask & bit) !== 0) continue;
    if (seenIds && seenIds.has(ids[r])) {
      priorPlayedInSuit++;
    } else {
      unseenSuit++;
    }
  }
  const firstRound = priorPlayedInSuit < 4;

  if (trick.length === 0) {
    // Lead: all 4 other seats act behind us
    for (let s = 0; s < 5; s++) {
      if (s !== seat && voids?.[s]?.[suit]) {
        return { vulnerable: false, firstRound, unseenSuit };
      }
    }
    if (unseenSuit < 4) return { vulnerable: false, firstRound, unseenSuit };
    return { vulnerable: true, firstRound, unseenSuit };
  }

  // Follow: 5th seat sees all 4 prior cards -> zero ambush risk!
  if (trick.length >= 4) return { vulnerable: false, firstRound, unseenSuit };
  const ledSuit = trick[0].card.suit;
  if (suit !== ledSuit) return { vulnerable: false, firstRound, unseenSuit };
  for (let i = 0; i < trick.length; i++) {
    if (trick[i].card.suit !== ledSuit) return { vulnerable: false, firstRound, unseenSuit };
  }

  const seatsBehindCount = 4 - trick.length;
  for (let k = trick.length + 1; k < 5; k++) {
    const s = (trick[0].seat + k) % 5;
    if (voids?.[s]?.[ledSuit]) {
      return { vulnerable: false, firstRound, unseenSuit };
    }
  }
  if (unseenSuit < seatsBehindCount) return { vulnerable: false, firstRound, unseenSuit };
  return { vulnerable: true, firstRound, unseenSuit };
}

/**
 * Zero-Blunder Hard Guard:
 * Eliminates mathematically dominated plays before/after search:
 *  0. Leading or early-following a non-♠A Ace on the 1st round of that suit (trickNo 1..6)
 *     when that suit's `2` is still unseen & no one behind is void (Same-2 ambush suicide).
 *  1. 5th-seat overtaking/overtrumping a confirmed teammate who is already winning (unless avoiding 20pt all-take).
 *  2. Feeding a face card into a guaranteed losing trick against a confirmed enemy
 *     when a same-suit non-face card is legal (unless avoiding 20pt all-take or trapping Nap into 20pt).
 */
export function filterDominatedBlunders(ctx: any, candidates: Card[]): Card[] {
  if (!candidates || candidates.length <= 1) return candidates;
  const contract: Contract = ctx.contract;
  if (!contract) return candidates;
  const trick: TrickEntry[] = ctx.trick || [];
  const seat: number = ctx.seat ?? 0;
  const hand: Card[] = ctx.hand || candidates;
  const trickNo: number = ctx.trickNo ?? 0;
  const points: number[] = ctx.points || [0, 0, 0, 0, 0];
  const allianceKittyPoints: number = ctx.allianceKittyPoints || 0;
  const voids: Array<Record<string, boolean>> = ctx.voids || [{}, {}, {}, {}, {}];

  const isNap = seat === contract.nap;
  const isDeputy = !contract.solo && (
    (contract.revealedCall && seat === contract.deputy) ||
    (!!contract.call && hand.some(c => c.id === contract.call!.id))
  );
  const onNapSide = isNap || isDeputy;
  const deputyKnown = !contract.solo && (contract.revealedCall || isDeputy) && contract.deputy >= 0;
  const napPts = (points[contract.nap] || 0) + (deputyKnown ? (points[contract.deputy] || 0) : 0);
  const allyPts = points.reduce((s, p, i) => s + (i !== contract.nap && (!deputyKnown || i !== contract.deputy) ? (p || 0) : 0), 0) + allianceKittyPoints;

  const avoidAllTake = onNapSide && contract.num < 20 && allyPts === 0 && napPts >= contract.num;
  const tryTrapAllTake = !onNapSide && contract.num < 20 && allyPts === 0 && napPts >= contract.num - 2 && trickNo >= 5;
  if (avoidAllTake || tryTrapAllTake) return candidates;

  const seenIds = new Set<string>();
  for (const c of (ctx.playedCards || []) as Card[]) if (c?.id) seenIds.add(c.id);
  for (const c of visibleDiscardedKitty(ctx)) if (c?.id) seenIds.add(c.id);
  for (const t of trick) if (t?.card?.id) seenIds.add(t.card.id);
  const mightySeen = seenIds.has('♠A') || hand.some(c => c.id === '♠A');

  let filtered = candidates;

  // Guard 0 (LEAD):
  //   0a) Never lead a non-♠A Ace on the 1st round of that suit (trickNo 1..6)
  //       when that suit's `2` is unseen & not in hand and all 4 opponents can follow (Same-2 suicide)!
  //   0b) In Color contracts (trickNo 0..6), Alliance should NEVER lead trumps when enemy trumps
  //       remain and Napoleon is not confirmed void in trump, if a genuine non-trump lead exists!
  if (trick.length === 0) {
    if (trickNo >= 1 && trickNo <= 6) {
      const safeLeads = filtered.filter(c => {
        const v = isMasterVulnerableToSameTwo(c, seat, hand, trick, trickNo, contract, voids, seenIds);
        return !(v.vulnerable && v.firstRound);
      });
      // Only apply if safe alternative exists that isn't exclusively naked ♥Q while ♠A is unseen
      const hasGenuineSafe = safeLeads.some(c => !(c.id === '♥Q' && !mightySeen));
      if (hasGenuineSafe) filtered = safeLeads;
    }
    const trumpSuit = contract.suit;
    if (trumpSuit !== 'NT' && !onNapSide && trickNo <= 6 && !voids[contract.nap]?.[trumpSuit]) {
      const unseenTrumps = countUnseenTrumpsFast(trumpSuit, hand, seenIds);
      if (unseenTrumps > 0) {
        const nonTrumpLeads = filtered.filter(c => c.suit !== trumpSuit && !isSameColorJFast(c, contract));
        const hasGenuineNonTrump = nonTrumpLeads.some(c =>
          !(c.id === '♥Q' && !mightySeen) && !(trickNo === 0 && c.rank === '2'),
        );
        if (hasGenuineNonTrump) filtered = nonTrumpLeads;
      }
    }
    //   0c) In Color contracts (trickNo 0..6), Deputy (revealed OR secret) holding a safe trump return
    //       (while Napoleon is not trump-void and trumps remain) should NEVER open Napoleon's
    //       non-master opposite-color weak side suit instead of returning the lead to Napoleon!
    if (trumpSuit !== 'NT' && isDeputy && !isNap && trickNo <= 6 && !voids[contract.nap]?.[trumpSuit]) {
      const unseenTrumps = countUnseenTrumpsFast(trumpSuit, hand, seenIds);
      if (unseenTrumps >= 1) {
        const sameColorSuit = sameColorSuitOf(trumpSuit);
        const hasSafeTrumpReturn = filtered.some(c =>
          c.suit === trumpSuit &&
          c.rank !== '2' &&
          c.id !== '♠A' &&
          !(trickNo >= 1 && c.rank === 'A' && isAceVulnerableToSameTwo(c, seat, hand, trick, trickNo, voids, seenIds).vulnerable),
        );
        const hasSafeLowTrumpReturn = filtered.some(c =>
          c.suit === trumpSuit &&
          !isFaceFast(c) &&
          c.rank !== '2' &&
          c.id !== '♠A' &&
          (!contract.call || c.id !== contract.call.id),
        );
        if (hasSafeTrumpReturn) {
          const nonWeakLeads = filtered.filter(c => {
            if (c.suit === trumpSuit || isSameColorJFast(c, contract)) return true;
            if (c.id === '♠A') return true;
            if (voids[contract.nap]?.[c.suit]) return true; // Nap free-ruff transfer
            if (c.suit === sameColorSuit && !hasSafeLowTrumpReturn) return true; // same-color fallback only when no safe low trump exists
            // Keep genuinely live side-suit Same-2 so Deputy can cash runnable '2' before returning trump
            if (c.rank === '2' && trickNo >= 1) {
              const anyVoidInS = [0, 1, 2, 3, 4].some(s => s !== seat && voids[s]?.[c.suit]);
              if (!anyVoidInS && countUnseenInSuitFast(c.suit, hand, seenIds) >= 4) return true;
            }
            // Keep genuine safe side-suit masters (e.g. Trick-0 safe Ace / promoted master)
            if (isHighestUnseenInSuitFast(c, hand, seenIds)) {
              const v = isAceVulnerableToSameTwo(c, seat, hand, trick, trickNo, voids, seenIds);
              if (!v.vulnerable) return true;
            }
            return false;
          });
          if (nonWeakLeads.length > 0) filtered = nonWeakLeads;
        }
      }
    }
    //   0e) On Trick 0 (Same-2 OFF): never burn a '2' if genuine non-'2' leads exist; and if Color Napoleon
    //       has >=4 trumps (Phase-1 Trump Hunt) holding a side suit's A+2, pull trumps BEFORE cashing that safe A!
    if (trickNo === 0 && filtered.length > 1) {
      const nonTwoTrick0 = filtered.filter(c => c.rank !== '2');
      if (nonTwoTrick0.some(c => !(c.id === '♥Q' && !mightySeen))) {
        filtered = nonTwoTrick0;
      }
      if (trumpSuit !== 'NT' && isNap) {
        const myTrumps = hand.filter(c => c.suit === trumpSuit).length;
        const unseenTrumps = countUnseenTrumpsFast(trumpSuit, hand, seenIds);
        const hasSafeTrumpLead = filtered.some(c => c.suit === trumpSuit && c.rank !== '2');
        const hasMajorJ = hand.some(c => isTrumpJFast(c, contract) || isSameColorJFast(c, contract));
        if (myTrumps >= 5 && unseenTrumps >= 2 && hasMajorJ && hasSafeTrumpLead) {
          const trumpLeads = filtered.filter(c => (c.suit === trumpSuit || isSameColorJFast(c, contract)) && c.rank !== '2');
          if (trumpLeads.length > 0) filtered = trumpLeads;
        } else if (myTrumps >= 4 && unseenTrumps >= 2 && hasSafeTrumpLead) {
          const noGuardedSideAce = filtered.filter(c =>
            !(c.suit !== trumpSuit && c.rank === 'A' && c.id !== '♠A' && hand.some(h => h.id === `${c.suit}2`)),
          );
          if (noGuardedSideAce.length > 0) filtered = noGuardedSideAce;
        }
      }
    }
    //   0d) On early/mid leads (trickNo 0..6), avoid blindly leading an unsupported non-master face card
    //       (10/J/Q/K, not a role card) in a non-trump suit when we ALSO hold a safe low non-face card
    //       in the SAME suit and no confirmed teammate is void there (prevents free face donations!).
    //       Exception: preserve Napoleon's supported sequence honor leads (KQJ/KQ10/KQ-call) and
    //       Deputy's unblock/feed honors in Napoleon's AK-signaled suit!
    if (trickNo <= 6 && filtered.length > 1) {
      const napSigBlunder = (isDeputy && !isNap && trumpSuit === 'NT') ? analyzeNapStrongSuits(ctx) : null;
      const allyPressureFaces0d = (!onNapSide && trickNo >= 1 && trickNo <= 5)
        ? filtered.filter(h => (trumpSuit === 'NT' || h.suit !== trumpSuit) && ['10', 'J', 'Q'].includes(h.rank) && h.id !== '♥Q' && !isRoleCardFast(h, contract) && !voids[contract.nap]?.[h.suit]).length
        : 0;
      const noUnsupportedFaceLeads = filtered.filter(c => {
        if (!isFaceFast(c) || c.rank === 'A' || isRoleCardFast(c, contract)) return true;
        if (trumpSuit !== 'NT' && c.suit === trumpSuit) return true;
        const napConfirmedVoidInSuit = !onNapSide && trumpSuit !== 'NT' && !!voids[contract.nap]?.[c.suit] && !voids[contract.nap]?.[trumpSuit];
        if (!napConfirmedVoidInSuit && isHighestUnseenInSuitFast(c, hand, seenIds)) return true;
        // Allow Napoleon supported sequence K/Q leads (KQJ / KQ10 / KQ-call in BOTH NT and Color contracts!)
        if (isNap && c.rank === 'K' && hand.some(h => h.id === `${c.suit}Q`)) {
          if (hand.some(h => h.id === `${c.suit}J`) || hand.some(h => h.id === `${c.suit}10`)) return true;
          if (!contract.revealedCall && contract.call?.id === `${c.suit}A`) return true;
        }
        if (isNap && c.rank === 'Q' && hand.some(h => h.id === `${c.suit}J`) && hand.some(h => h.id === `${c.suit}10`)) {
          return true;
        }
        // Allow Alliance early touching sequence honor leads (QJ/J10/Q10), >=2 non-master 10/J/Q, or active 10/J / guarded Q leads
        if (!onNapSide && trickNo >= 1 && trickNo <= 5 && ['10', 'J', 'Q'].includes(c.rank) && c.id !== '♥Q' && !isRoleCardFast(c, contract) && !voids[contract.nap]?.[c.suit]) {
          const rIdx = RANK_IDX[c.rank] ?? 0;
          const hasTouchingOrQ10 = hand.some(h =>
            h.suit === c.suit && h.id !== c.id && ['10', 'J', 'Q', 'K'].includes(h.rank) && Math.abs((RANK_IDX[h.rank] ?? 0) - rIdx) <= 2,
          );
          const hasSuitGuard = ['10', 'J'].includes(c.rank) || hand.filter(h => h.suit === c.suit).length >= 3;
          if (hasTouchingOrQ10 || allyPressureFaces0d >= 2 || hasSuitGuard) return true;
        }
        // Allow Deputy unblocking/feeding J/10/Q in Napoleon's AK-signaled NT suit
        if (napSigBlunder && napSigBlunder.akSignaledSuits.includes(c.suit) && ['10', 'J', 'Q'].includes(c.rank)) {
          return true;
        }
        // Allow feeding a confirmed teammate's known void (e.g. Nap void for Deputy, Ally void for Alliance)
        if (isDeputy && voids[contract.nap]?.[c.suit]) return true;
        if (!onNapSide && contract.revealedCall && !voids[contract.nap]?.[c.suit]) {
          for (let s = 0; s < 5; s++) {
            if (s !== seat && s !== contract.nap && (contract.solo || s !== contract.deputy) && voids[s]?.[c.suit]) {
              return true;
            }
          }
        }
        // Only filter out if we hold a safe low non-face card of the SAME suit
        const hasSameSuitLow = filtered.some(h =>
          h.suit === c.suit && !isFaceFast(h) && !(trickNo === 0 && h.rank === '2') && h.id !== '♥Q',
        );
        return !hasSameSuitLow;
      });
      if (noUnsupportedFaceLeads.length > 0) filtered = noUnsupportedFaceLeads;
    }
    filtered = applyStrictLeadGuards({
      ...ctx,
      hand,
      trick,
      trickNo,
      contract,
      seat,
      voids,
      seenIds,
    }, filtered);
    return filtered.length > 0 ? filtered : candidates;
  }

  const ledSuitBlunder = trick[0].card.suit;
  const hasLedBlunder = filtered.some(c => c.suit === ledSuitBlunder);
  const curW = winningEntryFast(contract, trickNo, trick, !hasLedBlunder);
  if (!curW) return candidates;

  // On 17-20 high bids, unrevealed Deputy MUST play the called card when called (using unified reveal guard)
  const mustReveal17 = shouldDeputyRevealCalledCard17Plus(
    { ...ctx, hand, legal: filtered, trick, trickNo, contract, seat, discardedKitty: visibleDiscardedKitty(ctx) },
    filtered,
  );
  if (mustReveal17) return [mustReveal17];

  const isConfirmedAlly = (other: number): boolean => {
    if (other === seat) return true;
    if (onNapSide) {
      if (other === contract.nap) return true;
      return !contract.solo && (contract.revealedCall || isDeputy) && other === contract.deputy;
    }
    if (other === contract.nap) return false;
    return !contract.solo && !!contract.revealedCall && other !== contract.deputy;
  };
  const isConfirmedEnemy = (other: number): boolean => {
    if (other === seat) return false;
    if (onNapSide) {
      if (other === contract.nap) return false;
      if (!contract.solo && (contract.revealedCall || isDeputy) && other === contract.deputy) return false;
      return !!contract.solo || !!contract.revealedCall || isDeputy;
    }
    return other === contract.nap || (!contract.solo && !!contract.revealedCall && other === contract.deputy);
  };

  const isLast = trick.length === 4;
  // Pure public-info check: have ALL confirmed enemies already played in this trick?
  // (e.g. 3rd/4th/5th seat after Napoleon & revealed Deputy have both acted -> trick is 100% locked for Alliance!)
  let allConfirmedEnemiesPlayed = false;
  if (!onNapSide && !isLast && (contract.solo || !!contract.revealedCall)) {
    allConfirmedEnemiesPlayed = true;
    for (let k = trick.length + 1; k < 5; k++) {
      const behindSeat = (trick[0].seat + k) % 5;
      if (behindSeat === contract.nap || (!contract.solo && behindSeat === contract.deputy)) {
        allConfirmedEnemiesPlayed = false;
        break;
      }
    }
  }

  // Exact Same-2 Void Self-Destruction Check:
  // If an ally provisionally holds the win via Same-2 AND I am void in ledSuit, ANY card I play
  // breaks allSameSuit and collapses ally's 2 — re-evaluate who actually wins without Same-2!
  const ledSuitForGuard = trick[0].card.suit;
  const isVoidForGuard = filtered.every(c => c.suit !== ledSuitForGuard);
  let trickHasLedTwoGuard = false;
  if (trickNo > 0 && isVoidForGuard) {
    for (let i = 0; i < trick.length; i++) {
      if (trick[i].card.suit === ledSuitForGuard && trick[i].card.rank === '2') { trickHasLedTwoGuard = true; break; }
    }
  }
  const sameTwoSelfCheck = trickHasLedTwoGuard
    ? analyzeSameTwoVoidInteraction({
        seat,
        pool: filtered,
        trick,
        trickNo,
        contract,
        isTeammateSeat: isConfirmedAlly,
        isLast,
        allEnemiesPlayed: allConfirmedEnemiesPlayed,
        avoidAllTake,
        tryTrapAllTake,
        mightyOut: mightySeen,
        followSuitCounts: { '♣': 0, '♦': 0, '♥': 0, '♠': 0 },
        myTrumpCount: 0,
      })
    : {
        enemySameTwoActive: false,
        recommendedEnemyBreakCard: null,
        allySameTwoSelfDestruct: false,
        postBreakWinnerSeat: -1,
        resurrectsEnemyWinner: false,
      };
  const effCurW = (sameTwoSelfCheck.allySameTwoSelfDestruct && sameTwoSelfCheck.postBreakWinnerSeat >= 0)
    ? (trick.find(t => t.seat === sameTwoSelfCheck.postBreakWinnerSeat) || curW)
    : curW;

  // Guard 1: Never overtake a confirmed ally who is already locked to win (5th seat OR all enemies already played)!
  // Naturally preserves Napoleon's 上家 ((nap + 4) % 5) lead and avoids wasting stoppers/trumps on locked Alliance tricks.
  // Exception: late endgame (last 2-3 tricks) when Napoleon-side holds ♠A and ♥Q poses a foreseeable future snipe risk.
  let anyBehindKnownVoidBlunder = false;
  if (!isLast) {
    for (let k = trick.length + 1; k < 5; k++) {
      if (voids[(trick[0].seat + k) % 5]?.[ledSuitForGuard]) { anyBehindKnownVoidBlunder = true; break; }
    }
  }
  const isProvSameTwoBlunder =
    effCurW.card.rank === '2' &&
    effCurW.card.suit === ledSuitForGuard &&
    trickNo > 0 &&
    !isLast &&
    (isVoidForGuard || anyBehindKnownVoidBlunder);
  if ((isLast || allConfirmedEnemiesPlayed) && !isProvSameTwoBlunder && isConfirmedAlly(effCurW.seat) && !sameTwoSelfCheck.resurrectsEnemyWinner) {
    const mightyEscape = (trickNo >= 6 && hand.length <= 4 && filtered.some(c => c.id === '♠A'))
      ? evaluateDeputyMightyEscapeOnAllyWin({
          seat,
          hand,
          legal: filtered,
          trick,
          trickNo,
          contract,
          points: ctx.points,
          allianceKittyPoints: ctx.allianceKittyPoints,
          voids,
          playedCards: ctx.playedCards,
          discardedKitty: ctx.discardedKitty,
          openKitty: ctx.openKitty,
          seenIds,
        })
      : null;
    const nonOvertaking = filtered.filter(c => {
      if (c.id === '♠A' && mightyEscape?.allowCandidate) return true;
      const w = winningEntryFast(contract, trickNo, [...trick, { seat, card: c }], false);
      return w?.seat !== seat;
    });
    if (nonOvertaking.length > 0) filtered = nonOvertaking;
  }

  const mightySaveBlunder = (!avoidAllTake && isDeputy && trick.some(t => t.card.id === '♥Q') && filtered.some(c => c.id === '♠A'))
    ? evaluateDeputyMightyOnNapShadow({
        seat,
        hand,
        legal: filtered,
        trick,
        trickNo,
        contract,
        points: ctx.points,
        allianceKittyPoints: ctx.allianceKittyPoints,
        voids,
        playedCards: ctx.playedCards,
        discardedKitty: ctx.discardedKitty,
        seenIds,
      })
    : null;

  // Guard 2: Guaranteed losing trick against confirmed enemy -> never throw a face card if same-suit non-face is legal!
  if (trick.length >= 2 && (isConfirmedEnemy(effCurW.seat) || sameTwoSelfCheck.resurrectsEnemyWinner)) {
    const canAnyWin = filtered.some(c => {
      const w = winningEntryFast(contract, trickNo, [...trick, { seat, card: c }], false);
      return w?.seat === seat || (c.id === '♠A' && !!mightySaveBlunder?.allowCandidate && w?.seat === contract.nap);
    });
    if (!canAnyWin) {
      const ledSuit = trick[0].card.suit;
      const nonFaceFollow = filtered.filter(c => c.suit === ledSuit && !isFaceFast(c) && !isRoleCardFast(c, contract));
      if (nonFaceFollow.length > 0) {
        const safe = filtered.filter(c => !(c.suit === ledSuit && isFaceFast(c)));
        if (safe.length > 0) filtered = safe;
      } else {
        const nonFaceAny = filtered.filter(c => !isFaceFast(c) && !isRoleCardFast(c, contract));
        if (nonFaceAny.length > 0) {
          const safe = filtered.filter(c => !isFaceFast(c));
          if (safe.length > 0) filtered = safe;
        }
      }
    }
  }

  // Guard 3 (FOLLOW in 2nd/3rd/4th seat on 1st round of suit):
  // Never slam a non-♠A Ace OR promoted master (K/Q) straight into an unseen Same-2 behind us
  // when a safe non-face follow card exists (unless it's a huge 3+pt trick)!
  if (!isLast && trickNo >= 1 && trickNo <= 6) {
    let trickPts = 0;
    for (let i = 0; i < trick.length; i++) if (isFaceFast(trick[i].card)) trickPts++;
    if (trickPts <= 2) {
      const ledSuit = trick[0].card.suit;
      const hasSafeLowFollow = filtered.some(c =>
        c.suit === ledSuit && !isFaceFast(c) && !isRoleCardFast(c, contract) && c.rank !== '2',
      );
      if (hasSafeLowFollow) {
        const safe = filtered.filter(c => {
          const v = isMasterVulnerableToSameTwo(c, seat, hand, trick, trickNo, contract, voids, seenIds);
          return !(v.vulnerable && v.firstRound);
        });
        if (safe.length > 0) filtered = safe;
      }
    }
  }

  // Guard 4 (FOLLOW Ace, Role-Card, & Future-Winner retention on non-winning plays, Tricks 0..8 while >=2 cards remain):
  // Never throw away / smear a live non-♠A Ace, role card (♠A/♥Q/正J/裏J), or promoted future master (e.g., ♦K with ♦A held, or ♠K trump master)
  // when a non-master alternative exists (unless 17-20 unrevealed called card or immediate mathematical clinch on a locked win!).
  if (trickNo <= 8 && filtered.length > 1) {
    const allyWinNow = isConfirmedAlly(effCurW.seat) && !sameTwoSelfCheck.resurrectsEnemyWinner;
    const onNapSideGuard =
      seat === contract.nap ||
      (!contract.solo && ((contract.revealedCall && seat === contract.deputy) || (!!contract.call && hand.some(h => h.id === contract.call!.id))));
    const ptsG = ctx.points || [0, 0, 0, 0, 0];
    const depKnownG = !contract.solo && (contract.revealedCall || onNapSideGuard) && contract.deputy >= 0;
    const napPtsG = (ptsG[contract.nap] || 0) + (depKnownG ? (ptsG[contract.deputy] || 0) : 0);
    const allyPtsG = ptsG.reduce((s: number, p: number, i: number) => s + (i !== contract.nap && (!depKnownG || i !== contract.deputy) ? (p || 0) : 0), 0) + (ctx.allianceKittyPoints || 0);
    let trickPtsG = 0;
    for (let i = 0; i < trick.length; i++) if (isFaceFast(trick[i].card)) trickPtsG++;
    const clinchesNowWithFaceG = !avoidAllTake && (
      onNapSideGuard
        ? (napPtsG < contract.num && napPtsG + trickPtsG + 1 >= contract.num && (contract.num === 20 || allyPtsG >= 1))
        : (allyPtsG < (21 - contract.num) && allyPtsG + trickPtsG + 1 >= (21 - contract.num))
    );
    const hqSeenOrHeldG = seenIds.has('♥Q') || hand.some(c => c.id === '♥Q') || trick.some(t => t.card.id === '♥Q');
    const mightySeenOrHeldG = mightySeen || hand.some(c => c.id === '♠A');
    const effWinPowG = cardPowerFast(contract, trickNo, effCurW.card, trick, trick.length >= 4);
    const lockedAllyForClinchG = allyWinNow && (
      isLast ||
      allConfirmedEnemiesPlayed ||
      (effCurW.card.id === '♠A' && hqSeenOrHeldG) ||
      (effWinPowG >= 7000 && mightySeenOrHeldG)
    );
    const protectIds = new Set<string>();
    let hasSafeNonMasterAlt = false;
    const napStrongHoldG = isNapStrongLeadHold({
      contract,
      trick,
      trickNo,
      allyWinning: allyWinNow,
      curWinSeat: effCurW.seat,
      voids,
      seenIds,
      playedCards: ctx.playedCards,
      discardedKitty: ctx.discardedKitty,
      hand,
    });

    const curWIsLiveSameTwoG =
      trickNo > 0 &&
      effCurW.card.rank === '2' &&
      effCurW.card.suit === ledSuitForGuard &&
      trick.every(t => t.card.suit === ledSuitForGuard);
    for (const c of filtered) {
      const testTrickG = [...trick, { seat, card: c }];
      const testAllSameG = testTrickG.every(t => t.card.suit === ledSuitForGuard);
      const useStrictNoTwoG = !testAllSameG || (testTrickG.length < 5 && !curWIsLiveSameTwoG);
      const w = winningEntryFast(contract, trickNo, testTrickG, useStrictNoTwoG);
      const winsNow = w?.seat === seat || (c.id === '♠A' && !!mightySaveBlunder?.allowCandidate && w?.seat === contract.nap);
      const roleC = isRoleCardFast(c, contract);
      const isT = contract.suit !== 'NT' && c.suit === contract.suit;
      const napVoidHere = !onNapSideGuard && !isT && !!voids?.[contract.nap]?.[c.suit];
      const isLiveMasterC =
        !roleC &&
        !napVoidHere &&
        isFaceFast(c) &&
        (c.rank === 'A' || isHighestUnseenInSuitFast(c, hand, seenIds) || (isT && c.rank === 'K'));
      const isExemptHighCall =
        onNapSideGuard &&
        contract.num >= 17 &&
        !contract.revealedCall &&
        !!contract.call &&
        c.id === contract.call.id &&
        !napStrongHoldG;
      const allowedByClinch = allyWinNow && !avoidAllTake && clinchesNowWithFaceG && lockedAllyForClinchG;

      if (!winsNow && c.rank === 'A' && c.id !== '♠A' && !allowedByClinch) {
        protectIds.add(c.id);
      } else if (
        !winsNow &&
        !avoidAllTake &&
        !isExemptHighCall &&
        ((roleC && !allowedByClinch) || (isLiveMasterC && !allowedByClinch))
      ) {
        protectIds.add(c.id);
      } else if (!winsNow && !roleC && c.rank !== 'A' && c.rank !== '2') {
        if (!isFaceFast(c)) {
          hasSafeNonMasterAlt = true;
        } else if (!isLiveMasterC) {
          hasSafeNonMasterAlt = true;
        }
      }
    }

    if (protectIds.size > 0 && hasSafeNonMasterAlt) {
      const keepSafe = filtered.filter(c => !protectIds.has(c.id));
      if (keepSafe.length > 0) filtered = keepSafe;
    }
  }

  // Guard 5 (FOLLOW off-suit ♥Q Sole-Guard Protection):
  // If holding ♥Q + exactly 1 guard heart while ♠A is unseen, NEVER pitch the sole guard heart
  // on a non-winning off-suit discard when another safe non-face, non-role, non-Ace discard exists!
  if (isVoidForGuard && !mightySeen && filtered.length > 1 && hand.some(c => c.id === '♥Q')) {
    const heartCardsInHand = hand.filter(c => c.suit === '♥');
    if (heartCardsInHand.length === 2) {
      const guardHeart = heartCardsInHand.find(c => c.id !== '♥Q');
      if (guardHeart && filtered.some(c => c.id === guardHeart.id)) {
        const hasOtherSafePitch = filtered.some(c =>
          c.id !== guardHeart.id &&
          c.id !== '♥Q' &&
          !isFaceFast(c) &&
          !isRoleCardFast(c, contract) &&
          (contract.suit === 'NT' || c.suit !== contract.suit),
        );
        if (hasOtherSafePitch) {
          const protectGuard = filtered.filter(c => c.id !== guardHeart.id);
          if (protectGuard.length > 0) filtered = protectGuard;
        }
      }
    }
  }

  // Guard 5b (FOLLOW off-suit Alliance Guard-Suit Floor Protection):
  // When an Alliance player must discard off-suit on a confirmed enemy-winning trick, never strip a spot card
  // from a designated stopper suit (`guardSuit`) at or below `minKeepCount` (e.g. keeping ♣4 alongside ♣K)
  // while another genuinely dead non-face, non-role, non-trump card exists!
  if (
    !onNapSide &&
    !avoidAllTake &&
    !tryTrapAllTake &&
    isVoidForGuard &&
    filtered.length > 1 &&
    (isConfirmedEnemy(effCurW.seat) || sameTwoSelfCheck.resurrectsEnemyWinner)
  ) {
    const guardPlanBlunder = analyzeAllianceEndgameGuardPlan({
      seat,
      hand,
      contract,
      trickNo,
      voids,
      seenIds,
      trick,
    });
    if (guardPlanBlunder.hasAnyGuardSuit) {
      const heartSoleGuardId =
        !mightySeen && hand.some(c => c.id === '♥Q') && hand.filter(c => c.suit === '♥').length === 2
          ? hand.find(c => c.suit === '♥' && c.id !== '♥Q')?.id
          : undefined;
      const isAtGuardFloor = (c: Card): boolean => {
        if (isFaceFast(c) || isRoleCardFast(c, contract)) return false;
        const info = guardPlanBlunder.bySuit[c.suit];
        return info.isGuardSuit && info.length <= info.minKeepCount;
      };
      const hasAtGuardFloor = filtered.some(isAtGuardFloor);
      const hasDeadNonGuardAlt = filtered.some(c =>
        !isAtGuardFloor(c) &&
        !isFaceFast(c) &&
        !isRoleCardFast(c, contract) &&
        c.rank !== '2' &&
        c.id !== heartSoleGuardId &&
        (contract.suit === 'NT' || c.suit !== contract.suit) &&
        guardPlanBlunder.getShedPenalty(c, { isOffSuitDiscard: true, trickLedSuit: ledSuitForGuard }) === 0,
      );
      if (hasAtGuardFloor && hasDeadNonGuardAlt) {
        const protectGuardSpots = filtered.filter(c => !isAtGuardFloor(c));
        if (protectGuardSpots.length > 0) filtered = protectGuardSpots;
      }
    }
  }

  // Guard 6 (FOLLOW Instant / Near-Critical Defeat Stop on Napoleon Side):
  // If enemy is winning and losing this trick (including trailing seats dropping faces) defeats Napoleon,
  // never duck when a safe winning card exists; Deputy with enemies behind narrows to solid role/master winners!
  if (onNapSide && !avoidAllTake && filtered.length > 1) {
    const allyWinCritical = isConfirmedAlly(effCurW.seat) && !sameTwoSelfCheck.resurrectsEnemyWinner;
    if (!allyWinCritical) {
      const trickHasShadowCrit = trick.some(t => t.card.id === '♥Q');
      const winningCrit = filtered.filter(c => {
        if (trickHasShadowCrit && c.id === '♠A' && !mightySaveBlunder?.allowCandidate && filtered.length > 1) return false;
        const w = winningEntryFast(contract, trickNo, [...trick, { seat, card: c }], trick.length < 4);
        return w?.seat === seat || (c.id === '♠A' && !!mightySaveBlunder?.allowCandidate && w?.seat === contract.nap);
      });
      if (winningCrit.length > 0) {
        const nonWinCrit = filtered.filter(c => !winningCrit.some(w => w.id === c.id));
        const nonWinIsFaceCrit =
          nonWinCrit.length === 0 ||
          nonWinCrit.every(c => isFaceFast(c) || isRoleCardFast(c, contract));
        let trickPtsCrit = 0;
        for (let i = 0; i < trick.length; i++) if (isFaceFast(trick[i].card)) trickPtsCrit++;
        const nearCrit = computeNearCriticalTrailingFaces({
          contract,
          seat,
          points: ctx.points,
          allianceKittyPoints: ctx.allianceKittyPoints,
          trickPts: trickPtsCrit,
          seatsBehindCount: Math.max(0, 4 - trick.length),
          nonWinMustDonateFace: nonWinIsFaceCrit,
          trickNo,
        });
        if (nearCrit.mustWinCritical) {
          filtered = winningCrit;
          const enemiesBehindCritList: number[] = [];
          for (let k = trick.length + 1; k < 5; k++) {
            const bs = (trick[0].seat + k) % 5;
            if (!isConfirmedAlly(bs)) enemiesBehindCritList.push(bs);
          }
          if (enemiesBehindCritList.length > 0 && filtered.length > 1) {
            const isNT = contract.suit === 'NT';
            const trump = contract.suit;
            const sameColor = isNT ? '' : sameColorSuitOf(trump);
            const ledSuitCrit = trick[0].card.suit;
            const trickHasMightyCrit = trick.some(t => t.card.id === '♠A');
            const trickAllSameLedCrit = trick.every(t => t.card.suit === ledSuitCrit);
            const trumpJAccounted = !isNT && (hand.some(h => isTrumpJFast(h, contract)) || seenIds.has(`${trump}J`));
            const sameColorJAccounted = !isNT && !!sameColor && (hand.some(h => isSameColorJFast(h, contract)) || seenIds.has(`${sameColor}J`));
            const allTrumpsAccountedCrit = isNT || (sameColorJAccounted && (
              countUnseenTrumpsFast(trump, hand, seenIds) === 0 ||
              enemiesBehindCritList.every(s => !!voids[s]?.[trump])
            ));
            const hqSafeCrit = !trickHasShadowCrit && (
              trick.length === 4 ||
              seenIds.has('♥Q') ||
              hand.some(h => h.id === '♥Q') ||
              enemiesBehindCritList.every(s => !!voids[s]?.['♥'])
            );
            const sameTwoSafeCrit = (c: Card): boolean => {
              if (trickNo === 0 || !trickAllSameLedCrit || c.suit !== ledSuitCrit || c.rank === '2') return true;
              if (hand.some(h => h.id === `${c.suit}2`) || seenIds.has(`${c.suit}2`)) return true;
              return enemiesBehindCritList.every(s => !!voids[s]?.[c.suit]);
            };
            const evalCandPowCrit = (c: Card): number =>
              cardPowerFast(contract, trickNo, c, [...trick, { seat, card: c }], trick.length < 4);
            const guaranteedCrit = filtered.filter(c => {
              if (trickHasMightyCrit && c.id === '♥Q') return !trickHasShadowCrit;
              if (c.id === '♠A') return !!mightySaveBlunder?.allowCandidate || (!trickHasShadowCrit && hqSafeCrit);
              if (!isNT && c.rank === 'J' && c.suit === trump) return true;
              if (!isNT && c.rank === 'J' && c.suit === sameColor) return trumpJAccounted;
              if (!isNT && c.suit === trump) {
                return trumpJAccounted && sameColorJAccounted && isHighestUnseenInSuitFast(c, hand, seenIds) && sameTwoSafeCrit(c);
              }
              if (c.suit === ledSuitCrit && c.rank !== '2' && c.id !== '♥Q') {
                return (isNT || allTrumpsAccountedCrit) && isHighestUnseenInSuitFast(c, hand, seenIds) && sameTwoSafeCrit(c);
              }
              return false;
            });
            if (guaranteedCrit.length > 0) {
              let minGuarPow = Infinity;
              for (const c of guaranteedCrit) {
                const p = evalCandPowCrit(c);
                if (p < minGuarPow) minGuarPow = p;
              }
              filtered = guaranteedCrit.filter(c => evalCandPowCrit(c) === minGuarPow);
            } else {
              const allBelowTrump = winningCrit.every(wc => evalCandPowCrit(wc) < 5000);
              const fallbackSolidCrit = filtered.filter(c =>
                (!isNT && c.rank === 'J' && c.suit === sameColor) ||
                (c.id === '♠A' && (allBelowTrump || !!mightySaveBlunder?.allowCandidate)),
              );
              if (fallbackSolidCrit.length > 0) {
                let minFbPow = Infinity;
                for (const c of fallbackSolidCrit) {
                  const p = evalCandPowCrit(c);
                  if (p < minFbPow) minFbPow = p;
                }
                filtered = fallbackSolidCrit.filter(c => evalCandPowCrit(c) === minFbPow);
              }
            }
          }
        }
      }
    }
  }

  filtered = applyStrictFollowGuards({
    ...ctx,
    hand,
    trick,
    trickNo,
    contract,
    seat,
    points,
    allianceKittyPoints,
    voids,
    seenIds,
  }, filtered);
  return filtered.length > 0 ? filtered : candidates;
}

export interface CheapestGuaranteedGuardResult {
  candidates: Card[];
  triggered: boolean;
  removedIds: string[];
  cheapestGuaranteedIds: string[];
}

/**
 * Additional countermeasure for Candidate Preservation ("A最大被覆形"):
 * On Napoleon-side critical follow tricks where >= 2 strictly-ordered guaranteed winners
 * remain in restored candidates (and the cheapest guaranteed winner is neither ♠A nor
 * an unrevealed called card), strip only the more expensive guaranteed winners so
 * Double-Dummy / PIMC never wastes a higher role card or higher honor when a cheaper
 * guaranteed winner already locks the trick!
 */
export function applyCheapestGuaranteedFollowGuard(
  ctx: any,
  candidates: Card[],
): CheapestGuaranteedGuardResult {
  const noop: CheapestGuaranteedGuardResult = {
    candidates,
    triggered: false,
    removedIds: [],
    cheapestGuaranteedIds: [],
  };
  if (!resolveBooleanSwitch(ctx, '__CHEAPEST_GUARANTEED_GUARD', true)) return noop;
  if (!candidates || candidates.length <= 1) return noop;
  const contract: Contract | null | undefined = ctx?.contract;
  const trick: TrickEntry[] = ctx?.trick || [];
  if (!contract || trick.length === 0) return noop;

  const seat: number = ctx.seat ?? 0;
  const hand: Card[] = ctx.hand || candidates;
  const trickNo: number = ctx.trickNo ?? 0;
  const points: number[] = ctx.points || [0, 0, 0, 0, 0];
  const allianceKittyPoints: number = ctx.allianceKittyPoints || 0;
  const voids: Array<Record<string, boolean>> = ctx.voids || [{}, {}, {}, {}, {}];

  const isNap = seat === contract.nap;
  const isDeputy = !contract.solo && (
    (contract.revealedCall && seat === contract.deputy) ||
    (!!contract.call && hand.some(c => c.id === contract.call!.id))
  );
  const onNapSide = isNap || isDeputy;
  if (!onNapSide) return noop;

  const deputyKnown = !contract.solo && (contract.revealedCall || isDeputy) && contract.deputy >= 0;
  const napPts = (points[contract.nap] || 0) + (deputyKnown ? (points[contract.deputy] || 0) : 0);
  const allyPts = points.reduce((s, p, i) => s + (i !== contract.nap && (!deputyKnown || i !== contract.deputy) ? (p || 0) : 0), 0) + allianceKittyPoints;

  const avoidAllTake = contract.num < 20 && allyPts === 0 && napPts >= contract.num;
  const tryTrapAllTake = !onNapSide && contract.num < 20 && allyPts === 0 && napPts >= contract.num - 2 && trickNo >= 5;
  if (avoidAllTake || tryTrapAllTake) return noop;

  const seenIds = new Set<string>();
  for (const c of (ctx.playedCards || []) as Card[]) if (c?.id) seenIds.add(c.id);
  for (const c of visibleDiscardedKitty(ctx)) if (c?.id) seenIds.add(c.id);
  for (const t of trick) if (t?.card?.id) seenIds.add(t.card.id);
  const mightySeen = seenIds.has('♠A') || hand.some(c => c.id === '♠A');

  const ledSuit = trick[0].card.suit;
  const hasLed = candidates.some(c => c.suit === ledSuit);
  const curW = winningEntryFast(contract, trickNo, trick, !hasLed);
  if (!curW) return noop;

  const isConfirmedAlly = (other: number): boolean => {
    if (other === seat) return true;
    if (other === contract.nap) return true;
    return !contract.solo && (contract.revealedCall || isDeputy) && other === contract.deputy;
  };

  const isLast = trick.length === 4;
  const isVoid = candidates.every(c => c.suit !== ledSuit);
  let trickHasLedTwo = false;
  if (trickNo > 0 && isVoid) {
    for (let i = 0; i < trick.length; i++) {
      if (trick[i].card.suit === ledSuit && trick[i].card.rank === '2') {
        trickHasLedTwo = true;
        break;
      }
    }
  }
  const sameTwoSelfCheck = trickHasLedTwo
    ? analyzeSameTwoVoidInteraction({
        seat,
        pool: candidates,
        trick,
        trickNo,
        contract,
        isTeammateSeat: isConfirmedAlly,
        isLast,
        allEnemiesPlayed: false,
        avoidAllTake,
        tryTrapAllTake: false,
        mightyOut: mightySeen,
        followSuitCounts: { '♣': 0, '♦': 0, '♥': 0, '♠': 0 },
        myTrumpCount: 0,
      })
    : {
        enemySameTwoActive: false,
        recommendedEnemyBreakCard: null,
        allySameTwoSelfDestruct: false,
        postBreakWinnerSeat: -1,
        resurrectsEnemyWinner: false,
      };
  const effCurW = (sameTwoSelfCheck.allySameTwoSelfDestruct && sameTwoSelfCheck.postBreakWinnerSeat >= 0)
    ? (trick.find(t => t.seat === sameTwoSelfCheck.postBreakWinnerSeat) || curW)
    : curW;

  const allyWinCritical = isConfirmedAlly(effCurW.seat) && !sameTwoSelfCheck.resurrectsEnemyWinner;
  if (allyWinCritical) return noop;

  const trickHasShadowCrit = trick.some(t => t.card.id === '♥Q');
  const mightySaveGuard = (isDeputy && trickHasShadowCrit && candidates.some(c => c.id === '♠A'))
    ? evaluateDeputyMightyOnNapShadow({
        seat,
        hand,
        legal: candidates,
        trick,
        trickNo,
        contract,
        points: ctx.points,
        allianceKittyPoints: ctx.allianceKittyPoints,
        voids,
        playedCards: ctx.playedCards,
        discardedKitty: ctx.discardedKitty,
        seenIds,
      })
    : null;

  const winningCrit = candidates.filter(c => {
    if (trickHasShadowCrit && c.id === '♠A' && !mightySaveGuard?.allowCandidate && candidates.length > 1) return false;
    const w = winningEntryFast(contract, trickNo, [...trick, { seat, card: c }], trick.length < 4);
    return w?.seat === seat || (c.id === '♠A' && !!mightySaveGuard?.allowCandidate && w?.seat === contract.nap);
  });
  if (winningCrit.length === 0) return noop;

  const nonWinCrit = candidates.filter(c => !winningCrit.some(w => w.id === c.id));
  const nonWinIsFaceCrit =
    nonWinCrit.length === 0 ||
    nonWinCrit.every(c => isFaceFast(c) || isRoleCardFast(c, contract));
  let trickPtsCrit = 0;
  for (let i = 0; i < trick.length; i++) if (isFaceFast(trick[i].card)) trickPtsCrit++;
  const nearCrit = computeNearCriticalTrailingFaces({
    contract,
    seat,
    points: ctx.points,
    allianceKittyPoints: ctx.allianceKittyPoints,
    trickPts: trickPtsCrit,
    seatsBehindCount: Math.max(0, 4 - trick.length),
    nonWinMustDonateFace: nonWinIsFaceCrit,
    trickNo,
  });
  if (!nearCrit.mustWinCritical) return noop;

  const enemiesBehindCritList: number[] = [];
  for (let k = trick.length + 1; k < 5; k++) {
    const bs = (trick[0].seat + k) % 5;
    if (!isConfirmedAlly(bs)) enemiesBehindCritList.push(bs);
  }
  if (enemiesBehindCritList.length === 0) return noop;

  const isNT = contract.suit === 'NT';
  const trump = contract.suit;
  const sameColor = isNT ? '' : sameColorSuitOf(trump);
  const trickHasMightyCrit = trick.some(t => t.card.id === '♠A');
  const trickAllSameLedCrit = trick.every(t => t.card.suit === ledSuit);
  const trumpJAccounted = !isNT && (hand.some(h => isTrumpJFast(h, contract)) || seenIds.has(`${trump}J`));
  const sameColorJAccounted = !isNT && !!sameColor && (hand.some(h => isSameColorJFast(h, contract)) || seenIds.has(`${sameColor}J`));
  const allTrumpsAccountedCrit = isNT || (sameColorJAccounted && (
    countUnseenTrumpsFast(trump, hand, seenIds) === 0 ||
    enemiesBehindCritList.every(s => !!voids[s]?.[trump])
  ));
  const hqSafeCrit = !trickHasShadowCrit && (
    trick.length === 4 ||
    seenIds.has('♥Q') ||
    hand.some(h => h.id === '♥Q') ||
    enemiesBehindCritList.every(s => !!voids[s]?.['♥'])
  );
  const sameTwoSafeCrit = (c: Card): boolean => {
    if (trickNo === 0 || !trickAllSameLedCrit || c.suit !== ledSuit || c.rank === '2') return true;
    if (hand.some(h => h.id === `${c.suit}2`) || seenIds.has(`${c.suit}2`)) return true;
    return enemiesBehindCritList.every(s => !!voids[s]?.[c.suit]);
  };
  const evalCandPowCrit = (c: Card): number =>
    cardPowerFast(contract, trickNo, c, [...trick, { seat, card: c }], trick.length < 4);

  const winningSet = new Set(winningCrit.map(c => c.id));
  const guaranteedCrit = candidates.filter(c => {
    if (!winningSet.has(c.id)) return false;
    if (trickHasMightyCrit && c.id === '♥Q') return !trickHasShadowCrit;
    if (c.id === '♠A') return !!mightySaveGuard?.allowCandidate || (!trickHasShadowCrit && hqSafeCrit);
    if (!isNT && c.rank === 'J' && c.suit === trump) return true;
    if (!isNT && c.rank === 'J' && c.suit === sameColor) return trumpJAccounted;
    if (!isNT && c.suit === trump) {
      return trumpJAccounted && sameColorJAccounted && isHighestUnseenInSuitFast(c, hand, seenIds) && sameTwoSafeCrit(c);
    }
    if (c.suit === ledSuit && c.rank !== '2' && c.id !== '♥Q') {
      return (isNT || allTrumpsAccountedCrit) && isHighestUnseenInSuitFast(c, hand, seenIds) && sameTwoSafeCrit(c);
    }
    return false;
  });

  if (guaranteedCrit.length === 0) return noop;

  let minGuarPow = Infinity;
  const powMap = new Map<string, number>();
  for (const c of winningCrit) {
    powMap.set(c.id, evalCandPowCrit(c));
  }
  for (const c of guaranteedCrit) {
    const p = powMap.get(c.id)!;
    if (p < minGuarPow) minGuarPow = p;
  }

  const cheapestGuaranteed = guaranteedCrit.filter(c => powMap.get(c.id) === minGuarPow);
  if (
    cheapestGuaranteed.some(c => c.id === '♠A') ||
    (!contract.solo && !contract.revealedCall && !!contract.call && cheapestGuaranteed.some(c => c.id === contract.call!.id))
  ) {
    return noop;
  }

  const guarIds = new Set(guaranteedCrit.map(c => c.id));
  const removableUpperIds = new Set<string>();
  for (const w of winningCrit) {
    const p = powMap.get(w.id)!;
    if (p > minGuarPow && (guarIds.has(w.id) || w.id === '♠A')) {
      removableUpperIds.add(w.id);
    }
  }
  if (removableUpperIds.size === 0) return noop;

  const nextCandidates = candidates.filter(c => !removableUpperIds.has(c.id));
  const removedIds = candidates.filter(c => removableUpperIds.has(c.id)).map(c => c.id);
  if (removedIds.length === 0 || nextCandidates.length === 0) return noop;

  return {
    candidates: nextCandidates,
    triggered: true,
    removedIds,
    cheapestGuaranteedIds: cheapestGuaranteed.map(c => c.id),
  };
}

const FR_SUIT_CNT = new Int8Array(4);
const FR_HAND_MASK = new Int32Array(4);
const FR_SUIT_STR = new Int16Array(4);

/**
 * Ultra-fast zero-allocation Grandmaster policy for CRN/MCTS rollouts (`fastRollout = true`).
 * Preserves all core Keiteki Napoleon tactics (♥Q×♠A, Same-2 protection/hunting/void-break,
 * Color Napoleon Phase-1/Phase-2, Color Deputy trump-return/Nap-void, Color Alliance anti-trump/void-bleed,
 * NT Mighty concede-losers -> reclaim-runout, ally smear/never-overtake, 20pt all-take escape/trap)
 * with zero closures, zero array/Set allocations, and full V8 TurboFan JIT inlining!
 */
function fastRolloutChooseCard(
  seat: number,
  hand: Card[],
  legal: Card[],
  trick: TrickEntry[],
  trickNo: number,
  contract: Contract,
  points: number[],
  allianceKittyPoints: number,
  voids: Array<Record<string, boolean>>,
  seenIds?: Set<string>,
  deputyProbs?: number[],
  napSuitScores?: Partial<Record<Suit, number>>,
  extraCtx?: ExtraPlayContext,
): Card {
  let legalLen = legal.length;
  if (legalLen === 1) return legal[0];
  const handLen = hand.length;

  const napSeat = contract.nap;
  const depSeat = contract.deputy;
  const isSolo = !!contract.solo;
  const revealed = !!contract.revealedCall;
  const callId = contract.call ? contract.call.id : '';
  const isNap = seat === napSeat;
  let isDeputy = !isSolo && depSeat >= 0 && seat === depSeat;
  if (!isDeputy && !isSolo && callId) {
    for (let i = 0; i < handLen; i++) {
      if (hand[i].id === callId) { isDeputy = true; break; }
    }
  }
  const onNapSide = isNap || isDeputy;
  const trump = contract.suit;
  const isNT = trump === 'NT';
  const trumpIdx = isNT ? -1 : (SUIT_IDX[trump] ?? -1);
  const sameColor = isNT ? '' : sameColorSuitOf(trump);
  const sameColorIdx = isNT ? -1 : (SUIT_IDX[sameColor] ?? -1);
  const trumpJId = !isNT ? SUIT_RANK_IDS[trump as Suit][9] : '';
  const sameColorJId = !isNT && sameColor ? SUIT_RANK_IDS[sameColor as Suit][9] : '';

  // Single pass over hand: suit counts, rank bitmasks, key honor flags
  FR_SUIT_CNT[0] = 0; FR_SUIT_CNT[1] = 0; FR_SUIT_CNT[2] = 0; FR_SUIT_CNT[3] = 0;
  FR_HAND_MASK[0] = 0; FR_HAND_MASK[1] = 0; FR_HAND_MASK[2] = 0; FR_HAND_MASK[3] = 0;
  let hasMighty = false;
  let hasShadow = false;
  let hasTrumpJ = false;
  let hasSameColorJ = false;
  let hasTrumpA = false;
  for (let i = 0; i < handLen; i++) {
    const h = hand[i];
    const si = SUIT_IDX[h.suit] ?? 0;
    const ri = RANK_IDX[h.rank] ?? 0;
    FR_SUIT_CNT[si]++;
    FR_HAND_MASK[si] |= (1 << ri);
    if (h.id === '♠A') hasMighty = true;
    else if (h.id === '♥Q') hasShadow = true;
    else if (!isNT && h.rank === 'J') {
      if (si === trumpIdx) hasTrumpJ = true;
      else if (si === sameColorIdx) hasSameColorJ = true;
    } else if (!isNT && si === trumpIdx && ri === 12) {
      hasTrumpA = true;
    }
  }

  const shadowOut = hasShadow || !!seenIds?.has('♥Q');
  const mightyOut = hasMighty || !!seenIds?.has('♠A');

  const effDepSeatFast = !isSolo && (revealed || isDeputy) ? (depSeat >= 0 ? depSeat : (isDeputy ? seat : -1)) : -1;
  const napPts = (points[napSeat] || 0) + (effDepSeatFast >= 0 ? (points[effDepSeatFast] || 0) : 0);
  let allyPts = allianceKittyPoints;
  for (let i = 0; i < 5; i++) {
    if (i === napSeat) continue;
    if (effDepSeatFast >= 0 && i === effDepSeatFast) continue;
    allyPts += points[i] || 0;
  }
  const napNeed = contract.num > napPts ? contract.num - napPts : 0;
  const allyNeed = (21 - contract.num) > allyPts ? (21 - contract.num) - allyPts : 0;
  const avoidAllTake = onNapSide && contract.num < 20 && allyPts === 0 && napPts >= contract.num;
  const remFaceSlackFast = 20 - contract.num - allyPts;
  const isZeroSlackSweepFast = onNapSide && (contract.num >= 20 || (contract.num >= 18 && remFaceSlackFast <= 0));
  const disableNTConcedeFast = onNapSide && contract.num >= 18 && !avoidAllTake;
  const tryTrapAllTake = !onNapSide && contract.num < 20 && allyPts === 0 && trickNo >= 5 && napPts >= contract.num - 2;
  const guardPlanFastR = (!onNapSide && (trickNo >= 2 || handLen <= 8))
    ? analyzeAllianceEndgameGuardPlan({ seat, hand, contract, trickNo, voids, seenIds, trick })
    : null;

  const isAllySeat = (other: number): boolean => {
    if (other === seat) return true;
    if (onNapSide) return other === napSeat || (!isSolo && (revealed || isDeputy) && other === depSeat);
    if (other === napSeat) return false;
    if (!isSolo && revealed && other === depSeat) return false;
    if (!isSolo && !revealed && deputyProbs && deputyProbs[other] >= 0.48) return false;
    return revealed || (!!deputyProbs && deputyProbs[other] < 0.22);
  };

  // Helper: check if (suit, rIdx) is highest unseen in suit using FR_HAND_MASK (hand + seenIds)
  const isMasterBit = (suit: Suit, si: number, ri: number): boolean => {
    if (ri === 12) return true;
    const mask = FR_HAND_MASK[si];
    const ids = SUIT_RANK_IDS[suit];
    for (let r = ri + 1; r < 13; r++) {
      if ((mask & (1 << r)) !== 0) continue;
      if (!seenIds || !seenIds.has(ids[r])) return false;
    }
    return true;
  };

  // ---- LEAD PLAY ----
  if (trick.length === 0) {
    if (
      (!isNT && isNap && trickNo <= 5) ||
      (isNT && !isSolo && isDeputy && hasMighty)
    ) {
      const guardCtx = extraCtx
        ? { ...extraCtx, seat, hand, legal, trick, trickNo, contract, points, allianceKittyPoints, voids, seenIds }
        : { seat, hand, trick, trickNo, contract, points, allianceKittyPoints, voids, seenIds };
      legal = applyStrictLeadGuards(guardCtx, legal);
      legalLen = legal.length;
      if (legalLen === 1) return legal[0];
    }
    if (avoidAllTake) {
      return chooseAllTakeMiddleCard(legal, contract, trickNo) || legal[0];
    }
    if (tryTrapAllTake) {
      let trap: Card | null = null;
      let trapR = 99;
      for (let i = 0; i < legalLen; i++) {
        const c = legal[i];
        if (IS_FACE_RANK[c.rank] && !isRoleCardFast(c, contract) && c.rank !== 'A' && (isNT || c.suit !== trump)) {
          const ri = RANK_IDX[c.rank] ?? 0;
          if (ri < trapR) { trapR = ri; trap = c; }
        }
      }
      if (trap) return trap;
    }

    const myTrumpCount = isNT ? 0 : FR_SUIT_CNT[trumpIdx];
    let unseenTrumps = 0;
    if (!isNT) {
      const tIds = SUIT_RANK_IDS[trump as Suit];
      const tMask = FR_HAND_MASK[trumpIdx];
      for (let r = 0; r < 13; r++) {
        if ((tMask & (1 << r)) !== 0) continue;
        if (seenIds && seenIds.has(tIds[r])) continue;
        unseenTrumps++;
      }
    }

    // Count planned losers for NT Mighty (top-down per suit: every card before first unseen higher gap is a master)
    let ntLosers = 0;
    if (isNT && hasMighty) {
      for (let sIdx = 0; sIdx < 4; sIdx++) {
        const s = SUITS[sIdx];
        const hMask = FR_HAND_MASK[sIdx];
        if (hMask === 0) continue;
        const ids = SUIT_RANK_IDS[s];
        let seenUnheldGap = false;
        for (let r = 12; r >= 0; r--) {
          const inHand = (hMask & (1 << r)) !== 0;
          if (inHand) {
            if (s === '♠' && r === 12) continue;
            if (seenUnheldGap) ntLosers++;
          } else if (!seenIds || !seenIds.has(ids[r])) {
            seenUnheldGap = true;
          }
        }
      }
    }

    const napTrumpVoid = !isNT && !!voids[napSeat]?.[trump];
    const hasSideVoid = !isNT && (
      (trumpIdx !== 0 && FR_SUIT_CNT[0] === 0) ||
      (trumpIdx !== 1 && FR_SUIT_CNT[1] === 0) ||
      (trumpIdx !== 2 && FR_SUIT_CNT[2] === 0) ||
      (trumpIdx !== 3 && FR_SUIT_CNT[3] === 0)
    );
    let hasSafeTrumpMasterFast = false;
    if (
      isNap &&
      !isNT &&
      seenIds &&
      trickNo <= 6 &&
      !hasTrumpJ &&
      !hasTrumpA &&
      myTrumpCount >= 2 &&
      myTrumpCount <= 3 &&
      (FR_HAND_MASK[trumpIdx] & ((1 << 11) | (1 << 10) | (1 << 8))) !== 0 &&
      seenIds.has(trumpJId) &&
      (hasSameColorJ || seenIds.has(sameColorJId))
    ) {
      for (let i = 0; i < handLen; i++) {
        const h = hand[i];
        if (h.suit === trump && h.rank !== '2' && !isRoleCardFast(h, contract) && isMasterBit(h.suit, trumpIdx, RANK_IDX[h.rank] ?? 0)) {
          hasSafeTrumpMasterFast = true;
          break;
        }
      }
    }
    const napPreserveXruff = isNap && !isNT && hasSideVoid && myTrumpCount <= 3 && !hasTrumpJ && unseenTrumps >= 3;
    const napHuntPhase = isNap && !isNT && trickNo <= 6 && !napPreserveXruff && (
      unseenTrumps >= 2 && (myTrumpCount >= 4 || (myTrumpCount >= 2 && (hasTrumpJ || hasSameColorJ || hasTrumpA || hasSafeTrumpMasterFast)))
    );
    const napCleanupPhaseFast = isNap && !isNT && unseenTrumps === 1 && !napHuntPhase && trickNo <= 6 && !napPreserveXruff && (FR_HAND_MASK[trumpIdx] & ~1) !== 0 && (
      myTrumpCount >= 2 && (hasTrumpJ || hasSameColorJ || hasTrumpA || hasSafeTrumpMasterFast || myTrumpCount >= 3)
    );

    let hasSafeDepTrump = false;
    if (!isNT && isDeputy && !isNap && !napTrumpVoid && unseenTrumps >= 1) {
      for (let i = 0; i < legalLen; i++) {
        const h = legal[i];
        if (h.suit === trump && h.rank !== '2' && h.id !== '♠A') { hasSafeDepTrump = true; break; }
      }
    }
    FR_SUIT_STR[0] = 0; FR_SUIT_STR[1] = 0; FR_SUIT_STR[2] = 0; FR_SUIT_STR[3] = 0;
    let napHasSafeNonTwoTrumpFast = false;
    let napHasStrongSideLeadFast = false;
    let napAllowFallbackTrumpPullFast = false;
    if (isNap) {
      for (let sIdx = 0; sIdx < 4; sIdx++) {
        const m = FR_HAND_MASK[sIdx];
        const hasA = (m & (1 << 12)) !== 0 && sIdx !== 3;
        const hasK = (m & (1 << 11)) !== 0;
        const hasQ = (m & (1 << 10)) !== 0;
        const hasJ = (m & (1 << 9)) !== 0;
        const hasTen = (m & (1 << 8)) !== 0;
        FR_SUIT_STR[sIdx] =
          (hasK && hasQ ? 20 : 0) +
          (hasQ && hasJ ? 12 : 0) +
          (hasQ && hasJ && hasTen ? 18 : 0) +
          (hasK && hasJ && hasTen ? 16 : 0) +
          (hasA && hasK ? 16 : 0) +
          (FR_SUIT_CNT[sIdx] >= 4 && (hasK || hasQ) ? 6 : 0);
      }
      if (!isNT) {
        const hasTrumpKFast = (FR_HAND_MASK[trumpIdx] & (1 << 11)) !== 0;
        const hasTrumpQFastPre = (FR_HAND_MASK[trumpIdx] & (1 << 10)) !== 0;
        napAllowFallbackTrumpPullFast = !napHuntPhase && !napCleanupPhaseFast && !napPreserveXruff && unseenTrumps >= 1 && (
          (hasTrumpKFast && hasTrumpQFastPre) || (unseenTrumps <= 2 && myTrumpCount >= 2)
        );
        for (let i = 0; i < legalLen; i++) {
          const h = legal[i];
          const hsi = SUIT_IDX[h.suit] ?? 0;
          const hri = RANK_IDX[h.rank] ?? 0;
          if (napAllowFallbackTrumpPullFast && hsi === trumpIdx && hri > 0 && h.id !== '♠A') {
            napHasSafeNonTwoTrumpFast = true;
          } else if (hsi !== trumpIdx && h.id !== '♠A' && !isRoleCardFast(h, contract)) {
            let enemyVoidH = false;
            for (let p = 0; p < 5; p++) if (p !== seat && (isSolo || p !== depSeat) && voids[p]?.[h.suit]) { enemyVoidH = true; break; }
            if (!enemyVoidH && ((FR_SUIT_STR[hsi] >= 16 && !napHuntPhase) || (hri >= 8 && isMasterBit(h.suit, hsi, hri)))) {
              napHasStrongSideLeadFast = true;
            }
          }
        }
      }
    }
    let nonMasterPressureFacesFast = 0;
    if (!onNapSide && trickNo >= 1 && trickNo <= 5) {
      for (let i = 0; i < legalLen; i++) {
        const c = legal[i];
        if ((isNT || c.suit !== trump) && (c.rank === '10' || c.rank === 'J' || c.rank === 'Q') && c.id !== '♥Q' && !isRoleCardFast(c, contract) && !voids[napSeat]?.[c.suit]) {
          nonMasterPressureFacesFast++;
        }
      }
    }
    const getFastNapScore = (s: Suit, siLocal: number): number => {
      if (napSuitScores && napSuitScores[s] !== undefined) return napSuitScores[s]!;
      if (voids[napSeat]?.[s]) return -120;
      if (!isNT) return 0;
      const aceUnseen = (FR_HAND_MASK[siLocal] & (1 << 12)) === 0 && !seenIds?.has(SUIT_RANK_IDS[s][12]);
      return aceUnseen ? 16 : 0;
    };

    let best = legal[0];
    let bestScore = -1e9;

    for (let i = 0; i < legalLen; i++) {
      const c = legal[i];
      let sc = 0;
      const si = SUIT_IDX[c.suit] ?? 0;
      const ri = RANK_IDX[c.rank] ?? 0;
      const face = !!IS_FACE_RANK[c.rank];
      const isT = !isNT && si === trumpIdx;
      const role = isRoleCardFast(c, contract);
      const blockedBySameJ = !isNT && unseenTrumps >= 1 && si === sameColorIdx && ri !== 9 && !hasSameColorJ && (!seenIds || !seenIds.has(sameColorJId));
      const blockedByTrumpJ = !isNT && si === trumpIdx && ri !== 9 && (
        (!hasTrumpJ && (!seenIds || !seenIds.has(trumpJId))) ||
        (!hasSameColorJ && (!seenIds || !seenIds.has(sameColorJId)))
      );
      const isMaster = !role && !blockedBySameJ && !blockedByTrumpJ && (ri >= 8 || handLen <= 4) && isMasterBit(c.suit, si, ri);

      // Same-2 Ace protection
      let aceVuln = false;
      if (trickNo >= 1 && ri === 12 && c.id !== '♠A') {
        const twoId = SUIT_RANK_IDS[c.suit][0];
        if ((FR_HAND_MASK[si] & 1) === 0 && !seenIds?.has(twoId)) {
          let anyV = false;
          for (let s = 0; s < 5; s++) if (s !== seat && voids[s]?.[c.suit]) { anyV = true; break; }
          if (!anyV) {
            let uns = 0;
            const ids = SUIT_RANK_IDS[c.suit];
            const m = FR_HAND_MASK[si];
            for (let r = 0; r < 13; r++) if ((m & (1 << r)) === 0 && (!seenIds || !seenIds.has(ids[r]))) uns++;
            if (uns >= 4) aceVuln = true;
          }
        }
      }

      if (trickNo === 0 && !isT && !role && ri === 12 && c.id !== '♠A') {
        const holdsTwo = (FR_HAND_MASK[si] & 1) !== 0;
        if (!holdsTwo) sc += isNap ? (napHuntPhase && myTrumpCount >= 4 && unseenTrumps >= 3 ? 14 : 36) : 28;
        else sc -= 36;
      } else if (aceVuln) {
        sc -= (isNT && hasMighty && (ntLosers === 0 || disableNTConcedeFast)) ? 10 : 94;
      }

      if (c.id === '♥Q' && !mightyOut) sc -= 155;
      if (hasMighty && !shadowOut && !(isNT && ntLosers > 0 && !disableNTConcedeFast) && si === 2 && !isT && c.id !== '♥Q' && (!face && ri > 0 || (isMaster && !aceVuln))) {
        sc += trickNo <= 5 ? 18 : 10;
      }

      if (trickNo === 0 && ri === 0) sc -= 55;
      else if (trickNo > 0 && ri === 0 && !isT) {
        let anyV = false;
        for (let s = 0; s < 5; s++) if (s !== seat && voids[s]?.[c.suit]) { anyV = true; break; }
        let unseenSuitCnt = 0;
        let unseenFaceCnt = 0;
        const ids = SUIT_RANK_IDS[c.suit];
        const m = FR_HAND_MASK[si];
        for (let r = 0; r < 13; r++) {
          if ((m & (1 << r)) === 0 && (!seenIds || !seenIds.has(ids[r]))) {
            unseenSuitCnt++;
            if (r >= 8) unseenFaceCnt++;
          }
        }
        const killerBlocked = (!isNT && si === sameColorIdx && !hasSameColorJ && !seenIds?.has(sameColorJId)) ||
          (c.suit === '♠' && !hasMighty && !seenIds?.has('♠A'));
        const napVoidHere = !isNT && !!voids[napSeat]?.[c.suit];
        const holdsAce = (FR_HAND_MASK[si] & (1 << 12)) !== 0;
        const holdsKing = (FR_HAND_MASK[si] & (1 << 11)) !== 0;
        const holdsSameMasterFast = holdsAce || (holdsKing && !!seenIds?.has(ids[12]));
        const isTrapHoldFast = !isDeputy && !holdsSameMasterFast && FR_SUIT_CNT[si] >= 2 && unseenSuitCnt >= 8 && trickNo <= 4;
        if (isTrapHoldFast) {
          sc -= 16;
        } else if (!anyV && !killerBlocked && !napVoidHere && unseenFaceCnt >= 1 && (holdsSameMasterFast ? unseenSuitCnt >= 4 : unseenSuitCnt >= 5)) {
          if (isDeputy && !isNap) {
            sc += 60 + (unseenSuitCnt - 4) * 2.2 + (holdsSameMasterFast ? 12 : 0) + (unseenSuitCnt >= 8 ? 8 : 0);
          } else if (FR_SUIT_CNT[si] <= 2 && trickNo <= 3) {
            sc += (holdsSameMasterFast ? 34 : 18) + (unseenSuitCnt - 4) * 1.4;
          } else {
            sc += (holdsSameMasterFast ? 18 : 12) + (unseenSuitCnt - 4);
          }
        } else {
          sc -= 16;
        }
      }

      const safeMaster = isMaster && !aceVuln;
      const holdsSuitAceFast = (FR_HAND_MASK[si] & (1 << 12)) !== 0;
      const holdsSuitQueenFast = (FR_HAND_MASK[si] & (1 << 10)) !== 0;
      const holdsSuitJackOrTenFast = (FR_HAND_MASK[si] & ((1 << 9) | (1 << 8))) !== 0;
      const needSuitSeenCheck =
        isNap &&
        ri === 11 &&
        (isNT || (!isSolo && !revealed && !!callId && contract.call!.rank === 'A' && c.suit === contract.call!.suit && holdsSuitQueenFast));
      let suitHasSeenOutside = false;
      if (needSuitSeenCheck && seenIds) {
        const sIds = SUIT_RANK_IDS[c.suit];
        const m = FR_HAND_MASK[si];
        for (let r = 0; r < 13; r++) {
          if ((m & (1 << r)) === 0 && seenIds.has(sIds[r])) { suitHasSeenOutside = true; break; }
        }
      }
      const isNTNapAKSignalK = isNT && isNap && ri === 11 && holdsSuitAceFast && !suitHasSeenOutside;
      const isNTNapKQAppealK = isNT && isNap && ri === 11 && !holdsSuitAceFast && holdsSuitQueenFast && holdsSuitJackOrTenFast && !suitHasSeenOutside && !seenIds?.has(SUIT_RANK_IDS[c.suit][12]);
      const isHighBidCallProbe =
        isNap &&
        contract.num >= 17 &&
        !isSolo &&
        !revealed &&
        !!callId &&
        contract.call!.rank !== '2' &&
        c.suit === contract.call!.suit &&
        ((!face && ri > 0) || (contract.call!.rank === 'A' && ri === 11 && holdsSuitQueenFast && !suitHasSeenOutside));
      if (
        trickNo === 0 &&
        isNap &&
        !isSolo &&
        !revealed &&
        contract.call?.rank === '2' &&
        c.suit === contract.call.suit
      ) {
        for (let li = 0; li < legalLen; li++) {
          if (legal[li].suit !== contract.call.suit && legal[li].id !== '♠A') { sc -= 38; break; }
        }
      }
      const isCallKQPullFast =
        isNap &&
        !isSolo &&
        !revealed &&
        !!callId &&
        contract.call!.rank === 'A' &&
        c.suit === contract.call!.suit &&
        ri === 11 &&
        holdsSuitQueenFast &&
        !suitHasSeenOutside;
      if (isNT) {
        if (isDeputy && !isNap) {
          // NT Deputy Lead: 1) live '2' (above) & safe masters, 2) return Nap's strongest suit & unblock honors cleanly!
          if (c.id === '♠A') {
            sc += shadowOut ? 22 : -32;
          } else if (safeMaster) {
            sc += 72 + ri * 0.4;
          } else {
            const nSc = getFastNapScore(c.suit, si);
            const suitTwoUnseen = trickNo >= 1 && (FR_HAND_MASK[si] & 1) === 0 && !seenIds?.has(SUIT_RANK_IDS[c.suit][0]);
            if (nSc >= 70) {
              sc += Math.min(64, 24 + nSc * 0.44) - (suitTwoUnseen && !face ? 8 : 0);
              if (ri === 8 || ri === 9 || ri === 10) sc += 12;
              else if (ri === 11 && !holdsSuitAceFast) sc += 10;
              else if (!face && !role && ri > 0) sc += 6 - ri * 0.2;
            } else if (nSc > 0) {
              sc += Math.min(48, 16 + nSc * 0.42) - (suitTwoUnseen && !face ? 6 : 0);
              if (nSc >= 45 && (ri === 8 || ri === 9 || ri === 10)) sc += 10;
              else if (nSc >= 45 && ri === 11 && !holdsSuitAceFast) sc += 8;
              else if (!face && !role && ri > 0) sc += 6 - ri * 0.2;
              else if (face && !role) sc -= 14;
            } else {
              if (nSc < 0) sc += Math.max(-64, nSc * 0.6);
              if (!face && !role && ri > 0) sc += 8 - ri * 0.3;
              else if (face && !role) sc -= 22;
            }
          }
        } else if (hasMighty) {
          if (c.id === '♠A') sc -= 95;
          else if (ntLosers > 0 && !disableNTConcedeFast) {
            if (isNTNapAKSignalK && (trickNo === 0 || (contract.num >= 17 && (ntLosers <= 1 || !revealed)))) sc += 44;
            else if (isHighBidCallProbe) sc += 34;
            else if (isCallKQPullFast && (trickNo === 0 || ntLosers <= 1)) sc += 30;
            else if (isNTNapKQAppealK && contract.num >= 17 && ntLosers <= 1 && trickNo <= 3) sc += 34;
            else if (!safeMaster && !face && !role) sc += 28 - ri * 0.4;
            else if (safeMaster) sc -= 11;
            else if (face && !role) sc -= 14;
            if (!isNap && guardPlanFastR && !role && !safeMaster && !voids[napSeat]?.[c.suit]) {
              sc -= guardPlanFastR.getShedPenalty(c, { isLead: true }) * 0.25;
            }
          } else {
            if (isNTNapAKSignalK) sc += 62;
            else if (isHighBidCallProbe && disableNTConcedeFast && trickNo <= 2) sc += 42;
            else if (isCallKQPullFast) sc += 40;
            else if (isNTNapKQAppealK) sc += 38;
            else if (safeMaster) sc += 38 + ri * 0.5;
            else if (disableNTConcedeFast && face && ri !== 12 && FR_SUIT_STR[si] >= 16 && !aceVuln && !role) {
              sc += 18 + ri * 0.5 + (ri === 11 && holdsSuitQueenFast ? 12 : 0);
            } else if (disableNTConcedeFast && !face && !role && ri > 0 && FR_SUIT_STR[si] >= 12) {
              sc += 8 + FR_SUIT_STR[si] * 0.3;
            }
          }
        } else {
          if (isNTNapAKSignalK) sc += 56;
          else if (isHighBidCallProbe && trickNo <= 2) sc += 36;
          else if (isCallKQPullFast) sc += 34;
          else if (isNTNapKQAppealK) sc += 36;
          else if (safeMaster) sc += 28 + ri * 0.5;
          else if (isNap && face && !safeMaster && ri !== 12 && FR_SUIT_STR[si] >= 16 && !aceVuln && !role) {
            sc += 12 + ri * 0.5 + (ri === 11 && holdsSuitQueenFast ? 12 : (ri === 10 && holdsSuitJackOrTenFast ? 8 : (ri === 11 && holdsSuitJackOrTenFast ? 10 : 0)));
          } else if (!isNap && trickNo >= 1 && trickNo <= 5 && (ri === 8 || ri === 9 || ri === 10) && c.id !== '♥Q' && !voids[napSeat]?.[c.suit] && !aceVuln) {
            const touchAdjNT = (FR_HAND_MASK[si] & ((1 << (ri + 1)) | (1 << (ri - 1)))) !== 0;
            const qTenAdjNT = (ri === 10 && (FR_HAND_MASK[si] & (1 << 8)) !== 0) || (ri === 8 && (FR_HAND_MASK[si] & (1 << 10)) !== 0);
            if (touchAdjNT) sc += 30;
            else if (qTenAdjNT || nonMasterPressureFacesFast >= 2) sc += 24;
            else if (ri === 8 || ri === 9 || FR_SUIT_CNT[si] >= 3) sc += 18;
            else sc -= 10;
          } else if (!face && !role && ri > 0) sc += 8 - ri * 0.3;
          else if (face && !role) sc -= 10;
          if (!isNap && guardPlanFastR && !role && !safeMaster && !voids[napSeat]?.[c.suit] && !(trickNo >= 1 && trickNo <= 5 && (ri === 8 || ri === 9 || ri === 10) && c.id !== '♥Q' && !aceVuln)) {
            sc -= guardPlanFastR.getShedPenalty(c, { isLead: true }) * 0.25;
          }
        }
      } else if (isNap) {
        if (isHighBidCallProbe && !napHuntPhase) sc += 28;
        else if (isCallKQPullFast && !napHuntPhase && (unseenTrumps <= 1 || trickNo >= 2)) sc += 24;
        const callingTrumpJFast = !isNT && !isSolo && !revealed && callId === trumpJId && !seenIds?.has(trumpJId) && myTrumpCount >= 2;
        if ((isT || role) && napHuntPhase) {
          const hasTrumpQFast = (FR_HAND_MASK[trumpIdx] & (1 << 10)) !== 0;
          const hasTrumpTenFast = (FR_HAND_MASK[trumpIdx] & (1 << 8)) !== 0;
          const connectedTrumpHonorFast = (ri === 11 && hasTrumpQFast) || (ri === 10 && hasTrumpTenFast);
          if (trickNo === 0) {
            const holdsTrumpTwoFast = (FR_HAND_MASK[trumpIdx] & 1) !== 0;
            if (isT && ri === 12 && c.id !== '♠A') sc += (callingTrumpJFast || holdsTrumpTwoFast) ? 54 : 68;
            else if (isT && c.rank === 'J') sc += 66;
            else if (si === sameColorIdx && c.rank === 'J') sc += callingTrumpJFast ? 22 : ((hasTrumpJ || seenIds?.has(trumpJId)) ? 62 : 32);
            else if (isT && safeMaster) sc += 54;
            else if (isT && ri > 0 && c.id !== '♠A' && (!face || (!callingTrumpJFast && connectedTrumpHonorFast))) sc += (callingTrumpJFast ? 54 : (connectedTrumpHonorFast ? 45 : 41)) + ri * 0.35;
            else if (isT && ri > 0 && c.id !== '♠A') sc += (callingTrumpJFast ? 36 : 26) + ri * 0.35;
          } else {
            if (isT && c.rank === 'J') sc += 66;
            else if (si === sameColorIdx && c.rank === 'J') sc += callingTrumpJFast ? 22 : ((hasTrumpJ || seenIds?.has(trumpJId)) ? 62 : 32);
            else if (isT && safeMaster) sc += 54;
            else if (isT && ri === 12 && c.id !== '♠A') sc += 50;
            else if (isT && ri > 0 && c.id !== '♠A' && !aceVuln && (!face || (!callingTrumpJFast && connectedTrumpHonorFast))) sc += (callingTrumpJFast ? 46 : (connectedTrumpHonorFast ? 43 : 40)) + ri * 0.35;
            else if (isT && ri > 0 && c.id !== '♠A' && !aceVuln) sc += (callingTrumpJFast ? 32 : 26) + ri * 0.35;
          }
        } else if ((isT || role) && napCleanupPhaseFast) {
          if (isT && c.rank === 'J') sc += 56;
          else if (si === sameColorIdx && c.rank === 'J') sc += callingTrumpJFast ? 16 : ((hasTrumpJ || seenIds?.has(trumpJId)) ? 52 : 28);
          else if (isT && safeMaster) sc += 44;
          else if (isT && ri === 12 && c.id !== '♠A') sc += 42;
          else if (isT && ri > 0 && c.id !== '♠A') sc += (callingTrumpJFast ? 34 : 30) + ri * 0.35;
        } else if ((isT || role) && napAllowFallbackTrumpPullFast && (trickNo === 0 || !aceVuln)) {
          if (isT && c.rank === 'J') sc += 18;
          else if (si === sameColorIdx && c.rank === 'J') sc += callingTrumpJFast ? 8 : ((hasTrumpJ || seenIds?.has(trumpJId)) ? 16 : 12);
          else if (isT && safeMaster) sc += 16;
          else if (isT && ri === 12 && c.id !== '♠A') sc += 15;
          else if (isT && ri > 0 && c.id !== '♠A' && (!face || !callingTrumpJFast)) sc += (callingTrumpJFast ? 9 : 12) - ri * 0.1;
        }
        if (safeMaster && isT && unseenTrumps <= 1 && c.id !== '♠A' && !aceVuln && mightyOut) {
          sc += 36 + (face ? 2 : 0);
        } else if (unseenTrumps === 0) {
          if (safeMaster && isT && c.id !== '♠A' && !aceVuln) sc += 36 + (face ? 2 : 0);
          else if (si === sameColorIdx && c.rank === 'J' && (hasTrumpJ || seenIds?.has(trumpJId))) sc += 34;
          else if (isT && c.rank === 'J') sc += 32;
        }
        if (safeMaster && !isT && c.id !== '♠A') {
          sc += unseenTrumps === 0 ? 48 : (napHuntPhase ? 12 : 24);
        }
        if (c.id === '♠A') {
          if (!isNT && trump === '♠' && trickNo === 0) {
            sc += 78;
          } else {
            sc += (shadowOut && (!callingTrumpJFast || trickNo >= 1)) ? (trickNo >= 5 || unseenTrumps === 0 ? 26 : 14) : -26;
          }
        }
        if (!isT && !role && ri > 0 && !aceVuln) {
          if (!napHuntPhase && face && !safeMaster && ri !== 12 && FR_SUIT_STR[si] >= 16) {
            sc += 12 + ri * 0.5 + (ri === 11 && holdsSuitQueenFast ? 12 : (ri === 10 && holdsSuitJackOrTenFast ? 8 : (ri === 11 && holdsSuitJackOrTenFast ? 10 : 0)));
          } else if (!face && !safeMaster) {
            const weakSideSuitFast = FR_SUIT_STR[si] < 12 && !holdsSuitAceFast && !(holdsSuitQueenFast && holdsSuitJackOrTenFast) && !(!isSolo && !revealed && contract.call?.suit === c.suit);
            if (trickNo <= 5 && weakSideSuitFast && ((!napPreserveXruff && unseenTrumps >= 1 && napHasSafeNonTwoTrumpFast) || napHasStrongSideLeadFast)) {
              sc -= 32;
            } else {
              sc += 6 - ri * 0.3;
            }
          } else if (!isMaster) {
            sc -= 12;
          }
        }
      } else if (isDeputy) {
        let anyEnemyV = false;
        for (let s = 0; s < 5; s++) if (s !== seat && s !== napSeat && voids[s]?.[c.suit]) { anyEnemyV = true; break; }
        if (!napTrumpVoid && !isT && voids[napSeat]?.[c.suit] && !role && !aceVuln) sc += face ? 66 : 56;
        if (!napTrumpVoid && unseenTrumps >= 1 && isT && ri > 0 && c.id !== '♠A') {
          if (!face && !role) sc += 64 - ri * 0.35;
          else if (ri === 12 && !aceVuln) sc += 56;
          else if (c.rank === 'J') sc += 40;
          else sc += 52 - ri * 0.25;
        }
        if (safeMaster && !isT && c.id !== '♠A') {
          if (unseenTrumps === 0) sc += 56;
          else if (!anyEnemyV && !voids[napSeat]?.[c.suit]) sc += 64;
          else sc += hasSafeDepTrump ? 8 : 22;
        }
        if (!isT && !role && ri > 0 && !voids[napSeat]?.[c.suit] && !safeMaster && c.id !== '♠A') {
          const nSc = getFastNapScore(c.suit, si);
          if (hasSafeDepTrump || (!napTrumpVoid && unseenTrumps >= 1 && (FR_SUIT_CNT[trumpIdx] > 0))) {
            sc -= (si !== sameColorIdx ? 34 : 14);
          } else if (nSc > 0) {
            sc += Math.min(58, 16 + nSc * 0.55) + (face ? -12 : 6 - ri * 0.2);
          } else if (nSc < 0) {
            sc += Math.max(-54, nSc * 0.5) - (face ? 16 : 0);
          } else if (si !== sameColorIdx) {
            sc -= 8 + (face ? 14 : 0);
          } else {
            sc += !face ? 10 - ri * 0.3 : -22;
          }
        }
        if (c.id === '♠A') sc += shadowOut ? 22 : -24;
      } else {
        // Color Alliance Lead
        if (!isT && voids[napSeat]?.[c.suit]) {
          if (!face && !role && (trickNo > 0 || ri > 0)) sc += 38;
          else if (face && !role) sc -= 36;
        }
        if (!isT && !face && !role && ri > 0) sc += (si !== sameColorIdx) ? 18 : 6;
        if (safeMaster && !isT && c.id !== '♠A') sc += voids[napSeat]?.[c.suit] ? -36 : 22;
        if (isT || (si === sameColorIdx && c.rank === 'J')) sc -= (unseenTrumps > 0 && !napTrumpVoid) ? 68 : 14;
        if (c.id === '♠A') sc += shadowOut ? 16 : -20;
        if (!isT && !role && !isMaster && !voids[napSeat]?.[c.suit] && trickNo >= 1 && trickNo <= 5 && (ri === 8 || ri === 9 || ri === 10) && c.id !== '♥Q' && !aceVuln) {
          const touchAdjColor = (FR_HAND_MASK[si] & ((1 << (ri + 1)) | (1 << (ri - 1)))) !== 0;
          const qTenAdjColor = (ri === 10 && (FR_HAND_MASK[si] & (1 << 8)) !== 0) || (ri === 8 && (FR_HAND_MASK[si] & (1 << 10)) !== 0);
          if (touchAdjColor) sc += 48;
          else if (qTenAdjColor || nonMasterPressureFacesFast >= 2) sc += 44;
          else if (ri === 8 || ri === 9 || FR_SUIT_CNT[si] >= 3) sc += 36;
          else sc -= 14;
        } else {
          if (!isT && !face && !role && ri > 0) sc += 8 - ri * 0.3;
          if (face && !isMaster && !role) sc -= 14;
          if (guardPlanFastR && !isT && !role && !safeMaster && !voids[napSeat]?.[c.suit]) {
            sc -= guardPlanFastR.getShedPenalty(c, { isLead: true }) * 0.25;
          }
        }
      }

      if (sc > bestScore) { bestScore = sc; best = c; }
    }
    return best;
  }

  // ---- FOLLOW PLAY ----
  const tLen = trick.length;
  const ledSuit = trick[0].card.suit;
  const isLast = tLen === 4;
  let trickHasMighty = false;
  let mightySeat = -1;
  let trickHasShadow = false;
  let trickHasLedTwo = false;
  let trickAllSame = true;
  let trickPts = 0;
  for (let i = 0; i < tLen; i++) {
    const tc = trick[i].card;
    if (tc.id === '♠A') { trickHasMighty = true; mightySeat = trick[i].seat; }
    else if (tc.id === '♥Q') trickHasShadow = true;
    if (tc.suit !== ledSuit) trickAllSame = false;
    else if (tc.rank === '2') trickHasLedTwo = true;
    if (IS_FACE_RANK[tc.rank]) trickPts++;
  }

  // Immediate ♥Q snipe onto enemy ♠A
  if (trickHasMighty && hasShadow && !isAllySeat(mightySeat) && !avoidAllTake && !tryTrapAllTake) {
    for (let i = 0; i < legalLen; i++) if (legal[i].id === '♥Q') return legal[i];
  }

  // Immediate Deputy ♠A rescue onto Napoleon's losing ♥Q (when no safer non-♠A winner exists)
  const mightySaveFast = trickHasShadow && hasMighty && isDeputy && !avoidAllTake
    ? evaluateDeputyMightyOnNapShadow({
        seat,
        hand,
        legal,
        trick,
        trickNo,
        contract,
        points,
        allianceKittyPoints,
        voids,
        seenIds,
      })
    : null;
  if (mightySaveFast?.shouldActivateNow) {
    for (let i = 0; i < legalLen; i++) if (legal[i].id === '♠A') return legal[i];
  }

  if (
    (trickHasLedTwo && trickNo >= 1) ||
    (!isSolo && !revealed && trickNo <= 7 && !isNap) ||
    (isNT && !isSolo && isDeputy && hasMighty)
  ) {
    const guardCtx = extraCtx
      ? { ...extraCtx, seat, hand, legal, trick, trickNo, contract, points, allianceKittyPoints, voids, seenIds }
      : { seat, hand, trick, trickNo, contract, points, allianceKittyPoints, voids, seenIds };
    legal = applyStrictFollowGuards(guardCtx, legal);
    legalLen = legal.length;
    if (legalLen === 1) return legal[0];
  }

  // Check if void in ledSuit
  let isVoid = true;
  for (let i = 0; i < legalLen; i++) if (legal[i].suit === ledSuit) { isVoid = false; break; }

  let curW = winningEntryFast(contract, trickNo, trick, false)!;
  let curWinPow = cardPowerFast(contract, trickNo, curW.card, trick, false);
  let allyWinning = isAllySeat(curW.seat);

  // Same-2 void interaction (enemy Same-2 break / ally Same-2 self-destruct)
  if (trickNo > 0 && trickHasLedTwo && trickAllSame && isVoid && curW.card.suit === ledSuit && curW.card.rank === '2') {
    const postW = winningEntryFast(contract, trickNo, trick, true)!;
    const postAlly = isAllySeat(postW.seat);
    if (!allyWinning && postAlly && !avoidAllTake && !tryTrapAllTake) {
      let bestBreak: Card | null = null;
      let bestBSc = 1e9;
      for (let i = 0; i < legalLen; i++) {
        const c = legal[i];
        if (c.suit === ledSuit || (!isNT && c.suit === trump) || isRoleCardFast(c, contract)) continue;
        const bSc = (IS_FACE_RANK[c.rank] ? 200 : 0) + (c.rank === '2' ? 100 : 0) + (RANK_IDX[c.rank] ?? 0);
        if (bSc < bestBSc) { bestBSc = bSc; bestBreak = c; }
      }
      if (bestBreak) return bestBreak;
    }
    curW = postW;
    allyWinning = postAlly;
    curWinPow = cardPowerFast(contract, trickNo, postW.card, trick, true);
  }

  let napBehind = false;
  let suspectedDeputyBehind = false;
  let allEnemiesPlayed = !onNapSide && (isSolo || revealed);
  if (!isLast && !onNapSide) {
    const startSeat = trick[0].seat;
    for (let k = tLen + 1; k < 5; k++) {
      const s = (startSeat + k) % 5;
      if (s === napSeat) { napBehind = true; allEnemiesPlayed = false; }
      else if (!isSolo && revealed && s === depSeat) { allEnemiesPlayed = false; suspectedDeputyBehind = true; }
      else if (!isSolo && !revealed && deputyProbs && deputyProbs[s] >= 0.42) { allEnemiesPlayed = false; suspectedDeputyBehind = true; }
      else if (!isSolo && !revealed && (!deputyProbs || deputyProbs[s] >= 0.22)) allEnemiesPlayed = false;
    }
  }
  const napAlreadyPlayed = !onNapSide && !napBehind;
  const highBidNapSide = onNapSide && contract.num >= 17;

  // Same-2 viable behind check (only if we hold `${ledSuit}2`)
  let sameTwoViable = false;
  if (trickNo > 0 && trickAllSame && !isVoid && (FR_HAND_MASK[SUIT_IDX[ledSuit] ?? 0] & 1) !== 0) {
    if (isLast) {
      sameTwoViable = true;
    } else {
      sameTwoViable = true;
      const startSeat = trick[0].seat;
      for (let k = tLen + 1; k < 5; k++) {
        if (voids[(startSeat + k) % 5]?.[ledSuit]) { sameTwoViable = false; break; }
      }
    }
  }

  const napStrongLeadHoldFast =
    isDeputy &&
    !revealed &&
    isNapStrongLeadHold({
      contract,
      trick,
      trickNo,
      allyWinning,
      curWinSeat: curW.seat,
      voids,
      seenIds,
      hand,
    });
  let napSeatBehindFast = false;
  if (!isLast && isDeputy) {
    const ssF = trick[0].seat;
    for (let k = tLen + 1; k < 5; k++) {
      if ((ssF + k) % 5 === napSeat) { napSeatBehindFast = true; break; }
    }
  }
  const nearCritPreFast = computeNearCriticalTrailingFaces({
    contract,
    seat,
    points,
    allianceKittyPoints,
    trickPts,
    seatsBehindCount: 4 - tLen,
    trickNo,
  });
  const allyMarginFast = nearCritPreFast.allyMargin;
  const mustWinStrictPreFast = onNapSide && !allyWinning && !avoidAllTake && nearCritPreFast.mustWinCritical;
  let cheapestWin: Card | null = null;
  let cheapestWinCost = 1e9;
  let cheapestWinPow = -1;
  let cheapestIsAceVulnF = false;
  let bestNonAceFaceWin: Card | null = null;
  let bestNonAceFaceWinCost = 1e9;
  let bestSafe: Card | null = null;
  let bestSafeScore = 1e9;
  let bestFeed: Card | null = null;
  let bestFeedRank = -1;
  let bestClinchFeed: Card | null = null;
  let bestClinchFeedRank = -1;
  let winningCallCard: Card | null = null;
  const nonWinningPoolFast: Card[] = [];

  for (let i = 0; i < legalLen; i++) {
    const c = legal[i];
    if (trickHasShadow && c.id === '♠A' && !mightySaveFast?.allowCandidate && legalLen > 1) continue;
    if (trickHasMighty && c.id === '♥Q' && isAllySeat(mightySeat) && legalLen > 1) continue;

    const si = SUIT_IDX[c.suit] ?? 0;
    const ri = RANK_IDX[c.rank] ?? 0;
    const isT = !isNT && si === trumpIdx;
    const role = isRoleCardFast(c, contract);
    const face = !!IS_FACE_RANK[c.rank];
    const isLiveTwo = sameTwoViable && c.suit === ledSuit && ri === 0;

    let myPow: number;
    if (trickHasMighty && c.id === '♥Q') myPow = 10000;
    else if (c.id === '♠A') myPow = 9000;
    else if (!isNT && c.rank === 'J' && si === trumpIdx) myPow = 8000;
    else if (!isNT && c.rank === 'J' && si === sameColorIdx) myPow = 7000;
    else if (isLiveTwo) myPow = 6000;
    else if (isT) myPow = 5000 + ri;
    else if (c.suit === ledSuit) myPow = 3000 + ri;
    else myPow = 1000 + ri;

    const beats = (c.id === '♠A' && trickHasShadow)
      ? (!!mightySaveFast?.allowCandidate && !allyWinning)
      : (myPow > curWinPow);

    if (beats) {
      if (isDeputy && !revealed && c.id === callId) winningCallCard = c;
      let cost = 40 + ri * 3 - (face ? 8 : 0);
      if (c.id === '♠A') cost = (shadowOut || isLast || mightySaveFast?.allowCandidate) ? 860 : 1040;
      else if (c.id === '♥Q') cost = mightyOut ? 220 : 1040;
      else if (myPow === 8000) cost = 830;
      else if (myPow === 7000) cost = 800;
      else if (isLiveTwo) {
        cost = (!allyWinning && curW.card.rank === 'A' && curW.card.id !== '♠A')
          ? 85
          : (!allyWinning && trickPts >= 2) ? 140
          : (!allyWinning && trickPts >= 1 && (isLast || allEnemiesPlayed)) ? 170
          : 360;
      }
      else if (ri === 0) cost = 350;
      else if (isT) cost = 190 + ri * 5 - (face ? 6 : 0);
      let aceVulnFollowF = false;
      if (trickNo >= 1 && !isLast && ri === 12 && c.id !== '♠A' && c.suit === ledSuit && trickAllSame && (FR_HAND_MASK[si] & 1) === 0 && !seenIds?.has(SUIT_RANK_IDS[c.suit][0])) {
        aceVulnFollowF = true;
        cost += 600;
      }
      if (isDeputy && !revealed && c.id === callId) {
        const isZeroPtFourFiveCallFast = tLen >= 3 && trickPts === 0 && c.suit === ledSuit && !mustWinStrictPreFast;
        const isTwoThreeCallFast = !napStrongLeadHoldFast && tLen <= 2 && c.suit === ledSuit && (highBidNapSide || face || role);
        if (napStrongLeadHoldFast) {
          cost += 260;
        } else if (isZeroPtFourFiveCallFast) {
          cost += 220;
        } else if (isTwoThreeCallFast) {
          cost -= 180;
        } else if (highBidNapSide || mustWinStrictPreFast) {
          cost += allyWinning ? 320 : (mustWinStrictPreFast ? -180 : (trickPts >= 2 ? 0 : 180));
        } else {
          cost += allyWinning ? 320 : (trickPts >= 2 ? -100 : 150);
        }
      }
      if (cost < cheapestWinCost) { cheapestWinCost = cost; cheapestWin = c; cheapestWinPow = myPow; cheapestIsAceVulnF = aceVulnFollowF; }
      if (face && !role && ri !== 12 && cost < bestNonAceFaceWinCost) { bestNonAceFaceWinCost = cost; bestNonAceFaceWin = c; }
    } else {
      nonWinningPoolFast.push(c);
      let twoKeepVal = 0;
      if (ri === 0 && trickNo < 8) {
        const sIds = SUIT_RANK_IDS[c.suit];
        const m = FR_HAND_MASK[si];
        for (let r = 8; r <= 12; r++) {
          if ((m & (1 << r)) === 0 && (!seenIds || !seenIds.has(sIds[r]))) { twoKeepVal = 45; break; }
        }
      }
      let dump = (role ? 850 : 0) + (face ? 260 : 0) + twoKeepVal + (isT ? 75 : 0) + ri;
      if (ri === 12 && c.id !== '♠A') dump += 360 + (isT ? 120 : 0);
      if (c.id === '♥Q' && !mightyOut) dump += 520;
      if (!isNT && isVoid && !isT && !face && !role && ri > 0 && FR_SUIT_CNT[trumpIdx] >= 1 && trickNo <= 6) {
        if (FR_SUIT_CNT[si] === 1) dump -= 18;
      }
      if (isNT && isDeputy && !isNap && isVoid && napSuitScores) {
        const nScD = napSuitScores[c.suit] ?? 0;
        if (nScD >= 40) dump += 45;
        else if (nScD <= -25) dump -= 25;
      }
      if (guardPlanFastR) dump += guardPlanFastR.getShedPenalty(c, { isOffSuitDiscard: isVoid, trickLedSuit: ledSuit });
      if (dump < bestSafeScore) { bestSafeScore = dump; bestSafe = c; }

      if (face && !role && !(c.id === '♥Q' && !mightyOut)) {
        const hasNextTrickFast = handLen >= 2 && trickNo <= 8;
        const isLiveAce = ri === 12 && hasNextTrickFast;
        const napVoid = !onNapSide && !isT && !!voids[napSeat]?.[c.suit];
        const protectAllianceTrumpQFast = !onNapSide && ri === 10 && FR_SUIT_CNT[si] >= 2 && curWinPow < 7000 && !isLast && !allEnemiesPlayed;
        const protectedTrumpWinner = !isNT && isT && hasNextTrickFast && (
          ri === 11 ||
          protectAllianceTrumpQFast
        );
        const needMasterCheck = hasNextTrickFast && ((!isNT && isT && !protectedTrumpWinner) || (ri !== 12 && !napVoid));
        const isMasterNow = needMasterCheck ? isMasterBit(c.suit, si, ri) : false;
        const promotedMaster = ri !== 12 && isMasterNow && !napVoid && hasNextTrickFast;
        const fRank = (napVoid ? 14 : 0) + (!isT ? 10 : 0) + (12 - ri);
        if (!isLiveAce && !promotedMaster && !protectedTrumpWinner && fRank > bestFeedRank) {
          bestFeedRank = fRank; bestFeed = c;
        }
        const clinchScoreFast = (isLiveAce ? -50 : ((promotedMaster || protectedTrumpWinner) ? -20 : 20)) + fRank;
        if (clinchScoreFast > bestClinchFeedRank) { bestClinchFeedRank = clinchScoreFast; bestClinchFeed = c; }
      }
    }
  }

  if (tryTrapAllTake) {
    if (!allyWinning && (bestFeed || bestClinchFeed)) return bestFeed || bestClinchFeed!;
    if (bestSafe) return bestSafe;
  }
  if (avoidAllTake && (trickPts > 0 || !allyWinning) && (nonWinningPoolFast.length > 0 || bestSafe)) {
    return chooseAllTakeMiddleCard(nonWinningPoolFast, contract, trickNo) || bestSafe!;
  }

  if (isDeputy && !revealed && callId && !avoidAllTake) {
    const callCardFast = legal.find(c => c.id === callId);
    if (
      callCardFast &&
      !shouldSuppressDeputyRevealForStrictGuards({
        ...(extraCtx || {}),
        seat,
        hand,
        legal,
        trick,
        trickNo,
        contract,
        points,
        allianceKittyPoints,
        voids,
        seenIds,
      }, legal, callCardFast) &&
      !(callCardFast.id === '♠A' && trickHasShadow && !mightySaveFast?.allowCandidate && legalLen > 1) &&
      !(callCardFast.id === '♥Q' && trickHasMighty && isAllySeat(mightySeat) && legalLen > 1)
    ) {
      if (legalLen === 1) return callCardFast;
      const canBeatCall = winningCallCard?.id === callId;
      const isRoleOrFaceCallFast = !!IS_FACE_RANK[callCardFast.rank] || isRoleCardFast(callCardFast, contract);
      const napLedFast = trick[0]?.seat === napSeat;
      let enemiesBehindCnt = 0;
      let enemyVoidLedBehind = false;
      let enemyCanFollowLed = false;
      let unseenTrumpsNow = 0;
      let unseenHigherTrumpsNow = 0;
      const callPowEst =
        callCardFast.id === '♠A' ? 9000 :
        (!isNT && callCardFast.rank === 'J' && callCardFast.suit === trump) ? 8000 :
        (!isNT && callCardFast.rank === 'J' && callCardFast.suit === sameColor) ? 7000 :
        (!isNT && callCardFast.suit === trump) ? (5000 + (RANK_IDX[callCardFast.rank] ?? 0)) :
        (3000 + (RANK_IDX[callCardFast.rank] ?? 0));
      if (!isLast) {
        if (!isNT) {
          const tIds = SUIT_RANK_IDS[trump];
          const tm = FR_HAND_MASK[trumpIdx];
          for (let r = 0; r < 13; r++) {
            if ((tm & (1 << r)) === 0 && (!seenIds || !seenIds.has(tIds[r]))) {
              unseenTrumpsNow++;
              if (r === 9) { if (callPowEst < 8000) unseenHigherTrumpsNow++; }
              else if (5000 + r > callPowEst) unseenHigherTrumpsNow++;
            }
          }
          if (sameColor && !hasSameColorJ && (!seenIds || !seenIds.has(`${sameColor}J`))) {
            unseenTrumpsNow++;
            if (callPowEst < 7000) unseenHigherTrumpsNow++;
          }
        }
        const startSeat = trick[0].seat;
        for (let k = tLen + 1; k < 5; k++) {
          const s = (startSeat + k) % 5;
          if (s === napSeat) continue;
          enemiesBehindCnt++;
          if (!voids[s]?.[ledSuit]) enemyCanFollowLed = true;
          else if (!isNT && ledSuit !== trump && unseenTrumpsNow > 0) enemyVoidLedBehind = true;
        }
      }
      const noEnemyBehind = isLast || enemiesBehindCnt === 0;
      const callSi = SUIT_IDX[callCardFast.suit] ?? 0;
      const callRi = RANK_IDX[callCardFast.rank] ?? 0;
      const callSameTwoSafe =
        callRi === 0 &&
        callCardFast.suit === ledSuit &&
        trickNo >= 1 &&
        trickAllSame &&
        !enemyVoidLedBehind &&
        (noEnemyBehind || (trickPts >= 1 && enemiesBehindCnt === 1));
      let hasHigherUnseenFast = false;
      const exemptHigher =
        callCardFast.id === '♠A' ||
        (callCardFast.id === '♥Q' && trickHasMighty) ||
        callPowEst >= 7000 ||
        callRi === 12 ||
        callSameTwoSafe;
      if (!noEnemyBehind && !exemptHigher) {
        const cIds = SUIT_RANK_IDS[callCardFast.suit];
        const cm = FR_HAND_MASK[callSi];
        for (let r = callRi + 1; r < 13; r++) {
          if ((cm & (1 << r)) === 0 && (!seenIds || !seenIds.has(cIds[r]))) {
            hasHigherUnseenFast = true;
            break;
          }
        }
      }
      const enemySameTwoRiskBehind =
        !noEnemyBehind &&
        callRi !== 0 &&
        callPowEst < 7000 &&
        callCardFast.id !== '♠A' &&
        callCardFast.suit === ledSuit &&
        trickNo >= 1 &&
        trickAllSame &&
        (FR_HAND_MASK[callSi] & 1) === 0 &&
        !seenIds?.has(SUIT_RANK_IDS[callCardFast.suit][0]) &&
        enemyCanFollowLed;
      const yoromekiBehindRisk = !noEnemyBehind && callCardFast.id === '♠A' && !shadowOut;

      let callSuitPriorSeen = false;
      if (trickNo > 0) {
        if (extraCtx?.priorLedSuits instanceof Set) {
          callSuitPriorSeen = extraCtx.priorLedSuits.has(callCardFast.suit);
        } else if (Array.isArray(extraCtx?.priorLedSuits)) {
          callSuitPriorSeen = extraCtx.priorLedSuits.includes(callCardFast.suit);
        } else if (extraCtx?.roundTricks || extraCtx?.playedCards) {
          callSuitPriorSeen = hasSuitBeenLedPrior(
            {
              seat,
              hand,
              trick,
              trickNo,
              contract,
              playedCards: extraCtx.playedCards,
              discardedKitty: extraCtx.discardedKitty,
              roundTricks: extraCtx.roundTricks,
            },
            callCardFast.suit,
          );
        } else if (seenIds && seenIds.size > 0) {
          const cIds = SUIT_RANK_IDS[callCardFast.suit];
          for (let r = 0; r < 13; r++) {
            const id = cIds[r];
            if (!seenIds.has(id)) continue;
            let inCurTrick = false;
            for (let ti = 0; ti < tLen; ti++) {
              if (trick[ti].card.id === id) { inCurTrick = true; break; }
            }
            if (!inCurTrick) { callSuitPriorSeen = true; break; }
          }
        }
      }
      const isFirstRoundCallSuitFast = ledSuit === callCardFast.suit && (trickNo === 0 || !callSuitPriorSeen);

      if (napStrongLeadHoldFast && legalLen > 1) {
        // Napoleon is leading a live Same-2 '2', 'A', or role card and still holds the trick -> stay hidden!
      } else if (ledSuit === callCardFast.suit) {
        const hasNonFaceSpotFast = legal.some(c => c.id !== callCardFast.id && !IS_FACE_RANK[c.rank] && !isRoleCardFast(c, contract));
        if (tLen >= 3 && trickPts === 0 && !mustWinStrictPreFast && hasNonFaceSpotFast) {
          // 4th/5th seat on 0-pt trick: allow ducking instead of forcing called card
        } else if (isFirstRoundCallSuitFast && (highBidNapSide || (tLen <= 2 && isRoleOrFaceCallFast))) {
          if (
            !canBeatCall &&
            !allyWinning &&
            IS_FACE_RANK[callCardFast.rank] &&
            legal.some(c => c.id !== callCardFast.id && !IS_FACE_RANK[c.rank])
          ) {
            // Do not dump a face callCard onto an already-higher enemy card when a spot card exists
          } else {
            return callCardFast;
          }
        } else if (highBidNapSide && canBeatCall) {
          if (mustWinStrictPreFast && !allyWinning) return callCardFast;
          if (
            noEnemyBehind ||
            (
              !(enemyVoidLedBehind && callPowEst < 7000) &&
              !hasHigherUnseenFast &&
              !(!napLedFast && trickPts === 0 && (yoromekiBehindRisk || enemySameTwoRiskBehind))
            )
          ) {
            return callCardFast;
          }
        } else if (highBidNapSide && allyWinning && curW.seat === napSeat) {
          const winIsRole = curWinPow >= 7000;
          let curWinHigherUnseen = false;
          const cwSi = SUIT_IDX[curW.card.suit] ?? 0;
          const cwRi = RANK_IDX[curW.card.rank] ?? 0;
          if (!winIsRole && !noEnemyBehind && cwRi < 12) {
            const wIds = SUIT_RANK_IDS[curW.card.suit];
            const wm = FR_HAND_MASK[cwSi];
            for (let r = cwRi + 1; r < 13; r++) {
              if ((wm & (1 << r)) === 0 && (!seenIds || !seenIds.has(wIds[r]))) {
                curWinHigherUnseen = true;
                break;
              }
            }
          }
          const curWinSameTwoVuln =
            !winIsRole &&
            !noEnemyBehind &&
            trickNo >= 1 &&
            trickAllSame &&
            (FR_HAND_MASK[SUIT_IDX[ledSuit] ?? 0] & 1) === 0 &&
            !seenIds?.has(SUIT_RANK_IDS[ledSuit][0]) &&
            enemyCanFollowLed;
          const curWinLockedFast = noEnemyBehind || winIsRole || (!curWinHigherUnseen && !enemyVoidLedBehind && !curWinSameTwoVuln);
          if (curWinLockedFast && (noEnemyBehind || !IS_FACE_RANK[callCardFast.rank] || winIsRole)) {
            return callCardFast;
          }
        }
      } else if (highBidNapSide && !allyWinning && canBeatCall && (mustWinStrictPreFast || trickPts >= 1 || noEnemyBehind)) {
        if (mustWinStrictPreFast) return callCardFast;
        if (
          noEnemyBehind ||
          (
            !(enemyVoidLedBehind && callPowEst < 7000 && unseenHigherTrumpsNow > 0) &&
            !(trickPts === 0 && !napLedFast && yoromekiBehindRisk)
          )
        ) {
          return callCardFast;
        }
      }
    }
  }

  const isCurWMasterLazy = (): boolean => {
    if (isRoleCardFast(curW.card, contract)) return false;
    const cwSi = SUIT_IDX[curW.card.suit] ?? 0;
    const cwRi = RANK_IDX[curW.card.rank] ?? 0;
    return isMasterBit(curW.card.suit, cwSi, cwRi);
  };
  const napMayRuffBehindFast = !onNapSide && napBehind && !isNT && ledSuit !== trump && !!voids[napSeat]?.[ledSuit];

  if (allyWinning) {
    if (onNapSide && !avoidAllTake && trickNo >= 6 && handLen <= 4 && hasMighty && !shadowOut && !trickHasShadow) {
      const mightyEscapeFast = evaluateDeputyMightyEscapeOnAllyWin({
        seat,
        hand,
        legal,
        trick,
        trickNo,
        contract,
        points,
        allianceKittyPoints,
        voids,
        seenIds,
      });
      if (mightyEscapeFast.shouldOvertakeNow) {
        const mCard = legal.find(c => c.id === '♠A');
        if (mCard) return mCard;
      }
    }
    const sameTwoFeedFast = evaluateSameTwoAllyFeed({
      contract,
      trick,
      trickNo,
      curWinCard: curW.card,
      hand,
      legal,
      voids,
      seenIds,
      onNapSide,
      allEnemiesPlayed,
    });
    const isProvSameTwoFast = sameTwoFeedFast.isLiveSameTwoWin && !isLast;
    const sameTwoFeedFastOK = !isProvSameTwoFast || (
      bestFeed?.rank === 'K'
        ? sameTwoFeedFast.safeToFeedKingOnSameTwo
        : sameTwoFeedFast.safeToFeedOnSameTwo
    );
    const depFeedToNapFast =
      isDeputy &&
      curW.seat === napSeat &&
      (
        isCurWMasterLazy() ||
        (curWinPow >= 5000 && (tLen >= 2 || curWinPow >= 5010)) ||
        (tLen >= 2 && curWinPow >= 3010) ||
        (tLen === 1 && curWinPow >= 3012 && isVoid) ||
        (tLen >= 3 && curWinPow >= 3008)
      );
    const safeFeed =
      isLast ||
      (sameTwoFeedFastOK && (
        sameTwoFeedFast.safeToFeedOnSameTwo ||
        allEnemiesPlayed ||
        curWinPow >= 7000 ||
        depFeedToNapFast ||
        (curWinPow >= 5000 && (tLen >= 3 || !napBehind || (isDeputy && curW.seat === napSeat) || (!onNapSide && !napMayRuffBehindFast))) ||
        (!onNapSide && !napMayRuffBehindFast && (
          (napAlreadyPlayed && (!suspectedDeputyBehind || curWinPow >= 3006 || tLen >= 2)) ||
          (tLen >= 2 && (curWinPow >= 3008 || (curW.seat !== napSeat && curW.seat !== depSeat && curWinPow >= 3007 && !suspectedDeputyBehind))) ||
          (tLen === 1 && curWinPow >= 3011 && !suspectedDeputyBehind) ||
          isCurWMasterLazy()
        ))
      ));
    const hqOutFast = shadowOut || trickHasShadow;
    const mightyOutFast = mightyOut || hasMighty;
    const lockedForClinchFast =
      isLast ||
      (!isProvSameTwoFast && (
        allEnemiesPlayed ||
        (curWinPow >= 9000 && hqOutFast) ||
        (curWinPow >= 7000 && mightyOutFast) ||
        (!onNapSide && !napMayRuffBehindFast && !suspectedDeputyBehind && isCurWMasterLazy() && (!isNT ? !napMayRuffBehindFast : true))
      ));
    const clinchesWithSmearFast = !avoidAllTake && safeFeed && (
      onNapSide
        ? (napNeed > 0 && trickPts < napNeed && trickPts + 1 >= napNeed && (contract.num === 20 || allyPts >= 1))
        : (allyNeed > 0 && trickPts < allyNeed && trickPts + 1 >= allyNeed)
    );
    if (clinchesWithSmearFast && bestFeed) return bestFeed;
    if (clinchesWithSmearFast && lockedForClinchFast && bestClinchFeed) return bestClinchFeed;
    if (safeFeed && bestFeed && !avoidAllTake) return bestFeed;
    if (!onNapSide && !avoidAllTake && trickNo <= 5 && !isLast && !napAlreadyPlayed && curWinPow < 3011 && !isCurWMasterLazy() && bestNonAceFaceWin && bestNonAceFaceWinCost < 260 && ['10', 'J', 'Q'].includes(bestNonAceFaceWin.rank) && (isNT || bestNonAceFaceWin.suit !== trump)) {
      return bestNonAceFaceWin;
    }
    if (!onNapSide && !avoidAllTake && trickNo <= 5 && napAlreadyPlayed && !napMayRuffBehindFast && curWinPow >= 3008 && bestFeed && ['10', 'J'].includes(bestFeed.rank) && (isNT || bestFeed.suit !== trump)) {
      return bestFeed;
    }
    if (bestSafe) return bestSafe;
    return cheapestWin || legal[0];
  }

  if (!onNapSide && !revealed && !!deputyProbs && curW.seat !== napSeat && !napMayRuffBehindFast && !avoidAllTake && bestFeed && bestFeed.rank !== 'A' && (isNT || bestFeed.suit !== trump)) {
    const depProbW = deputyProbs[curW.seat];
    const sameTwoBayesFast = evaluateSameTwoAllyFeed({
      contract,
      trick,
      trickNo,
      curWinCard: curW.card,
      hand,
      legal,
      voids,
      seenIds,
      onNapSide,
      allEnemiesPlayed,
    });
    const isProvSameTwoBayesFast = sameTwoBayesFast.isLiveSameTwoWin && !isLast;
    const sameTwoBayesFastOK = !isProvSameTwoBayesFast || (
      bestFeed.rank === 'K'
        ? sameTwoBayesFast.safeToFeedKingOnSameTwo
        : sameTwoBayesFast.safeToFeedOnSameTwo
    );
    const allowConfidentOrPostNap =
      (depProbW <= 0.36 && !suspectedDeputyBehind) ||
      (depProbW <= 0.38 && (sameTwoBayesFast.safeToFeedOnSameTwo || napAlreadyPlayed || isCurWMasterLazy() || curWinPow >= 7000) && ['10', 'J', 'Q'].includes(bestFeed.rank)) ||
      (trickNo <= 5 && depProbW <= 0.42 && (napAlreadyPlayed || isCurWMasterLazy()) && ['10', 'J', 'Q'].includes(bestFeed.rank));
    const likelySafeAllyWin =
      isLast ||
      (sameTwoBayesFast.isLiveSameTwoWin && sameTwoBayesFastOK) ||
      (!isProvSameTwoBayesFast && (
        napAlreadyPlayed ||
        curWinPow >= 5000 ||
        (tLen >= 2 && curWinPow >= 3006) ||
        (tLen === 1 && curWinPow >= 3009) ||
        isCurWMasterLazy()
      ));
    if (allowConfidentOrPostNap && likelySafeAllyWin && sameTwoBayesFastOK) {
      if (depProbW < 0.28 || bestFeed.rank !== 'K' || isLast || napAlreadyPlayed || sameTwoBayesFast.safeToFeedKingOnSameTwo || !!voids[napSeat]?.[bestFeed.suit]) {
        return bestFeed;
      }
    }
  }

  if (cheapestWin) {
    const nonWinIsFace = !bestSafe || !!IS_FACE_RANK[bestSafe.rank] || isRoleCardFast(bestSafe, contract);
    const mustWinCriticalFast =
      onNapSide &&
      !allyWinning &&
      !avoidAllTake &&
      computeNearCriticalTrailingFaces({
        contract,
        seat,
        points,
        allianceKittyPoints,
        trickPts,
        seatsBehindCount: 4 - tLen,
        nonWinMustDonateFace: nonWinIsFace,
        trickNo,
      }).mustWinCritical;
    if (mustWinCriticalFast) {
      let enemiesBehindFast = false;
      if (!isLast) {
        const startSeatF = trick[0].seat;
        for (let k = tLen + 1; k < 5; k++) {
          if (!isAllySeat((startSeatF + k) % 5)) { enemiesBehindFast = true; break; }
        }
      }
      if (enemiesBehindFast) {
        const trumpJAccF = !isNT && (hasTrumpJ || !!seenIds?.has(`${trump}J`));
        const sameJAccF = !isNT && !!sameColor && (hasSameColorJ || !!seenIds?.has(`${sameColor}J`));
        let allTrumpsAccF = isNT;
        if (!isNT) {
          let unseenTF = sameJAccF ? 0 : 1;
          const tIdsF = SUIT_RANK_IDS[trump];
          const tmF = FR_HAND_MASK[trumpIdx];
          for (let r = 0; r < 13 && unseenTF === 0; r++) {
            if ((tmF & (1 << r)) === 0 && (!seenIds || !seenIds.has(tIdsF[r]))) unseenTF++;
          }
          if (unseenTF === 0) allTrumpsAccF = true;
          else if (sameJAccF) {
            let allBehindVoidTF = true;
            const startSeatF = trick[0].seat;
            for (let k = tLen + 1; k < 5; k++) {
              const s = (startSeatF + k) % 5;
              if (!isAllySeat(s) && !voids[s]?.[trump]) { allBehindVoidTF = false; break; }
            }
            allTrumpsAccF = allBehindVoidTF;
          }
        }
        const sameTwoOutOrVoidF = (c: Card): boolean => {
          if (trickNo === 0 || !trickAllSame || c.suit !== ledSuit || c.rank === '2') return true;
          const sIdx = SUIT_IDX[c.suit] ?? 0;
          if ((FR_HAND_MASK[sIdx] & 1) !== 0 || !!seenIds?.has(SUIT_RANK_IDS[c.suit][0])) return true;
          const startSeatF = trick[0].seat;
          for (let k = tLen + 1; k < 5; k++) {
            const s = (startSeatF + k) % 5;
            if (!isAllySeat(s) && !voids[s]?.[c.suit]) return false;
          }
          return true;
        };
        let bestGuarF: Card | null = null;
        let bestGuarPowF = 1e9;
        let fallbackSolidF: Card | null = null;
        let fallbackPowF = 1e9;
        for (let i = 0; i < legalLen; i++) {
          const c = legal[i];
          if (trickHasShadow && c.id === '♠A' && !mightySaveFast?.allowCandidate) continue;
          const si = SUIT_IDX[c.suit] ?? 0;
          const ri = RANK_IDX[c.rank] ?? 0;
          const cPow = (trickHasMighty && c.id === '♥Q') ? 10000 : (c.id === '♠A') ? 9000 : (!isNT && c.rank === 'J' && si === trumpIdx) ? 8000 : (!isNT && c.rank === 'J' && si === sameColorIdx) ? 7000 : (!isNT && si === trumpIdx) ? (5000 + ri) : (c.suit === ledSuit ? (3000 + ri) : (1000 + ri));
          const cBeats = (c.id === '♠A' && trickHasShadow)
            ? (!!mightySaveFast?.allowCandidate && !allyWinning)
            : (cPow > curWinPow);
          if (!cBeats) continue;

          let guaranteedF = false;
          if (trickHasMighty && c.id === '♥Q') guaranteedF = !trickHasShadow;
          else if (c.id === '♠A') guaranteedF = (!trickHasShadow && shadowOut) || !!mightySaveFast?.allowCandidate;
          else if (!isNT && cPow === 8000) guaranteedF = true;
          else if (!isNT && cPow === 7000) guaranteedF = trumpJAccF;
          else if (!isNT && si === trumpIdx) {
            guaranteedF = trumpJAccF && sameJAccF && isMasterBit(c.suit, si, ri) && sameTwoOutOrVoidF(c);
          } else if (c.suit === ledSuit && ri > 0 && c.id !== '♥Q') {
            guaranteedF = (isNT || allTrumpsAccF) && isMasterBit(c.suit, si, ri) && sameTwoOutOrVoidF(c);
          }
          if (guaranteedF) {
            if (cPow < bestGuarPowF) { bestGuarPowF = cPow; bestGuarF = c; }
          } else if (c.id !== '♥Q') {
            const isFb = (!isNT && cPow === 7000) || (c.id === '♠A' && (cheapestWinPow < 5000 || !!mightySaveFast?.allowCandidate));
            if (isFb && cPow < fallbackPowF) { fallbackPowF = cPow; fallbackSolidF = c; }
          }
        }
        if (bestGuarF) return bestGuarF;
        if (cheapestWinPow < 7000 && fallbackSolidF) return fallbackSolidF;
      }
      return cheapestWin;
    }

    const clinches = onNapSide
      ? (napNeed > 0 && napNeed <= trickPts + (IS_FACE_RANK[cheapestWin.rank] ? 1 : 0) && (contract.num === 20 || allyPts >= 1))
      : (allyNeed > 0 && allyNeed <= trickPts + (IS_FACE_RANK[cheapestWin.rank] ? 1 : 0));
    if (clinches && !avoidAllTake) return cheapestWin;

    if (cheapestIsAceVulnF && trickPts <= 2 && bestSafe && !IS_FACE_RANK[bestSafe.rank] && !isRoleCardFast(bestSafe, contract)) {
      let anyVBehindF = false;
      const ssF = trick[0].seat;
      for (let k = tLen + 1; k < 5; k++) if (voids[(ssF + k) % 5]?.[ledSuit]) { anyVBehindF = true; break; }
      if (!anyVBehindF) return bestSafe;
    }
    const hqSafeFast = !trickHasShadow && (shadowOut || isLast);
    if (isNT && hasMighty && cheapestWin.id === '♠A' && disableNTConcedeFast && hqSafeFast && !avoidAllTake && (isZeroSlackSweepFast || trickPts >= 1)) {
      return cheapestWin;
    }
    if (cheapestWin.id === '♠A' && !shadowOut && !isLast && trickPts <= 2 && bestSafe && !IS_FACE_RANK[bestSafe.rank] && !isRoleCardFast(bestSafe, contract) && !(highBidNapSide && trickPts >= 1)) {
      return bestSafe;
    }
    if (isNT && hasMighty && !disableNTConcedeFast && cheapestWin.id === '♠A' && trickPts <= 2 && bestSafe && !IS_FACE_RANK[bestSafe.rank] && handLen >= 4 && !(highBidNapSide && (trickPts >= 1 || (callId === '♠A' && (trick[0]?.seat === napSeat || isLast || shadowOut))))) {
      return bestSafe;
    }
    const skipCalledZeroPtLastFast =
      isDeputy &&
      !revealed &&
      !!callId &&
      tLen >= 3 &&
      trickPts === 0 &&
      ledSuit === contract.call?.suit &&
      !mustWinStrictPreFast &&
      !!bestSafe &&
      !IS_FACE_RANK[bestSafe.rank] &&
      !isRoleCardFast(bestSafe, contract);
    if ((isLast || allEnemiesPlayed) && bestNonAceFaceWin && bestNonAceFaceWinCost < 320 && !avoidAllTake) {
      if (trickPts >= 1 && (isNT || bestNonAceFaceWin.suit !== trump || !onNapSide || contract.num >= 17)) return bestNonAceFaceWin;
      if (trickPts === 0 && (isNT || bestNonAceFaceWin.suit !== trump) && !(skipCalledZeroPtLastFast && bestNonAceFaceWin.id === callId)) return bestNonAceFaceWin;
    }
    if (!onNapSide && !avoidAllTake && trickPts === 0 && trickNo <= 5 && bestNonAceFaceWin && bestNonAceFaceWinCost < 260 && ['10', 'J', 'Q'].includes(bestNonAceFaceWin.rank) && (isNT || bestNonAceFaceWin.suit !== trump)) {
      let nonMasterFacesF = 0;
      for (let i = 0; i < handLen; i++) {
        const h = hand[i];
        if ((isNT || h.suit !== trump) && ['10', 'J', 'Q'].includes(h.rank) && h.id !== '♥Q' && !isRoleCardFast(h, contract)) nonMasterFacesF++;
      }
      const winFaceSuitCntF = FR_SUIT_CNT[SUIT_IDX[bestNonAceFaceWin.suit] ?? 0] ?? 0;
      if (napAlreadyPlayed || (!napMayRuffBehindFast && (tLen >= 2 || nonMasterFacesF >= 2 || ['10', 'J'].includes(bestNonAceFaceWin.rank) || winFaceSuitCntF >= 2))) {
        return bestNonAceFaceWin;
      }
    }
    if (trickPts >= 2) return cheapestWin;
    if (
      trickPts >= 1 &&
      (
        highBidNapSide ||
        cheapestWinCost < 760 ||
        trickNo >= 5 ||
        nonWinIsFace ||
        (cheapestWin.id === '♠A' && (shadowOut || isLast) && !avoidAllTake && (isLast || allEnemiesPlayed || (isDeputy && !revealed && callId === '♠A' && !napSeatBehindFast)))
      )
    ) return cheapestWin;
    if ((isLast || allEnemiesPlayed) && trickPts === 0 && cheapestWinCost <= 110 && !avoidAllTake && !(skipCalledZeroPtLastFast && cheapestWin.id === callId) && (bestSafe?.rank === '2' || onNapSide)) return cheapestWin;
    if (isLast && trickPts === 0 && isZeroSlackSweepFast && cheapestWinCost < 400 && !avoidAllTake && !(skipCalledZeroPtLastFast && cheapestWin.id === callId)) return cheapestWin;
    if (isLast && trickPts === 0 && IS_FACE_RANK[cheapestWin.rank] && !isRoleCardFast(cheapestWin, contract) && !avoidAllTake && !(skipCalledZeroPtLastFast && cheapestWin.id === callId)) return cheapestWin;
    if (nonWinIsFace && (highBidNapSide || cheapestWinCost < 760)) return cheapestWin;
  }

  return bestSafe || cheapestWin || legal[0];
}

/**
 * Grandmaster Rollout & Tactical Card Selector:
 * Understands:
 *  - Exact remaining-points clinch & All-Take 20pt proactive avoidance
 *  - Yoromeki (♥Q) hunting (leading ♥ to flush ♥Q before ♠A) & Alliance ♥Q protection (never lead/discard ♥Q naked!)
 *  - Same-2 exact viability (unseenInSuit >= 4 & zero voids) + void-breaking counter to cancel enemy Same-2 (6000 -> 1000)
 *  - Color-contract Trump extraction vs cross-ruffing
 *  - Secret & Revealed Deputy discipline (feed Napoleon, never overtrump Napoleon, cut enemy point tricks, lead Napoleon's void)
 *  - NT Mighty (♠A) tempo control (CONCEDE_LOSERS -> RECLAIM_AND_RUNOUT -> EMERGENCY)
 */
export function grandmasterChooseCard(
  seat: number,
  hand: Card[],
  legal: Card[],
  trick: TrickEntry[],
  trickNo: number,
  contract: Contract,
  points: number[],
  allianceKittyPoints: number,
  voids: Array<Record<string, boolean>>,
  rng: (() => number) | null,
  seenIds?: Set<string>,
  deputyProbs?: number[],
  fastRollout = false,
  napSuitScores?: Partial<Record<Suit, number>>,
  extraCtx?: ExtraPlayContext,
): Card {
  if (legal.length === 1) return legal[0];
  if (fastRollout) {
    return fastRolloutChooseCard(seat, hand, legal, trick, trickNo, contract, points, allianceKittyPoints, voids, seenIds, deputyProbs, napSuitScores, extraCtx);
  }

  const isNap = seat === contract.nap;
  const isDeputy = !contract.solo && (
    (contract.revealedCall && seat === contract.deputy) ||
    (seat === contract.deputy && contract.deputy >= 0) ||
    (!!contract.call && hand.some(c => c.id === contract.call!.id))
  );
  const onNapSide = isNap || isDeputy;
  const trump = contract.suit;
  const isNT = trump === 'NT';
  const sameColor = isNT ? '' : sameColorSuitOf(trump);

  const isTeammateSeat = (other: number): boolean => {
    if (other === seat) return true;
    if (onNapSide) {
      if (other === contract.nap) return true;
      if (!contract.solo && (contract.revealedCall || isDeputy) && other === contract.deputy) return true;
      return false;
    }
    if (other === contract.nap) return false;
    if (!contract.solo && contract.revealedCall && other === contract.deputy) return false;
    // If unrevealed and belief strongly suspects `other` is deputy, do NOT treat as safe ally to feed!
    if (!contract.solo && !contract.revealedCall && deputyProbs && deputyProbs[other] >= 0.48) return false;
    return !!contract.revealedCall || (!!deputyProbs && deputyProbs[other] < 0.22);
  };

  const effDepSeatGM = !contract.solo && (contract.revealedCall || isDeputy)
    ? (contract.deputy >= 0 ? contract.deputy : (isDeputy ? seat : -1))
    : -1;
  const napPts = (points[contract.nap] || 0) + (effDepSeatGM >= 0 ? (points[effDepSeatGM] || 0) : 0);
  let allyPts = allianceKittyPoints;
  for (let i = 0; i < 5; i++) {
    if (i === contract.nap) continue;
    if (effDepSeatGM >= 0 && i === effDepSeatGM) continue;
    allyPts += points[i] || 0;
  }

  const napNeed = Math.max(0, contract.num - napPts);
  const allyNeed = Math.max(0, (21 - contract.num) - allyPts);
  let avoidAllTake = false;
  let tryTrapAllTake = false;
  let reservedLoserCardId: string | null = null;
  if (contract.num < 20 && allyPts === 0 && (trickNo >= 3 || napPts >= contract.num)) {
    let myFaceCountFast = 0;
    for (let i = 0; i < hand.length; i++) if (isFaceFast(hand[i])) myFaceCountFast++;
    const unseenFacesNow = Math.max(0, 20 - napPts - allyPts - myFaceCountFast);
    const allTakePlan = evaluateMidGameAllTakePlan({
      hand,
      contract,
      trickNo,
      onNapSide,
      napPts,
      allyPts,
      allyNeed,
      seenIds,
      unseenFaces: unseenFacesNow,
    });
    avoidAllTake = allTakePlan.avoidAllTakeNow;
    tryTrapAllTake = allTakePlan.proactiveAllTakeTrap;
    reservedLoserCardId = allTakePlan.reservedLoserCardId;
  }

  // Unseen crucial cards & Behind-Seats-Only ♥Q conditional risk!
  let hasMighty = false;
  let hasShadow = false;
  for (let i = 0; i < hand.length; i++) {
    const id = hand[i].id;
    if (id === '♠A') hasMighty = true;
    else if (id === '♥Q') hasShadow = true;
  }
  const shadowOut = !!seenIds?.has('♥Q') || hasShadow;
  const mightyOut = !!seenIds?.has('♠A') || hasMighty;
  const behindHeartQ = (hasMighty && !shadowOut && trick.length < 4)
    ? computeBehindHeartQRisk({
        seat,
        hand,
        trick,
        voids,
        seenIds,
        isTeammateSeat,
        heartQSeatBias: extraCtx?.heartQSeatBias,
      })
    : { enemyBehindRisk: 0, eligibleEnemyBehindCount: 0, mightySafeThisTrick: shadowOut || trick.length >= 4 };
  const mightySafeNow = shadowOut || behindHeartQ.mightySafeThisTrick;

  // NT Mighty winner/loser plan + 18-20 sweep-tier separation
  const remFaceSlackGM = 20 - contract.num - allyPts;
  const isZeroSlackSweepGM = onNapSide && (contract.num >= 20 || (contract.num >= 18 && remFaceSlackGM <= 0));
  const disableNTConcedeGM = onNapSide && contract.num >= 18 && !avoidAllTake;
  const hasMightyInNT = isNT && hasMighty;
  const ntClass = (isNT && seenIds) ? classifyNTWinnersAndLosers(hand, seenIds) : null;
  const ntWinnerIds = ntClass ? new Set(ntClass.cashableWinners.map(c => c.id)) : null;
  const ntWinnerSuits = ntClass ? new Set(ntClass.cashableWinners.map(c => c.suit)) : null;
  const ntPlannedLoserCount = ntClass ? ntClass.plannedLosers.length : 0;
  const guardPlanGM = !onNapSide
    ? analyzeAllianceEndgameGuardPlan({ seat, hand, contract, trickNo, voids, seenIds, trick })
    : null;

  // ---- LEAD PLAY ----
  if (trick.length === 0) {
    legal = applyStrictLeadGuards({
      ...(extraCtx || {}),
      seat,
      hand,
      legal,
      trick,
      trickNo,
      contract,
      points,
      allianceKittyPoints,
      voids,
      seenIds,
    }, legal);
    if (legal.length === 1) return legal[0];
    // Proactive All-Take Escape (Napoleon side): cut a middle spot card so both face cards & low cards remain
    if (avoidAllTake) {
      return chooseAllTakeMiddleCard(legal, contract, trickNo) || legal[0];
    }

    // Proactive All-Take Trap (Alliance): donate a non-master face card so Napoleon sweeps to 20 and busts!
    if (tryTrapAllTake) {
      const trapFeed = legal
        .filter(c => isFaceFast(c) && !isRoleCardFast(c, contract) && c.rank !== 'A' && (isNT || c.suit !== trump))
        .sort((a, b) => (RANK_IDX[a.rank] ?? 0) - (RANK_IDX[b.rank] ?? 0))[0];
      if (trapFeed) return trapFeed;
    }

    const myTrumpCount = isNT ? 0 : hand.filter(c => c.suit === trump).length;
    const unseenTrumps = isNT ? 0 : countUnseenTrumpsFast(trump, hand, seenIds);
    const hasTrumpJ = !isNT && hand.some(c => isTrumpJFast(c, contract));
    const hasSameColorJ = !isNT && hand.some(c => isSameColorJFast(c, contract));
    const sideMasters = hand.filter(c => !isRoleCardFast(c, contract) && (isNT || c.suit !== trump) && isHighestUnseenInSuitFast(c, hand, seenIds)).length;

    const suitCounts: Record<string, number> = { '♣': 0, '♦': 0, '♥': 0, '♠': 0 };
    for (let i = 0; i < hand.length; i++) suitCounts[hand[i].suit]++;
    const hasSideVoid = !isNT && SUITS.some(s => s !== trump && suitCounts[s] === 0);

    let best = legal[0];
    let second = legal[0];
    let bestScore = -Infinity;
    let secondScore = -Infinity;

    // Precompute non-♠A Ace AND promoted-master (K/Q) Same-2 vulnerability once per suit
    let vulnAceBySuit: Record<string, { vulnerable: boolean; isPromotedNonAce: boolean; firstRound: boolean; unseenSuit: number }> | null = null;
    if (trickNo >= 1) {
      for (let i = 0; i < hand.length; i++) {
        const h = hand[i];
        if (h.id !== '♠A' && (h.rank === 'A' || (!fastRollout && isFaceFast(h) && !isRoleCardFast(h, contract)))) {
          const v = isMasterVulnerableToSameTwo(h, seat, hand, EMPTY_TRICK, trickNo, contract, voids, seenIds);
          if (v.vulnerable) {
            if (!vulnAceBySuit) vulnAceBySuit = {};
            if (!vulnAceBySuit[h.suit] || !v.isPromotedNonAce) {
              vulnAceBySuit[h.suit] = v;
            }
          }
        }
      }
    }
    const pureNTRunout = isNT && !!ntClass && ntPlannedLoserCount === 0;

    const hasTrumpA = !isNT && hand.some(c => c.suit === trump && c.rank === 'A');
    const trumpJAccGM = !isNT && (hasTrumpJ || !!seenIds?.has(`${trump}J`));
    const sameJAccGM = !isNT && !!sameColor && (hasSameColorJ || !!seenIds?.has(`${sameColor}J`));
    const hasSafeTrumpMasterGM = !isNT && trumpJAccGM && sameJAccGM && hand.some(c =>
      c.suit === trump && c.rank !== '2' && !isRoleCardFast(c, contract) && isHighestUnseenInSuitFast(c, hand, seenIds),
    );
    const hasNonTwoTrumpGM = !isNT && hand.some(c => c.suit === trump && c.rank !== '2');
    const napPreserveForCrossRuff = isNap && !isNT && hasSideVoid && myTrumpCount <= 3 && !hasTrumpJ && unseenTrumps >= 3;
    // Phase 1 Strategic Plan (Color Napoleon): Hunt Alliance's trumps top-down while enemy trumps remain!
    const napTrumpHuntPhase = isNap && !isNT && unseenTrumps >= 2 && trickNo <= 5 && !napPreserveForCrossRuff && (
      myTrumpCount >= 4 ||
      (myTrumpCount >= 2 && (hasTrumpJ || hasSameColorJ || hasTrumpA || hasSafeTrumpMasterGM))
    );
    const napTrumpCleanupPhase = isNap && !isNT && unseenTrumps === 1 && !napTrumpHuntPhase && trickNo <= 6 && !napPreserveForCrossRuff && hasNonTwoTrumpGM && (
      (myTrumpCount >= 2 && (hasTrumpJ || hasSameColorJ || hasTrumpA || hasSafeTrumpMasterGM || myTrumpCount >= 3)) ||
      (myTrumpCount === 1 && (hasTrumpJ || hasSameColorJ || hasTrumpA || hasSafeTrumpMasterGM || sideMasters === 0))
    );
    const napTrumpVoid = !isNT && !!voids[contract.nap]?.[trump];

    // Exact Color-Contract Trump-Pull vs Side-Suit-2 6-Pattern Conditional Sequencing!
    const hasSideTwoInHand = !fastRollout && !isNT && onNapSide && trickNo <= 4 && hand.some(c => c.rank === '2' && c.suit !== trump);
    const colorSideTwoSeq = hasSideTwoInHand
      ? evaluateColorTrumpVsSideTwo({
          seat,
          hand,
          contract,
          trickNo,
          voids,
          seenIds,
          isNap,
          isDeputy,
          myTrumpCount,
          unseenTrumps,
          hasTrumpJ,
          hasSameColorJ,
          hasTrumpA,
          sideMasters,
          napNeed,
          suitCounts,
          unknownKittyCount: isNap ? 0 : 2,
        })
      : {};
    let bestSideTwoTrumpAdj = 0;
    if (hasSideTwoInHand) {
      for (const s of SUITS) {
        const dec = colorSideTwoSeq[s];
        if (!dec) continue;
        if (dec.trumpLeadAdj < 0) {
          bestSideTwoTrumpAdj = Math.min(bestSideTwoTrumpAdj, dec.trumpLeadAdj);
        } else if (bestSideTwoTrumpAdj === 0 && dec.trumpLeadAdj > 0) {
          bestSideTwoTrumpAdj = Math.max(bestSideTwoTrumpAdj, dec.trumpLeadAdj);
        }
      }
    }

    // Exact Combinatorics Precomputation (cached per suit for Lead evaluation, < 0.05ms total):
    //  - Suit-establishment drop probability (e.g. NT ♣A,K,10,7,4 -> P(Q & J drop in 2 rounds))
    //  - Exact Same-2 survival & Color-contract ruff-risk hypergeometric probabilities
    const leadSeatCounts = [hand.length, hand.length, hand.length, hand.length, hand.length];
    const leadEnemyMask = [0, 1, 2, 3, 4].map(s => s !== seat && !isTeammateSeat(s));
    const kittyUnseenEst = isNap ? 0 : (trickNo <= 3 ? 2 : 0);
    const estBySuit: Partial<Record<Suit, SuitEstablishmentAnalysis>> = {};
    const leadOrderBySuit: Partial<Record<Suit, SuitLeadOrderAnalysis>> = {};
    const runoutBySuit: Partial<Record<Suit, {
      myLength: number;
      unseenCount: number;
      topMissingStoppers: number;
      expectedUninterruptedWins: number;
      expectedTotalRunoutWins: number;
      effectiveRunoutWins: number;
      clearBeforeLastCardProb: number;
      round2SameTwoRisk: number;
    }>> = {};
    const distCache: Partial<Record<Suit, { unseenCount: number; sameTwoActiveProb: number; ruffRiskProb: number }>> = {};
    const getSuitDist = (s: Suit) => {
      if (!distCache[s]) {
        if (fastRollout) {
          const unseenCount = seenIds ? countUnseenInSuitFast(s, hand, seenIds) : Math.max(0, 13 - suitCounts[s]);
          let anyVoid = false;
          let enemyVoid = false;
          for (let p = 0; p < 5; p++) {
            if (p !== seat && voids[p]?.[s]) {
              anyVoid = true;
              if (leadEnemyMask[p]) enemyVoid = true;
            }
          }
          const sameTwoActiveProb = (anyVoid || unseenCount < 4) ? 0 : Math.min(0.94, 0.25 + (unseenCount - 4) * 0.09);
          const ruffRiskProb = (isNT || s === trump || unseenTrumps === 0) ? 0
            : enemyVoid ? 0.85
            : unseenCount <= 4 ? 0.55
            : Math.max(0.05, 0.40 - (unseenCount - 5) * 0.05);
          distCache[s] = { unseenCount, sameTwoActiveProb, ruffRiskProb };
        } else {
          distCache[s] = computeSuitDistributionCombos({
            suit: s,
            mySeat: seat,
            hand,
            seenIds: seenIds || new Set<string>(),
            voids,
            seatHandCounts: leadSeatCounts,
            enemyMask: leadEnemyMask,
            kittyUnseenCount: kittyUnseenEst,
            trumpSuit: isNT ? null : (trump as Suit),
            unseenTrumps,
          });
        }
      }
      return distCache[s]!;
    };
    const inNTConcedeEarly = isNT && hasMightyInNT && ntPlannedLoserCount > 0 && !disableNTConcedeGM;
    const seenForCombos = seenIds || new Set<string>();
    // General Suit-Runout & Optimal Lead-Order Combinatorics: analyze ANY suit with >= 2 cards in NT / trump-exhausted Color,
    // plus Napoleon's trump suit in Color contracts to know exact expected winning rounds & optimal high-vs-low order!
    if (hand.length >= 2) {
      for (const s of SUITS) {
        const isNapTrumpSuit = isNap && !isNT && s === trump;
        const shouldAnalyzeRunout = (isNT || unseenTrumps === 0)
          ? (suitCounts[s] >= 2 && !inNTConcedeEarly)
          : (isNapTrumpSuit && myTrumpCount >= 3);
        if (shouldAnalyzeRunout) {
          runoutBySuit[s] = fastRollout
            ? estimateSuitRunoutFast(s, hand, seenForCombos, isNT, isNT ? null : (trump as Suit), unseenTrumps)
            : computeSuitRunoutCombos({
                suit: s,
                mySeat: seat,
                hand,
                seenIds: seenForCombos,
                voids,
                seatHandCounts: leadSeatCounts,
                trickNo,
                isNT,
                enemyMask: leadEnemyMask,
                kittyUnseenCount: kittyUnseenEst,
                trumpSuit: isNT ? null : (trump as Suit),
                unseenTrumps,
                skipDetails: true,
              });
          if (!fastRollout) {
            leadOrderBySuit[s] = computeSuitLeadOrderCombos({
              suit: s,
              mySeat: seat,
              hand,
              seenIds: seenForCombos,
              voids,
              seatHandCounts: leadSeatCounts,
              trickNo,
              isNT,
              enemyMask: leadEnemyMask,
              kittyUnseenCount: kittyUnseenEst,
              trumpSuit: isNT ? null : (trump as Suit),
              unseenTrumps,
              skipDetails: true,
            });
          }
        }
        if (!fastRollout && (isNT || unseenTrumps === 0) && !inNTConcedeEarly && suitCounts[s] >= 3) {
          const hasTop = hand.some(h => h.suit === s && h.id !== '♠A' && isHighestUnseenInSuitFast(h, hand, seenIds));
          if (hasTop) {
            const est = computeSuitEstablishmentCombos({
              suit: s,
              mySeat: seat,
              hand,
              seenIds: seenForCombos,
              voids,
              seatHandCounts: leadSeatCounts,
              trickNo,
              isNT,
              kittyUnseenCount: kittyUnseenEst,
            });
            if (est.targetCard && est.missingThreats.length > 0) {
              estBySuit[s] = est;
            }
          }
        }
      }
    }
    const hasSideEntry = hasMighty || sideMasters >= 1;
    const napSideSuitStrength: Record<string, number> = {};
    if (isNap) {
      for (const s of SUITS) {
        const hasA = hand.some(h => h.suit === s && h.rank === 'A' && h.id !== '♠A');
        const hasK = hand.some(h => h.suit === s && h.rank === 'K');
        const hasQ = hand.some(h => h.suit === s && h.rank === 'Q');
        const hasJ = hand.some(h => h.suit === s && h.rank === 'J');
        const hasTen = hand.some(h => h.suit === s && h.rank === '10');
        const vulnA = !!vulnAceBySuit?.[s]?.vulnerable;
        const enemyVoidS = !isNT && unseenTrumps > 0 && [0, 1, 2, 3, 4].some(p => p !== seat && !isTeammateSeat(p) && voids[p]?.[s]);
        napSideSuitStrength[s] =
          (hasK && hasQ ? 20 : 0) +
          (hasQ && hasJ ? 12 : 0) +
          (hasQ && hasJ && hasTen ? 18 : 0) +
          (hasK && hasJ && hasTen ? 16 : 0) +
          (hasA && hasK ? 16 : 0) +
          (suitCounts[s] >= 4 && (hasK || hasQ) ? 6 : 0) -
          (vulnA || enemyVoidS ? 24 : 0);
      }
    }
    const hasTrumpKGM = isNap && !isNT && hand.some(h => h.suit === trump && h.rank === 'K');
    const hasTrumpQGMPre = isNap && !isNT && hand.some(h => h.suit === trump && h.rank === 'Q');
    const napAllowFallbackTrumpPullGM = isNap && !isNT && !napTrumpHuntPhase && !napTrumpCleanupPhase && !napPreserveForCrossRuff && unseenTrumps >= 1 && (
      (hasTrumpKGM && hasTrumpQGMPre) || (unseenTrumps <= 2 && myTrumpCount >= 2)
    );
    const napHasSafeNonTwoTrumpGM = napAllowFallbackTrumpPullGM && legal.some(h => h.suit === trump && h.rank !== '2' && h.id !== '♠A' && !vulnAceBySuit?.[trump]?.vulnerable);
    const napHasStrongSideLeadGM = isNap && !isNT && legal.some(h => {
      if (h.suit === trump || h.id === '♠A' || isRoleCardFast(h, contract)) return false;
      if (vulnAceBySuit?.[h.suit]?.vulnerable) return false;
      const enemyVoidH = unseenTrumps > 0 && [0, 1, 2, 3, 4].some(p => p !== seat && !isTeammateSeat(p) && voids[p]?.[h.suit]);
      if (enemyVoidH) return false;
      return (!napTrumpHuntPhase && (napSideSuitStrength[h.suit] ?? 0) >= 16) ||
        (isFaceFast(h) && isHighestUnseenInSuitFast(h, hand, seenIds));
    });
    const effNapSuitScores: Partial<Record<Suit, number>> = { ...(napSuitScores || {}) };
    if (isDeputy && !isNap) {
      for (const s of SUITS) {
        if (effNapSuitScores[s] === undefined) {
          if (voids[contract.nap]?.[s]) effNapSuitScores[s] = -120;
          else if (isNT) {
            const aceUnseen = !hand.some(h => h.id === `${s}A`) && !seenIds?.has(`${s}A`);
            effNapSuitScores[s] = aceUnseen ? 18 : 0;
          }
        }
      }
    }
    const allyPressureFaceCount = (!onNapSide && trickNo >= 1 && trickNo <= 5)
      ? legal.filter(c => (isNT || c.suit !== trump) && ['10', 'J', 'Q'].includes(c.rank) && c.id !== '♥Q' && !isRoleCardFast(c, contract) && !voids[contract.nap]?.[c.suit]).length
      : 0;

    for (let i = 0; i < legal.length; i++) {
      const c = legal[i];
      let sc = 0;
      const rIdx = RANK_IDX[c.rank] ?? 0;
      const face = isFaceFast(c);
      const isT = !isNT && c.suit === trump;
      const role = isRoleCardFast(c, contract);
      const blockedBySameJ = !isNT && unseenTrumps >= 1 && c.suit === sameColor && c.rank !== 'J' && !hasSameColorJ && (!seenIds || !seenIds.has(`${sameColor}J`));
      const blockedByTrumpJ = !isNT && c.suit === trump && c.rank !== 'J' && (
        (!hasTrumpJ && (!seenIds || !seenIds.has(`${trump}J`))) ||
        (!hasSameColorJ && (!seenIds || !seenIds.has(`${sameColor}J`)))
      );
      const isMaster = !role && !blockedBySameJ && !blockedByTrumpJ && isHighestUnseenInSuitFast(c, hand, seenIds);
      const suitAceVuln = vulnAceBySuit ? vulnAceBySuit[c.suit] : undefined;
      const aceVuln = (isMaster && face && c.id !== '♠A' && suitAceVuln) ? suitAceVuln : NOT_VULNERABLE_ACE;
      const safeMaster = isMaster && !aceVuln.vulnerable;
      const sideTwoSeqForSuit = colorSideTwoSeq[c.suit];

      // Protect mid-game reserved loser card from being spent early while all-take risk is active
      if (reservedLoserCardId && c.id === reservedLoserCardId) {
        sc -= 26;
      }

      // 0. Same-2 Ace Protection & Trick-0 Cash Discipline:
      //    - On Trick 0 (Same-2 OFF), cashing an unprotected side-suit Ace (without its `2`) before
      //      Same-2 turns on at Trick 1 is textbook optimal Keiteki play — EXCEPT when Napoleon holds
      //      a strong Color Trump-Hunt hand (4+ trumps & >=3 unseen trumps) OR holds BOTH `${suit}A + ${suit}2`
      //      (cashing A on Trick 0 drains 4 cards and destroys Trick-1 Same-2!).
      //    - On Trick 1+, NEVER lead a non-♠A Ace or promoted master (K/Q) on the 1st round of its suit
      //      when its `2` is unseen & not in hand and all 4 opponents can follow!
      if (trickNo === 0 && !isT && !role && c.rank === 'A' && c.id !== '♠A') {
        const twoId = SUIT_RANK_IDS[c.suit][0];
        let holdsTwo = false;
        for (let k = 0; k < hand.length; k++) if (hand[k].id === twoId) { holdsTwo = true; break; }
        if (!holdsTwo) {
          const strongPhase1Hunt = napTrumpHuntPhase && myTrumpCount >= 4 && unseenTrumps >= 3;
          sc += isNap ? (strongPhase1Hunt ? 14 : 36) : 28;
        } else if (sideTwoSeqForSuit && sideTwoSeqForSuit.sameSuitAceTrick0Adj !== 0) {
          sc += sideTwoSeqForSuit.sameSuitAceTrick0Adj;
        }
      } else if (aceVuln.vulnerable) {
        if (pureNTRunout) {
          sc -= 10;
        } else {
          sc -= aceVuln.firstRound ? 98 : 44;
        }
      } else if (suitAceVuln && !role && c.rank !== '2') {
        if (!face) {
          // Smart 2-Flush Lead: lead a low card of the same suit to flush out enemy `2` so our Ace/master cashes safely next round!
          if (suitAceVuln.firstRound) sc += (isNT ? 16 : 12);
        } else {
          sc -= pureNTRunout ? 16 : (suitAceVuln.firstRound ? 58 : 24);
        }
      }

      // 1. Yoromeki Protection: NEVER lead ♥Q naked while ♠A is unseen!
      if (c.id === '♥Q' && !mightyOut) {
        sc -= 155;
      }

      // 2. Yoromeki Hunting: If I hold ♠A and ♥Q is unseen out there (not teammate's call), flush ♥Q!
      const shadowIsTeammateCall = onNapSide && !contract.solo && contract.call?.id === '♥Q';
      const inNTConcedePhase = isNT && hasMightyInNT && ntPlannedLoserCount > 0 && !disableNTConcedeGM;
      const depAvoidHeartHunt = isDeputy && !isNap && (voids[contract.nap]?.['♥'] || (effNapSuitScores['♥'] ?? 0) < 0);
      if (hasMighty && !mightySafeNow && !shadowIsTeammateCall && !inNTConcedePhase && !depAvoidHeartHunt && c.suit === '♥' && !isT && c.id !== '♥Q') {
        if (safeMaster || (!face && c.rank !== '2')) {
          sc += (trickNo <= 5 ? 20 : 12);
        }
      }

      // 3. Same-2 Exact Viability & Color Trump-vs-Side-2 6-Pattern Conditional Sequencing!
      if (trickNo === 0 && c.rank === '2') {
        sc -= 55;
      } else if (trickNo > 0 && c.rank === '2' && !isT) {
        if (!isNT && onNapSide && sideTwoSeqForSuit && sideTwoSeqForSuit.pattern !== 'NONE') {
          // Fine-grained Color Trump-Pull vs Side-Suit-2 decision (replaces coarse blanket bonus!)
          sc += sideTwoSeqForSuit.sideTwoLeadAdj;
        } else {
          const dist = getSuitDist(c.suit);
          const killerBlocked = (!isNT && c.suit === sameColor && !hasSameColorJ && !seenIds?.has(`${sameColor}J`)) ||
            (c.suit === '♠' && !hasMighty && !seenIds?.has('♠A'));
          const anyVoidInSuit = [0, 1, 2, 3, 4].some(s => s !== seat && voids[s]?.[c.suit]);
          const napVoidInSuit = !isNT && !!voids[contract.nap]?.[c.suit];
          const hasSameMaster = hand.some(h => h.suit === c.suit && h.id !== c.id && h.id !== '♠A' && isHighestUnseenInSuitFast(h, hand, seenIds));
          const isTrapHoldGM = !isDeputy && !hasSameMaster && suitCounts[c.suit] >= 2 && dist.unseenCount >= 8 && trickNo <= 4;
          let unseenFacesInSuit = 0;
          for (const fr of FACE) if (!hand.some(h => h.id === `${c.suit}${fr}`) && !seenIds?.has(`${c.suit}${fr}`)) unseenFacesInSuit++;
          const enoughUnseenForTwo = hasSameMaster ? dist.unseenCount >= 4 : dist.unseenCount >= 5;
          if (isTrapHoldGM) {
            sc -= 16;
          } else if (dist.sameTwoActiveProb >= 0.35 && enoughUnseenForTwo && unseenFacesInSuit >= 1 && !killerBlocked && !napVoidInSuit) {
            if (isDeputy && !isNap && !anyVoidInSuit && dist.sameTwoActiveProb >= 0.40) {
              // Deputy Step 1 ("一番回せそうな2"): cash runnable '2' BEFORE trumps wipe out opponents' side spots!
              sc += 60 + (dist.unseenCount - 4) * 2.2 + (hasSameMaster ? 12 : 0) + (dist.unseenCount >= 8 ? 8 : 0);
            } else {
              const probScale = 0.45 + 0.75 * dist.sameTwoActiveProb;
              sc += (hasSameMaster ? 34 : 20) * probScale + (dist.unseenCount - 4) * 1.2;
            }
          } else {
            sc -= 16;
          }
        }
      }
      // Apply complementary Color Trump-Pull timing adjustment when Golden Window Side-2 vs Trump Sweep decides ordering!
      if (!isNT && onNapSide && (isT || isSameColorJFast(c, contract)) && c.rank !== '2' && bestSideTwoTrumpAdj !== 0) {
        sc += bestSideTwoTrumpAdj;
      }

      // 3b. General Suit-Runout & Drop Combinatorics Boost (ALL suit lengths & honor structures!):
      //     - Top-down cashable runouts (e.g. A-K-10-7-4, A-K-Q-9-4, A-Q-10-8-5-3, promoted K-Q-J-9-5):
      //       prioritize suits with the highest exact expected winning rounds (uninterrupted + total runout)!
      //     - Knock-out establishable suits (e.g. K-Q-J-9-5 missing only A, with a re-entry):
      //       prefer low cards in that suit over dead side spots to knock out the stopper safely!
      //     - Color Napoleon trump suit: boost trump extraction when combo math shows high enemy-trump clear prob!
      const suitEst = estBySuit[c.suit];
      if (suitEst && !aceVuln.vulnerable && suitEst.topCashers[0]?.id === c.id) {
        if (suitEst.exactDropProb >= 0.18 && suitEst.round1SameTwoRisk < 0.25) {
          sc += Math.round(
            suitEst.exactDropProb * 24 +
            Math.max(0, suitEst.expectedExtraTricks) * 12 -
            suitEst.round2SameTwoRisk * 10,
          );
        }
      }
      const suitRun = runoutBySuit[c.suit];
      if (suitRun) {
        if ((isNT || unseenTrumps === 0) && !inNTConcedeEarly) {
          if (safeMaster && !role && c.id !== '♠A' && suitRun.expectedTotalRunoutWins >= 1.6) {
            sc += Math.round(
              suitRun.expectedUninterruptedWins * 5.5 +
              suitRun.expectedTotalRunoutWins * 4.0 -
              suitRun.round2SameTwoRisk * 8,
            );
          } else if (
            !(isDeputy && !isNap) &&
            !face && !role && c.rank !== '2' &&
            suitRun.topMissingStoppers === 1 &&
            suitRun.expectedTotalRunoutWins >= 2.6 &&
            hasSideEntry
          ) {
            // Knock-out establishable suit (e.g. K-Q-J-9-5): leading a low card safely develops a 3.5+ trick suit!
            sc += Math.round(suitRun.expectedTotalRunoutWins * 3.8);
          }
        } else if (isNap && !isNT && isT && (safeMaster || role) && unseenTrumps >= 2 && napTrumpHuntPhase && !aceVuln.vulnerable && c.rank !== '2') {
          if (suitRun.clearBeforeLastCardProb >= 0.55 && suitRun.expectedUninterruptedWins >= 2.2) {
            sc += Math.round(suitRun.clearBeforeLastCardProb * 9);
          }
        }
      }

      // 3c. Optimal Intra-Suit Card Lead-Order Combinatorics (HIGH_FIRST vs LOW_FIRST vs CASH_THEN_DUCK vs HONOR_PRESSURE):
      //     Guides whether to open a suit with its highest card, lowest card, or touching honor based on exact Keiteki EV!
      //     Scoped to NT and trump-cleared runouts so Color Napoleon Phase-1's exact Trick-0 trumpA > 正J Same-2-save
      //     and Deputy-aware trump hunt rules in section 4 are never overridden.
      const seenOutsideInSuitCount = (() => {
        if (!seenIds) return 0;
        let cnt = 0;
        const sIds = SUIT_RANK_IDS[c.suit];
        for (const id of sIds) if (seenIds.has(id) && !hand.some(h => h.id === id)) cnt++;
        return cnt;
      })();
      const isNTNapAKSignalK = isNT && isNap && c.rank === 'K' && hand.some(h => h.id === `${c.suit}A`) && seenOutsideInSuitCount === 0;
      const isNTNapKQAppealK =
        isNT &&
        isNap &&
        c.rank === 'K' &&
        !hand.some(h => h.id === `${c.suit}A`) &&
        hand.some(h => h.id === `${c.suit}Q`) &&
        (hand.some(h => h.id === `${c.suit}J`) || hand.some(h => h.id === `${c.suit}10`)) &&
        seenOutsideInSuitCount === 0 &&
        !seenIds?.has(`${c.suit}A`);
      const isHighBidCallProbe =
        isNap &&
        contract.num >= 17 &&
        !contract.solo &&
        !contract.revealedCall &&
        !!contract.call &&
        contract.call.rank !== '2' &&
        c.suit === contract.call.suit &&
        ((!face && c.rank !== '2') || (contract.call.rank === 'A' && c.rank === 'K' && hand.some(h => h.id === `${c.suit}Q`) && seenOutsideInSuitCount === 0));
      const isCallKQPullGM =
        isNap &&
        !contract.solo &&
        !contract.revealedCall &&
        !!contract.call &&
        contract.call.rank === 'A' &&
        c.suit === contract.call.suit &&
        c.rank === 'K' &&
        hand.some(h => h.id === `${c.suit}Q`) &&
        seenOutsideInSuitCount === 0;
      if (
        trickNo === 0 &&
        isNap &&
        !contract.solo &&
        !contract.revealedCall &&
        contract.call?.rank === '2' &&
        c.suit === contract.call.suit &&
        legal.some(lc => lc.suit !== contract.call!.suit && lc.id !== '♠A')
      ) {
        sc -= 46;
      }

      const leadOrd = leadOrderBySuit[c.suit];
      if (leadOrd && leadOrd.options.length >= 2 && !(isDeputy && !isNap) && !aceVuln.vulnerable && c.id !== '♠A' && c.id !== '♥Q' && !isNTNapAKSignalK && !isNTNapKQAppealK && !isHighBidCallProbe && !isCallKQPullGM) {
        const allowLeadOrd = (isNT || unseenTrumps === 0) && !inNTConcedeEarly;
        if (allowLeadOrd) {
          if (c.id === leadOrd.recommended.firstCardId && leadOrd.evGap >= 0.15) {
            sc += Math.min(20, Math.round(leadOrd.evGap * 11));
          } else {
            const matchingOpt = leadOrd.options.find(o => o.firstCardId === c.id);
            if (matchingOpt) {
              const evDiff = leadOrd.recommended.compositeEV - matchingOpt.compositeEV;
              if (evDiff >= 0.25) {
                sc -= Math.min(18, Math.round(evDiff * 10));
              }
            }
          }
        }
      }

      // 4. NT Mighty Tempo-Control Plan + NT/17-20 Napoleon Signal Leads + NT Deputy Step 1/Step 2 Return
      if (isNT && isDeputy && !isNap) {
        // NT Deputy Lead:
        //   Step 1: Cash best live '2' (above) or safe non-♠A master high cards (A / promoted K)
        //   Step 2: Return lead to Napoleon on Napoleon's strongest suit & unblock honors cleanly!
        if (c.id === '♠A') {
          sc += mightySafeNow ? 22 : -32;
        } else if (safeMaster) {
          sc += 72 + rIdx * 0.4;
        } else {
          const nSc = effNapSuitScores[c.suit] ?? (voids[contract.nap]?.[c.suit] ? -120 : 0);
          const suitTwoUnseenGM = trickNo >= 1 && !hand.some(h => h.id === `${c.suit}2`) && !seenIds?.has(`${c.suit}2`);
          if (nSc >= 70) {
            sc += Math.min(64, 24 + nSc * 0.44) - (suitTwoUnseenGM && !face ? 8 : 0);
            if (['10', 'J', 'Q'].includes(c.rank)) sc += 12;
            else if (c.rank === 'K' && !hand.some(h => h.id === `${c.suit}A`)) sc += 10;
            else if (!face && !role && c.rank !== '2') sc += 6 - rIdx * 0.2;
          } else if (nSc > 0) {
            sc += Math.min(48, 16 + nSc * 0.42) - (suitTwoUnseenGM && !face ? 6 : 0);
            if (nSc >= 45 && ['10', 'J', 'Q'].includes(c.rank)) sc += 10;
            else if (nSc >= 45 && c.rank === 'K' && !hand.some(h => h.id === `${c.suit}A`)) sc += 8;
            else if (!face && !role && c.rank !== '2') sc += 6 - rIdx * 0.2;
            else if (face && !role) sc -= 14;
          } else {
            if (nSc < 0) sc += Math.max(-64, nSc * 0.6);
            if (!face && !role && c.rank !== '2') sc += 8 - rIdx * 0.3;
            else if (face && !role) sc -= 22;
          }
        }
      } else if (isNT && ntClass && ntWinnerIds && ntWinnerSuits) {
        const isCashWinner = (ntWinnerIds.has(c.id) || isMaster) && (pureNTRunout || disableNTConcedeGM || !aceVuln.vulnerable);
        if (hasMightyInNT) {
          if (c.id === '♠A') {
            sc -= 95;
          } else if (ntPlannedLoserCount > 0 && !disableNTConcedeGM) {
            if (isNTNapAKSignalK && (trickNo === 0 || (contract.num >= 17 && (ntPlannedLoserCount <= 1 || !contract.revealedCall)))) sc += 44;
            else if (isHighBidCallProbe) sc += 34;
            else if (isCallKQPullGM && (trickNo === 0 || ntPlannedLoserCount <= 1)) sc += 32;
            else if (isNTNapKQAppealK && contract.num >= 17 && ntPlannedLoserCount <= 1 && trickNo <= 3) sc += 34;
            else if (!isCashWinner && !face && !role && !aceVuln.vulnerable) {
              sc += 28 - rIdx * 0.4 + (ntWinnerSuits.has(c.suit) ? 0 : 8);
            } else if (isCashWinner) {
              sc -= 11;
            } else if (face && !role) {
              sc -= 14;
            }
            if (!isNap && guardPlanGM && !role && !safeMaster && !voids[contract.nap]?.[c.suit]) {
              sc -= guardPlanGM.getShedPenalty(c, { isLead: true }) * 0.25;
            }
          } else {
            if (isNTNapAKSignalK) sc += 62;
            else if (isHighBidCallProbe && disableNTConcedeGM && trickNo <= 2) sc += 42;
            else if (isCallKQPullGM) sc += 40;
            else if (isNTNapKQAppealK) sc += 38;
            else if (isCashWinner) sc += 38 + rIdx * 0.5;
            else if (disableNTConcedeGM && isNap && face && c.rank !== 'A' && (napSideSuitStrength[c.suit] ?? 0) >= 16 && !aceVuln.vulnerable && !role) {
              const hasQ = hand.some(h => h.id === `${c.suit}Q`);
              sc += 18 + rIdx * 0.5 + (c.rank === 'K' && hasQ ? 12 : 0);
            } else if (disableNTConcedeGM && !face && !role && c.rank !== '2' && (napSideSuitStrength[c.suit] ?? 0) >= 12) {
              sc += 8 + (napSideSuitStrength[c.suit] ?? 0) * 0.3;
            }
          }
        } else {
          if (isNTNapAKSignalK) {
            sc += 56;
          } else if (isHighBidCallProbe && trickNo <= 2) {
            sc += 36;
          } else if (isCallKQPullGM) {
            sc += 34;
          } else if (isNTNapKQAppealK) {
            sc += 36;
          } else if (isCashWinner) {
            sc += (ntPlannedLoserCount === 0 ? 40 : 26) + rIdx * 0.5;
          } else if (isNap && face && !safeMaster && c.rank !== 'A' && !isCashWinner && (napSideSuitStrength[c.suit] ?? 0) >= 16 && !aceVuln.vulnerable && !role) {
            const hasQ = hand.some(h => h.id === `${c.suit}Q`);
            const hasJOr10 = hand.some(h => h.id === `${c.suit}J` || h.id === `${c.suit}10`);
            sc += 12 + rIdx * 0.5 + (c.rank === 'K' && hasQ ? 12 : (c.rank === 'Q' && hasJOr10 ? 8 : (c.rank === 'K' && hasJOr10 ? 10 : 0)));
          } else if (!isNap && trickNo >= 1 && trickNo <= 5 && ['10', 'J', 'Q'].includes(c.rank) && c.id !== '♥Q' && !voids[contract.nap]?.[c.suit] && !aceVuln.vulnerable) {
            const touchAdjNT = hand.some(h => h.suit === c.suit && Math.abs((RANK_IDX[h.rank] ?? 0) - rIdx) === 1);
            const qTenAdjNT = (c.rank === 'Q' && hand.some(h => h.id === `${c.suit}10`)) || (c.rank === '10' && hand.some(h => h.id === `${c.suit}Q`));
            if (touchAdjNT) sc += 30;
            else if (qTenAdjNT || allyPressureFaceCount >= 2) sc += 24;
            else if (c.rank === '10' || c.rank === 'J' || suitCounts[c.suit] >= 3) sc += 18;
            else sc -= 10;
          } else if (!face && !role && c.rank !== '2') {
            sc += 8 - rIdx * 0.3;
          } else if (face && !role) {
            sc -= 10;
          }
          if (!isNap && guardPlanGM && !role && !safeMaster && !voids[contract.nap]?.[c.suit] && !(trickNo >= 1 && trickNo <= 5 && ['10', 'J', 'Q'].includes(c.rank) && c.id !== '♥Q' && !isMaster && !aceVuln.vulnerable)) {
            sc -= guardPlanGM.getShedPenalty(c, { isLead: true }) * 0.25;
          }
        }
      } else if (onNapSide) {
        // ---- COLOR NAPOLEON & DEPUTY LEAD ----
        if (isNap) {
          if (isHighBidCallProbe && !napTrumpHuntPhase) {
            sc += 28;
          } else if (isCallKQPullGM && !napTrumpHuntPhase && (unseenTrumps <= 1 || trickNo >= 2)) {
            sc += 26;
          }
          // PHASE 1 STRATEGIC PLAN (Color Napoleon): Hunt Alliance's trumps first so side winners
          // cannot be ruffed later!
          const trumpAceVulnNow = vulnAceBySuit ? vulnAceBySuit[trump] : undefined;
          const callingTrumpJGM = !isNT && !contract.solo && !contract.revealedCall && contract.call?.id === `${trump}J` && !seenIds?.has(`${trump}J`) && myTrumpCount >= 2;
          const hasTrumpQGM = !isNT && hand.some(h => h.id === `${trump}Q`);
          const hasTrumpTenGM = !isNT && hand.some(h => h.id === `${trump}10`);
          const connectedTrumpHonorGM = isT && ((c.rank === 'K' && hasTrumpQGM) || (c.rank === 'Q' && hasTrumpTenGM));
          if ((isT || role) && napTrumpHuntPhase) {
            if (trickNo === 0) {
              // Trick 0 (Same-2 OFF!): trumpA is 100% immune to trump2 AND strips 3-4 enemy trumps!
              // If calling 正J, pull with a spot trump FIRST (when available) so Deputy's 正J & our trumpA win 2 separate tricks!
              const trumpTwoId = SUIT_RANK_IDS[trump][0];
              const holdsTrumpTwo = hand.some(h => h.id === trumpTwoId);
              const hasSpotPullForJ = callingTrumpJGM && hand.some(h => h.suit === trump && h.rank !== 'A' && h.rank !== '2' && h.id !== `${trump}J`);
              if (isT && c.rank === 'A' && c.id !== '♠A') sc += (holdsTrumpTwo || hasSpotPullForJ || callingTrumpJGM) ? 52 : 68;
              else if (isTrumpJFast(c, contract)) sc += 66;
              else if (isSameColorJFast(c, contract)) sc += callingTrumpJGM ? 22 : ((seenIds?.has(`${trump}J`) || hasTrumpJ) ? 62 : 32);
              else if (isT && safeMaster) sc += 54;
              else if (isT && c.rank !== '2' && c.id !== '♠A' && (!face || (!callingTrumpJGM && connectedTrumpHonorGM))) sc += (callingTrumpJGM ? 56 : (connectedTrumpHonorGM ? 45 : 42)) + rIdx * 0.35;
              else if (isT && c.rank !== '2' && c.id !== '♠A') sc += (callingTrumpJGM ? 36 : 26) + rIdx * 0.35;
            } else {
              // Tricks 1..5: extract Alliance trumps top-down: 正J > 裏J (if 正J seen/held) > safeMaster > safe trumpA > connected KQ > spots > naked face
              if (isTrumpJFast(c, contract)) sc += 66;
              else if (isSameColorJFast(c, contract)) sc += callingTrumpJGM ? 22 : ((seenIds?.has(`${trump}J`) || hasTrumpJ) ? 62 : 32);
              else if (isT && safeMaster) sc += 54;
              else if (isT && c.rank === 'A' && c.id !== '♠A' && !aceVuln.vulnerable) sc += 50;
              else if (isT && c.rank !== '2' && c.id !== '♠A' && !aceVuln.vulnerable && (!face || (!callingTrumpJGM && connectedTrumpHonorGM))) {
                sc += (callingTrumpJGM ? 46 : (connectedTrumpHonorGM ? 43 : 40)) + rIdx * 0.35 + (trumpAceVulnNow?.vulnerable && !face ? 8 : 0);
              } else if (isT && c.rank !== '2' && c.id !== '♠A' && !aceVuln.vulnerable) {
                sc += (callingTrumpJGM ? 32 : 26) + rIdx * 0.35;
              }
            }
          } else if ((isT || role) && napTrumpCleanupPhase) {
            // Pull the last remaining enemy trump top-down to unlock full side-suit sweep
            if (isTrumpJFast(c, contract)) sc += 56;
            else if (isSameColorJFast(c, contract)) sc += callingTrumpJGM ? 16 : ((seenIds?.has(`${trump}J`) || hasTrumpJ) ? 52 : 28);
            else if (isT && safeMaster) sc += 44;
            else if (isT && c.rank === 'A' && c.id !== '♠A' && !aceVuln.vulnerable) sc += 42;
            else if (isT && c.rank !== '2' && c.id !== '♠A' && !aceVuln.vulnerable && (!face || (!callingTrumpJGM && connectedTrumpHonorGM))) sc += (callingTrumpJGM ? 34 : (connectedTrumpHonorGM ? 33 : 30)) + rIdx * 0.35;
            else if (isT && c.rank !== '2' && c.id !== '♠A' && !aceVuln.vulnerable) sc += (callingTrumpJGM ? 24 : 20) + rIdx * 0.35;
          } else if ((isT || role) && napAllowFallbackTrumpPullGM && (trickNo === 0 || !aceVuln.vulnerable)) {
            // Pull trumps when holding at least 切札K or <=3 unseen enemy trumps, rather than opening weak side spots (-32).
            if (isTrumpJFast(c, contract)) sc += 18;
            else if (isSameColorJFast(c, contract)) sc += callingTrumpJGM ? 8 : ((seenIds?.has(`${trump}J`) || hasTrumpJ) ? 16 : 12);
            else if (isT && safeMaster) sc += 16;
            else if (isT && c.rank === 'A' && c.id !== '♠A') sc += 15;
            else if (isT && c.rank !== '2' && c.id !== '♠A' && (!face || !callingTrumpJGM)) sc += (callingTrumpJGM ? 9 : 12) - rIdx * 0.1;
          }
          // PHASE 2 STRATEGIC PLAN: Cash promoted side-suit MASTERS once enemy trumps are depleted!
          // Also cash guaranteed master TRUMPS (unseenTrumps <= 1, mightyOut) ahead of losing spot cards (without blocking runnable A+2)!
          if (safeMaster && isT && unseenTrumps <= 1 && c.id !== '♠A' && !aceVuln.vulnerable && mightyOut) {
            sc += 36 + (face ? 2 : 0);
          } else if (unseenTrumps === 0) {
            if (safeMaster && isT && c.id !== '♠A' && !aceVuln.vulnerable) sc += 36 + (face ? 2 : 0);
            else if (isSameColorJFast(c, contract) && (hasTrumpJ || seenIds?.has(`${trump}J`))) sc += 34;
            else if (isTrumpJFast(c, contract)) sc += 32;
          }
          if (safeMaster && !isT && c.id !== '♠A') {
            let anyEnemyVoid = false;
            for (let s = 0; s < 5; s++) {
              if (s !== seat && !isTeammateSeat(s) && voids[s]?.[c.suit]) { anyEnemyVoid = true; break; }
            }
            if (unseenTrumps === 0) {
              sc += 48 + (face ? 4 : 0);
            } else {
              const ruffRisk = getSuitDist(c.suit).ruffRiskProb;
              const ruffAdj = Math.round((0.35 - ruffRisk) * 14);
              if (napTrumpHuntPhase) sc += (anyEnemyVoid ? 2 : 14) + Math.min(0, ruffAdj);
              else if (trickNo === 0 || !anyEnemyVoid) sc += 24 + (face ? 2 : 0) + ruffAdj;
              else sc += 4;
            }
          }
          if (c.id === '♠A') {
            if (!isNT && trump === '♠' && trickNo === 0) {
              sc += 78;
            } else {
              sc += (mightySafeNow && (!callingTrumpJGM || trickNo >= 1)) ? (trickNo >= 5 || unseenTrumps === 0 ? 26 : 14) : -26;
            }
          }
          if (trickNo >= 6 && role && c.id !== '♥Q' && c.id !== '♠A') sc += 17;
          if (!isT && !role && c.rank !== '2' && !aceVuln.vulnerable) {
            if (!napTrumpHuntPhase && face && !safeMaster && c.rank !== 'A' && bestSideTwoTrumpAdj === 0 && (napSideSuitStrength[c.suit] ?? 0) >= 16) {
              const hasQ = hand.some(h => h.id === `${c.suit}Q`);
              const hasJOr10 = hand.some(h => h.id === `${c.suit}J` || h.id === `${c.suit}10`);
              sc += 12 + rIdx * 0.5 + (c.rank === 'K' && hasQ ? 12 : (c.rank === 'Q' && hasJOr10 ? 8 : (c.rank === 'K' && hasJOr10 ? 10 : 0)));
            } else if (!face && !safeMaster) {
              const hasSuitAceOrQJ = hand.some(h => h.suit === c.suit && h.rank === 'A' && h.id !== '♠A') ||
                (hand.some(h => h.id === `${c.suit}Q`) && hand.some(h => h.id === `${c.suit}J` || h.id === `${c.suit}10`));
              const isCallSuitProbe = !contract.solo && !contract.revealedCall && contract.call?.suit === c.suit && contract.call?.rank !== '2' && trickNo >= 1;
              const weakSideSuitGM = (napSideSuitStrength[c.suit] ?? 0) < 12 && !hasSuitAceOrQJ && !suitAceVuln && !isCallSuitProbe;
              if (trickNo <= 5 && weakSideSuitGM && ((!napPreserveForCrossRuff && unseenTrumps >= 1 && napHasSafeNonTwoTrumpGM) || napHasStrongSideLeadGM)) {
                sc -= 32;
              } else {
                sc += 6 - rIdx * 0.3;
              }
            } else if (!isMaster) {
              sc -= 12;
            }
          }
        } else {
          // ---- COLOR DEPUTY LEAD (Revealed & Secret Deputy) ----
          // Primary duty after pushing safe winners: RETURN THE LEAD TO NAPOLEON while helping strip
          // Alliance trumps — NEVER open Napoleon's weak opposite-color side suit!
          const trumpAceVulnNow = vulnAceBySuit ? vulnAceBySuit[trump] : undefined;
          let hasSafeReturnTrump = false;
          let hasNonCalledReturnTrump = false;
          let hasNapVoidFeed = false;
          for (let k = 0; k < legal.length; k++) {
            const h = legal[k];
            if (!napTrumpVoid && unseenTrumps >= 1 && h.suit === trump && h.rank !== '2' && h.id !== '♠A') {
              const hAceBad = h.rank === 'A' && !!trumpAceVulnNow?.vulnerable;
              if (!hAceBad) {
                hasSafeReturnTrump = true;
                if (!contract.call || h.id !== contract.call.id) hasNonCalledReturnTrump = true;
              }
            }
            if (!napTrumpVoid && h.suit !== trump && voids[contract.nap]?.[h.suit] && !isRoleCardFast(h, contract)) {
              hasNapVoidFeed = true;
            }
          }
          const isCalledUnrevealed = !contract.revealedCall && !!contract.call && c.id === contract.call.id;

          // 1. Lead Napoleon's known void suit so Napoleon gets a FREE RUFF + immediate lead return!
          if (!napTrumpVoid && !isT && voids[contract.nap]?.[c.suit] && !role && !aceVuln.vulnerable) {
            sc += (face && !isMaster) ? 68 : (face ? 58 : 56);
          }

          // 2. Return the lead to Napoleon via TRUMP (for BOTH revealed & unrevealed Deputy)!
          if (!napTrumpVoid && unseenTrumps >= 1) {
            if (isT && c.rank !== '2' && c.id !== '♠A') {
              if (!face && !role) {
                sc += 64 - rIdx * 0.35;
              } else if (c.rank === 'A' && !aceVuln.vulnerable) {
                sc += 56;
              } else if (isTrumpJFast(c, contract)) {
                sc += 40;
              } else if (face && !role) {
                sc += 52 - rIdx * 0.25;
              }
            } else if (isT && c.rank === '2') {
              if (trickNo > 0 && hasSafeReturnTrump) sc -= 18;
            } else if (isSameColorJFast(c, contract)) {
              const trumpJOut = seenIds?.has(`${trump}J`) || hasTrumpJ;
              if (trumpJOut || !hasSafeReturnTrump) sc += 38;
            }
          }

          // 3. If unrevealed, prefer leading a non-called trump first instead of prematurely burning the called card
          if (isCalledUnrevealed) {
            sc -= hasNonCalledReturnTrump ? 18 : 8;
          }

          // 4. Cash safe promoted side-suit masters FIRST when no enemy is void & ruff risk is low!
          //    Otherwise return lead to Napoleon via trump first.
          if (safeMaster && !isT && c.id !== '♠A') {
            let anyEnemyVoid = false;
            for (let s = 0; s < 5; s++) {
              if (s !== seat && s !== contract.nap && voids[s]?.[c.suit]) { anyEnemyVoid = true; break; }
            }
            const ruffRisk = getSuitDist(c.suit).ruffRiskProb;
            if (unseenTrumps === 0) sc += 56 + (face ? 3 : 0);
            else if (!anyEnemyVoid && !voids[contract.nap]?.[c.suit] && ruffRisk <= 0.34) sc += 64 + (face ? 2 : 0);
            else if (hasSafeReturnTrump) sc += anyEnemyVoid ? -6 : (trickNo === 0 ? 18 : 14);
            else sc += anyEnemyVoid ? 6 : 28;
          }

          // 5. Return Napoleon's signaled suit when no trump/Nap-void return exists; otherwise avoid weak opposite-color suits!
          if (!isT && !role && c.rank !== '2' && !voids[contract.nap]?.[c.suit] && !safeMaster && c.id !== '♠A') {
            const nSc = effNapSuitScores[c.suit] ?? 0;
            if (hasSafeReturnTrump || hasNapVoidFeed) {
              sc -= (c.suit !== sameColor ? 34 : 14);
              if (face) sc -= 14;
            } else if (nSc > 0) {
              sc += Math.min(62, 18 + nSc * 0.55) + (!face ? 6 - rIdx * 0.2 : -12);
            } else if (nSc < 0) {
              sc += Math.max(-54, nSc * 0.5) - (face ? 16 : 0);
            } else if (c.suit !== sameColor) {
              sc -= (suitAceVuln?.firstRound && !face) ? 0 : 8;
              if (face) sc -= 14;
            } else {
              sc += !face ? (10 - rIdx * 0.3) : -22;
            }
          }
          if (c.id === '♠A') sc += mightySafeNow ? (unseenTrumps === 0 ? 28 : 12) : -24;
        }
      } else {
        // ---- COLOR ALLIANCE LEAD ----
        const napPos = (contract.nap - seat + 5) % 5; // 1 = Nap plays 2nd (right after us), 4 = Nap plays 5th (last)
        const allyCloseout = allyNeed >= 1 && allyNeed <= 2 && trickNo >= 2;
        // 1. Forcing defense: attack Napoleon's known void suit with a LOW non-face card to bleed Napoleon's trumps!
        //    Strongest when Napoleon sits early (2nd/3rd seat) or few unseen faces remain in that suit so Nap ruffs for 0 pts!
        //    NEVER donate a face card into Napoleon's known void!
        if (!isT && voids[contract.nap]?.[c.suit]) {
          if (!face && !role && (trickNo > 0 || c.rank !== '2')) {
            let unseenSuitFaces = 0;
            const sIds = SUIT_RANK_IDS[c.suit];
            for (let r = 8; r <= 12; r++) {
              const id = sIds[r];
              if (seenIds?.has(id)) continue;
              let inMyHand = false;
              for (let k = 0; k < hand.length; k++) if (hand[k].id === id) { inMyHand = true; break; }
              if (!inMyHand) unseenSuitFaces++;
            }
            sc += (napPos <= 2 && unseenSuitFaces >= 1) ? 46 : (unseenSuitFaces >= 1 ? 14 : 4);
          } else if (face && !role) {
            sc -= 36;
          }
        }
        // 2. Attack Napoleon's weak / opposite-color side suits (never pull trumps for Napoleon!)
        if (!isNT && !isT && !face && !role && c.rank !== '2') {
          if (c.suit !== sameColor) sc += 18;
          else sc += 6;
        }
        // 3. Feed a confirmed Alliance teammate's void suit (natural cross-ruff, as long as Napoleon isn't also void!)
        if (!voids[contract.nap]?.[c.suit]) {
          for (let s = 0; s < 5; s++) {
            if (s !== seat && s !== contract.nap && isTeammateSeat(s) && voids[s]?.[c.suit] && !isT && !role) {
              sc += (face && !isMaster) ? 28 : 24;
              break;
            }
          }
        }
        // 4. Early short-suit void creation: if holding trumps + a non-face singleton/doubleton, create a ruffing void!
        if (!isNT && myTrumpCount >= 1 && trickNo <= 3 && !isT && !face && !role && c.rank !== '2') {
          if (suitCounts[c.suit] === 1) sc += 14;
          else if (suitCounts[c.suit] === 2) sc += 6;
        }
        // 5. Cash safe promoted side-suit masters (safe A, promoted K/Q) ONLY if Napoleon is NOT void there!
        //    In Closeout Mode (allyNeed === 1 or 2), cashing a guaranteed safe face master immediately seals the round!
        if (safeMaster && !isT && c.id !== '♠A') {
          const napVoid = !!voids[contract.nap]?.[c.suit];
          if (trickNo === 0 || !napVoid) {
            if (allyCloseout && face) {
              sc += allyNeed === 1 ? 48 : 34;
            } else {
              sc += 22;
            }
          } else {
            sc -= 36;
          }
        }
        // 6. Strong anti-trump-lead discipline: Alliance must NOT pull trumps for Napoleon!
        if (isT || (!isNT && isSameColorJFast(c, contract))) {
          sc -= (unseenTrumps > 0 && !napTrumpVoid) ? 68 : 14;
        }
        if (c.id === '♠A') {
          if (mightySafeNow) sc += allyCloseout ? (allyNeed === 1 ? 42 : 28) : 16;
          else sc -= 20;
        }
        if (!isT && !role && !isMaster && !voids[contract.nap]?.[c.suit] && trickNo >= 1 && trickNo <= 5 && ['10', 'J', 'Q'].includes(c.rank) && c.id !== '♥Q' && !aceVuln.vulnerable) {
          const touchAdjColor = hand.some(h => h.suit === c.suit && Math.abs((RANK_IDX[h.rank] ?? 0) - rIdx) === 1);
          const qTenAdjColor = (c.rank === 'Q' && hand.some(h => h.id === `${c.suit}10`)) || (c.rank === '10' && hand.some(h => h.id === `${c.suit}Q`));
          if (touchAdjColor) sc += 48;
          else if (qTenAdjColor || allyPressureFaceCount >= 2) sc += 44;
          else if (c.rank === '10' || c.rank === 'J' || suitCounts[c.suit] >= 3) sc += 36;
          else sc -= 14;
        } else {
          if (!isT && !face && !role && c.rank !== '2') sc += 8 - rIdx * 0.3;
          if (face && !isMaster && !role) sc -= 14;
          if (guardPlanGM && !isT && !role && !safeMaster && !voids[contract.nap]?.[c.suit]) {
            sc -= guardPlanGM.getShedPenalty(c, { isLead: true }) * 0.25;
          }
        }
      }

      if (sc > bestScore) {
        second = best; secondScore = bestScore;
        best = c; bestScore = sc;
      } else if (sc > secondScore) {
        second = c; secondScore = sc;
      }
    }

    if (rng && second !== best && bestScore - secondScore <= 3.0 && rng() < 0.05) return second;
    return best;
  }

  // ---- FOLLOW PLAY ----
  const trickHasMighty = trick.some(e => e.card.id === '♠A');
  const trickHasShadow = trick.some(e => e.card.id === '♥Q');

  // Hard tactical filters: never suicide ♠A onto ♥Q (except Deputy rescuing Napoleon's losing ♥Q), never kill teammate's ♠A with ♥Q, ALWAYS snipe enemy ♠A with ♥Q!
  const mightySaveGM = trickHasShadow && hasMighty && isDeputy && !avoidAllTake
    ? evaluateDeputyMightyOnNapShadow({
        seat,
        hand,
        legal,
        trick,
        trickNo,
        contract,
        points,
        allianceKittyPoints,
        voids,
        seenIds,
        playedCards: extraCtx?.playedCards,
        discardedKitty: extraCtx?.discardedKitty,
      })
    : null;
  if (mightySaveGM?.shouldActivateNow) {
    const mCard = legal.find(c => c.id === '♠A');
    if (mCard) return mCard;
  }
  let pool = legal;
  if (trickHasShadow && pool.length > 1 && !mightySaveGM?.allowCandidate) {
    const safe = pool.filter(c => c.id !== '♠A');
    if (safe.length) pool = safe;
  }
  if (trickHasMighty) {
    const mEntry = trick.find(e => e.card.id === '♠A')!;
    const yoro = pool.find(c => c.id === '♥Q');
    if (yoro) {
      if (!isTeammateSeat(mEntry.seat) && !avoidAllTake && !tryTrapAllTake) return yoro;
      if (isTeammateSeat(mEntry.seat) && pool.length > 1) {
        pool = pool.filter(c => c.id !== '♥Q');
      }
    }
  }
  pool = applyStrictFollowGuards({
    ...(extraCtx || {}),
    seat,
    hand,
    legal: pool,
    trick,
    trickNo,
    contract,
    points,
    allianceKittyPoints,
    voids,
    seenIds,
  }, pool);
  if (pool.length === 1) return pool[0];

  const ledSuit = trick[0].card.suit;
  const curW = winningEntryFast(contract, trickNo, trick, false)!;
  const curWinPow = cardPowerFast(contract, trickNo, curW.card, trick, false);
  const allyWinning = isTeammateSeat(curW.seat);
  let trickPts = 0;
  for (let i = 0; i < trick.length; i++) if (isFaceFast(trick[i].card)) trickPts++;
  const isLast = trick.length === 4;

  // Positional awareness relative to Napoleon & remaining seats behind us!
  const seatsBehind: number[] = [];
  for (let k = trick.length + 1; k < 5; k++) {
    seatsBehind.push((trick[0].seat + k) % 5);
  }
  const napYetToPlay = !onNapSide && seatsBehind.includes(contract.nap);
  const napAlreadyPlayed = !onNapSide && !napYetToPlay;
  const suspectedDeputyBehind = !onNapSide && seatsBehind.some(s => {
    if (!contract.solo && contract.revealedCall && s === contract.deputy) return true;
    if (!contract.solo && !contract.revealedCall && deputyProbs && deputyProbs[s] >= 0.42) return true;
    return false;
  });
  const allEnemiesPlayed = !onNapSide && napAlreadyPlayed && !suspectedDeputyBehind && (
    contract.solo ||
    !!contract.revealedCall ||
    (!!deputyProbs && seatsBehind.every(s => deputyProbs[s] < 0.22))
  );
  const napMayRuffBehind = napYetToPlay && !isNT && !!voids[contract.nap]?.[ledSuit];

  const followSuitCounts: Record<string, number> = { '♣': 0, '♦': 0, '♥': 0, '♠': 0 };
  let followMyTrumps = 0;
  for (let i = 0; i < hand.length; i++) {
    followSuitCounts[hand[i].suit]++;
    if (!isNT && hand[i].suit === trump) followMyTrumps++;
  }
  let followUnseenTrumpsCached = -1;
  const getFollowUnseenTrumps = () => {
    if (followUnseenTrumpsCached < 0) {
      followUnseenTrumpsCached = isNT ? 0 : countUnseenTrumpsFast(trump, hand, seenIds);
    }
    return followUnseenTrumpsCached;
  };

  // ---- EXACT SAME-2 VOID INTERACTION ENGINE (ANY SEAT 1..4!) ----
  // Fast zero-alloc pre-check: only invoke when trickNo > 0, trick actually contains `${ledSuit}2`, AND we are void in ledSuit!
  let trickHasLedTwo = false;
  if (trickNo > 0) {
    for (let i = 0; i < trick.length; i++) {
      if (trick[i].card.suit === ledSuit && trick[i].card.rank === '2') { trickHasLedTwo = true; break; }
    }
  }
  const isVoidInLedFast = pool.length > 0 && pool.every(c => c.suit !== ledSuit);
  let effectiveCurW = curW;
  let effectiveCurWinPow = curWinPow;
  let effectiveAllyWinning = allyWinning;
  if (trickHasLedTwo && isVoidInLedFast) {
    const sameTwoVoidInfo = analyzeSameTwoVoidInteraction({
      seat,
      pool,
      trick,
      trickNo,
      contract,
      isTeammateSeat,
      isLast,
      allEnemiesPlayed,
      avoidAllTake,
      tryTrapAllTake,
      mightyOut,
      followSuitCounts,
      myTrumpCount: followMyTrumps,
    });
    if (sameTwoVoidInfo.enemySameTwoActive && sameTwoVoidInfo.recommendedEnemyBreakCard) {
      return sameTwoVoidInfo.recommendedEnemyBreakCard;
    }
    if (curW.card.rank === '2' && curW.card.suit === ledSuit && trickNo > 0) {
      const postW = winningEntryFast(contract, trickNo, trick, true)!;
      effectiveCurW = postW;
      effectiveCurWinPow = cardPowerFast(contract, trickNo, postW.card, trick, true);
      effectiveAllyWinning = sameTwoVoidInfo.allySameTwoSelfDestruct
        ? !sameTwoVoidInfo.resurrectsEnemyWinner
        : isTeammateSeat(postW.seat);
    }
  }

  // Partition winning vs non-winning candidates
  const nearCritPreGM = computeNearCriticalTrailingFaces({
    contract,
    seat,
    points,
    allianceKittyPoints,
    trickPts,
    seatsBehindCount: seatsBehind.length,
    trickNo,
  });
  const allyMarginGM = nearCritPreGM.allyMargin;
  const mustWinStrictPreGM = onNapSide && !effectiveAllyWinning && !avoidAllTake && nearCritPreGM.mustWinCritical;
  let cheapestWin: Card | null = null;
  let cheapestWinCost = Infinity;
  let cheapestWinPow = -1;
  let cheapestWinOverruffBlocked = false;
  let bestFaceWin: Card | null = null;
  let bestFaceWinCost = Infinity;
  let bestNonAceFaceWin: Card | null = null;
  let bestNonAceFaceWinCost = Infinity;
  let winningCallCard: Card | null = null;
  let strongPosWin: Card | null = null; // High enough winner when Napoleon sits behind!
  let strongPosWinCost = Infinity;
  let bestNonWinSafe: Card | null = null;
  let bestNonWinSafeScore = Infinity;
  let bestFeedFace: Card | null = null;
  let bestFeedRank = -1;
  let bestClinchFeedFace: Card | null = null;
  let bestClinchFeedScore = -Infinity;

  // Check if enemy behind can still hold ♠A (for ♥Q guard discipline when ♥ is led)
  const enemyMightyBehind = ledSuit === '♥' && hasShadow && !mightyOut && canEnemyHoldMightyBehind({
    seat,
    hand,
    trick,
    voids,
    seenIds,
    isTeammateSeat,
  });
  const myNextLeadPosScore = computeNextLeadPositionScore(seat, contract, onNapSide, trickNo);

  // Exact Same-2 hunting check for followers (seats 2, 3, 4, 5):
  // Only evaluate if trickNo > 0 AND we actually hold `${ledSuit}2` in pool!
  let sameTwoViableBehind = false;
  if (trickNo > 0) {
    let holdsLedTwo = false;
    for (let i = 0; i < pool.length; i++) {
      if (pool[i].suit === ledSuit && pool[i].rank === '2') { holdsLedTwo = true; break; }
    }
    if (holdsLedTwo) {
      let trickAllSameSuit = true;
      for (let i = 0; i < trick.length; i++) {
        if (trick[i].card.suit !== ledSuit) { trickAllSameSuit = false; break; }
      }
      if (trickAllSameSuit) {
        if (isLast) {
          sameTwoViableBehind = true;
        } else {
          let anyBehindVoid = false;
          for (let i = 0; i < seatsBehind.length; i++) {
            if (voids[seatsBehind[i]]?.[ledSuit]) { anyBehindVoid = true; break; }
          }
          if (!anyBehindVoid) {
            let unseenLed = seenIds
              ? countUnseenInSuitFast(ledSuit, hand, seenIds)
              : (13 - followSuitCounts[ledSuit]);
            for (let i = 0; i < trick.length; i++) {
              if (trick[i].card.suit === ledSuit && (!seenIds || !seenIds.has(trick[i].card.id))) unseenLed--;
            }
            sameTwoViableBehind = unseenLed >= seatsBehind.length;
          }
        }
      }
    }
  }

  let cheapestAceVuln: { vulnerable: boolean; firstRound: boolean; unseenSuit: number } = NOT_VULNERABLE_ACE;

  // Lazy per-suit runout protection cache for off-suit discards (zero cost on follow-suit tricks!):
  // Prevents casually discarding length cards from a 4-5 card establishable runout suit (e.g. ♣4 from ♣A,K,10,7,4)
  // when dead short-suit spots are available to pitch instead!
  const isVoidInLed = pool.length > 1 && isVoidInLedFast;
  const discardRunoutProtect: Partial<Record<Suit, number>> = {};
  if (!fastRollout && isVoidInLed && hand.length >= 3) {
    const sloughSeatCounts = [hand.length, hand.length, hand.length, hand.length, hand.length];
    const sloughSeen = seenIds || new Set<string>();
    const unseenTNow = isNT ? 0 : countUnseenTrumpsFast(trump, hand, seenIds);
    for (const s of SUITS) {
      if (followSuitCounts[s] < 3) continue;
      if (!isNT && s !== trump && unseenTNow >= 4) continue;
      const run = computeSuitRunoutCombos({
        suit: s,
        mySeat: seat,
        hand,
        seenIds: sloughSeen,
        voids,
        seatHandCounts: sloughSeatCounts,
        trickNo,
        isNT,
        kittyUnseenCount: 0,
        trumpSuit: isNT ? null : (trump as Suit),
        unseenTrumps: unseenTNow,
        skipDetails: true,
      });
      if (run.effectiveRunoutWins >= 2.0) {
        discardRunoutProtect[s] = Math.round(run.effectiveRunoutWins * 14);
      }
    }
  }

  // Only allocate reusable testTrick buffer in the ~2% case where trick contains ledSuit's `2`
  let testEntry: TrickEntry | null = null;
  let testTrick: TrickEntry[] | null = null;
  const testTrickIncomplete = trick.length + 1 < 5;
  if (trickHasLedTwo) {
    testEntry = { seat, card: pool[0] };
    testTrick = trick.slice();
    testTrick.push(testEntry);
  }

  const nonWinningPoolGM: Card[] = [];

  for (let i = 0; i < pool.length; i++) {
    const c = pool[i];
    const rIdx = RANK_IDX[c.rank] ?? 0;
    const isT = !isNT && c.suit === trump;
    const isLiveSameTwoPlay = sameTwoViableBehind && c.suit === ledSuit && c.rank === '2';
    let beats: boolean;
    if (!trickHasLedTwo) {
      let myPow: number;
      if (trickHasMighty && c.id === '♥Q') myPow = 10000;
      else if (c.id === '♠A') myPow = 9000;
      else if (!isNT && c.rank === 'J' && c.suit === trump) myPow = 8000;
      else if (!isNT && c.rank === 'J' && c.suit === sameColor) myPow = 7000;
      else if (isLiveSameTwoPlay) myPow = 6000;
      else if (isT) myPow = 5000 + rIdx;
      else if (c.suit === ledSuit) myPow = 3000 + rIdx;
      else myPow = 1000 + rIdx;
      beats = (c.id === '♠A' && trickHasShadow)
        ? (!!mightySaveGM?.allowCandidate && !effectiveAllyWinning)
        : (myPow > effectiveCurWinPow);
    } else {
      testEntry!.card = c;
      const testWinner = winningEntryFast(contract, trickNo, testTrick!, false);
      beats = (c.id === '♠A' && trickHasShadow)
        ? (!!mightySaveGM?.allowCandidate && !effectiveAllyWinning && testWinner?.seat === contract.nap)
        : (testWinner?.seat === seat);
    }
    const role = isRoleCardFast(c, contract);
    const face = isFaceFast(c);
    const isMaster = !role && (!fastRollout || face || rIdx >= 7 || hand.length <= 4) && isHighestUnseenInSuitFast(c, hand, seenIds);
    const aceVuln = (isMaster && face && c.id !== '♠A' && (c.rank === 'A' || !fastRollout))
      ? isMasterVulnerableToSameTwo(c, seat, hand, trick, trickNo, contract, voids, seenIds)
      : NOT_VULNERABLE_ACE;

    if (beats) {
      if (isDeputy && !contract.revealedCall && contract.call && c.id === contract.call.id) winningCallCard = c;
      let cost = 40 + rIdx * 3 - (face ? 8 : 0);
      let overruffBlocked = false;
      if (c.id === '♠A') cost = (mightySafeNow || !!mightySaveGM?.allowCandidate) ? 860 : (880 + Math.round(behindHeartQ.enemyBehindRisk * 260));
      else if (c.id === '♥Q') cost = mightyOut ? 220 : (enemyMightyBehind ? 1120 : 980);
      else if (isTrumpJFast(c, contract)) cost = 830;
      else if (isSameColorJFast(c, contract)) cost = 800;
      else if (isLiveSameTwoPlay) {
        cost = (!effectiveAllyWinning && effectiveCurW.card.rank === 'A' && effectiveCurW.card.id !== '♠A')
          ? 85
          : (!effectiveAllyWinning && trickPts >= 2) ? 140
          : (!effectiveAllyWinning && trickPts >= 1 && (isLast || allEnemiesPlayed)) ? 170
          : 360;
      }
      else if (c.rank === '2') cost = 350;
      else if (isT) cost = 190 + rIdx * 5 - (face ? 6 : 0);
      // Penalize exposing a non-♠A Ace or promoted master (K/Q) to Same-2 behind us in 2nd/3rd/4th seat!
      if (aceVuln.vulnerable) {
        cost += aceVuln.firstRound ? 640 : 340;
      }
      // Color Overruff Seat-Order Filter: don't waste 裏J / trumpA / trumpK on a <=2pt trick right before Napoleon's higher trump!
      if (!fastRollout && !isNT && !effectiveAllyWinning && trickPts <= 2 && effectiveCurWinPow >= 5000 && effectiveCurWinPow < 9000 && seatsBehind.length > 0 && (isT || role)) {
        const overruff = evaluateColorOverruffRisk({
          card: c,
          seat,
          hand,
          trick,
          contract,
          curWinPow: effectiveCurWinPow,
          allyWinning: effectiveAllyWinning,
          trickPts,
          voids,
          seenIds,
          seatsBehind,
          isTeammateSeat,
          onNapSide,
        });
        if (overruff.overruffPenalty > 0) {
          cost += overruff.overruffPenalty;
          if (overruff.overruffPenalty >= 360) overruffBlocked = true;
        }
      }
      // Napoleon-Aware Secret Deputy Stealth Reveal: stay stealth if Napoleon sits behind & can win/ruff himself (except 17-20 high bids)!
      // Note: at 17-20 bids, safe reveals are already returned by `shouldDeputyRevealCalledCard17Plus`, so reaching here means
      // turn-rotation risk was too high to force-reveal!
      if (isDeputy && !contract.revealedCall && contract.call && c.id === contract.call.id) {
        const napStrongHoldGM = isNapStrongLeadHold({
          contract,
          trick,
          trickNo,
          allyWinning: effectiveAllyWinning,
          curWinSeat: effectiveCurW.seat,
          seatsBehind,
          voids,
          seenIds,
          playedCards: extraCtx?.playedCards,
          discardedKitty: extraCtx?.discardedKitty,
          hand,
        });
        const isFirstRoundCallSuitGM =
          c.suit === ledSuit &&
          (trickNo === 0 || !hasSuitBeenLedPrior(
            {
              seat,
              hand,
              trick,
              trickNo,
              contract,
              playedCards: extraCtx?.playedCards,
              discardedKitty: extraCtx?.discardedKitty,
              roundTricks: extraCtx?.roundTricks,
              priorLedSuits: extraCtx?.priorLedSuits,
              seenIds,
            } as unknown as Parameters<typeof hasSuitBeenLedPrior>[0],
            c.suit,
          ));
        const isZeroPtFourFiveCallGM = trick.length >= 3 && trickPts === 0 && c.suit === ledSuit && !mustWinStrictPreGM;
        const isTwoThreeCallGM = !napStrongHoldGM && isFirstRoundCallSuitGM && trick.length <= 2 && (contract.num >= 17 || face || role);
        if (napStrongHoldGM) {
          cost += 260;
        } else if (isZeroPtFourFiveCallGM) {
          cost += 220;
        } else if (isTwoThreeCallGM) {
          cost -= 180;
        } else if (contract.num >= 17) {
          cost += effectiveAllyWinning ? 320 : (mustWinStrictPreGM ? -180 : (trickPts >= 2 ? 0 : 180));
        } else {
          const otherNonWinFaceGM = pool
            .filter(x => x.id !== c.id)
            .every(x => isFaceFast(x) || isRoleCardFast(x, contract));
          cost += evaluateSecretDeputyRevealCost({
            contract,
            trick,
            trickNo,
            trickPts,
            curWinPow: effectiveCurWinPow,
            allyWinning: effectiveAllyWinning,
            seatsBehind,
            voids,
            unseenTrumps: getFollowUnseenTrumps(),
            mustWinCritical: mustWinStrictPreGM,
            points,
            allianceKittyPoints,
            seat,
            nonWinMustDonateFace: otherNonWinFaceGM,
            napStrongLeadHold: napStrongHoldGM,
            isFirstRoundCallSuit: isFirstRoundCallSuitGM,
            hand,
            seenIds,
            playedCards: extraCtx?.playedCards,
            discardedKitty: extraCtx?.discardedKitty,
            curWinSeat: effectiveCurW.seat,
          });
        }
      }
      // Next-Trick Lead-Seat Tempo Geometry (favor taking lead from Napoleon's 上家, discourage from 下家 on cheap tricks!)
      if (!onNapSide && !effectiveAllyWinning && trickPts <= 1 && cost < 650) {
        cost -= myNextLeadPosScore * 1.8;
      }
      if (cost < cheapestWinCost) {
        cheapestWinCost = cost;
        cheapestWin = c;
        cheapestWinPow = (c.id === '♥Q' && trickHasMighty) ? 10000 : (c.id === '♠A') ? 9000 : (!isNT && c.rank === 'J' && c.suit === trump) ? 8000 : (!isNT && c.rank === 'J' && c.suit === sameColor) ? 7000 : isLiveSameTwoPlay ? 6000 : isT ? (5000 + rIdx) : (c.suit === ledSuit ? (3000 + rIdx) : (1000 + rIdx));
        cheapestAceVuln = aceVuln;
        cheapestWinOverruffBlocked = overruffBlocked;
      }
      if (face && !role && !aceVuln.vulnerable && cost < bestFaceWinCost) { bestFaceWinCost = cost; bestFaceWin = c; }
      if (face && !role && c.rank !== 'A' && !aceVuln.vulnerable && cost < bestNonAceFaceWinCost) { bestNonAceFaceWinCost = cost; bestNonAceFaceWin = c; }
      if (!onNapSide && napYetToPlay && trickPts >= 1 && !role && !aceVuln.vulnerable && cost < strongPosWinCost) {
        if (isMaster || isT || isLiveSameTwoPlay) {
          strongPosWinCost = cost;
          strongPosWin = c;
        }
      }
    } else {
      nonWinningPoolGM.push(c);
      const unseenInSuit = (face && seenIds) ? countUnseenInSuitFast(c.suit, hand, seenIds) : 4;
      let liveTwoKeepGM = 0;
      if (c.rank === '2' && trickNo < 8) {
        const sIds = SUIT_RANK_IDS[c.suit];
        for (let r = 8; r <= 12; r++) {
          if (!hand.some(h => h.id === sIds[r]) && !seenIds?.has(sIds[r])) { liveTwoKeepGM = 45; break; }
        }
      }
      let dumpScore = (role ? 850 : 0) + (face ? 260 : 0) + (isMaster ? 140 : 0) + liveTwoKeepGM + (isT ? 75 : 0) + rIdx;
      // Protect Napoleon's mid-game reserved loser card from being discarded prematurely!
      if (reservedLoserCardId && c.id === reservedLoserCardId && !avoidAllTake) {
        dumpScore += 280;
      }
      // High Ace Retention Value: keeping live Aces preserves trick-winning power, lead/tempo control,
      // stops enemy K/Q/J/10 runouts, and becomes Same-2-immune once voids form late!
      if (c.rank === 'A' && c.id !== '♠A') {
        const twoId = SUIT_RANK_IDS[c.suit][0];
        let twoSafe = !!seenIds?.has(twoId);
        if (!twoSafe) {
          for (let hIdx = 0; hIdx < hand.length; hIdx++) if (hand[hIdx].id === twoId) { twoSafe = true; break; }
        }
        dumpScore += 360 + (isT ? 120 : 0) + (twoSafe ? 80 : 0);
      } else if (isMaster && face && unseenInSuit >= 1) {
        dumpScore += 110;
      }
      if (c.id === '♥Q' && !mightyOut) dumpScore += enemyMightyBehind ? 720 : 520;
      // Sole-guard ♥ protection: when holding ♥Q + 1 guard ♥ while ♠A is unseen, strongly protect the guard on off-suit discards!
      // Conversely, when ♥ IS led and an enemy behind may hold ♠A, prefer shedding the guard ♥ over exposing ♥Q!
      if (hasShadow && !mightyOut && c.suit === '♥' && c.id !== '♥Q') {
        if (ledSuit !== '♥' && followSuitCounts['♥'] === 2) {
          dumpScore += 320;
        } else if (ledSuit === '♥' && enemyMightyBehind) {
          dumpScore -= 40;
        }
      }
      // Smart Void-Creation on off-suit discard: shed a singleton non-face side card to create a ruffing void!
      if (!isNT && c.suit !== ledSuit && !isT && !face && !role && c.rank !== '2' && followMyTrumps >= 1 && trickNo <= 6) {
        if (followSuitCounts[c.suit] === 1) dumpScore -= 18;
        else if (followSuitCounts[c.suit] === 2) dumpScore -= 6;
      }
      if (isNT && ntWinnerIds && ntWinnerIds.has(c.id)) dumpScore += 190;
      if (isNT && ntWinnerSuits && ntWinnerSuits.has(c.suit)) dumpScore += 22;
      if (isNT && isDeputy && !isNap && isVoidInLed && napSuitScores) {
        const nScFollow = napSuitScores[c.suit] ?? 0;
        if (nScFollow >= 40) dumpScore += 45;
        else if (nScFollow <= -25) dumpScore -= 25;
      }
      if (isVoidInLed && discardRunoutProtect[c.suit]) dumpScore += discardRunoutProtect[c.suit]!;
      if (guardPlanGM) {
        dumpScore += guardPlanGM.getShedPenalty(c, { isOffSuitDiscard: isVoidInLedFast, trickLedSuit: ledSuit });
      }
      if (dumpScore < bestNonWinSafeScore) { bestNonWinSafeScore = dumpScore; bestNonWinSafe = c; }

      if (face && !role && !(c.id === '♥Q' && !mightyOut)) {
        const hasNextTrickGM = hand.length >= 2 && trickNo <= 8;
        const isLiveAce = c.rank === 'A' && hasNextTrickGM;
        const napVoidSuit = !onNapSide && !isT && !!voids[contract.nap]?.[c.suit];
        const isLivePromotedMaster = isMaster && !napVoidSuit && hasNextTrickGM;
        const protectAllianceTrumpQGM =
          !onNapSide &&
          getFollowUnseenTrumps() >= 1 &&
          c.rank === 'Q' &&
          followSuitCounts[c.suit] >= 2 &&
          effectiveCurWinPow < 7000 &&
          !isLast &&
          !allEnemiesPlayed;
        const isProtectedTrumpWinner = !isNT && isT && hasNextTrickGM && (
          c.rank === 'K' ||
          isMaster ||
          protectAllianceTrumpQGM
        );
        const napVoidDanger = napVoidSuit ? 14 : 0;
        const nonTrumpPref = !isT ? 8 : 0;
        const singletonLoser = ((!isMaster || napVoidSuit) && followSuitCounts[c.suit] === 1) ? 6 : 0;
        const guardedKKeep = (!isMaster && !napVoidSuit && c.rank === 'K' && followSuitCounts[c.suit] >= 2 && unseenInSuit >= 2) ? -4 : 0;
        const evFeedScore = ((isMaster && !napVoidSuit) ? 4 : 24) + napVoidDanger + nonTrumpPref + singletonLoser + guardedKKeep + (12 - rIdx) * 0.2;

        if (!isLiveAce && !isLivePromotedMaster && !isProtectedTrumpWinner) {
          if (evFeedScore > bestFeedRank) { bestFeedRank = evFeedScore; bestFeedFace = c; }
        }
        const clinchScore = (isLiveAce ? -50 : ((isLivePromotedMaster || isProtectedTrumpWinner) ? -20 : 20)) + evFeedScore;
        if (clinchScore > bestClinchFeedScore) { bestClinchFeedScore = clinchScore; bestClinchFeedFace = c; }
      }
    }
  }

  // Case 0: Alliance 20pt All-Take Trap -> feed Napoleon to force 20pt bust, duck if we would win!
  if (tryTrapAllTake) {
    if (!effectiveAllyWinning && bestFeedFace) return bestFeedFace;
    if (bestNonWinSafe) return bestNonWinSafe;
  }

  // Case 1: All-take avoidance (Napoleon side) -> cut middle card among non-winners to preserve faces & low cards!
  if (avoidAllTake && (trickPts > 0 || !effectiveAllyWinning) && (nonWinningPoolGM.length > 0 || bestNonWinSafe)) {
    return chooseAllTakeMiddleCard(nonWinningPoolGM, contract, trickNo) || bestNonWinSafe!;
  }

  const highBidNapSide = onNapSide && contract.num >= 17;

  // Unified Deputy Call Reveal (all contracts 2nd/3rd seat on 1st round of callSuit; 17+ 4th/5th seat >=1pt; 4th/5th seat 0pt passes; respects Nap strong lead hold)
  if (isDeputy && !contract.revealedCall && contract.call && !avoidAllTake) {
    const mustCall17GM = shouldDeputyRevealCalledCard17Plus(
      {
        seat,
        hand,
        legal: pool,
        trick,
        trickNo,
        contract,
        voids,
        points,
        allianceKittyPoints,
        seenIds,
        playedCards: extraCtx?.playedCards,
        discardedKitty: extraCtx?.discardedKitty,
        roundTricks: extraCtx?.roundTricks,
        priorLedSuits: extraCtx?.priorLedSuits,
      } as unknown as Parameters<typeof shouldDeputyRevealCalledCard17Plus>[0],
      pool,
    );
    if (mustCall17GM) return mustCall17GM;
  }

  // Case 2: Confirmed teammate currently winning -> NEVER steal locked win (especially Napoleon's 上家 lead!); concentrate loser faces when safe!
  // Exception: late endgame (last 2-3 tricks) when Deputy/Nap-side safely cashes ♠A to escape future ♥Q snipe.
  if (effectiveAllyWinning) {
    if (onNapSide && !avoidAllTake && trickNo >= 6 && hand.length <= 4 && hasMighty && !shadowOut && !trickHasShadow) {
      const mightyEscapeGM = evaluateDeputyMightyEscapeOnAllyWin({
        seat,
        hand,
        legal: pool,
        trick,
        trickNo,
        contract,
        points,
        allianceKittyPoints,
        voids,
        seenIds,
      });
      if (mightyEscapeGM.shouldOvertakeNow) {
        const mCard = pool.find(c => c.id === '♠A');
        if (mCard) return mCard;
      }
    }
    const curWIsMaster = !isRoleCardFast(effectiveCurW.card, contract) && isHighestUnseenInSuitFast(effectiveCurW.card, hand, seenIds);

    const enemiesCanBeat =
      (!onNapSide && !allEnemiesPlayed && (napMayRuffBehind || (napYetToPlay && effectiveCurWinPow < 5000 && !curWIsMaster) || suspectedDeputyBehind));
    const sameTwoFeedGM = evaluateSameTwoAllyFeed({
      contract,
      trick,
      trickNo,
      curWinCard: effectiveCurW.card,
      hand,
      legal: pool,
      voids,
      seenIds,
      playedCards: extraCtx?.playedCards,
      discardedKitty: extraCtx?.discardedKitty,
      seatsBehind,
      onNapSide,
      allEnemiesPlayed,
    });
    const isProvSameTwoGM = sameTwoFeedGM.isLiveSameTwoWin && !isLast;
    const sameTwoFeedGMOK = !isProvSameTwoGM || (
      bestFeedFace?.rank === 'K'
        ? sameTwoFeedGM.safeToFeedKingOnSameTwo
        : sameTwoFeedGM.safeToFeedOnSameTwo
    );
    const depFeedToNapGM =
      isDeputy &&
      effectiveCurW.seat === contract.nap &&
      (
        curWIsMaster ||
        (effectiveCurWinPow >= 5000 && (trick.length >= 2 || effectiveCurWinPow >= 5010)) ||
        (trick.length >= 2 && effectiveCurWinPow >= 3010) ||
        (trick.length === 1 && effectiveCurWinPow >= 3012 && isVoidInLedFast) ||
        (trick.length >= 3 && effectiveCurWinPow >= 3008)
      );
    const safeToFeed =
      isLast ||
      (sameTwoFeedGMOK && (
        sameTwoFeedGM.safeToFeedOnSameTwo ||
        allEnemiesPlayed ||
        effectiveCurWinPow >= 9000 ||
        (effectiveCurWinPow >= 8000 && (mightyOut || highBidNapSide || trick.length >= 2)) ||
        effectiveCurWinPow >= 7000 ||
        depFeedToNapGM ||
        (effectiveCurWinPow >= 5000 && (trick.length >= 3 || napAlreadyPlayed || (!onNapSide && !napMayRuffBehind))) ||
        (effectiveCurW.card.id === '♠A' && mightySafeNow) ||
        (!onNapSide && !napMayRuffBehind && (
          curWIsMaster ||
          (napAlreadyPlayed && (!suspectedDeputyBehind || effectiveCurWinPow >= 3006 || trick.length >= 2)) ||
          (trick.length >= 2 && (effectiveCurWinPow >= 3008 || (effectiveCurW.seat !== contract.nap && effectiveCurWinPow >= 3007 && !suspectedDeputyBehind))) ||
          (trick.length === 1 && effectiveCurWinPow >= 3011 && !suspectedDeputyBehind)
        )) ||
        (!enemiesCanBeat && effectiveCurWinPow >= 5000 && trick.length >= 2)
      ));
    const mightyOutOrHeld = mightyOut || hasMighty;
    const hqOutOrHeld = shadowOut || trickHasShadow;
    const lockedForClinchGM =
      isLast ||
      (!isProvSameTwoGM && (
        allEnemiesPlayed ||
        (effectiveCurWinPow >= 9000 && hqOutOrHeld) ||
        (effectiveCurWinPow >= 7000 && mightyOutOrHeld) ||
        (!onNapSide && !napMayRuffBehind && !suspectedDeputyBehind && curWIsMaster && (effectiveCurWinPow >= 5000 || trick.length >= 2))
      ));
    const smearClinchesWin = !onNapSide && safeToFeed && allyNeed > 0 && trickPts < allyNeed && (trickPts + 1) >= allyNeed;
    const napSmearClinchesWin = onNapSide && safeToFeed && napNeed > 0 && trickPts < napNeed && (trickPts + 1) >= napNeed && (contract.num === 20 || allyPts >= 1);
    if ((smearClinchesWin || napSmearClinchesWin) && bestFeedFace) {
      return bestFeedFace;
    }
    if ((smearClinchesWin || napSmearClinchesWin) && lockedForClinchGM && bestClinchFeedFace) {
      return bestClinchFeedFace;
    }
    if (safeToFeed && bestFeedFace && !avoidAllTake) return bestFeedFace;
    if (!onNapSide && !avoidAllTake && !cheapestWinOverruffBlocked && trickNo <= 5 && !isLast && !napAlreadyPlayed && effectiveCurWinPow < 3011 && !curWIsMaster && bestNonAceFaceWin && bestNonAceFaceWinCost < 260 && ['10', 'J', 'Q'].includes(bestNonAceFaceWin.rank) && (isNT || bestNonAceFaceWin.suit !== trump)) {
      return bestNonAceFaceWin;
    }
    if (!onNapSide && !avoidAllTake && trickNo <= 5 && napAlreadyPlayed && !napMayRuffBehind && effectiveCurWinPow >= 3008 && bestFeedFace && ['10', 'J'].includes(bestFeedFace.rank) && (isNT || bestFeedFace.suit !== trump)) {
      return bestFeedFace;
    }
    if (bestNonWinSafe) return bestNonWinSafe;
    return cheapestWin || pool[0];
  }

  // Unrevealed Alliance Bayesian Ally Feed (requires deputyProbs; leaves undefined-belief uncertainty test intact)
  if (
    !onNapSide &&
    !contract.revealedCall &&
    !!deputyProbs &&
    effectiveCurW.seat !== contract.nap &&
    !napMayRuffBehind &&
    !avoidAllTake
  ) {
    const curWIsMaster = !isRoleCardFast(effectiveCurW.card, contract) && isHighestUnseenInSuitFast(effectiveCurW.card, hand, seenIds);
    const depProbW = deputyProbs[effectiveCurW.seat];
    const sameTwoBayesGM = evaluateSameTwoAllyFeed({
      contract,
      trick,
      trickNo,
      curWinCard: effectiveCurW.card,
      hand,
      legal: pool,
      voids,
      seenIds,
      playedCards: extraCtx?.playedCards,
      discardedKitty: extraCtx?.discardedKitty,
      seatsBehind,
      onNapSide,
      allEnemiesPlayed,
    });
    const isProvSameTwoBayesGM = sameTwoBayesGM.isLiveSameTwoWin && !isLast;
    const sameTwoBayesGMOK = !isProvSameTwoBayesGM || (
      bestFeedFace?.rank === 'K'
        ? sameTwoBayesGM.safeToFeedKingOnSameTwo
        : sameTwoBayesGM.safeToFeedOnSameTwo
    );
    const allowConfidentOrPostNapGM =
      (depProbW <= 0.36 && !suspectedDeputyBehind) ||
      (depProbW <= 0.38 && (sameTwoBayesGM.safeToFeedOnSameTwo || napAlreadyPlayed || curWIsMaster || effectiveCurWinPow >= 7000) && !!bestFeedFace && ['10', 'J', 'Q'].includes(bestFeedFace.rank)) ||
      (trickNo <= 5 && depProbW <= 0.42 && (napAlreadyPlayed || curWIsMaster) && !!bestFeedFace && ['10', 'J', 'Q'].includes(bestFeedFace.rank));
    const likelySafeAllyWin =
      isLast ||
      (sameTwoBayesGM.isLiveSameTwoWin && sameTwoBayesGMOK) ||
      (!isProvSameTwoBayesGM && (
        napAlreadyPlayed ||
        curWIsMaster ||
        effectiveCurWinPow >= 5000 ||
        (trick.length >= 2 && effectiveCurWinPow >= 3006) ||
        (trick.length === 1 && effectiveCurWinPow >= 3009)
      ));
    if (allowConfidentOrPostNapGM && likelySafeAllyWin && sameTwoBayesGMOK && bestFeedFace && bestFeedFace.rank !== 'A' && (isNT || bestFeedFace.suit !== trump)) {
      if (depProbW < 0.28 || bestFeedFace.rank !== 'K' || isLast || napAlreadyPlayed || sameTwoBayesGM.safeToFeedKingOnSameTwo || !!voids[contract.nap]?.[bestFeedFace.suit]) {
        return bestFeedFace;
      }
    }
  }

  // Case 3: Enemy winning
  if (cheapestWin) {
    const nonWinIsFace = !bestNonWinSafe || isFaceFast(bestNonWinSafe) || isRoleCardFast(bestNonWinSafe, contract);
    const mustWinCriticalGM =
      onNapSide &&
      !effectiveAllyWinning &&
      !avoidAllTake &&
      computeNearCriticalTrailingFaces({
        contract,
        seat,
        points,
        allianceKittyPoints,
        trickPts,
        seatsBehindCount: seatsBehind.length,
        nonWinMustDonateFace: nonWinIsFace,
        trickNo,
      }).mustWinCritical;

    if (mustWinCriticalGM) {
      // Losing this trick immediately defeats Napoleon's contract ("その周落としたら負け").
      // If enemies sit behind, play the CHEAPEST GUARANTEED winner (NT/side master < 切札master < 裏J < 正J < ♠A) rather than ducking or burning higher role cards!
      const enemiesBehindNonNap = seatsBehind.filter(s => !isTeammateSeat(s));
      if (enemiesBehindNonNap.length > 0) {
        const trumpJAccounted = !isNT && (hand.some(h => isTrumpJFast(h, contract)) || !!seenIds?.has(`${trump}J`));
        const sameColorJAccounted = !isNT && !!sameColor && (hand.some(h => isSameColorJFast(h, contract)) || !!seenIds?.has(`${sameColor}J`));
        const unseenTrumpsZeroGM = isNT || (getFollowUnseenTrumps() === 0 && sameColorJAccounted);
        const enemiesBehindVoidTrumpGM = !isNT && sameColorJAccounted && enemiesBehindNonNap.every(s => !!voids[s]?.[trump]);
        const allTrumpsAccountedGM = unseenTrumpsZeroGM || enemiesBehindVoidTrumpGM;
        const trickAllSameLedGM = trick.every(t => t.card.suit === ledSuit);
        const sameTwoOutOrVoidGM = (c: Card): boolean => {
          if (trickNo === 0 || !trickAllSameLedGM || c.suit !== ledSuit || c.rank === '2') return true;
          if (hand.some(h => h.id === `${c.suit}2`) || !!seenIds?.has(`${c.suit}2`)) return true;
          return enemiesBehindNonNap.every(s => !!voids[s]?.[c.suit]);
        };
        let bestGuaranteedGM: Card | null = null;
        let bestGuaranteedPowGM = Infinity;
        let fallbackSolidGM: Card | null = null;
        let fallbackPowGM = Infinity;
        for (let i = 0; i < pool.length; i++) {
          const c = pool[i];
          if (trickHasShadow && c.id === '♠A' && !mightySaveGM?.allowCandidate) continue;
          const cTest = trickHasLedTwo ? [...trick, { seat, card: c }] : null;
          const cPow = trickHasLedTwo
            ? cardPowerFast(contract, trickNo, c, cTest!, cTest!.length < 5)
            : ((c.id === '♥Q' && trickHasMighty) ? 10000 : (c.id === '♠A') ? 9000 : (!isNT && c.rank === 'J' && c.suit === trump) ? 8000 : (!isNT && c.rank === 'J' && c.suit === sameColor) ? 7000 : (!isNT && c.suit === trump) ? (5000 + (RANK_IDX[c.rank] ?? 0)) : (c.suit === ledSuit ? (3000 + (RANK_IDX[c.rank] ?? 0)) : (1000 + (RANK_IDX[c.rank] ?? 0))));
          const cBeats = (c.id === '♠A' && trickHasShadow)
            ? (!!mightySaveGM?.allowCandidate && !effectiveAllyWinning)
            : (cPow > effectiveCurWinPow);
          if (!cBeats) continue;

          let guaranteed = false;
          if (trickHasMighty && c.id === '♥Q') guaranteed = !trickHasShadow;
          else if (c.id === '♠A') guaranteed = (!trickHasShadow && mightySafeNow) || !!mightySaveGM?.allowCandidate;
          else if (!isNT && c.rank === 'J' && c.suit === trump) guaranteed = true;
          else if (!isNT && c.rank === 'J' && c.suit === sameColor) guaranteed = trumpJAccounted;
          else if (!isNT && c.suit === trump) {
            guaranteed = trumpJAccounted && sameColorJAccounted && isHighestUnseenInSuitFast(c, hand, seenIds) && sameTwoOutOrVoidGM(c);
          } else if (c.suit === ledSuit && c.rank !== '2' && c.id !== '♥Q') {
            guaranteed = (isNT || allTrumpsAccountedGM) && isHighestUnseenInSuitFast(c, hand, seenIds) && sameTwoOutOrVoidGM(c);
          }
          if (guaranteed) {
            if (cPow < bestGuaranteedPowGM) { bestGuaranteedPowGM = cPow; bestGuaranteedGM = c; }
          } else if (c.id !== '♥Q') {
            const isFallbackRole =
              (!isNT && c.rank === 'J' && c.suit === sameColor) ||
              (c.id === '♠A' && (cheapestWinPow < 5000 || !!mightySaveGM?.allowCandidate));
            if (isFallbackRole && cPow < fallbackPowGM) { fallbackPowGM = cPow; fallbackSolidGM = c; }
          }
        }
        if (bestGuaranteedGM) return bestGuaranteedGM;
        if (cheapestWinPow < 7000 && fallbackSolidGM) return fallbackSolidGM;
      }
      return cheapestWin;
    }

    // Immediate CONTRACT CLINCH! Spend ANY safe winning card right now to seal victory!
    const clinchesNow = onNapSide
      ? (napNeed > 0 && napNeed <= trickPts + (isFaceFast(cheapestWin) ? 1 : 0) && (contract.num === 20 || allyPts >= 1))
      : (allyNeed > 0 && allyNeed <= trickPts + (isFaceFast(cheapestWin) ? 1 : 0));
    if (clinchesNow && !avoidAllTake && !(cheapestAceVuln.vulnerable && cheapestAceVuln.firstRound && bestNonWinSafe && !isFaceFast(bestNonWinSafe))) {
      if (isLast && bestFaceWin && bestFaceWinCost < 400) return bestFaceWin;
      return cheapestWin;
    }

    // NT Mighty discipline (uses exact behind-seats-only ♥Q safety!)
    const highBidNTMightyOverride = highBidNapSide && (trickPts >= 1 || (!contract.revealedCall && contract.call?.id === '♠A' && trickNo >= 1 && (trick[0]?.seat === contract.nap || isLast || mightySafeNow)));
    if (isNT && hasMightyInNT && cheapestWin.id === '♠A' && ntClass) {
      const hqSafe = !trickHasShadow && (isLast || mightySafeNow);
      const runoutAllTakeRisk = onNapSide && contract.num < 20 && allyPts === 0;
      if ((ntPlannedLoserCount === 0 || (disableNTConcedeGM && (isZeroSlackSweepGM || trickPts >= 1))) && hqSafe && !avoidAllTake && !runoutAllTakeRisk) {
        return cheapestWin;
      }
      if (ntPlannedLoserCount > 0 && !disableNTConcedeGM && !highBidNTMightyOverride && bestNonWinSafe && !isFaceFast(bestNonWinSafe) && !isRoleCardFast(bestNonWinSafe, contract)) {
        const contractCritical = onNapSide
          ? (allyPts + trickPts > 20 - contract.num)
          : (napPts + trickPts >= contract.num && !(contract.num < 20 && napPts + trickPts >= 20));
        const hugePointTrick = trickPts >= 4 || (hand.length <= 2 && trickPts >= 2);
        if (!contractCritical && !hugePointTrick && (trickPts <= 2 || (trickPts === 3 && !hqSafe))) {
          return bestNonWinSafe;
        }
      }
    }

    // Don't throw ♠A into behind-seat unseen ♥Q on cheap 1-2pt trick early in non-last seat!
    if (cheapestWin.id === '♠A' && !mightySafeNow && !isLast && trickPts <= 2 && bestNonWinSafe && !isFaceFast(bestNonWinSafe) && !isRoleCardFast(bestNonWinSafe, contract) && !(highBidNapSide && trickPts >= 2)) {
      return bestNonWinSafe;
    }

    // Don't throw a Same-2-vulnerable Ace or promoted master into unseen `2` behind us on Round 1 or Round 2+ with deep suit remaining!
    if (
      cheapestAceVuln.vulnerable &&
      (cheapestAceVuln.firstRound || (cheapestWin.rank === 'A' && cheapestAceVuln.unseenSuit >= seatsBehind.length + 3)) &&
      trickPts <= 2 &&
      bestNonWinSafe &&
      !isFaceFast(bestNonWinSafe) &&
      !isRoleCardFast(bestNonWinSafe, contract)
    ) {
      return bestNonWinSafe;
    }

    const skipCalledZeroPtLastGM =
      isDeputy &&
      !contract.revealedCall &&
      !!contract.call &&
      trick.length >= 3 &&
      trickPts === 0 &&
      ledSuit === contract.call.suit &&
      !mustWinStrictPreGM &&
      !!bestNonWinSafe &&
      !isFaceFast(bestNonWinSafe) &&
      !isRoleCardFast(bestNonWinSafe, contract);

    // 4th/5th seat & all-enemies-played point upgrade: win enemy tricks with a non-Ace face card (10/J/Q/K) instead of spot cards!
    if ((isLast || allEnemiesPlayed) && bestNonAceFaceWin && bestNonAceFaceWinCost < 320 && !avoidAllTake) {
      if (trickPts >= 1 && (isNT || bestNonAceFaceWin.suit !== trump || !onNapSide || contract.num >= 17)) {
        return bestNonAceFaceWin;
      }
      if (trickPts === 0 && (isNT || bestNonAceFaceWin.suit !== trump) && !(skipCalledZeroPtLastGM && bestNonAceFaceWin.id === contract.call?.id)) {
        return bestNonAceFaceWin;
      }
    }
    // Early Alliance 0-pt contest (Tricks 0..5): capture 1pt or force Napoleon trumps/honors using 10/J/Q!
    if (!onNapSide && !avoidAllTake && !cheapestWinOverruffBlocked && trickPts === 0 && trickNo <= 5 && bestNonAceFaceWin && bestNonAceFaceWinCost < 260 && ['10', 'J', 'Q'].includes(bestNonAceFaceWin.rank) && (isNT || bestNonAceFaceWin.suit !== trump)) {
      const nonMasterFacesGM = hand.filter(h => (isNT || h.suit !== trump) && ['10', 'J', 'Q'].includes(h.rank) && h.id !== '♥Q' && !isRoleCardFast(h, contract)).length;
      const winSuitLenGM = followSuitCounts[bestNonAceFaceWin.suit] ?? 0;
      if (napAlreadyPlayed || (!napMayRuffBehind && (trick.length >= 2 || nonMasterFacesGM >= 2 || ['10', 'J'].includes(bestNonAceFaceWin.rank) || winSuitLenGM >= 2))) {
        return bestNonAceFaceWin;
      }
    }

    // Positional force before Napoleon: when Alliance contests a point trick BEFORE Napoleon,
    // use a master/strong trump to force Napoleon's high trumps/role cards rather than giving a free overbeat!
    if (!onNapSide && napYetToPlay && trickPts >= 1 && strongPosWin && strongPosWinCost < 400 && !avoidAllTake) {
      return strongPosWin;
    }

    // Explicit overruff guard: don't burn 裏J / trumpA / trumpK into Napoleon's higher trump behind on a <=2pt trick!
    if (trickPts <= 2 && cheapestWinOverruffBlocked && !nonWinIsFace) {
      return bestNonWinSafe!;
    }
    if (trickPts >= 2) return cheapestWin;
    if (!onNapSide && allyNeed >= 1 && allyNeed <= 2 && trickPts >= 1 && cheapestWinCost < 900) return cheapestWin;
    if (
      trickPts >= 1 &&
      (
        highBidNapSide ||
        cheapestWinCost < 760 ||
        trickNo >= 5 ||
        nonWinIsFace ||
        (cheapestWin.id === '♠A' && mightySafeNow && !avoidAllTake && (isLast || allEnemiesPlayed || (isDeputy && !contract.revealedCall && contract.call?.id === '♠A' && !seatsBehind.includes(contract.nap))))
      )
    ) return cheapestWin;
    // Next-Trick Lead-Seat Tempo: Napoleon's 上家 cheaply seizing a 0pt trick to lead INTO Napoleon next trick!
    if (!onNapSide && trickPts === 0 && myNextLeadPosScore >= 12 && cheapestWinCost <= 95 && !isFaceFast(cheapestWin) && !avoidAllTake) {
      return cheapestWin;
    }
    if ((isLast || allEnemiesPlayed) && trickPts === 0 && cheapestWinCost <= 110 && !avoidAllTake && !(skipCalledZeroPtLastGM && cheapestWin.id === contract.call?.id) && (bestNonWinSafe?.rank === '2' || (onNapSide && myNextLeadPosScore >= -4))) {
      return cheapestWin;
    }
    if (isLast && trickPts === 0 && isZeroSlackSweepGM && cheapestWinCost < 400 && !avoidAllTake && !(skipCalledZeroPtLastGM && cheapestWin.id === contract.call?.id)) {
      return cheapestWin;
    }
    if (isLast && trickPts === 0 && isFaceFast(cheapestWin) && !isRoleCardFast(cheapestWin, contract) && !avoidAllTake && !(skipCalledZeroPtLastGM && cheapestWin.id === contract.call?.id)) return cheapestWin;
    if (nonWinIsFace && (highBidNapSide || cheapestWinCost < 760)) return cheapestWin;
  }

  return bestNonWinSafe || cheapestWin || pool[0];
}

/**
 * Dedicated Color-Contract Deputy Policy (fixes chooseColorDeputyPlay which previously delegated to NT!)
 */
export function chooseColorDeputyCard(ctx: any): Card | null {
  const legal: Card[] = ctx.legal || [];
  if (!legal.length) return null;
  if (legal.length === 1) return legal[0];
  const seenIds = new Set<string>();
  for (const c of (ctx.playedCards || []) as Card[]) if (c?.id) seenIds.add(c.id);
  for (const c of visibleDiscardedKitty(ctx)) if (c?.id) seenIds.add(c.id);
  for (const t of (ctx.trick || []) as TrickEntry[]) if (t?.card?.id) seenIds.add(t.card.id);
  const napSuitScores = analyzeNapStrongSuits(ctx).scores;
  return grandmasterChooseCard(
    ctx.seat,
    ctx.hand || [],
    legal,
    ctx.trick || [],
    ctx.trickNo ?? 0,
    ctx.contract,
    ctx.points || [0, 0, 0, 0, 0],
    ctx.allianceKittyPoints || 0,
    ctx.voids || [{}, {}, {}, {}, {}],
    null,
    seenIds,
    undefined,
    false,
    napSuitScores,
    {
      playedCards: ctx.playedCards,
      discardedKitty: visibleDiscardedKitty(ctx),
      roundTricks: ctx.roundTricks,
      priorLedSuits: ctx.priorLedSuits,
    },
  );
}

// ==========================================
// Pillar 3: Turbo Exact Double-Dummy Alpha-Beta Endgame Solver (5 Tricks + Trick-4 Bridge)
// ==========================================
interface TTEntry {
  val: number;
  flag: 0 | 1 | 2; // 0 = EXACT, 1 = LOWERBOUND, 2 = UPPERBOUND
  bestCardId?: string;
}

function evalEndgameExactTerminal(
  napPts: number,
  allyPts: number,
  remFaces: number,
  contract: Contract,
  myTeamIsNap: boolean,
  isGameOver: boolean,
): number | null {
  const num = contract.num;

  // 1. All-Take 20pt Bust (num < 20 and Nap hit 20)
  if (num < 20 && napPts >= 20) {
    return myTeamIsNap ? -120 : 120;
  }

  // 2. Alliance mathematically won (> 20 - num)
  if (allyPts > 20 - num) {
    const val = -100 - (allyPts - (20 - num)) * 2;
    return myTeamIsNap ? val : -val;
  }

  // 3. Napoleon mathematically dead (even taking ALL remaining face cards can't reach num)
  if (napPts + remFaces < num) {
    const val = -100 - (num - (napPts + remFaces)) * 2;
    return myTeamIsNap ? val : -val;
  }

  // 4. Napoleon mathematically CLINCHED (already >= num AND cannot bust 20 because num==20 or allyPts>=1!)
  if (napPts >= num && (num === 20 || allyPts >= 1)) {
    const over = Math.max(0, napPts - num);
    const val = 100 + (num === 20 ? 12 : Math.min(12, over));
    return myTeamIsNap ? val : -val;
  }

  // 5. All cards played
  if (isGameOver) {
    const made = napPts >= num && (num === 20 || napPts < 20);
    const val = made
      ? (100 + (num === 20 ? 12 : Math.min(12, Math.max(0, napPts - num))))
      : (-100 + Math.min(30, napPts) - Math.max(1, num - napPts) * 3);
    return myTeamIsNap ? val : -val;
  }

  return null;
}

function getCanonicalMovesEndgame(
  hand: Card[],
  trick: TrickEntry[],
  trickNo: number,
  contract: Contract,
  maskLo: number,
  maskHi: number,
): Card[] {
  const legal = legalCardsFor(hand, trick, trickNo);
  if (legal.length <= 2) return legal;

  const isBitSet = (idx: number): boolean =>
    idx < 26 ? ((maskLo & (1 << idx)) !== 0) : ((maskHi & (1 << (idx - 26))) !== 0);

  const keep: Card[] = [];
  for (let si = 0; si < SUITS.length; si++) {
    const suit = SUITS[si];
    let suitCards: Card[] | null = null;
    for (let i = 0; i < legal.length; i++) {
      if (legal[i].suit === suit) {
        if (!suitCards) suitCards = [];
        suitCards.push(legal[i]);
      }
    }
    if (!suitCards) continue;
    if (suitCards.length === 1) { keep.push(suitCards[0]); continue; }
    suitCards.sort((a, b) => (RANK_IDX[a.rank] ?? 0) - (RANK_IDX[b.rank] ?? 0));

    let prevLowRank = -1;
    let prevFaceRank = -1;
    for (let i = 0; i < suitCards.length; i++) {
      const c = suitCards[i];
      if (isRoleCardFast(c, contract) || c.rank === '2') {
        keep.push(c);
      } else if (isFaceFast(c)) {
        // Adjacent non-role face cards of the same suit with NO unseen card strictly between them
        // have identical point value (1pt) and identical rank ordering -> 100% strategically equivalent!
        const curRank = RANK_IDX[c.rank] ?? 0;
        if (prevFaceRank < 0) {
          keep.push(c);
          prevFaceRank = curRank;
        } else {
          let gap = false;
          for (let r = prevFaceRank + 1; r < curRank; r++) {
            if (isBitSet(si * 13 + r)) { gap = true; break; }
          }
          if (gap) {
            keep.push(c);
            prevFaceRank = curRank;
          }
        }
      } else {
        const curRank = RANK_IDX[c.rank] ?? 0;
        if (prevLowRank < 0) {
          keep.push(c);
          prevLowRank = curRank;
        } else {
          let gap = false;
          for (let r = prevLowRank + 1; r < curRank; r++) {
            if (isBitSet(si * 13 + r)) { gap = true; break; }
          }
          if (gap) {
            keep.push(c);
            prevLowRank = curRank;
          }
        }
      }
    }
  }
  return keep.length > 0 ? keep : legal;
}

function buildSeenIdsFromMask(maskLo: number, maskHi: number): Set<string> {
  const seen = new Set<string>();
  for (let si = 0; si < 4; si++) {
    const ids = SUIT_RANK_IDS[SUITS[si]];
    const base = si * 13;
    for (let r = 0; r < 13; r++) {
      const bit = base + r;
      const alive = bit < 26 ? ((maskLo & (1 << bit)) !== 0) : ((maskHi & (1 << (bit - 26))) !== 0);
      if (!alive) seen.add(ids[r]);
    }
  }
  return seen;
}

function fastCutoffPlayout(
  hands: Card[][],
  trick: TrickEntry[],
  trickNo: number,
  active: number,
  points: number[],
  contract: Contract,
  allianceKittyPoints: number,
  voids: Array<Record<string, boolean>>,
  myTeamIsNap: boolean,
  maskLo: number,
  maskHi: number,
): number {
  const h = hands.map(x => x.slice());
  const pts = points.slice();
  const v = cloneVoids(voids);
  const seenIds = buildSeenIdsFromMask(maskLo, maskHi);
  const priorLed = new Set<Suit>();
  const simContract: Contract = { ...contract };
  let tr = trick.slice();
  let tNo = trickNo;
  let act = active;
  let guard = 0;

  while (tNo < 10 && guard++ < 50) {
    if (tr.length === 5) {
      priorLed.add(tr[0].card.suit);
      const w = winningEntryFast(simContract, tNo, tr)!;
      let taken = 0;
      for (let i = 0; i < 5; i++) if (isFaceFast(tr[i].card)) taken++;
      pts[w.seat] += taken;
      act = w.seat;
      tr = [];
      tNo++;
      continue;
    }
    const curHand = h[act];
    if (!curHand || !curHand.length) break;
    const legal = legalCardsFor(curHand, tr, tNo);
    const chosen = grandmasterChooseCard(act, curHand, legal, tr, tNo, simContract, pts, allianceKittyPoints, v, null, seenIds, undefined, true, undefined, { priorLedSuits: priorLed });
    seenIds.add(chosen.id);
    const rmIdx = curHand.indexOf(chosen);
    if (rmIdx >= 0) {
      curHand[rmIdx] = curHand[curHand.length - 1];
      curHand.pop();
    } else {
      h[act] = curHand.filter(c => c.id !== chosen.id);
    }
    if (tr.length > 0 && chosen.suit !== tr[0].card.suit) v[act][tr[0].card.suit] = true;
    if (!simContract.revealedCall && simContract.call && chosen.id === simContract.call.id) {
      simContract.revealedCall = true;
      if (!simContract.solo && simContract.deputy < 0) simContract.deputy = act;
    }
    tr.push({ seat: act, card: chosen });
    if (tr.length < 5) act = (act + 1) % 5;
  }
  const napPts = (pts[simContract.nap] || 0) + (simContract.solo || simContract.deputy < 0 ? 0 : (pts[simContract.deputy] || 0));
  const allyPts = pts.reduce((s, p, i) => s + (i !== simContract.nap && (simContract.solo || i !== simContract.deputy) ? p : 0), 0) + allianceKittyPoints;
  return evalEndgameExactTerminal(napPts, allyPts, 0, simContract, myTeamIsNap, true) ?? 0;
}

function scoreEndgameMoveOrder(
  c: Card,
  trick: TrickEntry[],
  trickNo: number,
  contract: Contract,
  curWinIsSame: boolean,
  trickHasMighty: boolean,
  trickHasShadow: boolean,
  activeIsNap: boolean,
  ttBestId?: string,
  killerId?: string,
  canDepSaveNapShadow = false,
): number {
  if (ttBestId && c.id === ttBestId) return 100000;
  if (killerId && c.id === killerId) return 80000;
  if (trickHasMighty && c.id === '♥Q') return curWinIsSame ? -20000 : 95000;
  if (trickHasShadow && c.id === '♠A') return canDepSaveNapShadow ? 90000 : -30000;

  if (trick.length === 0) {
    const isT = contract.suit !== 'NT' && c.suit === contract.suit;
    const role = isRoleCardFast(c, contract);
    const rIdx = RANK_IDX[c.rank] ?? 0;
    if (activeIsNap) {
      if (isTrumpJFast(c, contract)) return 14000;
      if (isSameColorJFast(c, contract)) return 13000;
      if (c.id === '♠A') return 12500;
      if (isT) return 9000 + rIdx * 40;
      if (c.rank === 'A') return 8500;
      return 2000 + rIdx * 20;
    }
    if (c.rank === 'A' && !isT && c.id !== '♠A') return 11000;
    if (!isFaceFast(c) && !isT && !role) return 7000 - rIdx * 10;
    if (role && c.id !== '♥Q') return 6000;
    return 1000 + rIdx * 10;
  }

  const p = cardPowerFast(contract, trickNo, c, trick, false);
  if (curWinIsSame) {
    const feedBonus = isFaceFast(c) && !isRoleCardFast(c, contract) && c.rank !== 'A' ? 6000 : 0;
    return feedBonus - p;
  }
  return p;
}

function solveWorldAlphaBetaTT(
  hands: Card[][],
  trick: TrickEntry[],
  trickNo: number,
  active: number,
  napPts: number,
  allyPts: number,
  remFaces: number,
  maskLo: number,
  maskHi: number,
  contract: Contract,
  myTeamIsNap: boolean,
  alpha: number,
  beta: number,
  deadlineMs: number,
  tt: Map<string, TTEntry>,
  nodesRef: { count: number; timedOut: boolean },
  pointsArr: number[],
  allianceKittyPoints: number,
  voids: Array<Record<string, boolean>>,
  killers: string[],
): number {
  nodesRef.count++;
  const isGameOver = trickNo >= 10 || (maskLo === 0 && maskHi === 0 && trick.length === 0);
  const term = evalEndgameExactTerminal(napPts, allyPts, remFaces, contract, myTeamIsNap, isGameOver);
  if (term !== null) return term;

  if ((nodesRef.count & 255) === 0 && Date.now() > deadlineMs) {
    nodesRef.timedOut = true;
    return fastCutoffPlayout(hands, trick, trickNo, active, pointsArr, contract, allianceKittyPoints, voids, myTeamIsNap, maskLo, maskHi);
  }

  // Transposition Table lookup at trick boundaries (exact state = active + scores + remaining card bitmask!)
  let ttKey = '';
  let ttBestId: string | undefined;
  const origAlpha = alpha;
  const origBeta = beta;
  if (trick.length === 0) {
    ttKey = `${active}|${napPts}|${allyPts}|${maskLo}|${maskHi}`;
    const cached = tt.get(ttKey);
    if (cached) {
      ttBestId = cached.bestCardId;
      if (cached.flag === 0) return cached.val;
      if (cached.flag === 1 && cached.val > alpha) alpha = cached.val;
      else if (cached.flag === 2 && cached.val < beta) beta = cached.val;
      if (alpha >= beta) return cached.val;
    }
  }

  const hand = hands[active];
  if (!hand || !hand.length) {
    return evalEndgameExactTerminal(napPts, allyPts, 0, contract, myTeamIsNap, true) ?? 0;
  }

  const activeIsNap = active === contract.nap || (!contract.solo && active === contract.deputy);
  const amIMaxSide = myTeamIsNap === activeIsNap;
  const plyIdx = trickNo * 5 + trick.length;
  const killerId = killers[plyIdx];

  const moves = getCanonicalMovesEndgame(hand, trick, trickNo, contract, maskLo, maskHi);
  if (moves.length > 1) {
    const curW = trick.length > 0 ? winningEntryFast(contract, trickNo, trick, false) : null;
    const curWinIsSame = curW
      ? ((curW.seat === contract.nap || (!contract.solo && curW.seat === contract.deputy)) === activeIsNap)
      : false;
    let trickHasMighty = false;
    let trickHasShadow = false;
    let napPlayedShadowEG = false;
    for (let k = 0; k < trick.length; k++) {
      const cid = trick[k].card.id;
      if (cid === '♠A') trickHasMighty = true;
      else if (cid === '♥Q') {
        trickHasShadow = true;
        if (trick[k].seat === contract.nap) napPlayedShadowEG = true;
      }
    }
    const canDepSaveNapShadow =
      napPlayedShadowEG &&
      !curWinIsSame &&
      !contract.solo &&
      active === contract.deputy;
    moves.sort((a, b) =>
      scoreEndgameMoveOrder(b, trick, trickNo, contract, curWinIsSame, trickHasMighty, trickHasShadow, activeIsNap, ttBestId, killerId, canDepSaveNapShadow) -
      scoreEndgameMoveOrder(a, trick, trickNo, contract, curWinIsSame, trickHasMighty, trickHasShadow, activeIsNap, ttBestId, killerId, canDepSaveNapShadow),
    );
  }

  let best = amIMaxSide ? -Infinity : Infinity;
  let bestCardId: string | undefined;
  let aborted = false;

  for (let i = 0; i < moves.length; i++) {
    const card = moves[i];
    const bit = cardBitIndex(card);
    const nextLo = bit < 26 ? (maskLo & ~(1 << bit)) : maskLo;
    const nextHi = bit >= 26 ? (maskHi & ~(1 << (bit - 26))) : maskHi;

    // In-place swap-remove (zero array allocations per node!)
    const handIdx = hand.indexOf(card);
    const lastIdx = hand.length - 1;
    if (handIdx >= 0) {
      hand[handIdx] = hand[lastIdx];
      hand.pop();
    }

    trick.push({ seat: active, card });

    let nextActive = (active + 1) % 5;
    let nextTrickNo = trickNo;
    let nextNapPts = napPts;
    let nextAllyPts = allyPts;
    let nextRemFaces = remFaces;
    let resolvedTrick = trick;
    let winnerSeat = -1;
    let wonPts = 0;

    if (trick.length === 5) {
      const w = winningEntryFast(contract, trickNo, trick, false)!;
      winnerSeat = w.seat;
      for (let k = 0; k < 5; k++) if (isFaceFast(trick[k].card)) wonPts++;
      nextRemFaces = Math.max(0, remFaces - wonPts);
      const winnerIsNap = winnerSeat === contract.nap || (!contract.solo && winnerSeat === contract.deputy);
      if (winnerIsNap) nextNapPts += wonPts;
      else nextAllyPts += wonPts;
      pointsArr[winnerSeat] += wonPts;
      nextActive = winnerSeat;
      nextTrickNo = trickNo + 1;
      resolvedTrick = [];
    }

    const childVal = solveWorldAlphaBetaTT(
      hands,
      resolvedTrick,
      nextTrickNo,
      nextActive,
      nextNapPts,
      nextAllyPts,
      nextRemFaces,
      nextLo,
      nextHi,
      contract,
      myTeamIsNap,
      alpha,
      beta,
      deadlineMs,
      tt,
      nodesRef,
      pointsArr,
      allianceKittyPoints,
      voids,
      killers,
    );

    // Undo all in-place mutations cleanly
    trick.pop();
    if (handIdx >= 0) {
      hand.push(hand[handIdx] ?? card);
      if (handIdx < lastIdx) {
        hand[lastIdx] = hand[handIdx];
        hand[handIdx] = card;
      } else {
        hand[lastIdx] = card;
      }
    }
    if (winnerSeat >= 0) pointsArr[winnerSeat] -= wonPts;

    if (nodesRef.timedOut) {
      aborted = true;
      if (best === -Infinity || best === Infinity) {
        best = childVal;
        bestCardId = card.id;
      }
      break;
    }

    if (amIMaxSide) {
      if (childVal > best) { best = childVal; bestCardId = card.id; }
      if (best > alpha) alpha = best;
      if (alpha >= beta) {
        killers[plyIdx] = card.id;
        break;
      }
    } else {
      if (childVal < best) { best = childVal; bestCardId = card.id; }
      if (best < beta) beta = best;
      if (alpha >= beta) {
        killers[plyIdx] = card.id;
        break;
      }
    }
  }

  if (!aborted && ttKey && tt.size < 80000) {
    let flag: 0 | 1 | 2 = 0;
    if (best <= origAlpha) flag = 2;
    else if (best >= origBeta) flag = 1;
    tt.set(ttKey, { val: best, flag, bestCardId });
  }

  return best;
}

/**
 * Exact PIMC Double-Dummy Endgame Solver (5 full tricks = 25 cards, PLUS Trick-4 mid-trick bridge up to 28 cards!)
 * Evaluates all candidate root moves across paired Bayesian-sampled worlds using Killer+PV Zero-Window TT Alpha-Beta.
 */
export function solveEndgamePIMC(
  ctx: any,
  candidateMoves: Card[],
  rng: () => number,
  maxBudgetMs?: number,
): { bestCard: Card; evMap: Record<string, { wins: number; total: number }>; solvedWorlds: number } | null {
  const myHand: Card[] = ctx.hand || [];
  const trick: TrickEntry[] = ctx.trick || [];
  const belief = buildBeliefModel(ctx);
  const totalOthers = belief.handCounts.reduce((s, n) => s + n, 0);
  const totalRemainingCards = totalOthers + myHand.length;

  // Trigger at <= 25 cards (5 full tricks), OR mid-trick 4 when <= 28 cards remain!
  const trick4Bridge = totalRemainingCards <= 28 && trick.length >= 2;
  if (totalOthers <= 0 || (totalRemainingCards > 25 && !trick4Bridge)) return null;
  if (candidateMoves.length <= 1) {
    return candidateMoves[0]
      ? { bestCard: candidateMoves[0], evMap: { [candidateMoves[0].id]: { wins: 1, total: 1 } }, solvedWorlds: 1 }
      : null;
  }

  const requestedBudget = maxBudgetMs ?? Math.floor((ctx.params?.maxThinkTimeMs ?? 900) * 0.88);
  const totalBudgetMs = Math.min(6000, Math.max(200, requestedBudget));
  const deadlineMs = Date.now() + totalBudgetMs;

  const deepEndgame = totalBudgetMs >= 750;
  const targetWorlds = deepEndgame
    ? (totalRemainingCards <= 10 ? 64
      : totalRemainingCards <= 15 ? 72
        : totalRemainingCards <= 20 ? 56
          : totalRemainingCards <= 25 ? 38
            : 22)
    : (totalRemainingCards <= 10 ? 36
      : totalRemainingCards <= 15 ? 42
        : totalRemainingCards <= 20 ? 32
          : totalRemainingCards <= 25 ? 24
            : 14);
  const evMap: Record<string, { wins: number; total: number }> = {};
  const statsMap: Record<string, EndgameCandidateStats> = {};
  for (const c of candidateMoves) {
    evMap[c.id] = { wins: 0, total: 0 };
    statsMap[c.id] = { wins: 0, total: 0, exactWins: 0, exactLosses: 0, worldScores: [] };
  }

  // Pre-order candidates so Grandmaster's top tactical choice is evaluated FIRST (prevents budget starvation!)
  const orderedCandidates = candidateMoves.slice();
  if (orderedCandidates.length > 2) {
    const gmSeen = new Set<string>();
    for (const c of (ctx.playedCards || []) as Card[]) if (c?.id) gmSeen.add(c.id);
    for (const c of visibleDiscardedKitty(ctx)) if (c?.id) gmSeen.add(c.id);
    for (const t of trick) if (t?.card?.id) gmSeen.add(t.card.id);
    const gmTop = grandmasterChooseCard(
      ctx.seat, myHand, orderedCandidates, trick, ctx.trickNo ?? 0, ctx.contract,
      ctx.points || [0, 0, 0, 0, 0], ctx.allianceKittyPoints || 0, belief.voids, null, gmSeen, belief.deputyProbs, true, belief.napSuitScores,
      {
        playedCards: ctx.playedCards,
        discardedKitty: visibleDiscardedKitty(ctx),
        roundTricks: ctx.roundTricks,
        priorLedSuits: ctx.priorLedSuits,
      },
    );
    const topIdx = orderedCandidates.findIndex(c => c.id === gmTop.id);
    if (topIdx > 0) {
      orderedCandidates.splice(topIdx, 1);
      orderedCandidates.unshift(gmTop);
    }
  }

  const seenWorldKeys = new Set<string>();
  let solvedWorlds = 0;

  const shardCount = Math.max(1, Math.round(ctx._shardCount ?? (ctx._workerIndex !== undefined ? 4 : 1)));
  const rawWorkerIdx = Number(ctx._workerIndex) || 0;
  const shardIndex = ((rawWorkerIdx % shardCount) + shardCount) % shardCount;
  const enableEnumShardSplit = resolveBooleanSwitch(ctx, '__ENUM_SHARD_SPLIT', true);
  const enableEndgameDeadlineDyn = resolveBooleanSwitch(ctx, '__ENDGAME_DEADLINE_DYN', true);
  const enumPerShardWorlds = targetWorlds;
  const enumTotalWorlds = (shardCount > 1 && enableEnumShardSplit) ? enumPerShardWorlds * shardCount : enumPerShardWorlds;
  const enumBaseNodes = deepEndgame ? 18000 : 8000;
  const enumMaxNodes = (shardCount > 1 && enableEnumShardSplit) ? enumBaseNodes * Math.min(shardCount, 4) : enumBaseNodes;

  // Pillar 4 Combinatorics: In the true endgame (<= 15 cards / <= 12 opponent cards = last ~3 tricks),
  // enumerate exact void-consistent, deduplicated, likelihood-weighted worlds split cleanly across shards!
  const enumeratedWorlds = (totalRemainingCards <= 15 && totalOthers <= 12)
    ? enumerateEndgameWorlds(
        belief,
        enumTotalWorlds,
        enumMaxNodes,
        (shardCount > 1 && enableEnumShardSplit) ? { shardIndex, shardCount } : undefined,
      )
    : null;
  if (enumeratedWorlds !== null && enumeratedWorlds.length === 0) {
    return { bestCard: orderedCandidates[0], evMap: {}, solvedWorlds: 0 };
  }

  const effectiveTargetWorlds = enumeratedWorlds ? enumeratedWorlds.length : targetWorlds;
  const maxIter = enumeratedWorlds ? enumeratedWorlds.length : targetWorlds * 3;
  const diag = ctx?._diag && typeof ctx._diag === 'object' ? ctx._diag : null;
  if (diag && !Array.isArray(diag.solvedWorldKeys)) diag.solvedWorldKeys = [];

  for (let w = 0; w < maxIter && solvedWorlds < effectiveTargetWorlds; w++) {
    const nowStartW = Date.now();
    if (nowStartW >= deadlineMs) break;
    const remBudgetBeforeW = deadlineMs - nowStartW;
    if (solvedWorlds > 0 && remBudgetBeforeW <= 4) break;

    const hands = enumeratedWorlds ? enumeratedWorlds[w].hands : sampleConstrainedWorld(belief, rng, ctx.contract);
    const comboPriorWeight = enumeratedWorlds ? (enumeratedWorlds[w].weight * enumeratedWorlds.length) : 1.0;
    const worldKey = (!enumeratedWorlds || diag)
      ? hands.map(h => h.map(c => c.id).sort().join(',')).join('|')
      : '';
    if (!enumeratedWorlds) {
      if (seenWorldKeys.has(worldKey) && w < targetWorlds) continue;
      seenWorldKeys.add(worldKey);
    }

    // Resolve world's true deputy for double-dummy solve
    const worldContract: Contract = { ...ctx.contract };
    if (!worldContract.solo && !worldContract.revealedCall && worldContract.call) {
      let dep = -1;
      for (let s = 0; s < 5; s++) {
        if (hands[s].some(c => c.id === worldContract.call!.id)) { dep = s; break; }
      }
      if (dep >= 0) {
        worldContract.deputy = dep;
        if (dep === worldContract.nap) worldContract.solo = true;
      }
    }

    const myTeamIsNap = ctx.seat === worldContract.nap || (!worldContract.solo && ctx.seat === worldContract.deputy);

    let initLo = 0;
    let initHi = 0;
    let initRemFaces = 0;
    for (let s = 0; s < 5; s++) {
      for (const c of hands[s]) {
        const bit = cardBitIndex(c);
        if (bit < 26) initLo |= (1 << bit);
        else initHi |= (1 << (bit - 26));
        if (isFaceFast(c)) initRemFaces++;
      }
    }
    for (const t of trick) {
      if (isFaceFast(t.card)) initRemFaces++;
    }

    const basePoints = (ctx.points || [0, 0, 0, 0, 0]).slice();
    const allianceKitty = ctx.allianceKittyPoints || 0;
    const baseNapPts = (basePoints[worldContract.nap] || 0) + (worldContract.solo || worldContract.deputy < 0 ? 0 : (basePoints[worldContract.deputy] || 0));
    const baseAllyPts = basePoints.reduce((s: number, p: number, i: number) =>
      s + (i !== worldContract.nap && (worldContract.solo || i !== worldContract.deputy) ? p : 0), 0) + allianceKitty;

    const tt = new Map<string, TTEntry>();
    const killers = new Array<string>(55);

    const worldsLeft = Math.max(1, effectiveTargetWorlds - solvedWorlds);
    const perWorldCap = totalBudgetMs >= 1500 ? 450 : 260;
    const worldTargetMs = Math.min(
      remBudgetBeforeW,
      Math.max(Math.min(remBudgetBeforeW, orderedCandidates.length * 4), Math.min(perWorldCap, Math.floor(remBudgetBeforeW / worldsLeft))),
    );
    const worldDeadlineMs = Math.min(deadlineMs, nowStartW + worldTargetMs);

    interface CandWorldOutcome {
      cardId: string;
      val: number;
      timedOut: boolean;
    }
    const worldOutcomes: CandWorldOutcome[] = [];
    let abortedMidWorld = false;

    for (let ci = 0; ci < orderedCandidates.length; ci++) {
      const nowCand = Date.now();
      if (solvedWorlds > 0 && nowCand >= deadlineMs) {
        abortedMidWorld = true;
        break;
      }
      const card = orderedCandidates[ci];
      const candsLeft = orderedCandidates.length - ci;
      const bit = cardBitIndex(card);
      const nextLo = bit < 26 ? (initLo & ~(1 << bit)) : initLo;
      const nextHi = bit >= 26 ? (initHi & ~(1 << (bit - 26))) : initHi;

      const simHands = hands.map((h, idx) => (idx === ctx.seat ? h.filter(c => c.id !== card.id) : h.slice()));
      const nextTrick: TrickEntry[] = [...trick.map(t => ({ seat: t.seat, card: t.card })), { seat: ctx.seat, card }];
      const ptsArr = basePoints.slice();

      let nextActive = (ctx.seat + 1) % 5;
      let nextTrickNo = ctx.trickNo ?? 0;
      let nextNapPts = baseNapPts;
      let nextAllyPts = baseAllyPts;
      let nextRemFaces = initRemFaces;
      let resolvedTrick = nextTrick;

      if (nextTrick.length === 5) {
        const win = winningEntryFast(worldContract, nextTrickNo, nextTrick, false)!;
        let wonPts = 0;
        for (let k = 0; k < 5; k++) if (isFaceFast(nextTrick[k].card)) wonPts++;
        ptsArr[win.seat] += wonPts;
        nextRemFaces = Math.max(0, initRemFaces - wonPts);
        const wIsNap = win.seat === worldContract.nap || (!worldContract.solo && win.seat === worldContract.deputy);
        if (wIsNap) nextNapPts += wonPts;
        else nextAllyPts += wonPts;
        nextActive = win.seat;
        nextTrickNo++;
        resolvedTrick = [];
      }

      // Dynamic remaining-budget allocation: reclaimed fast-candidate savings pass to remaining candidates
      // while capping moveDeadline strictly <= deadlineMs so tail candidates never starve or overshoot deadlineMs.
      const remWorldBudget = Math.max(1, Math.min(worldDeadlineMs, deadlineMs) - nowCand);
      const remGlobalBudget = Math.max(1, deadlineMs - nowCand);
      const dynamicSlice = Math.floor(remWorldBudget / candsLeft);
      const fairGlobalSlice = Math.min(Math.floor(remGlobalBudget / candsLeft), 8);
      const candBudgetMs = enableEndgameDeadlineDyn
        ? Math.max(1, Math.min(remGlobalBudget, Math.max(18, Math.min(300, Math.floor(remGlobalBudget / candsLeft)), dynamicSlice)))
        : Math.max(1, Math.min(remGlobalBudget, Math.max(dynamicSlice, fairGlobalSlice)));
      const moveDeadline = Math.min(deadlineMs, nowCand + candBudgetMs);

      const nodesRef = { count: 0, timedOut: false };
      // Zero-Window Binary Win/Loss Search (alpha=0, beta=1): proves WIN (>0) vs LOSS (<=0) 5-15x faster!
      const val = solveWorldAlphaBetaTT(
        simHands,
        resolvedTrick,
        nextTrickNo,
        nextActive,
        nextNapPts,
        nextAllyPts,
        nextRemFaces,
        nextLo,
        nextHi,
        worldContract,
        myTeamIsNap,
        0,
        1,
        moveDeadline,
        tt,
        nodesRef,
        ptsArr,
        allianceKitty,
        belief.voids,
        killers,
      );
      if (diag) {
        diag.endgameCandCount = (diag.endgameCandCount || 0) + 1;
        if (nodesRef.timedOut) diag.endgameTimedOutCount = (diag.endgameTimedOutCount || 0) + 1;
      }
      worldOutcomes.push({ cardId: card.id, val, timedOut: nodesRef.timedOut });
    }

    if (abortedMidWorld) break;

    for (let oi = 0; oi < worldOutcomes.length; oi++) {
      const out = worldOutcomes[oi];
      const weight = (out.timedOut ? 0.65 : 1.0) * comboPriorWeight;
      const worldWinScore = (out.val > 0 ? 1.0 : 0.0) + Math.max(-0.04, Math.min(0.04, out.val * 0.0003));
      evMap[out.cardId].wins += worldWinScore * weight;
      evMap[out.cardId].total += weight;

      const st = statsMap[out.cardId];
      st.wins += worldWinScore * weight;
      st.total += weight;
      st.worldScores.push(worldWinScore);
      if (!out.timedOut) {
        if (out.val > 0) st.exactWins++;
        else st.exactLosses++;
      }
    }
    if (diag && worldKey) diag.solvedWorldKeys.push(worldKey);
    solvedWorlds++;
  }

  if (solvedWorlds === 0) return null;

  // Select using 100% Guaranteed-Win Proof Guard + Risk-Averse CVaR Blend (counters Double-Dummy over-optimism!)
  const bestCard = selectGuaranteedOrSafeEndgameMove(orderedCandidates, statsMap, solvedWorlds);
  return { bestCard, evMap, solvedWorlds };
}

// ==========================================
// Pillar 4: Paired-World (CRN) Search + Selective 2-Ply Tactical Lookahead
// ==========================================
function scoreTerminalPayoff(
  points: number[],
  allianceKittyPoints: number,
  contract: Contract,
  mySeat: number,
): number {
  const nap = contract.nap;
  const deputy = contract.deputy;
  const isSolo = contract.solo;
  const num = contract.num;
  const napPoints = (points[nap] || 0) + (isSolo || deputy < 0 ? 0 : (points[deputy] || 0));
  const allyPoints = points.reduce((s, p, i) => s + (i !== nap && (isSolo || i !== deputy) ? p : 0), 0) + allianceKittyPoints;
  const allTakeBust = num < 20 && napPoints >= 20;
  const made = !allTakeBust && napPoints >= num;
  const myTeamIsNap = mySeat === nap || (!isSolo && mySeat === deputy);

  if (myTeamIsNap) {
    if (made) {
      const overkill = napPoints - num;
      if (num < 20 && overkill > 0 && allyPoints === 0) return 0.72;
      return Math.min(1.0, 0.94 + Math.min(0.06, Math.max(0, overkill) * 0.01));
    }
    if (allTakeBust) return 0.0;
    return Math.min(0.16, Math.max(0, (napPoints / Math.max(1, num)) * 0.14));
  }
  if (!made) {
    return allTakeBust ? 1.0 : Math.min(1.0, 0.92 + Math.min(0.08, (allyPoints - (20 - num)) * 0.015));
  }
  return Math.min(0.14, (allyPoints / Math.max(1, 21 - num)) * 0.12);
}

function rolloutFromState(
  handsIn: Card[][],
  trickIn: TrickEntry[],
  trickNoIn: number,
  activeIn: number,
  pointsIn: number[],
  voidsIn: Array<Record<string, boolean>>,
  allianceKittyPoints: number,
  seenIdsIn: Set<string>,
  mySeat: number,
  worldContract: Contract,
  rng: () => number,
  deputyProbs?: number[],
  inPlace = false,
  napSuitScores?: Partial<Record<Suit, number>>,
  priorLedIn?: Set<Suit>,
  heartQSeatBias?: number[],
): { score: number; myPlayedIds: Set<string> } {
  const hands = inPlace ? handsIn : handsIn.map(h => h.slice());
  const points = inPlace ? pointsIn : pointsIn.slice();
  const voids = inPlace ? voidsIn : cloneVoids(voidsIn);
  const seenIds = inPlace ? seenIdsIn : new Set<string>(seenIdsIn);
  const priorLed = inPlace && priorLedIn ? priorLedIn : new Set<Suit>(priorLedIn);
  let trick = inPlace ? trickIn : trickIn.slice();
  let trickNo = trickNoIn;
  let active = activeIn;
  const simContract: Contract = inPlace ? worldContract : { ...worldContract };
  const myPlayedIds = new Set<string>();

  // Count remaining faces accurately for instant early stopping!
  let remFaces = 0;
  for (let s = 0; s < 5; s++) {
    for (const c of hands[s]) if (isFaceFast(c)) remFaces++;
  }
  for (const t of trick) if (isFaceFast(t.card)) remFaces++;

  let guard = 0;
  while (trickNo < 10 && guard++ < 70) {
    if (trick.length === 5) {
      priorLed.add(trick[0].card.suit);
      const wEntry = winningEntryFast(simContract, trickNo, trick, false)!;
      let taken = 0;
      for (let i = 0; i < 5; i++) if (isFaceFast(trick[i].card)) taken++;
      points[wEntry.seat] += taken;
      remFaces = Math.max(0, remFaces - taken);
      active = wEntry.seat;
      trick = [];
      trickNo++;

      const napPts = (points[simContract.nap] || 0) + (simContract.solo || simContract.deputy < 0 ? 0 : (points[simContract.deputy] || 0));
      const allyPts = points.reduce((s, p, i) => s + (i !== simContract.nap && (simContract.solo || i !== simContract.deputy) ? p : 0), 0) + allianceKittyPoints;
      if (simContract.num < 20 && napPts >= 20) break;
      if (napPts >= simContract.num && (simContract.num === 20 || allyPts >= 1)) break;
      if (allyPts > 20 - simContract.num) break;
      if (napPts + remFaces < simContract.num) break;
      continue;
    }

    const hand = hands[active];
    if (!hand || !hand.length) break;
    const legal = legalCardsFor(hand, trick, trickNo);
    if (!legal.length) break;

    const chosen = grandmasterChooseCard(
      active, hand, legal, trick, trickNo, simContract, points, allianceKittyPoints, voids, rng, seenIds, deputyProbs, true, napSuitScores, { priorLedSuits: priorLed, heartQSeatBias },
    );

    if (active === mySeat) myPlayedIds.add(chosen.id);
    seenIds.add(chosen.id);
    const rmIdx = hand.indexOf(chosen);
    if (rmIdx >= 0) {
      hand[rmIdx] = hand[hand.length - 1];
      hand.pop();
    } else {
      hands[active] = hand.filter(c => c.id !== chosen.id);
    }
    if (trick.length > 0 && chosen.suit !== trick[0].card.suit) {
      voids[active][trick[0].card.suit] = true;
    }
    if (!simContract.revealedCall && simContract.call && chosen.id === simContract.call.id) {
      simContract.revealedCall = true;
    }
    trick.push({ seat: active, card: chosen });
    if (trick.length < 5) active = (active + 1) % 5;
  }

  return {
    score: scoreTerminalPayoff(points, allianceKittyPoints, simContract, mySeat),
    myPlayedIds,
  };
}

/**
 * Picks up to `k` distinct, strategically contrasting moves for selective 2-ply tactical branching:
 *  - Best Grandmaster policy choice
 *  - Strongest winning / aggressive counter-play (e.g. trump cut, ♥Q snipe, Same-2, high lead)
 *  - Safest low duck / alternate line
 */
function pickTacticalBranches(
  seat: number,
  hand: Card[],
  legal: Card[],
  trick: TrickEntry[],
  trickNo: number,
  contract: Contract,
  points: number[],
  allianceKittyPoints: number,
  voids: Array<Record<string, boolean>>,
  seenIds: Set<string>,
  maxBranches: number,
  priorLed?: Set<Suit>,
  heartQSeatBias?: number[],
): Card[] {
  if (legal.length <= maxBranches) return legal;
  const primary = grandmasterChooseCard(seat, hand, legal, trick, trickNo, contract, points, allianceKittyPoints, voids, null, seenIds, undefined, false, undefined, (priorLed || heartQSeatBias) ? { priorLedSuits: priorLed, heartQSeatBias } : undefined);
  const picked: Card[] = [primary];
  const seen = new Set<string>([primary.id]);

  // Add highest-power card if different (aggressive contest / snipe)
  let highest = legal[0];
  let highestPow = -1;
  let lowest = legal[0];
  let lowestPow = Infinity;
  for (const c of legal) {
    const p = cardPowerFast(contract, trickNo, c, [...trick, { seat, card: c }], false);
    if (p > highestPow) { highestPow = p; highest = c; }
    if (p < lowestPow && !isFaceFast(c) && !isRoleCardFast(c, contract)) { lowestPow = p; lowest = c; }
  }
  if (!seen.has(highest.id) && picked.length < maxBranches) { picked.push(highest); seen.add(highest.id); }
  if (!seen.has(lowest.id) && picked.length < maxBranches) { picked.push(lowest); seen.add(lowest.id); }
  return picked;
}

/**
 * Selective 2-Ply Best-Response Evaluation for a candidate move on a fixed determinized world:
 * Lets the immediate next opponent (or decisive follow/next lead) choose their best counter-response
 * out of up to 2 contrasting tactical options, catching traps that 1-ply flat rollouts miss!
 */
function evaluateWithTacticalLookahead(
  handsIn: Card[][],
  trickIn: TrickEntry[],
  trickNoIn: number,
  activeIn: number,
  pointsIn: number[],
  voidsIn: Array<Record<string, boolean>>,
  allianceKittyPoints: number,
  seenIdsIn: Set<string>,
  mySeat: number,
  worldContract: Contract,
  rng: () => number,
  branchDepth: number,
  napSuitScores?: Partial<Record<Suit, number>>,
  priorLedIn?: Set<Suit>,
  heartQSeatBias?: number[],
): { score: number; myPlayedIds: Set<string> } {
  if (branchDepth <= 0 || trickNoIn >= 10) {
    return rolloutFromState(
      handsIn, trickIn, trickNoIn, activeIn, pointsIn, voidsIn, allianceKittyPoints, seenIdsIn, mySeat, worldContract, rng, undefined, false, napSuitScores, priorLedIn, heartQSeatBias,
    );
  }

  // Advance deterministic forced single-move steps until we reach a genuine decision point
  const hands = handsIn.map(h => h.slice());
  const points = pointsIn.slice();
  const voids = cloneVoids(voidsIn);
  const seenIds = new Set<string>(seenIdsIn);
  const priorLed = new Set<Suit>(priorLedIn);
  let trick = trickIn.slice();
  let trickNo = trickNoIn;
  let active = activeIn;
  const simContract: Contract = { ...worldContract };

  let steps = 0;
  while (steps++ < 6 && trickNo < 10) {
    if (trick.length === 5) {
      priorLed.add(trick[0].card.suit);
      const w = winningEntryFast(simContract, trickNo, trick, false)!;
      let taken = 0;
      for (let i = 0; i < 5; i++) if (isFaceFast(trick[i].card)) taken++;
      points[w.seat] += taken;
      active = w.seat;
      trick = [];
      trickNo++;
      continue;
    }
    const hand = hands[active];
    if (!hand || !hand.length) break;
    const legal = legalCardsFor(hand, trick, trickNo);
    if (legal.length === 1) {
      const c = legal[0];
      hands[active] = hand.filter(x => x.id !== c.id);
      seenIds.add(c.id);
      if (trick.length > 0 && c.suit !== trick[0].card.suit) voids[active][trick[0].card.suit] = true;
      if (!simContract.revealedCall && simContract.call && c.id === simContract.call.id) simContract.revealedCall = true;
      trick.push({ seat: active, card: c });
      if (trick.length < 5) active = (active + 1) % 5;
      continue;
    }

    // Genuine decision point -> branch on top contrasting tactical plays (team minimax!)
    const maxBranches = branchDepth >= 3 ? 3 : 2;
    const branches = pickTacticalBranches(active, hand, legal, trick, trickNo, simContract, points, allianceKittyPoints, voids, seenIds, maxBranches, priorLed, heartQSeatBias);
    const myTeamIsNap = mySeat === simContract.nap || (!simContract.solo && mySeat === simContract.deputy);
    const actIsNap = active === simContract.nap || (!simContract.solo && active === simContract.deputy);
    const isMax = myTeamIsNap === actIsNap;

    let bestRes: { score: number; myPlayedIds: Set<string> } | null = null;
    for (const c of branches) {
      const bHands = hands.map((h, idx) => (idx === active ? h.filter(x => x.id !== c.id) : h.slice()));
      const bVoids = cloneVoids(voids);
      if (trick.length > 0 && c.suit !== trick[0].card.suit) bVoids[active][trick[0].card.suit] = true;
      const bSeen = new Set<string>(seenIds);
      bSeen.add(c.id);
      const bPriorLed = new Set<Suit>(priorLed);
      const bContract = { ...simContract, revealedCall: simContract.revealedCall || (!!simContract.call && c.id === simContract.call.id) };
      const bTrick: TrickEntry[] = [...trick, { seat: active, card: c }];
      let bAct = (active + 1) % 5;
      let bTNo = trickNo;
      const bPts = points.slice();
      let bResTrick = bTrick;
      if (bTrick.length === 5) {
        bPriorLed.add(bTrick[0].card.suit);
        const w = winningEntryFast(bContract, bTNo, bTrick, false)!;
        let taken = 0;
        for (let i = 0; i < 5; i++) if (isFaceFast(bTrick[i].card)) taken++;
        bPts[w.seat] += taken;
        bAct = w.seat;
        bTNo++;
        bResTrick = [];
      }
      const res = evaluateWithTacticalLookahead(
        bHands, bResTrick, bTNo, bAct, bPts, bVoids, allianceKittyPoints, bSeen, mySeat, bContract, rng, branchDepth - 1, napSuitScores, bPriorLed, heartQSeatBias,
      );
      if (!bestRes || (isMax ? res.score > bestRes.score : res.score < bestRes.score)) {
        bestRes = res;
      }
    }
    return bestRes || rolloutFromState(hands, trick, trickNo, active, points, voids, allianceKittyPoints, seenIds, mySeat, simContract, rng, undefined, false, napSuitScores, priorLed, heartQSeatBias);
  }

  return rolloutFromState(hands, trick, trickNo, active, points, voids, allianceKittyPoints, seenIds, mySeat, simContract, rng, undefined, false, napSuitScores, priorLed, heartQSeatBias);
}

/**
 * Paired-World (Common Random Numbers) Superhuman PIMC Search:
 *  - Evaluates active candidates against the EXACT SAME Bayesian-constrained worlds (slashing variance 5-10x!)
 *  - Uses 2-stage Successive Halving to prune hopeless moves and pour compute into top contenders
 *  - Applies adaptive 2-to-3 ply tactical minimax lookahead on narrowed top contenders
 *  - Supports multi-worker parallel sharding via `ctx._workerIndex`
 */
export function runSuperhumanSearch(
  ctx: any,
  playableLegal: Card[],
  priors?: Record<string, number>,
): {
  N: Record<string, number>;
  W: Record<string, number>;
  iterations: number;
  Nrave: Record<string, number>;
  Wrave: Record<string, number>;
  belief: BeliefModel;
} {
  const N: Record<string, number> = {};
  const W: Record<string, number> = {};
  const Nrave: Record<string, number> = {};
  const Wrave: Record<string, number> = {};
  for (const c of (ctx.legal || playableLegal) as Card[]) {
    N[c.id] = 0;
    W[c.id] = 0;
    Nrave[c.id] = 0;
    Wrave[c.id] = 0;
  }

  const belief = buildBeliefModel(ctx);
  if (playableLegal.length <= 1) {
    return { N, W, iterations: 0, Nrave, Wrave, belief };
  }

  const params: StrategyParams = ctx.params || defaultStrategy();
  const timeBudgetMs = Math.min(8000, Math.max(80, params.maxThinkTimeMs ?? 900));
  const nodeBudget = params.mctsNodeBudget ?? 60000;
  const workerSalt = Number(ctx._workerIndex) || 0;
  const rng = makeFastRng(hashCtxSeed(ctx, (workerSalt * 1000003) >>> 0));

  const baseTrick: TrickEntry[] = (ctx.trick || []).map((t: any) => ({ seat: t.seat ?? t.player, card: t.card }));
  const baseTrickNo: number = ctx.trickNo ?? 0;
  const basePoints: number[] = ctx.points ? ctx.points.slice() : [0, 0, 0, 0, 0];
  const baseAllianceKitty: number = ctx.allianceKittyPoints || 0;
  const baseSeenIds = new Set<string>();
  for (const c of ctx.playedCards || []) if (c?.id) baseSeenIds.add(c.id);
  for (const c of visibleDiscardedKitty(ctx)) if (c?.id) baseSeenIds.add(c.id);
  for (const t of baseTrick) if (t?.card?.id) baseSeenIds.add(t.card.id);
  const basePriorLed = getPriorLedSuitsSet(ctx);

  // Order initial candidates by prior so the best moves are always evaluated first even under tight time budgets
  let activeCandidates = playableLegal.slice();
  if (priors) {
    activeCandidates.sort((a, b) => (priors[b.id] ?? 0) - (priors[a.id] ?? 0));
  }

  const startTime = Date.now();
  const stage1Time = startTime + Math.floor(timeBudgetMs * 0.34);
  const stage2Time = startTime + Math.floor(timeBudgetMs * 0.62);
  let iterations = 0;
  let worldsCompleted = 0;
  let prunedStage1 = false;
  let prunedStage2 = false;

  // Enable adaptive 2-to-3 ply tactical best-response lookahead on ALL mid-game tricks!
  const lookaheadEligible = baseTrickNo <= 6 && timeBudgetMs >= 260;

  while (iterations < nodeBudget) {
    const now = Date.now();
    if (now - startTime >= timeBudgetMs) break;

    // Stage 1 Successive Halving: prune clearly dominated moves after >= 12 paired worlds
    if (!prunedStage1 && activeCandidates.length > 4 && worldsCompleted >= 12 && now >= stage1Time) {
      prunedStage1 = true;
      const ranked = activeCandidates
        .map(c => ({ c, mean: N[c.id] > 0 ? W[c.id] / N[c.id] : 0, p: priors?.[c.id] ?? 0 }))
        .sort((a, b) => (b.mean + b.p * 0.06) - (a.mean + a.p * 0.06));
      const leader = ranked[0].mean;
      const survivors = ranked.filter((x, idx) => idx < 4 || x.p >= 0.20 || (leader - x.mean) <= 0.12).map(x => x.c);
      activeCandidates = survivors.slice(0, Math.max(4, Math.ceil(activeCandidates.length / 2)));
    }

    // Stage 2 Successive Halving: narrow to top 2-3 contenders for deep 2-to-3 ply head-to-head minimax lookahead
    if (!prunedStage2 && activeCandidates.length > 3 && worldsCompleted >= 20 && now >= stage2Time) {
      prunedStage2 = true;
      const ranked = activeCandidates
        .map(c => ({ c, mean: N[c.id] > 0 ? W[c.id] / N[c.id] : 0, p: priors?.[c.id] ?? 0 }))
        .sort((a, b) => (b.mean + b.p * 0.06) - (a.mean + a.p * 0.06));
      const leader = ranked[0].mean;
      const survivors = ranked.filter((x, idx) => idx < 2 || x.p >= 0.25 || (leader - x.mean) <= 0.08).map(x => x.c);
      activeCandidates = survivors.slice(0, Math.min(3, Math.max(2, survivors.length)));
    }

    // Confidence Early-Stopping: require deeper confirmation on high budgets before stopping early
    const minStopWorlds = timeBudgetMs >= 900 ? 64 : 40;
    const minStopTopN = timeBudgetMs >= 900 ? 64 : 40;
    const minStopSecN = timeBudgetMs >= 900 ? 56 : 36;
    const minStopGap = timeBudgetMs >= 900 ? 0.18 : 0.15;
    if (timeBudgetMs >= 400 && iterations >= 260 && worldsCompleted >= minStopWorlds && activeCandidates.length >= 2 && (worldsCompleted & 3) === 0 && now >= stage1Time) {
      const ranked = activeCandidates
        .map(c => ({ n: N[c.id] || 0, mean: N[c.id] > 0 ? W[c.id] / N[c.id] : 0 }))
        .sort((a, b) => b.mean - a.mean);
      if (ranked[0].n >= minStopTopN && ranked[1].n >= minStopSecN && (ranked[0].mean - ranked[1].mean) >= minStopGap) {
        break;
      }
    }

    // Sample ONE realistic Bayesian-constrained world and evaluate ALL active candidates on THIS SAME WORLD (CRN)!
    const baseHands = sampleConstrainedWorld(belief, rng, ctx.contract);

    // Resolve this world's hidden deputy consistently across all candidates
    const worldContractBase: Contract = { ...ctx.contract };
    if (!worldContractBase.solo && !worldContractBase.revealedCall && worldContractBase.call) {
      let dep = -1;
      const inTrick = baseTrick.find(t => t.card.id === worldContractBase.call!.id);
      if (inTrick) {
        dep = inTrick.seat;
        worldContractBase.revealedCall = true;
      } else {
        for (let s = 0; s < 5; s++) {
          if (baseHands[s].some(c => c.id === worldContractBase.call!.id)) { dep = s; break; }
        }
      }
      if (dep >= 0) {
        worldContractBase.deputy = dep;
        if (dep === worldContractBase.nap) worldContractBase.solo = true;
      }
    }

    // Adaptive 2-to-3 ply opponent best-response minimax on narrowed top contenders!
    const useLookahead = lookaheadEligible && activeCandidates.length <= 3 && worldsCompleted >= 10 && now >= stage1Time;
    const lookaheadDepth =
      useLookahead && activeCandidates.length <= 2 && (baseTrickNo >= 3 || timeBudgetMs >= 700) && now >= stage2Time ? 3
        : (useLookahead && (activeCandidates.length <= 2 || timeBudgetMs >= 700) ? 2 : 1);

    for (let ci = 0; ci < activeCandidates.length; ci++) {
      if ((iterations & 7) === 0 && Date.now() - startTime >= timeBudgetMs) break;
      const cand = activeCandidates[ci];

      const hands = baseHands.map((h, s) => (s === ctx.seat ? h.filter(x => x.id !== cand.id) : h.slice()));
      const trick: TrickEntry[] = baseTrick.slice();
      const simVoids = cloneVoids(belief.voids);
      if (trick.length > 0 && cand.suit !== trick[0].card.suit) {
        simVoids[ctx.seat][trick[0].card.suit] = true;
      }
      trick.push({ seat: ctx.seat, card: cand });

      const rootContract: Contract = { ...worldContractBase };
      if (!rootContract.revealedCall && rootContract.call && cand.id === rootContract.call.id) {
        rootContract.revealedCall = true;
        if (!rootContract.solo) rootContract.deputy = ctx.seat;
      }

      let active = (ctx.seat + 1) % 5;
      let trickNo = baseTrickNo;
      const points = basePoints.slice();
      const simPriorLed = new Set<Suit>(basePriorLed);

      if (trick.length === 5) {
        simPriorLed.add(trick[0].card.suit);
        const wEntry = winningEntryFast(rootContract, trickNo, trick, false)!;
        let taken = 0;
        for (let i = 0; i < 5; i++) if (isFaceFast(trick[i].card)) taken++;
        points[wEntry.seat] += taken;
        active = wEntry.seat;
        trick.length = 0;
        trickNo++;
      }

      const simSeen = new Set<string>(baseSeenIds);
      simSeen.add(cand.id);

      let candNapScores = belief.napSuitScores;
      if (rootContract.suit === 'NT' && ctx.seat === rootContract.nap) {
        if (baseTrick.length === 0 && cand.rank === 'K') {
          if (!baseSeenIds.has(`${cand.suit}A`) && (ctx.hand || []).some((h: Card) => h.id === `${cand.suit}A`)) {
            candNapScores = { ...(belief.napSuitScores || {}), [cand.suit]: Math.max(belief.napSuitScores?.[cand.suit] ?? 0, 95) };
          } else if ((ctx.hand || []).some((h: Card) => h.id === `${cand.suit}Q`)) {
            candNapScores = { ...(belief.napSuitScores || {}), [cand.suit]: Math.max(belief.napSuitScores?.[cand.suit] ?? 0, 78) };
          }
        } else if (baseTrick.length > 0 && cand.suit !== baseTrick[0].card.suit) {
          candNapScores = { ...(belief.napSuitScores || {}), [cand.suit]: Math.min(belief.napSuitScores?.[cand.suit] ?? 0, -52) };
        }
      }

      const simRes = useLookahead
        ? evaluateWithTacticalLookahead(
            hands, trick, trickNo, active, points, simVoids, baseAllianceKitty, simSeen, ctx.seat, rootContract, rng, lookaheadDepth, candNapScores, simPriorLed, belief.cardSeatBias['♥Q'],
          )
        : rolloutFromState(
            hands, trick, trickNo, active, points, simVoids, baseAllianceKitty, simSeen, ctx.seat, rootContract, rng, belief.deputyProbs, true, candNapScores, simPriorLed, belief.cardSeatBias['♥Q'],
          );

      const sampleWeight = (useLookahead && lookaheadDepth >= 2) ? 2 : 1;
      N[cand.id] += sampleWeight;
      W[cand.id] += simRes.score * sampleWeight;
      Nrave[cand.id] += sampleWeight;
      Wrave[cand.id] += simRes.score * sampleWeight;
      for (const other of playableLegal) {
        if (other.id !== cand.id && simRes.myPlayedIds.has(other.id)) {
          Nrave[other.id]++;
          Wrave[other.id] += simRes.score;
        }
      }
      iterations++;
    }
    worldsCompleted++;
  }

  return { N, W, iterations, Nrave, Wrave, belief };
}

// ==========================================
// Pillar 5: Rollout-Verified Joint Discard & Deputy Call Optimizer
// ==========================================

function buildFullDeckExcluding(excludeIds: Set<string>): Card[] {
  const out: Card[] = [];
  for (const s of SUITS) {
    for (const r of RANKS) {
      const id = `${s}${r}`;
      if (!excludeIds.has(id)) out.push({ suit: s, rank: r, id });
    }
  }
  return out;
}

function dealRemainingFourHands(pool: Card[], rng: () => number): Card[][] {
  const copy = pool.slice();
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = copy[i]; copy[i] = copy[j]; copy[j] = tmp;
  }
  return [
    copy.slice(0, 10),
    copy.slice(10, 20),
    copy.slice(20, 30),
    copy.slice(30, 40),
  ];
}

/**
 * Evaluates a candidate `(keep10, discard2, callCard)` triple using `numWorlds` paired full-hand rollouts.
 */
function simulateFullContractFromHand(
  napHand10: Card[],
  discard2: Card[],
  trump: BidSuit,
  num: number,
  callCard: Card,
  oppDeals: Card[][][],
  rng: () => number,
): number {
  const allianceKittyPoints = discard2.filter(c => isFaceFast(c)).length;
  const seenBase = new Set<string>(discard2.map(c => c.id));
  const isSoloCall = napHand10.some(c => c.id === callCard.id);

  let totalScore = 0;
  for (let w = 0; w < oppDeals.length; w++) {
    const opp = oppDeals[w];
    const hands: Card[][] = [napHand10.slice(), opp[0].slice(), opp[1].slice(), opp[2].slice(), opp[3].slice()];
    let dep = -1;
    if (!isSoloCall) {
      for (let s = 1; s < 5; s++) {
        if (hands[s].some(c => c.id === callCard.id)) { dep = s; break; }
      }
    }
    const contract: Contract = {
      nap: 0,
      deputy: dep,
      solo: isSoloCall || dep < 0,
      suit: trump,
      num,
      call: callCard,
      revealedCall: false,
    };
    const res = rolloutFromState(
      hands,
      [],
      0,
      0, // Napoleon leads Trick 0
      [0, 0, 0, 0, 0],
      [{}, {}, {}, {}, {}],
      allianceKittyPoints,
      seenBase,
      0,
      contract,
      rng,
    );
    totalScore += res.score;
  }
  return oppDeals.length > 0 ? totalScore / oppDeals.length : 0.5;
}

/**
 * Verifies the top `K` candidate discard pairs from `evaluateKittyChoices` using paired full-hand rollouts!
 * Evaluates up to 8 candidates across 26 paired Grandmaster worlds (~70–105ms).
 */
export function optimizeDiscardWithRollout(
  hand12: Card[],
  trump: BidSuit,
  num: number,
  candidates: Array<{ discard: Card[]; callCard: Card; heuristicScore: number }>,
  timeBudgetMs = 130,
  conditioning?: AuctionConditioningInput,
): Card[] | null {
  if (!candidates.length || hand12.length !== 12) return null;
  if (candidates.length === 1) return candidates[0].discard;

  const maxTopK = timeBudgetMs >= 300 ? 14 : 10;
  const topK = candidates.slice(0, Math.min(maxTopK, candidates.length));
  const exclude = new Set<string>(hand12.map(c => c.id));
  const pool40 = buildFullDeckExcluding(exclude);

  let seed = 2166136261 >>> 0;
  for (const c of hand12) {
    for (let i = 0; i < c.id.length; i++) { seed ^= c.id.charCodeAt(i); seed = Math.imul(seed, 16777619) >>> 0; }
  }
  seed ^= (num * 2654435761) >>> 0;
  const rng = makeFastRng(seed);

  const oppDeals: Card[][][] = [];
  const targetWorlds = timeBudgetMs >= 350 ? 56 : timeBudgetMs >= 200 ? 40 : 32;
  for (let w = 0; w < targetWorlds; w++) {
    oppDeals.push(dealAuctionConditionedFourHands(pool40, rng, trump, conditioning));
  }

  const start = Date.now();
  let bestDiscard = topK[0].discard;
  let bestScore = -Infinity;

  for (let i = 0; i < topK.length; i++) {
    if (i > 0 && Date.now() - start >= timeBudgetMs) break;
    const cand = topK[i];
    const dropIds = new Set(cand.discard.map(c => c.id));
    const keep10 = hand12.filter(c => !dropIds.has(c.id));
    if (keep10.length !== 10) continue;

    const rolloutEv = simulateFullContractFromHand(keep10, cand.discard, trump, num, cand.callCard, oppDeals, rng);
    const normHeur = Math.max(0, Math.min(1, 0.5 + (cand.heuristicScore - topK[0].heuristicScore) * 0.03));
    const combined = rolloutEv * 0.90 + normHeur * 0.10;
    if (combined > bestScore) {
      bestScore = combined;
      bestDiscard = cand.discard;
    }
  }
  return bestDiscard;
}

/**
 * Verifies the top candidate deputy calls using paired auction-conditioned full-hand rollouts (~80–110ms).
 * Evaluates up to 6 candidates across 32 paired Grandmaster worlds.
 */
export function optimizeDeputyCallWithRollout(
  hand10: Card[],
  discardedKitty: Card[],
  trump: BidSuit,
  num: number,
  candidateCalls: Array<{ card: Card; heuristicScore: number }>,
  timeBudgetMs = 110,
  conditioning?: AuctionConditioningInput,
): Card | null {
  if (!candidateCalls.length || hand10.length !== 10) return null;
  const deduped: Array<{ card: Card; heuristicScore: number }> = [];
  const seenCallIds = new Set<string>();
  const maxCands = timeBudgetMs >= 280 ? 6 : 4;
  for (const c of candidateCalls) {
    if (!c?.card?.id || seenCallIds.has(c.card.id)) continue;
    seenCallIds.add(c.card.id);
    deduped.push(c);
    if (deduped.length >= maxCands) break;
  }
  if (!deduped.length) return null;
  if (deduped.length === 1) return deduped[0].card;

  const topK = deduped;
  const exclude = new Set<string>([...hand10.map(c => c.id), ...(discardedKitty || []).map(c => c.id)]);
  const pool40 = buildFullDeckExcluding(exclude);

  let seed = 1469598103 >>> 0;
  for (const c of hand10) {
    for (let i = 0; i < c.id.length; i++) { seed ^= c.id.charCodeAt(i); seed = Math.imul(seed, 16777619) >>> 0; }
  }
  seed ^= (SV[trump] || 1) * 97 + num * 31;
  const rng = makeFastRng(seed);

  const oppDeals: Card[][][] = [];
  const targetWorlds = timeBudgetMs >= 350 ? 56 : timeBudgetMs >= 200 ? 44 : 40;
  for (let w = 0; w < targetWorlds; w++) {
    oppDeals.push(dealAuctionConditionedFourHands(pool40, rng, trump, conditioning));
  }

  const start = Date.now();
  let bestCall = topK[0].card;
  let bestScore = -Infinity;
  const topHeur = topK[0].heuristicScore;

  for (let i = 0; i < topK.length; i++) {
    if (i > 0 && Date.now() - start >= timeBudgetMs) break;
    const cand = topK[i];
    const candRng = makeFastRng((seed ^ Math.imul(i + 1, 2654435761)) >>> 0);
    const rolloutEv = simulateFullContractFromHand(hand10, discardedKitty || [], trump, num, cand.card, oppDeals, candRng);
    const normHeur = Math.max(0, Math.min(1, 0.5 + (cand.heuristicScore - topHeur) * 0.14));
    const combined = rolloutEv * 0.78 + normHeur * 0.22;
    if (combined > bestScore) {
      bestScore = combined;
      bestCall = cand.card;
    }
  }
  return bestCall;
}

/**
 * Multi-Worker Parallel Search Shard Interface & Consensus Aggregator:
 * Allows 2–4 Web Workers to run independent Bayesian worlds & exact 5-trick Alpha-Beta solves in parallel,
 * then merges all exact win-rates (endgame) or paired CRN statistics (midgame) with zero variance inflation!
 */
export interface PlayShardResult {
  mode: 'forced' | 'endgame' | 'crn';
  cardId?: string;
  evMap?: Record<string, { wins: number; total: number }>;
  solvedWorlds?: number;
  N?: Record<string, number>;
  W?: Record<string, number>;
  iterations?: number;
  priors?: Record<string, number>;
  playableIds: string[];
}

export function mergePlayShardResults(
  shards: PlayShardResult[],
  legal: Card[],
): Card | null {
  if (!shards.length || !legal.length) return null;
  const legalById = new Map<string, Card>();
  for (const c of legal) legalById.set(c.id, c);

  // 1. Forced instant play
  const forced = shards.find(s => s.mode === 'forced' && s.cardId && legalById.has(s.cardId));
  if (forced && forced.cardId) return legalById.get(forced.cardId)!;

  // 2. Parallel Exact Double-Dummy Endgame Aggregation
  const endgameShards = shards.filter(s => s.mode === 'endgame' && s.evMap && (s.solvedWorlds || 0) > 0);
  if (endgameShards.length > 0) {
    const aggWins: Record<string, number> = {};
    const aggTotal: Record<string, number> = {};
    for (const sh of endgameShards) {
      for (const [id, entry] of Object.entries(sh.evMap!)) {
        if (!legalById.has(id)) continue;
        aggWins[id] = (aggWins[id] || 0) + (entry.wins || 0);
        aggTotal[id] = (aggTotal[id] || 0) + (entry.total || 0);
      }
    }
    let bestCard: Card | null = null;
    let bestAvg = -Infinity;
    let bestTot = 0;
    for (const [id, tot] of Object.entries(aggTotal)) {
      if (tot <= 0) continue;
      const avg = (aggWins[id] || 0) / tot;
      if (avg > bestAvg || (avg === bestAvg && tot > bestTot)) {
        bestAvg = avg;
        bestTot = tot;
        bestCard = legalById.get(id) || null;
      }
    }
    if (bestCard) return bestCard;
  }

  // 3. Parallel CRN PIMC Aggregation across all workers!
  const crnShards = shards.filter(s => s.mode === 'crn' && s.N && s.W);
  if (crnShards.length > 0) {
    const aggN: Record<string, number> = {};
    const aggW: Record<string, number> = {};
    const aggPrior: Record<string, number> = {};
    let priorCount = 0;
    let totalVisits = 0;

    for (const sh of crnShards) {
      for (const [id, n] of Object.entries(sh.N!)) {
        if (!legalById.has(id) || n <= 0) continue;
        aggN[id] = (aggN[id] || 0) + n;
        aggW[id] = (aggW[id] || 0) + (sh.W![id] || 0);
        totalVisits += n;
      }
      if (sh.priors) {
        priorCount++;
        for (const [id, p] of Object.entries(sh.priors)) {
          aggPrior[id] = (aggPrior[id] || 0) + p;
        }
      }
    }

    const logTotal = Math.log(Math.max(1, totalVisits) + 1);
    const minVisitsReq = totalVisits >= 12 ? 3 : 1;
    const priorWeight = totalVisits < 300 ? 0.12 : 0.05;
    let bestCard: Card | null = null;
    let bestLcb = -Infinity;
    let bestN = 0;
    for (const [id, n] of Object.entries(aggN)) {
      if (n < minVisitsReq) continue;
      const mean = (aggW[id] || 0) / n;
      const prior = priorCount > 0 ? (aggPrior[id] || 0) / priorCount : 0;
      const lcb = mean - 0.12 * Math.sqrt(logTotal / n) + prior * priorWeight;
      if (lcb > bestLcb || (lcb === bestLcb && n > bestN)) {
        bestLcb = lcb;
        bestN = n;
        bestCard = legalById.get(id) || null;
      }
    }
    if (!bestCard) {
      for (const [id, n] of Object.entries(aggN)) {
        if (n <= 0) continue;
        const mean = (aggW[id] || 0) / n;
        const prior = priorCount > 0 ? (aggPrior[id] || 0) / priorCount : 0;
        const score = mean + prior * priorWeight;
        if (score > bestLcb || (score === bestLcb && n > bestN)) {
          bestLcb = score;
          bestN = n;
          bestCard = legalById.get(id) || null;
        }
      }
    }
    if (bestCard) return bestCard;
  }

  return null;
}

/**
 * Fast Grandmaster Rollout Bid Verifier:
 * Given a 10-card hand + 2-card openKitty (optional) and a candidate trump suit,
 * picks an intelligent void-creating / face-protecting discard + deputy call and runs paired Grandmaster rollouts
 * to measure empirical pMake[13..20] and the anti-lottery rate-safe bid ceiling!
 */
export function verifyBidWithGrandmasterRollout(
  hand10: Card[],
  openKitty: Card[],
  trump: BidSuit,
  timeBudgetMs = 45,
  targetBid = 0,
  v2Ctx: V2BidRatingContext = {},
): {
  pMake: Record<number, number>;
  meanNapPts: number;
  rateSafeCeiling: number;
  bestRateEv: number;
  samples: number;
  kittyFacesByBid: Record<number, number>;
} {
  const full = openKitty.length === 2 ? [...hand10, ...openKitty] : hand10.slice();
  const isNT = trump === 'NT';
  const sameColor = isNT ? '' : sameColorSuitOf(trump);

  // Helper: run Grandmaster rollout for a specific (keep10, discard2) kitty plan
  const runPlan = (keep10: Card[], discard2: Card[], budgetMs: number, maxWorlds: number) => {
    const heldSet = new Set([...keep10.map(c => c.id), ...discard2.map(c => c.id)]);
    const keepSuitLen = (s: Suit) => keep10.filter(c => c.suit === s).length;
    const keepHas = (id: string) => keep10.some(c => c.id === id);
    const callOrder: string[] = [];
    if (!heldSet.has('♠A')) callOrder.push('♠A');
    if (!isNT && !heldSet.has(`${trump}J`)) callOrder.push(`${trump}J`);
    if (!isNT && !heldSet.has(`${sameColor}J`)) callOrder.push(`${sameColor}J`);
    if (!isNT && !heldSet.has(`${trump}A`)) callOrder.push(`${trump}A`);
    // Prioritize ♥Q before Side A/K ONLY on 18+ sweeps (or when all missing Side Aces are already held)
    const holdsAllTopRoles = heldSet.has('♠A') && (isNT || (heldSet.has(`${trump}J`) && heldSet.has(`${sameColor}J`)));
    const missingSideAceExists = SUITS.some(s => s !== trump && s !== '♠' && !heldSet.has(`${s}A`));
    const prioritizeShadowEarly = holdsAllTopRoles && (targetBid >= 18 || targetBid === 0 || !missingSideAceExists);
    if (prioritizeShadowEarly && !heldSet.has('♥Q')) callOrder.push('♥Q');
    // Score candidate Side Aces & Side Kings by Kitai (Deputy win expectation: 2-guard, K+Q combo, connector length 1..2)
    const sideAceCandidates = SUITS
      .filter(s => s !== trump && !heldSet.has(`${s}A`))
      .map(s => {
        const len = keepSuitLen(s);
        let kitaiScore = 2.6;
        if (keepHas(`${s}2`)) kitaiScore += 0.65;
        if (keepHas(`${s}K`) && keepHas(`${s}Q`)) kitaiScore += 0.85;
        else if (keepHas(`${s}K`)) kitaiScore += 0.45;
        if (len === 1) kitaiScore += 0.32;
        else if (len === 2) kitaiScore += 0.18;
        else if (len === 0) kitaiScore -= 0.45;
        else if (len >= 4) kitaiScore -= 0.25;
        return { id: `${s}A`, kitaiScore };
      });
    const sideKingSynergyCandidates = SUITS
      .filter(s => s !== trump && !heldSet.has(`${s}K`) && keepHas(`${s}A`))
      .map(s => {
        const len = keepSuitLen(s);
        let kitaiScore = 2.4 + (keepHas(`${s}2`) ? 0.55 : 0) + (keepHas(`${s}Q`) ? 0.25 : 0) + (len === 1 ? 0.20 : len >= 4 ? -0.25 : 0);
        return { id: `${s}K`, kitaiScore };
      });
    const sideCombined = [...sideAceCandidates, ...sideKingSynergyCandidates].sort((a, b) => b.kitaiScore - a.kitaiScore);
    for (const sc of sideCombined) callOrder.push(sc.id);
    if (!prioritizeShadowEarly && !heldSet.has('♥Q')) callOrder.push('♥Q');
    if (!isNT && !heldSet.has(`${trump}2`)) callOrder.push(`${trump}2`);
    if (!isNT && !heldSet.has(`${trump}K`)) callOrder.push(`${trump}K`);
    for (const s of SUITS) {
      if (s !== trump && !heldSet.has(`${s}K`) && !callOrder.includes(`${s}K`)) callOrder.push(`${s}K`);
    }
    for (const s of SUITS) {
      if (s !== trump && !heldSet.has(`${s}2`)) callOrder.push(`${s}2`);
    }
    const callId = callOrder[0] || '♠A';
    const callCard: Card = { suit: callId[0] as Suit, rank: callId.slice(1) as any, id: callId };

    const exclude = new Set<string>([...keep10.map(c => c.id), ...discard2.map(c => c.id)]);
    const pool40 = buildFullDeckExcluding(exclude);

    let seed = 2166136261 >>> 0;
    const sortedKeepIds = keep10.map(c => c.id).sort();
    for (const id of sortedKeepIds) {
      for (let i = 0; i < id.length; i++) { seed ^= id.charCodeAt(i); seed = Math.imul(seed, 16777619) >>> 0; }
    }
    seed ^= (SV[trump] || 1) * 2654435761;
    const rng = makeFastRng(seed);

    const allianceKittyPoints = discard2.filter(c => isFaceFast(c)).length;
    const seenBase = new Set<string>(discard2.map(c => c.id));
    const sampleNapPts: number[] = [];
    const start = Date.now();

    const minWorlds = budgetMs >= 50 ? 12 : 8;
    for (let w = 0; w < maxWorlds; w++) {
      if (w >= minWorlds && Date.now() - start >= budgetMs) break;
      const opp = dealRemainingFourHands(pool40, rng);
      const hands: Card[][] = [keep10.slice(), opp[0], opp[1], opp[2], opp[3]];
      let dep = -1;
      for (let s = 1; s < 5; s++) {
        if (hands[s].some(c => c.id === callCard.id)) { dep = s; break; }
      }
      // When kitty already has 1 or 2 face cards, maxPossible is 19 or 18 -> 0% all-take bust risk, so sweep candidates play all-out!
      // Only activate contract.num = 20 forced-reveal rollout on targetBid === 0 when the hand is a clear power-sweep monster;
      // otherwise simulate at realistic contract 15 so 15-17 candidate hands aren't crushed by premature reveals & ally all-out defense!
      const isClearPowerSweep =
        full.filter(isFaceFast).length >= 10 ||
        (full.some(c => c.id === '♠A') && (
          (!isNT && full.filter(c => c.suit === trump || isSameColorJFast(c, { suit: trump })).length >= 6) ||
          (isNT && full.filter(c => c.rank === 'A').length >= 3)
        ));
      const scanAllOutFor20 = allianceKittyPoints === 0 && (targetBid >= 18 || (targetBid === 0 && isClearPowerSweep));
      const fallbackHighTarget = isClearPowerSweep ? (20 - allianceKittyPoints) : 15;
      const simContractNum = scanAllOutFor20
        ? 20
        : allianceKittyPoints >= 1
          ? Math.min(20 - allianceKittyPoints, Math.max(13, targetBid || fallbackHighTarget))
          : Math.min(20, targetBid === 0 ? 15 : Math.max(13, targetBid));
      const contract: Contract = {
        nap: 0,
        deputy: dep,
        solo: dep < 0,
        suit: trump,
        num: simContractNum,
        call: callCard,
        revealedCall: false,
      };

      const points = [0, 0, 0, 0, 0];
      const voids: Array<Record<string, boolean>> = [{}, {}, {}, {}, {}];
      const seenIds = new Set<string>(seenBase);
      const priorLed = new Set<Suit>();
      const playedLog: Array<Card & { seat: number }> = [];
      let trick: TrickEntry[] = [];
      let trickNo = 0;
      let active = 0;
      let guard = 0;

      while (trickNo < 10 && guard++ < 70) {
        if (trick.length === 5) {
          priorLed.add(trick[0].card.suit);
          const wEntry = winningEntryFast(contract, trickNo, trick, false)!;
          let taken = 0;
          for (let i = 0; i < 5; i++) if (isFaceFast(trick[i].card)) taken++;
          points[wEntry.seat] += taken;
          active = wEntry.seat;
          trick = [];
          trickNo++;
          continue;
        }
        const hand = hands[active];
        if (!hand || !hand.length) break;
        const legal = legalCardsFor(hand, trick, trickNo);
        if (!legal.length) break;
        let depSuitScores: Partial<Record<Suit, number>> | undefined;
        if (isNT && active === dep && trick.length === 0) {
          depSuitScores = analyzeNapStrongSuits({
            seat: active,
            hand,
            trick,
            trickNo,
            contract,
            voids,
            playedCards: playedLog,
            discardedKitty: discard2,
            openKitty,
            allianceKittyPoints,
          }).scores;
        }
        const chosen = grandmasterChooseCard(active, hand, legal, trick, trickNo, contract, points, allianceKittyPoints, voids, rng, seenIds, undefined, true, depSuitScores, { priorLedSuits: priorLed });
        seenIds.add(chosen.id);
        playedLog.push({ ...chosen, seat: active });
        hands[active] = hand.filter(c => c.id !== chosen.id);
        if (trick.length > 0 && chosen.suit !== trick[0].card.suit) voids[active][trick[0].card.suit] = true;
        if (!contract.revealedCall && chosen.id === callCard.id) contract.revealedCall = true;
        trick.push({ seat: active, card: chosen });
        if (trick.length < 5) active = (active + 1) % 5;
      }

      const napPts = (points[0] || 0) + (contract.solo || dep < 0 ? 0 : (points[dep] || 0));
      sampleNapPts.push(napPts);
    }

    const samples = Math.max(1, sampleNapPts.length);
    const meanNapPts = sampleNapPts.reduce((a, b) => a + b, 0) / samples;
    const pMake: Record<number, number> = {};
    const isClearSweepPM =
      full.filter(isFaceFast).length >= 10 ||
      (full.some(c => c.id === '♠A') && (
        (!isNT && full.filter(c => c.suit === trump || isSameColorJFast(c, { suit: trump })).length >= 6) ||
        (isNT && full.filter(c => c.rank === 'A').length >= 3)
      ));
    const scannedAllOut = allianceKittyPoints === 0 && (targetBid >= 18 || (targetBid === 0 && isClearSweepPM));
    for (let n = 13; n <= 20; n++) {
      if (n > 20 - allianceKittyPoints) {
        pMake[n] = 0;
        continue;
      }
      let wins = 0;
      // With 0 kitty faces, landing on exact 19 without hitting 20 is extremely hard (~18%), and 18 is ~48%;
      // when kitty already has 1 or 2 face cards, winning all 10 tricks lands cleanly on 19 or 18 with ZERO all-take bust!
      const controlledDuckCredit = n <= 16 ? 0.92 : n === 17 ? 0.82 : n === 18 ? 0.48 : 0.18;
      for (const p of sampleNapPts) {
        if (n === 20) {
          if (p >= 20) wins += 1;
        } else if (p >= n && p < 20) {
          wins += 1;
        } else if (p >= 20 && scannedAllOut) {
          wins += controlledDuckCredit;
        }
      }
      pMake[n] = wins / samples;
    }

    return { pMake, meanNapPts, samples, allianceKittyPoints };
  };

  // Build base minimal-face discard + optional 1-face (19-sweep) and 2-face (18-sweep) kitty plans when 12 cards are visible
  let baseKeep10 = hand10.slice();
  let baseDiscard2: Card[] = [];
  let oneFacePlan: { keep10: Card[]; discard2: Card[] } | null = null;
  let twoFacePlan: { keep10: Card[]; discard2: Card[] } | null = null;

  if (full.length === 12) {
    const suitLen: Record<string, number> = { '♣': 0, '♦': 0, '♥': 0, '♠': 0 };
    for (const c of full) suitLen[c.suit]++;
    const hasMighty = full.some(c => c.id === '♠A');
    const scored = full.map(c => {
      const role = isRoleCardFast(c, { suit: trump });
      const isT = !isNT && c.suit === trump;
      const face = isFaceFast(c);
      const rIdx = RANK_IDX[c.rank] ?? 0;
      const guardShadow = hasMighty && c.id === '♥Q';
      const hasAceSame = full.some(h => h.suit === c.suit && h.rank === 'A' && h.id !== '♠A');
      let keepVal = (role ? 500 : 0) + (guardShadow ? 220 : 0) + (isT ? 85 + rIdx * 2 : 0) + (c.rank === 'A' ? 95 : 0) + (c.rank === '2' ? (isT ? 42 : (hasAceSame ? 88 : 56)) : 0) + (face ? 22 + rIdx : rIdx * 0.8);
      if (face && !role && !isT && c.rank !== 'A' && !guardShadow) {
        keepVal -= 8;
        // Singleton/doubleton weak off-suit face cards (K/Q/10) are prime void-creating discards
        if (!isNT && suitLen[c.suit] <= 2) keepVal -= 10;
      }
      if (!face && !isT && c.rank !== '2') {
        keepVal -= 26;
        if (!isNT && suitLen[c.suit] <= 2) keepVal -= 14;
      }
      return { c, keepVal, role, isT, face, guardShadow };
    }).sort((a, b) => a.keepVal - b.keepVal);

    baseDiscard2 = [scored[0].c, scored[1].c];
    const baseDropSet = new Set(baseDiscard2.map(d => d.id));
    baseKeep10 = full.filter(c => !baseDropSet.has(c.id));

    const baseKittyFaces = baseDiscard2.filter(c => isFaceFast(c)).length;
    // Candidate weak discardable faces (non-role, non-Ace, non-guard ♥Q, prefer non-trump & short-suit void-creators)
    const weakFaces = scored.filter(x => x.face && !x.role && !x.guardShadow && x.c.rank !== 'A' && (!x.isT || suitLen[trump] >= 6));
    const weakNonFaces = scored.filter(x => !x.face && !x.role);

    if (baseKittyFaces === 0 && weakFaces.length >= 1 && weakNonFaces.length >= 1) {
      // 1-Face kitty plan -> maxPossible=19, 0% all-take bust, ideal for 10-trick sweep 19!
      const d2 = [weakFaces[0].c, weakNonFaces[0].c];
      const drop = new Set(d2.map(x => x.id));
      oneFacePlan = { keep10: full.filter(c => !drop.has(c.id)), discard2: d2 };
    }
    if (baseKittyFaces < 2 && weakFaces.length >= 2) {
      // 2-Face kitty plan -> maxPossible=18, 0% all-take bust, ideal for 10-trick sweep 18!
      const d2 = [weakFaces[0].c, weakFaces[1].c];
      const drop = new Set(d2.map(x => x.id));
      twoFacePlan = { keep10: full.filter(c => !drop.has(c.id)), discard2: d2 };
    }
  }

  const baseWorlds = timeBudgetMs >= 70 ? 40 : 20;
  const subWorlds = timeBudgetMs >= 70 ? 26 : 14;
  const baseRes = runPlan(baseKeep10, baseDiscard2, timeBudgetMs, baseWorlds);
  const mergedPMake: Record<number, number> = { ...baseRes.pMake };
  const kittyFacesByBid: Record<number, number> = {};
  for (let n = 13; n <= 20; n++) kittyFacesByBid[n] = baseRes.allianceKittyPoints;

  // On genuine powerhouse hands (potential 18-20 sweep), also check 1-face (19-sweep) and 2-face (18-sweep) kitty plans!
  const isPowerSweepCandidate =
    full.length === 12 &&
    (baseRes.meanNapPts >= 16.8 || (baseRes.pMake[18] ?? 0) >= 0.42 || (baseRes.pMake[20] ?? 0) >= 0.25 || targetBid >= 18);

  if (isPowerSweepCandidate) {
    const subBudget = Math.max(16, Math.round(timeBudgetMs * 0.55));
    if (oneFacePlan) {
      const r1 = runPlan(oneFacePlan.keep10, oneFacePlan.discard2, subBudget, subWorlds);
      for (let n = 18; n <= 19; n++) {
        if ((r1.pMake[n] ?? 0) > (mergedPMake[n] ?? 0) + 0.02) {
          mergedPMake[n] = r1.pMake[n];
          kittyFacesByBid[n] = 1;
        }
      }
    }
    if (twoFacePlan) {
      const r2 = runPlan(twoFacePlan.keep10, twoFacePlan.discard2, subBudget, subWorlds);
      if ((r2.pMake[18] ?? 0) > (mergedPMake[18] ?? 0) + 0.02) {
        mergedPMake[18] = r2.pMake[18];
        kittyFacesByBid[18] = 2;
      }
    }
  }

  const v2EvalCtx: V2BidRatingContext = {
    ...v2Ctx,
    suit: trump,
  };
  const safeEval = evaluateV2RateSafeBidCeiling(mergedPMake, v2EvalCtx);
  let rateSafeCeiling = 12;
  for (let n = 13; n <= 20; n++) {
    const floor = MIN_BID_WIN_RATE_FLOOR[n] ?? 0.55;
    if (mergedPMake[n] >= floor && computeV2BidRatingEV(n, mergedPMake[n], v2EvalCtx).ev > 0) {
      rateSafeCeiling = n;
    }
  }

  return {
    pMake: mergedPMake,
    meanNapPts: baseRes.meanNapPts,
    rateSafeCeiling: Math.max(rateSafeCeiling, safeEval.bestBid >= 13 ? safeEval.bestBid : 12),
    bestRateEv: safeEval.bestEV,
    samples: baseRes.samples,
    kittyFacesByBid,
  };
}

/**
 * Evaluates whether Napoleon (after discard, with final 10 cards) should intentionally call a card
 * in their own hand to play Solo (1v4) instead of calling a Deputy under exact v2 rating EV
 * (+8..+28R solo high-bid bonus, 2x match score, and Peak Axis 21..26).
 */
export function evaluateIntentionalSoloWithRollout(
  hand10: Card[],
  discardedKitty: Card[],
  trump: BidSuit,
  bidNum: number,
  timeBudgetMs = 70,
  v2Ctx: V2BidRatingContext = {},
): {
  recommendSolo: boolean;
  pSolo: number;
  pNormal: number;
  soloEV: number;
  normalEV: number;
} {
  if (!Array.isArray(hand10) || hand10.length !== 10 || bidNum < 15 || !hand10.some(c => c.id === '♠A')) {
    return { recommendSolo: false, pSolo: 0, pNormal: 0, soloEV: -999, normalEV: 0 };
  }

  const isNT = trump === 'NT';
  const sameColor = isNT ? '' : sameColorSuitOf(trump);
  const roleCount =
    1 + // ♠A
    (isNT
      ? hand10.filter(c => c.rank === 'A' && c.id !== '♠A').length
      : (hand10.some(c => c.id === `${trump}J`) ? 1 : 0) + (hand10.some(c => c.id === `${sameColor}J`) ? 1 : 0));
  const trumpLen = isNT ? 0 : hand10.filter(c => c.suit === trump || (c.rank === 'J' && c.suit === sameColor)).length;
  const aces = hand10.filter(c => c.rank === 'A').length;

  // Pre-filter: only monster hands with core role control should test 1v4 Solo
  const structurallySoloCapable = isNT
    ? aces >= 3 && roleCount >= 3
    : roleCount >= 2 && trumpLen >= 5;
  if (!structurallySoloCapable) {
    return { recommendSolo: false, pSolo: 0, pNormal: 0, soloEV: -999, normalEV: 0 };
  }

  const allianceKittyPoints = (discardedKitty || []).filter(c => isFaceFast(c)).length;
  if (bidNum > 20 - allianceKittyPoints) {
    return { recommendSolo: false, pSolo: 0, pNormal: 0, soloEV: -999, normalEV: 0 };
  }

  const exclude = new Set<string>([...hand10.map(c => c.id), ...(discardedKitty || []).map(c => c.id)]);
  const pool40 = buildFullDeckExcluding(exclude);
  let seed = 2166136261 >>> 0;
  for (const id of hand10.map(c => c.id).sort()) {
    for (let i = 0; i < id.length; i++) { seed ^= id.charCodeAt(i); seed = Math.imul(seed, 16777619) >>> 0; }
  }
  seed ^= (bidNum * 131 + (SV[trump] || 1)) >>> 0;
  const rng = makeFastRng(seed);

  // Pick a reasonable non-hand baseline deputy card to estimate normal-contract pMake
  let deputyCard: Card | null = null;
  const prefIds: string[] = [];
  if (!isNT) {
    prefIds.push(`${trump}J`, `${sameColor}J`, `${trump}A`);
  }
  for (const s of SUITS) if (s !== trump) prefIds.push(`${s}A`);
  prefIds.push('♥Q');
  for (const id of prefIds) {
    const c = pool40.find(x => x.id === id);
    if (c) { deputyCard = c; break; }
  }

  const simOnce = (handsIn: Card[][], callCard: Card, depSeat: number, isSolo: boolean): number => {
    const hands = handsIn.map(h => h.slice());
    const contract: Contract = {
      nap: 0,
      deputy: depSeat,
      solo: isSolo,
      suit: trump,
      num: bidNum,
      call: callCard,
      revealedCall: false,
    };
    const points = [0, 0, 0, 0, 0];
    const voids: Array<Record<string, boolean>> = [{}, {}, {}, {}, {}];
    const seenIds = new Set<string>((discardedKitty || []).map(c => c.id));
    const priorLed = new Set<Suit>();
    let trick: TrickEntry[] = [];
    let trickNo = 0;
    let active = 0;
    let guard = 0;
    while (trickNo < 10 && guard++ < 70) {
      if (trick.length === 5) {
        priorLed.add(trick[0].card.suit);
        const wEntry = winningEntryFast(contract, trickNo, trick, false)!;
        let taken = 0;
        for (let i = 0; i < 5; i++) if (isFaceFast(trick[i].card)) taken++;
        points[wEntry.seat] += taken;
        active = wEntry.seat;
        trick = [];
        trickNo++;
        continue;
      }
      const hand = hands[active];
      if (!hand || !hand.length) break;
      const legal = legalCardsFor(hand, trick, trickNo);
      if (!legal.length) break;
      const chosen = grandmasterChooseCard(active, hand, legal, trick, trickNo, contract, points, allianceKittyPoints, voids, rng, seenIds, undefined, true, undefined, { priorLedSuits: priorLed });
      seenIds.add(chosen.id);
      hands[active] = hand.filter(c => c.id !== chosen.id);
      if (trick.length > 0 && chosen.suit !== trick[0].card.suit) voids[active][trick[0].card.suit] = true;
      if (!contract.revealedCall && chosen.id === callCard.id) contract.revealedCall = true;
      trick.push({ seat: active, card: chosen });
      if (trick.length < 5) active = (active + 1) % 5;
    }
    return (points[0] || 0) + (isSolo || depSeat < 0 ? 0 : (points[depSeat] || 0));
  };

  const soloCallCard = hand10.find(c => c.id === '♠A') || hand10[hand10.length - 1];
  const maxWorlds = timeBudgetMs >= 60 ? 22 : 14;
  const minWorlds = 8;
  const start = Date.now();
  let soloWins = 0;
  let normWins = 0;
  let worlds = 0;

  for (let w = 0; w < maxWorlds; w++) {
    if (w >= minWorlds && Date.now() - start >= timeBudgetMs) break;
    const opp = dealRemainingFourHands(pool40, rng);
    const handsBase: Card[][] = [hand10.slice(), opp[0], opp[1], opp[2], opp[3]];

    const ptsSolo = simOnce(handsBase, soloCallCard, 0, true);
    const madeSolo = bidNum === 20 ? ptsSolo >= 20 : (ptsSolo >= bidNum && ptsSolo < 20);
    if (madeSolo) soloWins += 1;

    if (deputyCard) {
      let dep = -1;
      for (let s = 1; s < 5; s++) if (handsBase[s].some(c => c.id === deputyCard!.id)) { dep = s; break; }
      const ptsNorm = simOnce(handsBase, deputyCard, dep, dep < 0);
      const madeNorm = bidNum === 20 ? ptsNorm >= 20 : (ptsNorm >= bidNum && ptsNorm < 20);
      if (madeNorm) normWins += 1;
    }
    worlds++;
  }

  const n = Math.max(1, worlds);
  const pSolo = soloWins / n;
  const pNormal = deputyCard ? (normWins / n) : pSolo;

  const minSoloFloor = bidNum >= 18 ? 0.84 : bidNum >= 16 ? 0.78 : 0.75;
  const soloEV = computeV2BidRatingEV(bidNum, pSolo, { ...v2Ctx, suit: trump, solo: true }).ev;
  const normalEV = computeV2BidRatingEV(bidNum, pNormal, { ...v2Ctx, suit: trump, solo: false }).ev;

  const recommendSolo = pSolo >= minSoloFloor && soloEV > normalEV + 4.0;
  return { recommendSolo, pSolo, pNormal, soloEV, normalEV };
}
