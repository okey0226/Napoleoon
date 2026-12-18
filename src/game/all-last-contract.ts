// all-last-contract.ts — Pure All-Last conditional declaration, secrecy projection & early-finish guards

import type { Card, Contract } from './constants.ts';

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

export function isSoloForcedForValues(matchScores: number[], mult: number, round: number, napSeat: number): boolean {
  if (round < 10 || !Array.isArray(matchScores) || matchScores.length < 5) return false;
  const summary = computeAllLastSummary(matchScores, mult);
  if (napSeat !== summary.bottomSeat) return false;
  return !summary.normal.achievable && !summary.teamed.achievable;
}

export function resolveContractBidNum(contract: Pick<Contract, 'num' | 'bidNum'>): number {
  return typeof contract.bidNum === 'number' && Number.isFinite(contract.bidNum)
    ? contract.bidNum
    : contract.num;
}

export function resolveAllLastEffectiveBid(opts: {
  round: number;
  mult: number;
  matchScores: number[];
  napSeat: number;
  deputySeat: number;
  solo: boolean;
  bidNum: number;
}): number {
  const { round, mult, matchScores, napSeat, deputySeat, solo, bidNum } = opts;
  if (round < 10 || solo || deputySeat < 0 || deputySeat === napSeat || !Array.isArray(matchScores) || matchScores.length < 5) {
    return bidNum;
  }
  const teamReq = computeTeamMinBid(matchScores, mult, napSeat, deputySeat);
  if (teamReq && teamReq.achievable && teamReq.minBid > bidNum) {
    return teamReq.minBid;
  }
  return bidNum;
}

export function resolveContractEffectiveNum(
  contract: Pick<Contract, 'nap' | 'num' | 'bidNum' | 'effectiveNum' | 'solo' | 'deputy' | 'revealedCall'>,
  round: number,
  mult: number,
  matchScores: number[],
): number {
  if (typeof contract.effectiveNum === 'number' && Number.isFinite(contract.effectiveNum)) {
    return contract.effectiveNum;
  }
  const bidNum = resolveContractBidNum(contract);
  return Math.max(
    contract.num,
    resolveAllLastEffectiveBid({
      round,
      mult,
      matchScores,
      napSeat: contract.nap,
      deputySeat: contract.deputy,
      solo: Boolean(contract.solo),
      bidNum,
    }),
  );
}

export interface PublicAllLastContractInfo {
  isAllLast: boolean;
  auctionBidNum: number;
  soloForced: boolean;
  hasConditionalUpgrade: boolean;
  upgradeConditionLabel: string | null;
  upgradeBidNum: number | null;
  upgradeIsPlayoff: boolean;
  candidateBids: number[];
  minPossibleBid: number;
  maxPossibleBid: number;
}

export function computePublicAllLastContractInfo(opts: {
  round: number;
  mult: number;
  matchScores: number[];
  napSeat: number;
  bidNum: number;
  soloForced?: boolean;
}): PublicAllLastContractInfo {
  const { round, mult, matchScores, napSeat, bidNum } = opts;
  const soloForced = typeof opts.soloForced === 'boolean'
    ? opts.soloForced
    : isSoloForcedForValues(matchScores, mult, round, napSeat);

  if (round < 10 || soloForced || !Array.isArray(matchScores) || matchScores.length < 5) {
    return {
      isAllLast: round >= 10,
      auctionBidNum: bidNum,
      soloForced,
      hasConditionalUpgrade: false,
      upgradeConditionLabel: null,
      upgradeBidNum: null,
      upgradeIsPlayoff: false,
      candidateBids: [bidNum],
      minPossibleBid: bidNum,
      maxPossibleBid: bidNum,
    };
  }

  const summary = computeAllLastSummary(matchScores, mult);
  const partnerIsFourth = napSeat === summary.bottomSeat;
  const partnerIsBottom = napSeat === summary.fourthSeat;
  const cand = partnerIsFourth ? summary.teamed : partnerIsBottom ? summary.reverse : null;

  if (!cand || !cand.achievable || cand.minBid <= bidNum) {
    return {
      isAllLast: true,
      auctionBidNum: bidNum,
      soloForced: false,
      hasConditionalUpgrade: false,
      upgradeConditionLabel: null,
      upgradeBidNum: null,
      upgradeIsPlayoff: false,
      candidateBids: [bidNum],
      minPossibleBid: bidNum,
      maxPossibleBid: bidNum,
    };
  }

  const partnerRank = partnerIsFourth ? summary.fourthRank : summary.bottomRank;
  const upgradeConditionLabel = summary.isBottomTied
    ? `${partnerRank}位タイと組んだら`
    : `${partnerRank}位と組んだら`;
  const upgradeBidNum = cand.minBid;
  const upgradeIsPlayoff = Boolean(cand.isPlayoff);

  return {
    isAllLast: true,
    auctionBidNum: bidNum,
    soloForced: false,
    hasConditionalUpgrade: true,
    upgradeConditionLabel,
    upgradeBidNum,
    upgradeIsPlayoff,
    candidateBids: [bidNum, upgradeBidNum],
    minPossibleBid: Math.min(bidNum, upgradeBidNum),
    maxPossibleBid: Math.max(bidNum, upgradeBidNum),
  };
}

