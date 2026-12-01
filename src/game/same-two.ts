// same-two.ts — Same-2 four-quadrant evaluation & tactical candidate generation
// Fix: eliminate pre-reveal deputy leakage & Alliance treating every seat as confirmed enemy

import { SUITS, FACE } from './constants.ts';
import type { Card, Contract, GameCtx, StrategyParams } from './constants.ts';
import type { Situation } from './situation.ts';

export function evaluateSameTwo(ctx: Partial<GameCtx>, situation: Partial<Situation>, params?: Partial<StrategyParams>) {
  const p = params || {};
  const sit = situation || {};

  const attack = evaluateSameTwoAttack(ctx, sit, p);
  const threat = evaluateSameTwoThreat(ctx, sit, p);
  const aCutRisk = evaluateACutRisk(ctx, sit, p);
  const residual = evaluateSameTwoResidual(ctx);

  return {
    quadrant: sit.selfHasSameTwo && sit.selfHasSameTwo !== 'none' ? 'Q1_self'
      : sit.enemySameTwoEstimate === 'unknown' ? 'Q4_unknown'
      : sit.enemySameTwoEstimate !== 'none' ? 'Q3_enemy'
      : 'Q4_none',
    attack, threat, aCutRisk, residual,
    attackScore: attack.score,
    threatScore: threat.score,
    aCutRiskScore: aCutRisk.score,
    residualScore: residual.score,
  };
}

export function shouldAvoidACut(ctx: Partial<GameCtx>, situation: Partial<Situation>, params?: Partial<StrategyParams>) {
  const p = params || {};
  const sit = situation || {};

  if ((ctx?.trickNo ?? 0) === 0) return { avoid: false, reason: 'trick_no_0', risk: 0 };

  const aCutRisk = evaluateACutRisk(ctx, sit, p);
  const threshold = p.aCutRiskThreshold ?? 0.65;
  const avoid = aCutRisk.score >= threshold;

  return {
    avoid,
    reason: avoid ? aCutRisk.primaryReason : 'low_risk',
    risk: aCutRisk.score,
    detail: aCutRisk,
  };
}

export function generateSameTwoTactics(ctx: Partial<GameCtx>, situation: Partial<Situation>, params?: Partial<StrategyParams>) {
  const p = params || {};
  const sit = situation || {};
  const tactics: Array<{ id: string; name: string; description: string; score: number; situation: string }> = [];

  if (sit.selfHasSameTwo && sit.selfHasSameTwo !== 'none') {
    tactics.push(...generateQ1Tactics(ctx, sit, p));
  }
  if (sit.enemySameTwoEstimate === 'none' && sit.selfHasSameTwo === 'none' && (ctx?.trickNo ?? 0) > 0) {
    tactics.push(...generateQ2Tactics());
  }
  if (sit.enemySameTwoEstimate && sit.enemySameTwoEstimate !== 'none') {
    tactics.push(...generateQ3Tactics(ctx, sit, p));
  }
  if (sit.enemySameTwoEstimate === 'unknown' || ((!sit.selfHasSameTwo || sit.selfHasSameTwo === 'none') && sit.enemySameTwoEstimate === 'none')) {
    tactics.push(...generateQ4Tactics());
  }

  return tactics;
}

