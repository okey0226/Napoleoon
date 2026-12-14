// engine.ts — Pure deterministic Napoleon game state machine & rule checks

import {
  SUITS,
  RANKS,
  SV,
  FACE,
  PLAYOFF_MAX_ITERATIONS,
  shuffledDeck,
  sortHand,
  sortFaceCards,
  legalCardsFor,
  cardPowerCanonical,
} from './constants.ts';
import type { BidSuit, Card, Contract, Rank, Suit, TrickEntry } from './constants.ts';
import type { SuitTrickCounts } from '../types/app.ts';
import { summarizeRoundTricks } from './stats.ts';
import type { RoundTrickEntry, RoundTrickLog } from './stats.ts';
import { AUCTION_IDLE_SECONDS } from './timers.ts';
import { AUCTION_BID_COOLDOWN_MS, classifyAuctionBid, isAuctionBidLocked } from './online-room-utils.ts';
import {
  ALL_52_CARD_IDS,
  computeExternalMatchRating,
  computeHighBidBonusDeltas,
  detectRoundBlunders,
  type BlunderEvent,
  type MatchRatingChange,
  type PlayAuditStep,
  type RoundRatingRecord,
} from './external-rating.ts';

export type RoundPhase =
  | 'prep'
  | 'green-prompt'
  | 'all-last-confirm'
  | 'appeal-offer'
  | 'appeal-response'
  | 'auction'
  | 'discard'
  | 'call'
  | 'play'
  | 'trick-end'
  | 'round-result'
  | 'result';

export interface PlayerSeatState {
  seat: number;
  name: string;
  bot: boolean;
  hand: Card[];
  points: number;
  takenFaceCards: Card[];
}

export interface AuctionState {
  active: boolean[];
  approved: boolean[];
  minBid: number;
  high: { num: number; suit: BidSuit | ''; player: number; solo: boolean };
  requiredBidSeat: number | null;
  turnSeat: number;
  version: number;
  needsHumanConfirm: boolean;
  bidLockUntil?: number;
  lastBidSeat?: number;
}

export interface MatchState {
  round: number;
  dealSeq: number;
  mult: number;
  greenRedraws: number;
  greenSeat: number;
  playoff: boolean;
  playoffCount: number;
  phase: RoundPhase;
  players: PlayerSeatState[];
  matchScores: number[];
  kitty: Card[];
  openKitty: Card[];
  discardedKitty: Card[];
  allianceKittyPoints: number;
  auction: AuctionState | null;
  allLastConfirm: AllLastConfirmState | null;
  appeal: { bottomSeat: number; fourthSeat: number; info: string } | null;
  contract: Contract | null;
  trick: TrickEntry[];
  trickNo: number;
  activeSeat: number;
  lastTrickWinner: number | null;
  playedCards: Array<Card & { seat: number }>;
  voids: Array<Record<string, boolean>>;
  bidHistory: Array<{ round: number; seat: number; num: number; suit: string; action: string; intent?: string; solo?: boolean; signal?: boolean }>;
  roundTricks: RoundTrickEntry[];
  roundPlayAudit?: PlayAuditStep[];
  matchRatingRounds?: RoundRatingRecord[];
  matchSeed?: string | null;
  startingHands?: Card[][];
  earlyFinish: boolean;
  notice: string;
  lastResult: RoundResultSummary | null;
}

export interface RoundHandCard extends Card {
  played: boolean;
}

export interface RoundHandSnapshot {
  seat: number;
  role: string;
  cards: RoundHandCard[];
}

export interface RoundResultSummary {
  round: number;
  made: boolean;
  points: number;
  bid: number;
  suit: BidSuit;
  solo: boolean;
  nap: number;
  deputy: number;
  unit: number;
  mult?: number;
  allianceKittyPoints: number;
  scoreChanges: number[];
  matchScores: number[];
  playerPoints: number[];
  tricksWonBySeat: number[];
  tricksByWinSuitBySeat: SuitTrickCounts[];
  tricksByLeadSuitBySeat: SuitTrickCounts[];
  totalTricks: number;
  replayAllLast: boolean;
  allTakeLoss: boolean;
  playoff: boolean;
  playoffCount: number;
  isMatchOver: boolean;
  declarationDeltas: number[];
  blunderDeltas: number[];
  blunders: BlunderEvent[];
  ratingChanges: MatchRatingChange[];
  placements?: number[];
  roundHands?: RoundHandSnapshot[];
  roundTrickLogs?: RoundTrickLog[];
}

export interface TeamMinBidResult {
  minBid: number;
  rawMin: number;
  canOvertake: boolean;
  achievable: boolean;
  isPlayoff?: boolean;
  incentiveBroken: boolean;
  soloRequired: boolean;
  case: 'A' | 'B' | 'C' | 'D';
}

export function calcAllLastThreshold(gap: number, swingPerUnit: number): { rawMin: number; isPlayoff: boolean } {
  const g = Math.max(0, gap);
  if (g === 0) return { rawMin: 13, isPlayoff: false };
  const d = Math.max(1, swingPerUnit);
  const unitNeeded = Math.ceil(g / d);
  return { rawMin: 12 + unitNeeded, isPlayoff: g % d === 0 };
}

export function finalAuctionRule(scores: number[], mult = 1) {
  const ranked = scores.map((score, seat) => ({ score, seat })).sort((a, b) => a.score - b.score || a.seat - b.seat);
  const cutoff = ranked[1]?.score ?? 0;
  const gap = Math.max(0, (ranked[1]?.score ?? 0) - (ranked[0]?.score ?? 0));
  const m = Math.max(1, mult);
  const norm = calcAllLastThreshold(gap, 6 * m);
  const solo = calcAllLastThreshold(gap, 10 * m);
  const effectiveRaw = norm.rawMin <= 20 ? norm.rawMin : solo.rawMin;
  const effectivePlayoff = norm.rawMin <= 20 ? norm.isPlayoff : solo.isPlayoff;
  return {
    eligible: ranked.filter(x => x.score <= cutoff).map(x => x.seat),
    bottomSeat: ranked[0]?.seat ?? 0,
    fourthSeat: ranked[1]?.seat ?? 1,
    thirdSeat: ranked[2]?.seat ?? 2,
    thirdScore: ranked[2]?.score ?? 0,
    minBid: Math.min(20, effectiveRaw),
    rawMin: norm.rawMin,
    isPlayoff: effectivePlayoff,
    canOvertake: norm.rawMin <= 20 || solo.rawMin <= 20,
    soloOnly: norm.rawMin > 20 && solo.rawMin <= 20,
  };
}

