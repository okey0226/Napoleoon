// ai-precision.ts — Fine-Grained Zero-Blunder & Conditional EV Precision Engine
// Implements exact situation-specific logic with zero hand-waving:
//   1. Same-2 Edge Cases (any-seat enemy Same-2 void-break, ally Same-2 void self-destruct prevention, promoted-master Same-2 guard)
//   2. Color Contract Trump-Pull vs Side-Suit-2 Exact 6-Pattern Conditional Sequencing
//   3. Yoromeki (♥Q) × Mighty (♠A) Behind-Seats-Only Conditional Risk & ♥Q Guard Protection
//   4. Color Overruff/Underruff Seat-Order Filter, Napoleon-Aware Secret Deputy Stealth, & Mid-Game All-Take Reserve
//   5. Next-Trick Lead-Seat Tempo Control (Napoleon 上家/下家 Positional Geometry — Zero Meta-Signaling)
//   6. Endgame 100% Guaranteed-Win Proof Guard & Risk-Averse CVaR Selection
//   7. Negative Max-Rank Inference & Napoleon Discarded-Kitty Realistic Prior Sampling
//   8. Auction-Conditioned Opponent Hand Sampler for Discard & Deputy Call Rollouts

import {
  SUITS,
  RANKS,
  sameColorSuitOf,
  isSameColorSuit,
  type BidSignalInfo,
  type BidSuit,
  type Card,
  type Contract,
  type Rank,
  type Suit,
  type TrickEntry,
} from './constants.ts';

const RANK_IDX: Record<string, number> = {};
for (let i = 0; i < RANKS.length; i++) RANK_IDX[RANKS[i]] = i;

const IS_FACE: Record<string, boolean> = { '10': true, J: true, Q: true, K: true, A: true };

const SUIT_RANK_IDS: Record<Suit, string[]> = {
  '♣': RANKS.map(r => `♣${r}`),
  '♦': RANKS.map(r => `♦${r}`),
  '♥': RANKS.map(r => `♥${r}`),
  '♠': RANKS.map(r => `♠${r}`),
};

function isFace(c: Card): boolean {
  return !!IS_FACE[c.rank];
}

function isTrump(contract: { suit?: string } | null | undefined, c: Card): boolean {
  return !!contract && contract.suit !== 'NT' && c.suit === contract.suit;
}

function isRoleCard(c: Card, contract: { suit?: string } | null | undefined): boolean {
  if (c.id === '♠A' || c.id === '♥Q') return true;
  if (!contract || !contract.suit || contract.suit === 'NT') return false;
  return c.rank === 'J' && (c.suit === contract.suit || isSameColorSuit(c.suit, contract.suit));
}

/**
 * 全取り（20点取り切り負け）回避時に切るカードを選ぶ。
 * 絵札（10〜A）を味方に付けて勝ちに行く選択肢と、ローカード（2〜4）で負けて全取りを狙う（回避する）
 * 選択肢の両方を手札に残すため、非役札・非切札のミドルカード（7→6→8→5→9→4→3→2）を優先して切る。
 */
export function chooseAllTakeMiddleCard(
  pool: Card[],
  contract: { suit?: string } | null | undefined,
  trickNo: number,
  avoidSameTwoSpot = true,
): Card | null {
  if (!pool || pool.length === 0) return null;
  if (pool.length === 1) return pool[0];

  let best = pool[0];
  let bestScore = Infinity;
  for (let i = 0; i < pool.length; i++) {
    const c = pool[i];
    const role = isRoleCard(c, contract);
    const trump = isTrump(contract, c);
    const face = isFace(c);
    const rIdx = RANK_IDX[c.rank] ?? 0; // '2'=0 .. '9'=7, '10'=8 .. 'A'=12

    let sc = 0;
    if (role) sc += 2000;
    if (trump) sc += 400;
    if (face) {
      // 絵札しか残っていない場合はAを温存し、10→J→Q→Kの順に切る
      sc += 800 + (c.rank === 'A' ? 250 : rIdx);
    } else {
      // スポット札（2〜9）は 7(rIdx=5) > 6(4) > 8(6) > 5(3) > 9(7) > 4(2) > 3(1) > 2(0) の優先度でミドルを切る
      if (avoidSameTwoSpot && trickNo > 0 && c.rank === '2') {
        sc += 120;
      }
      const distFromMid = Math.abs(rIdx - 5.0) + (rIdx >= 6 ? 0.05 : 0);
      sc += distFromMid * 10;
    }

    if (sc < bestScore) {
      bestScore = sc;
      best = c;
    }
  }
  return best;
}

function powerWithSameTwoMode(
  contract: { suit?: string } | null | undefined,
  trickNo: number,
  card: Card,
  trick: TrickEntry[],
  allowSameTwo: boolean,
): number {
  const led = trick.length > 0 ? trick[0].card.suit : card.suit;
  let allSame = true;
  let mighty = false;
  for (let i = 0; i < trick.length; i++) {
    const tc = trick[i].card;
    if (tc.suit !== led) allSame = false;
    if (tc.id === '♠A') mighty = true;
  }
  if (mighty && card.id === '♥Q') return 10000;
  if (card.id === '♠A') return 9000;
  if (contract && contract.suit && contract.suit !== 'NT' && card.rank === 'J') {
    if (card.suit === contract.suit) return 8000;
    if (isSameColorSuit(card.suit, contract.suit)) return 7000;
  }
  if (allowSameTwo && trickNo > 0 && allSame && card.suit === led && card.rank === '2') return 6000;
  if (isTrump(contract, card)) return 5000 + (RANK_IDX[card.rank] ?? 0);
  if (card.suit === led) return 3000 + (RANK_IDX[card.rank] ?? 0);
  return 1000 + (RANK_IDX[card.rank] ?? 0);
}

function winnerWithSameTwoMode(
  contract: { suit?: string } | null | undefined,
  trickNo: number,
  trick: TrickEntry[],
  allowSameTwo: boolean,
): TrickEntry | null {
  if (!trick.length) return null;
  let best = trick[0];
  let bestPow = powerWithSameTwoMode(contract, trickNo, best.card, trick, allowSameTwo);
  for (let i = 1; i < trick.length; i++) {
    const p = powerWithSameTwoMode(contract, trickNo, trick[i].card, trick, allowSameTwo);
    if (p > bestPow) {
      bestPow = p;
      best = trick[i];
    }
  }
  return best;
}

function countUnseenInSuit(suit: Suit, hand: Card[], seenIds?: Set<string>, trick?: TrickEntry[]): number {
  const ids = SUIT_RANK_IDS[suit];
  let mask = 0;
  for (let i = 0; i < hand.length; i++) {
    if (hand[i].suit === suit) mask |= 1 << (RANK_IDX[hand[i].rank] ?? 0);
  }
  if (trick) {
    for (let i = 0; i < trick.length; i++) {
      if (trick[i].card.suit === suit) mask |= 1 << (RANK_IDX[trick[i].card.rank] ?? 0);
    }
  }
  let unseen = 0;
  for (let r = 0; r < 13; r++) {
    if ((mask & (1 << r)) !== 0) continue;
    if (seenIds && seenIds.has(ids[r])) continue;
    unseen++;
  }
  return unseen;
}

function isHighestUnseenInSuit(card: Card, hand: Card[], seenIds?: Set<string>, trick?: TrickEntry[]): boolean {
  if (card.rank === 'A') return true;
  if (!seenIds) return false;
  const myIdx = RANK_IDX[card.rank] ?? 0;
  const ids = SUIT_RANK_IDS[card.suit];
  let mask = 0;
  for (let i = 0; i < hand.length; i++) {
    if (hand[i].suit === card.suit) mask |= 1 << (RANK_IDX[hand[i].rank] ?? 0);
  }
  if (trick) {
    for (let i = 0; i < trick.length; i++) {
      if (trick[i].card.suit === card.suit) mask |= 1 << (RANK_IDX[trick[i].card.rank] ?? 0);
    }
  }
  for (let r = myIdx + 1; r < 13; r++) {
    if ((mask & (1 << r)) !== 0) continue;
    if (!seenIds.has(ids[r])) return false;
  }
  return true;
}

const LOG_FACT: number[] = new Array(53).fill(0);
for (let i = 1; i <= 52; i++) LOG_FACT[i] = LOG_FACT[i - 1] + Math.log(i);

function logChoose(n: number, k: number): number {
  if (k < 0 || k > n || n > 52) return -Infinity;
  return LOG_FACT[n] - LOG_FACT[k] - LOG_FACT[n - k];
}

/**
 * Exact inclusion-exclusion probability that ALL 4 other seats hold at least 1 card of a suit
 * when `remCards` unseen cards of that suit are distributed across 4 hands of size `handLen`
 * (out of `totalPool` unknown cards = 4 * handLen + unknownKitty).
 */
export function computeAllFourFollowProb(
  remCards: number,
  handLen: number,
  knownVoidCount: number,
  unknownKitty = 0,
): number {
  if (knownVoidCount > 0) return 0;
  if (remCards < 4) return 0;
  const h = Math.max(1, handLen);
  const N = Math.max(remCards, 4 * h + Math.max(0, unknownKitty));
  if (remCards > N) return 0;

  const logDen = logChoose(N, remCards);
  if (!Number.isFinite(logDen)) return 0;

  const pVoid1 = N - h >= remCards ? Math.exp(logChoose(N - h, remCards) - logDen) : 0;
  const pVoid2 = N - 2 * h >= remCards ? Math.exp(logChoose(N - 2 * h, remCards) - logDen) : 0;
  const pVoid3 = N - 3 * h >= remCards ? Math.exp(logChoose(N - 3 * h, remCards) - logDen) : 0;
  const pVoid4 = N - 4 * h >= remCards ? Math.exp(logChoose(N - 4 * h, remCards) - logDen) : 0;

  const pAtLeastOneVoid = 4 * pVoid1 - 6 * pVoid2 + 4 * pVoid3 - pVoid4;
  return Math.max(0, Math.min(1, 1 - pAtLeastOneVoid));
}

// ==========================================
// 1. Same-2 Exact Edge-Case Precision Engine
// ==========================================

export interface MasterSameTwoVulnerability {
  vulnerable: boolean;
  isPromotedNonAce: boolean;
  firstRound: boolean;
  unseenSuit: number;
}

const NOT_VULN_MASTER: MasterSameTwoVulnerability = Object.freeze({
  vulnerable: false,
  isPromotedNonAce: false,
  firstRound: false,
  unseenSuit: 0,
});

/**
 * Generalized Same-2 Vulnerability Guard:
 * Protects NOT ONLY non-♠A Aces, but ALSO promoted suit masters (e.g., promoted K when A is seen,
 * promoted Q when A & K are seen) from getting ambushed by an unseen `2` behind us!
 */
export function isMasterVulnerableToSameTwo(
  card: Card,
  seat: number,
  hand: Card[],
  trick: TrickEntry[],
  trickNo: number,
  contract: Contract | null | undefined,
  voids: Array<Record<string, boolean>> | undefined,
  seenIds?: Set<string>,
): MasterSameTwoVulnerability {
  if (trickNo <= 0 || card.id === '♠A' || card.rank === '2') return NOT_VULN_MASTER;
  if (isRoleCard(card, contract)) return NOT_VULN_MASTER;
  // Only protect Aces and promoted Kings/Queens (never 10/J)
  if (card.rank !== 'A' && card.rank !== 'K' && card.rank !== 'Q') return NOT_VULN_MASTER;
  // If we hold a higher boss card in the same suit (e.g. A+K), leading K protects A and signals AK in NT
  if (card.rank === 'K' && hand.some(h => h.suit === card.suit && h.rank === 'A')) return NOT_VULN_MASTER;
  if (card.rank === 'Q' && hand.some(h => h.suit === card.suit && (h.rank === 'A' || h.rank === 'K'))) return NOT_VULN_MASTER;

  const isMaster = isHighestUnseenInSuit(card, hand, seenIds, trick);
  if (!isMaster) return NOT_VULN_MASTER;

  const suit = card.suit;
  const ids = SUIT_RANK_IDS[suit];
  const twoId = ids[0];
  for (let i = 0; i < hand.length; i++) if (hand[i].id === twoId) return NOT_VULN_MASTER;
  if (seenIds?.has(twoId)) return NOT_VULN_MASTER;
  for (let i = 0; i < trick.length; i++) if (trick[i].card.id === twoId) return NOT_VULN_MASTER;

  let inHandMask = 0;
  for (let k = 0; k < hand.length; k++) {
    if (hand[k].suit === suit) inHandMask |= 1 << (RANK_IDX[hand[k].rank] ?? 0);
  }
  let inTrickMask = 0;
  for (let k = 0; k < trick.length; k++) {
    if (trick[k].card.suit === suit) inTrickMask |= 1 << (RANK_IDX[trick[k].card.rank] ?? 0);
  }
  let unseenSuit = 0;
  let priorPlayed = 0;
  for (let r = 0; r < 13; r++) {
    const bit = 1 << r;
    if ((inHandMask & bit) !== 0 || (inTrickMask & bit) !== 0) continue;
    if (seenIds?.has(ids[r])) priorPlayed++;
    else unseenSuit++;
  }
  const firstRound = priorPlayed < 4;
  const isPromotedNonAce = card.rank !== 'A';
  // For promoted non-Ace masters (K/Q), only guard on 1st round of the suit when enough cards remain for Same-2 ambush!
  // Never block Round-2+ promoted trump/side Kings (e.g. ♥K after ♥A pulled trumps on Trick 0).
  if (isPromotedNonAce && (!firstRound || unseenSuit < 6)) {
    return { vulnerable: false, isPromotedNonAce, firstRound, unseenSuit };
  }

  if (trick.length === 0) {
    for (let s = 0; s < 5; s++) {
      if (s !== seat && voids?.[s]?.[suit]) return { vulnerable: false, isPromotedNonAce, firstRound, unseenSuit };
    }
    if (unseenSuit < 4) return { vulnerable: false, isPromotedNonAce, firstRound, unseenSuit };
    return { vulnerable: true, isPromotedNonAce, firstRound, unseenSuit };
  }

  if (trick.length >= 4) return { vulnerable: false, isPromotedNonAce, firstRound, unseenSuit };
  const ledSuit = trick[0].card.suit;
  if (suit !== ledSuit) return { vulnerable: false, isPromotedNonAce, firstRound, unseenSuit };
  for (let i = 0; i < trick.length; i++) {
    if (trick[i].card.suit !== ledSuit) return { vulnerable: false, isPromotedNonAce, firstRound, unseenSuit };
  }
  const seatsBehindCount = 4 - trick.length;
  for (let k = trick.length + 1; k < 5; k++) {
    const s = (trick[0].seat + k) % 5;
    if (voids?.[s]?.[ledSuit]) return { vulnerable: false, isPromotedNonAce, firstRound, unseenSuit };
  }
  if (unseenSuit < seatsBehindCount) return { vulnerable: false, isPromotedNonAce, firstRound, unseenSuit };
  return { vulnerable: true, isPromotedNonAce, firstRound, unseenSuit };
}