export interface DeclarationDisplayInfo {
  primaryNum: number;
  pointsTargetNum: number;
  conditionalSuffix: string | null;
  fullText: string;
  isConditional: boolean;
}

export function formatDeclarationDisplay(opts: {
  round: number;
  mult: number;
  matchScores: number[];
  contract: Pick<Contract, 'nap' | 'suit' | 'num' | 'bidNum' | 'revealedCall'>;
  soloForced?: boolean;
  phase?: string;
}): DeclarationDisplayInfo {
  const { round, mult, matchScores, contract, soloForced, phase } = opts;
  const isSettled = Boolean(contract.revealedCall || phase === 'round-result' || phase === 'result');
  const bidNum = resolveContractBidNum(contract);
  if (isSettled) {
    const primaryNum = contract.num;
    return {
      primaryNum,
      pointsTargetNum: primaryNum,
      conditionalSuffix: null,
      fullText: `宣言 ${primaryNum}${contract.suit}`,
      isConditional: false,
    };
  }

  const pub = computePublicAllLastContractInfo({
    round,
    mult,
    matchScores,
    napSeat: contract.nap,
    bidNum,
    soloForced,
  });

  if (pub.hasConditionalUpgrade && pub.upgradeConditionLabel && pub.upgradeBidNum !== null) {
    const suffix = `（${pub.upgradeConditionLabel}${pub.upgradeBidNum}${pub.upgradeIsPlayoff ? '・PO' : ''}）`;
    return {
      primaryNum: bidNum,
      pointsTargetNum: bidNum,
      conditionalSuffix: suffix,
      fullText: `宣言 ${bidNum}${contract.suit}${suffix}`,
      isConditional: true,
    };
  }

  return {
    primaryNum: bidNum,
    pointsTargetNum: bidNum,
    conditionalSuffix: null,
    fullText: `宣言 ${bidNum}${contract.suit}`,
    isConditional: false,
  };
}

/**
 * Early finish check that NEVER leaks secret deputy identity or secret All-Last effectiveNum before revealedCall.
 * Pre-reveal: returns true ONLY if the round outcome ('nap' vs 'ally') is strictly identical under EVERY
 * publicly possible deputy/solo configuration `d`.
 */
export function evaluateRoundEarlyFinish(opts: {
  round: number;
  mult: number;
  matchScores: number[];
  contract: Pick<Contract, 'nap' | 'num' | 'bidNum' | 'effectiveNum' | 'solo' | 'deputy' | 'revealedCall'>;
  playerPoints: number[];
  allianceKittyPoints: number;
}): boolean {
  const { round, mult, matchScores, contract, playerPoints, allianceKittyPoints } = opts;
  const nap = contract.nap;

  if (contract.revealedCall) {
    const effectiveNum = resolveContractEffectiveNum(contract, round, mult, matchScores);
    const deputy = contract.solo ? -1 : contract.deputy;
    const napPts = (playerPoints[nap] || 0) + (deputy >= 0 && deputy !== nap ? (playerPoints[deputy] || 0) : 0);
    const allyPts =
      playerPoints.reduce((sum, pt, idx) => sum + (idx !== nap && (contract.solo || idx !== deputy) ? pt : 0), 0) +
      allianceKittyPoints;
    return allyPts > 20 - effectiveNum || (napPts >= effectiveNum && (effectiveNum === 20 || allyPts >= 1));
  }

  const bidNum = resolveContractBidNum(contract);
  const soloForced = isSoloForcedForValues(matchScores, mult, round, nap);
  const possibleSeats = soloForced ? [nap] : [0, 1, 2, 3, 4];

  let firstOutcome: 'nap' | 'ally' | null = null;
  for (const d of possibleSeats) {
    const isSolo = d === nap;
    const candBid = isSolo
      ? bidNum
      : resolveAllLastEffectiveBid({
          round,
          mult,
          matchScores,
          napSeat: nap,
          deputySeat: d,
          solo: false,
          bidNum,
        });
    const candNapPts = (playerPoints[nap] || 0) + (isSolo ? 0 : (playerPoints[d] || 0));
    const candAllyPts =
      playerPoints.reduce((sum, pt, idx) => sum + (idx !== nap && (isSolo || idx !== d) ? pt : 0), 0) +
      allianceKittyPoints;

    let outcome: 'nap' | 'ally' | 'ongoing' = 'ongoing';
    if (candAllyPts > 20 - candBid) {
      outcome = 'ally';
    } else if (candNapPts >= candBid && (candBid === 20 || candAllyPts >= 1)) {
      outcome = 'nap';
    }
    if (outcome === 'ongoing') return false;
    if (firstOutcome === null) {
      firstOutcome = outcome;
    } else if (firstOutcome !== outcome) {
      return false;
    }
  }

  return firstOutcome !== null;
}

