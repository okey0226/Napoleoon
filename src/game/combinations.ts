// combinations.ts — Card combination structure catalog (MECE)

import { SUITS, RANKS, FACE, sameColorSuitOf } from './constants.ts';
import type { Card, Contract, GameCtx } from './constants.ts';

export interface CombinationStructure {
  id: string;
  suit?: string;
  rank?: string;
  cards: Card[];
  guaranteed?: number;
  group: string;
  function?: string;
  canHunt?: boolean;
  shortSuits?: string[];
  strength?: string;
  quality?: string;
}

export function classifyCardRole(card: Card | null | undefined, contract: Contract | null | undefined): string {
  if (!card) return 'discard';
  const suit = card.suit;
  const rank = card.rank;
  const isNT = contract?.suit === 'NT';
  const trump = isNT ? null : contract?.suit;

  if (card.id === '♠A') return 'mighty';
  if (card.id === '♥Q') return 'shadow';
  if (!isNT && trump && rank === 'J' && suit === trump) return 'trumpJ';
  if (!isNT && trump && rank === 'J' && suit === sameColorSuitOf(trump)) return 'sameColorJ';
  if (rank === '2') return 'two';
  if (!isNT && suit === trump && rank === 'A') return 'trumpA';
  if (!isNT && suit === trump && rank === 'K') return 'trumpK';
  if (rank === 'A') return 'sideA';
  if (rank === 'K') return 'sideK';
  if (FACE.includes(rank)) return 'point';
  return 'discard';
}

export function aggregateCardRoles(hand: Card[], contract: Contract | null | undefined) {
  const counts: Record<string, number> = {
    mighty: 0, shadow: 0, trumpJ: 0, sameColorJ: 0, two: 0,
    trumpA: 0, trumpK: 0, sideA: 0, sideK: 0, point: 0, discard: 0,
  };
  const cards: Record<string, Card[]> = {
    mighty: [], shadow: [], trumpJ: [], sameColorJ: [], two: [],
    trumpA: [], trumpK: [], sideA: [], sideK: [], point: [], discard: [],
  };
  for (const c of (hand || [])) {
    const role = classifyCardRole(c, contract);
    counts[role]++;
    cards[role].push(c);
  }
  return { counts, cards };
}