export interface SameTwoVoidAnalysis {
  /** Enemy played Same-2 (in ANY position 1..4!) and is currently winning via Same-2 while I am void -> can break! */
  enemySameTwoActive: boolean;
  /** Best non-trump void-breaking card that immediately restores a teammate to the lead without wasting trumps */
  recommendedEnemyBreakCard: Card | null;
  /** Ally played Same-2 (in ANY position 1..4!) and is currently winning via Same-2, BUT I am void so ANY card I play kills ally's 2! */
  allySameTwoSelfDestruct: boolean;
  /** Who wins once Same-2 collapses due to my mandatory off-suit play */
  postBreakWinnerSeat: number;
  /** True when my unavoidable void collapse resurrects an ENEMY card (e.g. enemy's ♦A) as the true winner! */
  resurrectsEnemyWinner: boolean;
}

/**
 * Exact Same-2 Void Interaction Analyzer:
 * Handles BOTH critical edge cases:
 *  (A) Enemy plays Same-2 in 1st, 2nd, 3rd, OR 4th seat -> void player breaks allSameSuit with a cheap off-suit card to rescue ally's A/K!
 *  (B) Ally plays Same-2 in 1st, 2nd, 3rd, OR 4th seat -> void player CANNOT follow suit, so ally's Same-2 WILL collapse!
 *      Prevents the catastrophic blunder of smearing face cards onto a doomed ally Same-2 and resurrecting enemy's A!
 */
export function analyzeSameTwoVoidInteraction(params: {
  seat: number;
  pool: Card[];
  trick: TrickEntry[];
  trickNo: number;
  contract: Contract;
  isTeammateSeat: (s: number) => boolean;
  isLast: boolean;
  allEnemiesPlayed: boolean;
  avoidAllTake: boolean;
  tryTrapAllTake: boolean;
  mightyOut: boolean;
  followSuitCounts: Record<string, number>;
  myTrumpCount: number;
}): SameTwoVoidAnalysis {
  const none: SameTwoVoidAnalysis = {
    enemySameTwoActive: false,
    recommendedEnemyBreakCard: null,
    allySameTwoSelfDestruct: false,
    postBreakWinnerSeat: -1,
    resurrectsEnemyWinner: false,
  };
  const { seat, pool, trick, trickNo, contract, isTeammateSeat, isLast, allEnemiesPlayed, avoidAllTake, tryTrapAllTake, mightyOut, followSuitCounts, myTrumpCount } = params;
  if (trickNo <= 0 || trick.length === 0 || pool.length === 0) return none;

  const ledSuit = trick[0].card.suit;
  // Must be void in ledSuit for off-suit void-breaking / self-destruction to occur
  const isVoidInLed = pool.every(c => c.suit !== ledSuit);
  if (!isVoidInLed) return none;

  // All cards played BEFORE me must currently match ledSuit for Same-2 to be provisionally live
  for (let i = 0; i < trick.length; i++) {
    if (trick[i].card.suit !== ledSuit) return none;
  }

  // Evaluate provisional winner WITH Same-2 active vs WITHOUT Same-2
  const withTwoWinner = winnerWithSameTwoMode(contract, trickNo, trick, true);
  if (!withTwoWinner) return none;
  const twoIsProvisionalWinner = withTwoWinner.card.suit === ledSuit && withTwoWinner.card.rank === '2';
  if (!twoIsProvisionalWinner) return none;

  const withoutTwoWinner = winnerWithSameTwoMode(contract, trickNo, trick, false);
  const postBreakSeat = withoutTwoWinner ? withoutTwoWinner.seat : -1;

  // Case B: ALLY currently holds provisional win via Same-2, but I am VOID -> ally's Same-2 WILL die!
  if (isTeammateSeat(withTwoWinner.seat)) {
    const resurrectsEnemy = postBreakSeat >= 0 && !isTeammateSeat(postBreakSeat);
    return {
      enemySameTwoActive: false,
      recommendedEnemyBreakCard: null,
      allySameTwoSelfDestruct: true,
      postBreakWinnerSeat: postBreakSeat,
      resurrectsEnemyWinner: resurrectsEnemy,
    };
  }

  // Case A: ENEMY holds provisional win via Same-2 (in ANY seat 1..4!) -> can I void-break to restore a teammate?
  const postBreakCard = withoutTwoWinner?.card;
  const restoredCardStrong =
    isLast ||
    allEnemiesPlayed ||
    (!!postBreakCard && (postBreakCard.rank === 'A' || postBreakCard.rank === 'K' || isTrump(contract, postBreakCard) || isRoleCard(postBreakCard, contract)));
  if (postBreakSeat >= 0 && isTeammateSeat(postBreakSeat) && restoredCardStrong && !avoidAllTake && !tryTrapAllTake) {
    // Non-trump, non-role off-suit card collapses enemy Same-2 without spending a trump!
    const nonTrumpBreakers = pool.filter(c =>
      c.suit !== ledSuit &&
      !isTrump(contract, c) &&
      !isRoleCard(c, contract) &&
      !(c.id === '♥Q' && !mightyOut),
    );
    if (nonTrumpBreakers.length > 0) {
      // If 5th seat or all enemies already played: smear a safe non-master loser face card while breaking Same-2!
      if (isLast || allEnemiesPlayed) {
        const safeFaceFeed = nonTrumpBreakers
          .filter(c => isFace(c) && c.rank !== 'A')
          .sort((a, b) => (RANK_IDX[a.rank] ?? 0) - (RANK_IDX[b.rank] ?? 0))[0];
        if (safeFaceFeed) {
          return {
            enemySameTwoActive: true,
            recommendedEnemyBreakCard: safeFaceFeed,
            allySameTwoSelfDestruct: false,
            postBreakWinnerSeat: postBreakSeat,
            resurrectsEnemyWinner: false,
          };
        }
      }
      // Otherwise pick the cheapest non-face, non-2 breaker (preferring singleton void creation when holding trumps)
      const nonFaceBreakers = nonTrumpBreakers.filter(c => !isFace(c));
      const candidatePool = nonFaceBreakers.length > 0 ? nonFaceBreakers : nonTrumpBreakers;
      const chosen = candidatePool.slice().sort((a, b) => {
        const aTwo = a.rank === '2' ? 100 : 0;
        const bTwo = b.rank === '2' ? 100 : 0;
        const aAce = a.rank === 'A' ? 200 : 0;
        const bAce = b.rank === 'A' ? 200 : 0;
        const aVoidCreate = contract.suit !== 'NT' && myTrumpCount >= 1 && !isFace(a) && followSuitCounts[a.suit] === 1 ? -15 : 0;
        const bVoidCreate = contract.suit !== 'NT' && myTrumpCount >= 1 && !isFace(b) && followSuitCounts[b.suit] === 1 ? -15 : 0;
        const aScore = aTwo + aAce + aVoidCreate + (RANK_IDX[a.rank] ?? 0);
        const bScore = bTwo + bAce + bVoidCreate + (RANK_IDX[b.rank] ?? 0);
        return aScore - bScore;
      })[0];
      return {
        enemySameTwoActive: true,
        recommendedEnemyBreakCard: chosen,
        allySameTwoSelfDestruct: false,
        postBreakWinnerSeat: postBreakSeat,
        resurrectsEnemyWinner: false,
      };
    }
  }

  return {
    enemySameTwoActive: true,
    recommendedEnemyBreakCard: null,
    allySameTwoSelfDestruct: false,
    postBreakWinnerSeat: postBreakSeat,
    resurrectsEnemyWinner: postBreakSeat >= 0 && !isTeammateSeat(postBreakSeat),
  };
}

export interface SameTwoAllyFeedEvaluation {
  /** True when trickNo > 0, trick has 1..4 cards all matching ledSuit, and current winner is `${ledSuit}2` */
  isLiveSameTwoWin: boolean;
  /** True when follower follows ledSuit, nobody behind is void, no killer overtakes, and all-follow probability >= 55% */
  safeToFeedOnSameTwo: boolean;
  /** True when even non-master 'K' is safe to attach onto Same-2 (surviveProb >= 72% or locked/allEnemiesPlayed) */
  safeToFeedKingOnSameTwo: boolean;
  /** Exact inclusion-exclusion probability (0..1) that every seat behind follows ledSuit */
  surviveProb: number;
  hasKillerThreatBehind: boolean;
}

const NOT_LIVE_SAME_TWO_FEED: SameTwoAllyFeedEvaluation = Object.freeze({
  isLiveSameTwoWin: false,
  safeToFeedOnSameTwo: false,
  safeToFeedKingOnSameTwo: false,
  surviveProb: 0,
  hasKillerThreatBehind: false,
});

function hypergeomVoidRatio(nMinusRm: number, totalN: number, targetL: number): number {
  if (targetL <= 0) return 1;
  if (nMinusRm < targetL || totalN < targetL) return 0;
  let num = nMinusRm;
  let den = totalN;
  let ratio = 1;
  for (let i = 0; i < targetL; i++) {
    ratio *= num / den;
    num--;
    den--;
  }
  return ratio;
}

/**
 * Evaluates whether a provisional Same-2 ('2' of ledSuit on trickNo >= 1) is actively viable
 * and safe for a follower (2nd, 3rd, 4th, or 5th seat) to feed dead non-master face cards onto.
 */
export function evaluateSameTwoAllyFeed(params: {
  contract: Contract | null | undefined;
  trick: TrickEntry[];
  trickNo: number;
  curWinCard: Card | null | undefined;
  hand: Card[];
  legal?: Card[];
  voids?: Array<Record<string, boolean>>;
  seenIds?: Set<string> | null;
  playedCards?: Card[];
  discardedKitty?: Card[];
  seatsBehind?: number[];
  onNapSide?: boolean;
  allEnemiesPlayed?: boolean;
}): SameTwoAllyFeedEvaluation {
  const {
    contract,
    trick,
    trickNo,
    curWinCard,
    hand,
    legal,
    voids,
    seenIds,
    playedCards,
    discardedKitty,
    seatsBehind,
    onNapSide = false,
    allEnemiesPlayed = false,
  } = params;
  if (!contract || trickNo <= 0 || !trick || trick.length === 0 || trick.length >= 5 || !curWinCard) {
    return NOT_LIVE_SAME_TWO_FEED;
  }
  const ledSuit = trick[0]?.card?.suit;
  if (!ledSuit || curWinCard.rank !== '2' || curWinCard.suit !== ledSuit) {
    return NOT_LIVE_SAME_TWO_FEED;
  }
  const isNT = contract.suit === 'NT';
  const trump = isNT ? '' : contract.suit;
  const sameColor = trump ? sameColorSuitOf(trump as Suit) : '';
  for (let i = 0; i < trick.length; i++) {
    const c = trick[i]?.card;
    if (!c || c.suit !== ledSuit) return NOT_LIVE_SAME_TWO_FEED;
    if (c.id === '♠A') return NOT_LIVE_SAME_TWO_FEED;
    if (!isNT && c.rank === 'J' && (c.suit === trump || c.suit === sameColor)) return NOT_LIVE_SAME_TWO_FEED;
  }

  // Must actually follow ledSuit; void off-suit collapses ally's Same-2
  let hasLedSuit = false;
  const followCheckPool = legal && legal.length > 0 ? legal : hand;
  for (let i = 0; i < followCheckPool.length; i++) {
    if (followCheckPool[i]?.suit === ledSuit) {
      hasLedSuit = true;
      break;
    }
  }
  if (!hasLedSuit) {
    return {
      isLiveSameTwoWin: true,
      safeToFeedOnSameTwo: false,
      safeToFeedKingOnSameTwo: false,
      surviveProb: 0,
      hasKillerThreatBehind: false,
    };
  }

  const k = 4 - trick.length;
  if (k <= 0) {
    return {
      isLiveSameTwoWin: true,
      safeToFeedOnSameTwo: true,
      safeToFeedKingOnSameTwo: true,
      surviveProb: 1,
      hasKillerThreatBehind: false,
    };
  }

  // Reject immediately if any seat behind is known void in ledSuit
  if (voids) {
    if (seatsBehind) {
      for (let i = 0; i < seatsBehind.length; i++) {
        if (voids[seatsBehind[i]]?.[ledSuit]) {
          return {
            isLiveSameTwoWin: true,
            safeToFeedOnSameTwo: false,
            safeToFeedKingOnSameTwo: false,
            surviveProb: 0,
            hasKillerThreatBehind: false,
          };
        }
      }
    } else {
      const startSeat = trick[0].seat;
      for (let t = trick.length + 1; t < 5; t++) {
        if (voids[(startSeat + t) % 5]?.[ledSuit]) {
          return {
            isLiveSameTwoWin: true,
            safeToFeedOnSameTwo: false,
            safeToFeedKingOnSameTwo: false,
            surviveProb: 0,
            hasKillerThreatBehind: false,
          };
        }
      }
    }
  }

  const isAccounted = (id: string): boolean => {
    if (seenIds?.has(id)) return true;
    for (let i = 0; i < hand.length; i++) if (hand[i]?.id === id) return true;
    for (let i = 0; i < trick.length; i++) if (trick[i]?.card?.id === id) return true;
    if (playedCards) {
      for (let i = 0; i < playedCards.length; i++) if (playedCards[i]?.id === id) return true;
    }
    if (discardedKitty) {
      for (let i = 0; i < discardedKitty.length; i++) if (discardedKitty[i]?.id === id) return true;
    }
    return false;
  };

  let unseenInLed = 0;
  const ids = SUIT_RANK_IDS[ledSuit];
  for (let r = 0; r < 13; r++) {
    if (!isAccounted(ids[r])) unseenInLed++;
  }
  if (unseenInLed < k) {
    return {
      isLiveSameTwoWin: true,
      safeToFeedOnSameTwo: false,
      safeToFeedKingOnSameTwo: false,
      surviveProb: 0,
      hasKillerThreatBehind: false,
    };
  }

  let hasKillerThreatBehind = false;
  if (!allEnemiesPlayed) {
    if (ledSuit === '♠' && !isAccounted('♠A')) hasKillerThreatBehind = true;
    if (trump && ledSuit === trump && !isAccounted(`${trump}J`)) hasKillerThreatBehind = true;
    if (sameColor && ledSuit === sameColor && !isAccounted(`${sameColor}J`)) hasKillerThreatBehind = true;
  }

  const handLen = Math.max(1, hand.length || (10 - trickNo));
  const unknownSlots = trick.length * Math.max(0, handLen - 1) + k * handLen + (onNapSide ? 0 : 3);
  const totalN = Math.max(unknownSlots, unseenInLed, k * handLen);
  const p1 = hypergeomVoidRatio(totalN - handLen, totalN, unseenInLed);
  const p2 = k >= 2 ? hypergeomVoidRatio(totalN - 2 * handLen, totalN, unseenInLed) : 0;
  const p3 = k >= 3 ? hypergeomVoidRatio(totalN - 3 * handLen, totalN, unseenInLed) : 0;
  const pAnyVoid = Math.max(0, Math.min(1, k * p1 - (k * (k - 1) / 2) * p2 + (k === 3 ? p3 : 0)));
  const surviveProb = Math.max(0, Math.min(1, 1 - pAnyVoid));

  return {
    isLiveSameTwoWin: true,
    safeToFeedOnSameTwo: !hasKillerThreatBehind && (allEnemiesPlayed || surviveProb >= 0.55),
    safeToFeedKingOnSameTwo: !hasKillerThreatBehind && (allEnemiesPlayed || surviveProb >= 0.72),
    surviveProb,
    hasKillerThreatBehind,
  };
}