/**
 * Evaluates whether points are guaranteed for the declaring player under all publicly known / candidate
 * deputy/effective-bid configurations.
 */
export function isPointsGuaranteedForDeclareWin(opts: {
  round?: number;
  mult?: number;
  matchScores?: number[];
  contract: Pick<Contract, 'nap' | 'num' | 'bidNum' | 'effectiveNum' | 'solo' | 'deputy' | 'revealedCall' | 'call'>;
  seat: number;
  hand: Card[];
  points: number[];
  allianceKittyPoints: number;
  remainingPoints: number;
}): boolean {
  const {
    round = 1,
    mult = 1,
    matchScores = [],
    contract,
    seat,
    hand,
    points,
    allianceKittyPoints,
    remainingPoints,
  } = opts;
  const nap = contract.nap;
  const callId = contract.call?.id;
  const viewerHoldsCall = Boolean(callId && Array.isArray(hand) && hand.some(c => c.id === callId));
  const amSecretDeputy = !contract.revealedCall && seat !== nap && viewerHoldsCall && !contract.solo;

  if (contract.revealedCall || amSecretDeputy) {
    const dep = contract.revealedCall ? (contract.solo ? -1 : contract.deputy) : seat;
    const isSolo = contract.revealedCall ? Boolean(contract.solo) : false;
    const targetNum = resolveContractEffectiveNum(
      {
        ...contract,
        solo: isSolo,
        deputy: dep,
      },
      round,
      mult,
      matchScores,
    );
    const isNapSide = seat === nap || (!isSolo && dep === seat);
    if (isNapSide) {
      const currentNapPts = (points[nap] || 0) + (!isSolo && dep >= 0 && dep !== nap ? (points[dep] || 0) : 0);
      const finalNapPts = currentNapPts + remainingPoints;
      if (finalNapPts === 20 && targetNum < 20) return false;
      return finalNapPts >= targetNum && (targetNum === 20 || finalNapPts < 20);
    }
    const currentAlliancePts =
      points.reduce((sum, p, i) => sum + (i !== nap && (isSolo || i !== dep) ? (p || 0) : 0), 0) +
      allianceKittyPoints;
    return currentAlliancePts + remainingPoints > 20 - targetNum;
  }

  const bidNum = resolveContractBidNum(contract);
  const soloForced = isSoloForcedForValues(matchScores, mult, round, nap);

  if (seat === nap) {
    const possibleDeputies = soloForced || viewerHoldsCall
      ? [nap]
      : [0, 1, 2, 3, 4].filter(d => d !== nap);
    for (const d of possibleDeputies) {
      const isSolo = d === nap;
      const candBid = isSolo
        ? bidNum
        : resolveAllLastEffectiveBid({
            round,
            mult,
            matchScores,
            napSeat: nap,
            deputySeat: d,
            solo: false,
            bidNum,
          });
      const currentNapPts = (points[nap] || 0) + (isSolo ? 0 : (points[d] || 0));
      const finalNapPts = currentNapPts + remainingPoints;
      if (finalNapPts === 20 && candBid < 20) return false;
      if (!(finalNapPts >= candBid && (candBid === 20 || finalNapPts < 20))) return false;
    }
    return possibleDeputies.length > 0;
  }

  // Alliance seat (does NOT hold call, !revealedCall): call could be held by any seat except `seat`
  const possibleDeputies = soloForced
    ? [nap]
    : [0, 1, 2, 3, 4].filter(d => d !== seat);
  for (const d of possibleDeputies) {
    const isSolo = d === nap;
    const candBid = isSolo
      ? bidNum
      : resolveAllLastEffectiveBid({
          round,
          mult,
          matchScores,
          napSeat: nap,
          deputySeat: d,
          solo: false,
          bidNum,
        });
    const currentAlliancePts =
      points.reduce((sum, p, i) => sum + (i !== nap && (isSolo || i !== d) ? (p || 0) : 0), 0) +
      allianceKittyPoints;
    if (!(currentAlliancePts + remainingPoints > 20 - candBid)) return false;
  }
  return possibleDeputies.length > 0;
}