function generateQ1Tactics(ctx: Partial<GameCtx>, sit: Partial<Situation>, p: Partial<StrategyParams>) {
  const tactics: Array<{ id: string; name: string; description: string; score: number; situation: string }> = [];
  const trickNo = ctx?.trickNo ?? 0;
  const isTrump2 = sit.selfHasSameTwo === 'trump';

  if (isTrump2) {
    tactics.push({
      id: 'Q1-0',
      name: '切札セイム2温存',
      description: '切札スートの2を温存し、終盤の主導権奪取に使う',
      score: 3.0 * (p.sameTwoTrumpBonus ?? 1.5),
      situation: 'trump_two_hold',
    });
  }

  const enemyAcesRemain = countEnemyAces(ctx);
  if (enemyAcesRemain > 0 && trickNo > 0) {
    tactics.push({
      id: 'Q1-1',
      name: 'セイム2温存（A狩り待ち）',
      description: '敵のA温存中。全員フォロー確認できればA狩りに使う',
      score: 2.5 + 0.5 * enemyAcesRemain + (isTrump2 ? 0.5 : 0),
      situation: 'wait_for_ace',
    });
  }

  if (trickNo >= 1 && trickNo <= 4) {
    tactics.push({
      id: 'Q1-2',
      name: 'セイム2即切り（主導権）',
      description: '序盤に主導権を握るためセイム2を使う',
      score: 1.5 * (p.sameTwoTimingEarly ?? 1.5) + (isTrump2 ? 0.3 : 0),
      situation: 'early_initiative',
    });
  }

  if (trickNo <= 6) {
    tactics.push({
      id: 'Q1-3',
      name: 'セイム2終盤温存',
      description: '終盤（trick 7-9）の主導権奪取用に温存',
      score: 1.8 * (p.sameTwoTimingLate ?? 0.8) + 0.5 + (isTrump2 ? 0.3 : 0),
      situation: 'late_hold',
    });
  }

  if (sit.followFeasibility === 'high' || sit.followFeasibility === 'confirmed') {
    tactics.push({
      id: 'Q1-4',
      name: 'セイム2安全切り',
      description: '全員フォローが確定。確実に勝てるタイミング',
      score: 2.2 + (isTrump2 ? 0.3 : 0),
      situation: 'safe_cut',
    });
  }

  if (sit.followFeasibility === 'impossible' || sit.followFeasibility === 'uncertain') {
    tactics.push({
      id: 'Q1-5',
      name: 'セイム2回避',
      description: '敵ボイドあり・全員フォロー不確実。セイム2を使わない',
      score: 1.0,
      situation: 'avoid_use',
    });
  }

  return tactics;
}

function generateQ2Tactics() {
  return [
    { id: 'Q2-1', name: '味方セイム2支援', description: '味方がセイム2を発動できるようリードで誘導', score: 1.2, situation: 'ally_support' },
    { id: 'Q2-2', name: '味方セイム2隠蔽', description: '味方の2を守るため低札で流す', score: 1.0, situation: 'ally_cover' },
    { id: 'Q2-3', name: '味方セイム2活用', description: '味方に任せて自分は別行動（主導権争い等）', score: 0.8, situation: 'ally_delegate' },
  ];
}

function generateQ3Tactics(ctx: Partial<GameCtx>, sit: Partial<Situation>, p: Partial<StrategyParams>) {
  const tactics: Array<{ id: string; name: string; description: string; score: number; situation: string }> = [];
  const trickNo = ctx?.trickNo ?? 0;
  const aCutRisk = evaluateACutRisk(ctx, sit, p);
  const threshold = p.aCutRiskThreshold ?? 0.65;

  if (trickNo === 0 && countSelfAces(ctx) > 0) {
    tactics.push({ id: 'Q3-1', name: 'trickNo=0でA先行切り', description: '1トリック目でAを切る。セイム2は完全無効化される', score: 3.5, situation: 'trick0_ace_cut' });
  }
  if (sit.followFeasibility === 'impossible' || sit.followFeasibility === 'uncertain') {
    tactics.push({ id: 'Q3-2', name: 'ボイド作成後にA切り', description: '誰かがボイドしてからAを切る。セイム2不成立', score: 2.5, situation: 'void_then_ace' });
  }
  if (trickNo > 0 && countEnemyTwos(ctx) > 0) {
    tactics.push({ id: 'Q3-3', name: '2先行処理', description: '2をリードして敵に消費させる', score: 2.0, situation: 'two_consume' });
  }
  if (aCutRisk.score >= threshold) {
    tactics.push({ id: 'Q3-4', name: 'A温存', description: '安全確認までAを切らない。セイム2/カット狩りリスク回避', score: 2.5 + aCutRisk.score, situation: 'ace_hold' });
  }
  const dangerSuits = detectDangerSuits(ctx);
  if (dangerSuits.length > 0) {
    tactics.push({ id: 'Q3-5', name: 'セイム2持ちsuit回避', description: `危険suit(${dangerSuits.join(' ')})のAを切らない`, score: 2.0 + 0.3 * dangerSuits.length, situation: 'avoid_suit' });
  }
  if (trickNo > 0 && dangerSuits.length > 0 && hasVoidOpportunity(ctx, dangerSuits)) {
    tactics.push({ id: 'Q3-6', name: 'セイム2持ちsuitに切札カット', description: '危険suitでフォローせず切札でカット', score: 1.8, situation: 'cut_danger_suit' });
  }
  if (dangerSuits.length > 0 && aCutRisk.score < threshold) {
    tactics.push({ id: 'Q3-7', name: 'セイム2持ち推定後のA切り', description: '危険suitを特定済み。安全なsuitのAを切る', score: 1.5, situation: 'safe_ace_cut' });
  }

  return tactics;
}

