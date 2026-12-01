import {
  RANKS,
  sameColorSuitOf,
  type BidSuit,
  type Card,
  type Rank,
  type Suit,
} from './constants.ts';
import {
  computeSuitDistributionCombos,
  computeSuitEstablishmentCombos,
  computeSuitLeadOrderCombos,
  computeSuitRunoutCombos,
  type SuitDistributionCombos,
  type SuitEstablishmentAnalysis,
  type SuitLeadOrderAnalysis,
  type SuitRunoutAnalysis,
} from './ai-combinatorics.ts';

export interface ComboArchetypePreset {
  id: string;
  label: string;
  description: string;
  suit: Suit;
  contractSuit: BidSuit;
  trickNo: number;
  selectedCardIds: string[];
  seenCardIds: string[];
  outsideEntries: number;
  enemyVoidCount: number;
  kittyUnseenCount: 0 | 2;
}

export const COMBO_ARCHETYPE_PRESETS: ComboArchetypePreset[] = [
  {
    id: 'nt-ak1074',
    label: 'NT ♣AK1074',
    description: 'AKの2連打で未出のQ・Jが落ちて10以下がハイカード昇格するかを検証。',
    suit: '♣',
    contractSuit: 'NT',
    trickNo: 0,
    selectedCardIds: ['♣A', '♣K', '♣10', '♣7', '♣4'],
    seenCardIds: [],
    outsideEntries: 1,
    enemyVoidCount: 0,
    kittyUnseenCount: 0,
  },
  {
    id: 'nt-aq10853',
    label: 'NT ♣AQ10853',
    description: '1巡目A回収後にKが残る場合の2巡目ロー温存と6枚スートの回し切り期待値。',
    suit: '♣',
    contractSuit: 'NT',
    trickNo: 0,
    selectedCardIds: ['♣A', '♣Q', '♣10', '♣8', '♣5', '♣3'],
    seenCardIds: [],
    outsideEntries: 2,
    enemyVoidCount: 0,
    kittyUnseenCount: 0,
  },
  {
    id: 'nt-kqj95',
    label: 'NT ♣KQJ95',
    description: '最上位Aが欠けた連番5枚。Aを落として残り4枚を確立する期待値と切り順差。',
    suit: '♣',
    contractSuit: 'NT',
    trickNo: 1,
    selectedCardIds: ['♣K', '♣Q', '♣J', '♣9', '♣5'],
    seenCardIds: [],
    outsideEntries: 2,
    enemyVoidCount: 0,
    kittyUnseenCount: 0,
  },
  {
    id: 'color-trump-hearts',
    label: '切札♥ 正裏J+AK9',
    description: '色立ち切り札スート。正J(♥J)・裏J(♦J)込みの14枚体系で敵切り札を狩り切る期待値。',
    suit: '♥',
    contractSuit: '♥',
    trickNo: 1,
    selectedCardIds: ['♥J', '♦J', '♥A', '♥K', '♥9'],
    seenCardIds: [],
    outsideEntries: 1,
    enemyVoidCount: 0,
    kittyUnseenCount: 0,
  },
  {
    id: 'color-side-ak106',
    label: '色立ち横 ♣AK106',
    description: '色立ち（切札♠）での横スート4枚。相手ボイドからの切り札ラッフを加味した実効トリック。',
    suit: '♣',
    contractSuit: '♠',
    trickNo: 1,
    selectedCardIds: ['♣A', '♣K', '♣10', '♣6'],
    seenCardIds: [],
    outsideEntries: 1,
    enemyVoidCount: 0,
    kittyUnseenCount: 0,
  },
  {
    id: 'nt-length-98753',
    label: 'NT ♣98753(純長さ)',
    description: '絵札なし5枚スート。上位5枚を敵に吐かせた後に終盤の8・9で取れる長さトリック期待値。',
    suit: '♣',
    contractSuit: 'NT',
    trickNo: 0,
    selectedCardIds: ['♣9', '♣8', '♣7', '♣5', '♣3'],
    seenCardIds: [],
    outsideEntries: 2,
    enemyVoidCount: 0,
    kittyUnseenCount: 0,
  },
];