export function computeTeamMinBid(scores: number[], mult: number, napSeat: number, deputySeat: number): TeamMinBidResult | null {
  const ranked = scores.map((s, i) => ({ s, i })).sort((a, b) => a.s - b.s || a.i - b.i);
  const S5 = ranked[0].s;
  const S4 = ranked[1].s;
  const S3 = ranked[2].s;
  const bottomSeat = ranked[0].i;
  const fourthSeat = ranked[1].i;
  const m = Math.max(1, mult);

  if (napSeat === bottomSeat && deputySeat === fourthSeat) {
    const a = calcAllLastThreshold(S3 - S5, 6 * m);
    const b = calcAllLastThreshold(S3 - S4, 4 * m);
    const raw = Math.max(a.rawMin, b.rawMin);
    const achievable = raw <= 20;
    const u = raw - 12;
    const isPlayoff = achievable && Math.min(S5 + 4 * m * u, S4 + 2 * m * u) === (S3 - 2 * m * u);
    return {
      minBid: Math.min(20, raw),
      rawMin: raw,
      canOvertake: achievable,
      achievable,
      isPlayoff,
      incentiveBroken: !achievable,
      soloRequired: !achievable,
      case: 'A',
    };
  }
  if (napSeat === fourthSeat && deputySeat === bottomSeat) {
    const a = calcAllLastThreshold(S3 - S4, 6 * m);
    const b = calcAllLastThreshold(S3 - S5, 4 * m);
    const raw = Math.max(a.rawMin, b.rawMin);
    const achievable = raw <= 20;
    const u = raw - 12;
    const isPlayoff = achievable && Math.min(S4 + 4 * m * u, S5 + 2 * m * u) === (S3 - 2 * m * u);
    return {
      minBid: Math.min(20, raw),
      rawMin: raw,
      canOvertake: achievable,
      achievable,
      isPlayoff,
      incentiveBroken: !achievable,
      soloRequired: false,
      case: 'B',
    };
  }
  if (napSeat === bottomSeat && deputySeat !== fourthSeat) {
    const c = calcAllLastThreshold(S4 - S5, 6 * m);
    const achievable = c.rawMin <= 20;
    return {
      minBid: Math.min(20, c.rawMin),
      rawMin: c.rawMin,
      canOvertake: achievable,
      achievable,
      isPlayoff: achievable && c.isPlayoff,
      incentiveBroken: false,
      soloRequired: !achievable,
      case: 'C',
    };
  }
  if (napSeat === fourthSeat && deputySeat !== bottomSeat) {
    return {
      minBid: 13,
      rawMin: 13,
      canOvertake: true,
      achievable: true,
      isPlayoff: false,
      incentiveBroken: false,
      soloRequired: false,
      case: 'D',
    };
  }
  return null;
}

export interface AllLastCaseSummary {
  minBid: number;
  rawMin: number;
  achievable: boolean;
  isPlayoff?: boolean;
  soloRequired?: boolean;
}

export interface AllLastSummary {
  mult: number;
  eligible: number[];
  bottomSeat: number;
  fourthSeat: number;
  thirdSeat: number;
  bottomScore: number;
  fourthScore: number;
  thirdScore: number;
  bottomRank: number;
  fourthRank: number;
  thirdRank: number;
  isBottomTied: boolean;
  normal: AllLastCaseSummary;
  teamed: AllLastCaseSummary;
  reverse: AllLastCaseSummary;
  soloMin?: AllLastCaseSummary;
  canAppeal: boolean;
  appealDisabledReason: string;
}

export interface AllLastConfirmState {
  confirmed: boolean[];
  summary: AllLastSummary;
}

export function computeAllLastSummary(scores: number[], mult = 1): AllLastSummary {
  const ranked = scores.map((score, seat) => ({ score, seat })).sort((a, b) => a.score - b.score || a.seat - b.seat);
  const bottomSeat = ranked[0]?.seat ?? 0;
  const fourthSeat = ranked[1]?.seat ?? 1;
  const thirdSeat = ranked[2]?.seat ?? 2;
  const bottomScore = ranked[0]?.score ?? 0;
  const fourthScore = ranked[1]?.score ?? 0;
  const thirdScore = ranked[2]?.score ?? 0;
  const rankForScore = (s: number) => 1 + scores.filter(x => x > s).length;
  const bottomRank = rankForScore(bottomScore);
  const fourthRank = rankForScore(fourthScore);
  const thirdRank = rankForScore(thirdScore);
  const isBottomTied = bottomScore === fourthScore;
  const m = Math.max(1, mult);

  const rule = finalAuctionRule(scores, m);
  const caseC = computeTeamMinBid(scores, m, bottomSeat, thirdSeat);
  const caseA = computeTeamMinBid(scores, m, bottomSeat, fourthSeat);
  const caseB = computeTeamMinBid(scores, m, fourthSeat, bottomSeat);

  const normal: AllLastCaseSummary = caseC
    ? { minBid: caseC.minBid, rawMin: caseC.rawMin, achievable: caseC.achievable, isPlayoff: Boolean(caseC.isPlayoff) }
    : { minBid: rule.minBid, rawMin: rule.rawMin, achievable: rule.canOvertake, isPlayoff: rule.isPlayoff };
  const teamed: AllLastCaseSummary = caseA
    ? { minBid: caseA.minBid, rawMin: caseA.rawMin, achievable: caseA.achievable, isPlayoff: Boolean(caseA.isPlayoff), soloRequired: caseA.soloRequired }
    : { minBid: 20, rawMin: 21, achievable: false, isPlayoff: false, soloRequired: true };
  const reverse: AllLastCaseSummary = caseB
    ? { minBid: caseB.minBid, rawMin: caseB.rawMin, achievable: caseB.achievable, isPlayoff: Boolean(caseB.isPlayoff) }
    : { minBid: 20, rawMin: 21, achievable: false, isPlayoff: false };
  const soloThreshold = calcAllLastThreshold(fourthScore - bottomScore, 10 * m);
  const soloMin: AllLastCaseSummary = {
    minBid: Math.min(20, soloThreshold.rawMin),
    rawMin: soloThreshold.rawMin,
    achievable: soloThreshold.rawMin <= 20,
    isPlayoff: soloThreshold.rawMin <= 20 && soloThreshold.isPlayoff,
  };

  const sameNormalAndTeamed =
    normal.achievable &&
    teamed.achievable &&
    normal.minBid === teamed.minBid &&
    Boolean(normal.isPlayoff) === Boolean(teamed.isPlayoff);
  const canAppeal = !isBottomTied && !sameNormalAndTeamed;
  const appealDisabledReason = isBottomTied
    ? `最下位が同点（${bottomRank}位タイ）のためアピール不可`
    : sameNormalAndTeamed
      ? `通常と組んだらの最低宣言枚数が同じ（${normal.minBid}枚${normal.isPlayoff ? '・PO' : ''}）のためアピール不可`
      : '';

  return {
    mult: m,
    eligible: rule.eligible,
    bottomSeat,
    fourthSeat,
    thirdSeat,
    bottomScore,
    fourthScore,
    thirdScore,
    bottomRank,
    fourthRank,
    thirdRank,
    isBottomTied,
    normal,
    teamed,
    reverse,
    soloMin,
    canAppeal,
    appealDisabledReason,
  };
}