function generateQ4Tactics() {
  return [{ id: 'Q4-1', name: 'セイム2無関係（通常戦術）', description: 'セイム2の脅威なし。通常のプレイ戦術を選ぶ', score: 0.5, situation: 'no_same_two' }];
}

function evaluateSameTwoAttack(ctx: Partial<GameCtx>, sit: Partial<Situation>, p: Partial<StrategyParams>) {
  const hand = ctx?.hand || [];
  const contract = ctx?.contract;
  const trickNo = ctx?.trickNo ?? 0;

  if (trickNo === 0) return { score: 0, reason: 'trick_no_0' };
  if (!sit.selfHasSameTwo || sit.selfHasSameTwo === 'none') return { score: 0, reason: 'no_self_two' };

  const isTrump = sit.selfHasSameTwo === 'trump';
  const selfTwos = hand.filter(c => c.rank === '2');
  if (selfTwos.length === 0) return { score: 0, reason: 'no_self_two_hand' };

  let bestScore = 0;
  let bestSuit: string | null = null;
  for (const two of selfTwos) {
    const suit = two.suit;
    const isThisTrump = contract && contract.suit !== 'NT' && suit === contract.suit;
    const trumpBonus = isThisTrump ? (p.sameTwoTrumpBonus ?? 1.5) : (p.sameTwoSideBonus ?? 1.0);

    const voidCount = countVoidsInSuit(ctx, suit);
    const playedInSuit = (ctx?.playedCards || []).filter(c => c.suit === suit).length;
    const selfInSuit = hand.filter(c => c.suit === suit).length;
    const remInSuit = Math.max(0, 13 - playedInSuit - selfInSuit);

    let followProb = voidCount === 0 ? 0.9 : voidCount === 1 ? 0.4 : 0.1;
    if (voidCount === 0 && remInSuit < 4) followProb *= 0.45;

    const enemyAcesInSuit = countEnemyAcesInSuit(ctx, suit);
    const pointCardsInSuit = countPointCardsInSuit(ctx, suit);
    const targetValue = enemyAcesInSuit * 3.0 + pointCardsInSuit * 1.0;

    const timingValue = trickNo <= 3 ? (p.sameTwoTimingEarly ?? 1.5)
      : trickNo <= 6 ? (p.sameTwoTimingMid ?? 1.2)
      : (p.sameTwoTimingLate ?? 0.8);

    const score = trumpBonus * followProb * (targetValue + 1.0) * timingValue;
    if (score > bestScore) { bestScore = score; bestSuit = suit; }
  }
  return { score: bestScore, bestSuit, isTrump, reason: 'attack_potential' };
}