export function detectCombinations(hand: Card[], contract: Contract | null | undefined): CombinationStructure[] {
  if (!Array.isArray(hand) || hand.length === 0) return [];
  const isNT = contract?.suit === 'NT';
  const trump = isNT ? null : contract?.suit;
  const result: CombinationStructure[] = [];

  for (const suit of SUITS) {
    const suitCards = hand.filter(c => c.suit === suit).sort((a, b) => RANKS.indexOf(b.rank) - RANKS.indexOf(a.rank));
    if (suitCards.length < 2) continue;
    const ranks = suitCards.map(c => c.rank);
    if (ranks.includes('A') && ranks.includes('K')) {
      if (ranks.includes('Q') && ranks.includes('J') && ranks.includes('10')) {
        result.push({ id: 'ST5', suit, cards: suitCards.filter(c => ['A', 'K', 'Q', 'J', '10'].includes(c.rank)), guaranteed: 5, group: 'ST' });
      } else if (ranks.includes('Q') && ranks.includes('J')) {
        result.push({ id: 'ST4', suit, cards: suitCards.filter(c => ['A', 'K', 'Q', 'J'].includes(c.rank)), guaranteed: 4, group: 'ST' });
      } else if (ranks.includes('Q')) {
        result.push({ id: 'ST3', suit, cards: suitCards.filter(c => ['A', 'K', 'Q'].includes(c.rank)), guaranteed: 3, group: 'ST' });
      } else {
        result.push({ id: 'ST1', suit, cards: suitCards.filter(c => ['A', 'K'].includes(c.rank)), guaranteed: 2, group: 'ST' });
      }
    } else if (ranks.includes('K') && ranks.includes('Q')) {
      result.push({ id: 'ST2', suit, cards: suitCards.filter(c => ['K', 'Q'].includes(c.rank)), guaranteed: 1.5, group: 'ST' });
    }
  }

  for (const suit of SUITS) {
    const suitCards = hand.filter(c => c.suit === suit);
    const ranks = suitCards.map(c => c.rank);
    if (ranks.includes('A') && ranks.includes('Q') && !ranks.includes('K')) {
      result.push({ id: 'SN1', suit, cards: suitCards.filter(c => ['A', 'Q'].includes(c.rank)), guaranteed: 0, group: 'SN', function: 'finesse' });
    }
    if (ranks.includes('A') && ranks.includes('J') && !ranks.includes('K') && !ranks.includes('Q')) {
      result.push({ id: 'SN2', suit, cards: suitCards.filter(c => ['A', 'J'].includes(c.rank)), guaranteed: 0, group: 'SN', function: 'finesse' });
    }
    if (ranks.includes('K') && ranks.includes('J') && !ranks.includes('A') && !ranks.includes('Q')) {
      result.push({ id: 'SN3', suit, cards: suitCards.filter(c => ['K', 'J'].includes(c.rank)), guaranteed: 0, group: 'SN', function: 'finesse' });
    }
  }

  const rankNum: Record<string, number> = { A: 1, K: 2, Q: 3 };
  for (const rank of ['A', 'K', 'Q'] as const) {
    const rankCards = hand.filter(c => c.rank === rank && c.suit !== trump && c.id !== '♠A');
    if (rankCards.length >= 2) {
      result.push({ id: `SR${rankNum[rank]}`, rank, cards: rankCards, guaranteed: rankCards.length, group: 'SR' });
    }
  }

  const hasMighty = hand.some(c => c.id === '♠A');
  const hasShadow = hand.some(c => c.id === '♥Q');

  if (hasShadow && !hasMighty) {
    result.push({ id: 'SX1', cards: hand.filter(c => c.id === '♥Q'), group: 'SX', function: 'shadow_hunt_setup', canHunt: true });
  }
  if (hasMighty && hasShadow) {
    result.push({ id: 'SX1d', cards: hand.filter(c => c.id === '♠A' || c.id === '♥Q'), group: 'SX', function: 'shadow_defense', canHunt: false });
  }

  if (!isNT && trump) {
    const trumpJ = hand.find(c => c.rank === 'J' && c.suit === trump);
    const sameColorJ = hand.find(c => c.rank === 'J' && c.suit === sameColorSuitOf(trump));
    const mighty = hand.find(c => c.id === '♠A');
    if (mighty && trumpJ) result.push({ id: 'SX2', cards: [mighty, trumpJ], group: 'SX', function: 'two_strong_hold' });
    if (trumpJ && sameColorJ) result.push({ id: 'SX3', cards: [trumpJ, sameColorJ], group: 'SX', function: 'trump_two_stage' });
    const trumpA = hand.find(c => c.rank === 'A' && c.suit === trump);
    if (trumpJ && trumpA) result.push({ id: 'SX4', cards: [trumpJ, trumpA], group: 'SX', function: 'trump_two_stage_low' });
    if (mighty && trumpJ && sameColorJ) result.push({ id: 'SX5', cards: [mighty, trumpJ, sameColorJ], group: 'SX', function: 'three_role' });
  }

  for (const suit of SUITS) {
    const suitCards = hand.filter(c => c.suit === suit);
    const ranks = suitCards.map(c => c.rank);
    if (ranks.includes('A') && ranks.includes('2')) {
      result.push({ id: 'SF1', suit, cards: suitCards.filter(c => ['A', '2'].includes(c.rank)), group: 'SF', function: 'same_two_guard' });
    }
    if (ranks.includes('A') && ranks.includes('2') && ranks.includes('K')) {
      result.push({ id: 'SF2', suit, cards: suitCards.filter(c => ['A', '2', 'K'].includes(c.rank)), group: 'SF', function: 'same_two_guard_plus' });
    }
    if (suit !== trump) {
      if (suitCards.length >= 5 && ranks.includes('A')) {
        result.push({ id: 'SF4', suit, cards: suitCards.slice(0, 5), group: 'SF', function: 'long_suit_growth', strength: 'strong' });
      } else if (suitCards.length >= 4 && ranks.includes('A') && (ranks.includes('K') || ranks.includes('Q'))) {
        result.push({ id: 'SF4', suit, cards: suitCards.slice(0, 4), group: 'SF', function: 'long_suit_growth', strength: 'moderate' });
      }
    }
  }

  if (!isNT && trump) {
    const trumps = hand.filter(c => c.suit === trump);
    if (trumps.length >= 4) {
      const shortSuits = SUITS.filter(s => s !== trump && hand.filter(c => c.suit === s).length <= 1);
      if (shortSuits.length >= 2) {
        result.push({ id: 'SF3', cards: trumps, shortSuits, group: 'SF', function: 'cross_ruff_setup', quality: 'full' });
      } else if (shortSuits.length >= 1 && trumps.length >= 5) {
        result.push({ id: 'SF3', cards: trumps, shortSuits, group: 'SF', function: 'cross_ruff_setup', quality: 'partial' });
      }
    }
  }

  for (const suit of SUITS) {
    const pointCards = hand.filter(c => c.suit === suit && FACE.includes(c.rank));
    if (pointCards.length >= 3) {
      result.push({ id: 'SP1', suit, cards: pointCards, group: 'SP', function: 'point_concentration' });
    }
  }
  const totalPointCards = hand.filter(c => FACE.includes(c.rank));
  if (totalPointCards.length >= 2 && new Set(totalPointCards.map(c => c.suit)).size >= 2) {
    result.push({ id: 'SP2', cards: totalPointCards, group: 'SP', function: 'point_dispersion' });
  }

  return result;
}