export function isSoloForced(state: MatchState): boolean {
  if (state.round < 10 || !state.contract) return false;
  const summary = computeAllLastSummary(state.matchScores, state.mult);
  if (state.contract.nap !== summary.bottomSeat) return false;
  return !summary.normal.achievable && !summary.teamed.achievable;
}

export function createMatchState(playerNames: string[], botFlags: boolean[]): MatchState {
  const state: MatchState = {
    round: 1,
    dealSeq: 0,
    mult: 1,
    greenRedraws: 0,
    greenSeat: -1,
    playoff: false,
    playoffCount: 0,
    phase: 'prep',
    players: Array.from({ length: 5 }, (_, i) => ({
      seat: i,
      name: playerNames[i] || (i === 0 ? 'あなた' : `COM ${i}`),
      bot: botFlags[i] ?? i !== 0,
      hand: [],
      points: 0,
      takenFaceCards: [],
    })),
    matchScores: [0, 0, 0, 0, 0],
    kitty: [],
    openKitty: [],
    discardedKitty: [],
    allianceKittyPoints: 0,
    auction: null,
    allLastConfirm: null,
    appeal: null,
    contract: null,
    trick: [],
    trickNo: 0,
    activeSeat: 0,
    lastTrickWinner: null,
    playedCards: [],
    voids: [{}, {}, {}, {}, {}],
    bidHistory: [],
    roundTricks: [],
    roundPlayAudit: [],
    matchRatingRounds: [],
    matchSeed: null,
    earlyFinish: false,
    notice: '対局準備中...',
    lastResult: null,
  };
  return dealRound(state);
}

export function dealRound(state: MatchState, customDeck?: Card[]): MatchState {
  const dealSeqNext = (state.dealSeq ?? 0) + 1;
  const deck = customDeck
    ? [...customDeck]
    : shuffledDeck(state.matchSeed ? `${state.matchSeed}:r${state.round}:d${dealSeqNext}` : undefined);
  const players = state.players.map(p => ({
    ...p,
    hand: sortHand(deck.splice(0, 10)),
    points: 0,
    takenFaceCards: [],
  }));
  const kitty = deck.splice(0, 2);
  const greenSeat = players.findIndex(p => !p.hand.some(c => FACE.includes(c.rank)));

  const base: MatchState = {
    ...state,
    dealSeq: dealSeqNext,
    players,
    kitty,
    openKitty: kitty.slice(),
    discardedKitty: [],
    allianceKittyPoints: 0,
    auction: null,
    allLastConfirm: null,
    appeal: null,
    roundTricks: [],
    roundPlayAudit: [],
    contract: null,
    trick: [],
    trickNo: 0,
    activeSeat: 0,
    lastTrickWinner: null,
    playedCards: [],
    voids: [{}, {}, {}, {}, {}],
    startingHands: players.map(p => sortHand(p.hand)),
    earlyFinish: false,
    lastResult: null,
    greenSeat,
  };

  if (greenSeat >= 0 && state.greenRedraws < 5) {
    if (!players[greenSeat].bot) {
      return {
        ...base,
        phase: 'green-prompt',
        activeSeat: greenSeat,
        notice: `${players[greenSeat].name}の手札に絵札（10・J・Q・K・A）がありません。配り直しますか？`,
      };
    }
    // COM triggers automatic monotonic redraw
    return applyGreenRedraw({
      ...base,
      greenRedraws: state.greenRedraws + 1,
      mult: state.mult + 1,
      notice: `${players[greenSeat].name}に絵札がないため、倍率${state.mult + 1}倍で配り直します。`,
    });
  }

  return enterPrepOrAuction(base);
}

export function applyGreenRedraw(state: MatchState, acceptRedraw = true, customDeck?: Card[]): MatchState {
  if (!acceptRedraw) {
    return enterPrepOrAuction({
      ...state,
      greenSeat: -1,
      notice: '配り直しをスキップして続行します。',
    });
  }
  const nextState: MatchState = {
    ...state,
    greenRedraws: state.greenRedraws,
    mult: state.mult,
  };
  // Note: when called directly from green-prompt UI, increment once
  if (state.phase === 'green-prompt') {
    nextState.greenRedraws = state.greenRedraws + 1;
    nextState.mult = state.mult + 1;
  }
  return dealRound(nextState, customDeck);
}

function transitionAfterAllLastConfirm(state: MatchState, summary: AllLastSummary): MatchState {
  if (summary.canAppeal) {
    return {
      ...state,
      phase: 'appeal-offer',
      activeSeat: summary.bottomSeat,
      allLastConfirm: null,
      appeal: { bottomSeat: summary.bottomSeat, fourthSeat: summary.fourthSeat, info: '' },
      notice: 'オールラスト：5位は4位にJ・マイティの所持を尋ねられます。',
    };
  }
  return {
    ...state,
    phase: 'auction',
    activeSeat: -1,
    allLastConfirm: null,
    appeal: {
      bottomSeat: summary.bottomSeat,
      fourthSeat: summary.fourthSeat,
      info: summary.appealDisabledReason,
    },
    notice: `${summary.appealDisabledReason}。そのまま競りを開始します。`,
  };
}

export function enterPrepOrAuction(state: MatchState): MatchState {
  if (state.round >= 10) {
    const summary = computeAllLastSummary(state.matchScores, state.mult);
    const active = Array.from({ length: 5 }, (_, i) => summary.eligible.includes(i));
    const prepared: MatchState = {
      ...state,
      auction: {
        active,
        approved: [false, false, false, false, false],
        minBid: summary.normal.achievable ? summary.normal.minBid : (summary.soloMin?.achievable ? summary.soloMin.minBid : 20),
        high: { num: 12, suit: '', player: -1, solo: false },
        requiredBidSeat: null,
        turnSeat: -1,
        version: 0,
        needsHumanConfirm: false,
      },
      appeal: {
        bottomSeat: summary.bottomSeat,
        fourthSeat: summary.fourthSeat,
        info: summary.canAppeal ? '' : summary.appealDisabledReason,
      },
      allLastConfirm: null,
    };
    const confirmed = state.players.map(p => p.bot);
    if (confirmed.every(Boolean)) {
      return transitionAfterAllLastConfirm(prepared, summary);
    }
    const agPrefix = state.mult > 1 ? `オールグリーン${state.mult}倍：` : '';
    const stageLabel = state.playoff
      ? `プレーオフ（延長第${Math.max(1, state.playoffCount || 1)}戦）`
      : 'オーラス（第10局）';
    return {
      ...prepared,
      phase: 'all-last-confirm',
      activeSeat: -1,
      allLastConfirm: { confirmed, summary },
      notice: `${agPrefix}${stageLabel}：最低宣言枚数を確認してください。全員の確認で進行します。`,
    };
  }

  const agPrefix = state.mult > 1 ? `オールグリーン（絵札なし）により${state.mult}倍！ ` : '';
  return {
    ...state,
    phase: 'auction',
    activeSeat: -1,
    allLastConfirm: null,
    auction: {
      active: [true, true, true, true, true],
      approved: [false, false, false, false, false],
      minBid: 13,
      high: { num: 12, suit: '', player: -1, solo: false },
      requiredBidSeat: null,
      turnSeat: -1,
      version: 0,
      needsHumanConfirm: false,
    },
    notice: `${agPrefix}一斉競り開始：いつでも宣言・承認できます。`,
  };
}

