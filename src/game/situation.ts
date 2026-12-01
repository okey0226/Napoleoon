// situation.ts — MECE 20-dimensional situation classification & deterministic hashing
// Fixes: currentWinner === 0 bug, unrevealed deputy information leakage, overkillStatus inversion, Same-2 trickNo === 0 check

import { RANKS, FACE, sameColorSuitOf } from './constants.ts';
import type { Card, Contract, GameCtx, TrickEntry } from './constants.ts';

export interface Situation {
  role: string;
  phase: string;
  turn: string;
  trickValue: string;
  enemyTrump: string;
  selfTrump: string;
  mightyLocation: string;
  trumpJLocation: string;
  sameColorJLocation: string;
  sameTwoStatus: string;
  voidStatus: string;
  scoreState: string;
  allTakeRisk: string;
  overkillStatus: string;
  roundCategory: string;
  selfHasSameTwo: string;
  enemySameTwoEstimate: string;
  sameTwoRemaining: number;
  followFeasibility: string;
  aCutRisk: string;
  legalCount: number;
  handSize: number;
  isLastSeat: boolean;
  trickPointCount: number;
  seat: number;
  trickNo: number;
}

export function isKnownTeammate(viewerSeat: number, targetSeat: number, contract: Contract | null | undefined, hand?: Card[]): boolean {
  if (!contract || targetSeat < 0 || targetSeat > 4) return false;
  if (viewerSeat === targetSeat) return true;

  const amINap = viewerSeat === contract.nap;
  const amIDeputy = !contract.solo && (
    (contract.revealedCall && viewerSeat === contract.deputy)
    || (!contract.revealedCall && contract.call && Array.isArray(hand) && hand.some(c => c.id === contract.call?.id))
    || (viewerSeat === contract.deputy && !contract.call)
  );
  const amINapSide = amINap || amIDeputy;

  if (amINapSide) {
    if (targetSeat === contract.nap) return true;
    // Nap does NOT know unrevealed deputy before call is played!
    if (!contract.solo && contract.revealedCall && targetSeat === contract.deputy) return true;
    return false;
  } else {
    // Viewer is alliance
    if (targetSeat === contract.nap) return false;
    if (!contract.solo && contract.revealedCall && targetSeat === contract.deputy) return false;
    return !!contract.revealedCall; // Only guaranteed teammate once deputy is revealed!
  }
}