// ==========================================
// 2. Color Contract: Trump-Pull vs Side-Suit-2 Exact Sequencing Engine
// ==========================================

export type ColorTrumpVsSideTwoPattern =
  | 'NONE'
  | 'TRICK0_PROTECT_A_PLUS_2'
  | 'ROCK_SOLID_TRUMP_SWEEP'
  | 'KILLER_BLOCKED'
  | 'LOW_R_OR_POST_ROUND2_SKIP'
  | 'GOLDEN_WINDOW_A_PLUS_2'
  | 'GOLDEN_WINDOW_THIN_TRUMP'
  | 'GOLDEN_WINDOW_SIDE_TWO'
  | 'TRAP_HOLD_OVER_LEAD'
  | 'DEPUTY_GOLDEN_SIDE_TWO';

export interface SideTwoSequenceDecision {
  suit: Suit;
  pattern: ColorTrumpVsSideTwoPattern;
  trueRemainingInSuit: number;
  allFollowProb: number;
  killerThreat: 'NONE' | 'URA_J' | 'MIGHTY';
  /** Additive score adjustment for leading this side-suit's `2` */
  sideTwoLeadAdj: number;
  /** Additive score adjustment for leading this side-suit's `A` on Trick 0 (negative when protecting A+2!) */
  sameSuitAceTrick0Adj: number;
  /** Additive score adjustment for trump leads (positive when sweep/blocked, negative when golden window prefers side-2 first!) */
  trumpLeadAdj: number;
}

/**
 * Fine-grained 6-pattern conditional analyzer for Color contracts:
 * Computes exact EV-optimal ordering between pulling trumps and leading a side-suit `2`.
 */
export function evaluateColorTrumpVsSideTwo(params: {
  seat: number;
  hand: Card[];
  contract: Contract;
  trickNo: number;
  voids: Array<Record<string, boolean>>;
  seenIds?: Set<string>;
  isNap: boolean;
  isDeputy: boolean;
  myTrumpCount: number;
  unseenTrumps: number;
  hasTrumpJ: boolean;
  hasSameColorJ: boolean;
  hasTrumpA: boolean;
  sideMasters: number;
  napNeed: number;
  suitCounts: Record<string, number>;
  /** Exact known kitty cards if Napoleon (optional; if omitted, uses seenIds which already includes Napoleon's discardedKitty!) */
  unknownKittyCount: number;
}): Partial<Record<Suit, SideTwoSequenceDecision>> {
  const out: Partial<Record<Suit, SideTwoSequenceDecision>> = {};
  const {
    seat, hand, contract, trickNo, voids, seenIds, isNap, isDeputy,
    myTrumpCount, unseenTrumps, hasTrumpJ, hasSameColorJ, hasTrumpA,
    sideMasters, napNeed, suitCounts, unknownKittyCount,
  } = params;

  if (!contract || contract.suit === 'NT') return out;
  if (!isNap && !isDeputy) return out;

  const trump = contract.suit as Suit;
  const sameColor = sameColorSuitOf(trump);

  // Count how many trumps have already been played/seen (outside my hand) to detect the Round-2 discard cliff!
  const trumpsPlayed = 13 - myTrumpCount - unseenTrumps;

  // Estimate Napoleon's rock-solid trump sweep readiness
  const highTrumpHonors = (hasTrumpJ ? 1 : 0) + (hasSameColorJ ? 1 : 0) + (hasTrumpA ? 1 : 0);
  const hasMighty = hand.some(c => c.id === '♠A');
  const rockSolidSweep =
    isNap &&
    (
      (myTrumpCount >= 5 && highTrumpHonors >= 2 && (sideMasters >= 1 || hasMighty)) ||
      (myTrumpCount >= 6 && highTrumpHonors >= 1) ||
      (myTrumpCount >= 4 && unseenTrumps <= 4 && highTrumpHonors >= 2 && sideMasters >= 2) ||
      (napNeed <= 3 && myTrumpCount >= 3 && highTrumpHonors >= 1)
    );

  // Thin-trump Napoleon who risks running out of trumps if pulling aggressively
  const thinTrumpNap =
    isNap &&
    ((myTrumpCount <= 3 && unseenTrumps >= 5) || (myTrumpCount === 4 && highTrumpHonors === 0 && unseenTrumps >= 6));

  for (const s of SUITS) {
    if (s === trump) continue;
    const twoId = `${s}2`;
    if (!hand.some(c => c.id === twoId)) continue;

    // Exact remaining cards of suit `s` outside my hand & seenIds (Napoleon's seenIds already contains discardedKitty!)
    const unseenInS = countUnseenInSuit(s, hand, seenIds);
    const trueR = Math.max(0, unseenInS - (unknownKittyCount > 0 ? Math.min(1, Math.floor((unseenInS / 40) * unknownKittyCount)) : 0));

    let knownVoidsInS = 0;
    for (let p = 0; p < 5; p++) {
      if (p !== seat && voids[p]?.[s]) knownVoidsInS++;
    }
    const allFollowProb = computeAllFourFollowProb(unseenInS, hand.length, knownVoidsInS, unknownKittyCount);

    // Exact killer-card check:
    //  - sameColor suit's `2` loses to 裏J (7000 > 6000)
    //  - ♠2 (when trump !== ♠) loses to ♠A (9000 > 6000) — and collides with Deputy's called ♠A!
    let killerThreat: 'NONE' | 'URA_J' | 'MIGHTY' = 'NONE';
    if (s === sameColor) {
      const uraId = `${sameColor}J`;
      if (!hand.some(c => c.id === uraId) && !seenIds?.has(uraId)) {
        killerThreat = 'URA_J';
      }
    } else if (s === '♠') {
      if (!hand.some(c => c.id === '♠A') && !seenIds?.has('♠A')) {
        killerThreat = 'MIGHTY';
      }
    }

    const holdsSameAce = hand.some(c => c.id === `${s}A` && c.id !== '♠A');
    const holdsSameKing = hand.some(c => c.id === `${s}K`);
    const mySuitLen = suitCounts[s] || 0;
    const napVoidInS = !!voids[contract.nap]?.[s];

    // Pattern 0: Trick 0 with BOTH `${s}A` and `${s}2`!
    // Never cash `${s}A` on Trick 0 when `trueR >= 10` & no killer — it drains 4 cards of `s` and ruins Trick-1 Same-2!
    if (trickNo === 0) {
      if (holdsSameAce && killerThreat === 'NONE' && trueR >= 10 && knownVoidsInS === 0) {
        out[s] = {
          suit: s,
          pattern: 'TRICK0_PROTECT_A_PLUS_2',
          trueRemainingInSuit: trueR,
          allFollowProb,
          killerThreat,
          sideTwoLeadAdj: -20, // Trick 0 Same-2 is OFF anyway
          sameSuitAceTrick0Adj: -46, // Hold `${s}A` for after Trick-1 `${s}2` + trump pull!
          trumpLeadAdj: 12, // Pull Trump Round 1 on Trick 0 cleanly!
        };
      } else {
        out[s] = {
          suit: s,
          pattern: 'NONE',
          trueRemainingInSuit: trueR,
          allFollowProb,
          killerThreat,
          sideTwoLeadAdj: 0,
          sameSuitAceTrick0Adj: 0,
          trumpLeadAdj: 0,
        };
      }
      continue;
    }

    // Pattern 1: Killer card still live in enemy hands -> NEVER lead this side-2 before trumps/safe low cards!
    if (killerThreat !== 'NONE') {
      out[s] = {
        suit: s,
        pattern: 'KILLER_BLOCKED',
        trueRemainingInSuit: trueR,
        allFollowProb,
        killerThreat,
        sideTwoLeadAdj: -10,
        sameSuitAceTrick0Adj: 0,
        trumpLeadAdj: 10,
      };
      continue;
    }

    // Pattern 2: Known void, low remaining R <= 9 (void risk >= 20%), or Trump Round 2+ already happened (discards created voids!)
    const postRound2Cliff = trumpsPlayed >= 5 && unseenTrumps <= 4;
    if (knownVoidsInS > 0 || trueR <= 9 || allFollowProb < 0.80 || (postRound2Cliff && allFollowProb < 0.90)) {
      out[s] = {
        suit: s,
        pattern: 'LOW_R_OR_POST_ROUND2_SKIP',
        trueRemainingInSuit: trueR,
        allFollowProb,
        killerThreat,
        sideTwoLeadAdj: knownVoidsInS > 0 ? -11 : -8,
        sameSuitAceTrick0Adj: 0,
        trumpLeadAdj: isNap ? 10 : 0,
      };
      continue;
    }

    // Pattern 3: Rock-solid trump sweep Napoleon -> do NOT gamble 9-14% natural-void disaster when trumps + masters clinch!
    if (rockSolidSweep && !holdsSameAce && trickNo <= 4) {
      out[s] = {
        suit: s,
        pattern: 'ROCK_SOLID_TRUMP_SWEEP',
        trueRemainingInSuit: trueR,
        allFollowProb,
        killerThreat,
        sideTwoLeadAdj: -8,
        sameSuitAceTrick0Adj: 0,
        trumpLeadAdj: 16,
      };
      continue;
    }

    // Pattern 4: Deputy Golden Side-2 (Trick 1..2, before Round-2 cliff, trueR >= 11, Nap not void in s)
    if (isDeputy && !isNap) {
      if (trickNo >= 1 && trickNo <= 2 && trumpsPlayed <= 5 && trueR >= 11 && !napVoidInS) {
        out[s] = {
          suit: s,
          pattern: 'DEPUTY_GOLDEN_SIDE_TWO',
          trueRemainingInSuit: trueR,
          allFollowProb,
          killerThreat,
          sideTwoLeadAdj: trueR >= 12 ? 32 : 24,
          sameSuitAceTrick0Adj: 0,
          trumpLeadAdj: -8, // Fire side-2 ONCE so Nap smears a face, then transfer lead back via trump next trick!
        };
      } else {
        out[s] = {
          suit: s,
          pattern: 'LOW_R_OR_POST_ROUND2_SKIP',
          trueRemainingInSuit: trueR,
          allFollowProb,
          killerThreat,
          sideTwoLeadAdj: -8,
          sameSuitAceTrick0Adj: 0,
          trumpLeadAdj: 8,
        };
      }
      continue;
    }

    const sameAceSeen = !holdsSameAce && !!seenIds?.has(`${s}A`);
    const sameAceUnseen = !holdsSameAce && !sameAceSeen;
    const holdsSameMaster = holdsSameAce || (holdsSameKing && sameAceSeen);

    // Pattern 4b: Trap-Hold vs Lead for K+2 (when A is unseen and we hold >=2 cards in suit, trueR >= 10):
    // Leading `2` exposes Same-2 so enemy `A` ducks (0pt), whereas holding `2` traps `A` and promotes `K` to master!
    if (!params.isDeputy && mySuitLen >= 2 && holdsSameKing && sameAceUnseen && trueR >= 10) {
      out[s] = {
        suit: s,
        pattern: 'TRAP_HOLD_OVER_LEAD',
        trueRemainingInSuit: trueR,
        allFollowProb,
        killerThreat,
        sideTwoLeadAdj: -18,
        sameSuitAceTrick0Adj: 0,
        trumpLeadAdj: 8,
      };
      continue;
    }

    // Pattern 5: Napoleon Golden Window (Trick 1..3, pre-Round-2 discard cliff, trueR >= 11, zero killer, zero void)
    if (trickNo >= 1 && trickNo <= 3 && trumpsPlayed <= 5 && trueR >= 11) {
      if (holdsSameMaster) {
        // GOLDEN A+2 SEQUENCE: fire `2` NOW (90.6%+ follow) -> pull trumps -> cash `A` (or promoted `K`) later!
        out[s] = {
          suit: s,
          pattern: 'GOLDEN_WINDOW_A_PLUS_2',
          trueRemainingInSuit: trueR,
          allFollowProb,
          killerThreat,
          sideTwoLeadAdj: 48,
          sameSuitAceTrick0Adj: 0,
          trumpLeadAdj: -16,
        };
        continue;
      }
      if (thinTrumpNap) {
        // THIN TRUMP NAPOLEON: take free trick + tempo with side-2 BEFORE depleting thin trumps!
        out[s] = {
          suit: s,
          pattern: 'GOLDEN_WINDOW_THIN_TRUMP',
          trueRemainingInSuit: trueR,
          allFollowProb,
          killerThreat,
          sideTwoLeadAdj: trueR >= 12 ? 44 : 36,
          sameSuitAceTrick0Adj: 0,
          trumpLeadAdj: -18,
        };
        continue;
      }
      if (mySuitLen === 1) {
        // Singleton `2` with trueR >= 11 (91-94% follow, all 5 faces outside!):
        // Prime Golden Window on Trick 1 (between Trump R1 & R2), or when trumps aren't strong enough to sweep immediately.
        const shouldFireNow = trickNo === 1 && (trueR >= 12 || myTrumpCount <= 4);
        out[s] = {
          suit: s,
          pattern: 'GOLDEN_WINDOW_SIDE_TWO',
          trueRemainingInSuit: trueR,
          allFollowProb,
          killerThreat,
          sideTwoLeadAdj: shouldFireNow ? (trueR >= 12 ? 32 : 24) : 14,
          sameSuitAceTrick0Adj: 0,
          trumpLeadAdj: shouldFireNow && myTrumpCount <= 4 ? -6 : 0,
        };
        continue;
      }
    }

    // Pattern 6: Trap-Hold vs Lead (Napoleon only: `mySuitLen` is 2-3 cards + `2`, NO suit master, `trueR` is 10-11):
    // Leading `2` exposes Same-2 so enemies dodge with low cards (0-1pt), whereas holding `2` to ambush enemy A/K yields 2-4pts!
    if (!params.isDeputy && mySuitLen >= 2 && !holdsSameMaster && trueR >= 10) {
      out[s] = {
        suit: s,
        pattern: 'TRAP_HOLD_OVER_LEAD',
        trueRemainingInSuit: trueR,
        allFollowProb,
        killerThreat,
        sideTwoLeadAdj: -18,
        sameSuitAceTrick0Adj: 0,
        trumpLeadAdj: 8,
      };
      continue;
    }

    out[s] = {
      suit: s,
      pattern: 'NONE',
      trueRemainingInSuit: trueR,
      allFollowProb,
      killerThreat,
      sideTwoLeadAdj: 0,
      sameSuitAceTrick0Adj: 0,
      trumpLeadAdj: 0,
    };
  }

  return out;
}