export function confirmAllLast(state: MatchState, seat: number): MatchState {
  if (state.phase !== 'all-last-confirm' || !state.allLastConfirm || seat < 0 || seat >= 5) {
    return state;
  }
  const nextConfirmed = state.allLastConfirm.confirmed.slice();
  nextConfirmed[seat] = true;
  if (nextConfirmed.every(Boolean)) {
    return transitionAfterAllLastConfirm(state, state.allLastConfirm.summary);
  }
  return {
    ...state,
    allLastConfirm: {
      ...state.allLastConfirm,
      confirmed: nextConfirmed,
    },
  };
}

export function answerAppeal(
  state: MatchState,
  seat: number,
  action: 'ask' | 'skip' | 'declare' | 'stand',
): MatchState {
  if (state.phase === 'appeal-offer' && state.appeal && seat === state.appeal.bottomSeat && state.auction) {
    if (action === 'skip') {
      return {
        ...state,
        phase: 'auction',
        activeSeat: -1,
        appeal: { ...state.appeal, info: '5位はアピールせず競りへ' },
        auction: { ...state.auction, turnSeat: -1 },
        notice: '5位はアピールせず競りに進みました。',
      };
    }
    if (action === 'ask') {
      const summary = computeAllLastSummary(state.matchScores, state.mult);
      if (!summary.canAppeal) {
        return {
          ...state,
          phase: 'auction',
          activeSeat: -1,
          appeal: { ...state.appeal, info: summary.appealDisabledReason },
          auction: { ...state.auction, turnSeat: -1 },
          notice: `${summary.appealDisabledReason}。そのまま競りを開始します。`,
        };
      }
      return {
        ...state,
        phase: 'appeal-response',
        activeSeat: state.appeal.fourthSeat,
        notice: '5位がアピールしました。4位はJ・マイティを申告するか、申告せず立てます。',
      };
    }
  }

  if (state.phase === 'appeal-response' && state.appeal && seat === state.appeal.fourthSeat && state.auction) {
    if (action === 'declare') {
      const held = ['♣J', '♦J', '♥J', '♠J', '♠A'].filter(id => state.players[seat].hand.some(c => c.id === id));
      const detail = `${state.players[seat].name}の申告：${held.length ? held.join(' ') : 'なし'}`;
      return {
        ...state,
        phase: 'auction',
        activeSeat: -1,
        appeal: { ...state.appeal, info: detail },
        auction: { ...state.auction, turnSeat: -1 },
        notice: detail,
      };
    }
    if (action === 'stand') {
      const detail = `${state.players[seat].name}は申告せず立つことを選択。`;
      return {
        ...state,
        phase: 'auction',
        activeSeat: seat,
        appeal: { ...state.appeal, info: detail },
        auction: { ...state.auction, requiredBidSeat: seat, turnSeat: seat },
        notice: detail,
      };
    }
  }
  return state;
}

export function isValidAuctionBid(auction: AuctionState, num: number, suit: BidSuit): boolean {
  if (!Number.isInteger(num) || num < auction.minBid || num > 20) return false;
  if (!SUITS.includes(suit as Suit) && suit !== 'NT') return false;
  if (auction.high.num < 13) return true;
  return num > auction.high.num || (num === auction.high.num && SV[suit] > SV[auction.high.suit]);
}