export function classifySituation(ctx: Partial<GameCtx> | null | undefined): Situation {
  if (!ctx || !ctx.contract) return createEmptySituation();

  const contract = ctx.contract;
  const seat = Number.isInteger(ctx.seat) ? (ctx.seat as number) : 0;
  const hand = Array.isArray(ctx.hand) ? ctx.hand : [];
  const legal = Array.isArray(ctx.legal) ? ctx.legal : hand;
  const trick = Array.isArray(ctx.trick) ? ctx.trick : [];
  const playedCards = Array.isArray(ctx.playedCards) ? ctx.playedCards : [];
  const rawDiscardedKitty = Array.isArray(ctx.discardedKitty) ? ctx.discardedKitty : [];
  const discardedKitty = seat === contract.nap
    ? rawDiscardedKitty
    : rawDiscardedKitty.filter(c => c && FACE.includes(c.rank));
  const voids = Array.isArray(ctx.voids) ? ctx.voids : [{}, {}, {}, {}, {}];
  const points = Array.isArray(ctx.points) ? ctx.points : [0, 0, 0, 0, 0];
  const trickNo = Number.isInteger(ctx.trickNo) ? (ctx.trickNo as number) : 0;
  const round = Number.isInteger(ctx.round) ? (ctx.round as number) : 1;
  const isPlayoff = ctx.playoff === true;

  const role = classifyRole(seat, contract, hand);
  const phase = classifyPhase(trickNo);
  const turn = classifyTurn(trick, trickNo, seat, contract, hand);
  const trickValue = classifyTrickValue(trick);
  const isNT = contract.suit === 'NT';
  const trumpInfo = isNT ? { enemy: 'nt', self: 'nt' } : classifyTrumpResidual(hand, playedCards, contract);

  const mightyLocation = classifyCardLocation('♠A', hand, playedCards, discardedKitty, trick, contract, seat);
  const trumpJLocation = isNT ? 'nt' : classifyCardLocation(`${contract.suit}J`, hand, playedCards, discardedKitty, trick, contract, seat);
  const sameColorJLocation = isNT ? 'nt' : classifyCardLocation(`${sameColorSuitOf(contract.suit)}J`, hand, playedCards, discardedKitty, trick, contract, seat);

  const sameTwoStatus = classifySameTwoStatus(hand, trick, trickNo);
  const voidStatus = classifyVoidStatus(voids, seat, contract, hand);
  const scoreState = classifyScoreState(points, contract, seat, hand);
  const allTakeRisk = classifyAllTakeRisk(points, contract, seat, hand);
  const overkillStatus = classifyOverkillStatus(trick, trickNo, seat, contract, hand);
  const roundCategory = classifyRound(round, isPlayoff);

  const selfHasSameTwo = detectSelfSameTwo(hand, trickNo, contract);
  const enemySameTwoEstimate = estimateEnemySameTwo(playedCards, discardedKitty, hand, contract);
  const sameTwoRemaining = countRemainingTwos(playedCards, discardedKitty, hand);
  const followFeasibility = classifyFollowFeasibility(trick, voids);
  const aCutRisk = classifyACutRisk(hand, playedCards, discardedKitty, voids, trickNo, contract, seat);

  return {
    role, phase, turn, trickValue,
    enemyTrump: trumpInfo.enemy, selfTrump: trumpInfo.self,
    mightyLocation, trumpJLocation, sameColorJLocation,
    sameTwoStatus, voidStatus, scoreState, allTakeRisk, overkillStatus, roundCategory,
    selfHasSameTwo, enemySameTwoEstimate, sameTwoRemaining,
    followFeasibility, aCutRisk,
    legalCount: legal.length,
    handSize: hand.length,
    isLastSeat: trick.length === 4,
    trickPointCount: trick.filter(t => t.card && FACE.includes(t.card.rank)).length,
    seat, trickNo,
  };
}

export function hashSituation(ctx: Partial<GameCtx> | null | undefined): string {
  const s = classifySituation(ctx);
  const hand = (Array.isArray(ctx?.hand) ? ctx.hand : []).map(c => c.id).sort().join(',');
  const trick = (Array.isArray(ctx?.trick) ? ctx.trick : []).map(t => `${t.seat}:${t.card?.id || '?'}`).join(',');
  const played = (Array.isArray(ctx?.playedCards) ? ctx.playedCards : []).map(c => c.id).sort().join(',');
  const discarded = (Array.isArray(ctx?.discardedKitty) ? ctx.discardedKitty : []).map(c => c.id).sort().join(',');
  const legal = (Array.isArray(ctx?.legal) ? ctx.legal : []).map(c => c.id).sort().join(',');
  const voidsSig = (Array.isArray(ctx?.voids) ? ctx.voids : [{}, {}, {}, {}, {}])
    .map((v, i) => `${i}:${Object.keys(v || {}).sort().join('|')}`).join(',');
  const bidSig = (Array.isArray(ctx?.bidHistory) ? ctx.bidHistory : [])
    .map(b => `${b.seat}:${b.num ?? ''}:${b.suit ?? ''}`).join(',');
  const matchSig = (Array.isArray(ctx?.matchScores) ? ctx.matchScores : []).join(',');

  const payload = [
    s.role, s.phase, s.turn, s.trickValue,
    s.enemyTrump, s.selfTrump,
    s.mightyLocation, s.trumpJLocation, s.sameColorJLocation,
    s.sameTwoStatus, s.voidStatus, s.scoreState,
    s.allTakeRisk, s.overkillStatus, s.roundCategory,
    s.selfHasSameTwo, s.enemySameTwoEstimate, s.sameTwoRemaining,
    s.followFeasibility, s.aCutRisk,
    s.seat, s.trickNo, s.legalCount,
    '|H:', hand, '|T:', trick, '|P:', played, '|D:', discarded,
    '|L:', legal, '|V:', voidsSig, '|B:', bidSig, '|M:', matchSig,
  ].join('|');

  return fnv1a(payload);
}

