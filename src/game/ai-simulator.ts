// ai-simulator.ts — Self-play evolution simulator with unbiased fixed evaluation weights

import {
  SUITS,
  FACE,
  SV,
  defaultStrategy,
  shuffledDeck,
  sortHand,
  mutateStrategy,
  crossoverStrategy,
  rateRound,
  updateStrategyFromExperience,
  isSameColorSuit,
  legalCardsFor,
  PLAYOFF_MAX_ITERATIONS,
} from './constants.ts';
import type { BidSuit, Card, Contract, StrategyParams, TrickEntry } from './constants.ts';
import { classifyAuctionBid } from './online-room-utils.ts';
import {
  chooseDiscard,
  chooseDeputyCall,
  chooseSoloCall,
  chooseCardToPlay,
  chooseDeputyCard,
  winningEntry,
  cardPower,
  colorStrength,
  ntHandStrength,
  getStateHash,
  oracleB,
  analyzeDiscardOptions,
  canDeclareWin,
  determineRole,
  decideNextBid,
  inferIntentFromBid,
  evaluateBidPlan,
} from './ai-tactics.ts';
import { classifySituation, hashSituation } from './situation.ts';
import { evaluateSameTwo } from './same-two.ts';
import { getFullCatalogForStats } from './tactics.ts';

// Fixed unbiased evaluator weights (prevents candidates from gaming their own fitness score)
export const FIXED_EVAL_WEIGHTS = {
  weightPlayQuality: 5.0,
  weightFeedSuccess: 3.0,
  weightSignalSuccess: 2.0,
  weightGoldenFormation: 1.0,
  weightPlanAccuracy: 3.0,
  weightBiddingQuality: 2.0,
  weightNapAttempts: 4.0,
  weightOverkill: 2.0,
  weightOpportunityLoss: 3.0,
  weightBidGap: 3.0,
  weightBidAccuracy: 2.0,
  weightDeputySignal: 3.0,
  weightStageCount: 1.0,
  weightRoleAccuracy: 2.0,
} as const;

export interface StrategyLogRow {
  id?: number;
  generation: number;
  params: string;
  nap_win_rate: number;
  deputy_win_rate: number;
  alliance_win_rate: number;
  overall_win_rate: number;
  avg_rating_delta: number;
  matches: number;
  avg_bid: number;
  parent_id?: number | null;
  avg_plan_accuracy?: number;
  avg_value_loss?: number;
  value_loss_early?: number;
  value_loss_mid?: number;
  value_loss_late?: number;
  value_loss_nt?: number;
  value_loss_color?: number;
  avg_bid_gap?: number;
  bid_accuracy?: number;
  deputy_signal_success_rate?: number;
  avg_stage_count?: number;
  role_accuracy?: number;
}

export interface SimulatorStorageAdapter {
  getTopStrategies(limit?: number): Promise<StrategyLogRow[]>;
  getHallOfFame(limit?: number): Promise<Array<{ generation: number; params: string; avg_rating_delta: number }>>;
  saveStrategyLogs(rows: StrategyLogRow[], discardMetrics: Array<Record<string, any>>, topWeights: StrategyParams | null): Promise<void>;
  saveHallOfFame?(generation: number, params: StrategyParams, ratingDelta: number): Promise<void>;
  saveExperience?(items: {
    stateExp: Array<{ hash: string; rates: string; samples: number; gen: number }>;
    tacticExp: Array<{ tacticId: string; situationHash: string; wins: number; samples: number }>;
    bidTacticExp: Array<{ bidTacticId: string; situationHash: string; wins: number; samples: number; sameTwoRisk: number }>;
    sameTwoEvents: Array<Record<string, any>>;
    quizCandidates: Array<Record<string, any>>;
  }): Promise<void>;
}

export function createInMemorySimulatorAdapter(initialStrategies: StrategyLogRow[] = []): SimulatorStorageAdapter & {
  strategyLogs: StrategyLogRow[];
  hallOfFame: Array<{ generation: number; params: string; avg_rating_delta: number }>;
  discardMetrics: Array<Record<string, any>>;
  topWeights: StrategyParams;
  stateExperience: Map<string, { rates: string; samples: number; gen: number }>;
  tacticExperience: Map<string, { tacticId: string; situationHash: string; wins: number; samples: number }>;
} {
  const strategyLogs: StrategyLogRow[] = [...initialStrategies];
  const hallOfFame: Array<{ generation: number; params: string; avg_rating_delta: number }> = [];
  const discardMetrics: Array<Record<string, any>> = [];
  const stateExperience = new Map<string, { rates: string; samples: number; gen: number }>();
  const tacticExperience = new Map<string, { tacticId: string; situationHash: string; wins: number; samples: number }>();
  let topWeights = defaultStrategy();
  let nextId = 1;

  return {
    strategyLogs,
    hallOfFame,
    discardMetrics,
    get topWeights() { return topWeights; },
    stateExperience,
    tacticExperience,
    async getTopStrategies(limit = 10) {
      return [...strategyLogs].sort((a, b) => b.avg_rating_delta - a.avg_rating_delta).slice(0, limit);
    },
    async getHallOfFame(limit = 5) {
      return [...hallOfFame].sort((a, b) => b.avg_rating_delta - a.avg_rating_delta).slice(0, limit);
    },
    async saveStrategyLogs(rows, metrics, bestWeights) {
      for (const r of rows) strategyLogs.push({ ...r, id: nextId++ });
      strategyLogs.sort((a, b) => b.avg_rating_delta - a.avg_rating_delta);
      if (strategyLogs.length > 100) strategyLogs.length = 100;
      discardMetrics.push(...metrics);
      if (discardMetrics.length > 200) discardMetrics.splice(0, discardMetrics.length - 200);
      if (bestWeights) topWeights = bestWeights;
    },
    async saveHallOfFame(generation, params, avg_rating_delta) {
      hallOfFame.push({ generation, params: JSON.stringify(params), avg_rating_delta });
    },
    async saveExperience(items) {
      for (const s of items.stateExp) stateExperience.set(s.hash, { rates: s.rates, samples: s.samples, gen: s.gen });
      for (const t of items.tacticExp) {
        const k = `${t.tacticId}::${t.situationHash}`;
        const prev = tacticExperience.get(k);
        tacticExperience.set(k, {
          tacticId: t.tacticId,
          situationHash: t.situationHash,
          wins: (prev?.wins || 0) + t.wins,
          samples: (prev?.samples || 0) + t.samples,
        });
      }
    },
  };
}

function safeJsonParse<T>(str: unknown, fallback: T): T {
  try {
    if (!str || typeof str !== 'string' || !str.trim()) return fallback;
    return JSON.parse(str) as T;
  } catch {
    return fallback;
  }
}

function finalAuctionRuleLocal(scores: number[], mult = 1) {
  const ranked = scores.map((score, seat) => ({ score, seat })).sort((a, b) => a.score - b.score || a.seat - b.seat);
  const cutoff = ranked[1]?.score ?? 0;
  const gap = Math.max(0, (ranked[1]?.score ?? 0) - (ranked[0]?.score ?? 0));
  const m = Math.max(1, mult);
  const swing = 6 * m;
  const rawNormal = gap === 0 ? 13 : (12 + Math.ceil(gap / swing));
  const soloRaw = gap === 0 ? 13 : (12 + Math.ceil(gap / (10 * m)));
  const effectiveRaw = rawNormal <= 20 ? rawNormal : soloRaw;
  return {
    eligible: ranked.filter(x => x.score <= cutoff).map(x => x.seat),
    bottomSeat: ranked[0]?.seat ?? 0,
    fourthSeat: ranked[1]?.seat ?? 1,
    minBid: Math.min(20, effectiveRaw),
  };
}