export interface SuitComboPanelInput {
  suit: Suit;
  selectedCardIds: string[];
  seenCardIds: string[];
  contractSuit: BidSuit;
  trickNo: number;
  enemyVoidCount: number;
  outsideEntries: number;
  kittyUnseenCount: 0 | 2;
  /** Number of deterministic Monte Carlo card-drop trials (default 4000) */
  simTrials?: number;
}

export interface RoundDropSimulationRow {
  round: number;
  cardId: string;
  winProb: number;
  threatsClearedProb: number;
  avgRemainingOppCards: number;
  avgOppsVoid: number;
  sameTwoHitProb: number;
}

export interface SimulatedDropResult {
  trials: number;
  simExpectedRunoutTricks: number;
  simExpectedUninterruptedTricks: number;
  simFullRunoutProb: number;
  simAllThreatsDropProb: number;
  simSameTwoAmbushProb: number;
  roundByRound: RoundDropSimulationRow[];
  trickWinDistribution: Array<{ wins: number; prob: number }>;
}

export interface SuitComboPanelResult {
  suit: Suit;
  contractSuit: BidSuit;
  isTrumpSuit: boolean;
  /** Full selectable card ladder for the chosen suit (strongest -> weakest) */
  ladderIds: string[];
  orderedHandIds: string[];
  seenSuitIds: string[];
  unseenSuitIds: string[];
  runout: SuitRunoutAnalysis;
  establishment: SuitEstablishmentAnalysis;
  leadOrder: SuitLeadOrderAnalysis;
  distribution: SuitDistributionCombos;
  simulation: SimulatedDropResult;
}

export function cardFromId(id: string): Card {
  const suit = id[0] as Suit;
  const rank = id.slice(1) as Rank;
  return { id, suit, rank };
}

/**
 * Returns the canonical ordered card IDs (highest -> lowest) for `suit` under `contractSuit`.
 * - For Color trump suit: [♠A if ♠], 正J, 裏J, A, K, Q, 10, 9, 8, 7, 6, 5, 4, 3, 2
 * - For Color same-color side suit: excludes 裏J (since it belongs to the trump suit)
 * - For NT or opposite-color side suit: standard A..2
 */
export function getSuitLadderIds(suit: Suit, contractSuit: BidSuit): string[] {
  const isNT = contractSuit === 'NT';
  const trumpSuit = isNT ? null : contractSuit;
  const ids: string[] = [];

  if (!isNT && trumpSuit && suit === trumpSuit) {
    const sameColor = sameColorSuitOf(trumpSuit) as Suit;
    if (trumpSuit === '♠') ids.push('♠A');
    ids.push(`${trumpSuit}J`);
    ids.push(`${sameColor}J`);
    for (let i = RANKS.length - 1; i >= 0; i--) {
      const rank = RANKS[i];
      const id = `${trumpSuit}${rank}`;
      if (rank === 'J' || id === '♠A') continue;
      ids.push(id);
    }
    return ids;
  }

  const sameColorOfTrump = !isNT && trumpSuit ? (sameColorSuitOf(trumpSuit) as Suit) : null;
  for (let i = RANKS.length - 1; i >= 0; i--) {
    const rank = RANKS[i];
    if (sameColorOfTrump && suit === sameColorOfTrump && rank === 'J') continue;
    ids.push(`${suit}${rank}`);
  }
  return ids;
}

function isSameTwoImmune(id: string, isNT: boolean, trumpSuit: Suit | null): boolean {
  if (id === '♠A') return true;
  if (!isNT && trumpSuit) {
    if (id === `${trumpSuit}J` || id === `${sameColorSuitOf(trumpSuit)}J`) return true;
  }
  return false;
}

/** Deterministic fast Mulberry32 PRNG so UI calculations are 100% reproducible without jitter */
function createSeededRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hashSeed(parts: Array<string | number>): number {
  let h = 2166136261;
  for (const p of parts) {
    const s = String(p);
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    h ^= 0x9e3779b9;
  }
  return h >>> 0;
}

/**
 * Deterministic Monte Carlo opponent card-drop simulator.
 * Deals all unseen cards of the active suit into 4 opponents (+ optional 2-card kitty)
 * using exact slot-weighted Fisher-Yates draws (respecting seat hand counts and known enemy voids),
 * then simulates playing out our cards top-down against smart opponent following (playing lowest
 * card when losing, cheapest winner when beating, and triggering Keiteki Same-2 when all 4 opponents follow).
 */