export function applyAuctionAction(
  state: MatchState,
  seat: number,
  action:
    | { type: 'bid'; num: number; suit: BidSuit; solo?: boolean; intent?: string }
    | { type: 'approve' }
    | { type: 'resume-auction' }
    | { type: 'confirm-auction' }
    | { type: 'reopen-auction' },
  now?: number,
): MatchState {
  if (state.phase !== 'auction' || !state.auction) return state;
  const a = state.auction;
  if (!a.active[seat]) return state;

  // Legacy confirm-auction maps to approve for the current highest bidder
  if (action.type === 'confirm-auction') {
    if (a.high.player !== seat) return state;
    return applyAuctionAction(state, seat, { type: 'approve' }, now);
  }

  // Legacy reopen-auction maps to resume-auction (検討中)
  if (action.type === 'reopen-auction') {
    if (a.high.player !== seat) return state;
    const nextApproved = [...a.approved];
    nextApproved[seat] = false;
    return {
      ...state,
      auction: { ...a, approved: nextApproved, needsHumanConfirm: false, version: a.version + 1, turnSeat: -1 },
      activeSeat: -1,
      notice: `${state.players[seat].name}が競りを続けます。`,
    };
  }

  if (action.type === 'resume-auction') {
    if (!a.approved[seat]) return state;
    const nextApproved = [...a.approved];
    nextApproved[seat] = false;
    return {
      ...state,
      auction: { ...a, approved: nextApproved, needsHumanConfirm: false, turnSeat: -1 },
      activeSeat: -1,
      notice: `${state.players[seat].name}が検討中に戻しました。`,
    };
  }

  const activeSeats = [0, 1, 2, 3, 4].filter(s => a.active[s]);

  if (action.type === 'bid') {
    if (a.requiredBidSeat !== null && a.requiredBidSeat !== seat) return state;
    if (a.approved[seat]) return state;
    if (typeof now === 'number' && isAuctionBidLocked(a, seat, now)) return state;
    const myRoundBids = state.bidHistory.filter(b => b.round === state.round && b.seat === seat && b.num >= 13);
    const lastMyBid = myRoundBids.length > 0 ? myRoundBids[myRoundBids.length - 1] : null;
    const bidKind = classifyAuctionBid(a, seat, action.num, action.suit, lastMyBid);
    if (bidKind === 'invalid') return state;

    const isRoleAppealStep = action.intent === 'ROLE_APPEAL';

    if (bidKind === 'signal') {
      // Sub-bid appeal at 13: effective standing declaration (a.high) remains unchanged
      const nextApproved = [...a.approved];
      nextApproved[seat] = !!state.players[seat].bot && !isRoleAppealStep;
      const nextBidHistory = [
        ...state.bidHistory,
        {
          round: state.round,
          seat,
          num: action.num,
          suit: action.suit,
          action: isRoleAppealStep ? 'ROLE_APPEAL' : 'signal',
          ...(action.intent ? { intent: action.intent } : {}),
          solo: false,
          signal: true,
        },
      ].slice(-50);
      const updatedAuction: AuctionState = {
        ...a,
        approved: nextApproved,
        version: a.version + 1,
        needsHumanConfirm: false,
        turnSeat: -1,
        ...(typeof now === 'number'
          ? { bidLockUntil: now + AUCTION_BID_COOLDOWN_MS, lastBidSeat: seat }
          : {}),
      };
      const highOwnerName = a.high.player >= 0 ? state.players[a.high.player]?.name : '';
      return {
        ...state,
        auction: updatedAuction,
        activeSeat: -1,
        bidHistory: nextBidHistory,
        notice: isRoleAppealStep
          ? `${state.players[seat].name}が ${action.num}${action.suit} で役札アピール（現在の立ちは ${highOwnerName} ${a.high.num}${a.high.suit}）`
          : `${state.players[seat].name}が ${action.num}${action.suit} をアピール宣言（現在の立ちは ${highOwnerName} ${a.high.num}${a.high.suit}）`,
      };
    }

    const prevHighPlayer = a.high.player;
    const newHigh = { num: action.num, suit: action.suit, player: seat, solo: false };
    // Preserve non-bidders' approvals; if a previous highest bidder was displaced, return them to 検討中
    const nextApproved = [...a.approved];
    if (prevHighPlayer >= 0 && prevHighPlayer !== seat) {
      nextApproved[prevHighPlayer] = false;
    }
    // Completed bot bids auto-approve; ROLE_APPEAL stays unapproved until the bot emits its final step
    nextApproved[seat] = !!state.players[seat].bot && !isRoleAppealStep;

    const nextBidHistory = [
      ...state.bidHistory,
      {
        round: state.round,
        seat,
        num: action.num,
        suit: action.suit,
        action: action.intent || 'bid',
        ...(action.intent ? { intent: action.intent } : {}),
        solo: false,
      },
    ].slice(-50);

    const updatedAuction: AuctionState = {
      ...a,
      high: newHigh,
      approved: nextApproved,
      requiredBidSeat: a.requiredBidSeat === seat ? null : a.requiredBidSeat,
      version: a.version + 1,
      needsHumanConfirm: false,
      turnSeat: -1,
      ...(typeof now === 'number'
        ? { bidLockUntil: now + AUCTION_BID_COOLDOWN_MS, lastBidSeat: seat }
        : {}),
    };

    if (action.num === 20 && action.suit === 'NT') {
      return finalizeAuction({ ...state, auction: updatedAuction, bidHistory: nextBidHistory });
    }

    if (activeSeats.every(s => nextApproved[s])) {
      return finalizeAuction({ ...state, auction: updatedAuction, bidHistory: nextBidHistory });
    }

    const othersAllApproved = activeSeats.every(s => s === seat || nextApproved[s]);
    return {
      ...state,
      auction: updatedAuction,
      activeSeat: -1,
      bidHistory: nextBidHistory,
      notice: othersAllApproved
        ? `${state.players[seat].name}が ${action.num}${action.suit} を宣言（他全員承認済み・承認で確定）`
        : `${state.players[seat].name}が ${action.num}${action.suit} を宣言`,
    };
  }

  // Approve (simultaneous — works identically for both non-bidders and the highest bidder)
  if (a.requiredBidSeat === seat && a.high.num < 13) return state;
  if (a.approved[seat]) return state;

  const nextApproved = [...a.approved];
  nextApproved[seat] = true;
  const nextBidHistory = [
    ...state.bidHistory,
    { round: state.round, seat, num: 0, suit: 'PASS', action: 'approve' },
  ].slice(-50);

  const allApproved = activeSeats.every(s => nextApproved[s]);
  if (allApproved) {
    if (a.high.player < 0) {
      if (state.round >= 10) {
        const forcedSeat = a.requiredBidSeat ?? finalAuctionRule(state.matchScores, state.mult).bottomSeat;
        const forcedSuit = SUITS[0];
        const forcedAuction: AuctionState = {
          ...a,
          approved: nextApproved,
          high: { num: a.minBid, suit: forcedSuit, player: forcedSeat, solo: false },
          needsHumanConfirm: false,
        };
        return finalizeAuction({ ...state, auction: forcedAuction, bidHistory: nextBidHistory });
      }
      return dealRound({
        ...state,
        bidHistory: nextBidHistory,
        notice: '全員見送りのため配り直します。',
      });
    }

    return finalizeAuction({
      ...state,
      auction: { ...a, approved: nextApproved, needsHumanConfirm: false, turnSeat: -1 },
      bidHistory: nextBidHistory,
    });
  }

  const waitingForBidder =
    a.high.player >= 0 &&
    !nextApproved[a.high.player] &&
    activeSeats.every(s => s === a.high.player || nextApproved[s]);

  return {
    ...state,
    auction: { ...a, approved: nextApproved, needsHumanConfirm: false, turnSeat: -1 },
    activeSeat: -1,
    bidHistory: nextBidHistory,
    notice: waitingForBidder
      ? `${state.players[seat].name}が承認（${state.players[a.high.player].name}の承認で確定）`
      : `${state.players[seat].name}が承認`,
  };
}

/**
 * 制限時間内に誰も宣言しなかった場合の流局（配り直し）処理。
 * 既に誰かが13以上を宣言している場合や競りフェーズ以外では何もしない。
 */
export function applyAuctionIdleTimeout(state: MatchState, customDeck?: Card[]): MatchState {
  if (state.phase !== 'auction' || !state.auction) return state;
  const a = state.auction;
  if (a.high.num >= 13 || a.high.player >= 0) return state;

  if (state.round >= 10) {
    const forcedSeat = a.requiredBidSeat ?? finalAuctionRule(state.matchScores, state.mult).bottomSeat;
    const forcedSuit = SUITS[0];
    const forcedAuction: AuctionState = {
      ...a,
      high: { num: a.minBid, suit: forcedSuit, player: forcedSeat, solo: false },
      needsHumanConfirm: false,
    };
    return finalizeAuction({
      ...state,
      auction: forcedAuction,
      notice: `${AUCTION_IDLE_SECONDS}秒間宣言なし：オールラストのため最下位が強制立ちします。`,
    });
  }

  return dealRound(
    {
      ...state,
      notice: `${AUCTION_IDLE_SECONDS}秒間誰も立たなかったため流局（配り直し）します。`,
    },
    customDeck,
  );
}