function computeBidStrength(hand: Card[], suit: BidSuit, params: StrategyParams): number {
  if (suit === 'NT') return ntHandStrength(hand, params);
  return colorStrength(hand, suit, params);
}

function computePlanAccuracy(plan: any, actualWins: number, params: StrategyParams): number {
  if (!plan || !Number.isFinite(plan.expectedWins)) return 0;
  const diff = plan.expectedWins - actualWins;
  const w = params.planAccuracyWeight ?? 1.0;
  if (diff > 1.5) return -Math.min(params.overbidPenalty ?? 2.0, (diff - 1.5) * 1.5) * w;
  if (diff < -2.0) return -Math.min(params.underbidPenalty ?? 0.5, (-diff - 2.0) * 0.5) * w;
  if (Math.abs(diff) <= 1.0) return (params.planAccuracyBonus ?? 1.5) * w;
  return 0;
}

function computeRoundRating(
  num: number,
  won: boolean,
  solo: boolean,
  params: StrategyParams,
  takenPoints: number[],
  nap: number,
  deputy: number,
  plan: any,
  actualWins: number,
) {
  const pts = takenPoints || [0, 0, 0, 0, 0];
  const roundData = { nap, deputy, solo: !!solo, num, won: !!won, takenPoints: pts };
  const napDelta = rateRound(nap, roundData, params, 1);
  const deputyDelta = (!solo && deputy !== nap) ? rateRound(deputy, roundData, params, 1) : 0;
  let allySeat = -1;
  for (let s = 0; s < 5; s++) {
    if (s !== nap && (solo || s !== deputy)) { allySeat = s; break; }
  }
  const allyDelta = allySeat >= 0 ? rateRound(allySeat, roundData, params, 1) : 0;
  const totalAlliancePoints = pts.reduce((n, v, i) => (i === nap || (!solo && i === deputy)) ? n : n + (v || 0), 0);
  const planAccuracy = computePlanAccuracy(plan, actualWins, params);
  return {
    napDelta,
    deputyDelta,
    allyDelta,
    avgAlliancePoints: totalAlliancePoints / (solo ? 4 : 3),
    diff: Math.max(0, num - 12),
    planAccuracy,
  };
}

function evaluateDiscardQuality(hand: Card[], trump: BidSuit, chosenCards: Card[], context: any, params: StrategyParams) {
  const analysis = analyzeDiscardOptions(hand, trump, context, params);
  const { options } = analysis;
  if (!options.length) return { evLoss: 0, rank: 1, isOptimal: true, type: 'unknown', ev: 0, isVoidChoice: false, isCloseCall: false };
  const chosenIds = new Set(chosenCards.map(c => c.id));
  const chosenOption = options.find((opt: any) => {
    const optIds = new Set(opt.cards.map((c: Card) => c.id));
    if (optIds.size !== chosenIds.size) return false;
    for (const id of chosenIds) if (!optIds.has(id)) return false;
    return true;
  });
  const sorted = options.slice().sort((a: any, b: any) => b.ev - a.ev);
  if (!chosenOption) {
    return { evLoss: Math.max(0, sorted[0].ev), rank: options.length + 1, isOptimal: false, type: 'weak', ev: 0, isVoidChoice: false, isCloseCall: false };
  }
  const bestEv = sorted[0].ev;
  const chosenEv = chosenOption.ev;
  const evLoss = Math.max(0, bestEv - chosenEv);
  const rank = sorted.findIndex((opt: any) => opt === chosenOption) + 1;
  return {
    evLoss,
    rank,
    isOptimal: rank === 1,
    type: chosenOption.type,
    ev: chosenEv,
    isVoidChoice: chosenOption.type === 'void',
    isCloseCall: sorted.length >= 2 && Math.abs(sorted[0].ev - sorted[1].ev) < 0.3,
  };
}

function computeOutcomeBasedWinRates(legalIds: string[], chosenId: string, seatWonRound: boolean): string {
  const rates: Record<string, number> = {};
  const chosenRate = seatWonRound ? 0.75 : 0.25;
  const otherRate = seatWonRound ? 0.45 : 0.55;
  for (const id of legalIds) rates[id] = id === chosenId ? chosenRate : otherRate;
  return JSON.stringify(rates);
}

function categorizeDecision(ctx: any) {
  const t = ctx.trickNo ?? 0;
  const isNT = ctx.contract.suit === 'NT';
  const isNap = ctx.seat === ctx.contract.nap;
  const isDeputy = !ctx.contract.solo && ctx.contract.revealedCall && ctx.seat === ctx.contract.deputy;
  const hasPoints = (ctx.trick || []).some((e: TrickEntry) => FACE.includes(e.card.rank));
  return {
    phase: t <= 2 ? 'early' : (t <= 6 ? 'mid' : 'late'),
    contract: isNT ? 'nt' : 'color',
    role: isNap ? 'nap' : (isDeputy ? 'deputy' : 'ally'),
    points: hasPoints ? 'with_points' : 'no_points',
  };
}

function getIntentCategory(tacticId: string): string {
  if (!tacticId || tacticId === 'UNKNOWN' || tacticId === 'UNIVERSAL') return 'UNKNOWN';
  if (tacticId.startsWith('W') || tacticId.startsWith('C') || tacticId.startsWith('E') || tacticId.startsWith('M') || tacticId.startsWith('Q1')) return 'WIN';
  if (tacticId.startsWith('D') || tacticId.startsWith('S') || tacticId.startsWith('AT') || tacticId.startsWith('Q3')) return 'LOSE';
  if (tacticId.startsWith('G') || tacticId.startsWith('OV') || tacticId.startsWith('Q2')) return 'GIVE';
  if (tacticId.startsWith('H')) return 'HOLD';
  if (tacticId.startsWith('PR')) return 'PROBE';
  return 'SPECIAL';
}

function detectSameTwoEvent(matchId: string, round: number, trickNo: number, trick: TrickEntry[], contract: Contract) {
  if (!trick || trick.length < 2 || trickNo === 0) return null;
  const ledSuit = trick[0].card?.suit;
  if (!ledSuit || !trick.every(t => t.card?.suit === ledSuit)) return null;
  for (const t of trick) {
    if (t.card?.rank !== '2' || t.card?.suit !== ledSuit) continue;
    const winner = winningEntry(contract, trickNo, trick);
    const targetCard = trick.find(x => x.card?.rank === 'A' && x.seat !== t.seat);
    return {
      matchId, round, trickNo, holderSeat: t.seat,
      targetRank: targetCard?.card?.rank || 'none',
      targetSuit: targetCard?.card?.suit || ledSuit,
      result: winner?.seat === t.seat ? 'win' : 'lose',
    };
  }
  return null;
}