export function simulateOpponentCardDrop(params: {
  suit: Suit;
  ladderIds: string[];
  orderedHandIds: string[];
  unseenSuitIds: string[];
  contractSuit: BidSuit;
  trickNo: number;
  seatHandCounts: number[];
  enemyVoidCount: number;
  kittyUnseenCount: 0 | 2;
  topCashRounds: number;
  threatIds: string[];
  trials: number;
}): SimulatedDropResult {
  const {
    suit,
    ladderIds,
    orderedHandIds,
    unseenSuitIds,
    contractSuit,
    trickNo,
    seatHandCounts,
    enemyVoidCount,
    kittyUnseenCount,
    topCashRounds,
    threatIds,
    trials,
  } = params;

  const L = orderedHandIds.length;
  if (L === 0) {
    return {
      trials: 0,
      simExpectedRunoutTricks: 0,
      simExpectedUninterruptedTricks: 0,
      simFullRunoutProb: 0,
      simAllThreatsDropProb: 0,
      simSameTwoAmbushProb: 0,
      roundByRound: [],
      trickWinDistribution: [{ wins: 0, prob: 1 }],
    };
  }

  const isNT = contractSuit === 'NT';
  const trumpSuit = isNT ? null : contractSuit;
  const twoId = `${suit}2`;

  // Map cardId -> strength index (0 = strongest in ladder, higher = weaker)
  const strengthOf = new Map<string, number>();
  for (let i = 0; i < ladderIds.length; i++) strengthOf.set(ladderIds[i], i);

  const myStrengths = orderedHandIds.map(id => strengthOf.get(id) ?? 99);
  const myImmune = orderedHandIds.map(id => isSameTwoImmune(id, isNT, trumpSuit));
  const threatStrengthSet = new Set(threatIds.map(id => strengthOf.get(id) ?? -1));
  const twoStrength = strengthOf.get(twoId) ?? -1;

  // Build exact slot pool for the 4 opponents (+ kitty) so each unseen card lands in a bucket
  // with exact multivariate hypergeometric probability!
  const activeOpps = Math.max(1, 4 - Math.min(3, Math.max(0, enemyVoidCount)));
  const slotOwner: number[] = []; // 0..3 for opponents, 4 for kitty
  for (let s = 0; s < activeOpps; s++) {
    const cap = Math.max(0, seatHandCounts[s + 1] ?? 10);
    for (let k = 0; k < cap; k++) slotOwner.push(s);
  }
  for (let k = 0; k < kittyUnseenCount; k++) slotOwner.push(4);

  const totalSlots = slotOwner.length;
  const U = Math.min(unseenSuitIds.length, totalSlots);
  const unseenStrengths = unseenSuitIds.slice(0, U).map(id => strengthOf.get(id) ?? 99);

  const rng = createSeededRng(
    hashSeed([suit, contractSuit, trickNo, enemyVoidCount, kittyUnseenCount, ...orderedHandIds, ...unseenSuitIds]),
  );

  const N = Math.max(200, Math.min(10000, trials));
  const slotPool = new Int32Array(totalSlots);
  for (let i = 0; i < totalSlots; i++) slotPool[i] = i;

  const oppHands: number[][] = [[], [], [], []];
  const roundWins = new Int32Array(L);
  const roundThreatsCleared = new Int32Array(L);
  const roundRemCardsSum = new Float64Array(L);
  const roundVoidSum = new Float64Array(L);
  const roundSameTwoHit = new Int32Array(L);
  const winCountHist = new Int32Array(L + 1);

  let totalRunoutWins = 0;
  let totalUninterruptedWins = 0;
  let fullRunouts = 0;
  let allThreatsDroppedInCash = 0;
  let anySameTwoAmbush = 0;

  for (let t = 0; t < N; t++) {
    oppHands[0].length = 0;
    oppHands[1].length = 0;
    oppHands[2].length = 0;
    oppHands[3].length = 0;

    // Partial Fisher-Yates draw of U distinct slots from totalSlots -> exact hypergeometric distribution!
    for (let i = 0; i < U; i++) {
      const j = i + Math.floor(rng() * (totalSlots - i));
      const pickedSlot = slotPool[j];
      slotPool[j] = slotPool[i];
      slotPool[i] = pickedSlot;

      const owner = slotOwner[pickedSlot];
      if (owner < 4) {
        oppHands[owner].push(unseenStrengths[i]);
      }
    }

    // Sort each opponent's suit cards strongest (smallest index) -> weakest (largest index)
    for (let s = 0; s < 4; s++) {
      if (oppHands[s].length > 1) oppHands[s].sort((a, b) => a - b);
    }

    let winsThisTrial = 0;
    let uninterrupted = 0;
    let streakBroken = false;
    let sameTwoHitThisTrial = false;
    let threatsLeftInOpps = 0;
    for (let s = 0; s < 4; s++) {
      for (let k = 0; k < oppHands[s].length; k++) {
        if (threatStrengthSet.has(oppHands[s][k])) threatsLeftInOpps++;
      }
    }

    for (let r = 0; r < L; r++) {
      const myStr = myStrengths[r];
      const immune = myImmune[r];

      // Count how many opponents still have cards in this suit before playing round r
      let followers = 0;
      let voidsNow = 0;
      for (let s = 0; s < 4; s++) {
        if (oppHands[s].length > 0) followers++;
        else voidsNow++;
      }

      const sameTwoPossible = !immune && followers === 4 && (trickNo + r >= 1);

      let bestOppStr = 999;
      let twoPlayedByOpp = false;

      // Each non-void opponent selects their card rationally:
      // - If Same-2 is active and opponent holds `2` and our card isn't immune (and nobody higher beats us), ambush with `2`!
      // - If opponent can beat our card by rank, play their cheapest card that beats `myStr` (or highest if needed);
      // - Otherwise dump their weakest card (largest strength index, preserving Q/J as long as possible!).
      for (let s = 0; s < 4; s++) {
        const h = oppHands[s];
        if (h.length === 0) continue;

        let pickIdx = h.length - 1; // default: weakest card (duck)
        const hasTwoIdx = sameTwoPossible && twoStrength >= 0 ? h.indexOf(twoStrength) : -1;

        if (hasTwoIdx >= 0 && bestOppStr > myStr) {
          // Ambush with Same-2!
          pickIdx = hasTwoIdx;
          twoPlayedByOpp = true;
        } else {
          // Check if opponent has a card stronger than both myStr and current bestOppStr
          const targetBeat = Math.min(myStr, bestOppStr);
          let beatIdx = -1;
          for (let k = h.length - 1; k >= 0; k--) {
            if (h[k] < targetBeat) {
              beatIdx = k;
              break;
            }
          }
          if (beatIdx >= 0) {
            pickIdx = beatIdx;
          }
        }

        const played = h[pickIdx];
        h.splice(pickIdx, 1);

        if (threatStrengthSet.has(played)) threatsLeftInOpps = Math.max(0, threatsLeftInOpps - 1);
        if (played < bestOppStr) bestOppStr = played;
      }

      const wonByRank = myStr < bestOppStr;
      const ambushed = sameTwoPossible && twoPlayedByOpp && wonByRank;
      const wonRound = wonByRank && !ambushed;

      if (ambushed) {
        roundSameTwoHit[r]++;
        sameTwoHitThisTrial = true;
      }

      if (wonRound) {
        roundWins[r]++;
        winsThisTrial++;
        if (!streakBroken) uninterrupted++;
      } else {
        streakBroken = true;
      }

      if (threatsLeftInOpps === 0) {
        roundThreatsCleared[r]++;
      }

      let remOppAfter = 0;
      let voidsAfter = 0;
      for (let s = 0; s < 4; s++) {
        remOppAfter += oppHands[s].length;
        if (oppHands[s].length === 0) voidsAfter++;
      }
      roundRemCardsSum[r] += remOppAfter;
      roundVoidSum[r] += voidsAfter;

      if (r === topCashRounds - 1 && threatsLeftInOpps === 0) {
        allThreatsDroppedInCash++;
      }
    }

    winCountHist[winsThisTrial]++;
    totalRunoutWins += winsThisTrial;
    totalUninterruptedWins += uninterrupted;
    if (winsThisTrial === L) fullRunouts++;
    if (sameTwoHitThisTrial) anySameTwoAmbush++;
  }

  const roundByRound: RoundDropSimulationRow[] = [];
  for (let r = 0; r < L; r++) {
    roundByRound.push({
      round: r + 1,
      cardId: orderedHandIds[r],
      winProb: roundWins[r] / N,
      threatsClearedProb: roundThreatsCleared[r] / N,
      avgRemainingOppCards: Math.round((roundRemCardsSum[r] / N) * 100) / 100,
      avgOppsVoid: Math.round((roundVoidSum[r] / N) * 100) / 100,
      sameTwoHitProb: roundSameTwoHit[r] / N,
    });
  }

  const trickWinDistribution: Array<{ wins: number; prob: number }> = [];
  for (let w = 0; w <= L; w++) {
    trickWinDistribution.push({ wins: w, prob: winCountHist[w] / N });
  }

  const simAllThreatsDropProb = threatIds.length === 0
    ? 1
    : topCashRounds > 0
      ? allThreatsDroppedInCash / N
      : 0;

  return {
    trials: N,
    simExpectedRunoutTricks: Math.round((totalRunoutWins / N) * 100) / 100,
    simExpectedUninterruptedTricks: Math.round((totalUninterruptedWins / N) * 100) / 100,
    simFullRunoutProb: fullRunouts / N,
    simAllThreatsDropProb,
    simSameTwoAmbushProb: anySameTwoAmbush / N,
    roundByRound,
    trickWinDistribution,
  };
}