export function finalizeAuction(state: MatchState): MatchState {
  if (!state.auction || state.auction.high.player < 0) return state;
  const high = state.auction.high;
  const nap = high.player;
  const players = state.players.map((p, i) =>
    i === nap ? { ...p, hand: sortHand([...p.hand, ...state.kitty]) } : p,
  );
  return {
    ...state,
    players,
    kitty: [],
    phase: 'discard',
    activeSeat: nap,
    contract: {
      nap,
      suit: high.suit as BidSuit,
      num: high.num,
      call: null,
      solo: false,
      deputy: -1,
      revealedCall: false,
    },
    notice: `${state.players[nap].name}が ${high.num}${high.suit} でナポレオンに決定。浮き札2枚を加えて2枚捨ててください。`,
  };
}

export function applyDiscard(state: MatchState, seat: number, cardIds: string[]): MatchState {
  if (state.phase !== 'discard' || !state.contract || state.contract.nap !== seat) return state;
  if (cardIds.length !== 2 || new Set(cardIds).size !== 2) return state;
  const hand = state.players[seat].hand;
  if (cardIds.some(id => !hand.some(c => c.id === id))) return state;

  const discarded = hand.filter(c => cardIds.includes(c.id));
  const remaining = hand.filter(c => !cardIds.includes(c.id));
  const kittyPoints = discarded.filter(c => FACE.includes(c.rank)).length;
  const players = state.players.map((p, i) => (i === seat ? { ...p, hand: sortHand(remaining) } : p));

  return {
    ...state,
    players,
    startingHands: players.map(p => sortHand(p.hand)),
    discardedKitty: discarded,
    allianceKittyPoints: state.allianceKittyPoints + kittyPoints,
    phase: 'call',
    activeSeat: seat,
    notice: `${state.players[seat].name}が捨て札を確定しました。副官を指名してください。`,
  };
}

export function returnToDiscard(state: MatchState, seat: number): MatchState {
  if (state.phase !== 'call' || !state.contract || state.contract.nap !== seat) return state;
  const restoredHand = sortHand([...state.players[seat].hand, ...state.discardedKitty]);
  const players = state.players.map((p, i) => (i === seat ? { ...p, hand: restoredHand } : p));
  return {
    ...state,
    players,
    discardedKitty: [],
    allianceKittyPoints: 0,
    phase: 'discard',
    activeSeat: seat,
    notice: `${state.players[seat].name}が捨て札選択に戻りました。2枚捨ててください。`,
  };
}

export function returnToAuction(state: MatchState, seat: number): MatchState {
  if ((state.phase !== 'discard' && state.phase !== 'call') || !state.contract || state.contract.nap !== seat || !state.auction) {
    return state;
  }
  const pool12 = state.phase === 'call'
    ? [...state.players[seat].hand, ...state.discardedKitty]
    : [...state.players[seat].hand];
  const hasOpenPair =
    state.openKitty.length === 2 &&
    state.openKitty.every(oc => pool12.some(c => c.id === oc.id));
  const restoredKitty = hasOpenPair ? state.openKitty.slice() : pool12.slice(-2);
  const kittyIds = new Set(restoredKitty.map(c => c.id));
  const restoredHand = sortHand(pool12.filter(c => !kittyIds.has(c.id)));
  const players = state.players.map((p, i) => (i === seat ? { ...p, hand: restoredHand } : p));
  const nextApproved = [...state.auction.approved];
  nextApproved[seat] = false;
  const a = state.auction;

  return {
    ...state,
    players,
    startingHands: players.map(p => sortHand(p.hand)),
    kitty: restoredKitty,
    discardedKitty: [],
    allianceKittyPoints: 0,
    contract: null,
    phase: 'auction',
    activeSeat: -1,
    auction: {
      ...a,
      approved: nextApproved,
      version: a.version + 1,
      needsHumanConfirm: false,
      turnSeat: -1,
    },
    notice: `${state.players[seat].name}が競りに戻りました（現在の立ち：${a.high.num}${a.high.suit}）。`,
  };
}

export function applyDeputyCall(state: MatchState, seat: number, card: Card): MatchState {
  if (state.phase !== 'call' || !state.contract || state.contract.nap !== seat) return state;
  if (state.discardedKitty.some(c => c.id === card.id)) return state;
  const isOwn = state.players[seat].hand.some(c => c.id === card.id);
  const forceSolo = isSoloForced(state);
  if (forceSolo && !isOwn) return state;

  const solo = isOwn;
  let deputy = seat;
  if (!solo) {
    const holder = state.players.findIndex((p, i) => i !== seat && p.hand.some(c => c.id === card.id));
    deputy = holder >= 0 ? holder : seat;
  }

  let updatedBid = state.contract.num;
  // Rule §16: In All-Last, if actual (nap, deputy) team needs higher minBid (only when it exceeds current contract.num without exceeding 20)
  if (state.round >= 10 && !solo && deputy !== seat) {
    const teamReq = computeTeamMinBid(state.matchScores, state.mult, seat, deputy);
    if (teamReq && teamReq.achievable && teamReq.minBid > updatedBid) {
      updatedBid = teamReq.minBid;
    }
  }

  return {
    ...state,
    contract: {
      ...state.contract,
      num: updatedBid,
      call: card,
      solo,
      deputy,
      revealedCall: false,
    },
    phase: 'play',
    trick: [],
    trickNo: 0,
    activeSeat: seat,
    notice: `指名札は ${card.id}。${state.players[seat].name}の先攻でプレイ開始です。`,
  };
}