function simulateAuction(
  hands: Card[][],
  seatParams: StrategyParams[],
  openKitty: Card[],
  bidHistoryOut: any[],
  round = 1,
  matchScores = [0, 0, 0, 0, 0],
  mult = 1,
) {
  const roles = seatParams.map((p, i) => {
    try { return determineRole(hands[i], p); }
    catch { return { role: 'ALLIANCE', nScore: 0, dScore: 0, dPoints: 0, bestSuit: null, reason: 'error', plan: null }; }
  });

  const bidSignals = Array.from({ length: 5 }, () => ({ received: [] as any[] }));
  let high: any = { num: 12, suit: '', player: -1, solo: false, plan: null, bidPlan: null, bidTacticId: 'BID_INIT', sameTwoRisk: 0 };
  const seatState = ['active', 'active', 'active', 'active', 'active'];

  let turnSeat = 0;
  let actionCount = 0;
  let stageCount = 0;
  const minBid = round >= 10 ? finalAuctionRuleLocal(matchScores, mult).minBid : 13;

  const isSeatAppealing = (s: number): boolean => {
    for (let i = bidHistoryOut.length - 1; i >= 0; i--) {
      const b = bidHistoryOut[i];
      if (b.round !== round || b.seat !== s || (b.num || 0) < 13) continue;
      return b.intent === 'ROLE_APPEAL' || b.action === 'ROLE_APPEAL';
    }
    return false;
  };

  while (actionCount < 60) {
    actionCount++;
    const remainingActive = seatState.filter((s, i) => s === 'active' && (i !== high.player || isSeatAppealing(i))).length;
    if (remainingActive === 0) break;

    const seat = turnSeat;
    turnSeat = (turnSeat + 1) % 5; // Clockwise
    if (seatState[seat] !== 'active' || (high.player === seat && !isSeatAppealing(seat))) continue;

    const p = seatParams[seat];
    const role = roles[seat];

    try {
      const decision = decideNextBid(hands[seat], high, role, p, bidSignals[seat].received, {
        bidHistory: bidHistoryOut,
        mySeat: seat,
        openKitty,
        playedCards: [],
        voids: [{}, {}, {}, {}, {}],
        matchScores,
        round,
        minBid,
        mult,
      });

      const myPriorBids = bidHistoryOut.filter(b => b.round === round && b.seat === seat && (b.num || 0) >= 13);
      const lastMyBid = myPriorBids.length > 0 ? myPriorBids[myPriorBids.length - 1] : null;
      const bidKind = decision.type === 'BID'
        ? classifyAuctionBid({ minBid, high }, seat, decision.num, decision.suit as BidSuit, lastMyBid)
        : 'invalid';

      if (decision.type === 'BID' && bidKind !== 'invalid') {
        const prevBid = { ...high };
        const isRoleAppealStep = decision.intent === 'ROLE_APPEAL';

        if (bidKind === 'signal') {
          bidHistoryOut.push({
            round,
            seat,
            num: decision.num,
            suit: decision.suit,
            action: isRoleAppealStep ? 'ROLE_APPEAL' : 'signal',
            ...(decision.intent ? { intent: decision.intent } : {}),
            signal: true,
          });
          if (prevBid.player >= 0 && prevBid.player !== seat) {
            const intent = inferIntentFromBid(prevBid, { num: decision.num, suit: decision.suit, player: seat }, p);
            for (let s = 0; s < 5; s++) {
              if (s === seat) continue;
              bidSignals[s].received.push({ from: seat, intent: intent.intent, strength: intent.strength, num: decision.num, suit: decision.suit });
            }
          }
          if (isRoleAppealStep) {
            turnSeat = seat;
          } else {
            for (let s = 0; s < 5; s++) {
              if (seatState[s] === 'holding' && s !== seat) seatState[s] = 'active';
            }
          }
          continue;
        }

        let bidTacticId = 'BID_' + (decision.intent || 'STEP');
        if (decision.num === minBid && prevBid.num < 13) bidTacticId = 'BID_OPEN_' + minBid;
        else if (decision.num === 20 && decision.suit === 'NT') bidTacticId = 'BID_20NT_ALLIN';

        let sameTwoRisk = 0;
        try {
          const mockContract: Contract = { nap: seat, num: decision.num, suit: decision.suit as BidSuit, deputy: -1, solo: false, revealedCall: false, call: null };
          const situation = classifySituation({
            seat, hand: hands[seat], legal: hands[seat], trick: [], trickNo: 0,
            contract: mockContract, playedCards: [], discardedKitty: openKitty, voids: [{}, {}, {}, {}, {}], points: [0, 0, 0, 0, 0], round,
          });
          const stEval = evaluateSameTwo({
            seat, hand: hands[seat], legal: hands[seat], trick: [], trickNo: 0,
            contract: mockContract, playedCards: [], discardedKitty: openKitty, voids: [{}, {}, {}, {}, {}], points: [0, 0, 0, 0, 0],
          }, situation, p);
          sameTwoRisk = stEval.threat?.score || 0;
        } catch {}

        high = {
          num: decision.num,
          suit: decision.suit,
          player: seat,
          solo: false,
          plan: (role as any).plan || null,
          bidPlan: (role as any).plan || null,
          bidTacticId,
          sameTwoRisk,
        };
        stageCount++;
        bidHistoryOut.push({
          round,
          seat,
          num: decision.num,
          suit: decision.suit,
          action: decision.intent || 'bid',
          ...(decision.intent ? { intent: decision.intent } : {}),
          bidTacticId,
          sameTwoRisk,
        });

        if (prevBid.player >= 0 && prevBid.player !== seat) {
          const intent = inferIntentFromBid(prevBid, { num: high.num, suit: high.suit, player: seat }, p);
          for (let s = 0; s < 5; s++) {
            if (s === seat) continue;
            bidSignals[s].received.push({ from: seat, intent: intent.intent, strength: intent.strength, num: high.num, suit: high.suit });
          }
        }
        if (isRoleAppealStep) {
          turnSeat = seat;
        } else {
          for (let s = 0; s < 5; s++) {
            if (seatState[s] === 'holding' && s !== seat) seatState[s] = 'active';
          }
        }
      } else {
        seatState[seat] = 'holding';
        bidHistoryOut.push({ round, seat, num: 0, suit: 'PASS', action: 'approve' });
      }
    } catch {
      seatState[seat] = 'holding';
      bidHistoryOut.push({ round, seat, num: 0, suit: 'PASS', action: 'approve' });
    }
  }

  const roleAccuracyHits = (high.player >= 0 && roles[high.player].role === 'NAP') ? 1 : 0;
  return { ...high, stageCount, roleAccuracyHits, roles };
}