function evaluateSameTwoThreat(ctx: Partial<GameCtx>, sit: Partial<Situation>, p: Partial<StrategyParams>) {
  const played2 = countPlayedTwos(ctx);
  const hand2 = countSelfTwos(ctx);
  const remainingTwos = Math.max(0, 4 - played2 - hand2);
  if (remainingTwos <= 0) return { score: 0, reason: 'no_remaining_twos' };

  const enemyProb = Math.min(1.0, remainingTwos / 4);
  const trumpBonus = sit.enemySameTwoEstimate === 'trump' ? (p.sameTwoTrumpBonus ?? 1.5) : 1.0;
  const threatWeight = p.sameTwoThreatWeight ?? 1.5;

  return {
    score: enemyProb * threatWeight * trumpBonus,
    reason: 'enemy_threat',
    remainingTwos,
    enemyProb,
  };
}

/**
 * Determine whether `targetSeat` is a confirmed enemy OR might be enemy (never leaks hidden deputy).
 */
export function isKnownEnemySeat(
  targetSeat: number,
  mySeat: number,
  contract: Contract | null | undefined,
  myHand: Card[] = [],
): boolean {
  if (!contract) return true;
  if (targetSeat === mySeat) return false;

  const amINap = mySeat === contract.nap;
  const amIDeputy = !contract.solo && (
    (contract.revealedCall && mySeat === contract.deputy)
    || (!contract.revealedCall && !!contract.call && myHand.some(c => c.id === contract.call?.id))
  );
  const myIsNapSide = amINap || amIDeputy;

  if (myIsNapSide) {
    if (targetSeat === contract.nap) return false;
    if (!contract.solo && contract.revealedCall && targetSeat === contract.deputy) return false;
    if (!contract.solo && amIDeputy && targetSeat === contract.deputy) return false;
    return true;
  } else {
    // Alliance only knows NAP as confirmed enemy before reveal (plus deputy after reveal)
    if (targetSeat === contract.nap) return true;
    if (contract.revealedCall && !contract.solo && targetSeat === contract.deputy) return true;
    return false;
  }
}