// ==========================================
// 3. Yoromeki (♥Q) × Mighty (♠A) Behind-Seats-Only Risk & ♥Q Guard Engine
// ==========================================

export interface BehindHeartQRisk {
  /** Conditional probability [0..1] that an ENEMY seat strictly BEHIND me in this trick holds ♥Q */
  enemyBehindRisk: number;
  /** Number of enemy seats behind me that could legally still hold ♥Q */
  eligibleEnemyBehindCount: number;
  /** True when ♠A is 100% immune to ♥Q sniping in THIS trick (either ♥Q seen/in hand OR zero enemy ♥-holders behind!) */
  mightySafeThisTrick: boolean;
}

/**
 * Computes exact behind-seats-only conditional probability that playing ♠A RIGHT NOW gets sniped by ♥Q.
 * Distinguishes:
 *  - Leading (all 4 other seats behind) vs 2nd/3rd/4th/5th seat (only remaining seats behind)
 *  - Teammate behind (never snipes our ♠A!) vs Enemy behind
 *  - Heart-void seats behind (0% chance of holding ♥Q!)
 *  - Optional Bayesian `heartQSeatBias` from negative inference!
 */
export function computeBehindHeartQRisk(params: {
  seat: number;
  hand: Card[];
  trick: TrickEntry[];
  voids: Array<Record<string, boolean>>;
  seenIds?: Set<string>;
  isTeammateSeat: (s: number) => boolean;
  heartQSeatBias?: number[];
}): BehindHeartQRisk {
  const { seat, hand, trick, voids, seenIds, isTeammateSeat, heartQSeatBias } = params;

  // If ♥Q is already in trick, playing ♠A is 100% lethal (handled by hard filter, but mark risk = 1)
  if (trick.some(t => t.card.id === '♥Q')) {
    return { enemyBehindRisk: 1, eligibleEnemyBehindCount: 1, mightySafeThisTrick: false };
  }
  // If ♥Q is in my hand or already played/discarded -> 100% safe!
  if (hand.some(c => c.id === '♥Q') || seenIds?.has('♥Q')) {
    return { enemyBehindRisk: 0, eligibleEnemyBehindCount: 0, mightySafeThisTrick: true };
  }
  // 5th seat -> nobody behind!
  if (trick.length >= 4) {
    return { enemyBehindRisk: 0, eligibleEnemyBehindCount: 0, mightySafeThisTrick: true };
  }

  const seatsBehind: number[] = [];
  if (trick.length === 0) {
    for (let s = 0; s < 5; s++) if (s !== seat) seatsBehind.push(s);
  } else {
    for (let k = trick.length + 1; k < 5; k++) {
      seatsBehind.push((trick[0].seat + k) % 5);
    }
  }

  // Compute normalized posterior across ALL 4 other seats (not void in ♥)
  let totalWeight = 0;
  let enemyBehindWeight = 0;
  let eligibleEnemyBehindCount = 0;
  for (let s = 0; s < 5; s++) {
    if (s === seat) continue;
    if (voids[s]?.['♥']) continue;
    const w = heartQSeatBias ? Math.max(0, heartQSeatBias[s] ?? 1) : 1;
    if (w <= 0) continue;
    totalWeight += w;
    if (seatsBehind.includes(s) && !isTeammateSeat(s)) {
      enemyBehindWeight += w;
      eligibleEnemyBehindCount++;
    }
  }

  if (totalWeight <= 0 || eligibleEnemyBehindCount === 0) {
    return { enemyBehindRisk: 0, eligibleEnemyBehindCount: 0, mightySafeThisTrick: true };
  }
  const risk = Math.max(0, Math.min(1, enemyBehindWeight / totalWeight));
  return {
    enemyBehindRisk: risk,
    eligibleEnemyBehindCount,
    mightySafeThisTrick: risk <= 0.02,
  };
}

/**
 * Checks whether an enemy seat behind us can still hold ♠A (for ♥Q guard discipline when ♥ is led).
 */
export function canEnemyHoldMightyBehind(params: {
  seat: number;
  hand: Card[];
  trick: TrickEntry[];
  voids: Array<Record<string, boolean>>;
  seenIds?: Set<string>;
  isTeammateSeat: (s: number) => boolean;
}): boolean {
  const { seat, hand, trick, voids, seenIds, isTeammateSeat } = params;
  if (hand.some(c => c.id === '♠A') || seenIds?.has('♠A')) return false;
  if (trick.some(t => t.card.id === '♠A')) return false;
  if (trick.length >= 4) return false;

  const startK = trick.length === 0 ? 1 : trick.length + 1;
  const anchor = trick.length === 0 ? seat : trick[0].seat;
  for (let k = startK; k < 5; k++) {
    const s = (anchor + k) % 5;
    if (s === seat || isTeammateSeat(s)) continue;
    if (!voids[s]?.['♠']) return true;
  }
  return false;
}

// ==========================================
// 4. Color Overruff Risk, Secret Deputy Stealth & Mid-Game All-Take Reserve
// ==========================================

export interface OverruffEvaluation {
  isOverruffingEnemyTrump: boolean;
  enemyCanOverOverruffBehind: boolean;
  /** Penalty to add to `cost` when overruffing with a precious trump into an enemy higher trump behind */
  overruffPenalty: number;
}

/**
 * Exact Color Overruff / Underruff Seat-Order Filter:
 * When an enemy has already ruffed/played a trump and we are considering overruffing with card `c`,
 * checks whether an unplayed enemy behind us (especially Napoleon!) can over-overruff us on a cheap trick.
 */
export function evaluateColorOverruffRisk(params: {
  card: Card;
  seat: number;
  hand: Card[];
  trick: TrickEntry[];
  contract: Contract;
  curWinPow: number;
  allyWinning: boolean;
  trickPts: number;
  voids: Array<Record<string, boolean>>;
  seenIds?: Set<string>;
  seatsBehind: number[];
  isTeammateSeat: (s: number) => boolean;
  onNapSide: boolean;
}): OverruffEvaluation {
  const none: OverruffEvaluation = { isOverruffingEnemyTrump: false, enemyCanOverOverruffBehind: false, overruffPenalty: 0 };
  const { card, hand, trick, contract, curWinPow, allyWinning, trickPts, voids, seenIds, seatsBehind, isTeammateSeat, onNapSide } = params;
  if (!contract || contract.suit === 'NT' || allyWinning || seatsBehind.length === 0) return none;
  // Must already have an enemy trump (5000..8000) winning the trick
  if (curWinPow < 5000 || curWinPow >= 9000) return none;
  const trump = contract.suit as Suit;
  const sameColor = sameColorSuitOf(trump);
  const myPow = powerWithSameTwoMode(contract, 1, card, [...trick, { seat: params.seat, card }], false);
  if (myPow < 5000 || myPow <= curWinPow) return none;

  const ledSuit = trick[0].card.suit;
  // Check which unseen cards strictly beat `myPow`
  const mightyUnseen = !hand.some(h => h.id === '♠A') && !seenIds?.has('♠A') && !trick.some(t => t.card.id === '♠A');
  const trumpJId = `${trump}J`;
  const uraJId = `${sameColor}J`;
  const trumpJUnseen = !hand.some(h => h.id === trumpJId) && !seenIds?.has(trumpJId) && !trick.some(t => t.card.id === trumpJId);
  const uraJUnseen = !hand.some(h => h.id === uraJId) && !seenIds?.has(uraJId) && !trick.some(t => t.card.id === uraJId);

  let higherUnseenTrumps = 0;
  if (myPow < 9000 && mightyUnseen) higherUnseenTrumps++;
  if (myPow < 8000 && trumpJUnseen) higherUnseenTrumps++;
  if (myPow < 7000 && uraJUnseen) higherUnseenTrumps++;
  if (myPow < 6000) {
    const myRankIdx = RANK_IDX[card.rank] ?? 0;
    const ids = SUIT_RANK_IDS[trump];
    for (let r = myRankIdx + 1; r < 13; r++) {
      if (RANKS[r] === 'J') continue;
      const id = ids[r];
      if (!hand.some(h => h.id === id) && !seenIds?.has(id) && !trick.some(t => t.card.id === id)) {
        higherUnseenTrumps++;
      }
    }
  }
  if (higherUnseenTrumps === 0) {
    return { isOverruffingEnemyTrump: true, enemyCanOverOverruffBehind: false, overruffPenalty: 0 };
  }

  // Check if any ENEMY behind us can actually play a trump/role card here
  let napBehindCanOverruff = false;
  let otherEnemyBehindCanOverruff = false;
  for (const s of seatsBehind) {
    if (isTeammateSeat(s)) continue;
    const canPlayTrump = ledSuit === trump || !!voids[s]?.[ledSuit];
    const canPlayUraJ = (ledSuit === sameColor || !!voids[s]?.[ledSuit]) && uraJUnseen && myPow < 7000;
    const canPlayMighty = (ledSuit === '♠' || !!voids[s]?.[ledSuit]) && mightyUnseen && myPow < 9000;
    const trumpNotVoid = !voids[s]?.[trump];
    if ((canPlayTrump && trumpNotVoid) || canPlayUraJ || canPlayMighty) {
      if (!onNapSide && s === contract.nap) napBehindCanOverruff = true;
      else otherEnemyBehindCanOverruff = true;
    }
  }

  if (!napBehindCanOverruff && !otherEnemyBehindCanOverruff) {
    return { isOverruffingEnemyTrump: true, enemyCanOverOverruffBehind: false, overruffPenalty: 0 };
  }

  // Expensive high trump (裏J / trumpA / trumpK / 正J into ♠A) wasted on a <= 2pt trick right before Napoleon!
  const isPreciousTrump =
    myPow === 8000 ||
    myPow === 7000 ||
    (card.suit === trump && (card.rank === 'A' || card.rank === 'K'));

  let penalty = 0;
  if (trickPts <= 2) {
    if (napBehindCanOverruff) {
      penalty = isPreciousTrump ? (trickPts <= 1 ? 520 : 380) : (trickPts === 0 ? 240 : 120);
    } else if (otherEnemyBehindCanOverruff && isPreciousTrump && trickPts <= 1) {
      penalty = 260;
    }
  }
  return {
    isOverruffingEnemyTrump: true,
    enemyCanOverOverruffBehind: true,
    overruffPenalty: penalty,
  };
}

export interface NearCriticalEvaluation {
  /** True when points already in trick strictly exceed Napoleon's remaining defense margin */
  strictCritical: boolean;
  /** True when losing this trick strictly defeats Napoleon OR trailing face drops can push Alliance over budget */
  mustWinCritical: boolean;
  allyPts: number;
  allyMargin: number;
  trailingRiskFaces: number;
}

/**
 * Evaluates whether losing the current trick can defeat Napoleon directly OR barely
 * via trailing players dropping face cards ("後続が全員絵札を出してちょうど負けるくらい").
 */
export function computeNearCriticalTrailingFaces(params: {
  contract: Contract;
  seat?: number;
  points?: number[];
  allianceKittyPoints?: number;
  trickPts: number;
  seatsBehindCount: number;
  nonWinMustDonateFace?: boolean;
  trickNo?: number;
  unseenRemainingFaces?: number;
}): NearCriticalEvaluation {
  const {
    contract,
    seat = -1,
    points,
    allianceKittyPoints = 0,
    trickPts,
    seatsBehindCount,
    nonWinMustDonateFace = false,
    trickNo = 0,
    unseenRemainingFaces,
  } = params;

  let allyPts = allianceKittyPoints;
  if (Array.isArray(points) && points.length === 5) {
    const effDep = !contract.solo
      ? (contract.deputy >= 0 ? contract.deputy : (seat >= 0 && seat !== contract.nap ? seat : -1))
      : -1;
    for (let i = 0; i < 5; i++) {
      if (i === contract.nap) continue;
      if (effDep >= 0 && i === effDep) continue;
      allyPts += points[i] || 0;
    }
  }
  const allyMargin = 20 - contract.num - allyPts;
  const myDuckFace = nonWinMustDonateFace ? 1 : 0;
  const strictCritical = allyPts + trickPts > 20 - contract.num;
  const activeThreat = trickPts >= 1 || myDuckFace >= 1 || allyPts >= 1 || contract.num >= 19 || trickNo >= 5;
  const rawBehind = Math.max(0, seatsBehindCount);
  const cappedBehind = unseenRemainingFaces !== undefined
    ? Math.min(rawBehind, Math.max(0, unseenRemainingFaces))
    : rawBehind;
  const trailingRiskFaces = activeThreat ? cappedBehind : 0;
  const mustWinCritical = strictCritical || (allyPts + trickPts + myDuckFace + trailingRiskFaces > 20 - contract.num);
  return {
    strictCritical,
    mustWinCritical,
    allyPts,
    allyMargin,
    trailingRiskFaces,
  };
}