/**
 * Builds a viewer-safe public/seat contract object:
 * - Never exposes `effectiveNum` or raised `num` before `revealedCall === true` (unless round is settled).
 * - Never exposes `deputy` to Napoleon before `revealedCall === true` (only deputy itself holding `call` knows).
 */
export function buildViewerSafeContract(opts: {
  contract: Contract;
  viewerSeat: number;
  viewerHand: Card[];
  phase?: string;
  round?: number;
  mult?: number;
  matchScores?: number[];
  deputyRevealId?: string | null;
}) {
  const { contract, viewerSeat, viewerHand, phase, round = 1, mult = 1, matchScores = [], deputyRevealId } = opts;
  const viewerHoldsCall = Boolean(contract.call && viewerHand.some(x => x.id === contract.call!.id));
  const isRoundSettled = phase === 'round-result' || phase === 'result';
  const canKnowDeputy = Boolean(contract.revealedCall || isRoundSettled || viewerHoldsCall);
  const bidNum = resolveContractBidNum(contract);
  const displayNum = (contract.revealedCall || isRoundSettled)
    ? resolveContractEffectiveNum(contract, round, mult, matchScores)
    : bidNum;

  return {
    nap: contract.nap,
    num: displayNum,
    bidNum,
    suit: contract.suit,
    call: contract.call,
    solo: (contract.revealedCall || isRoundSettled) ? Boolean(contract.solo) : false,
    deputy: canKnowDeputy ? contract.deputy : -1,
    revealedCall: Boolean(contract.revealedCall),
    ...(deputyRevealId !== undefined ? { deputyRevealId } : {}),
  };
}

/**
 * Builds a secrecy-safe contract object specifically for AI decision contexts (play / MCTS / tactics):
 * - Secret deputy COM (`amSecretDeputy`) knows its own role and `effectiveNum`.
 * - Napoleon & Coalition COMs before `revealedCall` see `num = bidNum`, `deputy = -1`, and NO `effectiveNum`.
 */
export function buildBotPlaySafeContract(opts: {
  contract: Contract;
  seat: number;
  hand: Card[];
  round: number;
  mult: number;
  matchScores: number[];
}): {
  contract: Contract;
  knownDeputy: number;
  amSecretDeputy: boolean;
  isMySideNap: boolean;
  publicAllLastInfo: PublicAllLastContractInfo;
} {
  const { contract, seat, hand, round, mult, matchScores } = opts;
  const viewerHoldsCall = Boolean(contract.call && hand.some(x => x.id === contract.call!.id));
  const amSecretDeputy = !contract.solo && !contract.revealedCall && viewerHoldsCall && seat !== contract.nap;
  const knownDeputy = contract.revealedCall
    ? contract.deputy
    : (amSecretDeputy ? seat : (seat === contract.nap && viewerHoldsCall ? contract.nap : -1));
  const isMySideNap = seat === contract.nap || (!contract.solo && contract.revealedCall && seat === contract.deputy) || amSecretDeputy;

  const bidNum = resolveContractBidNum(contract);
  const effectiveNum = resolveContractEffectiveNum(contract, round, mult, matchScores);
  const exposedNum = (contract.revealedCall || amSecretDeputy) ? effectiveNum : bidNum;
  const soloForced = isSoloForcedForValues(matchScores, mult, round, contract.nap);
  const publicAllLastInfo = computePublicAllLastContractInfo({
    round,
    mult,
    matchScores,
    napSeat: contract.nap,
    bidNum,
    soloForced,
  });

  const safeContract: Contract = {
    nap: contract.nap,
    suit: contract.suit,
    num: exposedNum,
    bidNum,
    call: contract.call,
    solo: contract.revealedCall ? Boolean(contract.solo) : (seat === contract.nap && viewerHoldsCall),
    deputy: knownDeputy,
    revealedCall: Boolean(contract.revealedCall),
    ...(contract.bidHistory ? { bidHistory: contract.bidHistory } : {}),
  };

  return {
    contract: safeContract,
    knownDeputy,
    amSecretDeputy,
    isMySideNap,
    publicAllLastInfo,
  };
}