function evaluateACutRisk(ctx: Partial<GameCtx>, _sit: Partial<Situation>, p: Partial<StrategyParams>) {
  const hand = ctx?.hand || [];
  const contract = ctx?.contract;
  const trickNo = ctx?.trickNo ?? 0;
  const voids = ctx?.voids || [{}, {}, {}, {}, {}];
  const playedCards = ctx?.playedCards || [];
  const discardedKitty = ctx?.discardedKitty || [];
  const seat = ctx?.seat ?? 0;

  if (trickNo === 0) return { score: 0, reason: 'trick_no_0', primaryReason: 'trick_no_0', details: [] };
  if (!contract) return { score: 0, reason: 'no_contract', primaryReason: 'no_contract', details: [] };

  const selfAces = hand.filter(c => c.rank === 'A' && c.id !== '♠A' && c.suit !== contract.suit);
  if (selfAces.length === 0) return { score: 0, reason: 'no_self_ace', primaryReason: 'no_self_ace', details: [] };

  const isNT = contract.suit === 'NT';
  const amIDeputy = !contract.solo && (
    (contract.revealedCall && seat === contract.deputy)
    || (!contract.revealedCall && !!contract.call && hand.some(c => c.id === contract.call?.id))
  );
  const myIsNapSide = seat === contract.nap || amIDeputy;
  const enemyShare = myIsNapSide ? (contract.solo ? 1.0 : 0.75) : (contract.revealedCall ? 0.5 : 0.58);

  const playedTrumps = isNT ? 0 : playedCards.filter(c => c.suit === contract.suit).length;
  const selfTrumps = isNT ? 0 : hand.filter(c => c.suit === contract.suit).length;
  const enemyTrumpsRemain = isNT ? 0 : Math.max(0, 13 - playedTrumps - selfTrumps);

  const details: any[] = [];
  let maxRisk = 0;
  let primaryReason = 'low';

  for (const ace of selfAces) {
    const suit = ace.suit;
    const twoId = `${suit}2`;

    let anyVoidInSuit = 0;
    let enemyVoidInSuit = 0;
    let uncertainVoidInSuit = 0;
    for (let s = 0; s < 5; s++) {
      if (s === seat) continue;
      if (voids[s] && voids[s][suit]) {
        anyVoidInSuit++;
        if (isKnownEnemySeat(s, seat, contract, hand)) enemyVoidInSuit++;
        else if (!myIsNapSide && !contract.revealedCall && !contract.solo) uncertainVoidInSuit++;
      }
    }

    if (anyVoidInSuit > 0) {
      if (!isNT && (enemyVoidInSuit > 0 || uncertainVoidInSuit > 0) && enemyTrumpsRemain > 0) {
        const effEnemyVoids = enemyVoidInSuit + uncertainVoidInSuit * 0.35;
        const trumpCutRisk = Math.min(0.95, 0.58 + 0.14 * effEnemyVoids);
        details.push({ suit, risk: trumpCutRisk, reason: 'enemy_void_trump_cut' });
        if (trumpCutRisk > maxRisk) {
          maxRisk = trumpCutRisk;
          primaryReason = `trump_cut_in_${suit}`;
        }
      } else {
        details.push({ suit, risk: 0, reason: 'safe_void_breaks_same_two' });
      }
      continue;
    }

    if (playedCards.some(c => c.id === twoId) || discardedKitty.some(c => c.id === twoId)) {
      details.push({ suit, risk: 0, reason: 'two_played' });
      continue;
    }
    if (hand.some(c => c.id === twoId)) {
      details.push({ suit, risk: 0, reason: 'two_in_self' });
      continue;
    }

    const playedInSuit = playedCards.filter(c => c.suit === suit).length;
    const discardedInSuit = discardedKitty.filter(c => c.suit === suit).length;
    const selfInSuit = hand.filter(c => c.suit === suit).length;
    const remInSuit = Math.max(0, 13 - playedInSuit - discardedInSuit - selfInSuit);

    const followAllProb = remInSuit >= 8 ? 0.95 : remInSuit >= 6 ? 0.85 : remInSuit >= 4 ? 0.65 : 0.35;
    const riskWeight = p.sameTwoRiskWeight ?? 1.0;
    const risk = riskWeight * enemyShare * followAllProb;

    details.push({ suit, risk, enemyShare, followAllProb, remInSuit, reason: 'side_two_threat' });
    if (risk > maxRisk) {
      maxRisk = risk;
      primaryReason = `side_two_in_${suit}`;
    }
  }

  return { score: maxRisk, reason: 'a_cut_risk', primaryReason, details };
}

function evaluateSameTwoResidual(ctx: Partial<GameCtx>) {
  const played2 = countPlayedTwos(ctx);
  const hand = ctx?.hand || [];
  const self2 = hand.filter(c => c.rank === '2').length;
  const remaining = Math.max(0, 4 - played2);
  return { score: remaining / 4, reason: 'residual', remaining, self2, played2 };
}

function countEnemyAces(ctx: Partial<GameCtx>): number {
  const contract = ctx?.contract;
  const played = ctx?.playedCards || [];
  const discarded = ctx?.discardedKitty || [];
  const hand = ctx?.hand || [];
  if (!contract) return 0;
  let count = 0;
  for (const suit of SUITS) {
    if (suit === contract.suit) continue;
    const aceId = `${suit}A`;
    if (aceId === '♠A') continue;
    if (hand.some(c => c.id === aceId) || played.some(c => c.id === aceId) || discarded.some(c => c.id === aceId)) continue;
    count++;
  }
  return count;
}

function countSelfAces(ctx: Partial<GameCtx>): number {
  const contract = ctx?.contract;
  const hand = ctx?.hand || [];
  if (!contract) return 0;
  return hand.filter(c => c.rank === 'A' && c.id !== '♠A' && c.suit !== contract.suit).length;
}

function countSelfTwos(ctx: Partial<GameCtx>): number {
  return (ctx?.hand || []).filter(c => c.rank === '2').length;
}