export function applyPlayCard(state: MatchState, seat: number, cardId: string): MatchState {
  if (state.phase !== 'play' || state.activeSeat !== seat || !state.contract) return state;
  const hand = state.players[seat].hand;
  const legal = legalCardsFor(hand, state.trick, state.trickNo);
  const card = legal.find(c => c.id === cardId);
  if (!card) return state;

  const seenBefore = new Set<string>();
  for (const c of state.playedCards) seenBefore.add(c.id);
  for (const c of state.discardedKitty) seenBefore.add(c.id);
  for (const c of hand) seenBefore.add(c.id);
  const unseenCardIdsBefore = ALL_52_CARD_IDS.filter(id => !seenBefore.has(id));

  const napSeat = state.contract.nap;
  const depSeat = state.contract.solo ? -1 : state.contract.deputy;
  const napPointsBefore = (state.players[napSeat]?.points || 0) + (depSeat >= 0 ? (state.players[depSeat]?.points || 0) : 0);
  const alliancePointsBefore = state.players.reduce(
    (sum, p, i) => sum + (i !== napSeat && (state.contract!.solo || i !== depSeat) ? p.points : 0),
    0,
  ) + state.allianceKittyPoints;

  const auditStep: PlayAuditStep = {
    trickNo: state.trickNo,
    turnIndex: state.trick.length,
    seat,
    card,
    legal: legal.slice(),
    trickBefore: state.trick.map(t => ({ seat: t.seat, card: t.card })),
    revealedCallBefore: Boolean(state.contract.revealedCall),
    unseenCardIdsBefore,
    napPointsBefore,
    alliancePointsBefore,
  };
  const nextRoundPlayAudit = [...(state.roundPlayAudit || []), auditStep];

  const nextPlayers = state.players.map((p, i) =>
    i === seat ? { ...p, hand: p.hand.filter(c => c.id !== cardId) } : p,
  );
  const nextTrick = [...state.trick, { seat, card }];
  const nextPlayed = [...state.playedCards, { ...card, seat }];
  const nextVoids = state.voids.map((v, i) => {
    if (i !== seat || state.trick.length === 0) return v;
    const ledSuit = state.trick[0].card.suit;
    return card.suit !== ledSuit ? { ...v, [ledSuit]: true } : v;
  });

  const revealedCall = state.contract.revealedCall || (state.contract.call?.id === card.id);
  const nextContract: Contract = { ...state.contract, revealedCall };

  if (nextTrick.length < 5) {
    const nextSeat = (seat + 1) % 5; // Clockwise
    return {
      ...state,
      players: nextPlayers,
      trick: nextTrick,
      playedCards: nextPlayed,
      voids: nextVoids,
      contract: nextContract,
      roundPlayAudit: nextRoundPlayAudit,
      activeSeat: nextSeat,
      notice: revealedCall && !state.contract.revealedCall
        ? `${card.id} 公開！副官が判明しました。次は ${nextPlayers[nextSeat].name} の手番です。`
        : `${nextPlayers[nextSeat].name} の手番です。`,
    };
  }

  // Complete 5-card trick resolution
  const winner = nextTrick.reduce((best, cur) =>
    cardPowerCanonical(nextContract, state.trickNo, cur.card, nextTrick) >
    cardPowerCanonical(nextContract, state.trickNo, best.card, nextTrick)
      ? cur
      : best,
  nextTrick[0]);

  const faceWon = nextTrick.filter(e => FACE.includes(e.card.rank)).map(e => e.card);
  const resolvedPlayers = nextPlayers.map((p, i) =>
    i === winner.seat
      ? { ...p, points: p.points + faceWon.length, takenFaceCards: sortFaceCards([...p.takenFaceCards, ...faceWon]) }
      : p,
  );

  const nap = nextContract.nap;
  const deputy = nextContract.deputy;
  const napPts = resolvedPlayers[nap].points + (nextContract.solo ? 0 : (resolvedPlayers[deputy]?.points || 0));
  const allyPtsRaw = resolvedPlayers.reduce((sum, p, i) =>
    sum + (i !== nap && (nextContract.solo || i !== deputy) ? p.points : 0), 0);
  const allyPts = allyPtsRaw + state.allianceKittyPoints;

  const earlyFinish = allyPts > 20 - nextContract.num || (napPts >= nextContract.num && (nextContract.num === 20 || allyPts >= 1));

  const nextRoundTricks: RoundTrickEntry[] = [
    ...state.roundTricks,
    {
      trickNo: state.trickNo,
      winner: winner.seat,
      leadSuit: nextTrick[0].card.suit,
      winSuit: winner.card.suit,
      faceCount: faceWon.length,
      plays: nextTrick.map(e => ({ seat: e.seat, card: e.card })),
    },
  ];

  return {
    ...state,
    players: resolvedPlayers,
    trick: nextTrick,
    playedCards: nextPlayed,
    voids: nextVoids,
    contract: nextContract,
    roundTricks: nextRoundTricks,
    roundPlayAudit: nextRoundPlayAudit,
    lastTrickWinner: winner.seat,
    activeSeat: winner.seat,
    earlyFinish,
    phase: 'trick-end',
    notice: `${resolvedPlayers[winner.seat].name} がトリックを獲得（絵札 ${faceWon.length} 枚）。`,
  };
}

export function declareEarlyWin(state: MatchState, seat: number): MatchState {
  if (state.phase !== 'play' || state.activeSeat !== seat || state.trick.length !== 0 || !state.contract) return state;
  const remainingFace = state.players.flatMap(p => p.hand).filter(c => FACE.includes(c.rank));
  const nextPlayers = state.players.map((p, i) =>
    i === seat
      ? { ...p, hand: [], points: p.points + remainingFace.length, takenFaceCards: sortFaceCards([...p.takenFaceCards, ...remainingFace]) }
      : { ...p, hand: [] },
  );
  return finishRound({
    ...state,
    players: nextPlayers,
    trickNo: 10,
    earlyFinish: true,
    notice: `${state.players[seat].name} が上がり宣言しました！`,
  });
}

export function advanceAfterTrick(state: MatchState): MatchState {
  if (state.phase !== 'trick-end') return state;
  if (state.earlyFinish || state.trickNo >= 9) {
    return finishRound(state);
  }
  return {
    ...state,
    trick: [],
    trickNo: state.trickNo + 1,
    phase: 'play',
    notice: `第${state.trickNo + 2}トリック：${state.players[state.activeSeat].name} のリードです。`,
  };
}