export type ContractPlayTier = 'STANDARD' | 'SWEEP_18' | 'SWEEP_19' | 'ALL_OUT_20';

export interface ContractPlayTierInfo {
  tier: ContractPlayTier;
  allyPts: number;
  remainingFaceSlack: number;
  /** True for 18, 19, 20 declarations */
  isHighSweepContract: boolean;
  /** True on Napoleon side when 0 face slack remains: 20, 19(1捨て), 18(2捨て), or after enemy took remaining slack */
  isZeroSlackSweep: boolean;
  /** True on Napoleon side for 18/19/20 when intentional CONCEDE_LOSERS / 0pt ducking must be suppressed */
  disableIntentionalConcede: boolean;
}

/**
 * Separates contract play behavior cleanly across tiers:
 *  - <= 17 (STANDARD): normal tempo control (NT CONCEDE_LOSERS + 20pt bust avoidance)
 *  - 18 (SWEEP_18, esp. 2-face kitty): 0-slack or 1-2 slack sweep; never intentionally give away enemy tempo
 *  - 19 (SWEEP_19, esp. 1-face kitty): 0-slack or 1-slack sweep; never intentionally lose when 1 kitty face dropped
 *  - 20 (ALL_OUT_20): all-out 20-point sweep; zero concessions allowed
 */
export function evaluateContractPlayTier(params: {
  contract?: Contract | null;
  seat?: number;
  hand?: Card[];
  points?: number[];
  allianceKittyPoints?: number;
  allyPts?: number;
  onNapSide?: boolean;
}): ContractPlayTierInfo {
  const { contract, seat = -1, hand, points, allianceKittyPoints = 0 } = params;
  if (!contract) {
    return {
      tier: 'STANDARD',
      allyPts: allianceKittyPoints,
      remainingFaceSlack: 20,
      isHighSweepContract: false,
      isZeroSlackSweep: false,
      disableIntentionalConcede: false,
    };
  }

  let onNapSide = params.onNapSide;
  if (onNapSide === undefined) {
    const nap = contract.nap;
    const isSelfDep = !contract.solo && seat >= 0 && seat !== nap && (
      (contract.revealedCall && seat === contract.deputy) ||
      (contract.deputy >= 0 && seat === contract.deputy) ||
      (!!contract.call && !!hand && hand.some(h => h.id === contract.call!.id))
    );
    onNapSide = seat === nap || isSelfDep;
  }

  let allyPts = params.allyPts;
  if (allyPts === undefined) {
    allyPts = allianceKittyPoints;
    if (Array.isArray(points) && points.length === 5) {
      const nap = contract.nap;
      const dep = !contract.solo
        ? (contract.deputy >= 0 ? contract.deputy : (seat >= 0 && seat !== nap && onNapSide ? seat : -1))
        : -1;
      for (let i = 0; i < 5; i++) {
        if (i === nap) continue;
        if (dep >= 0 && i === dep) continue;
        allyPts += points[i] || 0;
      }
    }
  }

  const tier: ContractPlayTier =
    contract.num >= 20 ? 'ALL_OUT_20' :
    contract.num === 19 ? 'SWEEP_19' :
    contract.num === 18 ? 'SWEEP_18' :
    'STANDARD';

  const remainingFaceSlack = Math.max(0, 20 - contract.num - allyPts);
  const isHighSweepContract = contract.num >= 18;
  const isZeroSlackSweep = !!onNapSide && (contract.num >= 20 || (isHighSweepContract && remainingFaceSlack === 0));
  const disableIntentionalConcede = !!onNapSide && isHighSweepContract && (contract.num >= 20 || remainingFaceSlack <= 1 || allyPts >= 1 || contract.num === 18);

  return {
    tier,
    allyPts,
    remainingFaceSlack,
    isHighSweepContract,
    isZeroSlackSweep,
    disableIntentionalConcede,
  };
}

/**
 * Returns true when Napoleon led a strong winning card (live Same-2 '2' on trickNo>=1,
 * an 'A', or a role card ♠A/♥Q/正J/裏J) AND still holds the current lead — in this case
 * a 2nd/3rd-seat secret Deputy does NOT need to expose/waste the called card.
 */
function localTrickCardPower(
  contract: Contract,
  trickNo: number,
  card: Card,
  trick: TrickEntry[],
): number {
  const trump = contract.suit === 'NT' ? '' : contract.suit;
  const sc = trump ? sameColorSuitOf(trump as Suit) : '';
  if (card.id === '♥Q') {
    if (trick.some(t => t.card?.id === '♠A')) return 10000;
    if (trump && card.suit === trump) return 5000 + (RANK_IDX[card.rank] ?? 0);
    if (trick[0]?.card && card.suit === trick[0].card.suit) return 3000 + (RANK_IDX[card.rank] ?? 0);
    return 1000 + (RANK_IDX[card.rank] ?? 0);
  }
  if (card.id === '♠A') return 9000;
  if (trump && card.rank === 'J' && card.suit === trump) return 8000;
  if (trump && card.rank === 'J' && card.suit === sc) return 7000;
  const ledSuit = trick[0]?.card?.suit;
  if (card.rank === '2' && trickNo > 0 && ledSuit && card.suit === ledSuit && trick.every(t => t.card?.suit === ledSuit)) {
    return 6000;
  }
  const r = RANK_IDX[card.rank] ?? 0;
  if (trump && card.suit === trump) return 5000 + r;
  if (ledSuit && card.suit === ledSuit) return 3000 + r;
  return 1000 + r;
}

export function isNapStrongLeadHold(params: {
  contract?: Contract | null | undefined;
  trick?: TrickEntry[];
  trickNo?: number;
  seat?: number;
  allyWinning?: boolean;
  curWinSeat?: number;
  seatsBehind?: number[];
  voids?: Array<Record<string, boolean>>;
  seenIds?: Set<string> | null;
  playedCards?: Card[];
  discardedKitty?: Card[];
  hand?: Card[];
}): boolean {
  const {
    contract,
    trick = [],
    trickNo = 0,
    allyWinning,
    curWinSeat,
    seatsBehind,
    voids,
    seenIds,
    playedCards,
    discardedKitty,
    hand,
  } = params;
  if (!contract || contract.solo || !trick.length) return false;
  let best = trick[0];
  let bestPow = localTrickCardPower(contract, trickNo, best.card, trick);
  for (let i = 1; i < trick.length; i++) {
    const p = localTrickCardPower(contract, trickNo, trick[i].card, trick);
    if (p > bestPow) {
      bestPow = p;
      best = trick[i];
    }
  }
  if (best.seat !== contract.nap) return false;
  if (allyWinning === false && bestPow < 6000) return false;
  if (curWinSeat !== undefined && curWinSeat !== contract.nap && bestPow < 6000) return false;
  const winCard = best.card;
  if (!winCard) return false;

  if (winCard.rank === 'A') return true;
  if (winCard.id === '♠A' || winCard.id === '♥Q') return true;
  if (
    contract.suit !== 'NT' &&
    winCard.rank === 'J' &&
    (winCard.suit === contract.suit || isSameColorSuit(winCard.suit, contract.suit))
  ) {
    return true;
  }

  const isAccountedFor = (id: string): boolean => {
    for (let t = 0; t < trick.length; t++) {
      if (trick[t].card?.id === id) return true;
    }
    if (hand?.some(h => h.id === id)) return true;
    if (seenIds?.has(id)) return true;
    if (playedCards?.some(pc => pc?.id === id)) return true;
    if (discardedKitty?.some(dc => dc?.id === id)) return true;
    return false;
  };

  if (winCard.rank === 'K' && isAccountedFor(`${winCard.suit}A`)) {
    const isNT = contract.suit === 'NT';
    const scSuit = !isNT ? sameColorSuitOf(contract.suit) : null;
    const ledSuit = trick[0]?.card?.suit;
    const sameSuitAll = !!ledSuit && winCard.suit === ledSuit;
    const behindList = seatsBehind ?? (() => {
      const out: number[] = [];
      for (let k = trick.length + 1; k < 5; k++) out.push((trick[0].seat + k) % 5);
      return out;
    })();
    const enemyVoidInSuit = !isNT && !!voids && winCard.suit !== contract.suit &&
      behindList.some(s => !!voids[s]?.[winCard.suit]);

    // On Trick 0, Same-2 is OFF and ♥Q cannot beat K: if Napoleon plays ♠K while Deputy holds/sees ♠A,
    // ♠K is recognized as a winning card (or ♠J draw) so Deputy NEVER wastes Mighty (♠A) on Trick 0!
    if (trickNo === 0 && winCard.id === '♠K' && (sameSuitAll || isNT || contract.suit === '♠')) {
      return true;
    }

    const trumpJBlocked = !isNT && winCard.suit === contract.suit && !isAccountedFor(`${winCard.suit}J`);
    const uraJBlocked = !isNT && scSuit === winCard.suit && !isAccountedFor(`${winCard.suit}J`);
    if (!trumpJBlocked && !uraJBlocked && !enemyVoidInSuit) {
      if (trickNo === 0) {
        return true;
      }
      if (isAccountedFor(`${winCard.suit}2`)) {
        return true;
      }
    }
  }

  const leadCard = trick[0]?.card;
  if (trick[0]?.seat === contract.nap && leadCard && leadCard.rank === '2' && trickNo >= 1) {
    const ledSuit = leadCard.suit;
    for (let i = 0; i < trick.length; i++) {
      if (trick[i].card?.suit !== ledSuit) return false;
    }
    const needBehind = 4 - trick.length;
    if (needBehind <= 0) return true;
    const behindList = seatsBehind ?? (() => {
      const out: number[] = [];
      for (let k = trick.length + 1; k < 5; k++) out.push((trick[0].seat + k) % 5);
      return out;
    })();
    if (voids) {
      for (let i = 0; i < behindList.length; i++) {
        if (voids[behindList[i]]?.[ledSuit]) return false;
      }
    }
    if (seenIds || hand || playedCards || discardedKitty) {
      let accounted = 0;
      for (let r = 0; r < RANKS.length; r++) {
        const id = `${ledSuit}${RANKS[r]}`;
        if (isAccountedFor(id)) accounted++;
      }
      if ((13 - accounted) < needBehind) return false;
    }
    return true;
  }

  return false;
}

/**
 * Napoleon-Aware Secret Deputy Stealth Reveal Decision:
 * Determines the exact cost adjustment for playing the unrevealed call card:
 *  - If Napoleon leads a live Same-2 '2', 'A', or role card and holds the win -> STAY STEALTH (+260)
 *  - If Napoleon sits BEHIND us and can realistically win/ruff this trick -> STAY STEALTH (+240)
 *  - If Napoleon ALREADY played and is losing, OR Napoleon sits behind but CANNOT beat curW -> RESCUE on >=2pt trick (-110)
 */
export function evaluateSecretDeputyRevealCost(params: {
  contract: Contract;
  trick: TrickEntry[];
  trickNo: number;
  trickPts: number;
  curWinPow: number;
  allyWinning: boolean;
  seatsBehind: number[];
  voids: Array<Record<string, boolean>>;
  unseenTrumps: number;
  mustWinCritical?: boolean;
  points?: number[];
  allianceKittyPoints?: number;
  seat?: number;
  nonWinMustDonateFace?: boolean;
  napStrongLeadHold?: boolean;
  isFirstRoundCallSuit?: boolean;
  hand?: Card[];
  seenIds?: Set<string> | null;
  playedCards?: Card[];
  discardedKitty?: Card[];
  curWinSeat?: number;
}): number {
  const {
    contract,
    trick,
    trickNo,
    trickPts,
    curWinPow,
    allyWinning,
    seatsBehind,
    voids,
    unseenTrumps,
    mustWinCritical,
    points,
    allianceKittyPoints = 0,
    seat = -1,
    nonWinMustDonateFace = false,
    napStrongLeadHold,
    isFirstRoundCallSuit,
    hand,
    seenIds,
    playedCards,
    discardedKitty,
    curWinSeat,
  } = params;
  const highBid = contract.num >= 17;
  const ledSuit = trick[0]?.card?.suit;
  const callCard = contract.call;
  const isCallSuitTrick = !!ledSuit && !!callCard && ledSuit === callCard.suit;
  const isRoleOrFaceCall = !!callCard && (
    IS_FACE[callCard.rank] ||
    callCard.id === '♠A' ||
    callCard.id === '♥Q' ||
    (contract.suit !== 'NT' && callCard.rank === 'J' && (callCard.suit === contract.suit || isSameColorSuit(callCard.suit, contract.suit)))
  );
  const isTwoOrThreeAfterLead = trick.length === 1 || trick.length === 2;
  const isFourOrFiveOnZeroPts = trick.length >= 3 && trickPts === 0;
  const effFirstRoundCall = isFirstRoundCallSuit ?? (trickNo === 0);

  let isCriticalNow = !!mustWinCritical;
  if (!isCriticalNow) {
    const nearCrit = computeNearCriticalTrailingFaces({
      contract,
      seat,
      points,
      allianceKittyPoints,
      trickPts,
      seatsBehindCount: seatsBehind.length,
      nonWinMustDonateFace,
      trickNo,
    });
    if (nearCrit.mustWinCritical) isCriticalNow = true;
  }

  // When Napoleon is leading a live Same-2 '2', an 'A', a winning 'K', or a role card and still holds the lead, keep called card hidden
  const effNapStrongLeadHold = napStrongLeadHold ?? isNapStrongLeadHold({
    contract,
    trick,
    trickNo,
    allyWinning,
    curWinSeat,
    seatsBehind,
    voids,
    seenIds,
    playedCards,
    discardedKitty,
    hand,
  });
  if (effNapStrongLeadHold) {
    return 260;
  }

  // 4th/5th seat on called suit with 0 face cards in trick (and non-critical): allow ducking/passing ("全く絵札でなかったらスルーも")
  if (isCallSuitTrick && isFourOrFiveOnZeroPts && !isCriticalNow) {
    return 185;
  }

  // 2nd/3rd seat after lead on 1st round of called suit: reveal called role/face card unconditionally (and any callCard on 17+)
  if (isCallSuitTrick && effFirstRoundCall && isTwoOrThreeAfterLead && (highBid || isRoleOrFaceCall)) {
    return -180;
  }

  if (allyWinning) {
    if (highBid && seatsBehind.length > 0 && curWinPow < 9000) {
      // On 17-20 high bids, don't stay passive behind if enemies can beat a weak ally card (<7000).
      if (curWinPow >= 7000) return 80;
      return -60;
    }
    return 320; // Never reveal to overtake Napoleon!
  }

  // On 17-20 high bids OR any trick whose loss/trailing faces can defeat Napoleon (副官→ナポレオン included!),
  // Deputy MUST reveal/step in immediately rather than gambling on Napoleon behind holding Mighty!
  if (highBid || isCriticalNow) {
    return -180;
  }

  const napSeat = contract.nap;
  const napBehind = seatsBehind.includes(napSeat);
  const isNT = contract.suit === 'NT';

  if (napBehind) {
    const napVoidInLed = !!ledSuit && !!voids[napSeat]?.[ledSuit];
    const napTrumpVoid = !isNT && !!voids[napSeat]?.[contract.suit];
    const napCanRuff = !isNT && napVoidInLed && !napTrumpVoid && unseenTrumps >= 1 && curWinPow < 8000;
    // Only assume Napoleon can follow higher if ledSuit IS trump (Napoleon's strong suit) or enemy is winning with a weak <=10 card!
    const napLikelyBeatsFollow = !napVoidInLed && (
      (!isNT && ledSuit === contract.suit && !napTrumpVoid && curWinPow < 7000) ||
      (curWinPow <= 3008)
    );
    if (napCanRuff || napLikelyBeatsFollow) {
      // Napoleon still sits behind and can realistically win this trick himself -> stay stealth!
      return trickPts >= 3 ? 65 : 210;
    }
  }

  // Napoleon already played (and is losing) OR sits behind with no realistic way to beat curW!
  if (trickPts >= 2) return -115;
  if (trickPts === 1 && trickNo >= 5) return -55;
  return 155;
}