function simRound(
  hands: Card[][],
  round: number,
  matchScores: number[],
  seatParams: StrategyParams[],
  matchBidHistory: any[],
  generation: number,
  matchId: string,
  queues: {
    exp: any[];
    tacticExp: any[];
    bidTacticExp: any[];
    sameTwo: any[];
    quiz: any[];
  },
  options: { isPlayoff?: boolean; playoffCount?: number } = {},
) {
  const isPlayoff = options.isPlayoff === true;
  const playoffCount = options.playoffCount || 0;

  let mult = 1;
  let redraws = 0;
  let kitty: Card[] = [];
  while (true) {
    const d = shuffledDeck();
    for (let i = 0; i < 5; i++) { hands[i] = d.splice(0, 10); sortHand(hands[i]); }
    kitty = d.splice(0, 2);
    const hasGreen = hands.some(h => !h.some(c => FACE.includes(c.rank)));
    if (hasGreen && redraws < 5) {
      redraws++;
      mult = mult + 1; // Monotonic green redraw multiplier
      continue;
    }
    break;
  }

  const bidHistoryLocal: any[] = [];
  const high = simulateAuction(hands, seatParams, kitty, bidHistoryLocal, round, matchScores, mult);

  let nap: number;
  let trump: BidSuit;
  let num: number;
  let isSoloBid: boolean;
  let plan: any;
  let winningBidTacticId: string;
  let winningSameTwoRisk = 0;

  if (high.player < 0) {
    const rule = finalAuctionRuleLocal(matchScores, mult);
    nap = rule.bottomSeat;
    trump = SUITS[0];
    num = round >= 10 ? rule.minBid : 13;
    isSoloBid = false;
    plan = null;
    winningBidTacticId = 'BID_FORCED';
  } else {
    nap = high.player;
    trump = high.suit;
    num = high.num;
    isSoloBid = high.solo === true;
    plan = high.bidPlan || high.plan || null;
    winningBidTacticId = high.bidTacticId || 'BID_UNKNOWN';
    winningSameTwoRisk = high.sameTwoRisk || 0;
  }

  let pendingBidSituationHash = '';
  if (high.player >= 0) {
    try {
      pendingBidSituationHash = hashSituation({
        seat: nap, hand: hands[nap].slice(0, 10), legal: hands[nap].slice(0, 10), trick: [], trickNo: 0,
        contract: { nap, num, suit: trump, deputy: -1, solo: false, revealedCall: false, call: null },
        playedCards: [], discardedKitty: kitty, voids: [{}, {}, {}, {}, {}], points: [0, 0, 0, 0, 0], round,
      });
    } catch {}
  }

  const napParams = seatParams[nap] || defaultStrategy();
  const strengthAtBid = computeBidStrength(hands[nap], trump, napParams);
  matchBidHistory.push({ round, seat: nap, num, suit: trump, solo: isSoloBid });
  if (matchBidHistory.length > 50) matchBidHistory.shift();

  let optimalBid = 13;
  let pMakeAtFinal = 0;
  try {
    const planForNap = evaluateBidPlan(hands[nap], trump, napParams, matchBidHistory, nap, kitty, [], [{}, {}, {}, {}, {}]);
    optimalBid = planForNap.bestBidByExpectation || 13;
    pMakeAtFinal = planForNap.pMake?.[num] ?? 0;
  } catch {}

  const contractBase: Contract = { nap, num, suit: trump, solo: isSoloBid, deputy: -1, revealedCall: false, call: null };
  hands[nap].push(...kitty);
  sortHand(hands[nap]);

  const discardContext = {
    num,
    hasMighty: hands[nap].some(c => c.id === '♠A'),
    deputyHasMighty: true,
    protectedCallId: null,
    params: napParams,
    seat: nap,
    bidHistory: bidHistoryLocal,
  };
  const discard = chooseDiscard(hands[nap], trump, discardContext);
  const discardQuality = evaluateDiscardQuality(hands[nap], trump, discard, discardContext, napParams);

  hands[nap] = hands[nap].filter(c => !discard.some(x => x.id === c.id));
  const allianceKittyPts = discard.filter(c => FACE.includes(c.rank)).length;

  let deputy = -1;
  let call: Card;
  if (isSoloBid) {
    call = chooseSoloCall(hands[nap], trump) || hands[nap][hands[nap].length - 1];
    deputy = nap;
    contractBase.deputy = nap;
  } else {
    const napSeatSignals = bidHistoryLocal
      .filter(b => b.seat !== nap && b.action !== 'approve' && b.num > 0)
      .map((b, idx, arr) => {
        const prev = idx > 0 ? arr[idx - 1] : null;
        if (prev) return inferIntentFromBid({ num: prev.num, suit: prev.suit }, { num: b.num, suit: b.suit }, napParams);
        return null;
      })
      .filter(Boolean);
    call = chooseDeputyCall(hands[nap], discard, trump, 3, num, napParams, null, napSeatSignals as any[], { seat: nap, bidHistory: bidHistoryLocal });
    for (let i = 0; i < 5; i++) {
      if (i !== nap && hands[i].some(c => c.id === call.id)) { deputy = i; break; }
    }
    if (deputy < 0) {
      contractBase.solo = true;
      deputy = nap;
      call = chooseSoloCall(hands[nap], trump) || hands[nap][hands[nap].length - 1];
    }
    contractBase.deputy = deputy;
  }
  contractBase.call = call;

  const roundPts = [0, 0, 0, 0, 0];
  const played: any[] = [];
  const voids: Array<Record<string, boolean>> = [{}, {}, {}, {}, {}];
  let revealed = contractBase.solo;
  contractBase.revealedCall = revealed;
  let revealTrickNo: number | null = null;
  let active = nap;
  let trickNo = 0;
  let napTricks = 0;
  let deputyTricks = 0;
  let overkillCount = 0;
  let feedSuccessCount = 0;
  let goldenFormationCount = 0;
  const pendingStateExp: Array<{ hash: string; legalIds: string[]; chosenId: string; seat: number }> = [];
  const playDecisions: any[] = [];
  let decisionIndex = 0;
  const tacticByTrick: Record<number, Array<{ seat: number; tacticId: string; situationHash: string }>> = {};

  while (trickNo < 10 && hands.some(h => h.length > 0)) {
    const trick: TrickEntry[] = [];
    let pointsInTrick = 0;

    // Lead win declaration check (only using information known to the leader)
    {
      const seat = active;
      const amDeputyKnown = !contractBase.solo && (revealed ? seat === deputy : hands[seat].some(c => c.id === call.id));
      const knownContract: Contract = {
        ...contractBase,
        deputy: (seat === nap || revealed || amDeputyKnown) ? deputy : -1,
      };
      if (canDeclareWin({
        hand: hands[seat], trick: [], trickNo, contract: knownContract, playedCards: played,
        voids, seat, discardedKitty: seat === nap ? discard : discard.filter(c => FACE.includes(c.rank)), players: hands.map(h => ({ handCount: h.length })),
        points: roundPts, allianceKittyPoints: allianceKittyPts,
      })) {
        const allTaken = hands.flat();
        roundPts[seat] += allTaken.filter(c => FACE.includes(c.rank)).length;
        for (let i = 0; i < 5; i++) hands[i] = [];
        break;
      }
    }

    for (let i = 0; i < 5; i++) {
      const seat = (active + i) % 5; // Clockwise
      const hand = hands[seat];
      if (!hand.length) break;
      const legal = legalCardsFor(hand, trick, trickNo);
      const currentWinner = trick.length ? winningEntry(contractBase, trickNo, trick) : null;
      const isActualMyTeam = seat === nap || (!contractBase.solo && seat === deputy);
      const amKnownMyTeam = seat === nap || (!contractBase.solo && ((revealed && seat === deputy) || hand.some(c => c.id === call.id)));
      const knownDeputy = revealed ? deputy : (hand.some(c => c.id === call.id) ? seat : -1);
      const seatContract: Contract = { ...contractBase, deputy: knownDeputy };
      const isCurrentWinnerKnownTeam = currentWinner
        ? (currentWinner.seat === nap || (!contractBase.solo && revealed && currentWinner.seat === deputy) || (!contractBase.solo && currentWinner.seat === seat && amKnownMyTeam))
        : false;
      const currentNapPoints = roundPts[nap] + (contractBase.solo || !revealed ? 0 : (roundPts[deputy] || 0));

      const ctx: any = {
        hand,
        legal,
        trick,
        trickNo,
        contract: seatContract,
        playedCards: played,
        voids,
        seat,
        deputy: knownDeputy,
        params: { ...(seatParams[seat] || defaultStrategy()), enableTacticEngine: true, enableTrickAnalysis: true },
        openKitty: kitty,
        discardedKitty: seat === nap ? discard : discard.filter(c => FACE.includes(c.rank)),
        isMySideNap: amKnownMyTeam,
        isCurrentNapWinning: isCurrentWinnerKnownTeam,
        isRevealed: revealed,
        isNapLeading: trick.length > 0 && trick[0].seat === nap,
        lastSeat: trick.length === 4,
        call,
        bidHistory: matchBidHistory,
        matchScores,
        points: roundPts,
        allianceKittyPoints: allianceKittyPts,
        currentNapPoints,
        players: hands.map(h => ({ handCount: h.length })),
        experience: null,
        round,
        playoff: isPlayoff,
        playoffCount,
      };

      let chosen = (!contractBase.solo && revealed && seat === deputy)
        ? chooseDeputyCard(ctx)
        : chooseCardToPlay(ctx);
      if (!chosen || !legal.some(c => c.id === chosen!.id)) {
        chosen = legal[Math.floor(Math.random() * legal.length)];
      }

      const selectedTacticId = ctx._selectedTacticId || 'UNKNOWN';
      const situationHash = ctx._situationHash || (() => { try { return hashSituation(ctx); } catch { return 'HASH_ERR'; } })();

      if (legal.length >= 2 && trick.length < 5 && (trickNo >= 7 || trickNo === 0)) {
        const cat = categorizeDecision(ctx);
        try {
          const vl = oracleB(ctx, matchId, round, trickNo, decisionIndex, seatParams[seat] || defaultStrategy());
          const bestEv = vl.evMap[vl.bestCard.id] ?? 0;
          const actualEv = vl.evMap[chosen.id] ?? 0;
          let rate = (bestEv - actualEv) / Math.max(bestEv, 0.01);
          rate = rate < 0.15 ? 0 : Math.min(1.0, rate);
          playDecisions.push({
            seat, trickNo, decisionIndex, valueLossRate: rate, category: cat,
            chosen: chosen.id, tacticId: selectedTacticId, situationHash, intentCategory: getIntentCategory(selectedTacticId),
          });
        } catch {}
        decisionIndex++;
      }

      if (!tacticByTrick[trickNo]) tacticByTrick[trickNo] = [];
      tacticByTrick[trickNo].push({ seat, tacticId: selectedTacticId, situationHash });

      if (trick.length > 0 && trick.length < 4 && pendingStateExp.length < 5 && legal.length >= 2 && pointsInTrick === 0 && trickNo >= 2 && trickNo <= 7) {
        pendingStateExp.push({ hash: getStateHash(ctx), legalIds: legal.map(c => c.id), chosenId: chosen.id, seat });
      }

      if (trick.length > 0 && currentWinner) {
        const powerBefore = cardPower(contractBase, trickNo, currentWinner.card, trick);
        const powerAfter = cardPower(contractBase, trickNo, chosen, [...trick, { seat, card: chosen }]);
        const winnerIsTeam = currentWinner.seat === nap || (!contractBase.solo && currentWinner.seat === deputy);
        if (winnerIsTeam && isActualMyTeam && powerAfter > powerBefore && ['A', 'K', 'Q'].includes(chosen.rank)) overkillCount++;
        if (winnerIsTeam && isActualMyTeam && ['10', 'J', 'Q'].includes(chosen.rank)) feedSuccessCount++;
      }

      if (trick.length && chosen.suit !== trick[0].card.suit) voids[seat][trick[0].card.suit] = true;
      played.push({ suit: chosen.suit, rank: chosen.rank, id: chosen.id, seat });
      if (!revealed && chosen.id === call.id) {
        revealed = true;
        contractBase.revealedCall = true;
        revealTrickNo = trickNo;
      }
      trick.push({ seat, card: chosen });
      hands[seat] = hand.filter(c => c.id !== chosen!.id);
      pointsInTrick = trick.filter(e => FACE.includes(e.card.rank)).length;
    }

    if (trick.length < 5) break;

    const stEv = detectSameTwoEvent(matchId, round, trickNo, trick, contractBase);
    if (stEv) queues.sameTwo.push(stEv);

    const w = winningEntry(contractBase, trickNo, trick)!;
    const taken = trick.filter(e => FACE.includes(e.card.rank)).length;
    const trickWinnerIsNap = w.seat === nap || (!contractBase.solo && w.seat === deputy);

    if (!contractBase.solo && ((trick[0].seat === nap && w.seat === deputy) || (trick[0].seat === deputy && w.seat === nap))) {
      goldenFormationCount++;
    }

    for (const t of (tacticByTrick[trickNo] || [])) {
      if (!t.tacticId || t.tacticId === 'UNKNOWN' || t.tacticId === 'UNIVERSAL') continue;
      const seatIsNapSide = t.seat === nap || (!contractBase.solo && t.seat === deputy);
      const won = seatIsNapSide ? trickWinnerIsNap : !trickWinnerIsNap;
      queues.tacticExp.push({ tacticId: t.tacticId, situationHash: t.situationHash || 'UNKNOWN', wins: won ? 1 : 0, samples: 1 });
    }

    roundPts[w.seat] += taken;
    if (w.seat === nap) napTricks++;
    else if (!contractBase.solo && w.seat === deputy) deputyTricks++;
    active = w.seat;
    trickNo++;

    const napPts = roundPts[nap] + (contractBase.solo ? 0 : roundPts[deputy]);
    const allyPtsRaw = roundPts.reduce((n, p, idx) => n + (idx !== nap && (contractBase.solo || idx !== deputy) ? p : 0), 0);
    const allyPts = allyPtsRaw + allianceKittyPts;
    if (allyPts > 20 - num || (napPts >= num && (num === 20 || allyPts >= 1))) break;
  }

  const napPts = roundPts[nap] + (contractBase.solo ? 0 : roundPts[deputy]);
  const made = napPts >= num && (num === 20 || napPts < 20);

  for (const pe of pendingStateExp) {
    const seatIsNapSide = pe.seat === nap || (!contractBase.solo && pe.seat === deputy);
    const seatWon = seatIsNapSide ? made : !made;
    queues.exp.push({
      hash: pe.hash,
      rates: computeOutcomeBasedWinRates(pe.legalIds, pe.chosenId, seatWon),
      samples: 1,
      gen: generation,
    });
  }

  const unit = Math.max(0, num - 12) * mult * (round >= 10 ? 2 : 1);
  const sign = made ? 1 : -1;
  const sc = [0, 0, 0, 0, 0];
  sc[nap] = sign * unit * (contractBase.solo ? 4 : 2);
  if (contractBase.solo) {
    for (let i = 0; i < 5; i++) if (i !== nap) sc[i] = -sign * unit;
  } else {
    sc[deputy] = sign * unit;
    for (let i = 0; i < 5; i++) if (i !== nap && i !== deputy) sc[i] = -sign * unit;
  }
  for (let i = 0; i < 5; i++) matchScores[i] += sc[i];

  const finalRule = round >= 10 ? finalAuctionRuleLocal(matchScores, mult) : null;
  const lowestScoreAfter = finalRule ? matchScores[finalRule.bottomSeat] : 0;
  const isBottomTiedAfter = !!(finalRule && lowestScoreAfter === matchScores[finalRule.fourthSeat]);
  const bottomTieHasRiser = isBottomTiedAfter && matchScores.some((val, idx) => val === lowestScoreAfter && sc[idx] > 0);
  const replayAllLast = !!(round >= 10 && isBottomTiedAfter && bottomTieHasRiser);

  if (high.player >= 0 && winningBidTacticId) {
    queues.bidTacticExp.push({
      bidTacticId: winningBidTacticId,
      situationHash: pendingBidSituationHash || 'UNKNOWN',
      wins: made ? 1 : 0,
      samples: 1,
      sameTwoRisk: winningSameTwoRisk,
    });
  }

  const actualWins = napTricks + deputyTricks;
  const bidGap = Math.abs(num - optimalBid);
  const bidAccuracy = Math.abs(pMakeAtFinal - (made ? 1 : 0));
  const deputySignalEffectiveness = (!contractBase.solo && deputy !== nap) ? (made ? 1 : 0) : (contractBase.solo ? 0.5 : 0);

  return {
    round,
    nap,
    deputy,
    num,
    solo: contractBase.solo,
    made,
    points: napPts,
    takenPoints: roundPts,
    strengthAtBid,
    revealTrickNo,
    allianceKittyPoints: allianceKittyPts,
    mult,
    plan,
    expectedWins: plan?.expectedWins ?? null,
    actualWins,
    overkillCount,
    feedSuccessCount,
    goldenFormationCount,
    bidHistory: bidHistoryLocal,
    playDecisions,
    discardQuality,
    winningBidTacticId,
    replayAllLast,
    isPlayoff,
    auctionQuality: {
      finalBid: num,
      optimalBid,
      bidGap,
      bidAccuracy,
      stageCount: high.stageCount || 0,
      deputySignalEffectiveness,
      roleAccuracy: high.roleAccuracyHits || 0,
    },
    rating: computeRoundRating(num, made, contractBase.solo, seatParams[nap] || defaultStrategy(), roundPts, nap, deputy, plan, actualWins),
  };
}