/**
 * Full analytical entry point for StrategyLab's interactive『コンボ分析パネル』.
 * Runs exact hypergeometric combinatorics (runout, threat drop, lead-order EV, distribution)
 * alongside deterministic 4,000-trial opponent card-drop simulation.
 */
export function analyzeSuitComboPanel(input: SuitComboPanelInput): SuitComboPanelResult {
  const {
    suit,
    contractSuit,
    trickNo,
    enemyVoidCount,
    outsideEntries,
    kittyUnseenCount,
    simTrials = 4000,
  } = input;

  const isNT = contractSuit === 'NT';
  const trumpSuit = isNT ? null : contractSuit;
  const isTrumpSuit = !isNT && trumpSuit === suit;
  const ladderIds = getSuitLadderIds(suit, contractSuit);
  const ladderSet = new Set(ladderIds);

  const selectedSet = new Set(input.selectedCardIds.filter(id => ladderSet.has(id)));
  const seenSet = new Set(
    input.seenCardIds.filter(id => ladderSet.has(id) && !selectedSet.has(id)),
  );

  const orderedHandIds = ladderIds.filter(id => selectedSet.has(id));
  const seenSuitIds = ladderIds.filter(id => seenSet.has(id));
  const unseenSuitIds = ladderIds.filter(id => !selectedSet.has(id) && !seenSet.has(id));

  // Build synthetic seat context consistent with trickNo
  const cardsPerSeat = Math.max(orderedHandIds.length, Math.min(10, 10 - Math.min(8, trickNo)));
  const seatHandCounts = [cardsPerSeat, cardsPerSeat, cardsPerSeat, cardsPerSeat, cardsPerSeat];
  const voids: Array<Record<string, boolean>> = [{}, {}, {}, {}, {}];
  const clampedVoids = Math.min(3, Math.max(0, Math.floor(enemyVoidCount)));
  for (let i = 0; i < clampedVoids; i++) {
    voids[i + 1][suit] = true;
  }

  const handCards = orderedHandIds.map(cardFromId);
  const enemyMask = [false, true, true, true, true];

  // Estimate unseen trumps for Color side-suit ruff-risk calculation
  const myTrumps = isTrumpSuit ? orderedHandIds.length : 0;
  const totalTrumpLadder = isNT ? 0 : 14;
  const estPlayedTrumps = isNT ? 0 : Math.min(8, Math.round(trickNo * 1.4));
  const unseenTrumps = isNT
    ? 0
    : Math.max(0, totalTrumpLadder - myTrumps - (isTrumpSuit ? seenSuitIds.length : estPlayedTrumps));

  const sharedInput = {
    suit,
    mySeat: 0,
    hand: handCards,
    seenIds: seenSet,
    voids,
    seatHandCounts,
    trickNo,
    isNT,
    enemyMask,
    kittyUnseenCount,
    trumpSuit,
    unseenTrumps,
  };

  const runout = computeSuitRunoutCombos(sharedInput);
  const establishment = computeSuitEstablishmentCombos({
    suit,
    mySeat: 0,
    hand: handCards,
    seenIds: seenSet,
    voids,
    seatHandCounts,
    trickNo,
    isNT,
    kittyUnseenCount,
  });
  const leadOrder = computeSuitLeadOrderCombos({
    ...sharedInput,
    outsideEntries,
  });
  const distribution = computeSuitDistributionCombos({
    suit,
    mySeat: 0,
    hand: handCards,
    seenIds: seenSet,
    voids,
    seatHandCounts,
    enemyMask,
    kittyUnseenCount,
    trumpSuit,
    unseenTrumps,
  });

  const simulation = simulateOpponentCardDrop({
    suit,
    ladderIds,
    orderedHandIds,
    unseenSuitIds,
    contractSuit,
    trickNo,
    seatHandCounts,
    enemyVoidCount: clampedVoids,
    kittyUnseenCount,
    topCashRounds: establishment.cashRounds,
    threatIds: establishment.missingThreats.map(c => c.id),
    trials: simTrials,
  });

  return {
    suit,
    contractSuit,
    isTrumpSuit,
    ladderIds,
    orderedHandIds,
    seenSuitIds,
    unseenSuitIds,
    runout,
    establishment,
    leadOrder,
    distribution,
    simulation,
  };
}