export interface MidGameAllTakePlan {
  /** Napoleon side must reserve at least 1 guaranteed low loser card from mid-game onward to prevent 20pt all-take bust */
  reserveLoserMode: boolean;
  /** Napoleon side should actively duck/concede 1 safe point right now */
  avoidAllTakeNow: boolean;
  /** Alliance side should proactively trap Napoleon into 20pt all-take bust */
  proactiveAllTakeTrap: boolean;
  /** Card ID of the single safest loser card Napoleon should keep in reserve (if reserveLoserMode) */
  reservedLoserCardId: string | null;
}

/**
 * Mid-Game All-Take 20pt Prophylaxis:
 * Prevents the classic mid-game trap where Napoleon sheds all losers at tricks 4-6 and gets locked into a forced 20pt sweep!
 */
export function evaluateMidGameAllTakePlan(params: {
  hand: Card[];
  contract: Contract;
  trickNo: number;
  onNapSide: boolean;
  napPts: number;
  allyPts: number;
  allyNeed: number;
  seenIds?: Set<string>;
  unseenFaces: number;
}): MidGameAllTakePlan {
  const { hand, contract, trickNo, onNapSide, napPts, allyPts, allyNeed, seenIds, unseenFaces } = params;
  if (contract.num >= 20 || allyPts > 0) {
    return { reserveLoserMode: false, avoidAllTakeNow: false, proactiveAllTakeTrap: false, reservedLoserCardId: null };
  }

  const isNT = contract.suit === 'NT';
  const trump = contract.suit;

  // Count guaranteed/near-guaranteed winners in my hand
  let guaranteedWins = 0;
  for (const c of hand) {
    if (c.id === '♠A' || (!isNT && c.rank === 'J' && (c.suit === trump || isSameColorSuit(c.suit, trump)))) {
      guaranteedWins++;
    } else if (isHighestUnseenInSuit(c, hand, seenIds) && (isNT || c.suit === trump || c.rank === 'A')) {
      guaranteedWins++;
    }
  }

  if (onNapSide) {
    // Active ducking ONLY when Napoleon has ALREADY reached/exceeded contract.num (zero risk of failing bid!)
    const avoidAllTakeNow = napPts >= contract.num;

    // Mid-game loser-card reservation kicks in much earlier (trickNo >= 3..4) at ZERO risk to making contract!
    const reserveLoserMode =
      avoidAllTakeNow ||
      (trickNo >= 3 && napPts >= 8 && guaranteedWins >= Math.max(2, hand.length - 2)) ||
      (trickNo >= 4 && napPts >= contract.num - 4 && guaranteedWins >= Math.max(2, hand.length - 2));

    let reservedLoserCardId: string | null = null;
    if (reserveLoserMode && hand.length >= 2) {
      // Pick the single cleanest guaranteed loser card (lowest non-face, non-trump, non-role, non-2)
      const losers = hand
        .filter(c => !isFace(c) && !isRoleCard(c, contract) && (isNT || c.suit !== trump) && c.rank !== '2')
        .sort((a, b) => (RANK_IDX[a.rank] ?? 0) - (RANK_IDX[b.rank] ?? 0));
      if (losers.length > 0) reservedLoserCardId = losers[0].id;
    }

    return { reserveLoserMode, avoidAllTakeNow, proactiveAllTakeTrap: false, reservedLoserCardId };
  }

  // Alliance side: detect when normal defense to allyNeed is mathematically near-impossible,
  // so pushing Napoleon into a 20pt all-take bust is our highest-EV win path!
  const myFaces = hand.filter(isFace).length;
  const totalLiveFaces = unseenFaces + myFaces;
  const proactiveAllTakeTrap =
    (trickNo >= 5 && napPts >= contract.num - 2) ||
    (trickNo >= 4 && napPts >= Math.max(10, contract.num - 4) && totalLiveFaces <= allyNeed + 1);

  return { reserveLoserMode: false, avoidAllTakeNow: false, proactiveAllTakeTrap, reservedLoserCardId: null };
}

// ==========================================
// 5. Next-Trick Lead-Seat Tempo Geometry (Zero Meta-Signaling)
// ==========================================

/**
 * Evaluates the positional value of `winnerSeat` leading the NEXT trick relative to Napoleon.
 * For Alliance:
 *  - `(winnerSeat - nap + 5) % 5 === 4` (Napoleon's 上家, directly BEFORE Napoleon): BEST (+14) — forces Napoleon to act 2nd!
 *  - `=== 3`: GOOD (+6)
 *  - `=== 2`: NEUTRAL (0)
 *  - `=== 1` (Napoleon's 下家, directly AFTER Napoleon): WORST (-10) — hands Napoleon 5th-seat (last) advantage next trick!
 */
export function computeNextLeadPositionScore(
  winnerSeat: number,
  contract: Contract,
  onNapSide: boolean,
  trickNo: number,
): number {
  if (trickNo >= 8) return 0; // End-of-hand: pure points dominate
  const relPos = (winnerSeat - contract.nap + 5) % 5;
  if (!onNapSide) {
    if (relPos === 4) return 14;
    if (relPos === 3) return 6;
    if (relPos === 2) return 0;
    if (relPos === 1) return -10;
    return -24; // Napoleon leading
  }
  // Napoleon side: Napoleon leading is best; Deputy directly before/after Napoleon also helpful
  if (relPos === 0) return 12;
  if (!contract.solo && contract.deputy === winnerSeat) return 6;
  return 0;
}

// ==========================================
// 6. Endgame 100% Guaranteed-Win Proof & Risk-Averse CVaR Selection
// ==========================================

export interface EndgameCandidateStats {
  wins: number;
  total: number;
  exactWins: number;
  exactLosses: number;
  worldScores: number[];
}

/**
 * Selects the optimal endgame move from PIMC Alpha-Beta statistics:
 *  1. 100% Guaranteed-Win Proof Guard: If >= 1 move proves WIN in EVERY solved world (exactLosses === 0)
 *     while others lose in >= 1 world, STRICTLY pick among the 100%-guaranteed winners!
 *  2. Risk-Averse CVaR Blend (counters Double-Dummy over-optimism):
 *     Ranks by `0.82 * weightedMean + 0.18 * worst20PctMean` so brittle "ally must see my cards" gambles lose to rock-solid lines!
 */
export function selectGuaranteedOrSafeEndgameMove(
  candidateMoves: Card[],
  statsMap: Record<string, EndgameCandidateStats>,
  solvedWorlds: number,
): Card {
  if (candidateMoves.length <= 1) return candidateMoves[0];

  // Check for 100% Guaranteed-Win moves (zero losses across all solved worlds when >= 4 worlds were solved)
  let pool = candidateMoves;
  if (solvedWorlds >= 4) {
    const guaranteedWinners = candidateMoves.filter(c => {
      const st = statsMap[c.id];
      return st && st.total > 0 && st.exactLosses === 0 && st.exactWins >= Math.max(3, Math.floor(solvedWorlds * 0.6));
    });
    if (guaranteedWinners.length > 0) {
      pool = guaranteedWinners;
    }
  }

  let bestCard = pool[0];
  let bestComposite = -Infinity;

  for (const c of pool) {
    const st = statsMap[c.id];
    if (!st || st.total <= 0) continue;
    const mean = st.wins / st.total;
    let cvar = mean;
    if (st.worldScores.length >= 4) {
      const sorted = st.worldScores.slice().sort((a, b) => a - b);
      const tailCount = Math.max(1, Math.ceil(sorted.length * 0.2));
      let tailSum = 0;
      for (let i = 0; i < tailCount; i++) tailSum += sorted[i];
      cvar = tailSum / tailCount;
    }
    const composite = 0.82 * mean + 0.18 * cvar;
    if (composite > bestComposite) {
      bestComposite = composite;
      bestCard = c;
    }
  }
  return bestCard;
}

// ==========================================
// 7. Negative Max-Rank Inference & Realistic Napoleon Kitty Prior Sampler
// ==========================================

/**
 * Applies soft Upper-Rank (Max-Rank) elimination constraints from observed trick history:
 * When seat `s` followed suit under an ENEMY's normal suit winner (`3000 <= prevPow < 5000`) on a point trick
 * without beating it (and isn't protecting Napoleon as suspected deputy), down-weights unseen cards in `ledSuit`
 * strictly higher than `prevWinner.card`!
 * Also down-weights unseen higher trumps when `s` was void and refused to overruff an enemy trump on a 2+pt trick.
 */
export function applyMaxRankNegativeInference(params: {
  seat: number;
  card: Card;
  idx: number;
  ledSuit: Suit;
  prevWinner: TrickEntry;
  prevPow: number;
  tookLead: boolean;
  trickPts: number;
  mySeat: number;
  napSeat: number;
  contract: Contract;
  unseens: Card[];
  unseenIds: Set<string>;
  isSuspectedDeputy: boolean;
  initBias: (cardId: string) => number[];
}): void {
  const {
    seat, card, idx, ledSuit, prevWinner, prevPow, tookLead, trickPts,
    mySeat, napSeat, contract, unseens, unseenIds, isSuspectedDeputy, initBias,
  } = params;

  if (idx < 1 || seat === mySeat || tookLead || prevWinner.seat === seat) return;

  // Determine whether prevWinner is clearly an ENEMY of `seat`
  const prevIsNap = prevWinner.seat === napSeat;
  const prevIsRevealedDeputy = !contract.solo && !!contract.revealedCall && prevWinner.seat === contract.deputy;
  const seatIsNap = seat === napSeat;
  const seatIsRevealedDeputy = !contract.solo && !!contract.revealedCall && seat === contract.deputy;
  const clearlyEnemyWinning =
    (seatIsNap && !prevIsRevealedDeputy) ||
    (seatIsRevealedDeputy && !prevIsNap) ||
    (!seatIsNap && !seatIsRevealedDeputy && !isSuspectedDeputy && (prevIsNap || prevIsRevealedDeputy));

  if (!clearlyEnemyWinning) return;

  // Case A: Followed suit with a non-winning card under an enemy's normal suit card (3000..4999)
  if (card.suit === ledSuit && prevPow >= 3000 && prevPow < 5000 && trickPts >= 1) {
    const prevRankIdx = RANK_IDX[prevWinner.card.rank] ?? 0;
    // Strongest elimination in 5th seat (idx===4) or 2+pt tricks; softer in 3rd/4th seat 1pt tricks
    const mult = idx === 4
      ? (trickPts >= 2 ? 0.14 : 0.28)
      : (trickPts >= 2 ? 0.24 : 0.45);
    const ids = SUIT_RANK_IDS[ledSuit];
    for (let r = prevRankIdx + 1; r < 13; r++) {
      const id = ids[r];
      if (!unseenIds.has(id)) continue;
      if (id === '♠A' || id === '♥Q') continue; // May be strategically held
      if (contract.suit !== 'NT' && RANKS[r] === 'J' && (ledSuit === contract.suit || isSameColorSuit(ledSuit, contract.suit))) continue;
      initBias(id)[seat] *= mult;
    }
  }

  // Case B: Off-suit non-trump discard when an enemy trump (`5000..6999`) was winning a 2+pt trick -> unlikely to hold higher unseen trumps!
  if (
    contract.suit !== 'NT' &&
    card.suit !== ledSuit &&
    !isTrump(contract, card) &&
    !isRoleCard(card, contract) &&
    prevPow >= 5000 &&
    prevPow < 7000 &&
    trickPts >= 2
  ) {
    const prevRankIdx = RANK_IDX[prevWinner.card.rank] ?? 0;
    const mult = idx === 4 ? 0.22 : 0.36;
    for (const u of unseens) {
      if (u.suit === contract.suit && !isRoleCard(u, contract) && (RANK_IDX[u.rank] ?? 0) > prevRankIdx) {
        initBias(u.id)[seat] *= mult;
      }
    }
  }
}

const KITTY_WEIGHT_BUF = new Float64Array(52);

/**
 * Samples the 2 unseen Napoleon-discarded kitty cards out of `pool` BEFORE dealing to the 4 other players
 * (used when `mySeat !== contract.nap` and `pool.length === totalNeeded + 2`).
 * Napoleon strongly avoids discarding role cards, trumps, and Aces, preferring non-trump non-face low cards.
 */