export async function runSelfPlayBatch(adapter: SimulatorStorageAdapter, matchCount = 5) {
  const existing = await adapter.getTopStrategies(10);
  const hofRaw = await adapter.getHallOfFame(5);

  const sanitizeParams = (raw: unknown): StrategyParams => {
    const base = defaultStrategy();
    const parsed = typeof raw === 'string' ? safeJsonParse<Record<string, any> | null>(raw, null) : (raw as Record<string, any> | null);
    if (!parsed || typeof parsed !== 'object') return base;
    const clean: StrategyParams = { ...base };
    for (const k of Object.keys(base)) {
      if (k === 'nnWeights') { clean.nnWeights = { ...base.nnWeights, ...(parsed.nnWeights || {}) }; continue; }
      if (k === 'enableTacticEngine') { clean.enableTacticEngine = parsed.enableTacticEngine !== false; continue; }
      const v = parsed[k];
      if (typeof v === 'number' && Number.isFinite(v)) clean[k] = v;
    }
    return clean;
  };

  const baseline = existing.length ? existing.map(r => sanitizeParams(r.params)) : [defaultStrategy()];
  const generation = existing.length ? Math.max(...existing.map(r => Number(r.generation) || 0)) + 1 : 1;

  const nextPool: StrategyParams[] = [];
  const eliteCount = Math.max(1, Math.floor(baseline.length * 0.2));
  for (let i = 0; i < eliteCount; i++) nextPool.push(baseline[i]);
  while (nextPool.length < 10) {
    const pA = baseline[Math.floor(Math.random() * baseline.length)];
    const pB = baseline[Math.floor(Math.random() * baseline.length)];
    const child = mutateStrategy(crossoverStrategy(pA, pB), 0.15);
    nextPool.push(child);
  }

  const speedUp = (p: StrategyParams): StrategyParams => ({
    ...p,
    bidTimeBudgetMs: Math.min(p.bidTimeBudgetMs || 600, 40),
    bidMaxSamples: Math.min(p.bidMaxSamples || 800, 40),
    maxThinkTimeMs: Math.min(p.maxThinkTimeMs || 3000, 40),
    mctsSimulations: Math.min(p.mctsSimulations || 150, 35),
    mctsNodeBudget: Math.min(p.mctsNodeBudget || 5000, 400),
    oracleSamples: Math.min(p.oracleSamples || 200, 10),
    oracleMctsTimeMs: Math.min(p.oracleMctsTimeMs || 200, 20),
    enableTacticEngine: true,
  });

  const currentPool = nextPool.map(speedUp);
  const hofCandidates = hofRaw.slice(0, 3).map(h => speedUp(sanitizeParams(h.params)));
  const pool = [...currentPool, ...hofCandidates];

  const stats = pool.map(() => ({
    n: 0, totalRating: 0, napN: 0, napW: 0, depN: 0, depW: 0, alN: 0, alW: 0,
    bidSum: 0, bidN: 0, soloBidN: 0, planAccSum: 0, planAccN: 0, overbidN: 0, underbidN: 0,
    totalOverkills: 0, totalFeeds: 0, highBidAttempts: 0, highBidSuccesses: 0, goldenFormations: 0,
    valueLossSum: 0, valueLossN: 0,
    valueLossEarly: 0, valueLossEarlyN: 0, valueLossMid: 0, valueLossMidN: 0, valueLossLate: 0, valueLossLateN: 0,
    valueLossNT: 0, valueLossNTN: 0, valueLossColor: 0, valueLossColorN: 0,
    smartPasses: 0, overcalls: 0, signalSuccesses: 0, opportunityLosses: 0,
    discardEvLossSum: 0, discardTotalCount: 0, discardOptimalCount: 0, discardCloseCallCount: 0,
    discardVoidChoiceCount: 0, discardSafeChoiceCount: 0, discardVoidWins: 0, discardSafeWins: 0,
    bidGapSum: 0, bidGapN: 0, bidAccuracySum: 0, bidAccuracyN: 0, stageCountSum: 0, stageCountN: 0,
    deputySignalSum: 0, deputySignalN: 0, roleAccuracySum: 0, roleAccuracyN: 0,
    tacticUsage: {} as Record<string, number>, bidTacticUsage: {} as Record<string, number>,
    playoffRoundsPlayed: 0,
  }));

  const queues = { exp: [] as any[], tacticExp: [] as any[], bidTacticExp: [] as any[], sameTwo: [] as any[], quiz: [] as any[] };

  for (let i = 0; i < matchCount; i++) {
    const matchId = `m${generation}-${i}`;
    const seatIdx: number[] = [];
    const seatParams: StrategyParams[] = [];
    for (let s = 0; s < 5; s++) {
      const idx = Math.floor(Math.random() * pool.length);
      seatIdx.push(idx);
      seatParams.push(pool[idx]);
    }
    const hands: Card[][] = [[], [], [], [], []];
    const matchScores = [0, 0, 0, 0, 0];
    const matchBidHistory: any[] = [];
    const contracts: any[] = [];

    for (let r = 1; r <= 10; r++) {
      contracts.push(simRound(hands, r, matchScores, seatParams, matchBidHistory, generation, matchId, queues));
    }
    await new Promise<void>(resolve => {
      if (typeof setImmediate === 'function') setImmediate(resolve);
      else setTimeout(resolve, 0);
    });

    let lastResult = contracts[contracts.length - 1];
    let playoffIter = 0;
    while (lastResult && lastResult.replayAllLast && playoffIter < PLAYOFF_MAX_ITERATIONS) {
      playoffIter++;
      const pResult = simRound(hands, 10, matchScores, seatParams, matchBidHistory, generation, matchId, queues, { isPlayoff: true, playoffCount: playoffIter });
      contracts.push(pResult);
      lastResult = pResult;
    }
    if (playoffIter > 0) {
      for (let s = 0; s < 5; s++) stats[seatIdx[s]].playoffRoundsPlayed += playoffIter;
    }

    const sorted = [...matchScores].sort((a, b) => b - a);
    const placement = matchScores.map(sc => 1 + sorted.filter(x => x > sc).length);

    for (let seat = 0; seat < 5; seat++) {
      const st = stats[seatIdx[seat]];
      st.n++;
      let matchRating = 0;
      let totalOverkills = 0, totalFeeds = 0, totalGolden = 0;
      let highBidAttempts = 0, highBidSuccesses = 0;
      let smartPassCount = 0, overcallCount = 0, signalSuccessCount = 0, opportunityLossCount = 0;

      for (const c of contracts) {
        totalOverkills += c.overkillCount || 0;
        totalFeeds += c.feedSuccessCount || 0;
        totalGolden += c.goldenFormationCount || 0;

        if (c.nap === seat && c.winningBidTacticId) {
          st.bidTacticUsage[c.winningBidTacticId] = (st.bidTacticUsage[c.winningBidTacticId] || 0) + 1;
        }
        if (c.nap === seat && c.discardQuality) {
          const dq = c.discardQuality;
          st.discardEvLossSum += dq.evLoss || 0;
          st.discardTotalCount++;
          if (dq.isOptimal) st.discardOptimalCount++;
          if (dq.isCloseCall) st.discardCloseCallCount++;
          if (dq.isVoidChoice) st.discardVoidChoiceCount++;
          if (dq.type === 'safe') st.discardSafeChoiceCount++;
        }
        if (c.nap === seat && c.auctionQuality) {
          const aq = c.auctionQuality;
          st.bidGapSum += aq.bidGap; st.bidGapN++;
          st.bidAccuracySum += aq.bidAccuracy; st.bidAccuracyN++;
          st.stageCountSum += aq.stageCount; st.stageCountN++;
          st.deputySignalSum += aq.deputySignalEffectiveness; st.deputySignalN++;
          st.roleAccuracySum += aq.roleAccuracy; st.roleAccuracyN++;
        }
        for (const d of (c.playDecisions || [])) {
          if (d.seat !== seat || d.valueLossRate == null) continue;
          st.valueLossSum += d.valueLossRate; st.valueLossN++;
          if (d.category.phase === 'early') { st.valueLossEarly += d.valueLossRate; st.valueLossEarlyN++; }
          else if (d.category.phase === 'mid') { st.valueLossMid += d.valueLossRate; st.valueLossMidN++; }
          else { st.valueLossLate += d.valueLossRate; st.valueLossLateN++; }
          if (d.category.contract === 'nt') { st.valueLossNT += d.valueLossRate; st.valueLossNTN++; }
          else { st.valueLossColor += d.valueLossRate; st.valueLossColorN++; }
          if (d.tacticId && d.tacticId !== 'UNKNOWN') st.tacticUsage[d.tacticId] = (st.tacticUsage[d.tacticId] || 0) + 1;
        }
        for (const act of (c.bidHistory || [])) {
          if (act.seat !== seat) continue;
          if (act.action === 'approve' && c.nap !== seat && !c.made) {
            const myProper = c.plan?.properBid ?? 13;
            if (myProper <= 13) smartPassCount++;
            if (myProper >= 15) opportunityLossCount++;
          }
          if (act.action === 'bid' && c.nap === seat && !c.made && c.plan && act.num > (c.plan.expectedWins || 13) + 1) {
            overcallCount++;
          }
          if (['S1', 'S2', 'S3', 'S4'].includes(act.action) && c.made) signalSuccessCount++;
        }

        if (c.nap === seat) {
          st.napN++; st.bidSum += c.num; st.bidN++;
          if (c.made) {
            st.napW++;
            if (c.num >= 15) { highBidAttempts++; highBidSuccesses++; }
            matchRating += Math.max(0, c.num - 13) * 1.5;
          } else if (c.num >= 15) highBidAttempts++;
          if (c.solo) st.soloBidN++;
          matchRating += c.rating.napDelta || 0;
          matchRating += c.rating.planAccuracy || 0;
          if (c.expectedWins != null && c.actualWins != null) {
            const diff = c.expectedWins - c.actualWins;
            st.planAccSum += (Math.abs(diff) <= 1.0 ? 1 : 0);
            st.planAccN++;
            if (diff > 1.5) st.overbidN++;
            if (diff < -2.0) st.underbidN++;
          }
        } else if (!c.solo && c.deputy === seat) {
          st.depN++;
          if (c.made) st.depW++;
          matchRating += c.rating.deputyDelta || 0;
        } else {
          st.alN++;
          if (!c.made) st.alW++;
          matchRating += c.rating.allyDelta || 0;
        }
      }

      // FIXED_EVAL_WEIGHTS — unbiased candidate evaluation!
      const avgVL = st.valueLossN > 0 ? st.valueLossSum / st.valueLossN : 0;
      matchRating += (1 - avgVL) * FIXED_EVAL_WEIGHTS.weightPlayQuality;
      matchRating += totalFeeds * FIXED_EVAL_WEIGHTS.weightFeedSuccess;
      matchRating += signalSuccessCount * FIXED_EVAL_WEIGHTS.weightSignalSuccess;
      matchRating += totalGolden * FIXED_EVAL_WEIGHTS.weightGoldenFormation;
      matchRating += (st.planAccN > 0 ? st.planAccSum / st.planAccN : 0) * FIXED_EVAL_WEIGHTS.weightPlanAccuracy;
      matchRating += smartPassCount * FIXED_EVAL_WEIGHTS.weightBiddingQuality;
      matchRating += contracts.filter(c => c.nap === seat).length * FIXED_EVAL_WEIGHTS.weightNapAttempts;
      matchRating -= totalOverkills * FIXED_EVAL_WEIGHTS.weightOverkill;
      matchRating -= overcallCount * 4.0;
      matchRating -= opportunityLossCount * FIXED_EVAL_WEIGHTS.weightOpportunityLoss;

      if (placement[seat] === 1) matchRating += 5;
      else if (placement[seat] === 2) matchRating += 2;
      else if (placement[seat] === 4) matchRating -= 2;
      else if (placement[seat] === 5) matchRating -= 5;

      matchRating += contracts.filter(c => c.nap === seat && c.made).length * 3.0;

      if (st.discardTotalCount > 0) {
        const avgDiscardEvLoss = st.discardEvLossSum / st.discardTotalCount;
        const optimalRate = st.discardOptimalCount / st.discardTotalCount;
        matchRating += (1 - Math.min(1, avgDiscardEvLoss)) * 2.0 + optimalRate * 1.5;
      }
      if (st.bidGapN > 0) {
        matchRating += (1 - Math.min(1, (st.bidGapSum / st.bidGapN) / 3)) * FIXED_EVAL_WEIGHTS.weightBidGap * 10;
      }
      if (st.bidAccuracyN > 0) {
        matchRating += (1 - Math.min(1, (st.bidAccuracySum / st.bidAccuracyN) / 0.2)) * FIXED_EVAL_WEIGHTS.weightBidAccuracy * 5;
      }
      if (st.deputySignalN > 0) {
        matchRating += (st.deputySignalSum / st.deputySignalN) * FIXED_EVAL_WEIGHTS.weightDeputySignal * 5;
      }
      if (st.stageCountN > 0) {
        matchRating += (1 - Math.abs((st.stageCountSum / st.stageCountN) - 3) / 3) * FIXED_EVAL_WEIGHTS.weightStageCount * 3;
      }
      if (st.roleAccuracyN > 0) {
        matchRating += (st.roleAccuracySum / st.roleAccuracyN) * FIXED_EVAL_WEIGHTS.weightRoleAccuracy * 5;
      }

      st.totalOverkills += totalOverkills;
      st.totalFeeds += totalFeeds;
      st.goldenFormations += totalGolden;
      st.highBidAttempts += highBidAttempts;
      st.highBidSuccesses += highBidSuccesses;
      st.smartPasses += smartPassCount;
      st.overcalls += overcallCount;
      st.signalSuccesses += signalSuccessCount;
      st.opportunityLosses += opportunityLossCount;
      st.totalRating += Number.isFinite(matchRating) ? matchRating : 0;
    }
  }

  const rows: StrategyLogRow[] = [];
  const discardMetrics: Array<Record<string, any>> = [];
  const parentIds = existing.slice(0, 3).map(r => r.id ?? null);
  let bestIndex = -1;
  let bestScore = -Infinity;

  for (let i = 0; i < currentPool.length; i++) {
    const st = stats[i];
    if (!st.n) continue;
    const avgRating = Number.isFinite(st.totalRating / st.n) ? st.totalRating / st.n : 0;
    if (avgRating > bestScore) {
      bestScore = avgRating;
      bestIndex = i;
    }
    rows.push({
      generation,
      params: JSON.stringify(nextPool[i]),
      nap_win_rate: st.napN ? st.napW / st.napN : 0,
      deputy_win_rate: st.depN ? st.depW / st.depN : 0,
      alliance_win_rate: st.alN ? st.alW / st.alN : 0,
      overall_win_rate: st.napN ? st.napW / st.napN : 0,
      avg_rating_delta: avgRating,
      matches: st.n,
      avg_bid: st.bidN ? st.bidSum / st.bidN : 0,
      parent_id: parentIds[i % Math.max(1, parentIds.length)] ?? null,
      avg_plan_accuracy: st.planAccN ? st.planAccSum / st.planAccN : 0,
      avg_value_loss: st.valueLossN ? st.valueLossSum / st.valueLossN : 0,
      value_loss_early: st.valueLossEarlyN ? st.valueLossEarly / st.valueLossEarlyN : 0,
      value_loss_mid: st.valueLossMidN ? st.valueLossMid / st.valueLossMidN : 0,
      value_loss_late: st.valueLossLateN ? st.valueLossLate / st.valueLossLateN : 0,
      value_loss_nt: st.valueLossNTN ? st.valueLossNT / st.valueLossNTN : 0,
      value_loss_color: st.valueLossColorN ? st.valueLossColor / st.valueLossColorN : 0,
      avg_bid_gap: st.bidGapN ? st.bidGapSum / st.bidGapN : 0,
      bid_accuracy: st.bidAccuracyN ? st.bidAccuracySum / st.bidAccuracyN : 0,
      deputy_signal_success_rate: st.deputySignalN ? st.deputySignalSum / st.deputySignalN : 0,
      avg_stage_count: st.stageCountN ? st.stageCountSum / st.stageCountN : 0,
      role_accuracy: st.roleAccuracyN ? st.roleAccuracySum / st.roleAccuracyN : 0,
    });
    discardMetrics.push({
      generation,
      strategy_index: i,
      avg_ev_loss: st.discardTotalCount ? st.discardEvLossSum / st.discardTotalCount : 0,
      optimal_rate: st.discardTotalCount ? st.discardOptimalCount / st.discardTotalCount : 0,
      void_choice_rate: st.discardTotalCount ? st.discardVoidChoiceCount / st.discardTotalCount : 0,
      close_call_rate: st.discardTotalCount ? st.discardCloseCallCount / st.discardTotalCount : 0,
    });
  }

  const bestWeights = bestIndex >= 0 ? nextPool[bestIndex] : null;
  await adapter.saveStrategyLogs(rows, discardMetrics, bestWeights);

  if (adapter.saveExperience) {
    await adapter.saveExperience({
      stateExp: queues.exp,
      tacticExp: queues.tacticExp,
      bidTacticExp: queues.bidTacticExp,
      sameTwoEvents: queues.sameTwo,
      quizCandidates: queues.quiz,
    });
  }

  if (generation % 5 === 0 && adapter.saveHallOfFame) {
    const totalHighBidAttempts = stats.reduce((sum, s) => sum + s.highBidAttempts, 0);
    const totalHighBidSuccesses = stats.reduce((sum, s) => sum + s.highBidSuccesses, 0);
    const newParams = updateStrategyFromExperience(defaultStrategy(), {
      aceHoldWins: 150,
      aceHoldWinRate: 0.65,
      acePlayWins: 100,
      acePlayWinRate: 0.40,
      highBidSuccessRate: totalHighBidAttempts > 0 ? totalHighBidSuccesses / totalHighBidAttempts : 0.5,
      highBidAttempts: totalHighBidAttempts,
    });
    await adapter.saveHallOfFame(generation, newParams, bestScore > -Infinity ? bestScore : 10.0);
  }

  const fullCatalog = getFullCatalogForStats();
  const usedStatic = new Set<string>();
  for (const st of stats) {
    for (const tid of Object.keys(st.tacticUsage)) {
      if (fullCatalog.staticIds.includes(tid)) usedStatic.add(tid);
    }
  }

  return {
    generation,
    size: pool.length,
    matches: matchCount,
    topRating: bestScore > -Infinity ? bestScore : 0,
    staticCoverage: usedStatic.size,
    staticTotal: fullCatalog.staticCount,
  };
}