export interface RoundProgressionChartPoint {
  round: number;
  roundLabel: string;
  cardId: string;
  /** Round-specific win rate (%) from opponent card-drop simulation */
  roundWinRate: number;
  /** Exact uninterrupted streak win probability (%) from round 1 through round r */
  streakWinRate: number;
  /** Exact cumulative probability (%) of winning at least r tricks */
  atLeastWinsRate: number;
  /** Cumulative expected tricks won up through round r */
  cumulativeExpectedTricks: number;
  /** Probability (%) that all higher unseen threat cards have dropped by round r */
  threatsClearedRate: number;
}

export interface WinDistributionChartPoint {
  wins: number;
  winsLabel: string;
  /** Probability (%) of winning exactly `wins` tricks */
  probPct: number;
  /** Survival probability (%) of winning at least `wins` tricks */
  atLeastPct: number;
  isFullSweep: boolean;
}

export interface ComboChartSeries {
  roundProgression: RoundProgressionChartPoint[];
  winDistribution: WinDistributionChartPoint[];
}

/**
 * Pure chart-series transformer powering the Recharts visualizations inside ComboAnalysisPanel.
 */
export function buildComboChartSeries(analysis: SuitComboPanelResult): ComboChartSeries {
  const { runout, simulation } = analysis;
  const L = analysis.orderedHandIds.length;
  if (L === 0) {
    return { roundProgression: [], winDistribution: [] };
  }

  let runningExpectedTricks = 0;
  const roundProgression: RoundProgressionChartPoint[] = simulation.roundByRound.map((row, idx) => {
    runningExpectedTricks += row.winProb;
    const exactStreak = runout.uninterruptedWinProbs[idx] ?? 0;
    const exactAtLeast = runout.totalWinProbs[idx] ?? 0;
    return {
      round: row.round,
      roundLabel: `${row.round}巡 ${row.cardId}`,
      cardId: row.cardId,
      roundWinRate: Math.round(row.winProb * 1000) / 10,
      streakWinRate: Math.round(exactStreak * 1000) / 10,
      atLeastWinsRate: Math.round(exactAtLeast * 1000) / 10,
      cumulativeExpectedTricks: Math.round(runningExpectedTricks * 100) / 100,
      threatsClearedRate: Math.round(row.threatsClearedProb * 1000) / 10,
    };
  });

  // Compute P(wins >= k) monotonically from top down
  const dist = simulation.trickWinDistribution;
  const tailProbs = new Array<number>(dist.length).fill(0);
  let tailAcc = 0;
  for (let i = dist.length - 1; i >= 0; i--) {
    tailAcc += dist[i].prob;
    tailProbs[i] = Math.min(1, tailAcc);
  }

  const winDistribution: WinDistributionChartPoint[] = dist.map((item, idx) => ({
    wins: item.wins,
    winsLabel: `${item.wins}勝`,
    probPct: Math.round(item.prob * 1000) / 10,
    atLeastPct: Math.round(tailProbs[idx] * 1000) / 10,
    isFullSweep: item.wins === L && L > 0,
  }));

  return { roundProgression, winDistribution };
}

