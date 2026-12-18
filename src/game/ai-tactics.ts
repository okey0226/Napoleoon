// ai-tactics.ts — Precision MECE Tactical Engine, PIMC αβ Endgame, RAVE+PUCT MCTS & Progressive Auction

import {
  SUITS,
  RANKS,
  SV,
  FACE,
  defaultStrategy,
  isSameColorSuit,
  sameColorSuitOf,
  playExperienceKey,
  rankTierOf,
  trickPhaseOf,
  pointsTierOf,
  experienceConfidence,
  legalCardsFor,
} from './constants.ts';
import type {
  BidEntry,
  BidSignalInfo,
  BidSuit,
  Card,
  Contract,
  GameCtx,
  StrategyParams,
  Suit,
  TrickEntry,
} from './constants.ts';
import { classifySituation, hashSituation, deriveSeedFromSituation, isKnownTeammate } from './situation.ts';
import { evaluateSameTwo, shouldAvoidACut, isKnownEnemySeat } from './same-two.ts';
import { analyzeCombinations } from './combinations.ts';
import { selectTactic } from './tactics.ts';
import { isPointsGuaranteedForDeclareWin } from './all-last-contract.ts';
import {
  decidePlayFromTrickAnalysis,
  isCurrentWinnerLocked,
  pickWeakestNonCovering,
  pickBestFeedToAlly,
  getRemainingSeats,
  getPrunedLegalForMCTS,
  analyzeNTMightyPlan,
  classifyNTWinnersAndLosers,
  analyzeNapStrongSuits,
  shouldDeputyRevealCalledCard17Plus,
  evaluateNapoleonPlayStyleLead,
  evaluateDeputyMightyEscapeOnAllyWin,
  evaluateDeputyMightyOnNapShadow,
  hasSuitBeenLedPrior,
  getPriorLedSuitsSet,
} from './trick-analysis.ts';
import {
  computeProperBidByStrategy,
  shouldBidByStrategy,
  analyzeHandForBid,
  evaluateKittyChoices,
  evaluateDeputyCallForBid,
} from './bid-strategy.ts';
import {
  solveEndgamePIMC,
  runSuperhumanSearch,
  chooseColorDeputyCard,
  optimizeDiscardWithRollout,
  optimizeDeputyCallWithRollout,
  filterDominatedBlunders,
  isAceVulnerableToSameTwo,
  verifyBidWithGrandmasterRollout,
  evaluateIntentionalSoloWithRollout,
  grandmasterChooseCard,
  mergePlayShardResults,
  applyCheapestGuaranteedFollowGuard,
  type PlayShardResult,
  type ExtraPlayContext,
} from './ai-superhuman.ts';
import {
  resolveBooleanSwitch,
  resolveMightyUraMode,
  isMightyOrUraJackCard,
  applyPostRevealSpendRestoration,
} from './post-reveal-spend.ts';
import {
  applyAllStrictPlayGuards,
  applyStrictFollowGuards,
  applyStrictLeadGuards,
  shouldSuppressDeputyRevealForStrictGuards,
} from './strict-play-guards.ts';
import {
  visibleDiscardedKitty,
  extractAuctionRoleAppeals,
  computeNearCriticalTrailingFaces,
  isNapStrongLeadHold,
  evaluateSameTwoAllyFeed,
  chooseAllTakeMiddleCard,
  analyzeAllianceEndgameGuardPlan,
  evaluateContractPlayTier,
} from './ai-precision.ts';
import { AI_RULE_VERSION } from './ai-self-learn.ts';
import { classifyAuctionBid } from './online-room-utils.ts';
export { extractAuctionRoleAppeals } from './ai-precision.ts';
import {
  MIN_BID_WIN_RATE_FLOOR,
  computePeakAxisEvaluation,
  computeV2BidRatingEV,
  computeV2PassRatingEV,
  type V2BidRatingContext,
} from './external-rating.ts';

// ============================================================
// Deterministic RNG helpers
// ============================================================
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

function getCtxRng(ctx: any, salt = 0): () => number {
  if (ctx?._rng) return ctx._rng;
  const seed = deriveSeedFromSituation(ctx, salt);
  return makeRng(seed);
}

// ==========================================
// Experience DB Hash & Similarity (zero pre-reveal deputy leak)
// ==========================================
function isViewerKnownNapSide(viewerSeat: number, targetSeat: number, contract: Contract | null | undefined, viewerHand?: Card[]): boolean {
  if (!contract) return false;
  if (targetSeat === contract.nap) return true;
  if (contract.solo) return false;
  if (contract.revealedCall && targetSeat === contract.deputy) return true;
  if (viewerSeat === targetSeat && contract.call && Array.isArray(viewerHand) && viewerHand.some(c => c.id === contract.call?.id)) {
    return true;
  }
  return false;
}

export function getStateHash(ctx: any): string {
  const contract: Contract = ctx.contract;
  const amDeputySelf = !contract.solo && (
    (contract.revealedCall && ctx.seat === contract.deputy)
    || (!contract.revealedCall && !!contract.call && (ctx.hand || []).some((c: Card) => c.id === contract.call?.id))
  );
  const role = ctx.seat === contract.nap ? 'N' : (amDeputySelf ? 'D' : 'A');
  const rem = 10 - (ctx.trickNo ?? 0);
  const suit = contract.suit;
  const pointCards = (ctx.hand || [])
    .filter((c: Card) => FACE.includes(c.rank) && c.id !== '♠A' && !isRoleJ(c, contract))
    .map((c: Card) => c.id)
    .sort()
    .join(',');
  const nonPointCounts = SUITS.map(s => (ctx.hand || []).filter((c: Card) => c.suit === s && !FACE.includes(c.rank)).length).join('');
  const roleFlags =
    ((ctx.hand || []).some((c: Card) => c.id === '♠A') ? 'M' : '') +
    ((ctx.hand || []).some((c: Card) => isTrumpJ(c, contract)) ? 'T' : '') +
    ((ctx.hand || []).some((c: Card) => isSameColorJ(c, contract)) ? 'S' : '');
  const trick: TrickEntry[] = ctx.trick || [];
  const lead = trick.length ? trick[0].card.suit : '-';
  const ptsInTrick = trick.filter(e => FACE.includes(e.card.rank)).length;
  let winnerTeam = '-';
  if (trick.length) {
    const w = winningEntry(contract, ctx.trickNo ?? 0, trick);
    if (w) winnerTeam = isKnownTeammate(ctx.seat, w.seat, contract, ctx.hand) ? 'M' : 'E';
  }
  const legalCount = (ctx.legal || []).length;
  return `${role}_${rem}_${suit}_${pointCards}_${nonPointCounts}_${roleFlags}_${lead}_${ptsInTrick}_${winnerTeam}_${legalCount}`;
}

export function getSimilarityDistance(hash1: string, hash2: string): number {
  const p1 = hash1.split('_');
  const p2 = hash2.split('_');
  if (p1.length < 10 || p2.length < 10) return 999;
  let dist = 0;
  dist += Math.abs(Number(p1[1]) - Number(p2[1])) * 3.0;
  const p1Points = p1[3] ? p1[3].split(',').length : 0;
  const p2Points = p2[3] ? p2[3].split(',').length : 0;
  dist += Math.abs(p1Points - p2Points) * 2.0;
  const p1Counts = p1[4].split('').map(Number);
  const p2Counts = p2[4].split('').map(Number);
  dist += p1Counts.reduce((sum, c, i) => sum + Math.abs(c - p2Counts[i]), 0) * 0.5;
  dist += Math.abs(Number(p1[7]) - Number(p2[7])) * 1.5;
  if (p1[5] !== p2[5]) dist += 1.0;
  if (p1[6] !== p2[6]) dist += 0.5;
  return dist;
}

// ==========================================
// Core Helpers
// ==========================================
export function isTrump(contract: { suit?: string } | null | undefined, c: Card): boolean {
  return !!contract && contract.suit !== 'NT' && c.suit === contract.suit;
}
function isTrumpJ(c: Card, contract: { suit?: string } | null | undefined): boolean {
  return !!contract && contract.suit !== 'NT' && c.rank === 'J' && c.suit === contract.suit;
}
function isSameColorJ(c: Card, contract: { suit?: string } | null | undefined): boolean {
  return !!contract && contract.suit !== 'NT' && c.rank === 'J' && c.suit !== contract.suit && isSameColorSuit(c.suit, contract.suit || '');
}
function isRoleJ(c: Card, contract: { suit?: string } | null | undefined): boolean {
  return c.rank === 'J' && (isTrumpJ(c, contract) || isSameColorJ(c, contract));
}
function isRoleCardBase(c: Card, contract: { suit?: string } | null | undefined): boolean {
  return c.id === '♠A' || c.id === '♥Q' || isRoleJ(c, contract);
}
function isTeamNap(seat: number, contract: Contract | null | undefined): boolean {
  if (!contract) return false;
  return seat === contract.nap || (!contract.solo && !!contract.revealedCall && seat === contract.deputy);
}

export function cardPower(
  contract: { suit?: string } | null | undefined,
  trickNo: number,
  card: Card,
  trick: TrickEntry[],
  strictAllSame = false,
): number {
  const led = trick.length > 0 ? trick[0].card.suit : card.suit;
  const allSame = trick.every(x => x.card.suit === led);
  const sameTwoEligible = allSame && (!strictAllSame || trick.length >= 5);
  const mighty = trick.some(x => x.card.id === '♠A');
  if (mighty && card.id === '♥Q') return 10000;
  if (card.id === '♠A') return 9000;
  if (contract && contract.suit !== 'NT' && card.rank === 'J' && card.suit === contract.suit) return 8000;
  if (contract && contract.suit !== 'NT' && card.rank === 'J' && card.suit !== contract.suit && isSameColorSuit(card.suit, contract.suit || '')) return 7000;
  if (trickNo > 0 && sameTwoEligible && card.suit === led && card.rank === '2') return 6000;
  if (isTrump(contract, card)) return 5000 + RANKS.indexOf(card.rank);
  if (card.suit === led) return 3000 + RANKS.indexOf(card.rank);
  return 1000 + RANKS.indexOf(card.rank);
}

export function winningEntry(
  contract: { suit?: string } | null | undefined,
  trickNo: number,
  trick: TrickEntry[],
  strictAllSame = false,
): TrickEntry | null {
  if (!trick || !trick.length) return null;
  return trick.reduce((best, x) =>
    cardPower(contract, trickNo, x.card, trick, strictAllSame) >
    cardPower(contract, trickNo, best.card, trick, strictAllSame)
      ? x
      : best,
    trick[0],
  );
}

function suitValue(hand: Card[], suit: string): number {
  const weight: Record<string, number> = { '10': 1, J: 1.8, Q: 2.6, K: 3.5, A: 4.7 };
  const cards = hand.filter(c => c.suit === suit);
  return cards.reduce((n, c) => n + (weight[c.rank] || 0), 0) + Math.max(0, cards.length - 3) * 0.75;
}

export function handStrength(hand: Card[]): number {
  if (!Array.isArray(hand) || !hand.length) return 0;
  const base = hand.reduce((n, c) => n + (RANKS.indexOf(c.rank) > 9 ? 1.25 : RANKS.indexOf(c.rank) > 7 ? 0.45 : 0) + (c.rank === 'A' ? 0.35 : 0), 0);
  return base + Math.max(...SUITS.map(s => suitValue(hand, s))) * 0.3;
}

export function strongestSuit(hand: Card[], suits: readonly string[] = SUITS): string {
  return suits.slice().sort((a, b) => suitValue(hand, b) - suitValue(hand, a) || SV[b] - SV[a])[0];
}

export function colorStrength(hand: Card[], trump: string, params?: Partial<StrategyParams>): number {
  const base = handStrength(hand);
  const trumps = hand.filter(c => c.suit === trump);
  const trumpPenalty = trumps.length === 0 ? -5.0 : trumps.length === 1 ? -2.0 : 0;
  return base + trumpPenalty + trumps.length * 0.5 + (params?.trumpBonus || 0.6) * trumps.length * 0.2;
}

export function ntHandStrength(hand: Card[], params?: Partial<StrategyParams>): number {
  const lengths = SUITS.map(s => hand.filter(c => c.suit === s).length);
  const maxLen = Math.max(...lengths);
  const minLen = Math.min(...lengths);
  let score = 0;
  for (const suit of SUITS) {
    const cards = hand.filter(c => c.suit === suit);
    score += cards.length * 0.3;
    if (cards.some(c => c.rank === 'A')) score += (params?.ntAceWeight ?? 1.5);
    if (cards.some(c => c.rank === 'K')) score += 1.0;
    if (cards.some(c => c.rank === 'Q')) score += 0.6;
    if (cards.length >= 4) score += (params?.ntSuitLengthBonus ?? 1.2) * (cards.length - 3) * 0.5;
    if (cards.some(c => c.rank === 'A') && !cards.some(c => c.rank === '2')) {
      const len = cards.length;
      score -= len >= 3 ? 0.5 : len >= 2 ? 0.3 : 0.15;
    }
  }
  if (minLen === 0) score -= 2.5; else if (minLen === 1) score -= 1.0;
  if (maxLen >= 6) score -= 1.5; else if (maxLen >= 5 && minLen <= 2) score -= 0.5;
  if (maxLen <= 4 && minLen >= 2) score += 1.0;
  if (hand.some(c => c.id === '♠A')) score += (params?.ntMightyBonus ?? 2.5);
  return score;
}

export function soloAdjustedStrength(hand: Card[], trump: string): number {
  const base = handStrength(hand);
  const trumps = hand.filter(c => c.suit === trump);
  const trumpPenalty = trumps.length === 0 ? -5.0 : trumps.length === 1 ? -2.0 : 0;
  const hasMighty = hand.some(c => c.id === '♠A');
  const hasTrumpJ = trump !== 'NT' && hand.some(c => c.rank === 'J' && c.suit === trump);
  return base + trumpPenalty + trumps.length * 0.5 + (hasMighty ? 1.5 : 0) + (hasTrumpJ ? 1.0 : 0);
}

// ==========================================
// Bayesian Hand Inference
// ==========================================
function getSeatArchetype(seat: number, bidHistory: any[]): string {
  const theirBids = (bidHistory || []).filter(b => b.seat === seat && (b.num || 0) >= 13);
  if (theirBids.length === 0) return 'unknown';
  const maxBid = Math.max(...theirBids.map(b => b.num));
  const suits = new Set(theirBids.map(b => b.suit));
  if (maxBid >= 16 && suits.size >= 2) return 'aggressive';
  if (maxBid <= 14 && suits.size === 1) return 'conservative';
  return 'balanced';
}

function computeBayesianSuitLikelihood(
  mySeat: number,
  bidHistory: any[],
  playedCards: any[],
  voids: Array<Record<string, boolean>>,
  params?: Partial<StrategyParams>,
): Array<Record<string, number>> {
  const likelihood: Array<Record<string, number>> = [{}, {}, {}, {}, {}];
  if (bidHistory) {
    bidHistory.forEach(b => {
      if (b.seat !== mySeat && b.suit && b.suit !== 'NT' && b.suit !== 'PASS' && (b.num || 0) >= 13) {
        likelihood[b.seat][b.suit] = (likelihood[b.seat][b.suit] || 0) + (b.num - 12) * (params?.bayesBidWeight ?? 1.0);
      }
    });
  }
  for (const pc of (playedCards || [])) {
    if (pc.seat === mySeat || pc.seat === undefined) continue;
    likelihood[pc.seat][pc.suit] = (likelihood[pc.seat][pc.suit] || 0) - (params?.bayesFollowWeight ?? 0.5) * 0.3;
  }
  for (let s = 0; s < 5; s++) {
    if (s === mySeat) continue;
    for (const suit of SUITS) {
      if (voids?.[s]?.[suit]) likelihood[s][suit] = -Infinity;
    }
  }
  return likelihood;
}

function computeBidSpeedBonus(seat: number, bidHistory: any[], params?: Partial<StrategyParams>): number {
  if (!bidHistory) return 0;
  let bonus = 0;
  bidHistory.forEach(b => {
    if (b.seat === seat && b.suit !== 'NT' && b.bidAt && b.roundStartAt) {
      const speed = b.bidAt - b.roundStartAt;
      if (speed < (params?.bidSpeedFastThreshold ?? 500)) bonus += (params?.bidSpeedFastBonus ?? 0.2);
      else if (speed > (params?.bidSpeedSlowThreshold ?? 3000)) bonus += (params?.bidSpeedSlowBonus ?? -0.1);
    }
  });
  return bonus;
}

function sampleOpponentHands(
  myHand: Card[],
  bidHistory: any[],
  mySeat: number,
  openKitty: Card[],
  playedCards: any[],
  voids: Array<Record<string, boolean>>,
  params: Partial<StrategyParams>,
  rng: () => number,
): Card[][] {
  if (typeof rng !== 'function') {
    const seedBase = (myHand || []).map(c => c.id).sort().join('|');
    let h = 2166136261 >>> 0;
    for (let i = 0; i < seedBase.length; i++) { h ^= seedBase.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
    rng = makeRng(h || 1);
  }

  const used = new Set(myHand.map(c => c.id));
  (openKitty || []).forEach(c => used.add(c.id));
  (playedCards || []).forEach(c => used.add(c.id));
  const remaining: Card[] = [];
  for (const s of SUITS) {
    for (const r of RANKS) {
      const id = `${s}${r}`;
      if (!used.has(id)) remaining.push({ suit: s, rank: r, id });
    }
  }
  const otherSeats = [0, 1, 2, 3, 4].filter(s => s !== mySeat);
  const suitLikelihood = computeBayesianSuitLikelihood(mySeat, bidHistory, playedCards, voids, params);

  const archetypes = otherSeats.map(s => ({
    seat: s,
    archetype: getSeatArchetype(s, bidHistory),
    speedBonus: computeBidSpeedBonus(s, bidHistory, params),
    isRandom: rng() < (params?.opponentArchetypeMix ?? 0.3),
  }));
  const archetypeMap: Record<number, any> = {};
  archetypes.forEach(a => { archetypeMap[a.seat] = a; });

  const handCounts = otherSeats.map(s => Math.max(0, 10 - (playedCards || []).filter(c => c.seat === s).length));
  const others: Card[][] = otherSeats.map(() => []);
  const pool = remaining.slice();

  for (let round = 0; round < 10 && pool.length > 0; round++) {
    for (let i = 0; i < otherSeats.length && pool.length > 0; i++) {
      if (others[i].length >= handCounts[i]) continue;
      const seat = otherSeats[i];
      const info = archetypeMap[seat];
      let bestIdx = -1;
      let bestScore = -Infinity;
      for (let k = 0; k < pool.length; k++) {
        const c = pool[k];
        const like = suitLikelihood[seat][c.suit] || 0;
        if (like === -Infinity) continue;
        let score: number;
        if (info.isRandom) score = rng();
        else if (info.archetype === 'aggressive') score = like + RANKS.indexOf(c.rank) * 0.3 + rng() * 0.6;
        else if (info.archetype === 'conservative') {
          const isDeclared = bidHistory?.some(b => b.seat === seat && b.suit === c.suit);
          score = (isDeclared ? like * 1.5 : like * 0.5) + rng() * 0.6;
        } else score = like + rng() * 0.6;
        score += info.speedBonus;
        if (score > bestScore) { bestScore = score; bestIdx = k; }
      }
      if (bestIdx < 0) bestIdx = Math.floor(rng() * pool.length);
      others[i].push(pool.splice(bestIdx, 1)[0]);
    }
  }
  while (pool.length > 0) {
    let assigned = false;
    for (let i = 0; i < otherSeats.length && pool.length > 0; i++) {
      if (others[i].length < handCounts[i]) { others[i].push(pool.shift()!); assigned = true; }
    }
    if (!assigned) pool.shift();
  }
  return others;
}

// ==========================================
// PIMC Bid Plan Evaluation
// ==========================================
function computeMECESuitWins(hand: Card[], playedCards: any[], suit: string, trump: string, voids: any[], seat: number, rng: () => number): number {
  const myCards = hand.filter(c => c.suit === suit).sort((a, b) => RANKS.indexOf(b.rank) - RANKS.indexOf(a.rank));
  if (!myCards.length) return 0;
  const playedRanks = new Set(playedCards.filter(c => c.suit === suit).map(c => c.rank));
  const unseenRanks = RANKS.filter(r => !playedRanks.has(r) && !myCards.some(c => c.rank === r)).sort((a, b) => RANKS.indexOf(b) - RANKS.indexOf(a));
  let wins = 0;
  for (let i = 0; i < myCards.length; i++) {
    const myCard = myCards[i];
    const opponentCard = unseenRanks[i];
    if (!opponentCard) wins++;
    else if (RANKS.indexOf(myCard.rank) > RANKS.indexOf(opponentCard)) wins++;
    else if (trump !== 'NT' && voids[seat]?.[suit] && (rng ? rng() : 0.5) < 0.3) continue;
  }
  const myTwo = myCards.find(c => c.rank === '2');
  if (myTwo) {
    const playedInSuit = playedCards.filter(c => c.suit === suit).length;
    const voidCount = [0, 1, 2, 3, 4].filter(s => s !== seat && voids[s]?.[suit]).length;
    if (playedInSuit >= 4 && (voidCount === 0 || trump === 'NT')) wins++;
  }
  return wins;
}

function computeSurePoints(hand: Card[], trump: string, _openKitty: Card[], playedCards: any[], voids: any[], seat: number, rng: () => number): number {
  let sure = 0;
  const hasMighty = hand.some(c => c.id === '♠A');
  const trumpJ = trump !== 'NT' ? hand.find(c => c.rank === 'J' && c.suit === trump) : null;
  const sameColorJ = trump !== 'NT' ? hand.find(c => c.rank === 'J' && c.suit !== trump && isSameColorSuit(c.suit, trump)) : null;
  if (hasMighty) sure += 1;
  if (trumpJ) sure += 1;
  else if (sameColorJ) sure += 0.6;
  for (const suit of SUITS) {
    if (suit === trump) continue;
    sure += computeMECESuitWins(hand, playedCards, suit, trump, voids, seat, rng);
  }
  if (trump !== 'NT') sure += computeMECESuitWins(hand, playedCards, trump, trump, voids, seat, rng);
  return sure;
}

function smartRolloutPlay(seat: number, mySeat: number, allySeat: number, hand: Card[], trick: TrickEntry[], trump: BidSuit, trickNo: number): Card | null {
  const led = trick.length ? trick[0].card.suit : null;
  let legal = !led ? hand : (hand.some(c => c.suit === led) ? hand.filter(c => c.suit === led) : hand);
  if (!legal.length) return null;
  if (trickNo === 0 && !led && legal.some(c => c.rank !== '2')) legal = legal.filter(c => c.rank !== '2');
  if (trick.some(e => e.card.id === '♥Q')) {
    const safeLegal = legal.filter(c => c.id !== '♠A');
    if (safeLegal.length > 0) legal = safeLegal;
  }
  const contract: any = { suit: trump };
  const isMyTeam = seat === mySeat || seat === allySeat;
  const currentWinner = trick.length ? winningEntry(contract, trickNo, trick) : null;
  const isMyTeamWinning = currentWinner && (currentWinner.seat === mySeat || currentWinner.seat === allySeat);
  const powerOf = (card: Card) => cardPower(contract, trickNo, card, [...trick, { seat, card }]);
  if (trick.length === 0) return legal.reduce((best, c) => (powerOf(c) > powerOf(best) ? c : best), legal[0]);
  if (isMyTeam && isMyTeamWinning) {
    const mediumFaces = legal.filter(c => !isRoleJ(c, contract) && ['10', 'J', 'Q'].includes(c.rank));
    if (mediumFaces.length) return mediumFaces.reduce((best, c) => (powerOf(c) < powerOf(best) ? c : best), mediumFaces[0]);
    const otherCards = legal.filter(c => !['K', 'A'].includes(c.rank) && !isRoleJ(c, contract));
    if (otherCards.length) return otherCards.reduce((best, c) => (powerOf(c) < powerOf(best) ? c : best), otherCards[0]);
    return legal.reduce((best, c) => (powerOf(c) < powerOf(best) ? c : best), legal[0]);
  }
  const winningCards = legal.filter(c => winningEntry(contract, trickNo, [...trick, { seat, card: c }])?.seat === seat);
  if (winningCards.length) return winningCards.reduce((best, c) => (powerOf(c) < powerOf(best) ? c : best), winningCards[0]);
  return legal.reduce((best, c) => (powerOf(c) < powerOf(best) ? c : best), legal[0]);
}

function determineVirtualAlly(myHand: Card[], bidHistory: any[], mySeat: number, contract: any, rng: () => number): number {
  const missingStrong = ['♠A', '♠J', '♥J', '♦J', '♣J'].filter(id => !myHand.some(c => c.id === id));
  if (missingStrong.length === 0) return mySeat;
  const otherSeats = [0, 1, 2, 3, 4].filter(s => s !== mySeat);
  const r = rng ? rng() : 0.5;
  let bestAlly = otherSeats[Math.floor(r * otherSeats.length)];
  if (bidHistory) {
    const callSuit = contract?.call?.suit;
    const suitBids: Record<number, number> = {};
    bidHistory.forEach(b => {
      if (b.seat === mySeat || b.suit === 'NT' || (b.num || 0) < 13) return;
      let weight = b.num - 12;
      if (callSuit && b.suit === callSuit) weight += 3.0;
      suitBids[b.seat] = (suitBids[b.seat] || 0) + weight;
    });
    let maxBid = 0;
    for (const s of otherSeats) { if (suitBids[s] && suitBids[s] > maxBid) { maxBid = suitBids[s]; bestAlly = s; } }
  }
  return bestAlly;
}

function estimateWinningPointsPIMC(
  hand: Card[],
  trump: BidSuit,
  params: StrategyParams,
  bidHistory: any[],
  mySeat: number,
  openKitty: Card[],
  timeBudgetMs: number,
  playedCards: any[],
  voids: any[],
  _seat: number,
  contract: any,
  seed = 0,
) {
  const startTime = Date.now();
  const rng = makeRng(seed);
  let samples = 0;
  const maxSamples = Math.min(72, params?.bidMaxSamples ?? 30);
  const realPolicyRate = params?.bidRolloutRealPolicyRate ?? 1.0;
  const realPolicyMaxTrick = params?.bidRealPolicyMaxTrick ?? 10;
  const loseStats = Array.from({ length: 11 }, () => ({ count: 0, totalEnemyPts: 0 }));
  const winStats = Array.from({ length: 11 }, () => ({ count: 0, totalMyPts: 0 }));
  const mySamplePoints: number[] = [];
  let totalMyPts = 0;

  while (samples < maxSamples && Date.now() - startTime < timeBudgetMs) {
    const allySeat = determineVirtualAlly(hand, bidHistory, mySeat, contract, rng);
    const others = sampleOpponentHands(hand, bidHistory, mySeat, openKitty, playedCards, voids, params, rng);
    const hands: Card[][] = [[], [], [], [], []];
    hands[mySeat] = hand.map(c => ({ ...c }));
    let oIdx = 0;
    for (let s = 0; s < 5; s++) { if (s !== mySeat) hands[s] = others[oIdx++].map(c => ({ ...c })); }

    let enemyPoints = 0, enemyTricks = 0, teamTricks = 0, teamPoints = 0;
    let active = mySeat;
    const simPoints = [0, 0, 0, 0, 0];
    const trickCount = hand.length;
    for (let t = 0; t < trickCount; t++) {
      if (!hands[mySeat].length) break;
      const trick: TrickEntry[] = [];
      for (let i = 0; i < 5; i++) {
        const seat2 = (active + i) % 5;
        const seatHand = hands[seat2];
        if (!seatHand.length) break;
        const legal = legalCardsFor(seatHand, trick, t);
        let chosen: Card | null = null;
        if (t < realPolicyMaxTrick && rng() < realPolicyRate) {
          try {
            const ctx: any = {
              seat: seat2,
              contract: { suit: trump, nap: mySeat, solo: false, deputy: allySeat, revealedCall: true, call: null },
              legal, hand: seatHand, trick, trickNo: t,
              playedCards, voids,
              params: { ...params, enableTacticEngine: false, enableTrickAnalysis: true, enableEndgameSearch: false },
              isCurrentNapWinning: false, isRevealed: true,
              lastSeat: trick.length === 4,
              points: simPoints.slice(),
              allianceKittyPoints: 0,
              isRollout: true,
            };
            chosen = chooseCardToPlay(ctx);
          } catch { chosen = null; }
        }
        if (!chosen || !legal.some(c => c.id === chosen!.id)) {
          chosen = smartRolloutPlay(seat2, mySeat, allySeat, seatHand, trick, trump, t);
        }
        if (!chosen) break;
        trick.push({ seat: seat2, card: chosen });
        hands[seat2] = seatHand.filter(c => c.id !== chosen!.id);
      }
      if (trick.length < 5) break;
      const winner = winningEntry({ suit: trump }, t, trick)!;
      const pts = trick.filter(e => FACE.includes(e.card.rank)).length;
      simPoints[winner.seat] += pts;
      if (winner.seat !== mySeat && winner.seat !== allySeat) { enemyTricks++; enemyPoints += pts; }
      else { teamTricks++; teamPoints += pts; }
      active = winner.seat;
    }
    loseStats[enemyTricks].count++;
    loseStats[enemyTricks].totalEnemyPts += enemyPoints;
    winStats[teamTricks].count++;
    winStats[teamTricks].totalMyPts += teamPoints;
    mySamplePoints.push(teamPoints);
    totalMyPts += teamPoints;
    samples++;
  }

  const lossTable = params.lossPointMap || [0, 2, 4, 5, 7, 9, 11, 13, 15, 17, 20];
  const winTable = params.winPointMap || [0, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20];
  let totalExpectedEnemyPts = 0;
  loseStats.forEach((st, tricks) => {
    if (st.count === 0) return;
    totalExpectedEnemyPts += (lossTable[tricks] ?? (st.totalEnemyPts / st.count)) * (st.count / Math.max(1, samples));
  });
  const expectedFromEnemy = Math.max(0, 20 - totalExpectedEnemyPts);
  let totalExpectedMyPts = 0;
  winStats.forEach((st, tricks) => {
    if (st.count === 0) return;
    totalExpectedMyPts += (winTable[tricks] ?? (st.totalMyPts / st.count)) * (st.count / Math.max(1, samples));
  });
  const expectedPoints = Math.max(expectedFromEnemy, totalExpectedMyPts);
  const sortedPts = mySamplePoints.slice().sort((a, b) => a - b);
  const cutoff = Math.max(1, Math.floor(samples * 0.1));
  const cvar10 = sortedPts.slice(0, cutoff).reduce((s, v) => s + v, 0) / Math.max(1, cutoff);
  const mean = totalMyPts / Math.max(1, samples);
  const variance = mySamplePoints.reduce((s, v) => s + (v - mean) ** 2, 0) / Math.max(1, samples);
  const pMake: Record<number, number> = {};
  for (let n = 13; n <= 20; n++) {
    const wins = mySamplePoints.filter(p => n === 20 ? p >= 20 : (p >= n && p < 20)).length;
    pMake[n] = wins / Math.max(1, samples);
  }
  return { expectedPoints, cvar10, mean, std: Math.sqrt(variance), pMake, samples };
}

export function evaluateBidPlan(
  hand: Card[],
  trump: BidSuit,
  params: StrategyParams,
  bidHistory: any[],
  mySeat: number,
  openKitty: Card[],
  playedCards: any[],
  voids: any[],
  contract?: any,
) {
  const seedBase = `${(hand || []).map(c => c.id).sort().join('|')}|${trump}|${mySeat}`;
  let seedH = 2166136261 >>> 0;
  for (let i = 0; i < seedBase.length; i++) { seedH ^= seedBase.charCodeAt(i); seedH = Math.imul(seedH, 16777619) >>> 0; }

  const sure = computeSurePoints(hand, trump, openKitty, playedCards, voids, mySeat, makeRng(seedH));
  const timeBudget = Math.min(1000, params?.bidTimeBudgetMs ?? 350);
  const pimcResult = estimateWinningPointsPIMC(hand, trump, params, bidHistory, mySeat, openKitty, timeBudget, playedCards, voids, mySeat, contract, seedH);

  const pqFactor = (params?.playQualitySamples >= 10) ? (params?.playQualityFactor ?? 1.0) : 1.0;
  const adjustedPMake: Record<number, number> = {};
  for (let n = 13; n <= 20; n++) {
    adjustedPMake[n] = Math.min(0.99, Math.max(0.01, (pimcResult.pMake[n] || 0) * pqFactor));
  }
  const baseExpected = pimcResult.mean * Math.min(1.0, pqFactor);

  let bestBidByExpectation = 13;
  let bestAdjustedE = -Infinity;
  const bidExpectations: Record<number, any> = {};
  for (let n = 13; n <= 20; n++) {
    const p = adjustedPMake[n];
    const E = 2 * (2 * p - 1) * (n - 12);
    const riskPenalty = 0.1 * Math.sqrt(Math.max(0, p * (1 - p))) * (n - 12);
    const adjE = E - riskPenalty;
    bidExpectations[n] = { p, E, adjE };
    if (adjE > bestAdjustedE) { bestAdjustedE = adjE; bestBidByExpectation = n; }
  }

  const suitRunValues: any[] = [];
  for (const suit of SUITS) {
    if (suit === trump) continue;
    const myCards = hand.filter(c => c.suit === suit).sort((a, b) => RANKS.indexOf(b.rank) - RANKS.indexOf(a.rank));
    if (myCards.length < 3) continue;
    let consecutive = 0;
    for (let i = 0; i < myCards.length; i++) {
      if (myCards[i].rank === RANKS[RANKS.length - 1 - i]) consecutive++;
      else break;
    }
    const runValue = consecutive >= 3 ? consecutive * 0.8 : consecutive * 0.4;
    suitRunValues.push({ suit, consecutive, runValue, cardCount: myCards.length });
  }
  suitRunValues.sort((a, b) => b.runValue - a.runValue);

  return {
    trump,
    expectedWins: baseExpected,
    baseExpected,
    sureWins: sure,
    runSuits: suitRunValues.filter(x => x.consecutive >= 3).map(x => x.suit),
    preserveSuits: suitRunValues.filter(x => x.consecutive < 3).map(x => x.suit),
    suitRunValues,
    pimcDetail: pimcResult,
    pMake: adjustedPMake,
    rawPMake: pimcResult.pMake,
    bidExpectations,
    bestBidByExpectation,
    bestAdjustedE,
    playQualityFactor: pqFactor,
    experienceAdjust: 1.0,
  };
}

// ==========================================
// MECE Hand Classification & Signal Helpers
// ==========================================
export function getRoleCards(hand: Card[], trump: string) {
  const mighty = hand.some(c => c.id === '♠A');
  const trumpJ = trump !== 'NT' ? hand.some(c => c.rank === 'J' && c.suit === trump) : false;
  const sameColorJ = trump !== 'NT' ? hand.some(c => c.rank === 'J' && c.suit !== trump && isSameColorSuit(c.suit, trump)) : false;
  const count = (mighty ? 1 : 0) + (trumpJ ? 1 : 0) + (sameColorJ ? 1 : 0);
  return { mighty, trumpJ, sameColorJ, count };
}

export function isTwoRole(hand: Card[], trump: string): boolean { return getRoleCards(hand, trump).count >= 2; }
export function isThreeRole(hand: Card[], trump: string): boolean { return getRoleCards(hand, trump).count >= 3; }

export function canSendS1(hand: Card[], trump: string, params?: Partial<StrategyParams>): boolean {
  if (trump === 'NT') return false;
  const sameColorSuit = sameColorSuitOf(trump);
  const hasSameColorJ = hand.some(c => c.rank === 'J' && c.suit === sameColorSuit);
  if (!hasSameColorJ) return false;
  const minorCards = hand.filter(c => c.rank === 'A' || c.rank === '2').length;
  return minorCards >= (params?.s1RequiredMinorCards ?? 2);
}

export function canSendS3(hand: Card[], params?: Partial<StrategyParams>, highSuit?: string): boolean {
  const nonMightyAces = hand.filter(c => c.rank === 'A' && c.id !== '♠A').length;
  const reqAces = params?.s3RequiredAces ?? 2;
  if (highSuit && highSuit !== 'NT') {
    const sameColor = sameColorSuitOf(highSuit);
    const hasSameColorJ = hand.some(c => c.rank === 'J' && c.suit === sameColor);
    const hasTrumpJ = hand.some(c => c.rank === 'J' && c.suit === highSuit);
    const hasMighty = hand.some(c => c.id === '♠A');
    const sameColorLen = hand.filter(c => c.suit === sameColor).length;
    if (hasSameColorJ && (hasMighty || nonMightyAces >= 1)) return true;
    return nonMightyAces >= reqAces && (hasTrumpJ || hasSameColorJ || (hasMighty && sameColorLen >= 2) || sameColorLen >= 3);
  }
  return nonMightyAces >= reqAces;
}

export function evaluateRiskTransfer(hand: Card[], currentHigh: any) {
  if (!currentHigh || currentHigh.num !== 17) return { canTransfer: false, targetBid: 0 };
  if (!currentHigh.suit || currentHigh.suit === 'NT') return { canTransfer: false, targetBid: 0 };
  const sameColorSuit = sameColorSuitOf(currentHigh.suit);
  const hasSameColorRole = hand.some(c => c.suit === sameColorSuit && (c.rank === 'J' || c.rank === 'A'));
  if (!hasSameColorRole) return { canTransfer: false, targetBid: 0 };
  return { canTransfer: true, targetBid: 20 };
}

export function bidPacing(pacingMs: number, elapsed: number): number {
  return Math.max(0, (pacingMs || 2200) - (elapsed || 0));
}

export function countSameColorBidders(_bidSignals: any, bidHistory: any[], trumpSuit: string): number {
  if (!trumpSuit || trumpSuit === 'NT') return 0;
  const sameColor = sameColorSuitOf(trumpSuit);
  const colorSuits = new Set([trumpSuit, sameColor]);
  const bidders = new Set<number>();
  (bidHistory || []).forEach(b => {
    if ((b.num || 0) >= 13 && colorSuits.has(b.suit)) bidders.add(b.seat);
  });
  return bidders.size;
}

export function detectPartnerSignal(bidSignals: any, _bidHistory: any[], currentHigh: any, mySeat: number) {
  if (!currentHigh || currentHigh.num < 13 || currentHigh.player === mySeat) return null;
  const received = Array.isArray(bidSignals) ? bidSignals : (bidSignals?.received || []);
  if (!received.length) return null;
  return received[received.length - 1];
}

export function classifyHandArchetype(hand: Card[], trump: string, _params?: Partial<StrategyParams>): string {
  const trumps = hand.filter(c => c.suit === trump);
  const sideAces = hand.filter(c => c.suit !== trump && c.rank === 'A' && c.id !== '♠A');
  const roles = getRoleCards(hand, trump);
  const hasHighTrump = trumps.some(c => ['A', 'K', 'J'].includes(c.rank));
  const runSuits: string[] = [];
  for (const suit of SUITS) {
    if (suit === trump) continue;
    const myCards = hand.filter(c => c.suit === suit).sort((a, b) => RANKS.indexOf(b.rank) - RANKS.indexOf(a.rank));
    if (myCards.length < 3) continue;
    let consecutive = 0;
    for (let i = 0; i < myCards.length; i++) {
      if (myCards[i].rank === RANKS[RANKS.length - 1 - i]) consecutive++;
      else break;
    }
    if (consecutive >= 3) runSuits.push(suit);
  }
  if (roles.count >= 3 || (roles.mighty && roles.trumpJ && sideAces.length >= 2)) return 'ROLE_OVERWHELM';
  if (trumps.length >= 6 || (trumps.length >= 5 && hasHighTrump)) return 'TRUMP_DOMINANT';
  if (sideAces.length >= 3 || (sideAces.length >= 2 && trumps.length >= 4)) return 'SIDE_ACE_HEAVY';
  if (runSuits.length > 0) return 'RUN_SUIT';
  if (trumps.length >= 3 || roles.count >= 1) return 'BALANCED';
  return 'WEAK';
}

export function evaluateDeputyValue(hand: Card[], trump: BidSuit, mySeat: number, bidSignals: any) {
  const candidates: Array<{ id: string; suit: string; rank: string; type: string }> = [];
  const isIn = (id: string) => hand.some(c => c.id === id);
  const sigArr = Array.isArray(bidSignals) ? bidSignals : [];
  if (!isIn('♠A')) candidates.push({ id: '♠A', suit: '♠', rank: 'A', type: 'MIGHTY' });
  if (trump !== 'NT' && !isIn(`${trump}J`)) candidates.push({ id: `${trump}J`, suit: trump, rank: 'J', type: 'TRUMP_J' });
  if (trump !== 'NT' && !isIn(`${sameColorSuitOf(trump)}J`)) candidates.push({ id: `${sameColorSuitOf(trump)}J`, suit: sameColorSuitOf(trump), rank: 'J', type: 'SAME_COLOR_J' });
  for (const suit of SUITS) {
    if (suit === trump) continue;
    if (!isIn(`${suit}A`) && !sigArr.some(s => s.suit === suit && s.type === 'S1')) candidates.push({ id: `${suit}A`, suit, rank: 'A', type: 'SIDE_ACE' });
  }
  for (const suit of SUITS) {
    if (suit === trump) continue;
    if (!isIn(`${suit}2`)) candidates.push({ id: `${suit}2`, suit, rank: '2', type: 'TWO' });
  }
  let best: { card: any; ev: number } = { card: null, ev: -Infinity };
  for (const cand of candidates) {
    let ev = 0;
    for (let s = 0; s < 5; s++) {
      if (s === mySeat) continue;
      const pSeat = 0.25;
      const posSynergy = (s === (mySeat + 4) % 5) ? 1.5 : 0;
      const feedComp = cand.suit === trump ? 1.2 : (hand.filter(c => c.suit === cand.suit).length >= 3 ? 1.0 : 0.5);
      ev += pSeat * (1.0 + posSynergy + feedComp);
    }
    if (ev > best.ev) best = { card: cand, ev };
  }
  return best;
}

export function analyzeBiddingContext(mySeat: number, matchScores: number[] | null, bidSignals: any, _bidHistory: any[], round: number) {
  let adjustment = 0;
  let forcePass = false;
  const myScore = matchScores ? matchScores[mySeat] : 0;
  const rank = matchScores ? matchScores.filter(s => s > myScore).length + 1 : 3;
  if (rank === 1) adjustment -= 1;
  if (rank >= 4 && round < 10) adjustment += 1;
  const received = Array.isArray(bidSignals) ? bidSignals : (bidSignals?.received || []);
  if (received.some((s: any) => s.type === 'S2' || s.intent === 'S2' || s.type === 'S4' || s.intent === 'S4')) forcePass = true;
  return { adjustment, forcePass };
}

function shouldUseRolloutForBid(params?: Partial<StrategyParams>): boolean {
  const budget = params?.bidTimeBudgetMs ?? 400;
  const samples = params?.bidMaxSamples ?? 50;
  return budget >= 100 && samples >= 20;
}

const _bidRolloutRng = () => 0.5;
function grandmasterBidRolloutPlay(ctx: any): Card | null {
  if (!ctx?.legal?.length) return null;
  if (ctx.legal.length === 1) return ctx.legal[0];
  const seenIds = new Set<string>();
  if (Array.isArray(ctx.playedCards)) for (const p of ctx.playedCards) seenIds.add(p.id);
  if (Array.isArray(ctx.discardedKitty)) for (const k of ctx.discardedKitty) seenIds.add(k.id);
  const c = ctx.contract;
  const isDep = !!c && !c.solo && ctx.seat !== c.nap &&
    ((c.revealedCall && ctx.seat === c.deputy) || (!!c.call && (ctx.hand || []).some((h: Card) => h.id === c.call.id)));
  const napScores = isDep ? analyzeNapStrongSuits(ctx).scores : undefined;
  return grandmasterChooseCard(
    ctx.seat,
    ctx.hand,
    ctx.legal,
    ctx.trick,
    ctx.trickNo,
    ctx.contract,
    ctx.points || [0, 0, 0, 0, 0],
    ctx.allianceKittyPoints || 0,
    ctx.voids || [{}, {}, {}, {}, {}],
    _bidRolloutRng,
    seenIds,
    undefined,
    true,
    napScores,
    {
      playedCards: ctx.playedCards,
      discardedKitty: ctx.discardedKitty,
      roundTricks: ctx.roundTricks,
      priorLedSuits: ctx.priorLedSuits,
    },
  );
}

export function computeProperBid(
  hand: Card[],
  trump: BidSuit,
  params: StrategyParams,
  mySeat: number,
  bidSignals: any,
  matchScores: number[] | null,
  openKitty: Card[],
  playedCards: any[],
  voids: any[],
  bidHistory: any[],
  round = 1,
  currentHigh: any = null,
  options?: { skipPlan?: boolean; useRollout?: boolean; mult?: number; matchRatingRounds?: any[] },
) {
  let plan: any = null;
  if (!options?.skipPlan) {
    try {
      plan = evaluateBidPlan(hand, trump, params, bidHistory, mySeat, openKitty, playedCards, voids);
    } catch { plan = null; }
  }

  const enableRollout = options?.useRollout !== undefined ? options.useRollout : shouldUseRolloutForBid(params);
  const rolloutFn = enableRollout ? grandmasterBidRolloutPlay : null;

  try {
    const strategy = computeProperBidByStrategy(
      hand, trump, params, mySeat, bidSignals, matchScores,
      openKitty, playedCards, voids, bidHistory, round, currentHigh, rolloutFn,
      { mult: options?.mult ?? 1, matchRatingRounds: options?.matchRatingRounds ?? [] },
    );
    if (strategy.error) return { properBid: 0, plan, error: strategy.error };

    // Note: positive partner synergy (S1-S4) is already evaluated inside computeProperBidByStrategy -> evaluateDeputyExpectation.
    // Only deduct deduplicated unrelated C2 competition signals here to avoid double/triple-counting support!
    const received: BidSignalInfo[] = Array.isArray(bidSignals) ? bidSignals : (bidSignals?.received || []);
    let properBid = strategy.properBid;
    if (properBid >= 13) {
      let c2Drag = 0;
      const seenCompSeats = new Set<number>();
      for (const s of received) {
        const code = (s as any).intent || s.type;
        const fromSeat = (s as any).from ?? s.seat ?? -1;
        if (code === 'C2' && !isSameColorSuit(s.suit || '', trump)) {
          if (fromSeat >= 0) {
            if (seenCompSeats.has(fromSeat)) continue;
            seenCompSeats.add(fromSeat);
          }
          c2Drag += 0.4;
        }
      }
      if (c2Drag >= 0.8 && properBid > 13) properBid = Math.max(13, properBid - 1);
    }

    return {
      properBid,
      baseBid: strategy.baseBid,
      archetype: 'MECE',
      plan,
      deputy: null,
      context: { adjustment: 0, forcePass: false },
      analysis: strategy.analysis,
      strategy: strategy.strategy,
      expected: properBid,
      pMake20: strategy.pMake20,
      roleCardCount: strategy.roleCardCount,
      safetyMargin: strategy.safetyMargin,
    };
  } catch (e) {
    console.error('[computeProperBid] bid-strategy error, falling back', e);
    const archetype = classifyHandArchetype(hand, trump, params);
    if (archetype === 'WEAK') return { properBid: 0, archetype, plan };
    return { properBid: 13, archetype, plan };
  }
}

export function shouldBid(
  hand: Card[],
  currentHigh: any,
  minBid: number,
  params: StrategyParams,
  bidHistory: any[] = [],
  mySeat = 0,
  experience: any = null,
  matchScores: number[] | null = null,
  openKitty: Card[] | null = null,
  playedCards: any[] = [],
  voids: any[] = [{}, {}, {}, {}, {}],
  round = 1,
) {
  if (!Array.isArray(hand) || !hand.length) return null;
  if (!params) params = defaultStrategy();
  const rolloutFn = shouldUseRolloutForBid(params) ? chooseCardToPlay : null;
  try {
    const result: any = shouldBidByStrategy(
      hand, currentHigh, minBid, params, bidHistory, mySeat,
      experience, matchScores, openKitty, playedCards, voids, rolloutFn, round,
    );
    if (result && !result.plan) {
      try {
        result.plan = evaluateBidPlan(hand, result.suit, params, bidHistory, mySeat, openKitty || [], playedCards, voids);
      } catch {}
    }
    return result;
  } catch (e) {
    console.error('[shouldBid] bid-strategy error', e);
    return null;
  }
}

// ==========================================
// Discard & Deputy Call Strategy (Fixed + Joint 66-Pair Optimization)
// ==========================================
const FACE_RANKS = ['10', 'J', 'Q', 'K', 'A'];

function isIsolatedFaceCard(card: Card, hand: Card[], trump: string): boolean {
  if (!FACE_RANKS.includes(card.rank)) return false;
  if (trump !== 'NT' && card.suit === trump) return false;
  if (card.id === '♠A') return false;
  if (trump !== 'NT' && card.rank === 'J' && (card.suit === trump || isSameColorSuit(card.suit, trump))) return false;
  if (card.id === '♥Q' && hand.some(hc => hc.id === '♠A')) return false;
  const sameSuit = hand.filter(hc => hc.suit === card.suit);
  const hasAce = sameSuit.some(hc => hc.rank === 'A');
  const hasTwo = sameSuit.some(hc => hc.rank === '2');
  return !hasAce && !hasTwo && sameSuit.length <= 2;
}

export function evaluateVoidStrategy(voidSuitInfo: any, context: any, params = defaultStrategy()) {
  const { trump, num, hasMighty, isDeputyMighty } = context;
  const isNT = trump === 'NT';
  const p = params;
  const faceCount = voidSuitInfo.faceCount;
  const cost = faceCount * 1.0;
  let cutProb = 0;
  if (!isNT) {
    const myTrumps = context.hand.filter((c: Card) => c.suit === trump).length;
    cutProb = myTrumps >= 7 ? 0.98 : myTrumps >= 5 ? 0.95 : myTrumps >= 4 ? 0.9 : myTrumps >= 3 ? 0.8 : myTrumps >= 2 ? 0.6 : myTrumps >= 1 ? 0.3 : 0;
  }
  const leadProb = p.voidLeadProbability ?? 0.55;
  const cutValue = p.cutTrickValue ?? 2.0;
  let bidModifier = 0;
  if (num <= 14) bidModifier = -(p.lowBidVoidPenalty ?? 1.5);
  else if (num <= 16) bidModifier = -(p.midBidVoidPenalty ?? 0.5);
  else bidModifier = (p.highBidVoidBonus ?? 0.8);
  let mightyModifier = 0;
  if (isNT) {
    if (hasMighty && num >= 17) mightyModifier = (p.ntHighBidVoidBonus ?? 1.5);
    else if (hasMighty) mightyModifier = 0;
    else if (isDeputyMighty) mightyModifier = -(p.ntVoidPenalty ?? 3.0);
    else mightyModifier = -(p.ntVoidPenalty ?? 3.0) * 0.7;
  } else {
    if (hasMighty) mightyModifier = 0.3;
    else if (isDeputyMighty) mightyModifier = -0.5;
  }
  const isolatedBonus = (p.isolatedFaceDiscardBonus ?? 0.6) * (voidSuitInfo.isolatedFaces || 0);
  const trumpCount = isNT ? 0 : context.hand.filter((c: Card) => c.suit === trump).length;
  const trumpThreshold = p.trumpCountForVoid ?? 5;
  const trumpShortPenalty = (!isNT && trumpCount < trumpThreshold) ? (trumpThreshold - trumpCount) * 0.4 : 0;
  const benefit = leadProb * cutProb * cutValue;
  // Fixed sign: subtract trumpShortPenalty instead of adding it!
  const ev = benefit + bidModifier + mightyModifier + isolatedBonus - trumpShortPenalty - cost;
  return {
    ev, benefit, cost, leadProb, cutProb, cutValue, bidModifier, mightyModifier, isolatedBonus, trumpShortPenalty,
    details: { suit: voidSuitInfo.suit, faceCount, isolatedFaces: voidSuitInfo.isolatedFaces || 0, trumpCount, num, hasMighty, isDeputyMighty, isNT },
  };
}

export function analyzeDiscardOptions(hand: Card[], trump: BidSuit, context: any = {}, params = defaultStrategy()) {
  if (!Array.isArray(hand) || hand.length <= 2) {
    return { bestOption: { type: 'all', cards: hand.slice(), ev: 0 }, options: [], suitInfo: {} };
  }
  const num = context.num ?? 14;
  const hasMighty = hand.some(c => c.id === '♠A');
  const isDeputyMighty = !hasMighty && context.deputyHasMighty !== false;
  const protectedCallId = context.protectedCallId || null;
  const suitInfo: Record<string, any> = {};
  for (const s of SUITS) {
    const cards = hand.filter(c => c.suit === s);
    const faces = cards.filter(c => FACE_RANKS.includes(c.rank));
    const isolatedFaces = faces.filter(c => isIsolatedFaceCard(c, hand, trump)).length;
    suitInfo[s] = { suit: s, cards, count: cards.length, faces, faceCount: faces.length, isolatedFaces };
  }
  const isProtected = (c: Card) => {
    if (c.id === '♠A') return true;
    if (trump !== 'NT' && c.rank === 'J' && c.suit === trump) return true;
    if (trump !== 'NT' && c.rank === 'J' && isSameColorSuit(c.suit, trump)) return true;
    if (c.id === '♥Q' && hasMighty) return true;
    if (protectedCallId && c.id === protectedCallId) return true;
    return false;
  };
  const options: any[] = [];
  for (const s of SUITS) {
    const info = suitInfo[s];
    if (info.count !== 2) continue;
    if (info.cards.some(isProtected)) continue;
    if (trump !== 'NT' && s === trump) continue;
    if (info.cards.some((c: Card) => c.rank === '2' && hand.some(h => h.suit === c.suit && h.rank === 'A'))) continue;
    if (info.faceCount === 0 && info.cards.every((c: Card) => RANKS.indexOf(c.rank) <= 3)) continue;
    const voidEval = evaluateVoidStrategy(info, { trump, num, hasMighty, isDeputyMighty, hand }, params);
    options.push({ type: 'void', cards: info.cards.slice(), suit: s, ev: voidEval.ev, analysis: voidEval });
  }
  const safeCandidates = hand.filter(c => !isProtected(c));
  if (safeCandidates.length >= 2) {
    const scoreCard = (c: Card) => {
      let score = 0;
      if (trump !== 'NT' && c.suit === trump) score += 6000 + RANKS.indexOf(c.rank);
      else if (c.rank === 'A') score += 4000;
      else if (c.rank === 'K') score += 3500;
      else if (c.rank === 'Q') score += 3000;
      else if (c.rank === 'J') score += 2500;
      else if (c.rank === '2') {
        const hasAceSame = hand.some(h => h.suit === c.suit && h.rank === 'A');
        score += hasAceSame ? 4100 : 3100;
      } else score += RANKS.indexOf(c.rank) * 100;
      if (isIsolatedFaceCard(c, hand, trump)) score -= 1500;
      if (suitInfo[c.suit].count <= 2 && c.suit !== trump) score -= 500;
      return score;
    };
    const sorted = safeCandidates.slice().sort((a, b) => scoreCard(a) - scoreCard(b));
    const twoCards = sorted.slice(0, 2);
    const lostValue = twoCards.reduce((sum, c) => sum + scoreCard(c) / 3000, 0);
    const safetyBonus = 0.5;
    options.push({ type: 'safe', cards: twoCards, ev: safetyBonus - lostValue * 0.3, analysis: { lostValue, safetyBonus, reason: '全スート維持（安定性重視）' } });
  }
  options.sort((a, b) => b.ev - a.ev);
  const bestOption = options[0] || { type: 'all', cards: hand.slice(0, 2), ev: 0 };
  return { bestOption, options, suitInfo };
}

export function chooseDiscard(hand: Card[], trump: BidSuit, context: any = {}): Card[] {
  if (!Array.isArray(hand) || hand.length <= 2) return hand.slice();
  const params = context.params || defaultStrategy();
  const { bestOption } = analyzeDiscardOptions(hand, trump, context, params);
  const basicChoice: Card[] = bestOption?.cards || hand.slice(0, 2);

  try {
    const kittyEval = evaluateKittyChoices(hand, trump, {
      params,
      num: context.num ?? 14,
      calledCard: context.protectedCallId ? { id: context.protectedCallId } : null,
      playedCards: context.playedCards || [],
      receivedSignals: context.receivedSignals || [],
      seat: typeof context.seat === 'number' ? context.seat : 0,
      bidHistory: context.bidHistory,
    });

    if (kittyEval && Array.isArray(kittyEval.results) && kittyEval.results.length > 0) {
      // Verify the top 10 heuristic (discard2, deputyCall) combos via paired full-hand rollouts!
      if (!context.skipRollout && hand.length === 12) {
        const targetNum = context.num ?? 14;
        const maxLegalKittyFaces = Math.max(0, 20 - targetNum);
        const legalResults = kittyEval.results.filter((r: any) => (r?.kittyPoints ?? 0) <= maxLegalKittyFaces);
        const poolResults = legalResults.length > 0 ? legalResults : kittyEval.results;
        const rolloutCandidates: Array<{ discard: Card[]; callCard: Card; heuristicScore: number }> = [];
        const discardSliceCount = (context.rolloutBudgetMs ?? 130) >= 300 ? 14 : 10;
        for (const r of poolResults.slice(0, discardSliceCount)) {
          if (r?.candidate?.cards?.length !== 2) continue;
          const jc = r.jointCall && r.jointCall.suit && r.jointCall.rank
            ? { suit: r.jointCall.suit as Suit, rank: r.jointCall.rank, id: r.jointCall.id || `${r.jointCall.suit}${r.jointCall.rank}` }
            : { suit: '♠' as Suit, rank: 'A' as const, id: '♠A' };
          rolloutCandidates.push({
            discard: r.candidate.cards,
            callCard: jc,
            heuristicScore: Number.isFinite(r.jointScore) ? r.jointScore : 0,
          });
        }
        if (rolloutCandidates.length >= 2) {
          const verified = optimizeDiscardWithRollout(
            hand,
            trump,
            context.num ?? 14,
            rolloutCandidates,
            context.rolloutBudgetMs ?? 130,
            {
              napSeat: typeof context.seat === 'number' ? context.seat : 0,
              bidHistory: context.bidHistory,
              receivedSignals: context.receivedSignals || [],
            },
          );
          if (verified && verified.length === 2) return verified;
        }
      }
      if (kittyEval.best && kittyEval.best.candidate?.cards?.length === 2) {
        return kittyEval.best.candidate.cards;
      }
    }
  } catch (e) {
    console.warn('[chooseDiscard] bid-strategy kitty eval failed', e);
  }

  return basicChoice;
}

export function chooseSoloCall(hand: Card[], _trump?: BidSuit): Card | null {
  if (!Array.isArray(hand) || !hand.length) return null;
  const sorted = hand.slice().sort((a, b) => {
    const diff = RANKS.indexOf(a.rank) - RANKS.indexOf(b.rank);
    if (diff !== 0) return diff;
    return SV[a.suit] - SV[b.suit];
  });
  return { suit: sorted[0].suit, rank: sorted[0].rank, id: sorted[0].id };
}

// ==========================================
// Card Play Helpers (Fixed)
// ==========================================
function isFace(c: Card): boolean { return FACE.includes(c.rank); }
function isOnNapSide(ctx: any): boolean {
  const c: Contract = ctx.contract;
  if (!c) return false;
  if (ctx.seat === c.nap) return true;
  if (!c.solo && ((c.revealedCall && ctx.seat === c.deputy) || (!!c.call && (ctx.hand || []).some((h: Card) => h.id === c.call?.id)))) {
    return true;
  }
  return false;
}
function countVoidSeats(voids: any[], suit: string, excludeSeat: number): number {
  let count = 0;
  for (let s = 0; s < 5; s++) if (s !== excludeSeat && voids[s]?.[suit]) count++;
  return count;
}

function cardPowerLocalByContract(contract: any, trickNo: number, card: Card, trick: TrickEntry[]): number {
  try { return cardPower(contract, trickNo, card, trick); }
  catch { return 0; }
}

function enforceLeadRule(_ctx: any, cards: Card[]): Card[] {
  return Array.isArray(cards) ? cards : [];
}

function findTwoBeforeAceLead(ctx: any): Card | null {
  const { hand, legal, trickNo, trick, contract, voids, seat } = ctx;
  if (!trickNo || trickNo <= 0) return null;
  if (trick && trick.length > 0) return null;
  if (!hand || !legal) return null;
  const seenIds = buildSeenSetFromCtx(ctx);
  const isNT = !contract || contract.suit === 'NT';
  const sameColor = isNT ? '' : sameColorSuitOf(contract.suit);

  const isColorNap = !isNT && contract?.nap === seat;
  let colorEnemyTrumpsRemaining = 0;
  let hasNonTwoTrumpPull = false;
  if (isColorNap) {
    const myTrumps = hand.filter((c: Card) => c.suit === contract.suit);
    let seenTrumps = 0;
    for (const r of RANKS) {
      const id = `${contract.suit}${r}`;
      if (seenIds.has(id) && !myTrumps.some((mc: Card) => mc.id === id)) seenTrumps++;
    }
    colorEnemyTrumpsRemaining = Math.max(0, 13 - seenTrumps - myTrumps.length);
    hasNonTwoTrumpPull = myTrumps.some((c: Card) => c.rank !== '2' && legal.some((lc: Card) => lc.id === c.id));
  }

  let bestTwo: Card | null = null;
  let bestScore = -1;
  for (const suit of SUITS) {
    if (!isNT && suit === contract?.suit) continue;
    if (!isNT && voids?.[contract?.nap]?.[suit]) continue;
    if (isColorNap && colorEnemyTrumpsRemaining >= 1 && hasNonTwoTrumpPull) continue;
    const hasAce = hand.some((c: Card) => c.suit === suit && c.rank === 'A' && c.id !== '♠A');
    const twoCard = legal.find((c: Card) => c.suit === suit && c.rank === '2');
    if (!hasAce || !twoCard) continue;
    const killerBlocked = (!isNT && suit === sameColor && !hand.some((c: Card) => c.id === `${sameColor}J`) && !seenIds.has(`${sameColor}J`)) ||
      (suit === '♠' && !hand.some((c: Card) => c.id === '♠A') && !seenIds.has('♠A'));
    if (killerBlocked) continue;
    const voidCount = countVoidSeats(voids || [], suit, seat);
    let unseenInSuit = 0;
    for (const r of RANKS) {
      const id = `${suit}${r}`;
      if (!hand.some((c: Card) => c.id === id) && !seenIds.has(id)) unseenInSuit++;
    }
    const minUnseen = trickNo >= 5 ? 4 : 5;
    if (voidCount === 0 && unseenInSuit >= minUnseen) {
      const score = unseenInSuit * 10;
      if (score > bestScore) {
        bestScore = score;
        bestTwo = twoCard;
      }
    }
  }
  return bestTwo;
}

// ============================================================
// True PIMC Alpha-Beta Minimax Endgame Solver (trickNo >= 7)
// ============================================================
interface EndgameState {
  hands: Card[][];
  trick: TrickEntry[];
  trickNo: number;
  active: number;
  points: number[];
  voids: Array<Record<string, boolean>>;
  revealedCall: boolean;
}

function evaluateEndgameTerminal(
  points: number[],
  contract: Contract,
  allianceKittyPoints: number,
  mySeat: number,
  remainingTricks: number,
): number | null {
  const nap = contract.nap;
  const deputy = contract.deputy;
  const solo = contract.solo;
  const num = contract.num;

  const napPoints = (points[nap] || 0) + (solo ? 0 : (points[deputy] || 0));
  const allyPoints = points.reduce((s, p, i) => s + (i !== nap && (solo || i !== deputy) ? p : 0), 0) + allianceKittyPoints;

  const allTakeBust = num < 20 && napPoints >= 20;
  const napSecured = !allTakeBust && napPoints >= num && (num === 20 || allyPoints >= 1);
  const allySecured = allTakeBust || allyPoints > 20 - num;
  const napImpossible = napPoints + remainingTricks * 5 < num;

  if (!napSecured && !allySecured && !napImpossible && remainingTricks > 0) return null;

  const made = napPoints >= num && (num === 20 || napPoints < 20);
  const myTeamIsNap = mySeat === nap || (!solo && mySeat === deputy);
  let napVal = 0;
  if (allTakeBust) {
    napVal = -120;
  } else if (made) {
    const over = Math.max(0, napPoints - num);
    napVal = 100 + (num === 20 ? 10 : Math.min(10, over));
  } else {
    const gap = Math.max(1, num - napPoints);
    napVal = -100 + Math.min(35, napPoints) - gap * 4;
  }
  return myTeamIsNap ? napVal : -napVal;
}

function getCanonicalEndgameMoves(hand: Card[], trick: TrickEntry[], trickNo: number, contract: Contract, allRemainingHands: Card[][]): Card[] {
  const legal = legalCardsFor(hand, trick, trickNo);
  if (legal.length <= 2) return legal;

  const unseenIds = new Set<string>();
  for (const h of allRemainingHands) for (const c of h) unseenIds.add(c.id);
  const keep: Card[] = [];

  for (const suit of SUITS) {
    const sc = legal.filter(c => c.suit === suit).sort((a, b) => RANKS.indexOf(a.rank) - RANKS.indexOf(b.rank));
    if (!sc.length) continue;
    const lowBucket: Card[] = [];
    for (const c of sc) {
      if (isRoleJ(c, contract) || c.id === '♠A' || c.id === '♥Q' || c.rank === '2' || FACE.includes(c.rank)) {
        keep.push(c);
      } else {
        lowBucket.push(c);
      }
    }
    if (lowBucket.length > 0) {
      keep.push(lowBucket[0]);
      for (let i = 1; i < lowBucket.length; i++) {
        const prev = RANKS.indexOf(lowBucket[i - 1].rank);
        const cur = RANKS.indexOf(lowBucket[i].rank);
        let gapSeen = false;
        for (let r = prev + 1; r < cur; r++) {
          if (unseenIds.has(`${suit}${RANKS[r]}`)) { gapSeen = true; break; }
        }
        if (gapSeen) keep.push(lowBucket[i]);
      }
    }
  }
  return keep.length > 0 ? keep : legal;
}

function fastEndgameCutoffEval(
  state: EndgameState,
  contract: Contract,
  allianceKittyPoints: number,
  mySeat: number,
): number {
  // Run a fast deterministic tactical playout from the cutoff node so timeouts NEVER return bogus terminal losses!
  const hands = state.hands.map(h => h.slice());
  const points = state.points.slice();
  const voids = cloneVoidsFast(state.voids);
  const priorLed = new Set<Suit>();
  let trick = state.trick.slice();
  let trickNo = state.trickNo;
  let active = state.active;
  const simContract: Contract = { ...contract, revealedCall: state.revealedCall || contract.revealedCall };
  let guard = 0;

  while (trickNo < 10 && guard++ < 60) {
    if (trick.length === 5) {
      if (trick[0]?.card?.suit) priorLed.add(trick[0].card.suit);
      const winner = winningEntry(simContract, trickNo, trick)!;
      const pts = trick.reduce((s, e) => s + (FACE.includes(e.card.rank) ? 1 : 0), 0);
      points[winner.seat] += pts;
      active = winner.seat;
      trick = [];
      trickNo++;
      const tVal = evaluateEndgameTerminal(points, simContract, allianceKittyPoints, mySeat, 10 - trickNo);
      if (tVal !== null) return tVal;
      continue;
    }
    const hand = hands[active];
    if (!hand || hand.length === 0) break;
    const legal = legalCardsFor(hand, trick, trickNo);
    const chosen = fastRolloutChooseCard(
      active,
      hand,
      legal,
      trick,
      trickNo,
      simContract,
      points,
      allianceKittyPoints,
      voids,
      null,
      undefined,
      { priorLedSuits: priorLed },
    );
    hands[active] = hand.filter(c => c.id !== chosen.id);
    if (trick.length > 0 && chosen.suit !== trick[0].card.suit) {
      voids[active][trick[0].card.suit] = true;
    }
    if (!simContract.revealedCall && simContract.call && chosen.id === simContract.call.id) {
      simContract.revealedCall = true;
    }
    trick.push({ seat: active, card: chosen });
    if (trick.length < 5) active = (active + 1) % 5;
  }
  return evaluateEndgameTerminal(points, simContract, allianceKittyPoints, mySeat, 0) ?? 0;
}

function solveAlphaBetaWorld(
  state: EndgameState,
  contract: Contract,
  allianceKittyPoints: number,
  mySeat: number,
  alpha: number,
  beta: number,
  deadlineMs: number,
  nodesRef: { count: number; timedOut: boolean },
): number {
  nodesRef.count++;
  const remTricks = 10 - state.trickNo;
  const term = evaluateEndgameTerminal(state.points, contract, allianceKittyPoints, mySeat, remTricks);
  if (term !== null) return term;
  if (remTricks <= 0 || state.hands.every(h => h.length === 0)) {
    return evaluateEndgameTerminal(state.points, contract, allianceKittyPoints, mySeat, 0) ?? 0;
  }
  if ((nodesRef.count & 127) === 0 && Date.now() > deadlineMs) {
    nodesRef.timedOut = true;
    return fastEndgameCutoffEval(state, contract, allianceKittyPoints, mySeat);
  }

  const active = state.active;
  const hand = state.hands[active];
  if (!hand.length) return evaluateEndgameTerminal(state.points, contract, allianceKittyPoints, mySeat, 0) ?? 0;

  const amIMaxSide = (() => {
    const viewerIsNap = mySeat === contract.nap || (!contract.solo && mySeat === contract.deputy);
    const activeIsNap = active === contract.nap || (!contract.solo && active === contract.deputy);
    return viewerIsNap === activeIsNap;
  })();

  const moves = getCanonicalEndgameMoves(hand, state.trick, state.trickNo, contract, state.hands);
  // Move ordering: check winning / low-cost tactical moves first for sharper alpha-beta cutoffs
  if (moves.length > 1) {
    const curW = state.trick.length > 0 ? winningEntry(contract, state.trickNo, state.trick) : null;
    const curWinIsSameSide = curW
      ? ((curW.seat === contract.nap || (!contract.solo && curW.seat === contract.deputy)) ===
         (active === contract.nap || (!contract.solo && active === contract.deputy)))
      : false;
    moves.sort((a, b) => {
      const pa = cardPower(contract, state.trickNo, a, state.trick);
      const pb = cardPower(contract, state.trickNo, b, state.trick);
      return curWinIsSameSide ? (pa - pb) : (pb - pa);
    });
  }

  let best = amIMaxSide ? -Infinity : Infinity;

  for (const card of moves) {
    const nextHand = hand.filter(c => c.id !== card.id);
    const nextHands = state.hands.map((h, i) => (i === active ? nextHand : h));
    const nextTrick = [...state.trick, { seat: active, card }];
    let nextActive = (active + 1) % 5;
    let nextTrickNo = state.trickNo;
    let nextPoints = state.points;
    let resolvedTrick = nextTrick;

    if (nextTrick.length === 5) {
      const winner = winningEntry(contract, state.trickNo, nextTrick)!;
      const pts = nextTrick.filter(e => FACE.includes(e.card.rank)).length;
      nextPoints = state.points.slice();
      nextPoints[winner.seat] += pts;
      nextActive = winner.seat;
      nextTrickNo = state.trickNo + 1;
      resolvedTrick = [];
    }

    const childVal = solveAlphaBetaWorld(
      {
        hands: nextHands,
        trick: resolvedTrick,
        trickNo: nextTrickNo,
        active: nextActive,
        points: nextPoints,
        voids: state.voids,
        revealedCall: state.revealedCall || (!!contract.call && card.id === contract.call.id),
      },
      contract,
      allianceKittyPoints,
      mySeat,
      alpha,
      beta,
      deadlineMs,
      nodesRef,
    );

    if (amIMaxSide) {
      if (childVal > best) best = childVal;
      if (best > alpha) alpha = best;
      if (alpha >= beta) break;
    } else {
      if (childVal < best) best = childVal;
      if (best < beta) beta = best;
      if (alpha >= beta) break;
    }
    if (nodesRef.timedOut) break;
  }
  return best;
}

function enumerateEndgame(ctx: any, _maxCombinations: number, rng: () => number) {
  const myHand: Card[] = ctx.hand || [];
  const trick: TrickEntry[] = ctx.trick || [];
  const legal: Card[] = enforceLeadRule(ctx, ctx.legal || legalCardsFor(myHand, trick, ctx.trickNo ?? 0));
  if (legal.length <= 1) {
    return legal[0] ? { bestCard: legal[0], evMap: { [legal[0].id]: { wins: 1, total: 1 } }, combinations: 1 } : null;
  }

  const candidateMoves = getPrunedLegalForMCTS({ ...ctx, legal });
  if (candidateMoves.length <= 1) {
    return { bestCard: candidateMoves[0], evMap: { [candidateMoves[0].id]: { wins: 1, total: 1 } }, combinations: 1 };
  }

  const solved = solveEndgamePIMC(ctx, candidateMoves, rng);
  if (!solved) return null;
  return { bestCard: solved.bestCard, evMap: solved.evMap, combinations: solved.solvedWorlds };
}

function lookupOpeningBook(ctx: any): Card | null {
  if (!ctx.experience || !ctx.experience.stateCache) return null;
  if (Number(ctx.experience.ruleVersion) !== AI_RULE_VERSION) return null;
  if ((ctx.trickNo ?? 0) >= (ctx.params?.openingBookTricks ?? 3)) return null;
  // Never let historical opening-book experience override mandatory rule-governed tactics
  if (ctx.trick?.length > 0 && shouldDeputyRevealCalledCard17Plus(ctx, ctx.legal || [])) return null;
  if (ctx.params?.enableTrickAnalysis !== false && ctx.trick?.length > 0 && (ctx.legal?.length || 0) >= 2) {
    try {
      const ta = decidePlayFromTrickAnalysis(ctx);
      if (ta?.locked && ta.card) return null;
    } catch {}
  }
  const hash = getStateHash(ctx);
  const exp = ctx.experience.stateCache[hash];
  if (!exp || exp.samples < (ctx.params?.openingBookMinSamples ?? 20)) return null;
  try {
    const rates = typeof exp.card_win_rates === 'string' ? JSON.parse(exp.card_win_rates) : exp.card_win_rates;
    if (!rates) return null;
    const pruned = getPrunedLegalForMCTS({ ...ctx, legal: enforceLeadRule(ctx, ctx.legal) });
    const allowed = ctx.trick?.length > 0
      ? filterDominatedBlunders({ ...ctx, legal: pruned }, pruned)
      : pruned;
    let bestId: string | null = null;
    let bestRate = -1;
    for (const c of allowed) {
      const r = rates[c.id];
      if (typeof r === 'number' && r > bestRate) { bestRate = r; bestId = c.id; }
    }
    return bestId ? (allowed.find(c => c.id === bestId) || null) : null;
  } catch { return null; }
}

function predictAllTakeRisk(ctx: any): boolean {
  const c: Contract = ctx.contract;
  if (!c || c.num >= 20) return false;
  if ((ctx.allianceKittyPoints || 0) >= 1) return false;
  const pts = ctx.points || [0, 0, 0, 0, 0];
  const deputyVisible = !c.solo && (c.revealedCall || (ctx.seat === c.deputy && isOnNapSide(ctx)));
  const napPts = (pts[c.nap] || 0) + (deputyVisible && c.deputy >= 0 ? (pts[c.deputy] || 0) : 0);
  const allyPts = pts.reduce((s: number, p: number, i: number) => s + (i !== c.nap && (!deputyVisible || i !== c.deputy) ? (p || 0) : 0), 0) + (ctx.allianceKittyPoints || 0);
  if (allyPts > 0 || napPts < c.num - 2) return false;
  const scoredFace = (ctx.playedCards || []).filter((pc: Card) => FACE.includes(pc.rank)).length;
  const remainingPoints = 20 - scoredFace;
  const lookahead = ctx.params?.allTakeLookaheadTricks ?? 3;
  const futureTricks = Math.min(lookahead, 10 - (ctx.trickNo ?? 0));
  const expectedFuturePts = futureTricks * 1.5;
  return (napPts + remainingPoints >= 20) || (napPts + expectedFuturePts >= 20);
}

function shouldLeadSameTwo(ctx: any, rng: () => number): Card | null {
  if ((ctx.trickNo ?? 0) === 0) return null;
  if (ctx.trick && ctx.trick.length > 0) return null;
  const twoAceLead = findTwoBeforeAceLead(ctx);
  if (twoAceLead) return twoAceLead;
  const hand: Card[] = ctx.hand || [];
  const contract = ctx.contract;
  const isNT = !contract || contract.suit === 'NT';
  const sameColor = isNT ? '' : sameColorSuitOf(contract.suit);
  const seenIds = buildSeenSetFromCtx(ctx);
  const isDep = !!contract && !contract.solo && isOnNapSide(ctx) && ctx.seat !== contract.nap;
  for (const suit of SUITS) {
    if (!isNT && suit === contract.suit) continue;
    if (!isNT && ctx.voids?.[contract.nap]?.[suit]) continue;
    const two = hand.find((c: Card) => c.suit === suit && c.rank === '2');
    if (!two || (ctx.legal && !ctx.legal.some((c: Card) => c.id === two.id))) continue;
    const killerBlocked = (!isNT && suit === sameColor && !hand.some((c: Card) => c.id === `${sameColor}J`) && !seenIds.has(`${sameColor}J`)) ||
      (suit === '♠' && !hand.some((c: Card) => c.id === '♠A') && !seenIds.has('♠A'));
    if (killerBlocked) continue;
    const voidCount = countVoidSeats(ctx.voids || [], suit, ctx.seat);
    if (voidCount > 0) continue;
    let unseenInSuit = 0;
    let unseenFaces = 0;
    for (const r of RANKS) {
      const id = `${suit}${r}`;
      if (!hand.some((c: Card) => c.id === id) && !seenIds.has(id)) {
        unseenInSuit++;
        if (FACE.includes(r)) unseenFaces++;
      }
    }
    const mySuitCards = hand.filter(c => c.suit === suit);
    const hasA = mySuitCards.some(c => c.rank === 'A');
    const hasK = mySuitCards.some(c => c.rank === 'K');
    const hasMasterInSuit = hasA || (hasK && seenIds.has(`${suit}A`));
    // Conserve naked '2' without same-suit master (except Deputy Step 1 or endgame) so we don't donate opponent's A!
    if (!isDep && !hasMasterInSuit && (ctx.trickNo ?? 0) <= 6) continue;
    if (unseenInSuit >= 6 && unseenFaces >= 1 && (rng ? rng() : 0.5) < (ctx.params?.sameTwoAggressiveLeadChance ?? 0.7)) {
      return two;
    }
  }
  return null;
}

function isSameTwoTrap(ctx: any): boolean {
  if ((ctx.trickNo ?? 0) === 0) return false;
  if (!ctx.trick || ctx.trick.length === 0) return false;
  if (ctx.trick[0].card.rank !== '2') return false;
  const ledSuit = ctx.trick[0].card.suit;
  return ctx.trick.every((t: TrickEntry) => t.card.suit === ledSuit);
}

function chooseSafeFollowForSameTwo(ctx: any): Card | null {
  const ledSuit = ctx.trick[0].card.suit;
  const followCards = (ctx.legal || []).filter((c: Card) => c.suit === ledSuit);
  if (!followCards.length) return null;
  const safeCards = followCards.filter((c: Card) => !isFace(c));
  const pool = safeCards.length ? safeCards : followCards;
  return pool.reduce((best: Card, c: Card) =>
    cardPower(ctx.contract, ctx.trickNo, c, ctx.trick) < cardPower(ctx.contract, ctx.trickNo, best, ctx.trick) ? c : best,
    pool[0],
  );
}

function isAllyOrLikelySafeSameTwoLead(ctx: any): boolean {
  const { trick, trickNo = 0, contract, hand = [], legal = [], voids, playedCards } = ctx;
  if (!contract || !Array.isArray(trick) || trick.length === 0 || trickNo <= 0) return false;
  if (isOnNapSide(ctx)) return false;
  const leaderSeat = trick[0].seat;
  if (isKnownTeammate(ctx.seat, leaderSeat, contract, hand)) return true;
  if (leaderSeat === contract.nap) return false;
  if (!contract.solo && contract.revealedCall && leaderSeat === contract.deputy) return false;
  if (predictAllTakeRisk(ctx)) return false;
  const ledSuit = trick[0].card?.suit;
  if (!ledSuit || !legal.some((c: Card) => c.suit === ledSuit)) return false;
  const napPlayed = trick.some((e: TrickEntry) => e.seat === contract.nap);
  if (!napPlayed && contract.suit !== 'NT' && ledSuit !== contract.suit && !!voids?.[contract.nap]?.[ledSuit]) {
    return false;
  }
  const depProbLeader = ctx.deputyProbs ? (ctx.deputyProbs[leaderSeat] ?? 0.3) : 0.25;
  if (depProbLeader > 0.38) return false;
  const s2 = evaluateSameTwoAllyFeed({
    contract,
    trick,
    trickNo,
    curWinCard: trick[0].card,
    hand,
    legal,
    voids,
    seenIds: buildSeenSetFromCtx(ctx),
    playedCards,
    discardedKitty: visibleDiscardedKitty(ctx),
    seatsBehind: getRemainingSeats(ctx),
    onNapSide: false,
    allEnemiesPlayed: false,
  });
  return s2.isLiveSameTwoWin && s2.safeToFeedOnSameTwo;
}

function buildSeenSetFromCtx(ctx: any): Set<string> {
  const seen = new Set<string>();
  for (const c of (ctx?.playedCards || []) as Card[]) if (c?.id) seen.add(c.id);
  for (const c of visibleDiscardedKitty(ctx)) if (c?.id) seen.add(c.id);
  for (const t of (ctx?.trick || []) as TrickEntry[]) if (t?.card?.id) seen.add(t.card.id);
  return seen;
}

function isAbsoluteWinner(card: Card, contract: Contract, trick: TrickEntry[], playedCards: Card[], ctx?: any): boolean {
  const trickHasMighty = trick.some(e => e.card.id === '♠A');
  const trickHasShadow = trick.some(e => e.card.id === '♥Q');
  const hand: Card[] = ctx?.hand || [];
  const trickNo: number = ctx?.trickNo ?? 0;
  const seen = buildSeenSetFromCtx(ctx || { playedCards, trick });
  for (const h of hand) seen.add(h.id);
  const remSeats: number[] = ctx ? getRemainingSeats(ctx) : [];
  const isLast = trick.length >= 4;
  const hqSafe = !trickHasShadow && (
    seen.has('♥Q') ||
    isLast ||
    (!!ctx?.voids && remSeats.length > 0 && remSeats.every(s => !!ctx.voids[s]?.['♥']))
  );
  if (trickHasMighty && card.id === '♥Q') return !trickHasShadow;
  if (card.id === '♠A') {
    if (trickHasShadow) {
      const mSave = evaluateDeputyMightyOnNapShadow({ ...(ctx || {}), contract, trick, trickNo, hand, seenIds: seen });
      return mSave.allowCandidate;
    }
    return hqSafe;
  }
  if (isTrumpJ(card, contract)) return true;
  if (isSameColorJ(card, contract)) {
    if (trick.some(e => isTrumpJ(e.card, contract))) return false;
    return seen.has(`${contract.suit}J`);
  }
  if (card.rank === '2') return false;
  if (card.id === '♥Q' && !seen.has('♠A') && !isLast) {
    if (!ctx?.voids || !remSeats.every(s => !!ctx.voids[s]?.['♠'])) return false;
  }
  // Must be highest unseen card in its own suit (excluding cards in our own hand & seen cards)
  const rIdx = RANKS.indexOf(card.rank);
  for (let r = rIdx + 1; r < RANKS.length; r++) {
    if (!seen.has(`${card.suit}${RANKS[r]}`)) return false;
  }
  const ledSuit = trick.length > 0 ? trick[0].card.suit : card.suit;
  if (trick.length > 0 && card.suit !== ledSuit && (contract.suit === 'NT' || card.suit !== contract.suit)) {
    return false;
  }
  const isNT = contract.suit === 'NT';
  const trump = isNT ? null : (contract.suit as Suit);
  const sameColor = trump ? sameColorSuitOf(trump) : null;
  if (!isNT && trump) {
    const trumpJOut = seen.has(`${trump}J`);
    const sameJOut = !!sameColor && seen.has(`${sameColor}J`);
    if (card.suit === trump) {
      if (!trumpJOut || !sameJOut) return false;
    } else {
      let unseenTrumps = 0;
      for (const r of RANKS) {
        if (!seen.has(`${trump}${r}`)) unseenTrumps++;
      }
      const remAllVoidTrump = !!ctx?.voids && remSeats.length > 0 && remSeats.every(s => !!ctx.voids[s]?.[trump]);
      const remAllVoidSameJ = sameJOut || (!!sameColor && !!ctx?.voids && remSeats.length > 0 && remSeats.every(s => !!ctx.voids[s]?.[sameColor]));
      if (!remAllVoidSameJ) return false;
      if (unseenTrumps > 0 && !remAllVoidTrump) return false;
    }
  }
  // Same-2 vulnerability guard
  const trickAllSame = trick.length === 0 ? true : trick.every(e => e.card.suit === ledSuit);
  if (trickNo > 0 && trickAllSame && !isLast && card.suit === ledSuit) {
    if (!seen.has(`${card.suit}2`)) return false;
  }
  return true;
}

function countNTControlCards(hand: Card[], playedCards: Card[]): number {
  let count = 0;
  const playedIds = new Set((playedCards || []).map(c => c.id));
  if (hand.some(c => c.id === '♠A')) count++;
  for (const suit of SUITS) {
    if (suit === '♠') continue;
    if (hand.some(c => c.id === `${suit}A`) && !playedIds.has(`${suit}A`)) count++;
    if (hand.some(c => c.id === `${suit}K`) && playedIds.has(`${suit}A`)) count++;
  }
  return count;
}

function keepValue(c: Card, ctx: any): number {
  const { trickNo = 0, contract, playedCards = [], discardedKitty = [], hand = [] } = ctx;
  if (c.id === '♠A') return 2000;
  if (isTrumpJ(c, contract)) return 1900;
  if (isSameColorJ(c, contract)) return 1800;
  if (c.id === '♥Q') return 1700;
  const playedIds = new Set([...playedCards, ...discardedKitty].map((pc: Card) => pc.id));
  if (c.rank === '2') {
    if (trickNo >= 8) return 0;
    const hasAceSame = hand.some((hc: Card) => hc.suit === c.suit && hc.rank === 'A');
    const aceGone = playedIds.has(`${c.suit}A`);
    if (hasAceSame) return 1850; // protect A+2 combo!
    if (!aceGone) return 1400; // live Same-2!
    if (['10', 'J', 'Q', 'K', 'A'].every(r => playedIds.has(`${c.suit}${r}`))) return 0;
    return 600;
  }
  // High Ace Retention Value: protect both Trump Ace and Side-Suit Aces (boss rank, tempo, enemy stopper)
  if (c.rank === 'A') {
    if (isTrump(contract, c)) return 1650;
    const hasTwoSame = hand.some((hc: Card) => hc.suit === c.suit && hc.rank === '2');
    const twoGone = playedIds.has(`${c.suit}2`);
    return (hasTwoSame || twoGone) ? 1600 : 1520;
  }
  const myIds = new Set((hand || []).map((hc: Card) => hc.id));
  let isStrongestInSuit = true;
  if (isTrump(contract, c)) {
    for (const r of RANKS.slice().reverse()) {
      if (r === 'J') continue; // role J handled above
      const id = `${c.suit}${r}`;
      if (playedIds.has(id)) continue;
      if (myIds.has(id)) { if (id === c.id) break; isStrongestInSuit = false; break; }
      isStrongestInSuit = false; break;
    }
    if (isStrongestInSuit) return 1100;
    return 300 + RANKS.indexOf(c.rank);
  } else {
    for (const r of RANKS.slice().reverse()) {
      const id = `${c.suit}${r}`;
      if (playedIds.has(id)) continue;
      if (myIds.has(id)) { if (id === c.id) break; isStrongestInSuit = false; break; }
      isStrongestInSuit = false; break;
    }
  }
  const guardPlanKV = analyzeAllianceEndgameGuardPlan({
    seat: ctx.seat ?? 0,
    hand,
    contract,
    trickNo,
    voids: ctx.voids,
    seenIds: playedIds,
    trick: ctx.trick,
  });
  const ledSuitKV = ctx.trick?.[0]?.card?.suit ?? null;
  const offSuitKV = !!ledSuitKV && Array.isArray(hand) && hand.every((h: Card) => h.suit !== ledSuitKV);
  const guardPenKV = guardPlanKV.getShedPenalty(c, { trickLedSuit: ledSuitKV, isOffSuitDiscard: offSuitKV });
  if (isStrongestInSuit) return 1000 + guardPenKV;
  return (FACE.includes(c.rank) ? 100 + RANKS.indexOf(c.rank) : RANKS.indexOf(c.rank)) + guardPenKV;
}

function lowX(ctx: any, cards: Card[]): Card | null {
  if (!cards || !cards.length) return null;
  const sorted = cards.slice().sort((a, b) => {
    const va = keepValue(a, ctx), vb = keepValue(b, ctx);
    if (va !== vb) return va - vb;
    return cardPower(ctx.contract, ctx.trickNo, a, ctx.trick || []) - cardPower(ctx.contract, ctx.trickNo, b, ctx.trick || []);
  });
  const baseKeep = keepValue(sorted[0], ctx);
  if (baseKeep === 0) return sorted[0];
  if (!ctx.experience || Number(ctx.experience.ruleVersion) !== AI_RULE_VERSION || sorted.length < 2) return sorted[0];
  // Never let experience swap a weak spot card up to a face card or precious keep-tier card!
  const secondKeep = keepValue(sorted[1], ctx);
  if (secondKeep > baseKeep + 3 || secondKeep >= 100 || FACE.includes(sorted[1].rank)) return sorted[0];
  const amDeputySelf = !ctx.contract.solo && ((ctx.contract.revealedCall && ctx.seat === ctx.contract.deputy) || (!!ctx.contract.call && (ctx.hand || []).some((c: Card) => c.id === ctx.contract.call.id)));
  const role = ctx.seat === ctx.contract.nap ? 'nap' : (amDeputySelf ? 'dep' : 'ally');
  const look = sorted.slice(0, 2);
  let best = look[0], bestScore = -Infinity;
  for (const c of look) {
    const exp = ctx.experience.plays?.[playExperienceKey(role, trickPhaseOf(ctx.trickNo), pointsTierOf((ctx.trick || []).filter((e: TrickEntry) => isFace(e.card)).length), rankTierOf(c.rank))];
    const s = (exp && exp.samples >= 3) ? (exp.wins / exp.samples) * experienceConfidence(exp.samples) : 0;
    if (s > bestScore) { bestScore = s; best = c; }
  }
  return best;
}

function detectGameOutcome(ctx: any): string {
  const c: Contract = ctx.contract;
  if (!c) return 'ongoing';
  const pts: number[] = ctx.points || [0, 0, 0, 0, 0];
  const deputyVisible = !c.solo && (c.revealedCall || (ctx.seat === c.deputy && isOnNapSide(ctx)));
  const napPoints = (pts[c.nap] || 0) + (deputyVisible && c.deputy >= 0 ? (pts[c.deputy] || 0) : 0);
  const allyKitty = ctx.allianceKittyPoints || 0;
  // Never add unrevealed deputy's points to alliance total if deputy isn't known!
  const knownAlliancePoints = pts.reduce((sum, p, i) => {
    if (i === c.nap) return sum;
    if (deputyVisible && i === c.deputy) return sum;
    return sum + (p || 0);
  }, 0) + allyKitty;
  const remaining = 10 - (ctx.trickNo || 0);
  if (c.revealedCall || c.solo) {
    if (napPoints >= c.num && (c.num === 20 || knownAlliancePoints >= 1)) return 'nap_win';
    if (knownAlliancePoints > 20 - c.num) return 'ally_win';
    if (napPoints + remaining * 5 < c.num) return 'nap_lose';
    if (c.num < 20 && knownAlliancePoints + remaining * 5 < 20 - c.num) return 'ally_lose';
  } else if (ctx.seat === c.nap && napPoints >= c.num && (c.num === 20 || allyKitty >= 1)) {
    return 'nap_win';
  }
  return 'ongoing';
}

function chooseCardAfterOutcome(ctx: any, outcome: string): Card | null {
  const { contract, legal } = ctx;
  const myTeamNap = isOnNapSide(ctx);
  if (outcome === 'ally_win') {
    if (myTeamNap) return lowX(ctx, enforceLeadRule(ctx, legal));
    return enforceLeadRule(ctx, legal).slice().sort((a, b) => cardPower(contract, ctx.trickNo, b, ctx.trick) - cardPower(contract, ctx.trickNo, a, ctx.trick))[0];
  }
  if (outcome === 'nap_win' || outcome === 'nap_lose' || outcome === 'ally_lose') return lowX(ctx, enforceLeadRule(ctx, legal));
  return null;
}

function followWhenTeamWinning(legal: Card[], contract: Contract, call: Card | null, trick: TrickEntry[], trickNo: number, lowXFunc: any, ctx: any): Card | null {
  const isRoleAny = (c: Card) => c.id === '♠A' || c.id === '♥Q' || isRoleJ(c, contract);
  try {
    const lockInfo = isCurrentWinnerLocked(ctx);
    if (lockInfo.reason === 'same_two_void_breaks') return null;
    const mightyEscape = evaluateDeputyMightyEscapeOnAllyWin({ ...ctx, legal });
    if (mightyEscape.shouldOvertakeNow) {
      const mCard = legal.find(c => c.id === '♠A');
      if (mCard) return mCard;
    }
    const winnerPower = lockInfo.winnerEntry
      ? cardPowerLocalByContract(contract, trickNo, lockInfo.winnerEntry.card, trick)
      : 0;
    const remaining = getRemainingSeats(ctx);
    const onNapTactics = isOnNapSide(ctx);
    const napBehind = !onNapTactics && remaining.includes(contract.nap);
    const depBehind = !onNapTactics && !contract.solo && contract.revealedCall && remaining.includes(contract.deputy);
    const isNT_T = contract.suit === 'NT';
    const ledSuitT = trick[0]?.card?.suit;
    const napMayRuffT = napBehind && !isNT_T && !!ledSuitT && ledSuitT !== contract.suit && !!ctx.voids?.[contract.nap]?.[ledSuitT];
    const curWTCard = lockInfo.winnerEntry?.card;
    const curWTIsMaster = !!curWTCard && !isRoleAny(curWTCard) && (() => {
      const sSet = buildSeenSetFromCtx(ctx);
      for (const h of (ctx.hand || [])) sSet.add(h.id);
      const rIdx = RANKS.indexOf(curWTCard.rank);
      for (let r = rIdx + 1; r < RANKS.length; r++) {
        if (!sSet.has(`${curWTCard.suit}${RANKS[r]}`)) return false;
      }
      return true;
    })();
    const highBidNapSide = onNapTactics && contract.num >= 17;
    const allEnemiesPlayedT = !onNapTactics && (contract.solo || !!contract.revealedCall) && !napBehind && !depBehind;
    const sameTwoFeedT = evaluateSameTwoAllyFeed({
      contract,
      trick,
      trickNo,
      curWinCard: curWTCard,
      hand: ctx.hand || [],
      legal,
      voids: ctx.voids,
      seenIds: buildSeenSetFromCtx(ctx),
      playedCards: ctx.playedCards,
      discardedKitty: visibleDiscardedKitty(ctx),
      seatsBehind: remaining,
      onNapSide: onNapTactics,
      allEnemiesPlayed: allEnemiesPlayedT,
    });
    const effWinnerPowerT = (sameTwoFeedT.isLiveSameTwoWin && sameTwoFeedT.safeToFeedOnSameTwo)
      ? Math.max(winnerPower, 6000)
      : winnerPower;
    const rawFeedT = !predictAllTakeRisk(ctx) ? pickBestFeedToAlly(ctx, effWinnerPowerT) : null;
    const isProvSameTwoT = sameTwoFeedT.isLiveSameTwoWin && trick.length < 4;
    const sameTwoFeedTOK = !isProvSameTwoT || (
      rawFeedT?.rank === 'K'
        ? sameTwoFeedT.safeToFeedKingOnSameTwo
        : sameTwoFeedT.safeToFeedOnSameTwo
    );
    const depFeedToNapT = onNapTactics && lockInfo.winnerEntry?.seat === contract.nap && ctx.seat !== contract.nap;
    const hasLedFeedT = !!ledSuitT && legal.some(c => c.suit === ledSuitT);
    const safeToFeed =
      trick.length >= 4 ||
      lockInfo.locked ||
      (sameTwoFeedTOK && (
        sameTwoFeedT.safeToFeedOnSameTwo ||
        (winnerPower >= 7000) ||
        (winnerPower >= 5000 && (!napBehind || trick.length >= 3 || highBidNapSide || depFeedToNapT || (!onNapTactics && !napMayRuffT))) ||
        (depFeedToNapT && (
          curWTIsMaster ||
          (trick.length >= 2 && winnerPower >= 3010) ||
          (trick.length === 1 && winnerPower >= 3012 && !hasLedFeedT) ||
          (trick.length >= 3 && winnerPower >= 3008)
        )) ||
        (highBidNapSide && trick.length >= 2 && winnerPower >= 3011) ||
        (!onNapTactics && !napMayRuffT && (
          curWTIsMaster ||
          (!napBehind && (!depBehind || winnerPower >= 3006 || trick.length >= 2)) ||
          (trick.length >= 2 && (winnerPower >= 3008 || (!napBehind && winnerPower >= 3006))) ||
          (trick.length === 1 && winnerPower >= 3011 && !depBehind)
        ))
      ));

    if (safeToFeed && !predictAllTakeRisk(ctx)) {
      const feed = rawFeedT;
      const allowCalledFeed =
        highBidNapSide &&
        !contract.revealedCall &&
        !!call &&
        feed?.id === call.id &&
        shouldDeputyRevealCalledCard17Plus(ctx, legal)?.id === call.id;
      if (feed && legal.some(c => c.id === feed.id) && isFace(feed) && (allowCalledFeed || (!isRoleAny(feed) && feed.id !== call?.id)) && feed.id !== '♠A') {
        return feed;
      }
    }
    if (!onNapTactics && !napMayRuffT && trickNo <= 5 && !predictAllTakeRisk(ctx)) {
      if (napBehind && winnerPower < 3010 && !curWTIsMaster && trick.length < 4) {
        const stepUpWin = legal
          .filter(c =>
            ['10', 'J', 'Q'].includes(c.rank) &&
            c.id !== '♥Q' &&
            !isRoleJ(c, contract) &&
            (isNT_T || c.suit !== contract.suit) &&
            winningEntry(contract, trickNo, [...trick, { seat: ctx.seat, card: c }], false)?.seat === ctx.seat,
          )
          .sort((a, b) => RANKS.indexOf(a.rank) - RANKS.indexOf(b.rank))[0];
        if (stepUpWin) return stepUpWin;
      }
      if (!napBehind && winnerPower >= 3008) {
        const cheapFaceFeed = legal
          .filter(c => ['10', 'J'].includes(c.rank) && c.id !== '♥Q' && !isRoleJ(c, contract) && (isNT_T || c.suit !== contract.suit) && c.id !== call?.id)
          .sort((a, b) => RANKS.indexOf(a.rank) - RANKS.indexOf(b.rank))[0];
        if (cheapFaceFeed) return cheapFaceFeed;
      }
    }

    if (lockInfo.locked) {
      const weak = pickWeakestNonCovering(ctx, winnerPower);
      if (weak && legal.some(c => c.id === weak.id)) return weak;
    } else {
      const weak = pickWeakestNonCovering(ctx);
      if (weak && legal.some(c => c.id === weak.id)) return weak;
    }
  } catch {}
  const feedCards = legal.filter(c => !isRoleAny(c) && ['10', 'J', 'Q'].includes(c.rank) && c.id !== call?.id);
  if (feedCards.length) return feedCards.sort((a, b) => cardPower(contract, trickNo, a, trick) - cardPower(contract, trickNo, b, trick))[0];
  const safeCards = legal.filter(c => !['K', 'A'].includes(c.rank) && !isRoleAny(c) && c.id !== call?.id);
  if (safeCards.length) return lowXFunc(ctx, safeCards);
  return lowXFunc(ctx, legal);
}

// --- Role Play Functions ---
function chooseNTNapoleonLead(ctx: any): Card | null {
  const { hand, legal: rawLegal, trickNo, playedCards, voids, seat, params } = ctx;
  if (!rawLegal || !rawLegal.length) return null;
  const legal = enforceLeadRule(ctx, rawLegal);
  const rng = getCtxRng(ctx);
  const tierInfo = evaluateContractPlayTier(ctx);

  if (predictAllTakeRisk(ctx)) {
    const mid = chooseAllTakeMiddleCard(legal, ctx.contract, trickNo);
    if (mid) return mid;
  }

  const seenIds = buildSeenSetFromCtx(ctx);
  const nonMighty = legal.filter(c => c.id !== '♠A');
  const leadPool = nonMighty.length > 0 ? nonMighty : legal;

  const avoidTwoCallTrick0Suit =
    trickNo === 0 &&
    ctx.contract &&
    !ctx.contract.solo &&
    !ctx.contract.revealedCall &&
    ctx.contract.call?.rank === '2' &&
    legal.some((c: Card) => c.suit !== ctx.contract.call.suit && c.id !== '♠A')
      ? ctx.contract.call.suit
      : null;

  // On the 1st round of a suit where Napoleon holds both A and K, lead K first to protect A and signal AK to Deputy!
  const akSignalKs = leadPool
    .filter(c => c.rank === 'K' && c.suit !== avoidTwoCallTrick0Suit && hand.some((h: Card) => h.id === `${c.suit}A`))
    .filter(c => {
      for (const r of RANKS) {
        const id = `${c.suit}${r}`;
        if (seenIds.has(id) && !hand.some((h: Card) => h.id === id)) return false;
      }
      return true;
    })
    .sort((a, b) =>
      hand.filter((h: Card) => h.suit === b.suit).length - hand.filter((h: Card) => h.suit === a.suit).length
    );
  const akSignalK = akSignalKs[0] || null;

  // NT Mighty tempo-control & 17-20 / NT play-style signaling plan:
  // 1) Signal AK (K from AK), 17-20 call-suit probe, or KQJ->K appeal when strategically safe.
  // 2) CONCEDE_LOSERS: while holding ♠A and planned losers remain, concede a low planned loser first
  //    (keeping ♠A as the sole re-entry card and preserving cashable winners for the final runout!).
  // 3) RECLAIM_AND_RUNOUT: once planned losers are gone, cash non-♠A winners first and hold ♠A for last.
  const styleLead = evaluateNapoleonPlayStyleLead(ctx, legal);
  const ntPlan = analyzeNTMightyPlan({ ...ctx, legal });
  if (trickNo === 0 && akSignalK) {
    return akSignalK;
  }
  if (styleLead && styleLead.card.suit !== avoidTwoCallTrick0Suit) {
    return styleLead.card;
  }
  if (ntPlan.isActive) {
    if (ntPlan.phase === 'CONCEDE_LOSERS' && ntPlan.recommendedConcedeCard && ntPlan.recommendedConcedeCard.suit !== avoidTwoCallTrick0Suit) {
      return ntPlan.recommendedConcedeCard;
    }
    if (ntPlan.phase === 'RECLAIM_AND_RUNOUT' && ntPlan.recommendedCashWinner && ntPlan.recommendedCashWinner.suit !== avoidTwoCallTrick0Suit) {
      return ntPlan.recommendedCashWinner;
    }
  } else if (ntPlan.plannedLoserCount === 0 && ntPlan.recommendedCashWinner && ntPlan.recommendedCashWinner.suit !== avoidTwoCallTrick0Suit) {
    // Post-reclaim sweep: all remaining cards are cashable top winners -> cash them out cleanly!
    return ntPlan.recommendedCashWinner;
  }

  if (akSignalK) return akSignalK;

  const twoBeforeAce = findTwoBeforeAceLead(ctx);
  if (twoBeforeAce) return twoBeforeAce;

  if (!tierInfo.disableIntentionalConcede && trickNo > 0 && trickNo <= 5) {
    const suitsWithAce = SUITS.filter(s => hand.some((c: Card) => c.suit === s && c.rank === 'A') && !hand.some((c: Card) => c.suit === s && c.rank === '2'));
    for (const suit of suitsWithAce) {
      const playedInSuit = playedCards.filter((c: Card) => c.suit === suit).length;
      if (playedInSuit < 4 && countVoidSeats(voids, suit, seat) === 0) {
        const weakCards = legal.filter(c => c.suit === suit && c.rank !== '2' && ['3', '4', '5', '6', '7', '8', '9'].includes(c.rank));
        if (weakCards.length && rng() < (params?.ntAceProtectLeadWeight ?? 1.5) * 0.5) {
          return weakCards.sort((a, b) => RANKS.indexOf(a.rank) - RANKS.indexOf(b.rank))[0];
        }
      }
    }
  }

  const safeLeadPool = avoidTwoCallTrick0Suit
    ? leadPool.filter(c => c.suit !== avoidTwoCallTrick0Suit)
    : leadPool;
  const effLeadPool = safeLeadPool.length > 0 ? safeLeadPool : leadPool;

  // Never needlessly lead ♠A in NT when non-♠A options exist
  const safeAces = effLeadPool.filter(c => c.rank === 'A' && !isAceVulnerableToSameTwo(c, seat, hand, [], trickNo, voids, seenIds).vulnerable);
  if (safeAces.length) return safeAces[0];
  if (
    ntPlan.recommendedCashWinner &&
    effLeadPool.some(c => c.id === ntPlan.recommendedCashWinner!.id) &&
    !isAceVulnerableToSameTwo(ntPlan.recommendedCashWinner, seat, hand, [], trickNo, voids, seenIds).vulnerable
  ) {
    return ntPlan.recommendedCashWinner;
  }
  if (trickNo > 0 && trickNo <= 4) {
    const freshTwos = effLeadPool.filter(c => {
      if (c.rank !== '2') return false;
      if (countVoidSeats(voids || [], c.suit, seat) > 0) return false;
      if (c.suit === '♠' && !hand.some((h: Card) => h.id === '♠A') && !seenIds.has('♠A')) return false;
      let unseen = 0;
      for (const r of RANKS) {
        const id = `${c.suit}${r}`;
        if (!hand.some((h: Card) => h.id === id) && !seenIds.has(id)) unseen++;
      }
      const suitCards = hand.filter((h: Card) => h.suit === c.suit);
      const hasA = suitCards.some((h: Card) => h.rank === 'A');
      const hasK = suitCards.some((h: Card) => h.rank === 'K');
      if (suitCards.length >= 2 && !hasA && !hasK && unseen >= 9 && trickNo <= 3) return false;
      return hasA ? unseen >= 4 : unseen >= 6;
    });
    if (freshTwos.length) return freshTwos[0];
  }
  const sameTwo = shouldLeadSameTwo(ctx, rng);
  if (sameTwo && effLeadPool.some(c => c.id === sameTwo.id)) return sameTwo;
  if (trickNo >= 6) {
    const sureWinners = leadPool
      .filter(c => isAbsoluteWinner(c, ctx.contract, [], playedCards, ctx))
      .sort((a, b) => cardPower(ctx.contract, trickNo, a, []) - cardPower(ctx.contract, trickNo, b, []));
    if (sureWinners.length) return sureWinners[0];
  }
  const mightyOutNT = seenIds.has('♠A') || hand.some((h: Card) => h.id === '♠A');
  const nonVulnPool = leadPool.filter(c =>
    !isAceVulnerableToSameTwo(c, seat, hand, [], trickNo, voids, seenIds).vulnerable &&
    !(c.id === '♥Q' && !mightyOutNT),
  );
  const finalPool = nonVulnPool.length > 0 ? nonVulnPool : leadPool;
  // Napoleon NT Strong-to-Weak Suit Order (when not conceding losers): lead strongest suits top-down!
  const suitScoreNT: Record<string, number> = {};
  for (const s of SUITS) {
    const sCards = hand.filter((h: Card) => h.suit === s);
    const hasA = sCards.some((h: Card) => h.rank === 'A' && h.id !== '♠A');
    const hasK = sCards.some((h: Card) => h.rank === 'K');
    const hasQ = sCards.some((h: Card) => h.rank === 'Q');
    const hasJ = sCards.some((h: Card) => h.rank === 'J');
    const has10 = sCards.some((h: Card) => h.rank === '10');
    const weakSweepPenalty = (tierInfo.disableIntentionalConcede && !hasA && !hasK && !hasQ) ? -10 : 0;
    suitScoreNT[s] = (hasA ? 18 : 0) + (hasK && hasQ ? 14 : hasK && hasJ && has10 ? 11 : hasK ? 6 : 0) + (hasQ && hasJ ? 7 : hasQ ? 2 : 0) + sCards.length * 3 + weakSweepPenalty;
  }
  return finalPool.slice().sort((a, b) => {
    const twoA = a.rank === '2' && trickNo < 8 ? 1 : 0;
    const twoB = b.rank === '2' && trickNo < 8 ? 1 : 0;
    if (twoA !== twoB) return twoA - twoB;
    const sd = (suitScoreNT[b.suit] ?? 0) - (suitScoreNT[a.suit] ?? 0);
    if (sd !== 0) return sd;
    return RANKS.indexOf(b.rank) - RANKS.indexOf(a.rank);
  })[0];
}

function chooseNTNapoleonFollow(ctx: any): Card | null {
  const { hand, legal: originalLegal, trick, trickNo, contract, playedCards, voids, seat, currentNapPoints } = ctx;
  if (!originalLegal || !originalLegal.length) return null;
  let legal: Card[] = originalLegal;
  if (trick.some((e: TrickEntry) => e.card.id === '♥Q')) {
    const safeLegal = legal.filter(c => c.id !== '♠A');
    if (safeLegal.length > 0) legal = safeLegal;
  }
  const tierInfo = evaluateContractPlayTier(ctx);
  const avoidAllTake = predictAllTakeRisk(ctx);
  const current = winningEntry(contract, trickNo, trick, trick.length < 5);
  const isTeamWinning = current && isTeamNap(current.seat, contract);
  const pointsInTrick = trick.filter((e: TrickEntry) => isFace(e.card)).length;
  const winningCards = legal.filter(c => winningEntry(contract, trickNo, [...trick, { seat, card: c }], trick.length < 4)?.seat === seat);
  const low = (cards: Card[]) => cards.slice().sort((a, b) => cardPower(contract, trickNo, a, trick) - cardPower(contract, trickNo, b, trick))[0];
  const napPoints = currentNapPoints || 0;
  const remainingTricks = Math.max(1, 10 - trickNo - (trick.length >= 4 ? 1 : 0));
  if (isTeamWinning) return followWhenTeamWinning(legal, contract, ctx.call, trick, trickNo, lowX, ctx);

  if (avoidAllTake) {
    const nonWinning = legal.filter(c => !winningCards.includes(c));
    if (nonWinning.length) return chooseAllTakeMiddleCard(nonWinning, contract, trickNo) || nonWinning[0];
  }

  // NT Mighty tempo-control on follow:
  // - If all planned losers are gone (RECLAIM_AND_RUNOUT) or emergency (or 18/19/20 zero-slack sweep), reclaim lead with ♠A now!
  // - If planned losers remain (CONCEDE_LOSERS on <= 17), do NOT burn ♠A on cheap tricks; duck a planned loser instead!
  const ntPlan = analyzeNTMightyPlan({ ...ctx, legal });
  if (ntPlan.isActive) {
    if (ntPlan.shouldReclaimWithMighty && legal.some(c => c.id === '♠A')) {
      return legal.find(c => c.id === '♠A')!;
    }
    if (ntPlan.shouldHoldMighty && !ntPlan.emergency && !tierInfo.disableIntentionalConcede) {
      const nonMightyWins = winningCards.filter(c => c.id !== '♠A');
      if (nonMightyWins.length === 0) {
        const nonMightyLegal = legal.filter(c => c.id !== '♠A');
        const hasSafeNonFaceDuck = nonMightyLegal.some(c => !isFace(c) && c.id !== '♥Q');
        if (nonMightyLegal.length > 0 && (pointsInTrick <= 2 || !ntPlan.hqSafe) && hasSafeNonFaceDuck) {
          if (ntPlan.recommendedConcedeCard && nonMightyLegal.some(c => c.id === ntPlan.recommendedConcedeCard!.id)) {
            return ntPlan.recommendedConcedeCard;
          }
          return pickWeakestNonCovering({ ...ctx, legal: nonMightyLegal });
        }
      }
    }
  }

  if (!tierInfo.disableIntentionalConcede && trickNo > 0 && trickNo <= 5) {
    const ledSuit = trick[0].card.suit;
    if (hand.some((c: Card) => c.suit === ledSuit && c.rank === 'A') && countVoidSeats(voids, ledSuit, seat) === 0) {
      const weakFollow = legal.filter(c => c.suit === ledSuit && c.rank !== '2' && ['3', '4', '5', '6', '7', '8', '9'].includes(c.rank));
      if (weakFollow.length) return weakFollow[0];
    }
  }
  if (!tierInfo.disableIntentionalConcede && trickNo <= 6 && pointsInTrick <= 1 && trick.length > 0) {
    const myControls = countNTControlCards(hand, playedCards);
    const needed = Math.max(0, contract.num - napPoints);
    if (remainingTricks - needed - myControls >= 1) {
      const isSafeToDuck = !legal.some(c => c.id === '♠A' || c.rank === 'A' || (c.rank === 'K' && playedCards.some((pc: Card) => pc.suit === c.suit && pc.rank === 'A')));
      if (isSafeToDuck) return lowX(ctx, legal);
    }
  }
  if (!winningCards.length) return pickWeakestNonCovering({ ...ctx, legal });
  const nonMightyWins = winningCards.filter(c => c.id !== '♠A');
  const winPool = (ntPlan.isActive && ntPlan.shouldHoldMighty && !ntPlan.emergency && nonMightyWins.length > 0)
    ? nonMightyWins
    : winningCards;
  if (pointsInTrick > 0) return low(winPool);
  if (trick.length === 4 && tierInfo.isZeroSlackSweep && !avoidAllTake) {
    const safeZeroWins = winPool.filter(c => !isRoleCardBase(c, contract) && c.rank !== '2');
    if (safeZeroWins.length) return low(safeZeroWins);
    const nonRoleZeroWins = winPool.filter(c => !isRoleCardBase(c, contract));
    if (nonRoleZeroWins.length) return low(nonRoleZeroWins);
    if (winPool.length) return low(winPool);
  }
  if (trickNo >= 7) {
    const absoluteWins = winPool
      .filter(c => isAbsoluteWinner(c, contract, trick, playedCards, ctx))
      .sort((a, b) => cardPower(contract, trickNo, a, trick) - cardPower(contract, trickNo, b, trick));
    if (absoluteWins.length) return absoluteWins[0];
  }
  if (trickNo >= 5 && (Math.max(0, contract.num - napPoints) / remainingTricks) >= 1.0) return low(winPool);
  return lowX(ctx, legal);
}

function chooseNTAllianceLead(ctx: any): Card | null {
  const { legal: rawLegal, trickNo, contract, params, playedCards, voids, seat, hand } = ctx;
  if (!rawLegal || !rawLegal.length) return null;
  const legal = enforceLeadRule(ctx, rawLegal);
  const rng = getCtxRng(ctx);

  const ntPlan = analyzeNTMightyPlan({ ...ctx, legal });
  if (ntPlan.isActive) {
    if (ntPlan.phase === 'CONCEDE_LOSERS' && ntPlan.recommendedConcedeCard) {
      return ntPlan.recommendedConcedeCard;
    }
    if (ntPlan.phase === 'RECLAIM_AND_RUNOUT' && ntPlan.recommendedCashWinner) {
      return ntPlan.recommendedCashWinner;
    }
  } else if (ntPlan.plannedLoserCount === 0 && ntPlan.recommendedCashWinner) {
    return ntPlan.recommendedCashWinner;
  }

  const twoBeforeAce = findTwoBeforeAceLead(ctx);
  if (twoBeforeAce) return twoBeforeAce;

  const nonMighty = legal.filter(c => c.id !== '♠A');
  const leadPool = nonMighty.length > 0 ? nonMighty : legal;

  if (voids[contract.nap]) {
    const napVoidSuits = SUITS.filter(s => voids[contract.nap]?.[s]);
    if (napVoidSuits.length > 0) {
      const exploitCards = leadPool.filter(c => c.suit === napVoidSuits[0]);
      if (exploitCards.length) return exploitCards.sort((a, b) => RANKS.indexOf(a.rank) - RANKS.indexOf(b.rank))[0];
    }
  }
  const seenIds = buildSeenSetFromCtx(ctx);
  const myAces = leadPool.filter(c => c.rank === 'A' && !isAceVulnerableToSameTwo(c, seat, hand, [], trickNo, voids, seenIds).vulnerable);
  if (myAces.length) return myAces[0];
  if (
    ntPlan.recommendedCashWinner &&
    leadPool.some(c => c.id === ntPlan.recommendedCashWinner!.id) &&
    !isAceVulnerableToSameTwo(ntPlan.recommendedCashWinner, seat, hand, [], trickNo, voids, seenIds).vulnerable
  ) {
    return ntPlan.recommendedCashWinner;
  }
  const allyVoidSuits = SUITS.filter(s => s !== contract.suit && [0, 1, 2, 3, 4].some(i => i !== seat && isKnownTeammate(seat, i, contract, hand) && voids[i]?.[s]));
  if (allyVoidSuits.length > 0 && rng() < (params?.allyVoidExploitWeight ?? 1.0) * 0.3) {
    const exploit = leadPool.filter(c => allyVoidSuits.includes(c.suit) && !isFace(c));
    if (exploit.length) return exploit[0];
  }
  // Anti-point-compression (NT Alliance Lead, Tricks 1..5):
  // Actively lead non-master 10/J/Q pressure honors early (prefer touching/Q+10/multi-face, then 10/J or guarded Q) so points flow and allies with role cards can act!
  if (trickNo >= 1 && trickNo <= 5) {
    const pressureFaces = leadPool.filter(c =>
      ['10', 'J', 'Q'].includes(c.rank) &&
      c.id !== '♥Q' &&
      !voids[contract.nap]?.[c.suit] &&
      !isAceVulnerableToSameTwo(c, seat, hand, [], trickNo, voids, seenIds).vulnerable,
    );
    const touchingPressure = pressureFaces.filter(c => {
      const idx = RANKS.indexOf(c.rank);
      return hand.some((h: Card) => h.suit === c.suit && Math.abs(RANKS.indexOf(h.rank) - idx) === 1);
    });
    if (touchingPressure.length > 0 || pressureFaces.length >= 2) {
      const pickFrom = touchingPressure.length > 0 ? touchingPressure : pressureFaces;
      return pickFrom.slice().sort((a, b) => RANKS.indexOf(b.rank) - RANKS.indexOf(a.rank))[0];
    }
    const singlePressure = pressureFaces.filter(c =>
      c.rank === '10' ||
      c.rank === 'J' ||
      hand.filter((h: Card) => h.suit === c.suit).length >= 3,
    );
    if (singlePressure.length > 0) {
      return singlePressure.slice().sort((a, b) => RANKS.indexOf(b.rank) - RANKS.indexOf(a.rank))[0];
    }
  }
  const guardPlanNT = analyzeAllianceEndgameGuardPlan({ seat, hand, contract, trickNo, voids, seenIds, trick: [] });
  const spadeLow = leadPool.filter(c => c.suit === '♠' && !isFace(c));
  const spadeInfoNT = guardPlanNT.bySuit['♠'];
  const spadeGuardedAtFloor = spadeInfoNT.isGuardSuit && spadeInfoNT.length <= spadeInfoNT.minKeepCount;
  const hasNonGuardSpotNT = leadPool.some(c => !isFace(c) && guardPlanNT.getShedPenalty(c, { isLead: true }) === 0);
  if (spadeLow.length && trickNo <= 3 && (!spadeGuardedAtFloor || !hasNonGuardSpotNT) && rng() < (params?.spadeLeadPriority || 0.7) + 0.2) {
    return spadeLow.sort((a, b) => RANKS.indexOf(a.rank) - RANKS.indexOf(b.rank))[0];
  }
  const sameTwo = shouldLeadSameTwo(ctx, rng);
  if (sameTwo && leadPool.some(c => c.id === sameTwo.id)) return sameTwo;
  const nonVulnPool = leadPool.filter(c => !isAceVulnerableToSameTwo(c, seat, hand, [], trickNo, voids, seenIds).vulnerable);
  const finalPool = nonVulnPool.length > 0 ? nonVulnPool : leadPool;
  return finalPool.slice().sort((a, b) => {
    const ga = guardPlanNT.getShedPenalty(a, { isLead: true });
    const gb = guardPlanNT.getShedPenalty(b, { isLead: true });
    if (ga !== gb) return ga - gb;
    return cardPower(contract, trickNo, a, []) - cardPower(contract, trickNo, b, []);
  })[0];
}

function chooseNTAllianceFollow(ctx: any): Card | null {
  const { legal: originalLegal, trick, trickNo, contract, playedCards, hand } = ctx;
  if (!originalLegal || !originalLegal.length) return null;
  let legal: Card[] = originalLegal;
  const mightySaveNTAlly = (trick.some((e: TrickEntry) => e.card.id === '♥Q') && legal.some(c => c.id === '♠A'))
    ? evaluateDeputyMightyOnNapShadow({ ...ctx, legal })
    : null;
  if (mightySaveNTAlly?.shouldActivateNow) {
    const mCard = legal.find(c => c.id === '♠A');
    if (mCard) return mCard;
  }
  if (trick.some((e: TrickEntry) => e.card.id === '♥Q') && !mightySaveNTAlly?.allowCandidate) {
    const safeLegal = legal.filter(c => c.id !== '♠A');
    if (safeLegal.length > 0) legal = safeLegal;
  }
  const mightyInTrickNT = trick.find((e: TrickEntry) => e.card.id === '♠A');
  if (mightyInTrickNT) {
    const yoroNT = legal.find(c => c.id === '♥Q');
    if (yoroNT) {
      if (!isKnownTeammate(ctx.seat, mightyInTrickNT.seat, contract, hand) && !predictAllTakeRisk(ctx)) {
        return yoroNT;
      }
      if (isKnownTeammate(ctx.seat, mightyInTrickNT.seat, contract, hand) && legal.length > 1) {
        legal = legal.filter(c => c.id !== '♥Q');
      }
    }
  }
  if (isSameTwoTrap(ctx) && !isAllyOrLikelySafeSameTwoLead(ctx)) { const safe = chooseSafeFollowForSameTwo(ctx); if (safe) return safe; }
  const hasLedNT = legal.some(c => c.suit === trick[0]?.card?.suit);
  const current = winningEntry(contract, trickNo, trick, !hasLedNT);
  const isAllyWinning = current && isKnownTeammate(ctx.seat, current.seat, contract, hand);
  const pointsInTrick = trick.filter((e: TrickEntry) => isFace(e.card)).length;
  const winningCards = legal.filter(c => {
    const w = winningEntry(contract, trickNo, [...trick, { seat: ctx.seat, card: c }], false);
    return w?.seat === ctx.seat || (c.id === '♠A' && !!mightySaveNTAlly?.allowCandidate && w?.seat === contract.nap);
  });
  const low = (cards: Card[]) => cards.slice().sort((a, b) => cardPower(contract, trickNo, a, trick) - cardPower(contract, trickNo, b, trick))[0];
  if (isAllyWinning) return followWhenTeamWinning(legal, contract, contract.call ?? null, trick, trickNo, lowX, ctx);

  const ntPlan = analyzeNTMightyPlan({ ...ctx, legal });
  if (ntPlan.isActive) {
    if (ntPlan.shouldReclaimWithMighty && legal.some(c => c.id === '♠A')) {
      return legal.find(c => c.id === '♠A')!;
    }
    if (ntPlan.shouldHoldMighty && !ntPlan.emergency) {
      const nonMightyWins = winningCards.filter(c => c.id !== '♠A');
      if (nonMightyWins.length === 0) {
        const nonMightyLegal = legal.filter(c => c.id !== '♠A');
        const hasSafeNonFaceDuck = nonMightyLegal.some(c => !isFace(c) && c.id !== '♥Q');
        if (nonMightyLegal.length > 0 && (pointsInTrick <= 2 || !ntPlan.hqSafe) && hasSafeNonFaceDuck) {
          if (ntPlan.recommendedConcedeCard && nonMightyLegal.some(c => c.id === ntPlan.recommendedConcedeCard!.id)) {
            return ntPlan.recommendedConcedeCard;
          }
          return pickWeakestNonCovering({ ...ctx, legal: nonMightyLegal });
        }
      }
    }
  }

  const seenIds = buildSeenSetFromCtx(ctx);
  const mightyOutNT = seenIds.has('♠A') || hand.some((h: Card) => h.id === '♠A');
  const remSeatsNT = getRemainingSeats(ctx);
  const sameTwoPreNT = evaluateSameTwoAllyFeed({
    contract,
    trick,
    trickNo,
    curWinCard: current?.card,
    hand,
    legal,
    voids: ctx.voids,
    seenIds,
    playedCards,
    discardedKitty: visibleDiscardedKitty(ctx),
    seatsBehind: remSeatsNT,
    onNapSide: false,
    allEnemiesPlayed: false,
  });
  const depProbPreNT = current ? (ctx.deputyProbs ? (ctx.deputyProbs[current.seat] ?? 0.3) : 0.25) : 1;
  if (
    sameTwoPreNT.isLiveSameTwoWin &&
    sameTwoPreNT.safeToFeedOnSameTwo &&
    current &&
    current.seat !== contract.nap &&
    depProbPreNT <= 0.38 &&
    !predictAllTakeRisk(ctx)
  ) {
    const s2FeedNT = pickBestFeedToAlly(ctx, 6000);
    if (
      s2FeedNT &&
      isFace(s2FeedNT) &&
      !isRoleCardBase(s2FeedNT, contract) &&
      s2FeedNT.rank !== 'A' &&
      !(s2FeedNT.id === '♥Q' && !mightyOutNT) &&
      (s2FeedNT.rank !== 'K' || (sameTwoPreNT.safeToFeedKingOnSameTwo && (!ctx.deputyProbs || depProbPreNT < 0.28 || trick.some((e: TrickEntry) => e.seat === contract.nap) || trick.length >= 4)))
    ) {
      return s2FeedNT;
    }
  }
  if (!winningCards.length) {
    if (trickNo <= 8 && current && current.seat !== contract.nap && depProbPreNT <= 0.40 && !predictAllTakeRisk(ctx)) {
      const napPlayedInTrick = trick.some((e: TrickEntry) => e.seat === contract.nap);
      const curPow = cardPower(contract, trickNo, current.card, trick, !hasLedNT);
      const sIds = new Set<string>([...seenIds, ...hand.map((h: Card) => h.id)]);
      const isSuitMasterCard = (c: Card): boolean => {
        if (c.rank === 'A') return true;
        const ri = RANKS.indexOf(c.rank);
        for (let r = ri + 1; r < RANKS.length; r++) {
          if (!sIds.has(`${c.suit}${RANKS[r]}`)) return false;
        }
        return true;
      };
      const curIsSuitMaster = !isRoleCardBase(current.card, contract) && isSuitMasterCard(current.card);
      if (napPlayedInTrick || curIsSuitMaster || (trick.length >= 2 && curPow >= 3008)) {
        const allowKingPreNT = napPlayedInTrick || trick.length >= 4 || depProbPreNT <= 0.28;
        const feedPoolNT = legal
          .filter(c =>
            isFace(c) &&
            c.rank !== 'A' &&
            c.id !== '♥Q' &&
            !isRoleCardBase(c, contract) &&
            c.id !== contract.call?.id &&
            !isSuitMasterCard(c) &&
            (c.rank !== 'K' || allowKingPreNT),
          )
          .sort((a, b) => RANKS.indexOf(a.rank) - RANKS.indexOf(b.rank));
        if (feedPoolNT.length > 0) return feedPoolNT[0];
      }
    }
    return pickWeakestNonCovering({ ...ctx, legal });
  }
  const nonMightyWins = winningCards.filter(c => c.id !== '♠A');
  const winPool = (ntPlan.isActive && ntPlan.shouldHoldMighty && !ntPlan.emergency && nonMightyWins.length > 0)
    ? nonMightyWins
    : winningCards;
  const safeWinPool = winPool.filter(c => !isAceVulnerableToSameTwo(c, ctx.seat, hand, trick, trickNo, ctx.voids, seenIds).vulnerable);
  if (pointsInTrick > 0) {
    const cheapNonRoleFaces = safeWinPool.filter(
      c => isFace(c) && !isRoleCardBase(c, contract) && c.rank !== 'A' && !(c.id === '♥Q' && !mightyOutNT),
    );
    if (cheapNonRoleFaces.length) return cheapNonRoleFaces.sort((a, b) => RANKS.indexOf(a.rank) - RANKS.indexOf(b.rank))[0];
    const nonRoleFaceOrAce = safeWinPool.filter(c => isFace(c) && c.id !== '♠A' && !(c.id === '♥Q' && !mightyOutNT));
    if (nonRoleFaceOrAce.length) return nonRoleFaceOrAce.sort((a, b) => RANKS.indexOf(a.rank) - RANKS.indexOf(b.rank))[0];
    const nonRoleWins = safeWinPool.filter(c => c.id !== '♠A' && !(c.id === '♥Q' && !mightyOutNT));
    if (nonRoleWins.length) return low(nonRoleWins);
    if (safeWinPool.length) return low(safeWinPool);
    return pickWeakestNonCovering({ ...ctx, legal });
  }
  // Early Alliance non-Ace face contest (10/J/Q): prevent late point compression and force Napoleon high honors!
  if (trickNo <= 5) {
    const napPlayedInTrick = trick.some((e: TrickEntry) => e.seat === contract.nap);
    const nonMasterFaces = hand.filter((h: Card) => ['10', 'J', 'Q'].includes(h.rank) && h.id !== '♥Q').length;
    const cheapFaceWins = safeWinPool.filter(c => ['10', 'J', 'Q'].includes(c.rank) && c.id !== '♥Q');
    const hasActiveContestFace = cheapFaceWins.some(c =>
      napPlayedInTrick ||
      trick.length >= 2 ||
      nonMasterFaces >= 2 ||
      ['10', 'J'].includes(c.rank) ||
      hand.filter((h: Card) => h.suit === c.suit).length >= 2,
    );
    if (cheapFaceWins.length > 0 && hasActiveContestFace) {
      return cheapFaceWins.sort((a, b) => RANKS.indexOf(a.rank) - RANKS.indexOf(b.rank))[0];
    }
  }
  if (trickNo >= 7) {
    const absoluteWins = winPool.filter(c => isAbsoluteWinner(c, contract, trick, playedCards, ctx));
    if (absoluteWins.length) return absoluteWins[0];
  }
  return pickWeakestNonCovering({ ...ctx, legal });
}

function chooseNTDeputyPlay(ctx: any): Card | null {
  const { legal: originalLegal, trick, trickNo, contract, call, seat, playedCards, currentNapPoints } = ctx;
  if (!originalLegal || !originalLegal.length) return null;
  let legal: Card[] = enforceLeadRule(ctx, originalLegal);

  // NT Deputy Lead: Step 1 cash live '2' or safe high cards, Step 2 return lead to Napoleon's strongest suit
  if (!trick || trick.length === 0) {
    const unified = chooseColorDeputyCard({ ...ctx, legal });
    if (unified) return unified;
    const twoBeforeAce = findTwoBeforeAceLead(ctx);
    if (twoBeforeAce) return twoBeforeAce;
    const nonMighty = legal.filter(c => c.id !== '♠A');
    if (nonMighty.length > 0) legal = nonMighty;
  }

  // On 17-20 high bids, Deputy MUST play the called card when called BEFORE team-winning / lock checks!
  const mustCallNT17 = shouldDeputyRevealCalledCard17Plus({ ...ctx, legal }, legal);
  if (mustCallNT17) return mustCallNT17;

  try {
    const lockInfo = isCurrentWinnerLocked(ctx);
    if (lockInfo.locked) {
      const mightyEscapeNT = (lockInfo.winnerEntry && isKnownTeammate(seat, lockInfo.winnerEntry.seat, contract, ctx.hand))
        ? evaluateDeputyMightyEscapeOnAllyWin({ ...ctx, legal })
        : null;
      if (mightyEscapeNT?.shouldOvertakeNow) {
        const mCard = legal.find(c => c.id === '♠A');
        if (mCard) return mCard;
      }
      if (!mightyEscapeNT?.allowCandidate) {
        const winnerPower = lockInfo.winnerEntry ? cardPowerLocalByContract(ctx.contract, ctx.trickNo, lockInfo.winnerEntry.card, ctx.trick) : 0;
        const weak = pickWeakestNonCovering(ctx, winnerPower);
        if (weak && ctx.legal?.some((c: Card) => c.id === weak.id)) return weak;
      }
    }
  } catch {}

  const mightySaveNTDep = (trick.some((e: TrickEntry) => e.card.id === '♥Q') && legal.some(c => c.id === '♠A'))
    ? evaluateDeputyMightyOnNapShadow({ ...ctx, legal })
    : null;
  if (mightySaveNTDep?.shouldActivateNow) {
    const mCard = legal.find(c => c.id === '♠A');
    if (mCard) return mCard;
  }
  if (trick.some((e: TrickEntry) => e.card.id === '♥Q') && !mightySaveNTDep?.allowCandidate) {
    const safeLegal = legal.filter(c => c.id !== '♠A');
    if (safeLegal.length > 0) legal = safeLegal;
  }
  const low = (cards: Card[]) => cards.slice().sort((a, b) => cardPower(contract, trickNo, a, trick) - cardPower(contract, trickNo, b, trick))[0];
  const hasLedNTDep = legal.some(c => c.suit === trick[0]?.card?.suit);
  const winningCards = legal.filter(c => {
    const w = winningEntry(contract, trickNo, [...trick, { seat, card: c }], false);
    return w?.seat === seat || (c.id === '♠A' && !!mightySaveNTDep?.allowCandidate && w?.seat === contract.nap);
  });
  const current = winningEntry(contract, trickNo, trick, !hasLedNTDep);
  const isTeamWinning = current && isKnownTeammate(seat, current.seat, contract, ctx.hand);
  const pointsInTrick = trick.filter((e: TrickEntry) => isFace(e.card)).length;
  const remainingTricks = Math.max(1, 10 - trickNo - (trick.length >= 4 ? 1 : 0));

  const avoidTakeAllNT = predictAllTakeRisk(ctx);
  const nonWinningNT = legal.filter(c => !winningCards.some(w => w.id === c.id));
  const nonWinIsFaceNT = nonWinningNT.length === 0 || nonWinningNT.every(c => isFace(c) || isRoleCardBase(c, contract));
  const nearCritNT = computeNearCriticalTrailingFaces({
    contract,
    seat,
    points: ctx.points,
    allianceKittyPoints: ctx.allianceKittyPoints,
    trickPts: pointsInTrick,
    seatsBehindCount: Math.max(0, 4 - trick.length),
    nonWinMustDonateFace: nonWinIsFaceNT,
    trickNo,
  });
  const allyPtsNT = nearCritNT.allyPts;
  const allyMarginNT = nearCritNT.allyMargin;
  const mustWinCriticalNT =
    !isTeamWinning &&
    !avoidTakeAllNT &&
    winningCards.length > 0 &&
    nearCritNT.mustWinCritical;

  if (isTeamWinning) return followWhenTeamWinning(legal, contract, call, trick, trickNo, lowX, ctx);
  if (avoidTakeAllNT) {
    const nonWinning = legal.filter(c => !winningCards.includes(c));
    if (nonWinning.length) return lowX(ctx, nonWinning);
  }

  // NT Mighty tempo-control on Deputy follow (even when ♠A is the called card!)
  const ntPlan = analyzeNTMightyPlan({ ...ctx, legal });
  if (ntPlan.isActive) {
    if (ntPlan.shouldReclaimWithMighty && legal.some(c => c.id === '♠A')) {
      return legal.find(c => c.id === '♠A')!;
    }
    if (ntPlan.shouldHoldMighty && !ntPlan.emergency && !mustWinCriticalNT && !(contract.num >= 17 && pointsInTrick >= 1)) {
      const nonMightyWins = winningCards.filter(c => c.id !== '♠A');
      if (nonMightyWins.length === 0) {
        const nonMightyLegal = legal.filter(c => c.id !== '♠A');
        const hasSafeNonFaceDuck = nonMightyLegal.some(c => !isFace(c) && c.id !== '♥Q');
        if (nonMightyLegal.length > 0 && (pointsInTrick <= 2 || !ntPlan.hqSafe) && hasSafeNonFaceDuck) {
          if (ntPlan.recommendedConcedeCard && nonMightyLegal.some(c => c.id === ntPlan.recommendedConcedeCard!.id)) {
            return ntPlan.recommendedConcedeCard;
          }
          return pickWeakestNonCovering({ ...ctx, legal: nonMightyLegal });
        }
      }
    }
  }

  const myCalledCard = !contract.revealedCall ? legal.find(c => c.id === call?.id) : undefined;
  if (myCalledCard && myCalledCard.id !== '♠A') {
    const urgency = Math.max(0, contract.num - (currentNapPoints || 0)) / remainingTricks;
    const isLastSeat = trick.length === 4;
    const ledSuitNTCall = trick[0]?.card?.suit;
    const others = legal.filter(c => c.id !== call?.id);
    const nonFaceOthers = others.filter(c => !isFace(c) && !isRoleCardBase(c, contract));
    const canCallCardWin = winningCards.some(c => c.id === myCalledCard.id);
    const napStrongHoldNT = isNapStrongLeadHold({
      ...ctx,
      allyWinning: !!isTeamWinning,
      curWinSeat: current?.seat ?? -1,
      seenIds: buildSeenSetFromCtx(ctx),
      legal,
    });
    if (mustWinCriticalNT && canCallCardWin) {
      const nonCallSolidWin = winningCards.find(c => c.id !== myCalledCard.id && c.id !== '♠A' && isAbsoluteWinner(c, contract, trick, playedCards, ctx));
      return nonCallSolidWin || myCalledCard;
    }
    if (napStrongHoldNT && others.length > 0) {
      return lowX(ctx, nonFaceOthers.length > 0 ? nonFaceOthers : others);
    }
    if (ledSuitNTCall === myCalledCard.suit && trick.length >= 3 && pointsInTrick === 0 && nonFaceOthers.length > 0) {
      return lowX(ctx, nonFaceOthers);
    }
    if (!isTeamWinning && !canCallCardWin && others.length > 0) {
      return lowX(ctx, nonFaceOthers.length > 0 ? nonFaceOthers : others);
    }
    if (contract.num >= 17 && others.length > 0 && (pointsInTrick === 0 || !canCallCardWin)) {
      return lowX(ctx, nonFaceOthers.length > 0 ? nonFaceOthers : others);
    }
    if (contract.num < 17 && others.length > 0 && ((isTeamWinning && (!isLastSeat || pointsInTrick === 0)) || (pointsInTrick === 0 && (trickNo < 7 || !isLastSeat) && urgency < 1.0))) {
      return lowX(ctx, nonFaceOthers.length > 0 ? nonFaceOthers : others);
    }
    if (canCallCardWin || others.length === 0) {
      return myCalledCard;
    }
    return lowX(ctx, nonFaceOthers.length > 0 ? nonFaceOthers : others);
  }

  const pickNTDepDiscardOrWeakest = (pool: Card[], maxPow?: number): Card | null => {
    const ledSuit = trick?.[0]?.card?.suit;
    if (ledSuit && !pool.some(c => c.suit === ledSuit) && pool.length > 1) {
      const napSt = analyzeNapStrongSuits(ctx);
      const nonRoleSafe = pool.filter(c => !isFace(c) && !isRoleJ(c, contract) && c.id !== '♠A' && c.id !== '♥Q' && c.rank !== '2');
      const candPool = nonRoleSafe.length > 0 ? nonRoleSafe : pool;
      const unwanted = candPool.filter(c => (napSt.scores[c.suit] ?? 0) <= -25);
      if (unwanted.length > 0) return pickWeakestNonCovering({ ...ctx, legal: unwanted }, maxPow);
      const nonStrong = candPool.filter(c => (napSt.scores[c.suit] ?? 0) < 40);
      if (nonStrong.length > 0) return pickWeakestNonCovering({ ...ctx, legal: nonStrong }, maxPow);
    }
    return pickWeakestNonCovering({ ...ctx, legal: pool }, maxPow);
  };

  if (!winningCards.length) return pickNTDepDiscardOrWeakest(legal);
  const nonMightyWins = winningCards.filter(c => c.id !== '♠A');
  const winPool = (ntPlan.isActive && ntPlan.shouldHoldMighty && !ntPlan.emergency && !mustWinCriticalNT && nonMightyWins.length > 0)
    ? nonMightyWins
    : winningCards;
  const seenIds = buildSeenSetFromCtx(ctx);
  const safeWinPool = winPool.filter(c => !isAceVulnerableToSameTwo(c, seat, ctx.hand || [], trick, trickNo, ctx.voids, seenIds).vulnerable);
  if (mustWinCriticalNT) {
    const ledSuitNT = trick?.[0]?.card?.suit;
    const hqInTrickNT = trick.some((t: TrickEntry) => t.card?.id === '♥Q');
    const enemiesBehindNonNapNT: number[] = [];
    for (let k = trick.length + 1; k < 5; k++) {
      const s = (trick[0].seat + k) % 5;
      if (s !== contract.nap) enemiesBehindNonNapNT.push(s);
    }
    const criticalWinPool = hqInTrickNT && nonMightyWins.length > 0 ? nonMightyWins : winPool;
    if (enemiesBehindNonNapNT.length > 0) {
      const absWins = criticalWinPool
        .filter(c => isAbsoluteWinner(c, contract, trick, playedCards, ctx))
        .sort((a, b) => cardPower(contract, trickNo, a, trick) - cardPower(contract, trickNo, b, trick));
      if (absWins.length) return absWins[0];
      const solidRoleOrMaster = criticalWinPool
        .filter(c => c.id === '♠A' || (!isAceVulnerableToSameTwo(c, seat, ctx.hand || [], trick, trickNo, ctx.voids, seenIds).vulnerable && c.suit === ledSuitNT && c.rank === 'A'))
        .sort((a, b) => (a.id === '♠A' ? 1 : 0) - (b.id === '♠A' ? 1 : 0))[0];
      if (solidRoleOrMaster) return solidRoleOrMaster;
    }
    const critNonMighty = safeWinPool.filter(c => c.id !== '♠A');
    if (critNonMighty.length) return low(critNonMighty);
    if (safeWinPool.length) return low(safeWinPool);
    return criticalWinPool[0];
  }
  const mightyOutNTDep = seenIds.has('♠A') || (ctx.hand || []).some((h: Card) => h.id === '♠A');
  if (pointsInTrick > 0) {
    const cheapScoreWins = safeWinPool.filter(c => isFace(c) && !isRoleCardBase(c, contract) && c.rank !== 'A' && !(c.id === '♥Q' && !mightyOutNTDep));
    if (cheapScoreWins.length) return cheapScoreWins.sort((a, b) => RANKS.indexOf(a.rank) - RANKS.indexOf(b.rank))[0];
    const nonRoleScoreWins = safeWinPool.filter(c => isFace(c) && c.id !== '♠A' && !(c.id === '♥Q' && !mightyOutNTDep));
    if (nonRoleScoreWins.length) return nonRoleScoreWins.sort((a, b) => RANKS.indexOf(a.rank) - RANKS.indexOf(b.rank))[0];
    const nonRoleLowWins = safeWinPool.filter(c => c.id !== '♠A' && !(c.id === '♥Q' && !mightyOutNTDep));
    if (nonRoleLowWins.length) return low(nonRoleLowWins);
    if (safeWinPool.length) return low(safeWinPool);
    return pickNTDepDiscardOrWeakest(legal);
  }
  const tierInfoNTDep = evaluateContractPlayTier(ctx);
  if (trick.length === 4 && pointsInTrick === 0 && !avoidTakeAllNT && tierInfoNTDep.isZeroSlackSweep) {
    const safeZeroWinsDep = safeWinPool.filter(c => !isRoleCardBase(c, contract) && c.rank !== '2');
    if (safeZeroWinsDep.length) return low(safeZeroWinsDep);
  }
  if (trickNo >= 7) {
    const absoluteWins = winPool
      .filter(c => isAbsoluteWinner(c, contract, trick, playedCards, ctx))
      .sort((a, b) => cardPower(contract, trickNo, a, trick) - cardPower(contract, trickNo, b, trick));
    if (absoluteWins.length) return absoluteWins[0];
  }
  return pickNTDepDiscardOrWeakest(legal) || lowX(ctx, legal);
}

function chooseColorNapoleonLead(ctx: any): Card | null {
  const { hand, legal: rawLegal, contract, trickNo, playedCards, voids, seat, params, discardedKitty, currentNapPoints } = ctx;
  if (!rawLegal || !rawLegal.length) return null;
  const legal = enforceLeadRule(ctx, rawLegal);
  const rng = getCtxRng(ctx);

  const seenIds = buildSeenSetFromCtx(ctx);
  const myTrumps = hand.filter((c: Card) => c.suit === contract.suit);
  let playedTrumps = 0;
  for (const r of RANKS) {
    const id = `${contract.suit}${r}`;
    if (seenIds.has(id) && !myTrumps.some((mc: Card) => mc.id === id)) playedTrumps++;
  }
  const remainingTrumps = Math.max(0, 13 - playedTrumps - myTrumps.length);
  const hasTJ = legal.some(c => isTrumpJ(c, contract));
  const hasSCJ = legal.some(c => isSameColorJ(c, contract));
  const hasTA = legal.some(c => c.suit === contract.suit && c.rank === 'A' && c.id !== '♠A');
  const trumpJAccounted = hand.some((c: Card) => isTrumpJ(c, contract)) || seenIds.has(`${contract.suit}J`);
  const sameColorJAccounted = hand.some((c: Card) => isSameColorJ(c, contract)) || seenIds.has(`${sameColorSuitOf(contract.suit)}J`);
  const isMasterTrumpCard = (c: Card): boolean => {
    if (c.id === '♠A' || c.rank === '2') return false;
    if (isTrumpJ(c, contract)) return true;
    if (isSameColorJ(c, contract)) return trumpJAccounted;
    if (c.suit !== contract.suit || !trumpJAccounted || !sameColorJAccounted) return false;
    const myR = RANKS.indexOf(c.rank);
    for (let r = myR + 1; r < RANKS.length; r++) {
      const hid = `${contract.suit}${RANKS[r]}`;
      if (!seenIds.has(hid) && !hand.some((h: Card) => h.id === hid)) return false;
    }
    return true;
  };
  const masterTrumpCard = legal.find(c => isMasterTrumpCard(c)) || null;
  const hasMasterTrump = !!masterTrumpCard;
  const hasSideVoid = SUITS.some(s => s !== contract.suit && !hand.some((c: Card) => c.suit === s));
  const preserveForCrossRuff = hasSideVoid && myTrumps.length <= 3 && !hasTJ && !hasMasterTrump && remainingTrumps >= 3;

  if (predictAllTakeRisk(ctx) || (contract.num < 20 && (currentNapPoints || 0) >= 19 && (ctx.allianceKittyPoints || 0) === 0)) {
    const mid = chooseAllTakeMiddleCard(legal, contract, trickNo);
    if (mid) return mid;
  }

  // スペード立ちの1周目は原則マイティ(♠A)から切る
  if (contract.suit === '♠' && trickNo === 0) {
    const mightyLead = legal.find(c => c.id === '♠A');
    if (mightyLead) return mightyLead;
  }

  // PHASE 1 STRATEGIC PLAN (Color Napoleon): Hunt Alliance's trumps top-down while enemy trumps remain!
  const callingDeputyTrumpJ = !contract.solo && !contract.revealedCall && contract.call?.id === `${contract.suit}J` && !seenIds.has(`${contract.suit}J`);
  const trumpHuntPhase = trickNo <= 6 && !preserveForCrossRuff && (
    (remainingTrumps >= 2 && (myTrumps.length >= 4 || (myTrumps.length >= 2 && (hasTJ || hasSCJ || hasTA || hasMasterTrump)))) ||
    (remainingTrumps === 1 && myTrumps.length >= 2 && (hasTJ || hasSCJ || hasTA || hasMasterTrump || myTrumps.length >= 3))
  );
  if (trumpHuntPhase) {
    if (trickNo === 0) {
      // Trick 0 (Same-2 OFF): when calling 正J as Deputy, lead a non-2 non-A trump FIRST so we pull Deputy's 正J
      // and keep trumpA for Trick 1! Otherwise cash trumpJ / safe trumpA / scJ / high trumps top-down.
      const tj = legal.find(c => isTrumpJ(c, contract));
      if (tj) return tj;
      const nonTwoTrumps = legal.filter(c => c.suit === contract.suit && c.rank !== '2' && c.rank !== 'A');
      if (callingDeputyTrumpJ && nonTwoTrumps.length) {
        const safeSpots = nonTwoTrumps.filter(c => !isFace(c));
        const pool = safeSpots.length ? safeSpots : nonTwoTrumps;
        return pool.sort((a, b) => RANKS.indexOf(b.rank) - RANKS.indexOf(a.rank))[0];
      }
      const ta = legal.find(c => c.suit === contract.suit && c.rank === 'A' && c.id !== '♠A');
      const holdsTrumpTwo = hand.some((c: Card) => c.suit === contract.suit && c.rank === '2');
      if (ta && !holdsTrumpTwo) return ta;
      if (ta) return ta;
      const scj = legal.find(c => isSameColorJ(c, contract));
      if (scj) return scj;
      if (nonTwoTrumps.length) return nonTwoTrumps.sort((a, b) => RANKS.indexOf(b.rank) - RANKS.indexOf(a.rank))[0];
    } else {
      const tj = legal.find(c => isTrumpJ(c, contract));
      if (tj) return tj;
      const scj = legal.find(c => isSameColorJ(c, contract));
      if (scj && !callingDeputyTrumpJ && (seenIds.has(`${contract.suit}J`) || hasTJ)) return scj;
      const safeTA = legal.find(c =>
        c.suit === contract.suit && c.rank === 'A' && c.id !== '♠A' &&
        !isAceVulnerableToSameTwo(c, seat, hand, [], trickNo, voids, seenIds).vulnerable,
      );
      if (safeTA) return safeTA;
      if (masterTrumpCard && !isAceVulnerableToSameTwo(masterTrumpCard, seat, hand, [], trickNo, voids, seenIds).vulnerable) {
        return masterTrumpCard;
      }
      const nonAceTrumps = legal.filter(c =>
        c.suit === contract.suit && c.rank !== '2' &&
        !isAceVulnerableToSameTwo(c, seat, hand, [], trickNo, voids, seenIds).vulnerable,
      );
      if (nonAceTrumps.length) {
        const ordered = nonAceTrumps.sort((a, b) =>
          callingDeputyTrumpJ
            ? RANKS.indexOf(a.rank) - RANKS.indexOf(b.rank)
            : RANKS.indexOf(b.rank) - RANKS.indexOf(a.rank),
        );
        return ordered[0];
      }
      if (scj) return scj;
    }
  }

  const avoidTwoCallSuitTrick0 =
    trickNo === 0 &&
    !contract.solo &&
    !contract.revealedCall &&
    contract.call?.rank === '2' &&
    legal.some(c => c.suit !== contract.call!.suit && c.id !== '♠A')
      ? contract.call!.suit
      : null;
  const twoBeforeAce = findTwoBeforeAceLead(ctx);
  if (twoBeforeAce) return twoBeforeAce;
  const sameTwo = shouldLeadSameTwo(ctx, rng);
  if (sameTwo && legal.some(c => c.id === sameTwo.id)) return sameTwo;
  const colorStyleLead = evaluateNapoleonPlayStyleLead(ctx, legal);
  if (colorStyleLead && colorStyleLead.card.suit !== avoidTwoCallSuitTrick0) return colorStyleLead.card;
  if (trickNo === 0) {
    const safeAces = legal.filter(c => c.rank === 'A' && c.suit !== contract.suit && c.suit !== avoidTwoCallSuitTrick0);
    if (safeAces.length) {
      const nonMighty = safeAces.filter(c => c.id !== '♠A');
      if (nonMighty.length) return nonMighty[0];
      if (playedCards.some((c: Card) => c.id === '♥Q') || (discardedKitty || []).some((c: Card) => c.id === '♥Q')) return safeAces.find(c => c.id === '♠A')!;
    }
  }
  if (trickNo <= 5 && remainingTrumps > 0 && !preserveForCrossRuff) {
    const tj = legal.find(c => isTrumpJ(c, contract));
    if (tj && tj.suit !== avoidTwoCallSuitTrick0) return tj;
    const scj = legal.find(c => isSameColorJ(c, contract));
    if (scj && !callingDeputyTrumpJ && (seenIds.has(`${contract.suit}J`) || hasTJ) && scj.suit !== avoidTwoCallSuitTrick0) return scj;
  }
  if (trickNo >= 6) {
    const sureWinners = legal
      .filter(c => isAbsoluteWinner(c, contract, [], playedCards, ctx))
      .sort((a, b) => cardPower(contract, trickNo, a, []) - cardPower(contract, trickNo, b, []));
    if (sureWinners.length) return sureWinners[0];
  }
  const safeAces = legal.filter(c => {
    if (c.rank !== 'A' || c.suit === contract.suit || c.suit === avoidTwoCallSuitTrick0) return false;
    if (c.id === '♠A') return playedCards.some((pc: Card) => pc.id === '♥Q') || countVoidSeats(voids, '♠', seat) === 0;
    return !isAceVulnerableToSameTwo(c, seat, hand, [], trickNo, voids, seenIds).vulnerable && (remainingTrumps === 0 || countVoidSeats(voids, c.suit, seat) === 0);
  });
  if (safeAces.length) return safeAces[0];
  const mightyOutColor = seenIds.has('♠A') || hand.some((h: Card) => h.id === '♠A');
  const nonVulnPool = legal.filter(c =>
    !isAceVulnerableToSameTwo(c, seat, hand, [], trickNo, voids, seenIds).vulnerable &&
    !(c.id === '♥Q' && !mightyOutColor),
  );
  const finalPool = nonVulnPool.length > 0 ? nonVulnPool : legal;
  // Strong-to-weak suit order for Color Napoleon: drain remaining non-2 trumps top-down, then strongest side suits top-down!
  // NEVER open a weak non-trump spot-card suit early while trumps or strong side honors exist.
  const suitStrColor: Record<string, number> = {};
  for (const s of SUITS) {
    const sCards = hand.filter((h: Card) => h.suit === s);
    if (s === contract.suit) {
      suitStrColor[s] = (remainingTrumps > 0 && !preserveForCrossRuff) ? 100 : -20;
    } else {
      const hasA = sCards.some((h: Card) => h.rank === 'A' && h.id !== '♠A');
      const hasK = sCards.some((h: Card) => h.rank === 'K');
      const hasQ = sCards.some((h: Card) => h.rank === 'Q');
      const hasJ = sCards.some((h: Card) => h.rank === 'J');
      const has10 = sCards.some((h: Card) => h.rank === '10');
      const hasStrongHonor = hasA || (hasK && hasQ) || (hasQ && hasJ && has10) || (hasK && hasJ && has10);
      const enemyVoid = countVoidSeats(voids || [], s, seat) > 0 && remainingTrumps > 0;
      const weakSuitPenalty = (trickNo <= 5 && !hasStrongHonor && !hasK && !hasQ) ? -32 : 0;
      suitStrColor[s] =
        (hasA ? 20 : 0) +
        (hasK && hasQ ? 16 : hasK ? 6 : 0) +
        (hasQ && hasJ ? (has10 ? 14 : 6) : 0) +
        sCards.length * 3 -
        (enemyVoid ? 12 : 0) +
        weakSuitPenalty;
    }
    if (s === avoidTwoCallSuitTrick0) suitStrColor[s] -= 95;
  }
  return finalPool.slice().sort((a, b) => {
    const twoA = a.rank === '2' && trickNo < 8 ? 1 : 0;
    const twoB = b.rank === '2' && trickNo < 8 ? 1 : 0;
    if (twoA !== twoB) return twoA - twoB;
    const sd = (suitStrColor[b.suit] ?? 0) - (suitStrColor[a.suit] ?? 0);
    if (sd !== 0) return sd;
    return RANKS.indexOf(b.rank) - RANKS.indexOf(a.rank);
  })[0];
}

function chooseColorNapoleonFollow(ctx: any): Card | null {
  const { legal: originalLegal, trick, trickNo, contract, seat, currentNapPoints, call } = ctx;
  if (!originalLegal || !originalLegal.length) return null;
  let legal: Card[] = originalLegal;
  if (trick.some((e: TrickEntry) => e.card.id === '♥Q')) {
    const safeLegal = legal.filter(c => c.id !== '♠A');
    if (safeLegal.length > 0) legal = safeLegal;
  }
  const tierInfo = evaluateContractPlayTier(ctx);
  const avoidAllTake = predictAllTakeRisk(ctx);
  const ledSuitFollow = trick[0]?.card?.suit;
  const hasLedFollow = !!ledSuitFollow && legal.some(c => c.suit === ledSuitFollow);
  const current = winningEntry(contract, trickNo, trick, !hasLedFollow);
  const isTeamWinning = current && isTeamNap(current.seat, contract);
  const pointsInTrick = trick.filter((e: TrickEntry) => isFace(e.card)).length;
  const winningCards = legal.filter(c => winningEntry(contract, trickNo, [...trick, { seat, card: c }], !(hasLedFollow || c.suit === ledSuitFollow))?.seat === seat);
  const low = (cards: Card[]) => cards.slice().sort((a, b) => cardPower(contract, trickNo, a, trick) - cardPower(contract, trickNo, b, trick))[0];
  const napPoints = currentNapPoints || 0;
  const remainingTricks = Math.max(1, 10 - trickNo - (trick.length >= 4 ? 1 : 0));

  if (isTeamWinning) return followWhenTeamWinning(legal, contract, call, trick, trickNo, lowX, ctx);
  if (!winningCards.length) return pickWeakestNonCovering({ ...ctx, legal });
  if (!tierInfo.disableIntentionalConcede && trick.length === 4 && pointsInTrick === 0 && trickNo < 9) {
    const nonFaces = legal.filter(c => !isFace(c));
    if (nonFaces.length) return lowX(ctx, nonFaces);
  }
  if (avoidAllTake) {
    const nonWinning = legal.filter(c => !winningCards.includes(c));
    if (nonWinning.length) return chooseAllTakeMiddleCard(nonWinning, contract, trickNo) || nonWinning[0];
  }
  const urgency = Math.max(0, contract.num - napPoints) / remainingTricks;
  if (pointsInTrick > 0) {
    if (legal[0]?.suit !== trick[0].card.suit) {
      const trumps = winningCards.filter(c => isTrump(contract, c));
      if (trumps.length) return low(trumps);
    }
    return low(winningCards);
  }
  // Void on an unsettled trick (especially breaking ally's Same-2 in 2nd/3rd/4th seat!): ruff with cheap non-role trump
  // instead of pitching junk and donating hidden faces behind!
  if (!hasLedFollow && trick.length < 4) {
    const rawSameTwoLeader = trickNo > 0 && trick[0]?.card?.rank === '2' && isTeamNap(trick[0].seat, contract);
    const cheapRuffs = winningCards.filter(c => isTrump(contract, c) && !isRoleCardBase(c, contract) && c.rank !== '2' && !isFace(c));
    const myTrumpCountFollow = (ctx.hand || legal).filter((c: Card) => isTrump(contract, c)).length;
    if (cheapRuffs.length > 0 && (rawSameTwoLeader || tierInfo.isZeroSlackSweep || myTrumpCountFollow >= 3)) {
      return low(cheapRuffs);
    }
  }
  if (trick.length === 4 && pointsInTrick === 0 && tierInfo.isZeroSlackSweep && !avoidAllTake) {
    const safeZeroSide = winningCards.filter(c => !isTrump(contract, c) && !isRoleCardBase(c, contract) && c.rank !== '2');
    if (safeZeroSide.length) return low(safeZeroSide);
    const safeZeroAll = winningCards.filter(c => !isRoleCardBase(c, contract) && c.rank !== '2');
    if (safeZeroAll.length) return low(safeZeroAll);
  }
  if ((trickNo >= 6 || urgency >= 1.2) && winningCards.length) return low(winningCards);
  return pickWeakestNonCovering({ ...ctx, legal });
}

function chooseColorAllianceLead(ctx: any): Card | null {
  const { legal: rawLegal, trickNo, contract, params, playedCards, voids, seat, hand } = ctx;
  if (!rawLegal || !rawLegal.length) return null;
  const legal = enforceLeadRule(ctx, rawLegal);
  const rng = getCtxRng(ctx);
  const twoBeforeAce = findTwoBeforeAceLead(ctx);
  if (twoBeforeAce) return twoBeforeAce;

  for (const suit of SUITS) {
    if (suit === contract.suit) continue;
    if (voids[contract.nap]?.[suit] && !voids[seat]?.[suit]) {
      const attackLeads = legal.filter(c => c.suit === suit && !isFace(c) && (trickNo > 0 || c.rank !== '2'));
      if (attackLeads.length) return attackLeads.sort((a, b) => RANKS.indexOf(a.rank) - RANKS.indexOf(b.rank))[0];
    }
  }
  const allyVoidSuits = SUITS.filter(s => s !== contract.suit && [0, 1, 2, 3, 4].some(i => i !== seat && isKnownTeammate(seat, i, contract, hand) && voids[i]?.[s]));
  if (allyVoidSuits.length > 0 && rng() < (params?.allyVoidExploitWeight ?? 1.0) * 0.3) {
    const exploit = legal.filter(c => allyVoidSuits.includes(c.suit) && !isFace(c) && (trickNo > 0 || c.rank !== '2'));
    if (exploit.length) return exploit[0];
  }
  const seenIds = buildSeenSetFromCtx(ctx);
  if (trickNo > 0 && trickNo <= (params?.allySameTwoWindow ?? 4)) {
    const sameColor = sameColorSuitOf(contract.suit);
    const freshTwos = legal.filter(c => {
      if (c.rank !== '2' || (contract.suit !== 'NT' && c.suit === contract.suit)) return false;
      if (countVoidSeats(voids, c.suit, seat) > 0) return false;
      if (contract.suit !== 'NT' && voids[contract.nap]?.[c.suit]) return false;
      const killerBlocked = (c.suit === sameColor && !hand.some((h: Card) => h.id === `${sameColor}J`) && !seenIds.has(`${sameColor}J`)) ||
        (c.suit === '♠' && !hand.some((h: Card) => h.id === '♠A') && !seenIds.has('♠A'));
      if (killerBlocked) return false;
      let unseen = 0;
      let unseenFaces = 0;
      for (const r of RANKS) {
        const id = `${c.suit}${r}`;
        if (!hand.some((h: Card) => h.id === id) && !seenIds.has(id)) {
          unseen++;
          if (FACE.includes(r)) unseenFaces++;
        }
      }
      const suitCards = hand.filter((h: Card) => h.suit === c.suit);
      const hasA = suitCards.some((h: Card) => h.rank === 'A');
      const hasK = suitCards.some((h: Card) => h.rank === 'K');
      if (suitCards.length >= 2 && !hasA && !hasK && unseen >= 9 && trickNo <= 3) return false;
      return unseenFaces >= 1 && (hasA ? unseen >= 4 : unseen >= 6);
    });
    if (freshTwos.length && rng() < (params?.allySameTwoLeadChance ?? 0.55)) return freshTwos[0];
  }
  // Early anti-point-compression Alliance lead: touching Q+J/J+10, >=2 non-role 10/J/Q, or active 10/J or guarded Q pressure lead
  if (trickNo >= 1 && trickNo <= 5) {
    const pressureFaces = legal.filter(c =>
      c.suit !== contract.suit &&
      ['10', 'J', 'Q'].includes(c.rank) &&
      c.id !== '♥Q' &&
      !isRoleJ(c, contract) &&
      !voids[contract.nap]?.[c.suit] &&
      !isAceVulnerableToSameTwo(c, seat, hand, [], trickNo, voids, seenIds).vulnerable,
    );
    const touchingPressure = pressureFaces.filter(c => {
      const idx = RANKS.indexOf(c.rank);
      return hand.some((h: Card) => h.suit === c.suit && Math.abs(RANKS.indexOf(h.rank) - idx) === 1);
    });
    if (touchingPressure.length > 0 || pressureFaces.length >= 2) {
      const pickFrom = touchingPressure.length > 0 ? touchingPressure : pressureFaces;
      return pickFrom.slice().sort((a, b) => RANKS.indexOf(b.rank) - RANKS.indexOf(a.rank))[0];
    }
    const singlePressure = pressureFaces.filter(c =>
      c.rank === '10' ||
      c.rank === 'J' ||
      hand.filter((h: Card) => h.suit === c.suit).length >= 3,
    );
    if (singlePressure.length > 0) {
      return singlePressure.slice().sort((a, b) => RANKS.indexOf(b.rank) - RANKS.indexOf(a.rank))[0];
    }
  }
  const guardPlanColor = analyzeAllianceEndgameGuardPlan({ seat, hand, contract, trickNo, voids, seenIds, trick: [] });
  if (contract.suit !== 'NT') {
    const avoidSuits = [contract.suit, sameColorSuitOf(contract.suit)].filter(Boolean);
    const leadable = legal.filter(c => !avoidSuits.includes(c.suit) && !isFace(c) && (trickNo > 0 || c.rank !== '2') && c.rank !== '2');
    if (leadable.length) {
      const bySuitLen = SUITS.filter(s => !avoidSuits.includes(s))
        .map(s => {
          const info = guardPlanColor.bySuit[s];
          const tier = !info.isGuardSuit ? 0 : (info.length > info.idealKeepCount ? 1 : (info.length > info.minKeepCount ? 2 : 3));
          return { suit: s, cards: leadable.filter(c => c.suit === s), tier, prio: info.guardPriority };
        })
        .filter(x => x.cards.length > 0)
        .sort((a, b) => (a.tier - b.tier) || (a.prio - b.prio) || (b.cards.length - a.cards.length));
      if (bySuitLen.length) return bySuitLen[0].cards.sort((a, b) => RANKS.indexOf(a.rank) - RANKS.indexOf(b.rank))[0];
    }
  }
  // Never fall back to leading trump as Alliance when a safe non-trump lead exists!
  const mightyOut = seenIds.has('♠A') || hand.some((hc: Card) => hc.id === '♠A');
  const nonTrump = contract.suit !== 'NT' && !voids[contract.nap]?.[contract.suit]
    ? legal.filter(c => c.suit !== contract.suit && !isSameColorJ(c, contract) && !(c.id === '♥Q' && !mightyOut))
    : legal;
  const basePool = nonTrump.length ? nonTrump : legal;
  const nonVuln = basePool.filter(c => !isAceVulnerableToSameTwo(c, seat, hand, [], trickNo, voids, seenIds).vulnerable);
  const safePool = nonVuln.length ? nonVuln : basePool;
  const fallbackPool = trickNo === 0 && safePool.some(c => c.rank !== '2') ? safePool.filter(c => c.rank !== '2') : safePool;
  return fallbackPool.slice().sort((a, b) => {
    const ga = guardPlanColor.getShedPenalty(a, { isLead: true });
    const gb = guardPlanColor.getShedPenalty(b, { isLead: true });
    if (ga !== gb) return ga - gb;
    return cardPower(contract, trickNo, a, []) - cardPower(contract, trickNo, b, []);
  })[0];
}

function chooseColorAllianceFollow(ctx: any): Card | null {
  const { legal: originalLegal, trick, trickNo, contract, playedCards, hand } = ctx;
  if (!originalLegal || !originalLegal.length) return null;
  let legal: Card[] = originalLegal;
  const mightySaveColorAlly = (trick.some((e: TrickEntry) => e.card.id === '♥Q') && legal.some(c => c.id === '♠A'))
    ? evaluateDeputyMightyOnNapShadow({ ...ctx, legal })
    : null;
  if (mightySaveColorAlly?.shouldActivateNow) {
    const mCard = legal.find(c => c.id === '♠A');
    if (mCard) return mCard;
  }
  if (trick.some((e: TrickEntry) => e.card.id === '♥Q') && !mightySaveColorAlly?.allowCandidate) {
    const safeLegal = legal.filter(c => c.id !== '♠A');
    if (safeLegal.length > 0) legal = safeLegal;
  }
  const mightyInTrickC = trick.find((e: TrickEntry) => e.card.id === '♠A');
  if (mightyInTrickC) {
    const yoroC = legal.find(c => c.id === '♥Q');
    if (yoroC) {
      if (!isKnownTeammate(ctx.seat, mightyInTrickC.seat, contract, hand) && !predictAllTakeRisk(ctx)) {
        return yoroC;
      }
      if (isKnownTeammate(ctx.seat, mightyInTrickC.seat, contract, hand) && legal.length > 1) {
        legal = legal.filter(c => c.id !== '♥Q');
      }
    }
  }
  if (isSameTwoTrap(ctx) && !isAllyOrLikelySafeSameTwoLead(ctx)) { const safe = chooseSafeFollowForSameTwo(ctx); if (safe) return safe; }
  const ledSuit = trick[0].card.suit;
  const hasLedC = legal.some(c => c.suit === ledSuit);
  const current = winningEntry(contract, trickNo, trick, !hasLedC);
  const isAllyWinning = current && isKnownTeammate(ctx.seat, current.seat, contract, hand);
  const pointsInTrick = trick.filter((e: TrickEntry) => isFace(e.card)).length;
  const winningCards = legal.filter(c => {
    const w = winningEntry(contract, trickNo, [...trick, { seat: ctx.seat, card: c }], false);
    return w?.seat === ctx.seat || (c.id === '♠A' && !!mightySaveColorAlly?.allowCandidate && w?.seat === contract.nap);
  });
  const low = (cards: Card[]) => cards.slice().sort((a, b) => cardPower(contract, trickNo, a, trick) - cardPower(contract, trickNo, b, trick))[0];
  if (isAllyWinning) return followWhenTeamWinning(legal, contract, contract.call ?? null, trick, trickNo, lowX, ctx);
  const seenIds = buildSeenSetFromCtx(ctx);
  const mightyOutC = seenIds.has('♠A') || hand.some((h: Card) => h.id === '♠A');
  const napPlayedInTrickPre = trick.some((e: TrickEntry) => e.seat === contract.nap);
  const napMayRuffPre = !napPlayedInTrickPre && contract.suit !== 'NT' && ledSuit !== contract.suit && !!ctx.voids?.[contract.nap]?.[ledSuit];
  const remSeatsC = getRemainingSeats(ctx);
  const sameTwoPreC = evaluateSameTwoAllyFeed({
    contract,
    trick,
    trickNo,
    curWinCard: current?.card,
    hand,
    legal,
    voids: ctx.voids,
    seenIds,
    playedCards,
    discardedKitty: visibleDiscardedKitty(ctx),
    seatsBehind: remSeatsC,
    onNapSide: false,
    allEnemiesPlayed: false,
  });
  const depProbPreC = current ? (ctx.deputyProbs ? (ctx.deputyProbs[current.seat] ?? 0.3) : 0.25) : 1;
  if (
    sameTwoPreC.isLiveSameTwoWin &&
    sameTwoPreC.safeToFeedOnSameTwo &&
    current &&
    current.seat !== contract.nap &&
    !napMayRuffPre &&
    depProbPreC <= 0.38 &&
    !predictAllTakeRisk(ctx)
  ) {
    const s2FeedC = pickBestFeedToAlly(ctx, 6000);
    if (
      s2FeedC &&
      isFace(s2FeedC) &&
      !isRoleCardBase(s2FeedC, contract) &&
      s2FeedC.rank !== 'A' &&
      !(s2FeedC.id === '♥Q' && !mightyOutC) &&
      (s2FeedC.suit !== contract.suit || s2FeedC.rank === '10') &&
      (s2FeedC.rank !== 'K' || (sameTwoPreC.safeToFeedKingOnSameTwo && (!ctx.deputyProbs || depProbPreC < 0.28 || napPlayedInTrickPre || trick.length >= 4)))
    ) {
      return s2FeedC;
    }
  }
  if (!winningCards.length) {
    const napPlayedInTrick = napPlayedInTrickPre;
    const napMayRuff = napMayRuffPre;
    if (trickNo <= 8 && current && current.seat !== contract.nap && !napMayRuff && depProbPreC <= 0.40 && !predictAllTakeRisk(ctx)) {
      const curPow = cardPower(contract, trickNo, current.card, trick, !hasLedC);
      const sIds = new Set<string>([...seenIds, ...hand.map((h: Card) => h.id)]);
      const isSuitMasterCard = (c: Card): boolean => {
        if (c.rank === 'A') return true;
        const ri = RANKS.indexOf(c.rank);
        for (let r = ri + 1; r < RANKS.length; r++) {
          if (!sIds.has(`${c.suit}${RANKS[r]}`)) return false;
        }
        return true;
      };
      const curIsSuitMaster = !isRoleCardBase(current.card, contract) && isSuitMasterCard(current.card);
      if (napPlayedInTrick || curIsSuitMaster || (trick.length >= 2 && curPow >= 3008)) {
        const feedPoolC = legal
          .filter(c => {
            if (!isFace(c) || c.rank === 'A' || isRoleCardBase(c, contract) || c.id === contract.call?.id) return false;
            if (c.id === '♥Q' && !mightyOutC) return false;
            const isT = c.suit === contract.suit;
            const napVoidHere = !isT && !!ctx.voids?.[contract.nap]?.[c.suit];
            if (isSuitMasterCard(c) && (isT || !napVoidHere)) return false;
            if (isT) {
              if (c.rank === '10') return curPow >= 5000 || trick.length >= 4 || napPlayedInTrick || curIsSuitMaster;
              if (c.rank === 'Q') {
                const tCnt = hand.filter((h: Card) => h.suit === c.suit).length;
                return (tCnt < 2 || curPow >= 8000 || trick.length >= 4) && (napPlayedInTrick || trick.length >= 4 || curPow >= 6000);
              }
              return false;
            }
            if (c.rank === 'K') return napPlayedInTrick || trick.length >= 4 || depProbPreC <= 0.28 || napVoidHere;
            return true;
          })
          .sort((a, b) => {
            const aScore = (a.suit !== contract.suit && !!ctx.voids?.[contract.nap]?.[a.suit] ? 30 : 0) + (a.suit !== contract.suit ? 15 : 0) + (12 - RANKS.indexOf(a.rank));
            const bScore = (b.suit !== contract.suit && !!ctx.voids?.[contract.nap]?.[b.suit] ? 30 : 0) + (b.suit !== contract.suit ? 15 : 0) + (12 - RANKS.indexOf(b.rank));
            return bScore - aScore;
          });
        if (feedPoolC.length > 0) return feedPoolC[0];
      }
    }
    return pickWeakestNonCovering({ ...ctx, legal });
  }
  const safeWinning = winningCards.filter(c => !isAceVulnerableToSameTwo(c, ctx.seat, hand, trick, trickNo, ctx.voids, seenIds).vulnerable);
  if (pointsInTrick > 0) {
    const cheapSideFaces = safeWinning.filter(
      c => isFace(c) && !isRoleCardBase(c, contract) && c.suit !== contract.suit && c.rank !== 'A' && !(c.id === '♥Q' && !mightyOutC),
    );
    if (cheapSideFaces.length) return cheapSideFaces.sort((a, b) => RANKS.indexOf(a.rank) - RANKS.indexOf(b.rank))[0];
    const nonRoleScoreWins = safeWinning.filter(
      c => isFace(c) && !isRoleCardBase(c, contract) && !(c.id === '♥Q' && !mightyOutC),
    );
    if (nonRoleScoreWins.length) return low(nonRoleScoreWins);
    const nonRoleLowWins = safeWinning.filter(c => !isRoleCardBase(c, contract));
    if (nonRoleLowWins.length) return low(nonRoleLowWins);
    if (safeWinning.length) return low(safeWinning);
    return pickWeakestNonCovering({ ...ctx, legal });
  }
  // Early Alliance 0-pt trick contest with non-Ace face (10/J/Q, non-role, non-trump): earn points early or force Nap!
  if (trickNo <= 5) {
    const napPlayedInTrick = trick.some((e: TrickEntry) => e.seat === contract.nap);
    const napMayRuff = !napPlayedInTrick && contract.suit !== 'NT' && ledSuit !== contract.suit && !!ctx.voids?.[contract.nap]?.[ledSuit];
    const nonMasterFaces = hand.filter((h: Card) => ['10', 'J', 'Q'].includes(h.rank) && h.id !== '♥Q' && h.suit !== contract.suit && !isRoleJ(h, contract)).length;
    const cheapFaceWins = safeWinning.filter(c => ['10', 'J', 'Q'].includes(c.rank) && c.id !== '♥Q' && c.suit !== contract.suit && !isRoleJ(c, contract));
    const hasActiveContestFace = cheapFaceWins.some(c =>
      napPlayedInTrick ||
      (!napMayRuff && (
        trick.length >= 2 ||
        nonMasterFaces >= 2 ||
        ['10', 'J'].includes(c.rank) ||
        hand.filter((h: Card) => h.suit === c.suit).length >= 2
      )),
    );
    if (cheapFaceWins.length > 0 && hasActiveContestFace) {
      return cheapFaceWins.sort((a, b) => RANKS.indexOf(a.rank) - RANKS.indexOf(b.rank))[0];
    }
  }
  if (trickNo >= 7) {
    const absoluteWins = winningCards
      .filter(c => isAbsoluteWinner(c, contract, trick, playedCards, ctx))
      .sort((a, b) => cardPower(contract, trickNo, a, trick) - cardPower(contract, trickNo, b, trick));
    if (absoluteWins.length) return absoluteWins[0];
  }
  if (legal[0]?.suit !== ledSuit) {
    const nonTrump = legal.filter(c => !isTrump(contract, c));
    if (nonTrump.length) return pickWeakestNonCovering({ ...ctx, legal: nonTrump });
  }
  return pickWeakestNonCovering({ ...ctx, legal });
}

function chooseColorDeputyPlay(ctx: any): Card | null {
  return chooseColorDeputyCard(ctx) || chooseNTDeputyPlay(ctx);
}

export function chooseDeputyCard(ctx: any): Card | null {
  const { contract } = ctx;
  if (!contract) return null;
  if (contract.suit === 'NT') return chooseNTDeputyPlay(ctx);
  return chooseColorDeputyPlay(ctx);
}

// ============================================
// Tactic Execution
// ============================================
function executeTactic(tacticId: string, ctx: any): Card | null {
  if (tacticId === 'W1' || tacticId === 'W12' || tacticId === 'E3-2') {
    const shadow = ctx.legal.find((c: Card) => c.id === '♥Q');
    return shadow || lowX(ctx, ctx.legal);
  }
  if (tacticId === 'W1b' || tacticId === 'E3-1' || tacticId === 'E3-3' || tacticId === 'H10') {
    const nonShadow = ctx.legal.filter((c: Card) => c.id !== '♥Q');
    return lowX(ctx, nonShadow.length ? nonShadow : ctx.legal);
  }
  if (tacticId === 'W2') return ctx.legal.find((c: Card) => c.id === '♠A') || lowX(ctx, ctx.legal);
  if (tacticId === 'W3' || tacticId === 'E4-1') return (ctx.contract?.suit !== 'NT' && ctx.legal.find((c: Card) => c.rank === 'J' && c.suit === ctx.contract.suit)) || lowX(ctx, enforceLeadRule(ctx, ctx.legal));
  if (tacticId === 'W4' || tacticId === 'E4-2') {
    const scj = ctx.contract?.suit !== 'NT' ? sameColorSuitOf(ctx.contract.suit) : null;
    return (scj && ctx.legal.find((c: Card) => c.rank === 'J' && c.suit === scj)) || lowX(ctx, enforceLeadRule(ctx, ctx.legal));
  }
  if (tacticId === 'W5' || tacticId === 'W10' || tacticId === 'P8' || tacticId === 'C4' || tacticId === 'Q1-2' || tacticId === 'Q1-4') {
    if ((ctx.trickNo ?? 0) === 0 && (!ctx.trick || ctx.trick.length === 0)) return lowX(ctx, enforceLeadRule(ctx, ctx.legal));
    const twoAce = findTwoBeforeAceLead(ctx);
    if (twoAce) return twoAce;
    return ctx.legal.find((c: Card) => c.rank === '2') || lowX(ctx, ctx.legal);
  }
  if (tacticId === 'W6') {
    const trumpAce = ctx.legal.find((c: Card) => c.rank === 'A' && c.suit === ctx.contract?.suit);
    if (trumpAce && !isAceVulnerableToSameTwo(trumpAce, ctx.seat ?? 0, ctx.hand || [], ctx.trick || [], ctx.trickNo ?? 0, ctx.voids, buildSeenSetFromCtx(ctx)).vulnerable) {
      return trumpAce;
    }
    return lowX(ctx, enforceLeadRule(ctx, ctx.legal));
  }
  if (tacticId === 'W7' || tacticId === 'C5' || tacticId === 'Q3-1' || tacticId === 'Q3-7' || tacticId === 'E5-2') {
    const twoAce = findTwoBeforeAceLead(ctx);
    if (twoAce) return twoAce;
    const aRisk = shouldAvoidACut(ctx, classifySituation(ctx), ctx.params || {});
    if (aRisk.avoid) return lowX(ctx, enforceLeadRule(ctx, ctx.legal));
    const seenIds = buildSeenSetFromCtx(ctx);
    const safeAces = ctx.legal.filter((c: Card) =>
      c.rank === 'A' && c.id !== '♠A' && c.suit !== ctx.contract?.suit &&
      !isAceVulnerableToSameTwo(c, ctx.seat ?? 0, ctx.hand || [], ctx.trick || [], ctx.trickNo ?? 0, ctx.voids, seenIds).vulnerable,
    );
    if (safeAces[0] && ctx.contract?.suit === 'NT' && ctx.seat === ctx.contract?.nap && (!ctx.trick || ctx.trick.length === 0)) {
      const kCard = ctx.legal.find((c: Card) => c.id === `${safeAces[0].suit}K`);
      const anySeenOutside = RANKS.some(r => {
        const id = `${safeAces[0].suit}${r}`;
        return seenIds.has(id) && !(ctx.hand || []).some((h: Card) => h.id === id);
      });
      if (kCard && !anySeenOutside) return kCard;
    }
    return safeAces[0] || lowX(ctx, enforceLeadRule(ctx, ctx.legal));
  }
  if (tacticId === 'W8' || tacticId === 'W11' || tacticId === 'P2' || tacticId === 'C7' || tacticId === 'E1-6' || tacticId === 'E2-2') {
    return ctx.legal.slice().sort((a: Card, b: Card) => cardPower(ctx.contract, ctx.trickNo, b, ctx.trick) - cardPower(ctx.contract, ctx.trickNo, a, ctx.trick))[0];
  }
  if (tacticId === 'W9' || tacticId === 'C6') {
    const trumps = ctx.legal.filter((c: Card) => c.suit === ctx.contract?.suit && c.rank !== 'J' && c.rank !== 'A');
    return trumps.length ? trumps.sort((a: Card, b: Card) => RANKS.indexOf(b.rank) - RANKS.indexOf(a.rank))[0] : chooseFollowByRole(ctx);
  }
  if (tacticId.startsWith('G') && tacticId !== 'G3') return followWhenTeamWinning(ctx.legal, ctx.contract, ctx.call, ctx.trick, ctx.trickNo, lowX, ctx);
  if (tacticId === 'H6' || tacticId.startsWith('Q1-')) {
    const nonTwos = ctx.legal.filter((c: Card) => c.rank !== '2');
    return lowX(ctx, enforceLeadRule(ctx, nonTwos.length ? nonTwos : ctx.legal));
  }
  if (tacticId === 'SS5') {
    const pool = enforceLeadRule(ctx, ctx.legal);
    const enemyVoidSuits = SUITS.filter(s => [0, 1, 2, 3, 4].some(i => i !== ctx.seat && isKnownEnemySeat(i, ctx.seat, ctx.contract, ctx.hand) && ctx.voids?.[i]?.[s]));
    const safe = pool.filter(c => !enemyVoidSuits.includes(c.suit));
    return lowX(ctx, safe.length ? safe : pool);
  }
  if (tacticId === 'SS6') {
    const pool = enforceLeadRule(ctx, ctx.legal);
    const allyVoidSuits = SUITS.filter(s => [0, 1, 2, 3, 4].some(i => i !== ctx.seat && isKnownTeammate(ctx.seat, i, ctx.contract, ctx.hand) && ctx.voids?.[i]?.[s]));
    for (const s of allyVoidSuits) {
      const low = pool.filter(c => c.suit === s && !isFace(c));
      if (low.length) return low[0];
    }
    return lowX(ctx, pool);
  }
  return ctx.trick.length === 0 ? chooseLeadByRole(ctx) : chooseFollowByRole(ctx);
}

function chooseLeadByRole(ctx: any): Card | null {
  const amDeputySelf = ctx.seat !== ctx.contract.nap && !ctx.contract.solo && ((ctx.contract.revealedCall && ctx.seat === ctx.contract.deputy) || (!!ctx.contract.call && (ctx.hand || []).some((c: Card) => c.id === ctx.contract.call.id)));
  if (ctx.contract.suit === 'NT') {
    if (ctx.seat === ctx.contract.nap) return chooseNTNapoleonLead(ctx);
    if (amDeputySelf) return chooseNTDeputyPlay(ctx);
    return chooseNTAllianceLead(ctx);
  }
  if (ctx.seat === ctx.contract.nap) return chooseColorNapoleonLead(ctx);
  if (amDeputySelf) return chooseColorDeputyPlay(ctx);
  return chooseColorAllianceLead(ctx);
}

function chooseFollowByRole(ctx: any): Card | null {
  const amDeputySelf = ctx.seat !== ctx.contract.nap && !ctx.contract.solo && ((ctx.contract.revealedCall && ctx.seat === ctx.contract.deputy) || (!!ctx.contract.call && (ctx.hand || []).some((c: Card) => c.id === ctx.contract.call.id)));
  if (ctx.contract.suit === 'NT') {
    if (ctx.seat === ctx.contract.nap) return chooseNTNapoleonFollow(ctx);
    if (amDeputySelf) return chooseNTDeputyPlay(ctx);
    return chooseNTAllianceFollow(ctx);
  }
  if (ctx.seat === ctx.contract.nap) return chooseColorNapoleonFollow(ctx);
  if (amDeputySelf) return chooseColorDeputyPlay(ctx);
  return chooseColorAllianceFollow(ctx);
}

// ==========================================
// Main Play Entry Point
// ==========================================
export function chooseCardToPlay(ctx: any): Card | null {
  const { legal: origLegal } = ctx;
  if (!origLegal || !origLegal.length) return null;

  const legal = applyAllStrictPlayGuards(ctx, origLegal);
  const workCtx = legal.length === origLegal.length ? ctx : { ...ctx, legal };

  const guardCard = (c: Card | null): Card | null => {
    if (!c || !legal.some((x: Card) => x.id === c.id)) return null;
    return c;
  };

  const outcome = detectGameOutcome(workCtx);
  if (outcome !== 'ongoing') {
    const fast = guardCard(chooseCardAfterOutcome(workCtx, outcome));
    if (fast) {
      ctx._selectedTacticId = 'GAME_END';
      ctx._situationHash = 'END';
      ctx._prior = 0;
      return fast;
    }
  }

  if (workCtx.params?.enableTrickAnalysis !== false && Array.isArray(workCtx.trick) && workCtx.trick.length > 0 && legal.length >= 2) {
    try {
      const decision = decidePlayFromTrickAnalysis(workCtx);
      if (decision && decision.card) {
        const picked = guardCard(decision.card);
        if (picked) {
          ctx._selectedTacticId = `TRICK_${decision.strategy.toUpperCase()}`;
          ctx._situationHash = 'TRICK_ANALYSIS';
          ctx._prior = decision.ev;
          return picked;
        }
      }
    } catch {}
  }

  if (!workCtx.trick || workCtx.trick.length === 0) {
    const c = workCtx.contract;
    const amDeputySelf = !!c && workCtx.seat !== c.nap && !c.solo && (
      (c.revealedCall && workCtx.seat === c.deputy) ||
      (!!c.call && (workCtx.hand || []).some((h: Card) => h.id === c.call.id))
    );
    if (amDeputySelf) {
      const depLead = guardCard(chooseDeputyCard(workCtx));
      if (depLead) {
        ctx._selectedTacticId = 'DEPUTY_LEAD_SEQ';
        ctx._situationHash = c.suit === 'NT' ? 'DEPUTY_NT_LEAD' : 'DEPUTY_COLOR_LEAD';
        ctx._prior = 2.0;
        return depLead;
      }
    }
    if (c?.suit === 'NT' && workCtx.seat === c.nap) {
      const ntNapLead = guardCard(chooseNTNapoleonLead(workCtx));
      if (ntNapLead) {
        ctx._selectedTacticId = 'NT_NAP_LEAD';
        ctx._situationHash = 'NT_NAP_LEAD';
        ctx._prior = 2.0;
        return ntNapLead;
      }
    }
    if (c && c.suit !== 'NT' && workCtx.seat === c.nap) {
      const colorNapLead = guardCard(chooseColorNapoleonLead(workCtx));
      if (colorNapLead) {
        ctx._selectedTacticId = 'COLOR_NAP_LEAD';
        ctx._situationHash = 'COLOR_NAP_LEAD';
        ctx._prior = 2.0;
        return colorNapLead;
      }
    }
    const twoBeforeAce = findTwoBeforeAceLead(workCtx);
    if (twoBeforeAce) {
      const guardedTwo = guardCard(twoBeforeAce);
      if (guardedTwo) {
        ctx._selectedTacticId = 'TWO_BEFORE_ACE';
        ctx._situationHash = 'SF1_2';
        ctx._prior = 2.0;
        return guardedTwo;
      }
    }
  }

  if ((workCtx.trickNo ?? 0) > 0 && isSameTwoTrap(workCtx) && !isOnNapSide(workCtx) && !isAllyOrLikelySafeSameTwoLead(workCtx)) {
    const safe = guardCard(chooseSafeFollowForSameTwo(workCtx));
    if (safe) {
      ctx._selectedTacticId = 'SAME_TWO_TRAP';
      ctx._situationHash = 'TRAP';
      ctx._prior = 0;
      return safe;
    }
  }

  const rng = getCtxRng(workCtx);
  if (workCtx.params?.enableEndgameSearch !== false && (workCtx.trickNo ?? 0) >= (10 - (workCtx.params?.endgameTrickThreshold ?? 3))) {
    try {
      const endgameResult = enumerateEndgame(workCtx, workCtx.params?.endgameMaxCombinations ?? 100000, rng);
      if (endgameResult && endgameResult.bestCard) {
        const guardedEnd = guardCard(endgameResult.bestCard);
        if (guardedEnd) {
          ctx._selectedTacticId = 'ENDGAME_SEARCH';
          ctx._situationHash = 'ENDGAME';
          ctx._prior = 0;
          return guardedEnd;
        }
      }
    } catch {}
  }

  // Unified Deputy follow delegation (both Color & NT, unrevealed & revealed) so tactical overrides don't drift
  if (workCtx.trick && workCtx.trick.length > 0) {
    const c = workCtx.contract;
    const amDeputySelf = !!c && workCtx.seat !== c.nap && !c.solo && (
      (c.revealedCall && workCtx.seat === c.deputy) ||
      (!!c.call && (workCtx.hand || []).some((h: Card) => h.id === c.call.id))
    );
    if (amDeputySelf) {
      const depFollow = guardCard(chooseDeputyCard(workCtx));
      if (depFollow) {
        ctx._selectedTacticId = 'DEPUTY_FOLLOW_SEQ';
        ctx._situationHash = c.suit === 'NT' ? 'DEPUTY_NT_FOLLOW' : 'DEPUTY_COLOR_FOLLOW';
        ctx._prior = 1.5;
        return depFollow;
      }
    }
  }

  // Consult opening book AFTER all hard tactical mandates & Deputy follow guards!
  const bookCard = guardCard(lookupOpeningBook(workCtx));
  if (bookCard) {
    ctx._selectedTacticId = 'OPENING_BOOK';
    ctx._situationHash = 'OB';
    ctx._prior = 0;
    return bookCard;
  }

  if (workCtx.params?.enableTacticEngine !== false) {
    try {
      const selection = selectTactic(workCtx, workCtx.params, workCtx.experience);
      if (selection) {
        ctx._selectedTacticId = selection.tactic?.id || 'UNIVERSAL';
        ctx._situationHash = selection.situationHash || hashSituation(workCtx);
        ctx._prior = Number.isFinite(selection.prior) ? selection.prior : 0;
        if (selection.tactic && selection.tactic.id !== 'UNIVERSAL') {
          const chosen = guardCard(executeTactic(selection.tactic.id, workCtx));
          if (chosen) return chosen;
        }
      }
    } catch {
      ctx._selectedTacticId = 'ENGINE_ERROR';
      ctx._situationHash = 'ERR';
      ctx._prior = 0;
    }
  }

  if (!ctx._selectedTacticId) {
    ctx._selectedTacticId = 'FALLBACK';
    ctx._situationHash = 'FB';
    ctx._prior = 0;
  }
  const fb = (!workCtx.trick || workCtx.trick.length === 0) ? chooseLeadByRole(workCtx) : chooseFollowByRole(workCtx);
  return guardCard(fb) || enforceLeadRule(workCtx, legal)[0] || legal[0];
}

// ==========================================
// Fast Precomputed Determinization & Tactical Rollout Engine + RAVE+PUCT MCTS
// ==========================================
interface DeterminizePrep {
  mySeat: number;
  myHand: Card[];
  otherSeats: number[];
  handCounts: number[];
  unseens: Card[];
  voids: Array<Record<string, boolean>>;
  suitWeights: Array<Record<string, number>>;
}

function cloneVoidsFast(voids: Array<Record<string, boolean>> | undefined): Array<Record<string, boolean>> {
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

function prepareDeterminization(ctx: any): DeterminizePrep {
  const seen = new Set<string>();
  (ctx.hand || []).forEach((c: Card) => seen.add(c.id));
  (ctx.playedCards || []).forEach((c: Card) => seen.add(c.id));
  visibleDiscardedKitty(ctx).forEach((c: Card) => seen.add(c.id));
  (ctx.trick || []).forEach((t: TrickEntry) => seen.add(t.card.id));

  const unseens: Card[] = [];
  for (const s of SUITS) {
    for (const r of RANKS) {
      const id = `${s}${r}`;
      if (!seen.has(id)) unseens.push({ suit: s, rank: r, id });
    }
  }

  const otherSeats = [0, 1, 2, 3, 4].filter(s => s !== ctx.seat);
  const score = computeBayesianSuitLikelihood(ctx.seat, ctx.bidHistory, ctx.playedCards, ctx.voids, ctx.params);
  const voids = cloneVoidsFast(ctx.voids);
  const suitWeights: Array<Record<string, number>> = [{}, {}, {}, {}, {}];
  for (let s = 0; s < 5; s++) {
    for (const suit of SUITS) {
      if (voids[s]?.[suit]) {
        suitWeights[s][suit] = 0;
      } else {
        const sc = score[s]?.[suit] ?? 0;
        suitWeights[s][suit] = sc === -Infinity ? 0 : Math.exp(Math.max(-4, Math.min(4, sc)));
      }
    }
  }

  const handCounts = otherSeats.map(s => {
    if (ctx.players?.[s] && Number.isInteger(ctx.players[s].handCount)) return ctx.players[s].handCount;
    const playedBySeat = (ctx.playedCards || []).filter((c: any) => c.seat === s).length;
    const inTrick = (ctx.trick || []).some((t: TrickEntry) => t.seat === s) ? 1 : 0;
    return Math.max(0, 10 - playedBySeat - inTrick);
  });

  return {
    mySeat: ctx.seat,
    myHand: (ctx.hand || []).slice(),
    otherSeats,
    handCounts,
    unseens,
    voids,
    suitWeights,
  };
}

function sampleDeterminizedHands(prep: DeterminizePrep, rng: () => number): Card[][] {
  const { mySeat, myHand, otherSeats, handCounts, unseens, voids, suitWeights } = prep;

  // Fast weighted sampling with small attempt cap, followed by guaranteed void-repair fallback
  const MAX_ATTEMPTS = 12;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const pool = unseens.slice();
    const others: Card[][] = [[], [], [], []];
    let success = true;
    for (let i = 0; i < otherSeats.length; i++) {
      const seat = otherSeats[i];
      const need = handCounts[i];
      const sw = suitWeights[seat];
      for (let k = 0; k < need; k++) {
        const len = pool.length;
        if (len === 0) { success = false; break; }
        let totalWeight = 0;
        for (let j = 0; j < len; j++) {
          totalWeight += sw[pool[j].suit] || 0;
        }
        if (totalWeight <= 0) { success = false; break; }
        let r = rng() * totalWeight;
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
        if (idx < 0) { success = false; break; }
        others[i].push(pool[idx]);
        // O(1) swap-remove instead of O(n) splice
        pool[idx] = pool[len - 1];
        pool.pop();
      }
      if (!success) break;
    }
    if (success && pool.length === 0) {
      const hands: Card[][] = [[], [], [], [], []];
      hands[mySeat] = myHand.slice();
      for (let i = 0; i < otherSeats.length; i++) hands[otherSeats[i]] = others[i];
      return hands;
    }
  }

  // Fallback with Fisher-Yates shuffle + void repair swaps
  const hands: Card[][] = [[], [], [], [], []];
  hands[mySeat] = myHand.slice();
  const pool = unseens.slice();
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = pool[i]; pool[i] = pool[j]; pool[j] = tmp;
  }
  for (let i = 0; i < otherSeats.length; i++) {
    const s = otherSeats[i];
    const need = handCounts[i];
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
          break;
        }
      }
    }
  }
  return hands;
}

function determinizeState(ctx: any, rng: () => number): Card[][] {
  return sampleDeterminizedHands(prepareDeterminization(ctx), rng);
}

/**
 * Fast, zero-blunder tactical rollout policy (~10x faster than chooseCardToPlay, zero random garbage plays).
 * Understands team identity (including secret deputy), ♥Q vs ♠A discipline, all-take avoidance,
 * cheapest-winner trump economy, ally face-card feeding, Same-2 leads, and anti-donation defense.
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
  rng: (() => number) | null,
  seenIds?: Set<string>,
  extraCtx?: ExtraPlayContext,
): Card {
  if (legal.length === 1) return legal[0];

  const isNap = seat === contract.nap;
  const isDeputy = !contract.solo && seat === contract.deputy;
  const onNapSide = isNap || isDeputy;
  const trump = contract.suit;
  const isNT = trump === 'NT';
  const sameColor = isNT ? '' : sameColorSuitOf(trump);

  const isRoleCard = (c: Card): boolean => {
    if (c.id === '♠A' || c.id === '♥Q') return true;
    if (!isNT && c.rank === 'J' && (c.suit === trump || c.suit === sameColor)) return true;
    return false;
  };

  const isTeammateSeat = (other: number): boolean => {
    if (other === seat) return true;
    if (onNapSide) {
      if (other === contract.nap) return true;
      if (!contract.solo && (contract.revealedCall || isDeputy) && other === contract.deputy) return true;
      return false;
    }
    if (other === contract.nap) return false;
    if (!contract.solo && contract.revealedCall && other === contract.deputy) return false;
    return !!contract.revealedCall;
  };

  const napPts = (points[contract.nap] || 0) + (contract.solo || contract.deputy < 0 ? 0 : (points[contract.deputy] || 0));
  const allyPts = points.reduce((s, p, i) => s + (i !== contract.nap && (contract.solo || i !== contract.deputy) ? p : 0), 0) + allianceKittyPoints;
  const avoidAllTake = onNapSide && contract.num < 20 && allyPts === 0 && napPts >= contract.num;
  const remFaceSlackRoll = Math.max(0, 20 - contract.num - allyPts);
  const isZeroSlackSweepRoll = onNapSide && (contract.num >= 20 || (contract.num >= 18 && remFaceSlackRoll === 0));
  const disableNTConcedeRoll = onNapSide && contract.num >= 18 && (contract.num >= 20 || remFaceSlackRoll <= 1 || allyPts >= 1 || contract.num === 18);
  const guardPlanRollT = !onNapSide
    ? analyzeAllianceEndgameGuardPlan({ seat, hand, contract, trickNo, voids, seenIds, trick })
    : null;

  // Lightweight NT winner/loser classification for Mighty tempo-control in rollouts
  const hasMightyInHand = isNT && hand.some(c => c.id === '♠A');
  const ntClass = (isNT && seenIds) ? classifyNTWinnersAndLosers(hand, seenIds) : null;
  const ntWinnerIds = ntClass ? new Set(ntClass.cashableWinners.map(c => c.id)) : null;
  const ntWinnerSuits = ntClass ? new Set(ntClass.cashableWinners.map(c => c.suit)) : null;
  const ntPlannedLoserCount = ntClass ? ntClass.plannedLosers.length : 0;

  // ---- LEAD PLAY ----
  if (trick.length === 0) {
    if (
      (!isNT && isNap && trickNo <= 5) ||
      (isNT && !contract.solo && isDeputy && hasMightyInHand)
    ) {
      const guardCtx = extraCtx
        ? { ...extraCtx, seat, hand, legal, trick, trickNo, contract, points, allianceKittyPoints, voids, seenIds }
        : { seat, hand, trick, trickNo, contract, points, allianceKittyPoints, voids, seenIds };
      legal = applyStrictLeadGuards(guardCtx, legal);
      if (legal.length === 1) return legal[0];
    }
    // All-take avoidance: lead a middle spot card so both face cards and low cards stay in hand
    if (avoidAllTake) {
      return chooseAllTakeMiddleCard(legal, contract, trickNo) || legal[0];
    }

    // Score each candidate lead cleanly
    let best = legal[0];
    let second = legal[0];
    let bestScore = -Infinity;
    let secondScore = -Infinity;

    const myTrumpCount = isNT ? 0 : hand.filter(c => c.suit === trump).length;
    for (const c of legal) {
      let sc = 0;
      const rIdx = RANKS.indexOf(c.rank);
      const face = FACE.includes(c.rank);
      const isT = !isNT && c.suit === trump;
      const role = isRoleCard(c);

      if (trickNo === 0 && c.rank === '2') {
        sc -= 40; // Never waste Same-2 on trick 0
      } else if (trickNo > 0 && c.rank === '2' && !isT) {
        // Same-2 lead if nobody void in suit; hold naked '2' without same-suit master early!
        let anyVoid = false;
        for (let s = 0; s < 5; s++) { if (s !== seat && voids[s]?.[c.suit]) { anyVoid = true; break; } }
        const hasSameAce = hand.some(h => h.suit === c.suit && h.rank === 'A' && h.id !== '♠A');
        const hasSameKingTop = !hasSameAce && hand.some(h => h.suit === c.suit && h.rank === 'K') && !!seenIds?.has(`${c.suit}A`);
        const hasSameMasterRoll = hasSameAce || hasSameKingTop;
        if (!anyVoid && (hasSameMasterRoll || isDeputy || trickNo >= 7)) {
          sc += hasSameMasterRoll ? 28 : (isDeputy ? 22 : 12);
        } else if (!hasSameMasterRoll && trickNo <= 6) {
          sc -= 14;
        }
      }

      if (isNT && ntClass && ntWinnerIds && ntWinnerSuits) {
        const isCashWinner = ntWinnerIds.has(c.id);
        if (isDeputy && extraCtx?.depSuitScores && c.id !== '♠A') {
          const nScRoll = extraCtx.depSuitScores[c.suit] ?? 0;
          if (nScRoll >= 70) sc += 42;
          else if (nScRoll > 0) sc += Math.min(36, 12 + nScRoll * 0.35);
          else if (nScRoll < 0) sc += Math.max(-50, nScRoll * 0.5);
        }
        if (hasMightyInHand) {
          if (c.id === '♠A') {
            sc -= 90; // Never waste ♠A on lead in NT while other cards exist
          } else if (ntPlannedLoserCount > 0 && !disableNTConcedeRoll) {
            // CONCEDE_LOSERS (<= 17): duck low non-face planned losers from non-winner suits first
            if (!isCashWinner && !face && !role) {
              sc += 28 - rIdx * 0.4 + (ntWinnerSuits.has(c.suit) ? 0 : 8);
            } else if (isCashWinner) {
              sc -= 10; // hold cashable winners for post-reclaim runout
            } else if (face && !role) {
              sc -= 12;
            }
          } else {
            // RECLAIM_AND_RUNOUT / 18-20 sweep: cash winners first, or establish KQ/QJ/KJ, keep ♠A last!
            if (isCashWinner) sc += 36 + rIdx * 0.5;
            else if (disableNTConcedeRoll && face && !role && rIdx >= 9) sc += 16 + rIdx * 0.4;
          }
        } else {
          // Post-reclaim (no ♠A): cash guaranteed top winners cleanly (including promoted K/Q/J/10!)
          if (isCashWinner) {
            sc += (ntPlannedLoserCount === 0 || disableNTConcedeRoll ? 36 : 22) + rIdx * 0.5;
          } else if (disableNTConcedeRoll && face && !role && rIdx >= 9) {
            sc += 14 + rIdx * 0.4;
          } else if (!face && !role && c.rank !== '2') {
            sc += 8 - rIdx * 0.3;
          } else if (face && !role) {
            sc -= 9;
          }
        }
      } else if (onNapSide) {
        let unseenTrumps = 0;
        if (!isNT) {
          for (let r = 0; r < RANKS.length; r++) {
            const id = `${trump}${RANKS[r]}`;
            if (!seenIds?.has(id) && !hand.some(h => h.id === id)) unseenTrumps++;
          }
        }
        const napHunt = seat === contract.nap && !isNT && unseenTrumps >= 2 && trickNo <= 4 && myTrumpCount >= 4;
        if (isDeputy && !isNT) {
          const napTrumpVoid = !!voids[contract.nap]?.[trump];
          if (!napTrumpVoid && !isT && voids[contract.nap]?.[c.suit] && !role) {
            sc += face ? 46 : 40;
          } else if (!napTrumpVoid && unseenTrumps >= 1 && isT && c.rank !== '2' && c.id !== '♠A' && !(c.rank === 'A' && trickNo >= 1)) {
            sc += !face && !role ? (46 - rIdx * 0.3) : (36 - rIdx * 0.2);
          } else if (c.rank === 'A' && !isT && c.id !== '♠A') {
            sc += unseenTrumps === 0 ? 36 : (myTrumpCount === 0 ? 22 : 10);
          } else if (!isT && !role && !voids[contract.nap]?.[c.suit]) {
            if (c.suit !== sameColor) sc -= (myTrumpCount > 0 ? 26 : 12);
            else sc += !face ? (6 - rIdx * 0.3) : -10;
          }
          if (face && c.rank !== 'A' && !role && !isT && !voids[contract.nap]?.[c.suit]) sc -= 10;
        } else {
          if (!isNT && trump === '♠' && trickNo === 0 && seat === contract.nap && c.id === '♠A') {
            sc += 78;
          } else if (napHunt && (isT || role)) {
            if (isTrumpJ(c, contract)) sc += 48;
            else if (isSameColorJ(c, contract)) sc += 40;
            else if (isT && c.rank === 'A' && trickNo === 0) sc += 52;
            else if (isT && c.rank !== '2' && !(c.rank === 'A' && trickNo >= 1)) sc += 36 + rIdx * 0.4;
          } else if (isT && myTrumpCount >= 4 && trickNo <= 4 && !role && c.rank !== '2') {
            sc += 20 + rIdx * 0.4;
          }
          if (c.rank === 'A' && !isT && c.id !== '♠A') {
            let anyVoid = false;
            for (let s = 0; s < 5; s++) { if (s !== seat && voids[s]?.[c.suit]) { anyVoid = true; break; } }
            sc += unseenTrumps === 0 ? 36 : (napHunt ? 10 : ((trickNo === 0 || !anyVoid) ? 18 : 6));
          }
          if (trickNo >= 6 && role && !isNT) sc += 14;
          if (trickNo <= 3 && isTrumpJ(c, contract)) sc += 12;
          if (!face && !role && !isT) sc += 6 - rIdx * 0.3;
          if (face && c.rank !== 'A' && !role) sc -= 8; // Avoid blindly leading unsupported K/Q/10
        }
      } else {
        // Color Alliance lead: attack Napoleon's void or weak opposite-color side suit; NEVER lead trumps!
        const allyNeedLead = Math.max(0, (21 - contract.num) - allyPts);
        const allyCloseoutLead = allyNeedLead >= 1 && allyNeedLead <= 2 && trickNo >= 2;
        if (!isT && voids[contract.nap]?.[c.suit]) {
          sc += !face ? 38 : -30;
        }
        if (!isNT && !isT && !face && !role && c.rank !== '2' && c.suit !== sameColor) sc += 18;
        if (c.rank === 'A' && !isT && c.id !== '♠A' && (trickNo === 0 || !voids[contract.nap]?.[c.suit])) {
          sc += allyCloseoutLead ? (allyNeedLead === 1 ? 42 : 28) : 14;
        }
        if (!isT && !face && !role && c.rank !== '2') sc += 8 - rIdx * 0.3;
        if (isT || (!isNT && isSameColorJ(c, contract))) {
          sc -= (!voids[contract.nap]?.[trump]) ? 58 : 12;
        }
        if (face && c.rank !== 'A' && !role) sc -= 10;
        if (guardPlanRollT && !isT && !role && !voids[contract.nap]?.[c.suit]) {
          sc -= guardPlanRollT.getShedPenalty(c, { isLead: true }) * 0.25;
        }
      }

      if (sc > bestScore) {
        second = best; secondScore = bestScore;
        best = c; bestScore = sc;
      } else if (sc > secondScore) {
        second = c; secondScore = sc;
      }
    }
    if (rng && second !== best && bestScore - secondScore <= 4 && rng() < 0.08) return second;
    return best;
  }

  // ---- FOLLOW PLAY ----
  const hasMighty = trick.some(e => e.card.id === '♠A');
  const hasShadow = trick.some(e => e.card.id === '♥Q');

  // Filter out suicide ♠A onto ♥Q (except Deputy rescuing Napoleon's losing ♥Q) and killing teammate ♠A with ♥Q
  let pool = legal;
  const mightySaveRoll = (hasShadow && isDeputy && !avoidAllTake && pool.some(c => c.id === '♠A'))
    ? evaluateDeputyMightyOnNapShadow({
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
        playedCards: extraCtx?.playedCards,
        discardedKitty: extraCtx?.discardedKitty,
      })
    : null;
  if (mightySaveRoll?.shouldActivateNow) {
    const mCard = pool.find(c => c.id === '♠A');
    if (mCard) return mCard;
  }
  if (hasShadow && pool.length > 1 && !mightySaveRoll?.allowCandidate) {
    const safe = pool.filter(c => c.id !== '♠A');
    if (safe.length) pool = safe;
  }
  if (hasMighty) {
    const mEntry = trick.find(e => e.card.id === '♠A')!;
    const yoro = pool.find(c => c.id === '♥Q');
    if (yoro) {
      if (!isTeammateSeat(mEntry.seat) && !avoidAllTake) return yoro;
      if (isTeammateSeat(mEntry.seat) && pool.length > 1) {
        pool = pool.filter(c => c.id !== '♥Q');
      }
    }
  }
  const ledSuitGuard = trick[0]?.card?.suit;
  const trickHasLedTwoGuard = trickNo >= 1 && !!ledSuitGuard && trick.some(t => t.card.suit === ledSuitGuard && t.card.rank === '2');
  if (
    trickHasLedTwoGuard ||
    (!contract.solo && !contract.revealedCall && trickNo <= 7 && !isNap) ||
    (isNT && !contract.solo && isDeputy && hasMightyInHand)
  ) {
    const guardCtx = extraCtx
      ? { ...extraCtx, seat, hand, legal: pool, trick, trickNo, contract, points, allianceKittyPoints, voids, seenIds }
      : { seat, hand, trick, trickNo, contract, points, allianceKittyPoints, voids, seenIds };
    pool = applyStrictFollowGuards(guardCtx, pool);
    if (pool.length === 1) return pool[0];
  }

  const hasLedRollT = pool.some(c => c.suit === trick[0].card.suit);
  const curW = winningEntry(contract, trickNo, trick, !hasLedRollT)!;
  const curWinPow = cardPower(contract, trickNo, curW.card, trick, !hasLedRollT);
  const allyWinning = isTeammateSeat(curW.seat);
  let trickPts = 0;
  for (let i = 0; i < trick.length; i++) if (FACE.includes(trick[i].card.rank)) trickPts++;
  const isLast = trick.length === 4;

  // Partition winning vs non-winning candidates
  let cheapestWin: Card | null = null;
  let cheapestWinCost = Infinity;
  let bestNonWinSafe: Card | null = null;
  let bestNonWinSafeScore = Infinity;
  let bestFeedFace: Card | null = null;
  let bestFeedRank = -1;
  const nonWinningPoolRoll: Card[] = [];

  for (let i = 0; i < pool.length; i++) {
    const c = pool[i];
    const testTrick = [...trick, { seat, card: c }];
    const pow = cardPower(contract, trickNo, c, testTrick, false);
    const beats = (hasShadow && c.id === '♠A')
      ? (!!mightySaveRoll?.allowCandidate && !allyWinning)
      : (pow > curWinPow);
    const role = isRoleCard(c);
    const face = FACE.includes(c.rank);
    const rIdx = RANKS.indexOf(c.rank);

    if (beats) {
      let cost = 40 + rIdx * 3 - (face ? 7 : 0);
      if (c.id === '♠A') cost = (hasShadow ? !!mightySaveRoll?.allowCandidate : ((seenIds?.has('♥Q') ?? false) || hand.some(h => h.id === '♥Q') || isLast)) ? 860 : 1000;
      else if (c.id === '♥Q') cost = 920;
      else if (!isNT && c.rank === 'J' && c.suit === trump) cost = 830;
      else if (!isNT && c.rank === 'J' && c.suit === sameColor) cost = 800;
      else if (c.rank === '2') cost = 360;
      else if (!isNT && c.suit === trump) cost = 200 + rIdx * 5 - (face ? 5 : 0);
      if (trickNo >= 1 && !isLast && c.rank === 'A' && c.id !== '♠A') {
        const aceVulnRoll = isAceVulnerableToSameTwo(c, seat, hand, trick, trickNo, voids, seenIds);
        if (aceVulnRoll.vulnerable) cost += aceVulnRoll.firstRound ? 600 : 300;
      }
      if (cost < cheapestWinCost) { cheapestWinCost = cost; cheapestWin = c; }
    } else {
      nonWinningPoolRoll.push(c);
      // Safe non-winning discard score (lower is better to throw)
      let dumpScore = (role ? 800 : 0) + (face ? 250 : 0) + (c.rank === 'A' ? 360 : 0) + (!isNT && c.suit === trump && c.rank === 'A' ? 120 : 0) + (c.rank === '2' ? 120 : 0) + (!isNT && c.suit === trump ? 60 : 0) + rIdx;
      if (isNT && ntWinnerIds && ntWinnerIds.has(c.id)) dumpScore += 180; // never throw a cashable winner if a loser exists
      if (isNT && ntWinnerSuits && ntWinnerSuits.has(c.suit)) dumpScore += 20;
      if (guardPlanRollT) dumpScore += guardPlanRollT.getShedPenalty(c, { trickLedSuit: trick[0].card.suit, isOffSuitDiscard: !hasLedRollT });
      if (dumpScore < bestNonWinSafeScore) { bestNonWinSafeScore = dumpScore; bestNonWinSafe = c; }

      // Ally feed face candidate: smear dead non-master losers (10/J/Q, or non-master side K),
      // while protecting live Aces, connected/promoted future masters, and trump winners!
      if (face && !role && !(c.id === '♥Q' && (!seenIds?.has('♠A') && !hand.some(h => h.id === '♠A')))) {
        const isLiveAce = c.rank === 'A' && trickNo <= 7;
        const isT = !isNT && c.suit === trump;
        const napVoidSuit = !onNapSide && !isT && !!voids[contract.nap]?.[c.suit];
        let isMasterRoll = rIdx === 12;
        if (!isMasterRoll) {
          isMasterRoll = true;
          for (let rr = rIdx + 1; rr < RANKS.length; rr++) {
            const hiId = `${c.suit}${RANKS[rr]}`;
            if (!seenIds?.has(hiId) && !hand.some(h => h.id === hiId)) { isMasterRoll = false; break; }
          }
        }
        const promotedMaster = isMasterRoll && !napVoidSuit && trickNo <= 7 && hand.length >= 2;
        const trumpQGuardedRoll = !onNapSide && c.rank === 'Q' && hand.filter(h => h.suit === c.suit).length >= 2 && curWinPow < 7000;
        const protectedTrump = isT && hand.length >= 2 && !isLast && (c.rank === 'K' || isMasterRoll || trumpQGuardedRoll);
        if (!isLiveAce && !promotedMaster && !protectedTrump) {
          const feedScore = (napVoidSuit ? 14 : 0) + (!isT ? 8 : 0) + (12 - rIdx) * 0.5;
          if (feedScore > bestFeedRank) { bestFeedRank = feedScore; bestFeedFace = c; }
        }
      }
    }
  }

  // Deputy 1st-round called-suit reveal in rollouts (respecting napStrongLeadHold & 4th/5th-seat 0-pt skip)
  if (onNapSide && !isNap && !contract.solo && !contract.revealedCall && contract.call && !avoidAllTake) {
    const callCardR = pool.find(c => c.id === contract.call!.id);
    if (
      callCardR &&
      trick[0]?.card?.suit === callCardR.suit &&
      !shouldSuppressDeputyRevealForStrictGuards({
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
      }, pool, callCardR)
    ) {
      const napStrongHoldR = isNapStrongLeadHold({
        seat,
        hand,
        trick,
        trickNo,
        contract,
        allyWinning,
        curWinSeat: curW.seat,
        voids,
        playedCards: extraCtx?.playedCards,
        discardedKitty: extraCtx?.discardedKitty,
        seenIds,
      });
      if (!napStrongHoldR) {
        let priorSeenR = false;
        if (trickNo > 0) {
          if (extraCtx?.priorLedSuits instanceof Set) {
            priorSeenR = extraCtx.priorLedSuits.has(callCardR.suit);
          } else if (Array.isArray(extraCtx?.priorLedSuits)) {
            priorSeenR = extraCtx.priorLedSuits.includes(callCardR.suit);
          } else if (extraCtx?.roundTricks || extraCtx?.playedCards) {
            priorSeenR = hasSuitBeenLedPrior(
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
              callCardR.suit,
            );
          } else if (seenIds && seenIds.size > 0) {
            const trickSetR = new Set(trick.map(t => t.card.id));
            for (const id of seenIds) {
              if (id[0] === callCardR.suit && !trickSetR.has(id)) { priorSeenR = true; break; }
            }
          }
        }
        const isFirstRoundCallR = trickNo === 0 || !priorSeenR;
        const isRoleOrFaceCallR = isRoleCard(callCardR) || FACE.includes(callCardR.rank);
        const hasNonFaceSpotR = pool.some(c => c.id !== callCardR.id && !FACE.includes(c.rank) && !isRoleCard(c));
        if (!(trick.length >= 3 && trickPts === 0 && hasNonFaceSpotR) && isFirstRoundCallR && (contract.num >= 17 || (trick.length <= 2 && isRoleOrFaceCallR))) {
          const powR = cardPower(contract, trickNo, callCardR, [...trick, { seat, card: callCardR }], trick.length < 4);
          const canBeatR = powR > curWinPow;
          if (!(!canBeatR && !allyWinning && FACE.includes(callCardR.rank) && pool.some(c => c.id !== callCardR.id && !FACE.includes(c.rank)))) {
            return callCardR;
          }
        }
      }
    }
  }

  // Case 1: All-take avoidance -> duck with a middle card whenever possible to preserve faces & low cards
  if (avoidAllTake && (trickPts > 0 || !allyWinning) && (nonWinningPoolRoll.length > 0 || bestNonWinSafe)) {
    return chooseAllTakeMiddleCard(nonWinningPoolRoll, contract, trickNo) || bestNonWinSafe!;
  }

  // Case 2: Teammate currently winning
  if (allyWinning) {
    if (onNapSide && !avoidAllTake && trickNo >= 6 && hand.length <= 4 && !hasShadow && !(seenIds?.has('♥Q') ?? false) && pool.some(c => c.id === '♠A')) {
      const mightyEscapeRoll = evaluateDeputyMightyEscapeOnAllyWin({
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
      if (mightyEscapeRoll.shouldOvertakeNow) {
        const mCard = pool.find(c => c.id === '♠A');
        if (mCard) return mCard;
      }
    }
    let allEnemiesPlayedRollout = false;
    let napBehindRollout = false;
    let depBehindRollout = false;
    if (!onNapSide) {
      for (let k = trick.length + 1; k < 5; k++) {
        const behindSeat = (trick[0].seat + k) % 5;
        if (behindSeat === contract.nap) napBehindRollout = true;
        else if (!contract.solo && behindSeat === contract.deputy) depBehindRollout = true;
      }
      allEnemiesPlayedRollout = (contract.solo || !!contract.revealedCall) && !napBehindRollout && !depBehindRollout;
    }
    const ledSuitRoll = trick[0].card.suit;
    const napMayRuffRoll = !onNapSide && napBehindRollout && !isNT && ledSuitRoll !== trump && !!voids[contract.nap]?.[ledSuitRoll];
    const curWRIdx = RANKS.indexOf(curW.card.rank);
    let curWMasterRoll = !isRoleCard(curW.card) && curWRIdx === 12;
    if (!curWMasterRoll && !isRoleCard(curW.card)) {
      curWMasterRoll = true;
      for (let rr = curWRIdx + 1; rr < RANKS.length; rr++) {
        const hiId = `${curW.card.suit}${RANKS[rr]}`;
        if (!seenIds?.has(hiId) && !hand.some(h => h.id === hiId)) { curWMasterRoll = false; break; }
      }
    }
    const sameTwoFeedRoll = evaluateSameTwoAllyFeed({
      contract,
      trick,
      trickNo,
      curWinCard: curW.card,
      hand,
      legal: pool,
      voids,
      seenIds,
      onNapSide,
      allEnemiesPlayed: allEnemiesPlayedRollout,
    });
    const isProvSameTwoRollT = sameTwoFeedRoll.isLiveSameTwoWin && !isLast;
    const sameTwoFeedRollOK = !isProvSameTwoRollT || (
      bestFeedFace?.rank === 'K'
        ? sameTwoFeedRoll.safeToFeedKingOnSameTwo
        : sameTwoFeedRoll.safeToFeedOnSameTwo
    );
    const depFeedToNapRoll =
      isDeputy &&
      curW.seat === contract.nap &&
      (
        curWinPow >= 5000 ||
        curWMasterRoll ||
        (trick.length >= 2 && curWinPow >= 3010) ||
        (trick.length === 1 && curWinPow >= 3012 && !hasLedRollT) ||
        (trick.length >= 3 && curWinPow >= 3008)
      );
    const safeToFeed =
      isLast ||
      (sameTwoFeedRollOK && (
        sameTwoFeedRoll.safeToFeedOnSameTwo ||
        allEnemiesPlayedRollout ||
        curWinPow >= 7000 ||
        depFeedToNapRoll ||
        (curWinPow >= 5000 && (trick.length >= 3 || (!onNapSide && !napMayRuffRoll))) ||
        (!onNapSide && !napMayRuffRoll && (
          curWMasterRoll ||
          (!napBehindRollout && (!depBehindRollout || curWinPow >= 3006 || trick.length >= 2)) ||
          (trick.length >= 2 && (curWinPow >= 3008 || (!depBehindRollout && curWinPow >= 3007))) ||
          (trick.length === 1 && curWinPow >= 3011 && !depBehindRollout)
        ))
      ));
    const allyNeedFollow = Math.max(0, (21 - contract.num) - allyPts);
    if (!onNapSide && safeToFeed && allyNeedFollow > 0 && trickPts < allyNeedFollow && trickPts + 1 >= allyNeedFollow) {
      const clinchFace = bestFeedFace || pool.find(c => FACE.includes(c.rank) && !isRoleCard(c));
      if (clinchFace) return clinchFace;
    }
    if (safeToFeed && bestFeedFace && !avoidAllTake) return bestFeedFace;
    if (bestNonWinSafe) return bestNonWinSafe;
    return cheapestWin || pool[0];
  }

  // Case 3: Enemy winning
  if (cheapestWin) {
    // NT Mighty discipline in rollouts:
    // - Once planned losers are 0, fire ♠A immediately (when ♥Q is safe & no all-take risk) to reclaim & sweep!
    // - While planned losers remain, hold ♠A on cheap <= 2pt tricks (unless contract-critical/huge bomb) and duck a loser!
    if (isNT && hasMightyInHand && cheapestWin.id === '♠A' && ntClass) {
      const hqSafe = !hasShadow && (isLast || (seenIds?.has('♥Q') ?? false) || hand.some(c => c.id === '♥Q'));
      const runoutAllTakeRisk = onNapSide && contract.num < 20 && allyPts === 0;
      if (hqSafe && !avoidAllTake && !runoutAllTakeRisk && (ntPlannedLoserCount === 0 || (disableNTConcedeRoll && (isZeroSlackSweepRoll || trickPts >= 1)))) {
        return cheapestWin;
      }
      if (!disableNTConcedeRoll && ntPlannedLoserCount > 0 && bestNonWinSafe && !FACE.includes(bestNonWinSafe.rank) && !isRoleCard(bestNonWinSafe)) {
        const contractCritical = onNapSide
          ? (allyPts + trickPts > 20 - contract.num)
          : (napPts + trickPts >= contract.num && !(contract.num < 20 && napPts + trickPts >= 20));
        const hugePointTrick = trickPts >= 4 || (hand.length <= 2 && trickPts >= 2);
        if (!contractCritical && !hugePointTrick && (trickPts <= 2 || (trickPts === 3 && !hqSafe))) {
          return bestNonWinSafe;
        }
      }
    }

    // Near-critical & strict critical defeat stop ("わずかに負けうるパターン" included!)
    const nonWinIsFace = !bestNonWinSafe || FACE.includes(bestNonWinSafe.rank) || isRoleCard(bestNonWinSafe);
    const nearCritRoll = computeNearCriticalTrailingFaces({
      contract,
      seat,
      points,
      allianceKittyPoints,
      trickPts,
      seatsBehindCount: 4 - trick.length,
      nonWinMustDonateFace: nonWinIsFace,
      trickNo,
    });
    if (onNapSide && !avoidAllTake && nearCritRoll.mustWinCritical) {
      let enemiesBehindRoll = false;
      if (!isLast) {
        for (let k = trick.length + 1; k < 5; k++) {
          if (!isTeammateSeat((trick[0].seat + k) % 5)) { enemiesBehindRoll = true; break; }
        }
      }
      if (enemiesBehindRoll) {
        const ctxRollAbs = {
          seat,
          hand,
          trick,
          trickNo,
          contract,
          voids,
          seenIds,
          playedCards: extraCtx?.playedCards || [],
        };
        let bestAbsRoll: Card | null = null;
        let bestAbsPowRoll = Infinity;
        for (let i = 0; i < pool.length; i++) {
          const c = pool[i];
          const p = cardPower(contract, trickNo, c, [...trick, { seat, card: c }], true);
          const beats = (hasShadow && c.id === '♠A')
            ? (!!mightySaveRoll?.allowCandidate && !allyWinning)
            : (p > curWinPow);
          if (!beats) continue;
          if (!isAbsoluteWinner(c, contract, trick, extraCtx?.playedCards || [], ctxRollAbs)) continue;
          if (p < bestAbsPowRoll) { bestAbsPowRoll = p; bestAbsRoll = c; }
        }
        if (bestAbsRoll) return bestAbsRoll;

        const cheapestPowRoll = cardPower(contract, trickNo, cheapestWin, [...trick, { seat, card: cheapestWin }], true);
        if (cheapestPowRoll < 7000) {
          const fallbackSolidRoll = pool
            .filter(c => {
              const p = cardPower(contract, trickNo, c, [...trick, { seat, card: c }], true);
              if (hasShadow && c.id === '♠A') return !!mightySaveRoll?.allowCandidate && !allyWinning;
              if (p <= curWinPow) return false;
              return (!isNT && c.rank === 'J' && c.suit === sameColor) ||
                (c.id === '♠A' && (cheapestPowRoll < 5000 || !!mightySaveRoll?.allowCandidate));
            })
            .sort((a, b) => cardPower(contract, trickNo, a, [...trick, { seat, card: a }], true) - cardPower(contract, trickNo, b, [...trick, { seat, card: b }], true))[0];
          if (fallbackSolidRoll) return fallbackSolidRoll;
        }
      }
      return cheapestWin;
    }

    // Always win on 2+ pts, or 1+ pt with cheap winner, or if forced to donate a face card, or 5th-seat free point / zero-slack sweep lead hold
    if (trickPts >= 2) return cheapestWin;
    if (trickPts >= 1 && (cheapestWinCost < 750 || trickNo >= 6 || nonWinIsFace)) return cheapestWin;
    if (isLast && trickPts === 0 && isZeroSlackSweepRoll && cheapestWinCost < 400 && !avoidAllTake) return cheapestWin;
    if (isLast && trickPts === 0 && FACE.includes(cheapestWin.rank) && !isRoleCard(cheapestWin) && !avoidAllTake) return cheapestWin;
    if (nonWinIsFace && cheapestWinCost < 750) return cheapestWin;
  }

  return bestNonWinSafe || cheapestWin || pool[0];
}

function simulateWithPolicy(
  state: any,
  mySeat: number,
  contract: Contract,
  _params: StrategyParams,
  rng: () => number,
): { score: number; myPlayedIds: Set<string> } {
  let active: number = state.active;
  let trick: TrickEntry[] = state.trick.slice();
  let trickNo: number = state.trickNo;
  const hands: Card[][] = state.hands.map((h: Card[]) => h.slice());
  const points: number[] = state.points.slice();
  const voids: Array<Record<string, boolean>> = cloneVoidsFast(state.voids);
  const allianceKittyPoints: number = state.allianceKittyPoints || 0;
  const myPlayedIds = new Set<string>();

  // Track cards already played/discarded (including current trick) for accurate NT cashable-winner counting
  const seenIds = new Set<string>(state.seenIds ? state.seenIds : []);
  if (seenIds.size === 0 && contract.suit === 'NT') {
    const liveIds = new Set<string>();
    for (let s = 0; s < 5; s++) {
      for (const c of hands[s] || []) liveIds.add(c.id);
    }
    for (const s of SUITS) {
      for (const r of RANKS) {
        const id = `${s}${r}`;
        if (!liveIds.has(id)) seenIds.add(id);
      }
    }
  }
  for (const t of trick) {
    if (t.card) seenIds.add(t.card.id);
  }

  const simContract: Contract = { ...contract };
  if (!simContract.solo && simContract.call && !simContract.revealedCall) {
    let virtualDeputy = -1;
    // Also check if called card was already played in the root move (in trick)
    const callInTrick = trick.find(t => t.card.id === simContract.call!.id);
    if (callInTrick) {
      virtualDeputy = callInTrick.seat;
      simContract.revealedCall = true;
    } else {
      for (let s = 0; s < 5; s++) {
        if (hands[s] && hands[s].some(c => c.id === simContract.call!.id)) {
          virtualDeputy = s;
          break;
        }
      }
    }
    if (virtualDeputy >= 0) {
      simContract.deputy = virtualDeputy;
      if (virtualDeputy === simContract.nap) simContract.solo = true;
    }
  }

  const simPriorLed = getPriorLedSuitsSet({
    trickNo,
    trick,
    playedCards: state.playedCards,
    discardedKitty: state.discardedKitty,
    roundTricks: state.roundTricks,
    priorLedSuits: state.priorLedSuits,
  });

  let loopSafety = 0;
  while (trickNo < 10) {
    loopSafety++;
    if (loopSafety > 80) break;

    // Defensively resolve a completed 5-card trick (fixes 5th-seat root entry bug!)
    if (trick.length === 5) {
      if (trick[0]?.card?.suit) simPriorLed.add(trick[0].card.suit);
      const wEntry = winningEntry(simContract, trickNo, trick)!;
      const w = wEntry.seat;
      let taken = 0;
      for (let i = 0; i < 5; i++) if (FACE.includes(trick[i].card.rank)) taken++;
      points[w] += taken;
      active = w;
      trick = [];
      trickNo++;
      const napPoints = points[simContract.nap] + (simContract.solo || simContract.deputy < 0 ? 0 : (points[simContract.deputy] || 0));
      const allyPoints = points.reduce((sum, p, i) => sum + (i !== simContract.nap && (simContract.solo || i !== simContract.deputy) ? p : 0), 0) + allianceKittyPoints;
      const remaining = 10 - trickNo;
      if (simContract.num < 20 && napPoints >= 20) break;
      if (napPoints >= simContract.num && (simContract.num === 20 || allyPoints >= 1)) break;
      if (allyPoints > 20 - simContract.num) break;
      if (napPoints + remaining * 5 < simContract.num) break;
      continue;
    }

    const hand = hands[active];
    if (!hand || !hand.length) break;
    const legal = legalCardsFor(hand, trick, trickNo);
    if (!legal.length) break;

    const chosen = fastRolloutChooseCard(
      active,
      hand,
      legal,
      trick,
      trickNo,
      simContract,
      points,
      allianceKittyPoints,
      voids,
      rng,
      seenIds,
      { priorLedSuits: simPriorLed },
    );

    if (active === mySeat) myPlayedIds.add(chosen.id);
    seenIds.add(chosen.id);
    hands[active] = hand.filter(c => c.id !== chosen.id);
    if (trick.length > 0) {
      const ledSuit = trick[0].card.suit;
      if (chosen.suit !== ledSuit) voids[active][ledSuit] = true;
    }
    if (!simContract.revealedCall && simContract.call && chosen.id === simContract.call.id) {
      simContract.revealedCall = true;
    }
    trick.push({ seat: active, card: chosen });
    if (trick.length < 5) {
      active = (active + 1) % 5;
    }
  }

  const nap = simContract.nap;
  const deputy = simContract.deputy;
  const isSolo = simContract.solo;
  const num = simContract.num;
  const napPoints = (points[nap] || 0) + (isSolo || deputy < 0 ? 0 : (points[deputy] || 0));
  const allyPoints = points.reduce((sum, p, i) => sum + (i !== nap && (isSolo || i !== deputy) ? p : 0), 0) + allianceKittyPoints;
  const allTakeBust = num < 20 && napPoints >= 20;
  const made = !allTakeBust && napPoints >= num;
  const myTeamIsNap = mySeat === nap || (!isSolo && mySeat === deputy);

  let score = 0;
  if (myTeamIsNap) {
    if (made) {
      score = 1.0;
      const overkill = napPoints - num;
      if (num < 20 && overkill > 0 && allyPoints === 0) {
        score -= overkill * 0.04;
      } else if (num < 20 && napPoints === num) {
        score += 0.06;
      }
    } else if (allTakeBust) {
      // All-take 20pt bust is a LOSS (0.0) — NEVER score higher than winning!
      score = 0.0;
    } else {
      const gap = Math.max(1, num - napPoints);
      score = Math.max(0.02, 0.42 - gap * 0.06) + Math.min(0.08, napPoints * 0.005);
    }
  } else {
    if (!made) {
      const margin = allTakeBust ? 4 : Math.max(0, num - napPoints);
      score = 1.0 + Math.min(0.15, margin * 0.025) + Math.min(0.08, (points[mySeat] || 0) * 0.015);
    } else {
      score = Math.max(0.02, 0.40 - Math.max(0, napPoints - num) * 0.04);
    }
  }
  return { score: Math.max(0, Math.min(1.25, score)), myPlayedIds };
}

function computeRootPriors(ctx: any, legal: Card[]): Record<string, number> {
  const scores: Record<string, number> = {};
  let taRecId: string | null = null;
  let heurId: string | null = null;
  try {
    const ta = decidePlayFromTrickAnalysis(ctx);
    if (ta?.card) taRecId = ta.card.id;
  } catch {}
  try {
    const h = chooseCardToPlay({
      ...ctx,
      legal,
      params: { ...(ctx.params || defaultStrategy()), enableEndgameSearch: false, enableTrickAnalysis: false },
    });
    if (h) heurId = h.id;
  } catch {}

  const comboBoostIds = new Set<string>();
  try {
    const comb = analyzeCombinations(ctx);
    for (const s of comb.combinations || []) {
      if (s.group === 'ST' && (!ctx.trick || ctx.trick.length === 0)) {
        for (const c of s.cards || []) comboBoostIds.add(c.id);
      }
    }
  } catch {}

  const trick: TrickEntry[] = ctx.trick || [];
  const trickNo = ctx.trickNo ?? 0;
  const hasShadow = trick.some(e => e.card.id === '♥Q');
  const hasMighty = trick.some(e => e.card.id === '♠A');
  const twoAceCard = (!trick.length) ? findTwoBeforeAceLead(ctx) : null;
  const hasNonTwoLead = trick.length === 0 && legal.some(c => c.rank !== '2');
  const ntPlan = analyzeNTMightyPlan({ ...ctx, legal });
  const ntWinnerIds = new Set(ntPlan.cashableWinners.map(c => c.id));
  const seenIds = buildSeenSetFromCtx(ctx);

  const contract: Contract | undefined = ctx.contract;
  const isColor = !!contract && contract.suit !== 'NT';
  const trumpSuit = isColor ? contract!.suit : '';
  const sameColorSuit = isColor ? sameColorSuitOf(trumpSuit) : '';
  const seat = ctx.seat ?? 0;
  const hand: Card[] = ctx.hand || [];
  const isNapSeat = !!contract && seat === contract.nap;
  const onNapSidePrior = !!contract && isOnNapSide(ctx);
  let unseenTrumpsPrior = 0;
  const myTrumpsPrior = isColor ? hand.filter(h => h.suit === trumpSuit).length : 0;
  if (isColor) {
    for (const r of RANKS) {
      const id = `${trumpSuit}${r}`;
      if (!seenIds.has(id) && !hand.some(h => h.id === id)) unseenTrumpsPrior++;
    }
  }
  const hasLedPrior = trick.length > 0 && legal.some(c => c.suit === trick[0].card.suit);
  const curWinPowPrior = (trick.length > 0 && contract)
    ? cardPower(contract, trickNo, winningEntry(contract, trickNo, trick, !hasLedPrior)!.card, trick, !hasLedPrior)
    : 0;
  const napAnalysisPrior = (!trick.length && contract && onNapSidePrior) ? analyzeNapStrongSuits(ctx) : null;
  const napFollowVoidAnalysisPrior = (
    !isColor &&
    trick.length > 0 &&
    contract &&
    !isNapSeat &&
    onNapSidePrior &&
    !legal.some(lc => lc.suit === trick[0].card.suit)
  ) ? analyzeNapStrongSuits(ctx) : null;
  const napPlayStylePrior = (!trick.length && contract && isNapSeat && !predictAllTakeRisk(ctx))
    ? evaluateNapoleonPlayStyleLead(ctx, legal)
    : null;
  const mustCall17Prior = trick.length > 0 ? shouldDeputyRevealCalledCard17Plus(ctx, legal) : null;
  const unseenInSuitCounts: Record<string, number> = {};
  if (!trick.length) {
    for (const s of SUITS) {
      let u = 0;
      for (const r of RANKS) {
        const id = `${s}${r}`;
        if (!seenIds.has(id) && !hand.some(h => h.id === id)) u++;
      }
      unseenInSuitCounts[s] = u;
    }
  }
  const mightyEscapePrior = (trick.length > 0 && trickNo >= 6 && legal.some(c => c.id === '♠A'))
    ? evaluateDeputyMightyEscapeOnAllyWin({ ...ctx, legal, seenIds })
    : null;
  const mightySavePrior = (trick.length > 0 && hasShadow && legal.some(c => c.id === '♠A'))
    ? evaluateDeputyMightyOnNapShadow({ ...ctx, legal, seenIds })
    : null;

  const isDeputyPrior = !!contract && !contract.solo && seat !== contract.nap && (
    (contract.revealedCall && seat === contract.deputy) ||
    (contract.deputy >= 0 && seat === contract.deputy) ||
    (!!contract.call && hand.some(h => h.id === contract.call!.id))
  );
  const effDepSeatPrior = !!contract && !contract.solo
    ? (contract.deputy >= 0 ? contract.deputy : (isDeputyPrior ? seat : -1))
    : -1;
  const ptsPrior = ctx.points || [0, 0, 0, 0, 0];
  const allyPtsPrior = !!contract
    ? ptsPrior.reduce((s: number, p: number, i: number) => s + (i !== contract.nap && i !== effDepSeatPrior ? (p || 0) : 0), 0) + (ctx.allianceKittyPoints || 0)
    : 0;
  const trickPtsPrior = trick.filter(t => isFace(t.card)).length;
  const curWinPriorEntry = trick.length > 0 && contract ? winningEntry(contract, trickNo, trick, !hasLedPrior) : null;
  const allyWinningPrior = !!(curWinPriorEntry && contract && isKnownTeammate(seat, curWinPriorEntry.seat, contract, hand));
  const avoidAllTakePrior = !!(contract && onNapSidePrior && predictAllTakeRisk(ctx));
  const allyMarginPrior = contract ? (20 - contract.num) - allyPtsPrior : 99;
  const anyNonWinSafePrior = trick.length > 0 && contract && legal.some(lc => {
    const tt = [...trick, { seat, card: lc }];
    const p = cardPower(contract, trickNo, lc, tt, false);
    return p <= curWinPowPrior && !isFace(lc) && !isRoleCardBase(lc, contract);
  });
  const mustWinCriticalPrior =
    !!contract &&
    trick.length > 0 &&
    onNapSidePrior &&
    !allyWinningPrior &&
    !avoidAllTakePrior &&
    computeNearCriticalTrailingFaces({
      contract,
      seat,
      points: ctx.points,
      allianceKittyPoints: ctx.allianceKittyPoints,
      trickPts: trickPtsPrior,
      seatsBehindCount: 4 - trick.length,
      nonWinMustDonateFace: !anyNonWinSafePrior,
      trickNo,
    }).mustWinCritical;
  const enemiesBehindPrior: number[] = [];
  if (trick.length > 0 && contract) {
    for (let k = trick.length + 1; k < 5; k++) {
      const s = (trick[0].seat + k) % 5;
      if (!isKnownTeammate(seat, s, contract, hand)) enemiesBehindPrior.push(s);
    }
  }
  const hasAvoidTwoCallTrick0Prior =
    trickNo === 0 &&
    trick.length === 0 &&
    isNapSeat &&
    !!contract &&
    !contract.solo &&
    !contract.revealedCall &&
    contract.call?.rank === '2' &&
    legal.some(lc => lc.suit !== contract.call!.suit && lc.id !== '♠A');

  const midAllTakePriorCard = avoidAllTakePrior ? chooseAllTakeMiddleCard(legal, contract, trickNo) : null;
  const tierInfoPrior = contract
    ? evaluateContractPlayTier({
        contract,
        seat,
        hand,
        points: ptsPrior,
        allianceKittyPoints: ctx.allianceKittyPoints || 0,
        allyPts: allyPtsPrior,
        onNapSide: onNapSidePrior,
      })
    : null;

  for (const c of legal) {
    let logit = 0;
    if (heurId === c.id) logit += 1.25;
    if (taRecId === c.id) logit += 1.1;
    if (twoAceCard && twoAceCard.id === c.id) logit += 1.5;
    if (mustCall17Prior && mustCall17Prior.id === c.id) logit += 3.5;
    if (midAllTakePriorCard && midAllTakePriorCard.id === c.id) logit += 1.6;
    if (napPlayStylePrior && napPlayStylePrior.card.id === c.id && !(hasAvoidTwoCallTrick0Prior && c.suit === contract!.call!.suit && !(trumpSuit === '♠' && c.id === '♠A'))) logit += 2.2;
    if (isColor && trumpSuit === '♠' && trickNo === 0 && trick.length === 0 && isNapSeat && !avoidAllTakePrior && c.id === '♠A') logit += 2.8;
    if (comboBoostIds.has(c.id)) logit += 0.35;
    if (hasMighty && c.id === '♥Q') logit += 2.2;
    if (hasShadow && c.id === '♠A' && !mustWinCriticalPrior && !mightySavePrior?.allowCandidate) logit -= 3.0;
    if (c.id === '♠A' && mightySavePrior?.allowCandidate) {
      logit += mightySavePrior.shouldActivateNow ? 4.2 : 0.6;
    }
    if (c.id === '♠A' && mightyEscapePrior?.allowCandidate) {
      logit += mightyEscapePrior.shouldOvertakeNow ? 2.6 : 0.9;
    }
    if (hasAvoidTwoCallTrick0Prior && c.suit === contract!.call!.suit && !(trumpSuit === '♠' && c.id === '♠A')) logit -= 2.8;
    if (mustWinCriticalPrior && contract) {
      const tt = [...trick, { seat, card: c }];
      const p = cardPower(contract, trickNo, c, tt, false);
      const beatsCritPrior = (hasShadow && c.id === '♠A')
        ? !!mightySavePrior?.allowCandidate
        : (p > curWinPowPrior);
      if (beatsCritPrior) {
        const isAbs = isAbsoluteWinner(c, contract, trick, ctx.playedCards || [], { ...ctx, seenIds });
        const isSolid = isRoleCardBase(c, contract) || p >= 7000 || (c.rank === 'A' && !isAceVulnerableToSameTwo(c, seat, hand, trick, trickNo, ctx.voids, seenIds).vulnerable);
        if (isAbs) {
          const costScale = Math.max(0, 1.0 - p / 12000);
          logit += 4.6 + costScale;
        } else {
          logit += (enemiesBehindPrior.length > 0 && isSolid) ? 4.3 : 3.8;
        }
      } else {
        logit -= 3.5;
      }
    }
    if (trickNo === 0 && trick.length === 0 && c.rank === '2' && hasNonTwoLead) logit -= 2.2;
    if (trickNo === 0 && trick.length === 0 && c.rank === 'A' && c.id !== '♠A' && hand.some(h => h.id === `${c.suit}2`)) logit -= 1.4;
    const aceVuln = isAceVulnerableToSameTwo(c, seat, hand, trick, trickNo, ctx.voids, seenIds);
    if (aceVuln.vulnerable) {
      logit -= aceVuln.firstRound ? 3.2 : 1.5;
    }

    const unseenInSuit = unseenInSuitCounts[c.suit] ?? 0;
    const anyVoidInSuit = [0, 1, 2, 3, 4].some(s => s !== seat && ctx.voids?.[s]?.[c.suit]);
    const isHighestUnseenInSuit = (() => {
      if (c.rank === '2') return false;
      const myR = RANKS.indexOf(c.rank);
      for (let ri = 12; ri > myR; ri--) {
        const hid = `${c.suit}${RANKS[ri]}`;
        if (!seenIds.has(hid) && !hand.some(h => h.id === hid)) return false;
      }
      return true;
    })();
    const blockedBySameJPrior = isColor && c.suit === sameColorSuit && c.rank !== 'J' && !hand.some(h => h.id === `${sameColorSuit}J`) && !seenIds.has(`${sameColorSuit}J`);
    const blockedByTrumpJPrior = isColor && c.suit === trumpSuit && c.rank !== 'J' && (
      (!hand.some(h => h.id === `${trumpSuit}J`) && !seenIds.has(`${trumpSuit}J`)) ||
      (!hand.some(h => h.id === `${sameColorSuit}J`) && !seenIds.has(`${sameColorSuit}J`))
    );
    const isSafeSideMasterPrior = isHighestUnseenInSuit && !blockedBySameJPrior && !blockedByTrumpJPrior && !aceVuln.vulnerable && c.id !== '♠A';
    const isNTNapAKSignalK = !isColor && trick.length === 0 && isNapSeat && c.rank === 'K' && hand.some(h => h.id === `${c.suit}A`) && (() => {
      for (const r of RANKS) {
        const id = `${c.suit}${r}`;
        if (seenIds.has(id) && !hand.some(h => h.id === id)) return false;
      }
      return true;
    })();

    // Color-contract strategic priors:
    //  - Alliance Lead: penalize leading trumps, reward attacking Napoleon's void & weak opposite-color suits
    //  - Napoleon Lead: reward Phase-1 Trump Extraction while enemy trumps remain
    //  - Deputy Lead: Step 1 live '2' or safe side masters; Step 2 Nap void or safe trump return
    if (isColor && trick.length === 0 && contract) {
      const isT = c.suit === trumpSuit;
      if (!onNapSidePrior) {
        const pressureFaceCntPrior = (trickNo >= 1 && trickNo <= 5)
          ? legal.filter(lc =>
              lc.suit !== trumpSuit &&
              ['10', 'J', 'Q'].includes(lc.rank) &&
              lc.id !== '♥Q' &&
              !isRoleJ(lc, contract) &&
              !ctx.voids?.[contract.nap]?.[lc.suit],
            ).length
          : 0;
        const touchingHonorPrior = hand.some(h => h.suit === c.suit && Math.abs(RANKS.indexOf(h.rank) - RANKS.indexOf(c.rank)) <= 1);
        const activePressureLeadPrior =
          ['10', 'J'].includes(c.rank) ||
          hand.filter(h => h.suit === c.suit).length >= 3;
        if ((isT || isSameColorJ(c, contract)) && unseenTrumpsPrior > 0 && !ctx.voids?.[contract.nap]?.[trumpSuit] && trickNo <= 6) {
          logit -= 2.4;
        } else if (!isT && ctx.voids?.[contract.nap]?.[c.suit]) {
          logit += !isFace(c) ? 1.6 : -1.5;
        } else if (!isT && trickNo >= 1 && trickNo <= 5 && ['10', 'J', 'Q'].includes(c.rank) && c.id !== '♥Q' && !aceVuln.vulnerable && !ctx.voids?.[contract.nap]?.[c.suit] && (touchingHonorPrior || pressureFaceCntPrior >= 2 || activePressureLeadPrior)) {
          logit += touchingHonorPrior ? 1.65 : (pressureFaceCntPrior >= 2 ? 1.4 : 1.15);
        } else if (!isT && c.suit !== sameColorSuit && !isFace(c) && c.rank !== '2') {
          logit += 0.9;
        }
      } else if (isNapSeat) {
        const callingTrumpJPrior = !contract.solo && !contract.revealedCall && contract.call?.id === `${trumpSuit}J` && !seenIds.has(`${trumpSuit}J`);
        const hasOrSeenTrumpJPrior = hand.some(h => h.id === `${trumpSuit}J`) || seenIds.has(`${trumpSuit}J`);
        const hasOrSeenSameColorJPrior = hand.some(h => h.id === `${sameColorSuit}J`) || seenIds.has(`${sameColorSuit}J`);
        const hasMasterTrumpPrior = hand.some(h =>
          h.id !== '♠A' && h.rank !== '2' && (
            isTrumpJ(h, contract) ||
            (isSameColorJ(h, contract) && hasOrSeenTrumpJPrior) ||
            (h.suit === trumpSuit && hasOrSeenTrumpJPrior && hasOrSeenSameColorJPrior && (() => {
              const mr = RANKS.indexOf(h.rank);
              for (let rr = mr + 1; rr < RANKS.length; rr++) {
                const hid = `${trumpSuit}${RANKS[rr]}`;
                if (!seenIds.has(hid) && !hand.some(x => x.id === hid)) return false;
              }
              return true;
            })())
          ),
        );
        const connectedTrumpPrior = isT && ((c.rank === 'K' && hand.some(h => h.id === `${trumpSuit}Q`)) || (c.rank === 'Q' && hand.some(h => h.id === `${trumpSuit}10`)));
        const hasSideVoidPrior = SUITS.some(s => s !== trumpSuit && !hand.some(h => h.suit === s));
        const preserveXruffPrior = hasSideVoidPrior && myTrumpsPrior <= 3 && !hand.some(h => isTrumpJ(h, contract)) && !hasMasterTrumpPrior && unseenTrumpsPrior >= 3;
        const strongHuntPrior = unseenTrumpsPrior >= 1 && trickNo <= 5 && (myTrumpsPrior >= 4 || (myTrumpsPrior >= 2 && hasMasterTrumpPrior)) && !preserveXruffPrior;
        if (strongHuntPrior) {
          if (isT && c.rank === 'A') logit += (trickNo === 0 && (callingTrumpJPrior || hand.some(h => h.id === `${trumpSuit}2`))) ? 1.25 : 2.25;
          else if (isTrumpJ(c, contract)) logit += 2.15;
          else if (isSameColorJ(c, contract)) logit += callingTrumpJPrior ? 0.1 : (hasOrSeenTrumpJPrior ? 2.0 : 0.7);
          else if (isT && isSafeSideMasterPrior) logit += 1.95;
          else if (isT && c.rank !== '2' && !aceVuln.vulnerable && (!isFace(c) || (!callingTrumpJPrior && connectedTrumpPrior))) {
            logit += callingTrumpJPrior ? 1.95 : (connectedTrumpPrior ? 1.5 : 1.3);
          } else if (isT && c.rank !== '2' && !aceVuln.vulnerable) logit += 0.85;
          else if (!isT && !isSameColorJ(c, contract) && c.id !== '♠A') logit -= 1.35;
        } else if (trickNo <= 5) {
          // Even outside strict 4-trump hunt, Color Napoleon should extract remaining trumps or lead strong side honors/masters,
          // NEVER open weak side-suit spot cards!
          const sCardsPrior = hand.filter(h => h.suit === c.suit);
          const hasKPrior = sCardsPrior.some(h => h.rank === 'K');
          const hasQPrior = sCardsPrior.some(h => h.rank === 'Q');
          const hasJPrior = sCardsPrior.some(h => h.rank === 'J');
          const has10Prior = sCardsPrior.some(h => h.rank === '10');
          const hasAPrior = sCardsPrior.some(h => h.rank === 'A' && h.id !== '♠A');
          const strongSideHonorSuitPrior = (hasKPrior && hasQPrior) || (hasQPrior && hasJPrior && has10Prior) || (hasKPrior && hasJPrior && has10Prior) || (hasAPrior && hasKPrior);
          if ((isT || isSameColorJ(c, contract)) && c.rank !== '2' && !aceVuln.vulnerable && !preserveXruffPrior && unseenTrumpsPrior >= 1) {
            logit += isTrumpJ(c, contract) ? 1.9 : isSafeSideMasterPrior ? 1.75 : 1.45;
          } else if (!isT && isSafeSideMasterPrior) {
            logit += 1.5;
          } else if (!isT && strongSideHonorSuitPrior && ['K', 'Q'].includes(c.rank) && !aceVuln.vulnerable) {
            logit += 1.35;
          } else if (!isT && !strongSideHonorSuitPrior && !hasAPrior && !hasKPrior && !isSameColorJ(c, contract) && c.id !== '♠A' && c.rank !== '2') {
            logit -= 1.85;
          }
        }
      } else if (!isNapSeat && onNapSidePrior && !ctx.voids?.[contract.nap]?.[trumpSuit]) {
        // Color Deputy Lead: Step 1 live '2' & safe masters -> Step 2 Nap-void ruff or safe trump; avoid Nap's weak opposite-color suits!
        if (!isT && c.rank === '2' && trickNo > 0 && !anyVoidInSuit && !ctx.voids?.[contract.nap]?.[c.suit] && unseenInSuit >= 4) {
          logit += 2.0 + Math.min(0.5, (unseenInSuit - 4) * 0.1);
        } else if (!isT && isSafeSideMasterPrior && !anyVoidInSuit && !ctx.voids?.[contract.nap]?.[c.suit] && !isSameColorJ(c, contract)) {
          logit += 1.9;
        } else if (!isT && ctx.voids?.[contract.nap]?.[c.suit] && !isTrumpJ(c, contract) && !isSameColorJ(c, contract) && c.id !== '♠A' && c.id !== '♥Q') {
          logit += 1.9;
        } else if (isT && c.rank !== '2' && c.id !== '♠A' && !aceVuln.vulnerable && unseenTrumpsPrior >= 1) {
          logit += !isFace(c) ? 2.0 : 1.3;
        } else if (!isT && c.suit !== sameColorSuit && !ctx.voids?.[contract.nap]?.[c.suit] && c.rank !== 'A' && c.id !== '♥Q' && !isSameColorJ(c, contract)) {
          logit -= myTrumpsPrior > 0 ? 2.0 : 0.9;
        }
      }
    }

    // NT Alliance early pressure face lead prior
    if (!isColor && trick.length === 0 && contract && !onNapSidePrior && trickNo >= 1 && trickNo <= 5) {
      if (['10', 'J', 'Q'].includes(c.rank) && c.id !== '♥Q' && !aceVuln.vulnerable && !ctx.voids?.[contract.nap]?.[c.suit]) {
        const touchAdjPrior = hand.some(h => h.suit === c.suit && Math.abs(RANKS.indexOf(h.rank) - RANKS.indexOf(c.rank)) <= 1);
        const suitLenPrior = hand.filter(h => h.suit === c.suit).length;
        if (touchAdjPrior) logit += 1.45;
        else if (['10', 'J'].includes(c.rank) || suitLenPrior >= 2) logit += 1.05;
      }
    }

    // NT Deputy Lead priors: Step 1 live '2' or safe non-♠A master; Step 2 Nap's strongest suit from open cards & play style!
    if (!isColor && trick.length === 0 && contract && !isNapSeat && onNapSidePrior) {
      if (c.id === '♠A') {
        logit += seenIds.has('♥Q') ? 0.7 : -2.4;
      } else if (c.rank === '2' && trickNo > 0 && !anyVoidInSuit && !ctx.voids?.[contract.nap]?.[c.suit] && unseenInSuit >= 4) {
        logit += 2.2 + Math.min(0.6, (unseenInSuit - 4) * 0.12);
      } else if (isSafeSideMasterPrior) {
        logit += 1.9;
      } else if (napAnalysisPrior) {
        const nSc = napAnalysisPrior.scores[c.suit] ?? 0;
        if (nSc > 0) logit += Math.min(2.1, 0.7 + nSc * 0.015);
        else if (nSc <= -30) logit -= 2.0;
        if (nSc >= 70 && ['10', 'J', 'Q'].includes(c.rank) && c.id !== '♥Q') logit += 0.55;
      }
    }

    // NT Deputy void discard priors: retain cards in Nap's strong suits & dump unwanted suits!
    if (napFollowVoidAnalysisPrior) {
      const nScFollow = napFollowVoidAnalysisPrior.scores[c.suit] ?? 0;
      if (nScFollow >= 40) logit -= 1.4;
      else if (nScFollow <= -25) logit += 1.0;
    }

    // NT Napoleon AK appeal lead prior
    if (isNTNapAKSignalK && (!ntPlan.isActive || ntPlan.phase !== 'CONCEDE_LOSERS' || trickNo === 0)) {
      logit += 1.8;
    }

    // Mid-game Ace retention prior on non-winning follow plays (trickNo 0..7)
    if (trick.length > 0 && trickNo <= 7 && contract && c.rank === 'A' && c.id !== '♠A') {
      const testTrick = [...trick, { seat, card: c }];
      const pow = cardPower(contract, trickNo, c, testTrick, testTrick.length < 5);
      if (pow <= curWinPowPrior) {
        logit -= 2.8;
      }
    }

    // Alliance safe ally-feed prior (both confirmed ally wins and high-confidence pre-reveal / live Same-2 wins)
    if (
      trick.length > 0 &&
      contract &&
      !onNapSidePrior &&
      !avoidAllTakePrior &&
      curWinPriorEntry &&
      curWinPriorEntry.seat !== contract.nap &&
      isFace(c) &&
      !isRoleCardBase(c, contract) &&
      c.rank !== 'A' &&
      !(c.id === '♥Q' && !seenIds.has('♠A') && !hand.some(h => h.id === '♠A'))
    ) {
      const depProbPrior = ctx.deputyProbs ? (ctx.deputyProbs[curWinPriorEntry.seat] ?? 0.3) : 0.25;
      const candidateAllyWinPrior = allyWinningPrior || (!contract.revealedCall && depProbPrior <= 0.38);
      if (candidateAllyWinPrior) {
        const remPrior = getRemainingSeats(ctx);
        const napBehindPrior = remPrior.includes(contract.nap);
        const depBehindPrior = !contract.solo && contract.revealedCall && remPrior.includes(contract.deputy);
        const allEnemiesPlayedPrior = (contract.solo || !!contract.revealedCall) && !napBehindPrior && !depBehindPrior;
        const ledSuitPrior = trick[0].card.suit;
        const napMayRuffPrior = napBehindPrior && isColor && ledSuitPrior !== trumpSuit && !!ctx.voids?.[contract.nap]?.[ledSuitPrior];
        const sameTwoPrior = evaluateSameTwoAllyFeed({
          contract,
          trick,
          trickNo,
          curWinCard: curWinPriorEntry.card,
          hand,
          legal,
          voids: ctx.voids,
          seenIds,
          playedCards: ctx.playedCards,
          discardedKitty: visibleDiscardedKitty(ctx),
          seatsBehind: remPrior,
          onNapSide: false,
          allEnemiesPlayed: allEnemiesPlayedPrior,
        });
        const isMasterCardPrior = isHighestUnseenInSuit && ((isColor && c.suit === trumpSuit) || !ctx.voids?.[contract.nap]?.[c.suit]);
        const curWIsMasterPrior = !isRoleCardBase(curWinPriorEntry.card, contract) && (() => {
          const cwR = RANKS.indexOf(curWinPriorEntry.card.rank);
          for (let ri = 12; ri > cwR; ri--) {
            const hid = `${curWinPriorEntry.card.suit}${RANKS[ri]}`;
            if (!seenIds.has(hid) && !hand.some(h => h.id === hid)) return false;
          }
          return true;
        })();
        const trumpQGuardedPrior = isColor && c.suit === trumpSuit && c.rank === 'Q' && hand.filter(h => h.suit === c.suit).length >= 2 && curWinPowPrior < 7000 && trick.length < 4 && !allEnemiesPlayedPrior;
        const feedAllowedRankPrior =
          !isMasterCardPrior &&
          (c.rank !== 'K' || !isColor || c.suit !== trumpSuit) &&
          (!sameTwoPrior.isLiveSameTwoWin || (c.rank === 'K' ? sameTwoPrior.safeToFeedKingOnSameTwo : sameTwoPrior.safeToFeedOnSameTwo)) &&
          (!isColor || c.suit !== trumpSuit || c.rank === '10' || (c.rank === 'Q' && !trumpQGuardedPrior));
        const safeContextPrior =
          trick.length >= 4 ||
          allEnemiesPlayedPrior ||
          (sameTwoPrior.isLiveSameTwoWin && sameTwoPrior.safeToFeedOnSameTwo) ||
          (!napMayRuffPrior && (
            curWinPowPrior >= 7000 ||
            !napBehindPrior ||
            (trick.length >= 2 && curWinPowPrior >= 3008) ||
            curWIsMasterPrior
          ));
        if (feedAllowedRankPrior && safeContextPrior) {
          logit += sameTwoPrior.isLiveSameTwoWin ? 2.1 : (c.rank === 'K' ? 1.0 : 1.65);
        }
      }
    }

    // Deputy safe Napoleon-feed prior (both revealed and unrevealed)
    if (
      trick.length > 0 &&
      contract &&
      isDeputyPrior &&
      !avoidAllTakePrior &&
      curWinPriorEntry &&
      curWinPriorEntry.seat === contract.nap &&
      isFace(c) &&
      !isRoleCardBase(c, contract) &&
      c.rank !== 'A' &&
      c.id !== contract.call?.id &&
      !(c.id === '♥Q' && !seenIds.has('♠A') && !hand.some(h => h.id === '♠A'))
    ) {
      const remDepPrior = getRemainingSeats(ctx);
      const sameTwoDepPrior = evaluateSameTwoAllyFeed({
        contract,
        trick,
        trickNo,
        curWinCard: curWinPriorEntry.card,
        hand,
        legal,
        voids: ctx.voids,
        seenIds,
        playedCards: ctx.playedCards,
        discardedKitty: visibleDiscardedKitty(ctx),
        seatsBehind: remDepPrior,
        onNapSide: true,
        allEnemiesPlayed: remDepPrior.length === 0,
      });
      const isMasterDepPrior = isHighestUnseenInSuit;
      const curWIsMasterDepPrior = !isRoleCardBase(curWinPriorEntry.card, contract) && (() => {
        const cwR = RANKS.indexOf(curWinPriorEntry.card.rank);
        for (let ri = 12; ri > cwR; ri--) {
          const hid = `${curWinPriorEntry.card.suit}${RANKS[ri]}`;
          if (!seenIds.has(hid) && !hand.some(h => h.id === hid)) return false;
        }
        return true;
      })();
      const isVoidLedDepPrior = trick.length > 0 && !legal.some(lc => lc.suit === trick[0].card.suit);
      const feedAllowedDepRank =
        !isMasterDepPrior &&
        (c.rank !== 'K' || !isColor || c.suit !== trumpSuit) &&
        (!sameTwoDepPrior.isLiveSameTwoWin || (c.rank === 'K' ? sameTwoDepPrior.safeToFeedKingOnSameTwo : sameTwoDepPrior.safeToFeedOnSameTwo));
      const safeContextDepPrior =
        trick.length >= 4 ||
        (sameTwoDepPrior.isLiveSameTwoWin && sameTwoDepPrior.safeToFeedOnSameTwo) ||
        curWIsMasterDepPrior ||
        curWinPowPrior >= 7000 ||
        (curWinPowPrior >= 5000 && (trick.length >= 2 || curWinPowPrior >= 5008)) ||
        (trick.length >= 2 && curWinPowPrior >= 3010) ||
        (trick.length === 1 && curWinPowPrior >= 3012 && isVoidLedDepPrior) ||
        (trick.length >= 3 && curWinPowPrior >= 3008);
      if (feedAllowedDepRank && safeContextDepPrior) {
        logit += sameTwoDepPrior.isLiveSameTwoWin ? 2.1 : (c.rank === 'K' ? 1.15 : 1.75);
      }
    }

    const skipDeputyNTConcede = !isColor && trick.length === 0 && !isNapSeat && onNapSidePrior;
    const skipNapTrick0AKConcede = trickNo === 0 && napPlayStylePrior?.style === 'ak_signal_k';
    if (ntPlan.isActive) {
      if (ntPlan.phase === 'CONCEDE_LOSERS') {
        if (c.id === '♠A' && !mustWinCriticalPrior) logit -= (trick.length === 0 ? 3.2 : 2.2);
        if (!mustWinCriticalPrior && !skipDeputyNTConcede && !skipNapTrick0AKConcede && ntPlan.recommendedConcedeCard && c.id === ntPlan.recommendedConcedeCard.id) {
          logit += (trick.length === 0 ? 1.6 : 1.2);
        }
        if (trick.length === 0 && !skipDeputyNTConcede && !skipNapTrick0AKConcede && ntWinnerIds.has(c.id)) logit -= 0.7;
      } else if (ntPlan.phase === 'RECLAIM_AND_RUNOUT') {
        if (trick.length === 0) {
          if (c.id === '♠A') logit -= 2.6;
          if (!skipDeputyNTConcede && ntPlan.recommendedCashWinner && c.id === ntPlan.recommendedCashWinner.id) logit += 1.8;
        } else if (ntPlan.shouldReclaimWithMighty && c.id === '♠A') {
          logit += 2.8;
        }
      } else if (ntPlan.phase === 'EMERGENCY' && ntPlan.shouldReclaimWithMighty && c.id === '♠A') {
        logit += 2.4;
      }
    } else if (ctx.contract?.suit === 'NT' && trick.length === 0 && !skipDeputyNTConcede && ntPlan.plannedLoserCount === 0 && ntPlan.recommendedCashWinner?.id === c.id) {
      logit += 1.8;
    }

    if (tierInfoPrior?.isZeroSlackSweep && trick.length === 4 && trickPtsPrior === 0 && !avoidAllTakePrior && !allyWinningPrior && contract) {
      const pSweep = cardPower(contract, trickNo, c, [...trick, { seat, card: c }], false);
      if (pSweep > curWinPowPrior && !isRoleCardBase(c, contract) && c.rank !== '2') {
        logit += 1.1;
      }
    }

    scores[c.id] = logit;
  }
  const temp = ctx.params?.priorTemperature ?? 0.85;
  const maxL = Math.max(...legal.map(c => scores[c.id]));
  const exps: Record<string, number> = {};
  let sumExp = 0;
  for (const c of legal) {
    const e = Math.exp((scores[c.id] - maxL) / Math.max(0.25, temp));
    exps[c.id] = e;
    sumExp += e;
  }
  const priors: Record<string, number> = {};
  for (const c of legal) priors[c.id] = sumExp > 0 ? exps[c.id] / sumExp : 1 / legal.length;
  return priors;
}

export function getMCTSStats(ctx: any) {
  const rawPruned = getPrunedLegalForMCTS(ctx);
  const legal = rawPruned.length > 1 && ctx.trick?.length > 0
    ? filterDominatedBlunders({ ...ctx, legal: rawPruned }, rawPruned)
    : rawPruned;
  if (!legal || legal.length <= 1) {
    const N: Record<string, number> = {};
    const W: Record<string, number> = {};
    const Nrave: Record<string, number> = {};
    const Wrave: Record<string, number> = {};
    (ctx.legal || []).forEach((c: Card) => { N[c.id] = 0; W[c.id] = 0; Nrave[c.id] = 0; Wrave[c.id] = 0; });
    if (legal?.[0]) { N[legal[0].id] = 1; W[legal[0].id] = 1; }
    return { N, W, iterations: 0, Nrave, Wrave };
  }

  const priors = computeRootPriors(ctx, legal);
  const res = runSuperhumanSearch(ctx, legal, priors);

  // Warm-blend persisted experience stateCache ONLY if matching current ruleVersion, capped safely!
  if (ctx.experience?.stateCache && Number(ctx.experience.ruleVersion) === AI_RULE_VERSION) {
    const hash = getStateHash(ctx);
    const exp = ctx.experience.stateCache[hash];
    if (exp?.card_win_rates) {
      try {
        const rates = typeof exp.card_win_rates === 'string' ? JSON.parse(exp.card_win_rates) : exp.card_win_rates;
        const sampleW = Math.min(6, exp.samples || 0);
        for (const c of legal) {
          if (rates[c.id] !== undefined) {
            res.N[c.id] = (res.N[c.id] || 0) + sampleW;
            res.W[c.id] = (res.W[c.id] || 0) + rates[c.id] * sampleW;
          }
        }
      } catch {}
    }
  }

  return {
    N: res.N,
    W: res.W,
    iterations: res.iterations,
    Nrave: res.Nrave,
    Wrave: res.Wrave,
  };
}

/**
 * Executes ONE independent search shard (used by multi-worker parallel root PIMC / Endgame Solver).
 * Distinct `_workerIndex` values produce independent Bayesian world samples & exact endgame solves!
 */
export function evaluatePlayShard(ctx: any): PlayShardResult {
  const legal: Card[] = ctx.legal || [];
  if (!legal.length) return { mode: 'forced', playableIds: [] };
  if (legal.length === 1) return { mode: 'forced', cardId: legal[0].id, playableIds: [legal[0].id] };

  const isFollow = Array.isArray(ctx.trick) && ctx.trick.length > 0 && legal.length > 1;
  const followForcedSearch = isFollow && resolveBooleanSwitch(ctx, '__FOLLOW_FORCED_SEARCH', true);
  const mightyUraMode = isFollow ? resolveMightyUraMode(ctx) : 'off';
  const diag = ctx?._diag && typeof ctx._diag === 'object' ? ctx._diag : null;

  const baseLegal = enforceLeadRule(ctx, legal);
  const rawPlayableLegal = getPrunedLegalForMCTS({ ...ctx, legal: baseLegal });
  let sProtectedPruned: Card[] = rawPlayableLegal;
  let playableLegal: Card[];
  let followCollapsed = false;

  if (rawPlayableLegal.length <= 1) {
    if (!followForcedSearch) {
      const id = rawPlayableLegal[0]?.id || legal[0].id;
      if (diag) diag.collapseStage = 'stage1_forced';
      return { mode: 'forced', cardId: id, playableIds: [id] };
    }
    followCollapsed = true;
    playableLegal = baseLegal.slice();
    if (diag) diag.followForcedRestored = 'stage1';
  } else {
    // Zero-Blunder Hard Guard: strip mathematically dominated blunders BEFORE search!
    const afterBlunder = filterDominatedBlunders({ ...ctx, legal: rawPlayableLegal }, rawPlayableLegal);
    sProtectedPruned = afterBlunder;
    if (afterBlunder.length <= 1) {
      if (!followForcedSearch) {
        const id = afterBlunder[0]?.id || rawPlayableLegal[0].id;
        if (diag) diag.collapseStage = 'stage2_forced';
        return { mode: 'forced', cardId: id, playableIds: [id] };
      }
      followCollapsed = true;
      playableLegal = baseLegal.slice();
      if (diag) diag.followForcedRestored = 'stage2';
    } else {
      playableLegal = afterBlunder;
    }
  }

  const isNapSide = isOnNapSide(ctx);
  if (isSameTwoTrap(ctx) && ctx.trick?.length > 0 && !isKnownTeammate(ctx.seat, ctx.trick[0].seat, ctx.contract, ctx.hand) && !isAllyOrLikelySafeSameTwoLead(ctx)) {
    const ledSuit = ctx.trick[0].card.suit;
    const mustFollow = playableLegal.every(c => c.suit === ledSuit);
    const canBeatSameTwo = playableLegal.some(c => cardPower(ctx.contract, ctx.trickNo ?? 0, c, [...ctx.trick, { seat: ctx.seat, card: c }]) > 6000);
    if (mustFollow && !canBeatSameTwo) {
      if (!followForcedSearch) {
        const safe = chooseSafeFollowForSameTwo(ctx);
        if (safe) {
          if (diag) diag.collapseStage = 'same_two_forced';
          return { mode: 'forced', cardId: safe.id, playableIds: playableLegal.map(c => c.id) };
        }
      } else {
        followCollapsed = true;
        playableLegal = baseLegal.slice();
        if (diag) diag.followForcedRestored = 'same_two';
      }
    }
  }

  if (isFollow && mightyUraMode !== 'off' && playableLegal.length < baseLegal.length) {
    const playableSet = new Set(playableLegal.map(c => c.id));
    if (mightyUraMode === 'all') {
      const restored = baseLegal.filter(c => !playableSet.has(c.id)).map(c => c.id);
      playableLegal = baseLegal.slice();
      if (diag) {
        diag.mightyUraMode = 'all';
        diag.mightyUraTriggered = restored.length > 0;
        diag.mightyUraRestoredIds = restored;
      }
    } else if (mightyUraMode === 'on') {
      const missingMightyUra = baseLegal.filter(c => isMightyOrUraJackCard(c, ctx.contract) && !playableSet.has(c.id));
      if (missingMightyUra.length > 0) {
        const restoreSet = new Set([...playableSet, ...missingMightyUra.map(c => c.id)]);
        playableLegal = baseLegal.filter(c => restoreSet.has(c.id));
        if (diag) {
          diag.mightyUraMode = 'on';
          diag.mightyUraTriggered = true;
          diag.mightyUraRestoredIds = missingMightyUra.map(c => c.id);
        }
      }
    }
  }

  if (isFollow) {
    const spendRes = applyPostRevealSpendRestoration(ctx, baseLegal, sProtectedPruned, playableLegal);
    playableLegal = spendRes.candidates;
    if (diag) {
      diag.followCollapsed = followCollapsed;
      diag.postRevealConditionMet = spendRes.conditionMet;
      diag.postRevealTriggered = spendRes.triggered;
      diag.postRevealRestoredIds = spendRes.restoredIds;
    }

    if (playableLegal.length > 1) {
      const guardRes = applyCheapestGuaranteedFollowGuard(ctx, playableLegal);
      if (guardRes.triggered) {
        playableLegal = guardRes.candidates;
        if (diag) {
          diag.cheapestGuardTriggered = true;
          diag.cheapestGuardRemovedIds = guardRes.removedIds;
          diag.cheapestGuaranteedIds = guardRes.cheapestGuaranteedIds;
        }
        if (playableLegal.length <= 1) {
          const id = playableLegal[0]?.id || baseLegal[0].id;
          return { mode: 'forced', cardId: id, playableIds: [id] };
        }
      }
    }
  }

  playableLegal = isFollow
    ? applyStrictFollowGuards(ctx, playableLegal, { postRestoreOnly: true })
    : applyStrictLeadGuards({ ...ctx, legal: playableLegal }, playableLegal);
  if (playableLegal.length <= 1) {
    const id = playableLegal[0]?.id || baseLegal[0].id;
    return { mode: 'forced', cardId: id, playableIds: [id] };
  }

  const playableIds = playableLegal.map(c => c.id);

  const requestedMs = ctx.params?.maxThinkTimeMs ?? 900;
  const thinkBudget = isNapSide
    ? Math.min(6000, Math.max(120, Math.round(requestedMs * 1.25)))
    : Math.min(5600, Math.max(100, requestedMs));
  const mctsCtx = { ...ctx, legal: playableLegal, params: { ...(ctx.params || defaultStrategy()), maxThinkTimeMs: thinkBudget } };

  // Exact 5-Trick Alpha-Beta Solver + Trick-4 mid-trick bridge (<= 28 remaining cards when trick.length >= 2)
  const workerSalt = Number(ctx._workerIndex) || 0;
  const rng = getCtxRng(ctx, (workerSalt * 1000003) >>> 0);
  const endgameThreshold = Math.max(5, mctsCtx.params?.endgameTrickThreshold ?? 5);
  const trickNo = ctx.trickNo ?? 0;
  const trickLen = Array.isArray(ctx.trick) ? ctx.trick.length : 0;
  const useExactEndgame =
    (trickNo >= (10 - endgameThreshold) || (trickNo === 4 && trickLen >= 2)) &&
    (Boolean(ctx.contract?.revealedCall) || Boolean(ctx.contract?.solo) || trickNo >= 7);
  if (useExactEndgame) {
    try {
      const solved = solveEndgamePIMC(mctsCtx, playableLegal, rng, Math.floor(thinkBudget * 0.90));
      if (solved) {
        if (solved.solvedWorlds > 0) {
          return {
            mode: 'endgame',
            cardId: solved.bestCard.id,
            evMap: solved.evMap,
            solvedWorlds: solved.solvedWorlds,
            playableIds,
          };
        }
        return {
          mode: 'endgame',
          evMap: {},
          solvedWorlds: 0,
          playableIds,
        };
      }
    } catch {}
  }

  const priors = computeRootPriors(mctsCtx, playableLegal);
  const { N, W, iterations } = runSuperhumanSearch(mctsCtx, playableLegal, priors);
  return {
    mode: 'crn',
    N,
    W,
    iterations,
    priors,
    playableIds,
  };
}

export function chooseCardWithMCTS(ctx: any): Card | null {
  const legal: Card[] = ctx.legal;
  if (!legal || legal.length <= 1) return legal?.[0] || null;
  const shard = evaluatePlayShard(ctx);
  const merged = mergePlayShardResults([shard], legal);
  if (merged) return merged;
  const fallbackLegal = shard.playableIds.length > 0
    ? legal.filter(c => shard.playableIds.includes(c.id))
    : legal;
  return chooseCardToPlay({ ...ctx, legal: fallbackLegal.length > 0 ? fallbackLegal : legal }) || legal[0];
}

// ==========================================
// Oracle B (For Offline Calibration & Evaluation)
// ==========================================
function hashSeed(...args: Array<string | number>): number {
  let h = 2166136261 >>> 0;
  const str = args.join(':');
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
  return h >>> 0;
}

function mulberry32(seed: number): () => number {
  let s = seed | 0;
  return function () {
    s = (s + 0x6D2B79F5) | 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function oracleMCTS(ctx: any, hands: Card[][], timeMs: number, rng: () => number, params: StrategyParams) {
  const legal: Card[] = ctx.legal;
  const N: Record<string, number> = {};
  const W: Record<string, number> = {};
  legal.forEach(c => { N[c.id] = 0; W[c.id] = 0; });
  const cParam = 1.414;
  const startTime = Date.now();
  let iterations = 0;
  while (Date.now() - startTime < timeMs && iterations < 1200) {
    let bestCard: Card | null = null;
    let bestUcb = -Infinity;
    for (const card of legal) {
      if (N[card.id] === 0) { bestCard = card; break; }
      const ucb = W[card.id] / N[card.id] + cParam * Math.sqrt(Math.log(iterations + 1) / N[card.id]);
      if (ucb > bestUcb) { bestUcb = ucb; bestCard = card; }
    }
    if (!bestCard) bestCard = legal[0];
    const simHands = hands.map(h => h.slice());
    simHands[ctx.seat] = simHands[ctx.seat].filter(c => c.id !== bestCard!.id);
    const simTrick = (ctx.trick || []).map((t: any) => ({ seat: t.seat ?? t.player, card: t.card }));
    simTrick.push({ seat: ctx.seat, card: bestCard });
    const simRes = simulateWithPolicy(
      {
        hands: simHands,
        trick: simTrick,
        trickNo: ctx.trickNo ?? 0,
        active: (ctx.seat + 1) % 5,
        points: ctx.points ? ctx.points.slice() : [0, 0, 0, 0, 0],
        voids: ctx.voids,
        playedCards: ctx.playedCards,
        discardedKitty: ctx.discardedKitty,
        roundTricks: ctx.roundTricks,
        priorLedSuits: ctx.priorLedSuits,
        allianceKittyPoints: ctx.allianceKittyPoints || 0,
      },
      ctx.seat,
      ctx.contract,
      params,
      rng,
    );
    N[bestCard.id]++;
    W[bestCard.id] += simRes.score;
    iterations++;
  }
  const winRates: Record<string, number> = {};
  for (const c of legal) winRates[c.id] = N[c.id] > 0 ? W[c.id] / N[c.id] : 0;
  return winRates;
}

export function oracleB(ctx: any, matchId: string, round: number, trickNo: number, decisionIndex: number, params: Partial<StrategyParams> = {}) {
  const ORACLE_SAMPLES = params.oracleSamples ?? 100;
  const ORACLE_MCTS_TIME_MS = params.oracleMctsTimeMs ?? 120;
  const legal: Card[] = ctx.legal;
  if (!legal || legal.length <= 1) {
    return { bestCard: legal[0], evMap: legal.reduce((m: any, c) => ({ ...m, [c.id]: 1.0 }), {}), votes: {} };
  }
  const EV: Record<string, number> = {};
  const votes: Record<string, number> = {};
  legal.forEach(c => { EV[c.id] = 0; votes[c.id] = 0; });
  const fullParams = { ...defaultStrategy(), ...params };
  for (let i = 0; i < ORACLE_SAMPLES; i++) {
    const rng = mulberry32(hashSeed(matchId || 'm', round || 0, trickNo || 0, decisionIndex || 0, i));
    const hands = determinizeState(ctx, rng);
    const winRates = oracleMCTS(ctx, hands, ORACLE_MCTS_TIME_MS, rng, fullParams);
    let bestId = legal[0].id;
    let bestRate = -1;
    for (const c of legal) {
      EV[c.id] += winRates[c.id];
      if (winRates[c.id] > bestRate) { bestRate = winRates[c.id]; bestId = c.id; }
    }
    votes[bestId]++;
  }
  for (const c of legal) EV[c.id] /= ORACLE_SAMPLES;
  let bestCard = legal[0];
  let bestEv = -1;
  for (const c of legal) { if (EV[c.id] > bestEv) { bestEv = EV[c.id]; bestCard = c; } }
  const tied = legal.filter(c => Math.abs(EV[c.id] - bestEv) < 1e-9);
  if (tied.length > 1) bestCard = tied.reduce((best, c) => votes[c.id] > votes[best.id] ? c : best, tied[0]);
  return { bestCard, evMap: EV, votes };
}

// ==========================================
// Guaranteed Win Declaration (Exact + Secrecy-Safe)
// ==========================================
export function canDeclareWin(ctx: any): boolean {
  const { hand, contract, playedCards, discardedKitty, voids, trick, seat, players, points, allianceKittyPoints, trickNo = 0 } = ctx;
  if (!hand || hand.length === 0 || !contract) return false;
  if (trick && trick.length > 0) return false;

  const seen = new Set<string>();
  hand.forEach((c: Card) => seen.add(c.id));
  (playedCards || []).forEach((c: Card) => seen.add(c.id));
  visibleDiscardedKitty(ctx).forEach((c: Card) => seen.add(c.id));
  (trick || []).forEach((t: TrickEntry) => seen.add(t.card.id));

  const unseen: Card[] = [];
  for (const s of SUITS) for (const r of RANKS) { const id = `${s}${r}`; if (!seen.has(id)) unseen.push({ suit: s, rank: r, id }); }
  const otherSeats = [0, 1, 2, 3, 4].filter(s => s !== seat);
  const oppHandCounts = otherSeats.map(s => {
    if (players?.[s] && players[s].handCount !== undefined) return players[s].handCount;
    const played = (playedCards || []).filter((c: any) => c.seat === s).length;
    return Math.max(0, 10 - trickNo - played);
  });

  for (const c of hand as Card[]) {
    if (c.id === '♠A' && unseen.some(u => u.id === '♥Q')) return false;
    if (c.id === '♥Q' && unseen.some(u => u.id === '♠A')) return false;
    if (contract.suit !== 'NT') {
      if (c.rank === 'J' && c.suit === contract.suit && unseen.some(u => u.id === '♠A')) return false;
      if (c.rank === 'J' && isSameColorSuit(c.suit, contract.suit)) {
        if (unseen.some(u => u.id === '♠A')) return false;
        if (unseen.some(u => u.rank === 'J' && u.suit === contract.suit)) return false;
      }
    }
    if (c.rank !== '2') {
      const suit2 = `${c.suit}2`;
      if (unseen.some(u => u.id === suit2)) {
        // Only if trickNo === 0 AND hand.length === 1 is Same-2 impossible; if hand.length > 1 or trickNo > 0, unseen '2' might win unless void known
        if (trickNo > 0 || hand.length > 1) {
          let canSameTwo = true;
          for (let i = 0; i < otherSeats.length; i++) {
            const s = otherSeats[i];
            if (oppHandCounts[i] === 0) continue;
            if (voids?.[s]?.[c.suit]) { canSameTwo = false; break; }
          }
          if (canSameTwo) return false;
        }
      }
    } else if (contract.suit !== c.suit) {
      // Side suit '2' is never guaranteed against unseen higher cards of its suit if voids/trumps are possible
      if (unseen.some(u => u.suit === c.suit && RANKS.indexOf(u.rank) > 0)) return false;
    }

    for (const u of unseen) {
      if (u.rank === '2' && u.suit === c.suit && c.rank !== '2') continue;
      const powerC = cardPower(contract, 1, c, [{ seat: 0, card: c }]);
      const powerU = cardPower(contract, 1, u, [{ seat: 1, card: u }]);
      if (powerU > powerC) return false;
    }
  }

  const pointsArr = Array.isArray(points) && points.length >= 5 ? points : [0, 0, 0, 0, 0];
  const takenTotal = pointsArr.reduce((sum: number, pt: unknown) => sum + (Number(pt) || 0), 0);
  const kittyPts = Number(allianceKittyPoints) || 0;
  const remainingPoints = Math.max(0, 20 - takenTotal - kittyPts);
  const playerHandCounts = [0, 1, 2, 3, 4].map(i => {
    if (players?.[i] && players[i].handCount !== undefined) return Number(players[i].handCount);
    if (i === seat) return hand.length;
    const otherIdx = otherSeats.indexOf(i);
    return otherIdx >= 0 ? oppHandCounts[otherIdx] : 0;
  });
  return isPointsGuaranteedForDeclareWin({
    round: Number(ctx.round) || 1,
    mult: Number(ctx.mult) || 1,
    matchScores: Array.isArray(ctx.matchScores) ? ctx.matchScores : [],
    contract,
    seat,
    hand,
    points: pointsArr,
    allianceKittyPoints: kittyPts,
    remainingPoints,
    voids,
    playerHandCounts,
  });
}

// ==========================================
// Progressive, Information-Gathering Auction ("美しい立ち")
// ==========================================
export function computeNScore(hand: Card[], trump: BidSuit, params = defaultStrategy(), openKitty: Card[] = []): number {
  if (!Array.isArray(hand) || !hand.length) return 0;
  const effectiveHand = openKitty.length > 0 ? [...hand, ...openKitty] : hand;
  let expectedWins = 0;
  try {
    const a = analyzeHandForBid(hand, trump, { params, openKitty, _skipKittyOpt: true, sampleCount: 0 });
    expectedWins = a.bidOutcome?.napExpected || handStrength(effectiveHand) * 0.8;
  } catch { expectedWins = handStrength(effectiveHand) * 0.8; }
  const roles = getRoleCards(effectiveHand, trump);
  const sideAces = effectiveHand.filter(c => c.suit !== trump && c.rank === 'A' && c.id !== '♠A').length;
  const trumpCount = trump !== 'NT' ? effectiveHand.filter(c => c.suit === trump).length : 0;
  let runBonus = 0;
  for (const suit of SUITS) {
    if (suit === trump) continue;
    const myCards = effectiveHand.filter(c => c.suit === suit).sort((a, b) => RANKS.indexOf(b.rank) - RANKS.indexOf(a.rank));
    if (myCards.length < 3) continue;
    let consecutive = 0;
    for (let i = 0; i < myCards.length; i++) { if (myCards[i].rank === RANKS[RANKS.length - 1 - i]) consecutive++; else break; }
    if (consecutive >= 5) runBonus = Math.max(runBonus, 6.0);
    else if (consecutive >= 4) runBonus = Math.max(runBonus, 4.0);
    else if (consecutive >= 3) runBonus = Math.max(runBonus, 2.0);
  }
  return 1.2 * expectedWins + 2.5 * roles.count + 1.5 * sideAces + 0.6 * trumpCount + 1.0 * runBonus;
}

export function computeDScore(hand: Card[], declaredSuit: BidSuit): number {
  if (!Array.isArray(hand) || !hand.length) return 0;
  let dScore = 0;
  const hasMighty = hand.some(c => c.id === '♠A');
  const hasTrumpJ = declaredSuit !== 'NT' && hand.some(c => c.rank === 'J' && c.suit === declaredSuit);
  const sameColor = declaredSuit !== 'NT' ? sameColorSuitOf(declaredSuit) : null;
  const hasSameColorJ = !!sameColor && hand.some(c => c.rank === 'J' && c.suit === sameColor);
  if (hasMighty) dScore += 4.0;
  if (hasTrumpJ) dScore += 3.5;
  if (hasSameColorJ) dScore += 3.0;
  dScore += hand.filter(c => c.suit !== declaredSuit && c.rank === 'A' && c.id !== '♠A').length * 1.5;
  dScore += hand.filter(c => c.suit !== declaredSuit && c.rank === '2').length * 1.0;
  const declaredSuitCount = hand.filter(c => c.suit === declaredSuit).length;
  if (declaredSuit !== 'NT') {
    if (declaredSuitCount === 0) dScore += 3.0;
    else if (declaredSuitCount === 1) dScore += 2.0;
    else if (declaredSuitCount === 2) dScore += 1.0;
  }
  for (const suit of SUITS) {
    if (suit === declaredSuit) continue;
    const suitCards = hand.filter(c => c.suit === suit);
    const hasAce = suitCards.some(c => c.rank === 'A');
    const hasKing = suitCards.some(c => c.rank === 'K');
    if (hasAce && hasKing) dScore += 3.0;
    else if (hasAce) dScore += 1.5;
    else if (hasKing) dScore += 0.5;
  }
  return dScore;
}

export function computeDPoints(hand: Card[], declaredSuit: BidSuit): number {
  if (!Array.isArray(hand) || !hand.length) return 0;
  let dPoints = 0;
  if (hand.some(c => c.id === '♠A')) dPoints += 2.0;
  if (declaredSuit !== 'NT' && hand.some(c => c.rank === 'J' && c.suit === declaredSuit)) dPoints += 2.0;
  if (declaredSuit !== 'NT' && hand.some(c => c.rank === 'J' && c.suit === sameColorSuitOf(declaredSuit))) dPoints += 2.0;
  dPoints += hand.filter(c => c.suit !== declaredSuit && c.rank === 'A' && c.id !== '♠A').length * 1.0;
  const trumpCards = declaredSuit !== 'NT' ? hand.filter(c => c.suit === declaredSuit) : [];
  dPoints += trumpCards.filter(c => !['A', 'K', 'J'].includes(c.rank)).length * 0.8;
  const declaredSuitCount = hand.filter(c => c.suit === declaredSuit).length;
  if (declaredSuit !== 'NT') {
    if (declaredSuitCount === 0) dPoints += 1.0;
    else if (declaredSuitCount === 1) dPoints += 0.7;
    else if (declaredSuitCount === 2) dPoints += 0.4;
  }
  dPoints += hand.filter(c => ['10', 'Q'].includes(c.rank) && !isRoleJ(c, { suit: declaredSuit })).length * 0.3;
  return dPoints;
}

export function determineRole(hand: Card[], params = defaultStrategy(), openKitty: Card[] = []) {
  const suitCandidates: Array<{ suit: BidSuit; nScore: number; ownNScore: number }> = [...SUITS, 'NT' as BidSuit]
    .map(suit => {
      const ownNScore = computeNScore(hand, suit, params, []);
      if (!openKitty || openKitty.length === 0) {
        return { suit, nScore: ownNScore, ownNScore };
      }
      const rawKittyScore = computeNScore(hand, suit, params, openKitty);
      const rawGain = Math.max(0, rawKittyScore - ownNScore);
      const ownRoles = getRoleCards(hand, suit).count;
      const ownSuitLen = suit === 'NT' ? 0 : hand.filter(c => c.suit === suit).length;
      const ownAces = hand.filter(c => c.rank === 'A').length;
      // Only let openKitty boost nScore strongly when own 10 cards already have real synergy in this suit,
      // and subtract the average 2-card discard cost so all 5 players aren't inflated into NAP at once.
      const hasOwnFoundation = ownRoles >= 1 || ownSuitLen >= 3 || (suit === 'NT' && ownAces >= 2);
      const maxGainCap = hasOwnFoundation ? 5.2 : 2.6;
      const discardTax = 1.6;
      const adjScore = ownNScore + Math.max(0, Math.min(rawGain, maxGainCap) - discardTax);
      return { suit, nScore: adjScore, ownNScore };
    });
  const rankedSuits = suitCandidates.sort((a, b) => b.nScore - a.nScore);
  const bestSuit = rankedSuits[0];
  const nScore = bestSuit.nScore;
  const dScores = [...SUITS, 'NT' as BidSuit].map(s => computeDScore(hand, s));
  const dPointsList = [...SUITS, 'NT' as BidSuit].map(s => computeDPoints(hand, s));
  const maxDScore = Math.max(...dScores);
  const maxDPoints = Math.max(...dPointsList);
  const effectiveHand = openKitty.length > 0 ? [...hand, ...openKitty] : hand;
  const bestRoles = getRoleCards(effectiveHand, bestSuit.suit).count;
  const ownBestRoles = getRoleCards(hand, bestSuit.suit).count;
  const kittyOffset = openKitty.length > 0 ? 1.5 : 0;
  const t1 = (params.napRoleThreshold1 ?? 22) + kittyOffset;
  const t2 = (params.napRoleThreshold2 ?? 17) + kittyOffset;
  const t3 = (params.napRoleThreshold3 ?? 13) + kittyOffset;
  const dt1 = params.deputyRoleThreshold1 ?? 12;
  const dt2 = params.deputyRoleThreshold2 ?? 8;
  const dt3 = params.deputyRoleThreshold3 ?? 5;
  // Strong Napoleon hands must NOT be demoted to DEPUTY merely because holding ♠A/Jacks boosts dScore
  if (nScore >= t1) return { role: 'NAP' as const, nScore, dScore: maxDScore, dPoints: maxDPoints, bestSuit: bestSuit.suit, topSuits: rankedSuits.slice(0, 3).map(x => x.suit), reason: '3役級' };
  if (nScore >= t2 || (nScore >= t3 + 1.5 && (ownBestRoles >= 2 || (bestRoles >= 2 && bestSuit.ownNScore >= 13.5)))) {
    return { role: 'NAP' as const, nScore, dScore: maxDScore, dPoints: maxDPoints, bestSuit: bestSuit.suit, topSuits: rankedSuits.slice(0, 3).map(x => x.suit), reason: '2役級' };
  }
  if (nScore >= t3 && maxDScore < dt1) return { role: 'NAP' as const, nScore, dScore: maxDScore, dPoints: maxDPoints, bestSuit: bestSuit.suit, topSuits: rankedSuits.slice(0, 3).map(x => x.suit), reason: '1役級' };
  if (maxDScore >= dt1) return { role: 'DEPUTY' as const, nScore, dScore: maxDScore, dPoints: maxDPoints, bestSuit: bestSuit.suit, topSuits: rankedSuits.slice(0, 3).map(x => x.suit), reason: '指名必須級' };
  if (maxDScore >= dt2) return { role: 'DEPUTY' as const, nScore, dScore: maxDScore, dPoints: maxDPoints, bestSuit: bestSuit.suit, topSuits: rankedSuits.slice(0, 3).map(x => x.suit), reason: '副官十分' };
  if (maxDScore >= dt3 && nScore < t3) return { role: 'DEPUTY' as const, nScore, dScore: maxDScore, dPoints: maxDPoints, bestSuit: bestSuit.suit, topSuits: rankedSuits.slice(0, 3).map(x => x.suit), reason: '副官候補' };
  return { role: 'ALLIANCE' as const, nScore, dScore: maxDScore, dPoints: maxDPoints, bestSuit: bestSuit.suit, topSuits: rankedSuits.slice(0, 3).map(x => x.suit), reason: '不適' };
}

export function inferIntentFromBid(prevBid: any, newBid: any, params = defaultStrategy()) {
  if (!prevBid || !newBid || newBid.num < 13) return { intent: 'UNKNOWN', strength: 0 };
  if (prevBid.suit !== 'NT' && newBid.suit === 'NT') {
    if (newBid.num === prevBid.num) {
      return { intent: 'S4', strength: params.sameSuitRaiseBonus ?? 1.0, suit: 'NT' as BidSuit, num: newBid.num, reason: 'NTサポート' };
    }
    return { intent: 'C2', strength: params.crossColorCompeteBonus ?? 0.3, suit: 'NT' as BidSuit, num: newBid.num, reason: 'NT競合ジャンプ' };
  }
  if (prevBid.suit === newBid.suit && newBid.suit !== 'NT') {
    if (newBid.num === prevBid.num) {
      return { intent: 'S1', strength: params.sameSuitRaiseBonus ?? 1.0, suit: newBid.suit, num: newBid.num, reason: '同スート同枚数アピール支援' };
    }
    if (newBid.num === prevBid.num + 1) {
      return { intent: 'S1', strength: params.sameSuitRaiseBonus ?? 1.0, suit: newBid.suit, num: newBid.num, reason: '同スート＋1支援' };
    }
    if (newBid.num > prevBid.num + 1) {
      return { intent: 'C2', strength: params.crossColorCompeteBonus ?? 0.3, suit: newBid.suit, num: newBid.num, reason: '同スート大幅上げ(奪取)' };
    }
  }
  if (prevBid.suit !== newBid.suit && isSameColorSuit(prevBid.suit, newBid.suit)) {
    if (newBid.num === prevBid.num + 1) return { intent: 'S3', strength: params.sameColorSupportBonus ?? 0.8, suit: newBid.suit, num: newBid.num, reason: '同色＋1支援' };
    if (newBid.num === prevBid.num) return { intent: 'S2', strength: params.sameColorSameBidBonus ?? 0.5, suit: newBid.suit, num: newBid.num, reason: '同色同枚数' };
    return { intent: 'C2', strength: params.crossColorCompeteBonus ?? 0.3, suit: newBid.suit, num: newBid.num, reason: '同色大幅上げ(奪取)' };
  }
  if (prevBid.suit !== newBid.suit && !isSameColorSuit(prevBid.suit, newBid.suit)) {
    if (newBid.num > prevBid.num) return { intent: 'C2', strength: params.crossColorCompeteBonus ?? 0.3, suit: newBid.suit, num: newBid.num, reason: '非同色＋枚数上げ' };
    return { intent: 'C1', strength: params.crossColorCompeteBonus ?? 0.3, suit: newBid.suit, num: newBid.num, reason: '非同色同枚数' };
  }
  if (prevBid.suit === 'NT' && newBid.suit === 'NT' && newBid.num > prevBid.num) {
    if (newBid.num === prevBid.num + 1) {
      return { intent: 'S4', strength: params.sameSuitRaiseBonus ?? 1.0, suit: 'NT' as BidSuit, num: newBid.num, reason: 'NT＋1サポート' };
    }
    return { intent: 'C2', strength: params.crossColorCompeteBonus ?? 0.3, suit: 'NT' as BidSuit, num: newBid.num, reason: 'NT大幅上げ(奪取)' };
  }
  return { intent: 'UNKNOWN', strength: 0 };
}

export function estimateDeputyDPoints(receivedSignals: any[]): number {
  if (!Array.isArray(receivedSignals) || !receivedSignals.length) return 0;
  const latest = receivedSignals[receivedSignals.length - 1];
  const baseDPoints: Record<string, number> = { S1: 8, S2: 7, S3: 10, S4: 9, C1: 2, C2: 3 };
  return baseDPoints[latest.intent || latest.type] || 0;
}

export function computeSupportLimit(hand: Card[], napSuit: BidSuit, params = defaultStrategy()): number {
  let expectedWins = 0;
  try {
    const a = analyzeHandForBid(hand, napSuit, { params, sampleCount: 0 });
    expectedWins = a.bidOutcome?.napExpected || handStrength(hand);
  } catch { expectedWins = handStrength(hand); }
  const dPts = computeDPoints(hand, napSuit);
  const dSc = computeDScore(hand, napSuit);
  const roleBoost = dSc >= 12 ? 2 : (dSc >= 9 ? 1 : 0);
  const supportPower = Math.floor(Math.max(expectedWins * 0.5, dPts * 0.65 + roleBoost));
  return Math.min(18, Math.max(13, 12 + supportPower));
}

function sampleVirtualHand(rng: () => number): Card[] {
  const deck: Card[] = [];
  for (const s of SUITS) for (const r of RANKS) deck.push({ suit: s, rank: r, id: `${s}${r}` });
  const r = rng || Math.random;
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck.slice(0, 10);
}

function archetypeRank(arch: string): number {
  return ({ ROLE_OVERWHELM: 6, TRUMP_DOMINANT: 5, SIDE_ACE_HEAVY: 4, RUN_SUIT: 3, BALANCED: 2, WEAK: 1 } as Record<string, number>)[arch] || 0;
}

function predictOpponentMaxBidFromHand(hand: Card[], params: StrategyParams) {
  let bestArch = 'WEAK';
  let bestSuit: BidSuit = '♠';
  for (const suit of SUITS) {
    const arch = classifyHandArchetype(hand, suit, params);
    if (archetypeRank(arch) > archetypeRank(bestArch)) { bestArch = arch; bestSuit = suit; }
  }
  const ranges: Record<string, [number, number]> = {
    ROLE_OVERWHELM: [17, 20], TRUMP_DOMINANT: [15, 19], SIDE_ACE_HEAVY: [14, 17],
    RUN_SUIT: [14, 16], BALANCED: [13, 15], WEAK: [0, 13],
  };
  const [min, max] = ranges[bestArch] || [13, 15];
  const ratio = Math.min(1, Math.max(0, (handStrength(hand) - 3) / 5));
  return { maxBid: Math.min(20, Math.max(13, Math.round(min + (max - min) * ratio))), suit: bestSuit };
}

function estimateOpponentMaxBids(mySeat: number, bidHistory: any[], currentHigh: any, params: StrategyParams, nSamples = 20) {
  const rng = makeRng(hashSeed(mySeat, (bidHistory || []).length, currentHigh?.num || 0));
  const opponents = [0, 1, 2, 3, 4].filter(s => s !== mySeat);
  const results: Record<number, any> = {};
  for (const oppSeat of opponents) {
    const theirBids = (bidHistory || []).filter(b => b.seat === oppSeat && (b.num || 0) >= 13);
    const passed = (bidHistory || []).some(b => b.seat === oppSeat && (b.num || 0) === 0);
    if (theirBids.length > 0) {
      const knownMax = Math.max(...theirBids.map(b => b.num));
      results[oppSeat] = { expectedMaxBid: knownMax + 1, p90MaxBid: Math.min(20, knownMax + 2), p10MaxBid: knownMax, knownMaxBid: knownMax, confident: true };
    } else if (passed) {
      results[oppSeat] = { expectedMaxBid: 12, p90MaxBid: 13, p10MaxBid: 12, knownMaxBid: 12, confident: true };
    } else {
      const s: number[] = [];
      for (let i = 0; i < nSamples; i++) s.push(predictOpponentMaxBidFromHand(sampleVirtualHand(rng), params).maxBid);
      s.sort((a, b) => a - b);
      results[oppSeat] = {
        expectedMaxBid: s[Math.floor(nSamples * 0.5)],
        p90MaxBid: s[Math.min(nSamples - 1, Math.floor(nSamples * 0.9))],
        p10MaxBid: s[Math.floor(nSamples * 0.1)],
        knownMaxBid: 13,
        confident: false,
      };
    }
  }
  return results;
}

function estimateAuctionWinProb(myBid: number, oppMaxBids: Record<number, any>): number {
  let pWin = 1;
  for (const k of Object.keys(oppMaxBids)) {
    const opp = oppMaxBids[Number(k)];
    if (opp.p90MaxBid > myBid) pWin *= (1 - Math.min(1, (opp.p90MaxBid - myBid) / 3) * 0.7);
  }
  return Math.max(0.05, pWin);
}

function estimateOpponentMakeProb(myBid: number, oppMaxBids: Record<number, any>): number {
  let expectedOppBid = myBid + 1;
  for (const k of Object.keys(oppMaxBids)) {
    const opp = oppMaxBids[Number(k)];
    if (opp.expectedMaxBid > myBid) expectedOppBid = Math.max(expectedOppBid, opp.expectedMaxBid);
  }
  return Math.min(0.60, Math.max(0.24, 0.56 - (expectedOppBid - 13) * 0.045));
}

function estimatePDeputyIfLose(myHand: Card[]): number {
  let pDeputy = 0.12;
  if (myHand.some(c => c.id === '♠A')) pDeputy += 0.22;
  const allJ = SUITS.filter(s => myHand.some(c => c.rank === 'J' && c.suit === s));
  if (allJ.length >= 2) pDeputy += 0.10; else if (allJ.length === 1) pDeputy += 0.05;
  if (myHand.filter(c => c.suit !== '♠' && c.rank === 'A' && c.id !== '♠A').length >= 2) pDeputy += 0.06;
  return Math.min(0.48, pDeputy);
}

function computeBidEVFull(
  bid: number,
  pMake: number,
  oppMaxBids: Record<number, any>,
  myHand: Card[],
  v2Ctx: V2BidRatingContext = {},
): number {
  const round = Math.max(1, Math.min(10, Math.round(Number(v2Ctx.round) || 1)));
  const mult = Math.max(1, Math.round(Number(v2Ctx.mult) || 1));
  const unit = (bid - 12) * mult * (round >= 10 ? 2 : 1);
  const pWin = estimateAuctionWinProb(bid, oppMaxBids);
  const napEV = 2 * unit * (2 * pMake - 1);
  const oppPMake = estimateOpponentMakeProb(bid, oppMaxBids);
  const pDeputy = estimatePDeputyIfLose(myHand);
  const deputyEV = unit * (2 * oppPMake - 1);
  const allianceEV = -unit * (2 * oppPMake - 1);
  return pWin * napEV + (1 - pWin) * (pDeputy * deputyEV + (1 - pDeputy) * allianceEV);
}

function computePassEV(
  currentHigh: any,
  oppMaxBids: Record<number, any>,
  myHand: Card[],
  v2Ctx: V2BidRatingContext = {},
): number {
  if (!currentHigh || currentHigh.num < 13) return -0.3;
  const round = Math.max(1, Math.min(10, Math.round(Number(v2Ctx.round) || 1)));
  const mult = Math.max(1, Math.round(Number(v2Ctx.mult) || 1));
  const unit = (currentHigh.num - 12) * mult * (round >= 10 ? 2 : 1);
  const oppPMake = estimateOpponentMakeProb(currentHigh.num, oppMaxBids);
  const pDeputy = estimatePDeputyIfLose(myHand);
  const deputyEV = unit * (2 * oppPMake - 1);
  const allianceEV = -unit * (2 * oppPMake - 1);
  const basePass = pDeputy * deputyEV + (1 - pDeputy) * allianceEV;
  const v2PassR = computeV2PassRatingEV(currentHigh.num, oppPMake, pDeputy, {
    ...v2Ctx,
    suit: (currentHigh.suit || '♠') as BidSuit,
  });
  return basePass * 0.72 + v2PassR * 0.28;
}

export function evaluateBidOptionsPrecise(
  hand: Card[],
  currentHigh: any,
  params: StrategyParams,
  bidHistory: any[],
  mySeat: number,
  openKitty: Card[],
  playedCards: any[],
  voids: any[],
  signals: any,
  v2Context: Omit<V2BidRatingContext, 'suit' | 'mySeat'> = {},
) {
  const currentHighNum = currentHigh?.num ?? 12;
  const currentHighSuit = currentHigh?.suit ?? '';
  const suitScores = [...SUITS, 'NT' as BidSuit].map(suit => ({
    suit,
    score: suit === 'NT' ? ntHandStrength(hand, params) : colorStrength(hand, suit, params),
  })).sort((a, b) => b.score - a.score);
  const topSuits = suitScores.slice(0, 3).map(x => x.suit);
  const suitPIMC: Record<string, any> = {};
  const rolloutFn = shouldUseRolloutForBid(params) ? grandmasterBidRolloutPlay : null;
  for (const suit of topSuits) {
    try {
      const a = analyzeHandForBid(hand, suit, {
        params, mySeat, bidHistory, openKitty, playedCards, voids,
        receivedSignals: Array.isArray(signals) ? signals : (signals?.received || []),
        playRolloutFn: rolloutFn,
      });
      suitPIMC[suit] = { pMake: a.bidOutcome?.pMake || {}, expectedWins: a.bidOutcome?.napExpected || 0 };
    } catch {}
  }
  const v2BaseCtx: V2BidRatingContext = { ...v2Context, mySeat };
  const oppMaxBids = estimateOpponentMaxBids(mySeat, bidHistory, currentHigh, params);
  const options: any[] = [];
  for (const suit of topSuits) {
    const pimc = suitPIMC[suit];
    if (!pimc) continue;
    const minBidForSuit = (currentHighNum >= 13 && SV[suit] > (SV[currentHighSuit] || 0))
      ? currentHighNum
      : Math.max(13, currentHighNum + 1);
    for (let bid = minBidForSuit; bid <= 20; bid++) {
      const pMake = pimc.pMake[bid] || 0;
      const winRateFloor = MIN_BID_WIN_RATE_FLOOR[bid] ?? 0.55;
      if (pMake < winRateFloor) continue;
      const baseEv = computeBidEVFull(bid, pMake, oppMaxBids, hand, v2BaseCtx);
      const rateEv = computeV2BidRatingEV(bid, pMake, { ...v2BaseCtx, suit }).ev;
      const ev = baseEv * 0.65 + rateEv * 0.35;
      const pWin = estimateAuctionWinProb(bid, oppMaxBids);
      options.push({ bid, suit, ev, baseEv, rateEv, pMake, pWin, pimc });
    }
  }
  const passEV = computePassEV(currentHigh, oppMaxBids, hand, v2BaseCtx);
  options.sort((a, b) => b.ev - a.ev);
  return { bestOption: options[0] || null, options, passEV, oppMaxBids, suitPIMC, topSuits };
}

/**
 * Extracts chronological auction intent signals (S1-S4 partner support / C1-C2 competition)
 * from the full round bidHistory WITHOUT dropping mySeat's prior bids, so an opener
 * accurately detects when another seat signals synergy in response to their 13 probe.
 */
export function extractReceivedSignals(
  bidHistory: any[],
  mySeat: number,
  round?: number,
  params = defaultStrategy(),
): any[] {
  const allRoundBids = (bidHistory || []).filter((b: any) => {
    if (!b || (b.num || 0) < 13) return false;
    if (round !== undefined && b.round !== undefined && b.round !== round) return false;
    return true;
  });
  const signals: any[] = [];
  let effectiveHigh = allRoundBids[0];
  for (let i = 1; i < allRoundBids.length; i++) {
    const prevB = effectiveHigh || allRoundBids[i - 1];
    const curB = allRoundBids[i];
    const isSignalOnly = Boolean(curB.signal || curB.action === 'signal' || curB.action === 'ROLE_APPEAL');
    const isSameSeatAppealCont = typeof prevB.seat === 'number' && curB.seat === prevB.seat;
    if (curB.seat !== mySeat && !isSameSeatAppealCont) {
      const sig = inferIntentFromBid(
        { num: prevB.num, suit: prevB.suit },
        { num: curB.num, suit: curB.suit },
        params,
      );
      if (sig && sig.intent !== 'UNKNOWN') {
        signals.push({
          ...sig,
          type: sig.intent,
          seat: curB.seat,
          from: curB.seat,
          targetSeat: prevB.seat,
          targetSuit: prevB.suit,
          num: curB.num,
        });
      }
    }
    if (!isSignalOnly) {
      effectiveHigh = curB;
    }
  }
  return signals;
}

/**
 * Progressive, Information-Gathering Auction Decision ("美しい立ち" + 探りの13立ち):
 * - Lowers the threshold for an initial 13 bid on an empty board so COM actively probes
 *   around the table to discover whether a partner has synergy (S1/S2/S3/S4).
 * - Any seat holding genuine support for the current bid (not only DEPUTY-classified hands)
 *   can send disciplined cooperation signals (S2 same-color at 13, S4 NT at 13-14, S1/S3 +1).
 * - If partner synergy arrives, the opener boosts its evaluation and continues cleanly;
 *   if no partner replies and an opponent overcalls in an unrelated color, weak probes pass.
 */
export function decideNextBid(
  hand: Card[],
  currentHigh: any,
  role: any,
  params = defaultStrategy(),
  signals: any[] = [],
  context: any = {},
) {
  const {
    bidHistory = [],
    mySeat = 0,
    openKitty = [],
    playedCards = [],
    voids = [{}, {}, {}, {}, {}],
    matchScores = null,
    round = 1,
    mult = 1,
    matchRatingRounds = [],
    minBid: contextMinBid = 13,
  } = context;

  const v2CtxBase: V2BidRatingContext = {
    round,
    mult,
    mySeat,
    matchScores,
    matchRatingRounds,
  };
  const myPeakEval = Array.isArray(matchRatingRounds) && matchRatingRounds.length > 0
    ? computePeakAxisEvaluation(matchRatingRounds)[mySeat]
    : null;
  const myCurPeakVal = myPeakEval?.peakValue ?? 12;

  const floorBid = Math.max(13, Number(contextMinBid) || (params.bidStartValue ?? 13));
  const roundBids = (bidHistory || []).filter((b: any) => {
    if (!b || (b.num || 0) < 13) return false;
    if (b.round !== undefined && b.round !== round) return false;
    return true;
  });
  const effectiveSignals = (Array.isArray(signals) && signals.length > 0)
    ? signals
    : extractReceivedSignals(roundBids, mySeat, round, params);

  // Rank top 3 candidate suits using hand + openKitty synergy so we never miss a strong alternate trump or NT
  const rankedSuits = [...SUITS, 'NT' as BidSuit]
    .map(suit => ({ suit, nScore: computeNScore(hand, suit, params, openKitty) }))
    .sort((a, b) => b.nScore - a.nScore);
  const candidateSuits: BidSuit[] = Array.from(new Set<BidSuit>([
    ...((role?.bestSuit && (SUITS.includes(role.bestSuit) || role.bestSuit === 'NT')) ? [role.bestSuit as BidSuit] : []),
    ...rankedSuits.slice(0, 3).map(x => x.suit),
  ])).slice(0, 3);

  const myPriorBids = roundBids.filter((b: any) => b.seat === mySeat);
  const myPriorSuits = new Set<BidSuit>(myPriorBids.map((b: any) => b.suit as BidSuit));
  const lastMyBid = myPriorBids.length > 0 ? myPriorBids[myPriorBids.length - 1] : null;
  const roleAppeals = extractAuctionRoleAppeals(roundBids, mySeat, round);
  const heldJackSuits: Suit[] = (['♣', '♦', '♥', '♠'] as Suit[]).filter(s => hand.some(c => c.id === `${s}J`));
  const hasMightyCard = hand.some(c => c.id === '♠A');
  const appealRoleCount = heldJackSuits.length + (hasMightyCard ? 1 : 0);

  const twoRoleAuctionAppeal = resolveBooleanSwitch({ params, ...(context || {}) }, '__TWO_ROLE_AUCTION_APPEAL', true);

  const planRoleAppealSequence = (
    targetSuitBase: BidSuit,
    baseProper: number,
    allowNtUpgrade: boolean,
    highCtxForEval: any,
  ): { finalSuit: BidSuit; finalProper: number; sequence: BidSuit[] } => {
    let finalSuit: BidSuit = targetSuitBase;
    let finalProper = Math.max(floorBid, baseProper);

    // Role-card auction appeals require holding 2+ role cards (e.g. two Jacks or Mighty + Jack).
    // Never initiate a single-Jack appeal sequence (e.g. thick ♦ + lone ♥J must not stand ♥ alone).
    if (!twoRoleAuctionAppeal || floorBid !== 13 || appealRoleCount < 2) {
      return { finalSuit, finalProper, sequence: [finalSuit] };
    }

    const evalSuitPb = (s: BidSuit) => {
      try {
        const res = computeProperBid(
          hand, s, params, mySeat, effectiveSignals, matchScores, openKitty, playedCards, voids, roundBids, round, highCtxForEval,
          { skipPlan: true, useRollout: false, mult, matchRatingRounds },
        );
        return {
          pb: res.properBid >= 13 ? res.properBid : 0,
          p13: res.analysis?.bidOutcome?.pMake?.[13] ?? 0,
        };
      } catch {
        return { pb: 0, p13: 0 };
      }
    };

    if (finalSuit !== 'NT' && hasMightyCard && heldJackSuits.length >= 1 && allowNtUpgrade) {
      const ntInfo = evalSuitPb('NT');
      const ntControls = countNTControlCards(hand, playedCards);
      const effForNt = openKitty.length === 2 ? [...hand, ...openKitty] : hand;
      const effSideAces = effForNt.filter(c => c.rank === 'A' && c.id !== '♠A').length;
      const effNtControls = countNTControlCards(effForNt, playedCards);
      const effStopperSuits = SUITS.filter(suit => {
        const sc = effForNt.filter(c => c.suit === suit);
        return sc.some(c => c.rank === 'A') || (sc.some(c => c.rank === 'K') && (sc.length >= 2 || sc.some(c => c.rank === 'Q')));
      }).length;
      const ntPlayableStructural =
        (effSideAces >= 2 && effNtControls >= 3) ||
        (effSideAces >= 1 && heldJackSuits.length >= 2 && effStopperSuits >= 3) ||
        (effNtControls >= 2 && effStopperSuits >= 3 && finalProper <= 16);
      const ntStrongEnough =
        ntInfo.pb >= 13 &&
        (
          (ntControls >= 2 && (ntInfo.pb >= 14 || finalProper - ntInfo.pb <= 4)) ||
          (heldJackSuits.length >= 2 && ntInfo.p13 >= 0.28 && finalProper - ntInfo.pb <= 4) ||
          (heldJackSuits.length === 1 && ntInfo.pb >= finalProper) ||
          ntPlayableStructural
        );
      if (ntStrongEnough) {
        finalSuit = 'NT';
        finalProper = Math.max(finalProper, ntInfo.pb);
      }
    } else if (finalSuit === '♣' && heldJackSuits.includes('♣') && heldJackSuits.includes('♠')) {
      const spInfo = evalSuitPb('♠');
      if (spInfo.pb >= 13 && finalProper - spInfo.pb <= 1) {
        finalSuit = '♠';
        finalProper = Math.max(finalProper, spInfo.pb);
      }
    } else if (finalSuit === '♦' && heldJackSuits.includes('♦') && heldJackSuits.includes('♥')) {
      const htInfo = evalSuitPb('♥');
      if (htInfo.pb >= 13 && finalProper - htInfo.pb <= 1) {
        finalSuit = '♥';
        finalProper = Math.max(finalProper, htInfo.pb);
      }
    }

    const prefixJacks = heldJackSuits.filter(j => SV[j] < SV[finalSuit]);
    return { finalSuit, finalProper, sequence: [...prefixJacks, finalSuit] };
  };

  const countPartnerSignalsForSuit = (targetSuit: BidSuit): number => {
    const allySeats = new Set<number>();
    for (const s of effectiveSignals) {
      const code = s.intent || s.type;
      if (!['S1', 'S2', 'S3', 'S4'].includes(code)) continue;
      const targetSeat = typeof s.targetSeat === 'number' ? s.targetSeat : -1;
      const matchesMyTarget =
        myPriorBids.length === 0 ||
        targetSeat < 0 ||
        targetSeat === mySeat ||
        Boolean(s.targetSuit && myPriorSuits.has(s.targetSuit));
      if (!matchesMyTarget) continue;

      const senderSeat = typeof s.seat === 'number' ? s.seat : -1;
      if (senderSeat >= 0 && targetSuit !== 'NT') {
        const senderPriorOpposite = roundBids.some(
          (b: any) =>
            b.seat === senderSeat &&
            (b.num || 0) >= 13 &&
            b.num <= (s.num || 99) &&
            b.suit !== 'NT' &&
            b.suit !== targetSuit &&
            !isSameColorSuit(b.suit, targetSuit),
        );
        if (senderPriorOpposite) continue;
      }

      const s4Matches =
        code === 'S4' &&
        (targetSuit === 'NT' ||
          Boolean(
            s.targetSuit &&
            (s.targetSuit === targetSuit || isSameColorSuit(s.targetSuit, targetSuit)),
          ));
      const matchesColor =
        s4Matches ||
        s.suit === targetSuit ||
        (s.suit && targetSuit !== 'NT' && isSameColorSuit(s.suit, targetSuit)) ||
        (s.targetSuit && targetSuit !== 'NT' && (s.targetSuit === targetSuit || isSameColorSuit(s.targetSuit, targetSuit)));
      if (matchesColor) {
        allySeats.add(senderSeat >= 0 ? senderSeat : allySeats.size + 10);
      }
    }
    return allySeats.size;
  };

  const effHandWithOpen = openKitty.length === 2 ? [...hand, ...openKitty] : hand;
  const getOwnSuitLen = (s: BidSuit): number =>
    s === 'NT' ? 0 : hand.filter(c => c.suit === s).length;
  const getEffSuitLen = (s: BidSuit): number =>
    s === 'NT' ? 0 : effHandWithOpen.filter(c => c.suit === s).length;
  const isThinUnplayableTrump = (s: BidSuit): boolean => {
    if (s === 'NT') {
      if (tournamentDesperateTrail) return false;
      const effAces = effHandWithOpen.filter(c => c.rank === 'A').length;
      const effNtCtrl = countNTControlCards(effHandWithOpen, playedCards);
      return effAces <= 1 && effNtCtrl < 2;
    }
    const ownLen = getOwnSuitLen(s);
    const effLen = getEffSuitLen(s);
    const sameColorAlt = sameColorSuitOf(s);
    const thickAltSameColor = getOwnSuitLen(sameColorAlt) >= 4 && ownLen <= 2;
    return thickAltSameColor || (ownLen <= 1 && effLen <= 2) || (effLen < 3 && ownLen <= 2);
  };

  const evaluateBestSuitBid = (highCtx: any) => {
    let best: { suit: BidSuit; properBid: number; safeBid: number; pMakeFloor: number; ev: number; nScore: number } | null = null;
    for (let idx = 0; idx < candidateSuits.length; idx++) {
      const s = candidateSuits[idx];
      if (isThinUnplayableTrump(s)) continue;
      try {
        const res = computeProperBid(
          hand, s, params, mySeat, effectiveSignals, matchScores, openKitty, playedCards, voids, roundBids, round, highCtx,
          { skipPlan: true, useRollout: idx < 2 && shouldUseRolloutForBid(params), mult, matchRatingRounds },
        );
        const pb = res.properBid >= 13 ? res.properBid : 0;
        const pMakeFloor = res.analysis?.bidOutcome?.pMake?.[floorBid] ?? 0;
        const ev = res.strategy?.bestBidEV ?? -9;
        const nScore = rankedSuits.find(x => x.suit === s)?.nScore ?? 0;
        const cand = { suit: s, properBid: pb, safeBid: res.analysis?.bidOutcome?.safeBid ?? 12, pMakeFloor, ev, nScore };
        if (
          !best ||
          cand.properBid > best.properBid ||
          (cand.properBid === best.properBid && (cand.ev > best.ev + 0.05 || (Math.abs(cand.ev - best.ev) <= 0.05 && cand.nScore > best.nScore)))
        ) {
          best = cand;
        }
      } catch {}
    }
    return best;
  };

  // Tournament match-score & late-round posture adjustment (All-Last / lead protection vs comeback & Peak catch-up)
  let tournamentLeadProtect = false;
  let tournamentDesperateTrail = false;
  const needLatePeakCatchup = round >= 8 && myCurPeakVal <= 12;
  if (Array.isArray(matchScores) && matchScores.length === 5 && round >= 8) {
    const myScore = matchScores[mySeat] ?? 0;
    const sortedOthers = matchScores.filter((_, i) => i !== mySeat).sort((a, b) => b - a);
    const topOther = sortedOthers[0] ?? 0;
    const higherSeats = matchScores.filter((s, i) => i !== mySeat && s > myScore).length;
    const leadMargin = myScore - topOther;
    const closeBelowGap = higherSeats > 0
      ? Math.min(...matchScores.filter((s, i) => i !== mySeat && s > myScore).map(s => s - myScore))
      : Infinity;
    if ((round >= 9 && leadMargin >= 40) || (round >= 10 && higherSeats === 0 && leadMargin >= 12)) {
      tournamentLeadProtect = true;
    } else if (
      topOther - myScore >= 40 ||
      (round >= 10 && (higherSeats === 4 || topOther - myScore >= 30 || closeBelowGap <= 8 * Math.max(1, mult)))
    ) {
      tournamentDesperateTrail = true;
    }
  }

  // Empty board (nobody has bid >= 13 yet)
  if (!currentHigh || (currentHigh.num || 0) < 13) {
    const best = evaluateBestSuitBid(null);
    if (best) {
      // Standard strong open (protecting big late-round lead avoids marginal opens; desperate trail or Peak 12 catch-up widens slightly)
      const openPMakeReq = tournamentLeadProtect
        ? 0.48
        : tournamentDesperateTrail
          ? 0.28
          : needLatePeakCatchup
            ? 0.31
            : 0.34;
      const allowsFallbackNapOpen =
        role?.role === 'NAP' &&
        best.pMakeFloor >= openPMakeReq &&
        (floorBid <= 14 || tournamentDesperateTrail || best.pMakeFloor >= (MIN_BID_WIN_RATE_FLOOR[floorBid] ?? 0.46));
      if (best.properBid >= floorBid || allowsFallbackNapOpen) {
        let initBid = floorBid;
        let chosenSuit = best.suit;
        let effectiveProper = Math.max(best.properBid, initBid);
        let openedWithPowerJump = false;

        // When openKitty is visible on an opening hand, verify top-2 suits with Grandmaster rollout:
        //  1) Allow a stronger second suit (including NT20 > Trump20 Peak edge) to overtake,
        //  2) Veto suicidal lottery opens on weak hands unless desperate All-Last,
        //  3) Jump cleanly on genuinely dominant 15-17 and exact-sweep 18-20 hands under exact v2 rating EV.
        if (openKitty.length === 2 && hand.length === 10 && !(params as any)?.disableBidRollout) {
          try {
            const topSuits: BidSuit[] = [best.suit];
            for (const cand of candidateSuits) {
              if (cand !== best.suit && !isThinUnplayableTrump(cand)) { topSuits.push(cand); break; }
            }
            const bidBudgetBase = params?.bidTimeBudgetMs ?? 900;
            const openPrimaryMs = Math.max(36, Math.min(150, Math.round(bidBudgetBase * 0.105)));
            const openAltMs = Math.max(28, Math.min(115, Math.round(bidBudgetBase * 0.08)));
            let bestVerify = verifyBidWithGrandmasterRollout(hand, openKitty, topSuits[0], openPrimaryMs, 0, v2CtxBase);
            if (bestVerify.rateSafeCeiling > effectiveProper && bestVerify.samples >= 8) {
              effectiveProper = Math.min(20, Math.max(effectiveProper, bestVerify.rateSafeCeiling));
            }
            if (topSuits.length > 1) {
              const altVerify = verifyBidWithGrandmasterRollout(hand, openKitty, topSuits[1], openAltMs, 0, v2CtxBase);
              const curOpenP = bestVerify.pMake[initBid] ?? 0;
              const altOpenP = altVerify.pMake[initBid] ?? 0;
              if (
                altVerify.samples >= 8 &&
                (altVerify.rateSafeCeiling >= bestVerify.rateSafeCeiling + 1 ||
                  (altVerify.rateSafeCeiling === bestVerify.rateSafeCeiling && altVerify.bestRateEv > bestVerify.bestRateEv + 0.8) ||
                  (curOpenP < 0.40 && altOpenP >= curOpenP + 0.12 && altVerify.meanNapPts >= bestVerify.meanNapPts + 0.6))
              ) {
                chosenSuit = topSuits[1];
                effectiveProper = Math.max(initBid, altVerify.rateSafeCeiling);
                bestVerify = altVerify;
              }
            }

            if (bestVerify.samples >= 8 && !tournamentDesperateTrail) {
              const empOpenP = bestVerify.pMake[initBid] ?? 0;
              const minOpenP = tournamentLeadProtect
                ? Math.max(0.48, (MIN_BID_WIN_RATE_FLOOR[initBid] ?? 0.42))
                : (initBid >= 15
                    ? (MIN_BID_WIN_RATE_FLOOR[initBid] ?? 0.46) * 0.94
                    : (role?.role === 'NAP' ? (needLatePeakCatchup ? 0.34 : 0.37) : 0.43));
              if (empOpenP < minOpenP && bestVerify.rateSafeCeiling < initBid) {
                return {
                  type: 'PASS',
                  num: 0,
                  suit: '',
                  intent: 'PASS',
                  properBid: Math.max(12, bestVerify.rateSafeCeiling),
                  reason: `初期立ちロールアウト検証で見送り(${initBid}${chosenSuit}: 勝率${Math.round(empOpenP * 100)}%)`,
                };
              }
            }

            // Direct monster jump-open ONLY for exact 18-20 10-trick sweep hands;
            // all 13-17 hands open progressively at floorBid (13) first so teammates can respond (13 -> 14 -> 15).
            if (bestVerify.samples >= 8 && (effectiveProper >= 18 || bestVerify.rateSafeCeiling >= 18) && !tournamentLeadProtect) {
              const baseP = bestVerify.pMake[initBid] ?? 0;
              let bestOpenNum = initBid;
              let bestOpenEv = computeV2BidRatingEV(initBid, baseP, { ...v2CtxBase, suit: chosenSuit }).ev;
              const minOpenScan = Math.max(18, initBid + 1);
              const maxOpenScan = Math.min(20, Math.max(effectiveProper, bestVerify.rateSafeCeiling));
              for (let n = minOpenScan; n <= maxOpenScan; n++) {
                const pN = bestVerify.pMake[n] ?? 0;
                const kf = bestVerify.kittyFacesByBid?.[n] ?? 0;
                const matchesExactSweepKitty = (n === 20 && kf === 0) || (n === 19 && kf === 1) || (n === 18 && kf === 2);
                if (!matchesExactSweepKitty || pN < 0.66) continue;
                const evN = computeV2BidRatingEV(n, pN, { ...v2CtxBase, suit: chosenSuit }).ev;
                if (evN > bestOpenEv + 0.45) {
                  bestOpenEv = evN;
                  bestOpenNum = n;
                }
              }
              if (bestOpenNum > initBid) {
                initBid = bestOpenNum;
                effectiveProper = Math.max(effectiveProper, bestOpenNum);
                openedWithPowerJump = true;
              }
            }
          } catch {}
        }

        const plannedOpen = (!openedWithPowerJump && initBid === 13 && myPriorBids.length === 0)
          ? planRoleAppealSequence(chosenSuit, effectiveProper, true, null)
          : { finalSuit: chosenSuit, finalProper: effectiveProper, sequence: [chosenSuit] };

        if (plannedOpen.sequence.length >= 2 && !openedWithPowerJump && initBid === 13 && myPriorBids.length === 0) {
          return {
            type: 'BID',
            num: 13,
            suit: plannedOpen.sequence[0],
            intent: 'ROLE_APPEAL',
            properBid: Math.max(13, plannedOpen.finalProper),
            reason: `役札アピール開始: ${plannedOpen.sequence.join('→')} の順で宣言`,
          };
        }

        return {
          type: 'BID',
          num: initBid,
          suit: chosenSuit,
          intent: openedWithPowerJump ? 'POWER_JUMP' : 'OPEN',
          properBid: effectiveProper,
          reason: openedWithPowerJump
            ? `超強手ジャンプ立ち: 実戦検証(${effectiveProper})に基づき ${initBid}${chosenSuit} で直接宣言`
            : `美しい立ち: 適正値(${effectiveProper})を見据え ${initBid}${chosenSuit} から開始`,
        };
      }

      // Exploratory low-threshold 13 probe ("探りの13立ち") — requires real role/ace seed & rollout verification when kitty visible
      if (floorBid === 13 && !tournamentLeadProtect && !isThinUnplayableTrump(best.suit)) {
        const probeSuit = best.suit;
        const roleInfo = getRoleCards(hand, probeSuit);
        const suitLen = probeSuit === 'NT' ? 0 : hand.filter(c => c.suit === probeSuit).length;
        const aces = hand.filter(c => c.rank === 'A').length;
        const highCards = hand.filter(c => ['A', 'K', 'Q', 'J'].includes(c.rank)).length;
        const hasVisibleKitty = Array.isArray(openKitty) && openKitty.length === 2;
        const minProbeP = hasVisibleKitty
          ? (tournamentDesperateTrail ? 0.22 : 0.26)
          : 0;
        const roleSeed = roleInfo.count >= 1 && (suitLen >= 3 || aces >= 1 || highCards >= 3);
        const aceSeed = aces >= 2 && highCards >= 3;

        const hasSynergySeed =
          best.pMakeFloor >= (tournamentDesperateTrail ? 0.26 : 0.32) ||
          (best.pMakeFloor >= minProbeP && (roleSeed || aceSeed));

        if (hasSynergySeed) {
          let probeVerified = true;
          if (hasVisibleKitty && hand.length === 10 && !(params as any)?.disableBidRollout) {
            try {
              const pv = verifyBidWithGrandmasterRollout(hand, openKitty, probeSuit, 50, 13, v2CtxBase);
              if (pv.samples >= 8 && (pv.pMake[13] ?? 0) < (tournamentDesperateTrail ? 0.30 : 0.38) && pv.meanNapPts < 11.8) {
                probeVerified = false;
              }
            } catch {}
          }
          if (probeVerified) {
            const plannedProbe = myPriorBids.length === 0
              ? planRoleAppealSequence(probeSuit, 13, true, null)
              : { finalSuit: probeSuit, finalProper: 13, sequence: [probeSuit] };
            if (plannedProbe.sequence.length >= 2 && myPriorBids.length === 0) {
              return {
                type: 'BID',
                num: 13,
                suit: plannedProbe.sequence[0],
                intent: 'ROLE_APPEAL',
                properBid: Math.max(13, plannedProbe.finalProper),
                reason: `役札アピール開始(探り): ${plannedProbe.sequence.join('→')} の順で宣言`,
              };
            }
            return {
              type: 'BID',
              num: 13,
              suit: probeSuit,
              intent: 'PROBE',
              properBid: 13,
              reason: `探りの13立ち: ${probeSuit}で周囲の連携反応を確認`,
            };
          }
        }
      }
    }
    return { type: 'PASS', num: 0, suit: '', intent: 'PASS', reason: '初期宣言見送り（手札不足）' };
  }

  // Continue active multi-step ROLE_APPEAL chain cleanly before self-high PASS check
  const isMidRoleAppeal = !!(lastMyBid && (lastMyBid.intent === 'ROLE_APPEAL' || lastMyBid.action === 'ROLE_APPEAL'));
  if (twoRoleAuctionAppeal && isMidRoleAppeal && floorBid === 13 && currentHigh.num <= 13 && appealRoleCount >= 2) {
    const maxMySv = Math.max(...myPriorBids.map((b: any) => SV[b.suit] || 0));
    const bestCont = evaluateBestSuitBid(currentHigh.player === mySeat ? null : currentHigh);
    let contSuit: BidSuit | null = null;
    let contProper = 13;
    if (bestCont && bestCont.properBid >= 13 && SV[bestCont.suit] > maxMySv) {
      contSuit = bestCont.suit;
      contProper = bestCont.properBid;
    } else {
      const validHigherCandidates = [...candidateSuits, ...(hasMightyCard ? ['NT' as BidSuit] : []), ...heldJackSuits]
        .filter((s, idx, arr) => arr.indexOf(s) === idx && SV[s] > maxMySv);
      if (validHigherCandidates.length > 0) {
        const s4Eligible = currentHigh.player !== mySeat && hasMightyCard && countNTControlCards(hand, playedCards) >= 2;
        contSuit = (s4Eligible && SV['NT'] > maxMySv)
          ? 'NT'
          : validHigherCandidates[0];
        contProper = Math.max(13, bestCont?.properBid || 13);
      }
    }

    if (contSuit) {
      const planned = planRoleAppealSequence(contSuit, contProper, true, currentHigh.player === mySeat ? null : currentHigh);
      const remaining = planned.sequence.filter(s => SV[s] > maxMySv && !myPriorSuits.has(s));
      if (remaining.length > 0) {
        const nextSuit = remaining[0];
        const isFinalStep = remaining.length === 1;
        if (!isFinalStep) {
          if (classifyAuctionBid({ minBid: floorBid, high: currentHigh }, mySeat, 13, nextSuit, lastMyBid) !== 'invalid') {
            return {
              type: 'BID',
              num: 13,
              suit: nextSuit,
              intent: 'ROLE_APPEAL',
              properBid: Math.max(13, planned.finalProper),
              reason: `役札アピール継続: ${nextSuit}を経由して${planned.finalSuit}へ`,
            };
          }
        } else if (SV[nextSuit] > (SV[currentHigh.suit] || 0)) {
          const isS4Finish =
            currentHigh.player !== mySeat &&
            nextSuit === 'NT' &&
            (!bestCont || bestCont.properBid < 13);
          return {
            type: 'BID',
            num: 13,
            suit: nextSuit,
            intent: isS4Finish ? 'S4' : (currentHigh.player === mySeat ? 'OPEN' : 'STEP'),
            properBid: Math.max(13, planned.finalProper),
            reason: `役札アピール確定: ${nextSuit}で立ち宣言`,
          };
        }
      }
    }
  }

  // Do not bid over self!
  if (currentHigh.player === mySeat) {
    return { type: 'PASS', num: 0, suit: '', intent: 'PASS', reason: `最高宣言保持中(${currentHigh.num}${currentHigh.suit})` };
  }

  // Evaluate all top candidate suits for the cleanest legal overcall (boosted conservatively when real partner synergy arrives)
  type OvercallCand = { suit: BidSuit; num: number; properBid: number; ev: number; nScore: number; partnerBoosted: boolean };
  const overcallCandidates: OvercallCand[] = [];
  for (let idx = 0; idx < candidateSuits.length; idx++) {
    const s = candidateSuits[idx];
    try {
      const res = computeProperBid(
        hand, s, params, mySeat, effectiveSignals, matchScores, openKitty, playedCards, voids, roundBids, round, currentHigh,
        { skipPlan: true, useRollout: idx < 2 && shouldUseRolloutForBid(params), mult, matchRatingRounds },
      );
      let pb = res.properBid >= 13 ? res.properBid : 0;
      const partnerCount = countPartnerSignalsForSuit(s);
      const isMyColor = myPriorSuits.has(s) || Array.from(myPriorSuits).some(ps => ps !== 'NT' && s !== 'NT' && isSameColorSuit(ps, s));
      let partnerBoosted = false;

      // Conservative partner-confirmation ceiling check (no blind stepBoost stacking on already signal-adjusted properBid)
      if (partnerCount > 0 && isMyColor) {
        const pMakeMap: Record<number, number> = res.analysis?.bidOutcome?.pMake || {};
        const partnerPBoost = partnerCount >= 2 ? 0.07 : 0.04;
        const pMake14 = pMakeMap[14] ?? 0;
        const hasRealBase = pb >= 13 || pMake14 >= 0.40;
        if (hasRealBase) {
          let synergyCap = pb >= 13 ? pb : 13;
          for (let n = 14; n <= 20; n++) {
            const rawP = pMakeMap[n] ?? 0;
            if (n === 20 && rawP < 0.45) continue;
            const pN = rawP + (n === 20 ? 0.02 : partnerPBoost);
            const req = MIN_BID_WIN_RATE_FLOOR[n] ?? 0.55;
            if (pN >= req) synergyCap = Math.max(synergyCap, n);
          }
          const maxAllowed = pb >= 13 ? Math.min(20, pb + 1) : 14;
          const finalBoosted = Math.min(synergyCap, maxAllowed);
          if (finalBoosted > pb) {
            pb = finalBoosted;
            partnerBoosted = true;
          }
        }
      }

      const canSuitUpgrade = SV[s] > (SV[currentHigh.suit] || 0);
      const minLegalNum = canSuitUpgrade ? Math.max(floorBid, currentHigh.num) : Math.max(floorBid, currentHigh.num + 1);
      // Never make a standalone overcall in a thin/unplayable trump or 0-1 Ace NT
      if (!isMyColor && !partnerBoosted && isThinUnplayableTrump(s)) {
        continue;
      }
      // Guard against piling into an already-contested same color OR ignoring another seat's appealed role cards
      if (s !== 'NT') {
        const sameColorOfS = sameColorSuitOf(s);
        const rivalColorSeats = new Set(
          roundBids
            .filter((b: any) => b.seat !== mySeat && (b.num || 0) >= 13 && (b.suit === s || b.suit === sameColorOfS))
            .map((b: any) => b.seat),
        );
        const ownRolesS = getRoleCards(hand, s).count;
        const ownLenS = hand.filter(c => c.suit === s).length;
        if (!isMyColor && rivalColorSeats.size >= 2) {
          // Already >=2 other seats staked this color -> only contest with an undeniable powerhouse
          if (!(pb >= minLegalNum + 2 || (pb >= 16 && ownRolesS >= 2))) continue;
        } else if (!isMyColor && rivalColorSeats.size === 1) {
          // At least 1 rival already claimed this color -> avoid weak openKitty hijacks with barren own hands
          if (ownRolesS === 0 && ownLenS < 3 && pb <= minLegalNum) continue;
        }
        if (!isMyColor) {
          const cMain = roleAppeals.claimedRoleCards[`${s}J`];
          const cSub = roleAppeals.claimedRoleCards[`${sameColorOfS}J`];
          const rivalSuitRoleCount = (cMain ? 1 : 0) + (cSub ? 1 : 0);
          if (rivalSuitRoleCount >= 2 && pb <= minLegalNum + 1) continue;
          if (rivalSuitRoleCount === 1 && !partnerBoosted && ownRolesS === 0 && pb <= minLegalNum) continue;
        }
      } else if (!isMyColor) {
        const claimedMighty = roleAppeals.claimedRoleCards['♠A'];
        if (claimedMighty && !hasMightyCard && pb <= minLegalNum + 1) continue;
      }

      if (!isMyColor && !partnerBoosted && minLegalNum <= 14 && pb <= minLegalNum) {
        let maxRivalRoles = 0;
        let rivalHasMighty = false;
        for (const info of Object.values(roleAppeals.seatInfos)) {
          if (info.seat === mySeat) continue;
          const isAllyToS = s !== 'NT' && info.appealedSuits.some(as => as === s || (as !== 'NT' && isSameColorSuit(as, s)));
          if (!isAllyToS && info.impliedRoleIds.length > maxRivalRoles) {
            maxRivalRoles = info.impliedRoleIds.length;
            rivalHasMighty = info.impliedRoleIds.includes('♠A');
          }
        }
        const ownRoleTotal = getRoleCards(hand, s).count;
        if (maxRivalRoles >= 2 && (rivalHasMighty || maxRivalRoles >= 3) && ownRoleTotal < 2) continue;
      }

      // Allow genuinely strong >=17 hands within 2 steps of 18-20 to reach Grandmaster rollout verification (which vetoes if unsafe)
      const highMonsterStretch =
        minLegalNum >= 18 &&
        minLegalNum <= 20 &&
        pb >= 17 &&
        minLegalNum <= pb + 2 &&
        hand.length === 10 &&
        !(params as any)?.disableBidRollout;
      if (minLegalNum > 20 || (minLegalNum > pb && !highMonsterStretch)) continue;

      // Avoid hijacking or over-pushing my own partner's same-color cooperation stand at 13-14
      const highPartnerSig = effectiveSignals.find(
        (sig: any) =>
          ['S1', 'S2', 'S3', 'S4'].includes(sig.intent || sig.type) &&
          sig.seat === currentHigh.player &&
          (sig.targetSeat === mySeat || Boolean(sig.targetSuit && myPriorSuits.has(sig.targetSuit))),
      );
      if (highPartnerSig && currentHigh.num <= 14) {
        if (!isMyColor && pb < Math.max(16, currentHigh.num + 2)) continue;
        if (isMyColor) {
          const mySuitLen = s === 'NT' ? 0 : hand.filter(c => c.suit === s).length;
          if (currentHigh.num === 14) {
            if (pb < 15 || minLegalNum < 15) continue;
          } else if (minLegalNum > currentHigh.num && pb < 15 && mySuitLen < 5) {
            continue;
          }
        }
      }

      // Avoid pointless self-overbidding over a partner's safe same-color S2 at 13 unless we strongly prefer our own trump
      if (
        partnerBoosted &&
        currentHigh.num === 13 &&
        currentHigh.suit !== 'NT' &&
        s !== 'NT' &&
        isSameColorSuit(currentHigh.suit, s) &&
        minLegalNum > currentHigh.num
      ) {
        const mySuitLen = hand.filter(c => c.suit === s).length;
        const myRoles = getRoleCards(hand, s).count;
        if (mySuitLen < 5 && myRoles < 2 && (res.properBid || 0) < 15) {
          continue;
        }
      }

      const ev = res.strategy?.bestBidEV ?? 0;
      const nScore = rankedSuits.find(x => x.suit === s)?.nScore ?? 0;
      overcallCandidates.push({ suit: s, num: minLegalNum, properBid: pb, ev, nScore, partnerBoosted });
    } catch {}
  }

  overcallCandidates.sort((candA, candB) => {
    const aWeakNt = candA.suit === 'NT' && candA.properBid <= 13 && candA.num === 13;
    const bWeakNt = candB.suit === 'NT' && candB.properBid <= 13 && candB.num === 13;
    if (aWeakNt !== bWeakNt) {
      if (aWeakNt && candB.properBid >= 15 && candB.num <= 14) return 1;
      if (bWeakNt && candA.properBid >= 15 && candA.num <= 14) return -1;
    }
    if (candA.num !== candB.num) return candA.num - candB.num;
    if (candA.properBid !== candB.properBid) return candB.properBid - candA.properBid;
    return candB.ev - candA.ev;
  });
  let bestOvercall: OvercallCand | null = overcallCandidates[0] || null;

  if (bestOvercall) {
    const gap = bestOvercall.properBid - currentHigh.num;
    if (!bestOvercall.partnerBoosted && ((gap <= 1 && bestOvercall.properBid < 15 && bestOvercall.num <= 14) || round >= 8)) {
      try {
        const evResult = evaluateBidOptionsPrecise(hand, currentHigh, params, roundBids, mySeat, openKitty, playedCards, voids, effectiveSignals, v2CtxBase);
        const leadProtectEdge = tournamentLeadProtect ? 0.14 : (needLatePeakCatchup ? -0.05 : 0.02);
        if (evResult.bestOption && (evResult.bestOption.ev <= evResult.passEV + leadProtectEdge || (bestOvercall.num <= 14 && (evResult.bestOption.baseEv ?? evResult.bestOption.ev) <= evResult.passEV - 0.04))) {
          return { type: 'PASS', num: 0, suit: '', intent: 'PASS', properBid: bestOvercall.properBid, reason: `情報統合EV判定でパス有利` };
        }
      } catch {}
    }

    // Grandmaster Rollout Verification & v2-Rating EV-Optimal Power Jump across top-2 distinct suit candidates:
    let jumpedToPowerBid = false;
    if (
      hand.length === 10 &&
      !(params as any)?.disableBidRollout &&
      !tournamentDesperateTrail &&
      (bestOvercall.properBid >= 15 || bestOvercall.num >= 15 || (openKitty.length === 2 && (bestOvercall.num >= 14 || bestOvercall.properBid >= 14 || (bestOvercall.suit === 'NT' && hasMightyCard))))
    ) {
      try {
        const bidBudgetBase = params?.bidTimeBudgetMs ?? 900;
        const overPrimaryMs = Math.max(40, Math.min(165, Math.round(bidBudgetBase * 0.115)));
        const overAltMs = Math.max(30, Math.min(125, Math.round(bidBudgetBase * 0.085)));
        const probeTarget = Math.max(bestOvercall.num, Math.min(20, bestOvercall.properBid));
        let verified = verifyBidWithGrandmasterRollout(hand, openKitty, bestOvercall.suit, overPrimaryMs, probeTarget, v2CtxBase);
        const secondSuitCand = overcallCandidates.find(c => c.suit !== bestOvercall!.suit && c.num <= bestOvercall!.num + 1);
        if (secondSuitCand) {
          const altTarget = Math.max(secondSuitCand.num, Math.min(20, secondSuitCand.properBid));
          const altVerified = verifyBidWithGrandmasterRollout(hand, openKitty, secondSuitCand.suit, overAltMs, altTarget, v2CtxBase);
          const curP = verified.pMake[bestOvercall.num] ?? 0;
          const altP = altVerified.pMake[secondSuitCand.num] ?? 0;
          if (
            altVerified.samples >= 8 &&
            (altVerified.rateSafeCeiling >= verified.rateSafeCeiling + 1 ||
              (secondSuitCand.num <= bestOvercall.num && altP >= curP + 0.08 && altVerified.bestRateEv > verified.bestRateEv + 0.8))
          ) {
            bestOvercall = secondSuitCand;
            verified = altVerified;
          }
        }
        if (verified.samples >= 8) {
          const partnerAllowance = bestOvercall.partnerBoosted ? 0.08 : 0;
          const isTargetMyColor = myPriorSuits.has(bestOvercall.suit) || Array.from(myPriorSuits).some(ps => ps !== 'NT' && bestOvercall!.suit !== 'NT' && isSameColorSuit(ps, bestOvercall!.suit));
          let contestedJackDiscount = 0;
          if (bestOvercall.suit !== 'NT' && !isTargetMyColor) {
            const scTarget = sameColorSuitOf(bestOvercall.suit);
            const rivalSameColorCount = new Set(
              roundBids
                .filter((b: any) => b.seat !== mySeat && (b.num || 0) >= 13 && (b.suit === bestOvercall!.suit || b.suit === scTarget))
                .map((b: any) => b.seat),
            ).size;
            const ownColorJacks = (hand.some(c => c.id === `${bestOvercall!.suit}J`) ? 1 : 0) + (hand.some(c => c.id === `${scTarget}J`) ? 1 : 0);
            if (rivalSameColorCount >= 1 && ownColorJacks === 0) {
              contestedJackDiscount = rivalSameColorCount >= 2 ? 0.08 : 0.05;
            }
          }

          // Step A: Direct jump ONLY for verified 18-20 exact-sweep hands;
          // all 13-17 hands climb progressively via minLegalNum (13 -> 14 -> 15) to verify partner echo.
          const chosenRoles = getRoleCards(effHandWithOpen, bestOvercall.suit).count;
          const eligibleForJump = bestOvercall.properBid >= 18 || role?.role === 'NAP' || chosenRoles >= 2;
          if (eligibleForJump && (bestOvercall.properBid >= 18 || verified.rateSafeCeiling >= 18) && bestOvercall.num < 20) {
            const baseAllow = bestOvercall.num === 20 ? (verified.pMake[20] >= 0.55 ? Math.min(0.05, partnerAllowance) : 0) : partnerAllowance;
            const baseP = Math.min(0.98, Math.max(0, (verified.pMake[bestOvercall.num] ?? 0) - contestedJackDiscount) + baseAllow);
            const baseEv = computeV2BidRatingEV(bestOvercall.num, baseP, { ...v2CtxBase, suit: bestOvercall.suit }).ev;
            let bestJumpNum = bestOvercall.num;
            let bestJumpEv = baseEv;
            const maxScan = Math.min(20, Math.max(bestOvercall.properBid, verified.rateSafeCeiling));
            for (let n = Math.max(18, bestOvercall.num + 1); n <= maxScan; n++) {
              const rawPN = Math.max(0, (verified.pMake[n] ?? 0) - contestedJackDiscount);
              const kf = verified.kittyFacesByBid?.[n] ?? 0;
              const matchesExactSweepKitty = (n === 20 && kf === 0) || (n === 19 && kf === 1) || (n === 18 && kf === 2);
              if (!matchesExactSweepKitty || rawPN < 0.66) continue;
              const evN = computeV2BidRatingEV(n, Math.min(0.98, rawPN), { ...v2CtxBase, suit: bestOvercall.suit }).ev;
              if (evN > bestJumpEv + 0.35) {
                bestJumpEv = evN;
                bestJumpNum = n;
              }
            }
            if (bestJumpNum > bestOvercall.num) {
              bestOvercall = { ...bestOvercall, num: bestJumpNum, properBid: Math.max(bestOvercall.properBid, bestJumpNum) };
              jumpedToPowerBid = true;
            }
          }

          // Step B: Anti-lottery veto on marginal overbids (enforce real rollout floor for 14-20 overcalls)
          if (!jumpedToPowerBid && (bestOvercall.num >= 15 || (openKitty.length === 2 && bestOvercall.num >= 14))) {
            const empP = Math.max(0, (verified.pMake[bestOvercall.num] ?? 0) - contestedJackDiscount);
            const baseFloor = MIN_BID_WIN_RATE_FLOOR[bestOvercall.num] ?? 0.50;
            const floor = tournamentLeadProtect ? Math.min(0.65, baseFloor + 0.05) : baseFloor;
            const effAllow = bestOvercall.num === 20 ? (empP >= 0.55 ? Math.min(0.05, partnerAllowance) : 0) : partnerAllowance;
            const requiredRatio =
              (bestOvercall.num >= 18 && bestOvercall.num > bestOvercall.properBid) ? 0.98 :
              bestOvercall.num >= 15 ? 0.96 : 0.92;
            const meanTooLow =
              bestOvercall.num <= 17 &&
              bestOvercall.num >= 15 &&
              verified.meanNapPts + (bestOvercall.partnerBoosted ? 0.75 : 0) < bestOvercall.num - 0.85;
            if ((empP + effAllow < floor * requiredRatio && verified.rateSafeCeiling < bestOvercall.num) || (contestedJackDiscount > 0 && empP + effAllow < floor) || meanTooLow) {
              return {
                type: 'PASS',
                num: 0,
                suit: '',
                intent: 'PASS',
                properBid: Math.max(12, verified.rateSafeCeiling),
                reason: `実戦ロールアウト検証で${bestOvercall.num}${bestOvercall.suit}は危険(勝率${Math.round(empP * 100)}%)のため見送り`,
              };
            }
          }
        }
      } catch {}
    }

    if (!jumpedToPowerBid && bestOvercall.num === 13 && floorBid === 13 && myPriorBids.length === 0) {
      const plannedOver = planRoleAppealSequence(bestOvercall.suit, bestOvercall.properBid, true, currentHigh);
      const validSeq = plannedOver.sequence.filter((seqS, idx) =>
        idx === plannedOver.sequence.length - 1
          ? (SV[seqS] > (SV[currentHigh.suit] || 0))
          : classifyAuctionBid({ minBid: floorBid, high: currentHigh }, mySeat, 13, seqS, null) !== 'invalid',
      );
      if (validSeq.length >= 2) {
        return {
          type: 'BID',
          num: 13,
          suit: validSeq[0],
          intent: 'ROLE_APPEAL',
          properBid: Math.max(13, plannedOver.finalProper),
          reason: `役札アピール開始: ${validSeq.join('→')} の順で宣言`,
        };
      }
    }

    return {
      type: 'BID',
      num: bestOvercall.num,
      suit: bestOvercall.suit,
      intent: jumpedToPowerBid ? 'POWER_JUMP' : (bestOvercall.partnerBoosted ? 'SYNERGY_STEP' : 'STEP'),
      properBid: bestOvercall.properBid,
      reason: jumpedToPowerBid
        ? `強手EV最適ジャンプ(${bestOvercall.num}${bestOvercall.suit} / 適正値=${bestOvercall.properBid})`
        : (bestOvercall.partnerBoosted
          ? `連携成立上げ(${bestOvercall.num}${bestOvercall.suit} / 適正値=${bestOvercall.properBid})`
          : `段階上げ(${bestOvercall.num}${bestOvercall.suit} / 適正値=${bestOvercall.properBid})`),
    };
  }

  // Partner Synergy / Cooperation Signal Logic (S1-S4) — strictly capped per color so 3-5 seats never pile onto the same color!
  {
    const highSuit: BidSuit = currentHigh.suit;
    const supportLimit = Math.max(14, computeSupportLimit(hand, highSuit, params));
    const sameColorLimit = params.sameColorBidderLimit ?? 2;
    const colorBidders = countSameColorBidders(effectiveSignals, roundBids, highSuit);

    // Prevent bidding loops, opposite-color bidders hijacking/signaling a rival's bid, and 3+ seat same-color pile-ons
    const myPriorSameColor = myPriorBids.some(
      (b: any) => b.suit === highSuit || (b.suit !== 'NT' && highSuit !== 'NT' && isSameColorSuit(b.suit, highSuit)),
    );
    if (myPriorBids.length > 0 && !myPriorSameColor) {
      return { type: 'PASS', num: 0, suit: '', intent: 'PASS', reason: `別スート主張済みのため協力シグナル見送り` };
    }
    const maxMySignals = role?.role === 'DEPUTY' && (role?.dScore ?? 0) >= 10 ? 2 : 1;
    if (myPriorBids.length >= maxMySignals) {
      return { type: 'PASS', num: 0, suit: '', intent: 'PASS', reason: `連携シグナル送信済みのためパス` };
    }
    if (colorBidders >= sameColorLimit) {
      return { type: 'PASS', num: 0, suit: '', intent: 'PASS', reason: `同色立会い上限(${colorBidders})到達のためパス` };
    }

    const highRoles = getRoleCards(hand, highSuit);
    const nonMightyAces = hand.filter(c => c.rank === 'A' && c.id !== '♠A').length;
    const highSuitCount = highSuit === 'NT' ? 0 : hand.filter(c => c.suit === highSuit).length;
    const ntControls = countNTControlCards(hand, playedCards);
    const sameColor = highSuit !== 'NT' ? sameColorSuitOf(highSuit) : 'NT';
    const sameColorCount = sameColor !== 'NT' ? hand.filter(c => c.suit === sameColor).length : 0;

    // S2: Same-color higher suit at the SAME number (e.g. 13♣ -> 13♠, 15♦ -> 15♥) — switches trump and may leave signer as Napoleon!
    // Require genuine higher-suit playability (正J or 2 roles or >=3 trumps + Aces) so 1-role thin deputies don't hijack into unplayable trumps.
    if (sameColor !== 'NT' && SV[sameColor] > SV[highSuit] && !(highSuitCount >= 4 && sameColorCount <= 2) && sameColorCount >= 2) {
      const sameColorRoles = getRoleCards(hand, sameColor);
      const dScoreSame = computeDScore(hand, sameColor);
      const s2Cap = (sameColorRoles.count >= 2 || dScoreSame >= 10)
        ? Math.min(17, Math.max(16, supportLimit))
        : Math.min(15, supportLimit);
      if (currentHigh.num <= s2Cap) {
        const strongColorSynergy =
          currentHigh.num >= 16
            ? (sameColorRoles.count >= 2 && dScoreSame >= 11 && sameColorCount >= 3)
            : currentHigh.num === 15
              ? (sameColorRoles.count >= 2 && (sameColorCount >= 3 || (sameColorRoles.trumpJ && nonMightyAces >= 1)))
              : currentHigh.num === 14
                ? ((sameColorRoles.count >= 2 && (sameColorCount >= 2 || nonMightyAces >= 1)) ||
                   (sameColorRoles.trumpJ && (nonMightyAces >= 1 || sameColorRoles.mighty) && sameColorCount >= 3))
                : (
                  (sameColorRoles.count >= 2 && sameColorCount >= 2) ||
                  (sameColorRoles.trumpJ && (nonMightyAces >= 1 || sameColorRoles.mighty || sameColorCount >= 3)) ||
                  (sameColorRoles.sameColorJ && (nonMightyAces >= 1 || sameColorRoles.mighty) && sameColorCount >= 3) ||
                  (sameColorRoles.mighty && nonMightyAces >= 1 && sameColorCount >= 2) ||
                  (dScoreSame >= 9.0 && sameColorCount >= 3 && (sameColorRoles.count >= 1 || nonMightyAces >= 1))
                );
        if (strongColorSynergy) {
          return {
            type: 'BID',
            num: currentHigh.num,
            suit: sameColor,
            intent: 'S2',
            reason: `S2: 同色連携シグナル(${currentHigh.num}${sameColor})`,
          };
        }
      }
    }

    // S4: Balanced NT control support at the SAME number (never steal 15+ trump bids without >=2 side Aces & 3 NT stoppers!)
    if (highSuit !== 'NT' && hand.some(c => c.id === '♠A')) {
      const s4Cap = ntControls >= 3 ? Math.min(17, Math.max(16, supportLimit)) : Math.min(14, supportLimit);
      const ntVoidCount = SUITS.filter(su => !hand.some(c => c.suit === su)).length;
      const ntStoppers = SUITS.filter(su => {
        const sc = hand.filter(c => c.suit === su);
        return sc.some(c => c.rank === 'A') || (sc.some(c => c.rank === 'K') && sc.length >= 2);
      }).length;
      const reqNtControls = currentHigh.num >= 14 ? 3 : 2;
      const s4Playable =
        currentHigh.num >= 15
          ? (ntControls >= 3 && nonMightyAces >= 2 && ntStoppers >= 3 && ntVoidCount === 0)
          : currentHigh.num === 14
            ? (ntControls >= 3 && ntVoidCount === 0)
            : (ntControls >= reqNtControls && (ntControls >= 3 || ntVoidCount <= 1));
      if (s4Playable && currentHigh.num <= s4Cap) {
        if (twoRoleAuctionAppeal && currentHigh.num === 13 && floorBid === 13 && myPriorBids.length === 0 && heldJackSuits.length >= 1) {
          const validJ = heldJackSuits.find(j =>
            classifyAuctionBid({ minBid: floorBid, high: currentHigh }, mySeat, 13, j, null) === 'signal',
          );
          if (validJ) {
            return {
              type: 'BID',
              num: 13,
              suit: validJ,
              intent: 'ROLE_APPEAL',
              reason: `役札アピール(S4): ${heldJackSuits.join('→')}→NT`,
            };
          }
        }
        return {
          type: 'BID',
          num: currentHigh.num,
          suit: 'NT',
          intent: 'S4',
          reason: `S4: NT強制御サポート(${currentHigh.num}NT)`,
        };
      }
    }

    // S1: Same suit +1 support (e.g. 13♠ -> 14♠, 15♠ -> 16♠ with genuine 2-role deputy support & playable shape)
    if (highSuit !== 'NT' && currentHigh.num < 20) {
      const dScoreHigh = computeDScore(hand, highSuit);
      const strongDeputy16 = highRoles.count >= 2 || dScoreHigh >= 11.5;
      const highCardCount = hand.filter(c => ['A', 'K', 'Q', 'J'].includes(c.rank)).length;
      const hasS1HighControl =
        highRoles.mighty ||
        highRoles.trumpJ ||
        nonMightyAces >= 1;
      const s1Cap = strongDeputy16 ? Math.min(16, Math.max(16, supportLimit)) : Math.min(14, supportLimit);
      if (currentHigh.num + 1 <= s1Cap) {
        const hasStrongS1 =
          currentHigh.num >= 15
            ? (strongDeputy16 && (highRoles.mighty || nonMightyAces >= 1 || highSuitCount >= 3))
            : currentHigh.num === 14
              ? (strongDeputy16 && (highRoles.mighty || nonMightyAces >= 1 || highSuitCount >= 2))
              : (
                (highRoles.count >= 2 && (highRoles.mighty || nonMightyAces >= 1 || highSuitCount >= 2)) ||
                (canSendS1(hand, highSuit, params) && hasS1HighControl && highSuitCount >= 2 && highCardCount >= 4) ||
                (highRoles.count >= 1 && highSuitCount >= 3 && nonMightyAces >= 1 && highCardCount >= 4)
              );
        if (hasStrongS1) {
          return {
            type: 'BID',
            num: currentHigh.num + 1,
            suit: highSuit,
            intent: 'S1',
            reason: `S1: 同スート+1連携支援(${currentHigh.num + 1}${highSuit})`,
          };
        }
      }
    }

    // S3: Same-color lower suit +1 support (only when playable if opener passes and leaves us in sameColor!)
    if (sameColor !== 'NT' && SV[sameColor] < SV[highSuit]) {
      const highCardCount = hand.filter(c => ['A', 'K', 'Q', 'J'].includes(c.rank)).length;
      const strongS3For16 = highRoles.sameColorJ && (highRoles.mighty || nonMightyAces >= 2) && sameColorCount >= 2;
      const s3Cap = strongS3For16 ? Math.min(16, Math.max(16, supportLimit)) : Math.min(14, supportLimit);
      if (currentHigh.num + 1 <= s3Cap) {
        const hasStrongS3 =
          currentHigh.num >= 15
            ? strongS3For16
            : currentHigh.num === 14
              ? (highRoles.sameColorJ && (highRoles.mighty || nonMightyAces >= 1) && sameColorCount >= 2 && highCardCount >= 4)
              : (
                sameColorCount >= 2 &&
                highCardCount >= 4 &&
                (
                  canSendS3(hand, params, highSuit) ||
                  (highRoles.sameColorJ && (nonMightyAces >= 1 || highRoles.mighty))
                )
              );
        if (hasStrongS3) {
          return {
            type: 'BID',
            num: currentHigh.num + 1,
            suit: sameColor,
            intent: 'S3',
            reason: `S3: 同色+1連携シグナル(${currentHigh.num + 1}${sameColor})`,
          };
        }
      }
    }
  }

  return { type: 'PASS', num: 0, suit: '', intent: 'PASS', reason: '連携なし（見送り）' };
}

export function chooseDeputyCall(
  hand: Card[],
  kitty: Card[],
  trump: BidSuit,
  _level?: number,
  _num?: number,
  _params?: StrategyParams,
  _experience?: any,
  receivedSignals: BidSignalInfo[] = [],
  context?: { seat?: number; bidHistory?: any[]; rolloutBudgetMs?: number },
): Card {
  const bidNum = _num ?? 14;
  const guardYoromekiCall = (globalThis as any).__CALL_EXPECTATION_GUARD !== false;
  try {
    const deputyEval = evaluateDeputyCallForBid(hand, trump, {
      num: bidNum,
      bidNum,
      playedCards: [],
      discardedKitty: kitty || [],
      receivedSignals: receivedSignals || [],
    });
    const rawCands = (deputyEval.candidates || []).filter((c: any) => c && c.type !== 'FALLBACK' && c.suit && c.rank);
    const missingCoreRoleCands = rawCands.filter((c: any) =>
      c.type === 'MIGHTY' || c.type === 'TRUMP_J' || c.type === 'SAME_COLOR_J',
    );
    // When missing core role cards (♠A, 正J, 裏J), calling anything else (♥Q / '2' / K / Side-A) has negligible upside.
    let candPool = missingCoreRoleCands.length > 0 ? missingCoreRoleCands : rawCands;
    // ♥Q（よろめき）指名の除外（既定有効）: ♥Qはマイティにしか勝てず、その
    // マイティはナポレオン自身が持つため副官の勝ち札にならない。宣言17/18で
    // 評価が跳ね上がり60〜92%選ばれていたが、副官が♥Qで勝つのは約24%のみ。
    // ♠K指名の除外は測定で棄却済み（代替比+0.94枚）なので対象にしない。
    if (guardYoromekiCall && missingCoreRoleCands.length === 0) {
      const filtered = candPool.filter((c: any) => (c.id || `${c.suit}${c.rank}`) !== '♥Q');
      if (filtered.length > 0) candPool = filtered;
    }
    if (missingCoreRoleCands.length === 1) {
      const onlyCore = missingCoreRoleCands[0];
      return { suit: onlyCore.suit, rank: onlyCore.rank, id: onlyCore.id };
    }
    if (candPool.length >= 2 && hand.length === 10 && !(_params as any)?.disableCallRollout) {
      const callBudgetMs = Math.max(80, context?.rolloutBudgetMs ?? 110);
      const topHeurVal = Number.isFinite(candPool[0]?.value) ? candPool[0].value : 0;
      const candTol = missingCoreRoleCands.length > 0 ? 0.65 : (callBudgetMs >= 250 ? 0.85 : 0.45);
      const candCap = callBudgetMs >= 250 ? 6 : 4;
      const seenCandIds = new Set<string>();
      const validCands = candPool
        .filter((c: any) => {
          const id = c.id || `${c.suit}${c.rank}`;
          if (seenCandIds.has(id)) return false;
          seenCandIds.add(id);
          const val = Number.isFinite(c.value) ? c.value : 0;
          return val >= topHeurVal - candTol;
        })
        .slice(0, candCap)
        .map((c: any) => ({
          card: { suit: c.suit as Suit, rank: c.rank, id: c.id || `${c.suit}${c.rank}` } as Card,
          heuristicScore: Number.isFinite(c.value) ? c.value : 0,
        }));
      if (validCands.length >= 2) {
        const verified = optimizeDeputyCallWithRollout(
          hand,
          kitty || [],
          trump,
          bidNum,
          validCands,
          callBudgetMs,
          {
            napSeat: typeof context?.seat === 'number' ? context.seat : 0,
            bidHistory: context?.bidHistory,
            receivedSignals: receivedSignals || [],
          },
        );
        if (verified) return verified;
      }
    }
    if (candPool[0]) {
      return { suit: candPool[0].suit, rank: candPool[0].rank, id: candPool[0].id };
    }
    if (
      deputyEval.best &&
      deputyEval.best.type !== 'FALLBACK' &&
      (!guardYoromekiCall || (deputyEval.best.id || `${deputyEval.best.suit}${deputyEval.best.rank}`) !== '♥Q')
    ) {
      return { suit: deputyEval.best.suit, rank: deputyEval.best.rank, id: deputyEval.best.id };
    }
  } catch (e) {
    console.warn('[chooseDeputyCall] bid-strategy error, falling back', e);
  }

  const isTrumpSuit = trump !== 'NT';
  const sameColor = isTrumpSuit ? sameColorSuitOf(trump) : '♠';
  const isIn = (id: string) => hand.some(c => c.id === id);
  const inKitty = (id: string) => (kitty || []).some(c => c.id === id);

  if (!isIn('♠A') && !inKitty('♠A')) return { suit: '♠', rank: 'A', id: '♠A' };
  if (isTrumpSuit && !isIn(`${trump}J`) && !inKitty(`${trump}J`)) return { suit: trump, rank: 'J', id: `${trump}J` };
  if (isTrumpSuit && !isIn(`${sameColor}J`) && !inKitty(`${sameColor}J`)) return { suit: sameColor as Suit, rank: 'J', id: `${sameColor}J` };

  for (const appeal of (receivedSignals || []).filter(s => ['S1', 'S2', 'S3', 'S4'].includes((s as any).intent || s.type))) {
    const targetSuit = appeal.suit || (((appeal as any).intent || appeal.type) === 'S1' ? trump : sameColor);
    if (!targetSuit || targetSuit === 'NT') continue;
    if (!isIn(`${targetSuit}A`) && !inKitty(`${targetSuit}A`)) return { suit: targetSuit, rank: 'A', id: `${targetSuit}A` };
  }
  const weakSuits = SUITS.filter(s => s !== trump).sort((a, b) => hand.filter(c => c.suit === a).length - hand.filter(c => c.suit === b).length);
  for (const s of weakSuits) if (!isIn(`${s}A`) && !inKitty(`${s}A`)) return { suit: s, rank: 'A', id: `${s}A` };
  for (const s of weakSuits) if (!isIn(`${s}2`) && !inKitty(`${s}2`)) return { suit: s, rank: '2', id: `${s}2` };
  for (const s of SUITS) {
    if (s === trump) continue;
    for (const r of RANKS) {
      const id = `${s}${r}`;
      if (guardYoromekiCall && id === '♥Q') continue;
      if (!isIn(id) && !inKitty(id)) return { suit: s, rank: r, id };
    }
  }
  if (guardYoromekiCall && isTrumpSuit) {
    for (const r of RANKS) {
      const id = `${trump}${r}`;
      if (!isIn(id) && !inKitty(id)) return { suit: trump as Suit, rank: r, id };
    }
  }
  if (guardYoromekiCall && !isIn('♥Q') && !inKitty('♥Q')) {
    return { suit: '♥', rank: 'Q', id: '♥Q' };
  }
  return { suit: '♠', rank: '2', id: '♠2' };
}

export function chooseNapoleonCall(
  hand: Card[],
  kitty: Card[],
  trump: BidSuit,
  bidNum: number,
  params: StrategyParams = defaultStrategy(),
  receivedSignals: BidSignalInfo[] = [],
  context?: {
    seat?: number;
    bidHistory?: any[];
    rolloutBudgetMs?: number;
    forceSolo?: boolean;
    round?: number;
    mult?: number;
    matchScores?: number[] | null;
    matchRatingRounds?: any[];
  },
): Card {
  if (context?.forceSolo) {
    return chooseSoloCall(hand, trump) || hand[hand.length - 1];
  }
  if (
    bidNum >= 15 &&
    hand.length === 10 &&
    hand.some(c => c.id === '♠A') &&
    !(params as any)?.disableCallRollout
  ) {
    try {
      const soloCheck = evaluateIntentionalSoloWithRollout(
        hand,
        kitty || [],
        trump,
        bidNum,
        Math.min(110, Math.max(55, Math.round((context?.rolloutBudgetMs ?? 200) * 0.35))),
        {
          suit: trump,
          round: context?.round ?? 1,
          mult: context?.mult ?? 1,
          mySeat: context?.seat ?? 0,
          matchScores: context?.matchScores ?? null,
          matchRatingRounds: context?.matchRatingRounds ?? [],
        },
      );
      if (soloCheck.recommendSolo) {
        return chooseSoloCall(hand, trump) || hand[hand.length - 1];
      }
    } catch {}
  }
  return chooseDeputyCall(hand, kitty, trump, 3, bidNum, params, null, receivedSignals, {
    seat: context?.seat,
    bidHistory: context?.bidHistory,
    rolloutBudgetMs: context?.rolloutBudgetMs,
  });
}

export function canSendSignal(hand: Card[], currentHigh: any, _seat: number, bidSignals: any, params: StrategyParams, _matchScores?: number[] | null, role: any = null) {
  const myRole = role || determineRole(hand, params);
  if (!currentHigh || currentHigh.num < 13) return { intent: 'NONE', reason: '競り未開始' };
  return decideNextBid(hand, currentHigh, myRole, params, bidSignals?.received || []);
}