export function finishRound(state: MatchState): MatchState {
  const c = state.contract!;
  const nap = c.nap;
  const deputy = c.solo ? nap : c.deputy;
  const points = c.solo ? state.players[nap].points : (state.players[nap].points + (state.players[deputy]?.points || 0));
  const allTakeLoss = c.num < 20 && points === 20;
  const made = points >= c.num && !allTakeLoss;
  const unit = Math.max(0, c.num - 12) * state.mult * (state.round >= 10 ? 2 : 1);
  const sign = made ? 1 : -1;

  const scoreChanges = [0, 0, 0, 0, 0];
  scoreChanges[nap] = sign * unit * (c.solo ? 4 : 2);
  if (c.solo) {
    for (let i = 0; i < 5; i++) if (i !== nap) scoreChanges[i] = -sign * unit;
  } else {
    scoreChanges[deputy] = sign * unit;
    for (let i = 0; i < 5; i++) if (i !== nap && i !== deputy) scoreChanges[i] = -sign * unit;
  }

  const nextMatchScores = state.matchScores.map((s, i) => s + scoreChanges[i]);
  const finalRule = state.round >= 10 ? finalAuctionRule(nextMatchScores, state.mult) : null;
  const lowestScoreAfter = finalRule ? nextMatchScores[finalRule.bottomSeat] : 0;
  const isBottomTiedAfter = !!(finalRule && lowestScoreAfter === nextMatchScores[finalRule.fourthSeat]);
  const replayAllLast = !!(state.round >= 10 && isBottomTiedAfter);

  let nextPlayoff = false;
  let nextPlayoffCount = state.playoffCount;
  let forceBreakTie = false;
  if (replayAllLast) {
    nextPlayoffCount += 1;
    if (nextPlayoffCount >= PLAYOFF_MAX_ITERATIONS) {
      forceBreakTie = true;
    } else {
      nextPlayoff = true;
    }
  }

  const isMatchOver = state.round >= 10 && !nextPlayoff;
  const roundDeclarationDeltas = computeHighBidBonusDeltas({
    nap,
    deputy,
    solo: c.solo,
    bid: c.num,
    made,
    allTakeLoss,
  });
  const blunderResult = detectRoundBlunders({
    round: state.round,
    contract: c,
    made,
    steps: state.roundPlayAudit || [],
    endingHands: state.players.map(p => p.hand),
    discardedKitty: state.discardedKitty,
  });
  const roundRatingRecord: RoundRatingRecord = {
    round: state.round,
    nap,
    deputy,
    solo: c.solo,
    bid: c.num,
    suit: c.suit,
    made,
    points,
    allTakeLoss,
    mult: state.mult,
    scoreChanges,
    allLastReplay: replayAllLast,
    declarationDeltas: roundDeclarationDeltas,
    blunderDeltas: blunderResult.deltas,
    blunders: blunderResult.events,
  };
  const nextMatchRatingRounds = [...(state.matchRatingRounds || []), roundRatingRecord];
  const ratingChanges = computeExternalMatchRating(nextMatchScores, [], {
    forceBreakTie,
    rounds: nextMatchRatingRounds,
  });

  const trickStats = summarizeRoundTricks(state.roundTricks);
  const playedIdSet = new Set(state.playedCards.map(card => card.id));
  const roundHands: RoundHandSnapshot[] = state.players.map((p, seat) => {
    const role = seat === nap ? 'ナポレオン' : !c.solo && seat === deputy ? '副官' : '連合軍';
    const baseHand: Card[] =
      Array.isArray(state.startingHands?.[seat]) && state.startingHands![seat].length > 0
        ? state.startingHands![seat]
        : sortHand([
            ...state.playedCards.filter(pc => pc.seat === seat).map(pc => ({ suit: pc.suit, rank: pc.rank, id: pc.id })),
            ...p.hand,
          ]);
    return {
      seat,
      role,
      cards: baseHand.map(card => ({ ...card, played: playedIdSet.has(card.id) })),
    };
  });

  const roundTrickLogs: RoundTrickLog[] = state.roundTricks.map(t => ({
    trickNo: t.trickNo,
    leadSeat: t.plays?.[0]?.seat ?? t.winner,
    winner: t.winner,
    leadSuit: t.leadSuit,
    winSuit: t.winSuit,
    faceCount: t.faceCount,
    plays: Array.isArray(t.plays) ? t.plays.map(p => ({ seat: p.seat, card: p.card })) : [],
  }));

  const lastResult: RoundResultSummary = {
    round: state.round,
    made,
    points,
    bid: c.num,
    suit: c.suit,
    solo: c.solo,
    nap,
    deputy,
    unit,
    mult: state.mult,
    allianceKittyPoints: state.allianceKittyPoints,
    scoreChanges,
    matchScores: nextMatchScores,
    playerPoints: state.players.map(p => p.points),
    tricksWonBySeat: trickStats.tricksWonBySeat,
    tricksByWinSuitBySeat: trickStats.tricksByWinSuitBySeat,
    tricksByLeadSuitBySeat: trickStats.tricksByLeadSuitBySeat,
    totalTricks: trickStats.totalTricks,
    replayAllLast,
    allTakeLoss,
    playoff: nextPlayoff,
    playoffCount: nextPlayoffCount,
    isMatchOver,
    declarationDeltas: roundDeclarationDeltas,
    blunderDeltas: blunderResult.deltas,
    blunders: blunderResult.events,
    ratingChanges,
    placements: ratingChanges.map(r => r.placement),
    roundHands,
    roundTrickLogs,
  };

  return {
    ...state,
    matchScores: nextMatchScores,
    matchRatingRounds: nextMatchRatingRounds,
    playoff: nextPlayoff,
    playoffCount: nextPlayoffCount,
    phase: isMatchOver ? 'result' : 'round-result',
    lastResult,
    notice: (allTakeLoss
      ? `20点全部取りのためナポレオン軍敗北！（宣言 ${c.num}）`
      : made
        ? `ナポレオン軍が ${points} 点を獲得し、宣言 ${c.num} を達成！`
        : `連合軍が防衛に成功！（ナポレオン軍 ${points} / 宣言 ${c.num}）`) +
      (nextPlayoff ? ' 最下位同点のためプレーオフ（延長戦）へ進みます！' : ''),
  };
}

export function startNextRound(state: MatchState, customDeck?: Card[]): MatchState {
  if (state.phase !== 'round-result') return state;
  const nextRound = state.playoff ? state.round : state.round + 1;
  return dealRound({
    ...state,
    round: nextRound,
    mult: 1,
    greenRedraws: 0,
    playoffCount: state.playoff ? state.playoffCount : 0,
  }, customDeck);
}

/**
 * Secrecy-safe view projection for a specific seat:
 * Before `revealedCall === true`, deputy is hidden (`-1`) unless `viewerSeat` is Napoleon or holds `contract.call`.
 */
export function serializePublicStateForSeat(state: MatchState, viewerSeat: number) {
  const c = state.contract;
  const viewerHoldsCall = !!(c && c.call && state.players[viewerSeat]?.hand.some(x => x.id === c.call!.id));
  const canKnowDeputy = !!(c && (c.revealedCall || c.nap === viewerSeat || viewerHoldsCall));

  const isKittyPublicPhase = ['play', 'trick-end', 'round-result', 'result'].includes(state.phase);

  return {
    phase: state.phase,
    round: state.round,
    mult: state.mult,
    matchScores: [...state.matchScores],
    activeSeat: state.activeSeat,
    allLastConfirm: state.allLastConfirm,
    allianceKittyPoints: (isKittyPublicPhase || (c && c.nap === viewerSeat)) ? state.allianceKittyPoints : 0,
    revealedKitty: isKittyPublicPhase
      ? state.discardedKitty.filter(k => FACE.includes(k.rank))
      : [],
    contract: c
      ? {
          nap: c.nap,
          num: c.num,
          suit: c.suit,
          call: c.call,
          solo: c.revealedCall ? c.solo : false,
          deputy: canKnowDeputy ? c.deputy : -1,
          revealedCall: !!c.revealedCall,
        }
      : null,
    players: state.players.map((p, idx) => ({
      seat: p.seat,
      name: p.name,
      bot: p.bot,
      handCount: p.hand.length,
      points: p.points,
      role: c
        ? (c.nap === idx ? 'ナポレオン' : !c.revealedCall ? '' : c.deputy === idx ? '副官' : '連合軍')
        : '',
    })),
    myHand: state.players[viewerSeat]?.hand || [],
    myLegalIds: state.phase === 'play' && state.activeSeat === viewerSeat
      ? legalCardsFor(state.players[viewerSeat].hand, state.trick, state.trickNo).map(x => x.id)
      : [],
  };
}

export function cardRankIndex(r: Rank): number {
  return RANKS.indexOf(r);
}