export function generateInsights(strategies: StrategyLogRow[]) {
  if (!strategies || !strategies.length) return [];
  const base = defaultStrategy();
  const topParams = safeJsonParse<Record<string, any>>(strategies[0].params, {});
  const top: Record<string, any> = { ...base, ...topParams };
  const names: Record<string, string> = {
    bidThreshold: '立ち強度',
    riskTolerance: 'リスク許容',
    leadAggression: 'リード積極性',
    followAggression: 'フォロー積極性',
    trumpBonus: '切り札評価',
    mightyBonus: 'マイティ評価',
    safeAceWeight: 'A温存',
    roleCardPreservation: '役札温存',
    deputyFeedBias: '副官の絵札回し',
    overkillPenalty: 'オーバーキル抑制',
    mctsSimulations: 'MCTS探索回数',
    mctsExploration: 'MCTS探索幅',
    bidSafetyMargin: '立ち安全マージン',
    W_WIN: '勝敗確率重み',
    W_ALLTAKE: '全部取り回避重み',
    sameTwoThreatWeight: 'セイム2脅威重み',
  };

  const deltas = Object.keys(names)
    .map(k => {
      const cur = top[k] ?? (base as any)[k];
      const baseVal = (base as any)[k];
      const range = Math.max(0.001, Math.abs(baseVal) * 0.5);
      return { key: k, name: names[k], delta: (cur - baseVal) / range, cur, baseVal };
    })
    .sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));

  const insights = deltas.slice(0, 3).map(d => ({
    title: `${d.name}（${d.delta > 0 ? '増加' : '減少'}）`,
    detail: `初期値 ${Number(d.baseVal).toFixed(2)} → ${Number(d.cur).toFixed(2)}。総合評価の向上に寄与。`,
  }));

  insights.push({
    title: '役割別勝率（最上位戦略）',
    detail: `ナポレオン時 ${(Number(strategies[0].nap_win_rate || 0) * 100).toFixed(1)}% / 副官時 ${(Number(strategies[0].deputy_win_rate || 0) * 100).toFixed(1)}% / 連合軍時 ${(Number(strategies[0].alliance_win_rate || 0) * 100).toFixed(1)}%`,
  });

  if (strategies[0].avg_value_loss != null) {
    insights.push({
      title: 'プレイ精度（対オラクルB）',
      detail: `最適手一致スコア: ${((1 - Number(strategies[0].avg_value_loss || 0)) * 100).toFixed(1)}%`,
    });
  }
  if (strategies[0].avg_bid_gap != null) {
    insights.push({
      title: '美しい立ち精度（bid乖離 / 段階数）',
      detail: `最適宣言との平均乖離: ${Number(strategies[0].avg_bid_gap || 0).toFixed(2)}枚 / 平均段階数: ${Number(strategies[0].avg_stage_count || 0).toFixed(1)}回`,
    });
  }
  if (strategies[0].deputy_signal_success_rate != null) {
    insights.push({
      title: '副官シグナル連携率',
      detail: `シグナル受信後のナポレオン成功率: ${(Number(strategies[0].deputy_signal_success_rate || 0) * 100).toFixed(1)}%`,
    });
  }
  const delta = Number(strategies[0].avg_rating_delta || 0);
  insights.push({
    title: '固定評価関数スコア（バイアス除去済み）',
    detail: `1マッチあたり ${delta > 0 ? '+' : ''}${delta.toFixed(2)} pt（${strategies[0].matches}マッチ評価）`,
  });

  return insights;
}