export function removeRealisticUnseenKittyFromPool(
  pool: Card[],
  kittyCount: number,
  contract: Contract,
  rng: () => number,
  protectedCallCardId?: string | null,
): void {
  if (kittyCount <= 0 || pool.length <= kittyCount) return;
  const isNT = contract.suit === 'NT';
  const trump = contract.suit;

  for (let k = 0; k < kittyCount && pool.length > 0; k++) {
    const len = pool.length;
    let tot = 0;
    for (let i = 0; i < len; i++) {
      const c = pool[i];
      let w: number;
      if (protectedCallCardId && c.id === protectedCallCardId) {
        w = 0;
      } else if (IS_FACE[c.rank]) {
        // Any discarded face card is publicly revealed; role cards (♠A/♥Q/正J/裏J), trump faces,
        // non-trump Aces, and all other unseen faces (10/J/Q/K/A) CANNOT be buried in hidden kitty.
        w = 0;
      } else if (!isNT && c.suit === trump) {
        // Non-face trumps keep 0.08 weight (legitimate reluctance preference)
        w = 0.08;
      } else if (c.rank === '2') {
        w = 0.70;
      } else {
        w = 2.4; // Non-trump non-face 3..9: Napoleon's primary discard candidates!
      }
      KITTY_WEIGHT_BUF[i] = w;
      tot += w;
    }
    if (tot <= 0) {
      // Synthetic fallback only if pool contains zero non-face non-protected cards
      for (let i = 0; i < len; i++) {
        const c = pool[i];
        const w = (protectedCallCardId && c.id === protectedCallCardId) ? 0 : 0.01;
        KITTY_WEIGHT_BUF[i] = w;
        tot += w;
      }
      if (tot <= 0) break;
    }
    let r = rng() * tot;
    let pickedIdx = len - 1;
    for (let i = 0; i < len; i++) {
      r -= KITTY_WEIGHT_BUF[i];
      if (r <= 0) { pickedIdx = i; break; }
    }
    pool[pickedIdx] = pool[len - 1];
    pool.pop();
  }
}

/**
 * Returns only the discarded kitty cards that `ctx.seat` is legally allowed to know:
 * - Napoleon sees both discarded cards (spot + face).
 * - Deputy and Alliance only see revealed FACE cards discarded into the kitty.
 */
export function visibleDiscardedKitty(
  ctx: { seat?: number; contract?: Contract | null; discardedKitty?: Card[] } | null | undefined,
): Card[] {
  const kitty = ctx?.discardedKitty;
  if (!Array.isArray(kitty) || kitty.length === 0) return [];
  if (!ctx?.contract || ctx.seat === ctx.contract.nap) return kitty;
  return kitty.filter(c => c && IS_FACE[c.rank]);
}

// ==========================================
// 8. Auction-Conditioned Opponent Hand Sampler (Discard & Deputy Call Rollouts)
// ==========================================

export interface AuctionConditioningInput {
  napSeat?: number;
  round?: number;
  bidHistory?: Array<{ seat?: number; player?: number; num?: number; suit?: string; action?: string; intent?: string; signal?: boolean; round?: number }>;
  receivedSignals?: BidSignalInfo[];
}

export interface SeatRoleAppealInfo {
  seat: number;
  appealedSuits: BidSuit[];
  explicitAppealCount: number;
  impliedRoleIds: string[];
  impliedSuitRoles: Partial<Record<BidSuit, number>>;
  completedWithoutNT: boolean;
  maxNum: number;
}

export interface AuctionRoleAppealSummary {
  seatInfos: Record<number, SeatRoleAppealInfo>;
  claimedRoleCards: Record<string, { seat: number; confidence: number }>;
  totalOtherAppealedRoles: number;
}

/**
 * Extracts per-seat role-card appeals (♣J / ♦J / ♥J / ♠J / ♠A via NT) and non-NT negative inference
 * from the current round's chronological auction history.
 */
export function extractAuctionRoleAppeals(
  bidHistory: any[],
  mySeat = -1,
  round?: number,
): AuctionRoleAppealSummary {
  const roundBids = (bidHistory || []).filter((b: any) => {
    if (!b || (b.num || 0) < 13) return false;
    if (round !== undefined && b.round !== undefined && b.round !== round) return false;
    return true;
  });
  const approvedSeats = new Set<number>();
  for (const b of bidHistory || []) {
    if (!b) continue;
    if (round !== undefined && b.round !== undefined && b.round !== round) continue;
    if (b.action === 'approve' || b.suit === 'PASS') {
      if (typeof b.seat === 'number') approvedSeats.add(b.seat);
    }
  }

  const bySeat = new Map<number, any[]>();
  for (const b of roundBids) {
    const s = typeof b.seat === 'number' ? b.seat : (typeof b.player === 'number' ? b.player : -1);
    if (s < 0 || s > 4) continue;
    if (!bySeat.has(s)) bySeat.set(s, []);
    bySeat.get(s)!.push(b);
  }

  const seatInfos: Record<number, SeatRoleAppealInfo> = {};
  const claimedRoleCards: Record<string, { seat: number; confidence: number }> = {};

  for (const [s, sBids] of bySeat.entries()) {
    const appealedSuits: BidSuit[] = [];
    const impliedRoleIds: string[] = [];
    const impliedSuitRoles: Partial<Record<BidSuit, number>> = {};
    let explicitAppealCount = 0;
    let maxNum = 13;
    for (const b of sBids) {
      if ((b.num || 0) > maxNum) maxNum = b.num;
      const bSuit = b.suit as BidSuit;
      if (!bSuit || (!SUITS.includes(bSuit as Suit) && bSuit !== 'NT')) continue;
      if (!appealedSuits.includes(bSuit)) appealedSuits.push(bSuit);
      if (b.intent === 'ROLE_APPEAL' || b.action === 'ROLE_APPEAL' || b.signal) {
        explicitAppealCount++;
      }
    }
    const lastB = sBids[sBids.length - 1];
    const lastWasAppeal = !!(lastB && (lastB.intent === 'ROLE_APPEAL' || lastB.action === 'ROLE_APPEAL'));
    const hasMultiSuitSequence = appealedSuits.length >= 2 || explicitAppealCount >= 1;

    for (const b of sBids) {
      const bSuit = b.suit as BidSuit;
      if (!bSuit || (!SUITS.includes(bSuit as Suit) && bSuit !== 'NT')) continue;
      const roleId = bSuit === 'NT' ? '♠A' : `${bSuit}J`;
      const isExplicitStep = b.intent === 'ROLE_APPEAL' || b.action === 'ROLE_APPEAL';
      let conf = 0.42;
      if (isExplicitStep) {
        conf = 0.94;
      } else if (hasMultiSuitSequence) {
        conf = bSuit === 'NT' ? 0.90 : (b.signal ? 0.88 : 0.80);
      } else if (b.intent === 'S4' || b.intent === 'POWER_JUMP') {
        conf = 0.84;
      } else if (b.intent === 'OPEN' || b.intent === 'STEP' || b.intent === 'S2' || b.intent === 'S1' || b.intent === 'S3') {
        conf = 0.56;
      }
      impliedSuitRoles[bSuit] = Math.max(impliedSuitRoles[bSuit] || 0, conf);
      if (conf >= 0.70 && !impliedRoleIds.includes(roleId)) {
        impliedRoleIds.push(roleId);
      }
      if (s !== mySeat && conf >= 0.70) {
        const prev = claimedRoleCards[roleId];
        if (!prev || conf > prev.confidence) {
          claimedRoleCards[roleId] = { seat: s, confidence: conf };
        }
      }
    }

    const appealedNT = appealedSuits.includes('NT');
    const completedWithoutNT =
      !appealedNT &&
      !lastWasAppeal &&
      appealedSuits.length >= 1 &&
      (explicitAppealCount >= 1 || approvedSeats.has(s) || maxNum <= 14);

    seatInfos[s] = {
      seat: s,
      appealedSuits,
      explicitAppealCount,
      impliedRoleIds,
      impliedSuitRoles,
      completedWithoutNT,
      maxNum,
    };
  }

  let totalOtherAppealedRoles = 0;
  for (const k of Object.keys(claimedRoleCards)) {
    if (claimedRoleCards[k].confidence >= 0.70) totalOtherAppealedRoles++;
  }
  return { seatInfos, claimedRoleCards, totalOtherAppealedRoles };
}

/**
 * Deals 4 opponent 10-card hands from `pool40` conditioned on observed auction bids / signals!
 * Maps real opponent seats relative to `napSeat` onto opponent slots `[0, 1, 2, 3]` (representing seats `(nap+1..4) % 5`).
 * When no auction bids exist, seamlessly falls back to fast uniform Fisher-Yates deal.
 */
export function dealAuctionConditionedFourHands(
  pool40: Card[],
  rng: () => number,
  trump: BidSuit,
  conditioning?: AuctionConditioningInput,
): Card[][] {
  const napSeat = conditioning?.napSeat ?? 0;
  const suitLog: Array<Record<Suit, number>> = [
    { '♣': 0, '♦': 0, '♥': 0, '♠': 0 },
    { '♣': 0, '♦': 0, '♥': 0, '♠': 0 },
    { '♣': 0, '♦': 0, '♥': 0, '♠': 0 },
    { '♣': 0, '♦': 0, '♥': 0, '♠': 0 },
  ];
  const cardBias: Record<string, number[]> = {};
  const initCardBias = (id: string) => {
    if (!cardBias[id]) cardBias[id] = [1, 1, 1, 1];
    return cardBias[id];
  };

  let hasAnySignal = false;
  const activeSlots = new Set<number>();
  const passiveSlots = new Set<number>();

  const seatToOppSlot = (s: number): number => {
    if (s < 0 || s > 4 || s === napSeat) return -1;
    return (s - napSeat + 5) % 5 - 1; // 0..3
  };
  const condRound = typeof conditioning?.round === 'number' ? conditioning.round : undefined;
  const conditionedBids = (conditioning?.bidHistory || []).filter((b: any) =>
    !(condRound !== undefined && b?.round !== undefined && b.round !== condRound),
  );
  const roleAppeals = extractAuctionRoleAppeals(conditionedBids, napSeat, condRound);

  // Ingest bidHistory if available
  for (const b of conditionedBids) {
    const bs = typeof b?.seat === 'number' ? b.seat : (typeof b?.player === 'number' ? b.player : -1);
    const slot = seatToOppSlot(bs);
    if (slot < 0) continue;
    if ((b.num || 0) >= 13 && b.suit) {
      hasAnySignal = true;
      activeSlots.add(slot);
      const strength = Math.max(1, (b.num || 13) - 12);
      const isAppealStep = b.intent === 'ROLE_APPEAL' || b.action === 'ROLE_APPEAL' || !!b.signal;
      if (b.suit === 'NT') {
        initCardBias('♠A')[slot] *= isAppealStep ? 2.45 : (1.55 + strength * 0.12);
        for (const s of SUITS) initCardBias(`${s}A`)[slot] *= 1.35;
      } else if (SUITS.includes(b.suit as Suit)) {
        const bsSuit = b.suit as Suit;
        const sc = sameColorSuitOf(bsSuit) as Suit;
        if (isAppealStep) {
          suitLog[slot][bsSuit] += 0.22;
          initCardBias(`${bsSuit}J`)[slot] *= 2.85;
          initCardBias(`${bsSuit}A`)[slot] *= 1.15;
        } else {
          suitLog[slot][bsSuit] += 0.55 + strength * 0.18;
          suitLog[slot][sc] += 0.14;
          initCardBias(`${bsSuit}J`)[slot] *= 1.85 + strength * 0.15;
          initCardBias(`${sc}J`)[slot] *= 1.45 + strength * 0.1;
          initCardBias(`${bsSuit}A`)[slot] *= 1.55;
          initCardBias('♠A')[slot] *= 1.25;
        }
      }
    } else if (b.action === 'approve' || b.suit === 'PASS') {
      passiveSlots.add(slot);
    }
  }

  for (let slot = 0; slot < 4; slot++) {
    const realSeat = (napSeat + 1 + slot) % 5;
    const sInfo = roleAppeals.seatInfos[realSeat];
    if (!sInfo) continue;
    for (const rId of sInfo.impliedRoleIds) {
      initCardBias(rId)[slot] *= rId === '♠A' ? 1.30 : 1.45;
    }
    if (sInfo.completedWithoutNT) {
      initCardBias('♠A')[slot] *= 0.52;
    }
  }

  // Ingest receivedSignals (passed from chooseDiscard / chooseDeputyCall)
  for (let idx = 0; idx < (conditioning?.receivedSignals || []).length; idx++) {
    const sig = conditioning!.receivedSignals![idx];
    const slot = typeof sig.seat === 'number' ? seatToOppSlot(sig.seat) : (idx % 4);
    if (slot < 0) continue;
    if (sig.suit && (sig.num || 0) >= 13) {
      hasAnySignal = true;
      activeSlots.add(slot);
      const strength = Math.max(1, (sig.num || 13) - 12);
      if (sig.suit === 'NT') {
        initCardBias('♠A')[slot] *= 1.50;
        for (const s of SUITS) initCardBias(`${s}A`)[slot] *= 1.30;
      } else if (SUITS.includes(sig.suit as Suit)) {
        const sSuit = sig.suit as Suit;
        const sc = sameColorSuitOf(sSuit) as Suit;
        suitLog[slot][sSuit] += 0.50 + strength * 0.16;
        suitLog[slot][sc] += 0.12;
        initCardBias(`${sSuit}J`)[slot] *= 1.75;
        initCardBias(`${sc}J`)[slot] *= 1.38;
        initCardBias(`${sSuit}A`)[slot] *= 1.45;
      }
    }
  }

  if (!hasAnySignal) {
    const copy = pool40.slice();
    for (let i = copy.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      const tmp = copy[i]; copy[i] = copy[j]; copy[j] = tmp;
    }
    return [copy.slice(0, 10), copy.slice(10, 20), copy.slice(20, 30), copy.slice(30, 40)];
  }

  // Down-weight key role cards on purely passive passers
  const sameColorTrump = trump !== 'NT' ? sameColorSuitOf(trump) : null;
  for (let slot = 0; slot < 4; slot++) {
    if (passiveSlots.has(slot) && !activeSlots.has(slot)) {
      initCardBias('♠A')[slot] *= 0.72;
      if (trump !== 'NT' && sameColorTrump) {
        initCardBias(`${trump}J`)[slot] *= 0.70;
        initCardBias(`${sameColorTrump}J`)[slot] *= 0.78;
      }
    }
  }

  const suitWeights: Array<Record<Suit, number>> = suitLog.map(sl => ({
    '♣': Math.exp(Math.max(-2.5, Math.min(2.5, sl['♣']))),
    '♦': Math.exp(Math.max(-2.5, Math.min(2.5, sl['♦']))),
    '♥': Math.exp(Math.max(-2.5, Math.min(2.5, sl['♥']))),
    '♠': Math.exp(Math.max(-2.5, Math.min(2.5, sl['♠']))),
  }));

  const hands: Card[][] = [[], [], [], []];
  const cap = [10, 10, 10, 10];
  const pool = pool40.slice();

  // 1. Place strongly biased role/Ace cards first
  for (const id of Object.keys(cardBias)) {
    const idx = pool.findIndex(c => c.id === id);
    if (idx < 0) continue;
    const card = pool[idx];
    const bw = cardBias[id];
    let tot = 0;
    const w = [0, 0, 0, 0];
    for (let s = 0; s < 4; s++) {
      if (cap[s] <= 0) continue;
      w[s] = bw[s] * suitWeights[s][card.suit];
      tot += w[s];
    }
    if (tot <= 0) continue;
    let r = rng() * tot;
    let chosen = 3;
    for (let s = 0; s < 4; s++) {
      if (w[s] <= 0) continue;
      r -= w[s];
      if (r <= 0) { chosen = s; break; }
    }
    hands[chosen].push(card);
    cap[chosen]--;
    pool[idx] = pool[pool.length - 1];
    pool.pop();
  }

  // 2. Assign remaining cards via suit-weighted sampling (active bidders first so their bid-suit lengths materialize)
  const slotOrder = [0, 1, 2, 3].sort((a, b) => (activeSlots.has(b) ? 1 : 0) - (activeSlots.has(a) ? 1 : 0));
  for (const slot of slotOrder) {
    const sw = suitWeights[slot];
    while (cap[slot] > 0 && pool.length > 0) {
      let tot = 0;
      for (let j = 0; j < pool.length; j++) tot += sw[pool[j].suit] || 0;
      let pickIdx = pool.length - 1;
      if (tot > 0) {
        let r = rng() * tot;
        for (let j = 0; j < pool.length; j++) {
          r -= sw[pool[j].suit] || 0;
          if (r <= 0) { pickIdx = j; break; }
        }
      } else {
        pickIdx = Math.floor(rng() * pool.length);
      }
      hands[slot].push(pool[pickIdx]);
      cap[slot]--;
      pool[pickIdx] = pool[pool.length - 1];
      pool.pop();
    }
  }

  return hands;
}