function countEnemyTwos(ctx: Partial<GameCtx>): number {
  const played = ctx?.playedCards || [];
  const discarded = ctx?.discardedKitty || [];
  const hand = ctx?.hand || [];
  const consumed = new Set([
    ...played.filter(c => c.rank === '2').map(c => c.id),
    ...discarded.filter(c => c.rank === '2').map(c => c.id),
    ...hand.filter(c => c.rank === '2').map(c => c.id),
  ]);
  return Math.max(0, 4 - consumed.size);
}

function countPlayedTwos(ctx: Partial<GameCtx>): number {
  const played = ctx?.playedCards || [];
  const discarded = ctx?.discardedKitty || [];
  return [...played, ...discarded].filter(c => c.rank === '2').length;
}

function countVoidsInSuit(ctx: Partial<GameCtx>, suit: string): number {
  const voids = ctx?.voids || [{}, {}, {}, {}, {}];
  const seat = ctx?.seat ?? 0;
  let count = 0;
  for (let s = 0; s < 5; s++) {
    if (s !== seat && voids[s] && voids[s][suit]) count++;
  }
  return count;
}

function countEnemyAcesInSuit(ctx: Partial<GameCtx>, suit: string): number {
  const contract = ctx?.contract;
  if (!contract) return 0;
  const aceId = `${suit}A`;
  if (aceId === '♠A') return 0;
  const played = ctx?.playedCards || [];
  const discarded = ctx?.discardedKitty || [];
  const hand = ctx?.hand || [];
  if (hand.some(c => c.id === aceId) || played.some(c => c.id === aceId) || discarded.some(c => c.id === aceId)) return 0;
  return 1;
}

function countPointCardsInSuit(ctx: Partial<GameCtx>, suit: string): number {
  const played = ctx?.playedCards || [];
  const discarded = ctx?.discardedKitty || [];
  const hand = ctx?.hand || [];
  let count = 0;
  for (const rank of FACE) {
    if (rank === 'A') continue;
    const id = `${suit}${rank}`;
    if (hand.some(c => c.id === id) || played.some(c => c.id === id) || discarded.some(c => c.id === id)) continue;
    count++;
  }
  return count;
}

function detectDangerSuits(ctx: Partial<GameCtx>): string[] {
  const contract = ctx?.contract;
  if (!contract) return [];
  const hand = ctx?.hand || [];
  const played = ctx?.playedCards || [];
  const discarded = ctx?.discardedKitty || [];
  const danger: string[] = [];
  const trumpDanger: string[] = [];

  for (const suit of SUITS) {
    if (suit === contract.suit) continue;
    const aceId = `${suit}A`;
    if (aceId === '♠A' || !hand.some(c => c.id === aceId)) continue;
    const twoId = `${suit}2`;
    if (played.some(c => c.id === twoId) || discarded.some(c => c.id === twoId) || hand.some(c => c.id === twoId)) continue;
    danger.push(suit);
  }

  if (contract.suit !== 'NT') {
    const trumpTwoId = `${contract.suit}2`;
    const twoPlayed = played.some(c => c.id === trumpTwoId) || discarded.some(c => c.id === trumpTwoId);
    if (!twoPlayed && !hand.some(c => c.id === trumpTwoId)) {
      trumpDanger.push(contract.suit);
    }
  }

  return [...trumpDanger, ...danger];
}

function hasVoidOpportunity(ctx: Partial<GameCtx>, dangerSuits: string[]): boolean {
  const voids = ctx?.voids || [{}, {}, {}, {}, {}];
  const seat = ctx?.seat ?? 0;
  return dangerSuits.some(suit => voids[seat] && voids[seat][suit]);
}

export function debugSameTwo(ctx: Partial<GameCtx>, situation: Partial<Situation>, params?: Partial<StrategyParams>) {
  const result = evaluateSameTwo(ctx, situation, params);
  const avoid = shouldAvoidACut(ctx, situation, params);
  return {
    ...result,
    avoid,
    detail: { attack: result.attack, threat: result.threat, aCutRisk: result.aCutRisk, residual: result.residual },
  };
}