export function deriveFunctions(combinations: CombinationStructure[]) {
  const functions: Record<string, { value: number; sources: string[] }> = {
    FN1_guaranteed_tricks: { value: 0, sources: [] },
    FN2_probability_boost: { value: 0, sources: [] },
    FN3_shadow_hunt: { value: 0, sources: [] },
    FN4_trump_two_stage: { value: 0, sources: [] },
    FN5_same_two_guard: { value: 0, sources: [] },
    FN6_cross_ruff: { value: 0, sources: [] },
    FN7_suit_dominance: { value: 0, sources: [] },
    FN8_point_concentration: { value: 0, sources: [] },
  };

  for (const combo of (combinations || [])) {
    if (combo.group === 'ST' || combo.id === 'SR1') {
      functions.FN1_guaranteed_tricks.value += combo.guaranteed || 0;
      functions.FN1_guaranteed_tricks.sources.push(combo.id);
    }
    if (combo.group === 'SN') {
      functions.FN2_probability_boost.value += 0.5;
      functions.FN2_probability_boost.sources.push(combo.id);
    }
    if (combo.id === 'SX1') {
      functions.FN3_shadow_hunt.value += 1.0;
      functions.FN3_shadow_hunt.sources.push(combo.id);
    }
    if (combo.id === 'SX3' || combo.id === 'SX4') {
      functions.FN4_trump_two_stage.value += 0.8;
      functions.FN4_trump_two_stage.sources.push(combo.id);
    }
    if (combo.id === 'SF1' || combo.id === 'SF2') {
      functions.FN5_same_two_guard.value += 0.7;
      functions.FN5_same_two_guard.sources.push(combo.id);
    }
    if (combo.id === 'SF3') {
      functions.FN6_cross_ruff.value += combo.quality === 'full' ? 0.8 : 0.5;
      functions.FN6_cross_ruff.sources.push(combo.id);
    }
    if (combo.id === 'SR1' || combo.id === 'SR2' || combo.id === 'SF2') {
      functions.FN7_suit_dominance.value += 0.6;
      functions.FN7_suit_dominance.sources.push(combo.id);
    }
    if (combo.id === 'SP1' || combo.id === 'SP2') {
      functions.FN8_point_concentration.value += 0.5;
      functions.FN8_point_concentration.sources.push(combo.id);
    }
  }
  return functions;
}