function fnv1a(str: string): string {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

export function deriveSeedFromSituation(ctx: Partial<GameCtx>, salt = 0): number {
  const h = hashSituation(ctx);
  const seed = (parseInt(h, 16) ^ (salt >>> 0)) >>> 0;
  return seed === 0 ? 1 : seed;
}

function createEmptySituation(): Situation {
  return {
    role: 'alliance', phase: 'early', turn: 'lead', trickValue: 'zero',
    enemyTrump: 'nt', selfTrump: 'nt',
    mightyLocation: 'unknown', trumpJLocation: 'unknown', sameColorJLocation: 'unknown',
    sameTwoStatus: 'unknown', voidStatus: 'none', scoreState: 'even',
    allTakeRisk: 'none', overkillStatus: 'none', roundCategory: 'normal',
    selfHasSameTwo: 'none', enemySameTwoEstimate: 'unknown', sameTwoRemaining: 4,
    followFeasibility: 'high', aCutRisk: 'low',
    legalCount: 0, handSize: 0, isLastSeat: false, trickPointCount: 0, seat: 0, trickNo: 0,
  };
}

function classifyRole(seat: number, contract: Contract, hand: Card[]): string {
  if (!contract) return 'alliance';
  if (seat === contract.nap) return 'nap';
  if (contract.solo) return 'alliance';
  if (contract.revealedCall && seat === contract.deputy) return 'deputy_revealed';
  if (!contract.revealedCall && contract.call && hand.some(c => c.id === contract.call?.id)) {
    return 'deputy_hidden';
  }
  return 'alliance';
}

function classifyPhase(trickNo: number): string {
  if (trickNo <= 2) return 'early';
  if (trickNo <= 5) return 'mid';
  if (trickNo <= 8) return 'late';
  return 'final';
}

function classifyTurn(trick: TrickEntry[], trickNo: number, seat: number, contract: Contract, hand: Card[]): string {
  if (!trick || trick.length === 0) return 'lead';
  const currentWinner = estimateCurrentWinner(trick, trickNo, contract);
  if (currentWinner < 0) return 'follow_enemy_win';
  if (currentWinner === seat) return 'follow_self_win';
  return isKnownTeammate(seat, currentWinner, contract, hand) ? 'follow_ally_win' : 'follow_enemy_win';
}

function estimateCurrentWinner(trick: TrickEntry[], trickNo: number, contract: Contract): number {
  if (!trick || !trick.length) return -1;
  const ledSuit = trick[0].card?.suit;
  if (!ledSuit) return trick[0].seat;
  let best = trick[0];
  let bestPower = simpleCardPower(best.card, trick, trickNo, contract);
  for (let i = 1; i < trick.length; i++) {
    const p = simpleCardPower(trick[i].card, trick, trickNo, contract);
    if (p > bestPower) { bestPower = p; best = trick[i]; }
  }
  return best.seat;
}

function simpleCardPower(card: Card | undefined, trick: TrickEntry[], trickNo: number, contract: Contract | null | undefined): number {
  if (!card) return 0;
  const suit = card.suit;
  const rank = card.rank;
  const isNT = contract?.suit === 'NT';
  const trump = isNT ? null : contract?.suit;
  const ledSuit = trick[0]?.card?.suit || suit;
  const hasMightyInTrick = trick.some(t => t.card?.id === '♠A');
  if (hasMightyInTrick && card.id === '♥Q') return 10000;
  if (card.id === '♠A') return 9000;
  if (!isNT && trump && rank === 'J' && suit === trump) return 8000;
  if (!isNT && trump && rank === 'J' && sameColorSuitOf(trump) === suit) return 7000;
  const allFollow = trick.length >= 5 && trick.every(t => t.card?.suit === ledSuit);
  if (trickNo > 0 && allFollow && rank === '2' && suit === ledSuit) return 6000;
  if (!isNT && trump && suit === trump) return 5000 + RANKS.indexOf(rank);
  if (suit === ledSuit) return 3000 + RANKS.indexOf(rank);
  return 1000 + RANKS.indexOf(rank);
}

function classifyTrickValue(trick: TrickEntry[]): string {
  const count = (trick || []).filter(t => t.card && FACE.includes(t.card.rank)).length;
  if (count === 0) return 'zero';
  if (count <= 2) return 'low';
  return 'high';
}

function classifyTrumpResidual(hand: Card[], playedCards: Card[], contract: Contract): { enemy: string; self: string } {
  const trumpSuit = contract.suit;
  const selfTrumps = hand.filter(c => c.suit === trumpSuit).length;
  const playedTrumps = playedCards.filter(c => c.suit === trumpSuit).length;
  const enemyTrumps = Math.max(0, 13 - playedTrumps - selfTrumps);
  return {
    enemy: enemyTrumps >= 5 ? 'heavy' : enemyTrumps >= 3 ? 'mid' : enemyTrumps >= 1 ? 'light' : 'exhausted',
    self: selfTrumps >= 5 ? 'heavy' : selfTrumps >= 3 ? 'mid' : selfTrumps >= 1 ? 'light' : 'none',
  };
}

function classifyCardLocation(
  cardId: string,
  hand: Card[],
  playedCards: Card[],
  discardedKitty: Card[],
  trick: TrickEntry[],
  contract: Contract,
  _seat: number,
): string {
  if (!cardId || cardId.length < 2) return 'unknown';
  if (hand.some(c => c.id === cardId)) return 'self';
  if (trick.some(t => t.card?.id === cardId)) return 'played';
  if (playedCards.some(c => c.id === cardId)) return 'played';
  if (discardedKitty.some(c => c.id === cardId)) return 'played';
  if (contract) return 'unknown';
  return 'unknown';
}

function classifySameTwoStatus(hand: Card[], trick: TrickEntry[], trickNo: number): string {
  if (trickNo === 0) return 'used';
  const selfHas = hand.some(c => c.rank === '2');
  if (!selfHas) return 'enemy_capable';
  const allFollow = trick.length === 0 || trick.every(t => t.card?.suit === trick[0].card?.suit);
  if (allFollow) return 'self_capable';
  return 'blocked';
}

function classifyVoidStatus(voids: Array<Record<string, boolean>>, seat: number, contract: Contract, hand: Card[]): string {
  const selfVoids = Object.keys(voids[seat] || {}).filter(s => voids[seat][s]);
  if (selfVoids.length > 0) return 'self_void';
  const amINap = seat === contract.nap;
  const amIDeputy = !contract.solo && (
    (contract.revealedCall && seat === contract.deputy)
    || (!contract.revealedCall && contract.call && hand.some(c => c.id === contract.call?.id))
  );
  if (amINap || amIDeputy) {
    for (let s = 0; s < 5; s++) {
      if (s === seat || s === contract.nap) continue;
      if (!contract.solo && contract.revealedCall && s === contract.deputy) continue;
      if (Object.keys(voids[s] || {}).some(v => voids[s][v])) return 'enemy_void';
    }
    return 'none';
  }
  for (let s = 0; s < 5; s++) {
    if (s === seat || s === contract.nap) continue;
    if (!contract.solo && contract.revealedCall && s === contract.deputy) continue;
    if (Object.keys(voids[s] || {}).some(v => voids[s][v])) return 'ally_void';
  }
  return 'none';
}

function classifyScoreState(points: number[], contract: Contract, seat: number, hand: Card[]): string {
  const amINapSide = seat === contract.nap || (!contract.solo && (
    (contract.revealedCall && seat === contract.deputy)
    || (!contract.revealedCall && !!contract.call && hand.some(c => c.id === contract.call?.id))
  ));
  const deputyKnownToViewer = contract.revealedCall || amINapSide;
  const knownDeputy = (!contract.solo && deputyKnownToViewer && contract.deputy >= 0) ? contract.deputy : -1;
  const napPoints = (points[contract.nap] || 0) + (knownDeputy >= 0 && seat !== contract.nap ? (points[knownDeputy] || 0) : 0);
  const allyPoints = points.reduce((sum, p, i) => {
    if (i === contract.nap || i === knownDeputy) return sum;
    return sum + (p || 0);
  }, 0);
  const myPoints = amINapSide ? napPoints : allyPoints;
  const oppPoints = amINapSide ? allyPoints : napPoints;
  const diff = myPoints - oppPoints;
  if (diff <= -5) return 'massive_behind';
  if (diff <= -2) return 'behind';
  if (diff < 2) return 'even';
  if (diff < 5) return 'ahead';
  return 'massive_ahead';
}

function classifyAllTakeRisk(points: number[], contract: Contract, seat: number, hand: Card[]): string {
  const amINapSide = seat === contract.nap || (!contract.solo && (
    (contract.revealedCall && seat === contract.deputy)
    || (!contract.revealedCall && !!contract.call && hand.some(c => c.id === contract.call?.id))
  ));
  if (!amINapSide) return 'none';
  if (contract.num >= 20) return 'none';
  const knownDeputy = (!contract.solo && contract.revealedCall && contract.deputy >= 0) ? contract.deputy : (amINapSide && seat !== contract.nap ? seat : -1);
  const napPoints = (points[contract.nap] || 0) + (knownDeputy >= 0 ? (points[knownDeputy] || 0) : 0);
  if (napPoints >= 19) return 'urgent';
  if (napPoints >= 17) return 'warning';
  return 'none';
}

function classifyOverkillStatus(trick: TrickEntry[], trickNo: number, seat: number, contract: Contract, hand: Card[]): string {
  if (!trick || trick.length === 0) return 'none';
  const currentWinner = estimateCurrentWinner(trick, trickNo, contract);
  if (currentWinner < 0) return 'none';
  if (currentWinner === seat) return 'self_winning';
  return isKnownTeammate(seat, currentWinner, contract, hand) ? 'ally_winning' : 'none';
}

function classifyRound(round: number, isPlayoff: boolean): string {
  if (isPlayoff === true) return 'playoff';
  if (round >= 10) return 'all_last';
  if (round === 9) return 'last_prev';
  return 'normal';
}

function detectSelfSameTwo(hand: Card[], trickNo: number, contract: Contract): string {
  if (trickNo === 0 || !contract) return 'none';
  const trumpSuit = contract.suit === 'NT' ? null : contract.suit;
  if (trumpSuit && hand.some(c => c.rank === '2' && c.suit === trumpSuit)) return 'trump';
  const sideTwos = hand.filter(c => c.rank === '2' && (!trumpSuit || c.suit !== trumpSuit));
  if (sideTwos.length > 0) return 'side';
  return 'none';
}

function estimateEnemySameTwo(playedCards: Card[], discardedKitty: Card[], hand: Card[], contract: Contract): string {
  const played2Ids = new Set([
    ...playedCards.filter(c => c.rank === '2').map(c => c.id),
    ...discardedKitty.filter(c => c.rank === '2').map(c => c.id),
    ...hand.filter(c => c.rank === '2').map(c => c.id),
  ]);
  const remaining = ['♣2', '♦2', '♥2', '♠2'].filter(id => !played2Ids.has(id));
  if (remaining.length === 0) return 'none';
  const trumpSuit = contract && contract.suit !== 'NT' ? contract.suit : null;
  if (trumpSuit && remaining.some(id => id === `${trumpSuit}2`)) return 'trump';
  if (remaining.length >= 3) return 'unknown';
  return 'side';
}

function countRemainingTwos(playedCards: Card[], discardedKitty: Card[], hand: Card[]): number {
  const consumed = new Set([
    ...playedCards.filter(c => c.rank === '2').map(c => c.id),
    ...discardedKitty.filter(c => c.rank === '2').map(c => c.id),
    ...hand.filter(c => c.rank === '2').map(c => c.id),
  ]);
  return Math.max(0, 4 - consumed.size);
}

function classifyFollowFeasibility(trick: TrickEntry[], voids: Array<Record<string, boolean>>): string {
  if (!trick || trick.length === 0) return 'high';
  const ledSuit = trick[0].card?.suit;
  if (!ledSuit) return 'high';
  const voidCount = [0, 1, 2, 3, 4].filter(s => voids[s] && voids[s][ledSuit]).length;
  if (voidCount >= 2) return 'impossible';
  if (voidCount >= 1) return 'uncertain';
  return 'high';
}

function classifyACutRisk(
  hand: Card[],
  playedCards: Card[],
  discardedKitty: Card[],
  voids: Array<Record<string, boolean>>,
  trickNo: number,
  contract: Contract,
  seat: number,
): string {
  const selfAces = hand.filter(c => c.rank === 'A' && c.id !== '♠A' && c.suit !== contract.suit);
  if (selfAces.length === 0 || trickNo === 0) return 'low';

  let maxRisk = 0;
  for (const ace of selfAces) {
    const suit = ace.suit;
    const twoId = `${suit}2`;
    if (playedCards.some(c => c.id === twoId) || discardedKitty.some(c => c.id === twoId) || hand.some(c => c.id === twoId)) continue;
    const enemyVoids = [0, 1, 2, 3, 4].filter(s => {
      if (s === seat || s === contract.nap) return false;
      if (!contract.solo && contract.revealedCall && s === contract.deputy) return false;
      return voids[s] && voids[s][suit];
    }).length;
    const risk = enemyVoids > 0 ? 0.1 : 0.6;
    maxRisk = Math.max(maxRisk, risk);
  }
  if (maxRisk >= 0.55) return 'dangerous';
  if (maxRisk >= 0.4) return 'high';
  if (maxRisk >= 0.2) return 'mid';
  return 'low';
}

export const DIMENSION_LABELS: Record<string, Record<string, string>> = {
  role: { nap: 'ナポレオン', deputy_revealed: '副官(公開)', deputy_hidden: '副官(未公開)', alliance: '連合軍' },
  phase: { early: '序盤', mid: '中盤', late: '終盤', final: '最終' },
  turn: { lead: 'リード', follow_self_win: 'フォロー(自分勝ち)', follow_ally_win: 'フォロー(味方勝ち)', follow_enemy_win: 'フォロー(敵勝ち)' },
  trickValue: { zero: '点札0', low: '点札1-2', high: '点札3+' },
  enemyTrump: { heavy: '敵切札5+', mid: '敵切札3-4', light: '敵切札1-2', exhausted: '敵切札0', nt: 'NT' },
  selfTrump: { heavy: '自切札5+', mid: '自切札3-4', light: '自切札1-2', none: '自切札0', nt: 'NT' },
  mightyLocation: { self: 'マイティ自', ally: 'マイティ味方', enemy: 'マイティ敵', played: 'マイティ場', unknown: 'マイティ不明' },
  trumpJLocation: { self: '正J自', ally: '正J味方', enemy: '正J敵', played: '正J場', unknown: '正J不明', nt: 'NT' },
  sameColorJLocation: { self: '裏J自', ally: '裏J味方', enemy: '裏J敵', played: '裏J場', unknown: '裏J不明', nt: 'NT' },
  sameTwoStatus: { self_capable: 'セイム2可', self_blocked: 'セイム2不可(自)', blocked: 'セイム2不成立', enemy_capable: '敵セイム2警戒', used: 'セイム2無効', unknown: '不明' },
  voidStatus: { self_void: '自ボイド', ally_void: '味方ボイド', enemy_void: '敵ボイド', none: 'なし' },
  scoreState: { massive_behind: '大劣勢', behind: '劣勢', even: '互角', ahead: '優勢', massive_ahead: '大優勢' },
  allTakeRisk: { none: 'なし', warning: '警戒', urgent: '緊急' },
  overkillStatus: { self_winning: '自勝ち中', ally_winning: '味方勝ち中', none: 'なし' },
  roundCategory: { normal: '通常', last_prev: 'ラス前', all_last: 'オールラスト', playoff: 'プレオフ' },
  selfHasSameTwo: { none: '自セイム2なし', side: '自セイム2(サイド)', trump: '自セイム2(切札)' },
  enemySameTwoEstimate: { none: '敵セイム2なし', side: '敵セイム2(サイド)', trump: '敵セイム2(切札)', unknown: '敵セイム2不明' },
  followFeasibility: { high: '全員フォロー高', uncertain: '不確実', impossible: '全員フォロー不可', confirmed: '確定' },
  aCutRisk: { low: 'Aリスク低', mid: 'Aリスク中', high: 'Aリスク高', dangerous: 'Aリスク危険' },
};

export function describeSituation(situation: Situation | null | undefined): string {
  if (!situation) return '';
  const parts: string[] = [];
  for (const dim of Object.keys(DIMENSION_LABELS)) {
    const val = (situation as unknown as Record<string, string>)[dim];
    const label = DIMENSION_LABELS[dim]?.[val] || val;
    if (label) parts.push(label);
  }
  return parts.join(' / ');
}

export function debugSituation(ctx: Partial<GameCtx>): Record<string, any> {
  const s = classifySituation(ctx);
  return { ...s, hash: hashSituation(ctx), description: describeSituation(s) };
}