// ==========================================
// 9. Alliance Endgame Stopper-Suit Assignment & Excess-Card Preservation
// ==========================================

export interface SuitGuardInfo {
  suit: Suit;
  length: number;
  isGuardSuit: boolean;
  isPrimaryGuard: boolean;
  minKeepCount: number;
  idealKeepCount: number;
  bestStopperRank: Rank | null;
  bestStopperHigherUnseen: number;
  guardPriority: number;
}

export interface AllianceEndgameGuardPlan {
  isActive: boolean;
  hasAnyGuardSuit: boolean;
  bySuit: Record<Suit, SuitGuardInfo>;
  getShedPenalty: (
    c: Card,
    opts?: { isLead?: boolean; trickLedSuit?: Suit | null; isOffSuitDiscard?: boolean },
  ) => number;
}

const EMPTY_SUIT_GUARD_INFO = (suit: Suit): SuitGuardInfo => ({
  suit,
  length: 0,
  isGuardSuit: false,
  isPrimaryGuard: false,
  minKeepCount: 0,
  idealKeepCount: 0,
  bestStopperRank: null,
  bestStopperHigherUnseen: 0,
  guardPriority: 0,
});

const INACTIVE_GUARD_PLAN: AllianceEndgameGuardPlan = {
  isActive: false,
  hasAnyGuardSuit: false,
  bySuit: {
    '♣': EMPTY_SUIT_GUARD_INFO('♣'),
    '♦': EMPTY_SUIT_GUARD_INFO('♦'),
    '♥': EMPTY_SUIT_GUARD_INFO('♥'),
    '♠': EMPTY_SUIT_GUARD_INFO('♠'),
  },
  getShedPenalty: () => 0,
};

/**
 * Alliance Endgame High-Card Assignment ("担当スート") & Excess-Card Preservation:
 * - Assigns which side suit(s) an Alliance player should guard into the endgame (e.g. keeping ♣4 alongside ♣K
 *   so Napoleon running ♣A -> ♣Q cannot drop ♣K singleton and promote ♣Q).
 * - Scores excess/losing cards so genuinely dead cards are shed first instead of stripping guards or
 *   donating high-promotion potential faces (higherUnseen <= 2) on enemy-winning / passive plays.
 * - Intended ONLY for non-feeding / losing / passive-lead choices so ally-winning face feeds remain unchanged.
 */
export function analyzeAllianceEndgameGuardPlan(params: {
  seat: number;
  hand: Card[];
  contract: Contract | null | undefined;
  trickNo: number;
  voids?: Array<Record<string, boolean>>;
  seenIds?: Set<string>;
  trick?: TrickEntry[];
}): AllianceEndgameGuardPlan {
  const { seat, hand, contract, trickNo, voids, seenIds, trick } = params;
  if (!contract || !hand || hand.length < 2) return INACTIVE_GUARD_PLAN;
  if (seat === contract.nap) return INACTIVE_GUARD_PLAN;

  const isDeputySide =
    !contract.solo &&
    ((contract.revealedCall && seat === contract.deputy) ||
      (contract.deputy >= 0 && seat === contract.deputy) ||
      (!!contract.call && hand.some(h => h.id === contract.call!.id)));
  if (isDeputySide) return INACTIVE_GUARD_PLAN;

  const isNT = contract.suit === 'NT';
  const trump = isNT ? null : (contract.suit as Suit);
  const sameColor = trump ? sameColorSuitOf(trump) : null;

  const myMask = [0, 0, 0, 0];
  const suitLen = [0, 0, 0, 0];
  const nonRoleLen = [0, 0, 0, 0];
  const nonRoleMask = [0, 0, 0, 0];
  const seenOutMask = [0, 0, 0, 0];

  const suitIndex = (s: Suit): number => (s === '♣' ? 0 : s === '♦' ? 1 : s === '♥' ? 2 : 3);
  const mightyOut = !!seenIds?.has('♠A') || hand.some(h => h.id === '♠A') || !!trick?.some(t => t.card.id === '♠A');

  for (let i = 0; i < hand.length; i++) {
    const h = hand[i];
    const si = suitIndex(h.suit);
    const ri = RANK_IDX[h.rank] ?? 0;
    suitLen[si]++;
    myMask[si] |= 1 << ri;
    const isRoleH =
      h.id === '♠A' ||
      (h.id === '♥Q' && !mightyOut) ||
      (!isNT && h.rank === 'J' && (h.suit === trump || h.suit === sameColor));
    if (!isRoleH) {
      nonRoleLen[si]++;
      nonRoleMask[si] |= 1 << ri;
    }
  }

  for (let si = 0; si < 4; si++) {
    const s = SUITS[si];
    const ids = SUIT_RANK_IDS[s];
    for (let r = 0; r < 13; r++) {
      if ((myMask[si] & (1 << r)) !== 0) continue;
      if (seenIds?.has(ids[r])) seenOutMask[si] |= 1 << r;
    }
  }
  if (trick) {
    for (let i = 0; i < trick.length; i++) {
      const tc = trick[i].card;
      const si = suitIndex(tc.suit);
      const ri = RANK_IDX[tc.rank] ?? 0;
      if ((myMask[si] & (1 << ri)) === 0) seenOutMask[si] |= 1 << ri;
    }
  }

  const countHigherUnseen = (si: number, ri: number): number => {
    let cnt = 0;
    const known = myMask[si] | seenOutMask[si];
    for (let r = ri + 1; r < 13; r++) {
      if ((known & (1 << r)) === 0) cnt++;
    }
    return cnt;
  };

  const infoArr: SuitGuardInfo[] = [];
  let primaryIdx = -1;
  let bestPrio = 0;

  for (let si = 0; si < 4; si++) {
    const s = SUITS[si];
    const napVoid = !!voids?.[contract.nap]?.[s];
    const isTrumpSuit = !isNT && s === trump;
    const info: SuitGuardInfo = {
      suit: s,
      length: suitLen[si],
      isGuardSuit: false,
      isPrimaryGuard: false,
      minKeepCount: 0,
      idealKeepCount: 0,
      bestStopperRank: null,
      bestStopperHigherUnseen: 0,
      guardPriority: 0,
    };

    if (!isTrumpSuit && !napVoid && nonRoleLen[si] >= 1) {
      // Inspect candidate stopper honors from K -> Q -> J -> 10
      const hasK = (nonRoleMask[si] & (1 << 11)) !== 0;
      const hasQ = (nonRoleMask[si] & (1 << 10)) !== 0;
      const hasJ = (nonRoleMask[si] & (1 << 9)) !== 0;
      const has10 = (nonRoleMask[si] & (1 << 8)) !== 0;

      let chosenRi = -1;
      let chosenHigher = 0;
      let prio = 0;

      if (hasK) {
        const hu = countHigherUnseen(si, 11);
        if (hu === 1) {
          chosenRi = 11;
          chosenHigher = 1;
          prio = nonRoleLen[si] >= 2 ? 100 : 40;
          info.minKeepCount = 2;
          info.idealKeepCount = hasQ && nonRoleLen[si] >= 3 ? 3 : 2;
        }
      }
      if (prio < 48 && hasQ) {
        const hu = countHigherUnseen(si, 10);
        if (hu >= 1 && hu <= 2) {
          const qPrio = hu === 1 ? (nonRoleLen[si] >= 2 ? 90 : 34) : nonRoleLen[si] >= 3 ? 76 : nonRoleLen[si] >= 2 ? 64 : 25;
          if (qPrio > prio) {
            chosenRi = 10;
            chosenHigher = hu;
            prio = qPrio;
            info.minKeepCount = 2;
            info.idealKeepCount = hu === 2 ? 3 : 2;
          }
        }
      }
      if (prio < 48 && hasJ) {
        const hu = countHigherUnseen(si, 9);
        if (hu >= 1 && hu <= 2) {
          const jPrio = hu === 1 ? (nonRoleLen[si] >= 2 ? 72 : 28) : nonRoleLen[si] >= 2 ? 54 : 18;
          if (jPrio > prio) {
            chosenRi = 9;
            chosenHigher = hu;
            prio = jPrio;
            info.minKeepCount = 2;
            info.idealKeepCount = Math.min(3, 1 + hu);
          }
        }
      }
      if (prio < 48 && has10) {
        const hu = countHigherUnseen(si, 8);
        if (hu >= 1 && hu <= 1 && nonRoleLen[si] >= 2) {
          chosenRi = 8;
          chosenHigher = hu;
          prio = 48;
          info.minKeepCount = 2;
          info.idealKeepCount = 2;
        }
      }

      if (chosenRi >= 0) {
        info.bestStopperRank = RANKS[chosenRi];
        info.bestStopperHigherUnseen = chosenHigher;
        info.guardPriority = prio;
        if (prio >= 48 && nonRoleLen[si] >= 2) {
          info.isGuardSuit = true;
          if (prio > bestPrio) {
            bestPrio = prio;
            primaryIdx = si;
          }
        }
      }
    }
    infoArr.push(info);
  }

  if (primaryIdx >= 0) infoArr[primaryIdx].isPrimaryGuard = true;
  const bySuit: Record<Suit, SuitGuardInfo> = {
    '♣': infoArr[0],
    '♦': infoArr[1],
    '♥': infoArr[2],
    '♠': infoArr[3],
  };
  const hasAnyGuardSuit = primaryIdx >= 0;

  const getShedPenalty = (
    c: Card,
    opts?: { isLead?: boolean; trickLedSuit?: Suit | null; isOffSuitDiscard?: boolean },
  ): number => {
    if (c.id === '♠A' || c.id === '♥Q' || isRoleCard(c, contract)) return 0;
    const isT = !isNT && c.suit === trump;
    const si = suitIndex(c.suit);
    const info = infoArr[si];
    const face = isFace(c);
    const ri = RANK_IDX[c.rank] ?? 0;

    if (isT) {
      if (!face) return 0;
      if (c.rank === 'A') return 0;
      const huT = countHigherUnseen(si, ri);
      return huT <= 1 ? 85 : huT === 2 ? 40 : 0;
    }

    if (!face) {
      if (!info.isGuardSuit) return 0;
      const weight = info.isPrimaryGuard ? 1.25 : 1.0;
      if (info.length <= info.minKeepCount) {
        return Math.round(175 * weight);
      }
      if (info.length <= info.idealKeepCount) {
        return Math.round(88 * weight);
      }
      const isMidOrLateGuard = trickNo >= 4 || hand.length <= 6;
      return opts?.isLead ? Math.round((isMidOrLateGuard ? 72 : 12) * weight) : 16;
    }

    // Side-suit face card ('10' | 'J' | 'Q' | 'K' | 'A')
    const napVoid = !!voids?.[contract.nap]?.[c.suit];
    if (c.rank === 'A') return napVoid ? 0 : 25;

    const hu = countHigherUnseen(si, ri);
    let pen = 0;
    if (hu === 0) {
      pen = 185;
    } else if (hu === 1) {
      pen = (c.rank === 'K' ? 165 : 140) + (info.length >= 2 ? 25 : 0);
    } else if (hu === 2) {
      pen = (c.rank === 'Q' ? 85 : 68) + (info.length >= 2 ? 15 : 0);
    } else if (hu === 3) {
      pen = info.length >= 3 ? 24 : 12;
    } else {
      pen = 0;
    }
    if (!napVoid && hu <= 2) pen += 30;
    if (napVoid && hu >= 1 && !isNT) pen = Math.max(0, pen - 20);
    if (info.isGuardSuit && hu <= 2) pen += info.isPrimaryGuard ? 30 : 18;
    return pen;
  };

  return {
    isActive: true,
    hasAnyGuardSuit,
    bySuit,
    getShedPenalty,
  };
}