export function generateCombinationTactics(
  ctx: Partial<GameCtx>,
  combinations: CombinationStructure[],
  functions: Record<string, { value: number; sources: string[] }>,
) {
  const tactics: Array<{ id: string; name: string; score: number; source: string }> = [];
  const trickNo = ctx?.trickNo ?? 0;
  const phase = trickNo <= 2 ? 'early' : trickNo <= 5 ? 'mid' : trickNo <= 8 ? 'late' : 'final';
  const trickValue = (ctx?.trick || []).filter(t => t.card && FACE.includes(t.card.rank)).length;
  const currentNapPoints = ctx?.currentNapPoints ?? 0;
  const contractNum = ctx?.contract?.num ?? 13;
  const pointsNeeded = Math.max(0, contractNum - currentNapPoints);

  if (functions.FN1_guaranteed_tricks.value > 0) {
    const hasST2 = combinations.some(c => c.id === 'ST2');
    const hasST1 = combinations.some(c => c.id === 'ST1');
    const hasLongRun = combinations.some(c => c.id === 'ST4' || c.id === 'ST5');
    const hasDoubleA = combinations.some(c => c.id === 'SR1');

    if (hasST1 && trickValue > 0 && phase === 'early') tactics.push({ id: 'E1-1', name: '連続即切り', score: 2.5, source: 'ST1' });
    if (hasLongRun && phase !== 'final') tactics.push({ id: 'E1-2', name: '連続温存', score: 2.8, source: 'ST4/ST5' });
    if (hasST1 && !hasST2) tactics.push({ id: 'E1-3', name: 'A-K分割使用', score: 1.8, source: 'ST1' });
    if (hasST2 && !hasST1) tactics.push({ id: 'E1-4', name: 'K-Q温存', score: 1.5, source: 'ST2' });
    if (hasDoubleA && phase !== 'final') tactics.push({ id: 'E1-5', name: 'ダブルA連続', score: 2.2, source: 'SR1' });
    if (hasLongRun && phase === 'final') tactics.push({ id: 'E1-6', name: '長連続総出し', score: 3.0, source: 'ST4/ST5' });
  }

  if (functions.FN2_probability_boost.value > 0) {
    const hasFinesse = combinations.some(c => c.group === 'SN');
    if (hasFinesse) {
      tactics.push({ id: 'E2-1', name: 'フィネス実行', score: 1.8, source: 'SN' });
      tactics.push({ id: 'E2-2', name: 'フィネス回避', score: 1.2, source: 'SN' });
    }
    tactics.push({ id: 'E2-3', name: 'セーフティプレイ', score: 1.5, source: 'FN2' });
    if (combinations.filter(c => c.group === 'SN').length >= 2) {
      tactics.push({ id: 'E2-4', name: 'クロスフィネス', score: 2.0, source: 'SN×2' });
    }
  }

  if (functions.FN3_shadow_hunt.value > 0) {
    const playedCards = ctx?.playedCards || [];
    const trick = ctx?.trick || [];
    const enemyMightyInTrick = trick.some(t => t.card?.id === '♠A');
    const enemyMightyPlayed = playedCards.some(c => c.id === '♠A');
    const shadowInLegal = (ctx?.legal || []).some(c => c.id === '♥Q');

    if (enemyMightyInTrick && shadowInLegal) {
      tactics.push({ id: 'E3-2', name: '影狩り発動', score: 3.5 + trickValue * 0.5, source: 'SX1+trick' });
    } else if (enemyMightyPlayed) {
      tactics.push({ id: 'E3-3', name: 'よろめき温存', score: 1.0, source: 'SX1' });
    } else {
      const urgency = pointsNeeded / Math.max(1, 10 - trickNo);
      tactics.push({ id: 'E3-1', name: '影狩り待機', score: urgency >= 1.5 ? 1.2 : 2.0, source: 'SX1' });
    }
  }

  if (functions.FN4_trump_two_stage.value > 0) {
    tactics.push({ id: 'E4-1', name: '正J先行', score: 2.0, source: 'SX3' });
    tactics.push({ id: 'E4-2', name: '裏J先行', score: 1.8, source: 'SX3' });
    if (phase !== 'final') tactics.push({ id: 'E4-3', name: '二段温存', score: 2.2, source: 'SX3/SX4' });
  }

  if (functions.FN5_same_two_guard.value > 0) {
    const enemyTwosRemain = countRemainingTwos(ctx);
    tactics.push(enemyTwosRemain > 0
      ? { id: 'E5-1', name: 'A温存ガード', score: 2.2, source: 'SF1' }
      : { id: 'E5-2', name: 'A先行切り', score: 2.0, source: 'SF1' });
    tactics.push({ id: 'E5-3', name: '2先行処理', score: 1.5, source: 'SF1' });
  }

  if (functions.FN6_cross_ruff.value > 0) {
    if (phase === 'early' || phase === 'mid') tactics.push({ id: 'E6-1', name: 'クロスラフ準備', score: 2.0, source: 'SF3' });
    if (phase === 'mid' || phase === 'late') tactics.push({ id: 'E6-2', name: 'クロスラフ発動', score: 2.5, source: 'SF3' });
  }

  if (functions.FN7_suit_dominance.value > 0) {
    tactics.push({ id: 'E7-1', name: '支配スート攻め', score: 2.0, source: 'SR1/SR2' });
    if (phase !== 'final') tactics.push({ id: 'E7-2', name: '支配スート温存', score: 1.8, source: 'SR1/SR2' });
  }

  if (functions.FN8_point_concentration.value > 0) {
    tactics.push({ id: 'E8-1', name: '点札集中回収', score: 2.0, source: 'SP1/SP2' });
  }

  return tactics;
}

function countRemainingTwos(ctx: Partial<GameCtx>): number {
  const consumed = new Set([
    ...(ctx?.playedCards || []).filter(c => c.rank === '2').map(c => c.id),
    ...(ctx?.discardedKitty || []).filter(c => c.rank === '2').map(c => c.id),
    ...(ctx?.hand || []).filter(c => c.rank === '2').map(c => c.id),
  ]);
  return Math.max(0, 4 - consumed.size);
}

export function analyzeCombinations(ctx: Partial<GameCtx>) {
  const hand = ctx?.hand || [];
  const contract = ctx?.contract;
  const combinations = detectCombinations(hand, contract);
  const functions = deriveFunctions(combinations);
  const tactics = generateCombinationTactics(ctx, combinations, functions);
  return { combinations, functions, tactics };
}

export function debugCombinations(ctx: Partial<GameCtx>) {
  const analysis = analyzeCombinations(ctx);
  const roles = aggregateCardRoles(ctx?.hand || [], ctx?.contract);
  return {
    ...analysis,
    roles,
    structureCount: analysis.combinations.length,
    tacticCount: analysis.tactics.length,
    functionValues: Object.fromEntries(Object.entries(analysis.functions).map(([k, v]) => [k, v.value])),
  };
}

export const STRUCTURE_LABELS: Record<string, string> = {
  ST1: 'A-K連続', ST2: 'K-Q連続', ST3: 'A-K-Q連続', ST4: 'A-K-Q-J連続', ST5: 'A-K-Q-J-10連続',
  SN1: 'A-Q非連続', SN2: 'A-J非連続', SN3: 'K-J非連続',
  SR1: 'ダブルA', SR2: 'ダブルK', SR3: 'ダブルQ',
  SX1: '影狩り体制（敵マイティ狩り）', SX1d: '影狩り防御（両制御）',
  SX2: 'マイティ+正J', SX3: '正J+裏J', SX4: '正J+切札A', SX5: '3役',
  SF1: 'A+2（セイム2ガード）', SF2: 'A+2+K', SF3: 'クロスラフ体制', SF4: 'ロングスート育成',
  SP1: '点札集中（同スート3+）', SP2: '点札分散（複数スート）',
};

export const FUNCTION_LABELS: Record<string, string> = {
  FN1_guaranteed_tricks: '確定Nトリック',
  FN2_probability_boost: '確率向上',
  FN3_shadow_hunt: '影狩り体制',
  FN4_trump_two_stage: '切札二段構え',
  FN5_same_two_guard: 'セイム2ガード',
  FN6_cross_ruff: 'クロスラフ体制',
  FN7_suit_dominance: 'スート支配',
  FN8_point_concentration: '点札集中',
};
